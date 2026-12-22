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
const [WRITE, BAND, APPLY, PREAMP, PREAMP_DONE] = [0x01, 0x09, 0x0a, 0x03, 0x04];
/** Commands this tool may send. The save (0x01) is not one of them. */
const ALLOWED = [BAND, APPLY, PREAMP, PREAMP_DONE];
/** The band's coefficients in a frame, and where its freq, Q, gain and type start. */
const [COEFFICIENTS, PARAMETERS] = [7, 27];

export interface State {
	filters: (Filter | null)[];
	preamp?: number;
	slot: number;
}

export const flatBands = (): Filter[] =>
	[60, 150, 400, 1000, 2500, 5000, 9000, 14000].map((freq) => ({
		type: 'PK',
		freq,
		q: 1,
		gain: 0
	}));

/** The frames that play `filters` without saving them. */
export function applyFrames(
	filters: readonly Filter[],
	slot?: number,
	preamp?: number
): HidFrame[] {
	const request = {
		filters,
		...(slot === undefined ? {} : { slot }),
		...(preamp === undefined ? {} : { preamp })
	};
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

/** The first band's coefficients as the frame carries them, Q2.30, feedback signs undone. */
export function sentBiquad(frames: readonly HidFrame[]): Biquad {
	const d = frames[0]!.data;
	const view = new DataView(d.buffer, d.byteOffset + COEFFICIENTS, PARAMETERS - COEFFICIENTS);
	const c = (i: number) => view.getInt32(i * 4, true) / 2 ** 30;
	return [c(0), c(1), c(2), -c(3), -c(4)];
}

export const hex = (d: Uint8Array) =>
	Array.from(d, (b) => b.toString(16).padStart(2, '0')).join(' ');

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
	const pull = () => walkplay.pull(ctx, { bands: BANDS });
	return {
		firmware: () => walkplay.firmware!(ctx),
		async read() {
			const slot = await walkplay.currentSlot!(ctx);
			if (slot === null) throw new Error('The device gave no preset slot');
			return { ...(await pull()), slot };
		},
		async write(frames) {
			const wanted = walkplay.codec.decode(frames, {}).filters;
			for (let attempt = 0; attempt < 2; attempt++) {
				for (const frame of frames) {
					await transport.sendReport(frame.reportId, frame.data);
					await sleep(frame.data[1] === BAND ? 20 : 50);
				}
				await sleep(200);
				const answers = new Map<number, string>();
				const off = transport.onInputReport((_, d) => {
					if (d[1] === BAND) answers.set(d[4]!, hex(d));
				});
				try {
					const { filters } = await pull();
					if (wanted.every((f, i) => same(f, filters[i]))) return [...answers.values()];
				} finally {
					off();
				}
				log('The device lost a band write; sending it again');
			}
			throw new Error('The device did not take the band writes');
		}
	};
}
