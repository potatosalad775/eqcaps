// Walkplay's CX31993 devices (SchemeNo27), as Walkplay's web app (peq.szwalkplay.com, read
// 2026-12-17) drives them. A Conexant chip, but not on `conexant-usb-hid`'s frames. Write-only:
// the app never reads the EQ back. Not tried on a device.
//
// A frame is 61 bytes on report id 1: [0, count (u16 LE), 0x40 (u16 LE), 0x8E4A6800 (u32 LE),
// u32 LE words…], the count being that of the words after the fixed one, the rest zero. The words
// of a band are [2, 5 (48 kHz), band from 1, shift + 2, b0, b1, b2, −a1, −a2]; [3] alone saves to
// flash, a second after the bands. Command 0x41 is the app's microphone EQ, not sent here.
//
// A coefficient is 24 bits, scaled by 2^(23 − shift), where 2^shift is the least power of two
// above the largest of the five. The app tries each of the five rounded down and up, 32 ways, and
// keeps the stable one whose response is nearest the design at three frequencies; so does this
// codec, since rounding each to its nearest can leave a low band off, or unstable. A band with no
// stable rounding the app leaves out without a word; here it is refused.
//
// The design is an RBJ biquad at 48 kHz, Q and gain first rounded to 1/256. The peak's alpha is
// the cookbook's bandwidth form, with the bandwidth its Q has in the analog prototype; the others
// have sin/2Q. A peak or shelf at 0 dB goes out flat, its frequency and Q gone. A pass filter has
// no gain (SPEC §5.3), so its design is at 0 dB; the app would scale it by the band's gain.
//
// So the wire holds a response, not a band: `decode` gives a band that writes the same words, on
// the grid below (whole Hz from 20, Q and gain in 256ths). The app's editor is narrower in gain
// (±10 dB).

import type { Filter, FilterType } from '@potatosalad775/eqcaps-core';
import { rbjBiquad } from '../biquad.ts';
import { field, grid, le16, le32, readI32le, readU16le, readU32le } from '../bytes.ts';
import { BridgeError } from '../errors.ts';
import type { Codec, HidFrame, HidHandler, WireGrid, WriteState } from '../handler.ts';
import { hidFrame, refuseUncarried, sendFrame } from '../io.ts';

const REPORT_ID = 0x01;
const SIZE = 61;
const EQ = 0x40;
const MODULE = 0x8e4a6800;
const SET = 2;
const SAVE = 3;
const RATE = 48000;
const RATE_INDEX = 5;
const BANDS = 9;
const SAVE_DELAY = 1000;
/** Where a frame's words start. */
const WORDS = 9;
const MAX_COEFF = 2 ** 23 - 1;

// The app's order.
const TYPES: readonly FilterType[] = ['PK', 'HSC', 'LSC', 'HPQ', 'LPQ'];

const FREQ = [20, 20000] as const;
const Q = [26, 2560] as const;
const GAIN = [-18 * 256, 18 * 256] as const;

const WIRE: WireGrid = {
	freq: grid(1, FREQ),
	q: grid(256, Q),
	gain: grid(256, GAIN)
};

/** b0, b1, b2, a1, a2, over a0. */
type Biquad = readonly [number, number, number, number, number];

/** A band as the wire has it: coefficients as integers over 2^(23 − shift), a1 and a2 negated. */
interface Words {
	shift: number;
	coeffs: readonly number[];
}

const FLAT: Words = { shift: 1, coeffs: [2 ** 22, 0, 0, 0, 0] };

const angle = (freq: number) => (2 * Math.PI * freq) / RATE;
const isPass = (type: FilterType) => type === 'LPQ' || type === 'HPQ';

function design({ type, freq, q, gain }: Filter): Biquad {
	const w = angle(freq);
	const sin = Math.sin(w);
	const alpha =
		type === 'PK' ? sin * Math.sinh((Math.asinh(1 / (2 * q)) * w) / sin) : sin / (2 * q);
	return rbjBiquad(type, w, alpha, gain);
}

/** The level of a biquad at the angle `w`, in dB; ±1000 where it has a zero or a pole there. */
function level([b0, b1, b2, a1, a2]: Biquad, w: number): number {
	const [c1, c2, s1, s2] = [Math.cos(w), Math.cos(2 * w), Math.sin(w), Math.sin(2 * w)];
	const num = (b0 + b1 * c1 + b2 * c2) ** 2 + (b1 * s1 + b2 * s2) ** 2;
	const den = (1 + a1 * c1 + a2 * c2) ** 2 + (a1 * s1 + a2 * s2) ** 2;
	if (num === 0) return -1000;
	return den === 0 ? 1000 : 10 * Math.log10(num / den);
}

const isStable = ([, , , a1, a2]: Biquad) => Math.abs(a2) < 1 && Math.abs(a1) < 1 + a2;

const shiftOf = (c: Biquad) => Math.floor(Math.log2(Math.max(...c.map(Math.abs)))) + 1;

/** The stable rounding of `target` nearest it in level; undefined when none is stable. */
function quantize(type: FilterType, freq: number, target: Biquad): Words | undefined {
	const shift = shiftOf(target);
	const scale = 2 ** (23 - shift);
	const w = angle(freq);
	// Around the corner, and at the end of the band where the filter still acts.
	const low = type === 'LSC' || type === 'LPQ' ? 0 : 0.5 * w;
	const high = type === 'HSC' || type === 'HPQ' ? Math.PI : 1.2 * w;
	const at = [low, w, high];
	const wanted = at.map((x) => level(target, x));
	// The app's order of trial, which settles ties: a1 is the lowest bit, then a2, b0, b1, b2.
	const bit = [2, 3, 4, 0, 1];
	const floors = target.map((c) => Math.floor(c * scale));
	let best: number[] | undefined;
	let least = Infinity;
	for (let trial = 0; trial < 32; trial++) {
		const ints = floors.map((c, i) =>
			Math.max(-MAX_COEFF, Math.min(MAX_COEFF, c + ((trial >> bit[i]!) & 1)))
		);
		const got = ints.map((c) => c / scale) as unknown as Biquad;
		if (!isStable(got)) continue;
		const off = Math.max(...at.map((x, i) => Math.abs(wanted[i]! - level(got, x))));
		if (off < least) [best, least] = [ints, off];
	}
	if (!best) return undefined;
	const [b0, b1, b2, a1, a2] = best;
	return { shift, coeffs: [b0!, b1!, b2!, -a1!, -a2!] };
}

/** The words of a band on the grid; undefined when no rounding of it is stable. */
const wordsOf = (band: Filter): Words | undefined =>
	band.gain === 0 && !isPass(band.type) ? FLAT : quantize(band.type, band.freq, design(band));

function encodeBand(filter: Filter): Words {
	const { type } = filter;
	if (!TYPES.includes(type)) {
		throw new BridgeError(
			'unsupported-type',
			`walkplay-cx31993-hid has no coefficients for type ${type}`
		);
	}
	const words = wordsOf({
		type,
		freq: field(filter.freq, 1, FREQ, 'freq'),
		q: field(filter.q, 256, Q, 'q') / 256,
		gain: isPass(type) ? 0 : field(filter.gain, 256, GAIN, 'gain') / 256
	});
	if (!words) {
		throw new BridgeError(
			'unrepresentable',
			`Walkplay CX31993: ${type} at ${filter.freq} Hz, Q ${filter.q}, ${filter.gain} dB has no stable form in 24-bit coefficients`
		);
	}
	return words;
}

/** The band of `type` whose design is `c`, off the grid; NaN where there is none. */
function undesign(type: FilterType, [b0, , b2, a1, a2]: Biquad): [number, number, number] {
	let A = 1;
	let cos: number, alpha: number;
	if (type === 'LSC' || type === 'HSC') {
		A = (b0 - b2) / (1 - a2);
		const k = type === 'LSC' ? 1 : -1;
		const a0 = (4 * A) / (((1 + a2) / 2) * (A + 1) + (k * (A - 1) * a1) / 2);
		// a0 + a1 + a2 is 4(1 − cos) for a low shelf and 4A(1 − cos) for a high one.
		cos = 1 - (a0 * (1 + a1 + a2)) / (type === 'LSC' ? 4 : 4 * A);
		alpha = (((1 - a2) / 2) * a0) / (2 * Math.sqrt(A));
	} else {
		if (type === 'PK') A = Math.sqrt((b0 - b2) / (1 - a2));
		cos = -a1 / (1 + a2);
		alpha = (A * (1 - a2)) / (1 + a2);
	}
	const w = Math.acos(Math.max(-1, Math.min(1, cos)));
	const sin = Math.sin(w);
	const q =
		type === 'PK' ? 1 / (2 * Math.sinh((Math.asinh(alpha / sin) * sin) / w)) : sin / (2 * alpha);
	return [(w * RATE) / (2 * Math.PI), q * 256, 40 * Math.log10(A) * 256];
}

/**
 * The grid points a field can have, nearest the middle first: from its values with each
 * coefficient moved by one unit either way, which is as far as the rounding goes.
 */
function reach(values: readonly number[], [min, max]: readonly [number, number]): number[] {
	const known = values.filter((v) => !Number.isNaN(v));
	if (known.length === 0) return [];
	const lo = Math.max(min, Math.floor(Math.min(...known)));
	const hi = Math.min(max, Math.ceil(Math.max(...known)));
	const mid = values[0]!;
	return Array.from({ length: Math.max(0, hi - lo + 1) }, (_, i) => lo + i).sort(
		(a, b) => Math.abs(a - mid) - Math.abs(b - mid)
	);
}

/** A band of `type` that writes exactly `words`, if the grid has one. */
function bandOf(type: FilterType, { shift, coeffs }: Words): Filter | undefined {
	const scale = 2 ** (23 - shift);
	const [b0, b1, b2, a1, a2] = [coeffs[0]!, coeffs[1]!, coeffs[2]!, -coeffs[3]!, -coeffs[4]!];
	const ints = [b0, b1, b2, a1, a2];
	const near = [undesign(type, ints.map((c) => c / scale) as unknown as Biquad)];
	for (let corner = 0; corner < 16; corner++) {
		const move = (bit: number) => ((corner >> bit) & 1 ? 1 : -1);
		const moved = [b0 + move(0), b1, b2 + move(1), a1 + move(2), a2 + move(3)];
		near.push(undesign(type, moved.map((c) => c / scale) as unknown as Biquad));
	}
	const along = (i: number) => near.map((n) => n[i]!);
	const qs = reach(along(1), Q);
	const gains = isPass(type) ? [0] : reach(along(2), GAIN);
	for (const freq of reach(along(0), FREQ)) {
		for (const g of gains) {
			if (g === 0 && !isPass(type)) continue;
			for (const q of qs) {
				const band = { type, freq, q: q / 256, gain: g / 256 };
				const target = design(band);
				// Cheap: is each coefficient within a unit of its word?
				if (target.some((c, i) => Math.abs(c * scale - ints[i]!) > 1)) continue;
				const words = quantize(type, freq, target);
				if (words?.shift === shift && words.coeffs.every((c, i) => c === coeffs[i])) return band;
			}
		}
	}
	return undefined;
}

/** The band a band's words write: the first type that has one; null when none does. */
function decodeBand(words: Words): Filter | null {
	if (words.shift === FLAT.shift && words.coeffs.every((c, i) => c === FLAT.coeffs[i])) {
		return { type: 'PK', freq: 1000, q: 1, gain: 0 };
	}
	for (const type of TYPES) {
		const band = bandOf(type, words);
		if (band) return band;
	}
	return null;
}

function packet(words: readonly number[]): HidFrame {
	const data = new Uint8Array(SIZE);
	data.set([0, ...le16(words.length), ...le16(EQ), ...le32(MODULE), ...words.flatMap(le32)]);
	return hidFrame(REPORT_ID, data);
}

export const walkplayCx31993Codec: Codec<object, HidFrame> = {
	types: TYPES,
	wire: () => WIRE,
	encode(request) {
		refuseUncarried('walkplay-cx31993-hid', request, WIRE);
		const { filters } = request;
		if (filters.length > BANDS) {
			throw new BridgeError(
				'invalid-request',
				`Walkplay CX31993: ${filters.length} bands, the app writes ${BANDS}`
			);
		}
		const bands = filters.map((f, i) => {
			const { shift, coeffs } = encodeBand(f);
			return packet([SET, RATE_INDEX, i + 1, shift + 2, ...coeffs]);
		});
		return [...bands, packet([SAVE])];
	},
	decode(frames) {
		const state: WriteState = { filters: [] };
		for (const { data: d } of frames) {
			const word = (i: number) => readI32le(d, WORDS + 4 * i);
			if (readU16le(d, 3) !== EQ || readU32le(d, 5) !== MODULE || word(0) !== SET) continue;
			state.filters[word(2) - 1] = decodeBand({
				shift: word(3) - 2,
				coeffs: [4, 5, 6, 7, 8].map(word)
			});
		}
		return state;
	}
};

export const walkplayCx31993Hid: HidHandler = {
	id: 'walkplay-cx31993-hid',
	transport: 'hid',
	codec: walkplayCx31993Codec,

	capabilities: () => ({
		canRead: false,
		canWrite: true,
		readsPreamp: false,
		readsSlot: false,
		writesSlot: false,
		bands: BANDS,
		needsBandCount: false
	}),

	async pull() {
		throw new BridgeError('unsupported', 'Walkplay CX31993: the app has no EQ read');
	},

	async push(ctx, request) {
		const frames = walkplayCx31993Codec.encode(request, {});
		const save = frames.pop()!;
		for (const frame of frames) await sendFrame(ctx.transport, frame);
		// As the app's save: to flash, a second after the bands.
		await ctx.sleep(SAVE_DELAY);
		await sendFrame(ctx.transport, save);
		return { reconnect: false };
	}
};
