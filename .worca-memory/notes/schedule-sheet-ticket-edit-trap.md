---
name: schedule-sheet-ticket-edit-trap
description: Read before calling ticketEdit/openScheduleSheet for a waiting run (chat Scheduled line, Schedules page) or reviewing such a caller; also a rig recipe for probi
paths: ui/public/schedule-sheet.mjs, ui/public/ask-panel.mjs, ui/public/chat/run-proposal-lines.mjs, ui/public/schedules-view.mjs
updated: 2026-12-01T03:50:22.851Z
author: Denislav Prinov
---

**`ticketEdit(t)` without `candidates` UNCHAINS an after-run ticket.** `openScheduleSheet` shows the After side only
when `candidates` is a function (`schedule-sheet.mjs` `showKind`, then `kind: showKind && initial.after ? 'after' : 'time'`).
With `t.after` but no `candidates` it opens "Change time" seeded at tomorrow 02:00, and Save returns
`{ scheduledFor, ifMissed, graceMin }`. The PATCH then runs `updateTicket(runAtMs)`, which sets `after_* = NULL` and
`source_from_previous = 0`. The person never sees the chain. Probed 2026-12-01 at b7b5be31d + the compact card diff: the chat
Scheduled line's Edit (`editScheduled`) passed no candidates. Any caller editing a ticket must pass the Schedules page's
`candidates: () => GET /api/schedules/after-candidates?workspaceId=|projectDir=`.

**A schedule action moved off the Schedules page loses the page's in-flight hold.** The page holds a series' Run
now / Skip next (`holdSeries`, #1482 "one click, one run", `schedules-view.mjs:150`) and the Cancel button during its
dependents read. `runScheduleNow` creates a forced ticket on EVERY call (no dedupe), so a chat line's ⋯ → Run now picked
twice while the first POST is out (the route awaits `schedulerTick()`) starts two paid runs. The compact card's
Scheduled line (`run-proposal-lines.mjs` `run()`) had no hold (2026-12-01 review, probe: held `fetch`, two POSTs). Any
new surface for Run now / Cancel / Delete needs its own in-flight flag plus a row that counts POSTs with a held fetch.

**Rig recipe for chat card presses (jsdom, ~0.5 s).** A scratch `p.test.mjs` can `await import('<worktree>/test/helpers/ask-card-rig.mjs')`
by absolute path (`openWithCard`, `settle`, `cardStart`, `compactCard`, `apiHandler`); run it with
`HOME=WORCA_HOME=<mkdtemp> node --test <file>`. `openScheduleSheet` writes to the GLOBAL `document`: wrap the click in
`withGlobalDoc` (copy from `test/ask-panel-card.test.mjs`). Push a block with
`ctx.panel.pushServerFrame({ type: 'ask-card', block, threadId: TID, messageId: MID, seq: 3 })`. Hold a start with
`runResponse: <pending promise>`.
