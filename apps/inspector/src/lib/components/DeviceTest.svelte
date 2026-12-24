<script lang="ts">
	// The device test (D58): one button that sends test EQs, checks what the device made of them and
	// puts the user's own EQ back. The only place in the inspector that opens a device for writing
	// (D40); what it sends and how it judges live in #lib/device-test.
	import { onDestroy } from 'svelte';
	import type { Profile } from '@potatosalad775/eqcaps-core';
	import {
		openDevice,
		openReader,
		type BridgeDevice,
		type DeviceReader
	} from '@potatosalad775/eqcaps-device-bridge';
	import { waitForGrantedHidDevice } from '@potatosalad775/eqcaps-device-bridge/browser';
	import { wrongConstraintIssueUrl } from '#lib/connect.ts';
	import { testEvidence } from '#lib/device-test/evidence.ts';
	import { forgetEq, storedEq, storeEq } from '#lib/device-test/kept.ts';
	import { summarize, summaryLines } from '#lib/device-test/result.ts';
	import { restoreEq, runDeviceTest, type Step, type TestResult } from '#lib/device-test/run.ts';
	import type { EvidenceReport } from '#lib/evidence.ts';
	import type { Handoff } from '#lib/handoff.ts';
	import {
		audioDevices,
		likelyInput,
		openRig,
		rememberInput,
		type AudioChoice
	} from '#lib/listen/audio.ts';
	import EvidenceReview from './EvidenceReview.svelte';
	import TestDetails from './TestDetails.svelte';

	let {
		device,
		profile,
		report,
		handoff,
		groupBase,
		running = $bindable(false),
		onreconnect
	}: {
		device: DeviceReader;
		profile: Profile;
		/** The evidence of the read before the test, which the test's file extends. */
		report: EvidenceReport;
		handoff: Omit<Handoff, 'evidence' | 'firmware' | 'action' | 'extends'>;
		groupBase?: string | undefined;
		running?: boolean;
		/** Called with the device after it was found again, so the page reads from it too. */
		onreconnect?: (device: DeviceReader) => void;
	} = $props();

	const STEPS: Record<Step, string> = {
		keep: 'Remember your EQ',
		send: 'Send test EQs and read them back',
		listen: 'Play a sweep and compare the sound',
		restore: 'Put your EQ back'
	};

	let listens = $state(false);
	let audio = $state.raw<{ outputs: AudioChoice[]; inputs: AudioChoice[] } | null>(null);
	let output = $state('');
	let input = $state('');
	/** The device's own output, found by its name. */
	let ownOutput = $state('');

	let step = $state<Step>('keep');
	let detail = $state('');
	let stop = $state.raw<AbortController | null>(null);
	let stopping = $state(false);
	let result = $state.raw<TestResult | null>(null);
	let error = $state('');
	let sharing = $state(false);
	/** An EQ an earlier test left behind, to be put back. */
	let left = $state.raw(storedEqOf());

	const restarts = $derived(
		device.capabilities.disconnectOnSave && !device.capabilities.writesUnsaved
	);
	/** What is done now: a test, or only putting back the EQ an earlier one left. */
	const steps = $derived<Step[]>(
		stop ? ['keep', 'send', ...(listens ? (['listen'] as const) : []), 'restore'] : ['restore']
	);
	const at = $derived(steps.indexOf(step));
	const summary = $derived(result ? summarize(result) : null);
	const inputLabel = $derived(audio?.inputs.find((d) => d.id === input)?.label ?? '');
	const evidence = $derived(
		result && summary
			? {
					report: testEvidence(report, result, inputLabel),
					handoff: {
						...handoff,
						tested: { heard: !!result.sound?.checks?.length, notes: summaryLines(summary) }
					}
				}
			: null
	);

	function storedEqOf() {
		try {
			return storedEq(device);
		} catch {
			return null;
		}
	}

	async function toggleAudio() {
		error = '';
		if (!listens) return;
		try {
			audio = await audioDevices();
			const name = device.identity.usb?.productName?.trim();
			ownOutput = (name && audio.outputs.find((d) => d.label.includes(name))?.id) || '';
			output = ownOutput;
			input = likelyInput(audio.inputs, name);
		} catch {
			listens = false;
			error =
				'The browser has no access to a microphone, which the sound check records from. Allow it in the address bar, then try again.';
		}
	}

	const openWriter = (from: Pick<BridgeDevice, 'transport' | 'protocol'>) =>
		openDevice(from.transport, from.protocol, { profile });

	/** Waits for a device that restarts after a write, and opens it again. */
	async function reconnect(): Promise<BridgeDevice> {
		const u = device.identity.usb;
		if (!u || device.transport.kind !== 'hid') {
			throw new Error('The device restarted, and can’t be found again over this connection.');
		}
		const identity = {
			vendorId: parseInt(u.vendorId, 16),
			productId: parseInt(u.productId ?? '0', 16),
			productName: u.productName ?? ''
		};
		const transport = await waitForGrantedHidDevice(identity, {
			timeoutMs: 20000,
			ignoreCurrent: true,
			// Some keep their HID interface through the restart.
			reuseAfterMs: 6000
		});
		if (!transport) throw new Error('The device didn’t come back after it restarted.');
		onreconnect?.(openReader(transport, device.protocol, { profile }));
		return openWriter({ transport, protocol: device.protocol });
	}

	async function test() {
		result = null;
		error = '';
		sharing = false;
		stopping = false;
		running = true;
		stop = new AbortController();
		if (listens) rememberInput(input);
		try {
			result = await runDeviceTest({
				device: openWriter(device),
				profile,
				...(listens ? { openRig: () => openRig(output, input) } : {}),
				...(restarts ? { reconnect } : {}),
				onKept: (d, kept) => storeEq(d, kept),
				onRestored: () => forgetEq(),
				onStep: (s, d) => ([step, detail] = [s, d ?? '']),
				signal: stop.signal
			});
		} catch (e) {
			error = e instanceof Error ? e.message : String(e);
		} finally {
			running = false;
			left = storedEqOf();
		}
	}

	async function putBack() {
		if (!left) return;
		stop = null;
		error = '';
		running = true;
		[step, detail] = ['restore', ''];
		try {
			const back = await restoreEq(
				openWriter(device),
				profile,
				left,
				restarts ? { reconnect } : {}
			);
			if (!back) throw new Error('The device didn’t take your EQ back. Try once more.');
			forgetEq();
			left = null;
			result = null;
		} catch (e) {
			error = e instanceof Error ? e.message : String(e);
		} finally {
			running = false;
		}
	}

	function dropLeft() {
		forgetEq();
		left = null;
	}

	// Leaving the page stops the test, which then still puts the EQ back.
	onDestroy(() => stop?.abort());

	const primary = 'rounded bg-teal-700 px-5 py-2.5 text-white disabled:opacity-40';
	const quiet = 'text-sm text-zinc-600 underline dark:text-zinc-400';
	const select =
		'min-w-0 rounded border border-zinc-300 bg-white px-2 py-1.5 text-sm dark:border-zinc-700 dark:bg-zinc-900';
	const MARKS = { right: '✓', wrong: '✗', unsure: '?', note: '–' } as const;
	const COLORS = {
		right: 'text-emerald-700 dark:text-emerald-400',
		wrong: 'text-red-700 dark:text-red-400',
		unsure: 'text-amber-700 dark:text-amber-400',
		note: 'text-zinc-500'
	} as const;
</script>

<svelte:window onbeforeunload={(e) => running && e.preventDefault()} />

{#if running}
	<section class="space-y-4" aria-live="polite">
		<h2 class="text-xl font-semibold">{stop ? 'Testing…' : 'Putting your EQ back…'}</h2>
		<p class="text-sm text-zinc-600 dark:text-zinc-400">Keep the device plugged in.</p>
		<ul
			class="divide-y divide-zinc-200 border-y border-zinc-200 dark:divide-zinc-800 dark:border-zinc-800"
		>
			{#each steps as s, i (s)}
				<li class="flex gap-3 py-2 {i > at ? 'text-zinc-400 dark:text-zinc-600' : ''}">
					<span class="w-4 shrink-0 {i < at ? COLORS.right : ''}" aria-hidden="true">
						{i < at ? '✓' : i === at ? '•' : ''}
					</span>
					<span>
						{STEPS[s]}
						{#if i === at && detail}<span class="text-sm text-zinc-500">({detail})</span>{/if}
					</span>
				</li>
			{/each}
		</ul>
		{#if step !== 'restore'}
			<button
				type="button"
				class={quiet}
				disabled={stopping}
				onclick={() => {
					stopping = true;
					stop?.abort();
				}}
			>
				{stopping ? 'Stopping after this step…' : 'Stop and put my EQ back'}
			</button>
		{/if}
	</section>
{:else if left}
	<section class="space-y-3 rounded bg-amber-50 p-4 dark:bg-amber-950">
		<h2 class="font-semibold">Your own EQ isn’t back on the device</h2>
		<p class="text-sm">A test ended before it could put it back. It is kept in this browser.</p>
		<div class="flex flex-wrap items-center gap-4">
			<button type="button" class={primary} onclick={putBack}>Put my EQ back</button>
			<button type="button" class={quiet} onclick={dropLeft}>Keep what the device has now</button>
		</div>
	</section>
{:else if result && summary}
	<section class="space-y-4">
		<h2 class="text-xl font-semibold">
			<span class={COLORS[summary.state]} aria-hidden="true">{MARKS[summary.state]}</span>
			{summary.title}
		</h2>
		<ul
			class="divide-y divide-zinc-200 border-y border-zinc-200 dark:divide-zinc-800 dark:border-zinc-800"
		>
			{#each summary.rows as row, i (i)}
				<li class="flex gap-3 py-2">
					<span class="w-4 shrink-0 {COLORS[row.state]}" aria-hidden="true">
						{MARKS[row.state]}
					</span>
					<div class="min-w-0">
						{row.text}
						{#each row.details as line, k (k)}
							<p class="text-sm text-zinc-600 dark:text-zinc-400">{line}</p>
						{/each}
					</div>
				</li>
			{/each}
		</ul>
		<div class="flex flex-wrap items-center gap-4">
			{#if summary.state === 'wrong'}
				<!-- eslint-disable svelte/no-navigation-without-resolve -- GitHub, not a route -->
				<a
					class="{primary} text-white!"
					target="_blank"
					rel="noopener"
					href={wrongConstraintIssueUrl({
						profile: profile.id,
						wrong: summaryLines(summary).join('\n'),
						evidence: `Device test with the eqcaps inspector (${device.protocol.handler}${result.firmware ? `, firmware ${result.firmware}` : ''}).`
					})}
				>
					Report this problem
				</a>
				<!-- eslint-enable svelte/no-navigation-without-resolve -->
			{/if}
			<button
				type="button"
				class={summary.state === 'right' ? primary : quiet}
				aria-expanded={sharing}
				onclick={() => (sharing = !sharing)}
			>
				{summary.state === 'right' ? 'Share this result' : 'Save the result as a file'}
			</button>
			<button type="button" class={quiet} onclick={() => (result = null)}>Test again</button>
		</div>
		{#if sharing && evidence}
			{#key evidence.report}
				<EvidenceReview report={evidence.report} handoff={evidence.handoff} {groupBase} />
			{/key}
		{/if}
		<TestDetails {result} />
	</section>
{:else}
	<section class="space-y-4">
		<p>
			The test sends some EQs to the device, checks that each one arrived, then puts your own EQ
			back.
			<strong class="font-medium">Take your headphones off first:</strong> some of them are loud.
		</p>
		<div class="space-y-3">
			<label class="flex items-start gap-2.5 {restarts ? 'opacity-50' : ''}">
				<input
					type="checkbox"
					class="mt-1 size-4 accent-teal-700"
					bind:checked={listens}
					disabled={restarts}
					onchange={toggleAudio}
				/>
				<span>
					Check the sound too
					<span class="block text-sm text-zinc-600 dark:text-zinc-400">
						{restarts
							? 'Not on this device yet: it restarts after every EQ it is sent.'
							: 'Needs a cable from the headphone output to a microphone or line input of this computer.'}
					</span>
				</span>
			</label>
			{#if listens && audio}
				<div class="ml-6.5 grid grid-cols-[max-content_1fr] items-center gap-x-3 gap-y-2 text-sm">
					<label for="t-input">The cable goes to</label>
					<select id="t-input" bind:value={input} class={select}>
						<option value="">Choose an input…</option>
						{#each audio.inputs as d (d.id)}<option value={d.id}>{d.label}</option>{/each}
					</select>
					{#if !ownOutput}
						<label for="t-output">This device plays as</label>
						<select id="t-output" bind:value={output} class={select}>
							<option value="">Choose an output…</option>
							{#each audio.outputs as d (d.id)}<option value={d.id}>{d.label}</option>{/each}
						</select>
					{/if}
					<p class="col-span-2 text-zinc-600 dark:text-zinc-400">
						Set the device’s volume to about half. Don’t use a balanced output.
					</p>
				</div>
			{/if}
		</div>
		<button type="button" class={primary} disabled={listens && (!input || !output)} onclick={test}>
			Test this device
		</button>
		{#if device.protocol.experimental}
			<p class="text-sm text-amber-700 dark:text-amber-400">
				Nobody has confirmed this protocol on this device yet. Your result would.
			</p>
		{/if}
	</section>
{/if}

{#if error}<p class="mt-3 text-sm text-red-700 dark:text-red-400" role="alert">{error}</p>{/if}
