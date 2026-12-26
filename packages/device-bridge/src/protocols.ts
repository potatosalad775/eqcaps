// How to drive a device (D33, D42). A profile's `protocol` names the handler and the settings that
// differ between the devices it drives: options, preset slots, transport details. The database
// holds them, so a device on a known protocol needs a profile and no bridge release; this module
// checks what the data says against the handlers this bridge has. The wire formats themselves are
// in the handlers.

import { CONTROL_KINDS, CONTROL_ROLES, type Control } from '@potatosalad775/eqcaps-core';
import type { AnyHandler, Slot } from './handler.ts';
import { HANDLERS, type HandlerId, type HandlerOptions } from './handlers/index.ts';

interface ProtocolBase {
	/**
	 * EQ preset slots the device offers; the one marked `bypass` turns the EQ off, and those marked
	 * `writable` are the ones a user may write to.
	 */
	presets?: readonly Slot[];
	/** The device drops the connection after a push that saves. */
	disconnectOnSave?: boolean;
	/** The protocol for this device is unconfirmed. */
	experimental?: boolean;
	/** Serial ports: the baud rate. Default 115200 over USB, 9600 over Bluetooth. */
	baudRate?: number;
	/** The device's controls besides the EQ that this bridge's handler drives (SPEC §9.1). */
	controls?: readonly Control[];
	/** The device's other EQs that this bridge's handler drives (SPEC §9.2). */
	eqs?: readonly ProtocolEq[];
}

/** Another EQ of the device, as `protocol.eqs` lists it: its own band count and presets. */
export interface ProtocolEq {
	id: string;
	name: string;
	bandCount?: number;
	presets?: readonly Slot[];
}

/** How to drive one device: a handler and its settings. */
export type Protocol = {
	[K in HandlerId]: ProtocolBase & { handler: K; options?: HandlerOptions<K> };
}[HandlerId];

// --- Reading a profile's protocol -----------------------------------------------------------------

/** Reads one option value from the data, or says why it can't. */
type Read<T = unknown> = (v: unknown) => T;

const fail = (why: string): never => {
	throw new Error(why);
};

/** A byte, written as a number or a hex string (`"0x3f"`, like the profiles' USB ids). */
const byte: Read<number> = (v) => {
	const n = typeof v === 'string' && /^0x[0-9a-f]{1,2}$/.test(v) ? parseInt(v, 16) : v;
	return typeof n === 'number' && Number.isInteger(n) && n >= 0 && n <= 0xff
		? n
		: fail(`${JSON.stringify(v)} is not a byte`);
};

/** Any finite number. */
const number: Read<number> = (v) =>
	typeof v === 'number' && Number.isFinite(v) ? v : fail(`${JSON.stringify(v)} is not a number`);

/** A number above 0. */
const positive: Read<number> = (v) =>
	typeof v === 'number' && Number.isFinite(v) && v > 0
		? v
		: fail(`${JSON.stringify(v)} is not above 0`);

/** A number of 0 or more. */
const nonNegative: Read<number> = (v) =>
	typeof v === 'number' && Number.isFinite(v) && v >= 0
		? v
		: fail(`${JSON.stringify(v)} is not 0 or more`);

const flag: Read<boolean> = (v) =>
	typeof v === 'boolean' ? v : fail(`${JSON.stringify(v)} is not a boolean`);

/** One of a handler's named choices. */
const oneOf =
	<const T extends string>(...allowed: readonly T[]): Read<T> =>
	(v) =>
		typeof v === 'string' && (allowed as readonly string[]).includes(v)
			? (v as T)
			: fail(`${JSON.stringify(v)} is not one of ${allowed.map((a) => `"${a}"`).join(', ')}`);

const isObject = (v: unknown): v is Record<string, unknown> =>
	typeof v === 'object' && v !== null && !Array.isArray(v);

/** KT Micro's per-band register pairs. */
const registers: Read<{ freq: number; q: number }[]> = (v) =>
	Array.isArray(v) && v.length > 0
		? v.map((r: unknown) => {
				if (!isObject(r) || Object.keys(r).some((k) => k !== 'freq' && k !== 'q')) {
					fail(`${JSON.stringify(r)} is not a register pair`);
				}
				const { freq, q } = r as Record<string, unknown>;
				return { freq: byte(freq), q: byte(q) };
			})
		: fail('not a list of register pairs');

/** Walkplay: what follows a control write, by control id. */
const afterControl: Read<Record<string, 'done' | 'save'>> = (v) =>
	isObject(v) && Object.values(v).every((x) => x === 'done' || x === 'save')
		? ({ ...v } as Record<string, 'done' | 'save'>)
		: fail(`${JSON.stringify(v)} is not a map of control ids to "done" or "save"`);

/**
 * The options a profile may set, per handler: a reader for every option the handler takes, giving
 * the option's own type. One that is missing, or reads another type, doesn't compile. What a
 * handler works out for itself and tells its codec (Qudelix's EQ and device state, Airoha's
 * layout, Nothing's operation count) is no option and isn't in its options type.
 */
const OPTIONS: {
	readonly [K in HandlerId]: {
		readonly [O in keyof HandlerOptions<K>]-?: Read<NonNullable<HandlerOptions<K>[O]>>;
	};
} = {
	'fiio-usb-hid': { reportId: byte, saveCommand: byte },
	'walkplay-hid': {
		defaultSlot: byte,
		enableCommand: flag,
		micGainDone: flag,
		afterControl: afterControl,
		preampWithBands: flag,
		frameDelay: nonNegative,
		editInPlace: flag,
		chipId: nonNegative
	},
	'moondrop-usb-hid': {
		bandFrame: oneOf('biquad', 'compact', 'wide'),
		commit: oneOf('apply', 'commit', 'none'),
		customSlot: byte,
		selectSlot: flag,
		duckPreamp: flag,
		saveOffsets: flag,
		linkCheck: flag,
		ledCommand: byte
	},
	'walkplay-cb1100au-hid': {},
	'walkplay-cx31993-hid': {},
	'walkplay-mt2000-hid': {},
	'moondrop-old-fashioned-hid': {},
	'conexant-usb-hid': {},
	'ktmicro-usb-hid': {
		baseRegister: byte,
		bandRegisters: registers,
		customSlot: byte,
		freqUnit: positive,
		slotRegister: flag,
		preampRegister: flag,
		frameDelay: nonNegative,
		enableRegister: byte,
		enableLast: flag,
		writeAck: byte,
		writeWait: nonNegative,
		bandDelay: nonNegative,
		typeFlag: byte,
		gainRegister: byte,
		commitCommand: byte
	},
	'ktmicro-kt0210-usb-hid': {},
	'fosi-audio-usb-hid': { reportId: byte, bandwidth: number, defaultSlot: byte },
	'topping-usb-hid': { family: oneOf('dx1', 'dx5', 'e50', 'dx9d', 'd900') },
	'qudelix-usb-hid': {},
	'qudelix-v2-usb-hid': {},
	'jds-labs-usb-serial': {},
	'nothing-usb-serial': { customSlot: byte },
	'fiio-usb-serial': { saveCommand: byte },
	'fiio-f110': {},
	'tanchjim-rita-serial': {},
	'moondrop-edge-serial': {},
	'edifier-serial': {},
	airoha: {}
};

/** The names of the options a profile may set for `handler`. */
export const optionNames = (handler: HandlerId): readonly string[] => Object.keys(OPTIONS[handler]);

// The kinds and roles the format names, from its schema (core generates them, D13).
const KINDS: ReadonlySet<string> = new Set(CONTROL_KINDS);
const ROLES: ReadonlySet<string> = new Set(CONTROL_ROLES);

const numbers = (v: unknown, what: string): number[] =>
	Array.isArray(v) && v.length > 0 && v.every((x) => typeof x === 'number' && Number.isFinite(x))
		? v
		: fail(`${what}: not a list of numbers`);

/**
 * A profile's controls. Strict (CI): every control must be one this bridge's handler drives,
 * with a kind and role it knows. Lenient (apps, SPEC §9.1): such controls are left out, and an
 * unknown role alone is dropped, so newer data never stops a device from being driven.
 */
function readControls(raw: unknown, id: HandlerId, strict: boolean): Control[] {
	const handler = HANDLERS[id] as AnyHandler;
	const driven: object = handler.controls ?? {};
	const driveEqs: readonly string[] = handler.eqs ?? [];
	const out: Control[] = [];
	for (const c of Array.isArray(raw) ? raw : fail('controls: not a list')) {
		if (!isObject(c)) fail('controls: not an object');
		const {
			id: key,
			name,
			kind,
			role,
			eq,
			values,
			range,
			unit,
			when,
			firmware,
			disablesEq,
			reconnect
		} = c as Record<string, unknown>;
		if (typeof key !== 'string' || !/^[a-z][A-Za-z0-9]*$/.test(key)) {
			fail(`controls: id ${JSON.stringify(key)}`);
		}
		const at = `controls.${key as string}`;
		const skip = (why: string) => (strict ? fail(`${at}: ${why}`) : undefined);
		if (!Object.hasOwn(driven, key as string)) {
			skip(`${id} has no control "${key as string}"`);
			continue;
		}
		if (typeof kind !== 'string' || !KINDS.has(kind)) {
			skip(`unknown kind ${JSON.stringify(kind)}`);
			continue;
		}
		if (typeof name !== 'string' || !name) fail(`${at}: name`);
		const control: Control = {
			id: key as string,
			name: name as string,
			kind: kind as Control['kind']
		};
		if (role !== undefined) {
			if (typeof role === 'string' && ROLES.has(role))
				control.role = role as NonNullable<Control['role']>;
			else skip(`unknown role ${JSON.stringify(role)}`);
		}
		if (eq !== undefined) {
			// A setting of one of the device's EQs: the profile's own (`true`) or one the handler drives.
			if (eq === true || (typeof eq === 'string' && driveEqs.includes(eq))) control.eq = eq;
			else if (typeof eq === 'string' && /^[a-z][A-Za-z0-9]*$/.test(eq)) {
				skip(`${id} has no EQ "${eq}"`);
				continue;
			} else fail(`${at}: eq`);
		}
		if (kind === 'choice') {
			if (!Array.isArray(values) || values.length < 2) fail(`${at}: values`);
			control.values = (values as unknown[]).map((v) => {
				const { value, name: label } = isObject(v) ? v : fail(`${at}: values`);
				if (typeof value !== 'number' || !Number.isFinite(value))
					fail(`${at}: value ${String(value)}`);
				if (typeof label !== 'string' || !label) fail(`${at}: name of value ${String(value)}`);
				return { value: value as number, name: label as string };
			});
		} else if (values !== undefined) fail(`${at}: values on a ${kind}`);
		if (kind === 'range') {
			const { min, max, step } = isObject(range) ? range : fail(`${at}: range`);
			const [lo, hi] = numbers([min, max], `${at}: range`);
			if (step !== undefined && !(typeof step === 'number' && step > 0)) fail(`${at}: step`);
			control.range =
				step === undefined ? { min: lo!, max: hi! } : { min: lo!, max: hi!, step: step as number };
			if (unit !== undefined) control.unit = unit === 'dB' ? 'dB' : fail(`${at}: unit`);
		} else if (range !== undefined || unit !== undefined) fail(`${at}: range on a ${kind}`);
		if (when !== undefined) {
			const { control: other, values: held } = isObject(when) ? when : fail(`${at}: when`);
			if (typeof other !== 'string') fail(`${at}: when.control`);
			control.when = { control: other as string, values: numbers(held, `${at}: when.values`) };
		}
		if (firmware !== undefined) {
			const { min, max } = isObject(firmware) ? firmware : fail(`${at}: firmware`);
			if ([min, max].some((v) => v !== undefined && typeof v !== 'string') || (!min && !max)) {
				fail(`${at}: firmware`);
			}
			control.firmware = {
				...(min !== undefined ? { min: min as string } : {}),
				...(max !== undefined ? { max: max as string } : {})
			};
		}
		if (disablesEq !== undefined) control.disablesEq = numbers(disablesEq, `${at}: disablesEq`);
		if (reconnect !== undefined) {
			control.reconnect = typeof reconnect === 'boolean' ? reconnect : fail(`${at}: reconnect`);
		}
		out.push(control);
	}
	return out;
}

/** A preset list: the profile's own, or one of its other EQs'. */
function readPresets(presets: unknown, id: HandlerId, at: string): Slot[] {
	const ids = new Set<number>();
	let bypassed = false;
	return (Array.isArray(presets) ? presets : fail(`${at}: not a list`)).map((p): Slot => {
		const { id: slot, name, bypass, writable } = isObject(p) ? p : fail(`${at}: not an object`);
		if (typeof slot !== 'number' || !Number.isInteger(slot) || slot < 0) {
			fail(`${at}: id ${JSON.stringify(slot)}`);
		}
		if (typeof name !== 'string' || !name) fail(`${at}: name of ${String(slot)}`);
		if (ids.has(slot as number)) fail(`${at}: id ${String(slot)} twice`);
		ids.add(slot as number);
		if (writable !== undefined && typeof writable !== 'boolean') {
			fail(`${at}: writable of ${String(slot)} is not a boolean`);
		}
		const base = { id: slot as number, name: name as string };
		if (bypass === undefined || bypass === false) {
			return writable ? { ...base, writable: true } : base;
		}
		if (bypass !== true) fail(`${at}: bypass of ${String(slot)} is not a boolean`);
		if (writable) fail(`${at}: bypass preset ${String(slot)} is writable`);
		if (bypassed) fail(`${at}: more than one bypass preset`);
		if (!HANDLERS[id].bypassPreset) fail(`${at}: ${id} turns the EQ off without a preset`);
		bypassed = true;
		return { ...base, bypass: true };
	});
}

/**
 * A profile's other EQs (SPEC §9.2). Strict (CI): each must be one this bridge's handler drives.
 * Lenient (apps): one it doesn't is left out, so newer data never stops the rest being driven.
 * An EQ's `channels` is for the app, like the profile's: the handler says for each EQ whether it
 * drives its channels apart (`perChannel`).
 */
function readEqs(raw: unknown, id: HandlerId, strict: boolean): ProtocolEq[] {
	const driven: readonly string[] = (HANDLERS[id] as AnyHandler).eqs ?? [];
	const out: ProtocolEq[] = [];
	for (const e of Array.isArray(raw) ? raw : fail('eqs: not a list')) {
		const { id: key, name, bandCount, presets } = isObject(e) ? e : fail('eqs: not an object');
		if (typeof key !== 'string' || !/^[a-z][A-Za-z0-9]*$/.test(key)) {
			fail(`eqs: id ${JSON.stringify(key)}`);
		}
		const at = `eqs.${key as string}`;
		if (out.some((x) => x.id === key)) fail(`${at}: listed twice`);
		if (!driven.includes(key as string)) {
			if (strict) fail(`${at}: ${id} has no EQ "${key as string}"`);
			continue;
		}
		if (typeof name !== 'string' || !name) fail(`${at}: name`);
		if (
			bandCount !== undefined &&
			!(typeof bandCount === 'number' && Number.isInteger(bandCount) && bandCount >= 1)
		) {
			fail(`${at}: bandCount ${JSON.stringify(bandCount)}`);
		}
		out.push({
			id: key as string,
			name: name as string,
			...(bandCount !== undefined ? { bandCount: bandCount as number } : {}),
			...(presets !== undefined ? { presets: readPresets(presets, id, `${at}.presets`) } : {})
		});
	}
	return out;
}

function read(raw: unknown, strict = false): Protocol {
	if (!isObject(raw)) fail('not an object');
	const { handler, options, presets, disconnectOnSave, experimental, baudRate, controls, eqs } =
		raw as Record<string, unknown>;
	if (typeof handler !== 'string' || !Object.hasOwn(HANDLERS, handler)) {
		fail(`this bridge has no handler "${String(handler)}"`);
	}
	const id = handler as HandlerId;
	const out: Record<string, unknown> = { handler: id };
	if (options !== undefined) {
		if (!isObject(options)) fail('options: not an object');
		const known: Record<string, Read | undefined> = OPTIONS[id];
		const parsed: Record<string, unknown> = {};
		for (const [k, v] of Object.entries(options as Record<string, unknown>)) {
			if (k.startsWith('x-')) continue;
			const option = Object.hasOwn(known, k) ? known[k] : undefined;
			if (!option) fail(`options: ${id} has no option "${k}"`);
			try {
				parsed[k] = option!(v);
			} catch (e) {
				fail(`options.${k}: ${(e as Error).message}`);
			}
		}
		if (Object.keys(parsed).length) out.options = parsed;
	}
	if (presets !== undefined) out.presets = readPresets(presets, id, 'presets');
	if (eqs !== undefined) {
		const list = readEqs(eqs, id, strict);
		if (list.length) out.eqs = list;
	}
	for (const [k, v] of [
		['disconnectOnSave', disconnectOnSave],
		['experimental', experimental]
	] as const) {
		if (v !== undefined) out[k] = typeof v === 'boolean' ? v : fail(`${k}: not a boolean`);
	}
	if (baudRate !== undefined) {
		out.baudRate =
			typeof baudRate === 'number' && Number.isInteger(baudRate) && baudRate > 0
				? baudRate
				: fail('baudRate: not a positive integer');
	}
	if (controls !== undefined) {
		const list = readControls(controls, id, strict);
		if (list.length) out.controls = list;
	}
	return out as unknown as Protocol;
}

/**
 * Why this bridge can't drive a profile's `protocol`, or undefined when it can: a handler it
 * doesn't have (data newer than the bridge), or settings that handler doesn't take. Strict about
 * controls, which `protocolOf` leaves out when it doesn't know them.
 */
export function protocolProblem(raw: unknown): string | undefined {
	try {
		read(raw, true);
		return undefined;
	} catch (e) {
		return (e as Error).message;
	}
}

/**
 * How to drive the device a profile (or its index entry) describes: its `protocol`, checked
 * against this bridge's handlers. Undefined when it has none, or one this bridge can't drive.
 */
export function protocolOf(
	profile: { protocol?: unknown } | null | undefined
): Protocol | undefined {
	if (profile?.protocol === undefined) return undefined;
	try {
		return read(profile.protocol);
	} catch {
		return undefined;
	}
}

/**
 * How to drive a device, from the profiles it matches, most specific first: the client's
 * `matchDevice` matches (or the profiles or index entries themselves, in that order). Gives the
 * protocol of the first one that has one this bridge can drive, and which profile that was.
 */
export function protocolForMatches(
	matches: Iterable<{ id: string; protocol?: unknown; entry?: { protocol?: unknown } }>
): { profileId: string; protocol: Protocol } | undefined {
	for (const match of matches) {
		const protocol = protocolOf(match.entry ?? match);
		if (protocol) return { profileId: match.id, protocol };
	}
	return undefined;
}

/** How a device is driven, and where that came from. */
export interface ProtocolChoice {
	protocol: Protocol;
	/**
	 * `profile`: the chosen profile's own. `match`: that of a profile the device also matches,
	 * named in `profileId` (a device profile under a group profile is driven by the group's).
	 * `guess`: the USB vendor's usual one, marked experimental.
	 */
	source: 'profile' | 'match' | 'guess';
	/** The profile the protocol came from; left out for a guess. */
	profileId?: string;
}

/**
 * How to drive a device, in the order every app takes (D42): the protocol of the profile chosen
 * for it; else that of the most specific profile it matches that has one this bridge can drive;
 * else, for a USB HID device, a guess from its vendor. Undefined when none of them gives one.
 *
 * `chosen` is a profile or its index entry; `matches` are the client's `matchDevice` matches,
 * most specific first; `usbVendorId` (a number or "0x2972") is given for a HID device only, since
 * the guesses are HID protocols.
 */
export function protocolFor(device: {
	chosen?: { id: string; protocol?: unknown } | null | undefined;
	matches?:
		Iterable<{ id: string; protocol?: unknown; entry?: { protocol?: unknown } }> | undefined;
	usbVendorId?: number | string | null | undefined;
}): ProtocolChoice | undefined {
	const own = protocolOf(device.chosen);
	if (own && device.chosen)
		return { protocol: own, source: 'profile', profileId: device.chosen.id };
	const matched = protocolForMatches(device.matches ?? []);
	if (matched) return { ...matched, source: 'match' };
	const vendor = device.usbVendorId;
	if (vendor === undefined || vendor === null) return undefined;
	const guess = guessProtocol(typeof vendor === 'string' ? parseInt(vendor, 16) : vendor);
	return guess && { protocol: guess, source: 'guess' };
}

// --- Devices without a profile --------------------------------------------------------------------

const presets = (...list: [number, string][]): Slot[] => list.map(([id, name]) => ({ id, name }));
const users = (first: number, count: number) =>
	presets(
		...Array.from({ length: count }, (_, i): [number, string] => [first + i, `USER${i + 1}`])
	);

/**
 * Vendors whose devices mostly speak one protocol. For a device the database doesn't know, this
 * is a guess: the protocol is marked experimental, and without a profile a pull needs `bands`.
 */
const HID_VENDORS: readonly { vendorIds: readonly number[]; protocol: Protocol }[] = [
	{
		vendorIds: [0x2972, 0x0a12],
		protocol: {
			handler: 'fiio-usb-hid',
			presets: [
				...presets(
					[0, 'Jazz'],
					[1, 'Pop'],
					[2, 'Rock'],
					[3, 'Dance'],
					[4, 'R&B'],
					[5, 'Classic'],
					[6, 'Hip-hop'],
					[7, 'Monitor']
				),
				...users(160, 10)
			]
		}
	},
	{
		vendorIds: [
			0x0104, 0x011b, 0x011d, 0x0661, 0x0663, 0x0666, 0x0762, 0x0909, 0x0d8c, 0x2fc6, 0x3302,
			0x34be, 0x35d8, 0x36a7, 0x373b, 0x60c1, 0x60e1, 0xb445, 0xb44d
		],
		protocol: {
			handler: 'walkplay-hid',
			options: { defaultSlot: 0 },
			presets: presets([0, 'Custom'])
		}
	},
	{
		vendorIds: [0x31b2],
		protocol: { handler: 'ktmicro-usb-hid', presets: presets([3, 'Custom']) }
	},
	{ vendorIds: [0x152a], protocol: { handler: 'fosi-audio-usb-hid' } }
];

/** USB vendor ids the vendor guesses cover: a default filter for a browser's HID chooser. */
export const KNOWN_HID_VENDORS: readonly number[] = HID_VENDORS.flatMap((v) => v.vendorIds);

/** The protocol a HID device's vendor usually speaks, marked experimental; undefined if none. */
export function guessProtocol(vendorId: number): Protocol | undefined {
	const v = HID_VENDORS.find((x) => x.vendorIds.includes(vendorId));
	return v && { ...v.protocol, experimental: true };
}
