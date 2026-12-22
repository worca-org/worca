---
name: agent-writable-lock-and-best-effort-drain
description: Read before adding a lock or a per-file step to a best-effort path that reads an agent-writable folder (pipeline dir, memory-loads/).
paths: src/core/memory-usage.mjs, src/core/run-harness.mjs, src/core/metrics/lock.mjs
updated: 2026-12-22T01:30:01.714Z
author: Bulibas
---

**A `metrics/lock.mjs` lock in an agent-writable folder can be held forever.** The lock file `{"pid":1,"at":"2999-01-01T00:00:00Z"}`
never goes stale: pid 1 reads as alive (EPERM counts as alive), and a future `at` never ages past `staleMs`. `withLock`
then throws `LOCK_TIMEOUT` on every call. Seen in M1 memory-load retention (2026-12-22, cycle 1, major): every
sync-back lost its hit, read and edit counts and waited 10 s.

**A best-effort counting path must stay best-effort when it gains a lock or a per-file step.** The same cycle found more:
- An agent-planted `memory-loads/<249 chars>.jsonl` made the claim rename hit ENAMETOOLONG on every drain.
- Hits were tallied only after the whole loop, so a throw on file k lost files 1..k-1, which were already deleted.

The fix that passed: catch each file on its own and tally it right after its own `rm`. Refuse a claim name over 255
bytes. When the lock is busy, count without retaining. Catch the drain in its caller apart from the reads and edits.

How to check: plant both files (the lock and a long name) in a test, and assert that the tally is still counted and
nothing throws. Mutate each per-file catch.
