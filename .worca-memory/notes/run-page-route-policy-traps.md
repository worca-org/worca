---
name: run-page-route-policy-traps
description: Facts about the run page's "Where the work is" route (run-head.mjs renderRoute/routeModel) and the PR policy cache (pr-auto-view.mjs) that contradicted the run
paths: ui/public/run-head.mjs, ui/public/pr-auto-view.mjs, ui/public/runs/running-detail-bar.css, ui/public/runs/run-overview.css, test/run-page-flag-off-golden.test.mjs
updated: 2026-12-01T05:21:30.370Z
author: Denislav Prinov
---

Checked at `6458bd1d3` (refining run page restyle 08, 2026-12-01). A twice-reviewed plan assumed each of these
the other way.

**The route's look**
- The connector between stops is the ROW's `::before` (`running-detail-bar.css:160-161`, green with `.is-linked`).
  The state colour sits on `.rd-route-dot`, not on the row. So a connector "in `currentColor`" would take the row's
  ink colour. Per-state colour on the row needs a selector, and a violet one must join `VIOLET_OK`
  (`test/ui-design-language.test.mjs:923-926`, exact selectors). Each row does carry `is-<state>`, as the dot does.
- `icon(doc, name, 11)` writes an inline width and height on the stop icon, so a 14px icon needs a `renderRoute`
  option. CSS cannot set it.
- `test/run-page-flag-off-golden.test.mjs:57` normalises only `rd-route-label-\d+`. A new per-screen id from a
  different counter makes the twin boots differ. Reuse renderRoute's own label counter.
- The feature page never folds (`overview-card.mjs` passes no fold), so `ROUTE_OPEN_KEY` serves no page once run pages
  pass `fold: false`.

**The policy cache (`KNOWN`)**
- It is keyed `${id}:${status}` and shared by every app boot in a test file. A first-match lookup by id returns
  the running answer after the run ended. Use a fresh pipeline id per test.
- A failed fetch writes nothing. A `null` answer (no saved decision: before v86, or a CLI start) is never terminal
  and is asked again every time. Nothing guards a fetch in flight, and `paintRdHeader` runs on every non-log frame.
- The run's own outcomes are `opened`, `skipped`, `failed` and `waiting`. `held` and `blocked` exist only on
  `feature.outcome`. The fact row shows `(slices === 'one' && feature?.outcome) || outcome`.
- `test/shape-small-runs-ship.test.mjs:30` imports `renderRunPrFact` statically. Deleting it fails that whole file,
  and `tools/verify-small-runs-cards-cdp.mjs:1410` reads `.hd-pr-auto-outcome`.

**Deleting run-page code by the parent plan's line ranges** (`02-overview-cards-plan.md`, lines from `b01b0682e`)
hit live code here:
- `stats-view.mjs` "banner" range: it holds `costPauseWords`.
- `team-policy-view.mjs` "banner" range: it holds `teamCapPauseWords`.
- `running-detail-tab.css:65-66`: the theme fixture's `.rd-ov-chip` tones.
- `run-card.css:37-39`: the header title row.

Delete by name, and grep each name first.

**Proofs:** the button audit's `nested-border` rule runs only in `tools/ui-polish-cdp.mjs`, which has no npm
script; its `run-page` screen is a saved finished run. `npm run verify:theme` never runs it. It always exits 0
(`shutdown(0)`): judge it by `--before <checkpoint run's --out>`.

**Found by the second refine cycle (same checkpoint), each missed by a reviewed v2 plan**
- `headFactsOf` takes no status, and the two policy loaders key `KNOWN` by different statuses (`r.status` live,
  `data.state.status` saved). A head read by `id:status` can stay `undefined` forever: read the newest `at` per id.
- Only a `slices: 'one'` feature slice ships through its feature's Ship card. A chain member (its `prAuto` never has
  `feature`) and an `each` slice open their own PR in the finisher (`pr-auto-finish.mjs` `settle` → `openRun`,
  `settleSlice` `each`), so today's route group line is wrong for them.
- `.rov-strip :is(.rd-labels,.rd-cost-row,.hd-tags){display:contents}` (`run-overview.css:114`): any proof that
  measures `.rd-cost-row` (`verify-theme-cdp.mjs` Cost tags state) reads a zero rect and `display:contents` once the
  facts list carries `.rov-strip`. Measure the `.rd-kv-row` cell.
- In `.rd-sheet-head`: `.rd-pr-feed` is always `hidden`; a single run's `.hd-publish` is hidden by `[data-scope="run"]`
  (`running-detail-bar.css:202`), not `[hidden]`. `.rd-sheet-head.is-bare{display:none}` is (0,2,0), so a later
  `.rov-where .rd-sheet-head{display:…}` beats it: add `:not(.is-bare)`.
- `.rov-where` hides by CSS only (`run-overview.css:99`), so a parent "empty" rule cannot test `[hidden]`, and
  `:has()` cannot nest: write `:99`'s clauses under `> .rov-where` inside the parent's `:has()`.
- Saved `hdRunPlaces` appends the Shaper facts host to the wrap when there is no agents box: with more blocks in the
  wrap, a late `/slice` answer lands last. `initHdTabs`/`initRdTabs` make Artifacts Simple and first on a No-project
  run. `rerunLinkModel` already says `Rerun of …`, so a label `Rerun of` doubles it.

**Found implementing run 08 (2026-12-01)**
- `ui-design-language` "no coloured left-border accent cards" fails any rule with a `border-left` of 2px or more unless
  the same rule body has `width:0`. A per-state connector colour must use `border-left-style` / `border-left-color`
  (the base connector rule carries the `width:0`).
- `renderRoute` takes `fold: false`, `labelEl` and `iconSize`; the run pages pass all three, the feature page none.
  The run pages' title id comes from `routeLabelId(host)` (the flag-off golden's `rd-route-label-\d+` canon).

**Found reviewing run 08 (2026-12-01, mutation lane)**
- `slices === 'one'` alone does NOT mean a feature slice: a plain project run whose project setting `pr.slices` is
  `one` saves `slices: 'one'` with no `feature` (`src/core/pr-auto.mjs:101-104`). Keep the `prAuto.feature` conjunct
  in every one-PR check, and pin it with such a run (dropping it from `prStopLine` rule 6 stayed green).
- `knownPrAuto`'s "newest `at`" is the time an answer LANDED, not when it was asked. Two reads of one run for two
  statuses (`running`, then `done`), the first landing last: the head shows the older answer, and a terminal answer
  for the current status is never asked again. Probe it with two held `fetchFn`s, release the second first.
- `isTerminal`'s feature branch (`TERMINAL.feature`) was pinned only by the deleted row test "a waiting slice answer
  is asked again … the feature's opened outcome is terminal": red at `6458bd1d3`, green after its deletion.
