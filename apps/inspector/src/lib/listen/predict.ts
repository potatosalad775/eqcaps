// What an EQ read back from a device should sound like, against another one: by the bands' type,
// frequency, gain and Q (their fields), and by the coefficients stored beside them.

import type { Filter } from '@potatosalad775/eqcaps-core';
import { rbjBiquad, type Biquad, type PullResult } from '@potatosalad775/eqcaps-device-bridge';
import { biquadDb, GRID } from './measure.ts';

/** What a read-back says the device plays. */
export type Held = Pick<PullResult, 'filters' | 'coefficients'>;

/** How a shelf's Q is meant: RBJ's Q (alpha = sin/2Q), or the shelf's slope S. */
export type ShelfForm = 'q' | 'slope';

/** Which of what the device holds a prediction takes; `none` is a device that ignores the EQ. */
export type Basis = 'fields' | 'coefficients' | 'none';

export interface Prediction {
	id: 'fields' | 'fields-slope' | 'coefficients' | 'none';
	basis: Basis;
	label: string;
	/** The two EQs' filters, for each rate they may have been designed at. */
	designs: { rate: number; eq: Biquad[]; reference: Biquad[] }[];
}

const TYPES: readonly string[] = ['PK', 'LSC', 'HSC', 'LPQ', 'HPQ'];
const GAINLESS: readonly string[] = ['LPQ', 'HPQ'];
/** Rates firmware designs its filters at. They differ only near the top of the range. */
const RATES = [96000, 48000];

const isShelf = (f: Filter) => f.type === 'LSC' || f.type === 'HSC';
/** A band that passes everything as it is. */
const isIdentity = ([b0, b1, b2, a1, a2]: Biquad) =>
	Math.max(Math.abs(b0 - 1), Math.abs(b1 - a1), Math.abs(b2 - a2)) < 1e-6;

/** The biquad of `f` designed at `rate`; null for a type or a slope that has none. */
export function design(f: Filter, rate: number, form: ShelfForm): Biquad | null {
	if (!TYPES.includes(f.type)) return null;
	const w = (2 * Math.PI * f.freq) / rate;
	let alpha = Math.sin(w) / (2 * f.q);
	if (form === 'slope' && isShelf(f)) {
		const A = 10 ** (f.gain / 40);
		alpha = (Math.sin(w) / 2) * Math.sqrt((A + 1 / A) * (1 / f.q - 1) + 2);
	}
	return Number.isFinite(alpha) ? rbjBiquad(f.type, w, alpha, f.gain) : null;
}

/** The bands of `held` by their fields; null where one can't be predicted. */
function byFields(held: Held, rate: number, form: ShelfForm): Biquad[] | null {
	const bands = held.filters.map((f) => (f ? design(f, rate, form) : undefined));
	if (bands.includes(null)) return null;
	return bands.filter((b): b is Biquad => !!b && !isIdentity(b));
}

/** Everything the device may be playing with `eq` set, against `reference`. */
export function predictions(eq: Held, reference: Held): Prediction[] {
	const out: Prediction[] = [];
	const fields = (form: ShelfForm) =>
		RATES.flatMap((rate) => {
			const [a, b] = [byFields(eq, rate, form), byFields(reference, rate, form)];
			return a && b ? [{ rate, eq: a, reference: b }] : [];
		});
	const byQ = fields('q');
	if (byQ.length) {
		out.push({ id: 'fields', basis: 'fields', label: 'frequency, Q and gain', designs: byQ });
	}
	const shelves = [...eq.filters, ...reference.filters].some((f) => f && isShelf(f) && f.gain);
	const bySlope = shelves ? fields('slope') : [];
	if (bySlope.length) {
		out.push({
			id: 'fields-slope',
			basis: 'fields',
			label: 'frequency, Q and gain, a shelf’s Q taken as its slope',
			designs: bySlope
		});
	}
	const [a, b] = [eq.coefficients, reference.coefficients];
	if (a && b) {
		const live = (bands: Biquad[]) => bands.filter((c) => !isIdentity(c));
		out.push({
			id: 'coefficients',
			basis: 'coefficients',
			label: 'stored coefficients',
			designs: [{ rate: a.sampleRate, eq: live(a.bands), reference: live(b.bands) }]
		});
	}
	out.push({
		id: 'none',
		basis: 'none',
		label: 'no change at all',
		designs: [{ rate: RATES[0]!, eq: [], reference: [] }]
	});
	return out;
}

/** The curve of a design over `GRID`, when every band lands at `scale` times its frequency. */
export function curveOf(d: Prediction['designs'][number], scale = 1): number[] {
	const sum = (bands: Biquad[], f: number) =>
		bands.reduce((db, c) => db + biquadDb(c, f / scale, d.rate), 0);
	return GRID.map((f) => sum(d.eq, f) - sum(d.reference, f));
}

/** Whether every band of `held` passes everything, by its fields and by its coefficients. */
export function isFlat(held: Held): boolean {
	const fields = held.filters.every((f) => !f || (!GAINLESS.includes(f.type) && f.gain === 0));
	return fields && (held.coefficients?.bands.every(isIdentity) ?? true);
}

/** Bands may differ by this much from rounding: apps design from a Q finer than they store. */
const ROUNDING_DB = 0.5;

/**
 * The bands (1-based) whose stored coefficients are another filter than their fields, and by how
 * many dB at most. An app may mean a shelf's Q either way, so the closest of `forms` counts.
 */
export function disagreements(
	held: Held,
	forms: readonly ShelfForm[] = ['q', 'slope']
): { band: number; db: number }[] {
	const { coefficients } = held;
	if (!coefficients) return [];
	const { sampleRate, bands } = coefficients;
	return held.filters.flatMap((f, i) => {
		const stored = bands[i];
		if (!f || !stored) return [];
		const off = forms.flatMap((form) => {
			const own = design(f, sampleRate, form);
			if (!own) return [];
			return Math.max(
				...GRID.map((x) => Math.abs(biquadDb(stored, x, sampleRate) - biquadDb(own, x, sampleRate)))
			);
		});
		const db = Math.min(...off);
		return Number.isFinite(db) && db > ROUNDING_DB ? [{ band: i + 1, db }] : [];
	});
}
