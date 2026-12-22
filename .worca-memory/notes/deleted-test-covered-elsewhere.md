---
name: deleted-test-covered-elsewhere
description: Deleting or moving tests, nested node --test runs, or writing, splitting or judging plans (duplicated seams, shape-check paths, Satisfies quotes)
updated: 2026-12-22T01:35:56.246Z
author: Denislav Prinov
---

## Deleted or moved tests
A plan often deletes old tests "because the new tests cover them". Ported tests copy the happy paths, and a lifted
component's guards can be pinned in TWO files (its own test and the host page's view test, deleted with the page): wrong
for race and recovery cases (`designs-grid.mjs`: the load-order guard `if (destroyed || my !== seq) return;` and the
error-line clear were pinned only by the deleted `ui-design-view` test; 58 tests stayed green with either mutated).
- Before deleting a test, list each assertion and the guard it pins (grep a host test for `older answer`, `Try again`,
  `destroy`), name the surviving test covering each, mutate that guard in the new module and run only the survivors: it
  must go red, else move the case into the new module's tests. Read a ported test's body against its name.
- Race guards need a fetch fake that HOLDS one answer (older load asked, newer answers, older released: `hold()` in
  `test/ui-design-grid.test.mjs`). An "answer clears the error" row must send that good answer before the 300 ms
  loading-line timer (which clears the error line on its own).
- When reviewing, run every surviving mutant on a `git archive <checkpoint>` copy too: red there, green now = a pin was
  lost (this change's defect); green in both = the gap predates it. Before calling it lost (20 of 20 candidates fell
  away, 2026-12-22): include the module's own unit test (a capped `git grep` list drops it) and prove a person can reach
  the line. Old per-test boots also went red on null guards that run after the window closed: not a pin.
- **A split move leaves the old wrapper's hand-off unpinned:** the general half moves to a neutral module, the old
  function keeps calling it (`shapeToolFit` -> `runChangesFit`), but the moved cases call the NEW function, so deleting
  the hand-off line stays green. Fix: per wrapper, one row calling the OLD function with the moved input; mutate the
  hand-off. Equivalent: a hand-off whose function ends in the same fallback (`applyChanges` -> `applyRunChanges` for
  `round`).
- **A whole test file can hold the only pin of a KEPT neighbour** (`ask-catalog-shape.test.mjs` was the only pin of
  `takesPlan` in `src/core/ask/catalog.mjs`; deleting `ask-panel-card.test.mjs` whole would cut 29 of 105 cases that only
  pin KEPT cards). Before deleting a file, grep each case's assertions for the kept-neighbour names in the plan's
  "untouched" list (`takesPlan`, `replaces`, `plan`, `named`, `warning`), mutate each in the remaining files, list the
  file's `test(` titles first and trim by top-level `test(` statement.
- **A slice's G5 list names line numbers; the case beside a named one can be the only pin** (the only STALE->409 pin of
  `ui/routes/runs/control.mjs`): grep every case's route or error code (`git grep -n "STALE" -- test`) across the files
  that stay. A sweep red from a FIRED TICKET never shows a 400 (the sentence sits in `failReason`): print
  `getTicket(id).failReason` before ruling a case deleted or a defect.
- **A rule fixed in one half of a split helper is not fixed in the other** (`runLanding` refused a `branchDeleted` round;
  `landingFor`'s feature arm calls the same `round()` with the RAW `pipelines.branch` and still offered one). When a rule
  guards a shared leaf (`round`, `roundHead`, `liveFeature`), grep every caller of the leaf.
- **Registers after a deleted test file.** `test/ui-boot-speedup.json` is NOT one: a frozen CI snapshot (its test pins
  `files.length === 196` and a sha256); leave it and record a deviation. Edit `flaky-register.json`,
  `suite-guard-offenders.json`, `timings.json` line by line and `JSON.parse` each.
  `test/shared-app-boot-conversions.test.mjs` pins a sha256 record: a deleted file joins its `RETIRED` set (reason in the
  comment above it), a converted file that loses tests needs its `BASELINE` count lowered; red only once that file is in
  a scoped run, so after deleting any `test/*.test.mjs` run that file too.
- **A test spawning `node --test`** (e.g. to prove a moved module imports) gets empty stdout with exit 0: the child
  inherits `NODE_TEST_CONTEXT`. Delete the key from the child's env (`''` is not enough; `test/cli-proxy.test.mjs:192`)
  and assert the exit status too.
- **Removing a whole surface trims rows in SURVIVING files too:** kept guards whose only pins were rows cut from files
  that stay. Run each kept-line mutant on the checkpoint's MODIFIED test files too (`git diff --stat <ckpt> -- test/`).
  A removed HOST's tests also pinned shared run-page lines it only routed through: mutate every page line a host test
  clicked.

## Parallel plans duplicate seams (sweep, split)
Plans written side by side without seeing each other each design their own copy of the missing shared pieces (seen on
the Rust + React migration, 3 wave-2 plans: an env variable, a Rust↔Node call channel in three designs, a frame relay,
clashing port traits, an HTTP client factory) and ask "the integration step" to merge them.
- Fix that worked: a new last task in the wave-1 Foundation plan ("Seams every wave-2 plan shares") adopting the most
  complete design; the wave-2 plans point to it, their copies deleted. The split's `Builds on` order forbids depending
  on a later sibling, so a shared item cannot stay in any one sibling.
- In the sweep, grep every plan's Deviations for "needs from Foundation" / "the integration step should" first. When
  splitting such a task, give the foundation brief the cross-process channel, the served-group list and the shared
  ports home up front.

## The plan shape check
*Gone on the Shaper Rebuild line (`095496445`): `src/shared/shape/shape.mjs` and `src/core/shape/grounding.mjs` do not
exist there (`git ls-files src | grep shape/`); the syntax rules apply only where they do.* `checkShape`/`checkPaths`
failed a fully reviewed plan on path syntax alone:
- **A line range is invisible.** `REPO_PATH_RE` matches `` `path` `` or `` `path:N` `` only, so a Decisions row citing only
  a range fails `grounded`. Every Decisions row needs one `` `path` ``/`` `path:N` `` (or "(new)" on the same line). **A
  glob is a missing file** (`` `ui/routes/*` ``); a directory (`` `ui/routes/` ``) is found.
- **At most 200 distinct `path:line` keys are grounded** (`GROUNDING_MAX_PATHS`); later keys count as "not in the repo":
  cite `` `path` `` once, then bare `` `:N` `` spans. `path:N` is found only when the file has at least N lines (files over
  2 MB, e.g. `ui/public/app.js`, skip it).
- "(new)" applies to EVERY path on its line and only the exact token `(new)` counts; every line naming a new file needs
  it, a Green run line and a mutation-table row included.
- Section titles drop the perspective (`## 1. Problem and goal (Product)` fails `sections`). A `|` inside a code span in
  a table row splits the cell. `placeholders` reads code spans line by line: keep any `<...>` in a span that opens and
  closes on one line.
- Run it before handing a plan on: `checkShape(md, { perspectives, size: 'large', grounding: await checkPaths(md, repo)
  }).items.filter((i) => !i.pass)` (items are `{ id, label, pass, detail }`, no `ok`).
- **A slice task's `Satisfies:` quote can be cut off** (a slice run quotes each requirement's FIRST line only, so an
  intro plus bullets stops at the colon, in `task.md` too). Do not raise it as a `requirement` concern or guess the list:
  the full text is in the outline run's `<store>/pipelines/<date>-<outline-slug>-<id>/<outline-slug>-requirements.md`
  (find it with `grep -rl "R-qa-6" <store>/pipelines/*/ | grep -v <this run id>`).
