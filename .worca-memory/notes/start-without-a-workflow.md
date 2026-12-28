---
name: start-without-a-workflow
description: Read before a test or code starts a run without naming a workflow, before code reads a steps_<size> id, or when a run test waits for a question that never comes
paths: test/**, src/shared/workflow-capabilities.mjs, src/shared/task-steps.mjs, src/core/tasks/steps.mjs, src/core/run-overlay.mjs, src/shared/run-presets.mjs, src/shared/run-card-body.mjs
updated: 2026-12-28T10:33:23.125Z
author: Denislav Prinov
---
Holds where `stepsFor` exists (`src/shared/task-steps.mjs`).

**A start that names nothing runs the built steps `steps_normal`, not Lean.** This reddened four old tests that looked unrelated
(sandbox users, folder run, API walk, old model settings):
- There is no question step. A test that waits for a `question` frame, or for what happens around a wait (the sandbox deadline moves
  as a second user), times out or misses a call. Name `workflowId: 'wf_lean_build'` (it has `n_clarify`).
- The Reviewer is not the last step: the script `projectTests` runs after it. A row that breaks the run folder in the verifier ends
  `paused`, because the next step refuses to start.
- Node ids are `n_build`, `n_check`, `n_tests`, not `n_impl`, `n_refine`; wires have names (`w_planrevise`), not `w9`.

**An id `steps_<size>` has two meanings while a preset is in the start.** A chat card holds only `workflowId` and `presetId`, and the
preset may hold steps of its own under the SAME id (`steps_careful`, named "Steps of ..."). Whoever turns the id into `size` before the
preset is read drops the person's own steps without an error. `settleStartKeys` waits when `presetId` is there; `takeStepsOfPreset` decides.
Probe: a preset made from a run with an added agent, started from a card; the added agent must be in the run's graph.

**`steps_auto` cannot be built from its id.** It is the id of every run by Auto; the steps lie only in the run (`pipelines.graph`).
