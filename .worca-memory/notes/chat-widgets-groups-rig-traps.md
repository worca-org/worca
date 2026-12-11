---
name: chat-widgets-groups-rig-traps
description: Fixture traps of test/ui-chat-widgets-groups.test.mjs's rig (the column beside a chat): Plans cards on ended runs, the fold's children pins, refollow timing.
paths: test/ui-chat-widgets-groups.test.mjs, ui/public/chat/widgets-column.mjs, ui/public/chat/run-card-facts.mjs
updated: 2026-12-11T07:11:49.822Z
author: Denislav Prinov
---

Found on the chat widgets fixes run (Task 2, the fold, 2026-12-11).

- **A held run that ended is not the tab's copy.** Since the chat widgets fixes C4, `run-card-facts.mjs` `snapOf` sends
  a held snapshot with `terminal` and an ended status (`moment(7)`, or `held()` of any done/stopped/error run) to
  `endedSnap`, which draws from the SERVER read `GET /api/ask/runs/<id>`. The rig's `other()` answers 404 there by
  default, so the card has no `line`, `plansOf` gets no step with task cells and the Plans card never shows (the
  `/api/runs/<id>/tasks` read is never even asked). Adding `progressFacts` to `moment(7)` does not help. For "an
  ended run's Plans card" keep the snapshot running (`held('r5', M, moment(3))`) and set `ended: true` on the FOLLOW:
  the fold reads `f.ended`, the facts read the held copy. To test an ended run's card text, answer `other(url)` for
  `/api/ask/runs/<id>` (pattern: the "settle, pull request and watch frame" test).
- **The fold button's children are pinned twice**: `ui-chat-run-card-view` "the fold button…" (classNames, the chevron
  as `ic chat-run-chev`) and `ui-chat-widgets-groups` "the group is named…" (first class only, `chat-run-chev`). A new
  span in `.chat-run-fold` (Task 2 added `chat-run-hides` before the chevron) changes both.
- **`pipelines-changed` now refollows** (`refollowSoon`, 400 ms, only while `shownFollows()` is non-empty). Tests that
  send it and then `settle()` with real timers never see the follows read (6 × setTimeout 0 < 400 ms); use
  `t.mock.timers.enable({ apis: ['setTimeout'] })` + `tick(399)` / `tick(1)` + `flush()`, as the 400 ms test does.
- A docked card's press in the rig: `post(call)` answers every POST; hold only URLs ending `/press` with a `deferred()`
  to see the card while `aria-busy="true"`. Button holds go in `doc0(..., { holds: { '<widget>/<button>': { card, state } } })`.
