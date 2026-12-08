// Walkplay's CB1100AU devices (SchemeNo24), as Walkplay's web app (peq.szwalkplay.com, read
// 2026-12-08) drives them. Write-only: the device answers nothing but its preset tag. Not tried
// on a device.
//
// The whole EQ is one block: "EQ1#", u16 LE length (14 + 20·bands, what follows it),
// [0, bands, 4, 5, 1, bands, 0, 0], a gain as a linear factor in Q8.23 (s32 LE), then per
// band five s32 LE coefficients in Q4.27, in the order b0, b2, −a1, b1, −a2, and a CRC-16
// (polynomial 0x1021, start 0xFFFF, no reflection) of everything before it, u16 LE. The block
// goes out as nine reports on id 0xCB, each [index, 30 bytes], the rest zero, 10 ms apart: room
// for 12 bands. [1, tag, 0, 1, 0xFF] on the same report id then saves it under the preset tag
// ([1, tag, 0, 0, 0xFF] would apply it without saving); [0x80, 0, 0, 0, 0xFF] asks for the tag,
// answered as [0x80, tag]. The app also has [2, 0, 0, 1, 0xFF], its factory reset, never sent
// here.
//
// A band is on the wire as its coefficients alone: RBJ biquads normalized by a0, the angle
// π·f/48000 (a 96 kHz design, as `walkplay-hid`'s coefficients are), peaking, the shelves with
// alpha = sin/2Q, and true low-pass and high-pass sections, whose gain the app ignores. So the
// wire holds a response, not a band: a shelf at 0 dB is a peak at 0 dB, and a pass filter's gain
// is gone. `decode` gives a band that writes the same coefficients, on the grid below.
//
// The grid is this codec's choice, since coefficients have none of their own: whole Hz from 20,
// Q in hundredths up to 10 and gain in tenths of a dB up to ±18, over which Q4.27 keeps every
// band apart and `decode` finds it again. A low high shelf's b1 nears −2·10^(dB/20), past the
// field's −16 above 18 dB. The app's editor is narrower in gain (±10 dB).
//
// The block's gain is always unity, as the app sends it (its pre-gain slider is off for this
// scheme), so the write carries no preamp: whether the device takes it as one is not known.

import type { Filter, FilterType } from '@potatosalad775/eqcaps-core';
import { field, grid, I32, le16, le32, readI32le, readU16le } from '../bytes.ts';
import { BridgeError } from '../errors.ts';
import type { Codec, HidFrame, HidHandler, WireGrid, WriteState } from '../handler.ts';
import { decimals, hidFrame, hidRequest, refuseUncarried, sendFrame } from '../io.ts';

const REPORT_ID = 0xcb;
const REPORTS = 9;
const PAYLOAD = 30;
const HEADER = 18;
const MAX_BANDS = Math.floor((REPORTS * PAYLOAD - HEADER - 2) / 20);
const COEFF_Q = 2 ** 27;
const GAIN_Q = 2 ** 23;
/** The angle of a band is π·f/48000. */
const DESIGN_RATE = 96000;
const SAVE = 1;
const READ_TAG = 0x80;
/** The tag of a write that names no slot: Walkplay's "Custom". */
const CUSTOM = 101;
const REPORT_DELAY = 10;

// The app's order.
const TYPES: readonly FilterType[] = ['PK', 'HSC', 'LSC', 'HPQ', 'LPQ'];

const FREQ = [20, 20000] as const;
const Q = [10, 1000] as const;
const GAIN = [-180, 180] as const;

const WIRE: WireGrid = {
	freq: grid(1, FREQ),
	q: grid(100, Q),
	gain: grid(10, GAIN)
};

const angle = (freq: number) => (2 * Math.PI * freq) / DESIGN_RATE;

/** [b0, b2, −a1, b1, −a2] over a0, in the block's order. */
function coefficients({ type, freq, q, gain }: Filter): number[] {
	const A = Math.pow(10, gain / 40);
	const w = angle(freq);
	const sin = Math.sin(w);
	const cos = Math.cos(w);
	const alpha = sin / (2 * q);
	let b0: number, b1: number, b2: number, a0: number, a1: number, a2: number;
	if (type === 'LSC' || type === 'HSC') {
		const s = 2 * Math.sqrt(A) * alpha;
		const k = type === 'LSC' ? 1 : -1;
		b0 = A * (A + 1 - k * (A - 1) * cos + s);
		b1 = k * 2 * A * (A - 1 - k * (A + 1) * cos);
		b2 = A * (A + 1 - k * (A - 1) * cos - s);
		a0 = A + 1 + k * (A - 1) * cos + s;
		a1 = -k * 2 * (A - 1 + k * (A + 1) * cos);
		a2 = A + 1 + k * (A - 1) * cos - s;
	} else if (type === 'LPQ' || type === 'HPQ') {
		const k = type === 'LPQ' ? 1 : -1;
		b0 = (1 - k * cos) / 2;
		b1 = k * (1 - k * cos);
		b2 = b0;
		a0 = 1 + alpha;
		a1 = -2 * cos;
		a2 = 1 - alpha;
	} else {
		b0 = 1 + alpha * A;
		b1 = -2 * cos;
		b2 = 1 - alpha * A;
		a0 = 1 + alpha / A;
		a1 = -2 * cos;
		a2 = 1 - alpha / A;
	}
	return [b0 / a0, b2 / a0, -a1 / a0, b1 / a0, -a2 / a0];
}

/** A band's five coefficient words, each rounded onto Q4.27. */
function words(filter: Filter): number[] {
	if (!TYPES.includes(filter.type)) {
		throw new BridgeError(
			'unsupported-type',
			`walkplay-cb1100au-hid has no coefficients for type ${filter.type}`
		);
	}
	const band: Filter = {
		type: filter.type,
		freq: field(filter.freq, 1, FREQ, 'freq'),
		q: field(filter.q, 100, Q, 'q') / 100,
		// A pass filter has no gain (SPEC §5.3), and none is on the wire.
		gain:
			filter.type === 'LPQ' || filter.type === 'HPQ' ? 0 : field(filter.gain, 10, GAIN, 'gain') / 10
	};
	return coefficients(band).map((c) => field(c, COEFF_Q, I32, 'coefficient'));
}

function crc16(bytes: ArrayLike<number>, length: number): number {
	let crc = 0xffff;
	for (let i = 0; i < length; i++) {
		crc ^= bytes[i]! << 8;
		for (let bit = 0; bit < 8; bit++) {
			crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
		}
	}
	return crc;
}

const onGrid = (value: number, scale: number, range: readonly [number, number]) =>
	Number.isFinite(value) && value * scale >= range[0] - 0.5 && value * scale <= range[1] + 0.5;

/**
 * The band of `type` that five coefficient words would be, on the grid; undefined where they
 * can't be one. The gain is settled first, then the frequency, then Q, each from the parts of
 * the coefficients that hold it best at low frequencies.
 */
function candidate(type: 'PK' | 'LSC' | 'HSC', w: readonly number[]): Filter | undefined {
	const [b0, b2, a1, a2] = [w[0]! / COEFF_Q, w[1]! / COEFF_Q, -w[2]! / COEFF_Q, -w[4]! / COEFF_Q];
	// (b0 − b2) / (a0 − a2) is A² for a peak and A for a shelf.
	const ratio = (b0 - b2) / (1 - a2);
	if (!(ratio > 0)) return undefined;
	const gain = decimals((type === 'PK' ? 20 : 40) * Math.log10(ratio), 1);
	const A = Math.pow(10, gain / 40);
	let a0: number, cos: number, alpha: number;
	if (type === 'PK') {
		const x = (1 - a2) / (1 + a2);
		a0 = 1 + x;
		cos = (-a1 * a0) / 2;
		alpha = x * A;
	} else {
		const k = type === 'LSC' ? 1 : -1;
		a0 = (4 * A) / (((1 + a2) / 2) * (A + 1) + (k * (A - 1) * a1) / 2);
		// a0 + a1 + a2 is 4(1 − cos) for a low shelf and 4A(1 − cos) for a high one.
		cos = 1 - (a0 * (1 + a1 + a2)) / (type === 'LSC' ? 4 : 4 * A);
		alpha = (((1 - a2) / 2) * a0) / (2 * Math.sqrt(A));
	}
	if (!(cos > -1 && cos < 1)) return undefined;
	const freq = Math.round((2 * Math.asin(Math.sqrt((1 - cos) / 2)) * DESIGN_RATE) / (2 * Math.PI));
	const q = decimals(Math.sin(angle(freq)) / (2 * alpha), 2);
	if (!onGrid(freq, 1, FREQ) || !onGrid(q, 100, Q) || !onGrid(gain, 10, GAIN)) return undefined;
	return { type, freq, q, gain };
}

/** A pass filter has b0 = b2 and b1 = ±2·b0; no peak or shelf on the grid does. */
function passFilter(w: readonly number[]): Filter | undefined {
	if (w[0] !== w[1] || Math.abs(Math.abs(w[3]!) - 2 * w[0]!) > 1) return undefined;
	const [a1, a2] = [-w[2]! / COEFF_Q, -w[4]! / COEFF_Q];
	const alpha = (1 - a2) / (1 + a2);
	const cos = (-a1 * (1 + alpha)) / 2;
	const freq = Math.round(
		(Math.acos(Math.max(-1, Math.min(1, cos))) * DESIGN_RATE) / (2 * Math.PI)
	);
	const q = decimals(Math.sin(angle(freq)) / (2 * alpha), 2);
	if (!onGrid(freq, 1, FREQ) || !onGrid(q, 100, Q)) return undefined;
	return { type: w[3]! > 0 ? 'LPQ' : 'HPQ', freq, q, gain: 0 };
}

/** How far a band's own coefficient words are from `w`: 0 when it writes the same band. */
function distance(band: Filter, w: readonly number[]): number {
	try {
		return Math.max(...words(band).map((v, i) => Math.abs(v - w[i]!)));
	} catch {
		return Infinity;
	}
}

/**
 * The band five coefficient words write: the first of peak, low shelf and high shelf that
 * encodes to the same words, else the nearest of them, else null.
 */
function decodeBand(w: readonly number[]): Filter | null {
	const pass = passFilter(w);
	if (pass) return pass;
	let best: Filter | null = null;
	let least = Infinity;
	for (const type of ['PK', 'LSC', 'HSC'] as const) {
		const band = candidate(type, w);
		if (!band) continue;
		const d = distance(band, w);
		if (d === 0) return band;
		if (d < least) [best, least] = [band, d];
	}
	return best;
}

/** The block of an EQ: header, unity gain, coefficients and CRC. */
function block(filters: readonly Filter[]): Uint8Array {
	const n = filters.length;
	const bytes = [0x45, 0x51, 0x31, 0x23, ...le16(14 + 20 * n), 0, n, 4, 5, 1, n, 0, 0];
	bytes.push(...le32(GAIN_Q));
	for (const f of filters) for (const word of words(f)) bytes.push(...le32(word));
	bytes.push(...le16(crc16(bytes, bytes.length)));
	return Uint8Array.from(bytes);
}

export const walkplayCb1100auCodec: Codec<object, HidFrame> = {
	types: TYPES,
	wire: () => WIRE,
	encode(request) {
		refuseUncarried('walkplay-cb1100au-hid', request, WIRE, true);
		const { filters, slot = CUSTOM } = request;
		if (filters.length > MAX_BANDS) {
			throw new BridgeError(
				'invalid-request',
				`Walkplay CB1100AU: ${filters.length} bands, the nine reports hold ${MAX_BANDS}`
			);
		}
		if (!Number.isInteger(slot) || slot < 0 || slot > 0xff) {
			throw new BridgeError('invalid-request', `Walkplay CB1100AU: no preset tag ${slot}`);
		}
		const bytes = block(filters);
		const frames = Array.from({ length: REPORTS }, (_, index) => {
			const data = new Uint8Array(1 + PAYLOAD);
			data[0] = index;
			data.set(bytes.subarray(index * PAYLOAD, (index + 1) * PAYLOAD), 1);
			return hidFrame(REPORT_ID, data);
		});
		return [...frames, hidFrame(REPORT_ID, [SAVE, slot, 0, 1, 0xff])];
	},
	decode(frames) {
		const bytes = new Uint8Array(REPORTS * PAYLOAD);
		const state: WriteState = { filters: [] };
		for (const { data } of frames) {
			if (data.length === 1 + PAYLOAD && data[0]! < REPORTS) {
				bytes.set(data.subarray(1), data[0]! * PAYLOAD);
			} else if (data[0] === SAVE && data.length === 5) state.slot = data[1]!;
		}
		const n = (readU16le(bytes, 4) - 14) / 20;
		const end = HEADER + 20 * n;
		if (
			String.fromCharCode(...bytes.subarray(0, 4)) !== 'EQ1#' ||
			n !== bytes[7] ||
			n > MAX_BANDS ||
			readU16le(bytes, end) !== crc16(bytes, end)
		) {
			throw new BridgeError('bad-response', 'Walkplay CB1100AU: not a whole EQ block');
		}
		for (let band = 0; band < n; band++) {
			const at = HEADER + 20 * band;
			state.filters.push(
				decodeBand(Array.from({ length: 5 }, (_, i) => readI32le(bytes, at + 4 * i)))
			);
		}
		return state;
	}
};

export const walkplayCb1100auHid: HidHandler = {
	id: 'walkplay-cb1100au-hid',
	transport: 'hid',
	codec: walkplayCb1100auCodec,

	capabilities: () => ({
		canRead: false,
		canWrite: true,
		readsPreamp: false,
		readsSlot: false,
		writesSlot: true,
		needsBandCount: false
	}),

	async pull() {
		throw new BridgeError('unsupported', 'Walkplay CB1100AU: the protocol has no EQ read');
	},

	async push(ctx, request) {
		const frames = walkplayCb1100auCodec.encode(request, {});
		for (const [i, frame] of frames.entries()) {
			await sendFrame(ctx.transport, frame);
			// As the app: 10 ms between the block's reports, the save right after the last.
			if (i < REPORTS - 1) await ctx.sleep(REPORT_DELAY);
		}
		return { reconnect: false };
	},

	/** The tag of the preset the device holds: the one its last save named. */
	async currentSlot(ctx) {
		const answer = await hidRequest(
			ctx.transport,
			REPORT_ID,
			[READ_TAG, 0, 0, 0, 0xff],
			(d) => d[0] === READ_TAG,
			1000,
			'Walkplay CB1100AU preset tag'
		);
		const tag = answer[1];
		if (tag === undefined) {
			throw new BridgeError('bad-response', 'Walkplay CB1100AU: short tag answer');
		}
		return tag;
	}
};
