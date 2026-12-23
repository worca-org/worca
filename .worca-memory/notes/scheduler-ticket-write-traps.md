---
name: scheduler-ticket-write-traps
description: Changing scheduler verbs or readers, chat-card ticket links, start-handler guards, chains or sequences, or a live run's duration on the wire
paths: ui/server.mjs, src/core/scheduler.mjs, src/core/schedule-*.mjs, src/core/run-groups.mjs, src/core/run-sequence*.mjs, src/core/ask/proposal.mjs, ui/routes/scheduled-runs/*.mjs, ui/routes/runs/run-sequences.mjs, ui/public/app.js, ui/public/schedules-view.mjs, ui/public/scheduled-runs/*.mjs
updated: 2026-12-23T00:25:14.593Z
author: Denislav Prinov
---

Schedule actions on surfaces off the page: [[schedule-editor-roundtrip-traps]]. What the page may offer:
[[schedules-page-app-boot-traps]].

## Writes and verbs
- **A tick writes on a stale snapshot.** `runDueTickets` reads `dueTickets()` once, then awaits `start(t)` per ticket; `missAfter`,
  `miss` and the D11 `touchTicket(run_at = now)` have NO `status` guard (only `claimTicket` does). A ticket canceled during that await
  flips back to `missed` with a new problem notice, cascading to dependents. Any bulk cancel inherits it.
- **Run now refuses a chained ticket whose predecessor never ran:** 409 "Start ‘X’ first…" for a `sourceFromPrevious` ticket (every
  chain link past the root) when `previousBranchesOf` is null. A verb that writes before calling run-now leaves the writes behind:
  check the predecessor first or write after success.
- "Success" is `status === 200` AND `body.status` `fired` (or `scheduled`/`firing`): run-now also answers 200 with `failed` and
  `skipped` (tag rule; resume ticket whose run is no longer paused). Allow-list, don't exclude `failed`.
- **Run now on a waiting one-off keeps its FUTURE `run_at`** (`requestRunNow` sets `forced` only; D11 moves it for after-tickets
  only). Date a fired ticket by the run's `pipelines.started_at`, EXCEPT a resume ticket (`resume_pipeline_id`: its `started_at` is
  the original start): date it by `t.updated_at` when `updated_at < run_at`, else an early Resume now vanishes until its slot.
- **A start refusal moved to fire time is a FAILURE, not a skip:** any 4xx from `startRun` is `failed` + "could not start"
  notice + `bumpFailure`; overlap `skip` sees only the series' own fired tickets and Run now bypasses it (3 presses while another
  defragment holds the scope pause a new series, `failure_streak`). The one-live-defragment 409 (`liveDefragRun`) is not race-free
  (~8 awaits before `runs.set`). Pin with a fake live entry + Run now: `failReason`.
- **A bulk verb must repeat every side effect of the one-ticket route:** `DELETE /api/schedules/:id` also calls `releaseAskCard(t)`; a
  loop over `cancelTicket` leaves Chat cards `scheduled` on a canceled ticket.
- A series' Run now (`runScheduleNow`, forced ticket) resolves no notice on the server (a ticket's `requestRunNow` does): a "missed
  series" card whose client resolve fails stays armed, and a second press starts a second paid run.

## The chat card's ticket link
- **A series ticket's card link lives only in its request body.** `materializeNext`/`runScheduleNow` build series tickets without
  `askThreadId`/`askCardId` columns; only a `scheduleRequest` once ticket has them. The stored `request` carries them for both. **Read
  it as `ticket.askCardId || body.askCardId` in every fire-time guard**, or every card-made series skips it (the D9 / R-sec-2
  `fireTicket` refusal of a preset now resolving to Permissive missed series runs: critical). `scheduler-presets` has one row per
  arm (column arm: link in the column only; body arm: Run now and timed fire).
- When widening card ownership (`ownSeries`: fired ticket whose `scheduleId` equals the card's), list every guard keyed on the link and
  run its series twin. A series run leaves the card on the series (no `started` flip, link or notice); only a server row firing Run
  now TWICE (`ask-api-cards`) catches a regression (jsdom card rows stub the POST).
- The ownership check is doubled (before the awaits, re-check before launch). A refusal row needs a fired ticket of ANOTHER series:
  `mod.invokeStartRun(body, { ticket: { id, scheduleId: 'sch_0badbeef', runAt } })` answers 409 with no `mod.runs` entry. The first
  check's equality is equivalent (only the error text differs). The RE-CHECK's series arm alone guards a card moved during the awaits:
  hold the `sourceBranch` await, or wrap `mod.runs.set` (runs right before the re-check) to `deleteSchedule(A)` +
  `updateCardBlock(…, {state:'scheduled', scheduleId:'sch_0b0b0b0b'})`; `_testing.fireTicket(t)` must answer `ok:false`.
- Open: a series DELETED in that window releases the card to `proposed` and the re-check's `proposed` arm launches the deleted series'
  run. Two schedule POSTs for one proposed card both answer 202 (card ends with `runId` T and `scheduleId` S; `scheduleRequest` never
  re-checks).
- Guardrails asymmetry (D9): with no preset, a Permissive PICKED on the card fires on Permissive (`permissiveCardNote` treats a sent
  set as a pick); with a preset the pick sits in `presetOverrides` and `fireTicket` refuses every fire ("the run preset … now
  resolves to Permissive"), though scheduling answered 202.
- **Run-sequence member tickets have NO card link, by design** (04 S16; `createRunSequence` writes neither). Card-only guards skip them
  (`cardGuardrails` "never runs a Permissive it did not pick", `cardEngineRefusal`, `askLink`): a sequence card naming no guardrails
  ran member 1 on a `permissive` install default (`store_meta` `guardrails:default`). A sequence door must resolve values at CREATE
  into each request. Fired tickets also skip `checkRunOverlay` and the key:value tag rule (`!internal`, `tagExempt`), so a door
  bypassing POST /api/run runs unchecked.
- **A start-door refusal keyed on how a stored card LOOKS also refuses its own fired ticket** (old-Shaper `closedProposal` failed
  earlier-scheduled runs and `releaseAskCard` reset the card). Gate on a fresh press: `!ownScheduledCard && …` or `state ===
  'proposed'`; renderers (`chat/card-render.mjs`, `chat/moments.mjs`) exempt `scheduled` as `started`. Kill row: schedule a plain card,
  add the field to `ask_messages.blocks`, `POST /api/schedules/<ticket>/run-now`: it fires.

## Running time and run state on the wire
- **Do not use `started_at`** for "running now · N min": written on insert only, so it counts paused hours after a resume. Use the run
  clock: `pipelines.elapsed_ms` (folded time) and `elapsed_since` (epoch ms, NULL while parked or old rows). While live
  (`LIVE_PIPELINE`), `elapsed_since - elapsed_ms` is a fixed "running since". `rowElapsedMs` (`artifacts.mjs`) credits only to
  `heartbeat_at`.
- The wire carries `runStatus`/`runningSince` on `runChains` members and `runningSince` on `ticket.after` (`withAfter`,
  `ui/server.mjs`; takes the spread without a new line) and `/api/run-groups` members.
- **Keep new wire keys conditional** (`...(since != null ? { runningSince } : {})`): `api-schedules` deepEquals `ticket.after` as `{
  kind, id, policy, title, status, pipelineId }`.
- **A surface wording a chain member's state needs status on the member itself** (no waiting ticket to read `after` from): a paused
  run is `state: 'current'` and otherwise reads "running now"; a stopped one "ended with an error".
- **Name it `runStatus`, never `status`:** app.js `memberRun` treats any member with `status` as a `/api/run-groups` member and drops
  its `prUrl`; `test/scheduler.test.mjs` pins `'status' in member === false`.
