// The spike's experiments, in order, over a device and an audio path given to it.

import type { Filter } from '@potatosalad775/eqcaps-core';
import type { HidFrame } from '@potatosalad775/eqcaps-device-bridge';
import {
	biquadDb,
	fitPeak,
	GRID,
	rank,
	rbj,
	spectrum,
	winner,
	type Biquad,
	type Hypothesis,
	type Match,
	type Peak
} from './measure.ts';
import {
	applyFrames,
	conflictFrames,
	flatBands,
	hex,
	restoreFrames,
	sentBiquad,
	type Device,
	type State
} from './micro.ts';

/** The loudest playback level, dBFS: a boosted shelf overshoots its 10 dB, and must not clip. */
export const MAX_LEVEL = -18;

export interface Rig {
	readonly sampleRate: number;
	/** Finds a playback level the input takes with room for a 10 dB boost. Throws if it can't. */
	calibrate(): Promise<{ outputDb: number; inputPeakDb: number }>;
	/** Plays the sweep, or nothing for as long, and returns what came in. */
	capture(play: boolean): Promise<Float32Array>;
}

export interface Experiment {
	id: string;
	title: string;
	question: string;
	verdict: string;
	/** False when the measurement settles nothing. */
	clear: boolean;
	/** The curve against flat, dB over `grid`. */
	curve: number[];
	hypotheses: Hypothesis[];
	matches: Match[];
	peak?: Peak;
	sent: string[];
	readBack: string[];
}

export interface Report {
	tool: 'eqcaps-loopback-spike';
	version: 1;
	date: string;
	firmware: string | null;
	sampleRate: number;
	level: { outputDb: number; inputPeakDb: number };
	before: State;
	after?: State;
	grid: readonly number[];
	/** Sweep level over noise in the flat measurement, dB over `grid`. */
	snr: number[];
	experiments: Experiment[];
	/** RMS difference between the flat measurements at the start and the end, dB. */
	drift?: number;
	error?: string;
	problems: string[];
}

export interface Hooks {
	log(message: string): void;
	onExperiment?(experiment: Experiment): void;
}

const pk = (freq: number, gain: number, q: number): Filter => ({ type: 'PK', freq, gain, q });
const curveOf = (c: Biquad, rate: number) => GRID.map((f) => biquadDb(c, f, rate));
const FLAT: Hypothesis = { id: 'flat', label: 'no change at all', curve: GRID.map(() => 0) };

/** The coefficients sent, if the DSP runs them at each rate it might run at. */
const asCoefficients = (frames: readonly HidFrame[]): Hypothesis[] =>
	[96000, 48000, 44100, 192000].map((rate) => ({
		id: `coefficients-${rate}`,
		label: `the coefficients, run at ${rate / 1000} kHz`,
		curve: curveOf(sentBiquad(frames), rate)
	}));

const parameters = (f: Filter): Hypothesis => ({
	id: 'parameters',
	label: 'the freq/Q/gain fields',
	curve: curveOf(rbj('PK', f.freq, f.gain, f.q), 96000)
});

interface Plan {
	id: string;
	title: string;
	question: string;
	frames: HidFrame[];
	hypotheses: Hypothesis[];
	/** Says more than which hypothesis won. */
	detail?(best: Match | null, peak: Peak): string | undefined;
	fitsPeak?: boolean;
}

export function plans(): Plan[] {
	const rest = flatBands().slice(1);
	const narrow = applyFrames([pk(1000, 10, 8), ...rest]);
	const [low, high] = [pk(300, 8, 2), pk(3000, 8, 2)];
	const shelf: Filter = { type: 'LSC', freq: 200, gain: 10, q: 2 };
	// Walkplay's web app gives every low shelf the slope 0.8, which at 10 dB is this Q.
	const shelfFrames = conflictFrames(shelf, { ...shelf, q: 0.622 });
	// Overshoots to 7 dB. The same shelf at 10 dB and Q 8 reaches 25 dB, and would clip.
	const steepFrames = applyFrames([{ type: 'LSC', freq: 200, gain: 3, q: 4 }, ...rest]);
	const conflict = (id: string, said: Filter, carried: Filter): Plan => {
		const frames = conflictFrames(said, carried);
		return {
			id,
			title: `Fields say ${said.freq} Hz, coefficients say ${carried.freq} Hz`,
			question: 'Which half of a band write does the firmware filter by?',
			frames,
			hypotheses: [parameters(said), ...asCoefficients(frames), FLAT],
			fitsPeak: true
		};
	};
	return [
		{
			id: 'control',
			title: 'Peak at 1 kHz, +10 dB, Q 8',
			question: 'Does an ordinary band land where it was sent?',
			frames: narrow,
			hypotheses: [],
			fitsPeak: true,
			detail: (_, p) =>
				`Measured ${p.freq.toFixed(1)} Hz (${(p.freq / 10 - 100).toFixed(2)}% off), ` +
				`${p.gain.toFixed(1)} dB, Q ${p.q.toFixed(2)}`
		},
		conflict('conflict-low-high', low, high),
		conflict('conflict-high-low', high, low),
		{
			id: 'shelf',
			title: "Low shelf at 200 Hz, +10 dB, Q 2, as Walkplay's web app writes it",
			question: 'Is the Q the app shows heard, or the slope 0.8 of the coefficients it sends?',
			frames: shelfFrames,
			hypotheses: [
				...asCoefficients(shelfFrames),
				{
					id: 'shelf-q',
					label: 'the freq/Q/gain fields, a shelf that follows its Q',
					curve: curveOf(rbj('LSC', 200, 10, 2), 96000)
				},
				{
					id: 'peak',
					label: 'a peak, not a shelf',
					curve: curveOf(rbj('PK', 200, 10, 2), 96000)
				},
				FLAT
			]
		},
		{
			id: 'steep-shelf',
			title: 'Low shelf at 200 Hz, +3 dB, Q 4, as the bridge writes it',
			question: 'Does a steep shelf come out as designed, with its overshoot?',
			frames: steepFrames,
			// The fields and the coefficients agree, so the first of these is either of them.
			hypotheses: [
				...asCoefficients(steepFrames).map((h) =>
					h.id === 'coefficients-96000' ? { ...h, id: 'design', label: 'the shelf as designed' } : h
				),
				FLAT
			]
		}
	];
}

const mean = (values: number[]) => values.reduce((a, b) => a + b, 0) / values.length;

/** Writes `state` back, unsaved. */
export async function restore(device: Device, state: State): Promise<State> {
	await device.write(restoreFrames(state));
	return device.read();
}

export async function run(
	device: Device,
	rig: Rig,
	before: State,
	{ log, onExperiment }: Hooks
): Promise<Report> {
	const report: Report = {
		tool: 'eqcaps-loopback-spike',
		version: 1,
		date: new Date().toISOString(),
		firmware: await device.firmware().catch(() => null),
		sampleRate: rig.sampleRate,
		level: { outputDb: NaN, inputPeakDb: NaN },
		before,
		grid: GRID,
		snr: [],
		experiments: [],
		problems: []
	};
	const measure = async (play = true) => spectrum(await rig.capture(play), rig.sampleRate);
	try {
		log('Writing a flat EQ');
		await device.write(applyFrames(flatBands()));
		log('Finding the level');
		report.level = await rig.calibrate();
		log(`Playing at ${report.level.outputDb} dBFS`);
		const noise = await measure(false);
		const flat = await measure();
		report.snr = flat.map((f, i) => f - noise[i]!);
		const usable = report.snr.map((s) => s >= 25);
		const share = usable.filter(Boolean).length / usable.length;
		if (share < 0.7) {
			throw new Error(
				`Only ${Math.round(share * 100)}% of the range is 25 dB above the noise. Check the cable and the input level.`
			);
		}

		for (const plan of plans()) {
			log(plan.title);
			const readBack = await device.write(plan.frames);
			const measured = await measure();
			const curve = measured.map((m, i) => m - flat[i]!);
			const kept = curve.filter((_, i) => usable[i]);
			const matches = rank(curve, plan.hypotheses, usable);
			const best = winner(matches);
			const peak = plan.fitsPeak ? fitPeak(curve, usable) : undefined;
			const silent = mean(kept) < -20;
			const found = !!peak && peak.gain > 3 && peak.rms < 1;
			const verdict = silent
				? `The output went silent (${mean(kept).toFixed(0)} dB)`
				: ((peak && found ? plan.detail?.(best, peak) : undefined) ??
					(best
						? `Matches ${best.label} (${best.rms.toFixed(2)} dB RMS)`
						: 'Unclear: no explanation fits, or two fit equally well'));
			const experiment: Experiment = {
				id: plan.id,
				title: plan.title,
				question: plan.question,
				verdict,
				clear: silent || best !== null || (plan.hypotheses.length === 0 && found),
				curve,
				hypotheses: plan.hypotheses,
				// Next to silence, whichever curve is closest means nothing.
				matches: silent ? [] : matches,
				...(peak ? { peak } : {}),
				sent: plan.frames.map((f) => hex(f.data)),
				readBack
			};
			report.experiments.push(experiment);
			onExperiment?.(experiment);
			if (plan.id === 'control' && !found) {
				throw new Error(
					'An ordinary +10 dB peak did not show up. Either the band is not applied without a save, or the input is not hearing the Protocol Micro.'
				);
			}
		}

		log('Measuring flat again');
		await device.write(applyFrames(flatBands()));
		const again = await measure();
		const drift = again.flatMap((m, i) => (usable[i] ? [(m - flat[i]!) ** 2] : []));
		report.drift = Math.sqrt(mean(drift));
		if (report.drift > 0.5) {
			report.problems.push(
				`The flat response moved by ${report.drift.toFixed(2)} dB during the run, so don't trust small differences.`
			);
		}
	} catch (error) {
		report.error = error instanceof Error ? error.message : String(error);
	} finally {
		log('Putting your EQ back');
		try {
			const after = (report.after = await restore(device, before));
			if (before.filters.includes(null)) {
				report.problems.push('Some bands were unset and are flat now. Replug the device.');
			}
			if (
				after.slot !== before.slot ||
				after.preamp !== before.preamp ||
				before.filters.some((f, i) => f && after.bands[i] !== before.bands[i])
			) {
				report.problems.push('The EQ is not exactly as it was. Replug the device.');
			}
		} catch (error) {
			report.problems.push(`Your EQ was not put back (${String(error)}). Replug the device.`);
		}
	}
	return report;
}
