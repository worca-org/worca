---
name: chat-run-proposal-mock-walk
description: Read before walking the chat run proposal card, the Scheduled line or the Advanced sheet against a WORCA_MOCK server: what the mock cannot produce and how to se
updated: 2026-12-01T07:25:04.472Z
author: Denislav Prinov
---

Learned on the compact proposal cards Web UI walk (2026-12-01, 76 checklist cases). [[live-ui-walk-recipe]] covers the
server and the browser; this note covers the data.

**What the mock chat refuses**, so seed it with `validateProposal` plus `store.appendMessage`, the way
`tools/verify-chat-layout-cdp.mjs` does:
- A No-project proposal. The mock card targets `mock-project-00000000`, so the chat answers
  "Proposal rejected: … outside it".
- A tracker-issue proposal (`fix bug PROJ-123`). It answers "no task source mock-source/mock is installed".
- A start that fails without a run (the `Failed · {title} · {reason}` line). Seed `state: 'failed', error`.
- Two or more warnings. `MOCK_MODELS` gives one, so put more into `card.warnings`.

**Schedule changes:** `move sch_x` works only on a once ticket. For a series send `edit sch_x`. To create schedules, use
`POST /api/run` with `scheduledFor`, or with `repeat: { rule: {freq, interval, time, tz, anchor, end} }`. A bare
`repeat` rule gets 400 "repeat.rule must be an object". There is no `POST /api/schedules`.

**Known red at `b7b5be31d`, until fixed:** every fired ticket of a repeating schedule made from a chat card is refused
with 409 `card is scheduled`. This covers the chat ⋯ › Run now, the Schedules page's Run now and the timed fire.
- **Cause:** `ui/server.mjs` `ownScheduledCard` matches only `block.runId === ticket.id`, which a series' card never has.
- **Effect:** the series' `failureStreak` climbs.
- **How to report it:** this predates the proposal-card work. Report it as such, and do not blame the card UI.

**Browser traps:**
- Playwright `locator.click()` waits forever on an `aria-disabled` button. A blocked Start looks like that. Press it
  with `page.mouse.click` at its box centre.
- The side column opens 440 px wide. For 360 px, set `localStorage` `worca-cc.askSide.width='360'`,
  `worca-cc.askSide.open='1'` and `worca-cc.ask.thread=<id>`, then reload `#runs`.
- New run's Feedback loops row (`#agent-body-feedbacks`) is Expert-only; at Advanced it is hidden.
- `chat.sourceBranch` defaults to Ask. Every fresh git-project card then shows the branch picker, whose 28 px face makes
  the card 184 px. `verify:chat-layout` measures a card whose branch is already known, so it misses this.
- `MOCK_NO_PR` shows no chip on a project whose `pr.open` default is `none`, which is the case with no remote. Set a
  project's `pr.open` to `draft` to see the chip.
- Repeated `404 /api/shape/pipelines/<id>/slice` console lines come from `app.js` on every runs list. They are noise.
