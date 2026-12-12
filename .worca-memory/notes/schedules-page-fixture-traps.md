---
name: schedules-page-fixture-traps
description: Read before writing or porting a jsdom test of the Schedules page (schedules-view.mjs / pageModel): fixture shapes that blank the page or hide parts with no err
paths: test/schedules-view*.test.mjs, test/ui-schedules*.test.mjs, test/schedule-model.test.mjs, ui/public/schedules-view.mjs, ui/public/scheduled-runs/schedule-model.mjs
updated: 2026-12-12T01:47:00.826Z
author: Denislav Prinov
---

Found writing the page rewrite (2026-12-12, p2t2). Each cost a cycle; none raises an error a test reports.

- **A series fixture's `rule` needs `anchor`** (and `end`): `{ freq: 'daily', interval: 1, time: '02:00', tz, anchor:
  '2026-01-01', end: { type: 'never' } }`. Real rules always carry one (`normalizeRule` seeds it), but an old-style
  fixture without it makes `nextOccurrence` throw inside `pageModel`, so `paint()` throws and the host stays EMPTY: every
  selector reads null and the failures look like markup bugs.
- **The empty state hides Earlier.** With no tickets and no series the model returns `empty` and the page paints the
  examples only: no `.sx-earlier` strip, even with history starts and feed notices. A test of Earlier or of note rows
  needs one waiting ticket.
- **A hidden page reads no history.** `load()` asks `/api/schedules/history` only while `host.closest('section.view')`
  is not `.hidden`; a host outside any section counts as shown.
- **List and history load in parallel**, so the call log's order between `GET /api/schedules` and
  `GET /api/schedules/history` varies: assert "the list reloads after X" by index (`lastIndexOf > indexOf`), never by
  a fixed offset from the end.
- **`groupHrefOf` contracts differ.** app.js `groupHrefOf(n)` takes a notice-like `{ pipelineId, ticketId }`; the model
  calls `groupHrefOf(group)`. The view adapts (asks by the first member that has either id); a test stubbing the dep
  must take the notice shape.
- **What `GET /api/schedules` really sends** (model review, 2026-12-12): `tickets` also holds each active series' pending
  occurrence (`scheduleId` set) and every `missed` ticket; `chains` is `runChains({ keepDone: true })`, so an ALL-DONE
  chain stays listed for 14 days (`CHAIN_SHIP_WINDOW_MS`) or while its PR is open. Fixtures without these left
  `!t.scheduleId`, the stoppedChains sequence filter, the done-sequence filter and the `CARRIED` kind check unpinned.
- **Stepping a sub-daily rule is slow.** Each `nextOccurrence` call rescans the day's slots through `zonedToUtc`: 500
  steps of a 15-min rule cost ~170 ms per `pageModel` call (hourly ~50 ms), and the 500 cap ends a 15-min series' marks
  after ~5 days. One generator pass (`countOccurrences`) is linear. `nextOccurrence` ignores `end.count` unless given
  `firedCount` (the series' `runsCount`).
- Mutation-proven rows for the view's guards (holdAct, Needs-you resolve, calendar, show's hash reset, the 30 s timer)
  live in `test/ui-schedules-page.test.mjs`; a hold row must dispatch a `MouseEvent` with `detail` (jsdom `click()`
  sends detail 1 only through `press`), and the destroy row stubs `globalThis.setInterval` BEFORE creating the view.
