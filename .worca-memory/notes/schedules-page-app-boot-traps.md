---
name: schedules-page-app-boot-traps
description: Read before writing or porting a jsdom test that boots app.js onto #schedules or drives schedules-view.mjs (the one-page Schedules view)
paths: test/ui-*.test.mjs, test/schedules-view*.test.mjs, ui/public/schedules-view.mjs, ui/public/scheduled-runs/*.mjs
updated: 2026-12-12T00:23:10.881Z
author: Denislav Prinov
---

These are traps on the one-page Schedules view (2026-12-12, plan 12-12-26-schedules-page). Each one cost a cycle while porting the old tab tests.

- **An app.js boot needs `DOMParser` on the global.** The page draws every row's chevron and repeat icon through `svgIcon`, which calls the global `DOMParser`. The usual boot list (`window, document, location, localStorage, WebSocket, fetch, navigator`) leaves it out. The paint then throws inside `load()` (`void …then(load)`), so nothing is drawn and no error names the cause. Worse, the async `ReferenceError` is reported under a NEIGHBOURING test of the same file. Add `'DOMParser'` to the boot's global list.
- **A series fixture's `rule` needs an `anchor: 'YYYY-MM-DD'`.** The page walks a series' next three starts (`occurrences` → `nextOccurrence`). `recurrence.mjs` `matchesDate` reads `anchor.y` and throws on a rule without one. The old tab view never walked a rule, so older fixtures (`ui-attribution` SCHED) lacked it.
- **A deep link that lands on a row needs the server list to hold that item.** `#schedules/t:<id>` opens the row after the next `load()`. An id the list does not answer makes `openPending` replace the hash with `#schedules`. Make the mock's `/api/schedules` answer the ticket the POST created (`ui-resume-at` `resumed`, `ui-new-schedule-first` `tickets`). Then assert both the hash and `.sx-row-btn[aria-expanded="true"]`.
- **Clicking `.sx-row-btn` toggles.** A helper that opens a row and reads its Details closes it on its second call: read each row once.
- **To prove a hold with two clicks, dispatch both on the SAME node.** `holdAct` repaints at once, so the first clicked button is detached and still enabled. Dispatch two `MouseEvent('click', { detail: 1 })` on that one node: only `busy.has(key)` stops the second (`ui-schedules-after-card` Cancel row). jsdom's `click()` skips a re-read, disabled button and proves nothing.
- **Equivalent mutant: an `etaAt` on a member row.** `etaNode` makes an eta live only when it reads `in …`/`now`, so `'next'` never counts down. Mutate the eta words too, or drop both At-a-time filters (`!t.after` and `t.runAt !== AFTER_RUN_AT`): each filter alone is equivalent.
