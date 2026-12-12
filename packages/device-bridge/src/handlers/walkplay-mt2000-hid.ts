// Walkplay's MT2000 devices (SchemeNo28 and SchemeNo2801) and its KT1213 ones (SchemeNo26), as
// Walkplay's web app (peq.szwalkplay.com, read 2026-12-12) drives them: one protocol for both
// chips. Not tried on a device.
//
// A frame on report id 0x57 is [0x3F, 0x5A, 0xA5, seq, length, command, 0x80, address, 0,
// value…]: the length counts what follows it (4 + the value's bytes), and a write's seq is 0x01,
// 0x41, 0x81, 0xC1 in turn, from 0x01 at the start of each EQ write. An EQ write ends in a
// CRC-16/ARC (polynomial 0x8005 reflected, start 0) of the whole frame, low byte first.
//
// The EQ is command 0x48, ten bytes a band from address 10·band: the frequency (u32 LE, Hz × 10),
// Q (u16 LE, × 1000), the gain (s16 LE, dB × 10), the type (PK 0, LP 1, HP 2, LS 3, HS 4) and an
// enable byte. The app writes a band as five frames, one per field, the enable always 1, and
// every band on every edit; `[5, 1, 1, 0, 0xFF]` on report id 0x4B, with no CRC, then saves to
// flash, 100 ms after the last band. The address is one byte in the app's frames, so 25 bands at
// most.
//
// The read is [0x3F, 0x5A, 0xA5, 3, 8, 0x48, 0x80, 0, 0], sent without a CRC. The answer starts
// with an input report [0x5A, 0xA5, seq, length, 0x48, 0x80, 0, 0, bytes…] (no 0x3F), length − 4
// being the size of the whole EQ, and goes on in further reports that are nothing but bytes,
// until that many have come. The app reads 15 bands out of it.
//
// The app also has a preset tag ([6, 1, 3, 0, tag, 0xFF] on 0x4B), a factory reset
// ([5, 1, 2, 0, 0xFF]), a microphone EQ (command 0x42) and effects (volume, surround and reverb,
// virtual and dynamic bass, a compressor, a limiter, noise reduction, mic gain), none sent here.
// Its effect frames take their CRC from the command byte on, not from the frame's start: which
// of the two the device checks, if either, is not known.

import type { Filter } from '@potatosalad775/eqcaps-core';
import {
	field,
	grid,
	I16,
	le16,
	le32,
	readI16le,
	readU16le,
	readU32le,
	U16,
	U32,
	U8
} from '../bytes.ts';
import { BridgeError } from '../errors.ts';
import type { Codec, HidFrame, HidHandler, WireGrid, WriteState } from '../handler.ts';
import { decimals, hidFrame, refuseUncarried, sendFrame, typeCodes } from '../io.ts';
import { after } from '../platform.ts';
import type { HidTransport } from '../transport.ts';

const REPORT_ID = 0x57;
const SAVE_REPORT_ID = 0x4b;
const HEAD = [0x3f, 0x5a, 0xa5] as const;
const EQ = 0x48;
const SEQ_WRITE = 1;
const SEQ_READ = 3;
const SAVE = [5, 1, 1, 0, 0xff] as const;
const SAVE_DELAY = 100;
const READ_TIMEOUT = 2000;
/** A band's ten bytes: where each field sits, and the address is a single byte. */
const BAND = 10;
const FREQ = 0;
const Q = 4;
const GAIN = 6;
const TYPE = 8;
const ENABLE = 9;
const MAX_BANDS = Math.floor(0x100 / BAND);

const TYPES = typeCodes('walkplay-mt2000-hid', { PK: 0, LPQ: 1, HPQ: 2, LSC: 3, HSC: 4 });

const WIRE: WireGrid = {
	freq: { ...grid(10, U32), min: 0.1 },
	q: { ...grid(1000, U16), min: 0.001 },
	gain: grid(10, I16)
};

/** CRC-16/ARC: polynomial 0x8005 reflected (0xA001), start 0. */
export function crc16Arc(bytes: ArrayLike<number>): number {
	let crc = 0;
	for (let i = 0; i < bytes.length; i++) {
		crc ^= bytes[i]!;
		for (let bit = 0; bit < 8; bit++) crc = crc & 1 ? (crc >> 1) ^ 0xa001 : crc >> 1;
	}
	return crc;
}

/** The `index`th frame of an EQ write: `value` at `address`, closed by its CRC. */
function writeFrame(index: number, address: number, value: readonly number[]): HidFrame {
	const seq = ((index % 4) << 6) | SEQ_WRITE;
	const bytes = [...HEAD, seq, 4 + value.length, EQ, 0x80, address, 0, ...value];
	return hidFrame(REPORT_ID, [...bytes, ...le16(crc16Arc(bytes))]);
}

/** One band from its ten bytes; null when its enable byte is 0. */
function band(bytes: ArrayLike<number>, at: number): Filter | null {
	if (!bytes[at + ENABLE]) return null;
	return {
		type: TYPES.decode(bytes[at + TYPE] ?? 0),
		freq: decimals(readU32le(bytes, at + FREQ) / 10, 1),
		q: decimals(readU16le(bytes, at + Q) / 1000, 3),
		gain: decimals(readI16le(bytes, at + GAIN) / 10, 1)
	};
}

export const walkplayMt2000Codec: Codec<object, HidFrame> = {
	types: TYPES.types,
	wire: () => WIRE,
	encode(request) {
		refuseUncarried('walkplay-mt2000-hid', request, WIRE);
		const { filters } = request;
		if (filters.length > MAX_BANDS) {
			throw new BridgeError(
				'invalid-request',
				`Walkplay MT2000: ${filters.length} bands, the address byte reaches ${MAX_BANDS}`
			);
		}
		const frames: HidFrame[] = [];
		const write = (address: number, value: readonly number[]) =>
			frames.push(writeFrame(frames.length, address, value));
		filters.forEach((f, i) => {
			const at = BAND * i;
			write(at + FREQ, le32(field(f.freq, 10, U32, 'freq')));
			write(at + Q, le16(field(f.q, 1000, U16, 'q')));
			write(at + GAIN, le16(field(f.gain, 10, I16, 'gain') & 0xffff));
			write(at + TYPE, [field(TYPES.encode(f.type), 1, U8, 'type')]);
			write(at + ENABLE, [1]);
		});
		frames.push(hidFrame(SAVE_REPORT_ID, SAVE));
		return frames;
	},
	decode(frames) {
		const bytes: number[] = [];
		for (const { reportId, data } of frames) {
			if (reportId !== REPORT_ID || data[5] !== EQ) continue;
			const end = data.length - 2;
			if (readU16le(data, end) !== crc16Arc(data.subarray(0, end))) {
				throw new BridgeError('bad-response', 'Walkplay MT2000: a frame with a bad CRC');
			}
			data.subarray(9, end).forEach((b, i) => (bytes[data[7]! + i] = b));
		}
		const state: WriteState = { filters: [] };
		for (let at = 0; at + BAND <= bytes.length; at += BAND) state.filters.push(band(bytes, at));
		return state;
	}
};

/**
 * Asks for the whole EQ and gathers it from the reports that answer: the first names its size,
 * the ones after it are bytes alone.
 */
function readEq(transport: HidTransport): Promise<Uint8Array> {
	const what = 'Walkplay MT2000 EQ';
	const wait = new Promise<Uint8Array>((resolve, reject) => {
		let bytes: Uint8Array | undefined;
		let got = 0;
		let id: number | undefined;
		const cancel = after(READ_TIMEOUT, () => {
			unsubscribe();
			reject(new BridgeError('timeout', `No whole answer to ${what} within ${READ_TIMEOUT} ms`));
		});
		const unsubscribe = transport.onInputReport((reportId, d) => {
			let chunk = d;
			if (!bytes) {
				const starts =
					d[0] === HEAD[1] && d[1] === HEAD[2] && d[4] === EQ && d[5] === 0x80 && !d[6] && !d[7];
				if (!starts) return;
				bytes = new Uint8Array(Math.max(0, d[3]! - 4));
				chunk = d.subarray(8);
				id = reportId;
			} else if (reportId !== id) return;
			chunk = chunk.subarray(0, bytes.length - got);
			bytes.set(chunk, got);
			got += chunk.length;
			if (got < bytes.length) return;
			cancel();
			unsubscribe();
			resolve(bytes);
		});
	});
	// Keeps a send failure from leaving the wait's rejection unhandled.
	wait.catch(() => {});
	return transport
		.sendReport(REPORT_ID, Uint8Array.from([...HEAD, SEQ_READ, 8, EQ, 0x80, 0, 0]))
		.then(() => wait);
}

export const walkplayMt2000Hid: HidHandler = {
	id: 'walkplay-mt2000-hid',
	transport: 'hid',
	codec: walkplayMt2000Codec,

	capabilities: () => ({
		canRead: true,
		canWrite: true,
		readsPreamp: false,
		readsSlot: false,
		writesSlot: false,
		needsBandCount: false
	}),

	async pull(ctx, { bands }) {
		const bytes = await readEq(ctx.transport);
		const held = Math.floor(bytes.length / BAND);
		if (held === 0) {
			throw new BridgeError('bad-response', 'Walkplay MT2000: the answer holds no band');
		}
		const count = Math.min(bands ?? held, held);
		return { filters: Array.from({ length: count }, (_, i) => band(bytes, BAND * i)) };
	},

	async push(ctx, request) {
		const frames = walkplayMt2000Codec.encode(request, {});
		const save = frames.pop()!;
		for (const frame of frames) await sendFrame(ctx.transport, frame);
		// As the app's save: to flash, 100 ms after the last band.
		await ctx.sleep(SAVE_DELAY);
		await sendFrame(ctx.transport, save);
		return { reconnect: false };
	}
};
