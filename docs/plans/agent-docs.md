# Agent docs: one short AGENTS.md of rules

Started 2026-11-01. AGENTS.md, D50 and the `read-vendor-app` skill landed that day; the rules a
script can check moved into `scripts/docs-check.ts` and ESLint's import boundaries on 2026-11-22.

## Why

Agents read CLAUDE.md every session and the rest only when sent there. The rules they must follow
were spread over about 50 decisions, SPEC and the plans, and CLAUDE.md mixed them with
description. It also contradicted a rule: it said protocols come from devicePEQ while D39's dated
note said the vendor app comes first, and agents followed CLAUDE.md.

## Shape

- **AGENTS.md** is the one agent file; CLAUDE.md only imports it (`@AGENTS.md`), as in uniPEQ.
  Short imperatives: what the repo is, commands, sources of truth in order (the vendor's app,
  recorded device answers, devicePEQ), hard rules, where things live.
- **AGENTS.md holds only what no check and no doc carries.** Agents search DECISIONS.md and
  SPEC.md for the rest without being sent there (the comparison below).
- **A rule a script can check is a check, not a line**: it fails `npm run check` or the linter.
- **Skills for repeated procedures.** The first, reading a vendor app, is kept in the maintainer's
  private folder (D52).

## The fresh-session comparison (2026-12-08)

Three AGENTS.md files on the same commit: the rules left after the checks took theirs (5280
bytes), the data and bridge rules alone (2446), and the commands with four lines no check can undo
(882). Two tasks, a new device profile and a per-vendor option on a shared handler, three fresh
sessions each, scored out of 10 by held-out tests and a judge that saw only the diffs. The rule,
written before the runs: the longer file stays only if it wins by 2 of 20.

| AGENTS.md | Profile task, median (range) | Option task, median (range) | Sum |
| --- | --- | --- | --- |
| 5280 bytes | 9.5 (9.5 to 10) | 9.5 (9.5 to 10) | 19.0 |
| 2446 bytes | 10 (10 to 10) | 9.0 (7.6 to 9.5) | 19.0 |
| 882 bytes | 9.05 (9.0 to 9.05) | 8.55 (8.55 to 9.5) | 17.6 |

Neither longer file won by 2, so the 882-byte file is AGENTS.md. Every session with it searched
DECISIONS.md and SPEC.md unprompted. Across all 18, INSPECTOR.md was never opened and
ARCHITECTURE.md once, by a search.

What the short file cost, each in the sessions that had no line for it:

- Two of three left the product name out of `match.usb` though it was given with its trailing
  space (D43).
- One narrowed a gain range for a reported quirk, and one recorded the report nowhere (D39).

One session with the middle file set an unreleased option in data and left
`scripts/released-bridge.test.ts` failing: the check caught what its prose had not prevented.

## Next

- The two lines the short file's slips point at, D39 and D43, are back by the owner's call
  (2026-12-08): no script can check either.
