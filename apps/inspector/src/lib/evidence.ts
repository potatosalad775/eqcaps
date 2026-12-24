// Evidence files: what the inspector saw on a device, as a JSON file the contributor
// reviews, downloads and submits with a profile change. Stored in the repository at
// data/evidence/<profile id>/<date>-<short hash>.json and referenced from meta.sources.

import type { Filter, Source } from '@potatosalad775/eqcaps-core';
import type { DeviceIdentity, PullResult } from '@potatosalad775/eqcaps-device-bridge';
import type { GuidedConstraints } from './guided/constraints.ts';
import type { Change, Conclusion, StepAsk, StepField } from './guided/types.ts';
import type { Match, Outcome } from './listen/judge.ts';
import type { Level } from './listen/session.ts';

/** A read-back: the EQ the device holds, as its protocol reports it. No push. */
export interface ReadExperiment {
	id: 'read';
	readBack: {
		/** Written values in band order; null for a band that is off or unset. */
		filters: (Filter | null)[];
		preamp?: number;
		slot?: number;
		/** The biquads stored beside the bands' fields, where the protocol reads them. */
		coefficients?: NonNullable<PullResult['coefficients']>;
	};
	/** What the read-back says about the profile it was checked against (violation texts). */
	findings: string[];
}

/**
 * A guided read's step (D41): the instruction, the full read-back, what changed since
 * the previous read, and what it established. A skipped step has only `id` and `skipped`; an
 * `each` step the user finished has `done`.
 */
export interface GuidedExperiment {
	id: string;
	instruction?: string;
	band?: number;
	field?: StepField;
	ask?: StepAsk;
	/** What the user typed: the band count, or the value typed into the app for a grid check. */
	typed?: number;
	/** The user said the value already was where the step asked. */
	already?: true;
	readBack?: ReadExperiment['readBack'];
	changed?: Change[];
	conclusion?: Conclusion;
	/** Why the read didn't settle the step. */
	problem?: string;
	skipped?: true;
	done?: true;
}

/** An EQ a device test sent (D58), what the device held then, and what was heard of it. */
export interface TestExperiment {
	id: string;
	/** What was written; left out for the probe, whose coefficients were another EQ's. */
	sent?: { filters: Filter[]; preamp?: number };
	readBack: ReadExperiment['readBack'];
	/** What came back other than it was sent. */
	differences?: string[];
	/** The flat EQ the others are heard against: its level, and how far above the noise, dB. */
	level?: Level;
	snr?: number[];
	/** What was heard against the flat EQ, dB; null where the noise covers it. */
	curve?: (number | null)[];
	outcome?: Outcome;
	verdict?: string;
	/** What the device holds as explanations, best first. */
	matches?: Omit<Match, 'curve'>[];
}

export interface EvidenceReport {
	evidenceVersion: 1;
	tool: { name: 'eqcaps inspector'; commit: string; userAgent?: string };
	device: {
		transport: 'hid' | 'serial' | 'ble';
		vendorId?: string;
		productId?: string;
		productName?: string;
		bluetoothName?: string;
		firmware?: string;
	};
	/** The device bridge handler that read it; `experimental` when guessed from the USB vendor. */
	handler: string;
	experimental?: true;
	/** The profile the device was checked against. */
	profile?: string;
	date: string;
	/** Guided reads: the vendor app the user set values in, as they described it. */
	vendorApp?: { name: string; version?: string; platform: 'web' | 'phone' | 'desktop' };
	experiments: (ReadExperiment | GuidedExperiment | TestExperiment)[];
	/** Device tests that listened: the audio path, and the frequencies of every curve. */
	listening?: { input: string; sampleRate: number; grid: number[] };
	/** Guided reads: the constraints the steps established (no `meta`: the profile cites this file). */
	constraints?: GuidedConstraints;
	/** Guided reads: what the steps didn't settle or disagreed on, and what was never checked. */
	notes?: string[];
	notChecked?: string[];
	caveats: string[];
}

export const READ_CAVEATS = [
	'Read-back only: shows values the device holds, not the limits of what it accepts.',
	'Read-back shows the values the device was told, not how they sound.'
];

/** A read as an evidence file keeps it: one channel, the left where the pull returned two. */
export function readBackOf(read: ReadExperiment['readBack']): ReadExperiment['readBack'] {
	const { filters, preamp, slot, coefficients } = read;
	return {
		filters: [...filters],
		...(preamp !== undefined ? { preamp } : {}),
		...(slot !== undefined ? { slot } : {}),
		...(coefficients ? { coefficients } : {})
	};
}

/** The evidence for one read. Serial numbers and Bluetooth addresses are never included. */
export function readEvidence(input: {
	transport: 'hid' | 'serial' | 'ble';
	identity: DeviceIdentity;
	handler: string;
	experimental: boolean;
	profile?: string;
	pull: PullResult;
	findings: string[];
	commit: string;
	userAgent?: string;
	date: string;
}): EvidenceReport {
	const u = input.identity.usb;
	const b = input.identity.bluetooth;
	const device: EvidenceReport['device'] = { transport: input.transport };
	if (u?.vendorId !== undefined) device.vendorId = u.vendorId;
	if (u?.productId !== undefined) device.productId = u.productId;
	if (u?.productName !== undefined) device.productName = u.productName;
	if (b?.name !== undefined) device.bluetoothName = b.name;
	return {
		evidenceVersion: 1,
		tool: {
			name: 'eqcaps inspector',
			commit: input.commit,
			...(input.userAgent ? { userAgent: input.userAgent } : {})
		},
		device,
		handler: input.handler,
		...(input.experimental ? { experimental: true as const } : {}),
		...(input.profile ? { profile: input.profile } : {}),
		date: input.date,
		experiments: [{ id: 'read', readBack: readBackOf(input.pull), findings: input.findings }],
		caveats: [...READ_CAVEATS]
	};
}

/** A string in the report, by JSON Pointer, for the PII review. */
export interface StringField {
	pointer: string;
	value: string;
	/** Strings that can identify a person or a single device: reviewed first. */
	personal: boolean;
}

/** Fields whose text comes from the device or the browser rather than from the app. */
const PERSONAL =
	/^\/(device\/(productName|bluetoothName|firmware)|tool\/userAgent|listening\/input)$/;

/**
 * Parts of the file the app wrote itself, from codes and numbers: read-backs, a guided read's
 * instructions, changes, conclusions and derived constraints, a device test's EQs and verdicts.
 * Their strings aren't listed for review.
 */
const GENERATED =
	/^\/(experiments\/\d+\/(readBack|sent|differences|instruction|field|ask|changed|conclusion|problem|outcome|verdict|matches)|constraints|notes|notChecked|caveats)(\/|$)/;

/** Every string in `value`, so the export screen can show each one and let the user redact it. */
export function stringFields(value: unknown, pointer = ''): StringField[] {
	if (GENERATED.test(pointer)) return [];
	if (typeof value === 'string') {
		return [{ pointer, value, personal: PERSONAL.test(pointer) }];
	}
	if (Array.isArray(value)) return value.flatMap((v, i) => stringFields(v, `${pointer}/${i}`));
	if (value && typeof value === 'object') {
		return Object.entries(value).flatMap(([k, v]) =>
			stringFields(v, `${pointer}/${k.replace(/~/g, '~0').replace(/\//g, '~1')}`)
		);
	}
	return [];
}

/**
 * `report` with strings replaced: `edits` maps a pointer to its new text, and an empty text
 * removes an object member (an array item becomes "redacted"). Returns a copy.
 */
export function applyEdits<T>(report: T, edits: ReadonlyMap<string, string>): T {
	const walk = (value: unknown, pointer: string): unknown => {
		if (typeof value === 'string') {
			const edit = edits.get(pointer);
			return edit === undefined ? value : edit;
		}
		if (Array.isArray(value)) {
			return value.map((v, i) => {
				const out = walk(v, `${pointer}/${i}`);
				return out === '' ? 'redacted' : out;
			});
		}
		if (value && typeof value === 'object') {
			const out: Record<string, unknown> = {};
			for (const [k, v] of Object.entries(value)) {
				const next = walk(v, `${pointer}/${k.replace(/~/g, '~0').replace(/\//g, '~1')}`);
				if (next !== '') out[k] = next;
			}
			return out;
		}
		return value;
	};
	return walk(report, '') as T;
}

/** The file's text: pretty-printed with tabs, one trailing newline. Lists of numbers stay on one line. */
export function evidenceText(report: EvidenceReport): string {
	return `${format(report, '')}\n`;
}

function format(value: unknown, indent: string): string {
	const inner = `${indent}\t`;
	if (Array.isArray(value)) {
		if (value.length === 0) return '[]';
		if (value.every((v) => v === null || typeof v === 'number')) return JSON.stringify(value);
		return `[\n${value.map((v) => inner + format(v, inner)).join(',\n')}\n${indent}]`;
	}
	if (value && typeof value === 'object') {
		const entries = Object.entries(value).filter(([, v]) => v !== undefined);
		if (entries.length === 0) return '{}';
		const lines = entries.map(([k, v]) => `${inner}${JSON.stringify(k)}: ${format(v, inner)}`);
		return `{\n${lines.join(',\n')}\n${indent}}`;
	}
	return JSON.stringify(value);
}

/** `evidence/<profile id>/<date>-<6 hex of the text's SHA-256>.json`, relative to data/. */
export async function evidencePath(profileId: string, date: string, text: string): Promise<string> {
	const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
	const hex = [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
	return `evidence/${profileId}/${date}-${hex.slice(0, 6)}.json`;
}

/**
 * The source a profile cites a read-back with. A read-back shows values the device holds, not the
 * limits of what it accepts, so it is `community` evidence: it doesn't count toward a verified
 * status (SPEC §10).
 */
export function readSource(ref: string, date: string, by?: string, firmware?: string): Source {
	return {
		kind: 'community',
		ref,
		...(firmware ? { firmware } : {}),
		date,
		...(by ? { by } : {})
	};
}

/**
 * The source a profile cites a guided read with: the vendor app set every value, inside its own
 * limits, so the file records the vendor app's limits, `vendor-app` evidence (SPEC §10, D41).
 */
export function guidedSource(ref: string, date: string, by?: string, firmware?: string): Source {
	return { ...readSource(ref, date, by, firmware), kind: 'vendor-app' };
}

/** The source a profile cites a device test that listened with: a `measurement` (SPEC §10, D58). */
export function heardSource(ref: string, date: string, by?: string, firmware?: string): Source {
	return { ...readSource(ref, date, by, firmware), kind: 'measurement' };
}

/** YYYY-MM-DD in the user's time zone. */
export function today(now = new Date()): string {
	const pad = (n: number) => String(n).padStart(2, '0');
	return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}
