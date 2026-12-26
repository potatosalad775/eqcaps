<script lang="ts">
	// Connect a device, match it against the database and test it with one button (DeviceTest).
	// Everything else it can tell is folded away under that: its EQ, the guided read, what it says
	// about itself. The state and its rules are the read session's (lib/read-session.ts). Only the
	// test writes to the device (D40): the session and GuidedRead open it for reading.
	import { resolve } from '$app/paths';
	import type { Filter } from '@potatosalad775/eqcaps-core';
	import { identityOf, openReader } from '@potatosalad775/eqcaps-device-bridge';
	import {
		deviceApis,
		requestBleDevice,
		requestHidDevice,
		requestSerialPort
	} from '@potatosalad775/eqcaps-device-bridge/browser';
	import {
		channelsText,
		descriptorText,
		filterText,
		findingLines,
		identityText,
		newDeviceIssueUrl,
		wireRows,
		wrongConstraintIssueUrl
	} from '#lib/connect.ts';
	import { catalog } from '#lib/data.svelte.ts';
	import { APP_COMMIT } from '#lib/channel.ts';
	import { today } from '#lib/evidence.ts';
	import { memberBase } from '#lib/handoff.ts';
	import { readHandoff, ReadSession, type Chosen } from '#lib/read-session.ts';
	import EvidenceReview from '#lib/components/EvidenceReview.svelte';
	import GuidedRead from '#lib/components/GuidedRead.svelte';
	import DeviceTest from '#lib/components/DeviceTest.svelte';
	import { formatField } from '#lib/format.ts';
	import { disagreements } from '#lib/listen/predict.ts';
	import GroupBadge from '#lib/components/GroupBadge.svelte';
	import StatusBadge from '#lib/components/StatusBadge.svelte';

	const apis = (() => {
		try {
			return deviceApis();
		} catch {
			return { hid: false, serial: false, bluetooth: false };
		}
	})();
	const secure = typeof window !== 'undefined' && window.isSecureContext;

	const session = new ReadSession({
		entries: () => catalog.index?.profiles ?? [],
		match: (identity) => catalog.client.matchDevice(identity),
		loadProfile: (id) => catalog.profile(id),
		open: openReader,
		onChange: (next) => (s = next)
	});
	let s = $state.raw(session.state);
	const { chosen, matches, ambiguous, profileId, profile, driver, eqId, listedEq, eqShown } =
		$derived(s);
	const { bandsWanted, writeOnly, device, pulled, channels } = $derived(s);
	const protocol = $derived(driver?.protocol);

	let busy = $state('');
	let error = $state('');
	let reportText = $state('');
	let testing = $state(false);
	const locked = $derived(!!busy || testing);

	const hardware = $derived(
		(catalog.index?.profiles ?? [])
			.filter((e) => e.kind === 'hardware' && e.status !== 'deprecated')
			.sort((a, b) => `${a.brand} ${a.model}`.localeCompare(`${b.brand} ${b.model}`))
	);

	const entry = $derived(matches.find((m) => m.id === profileId)?.entry);
	const name = $derived(
		(entry && !entry.group && `${entry.brand} ${entry.model}`) ||
			chosen?.identity.usb?.productName?.trim() ||
			chosen?.identity.bluetooth?.name ||
			'Your device'
	);
	/** Bands whose stored coefficients are another filter than their settings. */
	const odd = $derived(pulled ? disagreements(pulled) : []);
	/** What the EQ read has that the profile says it can't. */
	const oddities = $derived(
		(channels ?? []).reduce(
			(n, ch) => n + (ch.findings ? findingLines(ch.findings, ch.filters).length : 0),
			0
		)
	);

	/** Set when the device was checked against a group profile: what a profile for it extends. */
	const groupBase = $derived(profile?.device.group ? memberBase(profile) : undefined);

	/** Runs one of the session's steps, showing what it is doing and what went wrong. */
	async function run(doing: string, step: () => Promise<void>) {
		error = '';
		busy = doing;
		try {
			await step();
		} catch (e) {
			error = e instanceof Error ? e.message : String(e);
		} finally {
			busy = '';
		}
	}

	/** The device the user picks in the browser's chooser; null if they cancel. */
	async function request(kind: 'hid' | 'hid-any' | 'serial' | 'ble'): Promise<Chosen | null> {
		const entries = catalog.index?.profiles ?? [];
		if (kind === 'hid' || kind === 'hid-any') {
			const transport = await requestHidDevice({ entries, anyDevice: kind === 'hid-any' });
			if (!transport || transport.kind !== 'hid') return null;
			return {
				kind: 'hid',
				identity: identityOf(transport),
				transport,
				collections: transport.collections
			};
		}
		const choice =
			kind === 'serial'
				? await requestSerialPort({ entries })
				: await requestBleDevice({ entries });
		return choice && { kind, identity: choice.identity, choice };
	}

	const choose = (kind: 'hid' | 'hid-any' | 'serial' | 'ble') =>
		run('Waiting for the browser’s device chooser…', async () => {
			await session.disconnect();
			await catalog.load();
			const picked = await request(kind);
			if (!picked) return;
			await session.connect(picked);
			reportText = identityText(picked.identity);
			await readKnown();
		});

	const read = () => run('Reading the EQ…', () => session.read());
	/** Reads a device the database knows at once. One on a guessed protocol waits for the user. */
	async function readKnown() {
		const { driver, writeOnly, profile } = session.state;
		if (!driver || writeOnly || !profile) return;
		busy = 'Reading the EQ…';
		await session.read();
	}
	const useEq = (id: string) =>
		run('Reading the EQ…', () => {
			session.pickEq(id);
			return session.read();
		});
	const useProfile = (id: string) =>
		run('Reading the EQ…', async () => {
			await session.pickProfile(id);
			await readKnown();
		});
	const disconnect = () => session.disconnect();

	const evidence = $derived(
		s.pulled
			? readHandoff(s, { date: today(), commit: APP_COMMIT, userAgent: navigator.userAgent })
			: null
	);

	function readBackText(filters: readonly (Filter | null)[]): string {
		return filters.map((f, i) => `${i + 1}. ${f ? filterText(f) : 'off'}`).join('\n');
	}
</script>

{#snippet matchList()}
	{#if matches.length > 0}
		<ul class="space-y-1 text-sm">
			{#each matches as m (m.id)}
				<li class="flex items-center gap-2">
					<input
						type="radio"
						name="match"
						value={m.id}
						checked={profileId === m.id}
						disabled={locked}
						onchange={() => useProfile(m.id)}
						id="match-{m.id}"
					/>
					<label for="match-{m.id}">{m.entry.brand} {m.entry.model}</label>
					<StatusBadge status={m.entry.status} />
					{#if m.entry.group}<GroupBadge />{/if}
					<a class="text-xs" href={resolve('/p/[id]', { id: m.id })}>view</a>
				</li>
			{/each}
		</ul>
	{/if}
	<label class="mt-2 block text-sm text-zinc-600 dark:text-zinc-400" for="other">
		{matches.length ? 'Or choose another profile' : 'If you know which profile fits, choose it'}
	</label>
	<select
		id="other"
		bind:value={() => profileId, (id) => useProfile(id)}
		disabled={locked}
		class="mt-1 w-full rounded border border-zinc-300 bg-white px-2 py-1.5 text-sm dark:border-zinc-700 dark:bg-zinc-900"
	>
		<option value="">None</option>
		{#each hardware as e (e.id)}
			<option value={e.id}>{e.brand} {e.model}{e.engine ? ` (${e.engine})` : ''}</option>
		{/each}
	</select>
{/snippet}

<svelte:head><title>Test a device · eqcaps</title></svelte:head>

<div class="max-w-3xl">
	{#if !chosen}
		<div class="space-y-2">
			<h1 class="text-2xl font-semibold">Does eqcaps work with your device?</h1>
			<p class="text-zinc-600 dark:text-zinc-400">
				Connect it and press one button to find out. Your own EQ is put back afterwards.
			</p>
		</div>

		{#if !secure || !(apis.hid || apis.serial || apis.bluetooth)}
			<p class="mt-6 rounded bg-amber-50 px-3 py-2 text-sm dark:bg-amber-950">
				{#if !secure}
					Device access needs a secure (HTTPS) page.
				{:else}
					This browser can't talk to USB, serial or Bluetooth devices. Chrome, Edge and other
					Chromium browsers can, on a computer.
				{/if}
				Browsing profiles works everywhere.
			</p>
		{/if}

		<div class="mt-6 flex flex-wrap items-center gap-x-5 gap-y-3">
			<button
				type="button"
				class="rounded bg-teal-700 px-5 py-2.5 text-white disabled:opacity-40"
				disabled={!apis.hid || locked}
				onclick={() => choose('hid')}
			>
				Connect a USB device
			</button>
			<button
				type="button"
				class="text-sm underline disabled:opacity-40"
				disabled={!apis.serial || locked}
				onclick={() => choose('serial')}
			>
				Serial port
			</button>
			<button
				type="button"
				class="text-sm underline disabled:opacity-40"
				disabled={!apis.bluetooth || locked}
				onclick={() => choose('ble')}
			>
				Bluetooth
			</button>
			<button
				type="button"
				class="text-sm underline disabled:opacity-40"
				disabled={!apis.hid || locked}
				onclick={() => choose('hid-any')}
			>
				My device isn’t in the list
			</button>
		</div>
	{:else}
		<div class="flex flex-wrap items-baseline gap-x-4 gap-y-1">
			<h1 class="text-2xl font-semibold">{name}</h1>
			<button
				type="button"
				class="ml-auto text-sm underline disabled:opacity-40"
				disabled={locked}
				onclick={disconnect}
			>
				Disconnect
			</button>
		</div>
		{#if entry?.group}
			<p class="mt-1 text-sm text-zinc-600 dark:text-zinc-400">
				This model has no profile of its own yet, so it is tested as one of the {entry.brand}
				{entry.model}.
			</p>
		{/if}
	{/if}

	{#if busy}<p class="mt-4 text-sm text-zinc-500" aria-live="polite">{busy}</p>{/if}
	{#if error}
		<p class="mt-4 text-sm text-red-700 dark:text-red-400" role="alert">
			{error}
			{#if chosen && protocol && !busy}
				<button type="button" class="underline" onclick={read}>Try again</button>
			{/if}
		</p>
	{/if}

	{#if chosen}
		<div class="mt-6 space-y-6">
			{#if ambiguous && !profileId}
				<section class="space-y-2">
					<h2 class="font-semibold">Which one is it?</h2>
					<p class="text-sm text-zinc-600 dark:text-zinc-400">
						Several profiles match equally well. Pick the one that is your device.
					</p>
					{@render matchList()}
				</section>
			{:else if !busy && matches.length === 0 && !profileId}
				<section class="space-y-3">
					<h2 class="font-semibold">eqcaps doesn’t know this device yet</h2>
					{@render matchList()}
					<div class="rounded border border-zinc-200 p-3 dark:border-zinc-800">
						<h3 class="font-medium">Ask for it to be added</h3>
						<p class="mt-1 text-xs text-zinc-500">
							Opens a prefilled GitHub issue with the text below. Check it first: remove anything
							personal, such as a name you gave the device. Nothing is sent until you submit the
							issue on GitHub, and what you submit becomes public-domain data (CC0-1.0).
						</p>
						<textarea
							bind:value={reportText}
							rows="4"
							aria-label="What the device says about itself"
							class="mt-2 w-full rounded border border-zinc-300 bg-white p-2 font-mono text-xs dark:border-zinc-700 dark:bg-zinc-900"
						></textarea>
						<!-- eslint-disable svelte/no-navigation-without-resolve -- GitHub, not a route -->
						<a
							class="text-sm"
							target="_blank"
							rel="noopener"
							href={newDeviceIssueUrl({
								device: chosen.identity.usb?.productName ?? chosen.identity.bluetooth?.name ?? '',
								identity: reportText
							})}
						>
							Open the issue on GitHub
						</a>
						<!-- eslint-enable svelte/no-navigation-without-resolve -->
					</div>
				</section>
			{/if}

			{#if writeOnly || (device && !device.capabilities.canRead)}
				<p>
					This device can’t be tested: its EQ can be written but not read, so the test couldn’t put
					yours back.
				</p>
			{:else if profileId && !protocol && !busy}
				<p>
					eqcaps has the limits of this device’s EQ, but can’t talk to it, so it can’t be tested.
				</p>
			{:else if protocol && !pulled && !busy && !error}
				<section class="space-y-3">
					{#if !profile}
						<p class="text-sm">
							eqcaps can try to read this device with the protocol its USB vendor usually uses.
						</p>
						<label class="flex items-center gap-2 text-sm">
							Bands to read
							<input
								type="number"
								min="1"
								max="64"
								bind:value={() => bandsWanted, (n) => session.setBands(n)}
								class="w-20 rounded border border-zinc-300 bg-white px-2 py-1 dark:border-zinc-700 dark:bg-zinc-900"
							/>
						</label>
					{/if}
					<button
						type="button"
						class="rounded bg-teal-700 px-3 py-2 text-sm text-white disabled:opacity-40"
						disabled={locked}
						onclick={read}
					>
						Read the EQ
					</button>
				</section>
			{/if}

			{#if evidence && device && profile && !listedEq}
				{#key chosen}
					<DeviceTest
						{device}
						{profile}
						report={evidence.report}
						handoff={evidence.handoff}
						{groupBase}
						bind:running={testing}
						onreconnect={(d) => session.adopt(d)}
					/>
				{/key}
			{/if}

			{#if !testing}
				<div class="space-y-3 border-t border-zinc-200 pt-4 dark:border-zinc-800">
					{#if pulled && channels}
						{const apart = $derived(channels.length > 1)}
						<details open={!profile || !!listedEq}>
							<summary class="cursor-pointer font-medium">
								The EQ on the device now
								{#if oddities}
									<span class="text-sm font-normal text-amber-700 dark:text-amber-400">
										· {oddities === 1 ? 'one thing' : `${oddities} things`} the profile says it can’t
										hold
									</span>
								{/if}
							</summary>
							<div class="mt-3 space-y-4">
								{#if protocol?.eqs?.length}
									<label class="flex items-center gap-2 text-sm">
										EQ
										<select
											bind:value={() => eqId, (id) => useEq(id)}
											disabled={locked}
											class="rounded border border-zinc-300 bg-white px-2 py-1 dark:border-zinc-700 dark:bg-zinc-900"
										>
											<option value="">{profile?.engine ?? 'The profile’s own'}</option>
											{#each protocol.eqs as eq (eq.id)}
												<option value={eq.id}>{eq.name}</option>
											{/each}
										</select>
									</label>
								{/if}
								<div>
									<h3 class="font-medium">
										{pulled.filters.length} bands{pulled.slot !== undefined
											? `, preset ${pulled.slot}`
											: ''}{!apart && pulled.preamp !== undefined
											? `, preamp ${formatField('preamp', pulled.preamp)} dB`
											: ''}
									</h3>
									{#if eqShown}
										<p class="mt-1 text-sm">{channelsText(eqShown, apart)}</p>
									{/if}
								</div>

								{#each channels as ch (ch.channel ?? '')}
									<div>
										{#if ch.channel}
											<h4 class="font-medium">
												{ch.channel} channel{ch.preamp !== undefined
													? `, preamp ${formatField('preamp', ch.preamp)} dB`
													: ''}
											</h4>
										{/if}
										<table class="mt-1 text-sm">
											<thead class="text-xs text-zinc-500">
												<tr>
													<th class="px-2 text-left font-normal">Band</th>
													<th class="px-2 text-left font-normal">Type</th>
													<th class="px-2 text-right font-normal">Hz</th>
													<th class="px-2 text-right font-normal">dB</th>
													<th class="px-2 text-right font-normal">Q</th>
												</tr>
											</thead>
											<tbody class="font-mono tabular-nums">
												{#each ch.filters as f, i (i)}
													<tr class="border-b border-zinc-100 dark:border-zinc-900">
														<td class="px-2 py-0.5">{i + 1}</td>
														{#if f}
															<td class="px-2">{f.type}</td>
															<td class="px-2 text-right">{formatField('freq', f.freq)}</td>
															<td class="px-2 text-right">{formatField('gain', f.gain)}</td>
															<td class="px-2 text-right">{formatField('q', f.q)}</td>
														{:else}
															<td class="px-2 text-zinc-400" colspan="4">off</td>
														{/if}
													</tr>
												{/each}
											</tbody>
										</table>
										<p class="mt-1 text-xs text-zinc-500">Values as the device stores them.</p>
									</div>

									{#if ch.findings}
										{const lines = $derived(findingLines(ch.findings, ch.filters))}
										{const which = $derived(
											ch.channel ? `the ${ch.channel.toLowerCase()} channel` : ''
										)}
										<div>
											<h3 class="font-medium">
												Check {which ? `${which} ` : ''}against {profile?.id}{listedEq
													? ` (${listedEq.name})`
													: ''}
											</h3>
											{#if lines.length === 0}
												<p class="mt-1 text-sm text-emerald-700 dark:text-emerald-400">
													Everything {which || 'the device'} holds fits the profile.
												</p>
											{:else}
												<p class="mt-1 text-sm">
													The device holds values the profile says it can't. Either the profile is
													too strict, or the device was set by an app that ignores it:
												</p>
												<ul class="mt-1 list-disc pl-5 text-sm">
													{#each lines as line, i (i)}<li>{line}</li>{/each}
												</ul>
												<!-- eslint-disable svelte/no-navigation-without-resolve -- GitHub, not a route -->
												<a
													class="mt-2 inline-block text-sm"
													target="_blank"
													rel="noopener"
													href={wrongConstraintIssueUrl({
														profile: profile?.id ?? '',
														wrong: lines.join('\n'),
														evidence: `Read back from ${which || 'the device'} with the eqcaps inspector:\n${readBackText(ch.filters)}`
													})}
												>
													Report it as a wrong constraint
												</a>
												<!-- eslint-enable svelte/no-navigation-without-resolve -->
											{/if}
										</div>
									{/if}
								{/each}

								{#if odd.length > 0}
									<div class="text-sm">
										<h3 class="font-medium">Stored coefficients</h3>
										<p class="mt-1">
											The device also stores each band as filter coefficients. Here they are another
											filter than the band's type, frequency, gain and Q:
										</p>
										<ul class="mt-1 list-disc pl-5">
											{#each odd as o (o.band)}
												<li>Band {o.band}: up to {o.db.toFixed(1)} dB apart</li>
											{/each}
										</ul>
										<p class="mt-1 text-xs text-zinc-500">
											The app that set this EQ wrote them so. The test’s sound check tells which of
											the two the device plays.
										</p>
									</div>
								{/if}
								<button type="button" class="text-sm underline" disabled={locked} onclick={read}>
									Read it again
								</button>
								{#if listedEq}
									<p class="text-xs text-zinc-500">
										The test is for the device’s main EQ. Choose that above to run it.
									</p>
								{/if}
								{#if evidence && !listedEq}
									{#key evidence.report}
										<EvidenceReview
											report={evidence.report}
											handoff={evidence.handoff}
											{groupBase}
										/>
									{/key}
								{/if}
							</div>
						</details>
					{/if}

					{#if evidence && device && !listedEq}
						<details>
							<summary class="cursor-pointer font-medium">Find out what its app allows</summary>
							<div class="mt-3">
								{#key pulled}
									<GuidedRead
										{device}
										first={pulled!}
										report={evidence.report}
										handoff={evidence.handoff}
										{profile}
										{groupBase}
										onreconnect={(d) => session.adopt(d)}
									/>
								{/key}
							</div>
						</details>
					{/if}

					<details>
						<summary class="cursor-pointer font-medium">Profile, protocol and USB details</summary>
						<div class="mt-3 space-y-4">
							{#if matches.length > 0 || profileId}
								<div>
									<h3 class="font-medium">Profile</h3>
									{@render matchList()}
								</div>
							{/if}
							{#if protocol}
								<div>
									<h3 class="font-medium">Protocol</h3>
									<p class="mt-1 text-sm">
										<span class="font-mono">{protocol.handler}</span>
										{#if driver?.source === 'match'}
											<span class="text-zinc-500">
												· from {driver.profileId}, which this device also matches
											</span>
										{/if}
										{#if protocol.experimental}
											<span class="text-amber-700 dark:text-amber-400">
												· unconfirmed for this device
											</span>
										{/if}
									</p>
								</div>
							{/if}
							{#if device}
								{const c = $derived(device.capabilities)}
								<p class="text-xs text-zinc-500">
									Reads {c.canRead ? 'yes' : 'no'} · writes {c.canWrite ? 'yes' : 'no'} · preamp
									{c.readsPreamp ? 'read' : 'not read'} · preset slots {c.slots.length || 'none'}
									{c.disconnectOnSave ? '· reconnects after saving' : ''}
								</p>
								{#if profile}
									<table class="w-full text-left text-xs">
										<thead class="text-zinc-500">
											<tr>
												<th class="font-normal"></th><th class="font-normal">Profile</th><th
													class="font-normal"
												>
													Wire
												</th>
											</tr>
										</thead>
										<tbody>
											{#each wireRows(profile, c.wire) as row (row.field)}
												<tr class="align-top">
													<td class="pr-2">{row.field}</td><td class="pr-2">{row.profile}</td><td>
														{row.wire}
													</td>
												</tr>
											{/each}
										</tbody>
									</table>
									<p class="text-xs text-zinc-500">
										What the protocol's frames can carry explains rounding in the read-back.
									</p>
								{/if}
							{/if}
							<div>
								<h3 class="font-medium">Identity</h3>
								<pre class="mt-1 font-mono text-sm whitespace-pre-wrap">{identityText(
										chosen.identity
									) || 'The browser shows nothing that identifies this device.'}</pre>
								<p class="mt-1 text-xs text-zinc-500">
									Serial numbers and Bluetooth addresses are never read.
								</p>
							</div>
							{#if chosen.kind === 'hid'}
								<div>
									<h3 class="font-medium">HID descriptor</h3>
									<pre
										class="mt-2 max-h-80 overflow-auto rounded bg-zinc-100 p-3 font-mono text-xs dark:bg-zinc-900">{descriptorText(
											chosen.collections
										)}</pre>
								</div>
							{/if}
						</div>
					</details>
				</div>
			{/if}
		</div>
	{/if}
</div>
