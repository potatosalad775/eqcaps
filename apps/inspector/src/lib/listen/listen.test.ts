// Listening to a simulated device, and to a real one's recorded curves.

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { Filter } from '@potatosalad775/eqcaps-core';
import type { Biquad, PullResult } from '@potatosalad775/eqcaps-device-bridge';
import { heardText } from '../device-test/evidence.ts';
import { judge, verdictText } from './judge.ts';
import { design, disagreements, isFlat, predictions, type ShelfForm } from './predict.ts';
import { ListenSession, type Rig } from './session.ts';
import { simulatedRig } from './simulated-rig.ts';

const band = (type: Filter['type'], freq: number, gain: number, q: number): Filter => ({
	type,
	freq,
	gain,
	q
});
const FLAT = [band('PK', 100, 0, 1), band('PK', 1000, 0, 1), band('PK', 8000, 0, 1)];
/** The EQ `filters` as an app stores it: with coefficients at 96 kHz made from `carried`. */
const stored = (filters: Filter[], carried = filters, preamp = 0): PullResult => ({
	filters,
	preamp,
	coefficients: { sampleRate: 96000, bands: carried.map((f) => design(f, 96000, 'q')!) }
});
const fieldsOnly = (filters: Filter[], preamp = 0): PullResult => ({ filters, preamp });

/** Walkplay's web app: the Q the user set in the fields, the slope 0.8 in the coefficients. */
const appShelf = band('LSC', 200, 6, 4);
const appShelfHeard = band('LSC', 200, 6, 0.66);

type Firmware = (held: PullResult, rate: number) => Biquad[];
const byCoefficients: Firmware = (held) => held.coefficients!.bands;
const byFields =
	(form: ShelfForm = 'q'): Firmware =>
	(held, rate) =>
		held.filters.flatMap((f) => (f ? [design(f, rate, form)!] : []));

class Device {
	held: PullResult = stored(FLAT);
	sweeps = 0;
	/** Runs while the sweep plays. */
	during = () => {};
	constructor(
		readonly firmware: Firmware,
		/** The rate the DSP runs at, which the simulated stream has too. */
		readonly rate = 96000
	) {}
	pull = async () => structuredClone(this.held);

	rig(): Rig {
		return simulatedRig(
			this.rate,
			() => {
				this.sweeps++;
				return { biquads: this.firmware(this.held, this.rate), preamp: this.held.preamp ?? 0 };
			},
			() => this.during()
		);
	}
}

/** The verdict on `held`, after a reference of flat bands. */
async function check(device: Device, held: PullResult, reference = stored(FLAT)) {
	device.held = reference;
	const session = new ListenSession(device.pull, device.rig());
	const ref = await session.measureReference();
	device.held = held;
	return { session, reference: ref, heard: await session.listen() };
}

describe('what a device plays', () => {
	it('is the coefficients on a Protocol Micro, whatever the fields say', async () => {
		const micro = new Device(byCoefficients, 93750);
		const { heard } = await check(micro, stored([appShelf], [appShelfHeard]));
		expect(heard.verdict).toMatchObject({ outcome: 'follows', basis: 'coefficients' });
		expect(heard.verdict.matches[0]!.scale).toBeCloseTo(93750 / 96000, 2);
		expect(heard.verdict.matches[0]!.rms).toBeLessThan(0.1);
		expect(verdictText(heard.verdict)).toBe(
			'The sound follows the coefficients the device stores, not its frequency, Q and gain. Every band lands 2.3% below its frequency.'
		);
	});

	it('is the fields on a device that ignores the coefficients', async () => {
		// Peaks in the coefficients of a shelf, as devicePEQ sent them to a Protocol Max.
		const max = new Device(byFields(), 48000);
		const shelf = band('LSC', 200, 6, 1);
		const { heard } = await check(max, stored([shelf], [{ ...shelf, type: 'PK' }]));
		expect(heard.verdict).toMatchObject({ outcome: 'follows', basis: 'fields' });
		expect(heard.verdict.matches[0]!.scale).toBe(1);
		expect(verdictText(heard.verdict)).toMatch(/frequency, Q and gain .* not its stored/);
	});

	it('can’t be told apart where fields and coefficients agree', async () => {
		const eq = [band('PK', 1000, 8, 3), band('HSC', 6000, -4, 0.7)];
		const { heard } = await check(new Device(byCoefficients, 93750), stored(eq));
		expect(heard.verdict.outcome).toBe('both');
		expect(verdictText(heard.verdict)).toMatch(/2\.3% below its frequency.*can’t tell which/);
	});

	it('tells a shelf whose Q is a slope', async () => {
		const held = fieldsOnly([band('LSC', 200, 8, 1.6)]);
		const { heard } = await check(new Device(byFields('slope')), held, fieldsOnly(FLAT));
		expect(heard.verdict.matches[0]!.id).toBe('fields-slope');
		expect(verdictText(heard.verdict)).toBe(
			'The sound is the EQ the device holds. A shelf’s Q is its slope here.'
		);
	});

	it('is judged by the fields alone where the protocol reads no coefficients', async () => {
		const held = fieldsOnly([band('PK', 1000, 6, 2), band('LPQ', 9000, 0, 0.7)]);
		const right = await check(new Device(byFields()), held, fieldsOnly(FLAT));
		expect(right.heard.verdict).toMatchObject({ outcome: 'follows', basis: 'fields' });
		const wrong = new Device((h, rate) =>
			byFields()({ filters: h.filters.map((f) => f && { ...f, q: f.q / 4 }) }, rate)
		);
		const off = await check(wrong, held, fieldsOnly(FLAT));
		expect(off.heard.verdict.outcome).toBe('neither');
		expect(verdictText(off.heard.verdict)).toMatch(/not the EQ the device holds.*dB RMS off/);
	});

	it('may be nothing, or no change', async () => {
		const eq = stored([band('PK', 1000, 6, 2)]);
		const deaf = await check(new Device(() => []), eq);
		expect(deaf.heard.verdict.outcome).toBe('unchanged');
		const zeros = stored([band('PK', 1000, 6, 2)]);
		zeros.coefficients!.bands = [[0, 0, 0, 0, 0]];
		const muted = await check(new Device(byCoefficients), zeros);
		expect(muted.heard.verdict).toEqual({ outcome: 'silent', matches: [] });
		const gentle = await check(new Device(byCoefficients), stored([band('PK', 1000, 0.3, 2)]));
		expect(gentle.heard.verdict.outcome).toBe('gentle');
	});

	it('includes the pre-gain’s level', async () => {
		const eq = [band('PK', 1000, 6, 2)];
		const { heard } = await check(new Device(byCoefficients), stored(eq, eq, -6));
		expect(heardText(heard)).toMatch(/reference: −6\.0 dB\. The pre-gain .* says −6\.0 dB\.$/);
		// A device that ignores it.
		const loud = new Device(byCoefficients);
		loud.held = stored(FLAT);
		const session = new ListenSession(loud.pull, loud.rig());
		await session.measureReference();
		const held = stored(eq, eq, -6);
		loud.held = stored(eq);
		const pulls = new ListenSession(async () => held, loud.rig());
		pulls.reference = session.reference;
		expect(heardText(await pulls.listen())).toMatch(/so it isn’t applied as held/);
	});

	it('is measured against any reference, not only a flat one', async () => {
		const reference = stored([band('PK', 3000, -4, 1)]);
		expect(isFlat(reference)).toBe(false);
		expect(isFlat(stored(FLAT))).toBe(true);
		const shelf = stored([appShelf], [appShelfHeard]);
		const { heard } = await check(new Device(byCoefficients, 93750), shelf, reference);
		expect(heard.verdict).toMatchObject({ outcome: 'follows', basis: 'coefficients' });
	});
});

/** What a real Protocol Micro played, measured by loopback for data/evidence. */
describe.each(['48000', '96000'])('a Protocol Micro’s recorded curves, stream at %s Hz', (rate) => {
	const file = new URL(
		`../../../../../data/evidence/crinear-protocol-micro/2026-12-24-loopback-${rate}.json`,
		import.meta.url
	);
	const recorded = JSON.parse(readFileSync(file, 'utf8')) as {
		snr: number[];
		experiments: { id: string; curve: number[]; sent: string[] }[];
	};
	/** The band frames sent, read as the handler reads the device's answers. */
	const heldBy = async (sent: string[]): Promise<PullResult> => {
		const frames = sent
			.map((s) => Uint8Array.from(s.split(' ').map((b) => parseInt(b, 16))))
			.filter((d) => d[1] === 9);
		const { decodeWalkplayBand, decodeWalkplayCoefficients } =
			await import('../../../../../packages/device-bridge/src/handlers/walkplay-hid.ts');
		return {
			filters: frames.map(decodeWalkplayBand),
			coefficients: { sampleRate: 96000, bands: frames.map(decodeWalkplayCoefficients) }
		};
	};

	it.each(['conflict-low-high', 'conflict-high-low'])(
		'%s follows the coefficients, off by the DSP’s rate',
		async (id) => {
			const { curve, sent } = recorded.experiments.find((e) => e.id === id)!;
			const usable = recorded.snr.map((s) => s >= 25);
			const verdict = judge(curve, usable, predictions(await heldBy(sent), stored(FLAT)));
			expect(verdict).toMatchObject({ outcome: 'follows', basis: 'coefficients' });
			expect(verdict.matches[0]!.scale).toBeCloseTo(93750 / 96000, 2);
			expect(verdict.matches[0]!.rms).toBeLessThan(0.1);
		}
	);

	// The shelf went out with coefficients that took its Q as the slope.
	it.each([
		['control', /device holds\. Every band lands 2\.3% below/],
		['shelf', /device holds\. A shelf’s Q is its slope here\. Every band lands 2\.3% below/]
	])('%s fits both, where they agree', async (id, text) => {
		const { curve, sent } = recorded.experiments.find((e) => e.id === id)!;
		const usable = recorded.snr.map((s) => s >= 25);
		const verdict = judge(curve, usable, predictions(await heldBy(sent), stored(FLAT)));
		expect(verdict.outcome).toBe('both');
		expect(verdictText(verdict)).toMatch(text);
	});
});

describe('listening refuses', () => {
	it('an EQ that would clip, before it plays it', async () => {
		const device = new Device(byCoefficients);
		const steep = stored([band('LSC', 200, 10, 8)], [band('LSC', 200, 10, 0.6)]);
		await expect(check(device, steep)).rejects.toThrow(/boosts by up to 25 dB.*clip/);
		expect(device.sweeps).toBe(1); // the reference
	});

	it('the reference itself, and an EQ changed while it played', async () => {
		const device = new Device(byCoefficients);
		await expect(check(device, stored(FLAT))).rejects.toThrow(/still holds the reference/);
		const session = new ListenSession(device.pull, device.rig());
		await session.measureReference();
		device.held = stored([band('PK', 1000, 6, 2)]);
		device.during = () => (device.held = stored([band('PK', 1000, 3, 2)]));
		await expect(session.listen()).rejects.toThrow(/changed while the sweep played/);
	});

	it('filters it can’t predict, and an input that hears too little', async () => {
		const notch = fieldsOnly([band('NO', 1000, 0, 2)]);
		const plain = new Device(() => []);
		await expect(check(plain, notch, fieldsOnly(FLAT))).rejects.toThrow(/what NO filters sound/);
		const quiet = new Device(() => [[1e-4, 0, 0, 0, 0]]);
		await expect(check(quiet, stored(FLAT))).rejects.toThrow(/above the noise/);
	});
});

describe('stored coefficients against the fields', () => {
	it('show an app that writes them differently, without playing anything', () => {
		const held = stored([FLAT[0]!, appShelf], [FLAT[0]!, appShelfHeard]);
		const [off, ...rest] = disagreements(held);
		expect(rest).toEqual([]);
		expect(off!.band).toBe(2);
		expect(off!.db).toBeGreaterThan(3);
	});

	it('pass where they differ by rounding, by a shelf’s convention or not at all', () => {
		const rounded = stored([band('PK', 1700, 6, 1.3984375)], [band('PK', 1700, 6, 1.4)]);
		expect(disagreements(rounded)).toEqual([]);
		const shelf = band('LSC', 200, 6, 0.8);
		const slope = { ...stored([shelf]) };
		slope.coefficients = { sampleRate: 96000, bands: [design(shelf, 96000, 'slope')!] };
		expect(disagreements(slope)).toEqual([]);
		expect(disagreements(fieldsOnly([appShelf]))).toEqual([]);
	});
});
