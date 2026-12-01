---
name: chat-scheduled-line-traps
description: Read before building or reviewing a schedule action or an answered one-line state outside the Schedules page (the chat card's Scheduled / Failed / Declined line
paths: ui/public/schedule-sheet.mjs, ui/public/ask-panel.mjs, ui/public/chat/run-proposal-lines.mjs, ui/public/chat/run-proposal-view.mjs, ui/public/schedules-view.mjs, tools/verify-chat-layout-cdp.mjs
updated: 2026-12-01T11:35:02.188Z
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

**2b. A series made on a chat card never ran at b7b5be31d** (every Run now and every timed fire: 409 `card is
scheduled`, `failureStreak` climbing). The fired ticket's stored request carries `askThreadId`/`askCardId`, but the
card holds `scheduleId`, never that ticket's id, and `startRunHandler` accepted only `block.runId === ticket.id`. Fixed
in the web UI review fix (`ownSeries`). Such a run must leave the card on the series: no `started` flip, no link, no
notice. Only a server row firing Run now TWICE (`test/ask-api-cards.test.mjs`) catches this; jsdom card rows stub the POST.
The ownership test exists twice, before and after the awaits (`:2864`, re-check `:3608`). Its series arm survived every
schedule and card file at both sites (review cycle 4). Pin it: hold the fired run's source-ref await (`sourceBranch`, as
the double-Start row does), delete and re-schedule the card, then expect 409.

## Answered lines inside the chat panel

**3. CLOSED at `1dfb59394` (slice 1 merged): answered lines are now cached.** At `b7b5be31d` a typeless card that was
not `proposed` and not a run card was rebuilt on every reconcile, so its error line was lost and the focus fell to
`<body>`.
- Now `buildCardNow` caches it as `isLine` with view `line:${answeredLineKey(block)}` (`ask-panel.mjs:8340-8342`). Only a
  change of `state` or of `answeredLineKey` (`sentence`, `scheduledFor`, `scheduleId`, `after`, `error`) rebuilds it, or
  a chat switch that prunes `st.cardEls`.
- The error text and the focus still live on the element itself, so those rebuilds still drop them. Only an action
  still out in `st.lineBusy` reports to the new line.
- Re-check with the old probe: push the scheduled block at seq 3, then `ask-done`; focus `[data-ask-card-edit]`; push an
  `ask-message` holding a new system row. The element must stay, with the focus on Edit.
- A new field that an answered line SHOWS must join `answeredLineKey`, or the cached line never repaints.

**4. `tailSignature` reads a card's id, state, type, runId and error only.**
- An `ask-card` frame that changes only `sentence` or `scheduledFor` repaints nothing. That is what `flipCard` sends
  after an Edit PATCH while a turn of that chat is live. With no live turn it sends `ask-message`, and the row repaints.
- Probe both frame types.

**5. A character cap is not a width bound.** The Scheduled line's time is `flex:none` (bounded); only the title gives
way. In the 360 px column the line is 291 px and leaves about 105 px for time plus title. `SHORT_MAX` (16 chars) and
a once ticket's `whenText` (17 chars) were measured on ONE string, `Sat Dec 19, 02:00` (100 px). W and M are wide: a
review-cycle-2 Chrome probe (2026-12-01) found 135 of 730 once dates push ⋯ out (`Wed May 26, 09:00`, 113.6 px), and
7 repeat forms within 16 chars too (`Wed every 45 min`). Measure the WIDEST strings (a W/M weekday and month, `every
45 min`), and seed them in the CDP check, never one date.
- Exact limit (real line, assembled stylesheet, 291 px): the time may be 104.5 px (`.ask-card-sched-text` is
  `500 12px Poppins`). `Monthly 04:44 +4` (16 chars, 104.9 px) also pushes ⋯ out by 0.5 px; the 730-date sample
  missed it because it used 09:00/22:22 only. The widest time digits are `04:44` (33.9 px), the narrowest `11:11`.
- Measuring a million strings costs seconds: canvas `measureText` with `'500 12px Poppins'` (font loaded with
  `document.fonts.load`) equals the DOM width, and a per-glyph sum is exact (0.00 px off over 2,545 forms), so a JS
  glyph table is a valid width model here.
- Measured bound (2026-12-01): once without the weekday (`May 26, 09:00`) is at most 83.4 px over every minute of a
  year; with `SHORT_MAX` 15 every repeat form is at most 100.2 px (`Weekdays 04:44`), and none of the 15 rule rows in
  `ui-run-proposal-view` changes. Consistent shorter minute words do not fit: `{day} every Nm` fits only for 2-digit
  minutes (3 digits 102.8 px, `Wed every 1044m` 107 px), `{day} /N min` reaches 114.5 px.

## Proving it in verify:chat-layout

- A check that queries the WHOLE page (`document.querySelectorAll('[data-chat-page] …')`) counts every seed card,
  and other seeds' branch reads land late under load. Waiting `until(n >= 3)` then asserting `=== 3` failed on the
  unmodified tree (states check, cycle 2: 5 entries, two seeds still `Checking branches…`), and passed in quieter
  runs. Scope the query to the seed ids, and wait for each seed's FINAL state before measuring.
- One green run proves nothing for a timing check: run it while other work loads the host, or twice.
- **Seed a budget check with the DEFAULT setting's state.** The 180 px seed named `sourceBranch: 'main'` (a 16 px
  line), while under the default `chat.sourceBranch: ask` every fresh card shows the 28 px picker: 184 px live. Make
  the check fail when that state is absent (`measured.picker`), and wait for it to land first.
- A line with `flex-wrap:wrap` holding a `white-space:nowrap` ellipsis span never cuts it: the span wraps whole (the
  amber line became 3 rows). Give every new line kind its own one-row CDP check; seeds alone check nothing.

## Rig

The rig is in [[proposal-card-press-races]]: a scratch `*.test.mjs` importing `<worktree>/test/helpers/ask-card-rig.mjs`
by absolute path. `openScheduleSheet` writes to the GLOBAL `document`, so wrap the click in `withGlobalDoc` (copy it
from `test/ask-panel-card.test.mjs`).
