// Device controls (SPEC §9.1): which values a control takes, and whether it exists on the device
// right now. The bridge checks writes with these; apps use them to show what the device offers.

import { near, onGrid } from './domain.ts';
import { firmwareInRange } from './firmware.ts';
import type { Control } from './types/schema.generated.ts';
import type { CONTROL_ROLES } from './types/values.generated.ts';

/** What each control role means, in one line: the definition apps and profile authors go by. */
export const CONTROL_ROLE_MEANINGS: Readonly<Record<(typeof CONTROL_ROLES)[number], string>> = {
	volume: "The device's playback volume.",
	'output-gain': 'An amplifier gain or level switch, apart from the volume.',
	'dac-filter': "The DAC's reconstruction filter.",
	upsampling: 'Whether, or how, the device upsamples what it plays.',
	'usb-mode': 'The USB audio class or descriptor set the device presents.',
	'sound-mode': 'A game, surround or similar processing mode.',
	light: 'An indicator light.',
	'tone-bass': 'A bass tone control.',
	'tone-treble': 'A treble tone control.',
	'amp-mode': "The amplifier's operating class, such as class AB or class H.",
	'mic-gain': 'The gain of a built-in microphone input.',
	'balance-left': 'The gain of the left output channel alone.',
	'balance-right': 'The gain of the right output channel alone.',
	'noise-control': "A headset's noise cancelling and transparency modes.",
	'mic-noise-reduction': 'Noise reduction on a built-in microphone.',
	'prompt-tone': "The device's own announcement sounds.",
	'prompt-tone-volume': "The level of the device's announcement sounds.",
	mute: 'Silences the output.',
	input: 'The source the device plays.',
	output: 'The outputs the device plays to.',
	balance: 'One value for both channels, negative towards the left.',
	polarity: "The output's absolute phase.",
	crossfeed: 'Feeds some of each channel into the other, for headphones.',
	'display-brightness': "A screen's brightness, where `light` is an indicator's.",
	headroom:
		"A fixed cut the device applies with an EQ so that boosts don't clip, beside that EQ's preamp."
};

/** The current value of each control by id; null or missing for one not read, or absent. */
export type ControlValues = Readonly<Record<string, number | null | undefined>>;

/** Whether `control` takes `value`: 0 or 1 for a toggle, a listed value, or a number in range. */
export function controlTakes(control: Control, value: number): boolean {
	if (!Number.isFinite(value)) return false;
	switch (control.kind) {
		case 'toggle':
			return value === 0 || value === 1;
		case 'choice':
			return (control.values ?? []).some((v) => near(v.value, value));
		case 'range': {
			const r = control.range;
			if (!r) return false;
			const inside = (value > r.min || near(value, r.min)) && (value < r.max || near(value, r.max));
			return inside && ('step' in r ? onGrid(value, r.step) : true);
		}
		default:
			return false;
	}
}

/**
 * Whether a control exists on the device now: the device's firmware is in its `firmware` range
 * (unknown firmware fails one), and the control its `when` names holds one of the listed values.
 */
export function controlPresent(
	control: Control,
	device: { firmware?: string | null; values: ControlValues }
): boolean {
	if (control.firmware && !firmwareInRange(control.firmware, device.firmware ?? undefined)) {
		return false;
	}
	if (control.when) {
		const current = device.values[control.when.control];
		if (current === null || current === undefined) return false;
		if (!control.when.values.some((v) => near(v, current))) return false;
	}
	return true;
}

/** The controls whose current value stops the device applying its EQ (`disablesEq`). */
export function eqDisabledBy(controls: readonly Control[], values: ControlValues): Control[] {
	return controls.filter((c) => {
		const v = values[c.id];
		return v !== null && v !== undefined && (c.disablesEq ?? []).some((d) => near(d, v));
	});
}
