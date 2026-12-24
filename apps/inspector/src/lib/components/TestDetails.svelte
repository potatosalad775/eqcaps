<script lang="ts">
	// Everything a device test sent and got back, and the curves it heard, for whoever wants to look.
	import type { Filter } from '@potatosalad775/eqcaps-core';
	import { heardText } from '#lib/device-test/evidence.ts';
	import { differenceText, typeName } from '#lib/device-test/result.ts';
	import type { Sent, TestResult } from '#lib/device-test/run.ts';
	import { formatField } from '#lib/format.ts';
	import ListenChart from './ListenChart.svelte';

	let { result }: { result: TestResult } = $props();

	const NAMES: Record<string, string> = {
		spread: 'Every band and type',
		limits: 'The lowest and highest values',
		flat: 'Flat'
	};
	const checks = $derived(result.sound?.checks ?? []);
	const eqs = $derived<{ name: string; eq: Sent }[]>([
		...result.sent.map((eq) => ({ name: NAMES[eq.id] ?? eq.id, eq })),
		...checks.map((eq) => ({ name: `For the sound of ${typeName(eq.type)}`, eq }))
	]);
	const values = (f: Filter | null | undefined) =>
		f
			? `${f.type} ${formatField('freq', f.freq)} Hz, ${formatField('gain', f.gain)} dB, Q ${formatField('q', f.q)}`
			: 'off';
</script>

<details class="text-sm">
	<summary class="cursor-pointer text-zinc-600 dark:text-zinc-400">Details</summary>
	<div class="mt-3 space-y-5">
		{#if result.sound?.probe}
			<p>
				This device stores each band twice, as settings and as filter coefficients. The test sent an
				EQ where the two disagree. {heardText(result.sound.probe.heard)}
			</p>
		{/if}
		{#each checks as c (c.id)}
			{#if c.heard}
				<div class="space-y-2">
					<h3 class="font-medium">The sound of {typeName(c.type)}</h3>
					<ListenChart heard={c.heard} label={heardText(c.heard)} />
				</div>
			{/if}
		{/each}
		{#each eqs as { name, eq } (eq.id)}
			<div class="overflow-x-auto">
				<h3 class="font-medium">
					{name}{eq.write.preamp !== undefined
						? `, preamp ${formatField('preamp', eq.write.preamp)} dB`
						: ''}
				</h3>
				{#each eq.differences as d, i (i)}
					<p class="text-red-700 dark:text-red-400">{differenceText(d)}</p>
				{/each}
				<table class="mt-1 text-xs">
					<thead class="text-left text-zinc-500">
						<tr>
							<th class="pr-4 font-normal">Band</th>
							<th class="pr-4 font-normal">Sent</th>
							<th class="font-normal">The device holds</th>
						</tr>
					</thead>
					<tbody class="font-mono tabular-nums">
						{#each eq.write.filters as f, i (i)}
							<tr>
								<td class="pr-4">{i + 1}</td>
								<td class="pr-4 whitespace-nowrap">{values(f)}</td>
								<td class="whitespace-nowrap">{values(eq.held.filters[i])}</td>
							</tr>
						{/each}
					</tbody>
				</table>
			</div>
		{/each}
	</div>
</details>
