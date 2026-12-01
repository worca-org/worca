---
name: run-page-nav-hide-rule
description: The run page's `.rd-sheet-nav` "hide when empty" rule decides whether the Overview's undrawn blocks show; read before moving any block in or out of that nav (ru
paths: ui/public/runs/running-detail-bar.css, ui/public/runs/run-overview.css, ui/public/runs/runs.html, test/ui-run-overview-page.test.mjs
updated: 2026-12-01T06:31:09.886Z
author: Denislav Prinov
---

**TRAP, read first: this rule did not apply in any browser until run 08's fix cycle 2.** Two different reasons:
1. Until run 08's fix cycle it nested `:has()` inside `:has()` (`> .hd-ov:has(…)`; before run 08 also
   `> .rd-result…:has(.rd-srow)`). Selectors 4 forbids that, and `:has()` is unforgiving, so Chrome drops the WHOLE rule.
   Headless Chrome 158 (2026-12-01): a sheet holding only this rule parses 0 rules,
   `CSS.supports('selector(:has(> .a:has(> .b)))')` is false, and `querySelector` with it throws `SyntaxError`. jsdom
   (nwsapi) accepts it.
2. The fix cycle's flat rewrite turned `> .hd-ov:has(> :not([hidden]))` into `> .hd-ov > :not([hidden])`. That drops
   one `(`, but the fix kept the old `))))`. It also copied the extra `)` from the Simple twin in `run-overview.css`,
   which run 08 itself added. Both rules close 5 parentheses after opening 4. Chrome parses 0 rules from each (run 08
   review cycle 2, Chrome 158). jsdom's `el.matches()` THROWS "Invalid selector" on them. The pins only read the rule's
   TEXT (`sel.includes`, `split(', >')`), and the "no nested :has()" row checks nesting, not balance, so everything stayed
   green.

This is why "removing a clause stayed green across the CDP proofs" below: the proofs never saw the rule at all.

Fixed in run 08's fix cycle 2: both rules now close three `)`. Chrome 158 parses 1 rule from each; an empty nav and,
at Simple, a nav holding only a `[data-min-level]` block are `display:none`. The pins that now catch both traps, in
`test/ui-run-overview-page.test.mjs`:
- "stylesheet: every selector balances its parentheses and none nests :has() inside :has()": a paren-depth count over
  every selector and `@media`/`@container` head of `cssRules(readStyleCss())`, plus the nesting check.
- "stylesheet: the nav hide rules apply …": builds a nav in its OWN document
  (`app.document.implementation.createHTMLDocument('')`, so `:root[data-level]` can be set without touching the
  shared app) and asserts `nav.matches(rule.sel)` for each clause. jsdom throws on a selector a browser drops, so a
  broken rule turns this row red.

How to prove a hide rule:
- Prove any new `:has()` rule with a `--dump-dom` probe page (the rule in its own `<style>`; read
  `sheet.cssRules.length` and the `getComputedStyle(...).display` of an empty and a filled nav), never with jsdom text.
- In jsdom, pin it by BEHAVIOUR with `matches()`, as above. A text pin (`sel.includes`) passes on a rule no engine
  applies.
- Also probe against the WHOLE assembled sheet (`readStyleCss()` written beside the page, linked), toggling
  `<html data-level>`: the level rules (`:root[data-level="simple"] [data-min-level="advanced"]`) only apply there.
- Once a clause works, it can only see the `hidden` ATTRIBUTE. A child hidden by CSS alone still keeps the nav:
  `.rov-extra:not(:has(> :not([hidden])))` (an emptied shell), a level or `data-needs-git` tag. `:has()` cannot nest,
  so the rule cannot look inside. Set `hidden` on an emptied shell in JS instead (known open minor, run 08 cycle 3).

The correct rule hides the nav with exactly two flat clauses. It has THREE `)` after the last `[hidden]`; the broken one
has four:
`.rd-sheet-nav:not(:has(> .rd-live:not([hidden]), > .hd-ov > :not([hidden])))` followed by `{display:none;}`.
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
