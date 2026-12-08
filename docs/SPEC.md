# EQ Constraint Profile Format: v1

Frozen as v1 on 2026-10-03 (D36); it grows only by minors that add (§15). This page is the summary.
The exact rules are held by `schema/v1/profile.schema.json`, the issue codes in
`packages/core/src/issues.ts`, the vectors and cases in `conformance/v1/` (§13.8) and the reference
engine in `packages/core`: where this page is silent, they decide. The long text it replaced is
[SPEC.md at v0.6.1](https://github.com/potatosalad775/eqcaps/blob/v0.6.1/docs/SPEC.md).

## 1. Concepts
A **profile** describes one EQ engine: the filter configurations it accepts. An engine has
`bandCount` **slots**; an app holds a list of **filters** `{ type, freq, q, gain }`, and `assign`
maps one onto the other (§13.5). All of it is about **written values**: a field as the engine is
told it, in fixed units: `freq` in Hz, `gain` and `preamp` in dB, `q` as the RBJ Audio EQ Cookbook
defines it for the type. Authors fold in conversions of the value alone (octaves to Q).

## 2. Top level
Required: `schemaVersion` (`"1.<minor>"`, the lowest the profile needs, §15), `id` (permanent public
API), `kind` (`hardware`, or `software` for an app's EQ, which has no `match` and is chosen by id),
`device` (`brand`, `model`, optional `aliases` and `group`, §3), `bandCount` (`null` is unbounded,
software only), `band` (§5), `preamp` (§9) and `meta` (§10). Optional: `engine` (a label, needed
when profiles share a match), `match` (§3), `bands` (§5.2), `rules` (§7), `channels` and `protocol`
(§9). Keys starting with `x-` are extensions, ignored anywhere. Any other unknown key fails CI, but
consumers MUST NOT reject a profile for one (§15).

## 3. Identity and matching (`match`)
`match.usb` and `match.bluetooth` entries are OR-ed and the fields of one entry AND-ed. A field may
list several values and holds if any matches, so an entry stands for every combination.

- A `usb` entry has `vendorId` plus `productId` or `productName`; a `bluetooth` entry has `name` or
  `namePrefix`. Names compare exactly, case and trailing spaces included (D43).
- Specificity, higher wins: vid+pid+name 4, vid+pid 3, vid+name 3, Bluetooth name 2, prefix 1. At a
  tie a device profile beats a group profile; if one remains, the consumer offers a choice.
- `match.firmware` is `{ min, max }`, `max` exclusive, compared as dotted numbers. It is ignored
  when the device's firmware is unknown.
- CI rejects two live profiles that share a combination, unless their `engine` differs or one is a
  group.
- A **group profile** (`device.group: true`) stands for products its match can't tell apart. A
  member's own profile extends the base the group extends, never the group (D37).

## 4. Domains
A numeric field takes one form: a range `{ min, max }`, a stepped range `{ min, max, step }` (the
multiples of `step` in it, with `min` and `max` among them), a set `{ values }` or a locked `{ value
}`. A grid that isn't uniform or isn't anchored at 0 is a set. Every comparison is tolerant:
`near(a, b)` iff `|a − b| ≤ 1e-9 · max(1, |a|, |b|)`.

## 5. Slots
A slot is `{ label?, types, freq, q, gain, variants? }`, its `types` in order of preference.

### 5.2 Template and overrides
`band` applies to every slot, and each `bands[]` entry overrides it for the slots in `index`. The
merge is per key and replaces: an override's `freq` replaces the template's whole, never its `min`
alone (D4). Afterwards every slot defines `types`, `freq`, `q` and `gain`.

### 5.3 Filter types
The RBJ cookbook's filters under Equalizer APO's codes: `PK` peaking, `LSC` and `HSC` shelves, `LPQ`
and `HPQ` 2nd-order low- and high-pass, `BP` band-pass, `NO` notch, `AP` all-pass. `freq` is f0 and
every type takes `q`. Only `PK`, `LSC` and `HSC` use `gain`: for the others it counts as 0. A
vendor's own type is `x-<name>`, an unknown type to consumers (§15).

### 5.4 Graphic EQs need no mode
A slot is freq-locked if its `freq` allows one value. A profile is a graphic EQ iff every slot is.

## 6. Variants (conditional domains)
`"variants": [{ "when": { "gain": { "gt": 0 } }, "freq": { "min": 200, "max": 8000 } }]`

`when` maps fields to conditions that must all hold: `eq`, `gt`, `gte`, `lt`, `lte` on numbers, `eq`
and `in` on `type`. A variant may define `freq`, `q` and `gain`, never `types`. Per field, the first
variant whose `when` holds and which defines the field wins. A variant whose `when` reads A and
which defines F is an edge A → F, and the graph has no cycle.

## 7. Rules (cross-slot)
A closed set. `ascendingFrequency` (`strict`, default true): on the completed slot array (§13.7),
`freq[i] < freq[i+1]`. `minSpacing` (`octaves`): any two active filters are that far apart. A filter
is **active** if its type is gainless or its gain isn't 0. For a rule type it doesn't know, a
consumer MUST tell the user, and MUST NOT present a hardware write as device-conformant.

## 8. Realization (not in v1)
A profile says which values an engine accepts, not how its filters sound. A reported quirk goes in
`meta.notes` and is never folded into a domain (D39). A conversion the vendor's own app makes before
sending is wire format: the bridge applies it, and the domain stays in the app's units.

## 9. Preamp, channels and protocol
`preamp.mode` is `manual` (with a `gain` domain), `auto` (the device makes its own headroom), `none`
or `unknown`. A consumer sends a preamp only where its write path carries one and the mode is
`manual` (the fitted value) or `unknown` (the value wanted).

`channels` is `"linked"` (the default) or `"independent"` (1.4): a filter set and a preamp for each
of left and right, each the whole profile on its own. A consumer runs the engine once per channel,
and MAY drive an independent EQ as linked.

`protocol` names the `handler` of `packages/device-bridge` that drives the device, and its `options`
for this device: the bridge's vocabulary, listed in its README. It never describes the wire (D42),
and the engine never reads it. A preset is `{ id, name }` under the device's own number; `bypass:
true` marks the one that switches the EQ off, and `writable: true` (1.1) a user memory: once any is
marked, the rest are built-in curves an app SHOULD NOT write to. A consumer that doesn't know the
handler or an option treats the device as one it can't drive, and keeps the profile.

### 9.1 Device controls (`protocol.controls`, format 1.2)
The device's settings besides the EQ, each `{ id, name, kind }` and one value the device holds.

- `kind`: `toggle` (0 or 1), `choice` (`values`) or `range` (`range`, in dB only when `unit` says).
- `role` says what the control is, so apps present it alike across devices: `CONTROL_ROLES` of
  `packages/core`. `headroom` is a fixed cut beside an EQ's preamp; `balance` is negative leftwards.
- `eq` (1.6): the control is a setting of one EQ, `true` for the profile's or an id of `eqs`.
- `when`: it exists only while another control holds one of the values. `firmware`: only on those
  versions. `disablesEq`: the values at which the device doesn't apply the EQ. `reconnect`: a write
  can drop the connection, so an app confirms first.

Reading or writing EQ never touches a control, and an app MUST NOT raise a `volume` control unless
the user set that value. A consumer ignores a control whose `id` or `kind` it doesn't know.

### 9.2 Other EQs (`protocol.eqs`, format 1.3)
The EQs the device runs beside the profile's, where they take the same filters: `{ id, name,
bandCount?, presets?, channels? }` (`channels` is 1.5). A listed EQ is the profile with those in
place and no presets but its own; `eqProfile` of `packages/core` builds it. Reading or writing one
EQ never touches another. An EQ of other types or domains is a profile of its own under another
`engine` label. A consumer ignores an EQ whose `id` it doesn't know.

## 10. Provenance (`meta`)
`meta` holds `status`, `sources` and optionally `replacedBy`, `contributors` and `notes`. A source
is `{ kind, ref, date, firmware?, by? }`. Three kinds count toward status: `vendor-docs`,
`vendor-app` (which proves a safe subset of the domain, not always all of it) and `measurement`.
`handler-code` (wire limits only) and `community` (a report or a read-back) don't. `status` records
who checked the evidence (D28): `draft`, `community-verified` (a counting source of the profile's
own), `maintainer-verified` (one with `by`, a maintainer) or `deprecated` (with `replacedBy`).

## 11. Inheritance (authoring files only)
A file under `data/` may be `"abstract": true` (a base, never published) or `"extends": "<id>"`. Its
top-level keys replace the base's, `band` and `protocol` merge per key, and `bands` by slot index.
`id`, `match`, `device` and `meta` are never inherited: the base's sources are copied with `"via"`
and never count toward status. The build flattens, so consumers never implement inheritance.

## 12. Examples
`conformance/v1/profiles/examples/` holds complete profiles, one per shape: a value set, slots split
by type, frequency windows, a variant, a graphic EQ, a base with its device, a software EQ.

## 13. Engine semantics
The reference is `packages/core`. A port implements this section and passes the vectors (§13.8). A
write is `plan`: `fit`, then `complete`, for each channel. While the user edits, `validateList`
(`assign`, then `validate`) flags problems and changes nothing. Throughout, a gainless type's `gain`
is 0, a slot's fields are evaluated `type` first, then in §6's order, and comparisons use `near`
(§4).

### 13.1 `resolveSlot(profile, i, filter?)` (exact)
Merges `band` with slot `i`'s override, selects variants against `filter` when given, and returns
the domains plus `locked`: true per field where exactly one value is allowed.

### 13.2 `project(value, domain, field)` (exact)
Range: clamp. Stepped: clamp, then `floor(c/step + 0.5) · step`. Set: the nearest value, by ratio
for `freq` and `q`, ties to the lower. NaN projects as the neutral value would: 0 for gains, 1 for
`q`, the geometric centre for `freq`. A type the slot doesn't allow becomes its first.

### 13.4 `validate(profile, slots, preamp?)` (exact)
Takes written filters already in their slots and returns violations in a normative order: per slot
the type, then `freq`, `q` and `gain`; `too-many-bands`, once; the rules in profile order; the
preamp. `validateList` is not normative, because it runs `assign`.

### 13.5 `assign(profile, filters)`
Drops the inactive filters and maps the rest onto slots. Normative: if an assignment exists with
every type allowed and every field in its domain, `assign` returns such a one. Which one is
informative: the reference takes a min-cost matching.

### 13.6 `fit(profile, filters, preamp)`
`assign`, then each field projected onto its slot, rules repaired where moving a filter is enough,
and the preamp projected. Normative: it is sound (`feasible` iff `validate` returns nothing), safe
(every value is in its domain), faithful (a valid input comes back unchanged) and idempotent, and
never adds an active filter. It never drops a filter silently to meet a rule, nor approximates
curves.

### 13.7 `complete(profile, slots, { hints? })`
Returns exactly `bandCount` filters for a hardware write. An empty slot takes its hint (what the
slot held before, written flat) or a neutral filler: `PK` if allowed, gain 0, `q` near 1 and a
frequency that keeps `ascendingFrequency`. It warns `not-neutral` or `no-room` where it can't.

### 13.8 Conformance
`conformance/v1/<op>.json` holds the vectors, defined in `conformance/v1/README.md`. `resolveSlot`,
`project` and `validate` must match exactly, order included; `assign`, `fit`, `complete` and `plan`
are checked by their properties. `conformance/v1/profiles/` holds the format's examples and cases.

### 13.10 `plan(profile, wanted, { writesPreamp?, perChannel?, held? })`
What a write sends: `fit`, then `complete` with `held` as hints, per channel. The right channel is
written apart only when `channels` is `"independent"`, `perChannel` is true and `wanted.right` is
given. It is the one place §9's rules for the preamp and the channels apply (D56).

## 14. Published artifacts
Under `/v1/`: `index.json` (an entry per profile with its `match`, `protocol`, `path` and `sha256`,
so a client identifies and drives a device without fetching every profile), `profiles/<id>.json`
(flattened), `bundle.json` (every live profile), `schema/profile.schema.json` and `conformance/`. A
client reads every artifact leniently and never lets a failed load reach the host app: the database
enhances an app and never blocks it. The reference client is `packages/client`.

## 15. Versioning and compatibility
A major gets a new URL prefix, and the old one stays served for at least 12 months. A minor only
adds, and a profile that uses a field of a later minor than its `schemaVersion` is an error.
Consumers check leniently at runtime: unknown keys are ignored, and unknown rule and filter types
are shown to the user, never dropped. Minors so far: 1.1 `writable` presets (D48), 1.2 `controls`
(D49), 1.3 `eqs` (D53), 1.4 independent `channels` (D54), 1.5 an EQ's `channels` (D55), 1.6 a
control's `eq` (D57).
