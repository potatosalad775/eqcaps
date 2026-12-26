// Every codec, under every set of options the profiles' protocols use: what `encode` writes, `decode`
// reads back, for any request on the codec's own wire grid, its end points included; values
// outside the grid are refused, never clamped, and so are a preamp or slot the write doesn't
// carry (D33).

import { FILTER_TYPES, type Filter, type FilterType } from '@potatosalad775/eqcaps-core';
import fc from 'fast-check';
import { describe, expect, test } from 'vitest';
import {
	analyzeCodec,
	wireConstraints,
	guessProtocol,
	HANDLERS,
	isBridgeError,
	KNOWN_HID_VENDORS,
	transportsOf,
	type AnyHandler,
	type Protocol,
	type PushRequest,
	type Transport,
	type WireField,
	type WireGrid
} from '../src/index.ts';
import { biquadQ30 } from '../src/biquad.ts';
import { readI32le, tidyF32 } from '../src/bytes.ts';
import { moondropUsbHidCodec } from '../src/handlers/moondrop-usb-hid.ts';
import { PROTOCOLS } from './data.ts';

/**
 * Each distinct handler and options pair, from the profiles and the vendor guesses. Where a
 * handler tells its codec more than the profile's options, `options` holds that too, with the EQ
 * (SPEC §9.2) or the transport it comes from.
 */
interface Variant {
	handler: string;
	options: object;
	eq?: string;
	kind?: Transport['kind'];
}
const variants = new Map<string, Variant>();
const add = (handler: string, options: object = {}, from: Pick<Variant, 'eq' | 'kind'> = {}) =>
	variants.set(`${handler} ${JSON.stringify(options)}`, { handler, options, ...from });
for (const p of Object.values(PROTOCOLS)) add(p.handler, p.options);
for (const v of KNOWN_HID_VENDORS) add(guessProtocol(v)!.handler, guessProtocol(v)!.options);
// Airoha: the BLE layout, which the handler takes from the transport.
add('airoha', { ble: true }, { kind: 'ble' });
// Walkplay: bands edited in place, which no profile uses yet.
add('walkplay-hid', { editInPlace: true });
// Qudelix: the speaker EQ, which an operation selects (SPEC §9.2), not a profile's options.
add('qudelix-usb-hid');
add('qudelix-usb-hid', { group: 'spk' }, { eq: 'spk' });
add('qudelix-v2-usb-hid');
add('qudelix-v2-usb-hid', { group: 'spk' }, { eq: 'spk' });

function transportFor(kind: Transport['kind']): Transport {
	if (kind !== 'hid')
		return { kind, write: async () => {}, read: async () => null, close: async () => {} };
	return {
		kind,
		vendorId: 0,
		productId: 0,
		productName: '',
		collections: [
			{
				usagePage: 0xff00,
				usage: 1,
				inputReports: [],
				outputReports: [{ reportId: 8, size: 63 }],
				featureReports: [],
				children: []
			}
		],
		sendReport: async () => {},
		sendFeatureReport: async () => {},
		receiveFeatureReport: async () => new Uint8Array(64),
		onInputReport: () => () => {},
		close: async () => {}
	};
}

/**
 * Grid points of `w` within [lo, hi], plus the grid's own end points: a decoder that reads an
 * end of the field as "unset" mustn't advertise it.
 */
function onGrid(w: WireField, lo: number, hi: number): fc.Arbitrary<number> {
	const min = Math.max(w.min, lo);
	const max = Math.min(w.max, hi);
	if (w.step === undefined)
		return fc
			.integer({ min: Math.ceil(min * 100), max: Math.floor(max * 100) })
			.map((k) => k / 100);
	const step = w.step;
	const at = (k: number) => Number((k * step).toPrecision(12));
	return fc.oneof(
		fc.integer({ min: Math.ceil(min / step - 1e-9), max: Math.floor(max / step + 1e-9) }).map(at),
		fc.constantFrom(at(Math.round(w.min / step)), at(Math.round(w.max / step)))
	);
}

const freqs = (wire: WireGrid) =>
	'values' in wire.freq ? fc.constantFrom(...wire.freq.values) : onGrid(wire.freq, 10, 20000);

/**
 * Codecs whose wire holds a band as coefficients alone: a response, not a band. Two bands with
 * one response (a shelf and a peak at 0 dB, a pass filter at any gain) are one write, so what
 * `decode` owes is a request that writes the same frames.
 */
const RESPONSE_ONLY: ReadonlySet<string> = new Set([
	'walkplay-cb1100au-hid',
	'walkplay-cx31993-hid'
]);

const close = (a: number | undefined, b: number | undefined) =>
	a !== undefined && b !== undefined && Math.abs(a - b) <= 1e-6 * Math.max(1, Math.abs(b));

describe.each(
	[...variants.values()].map((v) => [`${v.handler} ${JSON.stringify(v.options)}`, v] as const)
)('%s', (_name, { handler: id, options, eq, kind }) => {
	const handler = HANDLERS[id as keyof typeof HANDLERS] as AnyHandler;
	const { codec } = handler;
	const wire = codec.wire(options);
	const caps = handler.capabilities(transportFor(kind ?? transportsOf(handler)[0]!), options, eq);
	const types = codec.types.filter((t) => !t.startsWith('x-'));

	const filter: fc.Arbitrary<Filter> = fc.record({
		type: fc.constantFrom(...types),
		freq: freqs(wire),
		q: wire.q ? onGrid(wire.q, 0.1, 20) : fc.constant(1),
		gain: onGrid(wire.gain, -20, 20)
	});
	const request: fc.Arbitrary<PushRequest> = fc
		.record({
			filters: caps.bands
				? fc.array(filter, { minLength: caps.bands, maxLength: caps.bands })
				: fc.array(filter, { minLength: 1, maxLength: 10 }),
			preamp: wire.preamp
				? fc.option(onGrid(wire.preamp, -20, 0), { nil: undefined })
				: fc.constant(undefined)
		})
		.map(({ filters, preamp }) => (preamp === undefined ? { filters } : { filters, preamp }));

	const expectFilters = (got: readonly (Filter | null)[], want: readonly Filter[]) => {
		expect(got).toHaveLength(want.length);
		want.forEach((f, i) => {
			const g = got[i]!;
			expect(g.type).toBe(f.type);
			expect(close(g.freq, f.freq), `freq ${g.freq} ≠ ${f.freq}`).toBe(true);
			if (wire.q) expect(close(g.q, f.q), `q ${g.q} ≠ ${f.q}`).toBe(true);
			expect(close(g.gain, f.gain), `gain ${g.gain} ≠ ${f.gain}`).toBe(true);
		});
	};

	test('decode(encode(request)) gives the request back', () => {
		fc.assert(
			fc.property(request, (r) => {
				const frames = codec.encode(r, options);
				const state = codec.decode(frames, options);
				if (RESPONSE_ONLY.has(id)) {
					const filters = state.filters as Filter[];
					expect(codec.encode({ ...r, filters }, options)).toEqual(frames);
				} else expectFilters(state.filters, r.filters);
				if (r.preamp !== undefined) expect(close(state.preamp, r.preamp)).toBe(true);
			}),
			{ numRuns: 50 }
		);
	});

	// Where the handler drives the EQ's channels apart, `decode` gives the right channel where it
	// differs from the left; left out, it is the left's.
	const apart = caps.perChannel;
	if (apart) {
		test('decode(encode(request)) gives both channels back', () => {
			fc.assert(
				fc.property(request, request, (r, right) => {
					const state = codec.decode(codec.encode({ ...r, right }, options), options);
					expectFilters(state.filters, r.filters);
					const back = state.right ?? state;
					expectFilters(back.filters, right.filters);
					const preamp = right.preamp ?? r.preamp;
					if (preamp !== undefined) expect(close(back.preamp, preamp)).toBe(true);
				}),
				{ numRuns: 50 }
			);
		});
	}

	const base = (): Filter => ({
		type: types[0]!,
		freq: 'values' in wire.freq ? wire.freq.values[0]! : 1000,
		q: 1,
		gain: 0
	});
	const write = (f: Filter) =>
		codec.encode(
			{ filters: Array.from({ length: caps.bands ?? 1 }, (_, i) => (i === 0 ? f : base())) },
			options
		);
	const refused = (f: Filter, code: string) => {
		try {
			write(f);
		} catch (e) {
			return isBridgeError(e, code as never);
		}
		return false;
	};

	test('a value outside the wire is refused, not clamped', () => {
		// Past the last grid point; a float field's range is the float range.
		const over = (w: WireField) => (w.step === undefined ? w.max * 2 : w.max + w.step);
		expect(refused({ ...base(), gain: over(wire.gain) }, 'unrepresentable')).toBe(true);
		const freq = 'values' in wire.freq ? 1001.5 : over(wire.freq);
		expect(refused({ ...base(), freq }, 'unrepresentable')).toBe(true);
	});

	test('a preamp or slot the write does not carry is refused', () => {
		const filters = Array.from({ length: caps.bands ?? 1 }, base);
		const refusedWith = (extra: Partial<PushRequest>) => {
			try {
				codec.encode({ filters, ...extra }, options);
			} catch (e) {
				return isBridgeError(e, 'invalid-request');
			}
			return false;
		};
		if (!wire.preamp) expect(refusedWith({ preamp: 0 })).toBe(true);
		if (!caps.writesSlot) expect(refusedWith({ slot: 0 })).toBe(true);
	});

	const missing = (FILTER_TYPES as readonly FilterType[]).filter((t) => !codec.types.includes(t));
	test.skipIf(missing.length === 0)('a type without a wire code is refused', () => {
		expect(refused({ ...base(), type: missing[0]! }, 'unsupported-type')).toBe(true);
	});

	test('the wire limits as constraints: a band count one write carries, the analysis otherwise', () => {
		const protocol = { handler: id, options } as Protocol;
		const analysis = analyzeCodec(protocol);
		const c = wireConstraints(protocol);
		expect(c.bandCount).toBeGreaterThanOrEqual(analysis.bands.min);
		expect(c.bandCount).toBeLessThanOrEqual(analysis.bands.max);
		expect(wireConstraints(protocol, 1000).bandCount).toBe(analysis.bands.max);
		expect(wireConstraints(protocol, 0).bandCount).toBe(analysis.bands.min);
		expect(() =>
			codec.encode({ filters: Array.from({ length: c.bandCount }, base) }, options)
		).not.toThrow();
		expect(c.types).toEqual(codec.types.filter((t) => !t.startsWith('x-')));
		expect([c.freq, c.q, c.gain]).toEqual([analysis.freq, analysis.q, analysis.gain]);
		expect(c.preamp).toEqual(
			analysis.preamp ? { mode: 'manual', gain: analysis.preamp } : { mode: 'unknown' }
		);
	});

	test('the offline analysis agrees with the codec', () => {
		const analysis = analyzeCodec({ handler: id, options } as Protocol);
		expect(analysis.types).toEqual(codec.types);
		if (caps.bands !== undefined) expect(analysis.bands.max).toBe(caps.bands);
		const { min, max } = analysis.bands;
		expect(min).toBeGreaterThanOrEqual(1);
		expect(() =>
			codec.encode({ filters: Array.from({ length: min }, base) }, options)
		).not.toThrow();
		expect(() =>
			codec.encode({ filters: Array.from({ length: max }, base) }, options)
		).not.toThrow();
		// Every bound of every domain is a value the wire writes and reads back as itself. Where the
		// wire holds a response, only a band that isn't flat has a frequency and Q to read back.
		const gain = RESPONSE_ONLY.has(id) ? 6 : 0;
		for (const field of ['freq', 'q', 'gain'] as const) {
			const d = analysis[field];
			if (!d) continue;
			const ends =
				'values' in d ? [d.values[0]!, d.values.at(-1)!] : 'min' in d ? [d.min, d.max] : [];
			for (const v of ends) {
				const filters = Array.from({ length: min }, (_, i) =>
					i === 0 ? { ...base(), gain, [field]: v } : base()
				);
				const back = codec.decode(codec.encode({ filters }, options), options).filters[0]!;
				expect(close(back[field], v), `${field} ${v} reads back as ${back[field]}`).toBe(true);
			}
		}
	});
});

describe('tidyF32', () => {
	test('gives back the float32 it was given, as its shortest decimal', () => {
		fc.assert(
			fc.property(fc.float({ noNaN: true, noDefaultInfinity: true }), (v) => {
				expect(Math.fround(tidyF32(v))).toBe(v === 0 ? 0 : v);
			})
		);
		expect(tidyF32(Math.fround(0.71))).toBe(0.71);
		// Recorded from Fosi's web app: 7 digits made this 11094.76, another float32.
		expect(tidyF32(11094.7578125)).toBe(11094.758);
	});
});

describe('Moondrop coefficients', () => {
	/** The five Q2.30 coefficients of a band frame (bytes 7–26), as numbers. */
	const coefficients = (type: Filter['type'], gain = 6) => {
		const [, frame] = moondropUsbHidCodec.encode(
			{ filters: [{ type, freq: 1000, q: 0.7, gain }] },
			{}
		);
		const data = frame!.data;
		return Array.from({ length: 5 }, (_, i) => readI32le(data, 7 + 4 * i) / 2 ** 30);
	};
	/** H(z) at z = 1 and z = -1, from [b0, b1, b2, −a1, −a2]. */
	const dc = ([b0, b1, b2, na1, na2]: number[]) => (b0! + b1! + b2!) / (1 - na1! - na2!);
	const nyquist = ([b0, b1, b2, na1, na2]: number[]) => (b0! - b1! + b2!) / (1 + na1! - na2!);

	test('a low-pass is the RBJ low-pass: unity at DC, silent at Nyquist, whatever the gain', () => {
		const lpq = coefficients('LPQ');
		expect(lpq).not.toEqual(coefficients('PK'));
		expect(dc(lpq)).toBeCloseTo(1, 4);
		expect(nyquist(lpq)).toBeCloseTo(0, 4);
		expect(coefficients('LPQ', -9)).toEqual(lpq);
	});

	test('a high-pass is the RBJ high-pass: silent at DC, unity at Nyquist', () => {
		const hpq = coefficients('HPQ');
		expect(dc(hpq)).toBeCloseTo(0, 4);
		expect(nyquist(hpq)).toBeCloseTo(1, 4);
		expect(hpq).not.toEqual(coefficients('PK'));
	});

	test('shelves take Q as the slope, and wrap where Q2.30 ends', () => {
		const at = (type: Filter['type']) => biquadQ30(type, 1000, 6, 0.7, 96000);
		for (const type of ['PK', 'LSC', 'HSC'] as const) {
			// As the frame carries them: a shelf's b1 can pass the Q2.30 range, and wraps.
			expect(coefficients(type)).toEqual(at(type).map((c) => (c | 0) / 2 ** 30));
		}
	});
});

describe('Walkplay coefficients', () => {
	/** Bytes 7–26 of the band frames Walkplay's web app wrote for a SchemeNo11 device, 2026-12-24. */
	const APP: [Filter['type'], number, number, number, string][] = [
		['PK', 1000, 8, 10, '7e3f5140f7259180019a633f09da6e7f81264bc0'],
		['LSC', 200, 0.5, 6, '462e3b40257c1f81ee43a93ed87ee17ec9881cc1'],
		['LPQ', 1000, 0.7, 0, 'c3c1100085832100c3c11000dc7c067a197cb6c5'],
		['HPQ', 100, 0.7, 0, '5996b33f4ed398805996b33f47d3667fe47998c0'],
		['PK', 4000, 0.1, 10, '97e0497a024070b89c1fcccffebf8f47cdffe9f5'],
		['LSC', 105, 0.7, -6, '8ffbe03fc14bd48004444b3fe96e2b7f187bd3c0'],
		['LPQ', 8000, 2, 6, 'c092cf037f259f07c092cf0373d188628ee338ce'],
		['HPQ', 30, 5, -6, '92c4fc3fdc76068092c4fc3f0f81f97fc66e06c0'],
		['PK', 8000, 0.1, 10, '7e85dd904ca2ecd1149856a4b45d132e6fe2cb0a'],
		['LSC', 200, 0.1, 10, 'e9ae64401ad1038102749c3e6be0fd7e9a8e00c1'],
		['LPQ', 20, 0.1, 0, 'c901000092030000c901000092e62a7f4a12d5c0'],
		['HPQ', 20000, 10, 0, 'da256d264cb425b3da256d26d5409a1f6ca9e5c5'],
		['PK', 16000, 0.1, 10, 'a25119a2214a5eed1c1a2a83dfb5a1124394bc1a'],
		['LSC', 200, 10, -10, '84ee9b3ff6aec8810ff19c3e2ba2357e8f71c5c1'],
		['LPQ', 20000, 10, 10, '7005a016e00a402d7005a016d5409a1f6ca9e5c5'],
		['HPQ', 20, 0.1, -10, '1275953fdc15d5801275953f92e62a7f4a12d5c0'],
		['PK', 20, 10, -10, '3eb2fe3f68d70380897dfd3f9828fc7f38d003c0'],
		['LSC', 1000, 1, 3, '9fe19140a71b12865aa0ab399e84f9794c1ecec5'],
		['LPQ', 500, 1.234, 2.55, '265404004da8080026540400f2f3417e74bbacc1'],
		['HPQ', 333, 0.333, 0, '0ffbf63de30912840ffbf63d8a31ea7b50450ec4'],
		['LSC', 60, 3, -3.3, '8250f63f56f16f8077f3993f5902907fb5af6fc0'],
		['LPQ', 12345, 0.55, 0, '1db0f7053b60ef0b1db0f70565aa5e352595c2f2'],
		['HPQ', 4321, 3.21, 1, '06a51d3cf5b5c48706a51d3ca58dcb758ff954c5'],
		['PK', 20, 0.1, 10, '1ae9814056307880b9ed053faacf877f2d2978c0'],
		['LSC', 19999, 8, 10, '4cd2ba68f10da9023fb5650b638ff325c9157cf4'],
		['LPQ', 20000, 10, -10, '7005a016e00a402d7005a016d5409a1f6ca9e5c5'],
		['HPQ', 20, 0.1, 10, '1275953fdc15d5801275953f92e62a7f4a12d5c0'],
		['PK', 16000, 0.5, -10, '649d77250fb2cde67dfeec0cf14d32191f649b0d'],
		['LSC', 20000, 0.7, 10, '1962bb682315ab022bca650b0372f225e35a7cf4'],
		['LPQ', 1000, 1, 10, 'fafb1000f5f72100fafb1000216eae7bf6a10dc4'],
		['HPQ', 1000, 1, 10, '0b33e83dea992f840b33e83d216eae7bf6a10dc4']
	];
	const written = (filter: Filter) => {
		const [frame] = HANDLERS['walkplay-hid'].codec.encode({ filters: [filter] }, {});
		return Buffer.from(frame!.data.subarray(7, 27)).toString('hex');
	};

	/** The Q that gives a shelf the slope 0.8, which the app sends whatever the band's Q. */
	const slopeQ = (gain: number) => {
		const A = 10 ** (gain / 40);
		return 1 / Math.sqrt((A + 1 / A) * (1 / 0.8 - 1) + 2);
	};

	test.each(APP)('%s %d Hz, Q %d, %d dB are the app’s', (type, freq, q, gain, bytes) => {
		expect(written({ type, freq, q: type === 'LSC' ? slopeQ(gain) : q, gain })).toBe(bytes);
	});

	test('a low shelf’s Q reaches its coefficients, unlike in the app', () => {
		const shelf = (q: number) => written({ type: 'LSC', freq: 200, q, gain: 10 });
		expect(shelf(8)).not.toBe(shelf(0.5));
	});

	test('no low shelf goes out as zeros, which mute a Protocol Micro', () => {
		for (const gain of [-15, 15]) {
			for (const q of [0.1015625, 3.6, 10]) {
				expect(written({ type: 'LSC', freq: 200, q, gain })).not.toBe('00'.repeat(20));
			}
		}
	});
});
