---
name: schedule-editor-roundtrip-traps
description: When editing or reviewing a schedule editor (New schedule dialog, schedule sheet): stored rules a no-op Save rewrites, and guards the sheet held with no test
paths: ui/public/scheduled-runs/schedule-dialog.mjs, ui/public/scheduled-runs/schedule-dialog-words.mjs, ui/public/schedule-sheet.mjs
updated: 2026-12-12T05:29:10.543Z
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

Also unpinned at the checkpoint too (green there and now): the time-zone line's Change, `maxFailures` range guard,
the sync `pick !== ''` arm. Unpinned in the dialog only: Cancel/Close while a submit is out (only Escape is pinned),
`afterPolicy: 'any'` reopened in `when` mode, a stored `until` end on Edit.
