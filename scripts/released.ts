// The last release, for the tests that hold today's tree to what is already published.

import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));

/**
 * The latest release tag HEAD descends from, pre-releases left out. Undefined in a clone without
 * tags (a shallow one); CI fetches them.
 */
export function releasedTag(): string | undefined {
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
