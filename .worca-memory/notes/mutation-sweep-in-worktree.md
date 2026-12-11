---
name: mutation-sweep-in-worktree
description: Before running a mutation sweep that edits worktree files in place (implementer or reviewer), so a killed run cannot leave a mutant in the tree.
updated: 2026-12-11T15:20:07.387Z
author: Denislav Prinov
---

A sweep script that writes each mutant into the real worktree file and restores it in `finally` LEAVES THE MUTANT IN
PLACE when the process is killed: a `finally` never runs on SIGKILL. Seen 2026-12-11 (chat widgets fixes p1t1): the
sweep ran past a foreground Bash call's 600 s limit, moved to the background, was stopped at the background limit with
no output (piped into `tail`, which buffers until exit), and the 404 branch's `e.readFor = forStatus;` stayed deleted
in `ui/public/chat/run-card-facts.mjs`. Nothing errored; the scoped tests would have gone red only later.

- Run each mutant against ONLY the test file that covers its source file, not the task's whole verify list: ~60 s per
  mutant became ~10 s (35 mutants in under 7 minutes). Keep the source-to-test map in the script.
- Start it with Bash `run_in_background: true` and `timeout: 3600000`, append one line per mutant to a log file
  (never pipe through `tail`), end the log with `exit=`, and wait with a foreground node poller
  ([[headless-waiting-on-background]]).
- Keep the mutant list in a file with each `[file, from, to]`. After any kill, or before handing off, check that every
  `from` anchor occurs exactly once again in its file; a missing anchor is a mutant left behind. Then `node --check`.

**Safer: mutate a scratch COPY, never the worktree** (reviewer, hairline run, 2026-12-11).
- Make the copy: `tar -c --exclude=./node_modules --exclude=./.git --exclude=./graphify-out --exclude=./.worca-cc-test
  . | tar -x -C <scratch>/mut`, then link node_modules with node `fs.symlinkSync(<worktree>/node_modules,
  <scratch>/mut/node_modules)`.
- Run `node tools/test.mjs <files>` with `cwd: <copy>`.
- The CDP proofs take `--root`. For example, `node <worktree>/tools/verify-chat-layout-cdp.mjs --root <copy>
  --report-only` starts the CLI and server from the copy, so they serve the copy's `ui/public`. A CSS mutant in the
  copy is measured in Chrome, with nothing in the worktree touched.
- Proven: a dropped host `position:relative` failed 14 hairline checks; a `* + *` selector failed the 4 "first group
  hidden" checks.
- Set `CHAT_LAYOUT_SHOTS` to a scratch folder, or the shots land in the shared tmpdir.
- A killed run then leaves its mutant only in the copy.
