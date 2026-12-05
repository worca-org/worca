---
name: chat-run-proposal-mock-walk
description: Read before walking the chat run proposal card, the Scheduled line or the Advanced sheet against a WORCA_MOCK server: what the mock cannot produce, how to set e
updated: 2026-12-05T10:42:19.883Z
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
- Per project: `PATCH /api/projects/<key>/settings` with `{"chat.sourceBranch":"require"}` (the picker),
  `{"pr.open":"draft"}` or `{"run.engine":"codex"}`. Use `{"run.engine":null}` to reset. Since dev #1820 (merged
  2026-12-05) the source-branch default is `current` ("Auto (HEAD)", no picker); the modes are `current`, `require`,
  `decide` and `fixed` (with `chat.sourceBranchFixed`). Writing `ask` is 400; a stored `ask` reads as `require`.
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
- That opened a Permissive bypass; fix cycle 4 closed it (`ticket.askCardId || body.askCardId`), verified live in web
  UI review 3 for Run now AND the timed fire (both refused, the reason names the preset).
  - Reproduce in this ORDER: schedule with a Normal preset, THEN turn the preset Permissive, then Run now.
  - Changing the preset first makes the card's Normal a stored override, so the run stays Normal and looks guarded.
- The Scheduled line's Run now hold now survives a chat switch too (`st.lineBusy`). A `/run-now` held by `page.route`
  and never answered keeps the line locked across `context.setOffline` and a chat switch; `route.abort()` releases it.

**More preconditions (review 3):**
- Presets: `POST /api/presets {name, scope:{kind:'project', projectDir}, setup}`. A `scope.ref` key is refused.
- A total cost limit cannot be reached in the mock: runs cost $0.00 and `totalCostLimitUsd: 0` is 400. Fulfil
  `POST /api/run` with the server's own `403 {error:'total cost limit reached', budget}` instead.
- `source-branch-required` fires only when the POST names no source branch: a checked-out (`current`, the default)
  card, then `PATCH` the project to `require` before pressing Start (`ask` is refused since #1820).
- A waiting run: `POST /api/run {…, after:{kind:'ticket', id}}`. After its ticket is cancelled it reads `scheduled`
  until the scheduler's next tick (about a minute), then `missed`.

**Browser traps:**
- Playwright `locator.click()` waits forever on an `aria-disabled` button. A blocked Start looks like that. Press it
  with `page.mouse.click` at its box centre.
- The side column opens 440 px wide. For 360 px, set `localStorage` `worca-cc.askSide.width='360'`. Setting
  `worca-cc.ask.thread=<id>` + `askSide.open='1'` and reloading `#runs` sometimes opened New chat instead (review 3:
  the panel restores the stored chat only on a bare first open). What always worked: load `#chat/<id>`, set
  `askSide.open='0'` and the width, `location.hash='#runs'`, then click `#topnav-ask`. Set `askSide.open='0'` afterwards.
- A branch picked on a card is lost on any chat switch (the card rebuilds unpicked); re-pick after returning.
- New run's Feedback loops row (`#agent-body-feedbacks`) is Expert-only; at Advanced it is hidden.
- Measure the branch line with SHORT names (`main`, `dev`) at 390 px and in the side column, not only the long
  checklist branch. The feature branch takes the width, and the picked source shrank to `i`, or to nothing, on
  2026-12-01. Fixed in fix cycle 4; `verify:chat-layout` now measures `main` plain, picked and checked out
  ([[chat-branch-line-widths]]).
- `MOCK_NO_PR` shows no chip on a project whose `pr.open` default is `none`, which is the case with no remote. Set a
  project's `pr.open` to `draft` to see the chip.
- Repeated `404 /api/shape/pipelines/<id>/slice` console lines come from `app.js` on every runs list. They are noise.
