# Decisions

Each decision as a rule, and what holds it: the check that fails when it is broken, or judgment.
Numbers are stable (code cites them as `D39`). The reasons, the rejected alternatives and the
dated amendments are in this file as of
[v0.6.1](https://github.com/potatosalad775/eqcaps/blob/v0.6.1/docs/DECISIONS.md) and in `git log`.
To change a decision, edit its entry and SPEC in the same change; a new one takes the next free
number. A rule a script can check becomes a check, and its entry shrinks to the pointer.

## Scope

### D1. Standalone, vendor-neutral project
Every app is one consumer among several; nothing app-specific enters the format or the data.
Held by: judgment.

### D2. Constraint data ≠ wire format
Profiles say which values an engine accepts. Bytes, frames, commands and wire grids are handler
code. The engine never reads `protocol`.
Held by: `eslint.config.js`; the rest by judgment.

### D3. Profiles are device-keyed; sharing through `extends`
One profile per EQ engine. Families share an `abstract` base, flattened at build time.
Held by: `packages/core/src/flatten.test.ts`.

### D16. Software EQ targets are first-class
Held by: `conformance/v1/profiles/examples/g-equalizer-apo.json`.

### D27. Android consumer: a Capacitor app on the TypeScript stack
The native USB plugin stays protocol-free, so the bridge's transports carry no browser types.
Held by: `eslint.config.js`; the rest by judgment.

## Format

### D4. Template + override, replace-merge
A slot override replaces a key, never deep-merges it (SPEC §5.2).
Held by: `conformance/v1/resolveSlot.json`.

### D5. Domain forms and tolerance
Held by: `conformance/v1/project.json`.

### D6. Variants: per-field first match, acyclic
Held by: `conformance/v1/resolveSlot.json`.

### D7. No `mode`
"Graphic" is derived: every slot's frequency is fixed.
Held by: judgment.

### D8. Slot assignment is an explicit operation
Held by: `conformance/v1/assign.json`.

### D11. Closed rule set, no expression language
New rules arrive as minors; an unknown rule is surfaced, never ignored.
Held by: `conformance/v1/validate.json`; the rest by judgment.

### D13. JSON Schema is the structural source of truth
`profile.schema.json` is hand-written and everything else structural is generated from it. Code
imports the generated value lists and never types one again. `core` has no dependencies.
Held by: `scripts/codegen.ts`, `eslint.config.js`; the rest by judgment.

### D14. Published files are flat; consumers are lenient
Held by: `packages/client/test/client.test.ts`.

### D17. Provenance
`meta.sources[]` says where each claim comes from, by kind.
Held by: `packages/build/test/pipeline.test.ts`; the rest by judgment.

### D22. Filter types are Equalizer APO's codes
`LSQ`/`HSQ` are converted at the app's boundary, never written in profiles.
Held by: `conformance/v1/profiles/cases/schema-filter-type-unknown.json`.

### D28. Verification levels and governance
Inherited sources never count. Every merge needs a maintainer's approval, who checks `by`
(SPEC §10).
Held by: `conformance/v1/profiles/cases/status-needs-evidence.json`; the rest by judgment.

### D36. Format v1 frozen (2026-10-03)
SPEC changes only by additive minors (SPEC §15); anything else waits for v2.
Held by: `packages/build/test/compat.test.ts`; the rest by judgment.

### D37. Group profiles are marked in the data
A device gets its own profile, extending the group's base and not the group.
Held by: `packages/build/test/data.test.ts`; the rest by judgment.

### D39. No calibration: profiles hold what a device is told
Domains hold the value the device is told, unit conversions folded in. A reported quirk goes in
`meta.notes` as a warning and is never corrected for: firmware changes it without notice, and
vendor apps don't correct. A conversion the vendor's app makes on the way to the device is a
`protocol` option of the handler, and the domain stays in the app's units.
Held by: judgment.

### D42. Profiles name their protocol
`protocol` names a handler and its settings, inherited from the base. Data uses only what the
released bridge reads.
Held by: `scripts/released-bridge.test.ts`, `packages/device-bridge/test/protocols.test.ts`.

### D43. Match fields take lists; group profiles yield at equal specificity
A match field takes a list rather than one entry per combination. `productName` matches exactly,
trailing spaces included. A device may claim an id its group lists.
Held by: `conformance/v1/profiles/cases/match-group-yields.json`; the rest by judgment.

### D44. The bypass preset is marked in the data; protocol-family bases
Held by: `packages/build/test/data.test.ts`.

### D48. Writable presets are marked in the data: format 1.1 (2026-10-10)
An app never writes over a preset that isn't `writable`.
Held by: `conformance/v1/profiles/cases/protocol-writable-presets.json`; the rest by judgment.

### D49. Device controls: format 1.2 (2026-10-28)
Every control in `data/` has a `role` (SPEC §9.1) or is a listed vendor setting. Apps write a
control only when the user changes it and never raise a volume on their own.
Held by: `packages/build/test/data.test.ts`; the rest by judgment.

### D53. A device's other EQs are listed in its profile: format 1.3 (2026-11-20)
Held by: `packages/core/src/eqs.test.ts`, `packages/device-bridge/test/qudelix.test.ts`.

### D54. Independent left and right channels: format 1.4 (2026-11-21)
Held by: `packages/device-bridge/test/handlers.test.ts`.

### D55. A listed EQ has channels of its own: format 1.5 (2026-11-21)
Held by: `packages/core/src/eqs.test.ts`.

### D57. A control can be a setting of one EQ: format 1.6 (2026-11-22)
Held by: `packages/core/src/eqs.test.ts`.

## Engine

### D9. Measurement-name binding lives in the consumer
Held by: judgment.

### D10. Auto-apply policy (consumer guidance)
Auto-apply only for a connected device with a unique match at specificity ≥ 3; never silently
rewrite the user's filters.
Held by: judgment.

### D12. Enforcement is consumer policy
`validateList` while editing, `plan` (D56) before every device write. When to write is the app's.
Held by: judgment.

### D15. Normative vs informative engine behaviour; conformance vectors
Held by: `packages/core/test/conformance.test.ts`, `packages/core/test/properties.test.ts`.

### D30. Engine semantics pinned down by the reference implementation
Held by: `scripts/conformance.ts`.

### D45. fit writes flat bands
Held by: `packages/core/src/fit.test.ts`.

### D46. complete takes hints
Held by: `packages/core/src/complete.test.ts`.

### D47. Fillers spread out and sit on nominal frequencies
Held by: `packages/core/src/complete.test.ts`.

### D56. The write recipe is an engine operation: `plan` (2026-11-21)
Held by: `packages/core/src/plan.test.ts`, `conformance/v1/plan.json`.

## Tooling and distribution

### D18. Static hosting plus npm
No server, no database.
Held by: judgment.

### D19. Contributions via GitHub only
Held by: judgment.

### D20. The device bridge lives here
Nothing in `schema/`, `data/`, `core` or `client` depends on it.
Held by: `eslint.config.js`.

### D21. Tech stack
Held by: `scripts/docs-check.ts`; the rest by judgment.

### D24. Name and home
Held by: judgment.

### D25. Licenses: code MIT, data CC0-1.0
Code is MIT; `data/`, `schema/`, `conformance/` and every published JSON file are CC0-1.0.
Nothing is copied from devicePEQ's captured vendor bundles or reverse-engineered notes
(`fiio-js-capture/`, `walkplayJS/`, `walkplayPreprocessor/walkplay.js`, `Q5K/`,
`bluetooth_tools/`), nor from any vendor's code or app: facts only, cited as sources.
Held by: judgment.

### D26. No upstream coordination
`data/` is maintained by hand, the Walkplay groups' `match.usb` excepted (D51).
Held by: judgment.

### D32. Data pipeline, client and releases
The client reports failures through `onError` and never throws into the app. A release is the
owner's, run locally.
Held by: `packages/client/test/client.test.ts`; the rest by judgment.

### D33. Device bridge: transports, codecs and sessions
A codec writes what it is given, rounded onto the wire grid, and never clamps, pads or converts:
what the wire can't carry is a `BridgeError` before anything is sent. Tests use recorded device
answers and codec round trips, never devicePEQ's bytes.
Held by: `packages/device-bridge/test/codecs.test.ts`, `eslint.config.js`; the rest by judgment.

### D50. The vendor's own app is the reference (2026-11-01)
What a handler sends and what the data says follow the vendor's own app, read for facts only
(D25), and change to match it without waiting for a recording. Recorded device answers come
next, and devicePEQ `0617f38` only where no app is known. Deviate only where the app is plainly
broken, and say so in the notes. Behaviour only one vendor's app has is a handler option.
Held by: judgment.

### D51. Walkplay's groups are generated from its product catalog (2026-11-12)
The groups' `match.usb` is never edited by hand: edit `extra` in `data/catalogs/walkplay.json`.
The snapshot is refreshed outside this repository and reaches `main` only by a reviewed pull
request.
Held by: `scripts/walkplay-catalog.ts`; the rest by judgment.

### D52. How a vendor app was read stays out of the repository (2026-11-12)
The repository holds the facts read from a vendor app, with the app, its version and the date.
How it was read (tools, steps, scripts, vendor addresses, vendor material) and any name from
inside the app stay out, in source refs, plans, comments and test names too. The WebHID
recorder's adapters are the one exception.
Held by: judgment.

### D34. Inspector: a static SvelteKit SPA on the same origin as the data
Testable logic lives in plain `.ts` under `src/lib/`; routes stay thin.
Held by: judgment.

### D35. Inspector editor, submission and evidence files
A read-back is `community` evidence: it shows what a device holds, not its limits.
Held by: `apps/inspector/src/lib/editor.test.ts`; the rest by judgment.

### D40. The inspector writes to a device only in the device test (amended 2026-12-24)
Until then it never wrote. Everything else opens devices for reading only.
Held by: `apps/inspector/src/lib/writes.test.ts`.

### D41. Guided reads
Held by: `apps/inspector/src/lib/guided/guided.test.ts`.

### D58. The device test (2026-12-24)
One button answers whether a profile and its handler are right for a device. The test keeps the
user's EQ before the first write, sends EQs made from the profile, reads each back, and puts the
user's EQ back whatever happened, reading it to be sure. It saves nothing where the protocol allows
that, and doesn't start where it couldn't put the EQ back. With a cable from the device's output to
an input it also plays a sweep and compares what it hears with what it sent. Its result is in plain
words; numbers and curves are under "Details". The file is cited as `measurement` if it listened,
else as `community`, and what it finds goes in `meta.notes`, never into a correction (D39).
Held by: `apps/inspector/src/lib/device-test/device-test.test.ts`,
`apps/inspector/src/lib/listen/listen.test.ts`; the wording by judgment.

## Archived

No longer apply. Their numbers are not reused, and a citation of one says "archived".

### D23. Seed data is imported and marked draft (archived)

### D29. Domains are written values; realization laws are profile data (archived)

### D31. Seed import: what was taken and how (archived)

### D38. Probe mode: engine, strategy and evidence (archived)
