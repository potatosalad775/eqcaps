// D40: the inspector writes to a device in one place, the device test, which puts back what it
// changed. Everything else opens devices with the bridge's openReader, which hands out no `push`,
// `setEnabled` or `writeControl`, and nothing else imports a way to write: the bridge's openDevice,
// its handlers (codecs encode writes) or raw transports.

import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { openReader } from '@potatosalad775/eqcaps-device-bridge';

const SRC = fileURLToPath(new URL('..', import.meta.url));

function files(dir: string): string[] {
	return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
		e.isDirectory()
			? files(join(dir, e.name))
			: /\.(ts|svelte)$/.test(e.name) && !e.name.endsWith('.test.ts')
				? [join(dir, e.name)]
				: []
	);
}

/** Names imported from the device bridge, by import statements (not sample code in strings). */
function bridgeImports(text: string): string[] {
	const re =
		/^\s*import\s*(?:type\s*)?\{([^}]*)\}\s*from\s*'@potatosalad775\/eqcaps-device-bridge(?:\/browser)?'/gm;
	return [...text.matchAll(re)].flatMap((m) =>
		m[1]!
			.split(',')
			.map(
				(s) =>
					s
						.trim()
						.replace(/^type\s+/, '')
						.split(/\s+as\s+/)[0]!
			)
			.filter(Boolean)
	);
}

const WRITERS = ['openDevice', 'HANDLERS', 'hidTransport', 'serialTransport', 'bleTransport'];
/** Calls that write, outside comments: the device's own and the transports'. */
const WRITE_CALLS = /\.(setEnabled|sendReport|sendFeatureReport|write)\(/;
/** An EQ sent. An array's push looks the same, so only a device's by its usual name counts. */
const PUSHES = /\b(device|dev|active|writer)\.push\(/;
/** The device test: its button, and the module that drives the device. */
const TEST = ['lib/components/DeviceTest.svelte', 'lib/device-test/run.ts'];

const strip = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

describe('the inspector writes to a device only in the device test', () => {
	const sources = files(SRC).map((path) => ({
		path: relative(SRC, path).split(sep).join('/'),
		text: readFileSync(path, 'utf8')
	}));

	it('finds the sources', () => {
		expect(sources.map((s) => s.path)).toContain('routes/connect/+page.svelte');
		expect(sources.map((s) => s.path)).toContain('lib/components/GuidedRead.svelte');
	});

	it('imports what writes there alone, and only openDevice', () => {
		const writers = sources.flatMap(({ path, text }) =>
			bridgeImports(text)
				.filter((n) => WRITERS.includes(n))
				.map((n) => `${path}: ${n}`)
		);
		expect(writers).toEqual(['lib/components/DeviceTest.svelte: openDevice']);
	});

	it('opens devices with openReader everywhere else', () => {
		const opens = sources.filter((s) => bridgeImports(s.text).includes('openReader'));
		expect(opens.map((s) => s.path).sort()).toEqual([
			// To hand the page a device that restarted.
			'lib/components/DeviceTest.svelte',
			'lib/components/GuidedRead.svelte',
			'routes/connect/+page.svelte'
		]);
	});

	it('calls no write method of a device or transport anywhere else', () => {
		for (const { path, text } of sources) {
			if (path === 'routes/docs/+page.svelte') continue; // sample code for apps, in strings
			if (TEST.includes(path)) continue;
			expect(WRITE_CALLS.exec(strip(text))?.[0], path).toBeUndefined();
			expect(PUSHES.exec(strip(text))?.[0], path).toBeUndefined();
		}
	});

	it('reads with devices that have no push or setEnabled', () => {
		const transport = {
			kind: 'hid' as const,
			vendorId: 0x3302,
			productId: 0xc20f,
			productName: 'Protocol Micro',
			collections: [],
			sendReport: async () => {},
			sendFeatureReport: async () => {},
			receiveFeatureReport: async () => new Uint8Array(),
			onInputReport: () => () => {},
			close: async () => {}
		};
		const device = openReader(transport, { handler: 'walkplay-hid' } as never);
		const writes = ['push', 'setEnabled', 'writeControl', 'createSlot', 'renameSlot', 'deleteSlot'];
		expect(Object.keys(device).filter((k) => writes.includes(k))).toEqual([]);
		// The device viewed as one of its EQs (SPEC §9.2) is read-only too.
		expect(Object.keys(device.eq()).filter((k) => writes.includes(k))).toEqual([]);
	});
});
