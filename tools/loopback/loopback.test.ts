// The spike against a simulated Protocol Micro whose audio runs through the filter it was sent, by
// its coefficients or by its fields.

import { describe, expect, it } from 'vitest';
import type { Filter } from '@potatosalad775/eqcaps-core';
import type { HidTransport } from '@potatosalad775/eqcaps-device-bridge';
import { biquadDb, GRID, rbj, sweep, type Biquad } from './measure.ts';
import { MICRO, openMicro, sentBiquad } from './micro.ts';
import { MAX_LEVEL, plans, run, type Rig } from './run.ts';

type Firmware = 'coefficients' | 'parameters' | 'deaf' | 'mutes shelves';
const RATE = 48000;

class FakeMicro implements HidTransport {
	readonly kind = 'hid' as const;
	readonly vendorId = MICRO.vendorId;
	readonly productId = MICRO.productId;
	readonly productName = 'Protocol Micro';
	readonly collections = [];
	readonly commands: number[] = [];
	readonly bands: Uint8Array[] = Array.from({ length: 8 }, (_, i) => {
		const d = new Uint8Array(37);
		// 1000 Hz, Q 1, 3 dB, PK, preset 1.
		d.set([0x80, 9, 0, 0, i]);
		d.set([0xe8, 3, 0, 1, 0, 3, 2, 0, 1], 27);
		// Coefficients that aren't what the bridge would write for it, as another app's may be.
		d.set([0x11 * (i + 1), 0x22, 0x33, 0x40], 7);
		return d;
	});
	playing = [...this.bands];
	private readonly listeners = new Set<(id: number, d: Uint8Array) => void>();

	async sendReport(_: number, d: Uint8Array) {
		if (d[0] === 1) {
			this.commands.push(d[1]!);
			if (d[1] === 9) this.bands[d[4]!] = Uint8Array.from(d);
			if (d[1] === 0x0a) this.playing = [...this.bands];
			return;
		}
		const answer =
			d[1] === 9
				? Uint8Array.from(this.bands[d[4] ?? 0]!)
				: Uint8Array.from([0x80, d[1]!, 2, 0, 0xfe, 0]);
		answer[0] = 0x80;
		for (const l of [...this.listeners]) l(0x4b, answer);
	}
	async sendFeatureReport() {}
	async receiveFeatureReport() {
		return new Uint8Array();
	}
	onInputReport(l: (id: number, d: Uint8Array) => void) {
		this.listeners.add(l);
		return () => void this.listeners.delete(l);
	}
	async close() {}

	/** The first band as the firmware filters it, at the rate the DSP runs. */
	filter(firmware: Firmware): Biquad {
		const d = this.playing[0]!;
		if (firmware === 'deaf') return [1, 0, 0, 0, 0];
		if (firmware === 'mutes shelves' && d[33] === 1) return [0, 0, 0, 0, 0];
		if (firmware !== 'parameters') return sentBiquad([{ reportId: 0x4b, data: d }]);
		const u16 = (i: number) => d[i]! | (d[i + 1]! << 8);
		return rbj(d[33] === 1 ? 'LSC' : 'PK', u16(27), u16(31) / 256, u16(29) / 256, RATE);
	}
}

function rigFor(micro: FakeMicro, firmware: Firmware): Rig {
	let seed = 1;
	const noise = () => ((seed = (seed * 48271) % 2147483647) / 2147483647 - 0.5) * 2e-4;
	return {
		sampleRate: RATE,
		calibrate: async () => ({ outputDb: -20, inputPeakDb: -20 }),
		async capture(play) {
			const x = play ? sweep(RATE, 3, -20) : new Float32Array(RATE * 3);
			const [b0, b1, b2, a1, a2] = micro.filter(firmware);
			let [x1, x2, y1, y2] = [0, 0, 0, 0];
			return x.map((v) => {
				const y = b0 * v + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
				[x2, x1, y2, y1] = [x1, v, y1, y];
				return y + noise();
			});
		}
	};
}

async function simulate(firmware: Firmware) {
	const micro = new FakeMicro();
	const device = openMicro(
		micro,
		() => {},
		async () => {}
	);
	const before = await device.read();
	const report = await run(device, rigFor(micro, firmware), before, { log: () => {} });
	const best = Object.fromEntries(
		report.experiments.map((e) => [e.id, e.clear ? (e.matches[0]?.id ?? 'found') : null])
	);
	return { micro, before, report, best };
}

describe('the loopback spike', () => {
	it('tells a firmware that filters by coefficients, and the rate it runs them at', async () => {
		const { report, best } = await simulate('coefficients');
		expect(report.error).toBeUndefined();
		// Designed for 96 kHz and run at 48: everything lands an octave low.
		expect(report.experiments[0]!.peak!.freq).toBeCloseTo(500, -1);
		expect(best['conflict-low-high']).toBe('coefficients-48000');
		expect(best['conflict-high-low']).toBe('coefficients-48000');
		expect(best.shelf).toBe('coefficients-48000');
		expect(best['steep-shelf']).toBe('coefficients-48000');
		expect(report.drift).toBeLessThan(0.1);
	});

	it('tells a firmware that filters by the fields', async () => {
		const { report, best } = await simulate('parameters');
		expect(report.experiments[0]!.peak!.freq / 1000).toBeCloseTo(1, 2);
		expect(best).toEqual({
			control: 'found',
			'conflict-low-high': 'parameters',
			'conflict-high-low': 'parameters',
			shelf: 'shelf-q',
			'steep-shelf': 'design'
		});
	});

	it('says when a band silences the output', async () => {
		const { report } = await simulate('mutes shelves');
		expect(report.error).toBeUndefined();
		expect(report.experiments.at(-1)!.verdict).toMatch(/silent/);
	});

	it('sends nothing that could clip at the loudest level it plays', () => {
		for (const { id, frames, hypotheses } of plans()) {
			const curves = [
				GRID.map((f) => biquadDb(sentBiquad(frames), f, 96000)),
				...hypotheses.map((h) => h.curve)
			];
			expect(Math.max(...curves.flat()), id).toBeLessThan(-MAX_LEVEL);
		}
	});

	it('stops when an ordinary peak is not heard', async () => {
		const { report } = await simulate('deaf');
		expect(report.error).toMatch(/did not show up/);
		expect(report.experiments).toHaveLength(1);
	});

	it('never saves, and puts the EQ back, after a failure too', async () => {
		for (const firmware of ['coefficients', 'deaf'] as const) {
			const { micro, before, report } = await simulate(firmware);
			expect(micro.commands).not.toContain(0x01);
			expect(report.after).toEqual(before);
			expect(report.problems).toEqual([]);
		}
	});

	it('refuses another device', () => {
		const other = Object.assign(new FakeMicro(), { productId: 1 });
		expect(() => openMicro(other, () => {})).toThrow(/Not a Protocol Micro/);
	});

	it('sends a band whose fields and coefficients disagree only where asked', async () => {
		const { conflictFrames, applyFrames, flatBands } = await import('./micro.ts');
		const at = (freq: number): Filter => ({ type: 'PK', freq, q: 2, gain: 8 });
		const mixed = conflictFrames(at(300), at(3000))[0]!.data;
		const [low, high] = [300, 3000].map(
			(f) => applyFrames([at(f), ...flatBands().slice(1)])[0]!.data
		);
		expect(mixed.slice(27)).toEqual(low!.slice(27));
		expect(mixed.slice(7, 27)).toEqual(high!.slice(7, 27));
	});
});
