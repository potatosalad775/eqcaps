// The spike's page: picks the devices, runs the experiments and draws what they gave.

import type { HidTransport } from '@potatosalad775/eqcaps-device-bridge';
import { hidTransport, type HidLike } from '@potatosalad775/eqcaps-device-bridge/browser';
import { openRig } from './audio.ts';
import { GRID } from './measure.ts';
import { MICRO, openMicro, type Device, type State } from './micro.ts';
import { restore, run, type Experiment, type Report } from './run.ts';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const runButton = $<HTMLButtonElement>('run');
const saveButton = $<HTMLButtonElement>('save');
const restoreButton = $<HTMLButtonElement>('restore');
const [output, input] = [$<HTMLSelectElement>('output'), $<HTMLSelectElement>('input')];

/** The EQ found before a run, kept until it is back on the device. */
const BACKUP = 'eqcaps-loopback-backup';
const backup = () => JSON.parse(localStorage.getItem(BACKUP) ?? 'null') as State | null;

let transport: HidTransport | null = null;
let device: Device | null = null;
let report: (Report & { input?: unknown }) | null = null;
let busy = false;

function log(message: string) {
	$('log').append(`${message}\n`);
	$('log').scrollTop = $('log').scrollHeight;
}

function refresh() {
	runButton.disabled = busy || !device || !output.value || !input.value || backup() !== null;
	saveButton.disabled = busy || !report;
	restoreButton.hidden = !backup() || busy;
	restoreButton.disabled = !device;
}

/** Runs a button's work, one at a time, and logs what goes wrong. */
const on = (button: HTMLElement, work: () => Promise<void>) =>
	button.addEventListener('click', async () => {
		if (busy) return;
		busy = true;
		refresh();
		try {
			await work();
		} catch (error) {
			log(`Failed: ${error instanceof Error ? error.message : String(error)}`);
		} finally {
			busy = false;
			refresh();
		}
	});

on($('connect'), async () => {
	const hid = (navigator as unknown as { hid?: HidLike }).hid;
	if (!hid) throw new Error('This browser has no WebHID. Use Chrome or Edge.');
	const chosen = await hid.requestDevice({ filters: [MICRO] });
	const usable = chosen.find((d) =>
		d.collections.some((c) => c.outputReports?.some((r) => r.reportId === 0x4b))
	);
	if (!usable) return log('No Protocol Micro chosen');
	await transport?.close().catch(() => {});
	transport = await hidTransport(usable, hid);
	device = openMicro(transport, log);
	transport.onDisconnect?.(() => {
		device = null;
		log('The Protocol Micro was unplugged');
		refresh();
	});
	log(`Connected: ${transport.productName}, firmware ${(await device.firmware()) ?? 'unknown'}`);
	if (backup()) log('An earlier run was interrupted. Put its EQ back first.');
});

/** Everything the browser would do to a voice call's microphone is off. */
const RAW = { echoCancellation: false, noiseSuppression: false, autoGainControl: false };

on($('audio'), async () => {
	const stream = await navigator.mediaDevices.getUserMedia({ audio: RAW });
	stream.getTracks().forEach((t) => t.stop());
	const devices = await navigator.mediaDevices.enumerateDevices();
	const fill = (select: HTMLSelectElement, kind: MediaDeviceKind, likely: RegExp) => {
		// The "default" and "communications" entries repeat a device of the list.
		const own = devices.filter(
			(d) => d.kind === kind && !['default', 'communications'].includes(d.deviceId)
		);
		const guess = own.findIndex((d) => likely.test(d.label));
		select.replaceChildren(
			new Option('Choose…', '', guess < 0, guess < 0),
			...own.map((d, i) => new Option(d.label, d.deviceId, i === guess, i === guess))
		);
	};
	fill(output, 'audiooutput', /protocol micro/i);
	fill(input, 'audioinput', /apple|usb-c to 3\.5|e2x2/i);
	log('Check both devices below before you run');
});
output.addEventListener('change', refresh);
input.addEventListener('change', refresh);

on(runButton, async () => {
	if (!device) return;
	$('results').replaceChildren();
	report = null;
	const stream = await navigator.mediaDevices.getUserMedia({
		audio: { ...RAW, deviceId: { exact: input.value }, channelCount: { ideal: 2 } }
	});
	// `sinkId` makes the context take that output's own sample rate.
	const ctx = new AudioContext({ sinkId: output.value } as AudioContextOptions);
	try {
		await ctx.resume();
		const {
			deviceId: _device,
			groupId: _group,
			...settings
		} = stream.getAudioTracks()[0]!.getSettings();
		log(`Output at ${ctx.sampleRate} Hz; input ${input.selectedOptions[0]!.text}`);
		for (const [name, value] of Object.entries(settings)) {
			if (name in RAW && value) log(`Warning: the browser left ${name} on`);
		}
		const rig = await openRig(ctx, stream, log);
		const before = await device.read();
		localStorage.setItem(BACKUP, JSON.stringify(before));
		const result = await run(device, rig, before, { log, onExperiment: draw });
		if (result.after) localStorage.removeItem(BACKUP);
		report = { ...result, input: { label: input.selectedOptions[0]!.text, ...settings } };
		for (const problem of result.problems) log(`Note: ${problem}`);
		log(result.error ? `Stopped: ${result.error}` : 'Done');
		if (result.drift !== undefined) log(`Flat repeated within ${result.drift.toFixed(2)} dB`);
	} finally {
		stream.getTracks().forEach((t) => t.stop());
		await ctx.close();
	}
});

on(restoreButton, async () => {
	const state = backup();
	if (!device || !state) return;
	await restore(device, state);
	localStorage.removeItem(BACKUP);
	log('Your EQ is back');
});

on(saveButton, async () => {
	if (!report) return;
	const url = URL.createObjectURL(
		new Blob([JSON.stringify(report, null, '\t')], { type: 'application/json' })
	);
	const stamp = report.date.slice(0, 19).replace(/:/g, '');
	const link = Object.assign(document.createElement('a'), {
		href: url,
		download: `loopback-protocol-micro-${report.sampleRate}-${stamp}.json`
	});
	link.click();
	URL.revokeObjectURL(url);
});

const [W, H, LEFT, RIGHT, TOP, BOTTOM] = [720, 260, 40, 12, 10, 26];

function svg(name: string, attributes: Record<string, string | number>, text?: string) {
	const el = document.createElementNS('http://www.w3.org/2000/svg', name);
	for (const [k, v] of Object.entries(attributes)) el.setAttribute(k, String(v));
	if (text !== undefined) el.textContent = text;
	return el;
}

function add<K extends keyof HTMLElementTagNameMap>(parent: Element, tag: K, text = '', cls = '') {
	const el = document.createElement(tag);
	el.textContent = text;
	if (cls) el.className = cls;
	parent.append(el);
	return el;
}

/** One experiment: its verdict, the measured curve with the closest explanation, and the scores. */
function draw(e: Experiment) {
	const card = add($('results'), 'section', '', 'card');
	add(card, 'h2', e.title);
	add(card, 'p', e.question, 'note');
	add(card, 'p', e.verdict).style.fontWeight = '600';

	const closest = e.matches[0];
	const predicted = e.hypotheses.find((h) => h.id === closest?.id)?.curve;
	// The verdict takes a level difference out, so the drawn curve carries it.
	const guess = predicted?.map((v) => v + closest!.offset);
	const all = [...e.curve, ...(guess ?? [])].map((v) => Math.max(v, -60));
	const lo = Math.floor(Math.min(-3, ...all) / 6) * 6;
	const hi = Math.ceil(Math.max(3, ...all) / 6) * 6;
	const x = (f: number) => LEFT + (Math.log(f / 40) / Math.log(400)) * (W - LEFT - RIGHT);
	const y = (v: number) => TOP + ((hi - Math.max(v, -60)) / (hi - lo)) * (H - TOP - BOTTOM);
	const path = (curve: number[]) =>
		curve.map((v, i) => `${i ? 'L' : 'M'}${x(GRID[i]!).toFixed(1)} ${y(v).toFixed(1)}`).join('');

	const chart = svg('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': e.verdict });
	const step = hi - lo > 36 ? 12 : 6;
	for (let v = lo; v <= hi; v += step) {
		const stroke = v === 0 ? 'var(--axis)' : 'var(--grid)';
		chart.append(
			svg('line', { x1: LEFT, x2: W - RIGHT, y1: y(v), y2: y(v), stroke }),
			svg('text', { x: LEFT - 6, y: y(v) + 4, 'text-anchor': 'end' }, String(v))
		);
	}
	for (const f of [50, 100, 200, 500, 1000, 2000, 5000, 10000]) {
		const label = f < 1000 ? String(f) : `${f / 1000}k`;
		chart.append(svg('text', { x: x(f), y: H - 8, 'text-anchor': 'middle' }, label));
	}
	const line = { fill: 'none', 'stroke-width': 2, 'stroke-linejoin': 'round' };
	if (guess) {
		chart.append(
			svg('path', { ...line, d: path(guess), stroke: 'var(--closest)', 'stroke-dasharray': '6 4' })
		);
	}
	chart.append(svg('path', { ...line, d: path(e.curve), stroke: 'var(--measured)' }));
	const cursor = svg('line', { y1: TOP, y2: H - BOTTOM, stroke: 'var(--axis)', opacity: 0 });
	chart.append(cursor);
	card.append(chart);

	const legend = add(card, 'div', '', 'legend');
	const key = (color: string, text: string, style = 'solid') => {
		const swatch = add(legend, 'span', '', 'swatch');
		swatch.style.borderTopColor = `var(${color})`;
		swatch.style.borderTopStyle = style;
		add(legend, 'span', text);
	};
	key('--measured', 'Measured, against flat (dB)');
	if (closest) key('--closest', `Closest: ${closest.label}`, 'dashed');
	const readout = add(card, 'div', 'Point at the chart for values', 'note');
	chart.addEventListener('pointermove', (event) => {
		const box = chart.getBoundingClientRect();
		const at =
			((((event as PointerEvent).clientX - box.left) / box.width) * W - LEFT) / (W - LEFT - RIGHT);
		const i = Math.round(Math.min(1, Math.max(0, at)) * (GRID.length - 1));
		cursor.setAttribute('x1', String(x(GRID[i]!)));
		cursor.setAttribute('x2', String(x(GRID[i]!)));
		cursor.setAttribute('opacity', '1');
		readout.textContent =
			`${GRID[i]!.toFixed(0)} Hz: measured ${e.curve[i]!.toFixed(1)} dB` +
			(guess ? `, closest ${guess[i]!.toFixed(1)} dB` : '');
	});

	if (e.matches.length) {
		const details = add(card, 'details');
		add(details, 'summary', 'Every explanation, best first');
		const table = add(details, 'table');
		const head = add(table, 'tr');
		add(head, 'th', 'Explanation');
		add(head, 'th', 'RMS error, dB');
		for (const m of e.matches) {
			const row = add(table, 'tr');
			add(row, 'td', m.label);
			add(row, 'td', m.rms.toFixed(2));
		}
	}
	if (e.peak) {
		const { freq, gain, q } = e.peak;
		const fit = `Best-fitting peak: ${freq.toFixed(1)} Hz, ${gain.toFixed(1)} dB, Q ${q.toFixed(2)}`;
		add(card, 'p', fit, 'note');
	}
}

refresh();
