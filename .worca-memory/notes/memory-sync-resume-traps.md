---
name: memory-sync-resume-traps
description: Link and pause traps when changing or reviewing a run's memory sync, put-back, resume or stop (run-harness memory code, memory-sync syncBack/restoreRulesCopy/wr
paths: src/core/run-harness.mjs, src/core/memory-sync.mjs, test/orchestrator-memory.test.mjs
updated: 2026-11-29T17:58:45.030Z
author: Denislav Prinov
---
Found in the review of "memory writes need no approval" (2026-11-29, cycle 1). Every item cost a blocking finding.

**Every path the server touches in a run's memory copies is agent-controlled at every component.** That covers the
writable copy `<pipeline.dir>/memory`, the rules copy `<cwd>/.claude/rules/worca` and `memory.json`. Under hosted
isolation the agent is another uid, and the hosted `WORCA_HOME` is literally `/worca`. So `ln -s / <cwd>/.claude/rules`
turns any walk or unlink of the rules copy into the deletion of the DB, settings and store.
- `lstat(path)` and `stat(dir).isDirectory()` check only the LAST component. A parent link (`.claude/rules`, or
  `<pipeline.dir>/memory` itself) is followed.
- Use `realDirsBelow(<trusted root>, <rel>)` from the cwd or the pipeline dir. It answers TRUE when a component is
  missing (ENOENT), so pair it with `existsSync`.
- `_folderCopyIntact()` checks the Folder copy ROOT only, not `.claude` below it. At the checkpoint only `workMode
  'none'` had a `realDirsBelow` guard; git mode and a workspace run root had none.
- A recursive walk must lstat each folder right before it reads it or unlinks under it: a parallel step can swap a
  subfolder mid-walk.
- Re-reads after a listing need `readRegularText` (O_NOFOLLOW + `isFile`). Write-backs need a `wx` temp file and a
  rename.
- Teardown's `removeInjectedPaths` is non-strict outside no-project runs, and it removed a linked `worca/` at run end
  (still open on 2026-11-29).
- Test rows: put the link at the parent of the rules copy and at the writable copy's root, not only at a scope
  folder. Use a victim folder `<x>/worca/…` with a sentinel. A mock `wf_quick-fix` producer that swaps
  `.claude/rules` in the first implementer execution shows it in ~3 s.

**An ERROR pause syncs memory after the row is resumable.** `_completePaused` runs `_persist()` (the row reads
`paused`) and only then `_buildResults({stage:true})`, whose first step is the run-end `_syncMemory`. A resume or
`stopPaused` that reads `memory.json` in between syncs the same writable copy again with a stale baseline. With direct
writes that double-counts refusals and restamps notes. Forced-interleaving probe: wrap `orch2._checkedMemoryLedger`
to call the original, then `await orch1._syncMemory(null, { nodeId: 'final', executionId: null, label: 'the run end' })`.

**In syncBack, one `try` around the store write and the write-back hides a landed write.** If the write-back fails,
the note is reported `rejected` with the OLD store hash in its marker, and every later sync rewrites it. Keep the two
outcomes apart. Also `removeMemory` in the deletion pass had no `try`: one throw there repeats on every sync.

Fault-inject a named fs import: patch `fs.promises.readFile`/`readdir`, then call `syncBuiltinESMExports()`. Named
imports are live bindings, so this works after a static import too.
