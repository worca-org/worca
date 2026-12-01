---
name: chat-run-proposal-mock-walk
description: Read before walking the chat run proposal card, the Scheduled line or the Advanced sheet against a WORCA_MOCK server: what the mock cannot produce, how to set e
updated: 2026-12-01T09:38:11.798Z
author: Denislav Prinov
---

Learned on the compact proposal cards Web UI walks (2026-12-01, cycles 1 and 2, ~90 checklist cases).
[[live-ui-walk-recipe]] covers the server and the browser; this note covers the data.

**What the mock chat refuses**, so seed it with `validateProposal` plus `store.appendMessage`, the way
`tools/verify-chat-layout-cdp.mjs` does:
- A No-project proposal. The mock card targets `mock-project-00000000`, so the chat answers
  "Proposal rejected: … outside it".
- A tracker-issue proposal (`fix bug PROJ-123`). It answers "no task source mock-source/mock is installed".
- A start that fails without a run (the `Failed · {title} · {reason}` line). Seed `state: 'failed', error`.
- Two or more warnings. `MOCK_MODELS` gives one, so put more into `card.warnings`.
- A card that names an engine. A plain `propose a run` sends NO `engine`, so on a Codex-default project it rightly shows
  no engine chip (D11). Seed `engine: 'claude'` to see `Engine: Claude Code`.
- An after-run card needs a REAL pipeline id on the same project. A made-up id gets 400 on Schedule. Start a run with
  `POST /api/run {title, …, mock:true}` first.

**Preconditions without the UI** (the Settings JSON files are deny-ruled for agents):
- Per project: `PATCH /api/projects/<key>/settings` with `{"chat.sourceBranch":"current"}`, `{"pr.open":"draft"}` or
  `{"run.engine":"codex"}`. Use `{"run.engine":null}` to reset.
- Tags: `POST /api/settings {tagDimensions:[{key,label,values,required:true}], enforceTags:true}`.
- Presets: `PUT /api/presets/<id> {setup}` (what Update preset sends). New run's Guardrails select can be hidden.
- The Shape lead cannot be cleared: `PUT /api/answerer {lead:null}` is 400 `BAD_LEAD`. For "no lead saved", answer
  `GET /api/answerer` with `{lead:null}` through `page.route` BEFORE the page loads, since `answerer.mjs` caches it.

**Schedule changes:** `move sch_x` works only on a once ticket. For a series send `edit sch_x`. To create schedules, use
`POST /api/run` with `scheduledFor`, or with `repeat: { rule: {freq, interval, time, tz, anchor, end} }`. A bare
`repeat` rule gets 400 "repeat.rule must be an object". There is no `POST /api/schedules`.
- To see a timed fire, `PATCH /api/schedules/<id> {rule:{…, time:'HH:MM', weekdays:['tu']}}` 2 minutes ahead (the
  rule's tz) and poll `runsCount`.
- Run now is an `extraRun`: it never bumps `runsCount`, and `lastResult` is set only when the run ends.
- `overlap: 'skip'` skips the timed fire while the series' last run (Run now's too) still runs: use a fresh series.

**Series from a chat card (fix cycle 3, `ownSeries`):**
- At `b7b5be31d` every fired series ticket of a chat card was refused with 409 `card is scheduled`. The proposal-card
  branch lets them run, and the card stays `scheduled`.
- That opened a Permissive bypass, which was still open on 2026-12-01:
  - `fireTicket`'s preset guard checks `ticket.askCardId`, but series tickets (`runScheduleNow`, `materializeNext`)
    never set it.
  - `permissiveCardNote` passes `askLink && picked`.
  - Reproduce in this ORDER: schedule with a Normal preset, THEN turn the preset Permissive, then Run now. The run
    starts on `permissive`.
  - Changing the preset first makes the card's Normal a stored override, so the run stays Normal and looks guarded.
- The Scheduled line's Run now hold survives a double press, but not a chat switch: two presses on either side of a
  switch start 2 runs. Hold `/run-now` with `page.route` to see it.

**Browser traps:**
- Playwright `locator.click()` waits forever on an `aria-disabled` button. A blocked Start looks like that. Press it
  with `page.mouse.click` at its box centre.
- The side column opens 440 px wide. For 360 px, set `localStorage` `worca-cc.askSide.width='360'`,
  `worca-cc.askSide.open='1'` and `worca-cc.ask.thread=<id>`, then reload `#runs`. The column sticks open for later
  steps: set `worca-cc.askSide.open='0'` afterwards.
- New run's Feedback loops row (`#agent-body-feedbacks`) is Expert-only; at Advanced it is hidden.
- Measure the branch line with SHORT names (`main`, `dev`) at 390 px and in the side column, not only the long
  checklist branch. The feature branch takes the width, and the picked source shrank to `i`, or to nothing, on
  2026-12-01. Fixed in fix cycle 4; `verify:chat-layout` now measures `main` plain, picked and checked out
  ([[chat-branch-line-widths]]).
- `MOCK_NO_PR` shows no chip on a project whose `pr.open` default is `none`, which is the case with no remote. Set a
  project's `pr.open` to `draft` to see the chip.
- Repeated `404 /api/shape/pipelines/<id>/slice` console lines come from `app.js` on every runs list. They are noise.
