<script lang="ts">
	// The evidence export with its PII review: every string in the file is shown and
	// can be changed or removed before the file leaves the page. Then: download it, or take it to
	// the editor to fix the profile, add the device under its group, or start a new profile.
	import { SvelteMap } from 'svelte/reactivity';
	import { goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import {
		applyEdits,
		evidencePath,
		evidenceText,
		stringFields,
		type EvidenceReport
	} from '#lib/evidence.ts';
	import { saveHandoff, type Handoff } from '#lib/handoff.ts';

	let {
		report,
		handoff,
		groupBase
	}: {
		report: EvidenceReport;
		/** Everything the editor needs except the evidence file and what to do with it. */
		handoff: Omit<Handoff, 'evidence' | 'firmware' | 'action' | 'extends'>;
		/**
		 * Set when the device was checked against a group profile (SPEC §3): what a profile for
		 * this device extends. The device then gets "Add my device" before "fix the group".
		 */
		groupBase?: string | undefined;
	} = $props();

	const edits = new SvelteMap<string, string>();
	let firmware = $state('');

	const reviewed = $derived.by(() => {
		const r = applyEdits(report, edits);
		const fw = firmware.trim();
		return fw ? { ...r, device: { ...r.device, firmware: fw } } : r;
	});
	/** What came from the user, the device or the browser, by the name it goes by on the page. */
	const LABELS: Record<string, string> = {
		'/device/productName': 'Device name',
		'/device/bluetoothName': 'Bluetooth name',
		'/device/firmware': 'Firmware',
		'/vendorApp/name': 'App',
		'/vendorApp/version': 'App version',
		'/listening/input': 'Sound input',
		'/tool/userAgent': 'Browser'
	};
	const fields = $derived(
		stringFields(report).map((f) => ({ ...f, label: LABELS[f.pointer] ?? null }))
	);
	const named = $derived(fields.filter((f) => f.label || f.personal));
	const others = $derived(fields.filter((f) => !f.label && !f.personal));
	const text = $derived(evidenceText(reviewed));

	function set(pointer: string, value: string) {
		edits.set(pointer, value);
	}

	/** A fix's evidence lives with its profile; a new profile's moves there once it has an id. */
	async function file(action: Handoff['action']) {
		const dir = action === 'fix' && handoff.profileId ? handoff.profileId : 'new-device';
		return { path: await evidencePath(dir, handoff.date, text), text };
	}

	async function download() {
		const { path } = await file(handoff.profileId && !groupBase ? 'fix' : 'new');
		const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
		const a = document.createElement('a');
		a.href = url;
		a.download = path.slice(path.lastIndexOf('/') + 1);
		a.click();
		URL.revokeObjectURL(url);
	}

	async function go(action: Handoff['action']) {
		const fw = reviewed.device.firmware;
		saveHandoff({
			...handoff,
			action,
			...(action === 'new' && groupBase ? { extends: groupBase } : {}),
			evidence: await file(action),
			...(fw ? { firmware: fw } : {})
		});
		const target =
			action === 'fix' && handoff.profileId
				? resolve('/edit/[[id]]?device=1', { id: handoff.profileId })
				: resolve('/edit/[[id]]?device=1', {});
		await goto(target);
	}

	const input =
		'min-w-0 rounded border border-zinc-300 bg-white px-2 py-1 dark:border-zinc-700 dark:bg-zinc-900';
</script>

{#snippet row(f: (typeof fields)[number])}
	<label class="grid grid-cols-[minmax(0,8rem)_1fr] items-center gap-2">
		<span class="truncate {f.label ? '' : 'font-mono text-xs text-zinc-500'}">
			{f.label ?? f.pointer}
		</span>
		<input
			value={edits.get(f.pointer) ?? f.value}
			oninput={(e) => set(f.pointer, e.currentTarget.value)}
			class={input}
		/>
	</label>
{/snippet}

<div class="space-y-3 rounded border border-zinc-200 p-3 text-sm dark:border-zinc-800">
	<p>
		This goes into a file for the profile, and becomes public-domain data (CC0-1.0) once you submit
		it on GitHub. Nothing leaves this page before that. Clear what you don’t want to publish, like a
		name you gave the device.
	</p>
	<div class="space-y-1">
		{#each named as f (f.pointer)}{@render row(f)}{/each}
		{#if !report.device.firmware}
			<label class="grid grid-cols-[minmax(0,8rem)_1fr] items-center gap-2">
				Firmware
				<input bind:value={firmware} placeholder="if you know it" class={input} />
			</label>
		{/if}
	</div>
	<details>
		<summary class="cursor-pointer text-zinc-600 dark:text-zinc-400">The whole file</summary>
		<div class="mt-2 max-h-64 space-y-1 overflow-y-auto">
			{#each others as f (f.pointer)}{@render row(f)}{/each}
		</div>
		<pre
			class="mt-2 max-h-64 overflow-auto rounded bg-zinc-100 p-2 font-mono text-xs dark:bg-zinc-900">{text}</pre>
	</details>
	<div class="flex flex-wrap gap-2">
		{#if groupBase}
			<button
				type="button"
				class="rounded bg-teal-700 px-3 py-2 text-sm text-white"
				title="A profile of its own for this model, extending {groupBase}"
				onclick={() => go('new')}
			>
				Add my device
			</button>
			<button
				type="button"
				class="rounded border border-zinc-300 px-3 py-2 text-sm dark:border-zinc-700"
				onclick={() => go('fix')}
			>
				{handoff.tested ? 'Add it to the group' : 'Propose a change to the group'}
			</button>
		{:else if handoff.profileId}
			<button
				type="button"
				class="rounded bg-teal-700 px-3 py-2 text-sm text-white"
				onclick={() => go('fix')}
			>
				{handoff.tested ? 'Add it to' : 'Propose a change to'}
				{handoff.profileId}
			</button>
		{:else}
			<button
				type="button"
				class="rounded bg-teal-700 px-3 py-2 text-sm text-white"
				onclick={() => go('new')}
			>
				Start a profile for this device
			</button>
		{/if}
		<button
			type="button"
			class="rounded border border-zinc-300 px-3 py-2 text-sm dark:border-zinc-700"
			onclick={download}
		>
			Download the file
		</button>
	</div>
</div>
