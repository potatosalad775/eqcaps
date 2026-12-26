// A KT0210 as AZLA's web EQ finds one: the four registers it checks before it trusts the device,
// and 30 band registers that answer a read with what was last written.

import type { HidTransport } from '../src/index.ts';

const u32 = (d: ArrayLike<number>, i: number) =>
	(d[i]! | (d[i + 1]! << 8) | (d[i + 2]! << 16) | (d[i + 3]! << 24)) >>> 0;
const le = (v: number) => [v & 255, (v >>> 8) & 255, (v >>> 16) & 255, (v >>> 24) & 255];

export class FakeKt0210 implements HidTransport {
	readonly kind = 'hid' as const;
	readonly vendorId = 0x31b2;
	readonly productId = 0x0010;
	readonly productName = 'AZLA-AIM';
	readonly collections = [];
	readonly registers = new Map<number, number>([
		[0x00, 0x12345678],
		[0x01, 1],
		[0x15, 0x2a2a2a31],
		[0x18, 1]
	]);
	/** [register, command, value] of every report sent. */
	readonly sent: [number, number, number][] = [];
	/** What a write is answered with: 3 when it took. */
	flag = 3;
	private readonly listeners = new Set<(reportId: number, data: Uint8Array) => void>();

	constructor(seed: Record<number, number> = {}) {
		for (const [register, value] of Object.entries(seed)) this.registers.set(+register, value);
	}

	/** How many reports were sent. */
	get count() {
		return this.sent.length;
	}

	/** The reports that wrote a register. */
	get writes() {
		return this.sent.filter(([, cmd]) => cmd === 0x31);
	}

	async sendReport(_id: number, d: Uint8Array) {
		const [register, cmd, value] = [u32(d, 0), d[4]!, u32(d, 6)];
		this.sent.push([register, cmd, value]);
		// Nothing answers the save.
		if (cmd === 0x32) return;
		if (cmd === 0x31 && this.flag === 3) this.registers.set(register, value);
		const answer = cmd === 0x21 ? (this.registers.get(register) ?? 0) : this.flag;
		const report = Uint8Array.from([...le(register), cmd, 0, ...le(answer)]);
		queueMicrotask(() => this.listeners.forEach((l) => l(0x4b, report)));
	}
	async sendFeatureReport() {}
	receiveFeatureReport = async () => new Uint8Array(64);
	onInputReport(listener: (reportId: number, data: Uint8Array) => void) {
		this.listeners.add(listener);
		return () => void this.listeners.delete(listener);
	}
	close = async () => {};
}
