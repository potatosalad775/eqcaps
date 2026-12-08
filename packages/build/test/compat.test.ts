// A minor only adds (D36, SPEC §15): a profile valid under an earlier 1.x stays valid. The
// format's examples and no-issue cases, as the last release has them, pass today's validator.

import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';
import { releasedTag } from '../../../scripts/released.ts';
import type { Issue } from '@potatosalad775/eqcaps-core';
import { repoRoot } from '../src/node.ts';
import { validateSources } from '../src/validate.ts';
import { checkPublished, runCase, schema, show, type Case } from './format-conformance.ts';

const root = fileURLToPath(repoRoot);
const DIR = 'conformance/v1/profiles/';

const tag = releasedTag();
const git = (...args: string[]) => execFileSync('git', args, { cwd: root, encoding: 'utf8' });
/** The JSON files directly under `sub` at the tag, as repository paths. */
const jsonFiles = (sub: string) =>
	git('ls-tree', '--name-only', tag!, `${DIR}${sub}`)
		.split('\n')
		.filter((path) => path.endsWith('.json'));
const read = (path: string) => JSON.parse(git('show', `${tag}:${path}`)) as unknown;
const problems = (path: string, issues: Issue[]) => show(issues).map((i) => `${path}: ${i}`);

// A clone without tags (a shallow one) can't tell; CI fetches them.
test.skipIf(tag === undefined && !process.env.CI)(
	"the last release's examples and no-issue cases pass today's validator",
	() => {
		expect(tag, 'no release tag: fetch tags (fetch-depth: 0 in CI)').toBeDefined();
		const base = read(`${DIR}base.json`);
		const examples = jsonFiles('examples/');
		expect(examples, `${tag} has no ${DIR}examples/`).not.toEqual([]);
		const sources = jsonFiles('examples/source/').map((path) => ({ path, data: read(path) }));
		const found = [
			...examples.flatMap((path) => problems(path, checkPublished(read(path)))),
			...problems(`${DIR}examples/source/`, validateSources(sources, { schema }).issues),
			...jsonFiles('cases/').flatMap((path) => {
				const c = read(path) as Case;
				return c.expect.length === 0 ? problems(path, runCase(c, base)) : [];
			})
		];
		expect(found, `valid in ${tag}, so valid now: a minor only adds (SPEC §15)`).toEqual([]);
	},
	// One git process per file read, over a hundred of them.
	30_000
);
