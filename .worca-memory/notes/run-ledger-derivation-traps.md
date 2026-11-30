---
name: run-ledger-derivation-traps
description: Engine facts that break a model deriving a run's bar from the ledger (run line, send-backs, rounds, asks). Read before writing or reviewing src/shared/run-line.
paths: src/shared/run-line.mjs, test/helpers/run-line-fixtures.mjs, test/run-line.test.mjs, ui/public/run-line.mjs
updated: 2026-11-30T11:48:56.664Z
author: Denislav Prinov
---

The facts below were checked at checkpoint `79e85981d` (2026-11-30, refining run-page restyle run 02). They contradicted a plan that had passed reading.

**Rows and active**
- `active` entries are `{ nodeId, executionId }`, and slices are never listed in it. A fan-out lists its composite parent `x:<node>:<n>`, which has NO row of its own. A slice row carries `parentExecutionId` set to that id, plus the parent's `ordinal` and the parent's `trigger`.
- A node is in `active` before its row exists. The orchestrator comments "the `start` event lands BEFORE _execute creates the row".
- A `done` frame can still list the finished node in `active`. Drop entries whose own row is terminal (run-progress `activeIds`).
  Every execution has that frame: `_execStep(done)` emits before the scheduler settles, and `state.active` is
  resynced only on scheduler events. A test built with `active: []` leaves the filter unpinned. Build the frame with
  the finished row still listed.
- The scheduler's exec-done, token, route and start events emit no `state` frame. "Listed in active, no row yet"
  shows only when another frame lands in between, which is certain when steps start in one pass.
- A re-entered row (retry or resume) keeps its first `startedAt`.

**Triggers through an OR card**
- A loop wire into an OR card shows up in the OR card's OWN row trigger.
- The target's next row carries the plain OR→target wire, never the loop wire.
- An OR row's trigger lists every fresh input, not only the one input it binds.
- Every flow card (Task, End, OR, AND, Combine) gets a ledger row.

**Saved vs live**
- `rowToState` sets `gate: null`.
- `pendingQuestion` is never saved.
- `tokens` and `wireDeliveries` are saved. A resumed LIVE run, however, has both `{}` until the scheduler's first event, because the harness copies only `progressFacts`.
- `progressFacts` is absent on runs saved before run 01.

**Loops**
- `loopSpans()` gives `maxCycles: null` for a wire without one. Hand fixtures built with the helper's `wire()` have none.
- `null - 1` makes any "spent = used >= maxCycles - 1" rule true. Default to `DEFAULT_MAX_CYCLES` (3), as the scheduler's `initialAllowance` does.
- "another" raises allowance and deliveries together. `resetLoops` zeroes deliveries.
- A gate ask's `nodeId` is the loop wire's SOURCE (the reviewer). The Verifier's gap ask is also `kind: 'gate'`, with no `wireId`.

**Fan-out**
- Any fresh loop input runs ONE plain execution, so a fix run never fans out.
- Role-review nodes are the exception: they fan out on every firing. Their slices are `kind: 'task'` with `taskId 'role-<key>'`, but they have no `expands` input.

**runModel**
- `runModel(null)` and `runModel({})` read `stopped`: the status `''` falls through.

**Fixture realism**
- Run `0d95162d` (in the local DB) has the user workflow `wf_refine-decompose-implement-review`, and it is not a chain: the refiner feeds the decomposer, the implementer and the reviewer.
- In Promo, capture needs both `explore.runbook` and `write.storyboard`. It can never run while explore still runs.
  Step 2's label is "Promo: voices" (a script). Run `0d95162d` saved no `progressFacts`.
- `wf_presentation`: six loop wires reach Deck Builder through ONE OR. Deck Export's `w19` allows 2 (Audit and Review
  allow 3), so its first send-back is already spent. A `· last` rule that reads the wrong span passes every fixture
  with a single span. This graph catches it.

**Testing the model (implementer, run 02)**
- `at(fixture, id, over)` cuts the ledger at a row, sets that row to `start`, and lists it (a slice's parent) in `active`.
  A row that is `paused` is terminal, so it is NOT in flight. A test of "in flight while paused" built on a paused row
  passed with the `LIVE_STATUS` check deleted. Cut at a slice instead (the parent stays listed), or list an entry
  before its row.
- Happy-path tests left 18 of 80 mutants green. Each needs its own frame (`guards no happy path pins` in
  test/run-line.test.mjs):
  - "cur never waits": a question that names a sender which is not in flight.
  - "in flight never waits": both reviews listed in `active` before their rows, after one OR pass.
  - "arrow only into cur": a step left of the fix target is running.
  - "target finished since": the fix row is done and the review has not started (the sender waits, no arrow).
  - "issues only at the tied row": a stale fact of the other sender.
  - "· last on cur only": a step running beside the bubble.
  - The gap rule is for steps only: an OR card listed before its row.
- Equivalent mutants (do not chase them): dropping `!lastAt.has(j)`, because `d > undefined` is false; and `d > last`
  versus `>=`, because a delivery row is never the sender's own row.
- A finished headline with no `end` reads "Finished", whatever `model.line` says.
- The runner's warning "held the process open: PipeWrap" comes from merely importing `src/core/script-registry.mjs`,
  which the fixtures helper has done since run 01. It is not your change.

**Found in review (run 02, cycle 1): each one cost a fix cycle**
- **The gap frame** ("listed in active, no row yet") breaks every field derived from the step's latest run, not only
  `cur`, waits and the arrow. In that frame `latestRun()` is still the PREVIOUS execution, so a fix into a step that
  fanned out showed round 1's 8/8 task cells and "task 8 of 8, round 2", and the next frame dropped them. Check
  `tasks`, `text` and `say` in that frame too.
- **A latched token is not a delivery.** Scheduler `publish` writes every fired token into `outputs` (`state.tokens`)
  before `route()`, even when a spent `onExhausted:'clean'` wire exhausts it. `wf_shape` `w5` after "Ask for changes"
  is such a case: a `firedAt` check alone draws a send-back that never happened.
- **Fixtures where two rules coincide** pin neither rule:
  - "failed → the last error row": with the error row also the newest row, the rule can be deleted. Add a sibling
    `done` row after it.
  - "`· last` from the arrow's own wire": with the arrow's wire the only spent one, "any spent span into the target"
    passes. Spend `w19` FIRST, then send back on `w14`.
- **"Never throws":** a fractional count (`8.5`, `'8.5'`, `taskTotal: 2.5`) reaches `Array(n)` and throws a
  RangeError, just as `Infinity` does. Floor every count before sizing an array.
- **Resume window:** `resume()` emits `running` while the row is still `paused`, with `active: []`.

**Card head words (`ui/public/run-head.mjs`)**
- `prRef` gives `owner/repo#5` on GitHub and `#5` elsewhere, never "PR #5".
- A finished PR whose checks fail has key `in-review` with a null status, and the model is needs-you with `prNeeds`.
- `conflicts` falls back to "the base branch" when there is no base.
- "mock" is not a key. Mock is a `ready` (or `no-remote`) line.
- **`Array(n)` throws on any fraction.** A count from a saved row or a fact (`progressFacts.tasks`, `taskTotal`) is
  junk-able: `8.5` gave `RangeError: Invalid array length` past a `Number(x) || 0` and a cap. Read counts through
  `countOf` (the whole part of a finite number above 0, else 0) before sizing anything.
- **Fixture ORDER hides a rule.** Each of these passed because the fixture had only one order: `· last` read "any
  spent span into the target" until Deck Export's send-back came FIRST (w19 spent, then w14 1 of 3: last must be false);
  the failed bubble read "newest row" until a sibling's `done` row landed AFTER the error row (Promo); the phase-offset
  sort was droppable until a phase-2 slice came before phase 1's. For every "newest/own/by ordinal" rule, add the
  input where the other order gives a different answer.
- **A CPU linearity row must be calibrated against the slow version.** 20 000 one-task phases took ~760 ms of CPU with
  the quadratic placement and passed a 1000 ms bound; 40 000 with `< 700` separates them (linear ~70 ms, quadratic
  ~2.8 s). Measure both with `process.cpuUsage()` before picking the bound.
