---
name: graph-walk-worst-case-graphs
description: Legal worst-case workflow graphs for timing any path search over a v2 graph (stepOrder's depth, a new walk); "exponential only on dense loop cycles" is wrong.
paths: src/shared/graph/**
updated: 2026-11-30T09:54:31.869Z
author: Denislav Prinov
---

A plan for `src/shared/graph/steps.mjs` (2026-11-30) said its longest-simple-path `depth()` is "exponential only
over dense loop-fed cycles" and that the 80-node cap (`LIMITS.maxNodes`) keeps it safe. Both are wrong. An ACYCLIC
chain of diamonds of loop-fed steps is exponential too, and it passes `validateGraph` with errors none:

- Shipped agents only: `planner` (Task -> plan) -> `reviewer` (plan). `reviewer.review` (blocking) fans out to
  stage 1's `planReviewer.plan` inputs (one output port may carry many loop wires; only inputs are capped at one wire,
  V7). Each stage: 2 or 3 `planReviewer` cards, their `review` (blocking) into one OR (`config.arity` = width), the
  OR's `out` into every card of the next stage. The last OR goes into `reviewer.await` (type any), which puts the whole
  chain in one SCC, so `buildGraphManifest` marks every `review` wire as a loop wire.
- Result: `ok: true` with only V19 warnings ("blocking output wired into a non-loop input"). Width 2, 25 stages:
  79 nodes, 104 wires, stepOrder 6.3 s. Width 3, 18 stages: 76 nodes, 112 wires, over 20 s (3^18 paths).
- Dense variant (k plan reviewers, each behind an OR of arity k fed by the reviewer and the k-1 others): legal up to
  k = 8 (`maxArity`), cheap there (15 ms); direct agent-to-agent dense loops cannot be saved (one wire per input).

Check: `validateGraph(tpl, registryPortsFn(agents, scripts))`, then time the function on
`buildGraphManifest(tpl, agents, { scripts })`, each size in its own `spawnSync(..., { timeout: 20000 })`. Registries
as in `test/helpers/run-line-fixtures.mjs` `shippedRegistries`. A per-node walk needs memoising over an acyclic part
(or the SCC condensation), or a cap, before it reaches a page render.
