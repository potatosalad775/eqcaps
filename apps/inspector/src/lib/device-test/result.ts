// What a device test found, in words: a one-line answer, and a line per check under it.

import type { FilterType } from '@potatosalad775/eqcaps-core';
import { formatField } from '#lib/format.ts';
import { percent, takesSlope } from '#lib/listen/judge.ts';
import { disagreements } from '#lib/listen/predict.ts';
import type { Difference } from './eqs.ts';
import type { SoundCheck, TestResult } from './run.ts';

export type State = 'right' | 'wrong' | 'unsure';

export interface Row {
	state: State | 'note';
	text: string;
	details: string[];
}

export interface Summary {
	state: State;
	title: string;
	rows: Row[];
}

const TYPE_NAMES: Record<string, string> = {
	PK: 'peaks',
	LSC: 'low shelves',
	HSC: 'high shelves',
	LPQ: 'low-pass filters',
	HPQ: 'high-pass filters',
	BP: 'band-pass filters',
	NO: 'notches',
	AP: 'all-pass filters'
};
export const typeName = (type: FilterType) => TYPE_NAMES[type] ?? `${type} filters`;

const list = (names: readonly string[]) =>
	names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;
const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

const UNITS = { freq: ' Hz', q: '', gain: ' dB', preamp: ' dB' };
const FIELD_NAMES = { type: 'type', freq: 'frequency', q: 'Q', gain: 'gain', preamp: 'preamp' };

/** "Band 3 gain: sent −15 dB, the device holds −12 dB". */
export function differenceText({ band, field, sent, held, right }: Difference): string {
	const where = `${band ? `Band ${band}` : ''}${right ? ' (right)' : ''}`.trim();
	if (field === 'band') return `${where}: the device holds it as off`;
	const value = (x: Difference['sent']) =>
		typeof x === 'number'
			? `${formatField(field as keyof typeof UNITS, x).replace('-', '−')}${UNITS[field as keyof typeof UNITS]}`
			: String(x);
	return `${capital(`${where} ${FIELD_NAMES[field]}`.trim())}: sent ${value(sent)}, the device holds ${value(held)}`;
}

/** A band may land this far from its frequency before the protocol is called wrong for it. */
const OFF = 0.05;
/** The preamp's level may be this far from what was sent, dB. */
const PREAMP_OFF = 0.5;

/** What is wrong with how a type sounds; null if nothing is, undefined where it can't be told. */
export function soundProblem({ heard, apart, type }: SoundCheck): string | null | undefined {
	const name = capital(typeName(type));
	if (apart !== undefined) {
		return `${name}: the coefficients the device plays aren’t the filter sent, up to ${apart > 60 ? 'far more than 60' : apart.toFixed(1)} dB apart.${heard ? '' : ' It wasn’t played.'}`;
	}
	if (!heard) return undefined;
	const { outcome, matches } = heard.verdict;
	const best = matches[0];
	switch (outcome) {
		case 'silent':
			return `${name} mute the device.`;
		case 'unchanged':
			return `${name} aren’t heard.`;
		case 'neither':
			return `${name} sound different from what was sent, by ${best!.rms.toFixed(1)} dB.`;
		case 'gentle':
			return undefined;
	}
	if (best!.basis === 'fields' && takesSlope(matches)) {
		return `${name}: the device takes their Q as a slope.`;
	}
	if (Math.abs(best!.scale - 1) > OFF) {
		return `${name} land ${percent(best!.scale)} ${best!.scale < 1 ? 'below' : 'above'} their frequency.`;
	}
	return null;
}

/** How far the preamp's level was from what was sent, dB, where it was heard and is off. */
export function preampOff(checks: readonly SoundCheck[]): number | null {
	for (const { heard, write } of checks) {
		if (!heard || !write.preamp || heard.preGain === undefined) continue;
		const best = heard.verdict.matches[0];
		if (!best || ['neither', 'gentle'].includes(heard.verdict.outcome)) continue;
		const off = best.offset - heard.preGain;
		return Math.abs(off) > PREAMP_OFF ? off : null;
	}
	return null;
}

/** Where every band lands, where that isn't on its frequency: "2.3% below". */
function shift(checks: readonly SoundCheck[]): string | null {
	const scales = checks.flatMap((c) => c.heard?.verdict.matches[0]?.scale ?? []);
	const off = scales.filter((s) => s !== 1).sort((a, b) => a - b);
	if (off.length * 2 <= scales.length) return null;
	const middle = off[Math.floor(off.length / 2)]!;
	return `${percent(middle)} ${middle < 1 ? 'below' : 'above'}`;
}

export function summarize(result: TestResult): Summary {
	const { sent, sound, soundError, refused, error, stopped, restored, kept } = result;
	const rows: Row[] = [];
	const row = (state: Row['state'], text: string, details: string[] = []) =>
		void rows.push({ state, text, details });

	const checks = sound?.checks ?? [];
	const wrongValues = [...sent, ...checks].flatMap((s) => s.differences);
	if (refused) row('wrong', 'The device refused an EQ', [refused]);
	if (wrongValues.length) {
		const lines = [...new Set(wrongValues.map(differenceText))];
		const more = lines.length > 4 ? [`and ${lines.length - 4} more`] : [];
		row('wrong', 'The device changed what we sent', [...lines.slice(0, 4), ...more]);
	} else if (sent.length && !refused) row('right', 'The device holds every EQ we sent');

	const problems = checks.map((c) => ({ type: c.type, problem: soundProblem(c) }));
	const wrongTypes = problems.filter((p) => p.problem).map((p) => p.type);
	const fine = problems.filter((p) => p.problem === null).map((p) => typeName(p.type));
	const open = problems.filter((p) => p.problem === undefined).map((p) => typeName(p.type));
	const off = preampOff(checks);
	const lands = shift(checks);
	const heardAs = lands ? [`Every band plays ${lands} its frequency.`] : [];
	if (wrongTypes.length) {
		row('wrong', `${capital(list(wrongTypes.map(typeName)))} don’t sound as sent`, [
			...problems.flatMap((p) => p.problem ?? []),
			...(fine.length ? [`${capital(list(fine))} are fine.`] : []),
			...heardAs
		]);
	} else if (fine.length) {
		row('right', 'The sound matches', [`Heard: ${list(fine)}.`, ...heardAs]);
	}
	if (off !== null) {
		row('wrong', 'The preamp isn’t applied as sent', [`Its level is ${off.toFixed(1)} dB off.`]);
	}
	if (open.length) row('unsure', `Couldn’t tell how ${list(open)} sound`);
	// Without a sound check, only what the device stores can hint at how it sounds.
	const stored = sound?.basis
		? []
		: sent.flatMap((s) =>
				// Fields the device changed no longer match what was stored beside them.
				s.differences.length
					? []
					: disagreements(s.held, ['q']).map((o) => s.held.filters[o.band - 1]!.type)
			);
	if (stored.length) {
		row('unsure', 'The device stores other filters than we sent', [
			`Beside the settings of ${list([...new Set(stored)].map(typeName))}. Only a sound check can tell whether it plays them.`
		]);
	}
	if (soundError) {
		const some = checks.length ? 'The rest of the sound' : 'The sound';
		row('unsure', `${some} couldn’t be checked`, [soundError]);
	} else if (!sound && !stopped && !error) {
		row('note', 'The sound wasn’t checked', ['That needs a loopback cable.']);
	}
	if (error) row('unsure', 'The test ended early', [error]);

	if (sound?.basis === 'coefficients') {
		const own = disagreements(kept.held);
		if (own.length) {
			row('note', 'Your own EQ doesn’t sound the way its app shows it', [
				`The app stored another filter than its settings say, and this device plays the stored one: ${own
					.map((o) => `band ${o.band} is up to ${o.db.toFixed(1)} dB off`)
					.join(', ')}.`
			]);
		}
	}
	if (restored) row('right', 'Your own EQ is back');
	else {
		row('unsure', 'Your own EQ isn’t back yet', [
			'It is kept in this browser. Plug the device in again, then put it back from this page.'
		]);
	}

	const values = wrongValues.length > 0 || refused !== undefined || off !== null;
	if (values || wrongTypes.length) {
		const title = values
			? 'The protocol is wrong for this device'
			: `The protocol is wrong for ${list(wrongTypes.map(typeName))}`;
		return { state: 'wrong', title, rows };
	}
	if (stopped) return { state: 'unsure', title: 'Test stopped', rows };
	if (error) return { state: 'unsure', title: 'The test didn’t finish', rows };
	if (soundError || open.length || stored.length) {
		return {
			state: 'unsure',
			title: 'The device takes our EQs, but how it sounds is unknown',
			rows
		};
	}
	return {
		state: 'right',
		title: sound ? 'The protocol is right' : 'The device takes our EQs',
		rows
	};
}

/** The findings as sentences, for a profile's notes and an issue. */
export function summaryLines({ title, rows }: Summary): string[] {
	const found = rows.filter((r) => r.state !== 'note' && !/^Your own EQ/.test(r.text));
	return [`${title}.`, ...found.flatMap((r) => [`${r.text}.`, ...r.details])];
}
