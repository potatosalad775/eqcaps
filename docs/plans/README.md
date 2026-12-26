# Plans

Work in progress, one file per effort: what it is for, what was found, what is open. A plan is a
working note, not a source of truth, and not a changelog: `git log` has what changed. The format is
defined only in [../SPEC.md](../SPEC.md) and decisions are recorded in
[../DECISIONS.md](../DECISIONS.md). Once the work has landed and nothing cites the plan, it is
deleted: the repository's history keeps it.

| Plan | Status |
| --- | --- |
| [fosi-audio.md](fosi-audio.md) | The DS3 recorded and `maintainer-verified`; next the inspector reading the firmware and controls, and profiles for the C1, C3, ZH1 and ZH3 once their preset layout is known (a recording, or the handler writing after the built-in presets as the app does) |
| [nicehck.md](nicehck.md) | All four of the owner's NICEHCK devices recorded and `maintainer-verified`; the Octave waits for an owner to record it |
| [walkplay.md](walkplay.md) | Walkplay's web and Android apps followed by every group (schemes 17, 19 and 30 on the KT Micro handler, scheme 24 on the CB1100AU one) and 12 of the 19 other-brand profiles, schemes 26, 28 and 2801 on the MT2000 one, scheme 27 on the CX31993 one; next a recording of a Walkplay-scheme device, the pre-gain in byte 34, noise reduction, the seven profiles the catalog can't place, a scheme 24 device to try the CB1100AU handler and the four TANGZU profiles on, a scheme 26, 28 or 2801 device to try the MT2000 handler on, a scheme 27 device to try the CX31993 handler on, and scheme 32, not read yet |
| [tanchjim.md](tanchjim.md) | The KT Micro (FeiFan) and Walkplay (TTGK) devices follow the app; the FOLA tried, not yet `maintainer-verified`; next its by-ear pass, the TTGK coefficient test, a recording and the Space II retest; the Luna has no EQ |
| [agent-docs.md](agent-docs.md) | AGENTS.md cut to what no check or doc carries after a fresh-session comparison of three sizes (2026-12-08); the D39 and D43 lines kept |
| [kiwi-ears.md](kiwi-ears.md) | Follows the web EQ; the Allegro Mini recorded and `maintainer-verified`; the SpaceTouch SPV4040B at `0666:0999` drafted on `walkplay-hid`; next whether the global gain acts before or after the EQ, and the devices nobody here has |
| [moondrop.md](moondrop.md) | Follows the web app (1.8.0); every profile `draft`, nothing confirmed on a device; next a device to test on, a recorder adapter and the newer build compared |
| [fiio.md](fiio.md) | FiiO, Snowsky and JadeAudio follow FiiO Control 4.5.5, all `draft`; next the K17 family and the K15 over serial, a recorder adapter for the band counts, and the EQ switch |
| [qudelix.md](qudelix.md) | The 5K and 5K Plus follow the Chrome app 4.0.3.1 and are `maintainer-verified` (both EQs, the headphone EQ's left and right apart, the settings as controls); the T71 `draft` and `experimental`; next the settings checked against the app's screen |
| [topping.md](topping.md) | Topping Home drives five families; the DX5 II `maintainer-verified` (EQ, configs, settings, left and right apart), the other four `draft`; next recording them, their settings as controls, and the D900's config layout |
| [null-audio.md](null-audio.md) | Null Audio's KT02H20 DACs follow its web app on the KT Micro handler; the owner's EUC-01 cable (its own USB id and profile) recorded with the app and `maintainer-verified`, the profile for the app's own USB id `draft`; next the other filter types by ear, the gain steps the app doesn't offer, register 0x02 and the products that share the app's USB id |
| [azla.md](azla.md) | AZLA's web EQ followed for the A500, SMART DAC, THREE STARS and JYP, every profile `draft`, nothing confirmed on a device; the AIM's KT0210 handler written, its profile waiting for a bridge release; next that profile, a device to record, JYP's USB id and whether the A500 answers a band read |
