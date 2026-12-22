// The measuring half of the loopback spike: sweep, spectrum and curve comparison, with no I/O.
// Every result is a difference from a flat measurement of the same sweep, so the DAC's, the
// adapter's and the cable's own responses cancel, and only the magnitude is used, so the playback
// and capture clocks need no alignment.

/** The frequencies curves are compared at: 1/24 octave from 40 Hz to 16 kHz. */
export const GRID: readonly number[] = Array.from(
	{ length: Math.floor(Math.log2(16000 / 40) * 24) + 1 },
	(_, i) => 40 * 2 ** (i / 24)
);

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

/** [b0, b1, b2, a1, a2], normalized by a0. */
export type Biquad = readonly [number, number, number, number, number];

/** The gain in dB of `c` at `freq`, when it runs at `sampleRate`. */
export function biquadDb([b0, b1, b2, a1, a2]: Biquad, freq: number, sampleRate: number): number {
	const w = (2 * Math.PI * freq) / sampleRate;
	const power = (x0: number, x1: number, x2: number) =>
		(x0 + x1 * Math.cos(w) + x2 * Math.cos(2 * w)) ** 2 +
		(x1 * Math.sin(w) + x2 * Math.sin(2 * w)) ** 2;
	return 10 * Math.log10((power(b0, b1, b2) + 1e-30) / (power(1, a1, a2) + 1e-30));
}

/** The RBJ peak or low shelf with alpha = sin(w) / 2Q, designed at `sampleRate`. */
export function rbj(
	type: 'PK' | 'LSC',
	freq: number,
	gain: number,
	q: number,
	sampleRate = 96000
): Biquad {
	const A = 10 ** (gain / 40);
	const w = (2 * Math.PI * freq) / sampleRate;
	const cos = Math.cos(w);
	const alpha = Math.sin(w) / (2 * q);
	if (type === 'PK') {
		const a0 = 1 + alpha / A;
		return [
			(1 + alpha * A) / a0,
			(-2 * cos) / a0,
			(1 - alpha * A) / a0,
			(-2 * cos) / a0,
			(1 - alpha / A) / a0
		];
	}
	const s = 2 * Math.sqrt(A) * alpha;
	const a0 = A + 1 + (A - 1) * cos + s;
	return [
		(A * (A + 1 - (A - 1) * cos + s)) / a0,
		(2 * A * (A - 1 - (A + 1) * cos)) / a0,
		(A * (A + 1 - (A - 1) * cos - s)) / a0,
		(-2 * (A - 1 + (A + 1) * cos)) / a0,
		(A + 1 + (A - 1) * cos - s) / a0
	];
}

/** Something the device may be doing, and the curve over `GRID` it would give. */
export interface Hypothesis {
	id: string;
	label: string;
	curve: number[];
}

export interface Match {
	id: string;
	label: string;
	/** Level difference between the measurement and the curve, dB, taken out of `rms`. */
	offset: number;
	rms: number;
}

/** How well `predicted` matches `measured` where `usable`, a level difference aside. */
function compare(measured: number[], predicted: number[], usable: boolean[]) {
	const errors = measured.flatMap((m, i) => (usable[i] ? [m - predicted[i]!] : []));
	const offset = errors.reduce((a, b) => a + b, 0) / errors.length;
	const rms = Math.sqrt(errors.reduce((a, e) => a + (e - offset) ** 2, 0) / errors.length);
	return { offset, rms };
}

/** The hypotheses, best match first. */
export function rank(measured: number[], hypotheses: Hypothesis[], usable: boolean[]): Match[] {
	return hypotheses
		.map(({ id, label, curve }) => ({ id, label, ...compare(measured, curve, usable) }))
		.sort((a, b) => a.rms - b.rms);
}

/** The best match, or null when it isn't close, or another one is about as close. */
export function winner(matches: Match[]): Match | null {
	const [best, next] = matches;
	if (!best || best.rms > 1) return null;
	return !next || next.rms > Math.max(2 * best.rms, best.rms + 0.15) ? best : null;
}

export interface Peak {
	freq: number;
	gain: number;
	q: number;
	offset: number;
	rms: number;
}

/** The peaking filter closest to `measured`, by coordinate descent from its highest point. */
export function fitPeak(measured: number[], usable: boolean[]): Peak {
	const values = measured.filter((_, i) => usable[i]);
	const median = [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)]!;
	let top = usable.indexOf(true);
	measured.forEach((m, i) => {
		if (usable[i] && Math.abs(m - median) > Math.abs(measured[top]! - median)) top = i;
	});
	let p = { freq: GRID[top]!, gain: measured[top]! - median, q: 2 };
	const score = (x: typeof p) => {
		const c = rbj('PK', x.freq, x.gain, x.q);
		return compare(
			measured,
			GRID.map((f) => biquadDb(c, f, 96000)),
			usable
		);
	};
	let best = score(p);
	for (let step = 0.25; step > 0.0002;) {
		const tries = [step, -step].flatMap((d) => [
			{ ...p, freq: p.freq * 2 ** (d / 2) },
			{ ...p, gain: p.gain + d * 4 },
			{ ...p, q: p.q * 2 ** (d * 2) }
		]);
		let moved = false;
		for (const t of tries) {
			if (t.freq < 20 || t.freq > 20000 || t.q < 0.05 || t.q > 50) continue;
			const s = score(t);
			if (s.rms < best.rms) [best, p, moved] = [s, t, true];
		}
		if (!moved) step /= 2;
	}
	return { ...p, ...best };
}
