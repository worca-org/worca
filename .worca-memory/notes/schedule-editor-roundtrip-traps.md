---
name: schedule-editor-roundtrip-traps
description: When editing or reviewing a schedule editor (New schedule dialog, schedule sheet): stored rules a no-op Save rewrites, and guards the sheet held with no test
paths: ui/public/scheduled-runs/schedule-dialog.mjs, ui/public/scheduled-runs/schedule-dialog-words.mjs, ui/public/schedule-sheet.mjs
updated: 2026-12-12T10:46:43.222Z
author: Denislav Prinov
---

Found by the New schedule dialog review lane (2026-12-12, checkpoint f7c29a82c); every dialog test was green on each.

**A no-op Edit > Save must send back the stored rule.** Probe it, never read it: open `openScheduleDialog({ mode:
'edit', initial: { rule, overlap:'queue', maxFailures:5, ifMissed:'skip', graceMin:30 }, submit })`, press `.sx-ns-ok`,
`deepEqual(sent.repeat.rule, normalizeRule(rule).rule)`. Run it over weekly interval 2, monthly 7th, a times list,
a step with a range, monthly last + count end, an until end, another `tz`.
- Trap: the step range reads `from === '00:00'` / `to === '23:59'` as "no range" and seeds the OTHER end with the
  defaults `09:00` / `18:00` (dialog `from:`/`to:` state lines, copied from the sheet). A stored `00:00-18:00` comes back
  `09:00-18:00`, `08:00-23:59` comes back `08:00-18:00`. The dialog itself can store such a range (Only between 00:00).
  Seed each end from the stored step whenever `between` is true. Fixed in fix cycle 1 (`storedRange`), pinned by
  `ui-schedule-dialog-subdaily` "edit: a stored range that starts at 00:00 or ends at 23:59...".

**The sheet's refusals had no test, so a port drops them silently.** The checkpoint sheet refused a rule with no
future run (`previewOccurrences` empty -> "This schedule has no future run.", Save disabled); no test pinned it and the
dialog lost it. On Edit, an Ends date in the past then PATCHes, and `updateSchedule` -> `materializeNext` sets the
series `ended` ("reached its end and will not run again"); `POST /api/run` answers the API words "repeat.rule has no
future occurrence". Before porting a sheet path, list every `problem =` / disabled-Save branch of the old painter and
give each a row. Fixed in fix cycle 1: `NO_FUTURE_RUN` in `refusal()` and the Check paint, pinned by two rows of the
`ui-schedule-dialog` refusal table (edit and new). A raw `PATCH /api/schedules/:id` (`scheduleVerb('patch')`) still has
no such refusal; the Chat edit and the CLI refuse on their own.

**"Has a future run" for an EDITED series needs `firedCount: runsCount`** (review cycle 2; the fix cycle missed it).
`nextOccurrence`/`previewOccurrences` (`recurrence.mjs:270`) apply `end.count` only against `firedCount`, which defaults
to 0, but `materializeNext` passes `firedCount: s.runsCount` (`scheduler.mjs:972`). So a check written as
`previewOccurrences(rule, now, 1)` passes "Ends after 10 runs" on a series that already ran 12 times; the PATCH then
ends it for good while the pills promise 3 starts (the Ends count field seeds to 10). Seen in the dialog, the checkpoint
sheet and the Chat edit (`schedule-spec.mjs:262`). Any client or Chat check of an edited series must take the series'
`runsCount` (the page has it: `schedule-model.mjs` "Runs so far"); new schedules use 0. Kill row: `runsCount: 12`,
Ends after 10 refuses, after 20 submits. Fixed in the dialog in fix cycle 2 (`editSeries` seeds `initial.runsCount`;
the dialog's `firedCount`, edit mode only, feeds `hasFutureRun` and `firstStarts`); the Chat edit still has the gap.
- The kill row needs the BOUNDARY count == runsCount (12 on 12 refuses): with only 10 and 13 a `runsCount - 1` mutant
  stayed green in both dialog and app rows (cycle 3). A fire while the dialog is open is benign (`end.count` is the
  series total, so the run it previews just happens before Save); do not chase it as a TOCTOU.

Also unpinned at the checkpoint too (green there and now): the time-zone line's Change, `maxFailures` range guard,
the sync `pick !== ''` arm. Unpinned in the dialog only: Cancel/Close while a submit is out (only Escape is pinned),
`afterPolicy: 'any'` reopened in `when` mode, a stored `until` end on Edit.

**Opening the dialog from a page other than Schedules** (defragment Schedule… review, 2026-12-12, jsdom-probed):
- `schedulesView.defaults` is the CLIENT constant `{ graceMin: 360, ifMissed: 'run', maxFailures: 3 }`
  (`schedules-view.mjs` `data`) until `schedulesView.load()` runs (Schedules, Runs, group pages only). A fresh boot to
  `#settings/memory` sent `run/360/3` while the server's `scheduleDefaults()` said `skip/30/7`, and `buildResult` always
  posts `ifMissed`/`graceMin`, so the stale values are STORED. The New run form's Schedule… sheet has the same gap. A
  test whose `/api/schedules` answers non-default `defaults` must assert the POST's `ifMissed`/`graceMin`.
- `showView` closes the dialog only on a TOP-LEVEL view change (`prevView !== name`). Opened with `stay` over Settings
  or a project page, a sub-route (Settings tab, Back, the project page closing to `#projects`) leaves it open over
  another page with the opener's controller destroyed. The modal traps no focus, so Tab reaches the page behind.
