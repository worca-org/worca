---
name: shipped-manifest-needs-scripts
description: Building a shipped workflow's v2 manifest in a test, or calling rankNodes — the script registry and a Set are required or orders and loop wires silently change
paths: test/**, src/shared/graph/**
updated: 2026-11-30T09:22:29.103Z
author: Denislav Prinov
---

**Trap 1: a shipped graph built without the script registry is a different graph.** `test/run-progress.test.mjs`
(~:121) builds with `buildGraphManifest(tpl, loadAgentRegistry(undefined, { userAgentsDir: null }))`. That passes no
scripts and leaves plugins on. That is fine for its mode checks, but the manifest it gives is wrong in two ways
(probed 2026-11-30 at e4b58a199):
- Presentation keeps only 3 of its 6 loop wires.
- Script labels come out as keys (`deckPdf`), and the step order breaks (`Deck Audit | deckAudio | Deck Clarify …`;
  Promo starts with `Promo: review | promoRender`).

Build it like this instead:
`agents = loadAgentRegistry(undefined, { userAgentsDir: null, includePlugins: false })`,
`scripts = loadScriptRegistry({ userScriptsDir: null, includePlugins: false, agentKeys: Object.keys(agents) })`,
`buildGraphManifest(tpl, agents, { scripts })`. Without `agentKeys`, `loadScriptRegistry` calls a full
`loadAgentRegistry()`, which includes the user's agents dir.

**The 23 shipped graphs:**
- the values exported by `src/core/graph/builtin-workflows.mjs` that have a `nodes` array (13; this filter drops
  `AUTO_WORKFLOW_STUB`);
- `GRAPH_PRESENTATION_WORKFLOW`, `GRAPH_PROMO_VIDEO_WORKFLOW` and `GRAPH_ARCHITECTURE_WORKFLOW`
  (`src/core/graph/*-workflow.mjs`);
- the 7 `SEED_TEMPLATES` (`seed-templates.mjs`).

run-progress's own list holds only 16.

**Trap 2: `rankNodes(tpl, { loopWireIds })` needs a `Set`.** `nonLoopEdges` (`layout.mjs`) checks
`instanceof Set`, so an array is silently ignored: every loop wire then counts as forward and the ranks change with no
error.

Facts that hold in every shipped graph and help when reasoning about loops:
- every loop wire's `from` is an agent or script, because only keyed `blocking` outputs can be loops;
- no agent or script is fed only by loop wires; only OR cards are, in 8 graphs;
- `rankNodes` gives a node reached only by loop wires rank 0.
- a walk from a loop wire through helper cards never reaches a node twice, never walks the sender side, and never
  goes two helper levels deep. So mutants of a walk's seen set or de-dup, or of its sender side, stay green on every
  shipped-graph test: pin them with a hand fixture (a diamond such as `OR2 → AND → Impl` plus `OR2 → Impl`).
  This was probed 2026-11-30 and cost a refine finding.
- a wire whose end names no node: `rankNodes` drops it (`layout.mjs:150`), so `rank[id]` is `undefined`. A key built
  from it is `NaN`, and the sort order then depends on the input order.
