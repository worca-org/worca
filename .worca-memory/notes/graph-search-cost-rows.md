---
name: graph-search-cost-rows
description: Worth reading before writing or reviewing a longest-path / chain search over a workflow graph, or a test row that must catch a slow search.
paths: src/shared/graph/**, test/graph-*.test.mjs
updated: 2026-11-30T10:08:17.060Z
author: Denislav Prinov
---

**The 80-node cap (`LIMITS.maxNodes`) does not bound a simple-path search.** Run 01 of the run-page restyle
(2026-11-30, review M1) had a plan whose Risks said a recursive "longest chain, no node twice" walk was "exponential
only over dense cycles" and safe under the cap. It was wrong. A chain of diamonds has no cycle and validates:
reviewer.review fans out to 2 checkers, they join in an OR, and the OR feeds the next stage. Its paths double at each
stage, and 25 stages (79 nodes) took 6.6 s. Width 3 took over 20 s at 18 stages.
- Condense the subgraph into strongly connected components (Tarjan with an explicit stack, no recursion). Then take the
  longest path over that DAG, so each node and wire is visited once (`chainDepths` in `src/shared/graph/steps.mjs`).
  On acyclic input it equals the exact search: 19,666 of 20,000 random graphs matched, and every miss held a cycle.

**A `{ timeout }` never fails a blocking synchronous test.** With node:test, `test('x', { timeout: 500 }, () => <3 s
busy loop>)` passes. The timer cannot fire while the function runs. So a cost row must:
- bound CPU (`process.cpuUsage()`, user + system), never wall time;
- run a size first that the slow version finishes in about 1 s (the 22-stage diamond chain: 745-890 ms against a
  200 ms bound), so a regression fails there instead of hanging on the big case.
- set the bound from the REAL cost (about 30x it: 1.5 ms real -> ~50 ms), not just under the slow cost. Each stage
  doubles the slow cost, so on a host 4x faster a 200 ms bound passes the regression, and the big case then runs for
  tens of seconds and passes too (cycle-2 review, suggestion).

**Tarjan's "parent low" step survives a 2-cycle row.** In a 2-cycle the DFS root is always the cycle's low point, so
deleting the propagation `low[parent] = min(low[parent], low[v])` stays green. A 3-cycle (A ⇢ B ⇢ C ⇢ A) asserted
under every rotation of the node order kills it: the mutant splits it into {A} and {B, C}.
