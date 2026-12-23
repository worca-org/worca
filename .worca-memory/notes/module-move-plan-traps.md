---
name: module-move-plan-traps
description: Before planning, refining or building a change that moves code out of app.js, ui/server.mjs, run-harness or ask/tools.mjs, imports the run store, adds a folder
updated: 2026-12-23T01:55:39.251Z
author: Denislav Prinov
---

Found 2026-12-22 on the cleanup plan 4 of 4 (read only, checkpoint `1e8086ce6`). Beside [[shared-helper-plan-traps]].

- **A new folder under `ui/` does not ship** until package.json `files` names it (Docker installs the packed tarball;
  `test/server-package-files.test.mjs` checks what the server loads). Scanners that list folders skip it and stay green:
  `src/core/read-server-source.mjs`, planted-links, route-errors, run-log-tail, models-menu-leftovers, flags-usage.
- **The web server since that plan:** its parts are `create<Area>(ctx)` files in `ui/server/`; route files and parts read `ctx.x` at call
  time and never import `ui/server.mjs`. A new export there fails `split-by-feature --check` (`server-exports.json` only shrinks): put the
  name on the context with `provide`. A test that builds a part itself passes `{ ...(await import('../ui/server.mjs')), <the rest> }`.
- **`tools/test-related.mjs` takes `/*` inside a line comment for a block comment** and loses every import up to the next `*/` (660 lines of
  ui/server.mjs). Moving imports or deleting such a comment changes how many tests a file picks: look at the graph before calling it a defect.
- **An import guard test is refused by the suite guard.** `importClosure('src/core/x.mjs')` from
  `test/helpers/import-closure.mjs` counts as reading product source (`sourceText` takes no new file); the same scanner
  imported from `tools/` does not (run `classify` of `tools/suite-guard.mjs` on a sample). `styleRules()` and folder walks pass.
- **An imported browser module lives once per process; app.js is evaluated per boot (`?b=`).** Top-level `let`, Map, WeakMap,
  listeners or `testHookInt()` reads in an extracted module leak between boots. Keep state inside the `create…()` closure.
- **The five seed files in `src/core/graph/` import `deepFreeze` from builtin-workflows.mjs**: an import back crashes when a
  seed file loads first. An INSERT of shipped seeds on every bump brings back workflows a user deleted; only refresh loops.
- **A test try is not always in the options.** Stopping a paused try rebuilds the harness from the row without
  `opts.workflowTest`; `_isTestTry()` also reads `is_test`. A decision frozen in the constructor drops the git guard.
- **`ask/tools.mjs` holds the core tools only; each family is `<family>-tools.mjs`, in order in `tool-families.mjs`.** A test that needs a
  family tool takes `createAskTools` from `test/helpers/ask-tools.mjs`. A family's function runs on EVERY chat, with its bundle absent too:
  its defs read `deps.x?.y` (one missing `?.` made ten files red). `when` refuses before the handler runs, so a fake bundle needs the member
  `when` looks at (`tabs.open`), and a check that came before the bundle check (`start_design`: brief, kind) belongs in `off(tool, input)`.
- **`tools/split-by-feature.mjs --write-caps` acts on every file**, not on the one that shrank: it also adds and drops entries,
  so afterwards no capped file has room to grow.
- **"Exports only X" or "grep finds imports only"**: run the grep first. `runs` of ui/server.mjs is read by about 130 test files,
  `wf_default` fallbacks and `isTestPipeline(id)` (a run id) match a workflow-id grep and must stay.
- **A `ctx` handed into a file that already has a local `ctx`** (thread-turns, run-events, presets, the ask functions of
  ui/server.mjs) reads the wrong object or throws; `node --check` and an undefined-name scan stay quiet. Rename the locals first.
  A `let` of server.mjs put on it as a plain property freezes: tests and the boot reassign it. Use a getter.
- **Harness tests call prototype methods on `Object.create(RunHarness.prototype)` and on plain objects**
  (`run-harness-git-timeout`, `live-diff`, `fs-atomic`, `claude-runner-broker`): a collaborator held in a constructor field or a
  prototype getter is undefined there. Reach it through a module function over the host.
- **Skipping a teardown does not save work.** A failed resume ends as `error` for good (`failure-policy.mjs`, site `resume`):
  nothing commits the checkouts and Archive removes them. Register every checkout still there, then tear down.
- **`resolveIdentity` answers `local` for any object that is no request, without an error**: a start path that loses the
  request is recorded and billed as `local`, and no test goes red.
- **The run store is `src/core/runs/`; `artifacts.mjs` only hands it on, for the tests.** Code in src, ui and tools imports the file that
  holds the name (`slugify`: `src/shared/slug.mjs`), or `test/runs-import-floor.test.mjs` goes red.
- **A value read once at the top becomes a second lookup in the extracted part.** `readRoots(thread)` looked the design up again after two
  awaits; deleted in between, the turn failed with a 500. A fuzz of
  old against new does not show it. Pin each lookup of a moved part with the row deleted before the call.
- **A doc comment is not always the next function's.** In a file that grew by insertion, a new function often lands between a function's JSDoc
  and the function (five times in artifacts.mjs), so a cut by "comment plus the next declaration" sends the doc to the wrong module.
  Read the comments that stand in a row before cutting. Split with a script (acorn for the declarations, eslint-scope for the free names of each
  new file, which gives its imports), then compare every declaration's text old against new: only `export` and `import('./` may differ.
- **The how-it-works guides name page text by file.** `ui/public/how-it-works/guides/*.mjs` `controls` hold `{ label, file, find }`, mostly
  `ui/public/app.js`: moving a literal or a label out of that file reds `test/ui-how-it-works-copy.test.mjs`, which no close list
  of the plan named. Before a move, grep the guides for the file and move `file` / `find` with the text.
- **Route layers of `tools/split-by-feature/equivalence.mjs` hold a hash of the handler's source**: compare kind, path, methods and
  handler count when a move rewrites handlers.
- **Code that leaves `ui/server.mjs` for `src/core` also leaves the scans of the server's text, and they stay green.** `route-errors` (a 5xx
  with an error's own text) and `ui-ship-words` (PR wording) list `ui/server.mjs` by name: add the new module to both lists when it
  returns `{ status, body }` or sentences a person reads, and prove it with one planted line in a scratch copy.
- **Methods of a class into functions `name(host, …)` with one-line forwards** (172 of RunHarness, 2026-12-22):
  - A method `_x` that calls an imported `x` becomes a function `x` that calls itself: no error at load, a stack overflow at the first
    call. List the names that equal an import of the old file first and give those functions another name.
  - `import * as teardown` is hidden inside a method with a parameter or destructured option `teardown`. Check namespace names against
    every parameter of the class.
  - Source scans look for `this._artifact(`, `this._persist(` (`artifact-kinds`, `gate-audit-actor`) or list files by name
    (`v1-remnants-removed`): they go blind on `host._x(` and stay green. Eight scans had gone blind after one wave, two of them named by no
    task (`fs-atomic` WRITERS, `regular-file` `this.mcpConfigPath`; also `ui-design-language` KICKER_FILES, and flat `readdirSync` walks of
    `ui/public/` that skip a new subfolder). Find them by planting: per rule, one line it must refuse in a NEW file of a scratch copy; a
    green run is a blind scan. A moved function also calls siblings through
    `host._x()`, never directly: subclasses and tests replace the method. That needs its own row; a mutant stayed green without one.
  - Proof: tokenise each old method and its function with acorn, map `this` to `host`, compare; then record the events of about 30 runs before and after.
- **A row that waits on a fake timer hangs to the 300 s file cap when the timer was never armed.** Race the awaited promise against
  `setImmediate`, so it goes red at once with the reason.
