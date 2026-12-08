// `main` deploys /v1/ on every push, and a bridge already on npm drops a protocol it can't read.
// So data/ may use only what the last released bridge reads: a new handler, option or control is
// released first, and the data that uses it lands after. This runs the released bridge's own
// reader, taken from its tag, over every protocol in data/.

import { execFileSync } from 'node:child_process';
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { expect, test } from 'vitest';
import { validateRepository } from '@potatosalad775/eqcaps-build/node';

const root = fileURLToPath(new URL('..', import.meta.url));
const CORE = '@potatosalad775/eqcaps-core';

/** The latest release tag HEAD descends from, pre-releases left out; undefined with no tags. */
function releasedTag(): string | undefined {
	try {
		return execFileSync(
			'git',
			['describe', '--tags', '--abbrev=0', '--match', 'v*', '--exclude', '*-*'],
			{ cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }
		).trim();
	} catch {
		return undefined;
	}
}

/** The bridge's and core's sources at `tag`, the bridge importing that core, under dist/. */
function checkOut(tag: string): string {
	const dir = `${root}dist/released-bridge/`;
	rmSync(dir, { recursive: true, force: true });
	mkdirSync(dir, { recursive: true });
	const tar = execFileSync(
		'git',
		['archive', '--format=tar', tag, 'packages/device-bridge/src', 'packages/core/src'],
		{ cwd: root, maxBuffer: 1 << 28 }
	);
	execFileSync('tar', ['-x', '-f', '-'], { cwd: dir, input: tar });
	const bridge = `${dir}packages/device-bridge/src/`;
	for (const name of readdirSync(bridge, { recursive: true, encoding: 'utf8' })) {
		if (!name.endsWith('.ts')) continue;
		const up = '../'.repeat(name.split(/[\\/]/).length + 1);
		const text = readFileSync(bridge + name, 'utf8');
		writeFileSync(bridge + name, text.replaceAll(`'${CORE}'`, `'${up}core/src/index.ts'`));
	}
	return bridge;
}

const tag = releasedTag();

// A released id keeps resolving: a rename leaves the old file behind, `deprecated` with
// `replacedBy`.
test.skipIf(tag === undefined)('every profile id of the last release is still in data/', () => {
	const released = execFileSync('git', ['ls-tree', '-r', '--name-only', tag!, 'data/profiles/'], {
		cwd: root,
		encoding: 'utf8'
	})
		.split('\n')
		.flatMap((path) => /([^/]+)\.json$/.exec(path)?.[1] ?? []);
	const ids = validateRepository().profiles;
	expect(released.filter((id) => !ids.has(id))).toEqual([]);
});

// A clone without tags (a shallow one) can't tell; CI fetches them.
test.skipIf(tag === undefined && !process.env.CI)(
	'the last released bridge reads every protocol in data/',
	async () => {
		expect(tag, 'no release tag: fetch tags (fetch-depth: 0 in CI)').toBeDefined();
		const { protocolProblem } = (await import(
			pathToFileURL(`${checkOut(tag!)}protocols.ts`).href
		)) as { protocolProblem: (raw: unknown) => string | undefined };
		const problems = [...validateRepository().profiles.values()].flatMap((profile) => {
			const problem = profile.protocol ? protocolProblem(profile.protocol) : undefined;
			return problem ? [`${profile.id}: ${problem}`] : [];
		});
		expect(
			problems,
			`the bridge released as ${tag} can't read these: release the bridge first, then land the data`
		).toEqual([]);
	}
);
