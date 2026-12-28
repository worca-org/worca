---
name: run-ledger-derivation-traps
description: Reading a run's status anywhere (a stopped run is stored as paused), or writing or testing src/shared/run-line.mjs, a stepper or ledger fixture, or any bar deri
paths: src/shared/run-status.mjs, src/shared/run-model.mjs, src/core/runs/run-state.mjs, ui/public/runs/*.mjs, src/shared/run-progress.mjs, src/shared/run-line.mjs, ui/public/run-line.mjs, test/run-line*.test.mjs, test/run-progress.test.mjs, test/ui-running-auto.test.mjs, test/helpers/run-line-fixtures.mjs
updated: 2026-12-28T12:52:27.621Z
author: Denislav Prinov
---

Graph walks, manifests and wiring: [[graph-await-holds-later-rounds]].

## A run a person stopped is stored as `paused`
`pipelines.status` is `paused` with `resume_point.pauseReason: 'stopped'`; only old rows hold `status: 'stopped'`. So `status` alone never says
whether a run has ended.
- Ask `src/shared/run-status.mjs`: `shownStatus(run)` for a word, `hasEnded(run)` for who waits or counts, `canGoOn(run)` for a button,
  `sqlShownStatus(alias)` in SQL. Code that acts on the checkout or the queue keeps the plain status on purpose.
- They need the reason beside the status. A reader that copies fields one by one, or a SELECT with only `status`, drops it and shows "Paused"
  with every test green: hand on the whole run or the shown word.
- A test that polls the database for `status === 'stopped'` waits for ever: poll `shownStatus(row)`.

## Run-ledger derivation (`src/shared/run-line.mjs`)
- `active` entries are `{ nodeId, executionId }`, slices never listed. A fan-out lists its composite parent `x:<node>:<n>`, which has NO row; a
  slice row carries `parentExecutionId` = that id plus the parent's `ordinal` and `trigger`.
- A node is in `active` before its row exists, and a `done` frame can still list the finished node: drop entries whose own row is terminal
  (run-progress `activeIds`); test frames keep the finished row listed (`active: []` leaves the filter unpinned). Scheduler
  exec-done/token/route/start emit no `state` frame. A re-entered row keeps its first `startedAt`; `resume()` emits `running` while the row is
  `paused`, `active: []`.
- A loop wire into an OR card shows in the OR card's OWN row trigger; the target's next row carries the plain OR->target wire; an OR row's
  trigger lists every fresh input. Every flow card (Task, End, OR, AND, Combine) gets a row.
- Saved vs live: `rowToState` sets `gate: null`; `pendingQuestion` is never saved; `tokens`/`wireDeliveries` are saved but a resumed LIVE run
  has both `{}` until the scheduler's first event; `progressFacts` is absent on runs saved before run 01.
- **Loops:** `loopSpans()` gives `maxCycles: null` for a wire without one (hand fixtures) and `null - 1` makes "used >= maxCycles - 1" true:
  default `DEFAULT_MAX_CYCLES` (3) like `initialAllowance` ("another" raises allowance and deliveries; `resetLoops` zeroes deliveries). A gate
  ask's `nodeId` is the loop wire's SOURCE; the Verifier's gap ask is `kind:'gate'` with no `wireId`. **A latched token is no delivery:**
  `publish` writes every fired token into `state.tokens` before `route()`, even when a spent `onExhausted:'clean'` wire exhausts it (`wf_shape`
  `w5` after "Ask for changes"): a `firedAt` check alone draws a send-back that never happened.
- Fan-out: any fresh loop input runs ONE plain execution (a fix run never fans out); role-review nodes fan out on every firing (slices
  `kind:'task'`, `taskId 'role-<key>'`, no `expands`).
- `runModel(null)`/`runModel({})` read `stopped`; a finished headline with no `end` reads "Finished". `prRef` gives `owner/repo#5` on GitHub,
  `#5` elsewhere, never "PR #5"; a finished PR with failing checks has key `in-review`, null status, needs-you with `prNeeds`; `conflicts` falls
  back to "the base branch"; "mock" is no key.
- **Never throws:** `Array(n)` throws on any fraction; counts from a saved row (`progressFacts.tasks`, `taskTotal`: `8.5`, `'8.5'`, `Infinity`)
  go through `countOf` (whole part of a finite number above 0, else 0) before sizing anything.
- `wf_presentation`: six loop wires reach Deck Builder through ONE OR and Deck Export's `w19` allows 2 (others 3), so its first send-back is
  already spent: a `· last` rule reading the wrong span passes single-span fixtures only.

## Testing the model
- `at(fixture, id, over)` cuts the ledger at a row, sets it to `start` and lists it (a slice's parent) in `active`. A `paused` row is terminal,
  NOT in flight: cut at a slice or list an entry before its row.
- Happy-path tests left 18 of 80 mutants green; each needs its own frame (`guards no happy path pins`, `test/run-line.test.mjs`): "cur never
  waits", "in flight never waits" (both reviews in `active` before their rows), "arrow only into cur", "target finished since", "issues only at
  the tied row", "· last on cur only", the gap rule for steps only.
- Fixtures where two rules coincide pin neither ("failed -> last error row": add a sibling `done` row after it; "`· last` from the arrow's own
  wire": spend `w19` FIRST, then send back on `w14`); for every "newest/own/by ordinal" rule add the input where the other order differs.
- The gap frame breaks every field derived from the step's latest run (`latestRun()` is still the PREVIOUS execution): check `tasks`, `text`,
  `say` there too.
