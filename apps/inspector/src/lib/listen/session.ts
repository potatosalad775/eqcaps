// Listening to a device (D58): a sweep is played through it, and what comes back is compared with
// the EQ it holds. Everything is measured against a reference, the EQ it holds first. Nothing here
// writes to the device: a device test sets the EQs in between.

import type { Filter } from '@potatosalad775/eqcaps-core';
import type { PullResult } from '@potatosalad775/eqcaps-device-bridge';
import { judge, type Verdict } from './judge.ts';
import { spectrum } from './measure.ts';
import { curveOf, predictions, type Basis } from './predict.ts';

export interface Level {
	/** The level played, and the input's peak at it with the reference set, dBFS. */
	outputDb: number;
	inputPeakDb: number;
}

/** The audio path: out through the device, and back in through an input wired to it. */
export interface Rig {
	readonly sampleRate: number;
	/** Finds a playback level the input takes with room for a boost. Throws if there is none. */
	calibrate(): Promise<Level>;
	/** Plays the sweep, or nothing for as long, and returns what came in. */
	capture(play: boolean): Promise<Float32Array>;
}

export interface Reference {
	held: PullResult;
	level: Level;
	noise: number[];
	sound: number[];
	/** How far the sweep is above the noise, dB over the grid. */
	snr: number[];
}

/** One EQ listened to. */
export interface Heard {
	held: PullResult;
	/** Against the reference, dB over the grid. */
	curve: number[];
	usable: boolean[];
	/** The pre-gain's change from the reference, dB, where the protocol reads one. */
	preGain?: number;
	verdict: Verdict;
}

/** How far above the noise a point has to be in the reference, and with the EQ set, dB. */
const [CLEAR, HEARD] = [25, 10];

const same = (a: PullResult, b: PullResult) =>
	JSON.stringify([a.filters, a.preamp, a.coefficients]) ===
	JSON.stringify([b.filters, b.preamp, b.coefficients]);

const share = (points: readonly boolean[]) => points.filter(Boolean).length / points.length;

const KNOWN: readonly string[] = ['PK', 'LSC', 'HSC', 'LPQ', 'HPQ'];
const unknown = (filters: readonly (Filter | null)[]) =>
	[...new Set(filters.flatMap((f) => (f && !KNOWN.includes(f.type) ? [f.type] : [])))].join(', ');

/** An EQ that would clip, or play far too loud. Nothing was played. */
export class TooLoud extends Error {}

export class ListenSession {
	reference: Reference | null = null;
	/** What the device filters by, once known: the other explanation is then left out. */
	basis: Basis | undefined;
	readonly #pull: () => Promise<PullResult>;
	readonly #rig: Rig;

	constructor(pull: () => Promise<PullResult>, rig: Rig) {
		this.#pull = pull;
		this.#rig = rig;
	}

	async #hear(play = true): Promise<number[]> {
		return spectrum(await this.#rig.capture(play), this.#rig.sampleRate);
	}

	/** Refuses a measurement something changed the EQ in the middle of. */
	async #settled(held: PullResult): Promise<void> {
		if (!same(held, await this.#pull())) {
			throw new Error('The EQ changed while the sweep played. Close other EQ apps, and try again.');
		}
	}

	/** Measures the EQ the device holds now as the one the others are compared with. */
	async measureReference(): Promise<Reference> {
		this.reference = null;
		const held = await this.#pull();
		const level = await this.#rig.calibrate();
		const noise = await this.#hear(false);
		const sound = await this.#hear();
		await this.#settled(held);
		const snr = sound.map((s, i) => s - noise[i]!);
		const clear = share(snr.map((x) => x >= CLEAR));
		if (clear < 0.7) {
			throw new Error(
				`Only ${Math.round(clear * 100)}% of the range is ${CLEAR} dB above the noise. Check the cable and the levels.`
			);
		}
		return (this.reference = { held, level, noise, sound, snr });
	}

	/** Measures the EQ the device holds now, and says what explains it. */
	async listen(): Promise<Heard> {
		const reference = this.reference;
		if (!reference) throw new Error('Measure the reference first.');
		const held = await this.#pull();
		if (same(held, reference.held)) {
			throw new Error('The device still holds the reference.');
		}
		const all = predictions(held, reference.held).filter(
			(p) => !this.basis || p.basis === this.basis || p.basis === 'none'
		);
		if (all.every((p) => p.basis === 'none')) {
			throw new Error(
				`This page can’t work out what ${unknown([...held.filters, ...reference.held.filters])} filters sound like.`
			);
		}
		const [now, before] = [held.preamp, reference.held.preamp];
		const preGain = now === undefined || before === undefined ? undefined : now - before;
		this.#checkHeadroom(
			Math.max(...all.flatMap((p) => p.designs.flatMap((d) => curveOf(d)))),
			preGain ?? 0,
			reference.level
		);

		const sound = await this.#hear();
		await this.#settled(held);
		const heard = sound.map((s, i) => s - reference.noise[i]! >= HEARD);
		const usable = heard.map((h, i) => h && reference.snr[i]! >= CLEAR);
		const curve = sound.map((s, i) => s - reference.sound[i]!);
		const verdict: Verdict =
			share(heard) < 0.2 ? { outcome: 'silent', matches: [] } : judge(curve, usable, all);
		return { held, curve, usable, ...(preGain === undefined ? {} : { preGain }), verdict };
	}

	/** Refuses an EQ that would clip, in the device or at the input. */
	#checkHeadroom(boost: number, preGain: number, { outputDb, inputPeakDb }: Level): void {
		// A device may apply its pre-gain after the filters, so a cut makes no room in it.
		const over = Math.max(boost + Math.max(0, preGain) + outputDb, boost + preGain + inputPeakDb);
		if (over > -1) {
			throw new TooLoud(
				`This EQ boosts by up to ${boost.toFixed(0)} dB, which would clip. Lower it by at least ${Math.ceil(over + 1)} dB: less gain, or a shelf with a lower Q.`
			);
		}
	}
}

/** The level found against what the pre-gain says; null where there is nothing to say of it. */
export function levelText({ preGain, verdict }: Heard): string | null {
	const best = verdict.matches[0];
	if (preGain === undefined || !best || verdict.outcome === 'neither') return null;
	const off = Math.abs(best.offset - preGain) > 0.5;
	if (preGain === 0 && !off) return null;
	const db = (x: number) => {
		const size = Math.abs(x).toFixed(1);
		return `${size === '0.0' ? '' : x > 0 ? '+' : '−'}${size} dB`;
	};
	return `Level against the reference: ${db(best.offset)}. The pre-gain the device holds says ${db(preGain)}${off ? ', so it isn’t applied as held' : ''}.`;
}
