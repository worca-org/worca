---
name: shared-helper-plan-traps
description: Planning, reviewing or doing a merge of copies into one helper: which behaviour gets lost, why Close lists miss tests, how a short import name breaks, how to co
updated: 2026-12-22T03:33:03.785Z
author: Denislav Prinov
---

Found 2026-12-22 on the cleanup plan 3 of 4 (12 tasks, two refine cycles). The second cycle still found majors in 10 tasks the
first had already corrected, nearly all of two kinds.

**A "Close:" test list checked only for "does the file exist" is not checked.** Every name resolved, and most tasks still lacked
the DIRECT test of a file they changed (`ui-run-proposal-card` for `run-proposal-card.mjs`, `ask-turn` for `turn.mjs`,
`exec-env-remote-child` for the remote engines, the `*-credentials` files). When the full suite runs only later, an unnamed test is
not run. Check the other way round: for each changed file that is not a hub, `git grep -l "<basename>" -- test`, and
`git grep -lw "<moved export>" -- test` for a move without shims (the importer dies at load).

**A list of "differences that stay" reads as complete, so a missing row is deleted code.** Read each copy to its end and look for:
- a guard that refuses before the shared part starts (host allow list before the token header, chat-scope gate, a pre-write
  refusal). These had no test of their own, so dropping them stays green: add the row in the plan.
- what the copy does with "nothing" (null cost, empty body, status 0, a bad date): a default in the helper changes a line people read.
- who else reads the copy's private state (`terminal/worktrees.mjs` awaits the tail in its queue's Map).
- defaults the callers rely on without passing them (`pushHint`'s hint), and a default the helper newly turns on (`guard: true`
  makes a plain git reader refuse some repositories).
- clean-up made half-way: a `close` returned by `prepare()` does not exist when `prepare()` throws. Register each clean-up as it is made.

**A short import name (`h`, `el`, `svg`) can be hidden inside the function that calls it.** Replacing a closure `make` by the
imported `h` in `chat/branch-tree.mjs` met a `const h = el.offsetHeight` further down the same function: a ReferenceError at the
first call, while `node --check` stays quiet. After a scripted change, run ESLint (`no-undef`, `no-unused-vars`,
`no-use-before-define`, `no-shadow`) over old and new copies and read only the new findings; import under another name where one
hits.

**A scanner of source text that starts to skip strings also needs to know a regex and a template.** Making the workspace-map
bracket loops skip strings lost a route: the quote in `url.replace(/'/g, '')` opened a "string" that hid the closing bracket. A
rule "a string ends at its line's end" ran a template body over several lines into the next call. Both were right before, in the
copies that skipped nothing. `spanToClose` (detectors/lib/code.mjs) handles both; extend it, do not write a new loop.
- Proof that a detector or parser still answers the same: run the old module (a `git archive` or tar copy) and the new one over
  every source file of src, ui, test, tools and node_modules (16,700 files, about 30 s) and print only the differing facts. Drive
  `det.detect({ rel, text }, ctx)` and `det.finish(ctx)` directly, with `ctx = { member, members, files, state: {} }`.

**In a decomposed run a sibling's half-edited hub file reds test files whole.** Fourteen files died at load with `SyntaxError:
Invalid or unexpected token` over a placeholder line in `graph/scheduler.mjs`, gone two minutes later. Read the lines above the
SyntaxError in the log for the file, `node --check` it, then rerun only the red files.
