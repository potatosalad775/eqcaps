// What Null Audio's PEQ Studio (peq.null-audio.com) decoded from a device (a `null-audio-peq`
// snapshot) and wrote to it, checked against what ktmicro-usb-hid and the device's profile say about
// the same bytes. Each check returns disagreements as sentences; none means they all agree.

import type { Filter, Profile } from '@potatosalad775/eqcaps-core';
import {
	ktmicroCodec,
	KTMICRO_TYPES,
	type KtmicroHidOptions
} from '../src/handlers/ktmicro-usb-hid.ts';
import { openDevice, protocolOf, type HidTransport } from '../src/index.ts';
import { profiles } from './data.ts';
import {
	deviceAt,
	exchangesOf,
	fromHex,
	matchProfile,
	RecordingReplay,
	type Recording,
	type Snapshot
} from './recording.ts';

/** A band as the app holds it: `type` is the byte on the wire. */
interface AppBand {
	type: number;
	freq: number;
	gain: number;
	q: number;
}

/** The parts of the app's page the checks read. */
export interface NullAudioState {
	product: string | null;
	firmware: string | null;
	/** What the app read from the device, per band; null until both of a band's answers came. */
	read: (AppBand | null)[];
	/** The app's band editor. */
	editor: AppBand[];
	/** The type bytes its editor offers. */
	types: number[];
	/** The Gain Switch step it read; null when it read none. */
	gainStep: number | null;
	/** The names of its Gain Switch buttons, and the one lit (none for a step it doesn't name). */
	gainModes: string[];
	gainMode: string | null;
}

const READ = 0x52;
const WRITE = 0x57;
const SAVE = 0x53;
const GAIN_REGISTER = 0x3b;
/** The register the app writes 0x65 to before it reads or writes the bands; the bridge never does. */
const APP_ONLY_REGISTER = 0x02;
const near = (a: number, b: number) => Math.abs(a - b) < 1e-6;
const hex = (d: ArrayLike<number>) =>
	Array.from(d, (b) => b.toString(16).padStart(2, '0')).join('');
const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v));
const optionsOf = (profile: Profile) => protocolOf(profile)!.options as KtmicroHidOptions;
const typeOf = (byte: number, options: KtmicroHidOptions) =>
	KTMICRO_TYPES.decode(byte & ~(options.typeFlag ?? 0) & 0xff);

/**
 * The recording without the reports the page didn't ask for. A HID device sends its input reports
 * to everything that has it open, so another program talking to the device at the same time (a
 * second copy of the app, say) shows up as answers to requests this page never sent. An answer
 * echoes its request's register and command: one that echoes no request still waiting is dropped.
 */
function own(recording: Recording): Recording {
	const waiting = new Map<number, string[]>();
	const events = recording.events.filter((e) => {
		if (e.data === undefined) return true;
		const data = fromHex(e.data);
		const key = `${data[0]}:${data[4]}`;
		const list = waiting.get(e.device) ?? [];
		waiting.set(e.device, list);
		if (e.op === 'output') {
			list.push(key);
			return true;
		}
		if (e.op !== 'input') return true;
		const at = list.indexOf(key);
		if (at < 0) return false;
		list.splice(at, 1);
		return true;
	});
	return { ...recording, events };
}

export function profileFor(
	recording: Recording,
	_state: unknown,
	all: Iterable<Profile>,
	device = 0
): Profile | string {
	return matchProfile(recording, undefined, all, device);
}

/**
 * Reads: what the handler reads from the answers the app got, against what the app holds. The app
 * clamps what it reads to its editor's limits (20 to 20000 Hz, +/-12 dB, Q 0.2 to 60), so the
 * handler's values are clamped the same way before comparing. A register the app wrote after its last read of it is skipped.
 */
export async function checkReads(
	all: Recording,
	snapshot: Snapshot,
	profile: Profile
): Promise<string[]> {
	const recording = own(all);
	const state = snapshot.state as NullAudioState;
	const out: string[] = [];
	const device = deviceAt(recording, snapshot.t);
	const before = exchangesOf(recording, device).filter((x) => x.t < snapshot.t);
	const stale = (register: number) =>
		before.filter((x) => x.request[0] === register).at(-1)?.request[4] === WRITE;
	const protocol = protocolOf(profile)!;
	const options = optionsOf(profile);
	const open = () =>
		openDevice(new RecordingReplay(recording, { device, until: snapshot.t }), protocol, {
			profile,
			sleep: () => Promise.resolve()
		});

	const { filters } = await open().pull({ bands: state.read.length });
	state.read.forEach((app, i) => {
		if (!app || stale(0x26 + 2 * i) || stale(0x27 + 2 * i)) return;
		const ours = filters[i];
		const agree =
			ours &&
			ours.type === typeOf(app.type, options) &&
			clamp(ours.freq, 20, 20000) === app.freq &&
			near(clamp(ours.gain, -12, 12), app.gain) &&
			near(clamp(ours.q, 0.2, 60), app.q);
		if (!agree) {
			out.push(
				`${snapshot.label}, band ${i}: the handler reads ${JSON.stringify(ours)}, the app ${JSON.stringify(app)}`
			);
		}
	});

	if (!stale(GAIN_REGISTER) && state.gainStep !== null) {
		const ours = (await open().readControls())['globalGain'];
		if (ours !== state.gainStep) {
			out.push(`${snapshot.label}: the handler reads gain step ${ours}, the app ${state.gainStep}`);
		}
	}
	return out;
}

/** Data: what the profile says the device offers, against the app's editor and what it read. */
export function checkData(snapshot: Snapshot, profile: Profile): string[] {
	const state = snapshot.state as NullAudioState;
	const out: string[] = [];
	const options = optionsOf(profile);
	if (state.editor.length !== profile.bandCount) {
		out.push(`the app has ${state.editor.length} bands, ${profile.id} ${profile.bandCount}`);
	}
	const sorted = (types: readonly string[]) => [...types].sort().join();
	const app = sorted(state.types.map((t) => typeOf(t, options)));
	const ours = sorted(profile.band?.types ?? []);
	if (app !== ours) out.push(`types: the app offers ${app}, ${profile.id} ${ours}`);
	if (state.types.some((t) => (t & (options.typeFlag ?? 0)) === 0)) {
		out.push(`types: the app's type bytes ${state.types.join()} lack the profile's type flag`);
	}

	const control = protocolOf(profile)?.controls?.find((c) => c.id === 'globalGain');
	const names = (control?.values ?? []).map((v) => v.name);
	if (state.gainModes.join() !== names.join()) {
		out.push(`Gain Switch: the app has ${state.gainModes.join()}, ${profile.id} ${names.join()}`);
	}
	const named = control?.values?.find((v) => v.value === state.gainStep)?.name ?? null;
	if (state.gainStep !== null && named !== state.gainMode) {
		out.push(
			`Gain Switch: step ${state.gainStep} is ${state.gainMode ?? 'no mode'} in the app, ${named ?? 'not listed'} in ${profile.id}`
		);
	}
	return out;
}

/** A device that takes writes, answers with `flag`, and answers reads with what it was last told. */
function sink(flag: number) {
	const sent: number[][] = [];
	const held = new Map<number, number[]>();
	const listeners = new Set<(id: number, d: Uint8Array) => void>();
	const transport: HidTransport = {
		kind: 'hid',
		vendorId: 0,
		productId: 0,
		productName: '',
		collections: [],
		sendReport: async (_id, d) => {
			const answer = [...d];
			if (d[4] === READ) answer.splice(6, 4, ...(held.get(d[0]!) ?? [0, 0, 0, 0]));
			else {
				sent.push([...d]);
				held.set(d[0]!, [...d].slice(6));
				answer[6] = flag;
			}
			for (const l of listeners) l(0x4b, Uint8Array.from(answer));
		},
		sendFeatureReport: async () => {},
		receiveFeatureReport: async () => new Uint8Array(64),
		onInputReport: (l) => {
			listeners.add(l);
			return () => listeners.delete(l);
		},
		close: async () => {}
	};
	return { transport, sent };
}

/**
 * The flag the device answered a write with. The app waits for no answer, so the answer to one
 * write can arrive after the next was sent: it is found by its register and command among the
 * reports that came after the write, not by its place.
 */
function flagOf(recording: Recording, device: number, t: number, request: Uint8Array) {
	const answer = recording.events.find(
		(e) =>
			e.device === device &&
			e.op === 'input' &&
			e.t >= t &&
			e.data !== undefined &&
			fromHex(e.data)[0] === request[0] &&
			fromHex(e.data)[4] === request[4]
	);
	return answer?.data === undefined ? undefined : fromHex(answer.data)[6];
}

/**
 * Writes: every write and save the app sent is one the handler sends as the same bytes, and the
 * device answered it with the flag the profile names. The app's write to register 0x02 is the one
 * the bridge deliberately doesn't send; the device's answer to it is still checked.
 */
export async function checkWrites(all: Recording): Promise<string[]> {
	const recording = own(all);
	const out: string[] = [];
	for (const [d] of recording.devices.entries()) {
		const profile = matchProfile(recording, undefined, [...profiles.values()], d);
		if (typeof profile === 'string') {
			out.push(profile);
			continue;
		}
		const protocol = protocolOf(profile)!;
		const options = optionsOf(profile);
		const open = () => {
			const s = sink(options.writeAck!);
			return {
				...s,
				device: openDevice(s.transport, protocol, { profile, sleep: () => Promise.resolve() })
			};
		};
		for (const x of exchangesOf(recording, d)) {
			const f = x.request;
			if (f[4] !== WRITE && f[4] !== SAVE) continue;
			const at = `write ${hex(f)} at ${x.t} ms`;
			const flag = flagOf(recording, d, x.t, f);
			if (flag !== options.writeAck) out.push(`${at}: the device answered flag ${flag}`);
			const register = f[0]!;
			if (register === APP_ONLY_REGISTER) continue;
			const { device, sent } = open();
			if (f[4] === SAVE) {
				sent.push(
					ktmicroCodec
						.encode({ filters: [] }, options)
						.map((c) => [...c.data])
						.at(-1)!
				);
			} else if (register === options.enableRegister) {
				await device.setEnabled(f[6] === 1);
			} else if (register === GAIN_REGISTER) {
				try {
					await device.writeControl('globalGain', f[6]!);
				} catch (e) {
					out.push(`${at}: the bridge refuses it (${(e as Error).message})`);
					continue;
				}
			} else if (register >= 0x26 && register < 0x26 + 2 * profile.bandCount!) {
				// One frame holds half a band; the other half is filled in to encode it.
				const band = (register - 0x26) >> 1;
				const second = (register - 0x26) & 1;
				const filter: Filter = second
					? { type: typeOf(f[8]!, options), freq: 1000, gain: 0, q: (f[6]! | (f[7]! << 8)) / 1000 }
					: {
							type: 'PK',
							freq: f[8]! | (f[9]! << 8),
							gain: (((f[6]! | (f[7]! << 8)) << 16) >> 16) / 10,
							q: 1
						};
				const frames = ktmicroCodec.encode(
					{ filters: Array.from({ length: band + 1 }, () => filter) },
					options
				);
				sent.push([...frames[band * 2 + second]!.data]);
			} else {
				out.push(`${at}: a register the handler never writes`);
				continue;
			}
			// A control write reads the register back: the write is the first frame it sent.
			const ours = sent.find((s) => s[0] === register && s[4] === f[4]) ?? sent.at(-1)!;
			if (hex(ours) !== hex(f)) out.push(`${at}: the handler sends ${hex(ours)}`);
		}
	}
	return out;
}
