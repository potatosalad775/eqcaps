// ==UserScript==
// @name         eqcaps WebHID recorder
// @namespace    https://github.com/potatosalad775/eqcaps
// @version      5
// @description  Records a vendor web app's WebHID traffic, and what the app made of it, for eqcaps' protocol tests. It sends nothing to the device itself.
// @match        https://cc.fosiaudio.com/*
// @match        https://app.nicehck.cn/*
// @match        https://peq.szwalkplay.com/*
// @match        https://equalizer.kiwiears.com/*
// @match        https://home.toppingaudio.com/*
// @match        https://peq.null-audio.com/*
// @run-at       document-start
// @grant        none
// @license      MIT
// ==/UserScript==

// Wraps the page's WebHID calls (HIDDevice.prototype) and logs every report sent and answered.
// An adapter for the vendor app adds snapshots of what the app decoded from those answers, and a
// button that asks the app to run its own reads. The export is a recording for
// packages/device-bridge/test/recordings/ (format in tools/userscripts/README.md). The script
// never writes to a device: everything sent is sent by the vendor app.

(() => {
	'use strict';

	const RECORDER_VERSION = 5;
	const start = performance.now();
	const devices = [];
	const events = [];
	const snapshots = [];
	const deviceIndex = new WeakMap();

	const ms = () => Math.round((performance.now() - start) * 10) / 10;
	const wait = (t) => new Promise((resolve) => setTimeout(resolve, t));
	const hex = (b) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
	const bytes = (data) =>
		data instanceof ArrayBuffer
			? new Uint8Array(data)
			: new Uint8Array(data.buffer, data.byteOffset, data.byteLength);

	function collections(list) {
		return Array.from(list ?? [], (c) => ({
			usagePage: c.usagePage,
			usage: c.usage,
			inputReports: Array.from(c.inputReports ?? [], (r) => r.reportId),
			outputReports: Array.from(c.outputReports ?? [], (r) => r.reportId),
			featureReports: Array.from(c.featureReports ?? [], (r) => r.reportId),
			children: collections(c.children)
		}));
	}

	function indexOf(device) {
		if (!deviceIndex.has(device)) {
			deviceIndex.set(device, devices.length);
			devices.push({
				vendorId: device.vendorId,
				productId: device.productId,
				productName: device.productName,
				collections: collections(device.collections)
			});
		}
		return deviceIndex.get(device);
	}

	function log(device, op, reportId, data, error) {
		const event = { t: ms(), device: indexOf(device), op, reportId };
		// What an adapter leaves out is never held, so it can't be exported.
		if (data !== undefined && adapter?.leaveOut?.(op, bytes(data))) return event;
		if (data !== undefined) event.data = hex(bytes(data));
		if (error !== undefined) event.error = String(error?.message ?? error);
		events.push(event);
		panel.update();
		return event;
	}

	// --- WebHID --------------------------------------------------------------------------------

	const proto = window.HIDDevice?.prototype;
	if (!proto) return;
	const wrap = (name, body) => {
		const original = proto[name];
		proto[name] = function (...args) {
			return body.call(this, original, ...args);
		};
	};
	const sending = (op) =>
		async function (original, reportId, data) {
			// Logged before it is sent: a fast answer can arrive before the send resolves.
			const event = log(this, op, reportId, data);
			try {
				return await original.call(this, reportId, data);
			} catch (e) {
				event.error = String(e?.message ?? e);
				throw e;
			}
		};
	wrap('sendReport', sending('output'));
	wrap('sendFeatureReport', sending('feature-out'));
	wrap('receiveFeatureReport', async function (original, reportId) {
		try {
			const view = await original.call(this, reportId);
			log(this, 'feature-in', reportId, view);
			return view;
		} catch (e) {
			log(this, 'feature-in', reportId, undefined, e);
			throw e;
		}
	});
	wrap('open', async function (original) {
		const result = await original.call(this);
		if (!this.__eqcapsRecording) {
			this.__eqcapsRecording = true;
			this.addEventListener('inputreport', (e) => log(this, 'input', e.reportId, e.data));
		}
		return result;
	});

	// --- Vendor app adapters ---------------------------------------------------------------------

	/** Fosi Audio's web control center: Vue with Pinia stores, one per product. */
	const fosi = {
		id: 'fosi-cc',
		matches: () => location.hostname === 'cc.fosiaudio.com',
		stores: {
			'Fosi Audio DS3': ['ds3Store', 'ds3DeviceInfo'],
			'Fosi Audio C1': ['c1Store', 'c1DeviceInfo'],
			'Fosi Audio C3': ['c3Store', 'c3DeviceInfo'],
			'Fosi Audio ZH1': ['zh1Store', 'zh1DeviceInfo'],
			'Fosi Audio ZH3': ['zh3Store', 'zh3DeviceInfo']
		},
		// The app's own read actions, in an order that works: the firmware sets the band count.
		reads: [
			['getFirmwareVersion'],
			['getEqModeCount'],
			['getAllEqModes'],
			['getAllEqBandParams'],
			['getEqEnable'],
			['getVolume'],
			['getGainMode'],
			['getFilterMode'],
			['getGameMode'],
			['getUpsample'],
			['getCurrentUacMode'],
			['getUacModeInfo'],
			['getLedSwitch', 0],
			['getSampleFormat']
		],
		pinia() {
			return document.querySelector('#app')?.__vue_app__?.config?.globalProperties?.$pinia;
		},
		store() {
			const stores = this.pinia()?._s;
			const name = stores?.get('hidDevices')?.selectedDevice?.productName;
			const [id, stateKey] = this.stores[name] ?? [];
			const store = id && stores.get(id);
			if (!store) throw new Error(`no store for "${name ?? 'no device'}": open its page first`);
			return { id, stateKey, store };
		},
		async readAll() {
			const { store } = this.store();
			const tasks = this.reads
				.filter(([name]) => typeof store[name] === 'function')
				.map(
					([name, ...args]) =>
						() =>
							store[name](...args)
				);
			if (typeof store.runSequence === 'function') await store.runSequence(tasks, 20, 0);
			else for (const task of tasks) await task();
		},
		snapshot() {
			const { id, stateKey, store } = this.store();
			return { store: id, state: JSON.parse(JSON.stringify(store[stateKey])) };
		}
	};

	/**
	 * NICEHCK's web app: React, with the connected device in a zustand store that its components
	 * read through hooks. Answers come back as input reports, after the app's call returns.
	 */
	const nicehck = {
		id: 'nicehck-app',
		matches: () => location.hostname === 'app.nicehck.cn',
		/** Each hook's state in React's committed tree. */
		*hooks() {
			const root = document.getElementById('root');
			const key = root && Object.keys(root).find((k) => k.startsWith('__reactContainer$'));
			const stack = key ? [root[key]] : [];
			while (stack.length) {
				const fiber = stack.pop();
				for (let h = fiber.memoizedState; h && typeof h === 'object' && 'next' in h; h = h.next) {
					yield h.memoizedState;
				}
				if (fiber.sibling) stack.push(fiber.sibling);
				if (fiber.child) stack.push(fiber.child);
			}
		},
		/** The store's state, as a component that reads all of it holds it. */
		state() {
			for (const v of this.hooks()) {
				if (v && typeof v === 'object' && 'hidProductId' in v && v.deviceInfo) return v;
			}
			throw new Error('no device state: connect the device and open its page');
		},
		async readAll() {
			this.state();
			// The callback that sends every read the app makes on connect: firmware, bands,
			// pre-gain, controls. It takes no argument; the one that connects takes the product id.
			let read;
			for (const v of this.hooks()) {
				const fn = Array.isArray(v) ? v[0] : undefined;
				if (typeof fn === 'function' && fn.length === 0 && /\.initInfo\(/.test(String(fn))) {
					read = fn;
					break;
				}
			}
			if (!read) throw new Error("no read action: open the device's page");
			await read();
			// The answers arrive as input reports after the requests are sent.
			const until = ms() + 5000;
			let seen = -1;
			while (ms() < until && seen !== events.length) {
				seen = events.length;
				await wait(400);
			}
		},
		snapshot() {
			// Measurement curves for the app's graph: large, and not the device's.
			const { curves: _curves, ...state } = this.state();
			// Image addresses on the vendor's storage aren't the device's either.
			if (state.deviceInfo) {
				const { imageUrl: _img, previewImageUrl: _preview, ...deviceInfo } = state.deviceInfo;
				state.deviceInfo = deviceInfo;
			}
			return { store: 'device', state: JSON.parse(JSON.stringify(state)) };
		}
	};

	/**
	 * Walkplay's web app (peq.szwalkplay.com): Vue with Pinia stores. It picks a chip class from the
	 * product's SchemeNo and reads the device when it connects; that class isn't reachable from the
	 * page, so there is no Read all: record, connect, use the app, snapshot.
	 */
	const walkplay = {
		id: 'walkplay-peq',
		matches: () => location.hostname === 'peq.szwalkplay.com',
		snapshot() {
			const stores = fosi.pinia()?._s;
			const device = stores?.get('device');
			if (!device?.deviceConnect) throw new Error('no device: connect it in the app first');
			const state = (id, keys) => {
				const s = stores.get(id)?.$state ?? {};
				return Object.fromEntries(keys.filter((k) => k in s).map((k) => [k, s[k]]));
			};
			const eq = ['currentEQ', 'eqType', 'currentEqType'];
			// The product's links and images aren't the device's: leave them out.
			const info = stores.get('product')?.$state?.productInfo;
			const { BaseUrl: _base, CdnUrl: _cdn, Url: _url, Images: _images, ...product } = info ?? {};
			return {
				store: 'pinia',
				state: JSON.parse(
					JSON.stringify({
						device: { ...device.$state, device: undefined },
						product: info ? product : null,
						eq: state('eq', eq),
						eqADC: state('eqADC', eq),
						filter: stores.get('filter')?.$state ?? null,
						micphone: stores.get('micphone')?.$state ?? null,
						mf: stores.get('mf')?.$state ?? null
					})
				)
			};
		}
	};

	/**
	 * Kiwi Ears' web EQ (equalizer.kiwiears.com): Vue with a Pinia store. It reads the device when it
	 * connects, so there is no Read all: record, connect, use the app, snapshot.
	 */
	const kiwiEars = {
		id: 'kiwi-ears-eq',
		matches: () => location.hostname === 'equalizer.kiwiears.com',
		snapshot() {
			const s = fosi.pinia()?._s?.get('equalizerKt');
			if (!s?.selectedDevice) throw new Error('no device: connect it in the app first');
			return {
				store: 'pinia',
				state: JSON.parse(
					JSON.stringify({
						filters: s.filters,
						dacEqEnabled: s.dacEqEnabled,
						globalGainDb: s.globalGainDb,
						globalGainIndex: s.globalGainIndex,
						globalGainConfig: s.globalGainConfig
					})
				)
			};
		}
	};

	/**
	 * Topping's web app (home.toppingaudio.com). It reads the device when it connects and keeps its
	 * state where a script can't reach it, so a snapshot only marks a moment: record, connect, use
	 * the app, snapshot. The level meters (commands 0x7130 and 0x7131) and empty reports arrive many
	 * times a second and say nothing about the protocol; 0x1207 and 0x7133 carry codes that identify the unit.
	 */
	const topping = {
		id: 'topping-home',
		matches: () => location.hostname === 'home.toppingaudio.com',
		leaveOut(op, data) {
			// Between messages the device sends reports of nothing but zeros.
			if (op === 'input' && data.every((b) => b === 0)) return true;
			const at = data[0] === 0x22 ? 0 : 1;
			if (data[at] !== 0x22 || data[at + 1] !== 0x33) return false;
			const command = (data[at + 5] << 8) | data[at + 6];
			return [0x7130, 0x7131, 0x7133, 0x1207].includes(command) && op === 'input';
		},
		snapshot: () => ({ store: 'none', state: {} })
	};

	/**
	 * Null Audio's PEQ Studio (peq.null-audio.com): a plain page that keeps what it read from the
	 * device on hidden elements and what it will write in its band editor. It reads the device when
	 * it connects, and again after a save brings the device back: record, connect, use the app,
	 * snapshot.
	 */
	const nullAudio = {
		id: 'null-audio-peq',
		matches: () => location.hostname === 'peq.null-audio.com',
		snapshot() {
			const text = (id) => document.getElementById(id)?.textContent?.trim() ?? null;
			if (!text('iProduct') || text('iProduct') === '-') {
				throw new Error('no device: connect it in the app first');
			}
			const number = (row, cls) => Number(row.querySelector(cls)?.value);
			const read = [];
			const editor = [];
			for (let i = 0; ; i++) {
				const a = document.getElementById(`a-${i}`);
				const p = document.getElementById(`p-${i}`);
				if (!a || !p) break;
				// Until both of a band's answers have come, the app holds nothing for it.
				read.push(
					a._q === undefined || a._gain === undefined
						? null
						: { type: a._ftype, freq: a._freq, gain: a._gain, q: a._q }
				);
				editor.push({
					type: number(p, '.t-inp'),
					freq: number(p, '.f-inp'),
					gain: number(p, '.g-inp'),
					q: number(p, '.q-inp')
				});
			}
			const first = document.querySelector('#p-0 .t-inp');
			const modes = [...document.querySelectorAll('#gainSwitch .gain-mode')];
			return {
				store: 'page',
				state: {
					product: text('iProduct'),
					firmware: text('iVersion'),
					read,
					editor,
					types: first ? [...first.options].map((o) => Number(o.value)) : [],
					gainStep: typeof window._gainReg === 'number' ? window._gainReg : null,
					gainModes: modes.map((b) => b.dataset.gainMode),
					gainMode:
						modes.find((b) => b.getAttribute('aria-pressed') === 'true')?.dataset.gainMode ?? null
				}
			};
		}
	};

	const adapter = [fosi, nicehck, walkplay, kiwiEars, topping, nullAudio].find((a) => a.matches());

	function takeSnapshot(label) {
		if (!adapter) throw new Error('no adapter for this page');
		snapshots.push({ t: ms(), label, adapter: adapter.id, ...adapter.snapshot() });
		panel.update();
	}

	function exportRecording() {
		const recording = {
			recording: 'eqcaps-webhid',
			version: 1,
			recordedAt: new Date().toISOString(),
			tool: { name: 'eqcaps WebHID recorder', version: RECORDER_VERSION },
			page: { origin: location.origin, path: location.pathname + location.hash },
			userAgent: navigator.userAgent,
			notes: panel.notes(),
			devices,
			snapshots,
			events
		};
		const name = (devices[0]?.productName ?? 'device').toLowerCase().replace(/[^a-z0-9]+/g, '-');
		const date = recording.recordedAt.slice(0, 10);
		const url = URL.createObjectURL(
			new Blob([JSON.stringify(recording, null, '\t') + '\n'], { type: 'application/json' })
		);
		const a = Object.assign(document.createElement('a'), {
			href: url,
			download: `${date}-${name}.json`
		});
		a.click();
		setTimeout(() => URL.revokeObjectURL(url), 1000);
	}

	// --- Panel ----------------------------------------------------------------------------------

	const panel = (() => {
		let root;
		let status;
		let counts;
		let notes;
		const say = (text) => status && (status.textContent = text);
		const run = async (what, action) => {
			say(`${what}…`);
			try {
				await action();
				say(`${what}: done`);
			} catch (e) {
				say(`${what}: ${e?.message ?? e}`);
			}
		};
		function mount() {
			const host = document.createElement('div');
			host.style.cssText = 'position:fixed;right:12px;bottom:12px;z-index:2147483647';
			root = host.attachShadow({ mode: 'open' });
			root.innerHTML = `
				<style>
					div { font: 12px system-ui, sans-serif; background: #111; color: #eee; padding: 8px;
						border-radius: 6px; width: 260px; box-shadow: 0 2px 8px #0008; }
					b { display: block; margin-bottom: 4px; }
					button { font: inherit; margin: 2px 2px 2px 0; }
					textarea { width: 100%; box-sizing: border-box; height: 40px; margin-top: 4px; }
					p { margin: 4px 0 0; color: #aaa; }
				</style>
				<div>
					<b>eqcaps recorder</b>
					<span id="counts"></span>
					<div style="padding:0;box-shadow:none">
						<button id="read" title="Ask the app to run its own reads, then snapshot">Read all</button>
						<button id="snap" title="Snapshot what the app shows now">Snapshot</button>
						<button id="export">Export</button>
						<button id="clear">Clear</button>
					</div>
					<textarea id="notes" placeholder="Notes: firmware, USB mode, what you changed"></textarea>
					<p id="status">Recording. Connect the device in the app.</p>
				</div>`;
			status = root.getElementById('status');
			counts = root.getElementById('counts');
			notes = root.getElementById('notes');
			root.getElementById('read').onclick = () =>
				run('Read all', async () => {
					await adapter.readAll();
					takeSnapshot('read all');
				});
			root.getElementById('snap').onclick = () => run('Snapshot', () => takeSnapshot('manual'));
			root.getElementById('export').onclick = () => run('Export', exportRecording);
			root.getElementById('clear').onclick = () => {
				events.length = 0;
				snapshots.length = 0;
				update();
				say('Cleared.');
			};
			if (!adapter) {
				for (const id of ['read', 'snap']) root.getElementById(id).disabled = true;
			} else if (!adapter.readAll) root.getElementById('read').disabled = true;
			document.body.append(host);
			update();
		}
		function update() {
			if (counts) {
				counts.textContent = `${events.length} reports, ${snapshots.length} snapshots`;
			}
		}
		if (document.readyState === 'loading') {
			document.addEventListener('DOMContentLoaded', mount, { once: true });
		} else mount();
		return { update, notes: () => notes?.value ?? '' };
	})();
})();
