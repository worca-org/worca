---
name: memory-code-contract-traps
description: Three facts about worca's own memory code that a plan and its three review agents got wrong (health level, prompt variants, resume ledger); read before planning
paths: src/core/memory-store.mjs, src/core/memory-sync.mjs, src/core/memory-proposals.mjs, test/orchestrator-memory.test.mjs
updated: 2026-11-29T17:58:42.370Z
author: Denislav Prinov
---
Found while refining "memory writes need no approval" (2026-11-29). Each one reads differently from how it behaves.

- **"Writes failing" is not sticky.** `memoryHealth` sets `failing` only while no store write is newer than
  `lastFailedAt` (`failedWrites > 0 && !(lastWriteAt > lastFailedAt)`). Any later write to that scope, by any writer,
  ends the level; only the count stays as a reason until a defragment resets it. A contract "the card reads Writes
  failing until the next defragment" is false. A signal that must last has to come from the scope's state (file count).
- **One memory intro serves three run kinds and two engines.** Ordinary run, ordinary run in a sandbox
  (`execEnvKind !== 'local'`), defragment run (`memoryScope`); Claude Code or another engine. The variants are made by
  literal `String.replace` (and `MEMORY_BLOCK_INTRO_READ` by a regex ending on ` if you are one). `): a reworded
  target makes the replace do nothing, and no test fails. Editing the shared constant changes all three kinds.
  Tests on a harness block compare with the exported constants (`test/engine-gate-harnesses.test.mjs`, the Codex
  test in `test/orchestrator-memory.test.mjs`), and a short-dir render is pinned under a byte bound with little room.
- **A neutralised ledger looks valid.** After a mount failure `memory.json` is `{ mount: null, dirs: [], baseline: {} }`,
  and the resume branch's check `ledger.baseline && Array.isArray(ledger.dirs)` passes. A resume rule written as
  "keep X unless …" lets it through; with an empty baseline `syncBack` re-writes and re-stamps every note in the copy.
  Write such rules as a list of what must hold.

How to apply: for each contract about memory health, prompt text or resume, open the function it rests on and read
the condition itself; a probe that calls `syncBack` does not cover `memoryHealth` or the ledger check.
