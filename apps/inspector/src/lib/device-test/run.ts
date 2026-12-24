// The device test (D58), the one place the inspector writes to a device (D40): it keeps the user's
// EQ, sends test EQs and reads each back, listens to some of them where the device's output is
// wired to an input, and puts the user's EQ back, whatever happened in between.

import type { FilterType, PlanWrite, Profile } from '@potatosalad775/eqcaps-core';
import {
	isBridgeError,
	type BridgeDevice,
	type PullResult,
	type PushRequest
} from '@potatosalad775/eqcaps-device-bridge';
import { design, disagreements, type Basis } from '#lib/listen/predict.ts';
import {
	ListenSession,
	TooLoud,
	type Heard,
	type Reference,
	type Rig
} from '#lib/listen/session.ts';
import { differences, readBackEqs, soundEqs, typesOf, written, type Difference } from './eqs.ts';
import { isBack, keep, restoreRequest, writeOptions, type KeptEq } from './kept.ts';

export type Step = 'keep' | 'send' | 'listen' | 'restore';

export interface Sent {
	id: string;
	write: PlanWrite;
	held: PullResult;
	differences: Difference[];
}

export interface SoundCheck extends Sent {
	/** The filter type it is about. */
	type: FilterType;
	heard?: Heard;
	/**
	 * The device plays its stored coefficients, and these aren't the filter sent: how far apart the
	 * two are, dB. Not played where that was known before.
	 */
	apart?: number;
	/** Not played, since it might be far too loud. */
	tooLoud?: true;
}

export interface Sound {
	sampleRate: number;
	reference: Reference;
	/** Which of a band's fields and its stored coefficients the device plays, where it has both. */
	basis?: Basis;
	/** The EQ that told them apart: fields of one peak, coefficients of another. */
	probe?: { held: PullResult; heard: Heard };
	checks: SoundCheck[];
}

export interface TestResult {
	kept: KeptEq;
	firmware: string | null;
	/** The device keeps every write: its protocol has no write without a save. */
	saved: boolean;
	sent: Sent[];
	sound?: Partial<Sound>;
	/** Why the sound, or the rest of it, wasn't checked. */
	soundError?: string;
	/** An EQ the device refused. */
	refused?: string;
	/** What ended the test early. */
	error?: string;
	stopped?: true;
	/** The user's own EQ is on the device again, read back to be sure. */
	restored: boolean;
}

export interface TestOptions {
	device: BridgeDevice;
	profile: Profile;
	/** Opens the audio path, for a test that listens too. */
	openRig?: () => Promise<Rig & { close(): Promise<void> }>;
	/** Finds the device again after a write it dropped the connection for. */
	reconnect?: () => Promise<BridgeDevice>;
	/** Called with the user's EQ before the first write, and once it is back. */
	onKept: (device: BridgeDevice, kept: KeptEq) => void;
	onRestored: () => void;
	onStep?: (step: Step, detail?: string) => void;
	signal?: AbortSignal;
	sleep?: (ms: number) => Promise<void>;
}

/** For the device to start playing what was written. */
const SETTLE_MS = 300;

class Stopped extends Error {}

const text = (e: unknown) => (e instanceof Error ? e.message : String(e));

/**
 * Tests `device` against `profile`. Throws only before the first write (`NotReady`, or a read that
 * failed); from then on the result says what happened.
 */
export async function runDeviceTest(options: TestOptions): Promise<TestResult> {
	const { profile, openRig, reconnect, onStep = () => {}, signal } = options;
	const sleep = options.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
	let { device } = options;

	onStep('keep');
	const kept = await keep(device);
	const firmware = await device.firmware().catch(() => null);
	options.onKept(device, kept);

	const { capabilities } = device;
	const { wire } = capabilities;
	const writesPreamp = capabilities.writesPreamp && kept.held.preamp !== undefined;
	const result: TestResult = {
		kept,
		firmware,
		saved: !capabilities.writesUnsaved,
		sent: [],
		restored: false
	};

	const push = async (request: PushRequest) => {
		const { reconnect: dropped } = await device.push(request);
		if (dropped && reconnect) device = await reconnect();
		else await sleep(SETTLE_MS);
	};
	const bands = ({ filters }: PullResult) => JSON.stringify(filters);
	let last = bands(kept.held);
	/** Sends an EQ and reads it back. */
	const send = async (id: string, write: PlanWrite, extra: Partial<PushRequest> = {}) => {
		if (signal?.aborted) throw new Stopped();
		let refusal: unknown;
		try {
			await push({ ...write, ...writeOptions(device, kept), ...extra });
		} catch (e) {
			if (!isBridgeError(e, 'rejected')) throw e;
			refusal = e;
		}
		const held = await device.pull();
		const found = differences(write, held, wire);
		// A handler that checks its own write refuses one the device took with other values: those
		// say more. One the device took no band of is a refusal.
		if (refusal && (!found.length || bands(held) === last)) throw refusal;
		last = bands(held);
		return { id, write, held, differences: found };
	};

	/** Which of its fields and its coefficients the device plays: an EQ where they disagree. */
	const probe = async (session: ListenSession, sound: Partial<Sound>, sampleRate: number) => {
		if (!typesOf(profile).includes('PK')) return;
		const [said, stored] = [300, 3000].map((freq) =>
			written(profile, [{ type: 'PK', freq, gain: 6, q: 2 }], 0, writesPreamp)
		) as [PlanWrite, PlanWrite];
		const bands = stored.filters.map((f) => design(f, sampleRate, 'q'));
		if (bands.includes(null)) return;
		const coefficients = { sampleRate, bands: bands.filter((b) => b !== null) };
		const { held } = await send('probe', said, { coefficients });
		const heard = await session.listen();
		sound.probe = { held, heard };
		if (heard.verdict.outcome === 'follows' && heard.verdict.basis) {
			session.basis = sound.basis = heard.verdict.basis;
		}
	};

	const listen = async (rig: Rig) => {
		const sound: Partial<Sound> = (result.sound = { sampleRate: rig.sampleRate, checks: [] });
		const session = new ListenSession(() => device.pull(), rig);
		onStep('listen', 'finding the level');
		result.sent.push(await send('flat', written(profile, [], 0, writesPreamp)));
		sound.reference = await session.measureReference();
		const rate = kept.held.coefficients?.sampleRate;
		if (capabilities.writesCoefficients && rate) await probe(session, sound, rate);
		const eqs = soundEqs(profile, writesPreamp);
		for (const [i, eq] of eqs.entries()) {
			onStep('listen', `${i + 1} of ${eqs.length}`);
			const check: SoundCheck = { ...(await send(eq.id, eq.write)), type: eq.type! };
			// What was sent is meant one way: a shelf by its Q.
			const [apart] = disagreements(check.held, ['q']);
			if (apart && sound.basis === 'coefficients') check.apart = apart.db;
			else {
				try {
					check.heard = await session.listen();
					const { outcome, basis } = check.heard.verdict;
					if (apart && outcome === 'follows' && basis === 'coefficients') check.apart = apart.db;
				} catch (e) {
					if (!(e instanceof TooLoud)) throw e;
					check.tooLoud = true;
				}
			}
			sound.checks!.push(check);
		}
	};

	try {
		onStep('send');
		const eqs = readBackEqs(profile, writesPreamp);
		for (const [i, eq] of eqs.entries()) {
			onStep('send', `${i + 1} of ${eqs.length}`);
			result.sent.push(await send(eq.id, eq.write));
		}
		if (openRig) {
			let rig: Awaited<ReturnType<typeof openRig>> | undefined;
			try {
				rig = await openRig();
				await listen(rig);
			} catch (e) {
				if (e instanceof Stopped || isBridgeError(e)) throw e;
				result.soundError = text(e);
			} finally {
				await rig?.close().catch(() => {});
			}
		}
	} catch (e) {
		if (e instanceof Stopped) result.stopped = true;
		else if (isBridgeError(e, 'rejected') || isBridgeError(e, 'unrepresentable')) {
			result.refused = text(e);
		} else result.error = text(e);
	}

	onStep('restore');
	try {
		result.restored = await restoreEq(device, profile, kept, {
			sleep,
			...(reconnect ? { reconnect } : {})
		});
	} catch (e) {
		result.error ??= text(e);
	}
	if (result.restored) options.onRestored();
	return result;
}

/** Puts `kept` back, unless the device holds it already, and reads it to be sure. */
export async function restoreEq(
	device: BridgeDevice,
	profile: Profile,
	kept: KeptEq,
	options: Pick<TestOptions, 'reconnect' | 'sleep'> = {}
): Promise<boolean> {
	const sleep = options.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
	const { readsCurrentSlot, canEnable } = device.capabilities;
	const slotIsBack = async () =>
		!readsCurrentSlot || kept.slot === null || (await device.currentSlot()) === kept.slot;
	const back = async () => isBack(kept, await device.pull()) && (await slotIsBack());
	for (let attempt = 0; attempt < 2; attempt++) {
		if (await back()) return true;
		const { reconnect } = await device.push(restoreRequest(device, profile, kept));
		if (reconnect && options.reconnect) device = await options.reconnect();
		else await sleep(SETTLE_MS);
		// An unsaved write can leave the device on an edited copy of the preset.
		if (canEnable && !(await slotIsBack())) {
			await device.setEnabled(true, kept.slot!);
			await sleep(SETTLE_MS);
		}
	}
	return back();
}
