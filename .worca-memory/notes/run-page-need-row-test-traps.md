---
name: run-page-need-row-test-traps
description: Traps when testing or changing the run page's "row that needs you" (.rov-need, run 07) in the jsdom app tests; read before runs 08-13 touch its rows, fixtures o
paths: test/ui-run-overview-page.test.mjs, ui/public/app.js, ui/public/run-needs.mjs, ui/public/run-overview.mjs
updated: 2026-12-01T04:35:11.686Z
author: Denislav Prinov
---

Found implementing run page restyle 07 (2026-12-01). Each cost a cycle.

**Fixtures that read right but do nothing**
- A `hello` cannot seed `totalCostUsd` (makeRun drops it): the cost case then reads "$0.00 of its $0.00 limit". Send
  the figure in a `state` frame (`live({ status: 'paused', totalCostUsd: 1.5 }, { run: { status: 'paused',
  pauseReason: 'cost_pipeline' } })`); `pauseReason` itself only rides hello or a `done` frame (`reason`).
- `np.onState` ACCUMULATES `warnings` on a run: a later state with fewer warnings still shows the old ones. To test
  "scope shows only with no warning", use a second run.
- Any POST the test does not arm answers the shared app's DEFAULT_BODY (`{ projects, config, … }`). A click on Fix
  conflicts then writes that object into `prStatusCache` as the watch (`watching` undefined, so `canResolvePr` is
  true again) and the row flips back to case 11. Arm `/api/pr/resolve` with a real watch.
- A saved PR case needs `/api/history` answered with `ghAvailable: true` and a copy of the row per answer (the app
  writes into `row.pr`), plus a `/api/pr/checks` arm; `mergeable` / `checks` on the ROW's `pr` give `f.m.pr.id`.
- Ask for changes' chat lookup is `GET /api/shape/pipelines/<pid>/slice` (`{ threadId }`), then
  `/api/ask/threads?limit=50`; both default to "no chat". A thread id must match `/^ask_[0-9a-f]{8}$/`.

**Routing in the shared app**
- `app.go('runs')` with a saved run open lands back on that run's `#history/…` (the last-run memory) and does NOT reopen
  the screen, so nothing that runs on open (`openHistDetail`, `forgetNoRunChats`) runs again. Hop to `new` and back.

**Timing**
- Fake a minute tick by wrapping `globalThis.setInterval` (catch the `60_000` callback) and moving `Date.now` past the
  notice's `repaintAt`. Keep `Date.now` moved until the test ends: putting it back recomputes the limit model, changes
  the row's signature and rebuilds the very Resume at node the next assertion holds.

**Pins that pass on the mutant (sweep of run 07, 34 mutants)**
- `paintRovNeed(host, null)` only HIDES the row and keeps its children and its last key. So "the open Ask for changes
  field and its text survive" stays green when the need briefly goes null (the PR status missing): assert
  `row.hidden === false` while the PR read is held. A browser drops the focus from a hidden field.
- To test the PR status re-read window, repaint with a WHOLE head paint during the held `/api/pr/checks`
  (`pipelines-changed` → `refreshHdFromRow`); a frame of any run reaches only `paintHdLive` → `repaintRunNeed`,
  which reuses the stored `f` and so reads nothing new.
- The live head is painted three ways per change; the PR feed's own repaint (`paintRdHead(screen, r)`, default model)
  often lands last and hides what `paintRdStatus` passes. To pin `paintRdStatus`'s model, end with a
  `pipelines-changed` frame and assert again.
- Escape exemptions are dead in jsdom unless `#runs-shell` has `data-layout="slide"` (both arms only route in the
  slide layout). Set it in a `try`/`finally`.

**Rows the plan's case list never asks for (review of run 07, cycle 1: 59-mutant sweep, a blocking finding)**
- The plan's page cases check that an action is SHOWN, not what its click does. These one-token mutants stayed green
  on all 24 changed files: `case 'open-logs'` doing nothing, the saved Continue past team cap (its `total` flag; the
  whole saved handler had no test at the checkpoint either), `needStopBy(...)` → `''` live and saved ("Stopped by
  <person>." is never asserted), `g = f.run || r` → `r` (S15: needs a run seen through hello alone), the saved status
  without `hdShownStatus`, and the saved Answer/ask from the tab's live run.
- For every row action a later run adds, write a click row that asserts its effect (hash, POST body, focus). For every
  fallback in `rovNeedFacts`, use an input where the fallback differs.
- A person's name ("Stopped by <name>.", "Paused by …") can NOT be pinned in `test/ui-run-overview-page.test.mjs`:
  `personLabel` is `''` unless `viewer.shared`, which `loadWhoami` sets ONCE at boot from `GET /api/whoami`, and that
  file's shared app answers whoami with the default body. Such rows live in `test/ui-attribution.test.mjs` (a boot per
  test with `whoami: SHARED`). The saved "Stopped by" needs the run hello'd, stopped (`state` with
  `lastAction: { kind: 'stop', by }`, then `done`) in this tab BEFORE the History page opens (`hdPipelineRun`).
- Equivalent, do not chase: `paintRdActions`' default model (the bar skips HEAD_ACTIONS), `pendingQuestion: null` in
  `needPause` (case 1 outranks the paused line), `needPr`'s workspace check (`headFactsOf` gives a workspace no
  `f.pr`), `withPrWatch`'s `run.watch` (no History row or live run carries it).

**Mutation sweeps over this code**
- Removing the `RUN_CHATS.has(pid)` cache is not a red test, it is an endless loop (each lookup's repaint asks again,
  the test child spins at 99% CPU and never ends). Give a sweep's `spawnSync` a `timeout` and count a timeout as killed.

**Found implementing run 08 (2026-12-01), each a cycle**
- `app.fresh()` (every `saved()` / `openSavedPage` call) resets the flags and the level. `applyFlags` before it does
  nothing: set flags after the page boots, before the route (the page file's `saved(…, { flags })` option).
- A `/api/shape/pipelines/<pid>/slice` answer needs `featureId` AND an integer `index` (`isSliceInfo`), or its
  waiters never run: `{ owns: [] }` alone paints no facts and nothing errors.
- The shared app answers an unarmed `GET /api/pipelines/<pid>/pr-auto` with DEFAULT_BODY, which reads as `prAuto: null`
  (no saved decision): the route's PR stop then says today's words. Arm it to test the policy words.
- `textContent` keeps a hidden card's words (a done run's hidden Now card still holds "Setting up the worktree"): a
  "no X on the page" text check needs the shown text (clone, drop `[hidden]`), as `shownText` in ui-running-detail.
- The old status block's `data-line` / `data-text` are not the header state line's `data-text`: the state line says
  `Word · step · reason` with the step where the stage was (`Working · Clarify`, not `Plan · Clarify`). Take the new
  literal from a green run.
- A "the late answer of the old run paints nothing" row is vacuous across `saved()` / `live()` calls: `app.fresh()`
  drops the held fetch, so the answer never lands. Open both runs in ONE page (`openSavedPage({ rows: [a, b] })` + two
  `app.go`, or one `openLive` + two `helloRun`), then release.
- Wiring rows the plan's list missed (run 08 sweep, 12 of 56 survived): each fact `headFactsOf`/`paintRdCards` passes on
  (`prOutcome`, the page model's `roles`, `folderFiles`, the git gate, `artifactsLevel`) needs a page row with an input
  where it shows (a saved `outcome: { status: 'failed', reason }`; `moment(4)` + `progressFacts.roleReview` and an
  open finding gives the Refine line; a retried task has its own executionId).
- `node tools/verify-run-status-rows-cdp.mjs` exits 1 at checkpoint `6458bd1d3` too: 5 FAILs in "stops busy light"
  (the chat card's stop lines mount no `.qpanel`, run 5 has no Resume), then an EVAL crash. Compare the check NAMES
  with a checkpoint clone's log (same 324 ok), never the exit code.
