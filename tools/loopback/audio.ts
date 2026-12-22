// The spike's audio path: Web Audio out to the DAC and in from the adapter.

import { sweep } from './measure.ts';
import type { Rig } from './run.ts';

const SECONDS = 3;
/** Silence before and after a signal, for the output's and the input's latency. */
const LEAD = 0.3;
const TAIL = 0.7;
/** The loudest playback level: a boosted shelf overshoots its 10 dB, and must not clip. */
const MAX_LEVEL = -18;
/** The input peak to stay under with a flat EQ, for the same reason. */
const MAX_INPUT = -20;

const db = (x: number) => 20 * Math.log10(x + 1e-9);
const peakOf = (x: Float32Array) => x.reduce((m, v) => Math.max(m, Math.abs(v)), 0);

/** The level of `freq` in `x`, dBFS, whatever else is in it. */
function toneDb(x: Float32Array, freq: number, sampleRate: number): number {
	let re = 0;
	let im = 0;
	x.forEach((v, i) => {
		// Hann window, so a loud hum doesn't leak into the tone.
		const w = v * (1 - Math.cos((2 * Math.PI * i) / x.length));
		re += w * Math.cos((2 * Math.PI * freq * i) / sampleRate);
		im += w * Math.sin((2 * Math.PI * freq * i) / sampleRate);
	});
	return db((2 * Math.hypot(re, im)) / x.length);
}

/** `sink` is where the signal goes: the context's destination, or a node in a test. */
export async function openRig(
	ctx: AudioContext,
	stream: MediaStream,
	log: (message: string) => void,
	sink: AudioNode = ctx.destination
): Promise<Rig> {
	await ctx.audioWorklet.addModule('./recorder.js');
	const recorder = new AudioWorkletNode(ctx, 'recorder', { outputChannelCount: [1] });
	const input = ctx.createMediaStreamSource(stream);
	input.connect(recorder);
	// The recorder outputs silence; it only runs while something pulls it.
	recorder.connect(ctx.destination);
	let level = MAX_LEVEL;
	/** The input channel the signal is on, once found. */
	let channel = 0;

	async function record(signal: Float32Array | null, seconds: number): Promise<Float32Array[]> {
		const chunks: Float32Array[][] = [];
		recorder.port.onmessage = (e: MessageEvent<Float32Array[]>) => void chunks.push(e.data);
		const source = ctx.createBufferSource();
		// Both channels carry the signal, so an adapter that joins them can't short one to silence.
		source.buffer = ctx.createBuffer(2, Math.round(seconds * ctx.sampleRate), ctx.sampleRate);
		if (signal) for (const c of [0, 1]) source.buffer.getChannelData(c).set(signal);
		source.connect(sink);
		recorder.port.postMessage(true);
		const ended = new Promise((resolve) => (source.onended = resolve));
		source.start(ctx.currentTime + LEAD);
		await ended;
		await new Promise((resolve) => setTimeout(resolve, TAIL * 1000));
		recorder.port.postMessage(false);
		recorder.port.onmessage = null;
		source.disconnect();
		const channels = Math.max(0, ...chunks.map((c) => c.length));
		if (channels === 0) throw new Error('The input delivered no audio');
		return Array.from({ length: channels }, (_, c) => {
			const parts = chunks.map((chunk) => chunk[c] ?? new Float32Array(chunk[0]!.length));
			const out = new Float32Array(parts.reduce((n, p) => n + p.length, 0));
			let at = 0;
			for (const p of parts) {
				out.set(p, at);
				at += p.length;
			}
			return out;
		});
	}

	return {
		sampleRate: ctx.sampleRate,
		async calibrate() {
			const freq = 997;
			const quiet = await record(null, 0.5);
			let found: { outputDb: number; inputPeakDb: number } | null = null;
			let heard = -Infinity;
			for (let out = -60; out <= MAX_LEVEL; out += 6) {
				const amplitude = 10 ** (out / 20);
				const tone = Float32Array.from(
					{ length: ctx.sampleRate / 2 },
					(_, i) => amplitude * Math.sin((2 * Math.PI * freq * i) / ctx.sampleRate)
				);
				const got = await record(tone, 0.5);
				const over = got.map(
					(x, c) =>
						toneDb(x, freq, ctx.sampleRate) -
						toneDb(quiet[c] ?? new Float32Array(1), freq, ctx.sampleRate)
				);
				const best = over.indexOf(Math.max(...over));
				const peak = db(peakOf(got[best]!));
				log(
					`  ${out} dBFS out: ${peak.toFixed(0)} dBFS in, ${over[best]!.toFixed(0)} dB over noise`
				);
				if (peak > MAX_INPUT) break;
				heard = over[best]!;
				channel = best;
				found = { outputDb: out, inputPeakDb: peak };
			}
			if (!found) {
				throw new Error(
					"The input is too loud even at the quietest level. Turn down the Protocol Micro's volume or the input level in the system's sound settings."
				);
			}
			if (heard < 25) {
				throw new Error(
					'The input does not hear the test tone. Check the devices chosen, the cable, and that the system shows the adapter as a microphone.'
				);
			}
			level = found.outputDb;
			return found;
		},
		async capture(play) {
			const got = await record(play ? sweep(ctx.sampleRate, SECONDS, level) : null, SECONDS);
			const samples = got[channel]!;
			if (peakOf(samples) > 0.97) throw new Error('The input clipped. Lower the input level.');
			return samples;
		}
	};
}
