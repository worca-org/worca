---
name: schedule-dialog-defaults-off-page
description: Read before opening the New schedule dialog or schedule sheet from any page other than Schedules (Memory, New run, Chat): the stored ifMissed/graceMin/maxFailur
paths: ui/public/app.js, ui/public/schedules-view.mjs, ui/public/scheduled-runs/schedule-dialog.mjs, ui/public/schedule-sheet.mjs
updated: 2026-12-12T11:00:24.747Z
author: Denislav Prinov
---

**`schedulesView.defaults` is a placeholder until the Schedules page loads.** `createSchedulesView` starts it as the
built-in `{ graceMin: 360, ifMissed: 'run', maxFailures: 3 }` (`schedules-view.mjs`), and only `load()` replaces it with
the server's `scheduleDefaults()` (Settings › Runs › Scheduled runs). The dialog always POSTs `ifMissed`/`graceMin`
(and `repeat.maxFailures`), so a dialog opened from another page in a session that never visited Schedules STORED the
built-in values over the person's settings (schedule-memory-defragment review, cycle 1, major; the New run form's
Schedule… had the same gap since it was built).

- Take defaults from `newScheduleDefaults()` in `app.js`; never pass `schedulesView.defaults` from a new entry point.
- **A LOADED copy is stale too** (cycle 2, major, probed). Only `schedulesView.load()` refreshes it. A Settings ›
  Scheduled runs Save (`postScheduleDefaults`) does not, and neither does the `settings-changed` frame handler (the
  server does broadcast it on a `schedule` POST). Entering Runs loads the list, so `loaded` is true in most sessions.
  The sequence Runs → change defaults → Memory › Schedule… stored the old values. Read `GET /api/settings` `.schedule`
  on every open, falling back to the built-in ones; do not short-cut on `loaded`. Pin it with a row that visits
  `#schedules` FIRST, then changes the answered defaults, then schedules.
- An example `pick(now, tz, defaults)` that fills ifMissed/graceMin/maxFailures makes the dialog's `defaults` option a
  fallback only, so a row on that path cannot pin it: pin the `initial: null` path (`#new/schedule`) too.
- Pin with a fixture whose `/api/settings` answers NON-built-in values for all three keys (`skip`, 30, 5); the test
  harnesses' default settings body has no `schedule`, so every other row keeps the built-in values.
