---
name: run-page-route-policy-traps
description: Facts about the run page's "Where the work is" route (run-head.mjs renderRoute/routeModel) and the PR policy cache (pr-auto-view.mjs) that contradicted the run
paths: ui/public/run-head.mjs, ui/public/pr-auto-view.mjs, ui/public/runs/running-detail-bar.css, ui/public/runs/run-overview.css, test/run-page-flag-off-golden.test.mjs
updated: 2026-12-01T02:35:21.959Z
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
script; its `run-page` screen is a saved finished run. `npm run verify:theme` never runs it.
