---
name: scheduler-ticket-write-traps
description: Facts about scheduler tickets that break new verbs and readers built on them (stale tick writes, run-now refusals, run_at after Run now)
paths: src/core/scheduler.mjs, src/core/schedule-*.mjs, ui/routes/scheduled-runs/*.mjs
updated: 2026-12-12T02:04:50.584Z
author: Denislav Prinov
---

Probed 2026-12-12 (Schedules page review, lane A) in-process with `runDueTickets({ start })` stubs.

**A tick writes on a stale snapshot.** `runDueTickets` reads `dueTickets()` once, then awaits `start(t)` per ticket.
`missAfter`, `miss` and the D11 `touchTicket(run_at = now)` are UPDATEs with NO `status` guard (only `claimTicket` has
one). A ticket canceled during that await (DELETE, a bulk cancel) is flipped back to `missed` with a NEW problem
notice when the tick reaches it, and its dependents cascade the same way. Probe: hold `start()` of a timed ticket that
sorts first, cancel an after-ticket whose run ended badly, release: it reads `missed`. Any new bulk cancel inherits it.

**Run now refuses a chained ticket whose predecessor never ran.** `scheduleVerb('run-now')` answers 409 "Start ‘X’
first, or change its source branch" for a `sourceFromPrevious` ticket when `previousBranchesOf` is null: the
predecessor is a canceled, failed or skipped ticket (no pipeline), or a run with no branch record. Every link of a
`runChains` chain past the root has `sourceFromPrevious` (#1096), so a verb that writes (re-arms, resolves notices)
BEFORE calling run-now leaves those writes behind on this 409; the next ticks re-miss the re-armed tickets with fresh
problem notices. Check the predecessor first or write after run-now succeeds.
"Succeeds" means `status === 200` AND `body.status !== 'failed'`: a fire that fails at start answers 200 with
`{ status: 'failed', failReason }`, so a `status === 200` check alone still writes after a run that never started
(fix cycle 1: `startChainAnyway` gates its re-arms on both; pinned in `test/api-schedule-page.test.mjs`).

**Run now on a waiting one-off keeps its FUTURE `run_at`.** `requestRunNow` sets `forced = 1` only; `markFired` never
moves `run_at` (D11 moves it for after-tickets only). A reader that treats `run_at <= now` as "already started" misses a
run started early until its old slot passes, then dates it there. Use the run's `pipelines.started_at` for a fired ticket.
