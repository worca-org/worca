---
name: shared-helper-plan-traps
description: Planning, reviewing or doing a merge of copies into one helper: which behaviour gets lost, why Close lists miss tests, how a short import name or a const helper
updated: 2026-12-22T14:35:45.964Z
author: Denislav Prinov
---

Found 2026-12-22 on the cleanup plan 3 of 4 (12 tasks). A second refine cycle still found majors in 10 tasks, nearly all of the
first two kinds.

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
- a `?.` that looks needless: `child.stdout?.on`. On EMFILE / ENFILE `spawn` returns a child with no stdio and emits `error` later;
  without the `?.` the throw comes before the `error` listener and the server ends (`runGit`, review major; ten more sites had it).
  A new `spawn` gets a row in `test/spawn-no-descriptors.test.mjs` (`withNoDescriptors` in `test/helpers/no-descriptors.mjs`).
- a sentence that is true at one site only. A lost connection never proves "Nothing was changed": an earlier request of the same press
  may have saved, or only the answer was lost. http.mjs words it by method (`UNREACHABLE_DETAIL` for a write, `UNREACHABLE_READ` for
  a GET), so pass the `method` to `refusalText`, and use `bareReason` inside another sentence.
- the check that an ok answer can be painted: the shared reader turns an unreadable body into `{}`, and a `paint(data)` empties the card.

**A short import name (`h`, `el`, `svg`) can be hidden inside the function that calls it.** Replacing a closure `make` by the
imported `h` in `chat/branch-tree.mjs` met a `const h = el.offsetHeight` further down the same function: a ReferenceError at the
first call, while `node --check` stays quiet. After a scripted change, run ESLint (`no-undef`, `no-unused-vars`,
`no-use-before-define`, `no-shadow`) over old and new copies and read only the new findings; import under another name where one
hits.

**A `function` turned into a `const` closure breaks the callers above it** ("Cannot access before initialization" in 50 design
tests), while `node --check` and ESLint with `functions: false` stay quiet. List the names that were `function` before and are `const` now, and look for a use
above each.

**A builder can be held back by a test that matches its source line.** The Workflows toolbar's `btn` was skipped because
`ui-catalogue-rulebook` matched its class template as text. Scan for the shape (a small arrow function whose first lines make a
`button`), not for the known helper names, and turn the pin into a row over the drawn nodes (`bootShell` in
`test/helpers/workflows-shell.mjs`). A scanner that knows only the old call goes blind instead of red: teach `EMIT`
(`ui-shared-controls`) and `TYPED_COPY` (`ui-copy-button`) the new call, and prove it with one planted line in a scratch copy.

**Markup before and after, over the existing view tests** (88 files, 500,000 elements, about 20 s): preload a module that wraps
JSDOM and, at exit, writes a count per shallow signature of every element (tag, sorted classes, sorted attributes, own text). Run
the same test list on the checkpoint copy and on the tree and print only the signatures whose count differs. Seed `Math.random`;
clock text, temp paths and frame timing still differ from run to run.

**A scanner of source text that starts to skip strings also needs to know a regex and a template.** Making the workspace-map
bracket loops skip strings lost a route: the quote in `url.replace(/'/g, '')` opened a "string" that hid the closing bracket. A
rule "a string ends at its line's end" ran a template body over several lines into the next call. `spanToClose` (detectors/lib/code.mjs) handles both; extend it, do not write a new loop.
- Proof that a detector or parser still answers the same: run the old module (a `git archive` or tar copy) and the new one over
  every source file of src, ui, test, tools and node_modules (16,700 files, about 30 s) and print only the differing facts. Drive
  `det.detect({ rel, text }, ctx)` and `det.finish(ctx)` directly, with `ctx = { member, members, files, state: {} }`.

**The helper's test does not hold the places that call it.** Breaking 35 replaced call sites one at a time left 8 green: the copies
never had a test. After the merge, break each call site, not the helper.

**Path checks that look alike answer differently.** Twenty copies of "is p inside root" moved to `pathInside` (fs-scope.mjs):
- One built on `path.relative` ignores case on Windows without saying so; a prefix compare does not. The first kind needs
  `fold: process.platform === "win32"`.
- `!rel.startsWith("..")` also refuses a real name such as `..x`. In a refusal ("this is Worca's own folder") that let it through.
- `pathInside` resolves both sides, so text that is no path (`pipe:[7]`, what `/proc/self/fd` says of a pipe) becomes a file of the
  current folder. Ask `isAbsolute(p)` first where the text comes from the system.
- Half the copies take `(p, root)`: swapped arguments still answer true for equal paths.

**A gate added to a shared runner turns "cannot ask" into "no".** With `runGit` answering "git is missing" by itself, the check "is this folder still a
repository" of a workflow test's copy said no on a machine without git, and the caller removed a good copy with its pinned starts. For
every caller of a newly gated runner ask what it does with a failure: where it deletes or rebuilds, refuse before the check.

**A time-limit row over a stand-in program needs the stand-in warmed up.** macOS checks a new script the first time it runs, and
`runGit`'s limit also pays for the guard's config listing: a 400 ms row was green alone and red with four test runs beside it. Start
the stand-in once first, pass `guard: false` where the guard is not the subject, use 1,500 ms and start such rows together
(`fakeGit` / `warm` / `checkRowsTogether` in `test/git-run.test.mjs`).

**A clock row in one time zone does not pin the zone.** A mutant that drops `timeZone` from the weekday stayed green: the machine's own zone
gave the same day. Assert one moment in the two zones furthest apart (`Pacific/Kiritimati` and `Etc/GMT+12`, 26 h): their weekdays
always differ, so no machine's own zone can answer both (`test/run-steps.test.mjs`).

**A queue helper needs a row for a third call.** "In order" rows queue all calls at once and stay green when a finished job drops the
entry of the one still running. Start the third call after the first has ended, while the second is held.

**HTTP clients merged into one: a fake answer that is complete at once hides WHEN the body is read.** Bitbucket Server recorded a 429
from the headers; the shared client read the JSON first. All tests and mutants stayed green, but a slow body held the limit window
back for up to 20 s. List for each copy what it decides before the body, and pin it with
a fake whose `json()` sets a flag. Compare old and new over a real socket that sends the headers first.

**Old against new `applySettingsPatch` over odd values:** `setWorcaRoot` and `setProjectsRoot` MAKE the folder they get, a relative one
under the cwd (`"x"` gave `<worktree>/x/.worca-cc`), and `git status` never shows empty folders. Run both versions with `cwd` = a
scratch folder and a sandbox HOME.
