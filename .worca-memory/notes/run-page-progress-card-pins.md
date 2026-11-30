---
name: run-page-progress-card-pins
description: Which run-page Progress card guards (run page restyle 06) are equivalent mutants, and the only inputs that kill the others; read before writing or reviewing tes
paths: ui/public/app.js, ui/public/run-overview.mjs, test/ui-run-overview-page.test.mjs, test/ui-running-detail.test.mjs
updated: 2026-11-30T22:31:55.688Z
author: Denislav Prinov
---
Found by a 28-mutant sweep while implementing run page restyle 06 (2026-11-30). Three mutants survived the plan's own
test list; two needed an input no planned row had.

**Equivalent, do not chase:** `legacy ? null : runLineNow` in paintRunHead's `paintRunLine(...)` call. run-line.mjs
handles a null line and a line with no steps in ONE branch (hide the host, release, reset `sawWidth`), so passing the
stepless line itself changes nothing. The plan's review focus lists it anyway.

**Guards only one input kills:**
- The Cost tags cell's own `syncFacts` (`paintCostTagsCell`). `paintRdGlance` and `paintHdGlance` sync the facts rows
  BEFORE the cell is written, and every later paint re-syncs, so after `settle()` the row shows either way. Only the
  live route's first, synchronous paint shows it: `helloRun(ctx, { runId, pipelineId, tags: [...] })`, `ctx.go(...)`,
  then assert the `[data-fact="tags"]` row is not hidden BEFORE any await.
- `paintRdCards`' `rdGlanceRun(r)` for an ended run. A run whose ledger rows came by frame is its own glance run, so
  only a run seen through hello alone (no steps) whose saved `/api/runs/:pid` state carries `totalCostUsd` and
  `elapsedMs` differs: Cost "$2.00" and Time "1m 23s" from the saved state, "$0.00" / "0s" with `g = r`.
- The `status === 'done'` gate on Changes (both screens): needs a STOPPED run with a results summary (no Changes).
  "Never filesDeleted" needs a non-zero `filesDeleted` in the summary.

**Test facts that cost a cycle:**
- `paintRovNums` replaces the `dl`'s children, never the `dl`: "the same `.rov-nums`" asserts nothing. Agent time is
  the Time item's `title` ("Agent time 3m 20s: total time of all agents, parallel work added up"), refreshed on a
  repaint, not on a tick; its item is rebuilt whenever that title changes.
- The page model's word for a running run with no rows (an Auto run still deciding) is "Starting", the same word the
  stepless line would say while running. The stepless line's own headline for that run is "Choosing the workflow":
  pin the legacy headline against that.
- Counting jumps to the question: patch `ctx.window.Element.prototype.scrollIntoView` and restore its descriptor in a
  `finally` (one shared app per file). Click with a bubbling plain `Event`.

**Review of run 06, cycle 1 (50-mutant sweep, 2026-12-01):**
- **Removing a child of `.rd-sheet-nav` makes another clause load-bearing.** The nav's hide rule
  (`running-detail-bar.css`, `.rd-sheet-nav:not(:has(> .rd-live…, > .rd-nowlist…, > .rd-result…, > .hd-ov…))`) used
  to list `.rd-facts:not(:empty)`, which is never empty on a page. So the other clauses were dead and unpinned. Once
  `.rd-facts` went, `> .hd-ov:not(:empty)` alone keeps the saved Overview's verdict visible: `.rd-nowlist` is filled
  live only, with parallel steps, and `.hd-result` has rows only with a local copy. Dropping that clause stayed green on
  every test, and it was the blocking finding.
  - Whenever a change moves a nav child out (runs 7 and 8 move `.rd-nowlist` and `.rd-result`), mutate each remaining
    clause of that rule.
  - Pin the survivors with a CSS-text row.
- **Already pinned, do not re-flag:** a $0.00 Cost numeral (`progressNums`' `cost != null`), through `ui-duration`'s
  "History shows agent time…" row.
- **Pinned since cycle 2:** the unknown-cost gate (`runCostKnown(...) !== 'none'`) in `paintRdCards` and `paintHdCards`.
  The Cursor rows of `test/ui-cost-breakdown.test.mjs` (~:300) assert `glanceCost(...) === null`.
- **Still not pinned, and not this run's loss:** the live `|| 0` in `paintRdCards`. It was green at the checkpoint too.
  The cost-breakdown `runPage` rig (:289) sends `totalCostUsd: 0`, so `0 || 0` and `0` read the same. Only a live run with `totalCostUsd`
  absent kills it, and it must read `['$0.00','Cost']`.
