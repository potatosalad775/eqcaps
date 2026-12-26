// A Walkplay device as NICEHCK's web app (app.nicehck.cn) talks to it, simulated from what the app
// sends and expects back, for handler and recording tests.

import type { HidTransport } from '../src/index.ts';

const READ = 0x80;
const WRITE = 0x01;

/** Controls held as one byte, by command. */
const BYTE_CONTROLS: Record<number, string> = {
	0x11: 'dacFilter',
	0x19: 'gainLevel',
	0x1d: 'workMode',
	0x85: 'volume',
	0x32: 'dre'
};

const s16 = (d: ArrayLike<number>, i: number) => (((d[i]! | (d[i + 1]! << 8)) << 16) >> 16) / 256;
const le16 = (db: number) => {
	const v = Math.round(db * 256) & 0xffff;
	return [v & 0xff, v >> 8];
};

/**
 * Every request is an output report 0x4B; every answer an input report 0x4B that repeats
 * [0x80, cmd]. Band answers carry the band at bytes 27–33, the pre-gain at 34 and the preset at 35,
 * as the app parses them, and the coefficients last written to it at 7–26, or zeros. `stuck`
 * ignores writes to that control.
 *
 * As the PureAural does, requests and answers share one buffer, and an answer overwrites only the
 * bytes it fills: the firmware leaves byte 2 and ends without a NUL, a 0x16 answer leaves byte 4.
 */
export class FakeWalkplay implements HidTransport {
	readonly kind = 'hid' as const;
	readonly vendorId = 0x3302;
	readonly productId = 0x4322;
	readonly productName = 'NICEHCK PureAural';
	readonly collections = [];
	/** [op, cmd] of every request: op 0x80 reads, 0x01 writes. */
	readonly sent: [number, number][] = [];
	firmware = '1.0.3';
	preamp = -2;
	values: Record<string, number> = {
		dacFilter: 2,
		gainLevel: 1,
		workMode: 0,
		volume: 60,
		micGain: 3,
		leftGain: 0,
		rightGain: -4,
		/** As the device holds it: 0 on, 1 off. */
		dre: 0
	};
	stuck?: string;
	/** Drops the next report, as a PureAural idle for some minutes did. */
	asleep = false;
	/**
	 * How many requests it drops after a write with this command, as the PureAural does while busy
	 * (after a work mode switch, 0x1D, and after [1,0x04]).
	 */
	busyAfter: Record<number, number> = {};
	private dropping = 0;
	/** Answers the next read of a control written with its old value, once. */
	lagging = false;
	private stale: [id: string, value: number] | undefined;
	/** Band index → [freq, q, gain, type code, preset]. */
	readonly bands = new Map<number, [number, number, number, number, number]>([
		[0, [100, 0.75, 3.5, 2, 1]],
		[1, [3000, 2, -1.25, 2, 1]]
	]);
	/** Band index → bytes 7–26 of its last write. */
	readonly coefficients = new Map<number, Uint8Array>();
	private readonly listeners = new Set<(reportId: number, data: Uint8Array) => void>();

	private readonly buffer = new Uint8Array(63);

	/** How many reports it has been sent. */
	get count() {
		return this.sent.length;
	}

	/** An answer; an undefined byte is left as it was in the buffer. */
	private reply(...data: (number | undefined)[]) {
		data.forEach((b, i) => {
			if (b !== undefined) this.buffer[i] = b;
		});
		for (const l of [...this.listeners]) l(0x4b, Uint8Array.from(this.buffer));
	}

	private band(i: number) {
		const [freq, q, gain, type, preset] = this.bands.get(i) ?? [0, 0, 0, 2, 0];
		const d = new Array(36).fill(0);
		d.splice(0, 5, READ, 0x09, 0, 0, i);
		d.splice(7, 20, ...(this.coefficients.get(i) ?? new Uint8Array(20)));
		d.splice(
			27,
			9,
			freq & 0xff,
			freq >> 8,
			...le16(q),
			...le16(gain),
			type,
			this.preamp & 0xff,
			preset
		);
		return d;
	}

	private handle(d: Uint8Array) {
		const [op, cmd] = [d[0]!, d[1]!];
		this.sent.push([op, cmd]);
		if (this.asleep) {
			this.asleep = false;
			return;
		}
		if (this.dropping > 0) {
			this.dropping--;
			return;
		}
		if (op === WRITE) this.dropping = this.busyAfter[cmd] ?? 0;
		this.buffer.set(d.subarray(0, this.buffer.length));
		const control = BYTE_CONTROLS[cmd];
		if (op === READ && this.stale) {
			const [id, value] = this.stale;
			this.stale = undefined;
			if (id === control) return this.reply(READ, cmd, 1, value);
		}
		if (op === READ) {
			if (control) return this.reply(READ, cmd, 1, this.values[control]!);
			switch (cmd) {
				case 0x0c:
					return this.reply(READ, cmd, undefined, ...Buffer.from(this.firmware));
				case 0x09:
					return this.reply(...this.band(d[4]!));
				case 0x03:
					return this.reply(READ, cmd, 2, ...le16(this.preamp));
				case 0x02:
					return this.reply(READ, cmd, 2, ...le16(this.values.micGain!));
				case 0x16: {
					const id = d[3] === 0 ? 'leftGain' : 'rightGain';
					return this.reply(READ, cmd, 4, d[3]!, undefined, le16(this.values[id]!)[1]);
				}
			}
			return;
		}
		if (op !== WRITE) return;
		const set = (id: string, value: number) => {
			if (this.lagging) this.stale = [id, this.values[id]!];
			if (this.stuck !== id) this.values[id] = value;
		};
		if (control) return set(control, d[3]!);
		switch (cmd) {
			case 0x09:
				if (this.stuck === 'band') return;
				this.coefficients.set(d[4]!, d.slice(7, 27));
				this.bands.set(d[4]!, [d[27]! | (d[28]! << 8), s16(d, 29), s16(d, 31), d[33]!, d[35]!]);
				return;
			case 0x03:
				this.preamp = Math.round(s16(d, 3));
				return;
			case 0x02:
				return set('micGain', s16(d, 3));
			case 0x16:
				return set(d[3] === 0 ? 'leftGain' : 'rightGain', s16(d, 4));
		}
	}

	async sendReport(reportId: number, data: Uint8Array) {
		if (reportId === 0x4b) this.handle(data);
	}
	async sendFeatureReport() {}
	async receiveFeatureReport() {
		return new Uint8Array(63);
	}
	onInputReport(listener: (reportId: number, data: Uint8Array) => void) {
		this.listeners.add(listener);
		return () => void this.listeners.delete(listener);
	}
	async close() {}
}

/** The coefficients of a peaking band at 0 dB, designed for 96 kHz: [b0, b1, b2, −a1, −a2], Q2.30. */
function flat(freq: number, q: number) {
	const w = (2 * Math.PI * freq) / 96000;
	const alpha = Math.sin(w) / (2 * q);
	const b1 = (-2 * Math.cos(w)) / (1 + alpha);
	const b2 = (1 - alpha) / (1 + alpha);
	const q30 = Int32Array.from([1, b1, b2, -b1, -b2], (c) => Math.round(c * 2 ** 30));
	return new Uint8Array(q30.buffer);
}

/** The chip id a SpaceTouch SPV4040B answers. */
export const SPV4040B = 0x49014080;

/**
 * A SpaceTouch SPV4040B as Kiwi Ears' web EQ talks to it, simulated from what the app sends and
 * expects back: a band is a block of 33 bytes, answered as it was written, and the pre-gain is
 * s16 ×256 dB. It starts with the app's defaults. `sent` holds each write whole.
 */
export class FakeSpv implements HidTransport {
	readonly kind = 'hid' as const;
	readonly vendorId = 0x0666;
	readonly productId = 0x0999;
	readonly productName = 'USB Audio';
	readonly collections = [];
	chip = SPV4040B;
	gain: [number, number] = [0, 0];
	/** Ignores band writes. */
	stuck = false;
	readonly requests: Uint8Array[] = [];
	readonly blocks: Uint8Array[];
	private readonly listeners = new Set<(reportId: number, data: Uint8Array) => void>();

	constructor() {
		this.blocks = [31, 62, 125, 250, 500, 1000, 2000, 4000].map((freq, i) => {
			const b = new Uint8Array(33);
			// Bytes the app never touches, set so that a write that drops them shows.
			b.set([0, i, 0, 0]);
			b.set(flat(freq, 0.75), 4);
			b.set([freq & 0xff, freq >> 8, ...le16(0.75), ...le16(0), 2, 0xfd, 7], 24);
			return b;
		});
	}

	/** The writes, in order. */
	get writes() {
		return this.requests.filter((d) => d[0] === WRITE);
	}
	/** How many reports it has been sent. */
	get count() {
		return this.requests.length;
	}

	async sendReport(_reportId: number, data: Uint8Array) {
		const d = Uint8Array.from(data);
		this.requests.push(d);
		const cmd = d[1]!;
		if (d[0] === WRITE) {
			if (cmd === 0x09 && !this.stuck) this.blocks[d[4]!] = d.slice(3, 36);
			if (cmd === 0x03) this.gain = [d[3]!, d[4]!];
			return;
		}
		const answer = new Uint8Array(63);
		answer.set([READ, cmd]);
		if (cmd === 0x0e) {
			answer.set(
				[0, 8, 16, 24].map((n) => (this.chip >>> n) & 0xff),
				3
			);
		} else if (cmd === 0x0c) answer.set(Buffer.from('0.2'), 3);
		else if (cmd === 0x03) answer.set(this.gain, 3);
		else if (cmd === 0x09) answer.set(this.blocks[d[4]!]!, 3);
		else return;
		for (const l of [...this.listeners]) l(0x4b, answer);
	}
	async sendFeatureReport() {}
	async receiveFeatureReport() {
		return new Uint8Array(63);
	}
	onInputReport(listener: (reportId: number, data: Uint8Array) => void) {
		this.listeners.add(listener);
		return () => void this.listeners.delete(listener);
	}
	async close() {}
}
