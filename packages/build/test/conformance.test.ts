import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { checkDatabase, ISSUE_CODES, type Issue, type Profile } from '@potatosalad775/eqcaps-core';
import { repoRoot } from '../src/node.ts';
import { validateSources } from '../src/validate.ts';
import { checkPublished, runCase, schema, show, type Case } from './format-conformance.ts';

// Runs conformance/v1/profiles/ (format conformance, see its README.md).

const dir = new URL('conformance/v1/profiles/', repoRoot);
const readJson = (url: URL) => JSON.parse(readFileSync(url, 'utf8')) as unknown;
const jsonFiles = (sub: string) =>
	readdirSync(new URL(sub, dir))
		.filter((f) => f.endsWith('.json'))
		.sort();

const base = readJson(new URL('base.json', dir));

describe('examples (SPEC §12)', () => {
	const examples = jsonFiles('examples/').map((f) => readJson(new URL(`examples/${f}`, dir)));

	it.each(jsonFiles('examples/'))('%s is valid', (f) => {
		expect(show(checkPublished(readJson(new URL(`examples/${f}`, dir))))).toEqual([]);
	});

	it('examples form a valid database together', () => {
		expect(show(checkDatabase(examples as Profile[]))).toEqual([]);
	});

	it('authoring examples flatten into valid profiles', () => {
		const files = jsonFiles('examples/source/').map((f) => ({
			path: f,
			data: readJson(new URL(`examples/source/${f}`, dir))
		}));
		const report = validateSources(files, { schema });
		expect(show(report.issues)).toEqual([]);
		expect([...report.profiles.keys()]).toEqual(['truthear-keyx']);
	});
});

describe('cases', () => {
	const cases = jsonFiles('cases/').map(
		(f) => [f, readJson(new URL(`cases/${f}`, dir)) as Case] as const
	);

	it.each(cases)('%s', (_f, c) => {
		const actual = runCase(c, base);
		const matches = (a: Issue, e: Case['expect'][number]) =>
			a.code === e.code &&
			a.path === e.path &&
			(e.profileId === undefined || a.profileId === e.profileId);

		for (const e of c.expect) {
			expect(
				actual.some((a) => matches(a, e)),
				`expected ${e.code} at "${e.path}"\n${show(actual).join('\n')}`
			).toBe(true);
		}
		// A case fails for exactly the reasons it lists. Ajv reports a failed oneOf with one error
		// per branch, so extra `schema` issues are tolerated when a schema failure is expected.
		const schemaExpected = c.expect.some((e) => e.code === 'schema');
		const unexpected = actual.filter(
			(a) => !c.expect.some((e) => matches(a, e)) && !(schemaExpected && a.code === 'schema')
		);
		expect(show(unexpected)).toEqual([]);
	});

	it('every issue code has a case that triggers it', () => {
		const covered = new Set(cases.flatMap(([, c]) => c.expect.map((e) => e.code)));
		const missing = Object.keys(ISSUE_CODES).filter((code) => !covered.has(code));
		expect(missing).toEqual([]);
	});
});
