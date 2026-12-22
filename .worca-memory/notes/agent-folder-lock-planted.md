---
name: agent-folder-lock-planted
description: Read before taking a metrics/lock.mjs lock (withLock/acquireLock) on a file inside a pipeline dir, run root or any other agent-writable folder, or before adding
updated: 2026-12-22T01:17:09.588Z
author: Bulibas
---

**A lock file in an agent-writable folder can be planted, and it never goes stale.** `src/core/metrics/lock.mjs`
counts a holder as alive when `process.kill(pid, 0)` succeeds OR fails with EPERM, so `pid: 1` (or any foreign pid under
agent isolation) is always alive. An `at` in the future is never older than `staleMs`. Example: an agent writes
`{"pid":1,"at":"2999-01-01T00:00:00Z"}` to `memory-loads/.retain.lock`. Then every `withLock` on it throws `LOCK_TIMEOUT`
after its timeout, on every later call. A harness that dies holding the lock leaves the same state (when its pid is reused).

Seen on the memory-loads measurement (review cycle 1, 2026-12-22, two majors). `drainMemoryLoads` ran its whole body
under such a lock and re-threw per-file fs errors (one 249-byte hook-file name made the claim rename fail with
ENAMETOOLONG). `_recordMemoryUsage` had one `try` around the drain AND the read/edit merge, so either failure dropped
every count of every later sync-back. The reviewer judged it "a failure after which every later attempt fails the same
way", at least major, even though the plan had accepted "the lock times out and the drain throws".

- Never let a lock in an agent folder gate work that must happen anyway. Use `acquireLock` directly, and on failure go on
  without the optional part (here: count, do not retain; `lockBusy`). Remember it per harness so the next wait is short.
- A best-effort add-on to an existing path gets its own `try`, so its failure cannot drop the old path's results.
- Loops over agent-named files catch per file and go on. A rename target built from an agent-chosen name needs a
  255-byte check.
- Pin it with a planted lock row that passes a short `lockTimeoutMs`, and with a `withFsHook` row whose `rm` fails once
  in the middle file.
