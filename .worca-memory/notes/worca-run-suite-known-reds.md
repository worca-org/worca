---
name: worca-run-suite-known-reds
description: Before blaming a red test in a worca run, installing a worktree, picking tests, running a mutation sweep, changing dependencies or fixing a slow regex
updated: 2026-12-26T22:58:53.433Z
author: Denislav Prinov
---

**A checkout with `test/cap.json` has the small suite and a new runner:** no known reds (1,156 tests, 257 s, green inside a run on
2026-12-27, so a red there is real), flags only `--concurrency` and `--test-name-pattern`, last line `PASSED:` or `FAILED: N files in S s`.
The next two sections are about the old suite.

## Known reds
`tools/test.mjs` (`suiteTmpOutsideWorca`) moves temp files to `/tmp/worca-cc-test-tmp-<pid>-*`; macOS `/tmp` is `/private/tmp`. Red before any change:
- Path vs realpath, not always (green scoped on 2026-12-22 and 12-26, on `dev` too: run a `dev` copy first): `api-workflow-test-project-try:268`, `api-workflow-test-round2:55` and `:122`, `workflow-test-project-copy:187`, `workflow-test-project-key:71`.
- Many `SETTINGS_REAL_HOME`: the runner's temp home lies below `~/.worca-cc` (a run's `TMPDIR` does). Move it to `/tmp` in the runner; never loosen the guard.
- Full suite only, green alone: `egress-policy:204` and `:254`; `skills-gate-wiring:98` (reads `run.json` while the run writes it; the listener now waits for `manifest.bytes`, so a red there is real); now and then `tools-test-runner:293`.
- Clock: `worca-levels-facts:244` from 23:49 to 00:00 UTC; `ui-schedules-page:630` from ~22:20 local to midnight (its ticket is due now + 100 min). A schedule mutant sweep must ignore that row by name, or every mutant reads as killed.
- Exit 1 with `ℹ fail 0` and "test spawn(s) reached the real-claude guard": a chat turn's async job outlived a file's `after()` (`ask-api-run-question`, full suite only). Map a spawn to its file by the temp-home prefix in its cwd (`git grep -l "<prefix>" -- test`).
- **Green with rows missing:** under load a scoped run can print fewer tests than the file has, with `ℹ fail 0`, exit 0 and "held the process open after its tests: SimpleWriteWrap" (`forceExit` cut it: 79 of 123). Compare `ℹ tests` with the expected count; rerun alone.
- **Rows that never run, alone too:** a top-level `await` BELOW the first `test(` (`ui-session-inspector`: 3 of 10). Put such imports above it; to see rows run `node --test <file>` under a temp HOME and WORCA_HOME.
- **Green on a Mac, red in CI:** a row ordering two writes by file or folder time (Linux clock steps of 1-4 ms tie). Probe: hook `fs.promises.stat`, round `mtimeNs` down to 4 ms.
- A full run is ~30k tests, 1200-1500 s. Attribute reds by NAME against a `git clone` at the checkpoint (a `git archive` copy has no `.git` and reds more); any other red: run the file alone, then on the checkpoint copy ([[test-suite-known-failures]]).

## `npm run test:related` and file lists in a run
`tools/test.mjs` refuses `--related` with a file list and reads the whole uncommitted diff; a run commits nothing, so one edit to `artifacts.mjs`, `json-atomic.mjs` or `model-env.mjs` picks ~1,700 of 2,870 test files. Name the files and use `node tools/test.mjs <files>`; "plus the importing tests" is the same trap for hubs (420 files for `ui/server.mjs`).
- **Where the runner knows `--minutes` (2026-12-26), `--related` takes the closest files first and stops at an estimated 3 minutes:** green there is not "every related test passed". Read its `left to CI:` line and name a covering file listed there yourself.
- **An empty file list started the FULL suite** (an unmatched glob in zsh empties it) until the runner learned `--full` (2026-12-26): where `tools/test.mjs` has that flag, a call that names nothing ends with exit 2, and inside a run a tier, a shard or `npm test` also needs `--reason "<which>"`. A pipe into `grep ℹ` hides that refusal: read the exit status.
- **`git grep -E` on macOS never matches `\b`:** `git grep -nE "npm test\b"` prints nothing over 7 real hits, so a "who else calls this" search reads as clean. Use `-w`, `-P` or plain text.
- Count calls with a scan that matches the parentheses, not a one-line grep (64 counted vs 82 real).

## Parallel siblings share one scratch folder
Decomposed implementers get the SAME `$TMPDIR` (the run's `.scratch`): a sibling's `$TMPDIR/close.log` overwrites yours and its "ℹ fail 0" reads as your result; scripts and a `mut/` copy collide alike. First make a private folder, `P=$(mktemp -d "$TMPDIR/<task>.XXXXXX")`, and keep every log, script and copy in it. End a background log with `exit=$?`: a summary without it is not a finished run.

## Mutation sweeps
**A killed sweep over the worktree LEAVES THE MUTANT IN PLACE** (`finally` never runs on SIGKILL).
- `tools/test-proof.mjs run` (2026-12-26) does the copy, the clean run and the put-back; by hand:
- Mutate a scratch COPY: `tar -c --exclude=./node_modules --exclude=./.git --exclude=./graphify-out --exclude=./.worca-cc-test . | tar -x -C <scratch>/mut`, symlink `node_modules` (keep `.claude`: `ui-addons-pages` reads `.claude/skills/`), run `node tools/test.mjs <files>` with `cwd: <copy>`. CDP proofs take `--root`: `node <worktree>/tools/verify-chat-layout-cdp.mjs --root <copy> --report-only` (`CHAT_LAYOUT_SHOTS` to scratch).
- Run each test file clean in the copy first (one red counts every mutant as killed), and each mutant against ONLY its covering file (`--test-name-pattern '<regex>'` runs one row).
- Start with `run_in_background: true`, `timeout: 3600000`; log one line per mutant to a file (never pipe through `tail`), end with `exit=`; wait with a foreground node poller ([[headless-waiting-on-background]]).
- Keep mutants as `[file, from, to]`; after any kill check each `from` occurs exactly once again, then `node --check`.
- `tools/test.mjs` runs its suite in a SECOND process group: ending only the first leaves test processes. Read its children's groups from `ps` first.

## Dependencies
**The repo tracks `npm-shrinkwrap.json`** (also in `package.json` `files`); the note [[run-worktree-needs-npm-ci]] saying it tracks no lockfile is stale.
- CI uses `npm ci`: a new or bumped **devDependency** without a regenerated lock breaks CI while local checks stay green (supply-chain and preflight read only `dependencies`). Regenerate with `npm install --package-lock-only --no-audit --no-fund`; `git diff --stat npm-shrinkwrap.json` must list only the new packages. A decomposed task whose file list lacks the shrinkwrap names it in `.reach.md`.
- **Install a run worktree with `npm ci`** (works until a dependency in `package.json` changes), then `chmod +x node_modules/node-pty/prebuilds/darwin-*/spawn-helper`. `npm install --no-package-lock` ignores the lock: 77 packages had drifted on 2026-12-26, and `@asamuzakjp/dom-selector` 10.0.10 (lock: 10.0.5) spins `test/design-bridge-run.test.mjs` at 99 % CPU for good, past the 300 s cap, on the checkpoint too. One silent file: compare the versions with the lock first.

## Replacing a backtracking regex (fuzzing old against new)
- **A hand-written generator can loop:** `seed = (seed * 1103515245 + 12345) & 0x7fffffff` passes 2^53 in JS and repeats after ~17,600 draws ("300,000 inputs" was ~2,500). Use `Math.imul` (mulberry32) and print per site the DISTINCT inputs and outputs; one distinct output means the call is wrong (un-awaited promise, wrong field).
- Pumps: `.` skips U+2028, U+2029 and a lone `\r`, so `\s+(.*)$` on `- <blanks>a\u2028b` is quadratic and `[ \t]+(.+?)[ \t]*$` cubic (2,000 blanks: 1.8 s); plain blanks show 0 ms. Most parsers `.trim()` first: put the blanks in the middle or end the pump on a letter.
- `(?:\r\n?|\n)` inside a repeated group is EXPONENTIAL (`\r\n` matches as one step or two; `Bearer` + 28 CRLF lines froze the redactor): write `(?:\r\n|\r(?!\n)|\n)` and give every line-end row a CRLF twin.
- The row goes in `test/linear-text.test.mjs` (CPU time, 1 s); run a new pump on the checkpoint's code first (1 in 4 first tries was green there and pinned nothing).
- Same-match rewrites: trailing run `(?<![x])[x]+$` (`\s+$` is `trimEnd()`; two `replace` calls when the classes of `^[x]+|[x]+$` differ); blanks before a capture `\s+(?!\s)(.*)$`; `(.+?)[ \t]*$` -> `(.*[^ \t\r\n\u2028\u2029]|.)[ \t]*$`; lazy `open[\s\S]*?close` over text that never closes: cut at `lastIndexOf(close)` first; drop the group of `(?:__part)+` when the part admits `_`.
