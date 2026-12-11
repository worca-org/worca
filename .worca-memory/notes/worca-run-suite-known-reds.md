---
name: worca-run-suite-known-reds
description: Before attributing a red npm test inside a worca run on this Mac (known reds), or before adding lines to ui/server.mjs (a hard cap reds only the full suite)
updated: 2026-12-11T15:03:20.395Z
author: Denislav Prinov
---

**Known reds.** Inside a worca run TMPDIR is the run's scratch folder under `~/.worca-cc/runs/<id>/`, so
`tools/test.mjs` (`suiteTmpOutsideWorca`) moves the suite's temp files to `/tmp/worca-cc-test-tmp-<pid>-*`; on macOS
`/tmp` is a symlink to `/private/tmp`. Before any change, at checkpoints 8263a56f9, 124232963 (2026-11-26) and
3f129600b (2026-11-27), these 7 rows are red, scoped (`node tools/test.mjs <file>`) and in the full suite alike:
- path vs realpath (`'/private/tmp/...' !== '/tmp/...'`, or an `existsSync` of the unresolved spelling is false):
  `api-workflow-test-project-try.test.mjs:268` run-root mode legacy; `api-workflow-test-round2.test.mjs:55` rowToState
  and `:122` the other places that turn a row into a folder; `workflow-test-project-copy.test.mjs:187` an enclosing
  repository is never written; `workflow-test-project-key.test.mjs:71` a git run in the copy.
- `shape-classic-walk-golden.test.mjs:186` classic flow flag off and `:197` flag on no marker (409
  `HEAD_MISSING_WORK`; the asked keys are off by one, `1-8` against `1-7`).

Also red there:
- full suite only, green alone (seen at 124232963): `egress-policy.test.mjs:204` "child env: proxy variables only
  while enforcing" (`'on' !== 'off'`) and `:254` "notice: an invalid mode and a replaced proxy" (the notice says
  "forwarded to the corporate proxy", no "replaced");
- now and then: `tools-test-runner` :293 "suiteTmpOutsideWorca" (alone in a run worktree; once in a checkpoint full
  run). It touches no product file.

Shaper Rebuild branch (after M5, 2026-12-05): the two `shape-classic-walk-golden` rows are gone with the old Shaper;
the 5 realpath rows are still red on `dev` (b811a8f65). New full-suite-only red, on dev too:
`skills-gate-wiring.test.mjs:98` "detached + ZERO required skills ..." (`Cannot read properties of undefined (reading
'total')`: its `state` listener reads `run.json` while the run is still writing it). Green alone; 4 copies at once
fail 2-3 of 4 on the branch AND on a dev clone.

Clock red (chat flow p7t1, 2026-12-05): `worca-levels-facts.test.mjs:244` "runsOnDays and activeDays come from the real
runs..." (`5 !== 4` at `:248`). Its rows are `ago(d, i * MIN)`: up to 11 minutes AFTER now, and the facts bucket days in
UTC, so it is red alone or in the suite from 23:49 to 00:00 UTC (01:49-02:00 EET), whatever the diff. Proven on one
tree: red at 23:57 UTC, green at 00:00:20 UTC. A suite started near 01:30 EET reaches the file inside that window.

Exit 1 with `ℹ fail 0` (widget hairline run, 7ac981239 + a CSS/proof/docs diff, 2026-12-11): the suite's tail says
"3 test spawn(s) reached the real-claude guard", all with cwd `…/worca-cc-runq-*/.worca-cc/tmp/ask`, which is
`test/ask-api-run-question.test.mjs`'s home. The cause is a chat turn's async job outliving the file's `after()` (team
note [[ask-ui-hidden-pins]], harness traps). It happens in the full suite only: the file alone gave 13/13 and no spawn,
twice. The diff loaded nothing that file imports. It was not re-run at the checkpoint. Map a guard spawn to its file by
the temp-home prefix in its cwd (`git grep -l "<prefix>" -- test`).

A full run is 28,961-28,964 tests, ~1300 s (30,536 tests, ~1220 s on the Shaper Rebuild branch; 31,188 tests, ~1470 s
on the chat flow branch). Attribute by NAMES against a `git clone` at the checkpoint: a `git archive` copy has no
`.git` and reds more (the 7 above do reproduce on one, with the worktree's `node_modules` linked). For any other red,
run the same file alone, then on the checkpoint copy ([[test-suite-known-failures]]). Do not "fix" these in an
unrelated change.

**`ui/server.mjs` line cap.** The file may not grow past its cap in `tools/split-by-feature/size-caps.json`. Server
edits that stay green in every scoped test then fail only in the full suite: `test/split-by-feature-plan.test.mjs`
"the real tree is fully covered..." ("over its ceiling"), the ONE cap row left (`test/shape-server-slices.test.mjs`
"C3" went with the old Shaper in M5; in this split checkout the other cap-looking row, "the real plan: ... every file
within the cap", is SKIPPED, so a green scoped run with 11 skips checks the cap only through "fully covered").
- Headroom: cap 10922 at 8263a56f9 (2026-11-26, file 14 under); 10936 at b7b5be31d (file exactly 10936, zero);
  b811a8f65 (dev after #1818, 2026-12-03) file 10917, 19 under; 10928 at dbabe2dc8 (Shaper Rebuild M1, 8 under); file
  10935 at 47966ef2e (M2, 1 under); cap 10948, file 10716 at ce0b75990 (chat flow, 2026-12-05). A plan that "records
  a raise" while there is headroom is wrong: a raise whose `to` equals the cap fails `from < to`
  (`test/split-by-feature-plan.test.mjs:274`).
- Only the `ui/server.mjs` entry is enforced. Every other `size-caps.json` entry is stale and no test reads it
  (`nextCaps` only lowers caps; `--write-caps` never runs in tests; at b7b5be31d `ui/public/ask-panel.mjs` sat at
  9299 against 7622 and `src/core/engines/mock.mjs` at 1851 against 1468), so a plan need not budget lines for them.
  A raise of the server cap must be the last `ui/server.mjs` entry in `size-caps-raises.json`, with `why` and `commit`.
- **A raise's `commit` must be hex** (`/^[0-9a-f]{9,40}$/`, `test/split-by-feature-plan.test.mjs:279`) and the last
  raise's `to` must EQUAL the new cap. A raise written in an uncommitted run cannot name its own commit: use the
  checkpoint sha it was measured on ("(this run)" or no `commit` fails). Plans' raise lines give only a reason.
- How to apply: compare `wc -l ui/server.mjs` with the cap before adding server code. Write new logic in a module
  under `ui/routes/` or `src/core/`, or keep the server diff line-neutral (shorter comments, no new braces, append to
  an existing long line such as the one-line `export { ... }`). Never raise the cap to fit a feature unless a binding
  plan records the raise (Shaper Rebuild README section 10). Put `test/split-by-feature-plan.test.mjs` in the
  slice's scoped command: plans' commands often leave it out.
- A probe orchestrator built "on every start" (`createOrchestratorFor` in `startRunHandler`'s schedule branch) must
  pass every option the constructor validates: a scheduled Memory defragment without `memoryScope` throws inside the
  handler and answers 500 (`test/api-run-tags`, `test/api-memory-defrag-model`).
