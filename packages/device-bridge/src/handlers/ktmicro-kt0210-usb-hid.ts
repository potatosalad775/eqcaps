// KT Micro's KT0210, as AZLA's web EQ (eq.azla.co.kr) drives its AZLA-AIM. Not tried on a device.
//
// The packets are the KT Micro register ones (ktmicro-usb-hid.ts): 10 bytes on report 0x4B,
// [register u32 LE, cmd, status, value u32 LE], answered with the register and cmd repeated and
// status 0. The commands and the band layout are this chip's own: 0x21 reads, 0x31 writes (the
// answer's value is 3 when the write took) and 0x32 saves to flash, which nothing answers and
// after which the device may leave USB.
//
// The chip has 15 filters, two registers each from 0x35: gain s16 ×10 in the high half and Q u16
// ×1000 in the low; then the frequency in tenths of a Hz in bits 0–19, the type in bits 28–30 and
// the filter's switch in bit 31. Bits 20–27 are kept as the device holds them. The app edits the
// first five filters and parks the other ten, switched off, at 20 kHz; there is no EQ switch
// besides the filters' own, so the EQ is off when every filter is.
//
// Before anything else the app checks what it is talking to: register 0 holds 0x12345678,
// register 1 a 1, register 0x15 0x2A2A2A31 and register 0x18 has bit 0 set. A write is: read all
// 30 registers, switch off the parked filters that were on, write the registers that differ, read
// all 30 back and compare, and only then save. Where the app writes the old values back after a
// failure, the bridge stops and says so.
//
// Some AZLA-AIM units answer in a form only the vendor's own codec reads, which the app asks the
// user to supply. Those fail the check here and are refused.

import type { Filter } from '@potatosalad775/eqcaps-core';
import { field, grid, I16, le32, readU32le, U16 } from '../bytes.ts';
import { BridgeError } from '../errors.ts';
import type { Codec, HandlerContext, HidFrame, HidHandler, WriteState } from '../handler.ts';
import { decimals, hidFrame, hidRequest, refuseUncarried, typeCodes } from '../io.ts';
import type { HidTransport } from '../transport.ts';

const REPORT_ID = 0x4b;
const READ = 0x21;
const WRITE = 0x31;
const SAVE = 0x32;
const TOOK = 3;
const BASE = 0x35;
/** The chip's filters, and how many of them the app edits. */
const FILTERS = 15;
const EDITED = 5;
const ON = 0x80000000;
const KEPT = 0x0ff00000;
const FREQ = [0, 0xfffff] as const;
/** Where the app parks a filter it doesn't edit, in tenths of a Hz. */
const PARKED = 200000;
const TIMEOUT = 1800;
/** What the app reads before it trusts the device: register, mask and value. */
const IDENTITY = [
	[0x00, 0xffffffff, 0x12345678],
	[0x01, 0xffffffff, 1],
	[0x15, 0xffffffff, 0x2a2a2a31],
	[0x18, 1, 1]
] as const;

export const KT0210_TYPES = typeCodes('ktmicro-kt0210', {
	PK: 0,
	LPQ: 1,
	HPQ: 2,
	LSC: 3,
	HSC: 4
});

const packet = (register: number, cmd: number, value = 0) => [
	...le32(register),
	cmd,
	0,
	...le32(value)
];

/** A filter's two registers; `kept` is its second register as the device holds it. */
export function encodeKt0210Band(f: Filter, kept = 0): [number, number] {
	const gain = field(f.gain, 10, I16, 'gain') & 0xffff;
	const freq = field(f.freq, 10, FREQ, 'freq');
	const type = KT0210_TYPES.encode(f.type);
	if (type > 7) throw new BridgeError('unsupported-type', `KT0210: no type ${f.type}`);
	return [
		((gain << 16) | field(f.q, 1000, U16, 'q')) >>> 0,
		((kept & KEPT) | freq | (type << 28) | ON) >>> 0
	];
}

/** The filter two registers hold; null when it is switched off. */
export function decodeKt0210Band(a: number, b: number): Filter | null {
	if (!(b & ON)) return null;
	return {
		type: KT0210_TYPES.decode((b >>> 28) & 7),
		freq: decimals((b & FREQ[1]) / 10, 1),
		q: (a & 0xffff) / 1000,
		gain: (a >> 16) / 10
	};
}

/** The 30 registers a push leaves, from the ones the device holds. */
function nextWords(filters: readonly Filter[], held: readonly number[]): number[] {
	const next = [...held];
	for (let i = 0; i < FILTERS; i++) {
		const f = filters[i];
		if (f) [next[2 * i], next[2 * i + 1]] = encodeKt0210Band(f, held[2 * i + 1]);
		else {
			const b = held[2 * i + 1]! & ~ON;
			next[2 * i + 1] = (i < EDITED ? b : (b & ~FREQ[1]) | PARKED) >>> 0;
		}
	}
	return next;
}

function checkCount(filters: readonly Filter[]) {
	if (filters.length > EDITED) {
		throw new BridgeError(
			'invalid-request',
			`KT0210: ${filters.length} bands, and the app edits ${EDITED}`
		);
	}
}

export const ktmicroKt0210Codec: Codec<object, HidFrame> = {
	types: KT0210_TYPES.types,
	wire: () => ({ freq: grid(10, FREQ), q: grid(1000, U16), gain: grid(10, I16) }),
	/** The frames of a push to a device that holds nothing: every register, then the save. */
	encode(request) {
		refuseUncarried('ktmicro-kt0210-usb-hid', request, ktmicroKt0210Codec.wire({}));
		checkCount(request.filters);
		const words = nextWords(request.filters, new Array<number>(FILTERS * 2).fill(0));
		return [
			...words.map((w, i) => packet(BASE + i, WRITE, w)),
			...(request.save === false ? [] : [packet(0, SAVE)])
		].map((d) => hidFrame(REPORT_ID, d));
	},
	decode(frames) {
		const words = new Map<number, number>();
		for (const { data: d } of frames) {
			if (d[4] === WRITE) words.set(readU32le(d, 0), readU32le(d, 6));
		}
		const state: WriteState = { filters: [] };
		for (let i = 0; i < EDITED; i++) {
			const a = words.get(BASE + 2 * i);
			const b = words.get(BASE + 2 * i + 1);
			if (a === undefined || b === undefined) break;
			state.filters.push(decodeKt0210Band(a, b));
		}
		// Trailing filters that are off are bands the request didn't have.
		while (state.filters.length && state.filters.at(-1) === null) state.filters.pop();
		return state;
	}
};

type Ctx = HandlerContext<HidTransport, object>;

async function exchange(ctx: Ctx, register: number, cmd: number, value: number, what: string) {
	const answer = await hidRequest(
		ctx.transport,
		REPORT_ID,
		packet(register, cmd, value),
		(d) => d.length === 10 && readU32le(d, 0) === register && d[4] === cmd && d[5] === 0,
		TIMEOUT,
		what
	);
	return readU32le(answer, 6);
}

const read = (ctx: Ctx, register: number) =>
	exchange(ctx, register, READ, 0, `KT0210 register 0x${register.toString(16)}`);

async function write(ctx: Ctx, register: number, value: number) {
	const what = `KT0210 write to register 0x${register.toString(16)}`;
	const flag = await exchange(ctx, register, WRITE, value, what);
	if (flag !== TOOK) throw new BridgeError('rejected', `${what}: answered ${flag}, not ${TOOK}`);
}

/** Refuses a device that isn't what the app takes for a KT0210 it can write to. */
async function identify(ctx: Ctx) {
	for (const [register, mask, value] of IDENTITY) {
		const got = await read(ctx, register);
		if ((got & mask) >>> 0 !== value) {
			throw new BridgeError(
				'unsupported',
				`KT0210: register 0x${register.toString(16)} holds 0x${got.toString(16)}; not a device the vendor's app writes to`
			);
		}
	}
}

async function readWords(ctx: Ctx) {
	const words: number[] = [];
	for (let i = 0; i < FILTERS * 2; i++) words.push(await read(ctx, BASE + i));
	return words;
}

/** Writes the registers of `next` that differ from `held`, then checks all of them. */
async function writeWords(ctx: Ctx, held: readonly number[], next: readonly number[]) {
	const current = [...held];
	const put = async (i: number, value: number) => {
		await write(ctx, BASE + i, value);
		current[i] = value;
	};
	// A parked filter that is on goes off before any other moves.
	for (let i = EDITED * 2 + 1; i < next.length; i += 2) {
		if (current[i]! & ON && !(next[i]! & ON)) await put(i, (current[i]! & ~ON) >>> 0);
	}
	for (let i = 0; i < next.length; i++) {
		if (next[i] !== current[i]) await put(i, next[i]!);
	}
	const now = await readWords(ctx);
	const wrong = next.flatMap((w, i) => (w === now[i] ? [] : [`0x${(BASE + i).toString(16)}`]));
	if (wrong.length) {
		throw new BridgeError(
			'rejected',
			`KT0210: register(s) ${wrong.join(', ')} not taken; nothing was saved`
		);
	}
}

export const ktmicroKt0210UsbHid: HidHandler = {
	id: 'ktmicro-kt0210-usb-hid',
	transport: 'hid',
	codec: ktmicroKt0210Codec,

	capabilities: () => ({
		canRead: true,
		canWrite: true,
		readsPreamp: false,
		readsSlot: false,
		writesSlot: false,
		writesUnsaved: true,
		bands: EDITED,
		needsBandCount: false
	}),

	async pull(ctx) {
		await identify(ctx);
		const words = await readWords(ctx);
		return {
			filters: Array.from({ length: EDITED }, (_, i) =>
				decodeKt0210Band(words[2 * i]!, words[2 * i + 1]!)
			)
		};
	},

	async push(ctx, request) {
		refuseUncarried('ktmicro-kt0210-usb-hid', request, ktmicroKt0210Codec.wire({}));
		checkCount(request.filters);
		await identify(ctx);
		const held = await readWords(ctx);
		await writeWords(ctx, held, nextWords(request.filters, held));
		if (request.save === false) return { reconnect: false };
		// Nothing answers the save, and the device may leave USB after it.
		await ctx.transport.sendReport(REPORT_ID, Uint8Array.from(packet(0, SAVE)));
		return { reconnect: true };
	},

	async eqEnabled(ctx) {
		const words = await readWords(ctx);
		return words.some((w, i) => i % 2 === 1 && (w & ON) !== 0);
	},

	/** Off switches every filter off; on switches the app's five on, as they are. Not saved. */
	async setEnabled(ctx, enabled) {
		await identify(ctx);
		const held = await readWords(ctx);
		const next = held.map((w, i) => {
			if (i % 2 === 0) return w;
			return ((w & ~ON) | (enabled && i < EDITED * 2 ? ON : 0)) >>> 0;
		});
		await writeWords(ctx, held, next);
	}
};
