---
name: chat-scheduled-line-traps
description: Read before building or reviewing a schedule action or an answered one-line state outside the Schedules page (the chat card's Scheduled / Failed / Declined line
paths: ui/public/schedule-sheet.mjs, ui/public/ask-panel.mjs, ui/public/chat/run-proposal-lines.mjs, ui/public/schedules-view.mjs
updated: 2026-12-01T05:07:25.382Z
author: Denislav Prinov
---

Found in the compact proposal card review (2026-12-01, checkpoint b7b5be31d plus the cycle-1 diff). The probes were
jsdom probes. Every card test stayed green on each of these, because they build one line and never send a second
frame.

## Moving a Schedules-page action into another surface

**1. `ticketEdit(t)` without `candidates` UNCHAINS an after-run ticket. This loses stored data.**
- `openScheduleSheet` shows the After side only when `candidates` is a function (`schedule-sheet.mjs` `showKind`, then
  `kind: showKind && initial.after ? 'after' : 'time'`).
- With `t.after` but no `candidates`, it opens "Change time" seeded at tomorrow 02:00. Save returns
  `{ scheduledFor, ifMissed, graceMin }`.
- The PATCH then calls `updateTicket(runAtMs)`, which sets `after_* = NULL` and `source_from_previous = 0`
  (`src/core/scheduler.mjs:306-311`). The person never sees the chain go.
- Any caller that edits a ticket must pass the Schedules page's
  `candidates: () => GET /api/schedules/after-candidates?workspaceId=|projectDir=` (`schedules-view.mjs:252`).
- Pin it with a ticket that has `after`, then Edit, then Save; the PATCH must keep `after`.

**1b. Never seed an Edit sheet from the CARD when the schedule GET fails.** The Schedules page always has the item.
A chat Edit that falls back to `{ title, rule }` or `{ title, runAt }` after a 500 or a thrown fetch hands the sheet
no `overlap`, `maxFailures`, `ifMissed` or `graceMin`. The sheet shows its defaults, and `seriesEdit.body` PATCHes all
five: probed `queue`/0/skip/30 → skip/3/run/360, plus the card's old rule. Any read that gave no item opens no
sheet. Pin it with GET 500 → 0 PATCH, for a series and for a ticket.
- An in-flight flag kept in the line ELEMENT dies with it: a chat switch rebuilds the line. Keep it panel-level by id,
  as the page's `busy` Set is.

**2. The action loses the page's in-flight hold.**
- The page holds a series' Run now / Skip next (`holdSeries`, #1482 "one click, one run"), and Cancel during its
  dependents read.
- `runScheduleNow` creates a forced ticket on EVERY call. So ⋯ → Run now picked twice while the first POST is out
  starts two paid runs. A `toggleMenu` closes after each pick and reopens fine, so the menu itself guards nothing.
- Give each surface its own in-flight flag, and add a row that counts POSTs with a held fetch.

## Answered lines inside the chat panel

**3. A typeless card that is not `proposed` and not a run card is rebuilt on every reconcile.**
- `buildCardNow` returns the cached element only for typed cards, run cards (`isProgress`) and `state === 'proposed'`.
- A `scheduled`, `failed` (no runId) or `dismissed` line is built again each time `renderTranscript` runs. Its
  `cardsAway` check calls `buildCard`, and the row rebuilds. Any unrelated new row in the chat triggers it.
- An error line written under the line is gone, and a focus put on Edit or on the Declined line (D22) falls to `<body>`.
- Probe:
  1. Push the scheduled block at seq 3, then `ask-done`.
  2. Focus `[data-ask-card-edit]`.
  3. Push an `ask-message` holding a new system row.
  4. The element is replaced, and `activeElement` is BODY.

**4. `tailSignature` reads a card's id, state, type, runId and error only.**
- An `ask-card` frame that changes only `sentence` or `scheduledFor` repaints nothing. That is what `flipCard` sends
  after an Edit PATCH while a turn of that chat is live. With no live turn it sends `ask-message`, and the row repaints.
- Probe both frame types.

## Rig

The rig is in [[proposal-card-press-races]]: a scratch `*.test.mjs` importing `<worktree>/test/helpers/ask-card-rig.mjs`
by absolute path. `openScheduleSheet` writes to the GLOBAL `document`, so wrap the click in `withGlobalDoc` (copy it
from `test/ask-panel-card.test.mjs`).
