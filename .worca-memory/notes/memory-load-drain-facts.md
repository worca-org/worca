---
name: memory-load-drain-facts
description: Facts about the memory-load hook files and their drains that a change to memory-usage counting or retention must design around.
paths: src/core/memory-usage.mjs, src/core/memory-usage-hook.mjs
updated: 2026-12-21T23:11:56.183Z
author: Bulibas
---
Checked 2026-12-22 at `e4299b710` (M1 memory-load measurement plan). Each of these contradicts what the code
reads like.

- **An `executionId` is not unique over a run.** A resume re-runs a parked execution under the SAME id
  (`graph/scheduler.mjs:1009-1026`), slice ids are re-minted identically (`:59-68`), and retries and the questions
  loop share one ctx, and with it one hook file. Never use the id alone as a dedupe key.
- **A hook file's name cannot be mapped back to its id.** `memoryLoadLogPath` replaces every char outside
  `[A-Za-z0-9._-]` with `_` (`x:n_impl:1` becomes `x_n_impl_1.jsonl`). A null drain only sees names: map ids by
  sanitising the known ids from `state.steps`.
- **The resume drain runs before `this.memory` is set.** `_mountMemoryUnguarded` syncs with `nodeId:'resume'`
  first, so there is no in-memory `manifest`. Stopping a paused run (`_reattachMemoryForStop`) has none either.
  The bytes are only in `memory.json` `loaded`, which is agent-writable: validate before use.
- **Nothing gates the hook on engine or sandbox.** `_memoryLoadLogFor` hands a path to every agent step, but only
  the Claude adapter installs the hook. In E2B or Docker the command's host node and script paths are likely
  missing. A missing hook file is therefore not "0 loads".
- **Late rows.** The hook runs async (`appendFileSync`, then `mkdirSync` on ENOENT), so a row can recreate the file
  after its execution's drain. Only the next null drain (run end, error pause, resume, stop of a paused run) reads
  it. Rows after the final run-end drain stay on disk uncounted. Today's read→`rm` order also loses a row appended
  between the two calls.
- The hook's `t` is the trigger PATH relative to the session cwd, not a time. The line has no timestamp.
