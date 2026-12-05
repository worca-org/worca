---
name: server-mjs-line-cap
description: Read before adding lines to ui/server.mjs (a hard line cap reds two unrelated tests only in the full suite) or a probe orchestrator to its start handler
paths: ui/server.mjs
updated: 2026-12-05T19:54:56.537Z
author: Denislav Prinov
---

`ui/server.mjs` may not grow past the cap in `tools/split-by-feature/size-caps.json` (10922 lines at checkpoint
8263a56f9, 2026-11-26; the file sat 14 lines under it). A plan's server edits that stay green in every scoped test
then fail only in the full suite:
- `test/split-by-feature-plan.test.mjs` "the real tree is fully covered…" ("over its ceiling"), the ONE cap row left.
  `test/shape-server-slices.test.mjs` (its "C3" row) went with the old Shaper (Shaper Rebuild M5): at `ce0b75990`
  nothing else reads `size-caps.json`. In this split checkout the other cap-looking row, "the real plan: … every
  file within the cap", is SKIPPED ("this checkout is already split"): a green scoped run with 11 skips there is
  still a checked cap only through the "fully covered" row.

At `ce0b75990` (chat flow run, 2026-12-05) the cap is 10948 and the file 10716.

At `b7b5be31d` (2026-11-30) the cap is 10936 and the file is exactly 10936 lines: zero headroom. At `b811a8f65`
(2026-12-03, dev after #1818) the file is 10917 lines, so it has 19 lines of headroom. A plan that "records a raise"
there is wrong: a raise whose `to` equals the cap fails `from < to` (`test/split-by-feature-plan.test.mjs:274`).
At `dbabe2dc8` (Shaper Rebuild M1 landed, 2026-12-03) it is 10928: 8 lines of headroom, and plan 01's 01-3 still says
"record the raise" (the M2 refine dropped it).

Only the `ui/server.mjs` entry is enforced. Every other `size-caps.json` entry is stale, and no test reads it.
`nextCaps` only lowers caps, and `--write-caps` never runs in tests. At `b7b5be31d`, many files sat over their entries,
for example `ui/public/ask-panel.mjs` 9299 against 7622 and `src/core/engines/mock.mjs` 1851 against 1468. A plan need
not budget lines for those files. A raise of the server cap must be the last `ui/server.mjs` entry in
`size-caps-raises.json`, with `why` and `commit`.

At `47966ef2e` (M2 landed, 2026-12-03) the file is 10935 against 10936: one line of headroom.

**A raise's `commit` must be hex** (`/^[0-9a-f]{9,40}$/`, `test/split-by-feature-plan.test.mjs:279`), and the last
raise's `to` must EQUAL the new cap. A raise written in an uncommitted run cannot name its own commit: use the
checkpoint sha it was measured on. "(this run)" or no `commit` fails. Plans' raise lines give only a reason, so
the M3 refine (2026-12-03) had to add this.

How to apply: before adding server code, compare `wc -l ui/server.mjs` with the cap. Write new logic in a module
under `ui/routes/` or `src/core/`, or keep the server diff line-neutral (shorter comments, no new braces, append to an
existing long line such as the one-line `export { … }`). Never raise the cap to fit a feature, unless a binding
plan records the raise (Shaper Rebuild README §10). Then put `test/split-by-feature-plan.test.mjs` in the slice's
scoped command: the plans' commands often leave it out.

A related trap: a probe orchestrator built "on every start" (`createOrchestratorFor` in `startRunHandler`'s schedule
branch) must pass every option the constructor validates. A scheduled Memory defragment without `memoryScope` throws
inside the handler and answers 500 (`test/api-run-tags`, `test/api-memory-defrag-model`).

The 7 other full-suite reds a run on this Mac shows at 8263a56f9 are not regressions: [[worca-run-suite-known-reds]].
