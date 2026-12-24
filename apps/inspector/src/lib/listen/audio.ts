// The audio path of a device test's sound check: Web Audio out through the device under test, and in from
// the input its output is wired to.

import { sweep } from './measure.ts';
import recorderUrl from './recorder.js?url&no-inline';
import type { Level, Rig } from './session.ts';

const SECONDS = 3;
/** Silence before and after a signal, for the output's and the input's latency. */
const LEAD = 0.3;
const TAIL = 0.7;
/** The loudest playback level, dBFS: it leaves room for the boost of an EQ. */
const MAX_LEVEL = -18;
/** The input peak to stay under with the reference set, for the same reason. */
const MAX_INPUT = -20;

/** Everything the browser would do to a voice call's microphone is off. */
const RAW = { echoCancellation: false, noiseSuppression: false, autoGainControl: false };

const db = (x: number) => 20 * Math.log10(x + 1e-9);
const peakOf = (x: Float32Array) => x.reduce((m, v) => Math.max(m, Math.abs(v)), 0);

export interface AudioChoice {
	id: string;
	label: string;
}

/** Asks for the microphone, which the browser wants before it names any device, then lists them. */
export async function audioDevices(): Promise<{ outputs: AudioChoice[]; inputs: AudioChoice[] }> {
	const stream = await navigator.mediaDevices.getUserMedia({ audio: RAW });
	stream.getTracks().forEach((t) => t.stop());
	const all = await navigator.mediaDevices.enumerateDevices();
	const of = (kind: MediaDeviceKind) =>
		all
			// The "default" and "communications" entries repeat a device of the list.
			.filter((d) => d.kind === kind && !['default', 'communications'].includes(d.deviceId))
			.map((d) => ({ id: d.deviceId, label: d.label || 'Unnamed device' }));
	return { outputs: of('audiooutput'), inputs: of('audioinput') };
}

const INPUT_KEY = 'eqcaps-inspector:audio-input';

export function rememberInput(id: string): void {
	try {
		localStorage.setItem(INPUT_KEY, id);
	} catch {
		// It is then asked for again.
	}
}

/**
 * The input the cable most likely goes to: the one used last, or the only one that is neither the
 * computer's own microphone nor the tested device's. '' where the user has to say.
 */
export function likelyInput(inputs: readonly AudioChoice[], device?: string): string {
	let last: string | null = null;
	try {
		last = localStorage.getItem(INPUT_KEY);
	} catch {
		// Private mode.
	}
	if (last && inputs.some((d) => d.id === last)) return last;
	const others = inputs.filter(
		(d) =>
			!/built-in|macbook|internal|iphone|array/i.test(d.label) &&
			!(device && d.label.includes(device))
	);
	return others.length === 1 ? others[0]!.id : '';
}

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

/** Opens the path from `output` to `input`, by the ids `audioDevices` gave. */
export async function openRig(
	output: string,
	input: string
): Promise<Rig & { close(): Promise<void> }> {
	const stream = await navigator.mediaDevices.getUserMedia({
		audio: { ...RAW, deviceId: { exact: input }, channelCount: { ideal: 2 } }
	});
	// `sinkId` makes the context take that output's own sample rate.
	const ctx = new AudioContext({ sinkId: output } as AudioContextOptions);
	const close = async () => {
		stream.getTracks().forEach((t) => t.stop());
		await ctx.close();
	};
	try {
		await ctx.resume();
		await ctx.audioWorklet.addModule(recorderUrl);
		return { ...rigOf(ctx, stream), close };
	} catch (error) {
		await close();
		throw error;
	}
}

function rigOf(ctx: AudioContext, stream: MediaStream): Rig {
	const recorder = new AudioWorkletNode(ctx, 'recorder', { outputChannelCount: [1] });
	ctx.createMediaStreamSource(stream).connect(recorder);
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
		source.connect(ctx.destination);
		recorder.port.postMessage(true);
		const ended = new Promise((resolve) => (source.onended = resolve));
		source.start(ctx.currentTime + LEAD);
		await ended;
		await new Promise((resolve) => setTimeout(resolve, TAIL * 1000));
		recorder.port.postMessage(false);
		recorder.port.onmessage = null;
		source.disconnect();
		const channels = Math.max(0, ...chunks.map((c) => c.length));
		if (channels === 0) throw new Error('The input delivered no audio.');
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
			let found: Level | null = null;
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
				if (peak > MAX_INPUT) break;
				heard = over[best]!;
				channel = best;
				found = { outputDb: out, inputPeakDb: peak };
			}
			if (!found) {
				throw new Error(
					'The input is too loud even at the quietest level. Turn the device’s volume down.'
				);
			}
			if (heard < 25) {
				throw new Error(
					'The input doesn’t hear the device. Check the cable, the input chosen and the device’s volume.'
				);
			}
			level = found.outputDb;
			return found;
		},
		async capture(play) {
			const got = await record(play ? sweep(ctx.sampleRate, SECONDS, level) : null, SECONDS);
			const samples = got[channel];
			if (!samples) throw new Error('The input lost a channel.');
			if (peakOf(samples) > 0.97) throw new Error('The input clipped. Lower the input level.');
			return samples;
		}
	};
}
