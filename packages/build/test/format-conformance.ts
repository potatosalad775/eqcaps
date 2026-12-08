import {
	checkDatabase,
	validateProfile,
	type Issue,
	type Profile
} from '@potatosalad775/eqcaps-core';
import { loadSchemas } from '../src/node.ts';
import { createSchemaValidator } from '../src/schema.ts';
import { validateSources } from '../src/validate.ts';

// How a validator meets conformance/v1/profiles/ (see its README.md): today's fixtures in
// conformance.test.ts, the last release's in compat.test.ts.

export const schema = createSchemaValidator(loadSchemas());

/** RFC 7386 JSON Merge Patch. */
function mergePatch(target: unknown, patch: unknown): unknown {
	if (patch === null || typeof patch !== 'object' || Array.isArray(patch)) return patch;
	const out: Record<string, unknown> =
		target !== null && typeof target === 'object' && !Array.isArray(target)
			? { ...(target as Record<string, unknown>) }
			: {};
	for (const [k, v] of Object.entries(patch)) {
		if (v === null) delete out[k];
		else out[k] = mergePatch(out[k], v);
	}
	return out;
}

/** Structural, then (if clean) semantic validation of one published profile. */
export function checkPublished(profile: unknown): Issue[] {
	const structural = schema.published(profile);
	return structural.length > 0 ? structural : validateProfile(profile as Profile);
}

export interface Case {
	description: string;
	spec: string;
	profile?: object;
	profiles?: object[];
	files?: { id: string }[];
	expect: { code: string; path: string; profileId?: string }[];
}

/** The issues a case's input gives; `base` is the base.json its merge patches apply to. */
export function runCase(c: Case, base: unknown): Issue[] {
	if (c.profile) return checkPublished(mergePatch(base, c.profile));
	if (c.profiles) {
		const profiles = c.profiles.map((p) => mergePatch(base, p) as Profile);
		const own = profiles.flatMap((p) => checkPublished(p));
		return own.length > 0 ? own : checkDatabase(profiles);
	}
	if (c.files) {
		const files = c.files.map((data) => ({ path: data.id, data }));
		return validateSources(files, { schema }).issues;
	}
	throw new Error('a case has profile, profiles or files');
}

export const show = (issues: Issue[]) =>
	issues.map((i) => `${i.code} ${i.path}${i.profileId ? ` (${i.profileId})` : ''}: ${i.message}`);
