---
name: memory-write-switch-pins
description: Read before changing or reviewing run-harness's memory write switch (_memoryDirect, _ordinaryLocalRun) or writing an orchestrator test that edits a defragment r
paths: src/core/run-harness.mjs, test/orchestrator-memory.test.mjs, test/exec-env-memory-held.test.mjs
updated: 2026-11-29T17:58:43.611Z
author: Denislav Prinov
---
`_memoryDirect()` (`!!this.memoryScope || execEnvKind === 'local'`) and `_ordinaryLocalRun()`
(`!this.memoryScope && execEnvKind === 'local'`) each have a defragment term that no ordinary-run test reaches. On
2026-11-29 (p2t1) both survived a mutation sweep over the orchestrator, team, usage, exec-env and engine-gate tests:
- dropping `!!this.memoryScope ||` (a defragment run in a sandbox then proposes instead of writing the store);
- dropping `!this.memoryScope &&` (a defragment run then gets text L instead of F).

Their only pins are `test/exec-env-memory-held.test.mjs` "a defragment run in a sandbox writes the store directly (I6)"
and the text-F assertion in `test/orchestrator-memory.test.mjs` "I6: a defragment run keeps text F…". Any new gate
built on these helpers (C6a, C9, the Resume rule) needs its own sandbox row and its own defragment row.

Trap when a test injects a producer into a defragment run and then delegates to `runAgentExecution`: the mock
defragmenter runs AFTER your edits and merges the second `.md` of the scope (sorted) into the first, then empties the
second (`src/core/engines/mock.mjs` `mockMemoryDefrag`). Notes named `merge-into`/`merge-from` swapped places and the
edited note was deleted. Name the note you edit so it sorts first (`a-keep`, `b-drop`), or do not delegate.
