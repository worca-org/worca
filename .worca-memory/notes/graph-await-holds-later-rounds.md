---
name: graph-await-holds-later-rounds
description: Adding or generating graph wires (await, and, or, loops), judging that a valid graph ends, or writing a graph walk or shipped-manifest test
paths: agents/*.meta.json, src/shared/graph/**, src/core/graph/**, src/shared/run-progress.mjs, test/run-progress.test.mjs, test/ui-running-auto.test.mjs
updated: 2026-12-28T09:58:31.962Z
author: Denislav Prinov
---

## A graph that passes `validateGraph` can still never reach End
After its first run an agent or script with a wired `await` runs again only when `await` or a LOOP input is fresh (`isReady`,
`src/core/graph/dataflow.mjs`). Every other fresh input is held (`noteGateHold`), the run goes quiet and stops without End. No rule reports it.
- Wrong: an `await` from OUTSIDE a loop on a step INSIDE it that is not the loop's start (Plan reviewer `pass` -> Reviewer `await` in
  Builder <-> Reviewer: round 2 brings a new `done`, never a new `pass`). Hang the wait on the step that takes the findings (the Builder).
- Same with `and`, `combine` and `End` (ALL inputs fresh each time) when one source repeats and another does not.
- A finding sent to an agent whose new round does not bring the checker back holds the run too.
- `refiner.revise` is the refiner's own last notes (output and loop input of one name), not a place for another agent's review.
- **Check by running:** `createScheduler({ template, portsFn, execute, log, onAsk })` (`dataflow.mjs`) with a made-up `execute` giving each
  checker (`verdict` agents) one issue the first time; `getState().ended` must not be null (all shipped workflows times all agents: 2 s). The
  shipped graphs never reach the loop rule: draw a small graph where the planner feeds only the Reviewer and the Builder reads the task.

## A new output on a shipped agent changes every workflow that holds it
`portSignature` (`src/core/workflows.mjs`) then marks all saved workflows with this agent as changed, and the port shows in every drawing, in the
prompt and in the export. Give it `"optional": true`: only a wire that takes it brings it back (`outputsInUse` / `portsInUse`, `src/shared/graph/ports.mjs`).
- A new reader of ports wraps its function in `portsInUse(portsFn, tpl)`; the readers of the agent itself (agent sheet, `agent-store.mjs`) must not,
  or saving the agent drops the output.
- Prove it by comparing with a registry without that output (`thumbnailSvg`, `summarizeCanvas`, `createGraphView`, `agentVocabulary`, the export's text).

## Graph walks and manifests
- **Longest-simple-path walks are exponential on a legal ACYCLIC graph too**; `LIMITS.maxNodes` (80) does not save them. Valid with shipped
  agents: `planner` -> `reviewer`; `reviewer.review` (blocking) fans out to stage 1's `planReviewer.plan`; each stage = 2-3 `planReviewer`
  cards, `review` into one OR (`config.arity` = width), its `out` into every card of the next; the last OR into `reviewer.await` (one SCC).
  Width 2 × 25 stages (79 nodes) ~6 s; 3 × 18 over 20 s. Check with `validateGraph(tpl, registryPortsFn(agents, scripts))`, time
  `buildGraphManifest` per size in its own `spawnSync(..., { timeout: 20000 })`.
- Fix: condense SCCs (Tarjan, explicit stack), longest path over the DAG (`chainDepths`, `src/shared/graph/steps.mjs`); memoise or cap any
  per-node walk before a page render. Tarjan's parent-low step survives a 2-cycle row: assert a 3-cycle under every node-order rotation.
- node:test `{ timeout }` never fails a blocking sync test: a cost row bounds CPU (`process.cpuUsage()` user+system) at a size the slow version
  needs ~1 s for, ~30x the real cost, calibrated against it (quadratic code passed 1000 ms at 20 000 tasks; 40 000 with `< 700` separates
  ~70 ms from ~2.8 s).
- **A shipped manifest in a test needs the script registry** (else loop wires lost, labels as keys, step order broken):
  `agents = loadAgentRegistry(undefined, { userAgentsDir: null, includePlugins: false })`, `scripts = loadScriptRegistry({ userScriptsDir:
  null, includePlugins: false, agentKeys: Object.keys(agents) })` (without `agentKeys` it loads the user's agents),
  `buildGraphManifest(tpl, agents, { scripts })`. 23 shipped graphs: 13 `nodes`-array exports of `builtin-workflows.mjs` (not
  `AUTO_WORKFLOW_STUB`), presentation, promo-video, architecture, 7 `SEED_TEMPLATES` (run-progress's list holds 16).
- `rankNodes(tpl, { loopWireIds })` needs a `Set` (an array is silently ignored). Shipped graphs: a loop wire's `from` is an agent or script,
  only OR cards are fed only by loop wires, a node reached only by loop wires ranks 0, a wire naming no node is dropped (`rank[id]`
  `undefined`, a key built from it `NaN`). A walk that never revisits, walks the sender side or goes two helpers deep from a loop wire
  survives them: pin with a hand fixture (`OR2 -> AND -> Impl` + `OR2 -> Impl`).
- An Auto run still choosing has `{ version: 2, graph: { nodes: [], wires: [] }, auto: { status: 'deciding' } }`: `runProgress` draws
  "Plan · choosing the workflow" but `lineSteps` gives none, so `paintRunLine` hides its host: switch old bar vs new line on
  `!line || !line.steps.length`, never `stepper.version === 2`. A v1 manifest has no stage ("Paused", never "Paused · <stage>"). A later
  frame's stepper replaces the run's only when its `steps` CELLS differ (`manifestSig`, app.js; none = empty): give the earlier hand-made one
  `steps: [{ kind:'preflight', nodes:[{ id:'preflight' }] }, { kind:'done', nodes:[{ id:'done' }] }]` (`DECIDING`,
  `test/ui-running-auto.test.mjs`).
