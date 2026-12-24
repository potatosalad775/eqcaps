// Which of what a device holds explains what came out of it.

import { compare, mean } from './measure.ts';
import { curveOf, type Basis, type Prediction } from './predict.ts';

/** A prediction fitted to the measurement. */
export interface Match {
	id: Prediction['id'];
	basis: Basis;
	label: string;
	/** Error in dB, the level difference `offset` aside. */
	rms: number;
	/** How much louder the measurement is than the prediction, dB. */
	offset: number;
	/** Where the bands land, as a factor of their frequency: 1 is where they were set. */
	scale: number;
	/** The curve compared, over the grid. */
	curve: number[];
}

export type Outcome =
	/** One explanation fits: what comes out is what `basis` says. */
	| 'follows'
	/** The fields and the coefficients both fit. */
	| 'both'
	/** As if nothing was set. */
	| 'unchanged'
	/** Nothing comes out. */
	| 'silent'
	/** Too small a change to tell from none. */
	| 'gentle'
	/** Something else than the device holds. */
	| 'neither';

export interface Verdict {
	outcome: Outcome;
	basis?: Basis;
	/** The best match first. Empty when silent. */
	matches: Match[];
}

/** The error a match may have, dB RMS. A Protocol Micro's were 0.02 to 0.26. */
const FITS = 0.4;
/** Two errors this close, dB, don't tell their explanations apart. */
const CLOSE = 0.15;
/** A band may land this far off, as a factor: an octave, for coefficients run at half their rate. */
const [LOWEST, HIGHEST] = [0.45, 2.2];
/** An error this little better says nothing about where the bands land. */
const SAME = 0.02;

/** `p` with the design and the scale closest to `measured`. */
function fit(measured: readonly number[], usable: readonly boolean[], p: Prediction): Match {
	let best: Omit<Match, 'id' | 'basis' | 'label'> | undefined;
	for (const d of p.designs) {
		const at = (scale: number) => {
			const curve = curveOf(d, scale);
			return { ...compare(measured, curve, usable), scale, curve };
		};
		const own = at(1);
		let near = own;
		if (d.eq.length || d.reference.length) {
			// Nothing above half the rate of a filter comes out of it.
			const from = Math.max(LOWEST, 33000 / d.rate);
			for (let s = from; s <= HIGHEST; s *= 2 ** (1 / 24)) {
				const x = at(s);
				if (x.rms < near.rms) near = x;
			}
			for (let step = 2 ** (1 / 48) - 1; step > 1e-5; step /= 2) {
				for (const s of [near.scale * (1 + step), near.scale / (1 + step)]) {
					const x = at(s);
					if (x.rms < near.rms) near = x;
				}
			}
		}
		const kept = own.rms <= near.rms + SAME ? own : near;
		if (!best || kept.rms < best.rms) best = kept;
	}
	return { id: p.id, basis: p.basis, label: p.label, ...best! };
}

/** A band of zeros takes everything away. */
const isSilence = (p: Prediction) => p.designs.every((d) => mean(curveOf(d)) < -100);

/**
 * What explains `measured`, the difference in dB over the grid between the EQ and the reference.
 * `usable` marks the points both were heard at.
 */
export function judge(
	measured: readonly number[],
	usable: readonly boolean[],
	predictions: readonly Prediction[]
): Verdict {
	const matches = predictions
		.filter((p) => !isSilence(p))
		.map((p) => fit(measured, usable, p))
		.sort((a, b) => a.rms - b.rms);
	const best = matches[0]!;
	if (best.rms > FITS) return { outcome: 'neither', matches };
	const limit = Math.min(FITS, Math.max(2 * best.rms, best.rms + CLOSE));
	const bases = new Set(matches.filter((m) => m.rms <= limit).map((m) => m.basis));
	if (bases.has('none')) {
		return { outcome: bases.size > 1 ? 'gentle' : 'unchanged', matches };
	}
	if (bases.size > 1) return { outcome: 'both', matches };
	return { outcome: 'follows', basis: best.basis, matches };
}

/** Whether a shelf sounds as if its Q were its slope. */
export function takesSlope(matches: readonly Match[]): boolean {
	const rmsOf = (id: Match['id']) => matches.find((m) => m.id === id)?.rms ?? Infinity;
	return rmsOf('fields-slope') + CLOSE < rmsOf('fields');
}

export const percent = (scale: number) => `${Math.abs((scale - 1) * 100).toFixed(1)}%`;

/** A verdict in words, for the page and the evidence file. */
export function verdictText({ outcome, basis, matches }: Verdict): string {
	const best = matches[0];
	const stored = matches.some((m) => m.basis === 'coefficients');
	const lands =
		best && best.scale !== 1
			? ` Every band lands ${percent(best.scale)} ${best.scale < 1 ? 'below' : 'above'} its frequency.`
			: '';
	const slope = takesSlope(matches) ? ' A shelf’s Q is its slope here.' : '';
	switch (outcome) {
		case 'follows':
			if (basis === 'coefficients') {
				return `The sound follows the coefficients the device stores, not its frequency, Q and gain.${lands}`;
			}
			return stored
				? `The sound follows the frequency, Q and gain the device holds, not its stored coefficients.${slope}${lands}`
				: `The sound is the EQ the device holds.${slope}${lands}`;
		case 'both':
			return `The sound is the EQ the device holds.${slope}${lands} Its fields and its stored coefficients both fit, so this EQ can’t tell which of the two the device uses.`;
		case 'unchanged':
			return 'The EQ isn’t heard: the sound is the same as with the reference.';
		case 'silent':
			return 'The device went silent with this EQ.';
		case 'gentle':
			return 'This EQ changes the sound too little to tell. Try one with more gain.';
		case 'neither':
			return `The sound is not the EQ the device holds. The closest, its ${best!.label}, is ${best!.rms.toFixed(1)} dB RMS off.`;
	}
}
