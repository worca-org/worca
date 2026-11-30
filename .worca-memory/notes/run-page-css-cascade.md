---
name: run-page-css-cascade
description: Cascade traps for any stylesheet that restyles the run page's kept hooks (.rd-sheet, .rd-kv, the strip cells, .link-btn) — rules that silently lose to later par
paths: ui/public/runs/run-overview.css, ui/public/runs/run-card.css, ui/public/shape/shape-it.css, ui/public/runs/tags-and-labels.css, ui/public/parts.json
updated: 2026-11-30T19:10:59.829Z
author: Denislav Prinov
---

Checked at `960769979` (run page restyle 05, refine, 2026-11-30). A plan that had passed reading assumed a
`.rov`-scoped override of the run page's hooks "just works". jsdom has no layout, so every one of these stays green
in the tests and breaks only in a browser.

- **The 960px split.** `run-card.css:13-18`, inside `@container rd (min-width: 960px)`, turns
  `.rd-glance:not([data-shaper-wait]) > .rd-sheet:has(> .rd-sheet-nav > :is(…, .hd-ov:not(:empty)))` into a 7:3 grid
  (specificity 0,7,0). A saved run's nav almost always holds a non-empty `.hd-ov`, so any new single-column layout of
  `.rd-sheet`'s children is gridded on a wide page. Override it in the same container query with at least that
  specificity, keeping `:not([data-shaper-wait])` so Shaper's wait hide (`shape-it.css:386`) still wins. Do not edit
  run-card.css: `test/ui-plan-panel.test.mjs:142-158` pins that block. The split also sets `align-items:center`
  (`:15`): an override that only resets `display:flex` leaves every card shrunk to its content and centred, and the
  strip (`.rd-kv` is an inline-size container) collapses to 2px (review of run 05, 2026-11-30, Chrome at 1100px).
  Reset `align-items:stretch` in the same rule.
- **Part order.** In `parts.json`, `runs/*` (≈index 88) loads BEFORE `scheduled-runs.css` (`.btn-split`),
  `ui-levels/interface-mode.css` (`.link-btn{padding:0;font:inherit;font-weight:600}`), `runs/tags-and-labels.css`
  and `shape/shape-it.css` (`.rd-kv*`, `:371-382`). An equal-specificity override in a run-page part LOSES:
  - `.rd-kv{display:flex}` (0,1,0) vs the empty hide `.rd-kv:not(:has(> .rd-kv-row:not([hidden]))){display:none}`
    (0,3,0): a `display:grid` must be (0,2,0)-(0,3,0), or it also beats the hide and an empty strip shows.
  - `.rd-kv-row:not([hidden]) ~ .rd-kv-row{border-top}` is (0,3,0); `.rd-kv-v > .btn-sm.btn-quiet:first-child
    {margin-inline-start:-11px}` (shape-it.css:380, 0,4,0) hits the Group cell's only button, `.rd-group-add`.
- **Shaper's facts are a `dl.rd-kv` too** (`shape/run-facts.mjs:51`, `[data-fact]` rows), rendered in `.hd-ov` inside
  `.rd-sheet-nav`. A `.rov .rd-kv-row` selector restyles them; anchor on the strip itself (`.rov-strip > .rd-kv-row`).
- **The facts' controls are nested.** Labels: `dd > div.rd-labels (flex) > chips, span.rd-labels-none (--ink-3),
  button.rd-labels-edit`; saved Tags: `dd > div.rd-cost-row (flex) > … span.hd-tags > (span.rd-kv-none,
  button.hd-tags-edit)`; Group: `dd.rd-group-line > button.rd-group-add`. A "control at the right of the dd's row"
  layout needs `display:contents` on `.rd-labels`, `.rd-cost-row` and `.hd-tags`, not only on `.hd-tags`.
- **Bordered boxes inside a card shell.** With a new class in `SURFACE_SPEC.cards`, the audit's nested-border rule
  (`tools/button-audit.mjs:139-144`, over `div, section, article, li, fieldset`) flags these four-side boxes of the
  Overview's undrawn blocks: `.issue`, `.hd-ov-verdict`, `.hd-ov-wt`, `.hd-ov-card`, `.hd-cl-card`, `.hd-cl-form`,
  `.rd-ov-state`, `.shape-cl-cycle`. The audit's `bordered()` (`:113`) counts a `border-color:transparent` side, so
  a switch-off must be `border:0`. The base boxes of `.rd-ov-state` (`running-detail-tab.css:65`) and
  `.shape-cl-cycle` (`shape-it.css:426`) load AFTER the run-page parts: a switch-off needs (0,2,0), never `:where()`.
  Today the findings, checklists and skills sit in `.hd-ov-below` (`buildHdOverview`), not the nav's `.hd-ov`: key
  switch-offs on the block's own class, never on a container.
- **A fact value can be a bare text node.** Project's `dd.rd-page-meta` starts with one (`paintPageHead`, app.js
  ~:40013), and a text node takes no margin. So the plan's "every value part takes an 18px top margin" put the project
  name ON its label in Chrome (implementing run 05, 2026-11-30). The implementer's replacement, `padding-top:18px` on
  the strip's `dd` plus `margin-top:-18px; margin-left:auto` on each control, holds ONLY for one-line values (review
  of run 05 rejected it):
  - Wrapped chips (6 labels in a 274px cell) push the control onto its own flex line, and the -18px lays it over the
    last chip line, covering a chip's × button.
  - Grid rows stretch to the tallest cell, and the `dd`'s one flex line stretches with `align-items:center`, so a short
    value floats to mid-cell, ~40px under its label. It needs `align-content:flex-start`.
  - The 1px-gap hairlines on a `--line` ground show a solid grey block under a part-filled last row: `auto-fit` keeps a
    track that row 1 fills.
  Probe each cell shape, never only one-line values: write `readStyleCss()` to a scratch `style.css`, rewriting font
  urls to `file://`, and build `.rd > .rd-glance > .rd-sheet.rov` with a non-empty nav at 1100 and 600px. The cells:
  Project as a bare text node, Labels with 6 chips, saved Tags, Group with `.rd-group-add.btn-sm.btn-quiet` as the
  `dd`'s FIRST child (the run 05 probe put a span before it, so `shape-it.css:380` never applied), and 5 cells in total.
  Read the rects in a `setTimeout` and screenshot. The value's top must be ≥ the `dt` bottom, no control rect may
  overlap a chip, and the control's middle must equal the row's middle.
- The group page shares `.rd-sheet`, `.rd-sheet-head`, `.rd-head-acts`, `.rd-route` and a `dl.rd-kv`
  (`run-page-head.mjs:65`, `group-page.mjs:457`, `:586`): every new rule on those hooks needs a run-page-only class.
