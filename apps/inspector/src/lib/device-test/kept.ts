// The user's own EQ, kept while a device test writes others: read before the first write, put back
// after the last, and kept in this browser in between, in case the test never gets that far.

import { complete, type Filter, type Profile } from '@potatosalad775/eqcaps-core';
import type {
	BridgeDevice,
	DeviceIdentity,
	PullResult,
	PushRequest
} from '@potatosalad775/eqcaps-device-bridge';

export interface KeptEq {
	held: PullResult;
	/** The preset the device played, where it says. */
	slot: number | null;
}

/** Why a device can't be tested as it is set up now, in words for the user. */
export class NotReady extends Error {}

/** Reads the EQ to put back, and refuses a device whose own couldn't be. */
export async function keep(device: BridgeDevice): Promise<KeptEq> {
	const { slots, readsCurrentSlot, readsEnabled, writesSlot, writesTo } = device.capabilities;
	const slot = readsCurrentSlot ? await device.currentSlot() : null;
	const off =
		(readsEnabled && (await device.eqEnabled()) === false) ||
		(readsCurrentSlot && slot === null && slots.some((s) => s.bypass));
	if (off) throw new NotReady('The device’s EQ is off. Turn it on, then test again.');
	const playing = slots.find((s) => s.id === slot);
	const marked = slots.some((s) => s.writable);
	const elsewhere =
		// A preset the data doesn't list, where a write goes to one of its own.
		(!writesSlot && slots.length > 0 && !playing) || (writesTo !== undefined && slot !== writesTo);
	if (slot !== null && ((marked && !playing?.writable) || elsewhere)) {
		const own = slots.filter((s) => s.writable).map((s) => s.name);
		throw new NotReady(
			`The device is playing ${playing ? `its built-in “${playing.name}”` : 'a built-in'} preset. Switch it to ${own.length ? own.slice(0, 3).join(' or ') : 'its custom preset'}, then test again.`
		);
	}
	if (!readsCurrentSlot && slots.length > 1) {
		throw new NotReady(
			'This device doesn’t say which of its presets is playing, so the test couldn’t put yours back.'
		);
	}
	return { held: await device.pull(), slot };
}

/** What every write of a test carries: the preset playing, and no save where that is possible. */
export function writeOptions(
	device: BridgeDevice,
	{ slot }: KeptEq
): Pick<PushRequest, 'slot' | 'save'> {
	const { writesSlot, writesUnsaved } = device.capabilities;
	return {
		...(writesSlot && slot !== null ? { slot } : {}),
		...(writesUnsaved ? { save: false } : {})
	};
}

const flat: Filter = { type: 'PK', freq: 1000, gain: 0, q: 1 };

/** The write that puts `kept` back. A band the device held as off goes out flat. */
export function restoreRequest(device: BridgeDevice, profile: Profile, kept: KeptEq): PushRequest {
	const { held } = kept;
	const filled = (filters: readonly (Filter | null)[]) => {
		if (!filters.includes(null)) return filters as Filter[];
		const fillers = complete(profile, filters).filters;
		return filters.map((f, i) => f ?? fillers[i] ?? flat);
	};
	const { writesPreamp, writesCoefficients, perChannel } = device.capabilities;
	const preamp = (x: number | undefined) => (writesPreamp && x !== undefined ? { preamp: x } : {});
	return {
		...writeOptions(device, kept),
		filters: filled(held.filters),
		...preamp(held.preamp),
		...(perChannel && held.right
			? { right: { filters: filled(held.right.filters), ...preamp(held.right.preamp) } }
			: {}),
		...(writesCoefficients && held.coefficients
			? {
					coefficients: {
						...held.coefficients,
						bands: held.coefficients.bands.map((b, i) => (held.filters[i] ? b : [1, 0, 0, 0, 0]))
					}
				}
			: {})
	};
}

type Channel = Pick<PullResult, 'filters' | 'preamp' | 'coefficients'>;

/** Whether the device holds `kept` again. A band that was off may have come back flat. */
export function isBack({ held }: KeptEq, now: PullResult): boolean {
	// As text, where a 0 and a −0 are the same.
	const band = (c: Channel, i: number) => {
		const f = c.filters[i];
		return JSON.stringify([f?.type, f?.freq, f?.q, f?.gain, c.coefficients?.bands[i]]);
	};
	const channel = (a: Channel, b: Channel | undefined) =>
		b !== undefined &&
		a.preamp === b.preamp &&
		a.filters.every((f, i) => (f ? band(a, i) === band(b, i) : !b.filters[i]?.gain));
	return channel(held, now) && (!held.right || channel(held.right, now.right));
}

const KEY = 'eqcaps-inspector:kept-eq';

interface Stored extends KeptEq {
	identity: DeviceIdentity;
	handler: string;
}

type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

/** Keeps the EQ in this browser until `forgetEq`. Throws if it can't: a test then doesn't start. */
export function storeEq(device: BridgeDevice, kept: KeptEq, store: Store = localStorage): void {
	const { identity, protocol } = device;
	store.setItem(KEY, JSON.stringify({ ...kept, identity, handler: protocol.handler }));
}

export function forgetEq(store: Store = localStorage): void {
	store.removeItem(KEY);
}

/** The EQ a test that never finished left behind for this device; null without one. */
export function storedEq(
	device: Pick<BridgeDevice, 'identity' | 'protocol'>,
	store: Store = localStorage
): KeptEq | null {
	try {
		const kept = JSON.parse(store.getItem(KEY) ?? 'null') as Stored | null;
		if (!kept || kept.handler !== device.protocol.handler) return null;
		if (JSON.stringify(kept.identity) !== JSON.stringify(device.identity)) return null;
		return { held: kept.held, slot: kept.slot };
	} catch {
		return null;
	}
}
