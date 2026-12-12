---
name: schedules-page-app-boot-traps
description: Read before writing or porting a jsdom test that boots app.js onto #schedules or drives schedules-view.mjs (the one-page Schedules view)
paths: test/ui-*.test.mjs, test/schedules-view*.test.mjs, ui/public/schedules-view.mjs, ui/public/scheduled-runs/*.mjs
updated: 2026-12-12T10:27:59.038Z
author: Denislav Prinov
---

These are traps on the one-page Schedules view (2026-12-12, plan 12-12-26-schedules-page). Each one cost a cycle while porting the old tab tests.

- **An app.js boot needs `DOMParser` on the global.** The page draws every row's chevron and repeat icon through `svgIcon`, which calls the global `DOMParser`. The usual boot list (`window, document, location, localStorage, WebSocket, fetch, navigator`) leaves it out. The paint then throws inside `load()` (`void …then(load)`), so nothing is drawn and no error names the cause. Worse, the async `ReferenceError` is reported under a NEIGHBOURING test of the same file. Add `'DOMParser'` to the boot's global list.
- **A series fixture's `rule` needs an `anchor: 'YYYY-MM-DD'`.** The page walks a series' next three starts (`occurrences` → `nextOccurrence`). `recurrence.mjs` `matchesDate` reads `anchor.y` and throws on a rule without one. The old tab view never walked a rule, so older fixtures (`ui-attribution` SCHED) lacked it.
- **A deep link that lands on a row needs the server list to hold that item.** `#schedules/t:<id>` opens the row after the next `load()`. An id the list does not answer makes `openPending` replace the hash with `#schedules`. Make the mock's `/api/schedules` answer the ticket the POST created (`ui-resume-at` `resumed`, `ui-new-schedule-first` `tickets`). Then assert both the hash and `.sx-row-btn[aria-expanded="true"]`.
- **Clicking `.sx-row-btn` toggles.** A helper that opens a row and reads its Details closes it on its second call: read each row once.
- **To prove a hold with two clicks, dispatch both on the SAME node.** `holdAct` repaints at once, so the first clicked button is detached and still enabled. Dispatch two `MouseEvent('click', { detail: 1 })` on that one node: only `busy.has(key)` stops the second (`ui-schedules-after-card` Cancel row). jsdom's `click()` skips a re-read, disabled button and proves nothing.
- **`currentView()` (app.js) is `parseHash()`, not the shown section.** A `history.replaceState` written by a view while its section is hidden (the Runs list, group page and chat cards all call `schedulesView.load()`) flips every `currentView()`/`inRunsView()` gate while the old page stays on screen: the Runs list stops following frames. Any view code that rewrites the hash after an await must first check its section is shown (`shown()`). Probe: `show({ open: unknown })`, add `hidden` to the section, set `#runs`, `await load()`, read `location.hash` (lane C review, 2026-12-12: it read `#schedules`).
- **jsdom refuses focus on a disabled control** (`helpers/focusing.js` `isDisabled`), as Chrome does: a hold repaint that rebuilds the pressed button `disabled` drops a keyboard press's focus to `<body>`, and a jsdom row CAN pin it (focus the button, dispatch `click` with `detail: 0`, settle, read `activeElement`). The calendar's outside-click close reads `getComputedStyle(aside).position`, which is `''` in jsdom: stub `window.getComputedStyle` to answer `absolute` to pin it.
- **A dialog's "focus goes back to the opener only while it is shown" guard** (`schedule-dialog.mjs` `finish`): a row
  that sets `opener.hidden = true` stays green with the `closest('[hidden], .hidden')` check deleted, because jsdom
  does not focus an element that carries `hidden` itself. Move the opener into a parent with the `hidden` CLASS
  (jsdom knows no CSS, so it focuses there) and assert `activeElement !== opener`. The `isConnected` half is
  equivalent in jsdom: focusing a removed node is a no-op.
- **Edit/Change seeding rows need NON-default fixture values.** The app test's `series()`/`ticket()` fixtures carry `overlap: 'skip', maxFailures: 3, ifMissed: 'run', graceMin: 360`, the same as the page `defaults`. So `editSeries` seeding only `rule`, or `changeTicket` seeding `{}` for a one-off, stayed green (lane D review, 2026-12-12). A broken seed silently resets stored run rules on Save. Seed `overlap: 'queue', maxFailures: 5, ifMissed: 'skip', graceMin: 30` and a `runAt` that is not 02:00, then assert the PATCH body's values, not only its keys. Related: the pipelines-changed timer's INNER `currentView()` check runs only for a frame on the page followed by leaving within 1 s; "a frame off the page" is stopped by the outer check.
- **`#confirm-modal` survives a route change; the schedule sheet does not.** `showView` calls `closeScheduleSheet()` and
  `closeStartMenu()` only. A New run hand-off that awaits `confirmModal` and THEN opens the sheet (the example's
  "Replace your task?") opens it over whatever page the person went to, and Save arms the hidden form's pending pick
  (fix-cycle 2 review probe: `app.go('runs')` with the confirm up, answer it, `#schedule-modal` sits over `#runs`).
  After any await in such a hand-off re-check `visit === newFormVisit && currentShownView === 'new'` (`applyCardSettings`).
- **A series' Run now resolves no notice on the server** (`runScheduleNow` makes a forced ticket and returns; a ticket's
  `requestRunNow` resolves its missed/failed notices). A Needs you "missed series" card whose client-side resolve fails
  stays with Run now enabled after a "Run started" toast, and a second press starts a second paid run.
- **Equivalent mutant: an `etaAt` on a member row.** `etaNode` makes an eta live only when it reads `in …`/`now`, so `'next'` never counts down. Mutate the eta words too, or drop both At-a-time filters (`!t.after` and `t.runAt !== AFTER_RUN_AT`): each filter alone is equivalent.
- **The New schedule dialog outlives a per-test `?b=` boot** (2026-12-12, p3t2). Only app.js is cache-busted, so
  `scheduled-runs/schedule-dialog.mjs` (its one-open-dialog slot) is shared by every boot of a file. A dialog left open
  by test N is closed by test N+1's open; test N's app instance then resolves `null` and writes the GLOBAL `location`
  (now test N+1's window), so test N+1's dialog vanishes under `#schedules` with nothing pointing at the cause. Close
  the dialog at the end of every per-test-boot row. `#new/schedule` opens it only after the project and workflow lists
  answer: a per-test boot must wait for `#schedule-dialog` (a 5 ms tick is not enough), and a "never opens over
  another page" row holds `/api/workflows`.
- **Opening the New schedule dialog from another page's app rig** (Memory's Schedule…, 2026-12-12). Three silent fixture
  gaps, each a cycle: (1) `submitNewSchedule` lands only on `res.status === 202`: a `POST /api/run` stub answering 200
  posts once and then never routes (the hash stays put, no error). (2) The dialog's workflow list comes from
  `/api/workflows`: a rig whose default body answers it (ui-projects-view's `memFetch`) drops a preset `workflowId` and
  the dialog shows `wf_auto`. (3) After Schedule, `#schedules/s:<id>` survives only if the mocked `/api/schedules` lists
  that series.
- **A preset `target` is unpinned when the rig's New run project IS the target** (single-project rigs, `lastProject`
  alpha): dropping `target` or the `ex.target` check in `openNewScheduleDialog` stayed green. Kill row: a second existing
  project first in `/api/projects` plus `storage: { 'worca-cc.lastProject': <it> }`, then assert `#sx-ns-project`.
