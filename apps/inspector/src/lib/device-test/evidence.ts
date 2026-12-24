// A device test's evidence file (D58): the read it started from, then every EQ sent, with what the
// device held and, where it was listened to, what was heard.

import { readBackOf, type EvidenceReport, type TestExperiment } from '#lib/evidence.ts';
import { verdictText } from '#lib/listen/judge.ts';
import { GRID } from '#lib/listen/measure.ts';
import { levelText, type Heard } from '#lib/listen/session.ts';
import { differenceText } from './result.ts';
import type { Sent, TestResult } from './run.ts';

const round = (x: number, digits: number) => Number(x.toFixed(digits));

const sentOf = ({ id, write, held, differences }: Sent): TestExperiment => ({
	id,
	sent: {
		filters: write.filters,
		...(write.preamp !== undefined ? { preamp: write.preamp } : {})
	},
	readBack: readBackOf(held),
	...(differences.length ? { differences: differences.map(differenceText) } : {})
});

const heardOf = (h: Heard): Partial<TestExperiment> => ({
	curve: h.curve.map((x, i) => (h.usable[i] ? round(x, 2) : null)),
	outcome: h.verdict.outcome,
	verdict: heardText(h),
	matches: h.verdict.matches.map(({ curve: _, ...m }) => ({
		...m,
		rms: round(m.rms, 3),
		offset: round(m.offset, 2),
		scale: round(m.scale, 4)
	}))
});

/** A verdict with what it says of the level. */
export const heardText = (h: Heard) =>
	[verdictText(h.verdict), levelText(h)].filter(Boolean).join(' ');

/** `first` is the evidence of the read before the test, whose device and tool the file keeps. */
export function testEvidence(
	first: EvidenceReport,
	result: TestResult,
	input?: string
): EvidenceReport {
	const { firmware, saved, sent, sound, restored } = result;
	const { experiments: read, caveats: _, device, ...head } = first;
	const reference = sound?.reference;
	const listened: TestExperiment[] = [];
	if (reference) {
		const { outputDb, inputPeakDb } = reference.level;
		listened.push({
			id: 'reference',
			readBack: readBackOf(reference.held),
			level: { outputDb, inputPeakDb: round(inputPeakDb, 1) },
			snr: reference.snr.map((x) => round(x, 1))
		});
	}
	if (sound?.probe) {
		const { held, heard } = sound.probe;
		listened.push({ id: 'probe', readBack: readBackOf(held), ...heardOf(heard) });
	}
	for (const c of sound?.checks ?? []) {
		const unplayed =
			c.apart !== undefined
				? 'the stored coefficients aren’t the filter sent'
				: c.tooLoud && 'it might have been too loud';
		listened.push({
			...sentOf(c),
			...(c.heard ? heardOf(c.heard) : {}),
			...(unplayed ? { verdict: `Not played: ${unplayed}.` } : {})
		});
	}
	return {
		...head,
		device: { ...device, ...(firmware ? { firmware } : {}) },
		...(sound?.reference
			? {
					listening: {
						input: input ?? '',
						sampleRate: sound.sampleRate!,
						grid: GRID.map((f) => round(f, 2))
					}
				}
			: {}),
		experiments: [...read, ...sent.map(sentOf), ...listened],
		caveats: [
			`Device test: the inspector sent the EQs itself${saved ? '' : ', without saving them'}${restored ? ', and put the user’s own back' : ''}.`,
			sound?.reference
				? 'Curves are differences from the flat EQ, on the one channel the input heard.'
				: 'Not listened to: a device can hold a value and play another.'
		]
	};
}
