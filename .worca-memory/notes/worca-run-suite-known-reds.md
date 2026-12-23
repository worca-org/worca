---
name: worca-run-suite-known-reds
description: Before blaming a red test in a worca run, changing package.json dependencies, installing a run worktree, running a mutation sweep, or testing an engine adapter
updated: 2026-12-23T00:25:14.593Z
author: Denislav Prinov
---

## Known reds
In a worca run `tools/test.mjs` (`suiteTmpOutsideWorca`) moves the suite's temp files to `/tmp/worca-cc-test-tmp-<pid>-*`, and macOS
`/tmp` is a symlink to `/private/tmp`. Red before any change:
- path vs realpath, not always (all green, scoped, on 2026-12-22, on `dev` too: run a `dev` copy before blaming either side): `api-workflow-test-project-try.test.mjs:268` run-root mode legacy;
  `api-workflow-test-round2.test.mjs:55` rowToState and `:122` turning a row into a folder; `workflow-test-project-copy.test.mjs:187`
  an enclosing repository is never written; `workflow-test-project-key.test.mjs:71` a git run in the copy.
- Full suite only, green alone: `egress-policy.test.mjs:204` "child env: proxy variables only while enforcing" and `:254` "notice: an
  invalid mode and a replaced proxy"; `skills-gate-wiring.test.mjs:98` "detached + ZERO required skills" (reads `run.json` while the
  run writes it; one more `await` in `run()` before setup made it red ALONE 3 of 3; the cleanup run's listener now waits for
  `manifest.bytes`, so a red there after that is a real regression). Now and then: `tools-test-runner` :293 "suiteTmpOutsideWorca".
- Clock reds whatever the diff: `worca-levels-facts.test.mjs:244` "runsOnDays and activeDays…" from 23:49 to 00:00 UTC;
  `ui-schedules-page.test.mjs:630` "the calendar: open, arrow keys move the focus…" from ~22:20 local to midnight (its ticket is due now
  + 100 min). A schedule mutant sweep must ignore that row by name, or every mutant reads as killed.
- Exit 1 with `ℹ fail 0` and "test spawn(s) reached the real-claude guard": a chat turn's async job outlived a file's `after()`
  (seen from `test/ask-api-run-question.test.mjs`, full suite only). Map a spawn to its file by the temp-home prefix in its cwd
  (`git grep -l "<prefix>" -- test`).
- **Green with rows missing:** under load a scoped run can print fewer tests than the file has, `ℹ fail 0`, `exit=0`, with `warning:
  … held the process open after its tests: SimpleWriteWrap`: `forceExit` closed the process with rows unwritten (79 of 123). Compare
  `ℹ tests` with the count you expect, and rerun the file alone.
- **Rows that never run, alone too:** a top-level `await` BELOW the first `test(` in a test file: the earlier rows can end before it
  settles, and the forced exit drops every row after it (`ui-session-inspector.test.mjs`: 3 of 10, at any checkpoint). Put such
  imports above the first `test(`; to see the rows, `node --test <file>` under a temp HOME and WORCA_HOME.
- A full run is ~29-31k tests, ~1200-1500 s. Attribute by NAMES against a `git clone` at the checkpoint (a `git archive` copy has no
  `.git` and reds more). For any other red, run the file alone, then on the checkpoint copy ([[test-suite-known-failures]]). Do not
  "fix" these in an unrelated change.
- **Green on a Mac, red in CI:** a row that orders two writes by file or folder time. Linux keeps those times in kernel clock steps
  (1 to 4 ms), so writes 1 ms apart tie. Probe: hook `fs.promises.stat` and round `mtimeNs` down to 4 ms.

## The no-real-claude guard covers `claude` only: adapter rows with no explicit `bin`
(`test/*-adapter.test.mjs`, `src/core/engines/**`.) An adapter called with no `bin` spawns `codex`, `copilot`, `cursor-agent`,
`goose`… from the host's PATH. That is exactly the red state of a row proving "the env bin is read at call time"
(`WORCA_CODEX_BIN` set after import): one such red run started the host's real `codex`, which called api.openai.com (401, no key sent);
a mutation sweep of the bin default does it once per mutant.
- Put a stand-in of the same name first on PATH for the row (`#!/bin/sh` + `exit 3`, `chmod 0755`, mkdtemp folder, `PATH = dir +
  delimiter + PATH`, restored in `finally`). Assert the pure part BEFORE any spawn (`codexChat.bin()` / `copilotChat.bin()` equal the
  fake path: the chat descriptors' `bin` is a function), then spawn and check the fake's output. A preflight with a missing path
  gives `ENOENT`. Example: "… set after import is the bin of the spawn, the preflight and the chat" in `test/codex-adapter.test.mjs`
  and `test/copilot-adapter.test.mjs`.
- OpenCode resumes only ids matching `/^ses_[A-Za-z0-9]+$/` (`ses_gone_0123` silently starts fresh, never the resume-failure path).
  The gone-session line is matched by its `sessionGone: true` flag (`engines/session-errors.mjs` `sessionGoneEvent`), not by its
  words: a fake adapter in a design test must send the flag.

## Dependencies
**The repo tracks `npm-shrinkwrap.json`** (also in `package.json` `files`); the team note [[run-worktree-needs-npm-ci]] saying it
tracks no lockfile is stale.
- CI installs with `npm ci`, so a new or bumped **devDependency** without a regenerated lock breaks CI while every local check stays
  green (supply-chain and preflight read only `dependencies`). Regenerate with `npm install --package-lock-only --no-audit --no-fund`
  and check `git diff --stat npm-shrinkwrap.json` lists only the new packages. If the shrinkwrap is outside a decomposed task's file
  list, name it in the task's `.reach.md`.
- Install a run worktree with `npm install --no-audit --no-fund --no-package-lock` (leaves the shrinkwrap untouched); `npm ci` works
  too until `package.json` changes.

## `npm run test:related` in a run
`tools/test.mjs` refuses `--related` with a file list and reads the whole uncommitted diff. A run commits nothing, so after one edit
to `artifacts.mjs`, `json-atomic.mjs` or `model-env.mjs` it picks ~1,700 of 2,870 test files. A plan line "close tests: `npm run
test:related` on the changed files" cannot be followed: name the files and use `node tools/test.mjs <files>`.
- "Plus the importing tests (`git grep -l <module> -- test`)" is the same trap for hubs (420 files for `ui/server.mjs`): leave
  those to the tests a task names.
- **An empty file list starts the FULL suite.** In `node tools/test.mjs $(ls test/foo*.test.mjs)` a glob without a match empties the
  whole list in zsh. Build the list in a node script that exits when it is empty.
- A plan's count by a one-line grep (`foo\(.*\)\.catch\(`) misses calls whose arguments span lines (64 counted, 82 real
  `appendAudit(...).catch(() => {})` tails). Count with a scan that matches the call's parentheses.

## Parallel siblings share one scratch folder
In a decomposed run every implementer gets the SAME `$TMPDIR` (the run's `.scratch`). A sibling that also redirects to
`$TMPDIR/close.log` overwrites yours and its "ℹ fail 0" reads as your result (a sibling's 330 UI tests were taken for a run still
going). Edit scripts and a `mut/` copy collide the same way. Make one private folder first, `P=$(mktemp -d "$TMPDIR/<task>.XXXXXX")`,
and put every log, script and copy in it. End a background log with `exit=$?`: a summary without it is not your finished run.

- Every test that loads `ui/server.mjs` red at once ("argument handler must be a function"): a sibling is half way through an edit. Rerun later.
- **An empty file list runs the FULL suite**: `node tools/test.mjs $(ls test/none-*.test.mjs)`, a glob zsh refuses. Type the names.

## Mutation sweeps
**A killed sweep over the worktree LEAVES THE MUTANT IN PLACE** (a `finally` never runs on SIGKILL, nothing errors).
- Safest: mutate a scratch COPY. `tar -c --exclude=./node_modules --exclude=./.git --exclude=./graphify-out
  --exclude=./.worca-cc-test . | tar -x -C <scratch>/mut`, symlink `node_modules`, run `node tools/test.mjs <files>` with `cwd:
  <copy>`. CDP proofs take `--root`: `node <worktree>/tools/verify-chat-layout-cdp.mjs --root <copy> --report-only` (set
  `CHAT_LAYOUT_SHOTS` to scratch).
- Run each test file clean in the copy first: one red there counts every mutant as killed (`ui-addons-pages` reads
  `.claude/skills/`: keep `.claude` in the tar).
- Run each mutant against ONLY the test file that covers its source; `--test-name-pattern '<regex>'` runs one row. Start the sweep with `run_in_background: true` and `timeout:
  3600000`, log one line per mutant to a file (never pipe through `tail`: it buffers until exit), end with `exit=`, and wait with a
  foreground node poller ([[headless-waiting-on-background]]).
- Keep mutants as `[file, from, to]`. After any kill and before handing off, check every `from` occurs exactly once again, then
  `node --check`.
