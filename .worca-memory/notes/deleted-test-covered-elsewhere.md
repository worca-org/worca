---
name: deleted-test-covered-elsewhere
description: Read when a plan deletes or moves a test (a host page's view test too) because the new module's tests cover it: its guards can lose their only pin
updated: 2026-12-06T02:52:15.257Z
author: Denislav Prinov
---

When code moves into a new module, a plan often deletes the old tests "because the new tests cover them". The ported
tests copy the happy paths. A lifted component's guards can be pinned in TWO files: its own test, which gets ported,
and the host page's view test, which gets deleted with the page. Such plan lines are usually not checked, and they are
wrong for the race and recovery cases.

Seen 2026-11-26 (designs on the design start page, review M1, a fix cycle): the Library grid became
`ui/public/design/designs-grid.mjs`. The deleted `test/ui-design-view.test.mjs` "the library: … an older answer
paints nothing" was, through its tail (`an older failure does not paint over the newer list`, `Try again loads the
list again`), the only pin of two guards: the load-order guard `if (destroyed || my !== seq) return;` and the
error-line clear on a good answer. With either guard mutated, all 58 grid, studio and route tests stayed green.

Ported test names lie: the ported `a failure: … a later answer clears it` never sent a later good answer (it
re-opened with the list still failing). Its name was already wrong at the base, where another test happened to cover
the case.

How to apply:
- Before deleting a test, list each of its assertions and the guard or branch it pins (grep a host test for
  `older answer`, `Try again`, `destroy`). Name the test that covers each one after the change, mutate that guard in
  the new module and run only the surviving tests: it must go red. If not, move the case into the new module's tests.
- Race guards (`my !== seq`, a `destroyed` check after an await) need a fetch fake that HOLDS one answer: the older
  load is asked, a newer one answers, then the older one is released. `hold()` in `test/ui-design-grid.test.mjs` is
  the pattern: the held GET answers what was set when it was asked.
- An "answer clears the error" row must send that good answer, and before the 300 ms loading-line timer fires: that
  timer clears the error line on its own.
- Read a ported test's body against its name.
- When reviewing, run every surviving mutant on the checkpoint code too (a `git archive <checkpoint>` copy). Red
  there but green now: a pin was lost, and that is this change's defect. Green in both: the gap predates the change.

**A split move leaves the old wrapper's hand-off unpinned (plan 08 slice 08-3, 2026-12-03).** Plan 08 moves functions
out of the Shaper's folders. A split move cuts the general half of a function into a neutral module, and the old
function keeps calling it (`shapeToolFit` → `runChangesFit`, `changesCard` → `runChangesCard`). The plan's Δ list
rewrites the moved cases to call the NEW function directly. After that, nothing calls the OLD entry point with the
input that is handed over. Deleting the hand-off line (`if (kind === 'changes' && !work.feature …) return
runChangesFit(…)`) or the early return in `changesCard` stayed green on all 23 files of the slice's command. Without
the hand-off, the old code fell through to a path that had lost its plain-run branch: a still-going run read "no
single branch", and a merged run's follow-up card had no `run` body.

What fixes it: for each wrapper, add one row that calls the OLD function with the moved input and asserts the
neutral verdict. Then mutate the hand-off line and see the row go red.

Equivalent, do not chase: a hand-off whose function also ends in the same fallback. In 08-3, `applyChanges`
returning `applyRunChanges` for `kind === 'round'` is caught anyway by its trailing `return applyRunChanges(…)`.

**A whole Shaper test file can hold the only pin of a KEPT neighbour (plan 08 slice 08-4, 2026-12-04).** Plan 08's
rule allows deleting a whole file only when every case in it drives removed code. `test/ask-catalog-shape.test.mjs` was
deleted whole because its name says "shape", but its case "takesPlan rides only…" was the only pin of
`src/core/ask/catalog.mjs` `...(workflowTakesPlan(tpl) ? { takesPlan: true } : {})`, a kept 03-3 neighbour. Mutating
that line to `{}` was red at the checkpoint and green on all 168 tests of the slice's catalog and prompt files.
Before a later 08-x slice deletes a file, grep each case's assertions for the kept-neighbour names in the plan's
"untouched" list (`takesPlan`, `replaces`, `plan`, `named`, `warning`), and mutate each one in the remaining files.
Same shape in M5 slice 05-7 (2026-12-04): the task said "delete `test/ask-panel-card.test.mjs`" (the old proposal
form's file), but 29 of its 105 cases are the panel's only pins of the KEPT workflow, schedule, typed, Ask draft/graph
and project cards. List a file's `test(` titles before deleting it; trim by top-level `test(` statement instead (an
acorn pass over `ast.body`, then drop top-level declarations left unreferenced, repeat until stable).

**A rule fixed in one half of a split helper is not fixed in the other (M4 review cycle 2, 2026-12-04).** Δ10 made
`runLanding` (`src/shared/run-landing.mjs`) refuse a round on a branch dropped as unchanged (`branchDeleted`). The
feature arm of `landingFor` (`src/shared/shape/landing.mjs`) calls the same `round()` with a slice's RAW
`pipelines.branch`, and still offered a round on the dropped name. When a rule guards a shared leaf (`round`,
`roundHead`, `liveFeature`), grep every caller of the leaf, not only the function the plan names.

**A slice's G5 list names line numbers, and the case beside a named one can be the only pin (08-5, 2026-12-04).** 08-5
moved `api-shape-first:150` and `:173` (`POST /api/runs/:id/answer`). The next case in that file, "an answer that
throws STALE gets 409 … any other error is still 500", was the only pin of the kept STALE→409 mapping in
`ui/routes/runs/control.mjs`, and the slice did not name it. Before deleting a whole file, grep every case's route or
error code (`git grep -n "STALE" -- test`) across the files that stay, not only the cases the list names.
A sweep red from a FIRED TICKET never shows a 400: the gate's sentence sits in the ticket's `failReason`, and the
test only reads `'failed' !== 'fired'`. Print `getTicket(id).failReason` before you rule a case deleted or a defect.

**Registers after a deleted test file: `test/ui-boot-speedup.json` is NOT one (chat flow p1t2, 2026-12-05).** Plans list
it beside `flaky-register.json`, `suite-guard-offenders.json` and `timings.json` ("their entries go too"). It is slice
11's frozen CI snapshot: `test/ui-boot-speedup.test.mjs` (~:451) pins `files.length === 196` and a sha256 of the whole
list, so dropping a deleted file's lines turns it red. Leave it and record a deviation. Edit the other three line by
line (none of the entries is the array's last) and `JSON.parse` each afterwards.

**Deleting a test file reddens `test/shared-app-boot-conversions.test.mjs` (chat flow p4t2, 2026-12-05).** Its
committed record of converted files is sha256-pinned, so a deleted file must join its `RETIRED` set (with the reason in
the comment above it), and a converted file that loses tests needs its `BASELINE` count lowered (with a line in the
comment above `BASELINE`). An earlier phase that deleted seven `ui-chat-panel*` files and a `ui-limit-reset` sibling
left both for the next task: the row is red only once that file is in a scoped run, so a task whose list does not hold
it never sees it. After deleting any `test/*.test.mjs`, run that file too.

**Removing a whole surface trims rows in SURVIVING files too (chat run panel removal, review cycle 2, 2026-12-06).**
Re-pinning only the deleted files' cases missed two kept guards whose only pins were rows cut from files that stay:
app.js `chatRunControls.resume`'s `pokeAskRuns(null, 'resume')` (`ui-chat-run-controls` "follows a resume at once (no
frame)") and `chatRoute`'s old-address tail (two `ui-chat-page-app` rows). Run each kept-line mutant on the checkpoint's
MODIFIED test files as well (`git diff --stat <ckpt> -- test/` lists them). A null-runId poke still has live readers:
`run-line-row` `ownRun(null)` is true (it repaints) and `run-card-facts` calls `changed()`.
Cycle 3 (2026-12-06): a removed HOST's tests also pinned shared run-page lines it only routed through. The header
Actions pill's `onClick` (`hdGoDetails('actions')` / `rdGoDetails('actions')` in `paintActionsHeaders`) and the saved
arm's `replaceState` in `focusLogFilter` were red only in `ui-chat-panel-hops`. Mutate every page line a host test
clicked, on the page's own files.
