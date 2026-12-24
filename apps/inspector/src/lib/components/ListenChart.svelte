<script lang="ts">
	// What a listening check heard, with the curves of what the device holds, over a log-frequency
	// axis. Point at it for the values; the table under it has them too.
	import { formatTick } from '#lib/format.ts';
	import type { Match } from '#lib/listen/judge.ts';
	import { GRID } from '#lib/listen/measure.ts';
	import type { Heard } from '#lib/listen/session.ts';

	let { heard, label }: { heard: Heard; label: string } = $props();

	const [H, LEFT, RIGHT, TOP, BOTTOM] = [240, 36, 8, 8, 24];
	/** Deeper cuts than this are drawn at the edge. */
	const FLOOR = -48;
	const TICKS = [50, 100, 200, 500, 1000, 2000, 5000, 10000];
	const ROWS = [50, 100, 200, 500, 1000, 2000, 5000, 10000, 15000];

	let width = $state(600);
	let at = $state<number | null>(null);

	interface Series {
		key: 'heard' | 'fields' | 'coefficients';
		name: string;
		values: (number | null)[];
	}
	const series = $derived.by(() => {
		const { curve, usable, verdict } = heard;
		const out: Series[] = [
			{ key: 'heard', name: 'Heard', values: curve.map((x, i) => (usable[i] ? x : null)) }
		];
		const add = (key: 'fields' | 'coefficients', name: string, m: Match | undefined) => {
			// The verdict takes the level difference out, so the curve drawn carries it.
			if (m) out.push({ key, name, values: m.curve.map((x) => x + m.offset) });
		};
		const best = (basis: Match['basis']) => verdict.matches.find((m) => m.basis === basis);
		add('fields', 'Frequency, Q and gain', best('fields'));
		add('coefficients', 'Stored coefficients', best('coefficients'));
		return out;
	});

	const range = $derived.by(() => {
		const all = series.flatMap((s) => s.values.filter((x) => x !== null));
		const lo = Math.floor(Math.max(FLOOR, Math.min(-3, ...all)) / 6) * 6;
		const hi = Math.ceil(Math.max(3, ...all) / 6) * 6;
		return { lo, hi };
	});
	const x = (f: number) =>
		LEFT + (Math.log(f / GRID[0]!) / Math.log(GRID.at(-1)! / GRID[0]!)) * (width - LEFT - RIGHT);
	const y = (v: number) =>
		TOP + ((range.hi - Math.max(v, range.lo)) / (range.hi - range.lo)) * (H - TOP - BOTTOM);
	const levels = $derived.by(() => {
		const step = range.hi - range.lo > 30 ? 12 : 6;
		const from = Math.ceil(range.lo / step) * step;
		return Array.from(
			{ length: Math.floor((range.hi - from) / step) + 1 },
			(_, i) => from + i * step
		);
	});

	/** The line through the points there are, broken where one is missing. */
	const path = (values: (number | null)[]) =>
		values
			.map((v, i) =>
				v === null
					? ''
					: `${i && values[i - 1] !== null ? 'L' : 'M'}${x(GRID[i]!).toFixed(1)} ${y(v).toFixed(1)}`
			)
			.join('');

	function point(event: PointerEvent & { currentTarget: SVGSVGElement }) {
		const px = event.clientX - event.currentTarget.getBoundingClientRect().left;
		const t = Math.min(1, Math.max(0, (px - LEFT) / (width - LEFT - RIGHT)));
		at = Math.round(t * (GRID.length - 1));
	}

	const db = (v: number | null | undefined) =>
		v === null || v === undefined ? 'not heard' : `${v.toFixed(1).replace('-', '−')} dB`;
	const nearest = (f: number) =>
		GRID.reduce((best, g, i) => (Math.abs(g - f) < Math.abs(GRID[best]! - f) ? i : best), 0);
</script>

<div class="chart" bind:clientWidth={width}>
	<svg
		{width}
		height={H}
		role="img"
		aria-label={label}
		class="block text-zinc-500"
		onpointermove={point}
		onpointerleave={() => (at = null)}
	>
		{#each levels as v (v)}
			<line
				x1={LEFT}
				x2={width - RIGHT}
				y1={y(v)}
				y2={y(v)}
				class={v === 0
					? 'stroke-zinc-400 dark:stroke-zinc-600'
					: 'stroke-zinc-200 dark:stroke-zinc-800'}
			/>
			<text x={LEFT - 6} y={y(v) + 4} text-anchor="end" class="fill-current text-[11px]">
				{String(v).replace('-', '−')}
			</text>
		{/each}
		{#each TICKS as f (f)}
			<text x={x(f)} y={H - 6} text-anchor="middle" class="fill-current text-[11px]">
				{formatTick(f)}
			</text>
		{/each}
		<!-- What was heard goes under the predictions, wider, so one that fits it still shows. -->
		{#each series as s (s.key)}
			<path d={path(s.values)} class="line {s.key}" />
		{/each}
		{#if at !== null}
			<line
				x1={x(GRID[at]!)}
				x2={x(GRID[at]!)}
				y1={TOP}
				y2={H - BOTTOM}
				class="stroke-zinc-400 dark:stroke-zinc-600"
			/>
		{/if}
	</svg>

	<div class="flex flex-wrap gap-x-4 gap-y-1 text-xs">
		{#each series as s (s.key)}
			<span class="flex items-center gap-1.5">
				<svg width="20" height="8" aria-hidden="true">
					<path d="M0 4H20" class="line {s.key}" />
				</svg>
				{s.name}
				{#if at !== null}
					<strong class="font-mono font-medium tabular-nums">{db(s.values[at])}</strong>
				{/if}
			</span>
		{/each}
		<span class="ml-auto text-zinc-500 tabular-nums">
			{at === null ? 'dB against the reference, over Hz' : `${GRID[at]!.toFixed(0)} Hz`}
		</span>
	</div>

	<details class="mt-1 text-xs">
		<summary class="cursor-pointer text-zinc-500">As a table</summary>
		<table class="mt-1 font-mono tabular-nums">
			<thead class="text-zinc-500">
				<tr>
					<th class="pr-3 text-right font-normal">Hz</th>
					{#each series as s (s.key)}
						<th class="px-3 text-right font-sans font-normal">{s.name}</th>
					{/each}
				</tr>
			</thead>
			<tbody>
				{#each ROWS as f (f)}
					<tr>
						<td class="pr-3 text-right">{f}</td>
						{#each series as s (s.key)}
							<td class="px-3 text-right">{db(s.values[nearest(f)])}</td>
						{/each}
					</tr>
				{/each}
			</tbody>
		</table>
	</details>
</div>

<style>
	.chart {
		--heard: #257de0;
		--fields: #f47230;
		--coefficients: #00b894;
	}
	@media (prefers-color-scheme: dark) {
		.chart {
			--heard: #338ced;
			--fields: #e76624;
			--coefficients: #00a888;
		}
	}
	.line {
		fill: none;
		stroke-width: 2;
		stroke-linejoin: round;
	}
	.heard {
		stroke: var(--heard);
		stroke-width: 5;
	}
	.fields {
		stroke: var(--fields);
		stroke-dasharray: 7 4;
	}
	.coefficients {
		stroke: var(--coefficients);
		stroke-dasharray: 4 4;
	}
</style>
