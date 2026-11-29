---
name: memory-sync-link-guards
description: Before reviewing or changing syncBack / restoreRulesCopy link guards or baseline markers in memory-sync.mjs — which mutants are equivalent, and the fs-hook rig
paths: src/core/memory-sync.mjs, test/memory-sync.test.mjs, src/core/run-harness.mjs
updated: 2026-11-29T17:58:45.215Z
author: Denislav Prinov
---

The writable copy (`<pipeline.dir>/memory`) and the rules copy (`<cwd>/.claude/rules/worca`) sit in folders an agent
can write. The first cut lstat'ed only the LAST folder, and a link above it was followed. Cycle 1 review (2026-11-29),
two criticals:
- `ln -s / .claude/rules` made the C9 put-back unlink files in the link target.
- A linked `memory/` imported another run's notes into the global scope.

The rule now: lstat every folder from the base down (`realFolderId` in memory-sync, `realDirsBelow` in run-context),
and check again after the listing and before each write. Any new reader or writer of either copy needs the same.

**Baseline values are read only in memory-sync.mjs.** There are four forms:
- a plain hash;
- `rejected:<mount>:<store>`;
- `rejected:<mount>` / `rejected:invalid`;
- `stored:<mount>:<store>`: the store took the note, but the write-back of the repaired text was refused, so the copy
  keeps the run's bytes. A later sync skips it (`syncedHashOf`), and deletions read the store hash.

A new form must stay out of `isHash`, or `storeHashOf` returns the whole string and a deletion never mirrors.

**Equivalent mutants (overlapping guards; do not block on them):**
- syncBack's `readRegularText` read swapped for `readFile`: the listed-hash compare plus the rename write-back already
  stop a link swapped in. Its extra value is a FIFO, and a FIFO row would hang instead of going red.
- In restoreRulesCopy's `check`, the `folders()` non-folder throw and the `assertReal(rel)` re-check each survive
  alone. Revert both together: red.

Every other guard has a row that goes red. That was checked by a sweep on a scratch copy of the tree: 19 of 22
unit mutants, plus the harness ones.

**Rig for mid-sync swaps** (`withFsHook` in test/memory-sync.test.mjs):
- Replace `fs.promises.<name>`, then call `syncBuiltinESMExports()`. The modules' static named imports of
  `node:fs/promises` follow it, and it works after the import.
- Swap after `readdir` of a folder: a folder swapped during the walk.
- Swap before `readdir`: a folder swapped just before its listing.
- Swap after `readFile` of a note: listMemoryDir's read, so the note changes after the listing.
- Swap after `rename` onto the store path: between the store write and the write-back.

**Trap in run-harness `_buildResults`:** its whole body is one try/catch that swallows everything. A new destructured
option named `memory` collided with a later `const memory` in the same block. The result was a TDZ ReferenceError,
which showed up only as "results.json missing" in 11 orchestrator-memory rows. Name new options so they cannot
collide (`syncMemory`).
