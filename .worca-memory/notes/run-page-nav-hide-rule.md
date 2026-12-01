---
name: run-page-nav-hide-rule
description: The run page's `.rd-sheet-nav` "hide when empty" rule decides whether the Overview's undrawn blocks show; read before moving any block in or out of that nav (ru
paths: ui/public/runs/running-detail-bar.css, ui/public/runs/run-overview.css, ui/public/runs/runs.html, test/ui-run-overview-page.test.mjs
updated: 2026-12-01T05:51:58.074Z
author: Denislav Prinov
---

**TRAP, read first: until run 08's fix cycle this rule NEVER applied in a browser.** It nested `:has()` inside `:has()`
(`> .hd-ov:has(…)`; before run 08 also `> .rd-result…:has(.rd-srow)`). Selectors 4 forbids that, and `:has()` is
unforgiving, so Chrome drops the WHOLE rule. Checked in headless Chrome 158 (run 08 review, 2026-12-01): a sheet holding
only this rule parses 0 rules; `CSS.supports('selector(:has(> .a:has(> .b)))')` is false; `querySelector` with it throws
`SyntaxError`. jsdom (nwsapi) accepts it, so every jsdom row and the CSS-text pin stay green. This is why "removing a
clause stayed green across the CDP proofs" below: the proofs never saw the rule at all. Write the flat form,
`> .hd-ov > :not([hidden])`, as the Simple rule in `run-overview.css` does. Prove any new `:has()` rule with a
`--dump-dom` probe page (rule in its own `<style>`, read `sheet.cssRules.length`), never with jsdom. Since the fix cycle
the page file's "stylesheet: no selector nests :has() inside :has()" row scans the WHOLE assembled sheet for it.

Since run 08 (2026-12-01, fix cycle) `running-detail-bar.css` hides the nav with exactly two flat clauses:
`.rd-sheet-nav:not(:has(> .rd-live:not([hidden]), > .hd-ov > :not([hidden])))){display:none;}`.
Run 08 moved `.rd-nowlist` (gone) and `.rd-result` (into the Where card) out of the nav, and the verdict box became the
Result card. `adoptRunCard` still puts the Overview's short facts (`.hd-ov`: Findings, checklists, skills, the facts
shell) INTO the nav. The `.hd-ov` clause needs a SHOWN child, not `:not(:empty)`: the live `.hd-ov` always keeps its
hidden `.rd-run-agents`, so `:not(:empty)` would keep an empty nav on screen. Simple has its own rule in
`run-overview.css` (`:root[data-level="simple"] .rov > .rd-sheet-nav:not(:has(…))`), which ignores leveled children.
The pin (page file, first test) asserts both clauses and that the selector has exactly two (`split(', >').length`).

Before run 08 the rule was:
`.rd-sheet-nav:not(:has(> .rd-live:not([hidden]), > .rd-nowlist:not(:empty), > .rd-result:not([hidden]):has(.rd-srow), > .hd-ov:not(:empty))){display:none;}`.

Until run 06 the list also named `> .rd-facts:not(:empty)`, and the tile row is never empty, so the nav always showed and
the other clauses did nothing. Run 06 removed the tiles. Now `> .hd-ov:not(:empty)` alone keeps the nav, and with it the
verdict, on every saved page without a local copy, and on a live page with no live graph and no parallel steps
(`.rd-nowlist` fills only with parallel steps, `.hd-result` has an `.rd-srow` only while a local copy exists).
Removing that clause stayed green across all 17 changed test files and the CDP proofs, which cost a review cycle
(2026-12-01).

Rule: when a change drops a child that a `:not(:has(…))` hide rule lists, the remaining clauses become load-bearing.
Pin each one that keeps a needed block visible with a CSS-text row, and watch it go red with the clause removed.
The pin is in `test/ui-run-overview-page.test.mjs` (first test): it finds the one `.rd-sheet-nav:not(:has(` rule and
asserts its clauses. A later run that moves a block in or out of the nav edits the rule and that row together, and
mutates each remaining clause. If `.hd-ov` itself moves, its blocks need a new home, not a looser rule.
