---
name: memory-mount-link-guards
description: Which link swaps the memory sync's guards catch (scope folder, ledger, in-checkout rules folder) and which they do not (the writable copy folder itself); read b
paths: src/core/memory-sync.mjs, src/core/run-harness.mjs
updated: 2026-11-29T17:58:44.439Z
author: Denislav Prinov
---
`syncBack` checks `lstat(join(mount, d.rel))`, and lstat looks only at the LAST part of the path. A link at the
scope folder (`<mount>/project` -> elsewhere) is skipped. A link at the mount itself or above it is followed: with
`<pipeline.dir>/memory` -> `/outside`, `lstat('<pipeline.dir>/memory/project')` answers a real directory, and the sync
imports `/outside/project/*.md` into the run's own scopes. Probed 2026-11-29 with node `fs.lstatSync` through a
symlinked parent: `isDirectory true`, `isSymbolicLink false`.

What each guard covers (p4t1, the checked ledger `_checkedMemoryLedger`):
- `memory.json` itself: `readRegularText` (lstat + O_NOFOLLOW + O_NONBLOCK). A link or a FIFO there is no ledger.
- the in-checkout rules folder of a run paused before the write split: `existsSync` alone is no check. A pause keeps
  the read-only copy in the checkout, so `memoryRulesPath(cwd)` always exists on a paused run, and existsSync follows
  a link. The exception therefore also needs `realDirsBelow(cwd, MEMORY_RULES_REL)` (every part a real folder).
- the writable copy folder `<pipeline.dir>/memory` (and the pipeline dir above it): NOT checked by any of these.

How to apply: a guard against an agent swapping a folder must check every part from a trusted root down
(`realDirsBelow`, or `folderCopyRoot`-style realpath equality), never only `lstat` of the leaf.
