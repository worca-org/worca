---
name: run-ledger-derivation-traps
description: Engine facts that break a model deriving a run's bar from the ledger (run line, send-backs, rounds, asks). Read before writing or reviewing src/shared/run-line.
paths: src/shared/run-line.mjs, test/helpers/run-line-fixtures.mjs, test/run-line.test.mjs, ui/public/run-line.mjs
updated: 2026-11-30T10:31:13.085Z
author: Denislav Prinov
---

The facts below were checked at checkpoint `79e85981d` (2026-11-30, refining run-page restyle run 02). They contradicted a plan that had passed reading.

**Rows and active**
- `active` entries are `{ nodeId, executionId }`, and slices are never listed in it. A fan-out lists its composite parent `x:<node>:<n>`, which has NO row of its own. A slice row carries `parentExecutionId` set to that id, plus the parent's `ordinal` and the parent's `trigger`.
- A node is in `active` before its row exists. The orchestrator comments "the `start` event lands BEFORE _execute creates the row".
- A `done` frame can still list the finished node in `active`. Drop entries whose own row is terminal (run-progress `activeIds`).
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
