---
name: run-page-nav-hide-rule
description: The run page's `.rd-sheet-nav` "hide when empty" rule decides whether the saved Overview's verdict shows; read before moving any block in or out of that nav (ru
paths: ui/public/runs/running-detail-bar.css, ui/public/runs/run-overview.css, ui/public/runs/runs.html, test/ui-run-overview-page.test.mjs
updated: 2026-11-30T22:27:38.077Z
author: Denislav Prinov
---

`running-detail-bar.css` hides the nav with
`.rd-sheet-nav:not(:has(> .rd-live:not([hidden]), > .rd-nowlist:not(:empty), > .rd-result:not([hidden]):has(.rd-srow), > .hd-ov:not(:empty))){display:none;}`.
`adoptRunCard` puts the Overview's short facts (`.hd-ov`, the run's verdict and state) INTO that nav, so the rule decides
whether the verdict shows at all.

Until run 06 the list also named `> .rd-facts:not(:empty)`, and the tile row is never empty, so the nav always showed and
the other clauses did nothing. Run 06 removed the tiles. Now `> .hd-ov:not(:empty)` alone keeps the nav, and with it the
verdict, on every saved page without a local copy, and on a live page with no live graph and no parallel steps
(`.rd-nowlist` fills only with parallel steps, `.hd-result` has an `.rd-srow` only while a local copy exists).
Removing that clause stayed green across all 17 changed test files and the CDP proofs, which cost a review cycle
(2026-12-01).

Rule: when a change drops a child that a `:not(:has(…))` hide rule lists, the remaining clauses become load-bearing.
Pin each one that keeps a needed block visible with a CSS-text row, and watch it go red with the clause removed.
The pin is in `test/ui-run-overview-page.test.mjs` (first test, "the nav hides only when it holds nothing"): it finds
the one `.rd-sheet-nav:not(:has(` rule and asserts that its selector names `> .hd-ov:not(:empty)` and
`> .rd-live:not([hidden])`. When run 7 or 8 moves `.rd-nowlist` or `.rd-result` out of the nav, edit the rule and keep
that row green. If `.hd-ov` itself moves, the verdict needs a new home, not a looser rule.
