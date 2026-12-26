// Handlers without recorded captures, the device session, and the shared codec rules.

import type { Filter } from '@potatosalad775/eqcaps-core';
import { describe, expect, test, vi } from 'vitest';
import { wireInt } from '../src/bytes.ts';
import { airohaCodec, decodeAirohaRecords } from '../src/handlers/airoha.ts';
import { edifierCodec } from '../src/handlers/edifier-serial.ts';
import { fosiAudioCodec } from '../src/handlers/fosi-audio-usb-hid.ts';
import { decodeF110Bands, f110Frame } from '../src/handlers/fiio-f110.ts';
import { fiioSerialFrame } from '../src/handlers/fiio-usb-serial.ts';
import { encodeFiioBand } from '../src/handlers/fiio-usb-hid.ts';
import { JDS_BANDS } from '../src/handlers/jds-labs-usb-serial.ts';
import { edgeCodec } from '../src/handlers/moondrop-edge-serial.ts';
import { ktmicroKt0210Codec } from '../src/handlers/ktmicro-kt0210-usb-hid.ts';
import { ktmicroCodec } from '../src/handlers/ktmicro-usb-hid.ts';
import { moondropOldFashionedHid } from '../src/handlers/moondrop-old-fashioned-hid.ts';
import {
	decodeMoondropFirmware,
	moondropUsbHid,
	moondropUsbHidCodec,
	type MoondropUsbHidOptions
} from '../src/handlers/moondrop-usb-hid.ts';
import {
	crc16Modbus,
	decodeNothingBands,
	nothingFrame
} from '../src/handlers/nothing-usb-serial.ts';
import {
	parseToppingFrame,
	toppingCodec,
	toppingConfigName,
	toppingFirmware,
	toppingFrame,
	toppingNameWords,
	toppingNewConfigWords,
	toppingPreampWord,
	type ToppingFamily
} from '../src/handlers/topping-usb-hid.ts';
import { ritaCodec } from '../src/handlers/tanchjim-rita-serial.ts';
import {
	walkplayCb1100auCodec,
	walkplayCb1100auHid
} from '../src/handlers/walkplay-cb1100au-hid.ts';
import { walkplayCx31993Codec, walkplayCx31993Hid } from '../src/handlers/walkplay-cx31993-hid.ts';
import {
	encodeWalkplayControl,
	walkplayHid,
	walkplayHidCodec
} from '../src/handlers/walkplay-hid.ts';
import {
	crc16Arc,
	walkplayMt2000Codec,
	walkplayMt2000Hid
} from '../src/handlers/walkplay-mt2000-hid.ts';
import { outputReportSize, typeCodes } from '../src/io.ts';
import { utf8Decode, utf8Encode } from '../src/platform.ts';
import {
	BridgeError,
	guessProtocol,
	isBridgeError,
	openDevice,
	protocolOf,
	type Protocol,
	type HandlerContext,
	type HidTransport,
	type SerialPortIdentity,
	type StreamTransport
} from '../src/index.ts';
import { protocolFor } from './data.ts';
import { FakeDs3 } from './fake-ds3.ts';
import { FakeKt0210 } from './fake-kt0210.ts';
import { FakeTopping, NO_CONFIG, toppingConfig } from './fake-topping.ts';
import type { Biquad } from '../src/handler.ts';
import { FakeSpv, FakeWalkplay, SPV4040B } from './fake-walkplay.ts';
import { noSleep } from './replay.ts';

const pk = (freq: number, gain: number, q = 1): Filter => ({ type: 'PK', freq, gain, q });

/** A serial or BLE device simulated by a function from each write to its answer chunks. */
class ScriptedStream implements StreamTransport {
	readonly sent: Uint8Array[] = [];
	/** Received and not yet read: a test can leave stale bytes here. */
	readonly queue: Uint8Array[] = [];
	readonly kind: 'serial' | 'ble';
	readonly serial?: SerialPortIdentity;
	private readonly answer: (data: Uint8Array) => (number[] | Uint8Array)[];

	constructor(
		answer: (data: Uint8Array) => (number[] | Uint8Array)[],
		kind: 'serial' | 'ble' = 'serial',
		serial?: SerialPortIdentity
	) {
		this.answer = answer;
		this.kind = kind;
		if (serial) this.serial = serial;
	}

	async write(data: Uint8Array) {
		this.sent.push(data);
		for (const chunk of this.answer(data)) this.queue.push(Uint8Array.from(chunk));
	}
	async read() {
		return this.queue.shift() ?? null;
	}
	async close() {}
}

const protocol = (profileId: string) => {
	const p = protocolFor(profileId);
	if (!p) throw new Error(`no protocol for ${profileId}`);
	return p;
};

const open = (t: Parameters<typeof openDevice>[0], profileId: string, bandCount?: number) =>
	openDevice(t, protocol(profileId), {
		sleep: noSleep,
		...(bandCount === undefined ? {} : { profile: { bandCount } })
	});

describe('codec rules', () => {
	test('values are rounded onto the grid but never clamped', () => {
		expect(wireInt(1.234, 100, 0, 0xffff, 'q')).toBe(123);
		expect(() => wireInt(700, 100, 0, 0xffff, 'freq')).toThrow(BridgeError);
		try {
			wireInt(-1, 1, 0, 255, 'freq');
		} catch (e) {
			expect(isBridgeError(e, 'unrepresentable')).toBe(true);
		}
	});

	test('unknown wire codes survive a round trip as x-wire types', () => {
		const codes = typeCodes('test', { PK: 0, LSC: 1 });
		expect(codes.decode(7)).toBe('x-wire-7');
		expect(codes.encode('x-wire-7')).toBe(7);
		expect(() => codes.encode('HPQ')).toThrow(/no wire code/);
	});

	test('Fosi Audio frequencies must be above 0 Hz, which reads back as an empty band', () => {
		for (const freq of [0, -0, 1e-50, NaN]) {
			expect(() => fosiAudioCodec.encode({ filters: [pk(freq, 0)] }, {}), String(freq)).toThrow(
				expect.objectContaining({ code: 'unrepresentable' })
			);
		}
		const min = fosiAudioCodec.wire({}).freq as { min: number };
		const frames = fosiAudioCodec.encode({ filters: [pk(min.min, 0)] }, {});
		expect(fosiAudioCodec.decode(frames, {}).filters[0]?.freq).toBeGreaterThan(0);
	});

	test('UTF-8 agrees with the platform', () => {
		const text = 'Gain ±12 dB — 低音 🎧';
		expect(utf8Encode(text)).toEqual(Uint8Array.from(Buffer.from(text, 'utf8')));
		expect(utf8Decode(Uint8Array.from(Buffer.from(text, 'utf8')))).toBe(text);
	});
});

describe('device session', () => {
	const silentHid = (): HidTransport => ({
		kind: 'hid',
		vendorId: 0x31b2,
		productId: 0x0111,
		productName: 'TANCHJIM-ONE DSP',
		collections: [],
		sendReport: async () => {},
		sendFeatureReport: async () => {},
		receiveFeatureReport: async () => new Uint8Array(64),
		onInputReport: () => () => {},
		close: async () => {}
	});

	test('a pull needs a band count when the protocol has none', async () => {
		const device = open(silentHid(), 'tanchjim-one-dsp');
		await expect(device.pull()).rejects.toMatchObject({ code: 'invalid-request' });
	});

	test('a pull of a chosen slot is refused where only the current one can be read', async () => {
		const device = open(silentHid(), 'tanchjim-one-dsp', 5);
		expect(device.capabilities.readsSlot).toBe(false);
		await expect(device.pull({ slot: 3 })).rejects.toMatchObject({ code: 'invalid-request' });
	});

	test('write-only handlers refuse to pull', async () => {
		const t = { ...silentHid(), vendorId: 0x35d8, productName: 'Moondrop ECHO-B' };
		const device = open(t, 'moondrop-echo-b');
		expect(device.capabilities.canRead).toBe(false);
		await expect(device.pull()).rejects.toMatchObject({ code: 'unsupported' });
	});

	test('a handler only runs over its own transport', () => {
		const t = new ScriptedStream(() => []);
		expect(() => open(t, 'fiio-ka17')).toThrow(/doesn't run over a serial/);
	});

	test('devices that disconnect on save ask for a reconnect', async () => {
		const sent: number[][] = [];
		const t: HidTransport = {
			...silentHid(),
			vendorId: 0x2972,
			productName: 'JadeAudio JA11',
			sendReport: async (_id, d) => void sent.push([...d])
		};
		const device = open(t, 'jadeaudio-ja11');
		expect(device.capabilities.disconnectOnSave).toBe(true);
		const result = await device.push({ filters: [pk(100, 1)], slot: 3 });
		expect(result.reconnect).toBe(true);
		// Band, save: no preamp write when none was given, and FiiO Control never writes the count.
		expect(sent.map((d) => d[4])).toEqual([0x15, 0x19]);
		// Without the save the device stays.
		sent.length = 0;
		const unsaved = await device.push({ filters: [pk(100, 1)], slot: 3, save: false });
		expect(unsaved.reconnect).toBe(false);
		expect(sent.map((d) => d[4])).toEqual([0x15]);
	});

	test('FiiO filter types, as FiiO Control codes them', async () => {
		const sent: number[][] = [];
		const t: HidTransport = {
			...silentHid(),
			vendorId: 0x2972,
			productName: 'FIIO KA15',
			sendReport: async (_id, d) => void sent.push([...d])
		};
		const types = ['PK', 'LSC', 'HSC', 'BP', 'LPQ', 'HPQ', 'AP'] as const;
		await open(t, 'fiio-ka15').push({
			filters: types.map((type) => ({ type, freq: 100, q: 1, gain: 0 }))
		});
		expect(sent.map((d) => d[13])).toEqual([0, 1, 2, 3, 4, 5, 6]);
	});

	/** A FiiO HID device that answers command `cmd` with `data()`. */
	const fiioAnswering = (
		cmd: number,
		data: () => number[],
		sent: number[][] = []
	): HidTransport => {
		const listeners = new Set<(id: number, d: Uint8Array) => void>();
		return {
			...silentHid(),
			vendorId: 0x2972,
			sendReport: async (_id, d) => {
				sent.push([...d]);
				if (d[0] !== 0xbb || d[4] !== cmd) return;
				const answer = [0xbb, 0x0b, 0, 0, cmd, data().length, ...data(), 0, 0xee];
				for (const l of listeners) l(7, Uint8Array.from(answer));
			},
			onInputReport: (listener) => {
				listeners.add(listener);
				return () => listeners.delete(listener);
			}
		};
	};

	test('FiiO presets above 255 go on the wire as two bytes', async () => {
		const sent: number[][] = [];
		const device = open(
			fiioAnswering(0x16, () => [0x01, 0x01], sent),
			'fiio-kg13'
		);
		await device.setEnabled(true, 513);
		expect(sent.at(-1)?.slice(4, 8)).toEqual([0x16, 2, 0x02, 0x01]);
		expect(await device.currentSlot()).toBe(257);
	});

	test('FiiO devices report their own band count', async () => {
		let count = 10;
		const device = open(
			fiioAnswering(0x18, () => [count]),
			'snowsky-tiny-a'
		);
		expect(device.capabilities.readsBandCount).toBe(true);
		expect(await device.bandCount()).toBe(10);
		count = 0;
		expect(await device.bandCount()).toBeNull();

		const serial = new ScriptedStream(() => [[...fiioSerialFrame(true, 0x18, [10])]]);
		expect(await open(serial, 'fiio-audio-dsp').bandCount()).toBe(10);
	});

	test('the band count is unknown where the protocol has none, or the read fails', async () => {
		const other = open({ ...silentHid(), vendorId: 0x35d8 }, 'moondrop-echo-b');
		expect(other.capabilities.readsBandCount).toBe(false);
		expect(await other.bandCount()).toBeNull();

		const unplugged: HidTransport = {
			...silentHid(),
			vendorId: 0x2972,
			sendReport: async () => {
				throw new Error('unplugged');
			}
		};
		expect(await open(unplugged, 'snowsky-tiny-a').bandCount()).toBeNull();
	});

	test('a value the wire cannot carry fails before anything is sent', async () => {
		const sent: number[][] = [];
		const t: HidTransport = {
			...silentHid(),
			vendorId: 0x2972,
			productName: 'FIIO KA17',
			sendReport: async (_id, d) => void sent.push([...d])
		};
		const device = open(t, 'fiio-ka17');
		await expect(device.push({ filters: [pk(100, 1), pk(70000, 0)] })).rejects.toMatchObject({
			code: 'unrepresentable'
		});
		await expect(
			device.push({ filters: [{ type: 'NO', freq: 100, q: 0.7, gain: 0 }] })
		).rejects.toMatchObject({ code: 'unsupported-type' });
		expect(sent).toEqual([]);
	});

	test('a preamp or slot the protocol cannot write is refused, not dropped', async () => {
		const sent: number[][] = [];
		const t: HidTransport = {
			...silentHid(),
			vendorId: 0x35d8,
			productName: 'Moondrop ECHO-B',
			sendReport: async (_id, d) => void sent.push([...d])
		};
		const device = open(t, 'moondrop-echo-b');
		expect(device.capabilities.writesPreamp).toBe(false);
		expect(device.capabilities.writesSlot).toBe(false);
		await expect(device.push({ filters: [pk(100, 1)], preamp: -6 })).rejects.toMatchObject({
			code: 'invalid-request'
		});
		await expect(device.push({ filters: [pk(100, 1)], slot: 1 })).rejects.toMatchObject({
			code: 'invalid-request'
		});
		expect(sent).toEqual([]);
	});

	test('a write that can only be saved, or carries no coefficients, says so', async () => {
		const sent: number[][] = [];
		const t: HidTransport = {
			...silentHid(),
			vendorId: 0x35d8,
			productName: 'Moondrop ECHO-B',
			sendReport: async (_id, d) => void sent.push([...d])
		};
		const device = open(t, 'moondrop-echo-b');
		expect(device.capabilities.writesUnsaved).toBeFalsy();
		expect(device.capabilities.writesCoefficients).toBeFalsy();
		const filters = [pk(100, 1)];
		const coefficients = { sampleRate: 96000, bands: [[1, 0, 0, 0, 0] as Biquad] };
		await expect(device.push({ filters, save: false })).rejects.toMatchObject({
			code: 'invalid-request'
		});
		await expect(device.push({ filters, coefficients })).rejects.toMatchObject({
			code: 'invalid-request'
		});
		expect(sent).toEqual([]);
	});

	test("EQ off selects the profile's bypass preset, which reads back as no slot", async () => {
		const sent: number[][] = [];
		const listeners = new Set<(id: number, d: Uint8Array) => void>();
		let preset = 240;
		const t: HidTransport = {
			...silentHid(),
			vendorId: 0x2972,
			productName: 'FIIO BTR17',
			sendReport: async (_id, d) => {
				sent.push([...d]);
				// A preset query is answered with the current preset.
				const answer = [0xbb, 0x0b, 0, 0, 0x16, 1, preset, 0, 0xee];
				if (d[0] === 0xbb && d[4] === 0x16)
					for (const l of listeners) l(7, Uint8Array.from(answer));
			},
			onInputReport: (listener) => {
				listeners.add(listener);
				return () => listeners.delete(listener);
			}
		};
		const device = open(t, 'fiio-btr17');
		expect(device.capabilities.slots).toContainEqual({ id: 240, name: 'BYPASS', bypass: true });
		await device.setEnabled(false);
		expect(sent.at(-1)?.slice(4, 7)).toEqual([0x16, 1, 240]);
		expect(await device.currentSlot()).toBeNull();
		preset = 160;
		expect(await device.currentSlot()).toBe(160);

		const noBypass = openDevice(t, { handler: 'fiio-usb-hid' }, { sleep: noSleep });
		await expect(noBypass.setEnabled(false)).rejects.toMatchObject({ code: 'invalid-request' });
	});

	test('operations run one at a time', async () => {
		const log: string[] = [];
		let release!: () => void;
		const gate = new Promise<void>((r) => (release = r));
		const t: HidTransport = {
			...silentHid(),
			vendorId: 0x2972,
			productName: 'FIIO KA17',
			sendReport: async (_id, d) => {
				log.push(`send ${d[4]}`);
				if (log.length === 1) await gate;
			}
		};
		const device = open(t, 'fiio-ka17');
		const first = device.push({ filters: [pk(100, 1)] });
		const second = device.push({ filters: [pk(200, 2)] });
		await Promise.resolve();
		release();
		await Promise.all([first, second]);
		expect(log).toEqual(['send 21', 'send 21']);
	});
});

describe('devices without a profile', () => {
	test('a guessed protocol is experimental and needs a band count to pull', async () => {
		const t: HidTransport = {
			kind: 'hid',
			vendorId: 0x3302,
			productId: 0x9999,
			productName: 'Unknown dongle',
			collections: [],
			sendReport: async () => {},
			sendFeatureReport: async () => {},
			receiveFeatureReport: async () => new Uint8Array(64),
			onInputReport: () => () => {},
			close: async () => {}
		};
		const device = openDevice(t, guessProtocol(t.vendorId)!, { sleep: noSleep });
		expect(device.capabilities.experimental).toBe(true);
		expect(device.capabilities.types).toContain('PK');
		await expect(device.pull()).rejects.toMatchObject({ code: 'invalid-request' });
	});
});

describe('KT Micro as Tanchjim drives it', () => {
	/** Registers that answer a read with what was last written to them. */
	function ktmicro(productName: string) {
		const sent: number[][] = [];
		const registers = new Map<number, number[]>();
		const listeners = new Set<(id: number, d: Uint8Array) => void>();
		const t: HidTransport = {
			kind: 'hid',
			vendorId: 0x31b2,
			productId: 0x0111,
			productName,
			collections: [],
			sendReport: async (_id, d) => {
				sent.push([...d]);
				if (d[4] === 0x57) registers.set(d[0]!, [...d]);
				if (d[4] !== 0x52) return;
				const answer = [...(registers.get(d[0]!) ?? d)];
				answer[4] = 0x52;
				for (const l of listeners) l(0x4b, Uint8Array.from(answer));
			},
			sendFeatureReport: async () => {},
			receiveFeatureReport: async () => new Uint8Array(64),
			onInputReport: (listener) => {
				listeners.add(listener);
				return () => listeners.delete(listener);
			},
			close: async () => {}
		};
		return { t, sent };
	}

	test('a push writes the bands 400 ms apart and commits, without the slot or preamp register', async () => {
		const { t, sent } = ktmicro('TANCHJIM-FOLA');
		const sleeps: number[] = [];
		const device = openDevice(t, protocol('tanchjim-fola'), {
			sleep: async (ms) => void sleeps.push(ms)
		});
		expect(device.capabilities).toMatchObject({
			readsPreamp: false,
			writesPreamp: false,
			readsCurrentSlot: false,
			canEnable: false
		});
		await device.push({ filters: [pk(100, -3), { type: 'LPQ', freq: 8000, gain: 0, q: 0.7 }] });
		expect(sent.map((d) => d[0])).toEqual([0x26, 0x27, 0x28, 0x29, 0]);
		expect(sent.at(-1)![4]).toBe(0x53);
		expect(sent[3]![8]).toBe(1); // low-pass
		expect(sleeps).toEqual([400, 400, 400, 400, 1000]);
		await expect(device.push({ filters: [pk(100, 1)], preamp: -3 })).rejects.toMatchObject({
			code: 'invalid-request'
		});
		await expect(device.setEnabled(false)).rejects.toMatchObject({ code: 'unsupported' });
		expect(await device.currentSlot()).toBeNull();
	});

	test('the Zero, One and Tanya are sent half the frequency and read back whole', async () => {
		const { t, sent } = ktmicro('TANCHJIM-ONE DSP');
		const device = openDevice(t, protocol('tanchjim-one-dsp'), {
			sleep: noSleep,
			profile: { bandCount: 1 }
		});
		await device.push({ filters: [pk(1000, 2)] });
		expect(sent[0]!.slice(8, 10)).toEqual([500 & 0xff, 500 >> 8]);
		const { filters, preamp } = await device.pull();
		expect(filters).toEqual([pk(1000, 2)]);
		expect(preamp).toBeUndefined();
		expect(sent.some((d) => d[0] === 0x24 || d[0] === 0x66)).toBe(false);
	});
});

describe('KT Micro as Kiwi Ears drives it', () => {
	/** Registers that answer a read with what was last written, and a write with a flag. */
	function kiwi(flag: number, seed: Record<number, number[]> = {}) {
		const sent: number[][] = [];
		const registers = new Map(Object.entries(seed).map(([r, v]) => [Number(r), v]));
		const listeners = new Set<(id: number, d: Uint8Array) => void>();
		const t: HidTransport = {
			kind: 'hid',
			vendorId: 0x31b2,
			productId: 0x0111,
			productName: 'Kiwi Ears',
			collections: [],
			sendReport: async (_id, d) => {
				sent.push([...d]);
				const answer = [...d];
				if (d[4] === 0x57) registers.set(d[0]!, [...d].slice(6));
				if (d[4] === 0x52) answer.splice(6, 4, ...(registers.get(d[0]!) ?? [0, 0, 0, 0]));
				else answer[6] = flag;
				for (const l of listeners) l(0x4b, Uint8Array.from(answer));
			},
			sendFeatureReport: async () => {},
			receiveFeatureReport: async () => new Uint8Array(64),
			onInputReport: (listener) => {
				listeners.add(listener);
				return () => listeners.delete(listener);
			},
			close: async () => {}
		};
		return { t, sent, registers };
	}

	test('a push turns the EQ on, writes the bands 50 ms apart, then saves', async () => {
		const { t, sent } = kiwi(3);
		const sleeps: number[] = [];
		const device = openDevice(t, protocol('kiwi-ears-allegro-mini'), {
			sleep: async (ms) => void sleeps.push(ms)
		});
		expect(device.capabilities).toMatchObject({
			readsPreamp: false,
			writesPreamp: false,
			readsCurrentSlot: false,
			readsEnabled: true,
			canEnable: true
		});
		await device.push({ filters: [pk(100, -3), pk(1000, 2)] });
		expect(sent.map((d) => d[0])).toEqual([0x24, 0x26, 0x27, 0x28, 0x29, 0]);
		expect(sent[0]).toEqual([0x24, 0, 0, 0, 0x57, 0, 1, 0, 0, 0]);
		expect(sent.at(-1)![4]).toBe(0x53);
		expect(sleeps).toEqual([50, 50, 1000]);
	});

	test('a write the device answers with another flag is rejected', async () => {
		const { t } = kiwi(0);
		const device = openDevice(t, protocol('kiwi-ears-allegro-mini'), { sleep: noSleep });
		await expect(device.push({ filters: [pk(100, 1)] })).rejects.toMatchObject({
			code: 'rejected'
		});
	});

	test('the EQ switch is its own register, 0x34 past the KT0211L', async () => {
		const { t, sent } = kiwi(0x4f);
		const device = openDevice(t, protocol('kiwi-ears-chorus'), { sleep: noSleep });
		await device.setEnabled(true);
		expect(await device.eqEnabled()).toBe(true);
		await device.setEnabled(false);
		expect(await device.eqEnabled()).toBe(false);
		expect(new Set(sent.map((d) => d[0]))).toEqual(new Set([0x34]));
		expect(await device.currentSlot()).toBeNull();
	});

	test('the EQ switch only ever gets 1 or 0, whatever slot is asked for', async () => {
		const { t, sent } = kiwi(3);
		const device = openDevice(t, protocol('kiwi-ears-allegro-mini'), { sleep: noSleep });
		expect(device.capabilities.slots).toEqual([]);
		await device.setEnabled(true, 3);
		expect(sent).toEqual([[0x24, 0, 0, 0, 0x57, 0, 1, 0, 0, 0]]);
	});

	test('a device holding 3 reads as off, and a push moves it to 1', async () => {
		const { t, registers } = kiwi(3, { 0x24: [3, 0, 0, 0] });
		const device = openDevice(t, protocol('kiwi-ears-allegro-mini'), { sleep: noSleep });
		expect(await device.eqEnabled()).toBe(false);
		await device.push({ filters: [pk(100, 1)] });
		expect(registers.get(0x24)).toEqual([1, 0, 0, 0]);
	});

	test('the S-Link is written through its reordered registers', async () => {
		const { t, sent } = kiwi(0x4f);
		const device = openDevice(t, protocol('kiwi-ears-s-link'), { sleep: noSleep });
		await device.push({ filters: [pk(100, 1), pk(200, 1), pk(400, 1), pk(800, 1), pk(1600, 1)] });
		expect(sent.map((d) => d[0])).toEqual([
			0x34, 0x37, 0x38, 0x3b, 0x3c, 0x3d, 0x3f, 0x39, 0x3a, 0x35, 0x36, 0
		]);
	});

	test('global gain in steps reads and writes register 0x3b', async () => {
		const { t, sent } = kiwi(3, { 0x3b: [13, 0, 0, 0] });
		const device = openDevice(t, protocol('kiwi-ears-allegro-mini'), { sleep: noSleep });
		expect(await device.readControls()).toEqual({ globalGain: 13 });
		await device.writeControl('globalGain', 15);
		expect(sent.find((d) => d[4] === 0x57)).toEqual([0x3b, 0, 0, 0, 0x57, 0, 15, 0, 0, 0]);
		expect(await device.readControls()).toEqual({ globalGain: 15 });
	});

	test('linear global gain holds minus ten times the dB', async () => {
		const { t, sent } = kiwi(3);
		const device = openDevice(t, protocol('kiwi-ears-usb-d1'), { sleep: noSleep });
		expect(await device.readControls()).toEqual({ globalGainDb: 0 });
		await device.writeControl('globalGainDb', 1.5);
		expect(sent.find((d) => d[4] === 0x57)).toEqual([
			0x3b, 0, 0, 0, 0x57, 0, 0xf1, 0xff, 0xff, 0xff
		]);
		await device.writeControl('globalGainDb', -12);
		expect(await device.readControls()).toEqual({ globalGainDb: -12 });
	});

	test('other KT Micro brands keep their slots and report no EQ switch', () => {
		const { t } = kiwi(3);
		const device = openDevice(t, protocol('moondrop-chu-2-dsp'), { sleep: noSleep });
		expect(device.capabilities).toMatchObject({ readsEnabled: false, canEnable: true });
	});
});

describe('KT Micro as Walkplay drives it', () => {
	const options = {
		baseRegister: 0x35,
		enableRegister: 0x34,
		enableLast: true,
		typeFlag: 8,
		preampRegister: false,
		gainRegister: 0x57
	};
	const controls = [
		{
			id: 'globalGainDb',
			name: 'Global Gain',
			kind: 'range',
			range: { min: -12, max: 0, step: 0.1 },
			unit: 'dB'
		},
		{
			id: 'globalGain',
			name: 'Global Gain',
			kind: 'choice',
			values: [
				{ value: 9, name: '-6 dB' },
				{ value: 15, name: '+3 dB' }
			]
		}
	] as const;
	const walkplay = (o: object = options) =>
		({ handler: 'ktmicro-usb-hid', options: o, controls: [...controls] }) as unknown as Protocol;

	/** Registers that answer a read with what was last written; writes are answered on request. */
	function walkplayDevice(answerWrites: boolean) {
		const sent: number[][] = [];
		const registers = new Map<number, number[]>();
		const listeners = new Set<(id: number, d: Uint8Array) => void>();
		const t: HidTransport = {
			kind: 'hid',
			vendorId: 0x3302,
			productId: 0x2010,
			productName: 'Walkplay',
			collections: [],
			sendReport: async (_id, d) => {
				sent.push([...d]);
				if (d[4] === 0x57) registers.set(d[0]!, [...d]);
				if (d[4] === 0x52 || answerWrites) {
					const answer = [...(d[4] === 0x52 ? (registers.get(d[0]!) ?? d) : d)];
					answer[4] = d[4]!;
					answer[6] = d[4] === 0x52 ? answer[6]! : 0; // no success flag in a write's answer
					for (const l of listeners) l(0x4b, Uint8Array.from(answer));
				}
			},
			sendFeatureReport: async () => {},
			receiveFeatureReport: async () => new Uint8Array(64),
			onInputReport: (listener) => {
				listeners.add(listener);
				return () => listeners.delete(listener);
			},
			close: async () => {}
		};
		return { t, sent, registers };
	}

	const filters: Filter[] = [
		pk(100, -3),
		{ type: 'LSC', freq: 200, gain: 2, q: 0.7 },
		{ type: 'HSC', freq: 8000, gain: -1, q: 0.7 },
		{ type: 'HPQ', freq: 30, gain: 0, q: 0.7 }
	];

	test('typeFlag is OR-ed into the type byte and cleared again on the way back', async () => {
		const { t, sent } = walkplayDevice(false);
		const device = openDevice(t, walkplay(), { sleep: noSleep, profile: { bandCount: 4 } });
		await device.push({ filters });
		const qRegisters = [0x36, 0x38, 0x3a, 0x3c];
		const types = sent.filter((d) => qRegisters.includes(d[0]!)).map((d) => d[8]);
		expect(types).toEqual([8 + 0, 8 + 3, 8 + 4, 8 + 2]);
		expect((await device.pull()).filters).toEqual(filters);
		const frames = ktmicroCodec.encode({ filters }, options);
		expect(ktmicroCodec.decode(frames, options).filters).toEqual(filters);
	});

	test('an answer whose type byte has the flag set reads as the type under it', async () => {
		const { t, registers } = walkplayDevice(false);
		// Band 0 of a SchemeNo19 device holding a high shelf: gain 1.5 dB, 3000 Hz, Q 0.8, type 4|8.
		registers.set(0x35, [0x35, 0, 0, 0, 0x57, 0, 15, 0, 0xb8, 0x0b]);
		registers.set(0x36, [0x36, 0, 0, 0, 0x57, 0, 0x20, 0x03, 12, 0]);
		const device = openDevice(t, walkplay(), { sleep: noSleep, profile: { bandCount: 1 } });
		expect((await device.pull()).filters).toEqual([{ type: 'HSC', freq: 3000, gain: 1.5, q: 0.8 }]);
	});

	test('without typeFlag a type byte is the bare code and the other bits are not hidden', () => {
		const frames = ktmicroCodec.encode({ filters: [{ type: 'HSC', freq: 1, gain: 0, q: 1 }] }, {});
		expect(frames[1]!.data[8]).toBe(4);
		const flagged = Uint8Array.from([0x27, 0, 0, 0, 0x57, 0, 0xe8, 3, 12, 0]);
		const decoded = ktmicroCodec.decode(
			[
				{ reportId: 0x4b, data: frames[0]!.data },
				{ reportId: 0x4b, data: flagged }
			],
			{ bandRegisters: [{ freq: 0x26, q: 0x27 }] }
		);
		expect(decoded.filters[0]!.type).toBe('x-wire-12');
	});

	test('enableLast writes the 1 after the bands, just before the commit', async () => {
		const { t, sent } = walkplayDevice(false);
		const device = openDevice(t, walkplay(), { sleep: noSleep });
		await device.push({ filters: [pk(100, -3), pk(1000, 2)] });
		expect(sent.map((d) => d[0])).toEqual([0x35, 0x36, 0x37, 0x38, 0x34, 0]);
		expect(sent[4]).toEqual([0x34, 0, 0, 0, 0x57, 0, 1, 0, 0, 0]);
		expect(sent.at(-1)![4]).toBe(0x53);
	});

	test('by default the switch is written before the bands', async () => {
		const { t, sent } = walkplayDevice(false);
		const device = openDevice(t, walkplay({ ...options, enableLast: undefined }), {
			sleep: noSleep
		});
		await device.push({ filters: [pk(100, -3)] });
		expect(sent.map((d) => d[0])).toEqual([0x34, 0x35, 0x36, 0]);
	});

	test('writeWait goes on when no answer comes', async () => {
		const { t, sent } = walkplayDevice(false);
		const device = openDevice(t, walkplay({ ...options, writeWait: 5 }), { sleep: noSleep });
		await device.push({ filters: [pk(100, -3)] });
		expect(sent.map((d) => d[0])).toEqual([0x35, 0x36, 0x34, 0]);
	});

	test('writeWait goes on when an answer comes, whatever it holds', async () => {
		const { t, sent } = walkplayDevice(true);
		const device = openDevice(t, walkplay({ ...options, writeWait: 5000 }), { sleep: noSleep });
		await device.push({ filters: [pk(100, -3)] });
		expect(sent.map((d) => d[0])).toEqual([0x35, 0x36, 0x34, 0]);
	});

	test('writeWait lets only a missing answer go', async () => {
		const { t } = walkplayDevice(false);
		t.sendReport = async () => {
			throw new BridgeError('transport', 'the device went away');
		};
		const device = openDevice(t, walkplay({ ...options, writeWait: 5 }), { sleep: noSleep });
		await expect(device.push({ filters: [pk(100, -3)] })).rejects.toMatchObject({
			code: 'transport'
		});
	});

	test('writeAck keeps priority over writeWait', async () => {
		const { t } = walkplayDevice(true); // answers with flag 0
		const device = openDevice(t, walkplay({ ...options, writeAck: 3, writeWait: 5 }), {
			sleep: noSleep
		});
		await expect(device.push({ filters: [pk(100, -3)] })).rejects.toMatchObject({
			code: 'rejected'
		});
	});

	test('gainRegister moves the global gain controls', async () => {
		const { t, sent } = walkplayDevice(false);
		const device = openDevice(t, walkplay(), { sleep: noSleep });
		await device.writeControl('globalGainDb', -6.5);
		expect(sent.find((d) => d[4] === 0x57)).toEqual([0x57, 0, 0, 0, 0x57, 0, 65, 0, 0, 0]);
		expect(await device.readControls()).toMatchObject({ globalGainDb: -6.5 });
		const step = openDevice(t, walkplay({ gainRegister: 0x3b }), { sleep: noSleep });
		await step.writeControl('globalGain', 9);
		expect(sent.filter((d) => d[4] === 0x57).at(-1)).toEqual([0x3b, 0, 0, 0, 0x57, 0, 9, 0, 0, 0]);
	});

	test('commitCommand ends a push as the web app saves a scheme 30 device', async () => {
		const scheme30 = {
			baseRegister: 0x3d,
			enableRegister: 0x3c,
			typeFlag: 8,
			preampRegister: false,
			gainRegister: 0x79,
			commitCommand: 0x63
		};
		const { t, sent } = walkplayDevice(false);
		const device = openDevice(t, walkplay(scheme30), { sleep: noSleep });
		await device.push({ filters: [pk(100, -3), pk(1000, 2)] });
		expect(sent.map((d) => d[0])).toEqual([0x3c, 0x3d, 0x3e, 0x3f, 0x40, 0]);
		expect(sent[0]).toEqual([0x3c, 0, 0, 0, 0x57, 0, 1, 0, 0, 0]);
		expect(sent.at(-1)).toEqual([0, 0, 0, 0, 0x63, 0, 0, 0, 0, 0]);
		expect(sent.some((d) => d[4] === 0x53)).toBe(false);
		// The DAC offset is written on its own, with no commit after it.
		sent.length = 0;
		await device.writeControl('globalGainDb', -9);
		expect(sent.filter((d) => d[4] !== 0x52)).toEqual([[0x79, 0, 0, 0, 0x57, 0, 90, 0, 0, 0]]);
	});

	test('the options are read from a profile as bytes and numbers', () => {
		expect(
			protocolOf({
				protocol: {
					handler: 'ktmicro-usb-hid',
					options: {
						typeFlag: '0x08',
						gainRegister: '0x57',
						enableLast: true,
						writeWait: 1000,
						commitCommand: '0x63'
					}
				}
			})?.options
		).toEqual({
			typeFlag: 8,
			gainRegister: 0x57,
			enableLast: true,
			writeWait: 1000,
			commitCommand: 0x63
		});
	});
});

describe('JDS Labs', () => {
	const describeAnswer = {
		Configuration: {
			General: { 'Input Mode': { Current: 'USB' } },
			DSP: {
				Headphone: {
					Preamp: { Gain: { Current: -3 } },
					'Lowshelf 1': {
						Type: { Current: 'LOWSHELF' },
						Frequency: { Current: 80 },
						Gain: { Current: 2 },
						Q: { Current: 0.707 }
					},
					'Peaking 1': {
						Type: { Current: 'PEAKING' },
						Frequency: { Current: 1000 },
						Gain: { Current: -1.5 },
						Q: { Current: 2 }
					}
				}
			}
		}
	};
	const json = (o: unknown) => [...Buffer.from(JSON.stringify(o) + '\0')];

	test('pull reads the named filters in device order, answers split across reads', async () => {
		const t = new ScriptedStream(() => {
			const bytes = json(describeAnswer);
			return [bytes.slice(0, 20), bytes.slice(20)];
		});
		const result = await open(t, 'jds-labs-element-iv').pull();
		expect(result.preamp).toBe(-3);
		expect(result.filters).toHaveLength(12);
		expect(result.filters[0]).toEqual({ type: 'LSC', freq: 80, q: 0.707, gain: 2 });
		expect(result.filters[1]).toBeNull(); // missing on old firmware
		expect(result.filters[2]).toEqual({ type: 'PK', freq: 1000, q: 2, gain: -1.5 });
	});

	test('push writes band i to the i-th name and checks the status', async () => {
		let update: { Configuration: { DSP: { Headphone: Record<string, unknown> } } } | undefined;
		const t = new ScriptedStream((d) => {
			update = JSON.parse(Buffer.from(d.subarray(0, d.length - 1)).toString());
			return [json({ Status: true })];
		});
		const filters = JDS_BANDS.map((_, i) =>
			i < 2 ? { type: 'LSC' as const, freq: 80, q: 0.7, gain: 1 } : pk(1000 + i, 0)
		);
		await open(t, 'jds-labs-element-iv').push({ filters, preamp: -2 });
		const hp = update!.Configuration.DSP.Headphone;
		expect(hp['Lowshelf 1']).toEqual({ Gain: 1, Frequency: 80, Q: 0.7, Type: 'LOWSHELF' });
		expect(hp['Highshelf 2']).toEqual({ Gain: 0, Frequency: 1011, Q: 1, Type: 'PEAKING' });
		expect(hp.Preamp).toEqual({ Gain: -2, Mode: 'AUTO' });

		const refused = new ScriptedStream(() => [json({ Status: false })]);
		await expect(open(refused, 'jds-labs-element-iv').push({ filters })).rejects.toMatchObject({
			code: 'rejected'
		});
	});
});

describe('Nothing', () => {
	test('frames carry a CRC-16/MODBUS over header and payload', () => {
		const frame = nothingFrame(49183, [], 1);
		expect([...frame.subarray(0, 8)]).toEqual([0x55, 0x60, 0x01, 0x1f, 0xc0, 0, 0, 1]);
		expect(frame[8]! | (frame[9]! << 8)).toBe(crc16Modbus(frame, 0, 8));
	});

	test('pull reads the custom preset; another active preset has no bands', async () => {
		const bands = [pk(100, 2, 0.7), { type: 'LSC' as const, freq: 60, q: 0.5, gain: 4 }];
		const values = (mode: number) =>
			new ScriptedStream((d) => {
				const cmd = d[3]! | (d[4]! << 8);
				if (cmd === 49183) return [[...nothingFrame(16415, [mode], 1)]];
				const body = [0, 2, ...[0, 0, 0x40, 0xc0], ...encodeNothingBody(bands)];
				return [[...nothingFrame(16461, body, 2)]];
			});
		const result = await open(values(5), 'nothing-headphone-1').pull();
		expect(result.preamp).toBe(-3);
		expect(result.filters).toEqual([pk(100, 2, 0.7), bands[1]]);
		await expect(open(values(1), 'nothing-headphone-1').pull()).rejects.toMatchObject({
			code: 'unsupported'
		});
	});

	function encodeNothingBody(filters: Filter[]): number[] {
		const f32 = (v: number) => [...Buffer.from(new Float32Array([v]).buffer)];
		return filters.flatMap((f) => [
			f.type === 'LSC' ? 0 : f.type === 'HSC' ? 2 : 1,
			...f32(f.gain),
			...f32(f.freq),
			...f32(f.q)
		]);
	}

	test('decoding a write payload gives the bands back', () => {
		const frame = nothingFrame(
			61520,
			[0, 1, ...[0, 0, 0, 0], 1, 0, 0, 0x80, 0x3f, 0, 0, 0x7a, 0x44, 0, 0, 0x80, 0x3f],
			1
		);
		expect(decodeNothingBands(frame)).toEqual({ filters: [pk(1000, 1, 1)], preamp: 0 });
	});
});

describe('FiiO USB serial', () => {
	test('pull asks for the count, the preamp and each band', async () => {
		const bands = [pk(100, -2.5, 0.71), { type: 'HSC' as const, freq: 8000, q: 0.7, gain: 3 }];
		const t = new ScriptedStream((d) => {
			const cmd = d[4];
			if (cmd === 0x18) return [[...fiioSerialFrame(true, 0x18, [2])]];
			if (cmd === 0x17) return [[...fiioSerialFrame(true, 0x17, [0xff, 0xec])]];
			const i = d[6]!;
			// Split the answer to exercise reassembly.
			const answer = [...fiioSerialFrame(true, 0x15, [i, ...encodeFiioBand(bands[i]!)])];
			return [answer.slice(0, 5), answer.slice(5)];
		});
		const result = await open(t, 'fiio-audio-dsp').pull();
		expect(result).toEqual({ filters: bands, preamp: -2 });
	});

	test('stale answers are not taken for the answer to a request', async () => {
		const band = pk(100, -2.5, 0.71);
		const t = new ScriptedStream((d) => {
			const cmd = d[4]!;
			// A late acknowledgement of an earlier write arrives ahead of each answer.
			const stale = [...fiioSerialFrame(false, 0x19, [0])];
			if (cmd === 0x18) return [stale, [...fiioSerialFrame(true, 0x18, [1])]];
			if (cmd === 0x17) return [stale, [...fiioSerialFrame(true, 0x17, [0xff, 0xe7])]];
			return [stale, [...fiioSerialFrame(true, 0x15, [0, ...encodeFiioBand(band)])]];
		});
		// Left over from before the pull, with the same command as its first request.
		t.queue.push(Uint8Array.from(fiioSerialFrame(false, 0x18, [5])));
		const result = await open(t, 'fiio-audio-dsp').pull();
		expect(result).toEqual({ filters: [band], preamp: -2.5 });
	});

	test('push writes the preamp, each band and the save', async () => {
		const t = new ScriptedStream((d) => [[...fiioSerialFrame(false, d[4]!, [0])]]);
		await open(t, 'fiio-audio-dsp').push({
			filters: [pk(100, 1)],
			preamp: -1,
			slot: 160
		});
		expect(t.sent.map((d) => [...d])).toEqual([
			[0xaa, 0x0a, 0, 0, 0x17, 2, 0xff, 0xf6, 0, 0xee],
			[...fiioSerialFrame(false, 0x15, [0, ...encodeFiioBand(pk(100, 1))])],
			[0xaa, 0x0a, 0, 0, 0x19, 1, 160, 0, 0xee]
		]);
	});

	test('a push that isn’t to be saved leaves the save out', async () => {
		const t = new ScriptedStream((d) => [[...fiioSerialFrame(false, d[4]!, [0])]]);
		await open(t, 'fiio-audio-dsp').push({ filters: [pk(100, 1)], slot: 160, save: false });
		expect(t.sent.map((d) => d[4])).toEqual([0x15]);
	});
});

describe('FiiO F1 10 (EH11, EH13)', () => {
	const bands = Array.from({ length: 10 }, (_, i) => pk(100 * (i + 1), i - 5, 0.7 + i / 10));
	const answer = () => [
		...f110Frame(0x03, 0x0d, [1, 0, 9, ...bands.flatMap((f) => encodeFiioBand(f))])
	];

	test('pull decodes the 80-byte answer over BLE', async () => {
		const t = new ScriptedStream((d) => (d[4] === 0x03 ? [answer()] : []), 'ble');
		const result = await open(t, 'fiio-eh13').pull();
		expect(result.filters.map((f) => f && { ...f, q: Math.round(f.q * 100) / 100 })).toEqual(
			bands.map((f) => ({ ...f, q: Math.round(f.q * 100) / 100 }))
		);
		expect(answer()).toHaveLength(80);
	});

	test('decoding checks the command', () => {
		expect(() => decodeF110Bands(f110Frame(0x13, 0x0d, new Array(73).fill(0)))).toThrow(
			BridgeError
		);
	});
});

describe('Bluetooth codecs', () => {
	test('Rita writes 12 bands of 7 bytes', () => {
		const [frame] = ritaCodec.encode(
			{ filters: Array.from({ length: 12 }, () => pk(1000, -1.5, 0.7)) },
			{}
		);
		expect(frame).toHaveLength(90);
		expect([...frame!.subarray(0, 12)]).toEqual([
			0xff, 0xa1, 0x56, 0x2b, 0x0c, 0x01, 0xff, 0x6a, 0x03, 0xe8, 0x00, 0x46
		]);
		expect(frame!.at(-1)).toBe(0xaa);
	});

	test("Moondrop Edge shifts each band's gain into the next slot", () => {
		const bands = [pk(50, 1), pk(200, -2), pk(1000, 3, 2), pk(4000, -4), pk(10000, 5, 0.5)];
		const [frame] = edgeCodec.encode({ filters: bands }, {});
		expect(frame!.subarray(8)).toHaveLength(39);
		// Band 0's gain (+1 dB = 60) sits in band 1's slot.
		expect([...frame!.subarray(8 + 2 + 7, 8 + 2 + 9)]).toEqual([0x00, 0x3c]);
	});

	test('Edifier sends only tabled frequencies', () => {
		const filters = Array.from({ length: 4 }, () => pk(1000, 0, 1));
		const frames = edifierCodec.encode({ filters }, {});
		expect([...frames[0]!]).toEqual([
			0xaa, 0xec, 0x44, 0x00, 0x06, 0xa5, 0xa5, 0xa6, 0x4d, 0xa9, 0xa3, 0x69
		]);
		expect(() =>
			edifierCodec.encode({ filters: [pk(1001, 0, 1), ...filters.slice(1)] }, {})
		).toThrow(/no frequency code/);
	});

	test('Airoha writes 32-bit frequencies over SPP and the read layout over BLE', () => {
		const filters = Array.from({ length: 10 }, (_, i) => pk(1000 + i * 1000, i - 3, 1.5));
		const [spp] = airohaCodec.encode({ filters, slot: 2 }, {});
		expect(spp![3]! | (spp![4]! << 8)).toBe(spp!.length - 3);
		expect(airohaCodec.decode([spp!], {})).toEqual({ filters, slot: 2 });
		const [ble] = airohaCodec.encode({ filters }, { ble: true });
		expect(decodeAirohaRecords(ble!, 10)).toEqual(filters);
	});
});

describe('Fosi Audio DS3', () => {
	const ds3 = (t: FakeDs3) => open(t, 'fosi-audio-ds3', 32);

	test('reads the active preset, which stays when the EQ is off', async () => {
		const t = new FakeDs3();
		t.active = 3;
		const device = ds3(t);
		expect(device.capabilities).toMatchObject({ readsCurrentSlot: true, readsEnabled: true });
		expect(await device.currentSlot()).toBe(3);
		expect(await device.eqEnabled()).toBe(true);
		await device.setEnabled(false);
		expect(await device.eqEnabled()).toBe(false);
		expect(await device.currentSlot()).toBe(3);
		await device.setEnabled(true, 8);
		expect([await device.currentSlot(), await device.eqEnabled()]).toEqual([8, true]);
	});

	test('a push leaves the device on the preset it wrote, with the EQ on', async () => {
		const t = new FakeDs3();
		t.eqOn = false;
		const device = ds3(t);
		await device.push({ filters: [pk(100, 3)], slot: 9 });
		expect([await device.currentSlot(), await device.eqEnabled()]).toEqual([9, true]);
	});

	test('reads the firmware version once', async () => {
		const t = new FakeDs3();
		const device = ds3(t);
		expect(device.capabilities.readsFirmware).toBe(true);
		expect(await device.firmware()).toBe('1.5.8');
		t.firmware = [0x01, 0x04, 0x15];
		expect(await device.firmware()).toBe('1.5.8');
		expect(t.sent.filter((c) => c === 0xa6)).toHaveLength(1);
		expect(await ds3(t).firmware()).toBe('1.4.15');
	});

	test('reads the controls the device has now', async () => {
		const t = new FakeDs3();
		expect(await ds3(t).readControls()).toEqual({
			uacMode: 0,
			gainMode: 0,
			volume: 20,
			led: 1,
			filterMode: 0,
			upsample: 0,
			gameMode: null
		});
		t.values.uacMode = 1;
		t.values.gameMode = 2;
		const uac1 = await ds3(t).readControls();
		expect([uac1.filterMode, uac1.upsample, uac1.gameMode]).toEqual([null, null, 2]);
		const old = new FakeDs3();
		old.firmware = [0x01, 0x04, 0x08];
		expect((await ds3(old).readControls()).upsample).toBeNull();
	});

	test('writes a control and reads it back; refuses what the profile does not list', async () => {
		const t = new FakeDs3();
		const device = ds3(t);
		expect(await device.writeControl('volume', 30)).toEqual({ reconnect: false });
		expect(t.values.volume).toBe(30);
		await expect(device.writeControl('volume', 61)).rejects.toMatchObject({
			code: 'invalid-request'
		});
		await expect(device.writeControl('volume', 30.5)).rejects.toMatchObject({
			code: 'invalid-request'
		});
		await expect(device.writeControl('bass', 0)).rejects.toMatchObject({ code: 'invalid-request' });
		await expect(device.writeControl('gameMode', 1)).rejects.toMatchObject({ code: 'unsupported' });
		t.stuck = 'gainMode';
		await expect(device.writeControl('gainMode', 1)).rejects.toMatchObject({ code: 'rejected' });
		expect(await device.writeControl('led', 0)).toEqual({ reconnect: false });
		expect(t.values.led).toBe(0);
		expect(await device.writeControl('uacMode', 1)).toEqual({ reconnect: true });
		expect(t.values.uacMode).toBe(1);
	});

	test('takes the device dropping during a write that restarts it as the restart', async () => {
		const t = new FakeDs3();
		const device = ds3(t);
		await device.readControls();
		const lost = () => {
			throw new BridgeError('transport', 'WebHID: sendReport failed');
		};
		t.sendReport = t.sendFeatureReport = async (_id, data) => {
			if (data[1] === 0x9b || data[1] === 0x93) lost();
		};
		expect(await device.writeControl('uacMode', 1)).toEqual({ reconnect: true });
		await expect(device.writeControl('volume', 30)).rejects.toMatchObject({ code: 'transport' });
	});

	test('reads 8 bands of a built-in preset, all of a user preset, and the pre-gain', async () => {
		const t = new FakeDs3();
		const device = ds3(t);
		const builtIn = await device.pull({ slot: 2 });
		expect(builtIn.filters).toHaveLength(8);
		expect(builtIn.preamp).toBe(-3);
		const user = await device.pull({ slot: 7 });
		expect(user.filters).toHaveLength(32);
		expect(user.filters[0]).toEqual({ type: 'PK', freq: 1000, q: 1, gain: 0 });
	});

	test('writes the pre-gain and keeps the preset name', async () => {
		const t = new FakeDs3();
		const device = ds3(t);
		await device.push({ filters: [pk(100, 3), pk(1000, -2)], preamp: -6, slot: 7 });
		expect(t.presets.get(7)).toEqual({ gain: -6, name: 'MyCurve' });
		const back = await device.pull({ slot: 7, bands: 2 });
		expect(back).toEqual({ filters: [pk(100, 3), pk(1000, -2)], slot: 7, preamp: -6 });
	});

	test('a request that names no preset goes to the first after the built-in ones', async () => {
		const t = new FakeDs3();
		const device = ds3(t);
		await device.push({ filters: [pk(100, 3)] });
		expect(t.bands.has('7:0')).toBe(true);
		expect((await device.pull({ bands: 1 })).slot).toBe(7);
		t.counts = [9, 4];
		await device.push({ filters: [pk(200, 3)] });
		expect([t.bands.has('4:0'), await device.currentSlot()]).toEqual([true, 4]);
		expect(await device.pull({ bands: 1 })).toMatchObject({ slot: 4, filters: [pk(200, 3)] });
	});

	test('refuses a request that names no preset when the device tells no user preset', async () => {
		const t = new FakeDs3();
		const device = ds3(t);
		t.counts = null;
		await expect(device.push({ filters: [pk(100, 3)] })).rejects.toMatchObject({
			code: 'bad-response'
		});
		await expect(device.pull({ bands: 1 })).rejects.toMatchObject({ code: 'bad-response' });
		t.counts = [7, 7];
		await expect(device.push({ filters: [pk(100, 3)] })).rejects.toMatchObject({
			code: 'unsupported'
		});
		expect(t.bands.size).toBe(0);
		await device.push({ filters: [pk(100, 3)], slot: 7 });
		expect(t.bands.has('7:0')).toBe(true);
	});

	test('pull and push never touch the controls', async () => {
		const t = new FakeDs3();
		const device = ds3(t);
		await device.pull({ slot: 7 });
		await device.push({ filters: [pk(100, 3)], slot: 7 });
		const controlCommands = [0x93, 0xa0, 0xa2, 0xa4, 0x80, 0x9b, 0x96];
		expect(t.sent.filter((c) => controlCommands.includes(c))).toEqual([]);
	});
});

describe('Walkplay controls and firmware (NICEHCK PureAural)', () => {
	const pureAural = (t: FakeWalkplay) => open(t, 'nicehck-pureaural', 10);

	test('reads the firmware version from the ASCII answer', async () => {
		const t = new FakeWalkplay();
		const device = pureAural(t);
		expect(device.capabilities.readsFirmware).toBe(true);
		expect(await device.firmware()).toBe('1.0.3');
	});

	test('reads every control, the gains in dB', async () => {
		expect(await pureAural(new FakeWalkplay()).readControls()).toEqual({
			dacFilter: 2,
			workMode: 0,
			gainLevel: 1,
			volume: 60,
			micGain: 3,
			leftGain: 0,
			rightGain: -4
		});
	});

	test('sends a band the device lost again, with the commit', async () => {
		const t = new FakeWalkplay();
		t.asleep = true;
		await pureAural(t).push({ filters: [pk(200, 1, 1), pk(300, 2, 1)], preamp: -3 });
		expect(t.bands.get(0)).toEqual([200, 1, 1, 2, 101]);
		expect(t.bands.get(1)).toEqual([300, 1, 2, 2, 101]);
		// Band 0 is sent again; band 1 isn't.
		expect(t.sent.filter(([op, cmd]) => op === 0x01 && cmd === 0x09)).toHaveLength(3);
	});

	test('a band the device never takes is an error', async () => {
		const t = new FakeWalkplay();
		t.stuck = 'band';
		await expect(pureAural(t).push({ filters: [pk(200, 1, 1)] })).rejects.toMatchObject({
			code: 'rejected'
		});
	});

	test('a device that answers no band read is written to as before, after 600 ms', async () => {
		vi.useFakeTimers();
		try {
			const t = new FakeWalkplay();
			const send = t.sendReport.bind(t);
			t.sendReport = async (id, d) => {
				if (d[0] !== 0x80 || d[1] !== 0x09) return send(id, d);
			};
			let done = false;
			const pushed = pureAural(t)
				.push({ filters: [pk(200, 1, 1), pk(300, 2, 1)], preamp: -3 })
				.then(() => void (done = true));
			await vi.advanceTimersByTimeAsync(599);
			expect(done).toBe(false);
			await vi.advanceTimersByTimeAsync(1);
			await pushed;
			// Neither band is sent again, and the second isn't waited for.
			expect(t.sent.filter(([op, cmd]) => op === 0x01 && cmd === 0x09)).toHaveLength(2);
			expect(t.bands.get(1)).toEqual([300, 1, 2, 2, 101]);
		} finally {
			vi.useRealTimers();
		}
	});

	test('has no EQ switch, which Walkplay devices lack', async () => {
		expect(pureAural(new FakeWalkplay()).capabilities.canEnable).toBe(false);
		const micro = open(new FakeWalkplay(), 'crinear-protocol-micro', 8);
		expect(micro.capabilities.canEnable).toBe(false);
		await expect(micro.setEnabled(false)).rejects.toMatchObject({ code: 'unsupported' });
	});

	test('reads past what earlier reports leave in the answer buffer', async () => {
		const t = new FakeWalkplay();
		const device = pureAural(t);
		await device.push({ filters: [pk(200, 1, 1)], preamp: -3 });
		await device.writeControl('micGain', -4.5);
		expect(await device.firmware()).toBe('1.0.3');
		const { leftGain, rightGain } = await device.readControls();
		expect([leftGain, rightGain]).toEqual([0, -4]);
	});

	test('writes a control and reads it back; refuses what the profile does not list', async () => {
		const t = new FakeWalkplay();
		const device = pureAural(t);
		expect(await device.writeControl('micGain', -4.5)).toEqual({ reconnect: false });
		expect(t.values.micGain).toBe(-4.5);
		// The app follows a mic gain write with 0x04.
		expect(t.sent.slice(-3)).toEqual([
			[0x01, 0x02],
			[0x01, 0x04],
			[0x80, 0x02]
		]);
		await device.writeControl('leftGain', -10);
		expect([t.values.leftGain, t.values.rightGain]).toEqual([-10, -4]);
		await expect(device.writeControl('dacFilter', 0)).rejects.toMatchObject({
			code: 'invalid-request'
		});
		await expect(device.writeControl('rightGain', 1)).rejects.toMatchObject({
			code: 'invalid-request'
		});
		t.stuck = 'volume';
		await expect(device.writeControl('volume', 10)).rejects.toMatchObject({ code: 'rejected' });
	});

	test("sends nothing after a mic gain write by default, as Walkplay's app", async () => {
		const t = new FakeWalkplay();
		const device = open(t, 'crinear-protocol-micro', 8);
		expect(await device.writeControl('micGain', -4.5)).toEqual({ reconnect: false });
		expect(t.values.micGain).toBe(-4.5);
		expect(t.sent.slice(-2)).toEqual([
			[0x01, 0x02],
			[0x80, 0x02]
		]);
		expect(encodeWalkplayControl('micGain', -4.5)).toEqual([0x01, 0x02, 2, 0x80, 0xfb]);
	});

	test('reads again while the device is busy after a write', async () => {
		const t = new FakeWalkplay();
		t.busyAfter = { 0x1d: 2, 0x04: 1 };
		const device = pureAural(t);
		expect(await device.writeControl('workMode', 1)).toEqual({ reconnect: false });
		expect(await device.writeControl('micGain', 1.5)).toEqual({ reconnect: false });
		// Each dropped read was sent again.
		expect(t.sent.filter(([op, cmd]) => op === 0x80 && cmd === 0x1d)).toHaveLength(3);
		expect(t.sent.filter(([op, cmd]) => op === 0x80 && cmd === 0x02)).toHaveLength(2);
	});

	test('reads back once more before calling a write rejected', async () => {
		const t = new FakeWalkplay();
		t.lagging = true;
		const device = pureAural(t);
		expect(await device.writeControl('volume', 50)).toEqual({ reconnect: false });
		expect(t.sent.filter(([op, cmd]) => op === 0x80 && cmd === 0x85)).toHaveLength(2);
	});

	test('a pull gives the coefficients as stored, whatever the fields say', async () => {
		const t = new FakeWalkplay();
		const device = open(t, 'crinear-protocol-micro', 8);
		// What Walkplay's app writes for a low shelf of 200 Hz and +6 dB, at any Q.
		const shelf = Buffer.from('462e3b40257c1f81ee43a93ed87ee17ec9881cc1', 'hex');
		for (const [i, q] of [0.5, 8].entries()) {
			t.bands.set(i, [200, q, 6, 1, 0]);
			t.coefficients.set(i, shelf);
		}
		const { filters, coefficients } = await device.pull({ bands: 3 });
		expect(filters.map((f) => f?.q)).toEqual([0.5, 8, undefined]);
		expect(coefficients!.sampleRate).toBe(96000);
		const [first, second, unset] = coefficients!.bands;
		const stored = [1.003612107, -1.982453312, 0.979081137, -1.982513152, 0.982633404];
		first!.forEach((c, i) => expect(c).toBeCloseTo(stored[i]!, 8));
		expect(second).toEqual(first);
		expect(unset).toEqual([0, 0, 0, 0, 0]);
	});

	test('pull and push never touch the controls', async () => {
		const t = new FakeWalkplay();
		const device = pureAural(t);
		const { coefficients: _, ...pulled } = await device.pull({ bands: 2 });
		expect(pulled).toEqual({ filters: [pk(100, 3.5, 0.75), pk(3000, -1.25, 2)], preamp: -2 });
		await device.push({ filters: [pk(200, 1, 1)], preamp: -3 });
		expect(t.bands.get(0)).toEqual([200, 1, 1, 2, 101]);
		expect(t.preamp).toBe(-3);
		const controlCommands = [0x11, 0x19, 0x1d, 0x85, 0x02, 0x16];
		expect(t.sent.filter(([, c]) => controlCommands.includes(c))).toEqual([]);
	});
});

describe("Walkplay writes as the vendors' apps send them", () => {
	const hex = (d: ArrayLike<number>) => Buffer.from(Array.from(d)).toString('hex');
	/** The frames of a one-band push, the band's as "band <pre-gain> <slot>". */
	const written = (options: Parameters<typeof walkplayHidCodec.encode>[1], preamp?: number) =>
		walkplayHidCodec
			.encode({ filters: [pk(100, 1)], ...(preamp === undefined ? {} : { preamp }) }, options)
			.map(({ data: d }) => (d[1] === 0x09 ? `band ${hex(d.subarray(34, 35))} ${d[35]}` : hex(d)));
	const optionsOf = (id: string) =>
		(protocol(id).options ?? {}) as Parameters<typeof walkplayHidCodec.encode>[1];

	test("a Protocol Micro gets Walkplay's: pre-gain, bands with it, apply, save", () => {
		const micro = optionsOf('crinear-protocol-micro');
		expect(written(micro, -2)).toEqual(['01030200fe', 'band fe 0', '010a040000ffff', '010100']);
		expect(written(micro)).toEqual(['band 00 0', '010a040000ffff', '010100']);
	});

	test("a PureAural gets NICEHCK's: bands, apply, save, pre-gain, [1,0x04]", () => {
		// test/recordings/2026-10-28-nicehck-pureaural.json, but for the preset.
		expect(written(optionsOf('nicehck-pureaural'), -2)).toEqual([
			'band fe 101',
			'010a040000ffff',
			'010100',
			'01030200fe',
			'0104'
		]);
	});

	test("a Space II gets Tanchjim's: bands without the pre-gain, pre-gain, apply, save", () => {
		expect(written(optionsOf('tanchjim-space-ii'), -2)).toEqual([
			'band 00 101',
			'01030200fe',
			'010a040000ffff',
			'010100'
		]);
	});

	test('plays an EQ without saving it', async () => {
		const t = new FakeWalkplay();
		await open(t, 'crinear-protocol-micro', 8).push({ filters: [pk(200, 1)], save: false });
		expect(t.bands.get(0)!.slice(0, 3)).toEqual([200, 1, 1]);
		expect(t.sent).toContainEqual([0x01, 0x0a]);
		expect(t.sent).not.toContainEqual([0x01, 0x01]);
	});

	test('puts back the coefficients of a pull byte for byte, whatever the fields say', async () => {
		const t = new FakeWalkplay();
		// A low shelf's fields over the coefficients of another, as Walkplay's app writes them.
		const stored = Uint8Array.from({ length: 20 }, (_, i) => (i % 4 === 3 ? 0x3f : 17 * i));
		t.bands.set(0, [200, 4, 6, 1, 0]);
		t.coefficients.set(0, stored);
		const device = open(t, 'crinear-protocol-micro', 2);
		const held = await device.pull();
		await device.push({ filters: [pk(1000, -3), pk(2000, 3)], preamp: -6 });
		expect(t.coefficients.get(0)).not.toEqual(stored);
		const { filters, preamp, coefficients } = held;
		await device.push({
			filters: filters.map((f) => f!),
			preamp: preamp!,
			coefficients: coefficients!
		});
		expect(t.coefficients.get(0)).toEqual(stored);
		expect(await device.pull()).toEqual(held);
	});

	test('refuses coefficients for another rate or band count', async () => {
		const t = new FakeWalkplay();
		const device = open(t, 'crinear-protocol-micro', 8);
		const flat: Biquad = [1, 0, 0, 0, 0];
		for (const coefficients of [
			{ sampleRate: 48000, bands: [flat] },
			{ sampleRate: 96000, bands: [flat, flat] }
		]) {
			await expect(device.push({ filters: [pk(200, 1)], coefficients })).rejects.toMatchObject({
				code: 'invalid-request'
			});
		}
		expect(t.sent.filter(([op]) => op === 0x01)).toEqual([]);
	});

	test('waits a second before the save, as the app does, and not between the bands', async () => {
		const sleeps: number[] = [];
		const ctx = hidContext(new FakeWalkplay(), {}, sleeps);
		await walkplayHid.push(ctx, { filters: [pk(200, 1), pk(300, 2)] });
		expect(sleeps).toEqual([1000, 50]);
	});

	test('a push without a pre-gain puts the one the device has in the bands', async () => {
		const t = new FakeWalkplay();
		const bands: number[] = [];
		const send = t.sendReport.bind(t);
		t.sendReport = async (id, d) => {
			if (d[0] === 0x01 && d[1] === 0x09) bands.push((d[34]! << 24) >> 24);
			return send(id, d);
		};
		await open(t, 'crinear-protocol-micro', 8).push({ filters: [pk(200, 1)] });
		expect(bands).toEqual([-2]);
		expect(t.preamp).toBe(-2);
	});

	test("never sends devicePEQ's [1,5,…] or [1,0x17,…], Walkplay's factory reset", async () => {
		const t = new FakeWalkplay();
		await open(t, 'tanchjim-space-ii').push({ filters: [pk(200, 1)], preamp: -3 });
		expect(t.sent.filter(([op, c]) => op === 0x01 && (c === 0x05 || c === 0x17))).toEqual([]);
		expect(t.bands.get(0)).toEqual([200, 1, 1, 2, 101]);
		expect(t.preamp).toBe(-3);
	});

	test("follows a Space II volume write with [1,0x04], as Tanchjim's app does", async () => {
		const t = new FakeWalkplay();
		const device = open(t, 'tanchjim-space-ii');
		expect(await device.writeControl('volume', 40)).toEqual({ reconnect: false });
		expect(t.values.volume).toBe(40);
		expect(t.sent.slice(-3)).toEqual([
			[0x01, 0x85],
			[0x01, 0x04],
			[0x80, 0x85]
		]);
		await expect(device.writeControl('volume', 61)).rejects.toMatchObject({
			code: 'invalid-request'
		});
	});

	test('reads and writes DRE, which the device holds as 0 on', async () => {
		const t = new FakeWalkplay();
		const device = open(t, 'tanchjim-space-ii');
		expect((await device.readControls()).dre).toBe(1);
		await device.writeControl('dre', 0);
		expect(t.values.dre).toBe(1);
		expect(encodeWalkplayControl('dre', 1)).toEqual([0x01, 0x32, 1, 0]);
	});
});

/** A HID device simulated by a function from each report sent to the reports it answers with. */
function scriptedHid(
	answer: (data: number[]) => number[][] = () => [],
	/** The payload size the descriptor declares for output report `reportId`, if any. */
	declared?: { reportId: number; size: number }
) {
	const sent: number[][] = [];
	const listeners = new Set<(id: number, d: Uint8Array) => void>();
	const t: HidTransport = {
		kind: 'hid',
		vendorId: 0x35d8,
		productId: 0x011c,
		productName: 'MOONDROP Marigold',
		// The report sits in a nested collection, as WebHID reports a vendor collection's.
		collections: declared
			? [
					{
						usagePage: 0x0c,
						usage: 1,
						inputReports: [],
						outputReports: [],
						featureReports: [],
						children: [
							{
								usagePage: 0xff00,
								usage: 1,
								inputReports: [],
								outputReports: [{ reportId: declared.reportId, size: declared.size }],
								featureReports: [],
								children: []
							}
						]
					}
				]
			: [],
		sendReport: async (_id, d) => {
			sent.push([...d]);
			for (const a of answer([...d])) for (const l of listeners) l(0x4b, Uint8Array.from(a));
		},
		sendFeatureReport: async () => {},
		receiveFeatureReport: async () => new Uint8Array(64),
		onInputReport: (listener) => {
			listeners.add(listener);
			return () => listeners.delete(listener);
		},
		close: async () => {}
	};
	return { t, sent };
}

/** `bytes` zero-padded to `length`. */
const zeroPadded = (bytes: number[], length = 63) => [
	...bytes,
	...new Array<number>(length - bytes.length).fill(0)
];

const hidContext = <O>(
	t: HidTransport,
	options: O,
	sleeps: number[] = []
): HandlerContext<HidTransport, O> => ({
	transport: t,
	options,
	sleep: async (ms) => void sleeps.push(ms),
	log: () => {}
});

describe("Moondrop USB HID as Moondrop's web app drives it", () => {
	const s16 = (db: number) => {
		const v = Math.round(db * 256) & 0xffff;
		return [v & 0xff, v >> 8];
	};
	const hz = (freq: number) => [freq & 0xff, freq >> 8];
	/** An answer of 63 bytes: the header, and bytes from the given offsets. */
	const answer = (header: number[], at: Record<number, number[]> = {}) => {
		const d = new Array<number>(63).fill(0);
		header.forEach((b, i) => (d[i] = b));
		for (const [i, bytes] of Object.entries(at)) bytes.forEach((b, k) => (d[Number(i) + k] = b));
		return d;
	};
	/** The command byte of every frame. */
	const cmds = (sent: number[][]) => sent.map((d) => d[1]);
	const run = async (
		options: MoondropUsbHidOptions,
		request: Parameters<typeof moondropUsbHid.push>[1]
	) => {
		const { t, sent } = scriptedHid();
		const sleeps: number[] = [];
		await moondropUsbHid.push(hidContext(t, options, sleeps), request);
		return { sent, sleeps };
	};
	const lpq: Filter = { type: 'LPQ', freq: 8000, gain: 0, q: 0.7 };
	const two = { filters: [pk(100, -3, 0.7), lpq] };

	test('says which slot a push selects', () => {
		const writesTo = (options: MoondropUsbHidOptions) =>
			moondropUsbHid.capabilities(scriptedHid().t, options, undefined).writesTo;
		expect(writesTo({})).toBe(7);
		expect(writesTo({ customSlot: 4 })).toBe(4);
		expect(writesTo({ selectSlot: false })).toBeUndefined();
	});

	test('a push selects the slot, writes the bands, applies once, sets the pre-gain and saves', async () => {
		const { sent, sleeps } = await run({}, { ...two, preamp: -2 });
		expect(cmds(sent)).toEqual([0x0f, 9, 9, 0x0a, 0x23, 1]);
		expect(sent.every((d) => d.length === 63 && d[0] === 1)).toBe(true);
		expect(sent[0]!.slice(0, 4)).toEqual([1, 0x0f, 1, 7]);
		expect(sent[3]!.slice(0, 7)).toEqual([1, 0x0a, 4, 0, 0, 0xff, 0xff]);
		expect(sent[4]!.slice(0, 5)).toEqual([1, 0x23, 2, ...s16(-2)]);
		expect(sent[5]!.slice(0, 3)).toEqual([1, 1, 0]);
		expect(sleeps).toEqual([150, 25, 25, 50, 50, 200]);
		// The band: length 0x21, band index, freq, q, gain, type, 0, slot.
		expect(sent[1]!.slice(0, 7)).toEqual([1, 9, 0x21, 0, 0, 0, 0]);
		expect(sent[1]!.slice(27, 36)).toEqual([100, 0, ...s16(0.7), ...s16(-3), 2, 0, 7]);
		expect(sent[2]![4]).toBe(1);
		expect(sent[2]![33]).toBe(4);
	});

	test('a push without a pre-gain writes none', async () => {
		const { sent } = await run({}, two);
		expect(cmds(sent)).toEqual([0x0f, 9, 9, 0x0a, 1]);
	});

	test('every band frame reads back through the codec, whichever its layout', () => {
		const filters: Filter[] = [
			pk(100, -3, 0.7),
			{ type: 'LSC', freq: 200, gain: 4.5, q: 0.5 },
			{ type: 'HSC', freq: 9000, gain: -2, q: 0.8 },
			{ type: 'LPQ', freq: 12000, gain: 0, q: 1 },
			{ type: 'HPQ', freq: 30, gain: 0, q: 0.7 }
		];
		const sizes = { biquad: 36, compact: 14, wide: 34 } as const;
		for (const bandFrame of ['biquad', 'compact', 'wide'] as const) {
			const o: MoondropUsbHidOptions = { bandFrame };
			const frames = moondropUsbHidCodec.encode({ filters, preamp: -1.5 }, o);
			const bands = frames.filter((f) => f.data[1] === 9);
			expect(bands).toHaveLength(5);
			for (const f of bands) {
				expect(f.data).toHaveLength(63);
				expect(f.data[2]).toBe(sizes[bandFrame] - 3);
				expect([...f.data.slice(sizes[bandFrame])].every((b) => b === 0)).toBe(true);
			}
			const state = moondropUsbHidCodec.decode(frames, o);
			expect(state.filters.map((f) => f?.type)).toEqual(filters.map((f) => f.type));
			expect(state.filters).toEqual(filters.map((f) => ({ ...f, q: Math.round(f.q * 256) / 256 })));
			expect(state.preamp).toBe(-1.5);
		}
		const one = { filters: [pk(1000, 2, 1)] };
		const compact = moondropUsbHidCodec.encode(one, { bandFrame: 'compact' })[1]!.data;
		expect([...compact.slice(0, 14)]).toEqual([
			1,
			9,
			0x0b,
			0,
			0,
			0,
			0,
			0xe8,
			3,
			...s16(1),
			...s16(2),
			2
		]);
		const wide = moondropUsbHidCodec.encode(one, { bandFrame: 'wide' })[1]!.data;
		expect([...wide.slice(0, 7)]).toEqual([1, 9, 0x1f, 0, 0, 0, 0]);
		expect([...wide.slice(7, 27)].every((b) => b === 0)).toBe(true);
		expect([...wide.slice(27, 34)]).toEqual([0xe8, 3, ...s16(1), ...s16(2), 2]);
	});

	test('the commit is an apply, the commit command, or nothing with its wait kept', async () => {
		const apply = await run({ commit: 'apply' }, two);
		expect(apply.sent.filter((d) => d[1] === 0x0a)).toHaveLength(1);
		const commit = await run({ commit: 'commit' }, two);
		expect(cmds(commit.sent)).toEqual([0x0f, 9, 9, 0x60, 1]);
		expect(commit.sent[3]!.slice(0, 3)).toEqual([1, 0x60, 0]);
		const none = await run({ commit: 'none' }, two);
		expect(cmds(none.sent)).toEqual([0x0f, 9, 9, 1]);
		expect(none.sleeps).toEqual([150, 25, 25, 50, 200]);
	});

	test('selectSlot false skips the selection, and the custom slot is named twice', async () => {
		const off = await run({ selectSlot: false }, two);
		expect(cmds(off.sent)).toEqual([9, 9, 0x0a, 1]);
		expect(off.sleeps).toEqual([25, 25, 50, 200]);
		const slot = await run({ customSlot: 3 }, two);
		expect(slot.sent[0]!.slice(0, 4)).toEqual([1, 0x0f, 1, 3]);
		expect(slot.sent[1]![35]).toBe(3);
	});

	test('duckPreamp sets -128 dB while the bands are written, and only with a preamp', async () => {
		const ducked = await run({ duckPreamp: true }, { ...two, preamp: -4 });
		expect(cmds(ducked.sent)).toEqual([0x0f, 0x23, 9, 9, 0x0a, 0x23, 1]);
		expect(ducked.sent[1]!.slice(0, 5)).toEqual([1, 0x23, 2, 0x00, 0x80]);
		expect(ducked.sent[5]!.slice(0, 5)).toEqual([1, 0x23, 2, ...s16(-4)]);
		expect(ducked.sleeps).toEqual([150, 50, 25, 25, 50, 50, 200]);
		const frames = moondropUsbHidCodec.encode({ ...two, preamp: -4 }, { duckPreamp: true });
		expect(moondropUsbHidCodec.decode(frames, { duckPreamp: true }).preamp).toBe(-4);
		const plain = await run({ duckPreamp: true }, two);
		expect(plain.sent.some((d) => d[1] === 0x23)).toBe(false);
	});

	test('saveOffsets ends the push with [1,4,0]', async () => {
		const { sent, sleeps } = await run({ saveOffsets: true }, two);
		expect(sent.at(-1)!.slice(0, 3)).toEqual([1, 4, 0]);
		expect(sent.at(-1)).toHaveLength(63);
		expect(sleeps.slice(-2)).toEqual([200, 200]);
	});

	test('a value the wire cannot carry fails before anything is sent', async () => {
		const { t, sent } = scriptedHid();
		await expect(
			moondropUsbHid.push(hidContext(t, {}), { filters: [pk(100, 3, 1), pk(30000, 0)] })
		).rejects.toMatchObject({ code: 'unrepresentable' });
		expect(sent).toEqual([]);
	});

	test('the link is asked about before each part, and an unlinked headset is refused', async () => {
		const link = (linked: number) =>
			scriptedHid((d) => (d[0] === 0x80 && d[1] === 0x31 ? [answer([0x80, 0x31, 0, linked])] : []));
		const unlinked = link(0);
		const sleeps: number[] = [];
		await expect(
			moondropUsbHid.push(hidContext(unlinked.t, { linkCheck: true }, sleeps), two)
		).rejects.toMatchObject({ code: 'rejected', message: /not linked/ });
		expect(unlinked.sent).toEqual([zeroPadded([0x80, 0x31, 0])]);
		expect(sleeps).toEqual([50]);
		const options = { linkCheck: true };
		await expect(
			moondropUsbHid.pull(hidContext(unlinked.t, options), { bands: 1 })
		).rejects.toMatchObject({
			code: 'rejected'
		});
		const gain = moondropUsbHid.controls!.globalGain!;
		await expect(gain.read(hidContext(unlinked.t, options))).rejects.toMatchObject({
			code: 'rejected'
		});
		await expect(gain.write(hidContext(unlinked.t, options), -3)).rejects.toMatchObject({
			code: 'rejected'
		});
		expect(unlinked.sent.every((d) => d[0] === 0x80 && d[1] === 0x31)).toBe(true);

		const linked = link(1);
		await moondropUsbHid.push(hidContext(linked.t, options), two);
		expect(cmds(linked.sent)).toEqual([0x31, 0x0f, 0x31, 9, 9, 0x31, 0x0a, 0x31, 1]);
		const plain = link(0);
		await moondropUsbHid.push(hidContext(plain.t, {}), two);
		expect(plain.sent.some((d) => d[1] === 0x31)).toBe(false);
	});

	/** A headset holding bands, a pre-gain, a global gain and a firmware. */
	const headset = (layout: 'full' | 'compact' = 'full') => {
		const bands: Record<number, number[]> = {
			0: [...hz(100), ...s16(0.75), ...s16(-3), 2],
			1: [...hz(8000), ...s16(1), ...s16(0), 4],
			2: [...hz(500), ...s16(1), ...s16(2), 0],
			3: [...hz(5), ...s16(1), ...s16(2), 2],
			4: [...hz(2000), ...s16(1), ...s16(1.5), 5]
		};
		return scriptedHid((d) => {
			if (d[0] !== 0x80) return [];
			if (d[1] === 9) {
				const at = layout === 'compact' ? 7 : 27;
				return [answer([0x80, 9, 2, 0, d[4]!], { [at]: bands[d[4]!] ?? [0, 0, 0, 0, 0, 0, 0] })];
			}
			if (d[1] === 0x23) return [answer([0x80, 0x23, 2, ...s16(-5)])];
			if (d[1] === 0x03) return [answer([0x80, 0x03, 2, ...s16(-9.5)])];
			if (d[1] === 0x0f) return [answer([0x80, 0x0f, 1, 7])];
			if (d[1] === 0x0c) return [answer([0x80, 0x0c, 3, 0x30, 0x2e, 0, 0x31, 0, 0])];
			return [];
		});
	};

	test('a pull reads each band, then the pre-gain from 0x23 and not the global gain', async () => {
		for (const layout of ['full', 'compact'] as const) {
			const { t, sent } = headset(layout);
			const sleeps: number[] = [];
			const options: MoondropUsbHidOptions = layout === 'compact' ? { bandFrame: 'compact' } : {};
			const result = await moondropUsbHid.pull(hidContext(t, options, sleeps), { bands: 5 });
			expect(sent).toEqual([
				zeroPadded([0x80, 9, 2, 0, 0]),
				zeroPadded([0x80, 9, 2, 0, 1]),
				zeroPadded([0x80, 9, 2, 0, 2]),
				zeroPadded([0x80, 9, 2, 0, 3]),
				zeroPadded([0x80, 9, 2, 0, 4]),
				zeroPadded([0x80, 0x23, 0])
			]);
			expect(sleeps).toEqual([50, 50, 50, 50, 50]);
			expect(result.preamp).toBe(-5);
			expect(result.filters).toEqual([
				pk(100, -3, 0.75),
				{ type: 'LPQ', freq: 8000, gain: 0, q: 1 },
				null, // type 0: off
				null, // 5 Hz: unset
				{ type: 'HPQ', freq: 2000, gain: 1.5, q: 1 }
			]);
		}
	});

	test('a pull waits 2 s for an answer', async () => {
		vi.useFakeTimers();
		try {
			const { t } = scriptedHid();
			let outcome: unknown;
			void moondropUsbHid
				.pull(hidContext(t, {}), { bands: 1 })
				.catch((e: unknown) => void (outcome = e));
			await vi.advanceTimersByTimeAsync(1999);
			expect(outcome).toBeUndefined();
			await vi.advanceTimersByTimeAsync(1);
			expect(outcome).toMatchObject({ code: 'timeout' });
		} finally {
			vi.useRealTimers();
		}
	});

	test('reads the current slot and the firmware, which is null unless a dotted number', async () => {
		const { t } = headset();
		expect(await moondropUsbHid.currentSlot!(hidContext(t, {}))).toBe(7);
		expect(await moondropUsbHid.firmware!(hidContext(t, {}))).toBe('0.1');
		expect(decodeMoondropFirmware([0x80, 0x0c, 0, 0x31, 0x2e, 0x32, 0x2e, 0x33])).toBe('1.2.3');
		expect(decodeMoondropFirmware([0x80, 0x0c, 0, 0x76, 0x31])).toBeNull();
		expect(decodeMoondropFirmware([0x80, 0x0c, 0, 0, 0])).toBeNull();
		expect(decodeMoondropFirmware([0x80, 0x0c, 0, 0x31, 0x2e])).toBeNull();
	});

	test('the global gain is read in dB and written with the offset save', async () => {
		const { t, sent } = headset();
		const gain = moondropUsbHid.controls!.globalGain!;
		expect(await gain.read(hidContext(t, {}))).toBe(-9.5);
		expect(sent).toEqual([zeroPadded([0x80, 3, 0])]);
		sent.length = 0;
		const sleeps: number[] = [];
		await gain.write(hidContext(t, {}, sleeps), -6);
		expect(sent.map((d) => d.length)).toEqual([63, 63]);
		expect(sent[0]!.slice(0, 5)).toEqual([1, 3, 2, ...s16(-6)]);
		expect(sent[1]!.slice(0, 3)).toEqual([1, 4, 0]);
		expect(sleeps).toEqual([50, 200]);
		await expect(gain.write(hidContext(t, {}), -200)).rejects.toMatchObject({
			code: 'unrepresentable'
		});
	});

	describe('pads every frame to the descriptor report size', () => {
		/** Every request of a full session: a push, a pull, the reads, and control reads and writes. */
		const session = async (declared?: { reportId: number; size: number }) => {
			const h = scriptedHid((d) => {
				if (d[0] !== 0x80) return [];
				if (d[1] === 9) return [answer([0x80, 9, 2, 0, d[4]!])];
				if (d[1] === 0x31) return [answer([0x80, 0x31, 0, 1])];
				return [answer([0x80, d[1]!, 2, 0, 0, 0, 0, 0x31, 0x2e, 0x31])];
			}, declared);
			const options = { linkCheck: true, saveOffsets: true, duckPreamp: true };
			const ctx = hidContext(h.t, options);
			await moondropUsbHid.push(ctx, { ...two, preamp: -2 });
			await moondropUsbHid.pull(ctx, { bands: 2 });
			await moondropUsbHid.currentSlot!(ctx);
			await moondropUsbHid.firmware!(ctx);
			const { globalGain, led, promptToneVolume } = moondropUsbHid.controls!;
			await globalGain!.read(ctx);
			await globalGain!.write(ctx, -3);
			await led!.read(ctx);
			await led!.write(ctx, 1);
			await promptToneVolume!.write(ctx, 10);
			return h.sent;
		};

		test('writes and reads alike are the declared size', async () => {
			const sent = await session({ reportId: 0x4b, size: 64 });
			// 10 push frames and 4 link checks, 2 band reads, a pre-gain, slot and firmware read,
			// then the controls' link checks, reads and writes.
			expect(sent.length).toBeGreaterThan(30);
			expect(sent.every((d) => d.length === 64)).toBe(true);
			expect(sent.filter((d) => d[0] === 0x80).length).toBeGreaterThan(10);
			expect(sent.some((d) => d[0] === 0x01 && d[1] === 9 && d[2] === 0x21)).toBe(true);
		});

		test('without a declared size it is 63 bytes, also for another report id', async () => {
			for (const declared of [undefined, { reportId: 0x4c, size: 64 }]) {
				expect((await session(declared)).every((d) => d.length === 63)).toBe(true);
			}
		});

		test('padding only adds zeros, so the frames are the codec frames', async () => {
			const { t, sent } = scriptedHid(() => [], { reportId: 0x4b, size: 80 });
			await moondropUsbHid.push(hidContext(t, {}), { ...two, preamp: -2 });
			const frames = moondropUsbHidCodec.encode({ ...two, preamp: -2 }, {});
			expect(sent.map((d) => d.slice(0, 63))).toEqual(frames.map((f) => [...f.data]));
			expect(sent.every((d) => d.slice(63).every((b) => b === 0))).toBe(true);
		});

		test('a size smaller than a frame never truncates it', async () => {
			const { t, sent } = scriptedHid(() => [], { reportId: 0x4b, size: 20 });
			await moondropUsbHid.push(hidContext(t, {}), two);
			const bands = sent.filter((d) => d[1] === 9);
			expect(bands.map((d) => d.length)).toEqual([36, 36]);
			expect(bands[0]!.slice(27, 36)).toEqual([100, 0, ...s16(0.7), ...s16(-3), 2, 0, 7]);
			// A frame that fits is padded up to the declared size.
			expect(sent.filter((d) => d[1] !== 9).every((d) => d.length === 20)).toBe(true);
			const compact = scriptedHid(() => [], { reportId: 0x4b, size: 8 });
			await moondropUsbHid.push(hidContext(compact.t, { bandFrame: 'compact' }), two);
			expect(compact.sent.filter((d) => d[1] === 9).map((d) => d.length)).toEqual([14, 14]);
			expect(compact.sent.filter((d) => d[1] !== 9).every((d) => d.length === 8)).toBe(true);
		});

		test('outputReportSize finds a report in a nested collection, undefined when not declared', () => {
			const nested = scriptedHid(() => [], { reportId: 0x4b, size: 64 }).t;
			expect(outputReportSize(nested, 0x4b)).toBe(64);
			expect(outputReportSize(nested, 0x4c)).toBeUndefined();
			expect(outputReportSize(scriptedHid().t, 0x4b)).toBeUndefined();
			const unsized = {
				...nested,
				collections: [
					{
						usagePage: 0xff00,
						usage: 1,
						inputReports: [],
						outputReports: [{ reportId: 0x4b }],
						featureReports: [],
						children: []
					}
				]
			};
			expect(outputReportSize(unsized, 0x4b)).toBeUndefined();
		});

		test('a band whose frame ends in zero bytes keeps its declared length', async () => {
			// A flat LPQ band: the slot is 0 and the frame's last bytes are zero.
			const { t, sent } = scriptedHid(() => [], { reportId: 0x4b, size: 20 });
			await moondropUsbHid.push(hidContext(t, { customSlot: 0 }), {
				filters: [{ type: 'LPQ', freq: 8000, gain: 0, q: 0.7 }]
			});
			expect(sent.find((d) => d[1] === 9)).toHaveLength(36);
		});
	});

	test('it has no EQ switch, and a push always goes to the custom slot', () => {
		const caps = openDevice(scriptedHid().t, { handler: 'moondrop-usb-hid' }).capabilities;
		expect(caps).toMatchObject({ canEnable: false, writesSlot: false, readsPreamp: true });
		expect(() => moondropUsbHidCodec.encode({ ...two, slot: 2 }, {})).toThrow(
			expect.objectContaining({ code: 'invalid-request' })
		);
	});
});

describe("A SpaceTouch SPV4040B as Kiwi Ears' web EQ drives it", () => {
	const spv = (t: FakeSpv) =>
		openDevice(
			t,
			{ handler: 'walkplay-hid', options: { editInPlace: true, chipId: SPV4040B } },
			{ sleep: noSleep, profile: { bandCount: 8 } }
		);
	/** The device's eight bands, with some replaced. */
	const eq = async (t: FakeSpv, edits: Record<number, Filter> = {}) =>
		(await spv(t).pull()).filters.map((f, i) => edits[i] ?? f!);
	const head = (d: Uint8Array, n = 7) => Array.from(d.subarray(0, n));

	test('sends only the band that changed, as the block it read, then the apply and the save', async () => {
		const t = new FakeSpv();
		const filters = await eq(t, { 3: pk(300, -4.5) });
		expect(await spv(t).push({ filters })).toEqual({ reconnect: true });
		const [band, apply, save, ...rest] = t.writes;
		expect(rest).toEqual([]);
		expect(t.requests.every((d) => d.length === 63)).toBe(true);
		expect(head(band!)).toEqual([0x01, 0x09, 0x21, 0, 3, 0, 0]);
		// 300 Hz, Q 1, -4.5 dB, peaking, then the pre-gain and preset bytes the device had.
		expect(Array.from(band!.subarray(27, 36))).toEqual([0x2c, 1, 0, 1, 0x80, 0xfb, 2, 0xfd, 7]);
		expect(head(apply!)).toEqual([0x01, 0x0a, 4, 0, 0, 0xff, 0xff]);
		expect(head(save!)).toEqual([0x01, 0x01, 0, 0, 0, 0, 0]);
	});

	test('reads everything back before the save', async () => {
		const t = new FakeSpv();
		await spv(t).push({ filters: await eq(t, { 0: pk(40, 2) }) });
		const ops = t.requests.map((d) => `${d[0] === 0x80 ? 'r' : 'w'}${d[1]!.toString(16)}`);
		const bands = Array(8).fill('r9');
		expect(ops.slice(-22)).toEqual(['re', 'r3', ...bands, 'w9', 'wa', 'r3', ...bands, 'w1']);
	});

	test('writes the pre-gain in half dB, alone when no band changes', async () => {
		const t = new FakeSpv();
		const filters = await eq(t);
		expect(await spv(t).push({ filters, preamp: -3.5, save: false })).toEqual({ reconnect: false });
		expect(t.writes.map((d) => head(d, 5))).toEqual([[0x01, 0x03, 2, 0x80, 0xfc]]);
		expect((await spv(t).pull()).preamp).toBe(-3.5);
		await spv(t).push({ filters, preamp: -3.5, save: false });
		expect(t.writes).toHaveLength(1);
	});

	test('saves nothing and sends nothing again when a band is not taken', async () => {
		const t = new FakeSpv();
		const filters = await eq(t, { 7: pk(5000, 3) });
		t.stuck = true;
		await expect(spv(t).push({ filters })).rejects.toMatchObject({ code: 'rejected' });
		expect(t.writes.map((d) => d[1])).toEqual([0x09, 0x0a]);
	});

	test('writes nothing to another chip, over or into another type, past Q2.30, or to a preset', async () => {
		const refuses = async (
			t: FakeSpv,
			code: string,
			edit: Filter = pk(40, 2),
			extra: { slot?: number } = {}
		) => {
			const filters = await eq(t, { 0: edit });
			await expect(spv(t).push({ filters, ...extra })).rejects.toMatchObject({ code });
			expect(t.writes).toEqual([]);
		};
		const other = new FakeSpv();
		other.chip = 0x49014180;
		await refuses(other, 'unsupported');
		const shelf = new FakeSpv();
		shelf.blocks[0]![30] = 1;
		await refuses(shelf, 'unsupported');
		await refuses(new FakeSpv(), 'unsupported', { type: 'LSC', freq: 100, q: 0.7, gain: 3 });
		await refuses(new FakeSpv(), 'unrepresentable', { type: 'PK', freq: 20000, q: 0.1, gain: 12 });
		await refuses(new FakeSpv(), 'invalid-request', pk(40, 2), { slot: 1 });
		expect(spv(new FakeSpv()).capabilities.writesSlot).toBe(false);
	});
});

describe("Walkplay CB1100AU as Walkplay's web app drives it", () => {
	const codec = walkplayCb1100auCodec;
	const band = (type: Filter['type'], freq: number, gain: number, q = 0.7): Filter => ({
		type,
		freq,
		gain,
		q
	});
	/** The block the first nine reports carry, 30 bytes each after the index. */
	const blockOf = (frames: readonly { data: Uint8Array }[]) =>
		frames.slice(0, 9).flatMap((f) => [...f.data.slice(1)]);
	const i32 = (b: number[], at: number) =>
		b[at]! | (b[at + 1]! << 8) | (b[at + 2]! << 16) | (b[at + 3]! << 24) | 0;
	/** A band's [b0, b1, b2, a1, a2], from the block's order b0, b2, −a1, b1, −a2 in Q4.27. */
	const biquad = (b: number[], index: number) => {
		const w = Array.from({ length: 5 }, (_, i) => i32(b, 18 + 20 * index + 4 * i) / 2 ** 27);
		return [w[0]!, w[3]!, w[1]!, -w[2]!, -w[4]!];
	};
	/** The gain in dB of a biquad at `freq`, for a 96 kHz angle. */
	const gainAt = ([b0, b1, b2, a1, a2]: number[], freq: number) => {
		const w = (2 * Math.PI * freq) / 96000;
		const mag = (c0: number, c1: number, c2: number) =>
			Math.hypot(
				c0 + c1 * Math.cos(w) + c2 * Math.cos(2 * w),
				c1 * Math.sin(w) + c2 * Math.sin(2 * w)
			);
		return 20 * Math.log10(mag(b0!, b1!, b2!) / mag(1, a1!, a2!));
	};

	test('the EQ is one block in nine reports, then the save under the preset tag', () => {
		const frames = codec.encode({ filters: [band('PK', 1000, 6), band('LSC', 100, -3)] }, {});
		expect(frames).toHaveLength(10);
		expect(frames.every((f) => f.reportId === 0xcb && !f.feature)).toBe(true);
		expect(frames.slice(0, 9).map((f) => [f.data.length, f.data[0]])).toEqual(
			Array.from({ length: 9 }, (_, i) => [31, i])
		);
		const b = blockOf(frames);
		// "EQ1#", the length of what follows it, the band count twice, unity pre-gain in Q8.23.
		expect(b.slice(0, 18)).toEqual([
			...[0x45, 0x51, 0x31, 0x23],
			...[14 + 40, 0],
			...[0, 2, 4, 5, 1, 2, 0, 0],
			...[0, 0, 0x80, 0]
		]);
		// CRC-16, polynomial 0x1021 from 0xFFFF, over the 58 bytes before it; zeros after.
		let crc = 0xffff;
		for (const byte of b.slice(0, 58)) {
			crc ^= byte << 8;
			for (let i = 0; i < 8; i++) crc = (crc & 0x8000 ? (crc << 1) ^ 0x1021 : crc << 1) & 0xffff;
		}
		expect(b.slice(58, 60)).toEqual([crc & 0xff, crc >> 8]);
		expect(b.slice(60).every((v) => v === 0)).toBe(true);
		expect([...frames[9]!.data]).toEqual([1, 101, 0, 1, 0xff]);
		expect([...codec.encode({ filters: [], slot: 7 }, {})[9]!.data]).toEqual([1, 7, 0, 1, 0xff]);
	});

	test('a band is its biquad at the angle π·f/48000', () => {
		const b = blockOf(
			codec.encode(
				{
					filters: [
						band('PK', 1000, 6),
						band('LSC', 200, -4),
						band('HSC', 8000, 5),
						band('LPQ', 5000, 0),
						band('HPQ', 80, 0)
					]
				},
				{}
			)
		);
		expect(gainAt(biquad(b, 0), 1000)).toBeCloseTo(6, 4);
		expect(gainAt(biquad(b, 0), 20)).toBeCloseTo(0, 1);
		expect(gainAt(biquad(b, 1), 1)).toBeCloseTo(-4, 2);
		expect(gainAt(biquad(b, 1), 200)).toBeCloseTo(-2, 4);
		expect(gainAt(biquad(b, 2), 47999)).toBeCloseTo(5, 2);
		expect(gainAt(biquad(b, 2), 8000)).toBeCloseTo(2.5, 4);
		// A pass filter is 20·log10(Q) at its corner, unity far inside and silent far outside.
		expect(gainAt(biquad(b, 3), 5000)).toBeCloseTo(20 * Math.log10(0.7), 3);
		expect(gainAt(biquad(b, 3), 20)).toBeCloseTo(0, 3);
		expect(gainAt(biquad(b, 3), 47990)).toBeLessThan(-100);
		expect(gainAt(biquad(b, 4), 80)).toBeCloseTo(20 * Math.log10(0.7), 2);
		expect(gainAt(biquad(b, 4), 20000)).toBeCloseTo(0, 3);
	});

	test("the block's gain stays at the app's unity, and the tag comes back", () => {
		const frames = codec.encode({ filters: [band('PK', 1000, 6)], slot: 3 }, {});
		expect(i32(blockOf(frames), 14)).toBe(2 ** 23);
		expect(codec.decode(frames, {})).toEqual({ filters: [band('PK', 1000, 6)], slot: 3 });
		expect(() => codec.encode({ filters: [], preamp: 0 }, {})).toThrow(
			expect.objectContaining({ code: 'invalid-request' })
		);
	});

	test('decode refuses a block that is not whole', () => {
		const frames = codec.encode({ filters: [band('PK', 1000, 6), band('LSC', 100, -3)] }, {});
		const bad = expect.objectContaining({ code: 'bad-response' });
		expect(() => codec.decode(frames.slice(1), {})).toThrow(bad);
		expect(() => codec.decode([...frames.slice(0, 1), ...frames.slice(2)], {})).toThrow(bad);
		const flipped = frames.map((f, i) =>
			i === 1 ? { ...f, data: f.data.map((v, at) => (at === 5 ? v ^ 1 : v)) } : f
		);
		expect(() => codec.decode(flipped, {})).toThrow(bad);
	});

	test('decode finds the band again, down to the corners of the grid', () => {
		const filters = [
			band('PK', 20, 0.1, 10),
			band('PK', 20000, -18, 0.1),
			band('LSC', 20, 0.1, 10),
			band('LSC', 20000, 18, 0.1),
			band('HSC', 20, -0.1, 10),
			band('HSC', 20, 18, 10),
			band('HSC', 20000, -18, 0.1),
			band('LPQ', 20, 0, 10),
			band('HPQ', 20000, 0, 0.1),
			band('PK', 1234, 0, 3.21)
		];
		expect(codec.decode(codec.encode({ filters }, {}), {}).filters).toEqual(filters);
	});

	test('bands with one response are one write: decode gives the plainest', () => {
		const back = (f: Filter) => codec.decode(codec.encode({ filters: [f] }, {}), {}).filters[0];
		expect(back(band('LSC', 300, 0, 2))).toEqual(band('PK', 300, 0, 2));
		expect(back(band('HSC', 300, 0, 2))).toEqual(band('PK', 300, 0, 2));
		expect(back(band('LPQ', 300, 5, 2))).toEqual(band('LPQ', 300, 0, 2));
		expect(back(band('LPQ', 300, 25, 2))).toEqual(band('LPQ', 300, 0, 2));
		expect(back(band('HPQ', 300, -5, 2))).toEqual(band('HPQ', 300, 0, 2));
	});

	test('what the block or the grid cannot hold is refused', () => {
		const refusal = (request: Parameters<typeof codec.encode>[0]) => {
			try {
				codec.encode(request, {});
			} catch (e) {
				return (e as BridgeError).code;
			}
			return undefined;
		};
		const flat = band('PK', 1000, 0);
		expect(refusal({ filters: Array.from({ length: 12 }, () => flat) })).toBeUndefined();
		expect(refusal({ filters: Array.from({ length: 13 }, () => flat) })).toBe('invalid-request');
		expect(refusal({ filters: [flat], slot: 256 })).toBe('invalid-request');
		expect(refusal({ filters: [band('HSC', 20, 18.1)] })).toBe('unrepresentable');
		expect(refusal({ filters: [band('PK', 19, 0)] })).toBe('unrepresentable');
		expect(refusal({ filters: [band('NO', 1000, 0)] })).toBe('unsupported-type');
	});

	test('a push waits 10 ms between the reports of the block and none before the save', async () => {
		const { t, sent } = scriptedHid();
		const sleeps: number[] = [];
		await walkplayCb1100auHid.push(hidContext(t, {}, sleeps), { filters: [pk(1000, 2)] });
		expect(sent).toHaveLength(10);
		expect(sent[9]).toEqual([1, 101, 0, 1, 0xff]);
		expect(sleeps).toEqual(new Array(8).fill(10));
	});

	test('has no EQ read, and asks the device for its preset tag', async () => {
		const { t, sent } = scriptedHid((d) => (d[0] === 0x80 ? [[0x80, 42, 0, 0, 0]] : []));
		const ctx = hidContext(t, {});
		await expect(walkplayCb1100auHid.pull(ctx, {})).rejects.toMatchObject({
			code: 'unsupported'
		});
		expect(await walkplayCb1100auHid.currentSlot!(ctx)).toBe(42);
		expect(sent).toEqual([[0x80, 0, 0, 0, 0xff]]);
	});
});

describe("Walkplay CX31993 as Walkplay's web app drives it", () => {
	const codec = walkplayCx31993Codec;
	const band = (type: Filter['type'], freq: number, gain: number, q = 0.75): Filter => ({
		type,
		freq,
		gain,
		q
	});
	const HEAD = [0x40, 0, 0x00, 0x68, 0x4a, 0x8e];
	const encode = (...filters: Filter[]) => codec.encode({ filters }, {});
	/** A frame's 32-bit words, after the nine bytes of its header. */
	const wordsOf = ({ data }: { data: Uint8Array }) => {
		const view = new DataView(data.buffer, data.byteOffset);
		return Array.from({ length: 9 }, (_, i) => view.getInt32(9 + 4 * i, true));
	};
	/** The gain in dB at `freq` of the band a frame carries, at 48 kHz. */
	const gainAt = (frame: { data: Uint8Array }, freq: number) => {
		const [, , , shift, ...c] = wordsOf(frame);
		const [b0, b1, b2, na1, na2] = c.map((v) => v / 2 ** (25 - shift!));
		const w = (2 * Math.PI * freq) / 48000;
		const mag = (c0: number, c1: number, c2: number) =>
			Math.hypot(
				c0 + c1 * Math.cos(w) + c2 * Math.cos(2 * w),
				c1 * Math.sin(w) + c2 * Math.sin(2 * w)
			);
		return 20 * Math.log10(mag(b0!, b1!, b2!) / mag(1, -na1!, -na2!));
	};

	test('a band is one frame of coefficients, and the save ends the write', () => {
		const frames = encode(band('PK', 1000, 6, 1), band('PK', 1000, 0));
		expect(frames).toHaveLength(3);
		expect(frames.every((f) => f.reportId === 1 && !f.feature && f.data.length === 61)).toBe(true);
		expect([...frames[0]!.data.slice(0, 9)]).toEqual([0, 9, 0, ...HEAD]);
		// Operation 2, 48 kHz, band 1, the shift + 2, then b0, b1, b2, −a1, −a2 in 2^-22.
		expect(wordsOf(frames[0]!)).toEqual([
			...[2, 5, 1, 3],
			...[4379200, -7948471, 3637858, 7948470, -3822753]
		]);
		expect(frames[0]!.data.slice(45).every((v) => v === 0)).toBe(true);
		// 0 dB goes out flat: b0 alone, at 1.
		expect(wordsOf(frames[1]!)).toEqual([2, 5, 2, 3, 2 ** 22, 0, 0, 0, 0]);
		expect([...frames[2]!.data]).toEqual([0, 1, 0, ...HEAD, 3, ...new Array(51).fill(0)]);
	});

	test('a band sounds where it says, at 48 kHz', () => {
		const [peak, low, high, lpq, hpq] = encode(
			band('PK', 1000, 6),
			band('LSC', 200, -4),
			band('HSC', 8000, 5),
			band('LPQ', 5000, 0),
			band('HPQ', 80, 0)
		);
		expect(gainAt(peak!, 1000)).toBeCloseTo(6, 3);
		expect(gainAt(low!, 1)).toBeCloseTo(-4, 1);
		expect(gainAt(low!, 200)).toBeCloseTo(-2, 2);
		expect(gainAt(high!, 23999)).toBeCloseTo(5, 3);
		expect(gainAt(high!, 8000)).toBeCloseTo(2.5, 3);
		expect(gainAt(lpq!, 5000)).toBeCloseTo(20 * Math.log10(0.75), 3);
		expect(gainAt(hpq!, 80)).toBeCloseTo(20 * Math.log10(0.75), 1);
		expect(gainAt(hpq!, 10000)).toBeCloseTo(0, 3);
	});

	test('the shift grows with the largest coefficient, which keeps its 24 bits', () => {
		// The high shelf's b1 is near −2·10^(18/20).
		const [frame] = encode(band('HSC', 20, 18, 10));
		const [, , , shift, , b1] = wordsOf(frame!);
		expect(shift).toBe(6);
		expect(Math.abs(b1!)).toBeGreaterThanOrEqual(2 ** 22);
		expect(Math.abs(b1!)).toBeLessThan(2 ** 23);
		expect(gainAt(frame!, 10000)).toBeCloseTo(18, 2);
	});

	test('a peak or shelf at 0 dB is one write, and a pass filter has no gain', () => {
		const back = (f: Filter) => codec.decode(encode(f), {}).filters[0];
		const flat = { type: 'PK', freq: 1000, q: 1, gain: 0 };
		for (const type of ['PK', 'LSC', 'HSC'] as const)
			expect(back(band(type, 300, 0))).toEqual(flat);
		expect(encode(band('LPQ', 300, 25))).toEqual(encode(band('LPQ', 300, 0)));
		expect(back(band('HPQ', 3000, -5))).toEqual(band('HPQ', 3000, 0));
		expect(back(band('HSC', 3000, -5))).toEqual(band('HSC', 3000, -5));
	});

	test('what the write or the grid cannot hold is refused', () => {
		const refusal = (request: Parameters<typeof codec.encode>[0]) => {
			try {
				codec.encode(request, {});
			} catch (e) {
				return (e as BridgeError).code;
			}
			return undefined;
		};
		const flat = band('PK', 1000, 0);
		expect(refusal({ filters: new Array<Filter>(9).fill(flat) })).toBeUndefined();
		expect(refusal({ filters: new Array<Filter>(10).fill(flat) })).toBe('invalid-request');
		expect(refusal({ filters: [flat], preamp: 0 })).toBe('invalid-request');
		expect(refusal({ filters: [flat], slot: 0 })).toBe('invalid-request');
		expect(refusal({ filters: [band('PK', 19, 0)] })).toBe('unrepresentable');
		expect(refusal({ filters: [band('PK', 1000, 18.1)] })).toBe('unrepresentable');
		expect(refusal({ filters: [band('NO', 1000, 0)] })).toBe('unsupported-type');
	});

	test('a push saves a second after the bands; there is no read', async () => {
		const { t, sent } = scriptedHid();
		const sleeps: number[] = [];
		const ctx = hidContext(t, {}, sleeps);
		const filters = [pk(1000, 2), pk(2000, -2)];
		await walkplayCx31993Hid.push(ctx, { filters });
		expect(sent).toEqual(encode(...filters).map((f) => [...f.data]));
		expect(sleeps).toEqual([1000]);
		await expect(walkplayCx31993Hid.pull(ctx, {})).rejects.toMatchObject({ code: 'unsupported' });
	});
});

describe("Walkplay MT2000 as Walkplay's web app drives it", () => {
	const codec = walkplayMt2000Codec;
	const withCrc = (bytes: number[]) => {
		const crc = crc16Arc(bytes);
		return [...bytes, crc & 0xff, crc >> 8];
	};
	/** The whole EQ as the device holds it, ten bytes a band. */
	const held = (bands: [freq: number, q: number, gain: number, type: number, on: number][]) =>
		bands.flatMap(([freq, q, gain, type, on]) => [
			...[freq & 0xff, (freq >> 8) & 0xff, (freq >> 16) & 0xff, freq >>> 24],
			...[q & 0xff, q >> 8],
			...[gain & 0xff, (gain >> 8) & 0xff],
			type,
			on
		]);
	const isRead = (d: number[]) => d[3] === 3 && d[5] === 0x48;

	test('the CRC is CRC-16/ARC', () => {
		expect(crc16Arc([...'123456789'].map((c) => c.charCodeAt(0)))).toBe(0xbb3d);
	});

	test('a band is five frames on report 0x57, then the save on 0x4B', () => {
		const frames = codec.encode(
			{ filters: [pk(1000, 6, 0.75), { type: 'LSC', freq: 105.5, gain: -3.5, q: 0.707 }] },
			{}
		);
		expect(frames.map((f) => f.reportId)).toEqual([...new Array(10).fill(0x57), 0x4b]);
		expect(frames.slice(0, 10).map((f) => [...f.data])).toEqual(
			[
				// 1000 Hz × 10, Q × 1000, 6 dB × 10, PK, on.
				[0x3f, 0x5a, 0xa5, 0x01, 8, 0x48, 0x80, 0, 0, 0x10, 0x27, 0, 0],
				[0x3f, 0x5a, 0xa5, 0x41, 6, 0x48, 0x80, 4, 0, 0xee, 0x02],
				[0x3f, 0x5a, 0xa5, 0x81, 6, 0x48, 0x80, 6, 0, 60, 0],
				[0x3f, 0x5a, 0xa5, 0xc1, 5, 0x48, 0x80, 8, 0, 0],
				[0x3f, 0x5a, 0xa5, 0x01, 5, 0x48, 0x80, 9, 0, 1],
				// 105.5 Hz, Q 0.707, −3.5 dB as a signed 16-bit value, LS.
				[0x3f, 0x5a, 0xa5, 0x41, 8, 0x48, 0x80, 10, 0, 0x1f, 0x04, 0, 0],
				[0x3f, 0x5a, 0xa5, 0x81, 6, 0x48, 0x80, 14, 0, 0xc3, 0x02],
				[0x3f, 0x5a, 0xa5, 0xc1, 6, 0x48, 0x80, 16, 0, 0xdd, 0xff],
				[0x3f, 0x5a, 0xa5, 0x01, 5, 0x48, 0x80, 18, 0, 3],
				[0x3f, 0x5a, 0xa5, 0x41, 5, 0x48, 0x80, 19, 0, 1]
			].map(withCrc)
		);
		expect([...frames[10]!.data]).toEqual([5, 1, 1, 0, 0xff]);
	});

	test('the type codes are PK 0, LP 1, HP 2, LS 3, HS 4', () => {
		const types = ['PK', 'LPQ', 'HPQ', 'LSC', 'HSC'] as const;
		const frames = codec.encode({ filters: types.map((type) => ({ ...pk(1000, 0), type })) }, {});
		expect(types.map((_, i) => frames[5 * i + 3]!.data[9])).toEqual([0, 1, 2, 3, 4]);
		expect(codec.decode(frames, {}).filters.map((f) => f?.type)).toEqual([...types]);
	});

	test('what the frames cannot hold is refused', () => {
		const refusal = (request: Parameters<typeof codec.encode>[0]) => {
			try {
				codec.encode(request, {});
			} catch (e) {
				return (e as BridgeError).code;
			}
			return undefined;
		};
		const flat = pk(1000, 0);
		expect(refusal({ filters: Array.from({ length: 25 }, () => flat) })).toBeUndefined();
		expect(refusal({ filters: Array.from({ length: 26 }, () => flat) })).toBe('invalid-request');
		expect(refusal({ filters: [flat], preamp: -3 })).toBe('invalid-request');
		expect(refusal({ filters: [flat], slot: 1 })).toBe('invalid-request');
		expect(refusal({ filters: [pk(1000, 0, 66)] })).toBe('unrepresentable');
		expect(refusal({ filters: [{ ...flat, type: 'NO' }] })).toBe('unsupported-type');
		expect(refusal({ filters: [{ ...flat, type: 'x-wire-300' }] })).toBe('unrepresentable');
	});

	test('decode refuses a frame whose CRC is wrong', () => {
		const frames = codec.encode({ filters: [pk(1000, 6)] }, {});
		frames[0]!.data[9]! ^= 1;
		expect(() => codec.decode(frames, {})).toThrowError(/CRC/);
	});

	test('a push sends the bands, waits 100 ms, then saves', async () => {
		const { t, sent } = scriptedHid();
		const sleeps: number[] = [];
		await walkplayMt2000Hid.push(hidContext(t, {}, sleeps), { filters: [pk(1000, 2), pk(50, 1)] });
		expect(sent).toHaveLength(11);
		expect(sent[10]).toEqual([5, 1, 1, 0, 0xff]);
		expect(sleeps).toEqual([100]);
	});

	test('a pull gathers the EQ from the reports that answer one request', async () => {
		const eq = held([
			[10000, 750, 60, 0, 1],
			[1055, 707, -35, 3, 1],
			[160000, 1000, 0, 4, 0],
			...Array.from({ length: 12 }, (): [number, number, number, number, number] => [
				200000, 10000, -100, 2, 1
			])
		]);
		expect(eq).toHaveLength(150);
		const { t, sent } = scriptedHid((d) =>
			isRead(d)
				? [
						// Another answer first, then the EQ: its size in the first report, bytes after.
						[0x5a, 0xa5, 3, 6, 0x44, 0x80, 0, 0, 1, 2],
						zeroPadded([0x5a, 0xa5, 3, 150 + 4, 0x48, 0x80, 0, 0, ...eq.slice(0, 55)]),
						eq.slice(55, 118),
						zeroPadded(eq.slice(118))
					]
				: []
		);
		const pulled = await walkplayMt2000Hid.pull(hidContext(t, {}), {});
		// The read goes out without a CRC.
		expect(sent).toEqual([[0x3f, 0x5a, 0xa5, 3, 8, 0x48, 0x80, 0, 0]]);
		expect(pulled.filters).toHaveLength(15);
		expect(pulled.filters.slice(0, 4)).toEqual([
			{ type: 'PK', freq: 1000, q: 0.75, gain: 6 },
			{ type: 'LSC', freq: 105.5, q: 0.707, gain: -3.5 },
			// Its enable byte is 0.
			null,
			{ type: 'HPQ', freq: 20000, q: 10, gain: -10 }
		]);
		expect(pulled.preamp).toBeUndefined();
		expect((await walkplayMt2000Hid.pull(hidContext(t, {}), { bands: 2 })).filters).toHaveLength(2);
	});

	test('a pull fails when the EQ never comes whole', async () => {
		vi.useFakeTimers();
		try {
			const { t } = scriptedHid((d) =>
				isRead(d) ? [[0x5a, 0xa5, 3, 150 + 4, 0x48, 0x80, 0, 0, 1, 2, 3]] : []
			);
			const pull = walkplayMt2000Hid.pull(hidContext(t, {}), {});
			const failed = expect(pull).rejects.toMatchObject({ code: 'timeout' });
			await vi.advanceTimersByTimeAsync(2000);
			await failed;
		} finally {
			vi.useRealTimers();
		}
	});
});

describe("Moondrop Old Fashioned as Moondrop's web app drives it", () => {
	/** Answers a read of an even register with 2 dB at 1000 Hz and of an odd one with Q 0.3. */
	const device = (answerLength = 10) =>
		scriptedHid((d) => {
			if (d[4] !== 0x52) return [];
			const a =
				d[0]! % 2 === 0
					? [d[0]!, 0, 0, 0, 0x52, 0, 20, 0, 0xe8, 0x03]
					: [d[0]!, 0, 0, 0, 0x52, 0, 0x2c, 0x01, 0, 0];
			return [a.slice(0, answerLength)];
		});

	test('waits 200 ms after each write, each read and the save', async () => {
		const { t, sent } = device();
		const sleeps: number[] = [];
		await moondropOldFashionedHid.push(hidContext(t, {}, sleeps), { filters: [pk(1000, 2, 1)] });
		expect(sent).toHaveLength(3);
		expect(sleeps).toEqual([200, 200, 200]);
		sleeps.length = 0;
		const { filters } = await moondropOldFashionedHid.pull(hidContext(t, {}, sleeps), { bands: 1 });
		expect(sleeps).toEqual([200, 200]);
		expect(filters).toEqual([pk(1000, 2, 0.3)]);
	});

	test('pads every packet, reads included, to a larger declared size, and never truncates', async () => {
		const run = async (declared?: { reportId: number; size: number }) => {
			const { t, sent } = scriptedHid((d) => {
				if (d[4] !== 0x52) return [];
				return [[d[0]!, 0, 0, 0, 0x52, 0, 20, 0, 0xe8, 0x03]];
			}, declared);
			await moondropOldFashionedHid.push(hidContext(t, {}), { filters: [pk(1000, 2, 1)] });
			await moondropOldFashionedHid.pull(hidContext(t, {}), { bands: 1 });
			return sent;
		};
		const padded = await run({ reportId: 75, size: 64 });
		expect(padded).toHaveLength(5);
		expect(padded.every((d) => d.length === 64)).toBe(true);
		expect(padded[0]!.slice(0, 10)).toEqual([38, 0, 0, 0, 0x57, 0, 20, 0, 0xe8, 0x03]);
		expect(padded[3]!.slice(0, 10)).toEqual([38, 0, 0, 0, 0x52, 0, 0, 0, 0, 0]);
		for (const declared of [undefined, { reportId: 74, size: 64 }, { reportId: 75, size: 4 }]) {
			expect((await run(declared)).every((d) => d.length === 10)).toBe(true);
		}
	});

	test('refuses an answer under 10 bytes', async () => {
		const { t } = device(9);
		await expect(
			moondropOldFashionedHid.pull(hidContext(t, {}), { bands: 1 })
		).rejects.toMatchObject({ code: 'bad-response' });
	});

	test('waits 2 s for an answer', async () => {
		vi.useFakeTimers();
		try {
			const { t } = scriptedHid();
			let outcome: unknown;
			void moondropOldFashionedHid
				.pull(hidContext(t, {}), { bands: 1 })
				.catch((e: unknown) => void (outcome = e));
			await vi.advanceTimersByTimeAsync(1999);
			expect(outcome).toBeUndefined();
			await vi.advanceTimersByTimeAsync(1);
			expect(outcome).toMatchObject({ code: 'timeout' });
		} finally {
			vi.useRealTimers();
		}
	});
});

describe('Moondrop USB HID features', () => {
	const answer = (cmd: number, value: number[]) => {
		const d = new Array<number>(63).fill(0);
		[0x80, cmd, value.length, ...value].forEach((b, i) => (d[i] = b));
		return d;
	};
	/** A headset that holds each feature's bytes, answers reads with them and takes writes. */
	const headset = (held: Record<number, number[]> = {}, linked = 1) => {
		const features = new Map(Object.entries(held).map(([c, v]) => [Number(c), v]));
		return {
			features,
			...scriptedHid((d) => {
				if (d[0] === 0x01) features.set(d[1]!, d.slice(3, 3 + d[2]!));
				if (d[0] !== 0x80) return [];
				if (d[1] === 0x31) return [answer(0x31, [linked])];
				return [answer(d[1]!, features.get(d[1]!) ?? [0, 0, 0])];
			})
		};
	};
	const controls = moondropUsbHid.controls!;
	const cases: [id: string, cmd: number, value: number][] = [
		['dacFilter', 0x11, 3],
		['dacMode', 0x1d, 1],
		['led', 0x28, 1],
		['gainLevel', 0x26, 2],
		['ancMode', 0x25, 5],
		['dualMicEnc', 0x34, 1]
	];

	test.each(cases)('%s is read from and written to 0x%s', async (id, cmd, value) => {
		const { t, sent } = headset({ [cmd]: [value] });
		expect(await controls[id]!.read(hidContext(t, {}))).toBe(value);
		expect(sent).toEqual([zeroPadded([0x80, cmd, 0])]);
		sent.length = 0;
		const sleeps: number[] = [];
		await controls[id]!.write(hidContext(t, {}, sleeps), 0);
		expect(sent).toHaveLength(1);
		expect(sent[0]).toHaveLength(63);
		expect(sent[0]!.slice(0, 4)).toEqual([1, cmd, 1, 0]);
		expect(sleeps).toEqual([50]);
	});

	test('the LED command can be another, as on the BLUE ROSE', async () => {
		const { t, sent } = headset({ 0x18: [1] });
		const ctx = hidContext(t, { ledCommand: 0x18 });
		expect(await controls.led!.read(ctx)).toBe(1);
		await controls.led!.write(ctx, 0);
		expect(sent.map((d) => d.slice(0, 4))).toEqual([
			[0x80, 0x18, 0, 0],
			[1, 0x18, 1, 0]
		]);
	});

	test('the prompt tone is read and written byte by byte, and the tone is kept', async () => {
		const { t, sent, features } = headset({ 0x2b: [1, 40, 7] });
		const ctx = hidContext(t, {});
		expect(await controls.promptTone!.read(ctx)).toBe(1);
		expect(await controls.promptToneVolume!.read(ctx)).toBe(40);
		sent.length = 0;
		await controls.promptToneVolume!.write(ctx, 65);
		expect(sent.map((d) => d.slice(0, 6))).toEqual([
			[0x80, 0x2b, 0, 0, 0, 0],
			[1, 0x2b, 3, 1, 65, 7]
		]);
		await controls.promptTone!.write(ctx, 0);
		expect(features.get(0x2b)).toEqual([0, 65, 7]);
	});

	test('a value the wire cannot carry is refused, not rounded or clamped', async () => {
		const { t, sent } = headset();
		const ctx = hidContext(t, {});
		for (const [id, value] of [
			['dacFilter', 1.5],
			['dacFilter', 256],
			['dacFilter', -1],
			['led', 2],
			['dualMicEnc', 0.5],
			['promptTone', 2],
			['promptToneVolume', 300],
			['ancMode', NaN]
		] as const) {
			await expect(controls[id]!.write(ctx, value), `${id} ${value}`).rejects.toMatchObject({
				code: 'unrepresentable'
			});
		}
		expect(sent).toEqual([]);
	});

	test('with linkCheck the link is asked about before each read and write', async () => {
		const options = { linkCheck: true };
		const linked = headset({ 0x11: [2], 0x2b: [1, 40, 7] });
		await controls.dacFilter!.read(hidContext(linked.t, options));
		await controls.dacFilter!.write(hidContext(linked.t, options), 4);
		await controls.promptToneVolume!.write(hidContext(linked.t, options), 10);
		expect(linked.sent.map((d) => d[1])).toEqual([0x31, 0x11, 0x31, 0x11, 0x31, 0x2b, 0x2b]);
		const unlinked = headset({}, 0);
		await expect(controls.ancMode!.read(hidContext(unlinked.t, options))).rejects.toMatchObject({
			code: 'rejected'
		});
		await expect(controls.led!.write(hidContext(unlinked.t, options), 1)).rejects.toMatchObject({
			code: 'rejected'
		});
		expect(unlinked.sent.every((d) => d[1] === 0x31)).toBe(true);
	});
});

describe('Topping', () => {
	test("every pre-gain step reads back as itself, the three the app's table repeats included", () => {
		for (let tenths = -120; tenths <= 120; tenths++) {
			const frames = toppingCodec.encode({ filters: [], preamp: tenths / 10 }, { family: 'dx5' });
			expect(toppingCodec.decode(frames, { family: 'dx5' }).preamp).toBe(tenths / 10 || 0);
		}
		// The app's own words where it has one: -3 dB as the app sent it to a DX5 II.
		expect(toppingPreampWord(-3)).toBe(0x16a77c4);
		expect(toppingPreampWord(-2.9)).toBe(0x16eaa4b);
	});

	const FAMILIES: [ToppingFamily, string][] = [
		['dx1', 'topping-dx1-ii'],
		['dx5', 'topping-dx5-ii'],
		['e50', 'topping-e50-ii'],
		['dx9d', 'topping-dx9-discrete'],
		['d900', 'topping-d900']
	];
	const profileOf = (family: ToppingFamily) => FAMILIES.find(([f]) => f === family)![1];
	const topping = (family: ToppingFamily) => {
		const t = new FakeTopping(family);
		return { t, device: open(t, profileOf(family)) };
	};
	const filter = (type: Filter['type'], freq: number, gain: number, q: number): Filter => ({
		type,
		freq,
		gain,
		q
	});
	/** The commands that change a config: selecting one and every parameter. */
	const writes = (t: FakeTopping) =>
		t.sent.filter((s) => s.kind === 0x20 && (s.command === 0x110e || s.command >> 12 === 9));
	const padded = (f: Filter[]) => [...f, ...Array<null>(10 - f.length).fill(null)];
	const band = (i: number, field: number) => 0x9000 | ((i + 1) << 8) | field;

	describe('codec', () => {
		test('firmware words read as their hex digits', () => {
			expect(toppingFirmware(0x239)).toBe('2.39');
			expect(toppingFirmware(0x46)).toBe('0.46');
			expect(toppingFirmware(0x152)).toBe('1.52');
			expect(toppingFirmware(0x2a9)).toBeNull();
			expect(toppingFirmware(0)).toBeNull();
		});

		test('parses a report with or without one byte in front', () => {
			const frame = toppingFrame(0x9c01, 0x2000000, 0x20, 1, 1);
			const expected = { kind: 0x20, frames: 1, frame: 1, command: 0x9c01, data: 0x2000000 };
			expect(frame).toHaveLength(16);
			expect(parseToppingFrame(frame)).toEqual(expected);
			expect(parseToppingFrame([0, ...frame])).toEqual(expected);
			expect(parseToppingFrame(frame.subarray(0, 14))).toBeNull();
			const bad = Uint8Array.from(frame);
			bad[14] = 0x76;
			expect(parseToppingFrame(bad)).toBeNull();
			expect(parseToppingFrame(new Uint8Array(16))).toBeNull();
		});

		test('encodes and decodes a write', () => {
			const request = {
				filters: [filter('LSC', 120, -2.5, 0.7), filter('HPQ', 8000, 0, 1.4142)],
				preamp: -3.5,
				slot: 2
			};
			const frames = toppingCodec.encode(request, { family: 'dx1' });
			expect(frames).toHaveLength(1 + 4 + 11 * 10);
			expect(toppingCodec.decode(frames, { family: 'dx1' })).toEqual(request);
		});

		test('decodes the right channel where the frames write it apart, and only there', () => {
			const o = { family: 'dx5' } as const;
			const filters = [filter('LSC', 120, -2.5, 0.7), filter('PK', 1000, 3, 1)];
			const apart = {
				filters,
				preamp: -3.5,
				right: { filters: [filter('LSC', 120, 5, 0.7)], preamp: 1 },
				slot: 2
			};
			expect(toppingCodec.decode(toppingCodec.encode(apart, o), o)).toEqual(apart);
			// The right pre-gain alone differs: `right.preamp` left out is the left one.
			const gainOnly = { filters, preamp: -3.5, right: { filters, preamp: 0 } };
			expect(toppingCodec.decode(toppingCodec.encode(gainOnly, o), o)).toEqual(gainOnly);
			const same = { filters, preamp: -3.5, right: { filters } };
			expect(toppingCodec.decode(toppingCodec.encode(same, o), o)).toEqual({
				filters,
				preamp: -3.5
			});
		});
	});

	describe('the configs as a list', () => {
		test('names are four bytes to a word, the first in the low byte, as a DX5 II sent them', () => {
			expect(toppingNameWords('devconfig6')).toEqual([0x63766564, 0x69666e6f, 0x3667, 0]);
			expect(toppingNameWords('eqcaps test 1')).toEqual([0x61637165, 0x74207370, 0x20747365, 0x31]);
			expect(toppingConfigName([0x73736142, 0x3120, 0, 0])).toBe('Bass 1');
			expect(toppingConfigName([0x616e7944, 0x63696d, 0, 0])).toBe('Dynamic');
			// The 16th byte is the config's band count, not part of the name.
			expect(toppingConfigName(toppingNewConfigWords('123456789012345'))).toBe('123456789012345');
			for (const bad of ['', ' padded', 'padded ', '1234567890123456', 'café', 'tab\there']) {
				expect(() => toppingNameWords(bad)).toThrowError(BridgeError);
			}
		});

		test("an empty config's words are the ones the app sent for one, bands off", () => {
			const words = toppingNewConfigWords('devconfig6');
			expect(words).toHaveLength(74);
			expect(words.slice(0, 8)).toEqual([
				0x63766564, 0x69666e6f, 0x3667, 0x0b000000, 1, 0x2000000, 1, 0x2000000
			]);
			for (let at = 8; at < 74; at += 3)
				expect(words.slice(at, at + 3)).toEqual([0x100, 632, 7070]);
		});

		test.each(FAMILIES)(
			'%s: slots() lists what the device holds, under its names',
			async (family) => {
				const { t, device } = topping(family);
				t.configs = ['Bass 1', 'Airy'].map((n) => toppingConfig(n, 0, []));
				expect(device.capabilities.listsSlots).toBe(true);
				expect(await device.slots()).toEqual([
					{ id: 0, name: 'Bass 1', writable: true },
					{ id: 1, name: 'Airy', writable: true }
				]);
			}
		);

		test.each(['dx5', 'dx9d'] as const)(
			'%s creates an empty config after the last',
			async (family) => {
				const { t, device } = topping(family);
				expect(device.capabilities.editsSlots).toBe(true);
				t.active = 1;
				const before = t.count;
				expect(await device.createSlot({ name: 'Mine' })).toEqual({
					id: 3,
					name: 'Mine',
					writable: true
				});
				expect(t.configs).toHaveLength(4);
				expect(t.configs[3]!.slice(0, 74)).toEqual(toppingNewConfigWords('Mine'));
				const sent = t.sent.slice(before).filter((s) => s.command >= 0x110b && s.command <= 0x110e);
				const config = sent.filter((s) => s.command === 0x110b);
				expect(config.map((s) => [s.kind, s.frames, s.frame])).toEqual(
					Array.from({ length: 74 }, (_, i) => [0x20, 74, i])
				);
				expect(config.map((s) => s.data)).toEqual(toppingNewConfigWords('Mine'));
				// Then the select, where the device doesn't make it by itself, and the name once more.
				expect(sent.slice(74).map((s) => [s.command, s.data, s.frames, s.frame])).toEqual([
					...(family === 'dx5' ? [] : [[0x110e, 3, 1, 1]]),
					[0x110c, 3, 1, 1],
					...toppingNameWords('Mine').map((w, i) => [0x110d, w, 4, i])
				]);
				expect(await device.currentSlot()).toBe(3);
				expect((await device.pull({ slot: 3 })).filters).toEqual(Array(10).fill(null));
				// And it takes a write like any other.
				await device.push({ filters: [filter('PK', 1000, 2, 1)], slot: 3 });
				expect((await device.pull({ slot: 3 })).filters[0]).toEqual(filter('PK', 1000, 2, 1));
			}
		);

		test('a config created without a name gets the first free "Config N"', async () => {
			const { t, device } = topping('dx5');
			t.configs = ['Bass 1', 'Config 3'].map((n) => toppingConfig(n, 0, []));
			expect((await device.createSlot()).name).toBe('Config 4');
			expect((await device.slots()).map((s) => s.name)).toEqual(['Bass 1', 'Config 3', 'Config 4']);
		});

		test('a full device, a bad name and a config the device drops are refused', async () => {
			const { t, device } = topping('dx5');
			await expect(device.createSlot({ name: 'café' })).rejects.toMatchObject({
				code: 'invalid-request'
			});
			expect(t.sent.some((s) => s.command === 0x110b)).toBe(false);
			t.refusesNew = true;
			await expect(device.createSlot()).rejects.toMatchObject({ code: 'rejected' });
			t.refusesNew = false;
			t.configs = Array.from({ length: 10 }, (_, i) => toppingConfig(`Config ${i + 1}`, 0, []));
			const before = t.count;
			await expect(device.createSlot()).rejects.toMatchObject({ code: 'invalid-request' });
			expect(t.sent.slice(before).some((s) => s.command === 0x110b)).toBe(false);
		});

		test('renames a config by its index', async () => {
			const { t, device } = topping('dx5');
			await device.renameSlot(1, 'eqcaps test 1');
			expect((await device.slots()).map((s) => s.name)).toEqual([
				'Config 1',
				'eqcaps test 1',
				'Config 3'
			]);
			const sent = t.sent.filter((s) => s.command === 0x110c || s.command === 0x110d);
			expect(sent.map((s) => [s.command, s.data])).toEqual([
				[0x110c, 1],
				...toppingNameWords('eqcaps test 1').map((w) => [0x110d, w])
			]);
			await expect(device.renameSlot(3, 'x')).rejects.toMatchObject({ code: 'invalid-request' });
			await expect(device.renameSlot(0, '')).rejects.toMatchObject({ code: 'invalid-request' });
		});

		test.each(['dx5', 'dx9d'] as const)(
			'%s deletes a config; the later ones move down',
			async (family) => {
				const { t, device } = topping(family);
				t.configs = ['A', 'B', 'C'].map((n) => toppingConfig(n, 0, []));
				t.active = 2;
				const before = t.count;
				await device.deleteSlot(1);
				expect((await device.slots()).map((s) => [s.id, s.name])).toEqual([
					[0, 'A'],
					[1, 'C']
				]);
				const sent = t.sent
					.slice(before)
					.filter((s) => s.command === 0x110a || s.command === 0x110e)
					.map((s) => [s.command, s.data]);
				// A DX5 II falls back to its first config, and the app selects that one after it.
				expect(sent).toEqual(
					family === 'dx5'
						? [
								[0x110a, 1],
								[0x110e, 0]
							]
						: [[0x110a, 1]]
				);
				expect(await device.currentSlot()).toBe(family === 'dx5' ? 0 : 1);
				await expect(device.deleteSlot(2)).rejects.toMatchObject({ code: 'invalid-request' });
				await device.deleteSlot(0);
				await expect(device.deleteSlot(0)).rejects.toMatchObject({ code: 'invalid-request' });
				expect(t.configs).toHaveLength(1);
			}
		);

		test.each(['dx1', 'e50', 'd900'] as const)(
			'%s lists its configs but edits none',
			async (family) => {
				const { t, device } = topping(family);
				expect(device.capabilities.editsSlots).toBe(false);
				const before = t.count;
				await expect(device.createSlot()).rejects.toMatchObject({ code: 'unsupported' });
				await expect(device.renameSlot(0, 'x')).rejects.toMatchObject({ code: 'unsupported' });
				await expect(device.deleteSlot(0)).rejects.toMatchObject({ code: 'unsupported' });
				expect(t.count).toBe(before);
			}
		);
	});

	describe.each(FAMILIES)('%s pull and push', (family, id) => {
		/** The DX5 II's channels are driven apart; the other families' are written alike. */
		const apart = family === 'dx5';

		test('pulls the active config: bands, switched-off ones as null, and the pre-gain; the right channel where driven apart', async () => {
			const { t, device } = topping(family);
			expect(device.capabilities.perChannel).toBe(apart);
			const left = [
				filter('PK', 100, 3, 1),
				filter('LSC', 200, -2.5, 0.7),
				null,
				filter('HSC', 8000, 4.5, 0.5),
				filter('LPQ', 15000, 0, 0.7071),
				filter('HPQ', 30, 0, 0.9),
				null,
				null,
				null,
				filter('PK', 19000, -12, 15),
				filter('PK', 5000, 1, 1)
			];
			const right = left.map((f) => (f ? { ...f, freq: f.freq + 1 } : f));
			t.configs[1] = toppingConfig('Mine', -4.5, left, right, 1.5);
			t.active = 1;
			expect(device.protocol.options).toEqual({ family });
			expect(id).toBe(profileOf(family));
			const result = await device.pull();
			expect(result.slot).toBe(1);
			expect(result.preamp).toBe(-4.5);
			expect(result.filters).toEqual(left.slice(0, 10));
			expect(result.right).toEqual(
				apart ? { filters: right.slice(0, 10), preamp: 1.5 } : undefined
			);
			// Equal channels: still both, where they are driven apart.
			const flat = { filters: padded([]), preamp: 0 };
			expect(await device.pull({ slot: 0 })).toEqual({
				...flat,
				...(apart ? { right: flat } : {}),
				slot: 0
			});
		});

		test('reads answers with a byte in front of each frame', async () => {
			const { t, device } = topping(family);
			t.prefixed = true;
			t.configs[0] = toppingConfig('A', 2, [filter('PK', 1000, 1, 1)]);
			expect((await device.pull({ slot: 0 })).filters).toEqual(padded([filter('PK', 1000, 1, 1)]));
		});

		test('a pull of a config the device does not hold is invalid-request', async () => {
			const { device } = topping(family);
			await expect(device.pull({ slot: 7 })).rejects.toMatchObject({ code: 'invalid-request' });
		});

		test('a push reads back, every filter type and the pre-gain, on both channels', async () => {
			const { t, device } = topping(family);
			const left = [filter('PK', 5000, 2, 1)];
			t.configs[2] = toppingConfig('Mine', 0, left, [filter('HSC', 77, 1, 3)]);
			const filters = [
				filter('PK', 100, 3.5, 1),
				filter('LSC', 200, -12, 0.7071),
				filter('HSC', 8000, 12, 0.5),
				filter('LPQ', 15000, 0, 0.7),
				filter('HPQ', 30, 0, 15),
				filter('PK', 20000, -0.1, 0.1),
				filter('PK', 20, 0.1, 0.0001)
			];
			const before = [...t.configs[2]!];
			await device.push({ filters, preamp: 2.5, slot: 2 });
			const both = { filters: [...filters, null, null, null], preamp: 2.5 };
			expect(await device.pull({ slot: 2 })).toEqual({
				...both,
				...(apart ? { right: both } : {}),
				slot: 2
			});
			const w = t.configs[2]!;
			const bands = family === 'd900' ? 10 : 11;
			expect(w.slice(41, 41 + 3 * bands)).toEqual(w.slice(8, 8 + 3 * bands));
			expect(w[7]).toBe(w[5]);
			expect(w[5]).toBe(toppingPreampWord(2.5, family));
			// The name and the other configs are left alone.
			expect(w.slice(0, 4)).toEqual(before.slice(0, 4));
			expect(t.configs[0]).toEqual(toppingConfig('Config 1', 0, []));
			if (family === 'd900') {
				// The 11th band is written back as it was read, on each channel.
				expect(w.slice(38, 41)).toEqual(before.slice(38, 41));
				expect(w.slice(71, 74)).toEqual(before.slice(71, 74));
			}
		});

		test('a push without a slot writes the active config', async () => {
			const { t, device } = topping(family);
			t.active = 1;
			await device.push({ filters: [filter('PK', 1000, 1, 1)] });
			expect(writes(t)[0]).toMatchObject({ command: 0x110e, data: 1 });
			expect((await device.pull({ slot: 1 })).filters).toEqual(padded([filter('PK', 1000, 1, 1)]));
		});

		test('a push to a config the device does not hold is invalid-request and writes nothing', async () => {
			const { t, device } = topping(family);
			await expect(device.push({ filters: [], slot: 3 })).rejects.toMatchObject({
				code: 'invalid-request'
			});
			expect(writes(t)).toEqual([]);
		});

		test('a filter outside the wire is unrepresentable', async () => {
			const { t, device } = topping(family);
			await expect(
				device.push({ filters: [filter('PK', 100, 1e9, 1)], slot: 0 })
			).rejects.toMatchObject({ code: 'unrepresentable' });
			await expect(device.push({ filters: [], preamp: 1e6, slot: 0 })).rejects.toMatchObject({
				code: 'unrepresentable'
			});
			expect(writes(t)).toEqual([]);
		});

		test('reads the firmware', async () => {
			const { t, device } = topping(family);
			expect(device.capabilities.readsFirmware).toBe(true);
			expect(await device.firmware()).toBe('2.39');
			t.firmware = 0x252;
			expect(await topping(family).device.firmware()).toBe('2.39');
			const other = topping(family);
			other.t.firmware = 0x252;
			expect(await other.device.firmware()).toBe('2.52');
		});

		test('reads the active config', async () => {
			const { t, device } = topping(family);
			expect(device.capabilities).toMatchObject({ readsCurrentSlot: true, canEnable: true });
			t.active = 2;
			expect(await device.currentSlot()).toBe(2);
			await device.setEnabled(true, 1);
			expect(await device.currentSlot()).toBe(1);
		});
	});

	describe('what a push sends', () => {
		const left = (i: number) => [band(i, 1), band(i, 2), band(i, 3), band(i, 4), band(i, 5)];
		const right = (i: number) => [band(i, 6), band(i, 7), band(i, 8), band(i, 9), band(i, 10)];
		const indexes = [...Array(11).keys()];

		test('the DX1 II selects, sets the pre-gain, then each band left then right', async () => {
			const { t, device } = topping('dx1');
			await device.push({
				filters: [filter('LSC', 120, -2.5, 0.7), filter('PK', 1000, 3, 1)],
				preamp: -6,
				slot: 1
			});
			const sent = writes(t);
			expect(sent.map((s) => s.command)).toEqual([
				0x110e,
				0x9c01,
				0x9c02,
				0x9c03,
				0x9c04,
				...indexes.flatMap((i) => [...left(i), ...right(i)])
			]);
			expect(sent.every((s) => s.frames === 1 && s.frame === 1)).toBe(true);
			const gain = toppingPreampWord(-6);
			expect(sent.slice(0, 5).map((s) => s.data)).toEqual([1, gain, 1, gain, 1]);
			// Band 1 on each side: type 4, 120 Hz, -2.5 dB as 32-bit two's complement, Q 7000, on.
			expect(sent.slice(5, 15).map((s) => s.data)).toEqual([
				4, 120, 0xffffffe7, 7000, 1, 4, 120, 0xffffffe7, 7000, 1
			]);
			// The unused band 3 is switched off at the app's defaults.
			expect(sent.slice(25, 35).map((s) => s.data)).toEqual([
				1, 632, 0, 7070, 0, 1, 632, 0, 7070, 0
			]);
		});

		test('the D900 sends all left bands, then all right, numbered frame 0', async () => {
			const { t, device } = topping('d900');
			await device.push({ filters: [filter('PK', 1000, 3, 1)], preamp: 1, slot: 0 });
			const sent = writes(t);
			expect(sent.map((s) => s.command)).toEqual([
				0x110e,
				0x9c01,
				0x9c02,
				0x9c03,
				0x9c04,
				...indexes.flatMap(left),
				...indexes.flatMap(right)
			]);
			expect(sent[0]).toMatchObject({ frames: 1, frame: 1 });
			expect(sent.slice(1).every((s) => s.frames === 1 && s.frame === 0)).toBe(true);
		});

		test('a push of more bands than the config holds is invalid-request', async () => {
			const { device } = topping('d900');
			const filters = Array.from({ length: 11 }, () => filter('PK', 1000, 0, 1));
			await expect(device.push({ filters, slot: 0 })).rejects.toMatchObject({
				code: 'invalid-request'
			});
		});
	});

	describe('left and right apart (the DX5 II)', () => {
		const L = [filter('LSC', 105, 3, 0.7), filter('PK', 1000, -2, 1.5)];
		const R = [filter('LSC', 105, 5, 0.7)];
		/** The L/R-mode mask writes. */
		const masks = (t: FakeTopping) =>
			t.sent.filter((s) => s.command === 0x1112).map((s) => [s.kind, s.data]);

		test('a push writes each channel its own, in the order the app sends them', async () => {
			const { t, device } = topping('dx5');
			await device.push({ filters: L, preamp: -3, right: { filters: R, preamp: 1.5 }, slot: 1 });
			expect(await device.pull({ slot: 1 })).toEqual({
				filters: padded(L),
				preamp: -3,
				right: { filters: padded(R), preamp: 1.5 },
				slot: 1
			});
			const sent = writes(t).map((s) => [s.command, s.data]);
			expect(sent.slice(1, 5)).toEqual([
				[0x9c01, toppingPreampWord(-3)],
				[0x9c02, 1],
				[0x9c03, toppingPreampWord(1.5)],
				[0x9c04, 1]
			]);
			// Band 1: the left's fields, then the right's (5.0 dB is 50, as the app sent it).
			expect(sent.slice(5, 15)).toEqual([
				...[4, 105, 30, 7000, 1].map((v, f) => [band(0, f + 1), v]),
				...[4, 105, 50, 7000, 1].map((v, f) => [band(0, f + 6), v])
			]);
			// Band 2 is the left's only; the right's is switched off at the app's defaults.
			expect(sent.slice(15, 25).map(([, v]) => v)).toEqual([
				1, 1000, 0xffffffec, 15000, 1, 1, 632, 0, 7070, 0
			]);
			expect(sent).toHaveLength(1 + 4 + 11 * 10);
		});

		test("the right channel's pre-gain left out is the left one's", async () => {
			const { device } = topping('dx5');
			await device.push({ filters: L, preamp: -3, right: { filters: R }, slot: 1 });
			expect((await device.pull({ slot: 1 })).right).toEqual({ filters: padded(R), preamp: -3 });
		});

		test('a right channel the config cannot hold is invalid-request, and nothing is written', async () => {
			const { t, device } = topping('dx5');
			const many = Array.from({ length: 12 }, () => filter('PK', 1000, 0, 1));
			await expect(
				device.push({ filters: L, right: { filters: many }, slot: 0 })
			).rejects.toMatchObject({ code: 'invalid-request' });
			await expect(
				device.push({ filters: L, right: { filters: [filter('PK', 100, 1e9, 1)] }, slot: 0 })
			).rejects.toMatchObject({ code: 'unrepresentable' });
			expect(writes(t)).toEqual([]);
		});

		test("a push whose channels differ sets the config's L/R-mode bit, after the bands", async () => {
			const { t, device } = topping('dx5');
			t.lrMode = 0b1;
			await device.push({ filters: L, right: { filters: R }, slot: 2 });
			expect(t.sent.at(-1)).toMatchObject({ command: 0x1112, data: 0b101, kind: 0x20 });
			expect(t.lrMode).toBe(0b101);
			// Set already: nothing more is sent.
			await device.push({ filters: R, right: { filters: L }, slot: 2 });
			expect(masks(t)).toEqual([[0x20, 0b101]]);
		});

		test("a push with `right` equal to the left clears the config's L/R-mode bit", async () => {
			const { t, device } = topping('dx5');
			t.lrMode = 0b100;
			// Clear already: nothing is sent.
			await device.push({ filters: L, preamp: -3, right: { filters: L }, slot: 1 });
			await device.push({ filters: L, preamp: -3, right: { filters: L, preamp: -3 }, slot: 0 });
			expect(masks(t)).toEqual([]);
			await device.push({ filters: L, preamp: -3, right: { filters: L }, slot: 2 });
			expect(masks(t)).toEqual([[0x20, 0]]);
			expect(t.lrMode).toBe(0);
		});

		test('a push without `right` leaves the mask alone', async () => {
			const { t, device } = topping('dx5');
			t.lrMode = 0b100;
			await device.push({ filters: L, preamp: -3, slot: 2 });
			expect(masks(t)).toEqual([]);
			expect(t.lrMode).toBe(0b100);
		});

		test('a mask the device has not sent is never written', async () => {
			const { t, device } = topping('dx5');
			t.lrMode = undefined;
			await device.push({ filters: L, right: { filters: R }, slot: 1 });
			expect(masks(t)).toEqual([]);
		});

		test("after a delete the later configs' bits move down with them", async () => {
			const { t, device } = topping('dx5');
			t.configs = ['A', 'B', 'C', 'D'].map((n) => toppingConfig(n, 0, []));
			t.lrMode = 0b1010;
			await device.deleteSlot(0);
			expect(t.lrMode).toBe(0b101);
			await device.push({ filters: L, right: { filters: R }, slot: 1 });
			expect(masks(t)).toEqual([[0x20, 0b111]]);
		});

		test.each(['dx1', 'e50', 'dx9d', 'd900'] as const)(
			'%s: a push with `right` is refused, and nothing is written',
			async (family) => {
				const { t, device } = topping(family);
				expect(device.capabilities.perChannel).toBe(false);
				await expect(
					device.push({ filters: L, right: { filters: R }, slot: 0 })
				).rejects.toMatchObject({ code: 'invalid-request' });
				expect(t.sent).toEqual([]);
			}
		);
	});

	describe('session', () => {
		test.each([
			['dx5', 0x236],
			['dx5', 0x100],
			['e50', 0x151]
		] as [ToppingFamily, number][])(
			'a %s on firmware 0x%s is refused as unsupported',
			async (family, word) => {
				const { t, device } = topping(family);
				t.firmware = word;
				await expect(device.pull()).rejects.toMatchObject({ code: 'unsupported' });
				await expect(device.push({ filters: [], slot: 0 })).rejects.toMatchObject({
					code: 'unsupported'
				});
				expect(writes(t)).toEqual([]);
			}
		);

		test('the first firmware the app controls is accepted', async () => {
			for (const [family, word] of [
				['dx5', 0x237],
				['e50', 0x152]
			] as [ToppingFamily, number][]) {
				const { t, device } = topping(family);
				t.firmware = word;
				expect((await device.pull({ slot: 0 })).slot).toBe(0);
			}
		});

		test('a D900 with a different capabilities answer is refused as unsupported', async () => {
			for (const edit of [
				(c: number[]) => (c[0] = 3),
				(c: number[]) => (c[9] = 77),
				(c: number[]) => (c[6] = 0x1e0),
				(c: number[]) => c.pop()
			]) {
				const { t, device } = topping('d900');
				edit(t.capabilities);
				await expect(device.pull()).rejects.toMatchObject({ code: 'unsupported' });
				expect(t.sent.map((s) => s.command)).toEqual([0x7144]);
			}
		});

		test('the D900 asks again until its connection is granted', async () => {
			const { t, device } = topping('d900');
			t.connectDenials = 3;
			expect(await device.firmware()).toBe('2.39');
			expect(t.sent.filter((s) => s.command === 0x1101)).toHaveLength(4);
			const stuck = topping('d900');
			stuck.t.connectDenials = 100;
			await expect(stuck.device.pull()).rejects.toMatchObject({ code: 'rejected' });
		});

		test('a session that failed to start is tried again', async () => {
			const { t, device } = topping('dx5');
			t.firmware = 0x100;
			await expect(device.pull()).rejects.toMatchObject({ code: 'unsupported' });
			t.firmware = 0x240;
			expect((await device.pull({ slot: 0 })).slot).toBe(0);
		});

		test('starts each family as its app does', async () => {
			const starts = {
				dx1: [
					[0x1101, 1],
					[0x1120, 1],
					[0x1106, 0]
				],
				e50: [
					[0x1101, 1],
					[0x1120, 1],
					[0x710c, 0],
					[0x1106, 0]
				],
				dx5: [
					[0x1101, 2],
					[0x1202, 0],
					[0x1120, 1]
				],
				dx9d: [
					[0x1101, 2],
					[0x1120, 1]
				],
				d900: [
					[0x7144, 0],
					[0x1101, 2],
					[0x1120, 1],
					[0x1106, 0]
				]
			} as Record<ToppingFamily, number[][]>;
			for (const [family] of FAMILIES) {
				const { t, device } = topping(family);
				await device.pull({ slot: 0 });
				expect(
					t.sent.map((s) => [s.command, s.data]),
					family
				).toEqual(starts[family]);
			}
		});
	});

	describe('EQ switch', () => {
		test.each(FAMILIES)('%s reads its EQ switch', async (family) => {
			const { t, device } = topping(family);
			expect(device.capabilities.readsEnabled).toBe(true);
			expect(await device.eqEnabled()).toBe(true);
			t.eqOn = false;
			expect(await device.eqEnabled()).toBe(false);
		});

		test('the DX5 II is asked for its EQ state, never its switch: that read turns the EQ off', async () => {
			const { t, device } = topping('dx5');
			expect(await device.eqEnabled()).toBe(true);
			expect(await device.eqEnabled()).toBe(true);
			expect(t.eqOn).toBe(true);
			expect(t.sent.some((s) => s.command === 0x7132)).toBe(false);
			expect(t.sent.filter((s) => s.command === 0x1204).map((s) => s.kind)).toEqual([0x10, 0x10]);
		});

		test.each([['dx1'], ['e50']] as [ToppingFamily][])(
			'the %s has no switch: no config is off, a config is on',
			async (family) => {
				const { t, device } = topping(family);
				t.active = 2;
				await device.setEnabled(false);
				expect(t.sent.at(-1)).toMatchObject({ command: 0x110e, data: NO_CONFIG });
				expect(t.eqOn).toBe(false);
				expect(await device.eqEnabled()).toBe(false);
				expect(t.sent.some((s) => s.command === 0x7132)).toBe(false);
				t.sent.length = 0;
				await device.setEnabled(true);
				const selects = writes(t);
				expect(selects.map((s) => s.data)).toEqual(family === 'dx1' ? [2, 2] : [2]);
				expect(await device.eqEnabled()).toBe(true);
				await device.setEnabled(true, 1);
				expect(writes(t).at(-1)).toMatchObject({ command: 0x110e, data: 1 });
				expect(await device.currentSlot()).toBe(1);
			}
		);

		test.each([['dx5'], ['dx9d'], ['d900']] as [ToppingFamily][])(
			'the %s sets its switch with 0x7132',
			async (family) => {
				const { t, device } = topping(family);
				await device.setEnabled(false);
				expect(t.sent.at(-1)).toMatchObject({ command: 0x7132, data: 0 });
				expect(t.eqOn).toBe(false);
				t.sent.length = 0;
				await device.setEnabled(true, 2);
				expect(t.sent.map((s) => [s.command, s.data])).toEqual([
					[0x110e, 2],
					[0x7132, 1]
				]);
				expect(t.eqOn).toBe(true);
				expect(t.active).toBe(2);
				t.sent.length = 0;
				await device.setEnabled(false, 1);
				expect(t.sent.map((s) => [s.command, s.data])).toEqual([[0x7132, 0]]);
			}
		);

		test('the D900 rejects a switch whose result status is not 0', async () => {
			const { t, device } = topping('d900');
			await device.setEnabled(false);
			t.eqResultStatus = 2;
			await expect(device.setEnabled(true)).rejects.toMatchObject({ code: 'rejected' });
		});
	});

	describe('DX5 II settings', () => {
		const settingWrites = (t: FakeTopping) =>
			t.sent.filter((s) => s.kind === 0x20 && s.command >> 8 === 0x71);

		test('reads every control from the settings block', async () => {
			const { device } = topping('dx5');
			expect(await device.readControls()).toEqual({
				volume: -30,
				mute: 0,
				input: 0,
				output: 3,
				gain: 0,
				lineMode: 0,
				dacFilter: 0,
				balance: 0,
				polarity: 0,
				crossfeed: 2,
				brightness: 1
			});
		});

		test('writes each one-word control as its command and reads it back', async () => {
			const { t, device } = topping('dx5');
			const commands = {
				mute: [0x7103, 1],
				input: [0x7104, 2],
				output: [0x7105, 1],
				gain: [0x7117, 1],
				lineMode: [0x710e, 0],
				dacFilter: [0x710d, 5],
				polarity: [0x711d, 0],
				crossfeed: [0x712b, 2],
				brightness: [0x710a, 0]
			} as const;
			for (const [id, [command, value]] of Object.entries(commands)) {
				t.sent.length = 0;
				expect(await device.writeControl(id, value)).toEqual({ reconnect: false });
				expect(settingWrites(t), id).toEqual([
					{ command, data: value, kind: 0x20, frames: 1, frame: 1 }
				]);
				expect((await device.readControls())[id], id).toBe(value);
			}
		});

		test('volume is attenuation in half dB, or whole dB in the 1 dB step mode', async () => {
			const { t, device } = topping('dx5');
			t.sent.length = 0;
			await device.writeControl('volume', -45.5);
			expect(settingWrites(t).map((s) => [s.command, s.data])).toEqual([[0x7102, 91]]);
			expect((await device.readControls()).volume).toBe(-45.5);
			await device.writeControl('volume', 0);
			expect((await device.readControls()).volume).toBe(0);
			t.dx5Settings[32] = 1;
			t.sent.length = 0;
			await device.writeControl('volume', -45);
			expect(settingWrites(t).map((s) => [s.command, s.data])).toEqual([[0x7102, 45]]);
			expect((await device.readControls()).volume).toBe(-45);
		});

		test('balance is signed tenths of a dB', async () => {
			const { t, device } = topping('dx5');
			t.sent.length = 0;
			await device.writeControl('balance', -0.5);
			expect(settingWrites(t).map((s) => [s.command, s.data])).toEqual([[0x7116, 0xfffffffb]]);
			expect((await device.readControls()).balance).toBe(-0.5);
			await device.writeControl('balance', 9.5);
			expect((await device.readControls()).balance).toBe(9.5);
		});

		test('refuses a volume while a line output is in DAC mode, and sends nothing for it', async () => {
			for (const output of [2, 5, 6]) {
				const { t, device } = topping('dx5');
				t.dx5Settings[19] = 1;
				t.dx5Settings[12] = output;
				await expect(device.writeControl('volume', -20), String(output)).rejects.toMatchObject({
					code: 'rejected'
				});
				expect(settingWrites(t)).toEqual([]);
			}
			const { t, device } = topping('dx5');
			t.dx5Settings[19] = 1;
			t.dx5Settings[12] = 3;
			await device.writeControl('volume', -20);
			expect(t.dx5Settings[9]).toBe(40);
		});

		test('gain is absent on a line-only output', async () => {
			const { t, device } = topping('dx5');
			t.dx5Settings[12] = 2;
			expect((await device.readControls()).gain).toBeNull();
			t.sent.length = 0;
			await expect(device.writeControl('gain', 1)).rejects.toMatchObject({ code: 'unsupported' });
			expect(settingWrites(t)).toEqual([]);
		});

		test('another family has no settings to drive', async () => {
			const t = new FakeTopping('dx1');
			const device = openDevice(
				t,
				{
					handler: 'topping-usb-hid',
					options: { family: 'dx1' },
					controls: [{ id: 'mute', name: 'Mute', kind: 'toggle' }]
				},
				{ sleep: noSleep }
			);
			await expect(device.writeControl('mute', 1)).rejects.toMatchObject({ code: 'unsupported' });
			expect(settingWrites(t)).toEqual([]);
		});
	});
});

describe('AZLA as its web EQ drives it', () => {
	const BASE = 0x35;
	const ON = 0x80000000;
	/** The AZLA-AIM's protocol, which has no options. */
	const AIM: Protocol = { handler: 'ktmicro-kt0210-usb-hid', disconnectOnSave: true };

	/** A KT0210 with `seed` in its registers, answering a write with `flag`. */
	function aim(seed: Record<number, number> = {}, flag = 3) {
		const t = new FakeKt0210(seed);
		t.flag = flag;
		return { t, sent: t.sent, registers: t.registers, writes: () => t.writes };
	}

	const filters: Filter[] = [
		pk(60.5, -3.2, 1.4),
		{ type: 'LSC', freq: 250, gain: 2, q: 0.7 },
		pk(1000, 0, 1.4),
		{ type: 'HSC', freq: 4000, gain: -1.5, q: 0.7 },
		{ type: 'HPQ', freq: 12000, gain: 0, q: 0.707 }
	];

	test('the AIM takes five bands, parks the other ten filters and saves last', async () => {
		// Filter 7 is on at 5 kHz, with bits the app keeps.
		const { t, sent, registers, writes } = aim({ [BASE + 15]: (ON | 0x00a00000 | 50000) >>> 0 });
		const device = openDevice(t, AIM, { sleep: noSleep });
		expect(device.capabilities).toMatchObject({
			writesPreamp: false,
			writesUnsaved: true,
			canEnable: true,
			readsEnabled: true
		});
		expect(await device.push({ filters })).toEqual({ reconnect: true });
		// The parked filter goes off before anything else is written.
		expect(writes()[0]).toEqual([BASE + 15, 0x31, 0x00a00000 | 50000]);
		expect(registers.get(BASE)).toBe((((-32 & 0xffff) << 16) | 1400) >>> 0);
		expect(registers.get(BASE + 1)).toBe((ON | 605) >>> 0);
		// Low shelf is type 3.
		expect(registers.get(BASE + 3)).toBe((ON | (3 << 28) | 2500) >>> 0);
		expect(registers.get(BASE + 15)).toBe(0x00a00000 | 200000);
		expect(registers.get(BASE + 29)).toBe(200000);
		expect(sent.at(-1)).toEqual([0, 0x32, 0]);
		// Every register is read back before the save.
		expect(sent.slice(-31, -1).map(([r, cmd]) => [r, cmd])).toEqual(
			Array.from({ length: 30 }, (_, i) => [BASE + i, 0x21])
		);
		expect((await device.pull()).filters).toEqual(filters);
	});

	test('a second push of the same bands writes nothing, and save: false sends no save', async () => {
		const { t, sent, writes } = aim();
		const device = openDevice(t, AIM, { sleep: noSleep });
		await device.push({ filters });
		sent.length = 0;
		expect(await device.push({ filters, save: false })).toEqual({ reconnect: false });
		expect(writes()).toEqual([]);
		expect(sent.some(([, cmd]) => cmd === 0x32)).toBe(false);
	});

	test('the EQ switch is the filters own: off clears them all, on sets the first five', async () => {
		const { t, registers } = aim();
		const device = openDevice(t, AIM, { sleep: noSleep });
		await device.push({ filters, save: false });
		await device.setEnabled(false);
		expect(await device.eqEnabled()).toBe(false);
		expect((await device.pull()).filters).toEqual([null, null, null, null, null]);
		await device.setEnabled(true);
		expect(await device.eqEnabled()).toBe(true);
		expect((await device.pull()).filters).toEqual(filters);
		expect(registers.get(BASE + 11)! & ON).toBe(0);
	});

	test('a device that fails the identity check, or refuses a write, is not saved to', async () => {
		const other = aim({ 0x15: 0x2a2a2a32 });
		const refused = openDevice(other.t, AIM, { sleep: noSleep });
		await expect(refused.push({ filters })).rejects.toMatchObject({ code: 'unsupported' });
		await expect(refused.pull()).rejects.toMatchObject({ code: 'unsupported' });
		expect(other.writes()).toEqual([]);

		const deaf = aim({}, 0);
		const device = openDevice(deaf.t, AIM, { sleep: noSleep });
		await expect(device.push({ filters })).rejects.toMatchObject({ code: 'rejected' });
		expect(deaf.sent.some(([, cmd]) => cmd === 0x32)).toBe(false);
	});

	test('more than five bands are refused, and the codec round-trips', () => {
		expect(() => ktmicroKt0210Codec.encode({ filters: [...filters, pk(100, 1)] }, {})).toThrow(
			BridgeError
		);
		const frames = ktmicroKt0210Codec.encode({ filters }, {});
		expect(frames).toHaveLength(31);
		expect(ktmicroKt0210Codec.decode(frames, {}).filters).toEqual(filters);
	});

	test('the A500 gets its bands tagged 14 with no pre-gain, then the apply and the save', () => {
		const p = protocol('azla-usb-dac-a500');
		if (p.handler !== 'walkplay-hid') throw new Error('not on walkplay-hid');
		const frames = walkplayHidCodec.encode({ filters: [pk(31, 2), pk(62, -1)] }, p.options ?? {});
		expect(frames.map((f) => [...f.data.slice(0, 2)])).toEqual([
			[1, 9],
			[1, 9],
			[1, 0x0a],
			[1, 1]
		]);
		expect([frames[0]!.data[33], frames[0]!.data[34], frames[0]!.data[35]]).toEqual([2, 0, 14]);
	});

	test('the five-band KT02H20 products halve the frequency and switch on after the bands', () => {
		const p = protocol('azla-smart-dac');
		if (p.handler !== 'ktmicro-usb-hid') throw new Error('not on ktmicro-usb-hid');
		const [a, b] = ktmicroCodec.encode({ filters: [{ ...pk(250, -2), type: 'HSC' }] }, p.options!);
		expect([...a!.data]).toEqual([0x26, 0, 0, 0, 0x57, 0, 0xec, 0xff, 125, 0]);
		expect(b!.data[8]).toBe(8 + 4);
		expect(p.options).toMatchObject({ enableRegister: 0x24, enableLast: true });
		expect(protocol('azla-jyp').options).toMatchObject({
			baseRegister: 0x35,
			enableRegister: 0x34
		});
	});
});
