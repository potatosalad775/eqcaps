// For tests: an audio path through a simulated device. The sweep runs through the filters its
// firmware makes of the EQ it holds, in the time domain, at the rate its DSP runs.

import type { Biquad } from '@potatosalad775/eqcaps-device-bridge';
import { sweep } from './measure.ts';
import type { Rig } from './session.ts';

export function simulatedRig(
	rate: number,
	/** What the device plays now. */
	playing: () => { biquads: readonly Biquad[]; preamp: number },
	/** Runs while the sweep plays. */
	during = () => {}
): Rig & { close(): Promise<void> } {
	let seed = 1;
	const noise = () => ((seed = (seed * 48271) % 2147483647) / 2147483647 - 0.5) * 2e-4;
	return {
		sampleRate: rate,
		calibrate: async () => ({ outputDb: -18, inputPeakDb: -22 }),
		capture: async (play) => {
			if (!play) return new Float32Array(rate * 3).map(noise);
			const { biquads, preamp } = playing();
			const gain = 10 ** (preamp / 20);
			let x = sweep(rate, 3, -22).map((v) => v * gain);
			for (const [b0, b1, b2, a1, a2] of biquads) {
				let [x1, x2, y1, y2] = [0, 0, 0, 0];
				x = x.map((v) => {
					const y = b0 * v + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
					[x2, x1, y2, y1] = [x1, v, y1, y];
					return y;
				});
			}
			during();
			return x.map((v) => v + noise());
		},
		close: async () => {}
	};
}
