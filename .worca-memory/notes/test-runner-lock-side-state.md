---
name: test-runner-lock-side-state
description: Traps for any state tools/test.mjs keeps beside the machine-wide full-suite lock (records, markers) — /tmp symlinks and checks made before the queue wait.
paths: tools/test.mjs, tools/test-run.mjs
updated: 2026-12-22T01:47:29.344Z
author: Bulibas
---
Found in review cycle 1 of "bound test-suite waits and retries" (2026-12-22). Both defects were CONFIRMED by a probe.

**Any file written beside the lock lives in the shared, sticky `/tmp`** (`/tmp/worca-cc-full-suite-<uid>.*`).
- A temp name such as `<file>.<pid>.tmp` is predictable, and a plain `writeFileSync` follows a symlink that another
  account planted there. It truncates any file the user owns.
- macOS has no `protected_symlinks`, so this Mac is exposed. Linux blocks the cross-user follow by default.
- The lock itself is safe because `tryFullSuiteLock` writes with `flag: 'wx'`. Any new side file needs the same: `wx`,
  a random suffix, and `mode: 0o600`.
- Pin it with a row that plants a symlink at the temp name and asserts the link's target is unchanged.

**A check made before `waitForFullSuiteLock` is stale once the lock is taken.**
- The queue wait lasts up to `WORCA_TEST_LOCK_WAIT_MIN` (30 min). During it, the holder (possibly the same checkout)
  writes its results.
- The relaunch guard checked its records only at preflight. An identical suite queued behind the run that timed out
  then ran blind (exit 4, not 5).
- Re-read and re-check any record-based decision after the lock is ours, before `suiteTmp` and the `.worca-cc-test`
  wipe.
- A refusal there is `REFUSED · phase queue`, exit 5.
- Pinned by `test/tools-test-runner.test.mjs` "a suite that queued behind the run that timed out…". It uses `start()`
  from `runnerRepo` and `hangingCheckout`: X runs with `WORCA_TEST_SUITE_TIMEOUT_MIN=0.05` and its own
  `WORCA_TEST_LOCK_FILE`. Once the lock file exists, Y starts with `WORCA_TEST_LOCK_WAIT_MIN=1`. Y must exit 5, and the
  hanging file must have loaded once.

**A reviewer's full suite usually cannot finish in a headless session.** Other runs' suites queue on the same lock
(three were queued on 2026-12-22), and the background task is stopped about 600 s after the turn ends. Stop your OWN
queued runner by its literal pid with SIGTERM. It exits 143 with `INTERRUPTED (SIGTERM) · phase queue`, and the
holder's lock is kept.
