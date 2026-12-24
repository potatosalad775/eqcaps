// Qudelix 5K Plus over USB HID, as Qudelix's app for Chrome (version 4.0.3.1) drives it: the
// second protocol, messages of elements sent in acknowledged fragments. The framing, the session
// and the stored-preset layout are in `qudelix.ts`. Fields are packed least significant bit first,
// so the multi-byte ones are little-endian.
//
// EQ elements of a group, at 0x90 (the user EQ), 0xA0 (the speaker EQ) or 0xB0 (the all-band EQ of
// single-EQ mode), plus:
//   +0 configuration [version:4, on:1, 11 spare bits, headroom s8, preset index u8]
//   +2 preset attributes: the first 12 bytes of the stored preset, the type bit (1 parametric) first
//   +3 the stored preset
//   +4 preset name [group, custom n, length, 0, UTF-8…]
//   +5 one band [mask:4, type:4, band u8, freq u16, gain s16 ×10, q u16 ×1024]
// 0x80 is the EQ mode [version:4, mode:4 (0 layered, 1 single-EQ)]; 3 the firmware version
// [major, minor, revision, …]. A change is a set (0x9004) of one element; the action (0x9006)
// element 0x30 [group, custom n, 0, 0] saves the working EQ to a custom preset. A request (0x9002)
// [id, 0]… is answered (0x9003) by those elements. The app takes the mode and the configurations
// from the opening answer (a layered device's holds 0x90 and 0xA0, no 0xB0) and the notifications
// (0x9005), and never asks. A change another program makes can go unannounced (a 5K Plus with
// firmware 1.0.3, 2026-11-21), so every operation here requests the mode, then its EQ's
// configuration: two requests, since the EQ's element depends on the mode. Only the firmware is
// taken from the opening answer.
//
// The app turns an EQ on by setting its whole configuration, makes it parametric by setting the
// attributes, and changes its pre-gain by setting the whole stored preset. So a push, with the
// configuration in hand, requests the preset and sends: the configuration with the switch on; the
// attributes with the type parametric (not on the speaker EQ, which is parametric only); for a
// pre-gain, the preset with each channel's; one band element per band and channel mask (on the
// speaker EQ 3, or with the right channel apart 1 and 2, as the app's channel selector picks
// them); for a slot, the name (empty: the default "Custom #n") and the save. The codec takes the
// configuration and the preset as options, so the frames it gives are the frames a push sends.
//
// Settings besides the EQ's bands (the bridge's controls), each a set of the whole element that
// holds it, with the one field changed, as the app sends them:
//   headroom (dB ×10)   the group's configuration
//   crossfeed           the preset attributes; not on the speaker EQ
//   DAC filter, gain    0x40, the DAC configuration: [version:4, 10 bits of other settings,
//                       filter:4, gain:1, spare bits], 8 bytes
// The app's headroom selector and crossfeed slider work only while that EQ is on, so a write to
// either is refused while it is off.

import { field, I16, I8, readU16be, U16, U8 } from '../bytes.ts';
import { BridgeError } from '../errors.ts';
import type {
	Codec,
	HandlerContext,
	HandlerControl,
	HidFrame,
	HidHandler,
	WriteState
} from '../handler.ts';
import { decimals, sendFrame } from '../io.ts';
import type { HidTransport } from '../transport.ts';
import {
	ACK,
	ACTION,
	bandWrites,
	channelWrites,
	CUSTOM,
	customOf,
	EDITED,
	elementBytes,
	elementsOf,
	filterOf,
	FIVE_K_PLUS,
	groupIn,
	groupOf,
	hidOut,
	maskedChannels,
	modelFor,
	packet,
	PARAMETRIC,
	presetSize,
	pullResult,
	QUDELIX_MODELS,
	QUDELIX_TYPES,
	QUDELIX_WIRE,
	qudelixSession,
	readPreset,
	Reassembly,
	REQ,
	RSP,
	sentPacket,
	SET,
	struct,
	withFields,
	writeBits,
	writtenState,
	dropSession,
	type Held,
	type QudelixGroup,
	type QudelixGroupName,
	type QudelixLink,
	type QudelixSession,
	type Struct
} from './qudelix.ts';

/** What the handler reads from the device before it writes. */
export interface QudelixV2DeviceState {
	link: QudelixLink;
	/** The device's packet size, 40 to 120 bytes. */
	packetSize: number;
	/** The device is in single-EQ mode: the user EQ is its all-band EQ. */
	single: boolean;
	/** The group's configuration element. */
	config: Uint8Array;
	/** The group's stored preset element. */
	preset: Uint8Array;
}

/**
 * What the handler tells its codec. None of it is a profile's option: the handler takes none, and
 * works these out from the operation and the device.
 */
export interface QudelixV2UsbHidCodecOptions {
	/**
	 * The EQ the frames are for: `usr`, the user EQ (default), or `spk`, the speaker (headphone)
	 * EQ. Set by the handler, from the operation's EQ (SPEC §9.2).
	 */
	group?: QudelixGroupName;
	/**
	 * Set by the handler. Without it the codec writes to a 5K Plus in its layered mode, from a
	 * zeroed configuration and preset, in 40-byte packets on report 8 (127 bytes).
	 */
	device?: QudelixV2DeviceState;
}

const MODEL = QUDELIX_MODELS[FIVE_K_PLUS]!;
/** What the codec assumes without a device: the 5K Plus's report 8 of 127 bytes. */
const OFFLINE_LINK_V2: QudelixLink = { vendorId: 0x0a12, reportId: 8, reportSize: 127 };
/** Each group's first element, by group id. */
const BASE = [0x90, 0xa0, 0xb0] as const;
const CONFIG = 0;
const ATTRIBUTES = 2;
const PRESET = 3;
const NAME = 4;
const BAND = 5;
const EQ_MODE = 0x80;
const DAC_CONFIG = 0x40;
const DAC = struct(['', 14], ['filter', 4], ['gain', 1], ['', 13], ['', 32]);
const FIRMWARE = 3;
const SAVE = 0x30;
const SINGLE = 1;
const MODE = struct(['version', 4], ['mode', 4], ['', 24]);
const BAND_ELEMENT = struct(
	['mask', 4],
	['filter', 4],
	['band', 8],
	['freq', 16],
	['gain', 16, 'signed'],
	['q', 16]
);
const SMALLEST_PACKET = 40;
const TIMEOUT = 2000;
const ACK_TIMEOUT = 1000;
const ACK_OK = 0;

/** A message as packets [command, header, slice]: `packetSize - 1` bytes of it in each. */
export function fragmentsOf(command: number, message: readonly number[], packetSize: number) {
	const out: number[][] = [];
	let at = 0;
	for (let id = 0; id === 0 || at < message.length; id++) {
		const slice = message.slice(at, at + packetSize - 1);
		at += slice.length;
		out.push(packet(command, [(id & 0x1f) | (at >= message.length ? 0x80 : 0), ...slice]));
	}
	return out;
}

function target(o: QudelixV2UsbHidCodecOptions) {
	const single = o.device?.single ?? false;
	const group = groupOf(MODEL, o.group ?? 'usr', single);
	const device = o.device ?? {
		link: OFFLINE_LINK_V2,
		packetSize: SMALLEST_PACKET,
		single,
		config: new Uint8Array(4),
		preset: new Uint8Array(presetSize(MODEL, group, group.channels[0]!))
	};
	return { device, group, base: BASE[group.id] };
}

export const qudelixV2UsbHidCodec: Codec<QudelixV2UsbHidCodecOptions, HidFrame> = {
	types: QUDELIX_TYPES.types,
	wire: () => QUDELIX_WIRE,
	encode(request, o) {
		const { device, group, base } = target(o);
		const writes = channelWrites(group, group.channels[0]!, request);
		const messages: [number, number[]][] = [];
		const set = (id: number, data: ArrayLike<number>) =>
			messages.push([SET, elementBytes(id, data)]);
		set(base + CONFIG, withFields(device.config, MODEL.groupConfig, { enable: 1 }));
		// The app's copy of the preset has the parametric type once it sets it.
		const preset = withFields(device.preset, MODEL.preset.head, { type: PARAMETRIC });
		if (group.graphic) set(base + ATTRIBUTES, preset.subarray(0, MODEL.preset.head.bits / 8));
		if (writes.some((w) => w.preamp !== undefined)) {
			for (const { mask, preamp } of writes) {
				if (preamp === undefined) continue;
				const value = field(preamp, 10, I16, 'preamp');
				for (let ch = 0; ch < MODEL.preset.preGains; ch++) {
					if (mask & (1 << ch)) writeBits(preset, MODEL.preset.head.bits + 16 * ch, 16, value);
				}
			}
			set(base + PRESET, preset);
		}
		// Bands past the request keep what the device holds (D33).
		for (const { mask, band, filter: f } of bandWrites(writes)) {
			const bytes = new Uint8Array(BAND_ELEMENT.bits / 8);
			BAND_ELEMENT.write(bytes, {
				mask,
				filter: QUDELIX_TYPES.encode(f.type),
				band,
				freq: field(f.freq, 1, U16, 'freq'),
				gain: field(f.gain, 10, I16, 'gain'),
				q: field(f.q, 1024, U16, 'q')
			});
			set(base + BAND, bytes);
		}
		const { slot, save } = request;
		if (slot !== undefined && save !== false) {
			const n = customOf(group, slot);
			set(base + NAME, [group.id, n, 0, 0]);
			messages.push([ACTION, elementBytes(SAVE, [group.id, n, 0, 0])]);
		}
		return messages.flatMap(([command, message]) =>
			fragmentsOf(command, message, device.packetSize).map((p) => hidOut(device.link, p))
		);
	},
	decode(frames, o) {
		const { device, group, base } = target(o);
		const held: Held = [];
		let slot: number | undefined;
		const reassembly = new Reassembly();
		for (const frame of frames) {
			const p = sentPacket(device.link, frame);
			const command = readU16be(p, 0);
			const message = reassembly.push(command, p.subarray(2));
			for (const e of (message && elementsOf(message)) ?? []) {
				if (command === ACTION && e.id === SAVE) slot = CUSTOM + e.data[1]!;
				if (command !== SET) continue;
				if (e.id === base + BAND) {
					const b = BAND_ELEMENT.read(e.data);
					for (const ch of maskedChannels(held, b.mask)) ch.filters[b.band] = filterOf(b);
				} else if (e.id === base + PRESET) {
					readPreset(MODEL, group, e.data).forEach(({ preGain }, ch) => {
						maskedChannels(held, 1 << ch)[0]!.preamp = decimals(preGain / 10, 1);
					});
				}
			}
		}
		const state: WriteState = writtenState(group, held);
		return slot === undefined ? state : { ...state, slot };
	}
};

type Ctx = HandlerContext<HidTransport, object>;

/** The EQ an operation names (`spk`), or the user EQ. */
const groupName = (ctx: Ctx): QudelixGroupName => (ctx.eq === 'spk' ? 'spk' : 'usr');

/**
 * Sends fragments, each but the last of a message answered by its ack within 1 s. A missing or
 * bad ack, or a failed send, ends the session, as the app reconnects then.
 */
async function sendFragments(s: QudelixSession, frames: HidFrame[]) {
	try {
		for (const frame of frames) {
			const header = sentPacket(s.link, frame)[2]!;
			const id = header & 0x1f;
			if (header & 0x80) {
				await sendFrame(s.transport, frame);
				continue;
			}
			const ack = s.expect(
				(m) => m.command === ACK && m.payload.length === 2,
				ACK_TIMEOUT,
				`fragment ${id}`
			);
			ack.catch(() => {});
			await sendFrame(s.transport, frame);
			const [acked, result] = (await ack).payload;
			if (acked !== id || result !== ACK_OK) {
				throw new BridgeError(
					'rejected',
					`Qudelix 5K Plus: fragment ${id} got an ack of fragment ${acked} with result ${result}`
				);
			}
		}
	} catch (error) {
		dropSession(s);
		throw error;
	}
}

const send = (s: QudelixSession, command: number, message: readonly number[]) =>
	sendFragments(
		s,
		fragmentsOf(command, message, s.device.packetSize).map((p) => hidOut(s.link, p))
	);

/** Elements as the device holds them now: requested, [id, 0] each, and answered. */
async function fresh(s: QudelixSession, ids: number[]) {
	for (const id of ids) s.elements.delete(id);
	// Only the answer counts. A notification can arrive between the request and its answer,
	// holding the element as an earlier write left it partway: a 5K Plus notifies the whole
	// preset, late, when an edit takes the EQ off a stored preset (seen 2026-11-21).
	const answered = s.expect(
		(m) => m.command === RSP && ids.every((id) => s.elements.has(id)),
		TIMEOUT,
		`the request for elements ${ids.map((id) => `0x${id.toString(16)}`).join(', ')}`
	);
	answered.catch(() => {});
	await send(
		s,
		REQ,
		ids.flatMap((id) => [id, 0])
	);
	await answered;
	return ids.map((id) => s.elements.get(id)!);
}

/**
 * The 5K Plus's session, the EQ the options name in the device's mode, and that EQ's
 * configuration, both asked for now: another program may have changed them unannounced.
 */
async function drive(ctx: Ctx, name = groupName(ctx)) {
	const { s, single } = await mode(ctx);
	return configured(s, groupOf(MODEL, name, single), single);
}

/** `drive`, or nothing where the device's mode has no such EQ. */
async function driveIfThere(ctx: Ctx, name: QudelixGroupName) {
	const { s, single } = await mode(ctx);
	const group = groupIn(MODEL, name, single);
	return group && configured(s, group, single);
}

async function mode(ctx: Ctx) {
	const s = await qudelixSession(ctx);
	modelFor(s, 2);
	const [mode] = await fresh(s, [EQ_MODE]);
	return { s, single: MODE.read(mode!).mode === SINGLE };
}

async function configured(s: QudelixSession, group: QudelixGroup, single: boolean) {
	const base = BASE[group.id];
	const [config] = await fresh(s, [base + CONFIG]);
	return { s, group, single, base, config: config! };
}

/** The group's stored preset, requested afresh. */
async function storedPreset(s: QudelixSession, group: QudelixGroup, base: number) {
	const bytes = (await fresh(s, [base + PRESET]))[0]!;
	return { bytes, preset: readPreset(MODEL, group, bytes) };
}

type Control = HandlerControl<HidTransport, object>;

/** Refuses a write to a setting of an EQ that is off: the app's editor holds it still then. */
function whileOn(group: QudelixGroup, config: Uint8Array, what: string) {
	if (MODEL.groupConfig.read(config).enable === 1) return;
	throw new BridgeError(
		'rejected',
		`Qudelix 5K Plus: the ${group.name} is off, and the app sets its ${what} only while it is on`
	);
}

/** An EQ's headroom, in dB: a field of the group's configuration, ×10. */
const headroom = (name: QudelixGroupName): Control => ({
	async read(ctx) {
		const there = await driveIfThere(ctx, name);
		return there ? MODEL.groupConfig.read(there.config).headroom / 10 : null;
	},
	async write(ctx, value) {
		const { s, group, base, config } = await drive(ctx, name);
		whileOn(group, config, 'headroom');
		const next = withFields(config, MODEL.groupConfig, {
			headroom: field(value, 10, I8, 'headroom')
		});
		await send(s, SET, elementBytes(base + CONFIG, next));
	}
});

/**
 * The crossfeed of the EQ the profile describes (the user EQ, or the all-band EQ of single-EQ
 * mode): a field of the preset attributes, which are the stored preset's first bytes.
 */
const crossfeed: Control = {
	async read(ctx) {
		const { s, group, base } = await drive(ctx, 'usr');
		return ATTRIBUTE_FIELDS.read((await storedPreset(s, group, base)).bytes).xfeed;
	},
	async write(ctx, value) {
		const { s, group, base, config } = await drive(ctx, 'usr');
		whileOn(group, config, 'crossfeed');
		const { bytes } = await storedPreset(s, group, base);
		const next = withFields(bytes.subarray(0, MODEL.preset.head.bits / 8), ATTRIBUTE_FIELDS, {
			xfeed: field(value, 1, [0, 63], 'crossfeed')
		});
		await send(s, SET, elementBytes(base + ATTRIBUTES, next));
	}
};
const ATTRIBUTE_FIELDS = MODEL.preset.head as Struct<'xfeed'>;

/** A field of the DAC configuration, set by sending the whole element back with it changed. */
const dacSetting = (name: 'filter' | 'gain', top: number): Control => {
	const element = async (ctx: Ctx) => {
		const s = await qudelixSession(ctx);
		modelFor(s, 2);
		return { s, config: (await fresh(s, [DAC_CONFIG]))[0]! };
	};
	return {
		async read(ctx) {
			return DAC.read((await element(ctx)).config)[name];
		},
		async write(ctx, value) {
			const { s, config } = await element(ctx);
			const next = withFields(config, DAC, { [name]: field(value, 1, [0, top], name) });
			await send(s, SET, elementBytes(DAC_CONFIG, next));
		}
	};
};

export const qudelixV2UsbHid: HidHandler = {
	id: 'qudelix-v2-usb-hid',
	transport: 'hid',
	eqs: ['spk'],
	codec: qudelixV2UsbHidCodec,

	capabilities: (_transport, _options, eq) => ({
		canRead: true,
		canWrite: true,
		readsPreamp: true,
		readsSlot: false,
		writesSlot: true,
		writesUnsaved: true,
		needsBandCount: false,
		// The speaker EQ's left and right, as the app's channel selector writes them.
		perChannel: eq === 'spk'
	}),

	async pull(ctx) {
		const { s, group, base, config } = await drive(ctx);
		const { preset } = await storedPreset(s, group, base);
		return pullResult(ctx.log, MODEL, group, preset, MODEL.groupConfig.read(config).preset);
	},

	async push(ctx, request) {
		const { s, group, single, base, config } = await drive(ctx);
		const { bytes } = await storedPreset(s, group, base);
		const frames = qudelixV2UsbHidCodec.encode(request, {
			group: groupName(ctx),
			device: { link: s.link, packetSize: s.device.packetSize, single, config, preset: bytes }
		});
		await sendFragments(s, frames);
		return { reconnect: false };
	},

	async setEnabled(ctx, enabled, slot) {
		const { s, base, config } = await drive(ctx);
		const next = withFields(config, MODEL.groupConfig, {
			enable: enabled ? 1 : 0,
			...(enabled && slot !== undefined ? { preset: field(slot, 1, U8, 'slot') } : {})
		});
		await send(s, SET, elementBytes(base + CONFIG, next));
	},

	async eqEnabled(ctx) {
		const { config } = await drive(ctx);
		return MODEL.groupConfig.read(config).enable === 1;
	},

	async currentSlot(ctx) {
		const { preset } = MODEL.groupConfig.read((await drive(ctx)).config);
		return preset === EDITED ? null : preset;
	},

	async firmware(ctx) {
		const s = await qudelixSession(ctx);
		modelFor(s, 2);
		// The opening answer carries it, and it doesn't change while the device is open.
		const version = s.elements.get(FIRMWARE) ?? (await fresh(s, [FIRMWARE]))[0]!;
		return Array.from(version.subarray(0, 3)).join('.');
	},

	async bandCount(ctx) {
		return (await drive(ctx)).group.bands;
	},

	controls: {
		headroom: headroom('usr'),
		headroomSpk: headroom('spk'),
		crossfeed,
		dacFilter: dacSetting('filter', 15),
		gain: dacSetting('gain', 1)
	}
};
