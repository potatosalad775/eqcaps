// The EQs a device test sends, made from what the profile says the device takes: the engine's
// `plan` turns a value past a limit into the limit.

import {
	plan,
	resolveSlot,
	usesGain,
	type Filter,
	type FilterType,
	type PlanWrite,
	type Profile
} from '@potatosalad775/eqcaps-core';
import type { PullResult, WireField, WireGrid } from '@potatosalad775/eqcaps-device-bridge';

/** Past any limit, for the lowest and the highest value a profile takes. */
const [LOWEST, HIGHEST] = [1e-3, 1e6];

export interface TestEq {
	id: string;
	write: PlanWrite;
	/** The type a sound check is about. */
	type?: FilterType;
}

/** Every type a slot of the profile takes, in the profile's order. */
export function typesOf(profile: Profile): FilterType[] {
	const slots = Array.from({ length: profile.bandCount ?? 1 }, (_, i) => resolveSlot(profile, i));
	return [...new Set(slots.flatMap((s) => s.types))];
}

const filter = (type: FilterType, freq: number, gain: number, q: number): Filter => ({
	type,
	freq,
	gain,
	q
});

/** What `wanted` writes. The preamp goes out only where it was read, and so can be put back. */
export function written(
	profile: Profile,
	filters: readonly Filter[],
	preamp: number,
	writesPreamp: boolean
): PlanWrite {
	return plan(profile, { filters, preamp }, { writesPreamp }).write;
}

/**
 * Two EQs that go through every band, type and limit, to be read back. One band boosts by the most
 * the device takes, a narrow one under the lowest preamp; every high shelf cuts, since Walkplay's
 * coefficients can't hold a boosted one and a device that filters by them would play it far too
 * loud.
 */
export function readBackEqs(profile: Profile, writesPreamp: boolean): TestEq[] {
	const n = profile.bandCount ?? 10;
	const types = typesOf(profile);
	const at = (i: number) => 40 * 350 ** (i / Math.max(1, n - 1));
	const spread = Array.from({ length: n }, (_, i) => {
		const type = types[i % types.length]!;
		const gain = type === 'HSC' || i % 2 ? -(2 + (i % 5) * 0.9) : 1 + (i % 3) * 0.7;
		return filter(type, at(i), gain, [0.7, 1.3, 2.1, 3.4][i % 4]!);
	});
	const boosted = Math.floor(n / 2);
	const steady = types.includes('PK') ? 'PK' : types[0]!;
	const limits = Array.from({ length: n }, (_, i) =>
		i === boosted
			? filter(steady, 1000, HIGHEST, HIGHEST)
			: filter(steady, i < boosted ? LOWEST : HIGHEST, -HIGHEST, i % 2 ? HIGHEST : LOWEST)
	);
	return [
		{ id: 'spread', write: written(profile, spread, -3, writesPreamp) },
		{ id: 'limits', write: written(profile, limits, -HIGHEST, writesPreamp) }
	];
}

/** One filter of each type whose sound is known, against a flat EQ. */
export function soundEqs(profile: Profile, writesPreamp: boolean): TestEq[] {
	const wanted: [Filter, number][] = [
		// With the preamp down, so its level is heard too.
		[filter('PK', 1000, 6, 2), -6],
		[filter('LSC', 200, 6, 2), 0],
		[filter('HSC', 4000, 6, 2), 0],
		[filter('LPQ', 4000, 0, 2), 0],
		[filter('HPQ', 200, 0, 2), 0]
	];
	return wanted.flatMap(([f, preamp]) => {
		const write = written(profile, [f], preamp, writesPreamp);
		// Without a slot for the type, the plan writes another or none.
		const taken = write.filters.some((x) => x.type === f.type && (!usesGain(f.type) || x.gain));
		return taken ? [{ id: `sound-${f.type}`, write, type: f.type }] : [];
	});
}

/** A value that came back other than it was sent. */
export interface Difference {
	/** From 1; left out for the preamp. */
	band?: number;
	/** `band` where the device holds none there. */
	field: 'band' | 'type' | 'freq' | 'q' | 'gain' | 'preamp';
	sent?: number | FilterType;
	held?: number | FilterType;
	/** Of a device that holds its channels apart. */
	right?: true;
}

/** Half a wire step, or a thousandth where the wire has none. */
const slack = (wire: WireField | { values: readonly number[] } | undefined, sent: number) =>
	(wire && 'step' in wire && wire.step ? wire.step / 2 : Math.abs(sent) / 1000) + 1e-6;

export function differences(sent: PlanWrite, held: PullResult, wire: WireGrid): Difference[] {
	const channel = (h: Pick<PullResult, 'filters' | 'preamp'>, mark: { right?: true }) => {
		const out: Difference[] = [];
		const number = (
			field: 'freq' | 'q' | 'gain' | 'preamp',
			a: number,
			b: number,
			band?: number
		) => {
			if (Math.abs(a - b) <= slack(wire[field], a)) return;
			out.push({ ...(band ? { band } : {}), field, sent: a, held: b, ...mark });
		};
		sent.filters.forEach((s, i) => {
			const got = h.filters[i];
			// A device may hold a band that does nothing as off.
			const idle = usesGain(s.type) && s.gain === 0;
			if (!got) {
				if (!idle) out.push({ band: i + 1, field: 'band', ...mark });
				return;
			}
			if (idle && got.gain === 0 && usesGain(got.type)) return;
			if (got.type !== s.type) {
				out.push({ band: i + 1, field: 'type', sent: s.type, held: got.type, ...mark });
			}
			number('freq', s.freq, got.freq, i + 1);
			if (wire.q) number('q', s.q, got.q, i + 1);
			if (usesGain(s.type)) number('gain', s.gain, got.gain, i + 1);
		});
		if (sent.preamp !== undefined && h.preamp !== undefined) {
			number('preamp', sent.preamp, h.preamp);
		}
		return out;
	};
	return [...channel(held, {}), ...(held.right ? channel(held.right, { right: true }) : [])];
}
