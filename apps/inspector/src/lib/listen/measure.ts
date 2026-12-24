// The measuring half of a listening check: the sweep, its spectrum and the curve of a biquad, with
// no I/O. Every result is a difference between two measurements of the same sweep, so the device's,
// the input's and the cable's own responses cancel, and only the magnitude is used, so the playback
// and capture clocks need no alignment.

import type { Biquad } from '@potatosalad775/eqcaps-device-bridge';

/** The frequencies curves are compared at: 1/24 octave from 40 Hz to 16 kHz. */
export const GRID: readonly number[] = Array.from(
	{ length: Math.floor(Math.log2(16000 / 40) * 24) + 1 },
	(_, i) => 40 * 2 ** (i / 24)
);

export const mean = (values: readonly number[]) =>
	values.reduce((a, b) => a + b, 0) / values.length;

/** An exponential sweep from 25 Hz to 20 kHz (or just under Nyquist), peaking at `level` dBFS. */
export function sweep(sampleRate: number, seconds: number, level: number): Float32Array {
	const n = Math.round(sampleRate * seconds);
	const [f0, f1] = [25, Math.min(20000, sampleRate * 0.45)];
	const k = Math.log(f1 / f0);
	const amplitude = 10 ** (level / 20);
	const fade = Math.round(sampleRate * 0.01);
	return Float32Array.from({ length: n }, (_, i) => {
		const edge = Math.min(1, i / fade, (n - 1 - i) / fade);
		const phase = ((2 * Math.PI * f0 * seconds) / k) * (Math.exp((k * i) / n) - 1);
		return amplitude * edge * Math.sin(phase);
	});
}

/** In-place radix-2 FFT; the length is a power of two. */
function fft(re: Float64Array, im: Float64Array) {
	const n = re.length;
	for (let i = 1, j = 0; i < n; i++) {
		let bit = n >> 1;
		for (; j & bit; bit >>= 1) j ^= bit;
		j ^= bit;
		if (i < j) {
			[re[i], re[j]] = [re[j]!, re[i]!];
			[im[i], im[j]] = [im[j]!, im[i]!];
		}
	}
	for (let size = 2; size <= n; size *= 2) {
		const half = size / 2;
		for (let k = 0; k < half; k++) {
			const c = Math.cos((-2 * Math.PI * k) / size);
			const s = Math.sin((-2 * Math.PI * k) / size);
			for (let a = k; a < n; a += size) {
				const b = a + half;
				const x = re[b]! * c - im[b]! * s;
				const y = re[b]! * s + im[b]! * c;
				re[b] = re[a]! - x;
				im[b] = im[a]! - y;
				re[a]! += x;
				im[a]! += y;
			}
		}
	}
}

/** Power in dB at each `GRID` frequency, averaged over 1/24 octave. */
export function spectrum(samples: Float32Array, sampleRate: number): number[] {
	const n = 2 ** Math.ceil(Math.log2(samples.length));
	const re = new Float64Array(n);
	re.set(samples);
	const im = new Float64Array(n);
	fft(re, im);
	const edge = 2 ** (1 / 48);
	return GRID.map((f) => {
		const from = Math.floor((f / edge / sampleRate) * n);
		const to = Math.max(from, Math.ceil(((f * edge) / sampleRate) * n));
		let sum = 0;
		for (let i = from; i <= to; i++) sum += re[i]! ** 2 + im[i]! ** 2;
		return 10 * Math.log10(sum / (to - from + 1) + 1e-30);
	});
}

/** The gain in dB of `c` at `freq`, when it runs at `sampleRate`. */
export function biquadDb([b0, b1, b2, a1, a2]: Biquad, freq: number, sampleRate: number): number {
	const w = (2 * Math.PI * freq) / sampleRate;
	const power = (x0: number, x1: number, x2: number) =>
		(x0 + x1 * Math.cos(w) + x2 * Math.cos(2 * w)) ** 2 +
		(x1 * Math.sin(w) + x2 * Math.sin(2 * w)) ** 2;
	return 10 * Math.log10((power(b0, b1, b2) + 1e-30) / (power(1, a1, a2) + 1e-30));
}

/** How far `measured` is from `predicted` where `usable`, a level difference aside. */
export function compare(
	measured: readonly number[],
	predicted: readonly number[],
	usable: readonly boolean[]
): { offset: number; rms: number } {
	const errors = measured.flatMap((m, i) => (usable[i] ? [m - predicted[i]!] : []));
	const offset = mean(errors);
	return { offset, rms: Math.sqrt(mean(errors.map((e) => (e - offset) ** 2))) };
}
