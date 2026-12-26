// Walkplay's own protocol for USB DACs and dongles ("CB" chips), as its web app
// (peq.szwalkplay.com) writes it. The app writes the same bytes for schemes 11, 13, 15, 16, 18, 20,
// 21 and 25 (compared 2026-12-24), so one handler serves them all. What differs is the app of the
// brand that sells the device, and those differences are options.
//
// Report 0x4B; requests [0x80 read | 0x01 write, <cmd>, …]. A band write (cmd 0x09) carries the
// band twice: as Q2.30 biquad coefficients at 96 kHz (bytes 7–26), and as metadata from byte 27:
// freq u16 LE, q u16 LE ×256, gain s16 LE ×256, type, pre-gain s8 dB, slot. Reads answer in the
// same layout.
//
// Which half a device filters by differs. The CrinEar Protocol Micro (SchemeNo11, firmware 0.2)
// uses the coefficients alone and runs them at 93.75 kHz, so a band lands 2.34% low (measured
// 2026-12-24); the codec doesn't correct for it (D39). The Protocol Max (SchemeNo16) uses the
// metadata: it played true shelves while it was sent peaking coefficients (docs/plans/walkplay.md).
//
// Peaking, low-pass and high-pass coefficients are Walkplay's web app's, bit for bit (2026-12-24).
// Its shelves are broken, so they differ here (D50): the app sends every low shelf with the slope
// 0.8, whatever the band's Q, and a high shelf clipped, with a cut as an inverted boost. Both
// shelves here take the band's Q as the app's own graph does (alpha = sin(w0) / 2Q). Q2.30 can't
// hold most boosted high shelves, and those wrap.
//
// Pre-gain: cmd 0x03, s8 dB; it acts at once and needs nothing after it. A write is the pre-gain,
// the bands with the pre-gain in byte 34, [1,0x0A,4,0,0,FF,FF] (apply), and a second later
// [1,0x01,0] (save to flash). The save comes last so that it covers the pre-gain. The Protocol
// Micro ignores byte 34. NICEHCK's app sends the pre-gain after the save, then [1,0x04]
// (`micGainDone`), 32 ms apart; Tanchjim's sends it between the bands and the apply and leaves byte
// 34 at 0 (`preampWithBands`), 400 ms apart (`frameDelay`). [1,5,…] and [1,0x17,0] are Walkplay's
// factory reset and reset a Tanchjim Space II's DAC settings: never send them. A push then reads
// its bands back and sends a lost one again.
//
// Kiwi Ears' web EQ edits a SpaceTouch SPV4040B in place (`editInPlace`): it reads the chip (0x0E),
// the gain and every band, sends only the bands that change, each as the block it read (33 bytes
// from byte 3, and 33 in byte 2) with new coefficients, frequency, Q and gain, then the apply, and
// reads everything back before it lets the user save. Its gain is s16 LE ×256 dB, in half dB.
//
// Firmware (0x0C) and the device controls come from NICEHCK's web app (app.nicehck.cn), which
// drives its Walkplay devices with the same requests: the version is ASCII from byte 3; a control
// is one byte at byte 3 of its answer, except the mic gain (0x02) and the per-channel gain (0x16,
// channel at byte 3), which are written as s16 LE ×256 dB. The device holds the mic gain on a
// grid of its own and rounds what it's sent onto it (the CrinEar Protocol Micro: 1.5 dB from -15
// to +15). Walkplay's own app (peq.szwalkplay.com) sends its whole-dB slider value + 0.5 (low
// byte 0x80); NICEHCK's sends a mic gain write with [1,0x04] after it (`micGainDone`), Walkplay's
// sends nothing. The device only overwrites the bytes it fills in an answer: a 0x16 answer
// carries the whole dB at byte 5 and leaves byte 4 as it was (PureAural,
// test/recordings/2026-10-28-nicehck-pureaural.json).

import type { Filter } from '@potatosalad775/eqcaps-core';
import { coefficientBytes, rbjBiquad } from '../biquad.ts';
import {
	field,
	grid,
	I16,
	I8,
	le16,
	readI16le,
	readI32le,
	readI8,
	readU16le,
	readU32le,
	U8
} from '../bytes.ts';
import { BridgeError } from '../errors.ts';
import type {
	Biquad,
	Codec,
	HandlerContext,
	HandlerControl,
	HidFrame,
	HidHandler,
	PushRequest,
	WriteState
} from '../handler.ts';
import { hidFrame, hidRequest, sendFrame, typeCodes } from '../io.ts';
import type { HidTransport } from '../transport.ts';

export interface WalkplayHidOptions {
	/** Slot byte of a write that names no slot. Default 101 ("Custom"). */
	defaultSlot?: number;
	/**
	 * Ignored, and still accepted so profiles published with it load. It said whether [1,1,0,…]
	 * turned the EQ off; no Walkplay device has an EQ switch (`canEnable` is false).
	 */
	enableCommand?: boolean;
	/**
	 * Whether [1,0x04] follows a mic gain write and a push's pre-gain, which then goes after the
	 * save, as in NICEHCK's app. Default false, as in Walkplay's app (peq.szwalkplay.com), which
	 * sends nothing after either.
	 */
	micGainDone?: boolean;
	/**
	 * What follows a control write, by control id: `done` is [1,0x04], `save` the apply and save
	 * of an EQ write. Tanchjim's app follows a volume write with [1,0x04] and a mic gain write
	 * with the apply and save. A control not listed is followed by nothing, as in Walkplay's app.
	 */
	afterControl?: Readonly<Record<string, 'done' | 'save'>>;
	/**
	 * Whether a push sends the pre-gain right after the bands, before the apply and save, and 0 in
	 * each band's pre-gain byte, as Tanchjim's app does. Default false: before the bands, and in
	 * each of them.
	 */
	preampWithBands?: boolean;
	/**
	 * Milliseconds after every frame of a push. Default none but the second Walkplay's app waits
	 * before the save.
	 */
	frameDelay?: number;
	/**
	 * Whether a push edits the bands the device holds, as Kiwi Ears' app does on a SpaceTouch
	 * SPV4040B: only what changes is sent, a band keeps its pre-gain and preset bytes, the pre-gain
	 * goes in fractions of a dB, and the save follows a read-back that agrees, after which the
	 * device is to be reconnected. A device that holds a band that isn't peaking is refused. The
	 * other write options don't apply. Default false.
	 */
	editInPlace?: boolean;
	/** With `editInPlace`: the chip id (0x0E, u32 LE) a push needs; another chip is refused. */
	chipId?: number;
}

const REPORT_ID = 0x4b;
const READ = 0x80;
const WRITE = 0x01;
const BAND = 0x09;
const PREAMP = 0x03;
const MIC_GAIN = 0x02;
const DAC_DONE = 0x04;
const FIRMWARE = 0x0c;
const CHIP = 0x0e;
/**
 * Every read is sent again this often until it's answered: the PureAural drops requests while
 * it's busy, for up to about 250 ms after a work mode switch and about 50 ms after [1,0x04].
 */
const RESEND_MS = 150;
const CHANNEL_GAIN = 0x16;
const APPLY = [WRITE, 0x0a, 0x04, 0x00, 0x00, 0xff, 0xff];
const SAVE = [WRITE, 0x01, 0x00];
/** How long Walkplay's app waits between the apply and the save. */
const SAVE_DELAY_MS = 1000;
/** `editInPlace`: every report's size, the size of a band's block, and the wait between reports. */
const REPORT_SIZE = 63;
const BLOCK_SIZE = 33;
const BLOCK = [3, 3 + BLOCK_SIZE] as const;
const IN_PLACE_DELAY_MS = 60;
/** What `afterControl` sends after a control write. */
const AFTER_CONTROL: Record<'done' | 'save', number[][]> = {
	done: [[WRITE, DAC_DONE]],
	save: [APPLY, SAVE]
};

export const WALKPLAY_TYPES = typeCodes('walkplay', { PK: 2, LSC: 1, HSC: 3, LPQ: 4, HPQ: 5 });

/** The band of a read answer or write frame; null for an unset band. */
export function decodeWalkplayBand(d: ArrayLike<number>): Filter | null {
	const freq = readU16le(d, 27);
	const q = readU16le(d, 29);
	if (freq === 0 || freq === 0xffff || q === 0) return null;
	return {
		type: WALKPLAY_TYPES.decode(d[33] ?? 0),
		freq,
		q: q / 256,
		gain: readI16le(d, 31) / 256
	};
}

/** 0 and 0xFFFF in freq, and 0 in q, read back as an unset band. */
const FREQ = [1, 0xfffe] as const;
const Q = [1, 0xffff] as const;

/** The rate the coefficients are designed for, in Hz, and their scale. */
const DESIGN_RATE = 96000;
const Q30 = 2 ** 30;

/** [b0, b1, b2, −a1, −a2] of `filter`, in Q2.30. */
function coefficients({ type, q, gain }: Filter, freq: number): number[] {
	const w = (2 * Math.PI * freq) / DESIGN_RATE;
	return q30(rbjBiquad(type, w, Math.sin(w) / (2 * q), gain));
}

const q30 = ([b0, b1, b2, a1, a2]: Biquad) =>
	[b0, b1, b2, -a1, -a2].map((c) => Math.round(c * Q30));

/** The coefficients of a read answer or write frame, as they are, an unset band's too. */
export function decodeWalkplayCoefficients(d: ArrayLike<number>): Biquad {
	const at = (i: number) => readI32le(d, 7 + 4 * i) / Q30;
	// 0 - x, not -x, which makes a stored 0 a -0.
	return [at(0), at(1), at(2), 0 - at(3), 0 - at(4)];
}

/**
 * The band write (cmd 0x09) of `filter` to band `index`, tagged with preset `slot` and the
 * pre-gain the device is to have. `stored` are the coefficients to send in place of the filter's.
 */
export function encodeWalkplayBand(
	index: number,
	filter: Filter,
	slot: number,
	preamp = 0,
	stored?: Biquad
): number[] {
	const freq = field(filter.freq, 1, FREQ, 'freq');
	const type = WALKPLAY_TYPES.encode(filter.type);
	return [
		WRITE,
		BAND,
		0x18,
		0x00,
		field(index, 1, U8, 'band index'),
		0x00,
		0x00,
		...coefficientBytes(stored ? q30(stored) : coefficients(filter, freq)),
		...le16(freq),
		...le16(field(filter.q, 256, Q, 'q')),
		...le16(field(filter.gain, 256, I16, 'gain') & 0xffff),
		type,
		field(preamp, 1, I8, 'preamp') & 0xff,
		field(slot, 1, U8, 'slot'),
		0x00
	];
}

/** "1.6" from the 0x0C answer: the digits and dots of the ASCII from byte 3, up to a 0 byte. */
export function decodeWalkplayFirmware(d: ArrayLike<number>): string | null {
	if (d.length < 4 || d[0] !== READ || d[1] !== FIRMWARE) return null;
	// The device leaves the rest of its answer buffer as it was, so the version ends at the first
	// byte that isn't printable ASCII. Byte 2 is left over too, not a length.
	let version = '';
	for (let i = 3; i < d.length && d[i]! >= 0x20 && d[i]! < 0x7f; i++) {
		const c = String.fromCharCode(d[i]!);
		if (/[0-9.]/.test(c)) version += c;
	}
	return version || null;
}

/** The pre-gain of an answer or write: the whole dB, or with `editInPlace` its fraction too. */
const decodePreamp = (d: ArrayLike<number>, o: WalkplayHidOptions) =>
	o.editInPlace ? readI16le(d, 3) / 256 : readI8(d, 4);

/** The frames of a push. `held` is the pre-gain the device has, for a push that sets none. */
function writeFrames(
	{ filters, preamp, slot, save, coefficients: stored }: PushRequest,
	o: WalkplayHidOptions,
	held = 0
): HidFrame[] {
	if (stored && (stored.sampleRate !== DESIGN_RATE || stored.bands.length !== filters.length)) {
		throw new BridgeError(
			'invalid-request',
			`Walkplay: coefficients go out one per band, designed for ${DESIGN_RATE} Hz`
		);
	}
	if (o.editInPlace) {
		if (slot !== undefined) {
			throw new BridgeError('invalid-request', 'Walkplay: a band edited in place keeps its preset');
		}
		return [
			...(preamp === undefined
				? []
				: [[WRITE, PREAMP, 0x02, ...le16(field(preamp, 256, I16, 'preamp') & 0xffff)]]),
			...filters.map((f, i) => {
				// The coefficients are of the values the device is told, not of the ones asked for.
				const told = { ...f, q: Math.round(f.q * 256) / 256, gain: Math.round(f.gain * 256) / 256 };
				const d = encodeWalkplayBand(i, told, 0, 0, stored?.bands[i]);
				d[2] = BLOCK_SIZE;
				return d;
			}),
			APPLY,
			...(save === false ? [] : [SAVE])
		].map((d) => hidFrame(REPORT_ID, d));
	}
	const slotByte = field(slot ?? o.defaultSlot ?? 101, 1, U8, 'slot');
	const inBands = o.preampWithBands ? 0 : (preamp ?? held);
	const bands = filters.map((f, i) =>
		encodeWalkplayBand(i, f, slotByte, inBands, stored?.bands[i])
	);
	const pre =
		preamp === undefined
			? []
			: [[WRITE, PREAMP, 0x02, 0x00, field(preamp, 1, I8, 'preamp') & 0xff]];
	const ordered = o.preampWithBands
		? [...bands, ...pre, APPLY, SAVE]
		: o.micGainDone
			? [...bands, APPLY, SAVE, ...pre, ...(pre.length ? [[WRITE, DAC_DONE]] : [])]
			: [...pre, ...bands, APPLY, SAVE];
	const kept = save === false ? ordered.filter((d) => d !== SAVE) : ordered;
	return kept.map((d) => hidFrame(REPORT_ID, d));
}

export const walkplayHidCodec: Codec<WalkplayHidOptions, HidFrame> = {
	types: WALKPLAY_TYPES.types,
	wire: (o) => ({
		freq: grid(1, FREQ),
		q: grid(256, Q),
		gain: grid(256, I16),
		preamp: o.editInPlace ? grid(256, I16) : grid(1, I8)
	}),
	encode: (request, o) => writeFrames(request, o),
	decode(frames, o) {
		const state: WriteState = { filters: [] };
		for (const { data: d } of frames) {
			if (d[0] !== WRITE) continue;
			if (d[1] === BAND) {
				state.filters[d[4]!] = decodeWalkplayBand(d);
				if (!o.editInPlace) state.slot = d[35]!;
			} else if (d[1] === PREAMP) state.preamp = decodePreamp(d, o);
		}
		return state;
	}
};

type Ctx = HandlerContext<HidTransport, WalkplayHidOptions>;

const send = (ctx: Ctx, bytes: number[]) =>
	ctx.transport.sendReport(REPORT_ID, Uint8Array.from(bytes));

/** A request as it goes out: padded to the report with `editInPlace`, as Kiwi Ears' app sends it. */
const sized = (o: WalkplayHidOptions, bytes: ArrayLike<number>) => {
	const out = new Uint8Array(o.editInPlace ? REPORT_SIZE : bytes.length);
	out.set(Array.from(bytes));
	return out;
};

/** The read of band `index`. */
const bandRequest = (o: WalkplayHidOptions, index: number) =>
	sized(o, [READ, BAND, o.editInPlace ? 0x04 : 0x00, 0x00, index, 0x00]);

/** Sends the read [0x80, cmd, …rest] and returns the answer that repeats [0x80, cmd]. */
const ask = (ctx: Ctx, cmd: number, rest: number[] = [], also = (_d: Uint8Array) => true) =>
	hidRequest(
		ctx.transport,
		REPORT_ID,
		sized(ctx.options, [READ, cmd, ...rest]),
		(d) => d[0] === READ && d[1] === cmd && also(d),
		1000,
		`Walkplay 0x${cmd.toString(16)}`,
		RESEND_MS
	);

/**
 * Each control's command, and how its value is carried: one byte, or s16 LE ×256 dB (`db`).
 * `channel` addresses one channel of 0x16. `inverted` is a toggle the device holds as 0 on, 1 off.
 */
export const WALKPLAY_CONTROL_COMMANDS: Readonly<
	Record<string, { cmd: number; db?: true; channel?: number; inverted?: true }>
> = {
	dacFilter: { cmd: 0x11 },
	gainLevel: { cmd: 0x19 },
	workMode: { cmd: 0x1d },
	volume: { cmd: 0x85 },
	// Tanchjim's app (Space II, Space Pro, Space Pro AT).
	dre: { cmd: 0x32, inverted: true },
	micGain: { cmd: MIC_GAIN, db: true },
	leftGain: { cmd: CHANNEL_GAIN, db: true, channel: 0 },
	rightGain: { cmd: CHANNEL_GAIN, db: true, channel: 1 }
};

/** The write frame for a control (report id stripped): [0x01, cmd, length, (channel), value]. */
export function encodeWalkplayControl(id: string, value: number): number[] {
	const c = WALKPLAY_CONTROL_COMMANDS[id];
	if (!c) throw new BridgeError('invalid-request', `Walkplay: no control ${id}`);
	const lead = c.channel === undefined ? [] : [c.channel];
	const data = c.db
		? le16(field(value, 256, I16, id) & 0xffff)
		: [field(c.inverted ? 1 - value : value, 1, U8, 'control value')];
	// 0x16 always says 4, as in its read; the others say how many bytes follow.
	const length = c.channel === undefined ? data.length : 4;
	return [WRITE, c.cmd, length, ...lead, ...data];
}

function control(id: string): HandlerControl<HidTransport, WalkplayHidOptions> {
	const c = WALKPLAY_CONTROL_COMMANDS[id]!;
	const channel = c.channel;
	// The value follows the channel byte (3) where there is one.
	const at = channel === undefined ? 3 : 4;
	return {
		async read(ctx) {
			const d =
				channel === undefined
					? await ask(ctx, c.cmd)
					: await ask(ctx, c.cmd, [4, channel], (a) => a[3] === channel);
			if (d.length < at + (c.db ? 2 : 1)) {
				throw new BridgeError('bad-response', `Walkplay: short answer to ${id}`);
			}
			// A 0x16 answer sets only the whole dB (byte 5); byte 4 is left from an earlier answer.
			if (channel !== undefined) return readI8(d, at + 1);
			if (c.inverted) return d[at] === 0 ? 1 : 0;
			return c.db ? readI16le(d, at) / 256 : d[at]!;
		},
		async write(ctx, value) {
			await send(ctx, encodeWalkplayControl(id, value));
			const after =
				ctx.options.afterControl?.[id] ??
				(c.cmd === MIC_GAIN && ctx.options.micGainDone ? 'done' : undefined);
			const frames = after ? AFTER_CONTROL[after] : [];
			for (const frame of frames) {
				await ctx.sleep(ctx.options.frameDelay ?? 20);
				await send(ctx, frame);
			}
			await ctx.sleep(30);
		}
	};
}

/** Band `index` as the device reads it back; undefined if it doesn't answer. */
async function readBand(ctx: HandlerContext<HidTransport, WalkplayHidOptions>, index: number) {
	try {
		const answer = await hidRequest(
			ctx.transport,
			REPORT_ID,
			bandRequest(ctx.options, index),
			(d) => d[1] === BAND && d[4] === index && d.length >= 34,
			600,
			`Walkplay band ${index}`,
			RESEND_MS
		);
		return decodeWalkplayBand(answer);
	} catch (error) {
		ctx.log(`Walkplay: band ${index} not read back (${String(error)})`);
		return undefined;
	}
}

const sameBand = (a: Filter | null, b: Filter | null) =>
	a === b ||
	(a !== null &&
		b !== null &&
		a.type === b.type &&
		a.freq === b.freq &&
		a.q === b.q &&
		a.gain === b.gain);

/**
 * The band frames the device didn't take, from reading each back. A PureAural lost the first
 * band write after it had been idle for some minutes, and once just after a replug. If a band
 * isn't read back, the rest aren't checked and count as taken: a device that doesn't answer reads
 * is written to as before.
 */
async function untaken(ctx: HandlerContext<HidTransport, WalkplayHidOptions>, frames: HidFrame[]) {
	const out: HidFrame[] = [];
	for (const frame of frames) {
		if (frame.data[1] !== BAND) continue;
		const read = await readBand(ctx, frame.data[4]!);
		if (read === undefined) break;
		if (!sameBand(read, decodeWalkplayBand(frame.data))) out.push(frame);
	}
	return out;
}

async function sendFrames(ctx: Ctx, frames: readonly HidFrame[]) {
	const { frameDelay } = ctx.options;
	for (const frame of frames) {
		const save = frame.data[1] === SAVE[1];
		if (save && frameDelay === undefined) await ctx.sleep(SAVE_DELAY_MS);
		// One at a time: a Protocol Micro lost bands that were sent without waiting for the last.
		await sendFrame(ctx.transport, frame);
		if (frameDelay) await ctx.sleep(frameDelay);
		else if (save) await ctx.sleep(50);
	}
}

/** The pre-gain the device has; undefined if it doesn't answer. */
async function readPreamp(ctx: Ctx): Promise<number | undefined> {
	try {
		return decodePreamp(await ask(ctx, PREAMP, [0x00]), ctx.options);
	} catch (error) {
		ctx.log(`Walkplay: no preamp (${String(error)})`);
		return undefined;
	}
}

/** What the device holds: the pre-gain and the first `count` bands' answers, as they came. */
async function readHeld(ctx: Ctx, count: number) {
	const preamp = decodePreamp(await ask(ctx, PREAMP), ctx.options);
	const bands: Uint8Array[] = [];
	for (let i = 0; i < count; i++) {
		await ctx.sleep(IN_PLACE_DELAY_MS);
		bands.push(
			await hidRequest(
				ctx.transport,
				REPORT_ID,
				bandRequest(ctx.options, i),
				(d) => d[0] === READ && d[1] === BAND && d[4] === i && d.length >= BLOCK[1],
				2000,
				`Walkplay band ${i}`,
				RESEND_MS
			)
		);
	}
	return { preamp, bands };
}

const sameBlock = (a: Uint8Array, b: Uint8Array) =>
	a.subarray(...BLOCK).every((v, i) => v === b[BLOCK[0] + i]);

/**
 * A push with `editInPlace`. Nothing is sent before everything is read and checked, nothing is sent
 * twice, and nothing is saved unless the device reads back as it was told.
 */
async function pushInPlace(ctx: Ctx, request: PushRequest) {
	const { chipId } = ctx.options;
	const frames = writeFrames(request, ctx.options);
	const count = request.filters.length;
	if (chipId !== undefined) {
		const chip = readU32le(await ask(ctx, CHIP), 3);
		if (chip !== chipId) {
			const name = (id: number) => `0x${id.toString(16).padStart(8, '0')}`;
			throw new BridgeError(
				'unsupported',
				`Walkplay: the chip is ${name(chip)}, and only ${name(chipId)} is written to`
			);
		}
		await ctx.sleep(IN_PLACE_DELAY_MS);
	}
	const held = await readHeld(ctx, count);
	const preamp = request.preamp === undefined ? held.preamp : wirePreamp(request.preamp);
	const wanted = frames
		.filter((f) => f.data[1] === BAND)
		.map(({ data }, i) => {
			const was = held.bands[i]!;
			const f = request.filters[i]!;
			const peaking = WALKPLAY_TYPES.encode('PK');
			if (data[33] !== peaking || was[33] !== peaking || !decodeWalkplayBand(was)) {
				throw new BridgeError(
					'unsupported',
					`Walkplay: band ${i} can't be edited: only a peaking band can, into a peaking band`
				);
			}
			// Coefficients the wire can't hold wrap, so they don't read back as computed.
			if (
				!request.coefficients &&
				coefficients(decodeWalkplayBand(data)!, readU16le(data, 27)).some((c) => c !== (c | 0))
			) {
				throw new BridgeError(
					'unrepresentable',
					`Walkplay: band ${i} (${f.freq} Hz, Q ${f.q}, ${f.gain} dB) has a coefficient past Q2.30`
				);
			}
			const edited = sized(ctx.options, data);
			for (const at of [3, 5, 6, 34, 35]) edited[at] = was[at]!;
			return edited;
		});
	const changed = wanted.filter((d, i) => !sameBlock(d, held.bands[i]!));
	const out = async (data: ArrayLike<number>) => {
		await ctx.sleep(IN_PLACE_DELAY_MS);
		await ctx.transport.sendReport(REPORT_ID, sized(ctx.options, data));
	};
	if (preamp !== held.preamp) await out(frames.find((f) => f.data[1] === PREAMP)!.data);
	for (const d of changed) await out(d);
	if (changed.length) await out(APPLY);
	await ctx.sleep(IN_PLACE_DELAY_MS);
	const now = await readHeld(ctx, count);
	const wrong = [
		...(now.preamp === preamp ? [] : [`the pre-gain (${now.preamp} dB, not ${preamp})`]),
		...wanted.flatMap((d, i) => (sameBlock(d, now.bands[i]!) ? [] : [`band ${i}`]))
	];
	if (wrong.length) {
		throw new BridgeError('rejected', `Walkplay: ${wrong.join(', ')} not taken; nothing was saved`);
	}
	if (request.save === false) return { reconnect: false };
	await out(SAVE);
	return { reconnect: true };
}

/** The pre-gain the device is told for `preamp`. */
const wirePreamp = (preamp: number) => field(preamp, 256, I16, 'preamp') / 256;

export const walkplayHid: HidHandler<WalkplayHidOptions> = {
	id: 'walkplay-hid',
	transport: 'hid',
	codec: walkplayHidCodec,

	capabilities: (_transport, o) => ({
		canRead: true,
		canWrite: true,
		readsPreamp: true,
		readsSlot: false,
		writesSlot: !o.editInPlace,
		// A Protocol Micro plays a write once it is applied, without the save (2026-12-24).
		writesUnsaved: true,
		writesCoefficients: true,
		needsBandCount: true
		// Walkplay's app (peq.szwalkplay.com) and NICEHCK's have no EQ switch. devicePEQ's off,
		// [1,1,0,…], is their Save, and left the EQ on on a NICEHCK PureAural and a CrinEar
		// Protocol Micro.
	}),

	async pull(ctx, { bands = 0 }) {
		const filters: (Filter | null)[] = [];
		const biquads: Biquad[] = [];
		for (let i = 0; i < bands; i++) {
			if (ctx.options.editInPlace) await ctx.sleep(IN_PLACE_DELAY_MS);
			const answer = await hidRequest(
				ctx.transport,
				REPORT_ID,
				bandRequest(ctx.options, i),
				(d) => d[1] === BAND && d[4] === i && d.length >= 34,
				2000,
				`Walkplay band ${i}`,
				RESEND_MS
			);
			filters.push(decodeWalkplayBand(answer));
			biquads.push(decodeWalkplayCoefficients(answer));
		}
		const preamp = await readPreamp(ctx);
		return {
			filters,
			...(preamp === undefined ? {} : { preamp }),
			coefficients: { sampleRate: DESIGN_RATE, bands: biquads }
		};
	},

	async push(ctx, request) {
		if (ctx.options.editInPlace) return pushInPlace(ctx, request);
		const known = request.preamp !== undefined || ctx.options.preampWithBands;
		const frames = writeFrames(request, ctx.options, known ? undefined : await readPreamp(ctx));
		await sendFrames(ctx, frames);
		// A band the device lost is sent again with the commit, once.
		const commit = frames.filter((f) => f.data[1] !== BAND);
		let lost = await untaken(ctx, frames);
		if (lost.length) {
			ctx.log(`Walkplay: band(s) ${lost.map((f) => f.data[4]).join(', ')} not taken, sent again`);
			await sendFrames(ctx, [...lost, ...commit]);
			lost = await untaken(ctx, lost);
		}
		if (lost.length) {
			throw new BridgeError(
				'rejected',
				`Walkplay: band(s) ${lost.map((f) => f.data[4]).join(', ')} not taken`
			);
		}
		return { reconnect: false };
	},

	async currentSlot(ctx) {
		const answer = await hidRequest(
			ctx.transport,
			REPORT_ID,
			[READ, BAND, 0x00],
			(d) => d[1] === BAND,
			2000,
			'Walkplay slot',
			RESEND_MS
		);
		// Byte 36 of the full report; the transport strips the report id.
		const slot = answer[35];
		if (slot === undefined) throw new BridgeError('bad-response', 'Walkplay: short slot answer');
		return slot;
	},

	async firmware(ctx) {
		return decodeWalkplayFirmware(await ask(ctx, FIRMWARE, [0x00]));
	},

	controls: Object.fromEntries(
		Object.keys(WALKPLAY_CONTROL_COMMANDS).map((id) => [id, control(id)])
	)
};
