// KT Micro register protocol (Kiwi Ears, Tanchjim, JCally, Moondrop CDSP and Chu 2 DSP; devicePEQ
// ktmicroUsbHidHandler.js, 0BSD, at 0617f38; Tanchjim's Android app, which calls it "FeiFan").
//
// 10-byte packets on report 0x4B: [register, 0, 0, 0, cmd, 0, data…], cmd 'R' 0x52 read, 'W' 0x57
// write, 'S' 0x53 commit; answers echo register and cmd. A band has two registers: gain s16 LE ×10
// and freq u16 LE, then q u16 LE ×1000 and type. Register 0x24 is the EQ slot, 0x66 the preamp
// (s8 dB). Not every model acknowledges register writes; the commit makes them take effect.
// Tanchjim's app never touches 0x24 or 0x66, paces its writes 400 ms apart, and stores half the
// frequency on its Zero, One and Tanya (D39): the options below say so per device.
//
// Kiwi Ears' web app (equalizer.kiwiears.com) has no slots: its register 0x24 (0x34 on KT1132L and
// KT3016L, where 0x24 answers with a date) switches the EQ, 1 on and 0 off. Every write answers with
// a success flag in byte 6, which it waits for. Register 0x3b is the KT0211L's DAC gain.
//
// Walkplay's Android app drives its SchemeNo17 (5 bands, register 0x24 the switch, half the
// frequency) and SchemeNo19 (6 bands from register 0x35, 0x34 the switch, whole Hz) devices this
// way too, with differences: every type byte has bit 3 set on write and is masked with 7 on read,
// the switch is written after the bands, each write waits up to a second for an answer it never
// checks, and the DAC offset sits in register 0x3b (as a step) or 0x57 (in dB). The app also
// writes its own preset index (0x02, 0x16), which the bridge leaves alone.
//
// Walkplay's web app (peq.szwalkplay.com) drives scheme 30 (KT0230H) the same way: 10 bands from
// register 0x3d, a 1 to register 0x3c before them, the DAC offset in dB in register 0x79, and its
// preset index in 0x70. Its save ends with cmd 0x63, not 0x53, which it never sends to this chip:
// `commitCommand` says so.
//
// AZLA's web EQ (eq.azla.co.kr) drives its KT02H20 and KT0231H products with the same registers and
// reads bit 3 of the type byte as the band's own switch on the KT02H20: set on a band that is on,
// cleared on all to turn the EQ off. Its KT0210 has commands and a layout of its own
// (ktmicro-kt0210-usb-hid.ts).

import type { Filter } from '@potatosalad775/eqcaps-core';
import {
	field,
	grid,
	I16,
	I8,
	le16,
	le32,
	readI16le,
	readI32le,
	readI8,
	readU16le,
	U16,
	U8
} from '../bytes.ts';
import { BridgeError, isBridgeError } from '../errors.ts';
import type { Codec, HandlerContext, HidFrame, HidHandler, WriteState } from '../handler.ts';
import { hidFrame, hidRequest, refuseUncarried, sendFrame, typeCodes } from '../io.ts';
import type { HidTransport } from '../transport.ts';

export interface KtmicroHidOptions {
	/** First band register; band i uses base + 2i and base + 2i + 1. Default 0x26. */
	baseRegister?: number;
	/** Explicit (gain/freq, q/type) registers per band, for models that skip or reorder them. */
	bandRegisters?: readonly { freq: number; q: number }[];
	/** Slot of the custom EQ. Default 3. */
	customSlot?: number;
	/** Hz per unit of the frequency field: 2 on firmware that stores half the frequency. Default 1. */
	freqUnit?: number;
	/** The EQ slot register 0x24 selects the slot and turns the EQ off. Default true. */
	slotRegister?: boolean;
	/** The preamp register 0x66 is read and written. Default true. */
	preampRegister?: boolean;
	/** Milliseconds between the frames of a push. Default 0. */
	frameDelay?: number;
	/**
	 * Register of an EQ switch (1 on, 0 off), on firmware without slots. A push turns it on first
	 * (or after the bands, with `enableLast`), and the slot register is left alone.
	 */
	enableRegister?: number;
	/** With `enableRegister`, a push writes the 1 after the bands and preamp, before the commit. */
	enableLast?: boolean;
	/** Byte 6 of the answer to a good write: each write then waits for its answer. Default: none. */
	writeAck?: number;
	/**
	 * Milliseconds each write waits for the device's answer to its register, going on whether or not
	 * one comes and without looking at it. `writeAck`, when set, takes over. Default: no wait.
	 */
	writeWait?: number;
	/** Milliseconds after each band's two frames. Default 0. */
	bandDelay?: number;
	/**
	 * Bits OR-ed into every band's type byte on write and cleared from it on read (Walkplay's app
	 * sets bit 3: 8). Default 0.
	 */
	typeFlag?: number;
	/** Register of the DAC gain the `globalGain` controls drive. Default 0x3b. */
	gainRegister?: number;
	/** The cmd byte of the frame that ends a push and saves it. Default 0x53. */
	commitCommand?: number;
}

const REPORT_ID = 0x4b;
const READ = 0x52;
const WRITE = 0x57;
const COMMIT = 0x53;
const SLOT = 0x24;
const PREAMP = 0x66;
const DAC_GAIN = 0x3b;
const WRITE_TIMEOUT = 5000;
const gainRegister = (o: KtmicroHidOptions) => o.gainRegister ?? DAC_GAIN;

export const KTMICRO_TYPES = typeCodes('ktmicro', { PK: 0, LPQ: 1, HPQ: 2, LSC: 3, HSC: 4 });

export function ktmicroRegisters(o: KtmicroHidOptions, band: number) {
	if (o.bandRegisters) {
		const explicit = o.bandRegisters[band];
		if (!explicit) {
			throw new BridgeError(
				'invalid-request',
				`KT Micro: band ${band}, the device has ${o.bandRegisters.length}`
			);
		}
		return explicit;
	}
	const freq = (o.baseRegister ?? 0x26) + band * 2;
	return { freq, q: freq + 1 };
}

const packet = (register: number, cmd: number, data: number[] = []) => {
	const bytes = new Array<number>(10).fill(0);
	[register, 0, 0, 0, cmd, 0, ...data].forEach((b, i) => (bytes[i] = b));
	return bytes;
};

const hasPreamp = (o: KtmicroHidOptions) => o.preampRegister !== false;
const hasSlots = (o: KtmicroHidOptions) =>
	o.slotRegister !== false && o.enableRegister === undefined;
const freqUnit = (o: KtmicroHidOptions) => o.freqUnit ?? 1;
const typeFlag = (o: KtmicroHidOptions) => o.typeFlag ?? 0;

/** One band from its two register answers or writes. */
const band = (a: ArrayLike<number>, b: ArrayLike<number>, o: KtmicroHidOptions): Filter => ({
	type: KTMICRO_TYPES.decode((b[8] ?? 0) & ~typeFlag(o) & 0xff),
	freq: readU16le(a, 8) * freqUnit(o),
	q: readU16le(b, 6) / 1000,
	gain: readI16le(a, 6) / 10
});

export const ktmicroCodec: Codec<KtmicroHidOptions, HidFrame> = {
	types: KTMICRO_TYPES.types,
	wire: (o) => ({
		freq: grid(1 / freqUnit(o), U16),
		q: grid(1000, U16),
		gain: grid(10, I16),
		...(hasPreamp(o) ? { preamp: grid(1, I8) } : {})
	}),
	encode(request, o) {
		refuseUncarried('ktmicro-usb-hid', request, ktmicroCodec.wire(o));
		const { filters, preamp } = request;
		const frames = filters.flatMap((f, i) => {
			const regs = ktmicroRegisters(o, i);
			const freq = field(f.freq, 1 / freqUnit(o), U16, 'freq');
			return [
				packet(regs.freq, WRITE, [...le16(field(f.gain, 10, I16, 'gain') & 0xffff), ...le16(freq)]),
				packet(regs.q, WRITE, [
					...le16(field(f.q, 1000, U16, 'q')),
					KTMICRO_TYPES.encode(f.type) | typeFlag(o),
					0
				])
			];
		});
		if (preamp !== undefined)
			frames.push(packet(PREAMP, WRITE, [field(preamp, 1, I8, 'preamp') & 0xff]));
		frames.push(packet(0, o.commitCommand ?? COMMIT));
		return frames.map((d) => hidFrame(REPORT_ID, d));
	},
	decode(frames, o) {
		const byRegister = new Map(
			frames.filter((f) => f.data[4] === WRITE).map((f) => [f.data[0]!, f.data] as const)
		);
		const state: WriteState = { filters: [] };
		for (let i = 0; i < (o.bandRegisters?.length ?? Infinity); i++) {
			const regs = ktmicroRegisters(o, i);
			const a = byRegister.get(regs.freq);
			const b = byRegister.get(regs.q);
			if (!a || !b) break;
			state.filters.push(band(a, b, o));
		}
		const preamp = byRegister.get(PREAMP);
		if (preamp && hasPreamp(o)) state.preamp = readI8(preamp, 6);
		return state;
	}
};

type Ctx = HandlerContext<HidTransport, KtmicroHidOptions>;

function request(ctx: Ctx, bytes: number[], what: string, timeout = 1000) {
	return hidRequest(
		ctx.transport,
		REPORT_ID,
		bytes,
		(d) => d[0] === bytes[0] && d[4] === bytes[4],
		timeout,
		what
	);
}

/**
 * Sends a write. With `writeAck` it waits for the device to say it took; with `writeWait` it
 * waits that long for an answer and goes on without one, whatever the answer holds.
 */
async function send(ctx: Ctx, frame: HidFrame) {
	const { writeAck: ack, writeWait } = ctx.options;
	if (ack === undefined) {
		if (!writeWait) return sendFrame(ctx.transport, frame);
		try {
			await request(ctx, [...frame.data], `KT Micro write to register ${frame.data[0]}`, writeWait);
		} catch (e) {
			// Only the missing answer is let go; a send that fails stays an error.
			if (!isBridgeError(e, 'timeout')) throw e;
		}
		return;
	}
	const what = `KT Micro write to register ${frame.data[0]}`;
	const answer = await request(ctx, [...frame.data], what, WRITE_TIMEOUT);
	if (answer[6] !== ack) {
		throw new BridgeError('rejected', `${what}: flag ${answer[6]}, expected ${ack}`);
	}
}

const writeRegister = (ctx: Ctx, register: number, value: number) =>
	send(ctx, hidFrame(REPORT_ID, packet(register, WRITE, le32(value))));
const readRegister = async (ctx: Ctx, register: number, what: string) =>
	readI32le(await request(ctx, packet(register, READ), what), 6);

const readSlot = async (ctx: Ctx) =>
	(await request(ctx, packet(SLOT, READ, [0x03]), 'KT Micro slot'))[6]!;
const selectSlot = (ctx: Ctx, slot: number) =>
	request(ctx, packet(SLOT, WRITE, [field(slot, 1, U8, 'slot')]), 'KT Micro slot switch');

export const ktmicroUsbHid: HidHandler<KtmicroHidOptions> = {
	id: 'ktmicro-usb-hid',
	transport: 'hid',
	codec: ktmicroCodec,
	bypassPreset: true,

	capabilities: (_transport, o) => ({
		canRead: true,
		canWrite: true,
		readsPreamp: hasPreamp(o),
		readsSlot: false,
		writesSlot: false,
		readsEnabled: o.enableRegister !== undefined,
		...(o.bandRegisters ? { bands: o.bandRegisters.length } : {}),
		needsBandCount: !o.bandRegisters,
		readsCurrentSlot: hasSlots(o),
		canEnable: hasSlots(o) || o.enableRegister !== undefined
	}),

	async pull(ctx, { bands }) {
		const filters: Filter[] = [];
		const count = bands ?? ctx.options.bandRegisters?.length ?? 0;
		for (let i = 0; i < count; i++) {
			const regs = ktmicroRegisters(ctx.options, i);
			const a = await request(ctx, packet(regs.freq, READ), `KT Micro band ${i}`);
			const b = await request(ctx, packet(regs.q, READ), `KT Micro band ${i} q`);
			filters.push(band(a, b, ctx.options));
		}
		if (!hasPreamp(ctx.options)) return { filters };
		const preamp = await request(ctx, packet(PREAMP, READ), 'KT Micro preamp');
		return { filters, preamp: readI8(preamp, 6) };
	},

	async push(ctx, request) {
		const { enableRegister, enableLast, frameDelay = 0, bandDelay = 0 } = ctx.options;
		const frames = ktmicroCodec.encode(request, ctx.options);
		if (enableRegister !== undefined && enableLast) {
			// The commit is the last frame: the switch goes in just before it.
			frames.splice(-1, 0, hidFrame(REPORT_ID, packet(enableRegister, WRITE, le32(1))));
		} else if (enableRegister !== undefined) {
			await writeRegister(ctx, enableRegister, 1);
		} else if (hasSlots(ctx.options) && (await readSlot(ctx)) === (ctx.bypass ?? 2)) {
			// Writes don't take while EQ is off: switch the custom slot on first.
			await selectSlot(ctx, ctx.options.customSlot ?? 3);
		}
		for (const [i, frame] of frames.entries()) {
			if (i > 0 && frameDelay > 0) await ctx.sleep(frameDelay);
			await send(ctx, frame);
			const endsBand = i % 2 === 1 && i < request.filters.length * 2;
			if (endsBand && bandDelay > 0) await ctx.sleep(bandDelay);
		}
		await ctx.sleep(1000);
		return { reconnect: false };
	},

	// The session calls each of the next three only where the capabilities above say it does
	// something: with preset slots, with an EQ switch register, with either.
	async currentSlot(ctx) {
		const slot = await readSlot(ctx);
		return slot === (ctx.bypass ?? 2) ? null : slot;
	},

	async eqEnabled(ctx) {
		return (await readRegister(ctx, ctx.options.enableRegister!, 'KT Micro EQ switch')) === 1;
	},

	async setEnabled(ctx, enabled, slot) {
		const register = ctx.options.enableRegister;
		if (register !== undefined) return writeRegister(ctx, register, enabled ? 1 : 0);
		await selectSlot(ctx, enabled ? (slot ?? ctx.options.customSlot ?? 3) : (ctx.bypass ?? 2));
	},

	controls: {
		// The KT0211L's DAC gain (register 0x3b, or `gainRegister`), as a step (1.5 dB each, 0 mutes) or, on some models, in dB: the
		// register holds minus ten times the dB.
		globalGain: {
			read: async (ctx) =>
				(await readRegister(ctx, gainRegister(ctx.options), 'KT Micro DAC gain')) & 0x0f,
			write: (ctx, value) => writeRegister(ctx, gainRegister(ctx.options), value)
		},
		globalGainDb: {
			read: async (ctx) =>
				0 - (await readRegister(ctx, gainRegister(ctx.options), 'KT Micro DAC gain')) / 10,
			write: (ctx, value) => writeRegister(ctx, gainRegister(ctx.options), Math.round(-value * 10))
		}
	}
};
