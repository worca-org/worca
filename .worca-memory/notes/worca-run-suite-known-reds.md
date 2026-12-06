---
name: worca-run-suite-known-reds
description: Read before attributing a red npm test inside a worca run on this Mac: 7-10 rows are red at the checkpoint too (tmp realpath, Shaper golden, egress, skills-gate
updated: 2026-12-06T00:03:37.913Z
author: Denislav Prinov
---

Inside a worca run TMPDIR is the run's scratch folder under `~/.worca-cc/runs/<id>/`, so `tools/test.mjs`
(`suiteTmpOutsideWorca`) moves the suite's temp files to `/tmp/worca-cc-test-tmp-<pid>-*`; on macOS `/tmp` is a
symlink to `/private/tmp`. Before any change, at checkpoints 8263a56f9, 124232963 (2026-11-26) and 3f129600b
(2026-11-27), these 7 rows are red, scoped (`node tools/test.mjs <file>`) and in the full suite alike:

- path vs realpath (`'/private/tmp/…' !== '/tmp/…'`, or an `existsSync` of the unresolved spelling is false):
  `api-workflow-test-project-try.test.mjs:268` run-root mode legacy; `api-workflow-test-round2.test.mjs:55`
  rowToState and `:122` the other places that turn a row into a folder; `workflow-test-project-copy.test.mjs:187` an
  enclosing repository is never written; `workflow-test-project-key.test.mjs:71` a git run in the copy.
- `shape-classic-walk-golden.test.mjs:186` classic flow flag off and `:197` flag on no marker (409
  `HEAD_MISSING_WORK`; the asked keys are off by one, `1-8` against `1-7`).

Also red there:
- full suite only, green alone (seen at 124232963): `egress-policy.test.mjs:204` "child env: proxy variables only
  while enforcing" (`'on' !== 'off'`) and `:254` "notice: an invalid mode and a replaced proxy" (the notice says
  "forwarded to the corporate proxy", no "replaced");
- now and then: `tools-test-runner` :293 "suiteTmpOutsideWorca" (alone in a run worktree; once in a checkpoint full
  run, not again). It touches no product file.

Shaper Rebuild branch (after M5, 2026-12-05): the two `shape-classic-walk-golden` rows are gone with the old Shaper;
the 5 realpath rows are still red on `dev` (b811a8f65). New full-suite-only red, on dev too:
`skills-gate-wiring.test.mjs:98` "detached + ZERO required skills …" (`Cannot read properties of undefined (reading
'total')`: its `state` listener reads `run.json` while the run is still writing it). Green alone; 4 copies at once
fail 2-3 of 4 on the branch AND on a dev clone. `node tools/test.mjs` there: 30,536 tests, ~1220 s.

Clock red (chat flow p7t1, 2026-12-05): `worca-levels-facts.test.mjs:244` "runsOnDays and activeDays come from the real
runs…" (`5 !== 4` at `:248`). Its rows are `ago(d, i * MIN)`: up to 11 minutes AFTER now, and the facts bucket days in
UTC. So it is red alone or in the suite from 23:49 to 00:00 UTC (01:49-02:00 EET), whatever the diff. Proven on one
tree: red at 23:57 UTC, green at 00:00:20 UTC. A suite started near 01:30 EET reaches the file inside that window.

A full run is 28,961-28,964 tests, ~1300 s (31,188 tests, ~1470 s on the chat flow branch). Attribute by NAMES against a `git clone` at the checkpoint: a `git archive`
copy has no `.git` and reds more (the 7 above do reproduce on one, with the worktree's `node_modules` linked). For any
other red, run the same file alone, then on the checkpoint copy ([[test-suite-known-failures]]). Do not "fix" these in
an unrelated change.
