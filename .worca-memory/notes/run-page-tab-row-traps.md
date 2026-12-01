---
name: run-page-tab-row-traps
description: Adding or changing a Details tab (RD_TABS / HD_TABS), its badge or its count on the run pages — facts that contradicted the run page restyle 11 request.
paths: ui/public/app.js, ui/public/runs/running-detail-tab.css, ui/public/tab-fold.mjs, ui/public/results-view.mjs
updated: 2026-12-01T13:25:02.827Z
author: Denislav Prinov
---

Checked at `269e8c48b` (run page restyle 11, the Memory tab, 2026-12-01).

**A new Details tab key**
- It must join `RUN_PAGE_PARTS` and `RUN_PAGE_LABEL` (`src/core/ask/prompt.mjs:578`) and `RUN_PART_LABELS`
  (`src/shared/ask-where.mjs:33`).
  - `runPagePart` sends the open tab key with every chat message, and an unknown key is a 400.
  - `task` was still missing there at this commit.
- `test/ui-levels.test.mjs:83` counts `key: '…'` against `level: '…'` literals in the table body, up to the first
  `\n];`. `tools/parity/crawl-routes.mjs:43` also stops at the first `];`. So an entry holds one `key:` and one
  `level:` and no `];`.
- Every live `RD_TABS` entry has an `icon`. A new `ICONS` glyph goes before `briefcase`:
  `test/models-page-tabs.test.mjs:94` pins the last two keys.
- A saved-page builder is reachable in jsdom only through `window.__np` (`app.js:4468` block).
- Exact tab-list pins stay green only while `visible` needs real data. They live in ui-running-detail `:549`,
  ui-run-tabs-more `:130`, ui-history-detail `:493` and ui-folder-run-history.

**The tab engine (`initDetailTabs`, `ensureRdTabs`)**
- `ensureRdTabs` deletes `screen.dataset.wantTab` at the first build, whether it applied or not. The first build
  after a hello cannot see fields `makeRun` drops. So a deep link to a tab a later frame reveals is lost.
- A rebuild closes More and empties the bar and the sections, so the focus drops to `<body>` and the open tab's body
  is built again. Nothing restores the focus.
- A More pick calls `btn.click()`, which reaches the `.rd-tabs` click handler.
- Badges are drawn in two places: `initDetailTabs` (once) and `rdPaintTabBadges` (every frame, live only). After the
  rebuild that runs when `rdLoadData` lands, `rdPaintTabBadges` does not run, so a class set only there is lost.
- More's rows show a badge's text as `hint`, never its classes.
- The live `qa` badge is `() => null`. `questionCount(pq)` (`app.js:36326`) already counts questions, else a gate's
  issues, else 1.

**Badge colours**
- `.rd-tab.active .rd-tab-badge` (0,3,0, `running-detail-tab.css:20`) makes every open count blue, not neutral. It
  beats any `.rd-tab-badge.<x>` rule.
- `--amber-ink` on `--amber-bg` is 3.90:1 in light (`DARK_ONLY` in `test/ui-theme-tokens.test.mjs`). `verify:theme`
  Phase A audits a live run held at its clarify question, so amber text there must be `--amber-ink-strong`.

**Harness state frames**
- `getState()` deep-copies, so each frame is a snapshot.
- These syncs have no `state` frame after them before `done`:
  - the run-end sync in `_buildResults`;
  - the error-pause sync in `_completePaused`.
- `resume()` emits its first frames BEFORE `_mountMemory({ resume: true })`.
- A field set after an await can ride a sibling execution's frame half-updated. Set it synchronously right after
  the change.
  - Frame rows cannot pin that order, because they read frames after the sync ends. In the review of 2026-12-01,
    moving `state.memory = …` after `appendAudit` stayed green in both push sites.
  - What pins it: `orch.on('log')` on the sync's head line (`Memory: +N …`, `Memory: N proposal(s)`), reading
    `orch.getState().memory` there. `_log` emits synchronously, before the sync's first await.
- Agent text in a per-frame client path must be total, strings included. A ledger name holding a lone surrogate (U+D800
  as a JSON escape) survives the restore, and `memoryRoute`'s `encodeURIComponent` throws `URIError`. `ensureRdTabs`
  runs first in `paintRunDetail`, so the run's page stops repainting (review cycle 1). Pin with that name.
- D24 filters only the harness restore. `readMemoryLedger` (`artifacts.mjs`) still calls `memoryTotals` on the raw
  `memory.json` and throws on a `null` entry. Its callers are the History detail (500), `get_run` (caught) and
  `archivePipeline` via `readPipelineByKey`. This was already open at `269e8c48b`.

**Found in refine cycle 2 (same checkpoint): each turned a reviewed contract wrong**
- **The restored ledger is unchecked per entry.** `_checkedMemoryLedger` keeps `changes` whole, and `memoryTotals`
  and `memoryChangesRows` throw on a `null` entry (or a `null` ref, or a non-array kind list in the client helper).
  Anything that computes from the ledger after a restore (harness) or on every frame (a tab signature) must filter
  or be total first; a throw after the restore skips the resume sync and the stop's final sync.
- **Row keys.** The run-end, error-pause and resume syncs all write `executionId: null`: key a row by the entry's
  ledger index, not its execution.
- **`.row-btn` sets `width:100%`** (`buttons-component.css:89`): a row with `margin:0 -8px` also needs
  `width:calc(100% + 16px)`, as `.rov-row` does. `.rov-count` is `flex:none;white-space:nowrap`: to wrap it, also
  give it `flex:0 1 auto`.
- **jsdom drops the focus when a focused node is moved** (`appendChild` elsewhere gives `<body>`, as Chrome does), so a
  "the parked run card keeps its focus across a rebuild" row is a real pin. The file click helpers send a plain
  `Event`, which jsdom does not follow on an `<a href>`: assert `getAttribute('href')`.
- **`ensureRdTabs` keeps the open tab only through `wantTab`**, and not on a run whose mode is `none`. `relayout`
  (`app.js:30161`) is the house rule for keeping the focus on a tab, on More, or on the open tab when More goes.
- **`RUN_PAGE_LABEL` is not exported**, and `buildContextHeader` drops the line silently for a key with no label
  (`prompt.mjs:709`). Pin labels through the header (`test/ask-prompt.test.mjs` "every Details tab…").

**Rigs that cost a cycle implementing run 11 (2026-12-01)**
- `test/ui-running-detail.test.mjs` runs ONE shared app, and every `fresh()` sends a hello. `routeRunDetail` then
  bounces a link to an unknown run to `#runs` (`helloSeeded`), so "a link before the hello" cannot happen there. Use a
  per-test app: `bootApp()` + `ctx.go(link)` + `helloRun()` (`test/helpers/run-page-boot.mjs`, as `ui-run-tabs-more`).
- That shared app read `/api/projects` once, at its first boot, without store keys. A row that needs
  `state.projects` with keys arms `/api/projects` and sends `{ type: 'projects-changed' }` (it reloads quietly off the
  Projects page); put the file's list back the same way afterwards.
- The live page reads the saved detail (`rdLoadData`) from the glance only for a TERMINAL run (`paintRdGlance`). A
  "hello-only run reads its saved detail" row needs a finished run with no saved History row (it stays on the page).
- `foldTabs` folds from the right end, so adding a tab never folds one to its left. A "the focused tab folds on the
  rebuild" row needs a tab that leaves the bar (Diff, on a `workMode: 'none'` frame).
- `test/ui-git-hide-set.test.mjs:170` counts the gated `… needsGit)) tabs.activate(want);` line verbatim (2 copies):
  keep that exact line in `ensureRdTabs` and put new logic on lines of its own.
- Two `ensureRdTabs` guards survive every happy-path row (review cycle 1). Inputs that kill them
  (`ui-run-tabs-more`):
  - `tabs.cells.has(open)`: Memory open on a finished run read from its saved detail, then
    `{ type: 'state', status: 'done', memory: null }`. Without the guard no tab is selected and no section shows.
  - the keep line's `!(tabs && tabs.cells.has(want))`: Simple, `…/details/logs` (refused), `worca:level` to Advanced,
    then a frame that rebuilds the bar.
- A connected node can refuse the focus. Check `activeElement` after `focus()` before giving up on the other arms.
  - The run card inside a HIDDEN Overview section takes none, in jsdom too: jsdom 30's `focus()` refuses any node
    under a `[hidden]` ancestor (`helpers/focusing.js` walks computed `display`; its UA sheet hides `[hidden]`).
  - The card PARKED at the screen's top level takes none in Chrome only (`:is(.rd,.hd) > .rd-glance{display:none}`,
    `runs/run-card.css:7`). App boots load no style.css, so jsdom focuses it and no jsdom row can pin that arm. It
    happens when the rebuild never builds Overview: a no-project run (`initial` Artifacts) with a waiting deep link,
    or a frame that turns `workMode: 'none'`.
- Equivalent, do not chase: `qa`'s `attn: () => true` (its badge exists only while a question waits) and an
  `isConnected` check on More found by `querySelector` inside the bar.
- One orchestrator row by name (`tools/test.mjs` takes no name filter): `WORCA_GIT=1`, scratch HOME/USERPROFILE/
  WORCA_HOME, `test/helpers/no-real-claude` first on PATH, `node --test --test-name-pattern=…`. Without
  `WORCA_GIT=1` every mock run pauses and the rows fail for the wrong reason.
