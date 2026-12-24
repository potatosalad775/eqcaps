// The CrinEar Protocol Micro, as the loopback spike drives it: band writes and the apply, never the
// save to flash. The frames are the bridge's own; only the one with parameters that disagree with
// its coefficients is put together here, since the codec can't build it.

import type { Filter } from '@potatosalad775/eqcaps-core';
import {
	HANDLERS,
	type HandlerContext,
	type HidFrame,
	type HidTransport
} from '@potatosalad775/eqcaps-device-bridge';
import type { Biquad } from './measure.ts';

export const MICRO = { vendorId: 0x3302, productId: 0xc20f };
export const BANDS = 8;

const walkplay = HANDLERS['walkplay-hid'];
const [WRITE, BAND, APPLY, PREAMP] = [0x01, 0x09, 0x0a, 0x03];
/** Commands this tool may send. The save (0x01) is not one of them. */
const ALLOWED = [BAND, APPLY, PREAMP];
/** Where a band's coefficients start in a frame, its freq, Q, gain and type, and what follows. */
const [COEFFICIENTS, PARAMETERS, END] = [7, 27, 36];

export interface State {
	filters: (Filter | null)[];
	preamp?: number;
	slot: number;
	/** Each band as the device holds it, from its coefficients to its slot, in hex. */
	bands: string[];
}

export const flatBands = (): Filter[] =>
	[60, 150, 400, 1000, 2500, 5000, 9000, 14000].map((freq) => ({
		type: 'PK',
		freq,
		q: 1,
		gain: 0
	}));

/** The frames that play `filters` without saving them. */
export function applyFrames(filters: readonly Filter[], slot = 0, preamp?: number): HidFrame[] {
	const request = { filters, slot, ...(preamp === undefined ? {} : { preamp }) };
	return walkplay.codec
		.encode(request, {})
		.filter((f) => f.data[0] === WRITE && ALLOWED.includes(f.data[1]!));
}

/** Frames whose first band says `parameters` but carries the coefficients of `coefficients`. */
export function conflictFrames(parameters: Filter, coefficients: Filter): HidFrame[] {
	const rest = flatBands().slice(1);
	const frames = applyFrames([parameters, ...rest]);
	const [other] = applyFrames([coefficients, ...rest]);
	frames[0]!.data.set(other!.data.subarray(COEFFICIENTS, PARAMETERS), COEFFICIENTS);
	return frames;
}

/**
 * The frames that put `state` back, byte for byte: the app that wrote it may have made its
 * coefficients otherwise than the bridge does. A band the device held as unset is left flat.
 */
export function restoreFrames({ filters, slot, preamp, bands }: State): HidFrame[] {
	const flat = flatBands();
	const frames = applyFrames(
		filters.map((f, i) => f ?? flat[i]!),
		slot,
		preamp
	);
	for (const { data } of frames) {
		const i = data[4]!;
		if (data[1] === BAND && filters[i]) data.set(unhex(bands[i]!), COEFFICIENTS);
	}
	return frames;
}

/** The first band's coefficients as the frame carries them, Q2.30, feedback signs undone. */
export function sentBiquad(frames: readonly HidFrame[]): Biquad {
	const d = frames[0]!.data;
	const view = new DataView(d.buffer, d.byteOffset + COEFFICIENTS, PARAMETERS - COEFFICIENTS);
	const c = (i: number) => view.getInt32(i * 4, true) / 2 ** 30;
	return [c(0), c(1), c(2), -c(3), -c(4)];
}

export const hex = (d: Uint8Array) =>
	Array.from(d, (b) => b.toString(16).padStart(2, '0')).join(' ');
const unhex = (s: string) => s.split(' ').map((b) => parseInt(b, 16));

export interface Device {
	firmware(): Promise<string | null>;
	read(): Promise<State>;
	/** Sends the frames, checks the bands read back as written, and returns the raw band answers. */
	write(frames: readonly HidFrame[]): Promise<string[]>;
}

const same = (a: Filter | null | undefined, b: Filter | null | undefined) =>
	JSON.stringify([a?.type, a?.freq, a?.q, a?.gain]) ===
	JSON.stringify([b?.type, b?.freq, b?.q, b?.gain]);

export function openMicro(
	transport: HidTransport,
	log: (message: string) => void,
	sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))
): Device {
	if (transport.vendorId !== MICRO.vendorId || transport.productId !== MICRO.productId) {
		throw new Error(`Not a Protocol Micro: ${transport.productName}`);
	}
	const ctx: HandlerContext<HidTransport, Record<string, never>> = {
		transport,
		options: {},
		sleep,
		log
	};
	/** What the bands hold, decoded and as the device answered. */
	const pull = async () => {
		const answers: Uint8Array[] = [];
		const off = transport.onInputReport((_, d) => {
			if (d[1] === BAND) answers[d[4]!] = Uint8Array.from(d);
		});
		try {
			return { ...(await walkplay.pull(ctx, { bands: BANDS })), answers };
		} finally {
			off();
		}
	};
	return {
		firmware: () => walkplay.firmware!(ctx),
		async read() {
			const slot = await walkplay.currentSlot!(ctx);
			if (slot === null) throw new Error('The device gave no preset slot');
			const { filters, preamp, answers } = await pull();
			return {
				filters,
				...(preamp === undefined ? {} : { preamp }),
				slot,
				bands: answers.map((d) => hex(d.subarray(COEFFICIENTS, END)))
			};
		},
		async write(frames) {
			const wanted = walkplay.codec.decode(frames, {}).filters;
			for (let attempt = 0; attempt < 2; attempt++) {
				for (const frame of frames) {
					await transport.sendReport(frame.reportId, frame.data);
					await sleep(frame.data[1] === BAND ? 20 : 50);
				}
				await sleep(200);
				const { filters, answers } = await pull();
				if (wanted.every((f, i) => same(f, filters[i]))) return answers.map(hex);
				log('The device lost a band write; sending it again');
			}
			throw new Error('The device did not take the band writes');
		}
	};
}
