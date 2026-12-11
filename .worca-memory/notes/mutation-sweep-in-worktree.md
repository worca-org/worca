---
name: mutation-sweep-in-worktree
description: Before running a mutation sweep that edits worktree files in place (implementer or reviewer), so a killed run cannot leave a mutant in the tree.
updated: 2026-12-11T07:06:38.464Z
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
