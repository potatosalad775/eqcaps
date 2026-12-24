// The device test against the bridge's simulated Walkplay device, whose sound runs through the
// coefficients it holds, as a CrinEar Protocol Micro's does.

import { describe, expect, it, vi } from 'vitest';
import type { Filter, Profile } from '@potatosalad775/eqcaps-core';
import {
	BridgeError,
	openDevice,
	protocolOf,
	type Biquad,
	type BridgeDevice,
	type PullResult
} from '@potatosalad775/eqcaps-device-bridge';
import { FakeWalkplay } from '../../../../../packages/device-bridge/test/fake-walkplay.ts';
import { profiles } from '../../../../../packages/device-bridge/test/data.ts';
import { evidenceText, readEvidence, stringFields } from '../evidence.ts';
import { citeEvidence, type Handoff } from '../handoff.ts';
import { design } from '../listen/predict.ts';
import { simulatedRig } from '../listen/simulated-rig.ts';
import { differences, readBackEqs, soundEqs } from './eqs.ts';
import { testEvidence } from './evidence.ts';
import { forgetEq, isBack, keep, NotReady, storedEq, storeEq } from './kept.ts';
import { summarize, summaryLines } from './result.ts';
import { restoreEq, runDeviceTest, type TestOptions } from './run.ts';

const MICRO = profiles.get('crinear-protocol-micro')!;
const sleep = async () => {};
const Q30 = 2 ** 30;

const toBytes = (b: Biquad) => {
	const d = new DataView(new ArrayBuffer(20));
	[b[0], b[1], b[2], -b[3], -b[4]].forEach((c, i) => d.setInt32(i * 4, Math.round(c * Q30), true));
	return new Uint8Array(d.buffer);
};
const toBiquad = (bytes: Uint8Array): Biquad => {
	const d = new DataView(bytes.buffer, bytes.byteOffset, 20);
	const c = (i: number) => d.getInt32(i * 4, true) / Q30;
	return [c(0), c(1), c(2), -c(3), -c(4)];
};

/** A Protocol Micro holding an EQ as Walkplay's web app writes it: a shelf of Q 4 at slope 0.8. */
class Micro extends FakeWalkplay {
	constructor() {
		super();
		this.bands.clear();
		for (let i = 0; i < 8; i++) {
			this.bands.set(i, [100 * (i + 1), 1, 0, 2, 0]);
			this.coefficients.set(i, toBytes([1, 0, 0, 0, 0]));
		}
		this.bands.set(1, [200, 4, 6, 1, 0]);
		const shelf: Filter = { type: 'LSC', freq: 200, gain: 6, q: 0.66 };
		this.coefficients.set(1, toBytes(design(shelf, 96000, 'q')!));
	}
	state = () =>
		JSON.stringify([
			this.preamp,
			...[...this.bands].map(([i, b]) => [
				i,
				b,
				Buffer.from(this.coefficients.get(i)!).toString('hex')
			])
		]);
	byCoefficients = () => ({
		biquads: [...this.coefficients.values()].map(toBiquad),
		preamp: this.preamp
	});
	/** As a Protocol Max: by the fields, whatever the coefficients. */
	byFields =
		(form: 'q' | 'slope' = 'q', rate = 48000) =>
		() => ({
			biquads: [...this.bands.values()].map(([freq, q, gain, type]) => {
				const name = (['LSC', 'PK', 'HSC', 'LPQ', 'HPQ'] as const)[type - 1]!;
				return design({ type: name, freq, q, gain }, rate, form)!;
			}),
			preamp: this.preamp
		});
}

const open = (t: FakeWalkplay, profile: Profile = MICRO) =>
	openDevice(t, protocolOf(profile)!, { profile, sleep });

async function test(t: Micro, options: Partial<TestOptions> = {}, profile: Profile = MICRO) {
	const [onKept, onRestored] = [vi.fn(), vi.fn()];
	const device = open(t, profile);
	const result = await runDeviceTest({ device, profile, onKept, onRestored, sleep, ...options });
	return { result, summary: summarize(result), onKept, onRestored };
}
/** With a cable: the device runs its DSP at `rate`. */
const cable = (playing: Parameters<typeof simulatedRig>[1], rate = 93750) => ({
	openRig: async () => simulatedRig(rate, playing)
});

describe('a device test of a Protocol Micro', () => {
	it('says the protocol is right, and leaves the device as it was', async () => {
		const t = new Micro();
		const before = t.state();
		const steps: string[] = [];
		const { result, summary, onKept, onRestored } = await test(t, {
			...cable(t.byCoefficients),
			onStep: (step, detail) => steps.push([step, detail].filter(Boolean).join(' '))
		});
		expect(summary).toMatchObject({ state: 'right', title: 'The protocol is right' });
		expect(summary.rows.map((r) => [r.state, r.text])).toEqual([
			['right', 'The device holds every EQ we sent'],
			['right', 'The sound matches'],
			['note', 'Your own EQ doesn’t sound the way its app shows it'],
			['right', 'Your own EQ is back']
		]);
		expect(summary.rows[1]!.details).toEqual([
			'Heard: peaks, low shelves, low-pass filters and high-pass filters.',
			'Every band plays 2.3% below its frequency.'
		]);
		expect(result.sound!.basis).toBe('coefficients');
		// Byte for byte, the app's own coefficients included.
		expect(t.state()).toBe(before);
		expect([onKept, onRestored].map((f) => f.mock.calls.length)).toEqual([1, 1]);
		// Nothing was saved: [1,0x01] is the save to flash.
		expect(t.sent).not.toContainEqual([0x01, 0x01]);
		expect(steps).toEqual([
			'keep',
			'send',
			'send 1 of 2',
			'send 2 of 2',
			'listen finding the level',
			'listen 1 of 4',
			'listen 2 of 4',
			'listen 3 of 4',
			'listen 4 of 4',
			'restore'
		]);
	});

	it('without a cable, says what it didn’t check', async () => {
		const { summary } = await test(new Micro());
		expect(summary).toMatchObject({ state: 'right', title: 'The device takes our EQs' });
		expect(summary.rows.map((r) => r.text)).toEqual([
			'The device holds every EQ we sent',
			'The sound wasn’t checked',
			'Your own EQ is back'
		]);
	});

	it('catches a handler that writes a shelf’s Q as its slope in the coefficients', async () => {
		// As this bridge did until 2026-12-24.
		const old = () => {
			const t = new Micro();
			const send = t.sendReport.bind(t);
			t.sendReport = async (id, data) => {
				await send(id, data);
				const band = t.bands.get(data[4]!);
				if (data[0] !== 1 || data[1] !== 9 || band?.[3] !== 1) return;
				const [freq, q, gain] = band;
				const sloped = design({ type: 'LSC', freq, q, gain }, 96000, 'slope');
				if (sloped) t.coefficients.set(data[4]!, toBytes(sloped));
			};
			return t;
		};
		const t = old();
		const { summary } = await test(t, cable(t.byCoefficients));
		expect(summary).toMatchObject({
			state: 'wrong',
			title: 'The protocol is wrong for low shelves'
		});
		expect(summary.rows[1]!.details[0]).toMatch(/^Low shelves: the coefficients the device plays/);
		// Without a cable, the stored coefficients are only a hint.
		const quiet = await test(old());
		expect(quiet.summary.state).toBe('unsure');
		expect(quiet.summary.rows[1]!.text).toBe('The device stores other filters than we sent');
	});

	it('hears a shelf whose Q is a slope, on a device that plays the fields', async () => {
		const t = new Micro();
		const { summary, result } = await test(t, cable(t.byFields('slope'), 48000));
		expect(result.sound!.basis).toBe('fields');
		expect(summary).toMatchObject({
			state: 'wrong',
			title: 'The protocol is wrong for low shelves'
		});
		expect(summary.rows[1]?.details).toContain('Low shelves: the device takes their Q as a slope.');
	});

	it('doesn’t play a filter its coefficients can’t hold', async () => {
		const shelves = { ...MICRO, band: { ...MICRO.band, types: ['PK', 'HSC'] } } as Profile;
		const t = new Micro();
		const { summary, result } = await test(t, cable(t.byCoefficients), shelves);
		expect(result.sound!.checks!.map((c) => [c.type, c.heard !== undefined])).toEqual([
			['PK', true],
			['HSC', false]
		]);
		expect(summary.title).toBe('The protocol is wrong for high shelves');
		// A device that plays the fields has no trouble with it.
		const max = new Micro();
		const fields = await test(max, cable(max.byFields(), 48000), shelves);
		expect(fields.summary.title).toBe('The protocol is right');
	});

	it('hears a preamp that isn’t applied, and bands that land elsewhere', async () => {
		const t = new Micro();
		const loud = () => ({ ...t.byCoefficients(), preamp: 0 });
		const { summary } = await test(t, cable(loud));
		expect(summary.title).toBe('The protocol is wrong for this device');
		expect(summary.rows.map((r) => r.text)).toContain('The preamp isn’t applied as sent');
		const slow = new Micro();
		const half = await test(slow, cable(slow.byCoefficients, 48000));
		expect(half.summary.state).toBe('wrong');
		expect(half.summary.rows[1]!.details[0]).toMatch(/^Peaks land 50\.0% below/);
	});

	it('reports values the device changed', async () => {
		const t = new Micro();
		const send = t.sendReport.bind(t);
		t.sendReport = async (id, data) => {
			await send(id, data);
			const band = t.bands.get(data[4]!);
			if (data[0] === 1 && data[1] === 3) t.preamp = Math.max(-10, t.preamp);
			if (band && band[0] > 16000) t.bands.set(data[4]!, band);
		};
		const { summary } = await test(t);
		expect(summary).toMatchObject({
			state: 'wrong',
			title: 'The protocol is wrong for this device'
		});
		expect(summary.rows[0]).toEqual({
			state: 'wrong',
			text: 'The device changed what we sent',
			details: ['Preamp: sent −16 dB, the device holds −10 dB']
		});
	});

	it('shows the values of a write the handler itself found changed', async () => {
		const t = new Micro();
		const before = t.state();
		const send = t.sendReport.bind(t);
		t.sendReport = async (id, data) => {
			await send(id, data);
			const band = t.bands.get(data[4]!);
			if (data[0] === 1 && data[1] === 9 && band) band[2] = Math.max(-12, Math.min(12, band[2]));
		};
		const { summary, result } = await test(t);
		expect(result.refused).toBeUndefined();
		expect(result.sent.map((s) => s.id)).toEqual(['spread', 'limits']);
		expect(summary.rows[0]).toMatchObject({ text: 'The device changed what we sent' });
		expect(summary.rows[0]!.details).toContain('Band 1 gain: sent −15 dB, the device holds −12 dB');
		expect(t.state()).toBe(before);
	});

	it('says so when the device refuses a write, with the user’s EQ still there', async () => {
		const t = new Micro();
		t.stuck = 'band';
		const { summary, result } = await test(t);
		expect(result.refused).toMatch(/not taken/);
		expect(summary.state).toBe('wrong');
		expect(summary.rows.at(-1)!.text).toBe('Your own EQ is back');
	});

	it('keeps what it found when the cable isn’t heard', async () => {
		const t = new Micro();
		const before = t.state();
		const rig = simulatedRig(48000, t.byCoefficients);
		rig.calibrate = async () => {
			throw new Error('The input doesn’t hear the test tone.');
		};
		const { summary } = await test(t, { openRig: async () => rig });
		expect(summary.title).toBe('The device takes our EQs, but how it sounds is unknown');
		expect(summary.rows.map((r) => r.state)).toEqual(['right', 'unsure', 'right']);
		expect(t.state()).toBe(before);
	});

	it('puts the EQ back when it is stopped, or the device fails in the middle', async () => {
		const t = new Micro();
		const before = t.state();
		const stop = new AbortController();
		const { summary } = await test(t, {
			signal: stop.signal,
			onStep: (_, detail) => detail?.startsWith('2') && stop.abort()
		});
		expect(summary.title).toBe('Test stopped');
		expect(t.state()).toBe(before);

		const gone = new Micro();
		const send = gone.sendReport.bind(gone);
		let writes = 0;
		gone.sendReport = async (id, data) => {
			if (data[0] === 1 && ++writes > 12) throw new BridgeError('transport', 'unplugged');
			return send(id, data);
		};
		const lost = await test(gone);
		expect(lost.result).toMatchObject({ error: 'unplugged', restored: false });
		expect(lost.onRestored).not.toHaveBeenCalled();
		expect(lost.summary.rows.at(-1)!.text).toBe('Your own EQ isn’t back yet');
		// Plugged in again, from what was kept.
		gone.sendReport = send;
		expect(await restoreEq(open(gone), MICRO, lost.result.kept, { sleep })).toBe(true);
		expect(gone.state()).toBe(before);
	});
});

/** A device with presets, in memory, for the rules about them. */
function presets(over: Partial<BridgeDevice['capabilities']>, slot: number | null, enabled = true) {
	let held: PullResult = { filters: [{ type: 'PK', freq: 100, gain: 1, q: 1 }] };
	const device = {
		identity: { usb: { vendorId: '0x1' } },
		protocol: { handler: 'fiio-usb-hid' },
		capabilities: {
			readsCurrentSlot: true,
			readsEnabled: true,
			canEnable: true,
			writesSlot: true,
			wire: { freq: { min: 1, max: 1e5, step: 1 }, gain: { min: -99, max: 99 } },
			slots: [
				{ id: 0, name: 'Rock' },
				{ id: 7, name: 'Custom', writable: true }
			],
			...over
		},
		currentSlot: async () => slot,
		eqEnabled: async () => enabled,
		setEnabled: vi.fn(async (_: boolean, to: number) => void (slot = to)),
		firmware: async () => null,
		pull: async () => structuredClone(held),
		push: vi.fn(async ({ filters }: { filters: Filter[] }) => {
			held = { filters: structuredClone(filters) };
			if (over.writesUnsaved) slot = null;
			return { reconnect: over.disconnectOnSave === true };
		})
	};
	return device as unknown as BridgeDevice & typeof device;
}

describe('the user’s own EQ', () => {
	it('is out of reach on a device that is off, on a built-in preset, or doesn’t say', async () => {
		await expect(keep(presets({}, 7, false))).rejects.toThrow(/EQ is off/);
		await expect(keep(presets({}, 0))).rejects.toThrow(
			/built-in “Rock” preset\. Switch it to Custom/
		);
		await expect(keep(presets({ readsCurrentSlot: false }, null))).rejects.toThrow(NotReady);
		await expect(keep(presets({ slots: [], writesTo: 7 }, 3))).rejects.toThrow(/custom preset/);
		const other = presets({ writesSlot: false, slots: [{ id: 3, name: 'Custom' }] }, 0);
		await expect(keep(other)).rejects.toThrow(NotReady);
		expect(await keep(presets({}, 7))).toMatchObject({ slot: 7 });
	});

	it('is on the preset it was on, after writes that weren’t saved', async () => {
		const device = presets({ writesUnsaved: true }, 7);
		const kept = await keep(device);
		await device.push({ filters: [] });
		expect(await restoreEq(device, MICRO, kept, { sleep })).toBe(true);
		expect(device.push.mock.lastCall![0]).toMatchObject({ slot: 7, save: false });
		expect(device.setEnabled).toHaveBeenCalledWith(true, 7);
	});

	it('comes back through a device that restarts after every write', async () => {
		const device = presets({ disconnectOnSave: true, slots: [] }, null);
		const before = await device.pull();
		const reconnect = vi.fn(async () => device);
		const profile = { ...MICRO, bandCount: 1 };
		const result = await runDeviceTest({
			device,
			profile,
			reconnect,
			onKept: () => {},
			onRestored: () => {},
			sleep
		});
		expect(result).toMatchObject({ restored: true, saved: true });
		expect(reconnect).toHaveBeenCalledTimes(3);
		expect(await device.pull()).toEqual(before);
	});

	it('is kept in the browser for that device alone', async () => {
		const map = new Map<string, string>();
		const store = {
			getItem: (k: string) => map.get(k) ?? null,
			setItem: (k: string, v: string) => void map.set(k, v),
			removeItem: (k: string) => void map.delete(k)
		};
		const device = open(new Micro());
		const kept = await keep(device);
		storeEq(device, kept, store);
		expect(isBack(kept, storedEq(device, store)!.held)).toBe(true);
		expect(storedEq(presets({}, 7), store)).toBeNull();
		forgetEq(store);
		expect(storedEq(device, store)).toBeNull();
	});
});

describe('the EQs sent', () => {
	it.each([...profiles.values()].filter((p) => p.protocol && p.bandCount).map((p) => [p.id, p]))(
		'%s: within the profile, one boost at most at its limit, no boosted high shelf',
		(_, profile) => {
			const [spread, limits] = readBackEqs(profile, true);
			for (const { write } of [spread!, limits!]) {
				expect(write.filters).toHaveLength(profile.bandCount!);
				expect(write.filters.some((f) => f.type === 'HSC' && f.gain > 0)).toBe(false);
			}
			expect(limits!.write.filters.filter((f) => f.gain > 0).length).toBeLessThanOrEqual(1);
			for (const { write, type } of soundEqs(profile, true)) {
				expect(write.filters.filter((f) => f.type === type).length).toBeGreaterThan(0);
				expect(Math.max(...write.filters.map((f) => f.gain))).toBeLessThanOrEqual(6.5);
			}
		}
	);

	it('come back equal within half a wire step, an idle band as off', () => {
		const wire = {
			freq: { min: 1, max: 20000, step: 1 },
			q: { min: 0, max: 10, step: 0.1 },
			gain: { min: -12, max: 12, step: 0.5 }
		};
		const sent = {
			filters: [
				{ type: 'PK', freq: 100, gain: 3, q: 1 },
				{ type: 'PK', freq: 200, gain: 0, q: 1 }
			] as Filter[]
		};
		const held = (f: Partial<Filter>) => ({ filters: [{ ...sent.filters[0]!, ...f }, null] });
		expect(differences(sent, held({ q: 1.04, gain: 3.2 }), wire)).toEqual([]);
		expect(differences(sent, held({ gain: 2 }), wire)).toEqual([
			{ band: 1, field: 'gain', sent: 3, held: 2 }
		]);
		expect(differences(sent, { filters: [null, null] }, wire)).toEqual([
			{ band: 1, field: 'band' }
		]);
	});
});

describe('the evidence file', () => {
	const first = readEvidence({
		transport: 'hid',
		identity: { usb: { vendorId: '0x3302', productId: '0xc20f' } },
		handler: 'walkplay-hid',
		experimental: false,
		pull: { filters: [] },
		findings: [],
		commit: 'abc1234',
		date: '2026-12-24'
	});

	it('keeps every EQ sent and heard, and lists the input’s name for review', async () => {
		const t = new Micro();
		const { result } = await test(t, cable(t.byCoefficients));
		const report = testEvidence(first, result, 'Alex’s dongle');
		expect(report.experiments.map((e) => e.id)).toEqual([
			'read',
			'spread',
			'limits',
			'flat',
			'reference',
			'probe',
			'sound-PK',
			'sound-LSC',
			'sound-LPQ',
			'sound-HPQ'
		]);
		expect(report.device.firmware).toBe('1.0.3');
		const listed = stringFields(report);
		expect(listed.filter((f) => f.personal).map((f) => f.pointer)).toEqual([
			'/device/firmware',
			'/listening/input'
		]);
		expect(listed.filter((f) => f.pointer.startsWith('/experiments')).map((f) => f.value)).toEqual(
			report.experiments.map((e) => e.id)
		);
		expect(evidenceText(report).length).toBeLessThan(60000);
	});

	it('is a measurement where it listened and a read-back where it didn’t', async () => {
		const { summary } = await test(new Micro());
		const path = 'evidence/crinear-protocol-micro/2026-12-24-abcdef.json';
		const cite = (heard: boolean) =>
			citeEvidence(
				{ meta: { status: 'draft', sources: [], notes: 'Before.' } } as never,
				{
					evidence: { path, text: '' },
					date: '2026-12-24',
					tested: { heard, notes: summaryLines(summary) }
				} as unknown as Handoff
			).meta!;
		expect(cite(true).sources[0]).toEqual({ kind: 'measurement', ref: path, date: '2026-12-24' });
		expect(cite(false).sources[0]!.kind).toBe('community');
		expect(cite(false).notes).toBe(
			'Before.\nDevice test with the eqcaps inspector on 2026-12-24: The device takes our EQs. The device holds every EQ we sent.'
		);
	});
});
