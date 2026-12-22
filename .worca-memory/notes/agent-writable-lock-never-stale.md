---
name: agent-writable-lock-never-stale
description: Read before adding withLock/acquireLock (src/core/metrics/lock.mjs) on a path inside a pipeline dir or any agent-writable folder.
paths: src/core/metrics/lock.mjs, src/core/memory-usage.mjs, src/core/run-harness.mjs
updated: 2026-12-22T01:06:03.817Z
author: Bulibas
---

**A lock file in an agent-writable folder can be held forever by the agent** (M1 memory-loads review, 2026-12-22).
`acquireLock` treats a lock as live while its `pid` answers `process.kill(pid, 0)`, and EPERM counts as alive too, so pid 1
or any foreign pid works. An `at` in the future is never stale. A planted `{"pid":1,"at":"2999-01-01T00:00:00Z"}`
makes every `withLock` time out (LOCK_TIMEOUT) after its `timeoutMs`, for the rest of the run. A harness that dies while
holding the lock does the same until the lock is stale, or forever once its pid is reused (a container restart).

- Never put a best-effort path's ONLY route through such a lock. On a timeout, fall back to a lock-free path, or skip
  the optional part. A throw that reaches one shared `try` (like `_recordMemoryUsage`) also drops counts that never
  needed the lock (read and edit usage there).
- Probe it with a planted lock and a short `timeoutMs`, and assert that the counts are still recorded.
- The same review found the sibling class: a drain loop that re-throws per-file fs errors (ENAMETOOLONG on a rename of
  an agent-named file, EBUSY on `rm`) loses the files it already removed and fails the same way on every later drain.
  Catch per file, and count each file right after its own removal.
