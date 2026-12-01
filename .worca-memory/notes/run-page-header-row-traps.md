---
name: run-page-header-row-traps
description: Traps for any change to the run screens' header row (.rd-bar-end, the tool strip, ⋯ runMoreItems) or the state line (.run-state-line): sizing pins, the panel hi
paths: ui/public/runs/runs.html, ui/public/runs/run-chrome.css, ui/public/run-status-card.mjs, ui/public/terminal/terminal-pane.css, ui/public/shape/shape-it.css, ui/public/run-width.mjs
updated: 2026-12-01T06:57:09.216Z
author: Denislav Prinov
---

Checked at `3a45a2f8c` (refining run page restyle 09, the header row, 2026-12-01). The plan had passed planning and
had all of these wrong or missing.

**The bar's buttons**
- A bordered box around the tool icons cannot be 32px high. `tools/button-audit.mjs` `BUTTON_SPEC` checks every
  `.btn` inside `.rd-bar-end` (`mediumIn`) at height 32, with a 6px or 0px corner (CI `verify:run-monitor`,
  `verify:theme`). `shape-it.css:357`, `:359` force the icons to 32×32 at specificity 0,5,0. Under
  `*{box-sizing:border-box}`, a 32px box with a 1px border is 30px inside.
  - Join the icons the way `.btn-split` joins its halves (`scheduled-runs.css:11-13`): each icon keeps the bar's border,
    followers take `margin-left:-1px`, and only the outer corners are rounded.
- The panel hides the strip with `.crp .tool-icons{display:none}` (`terminal-pane.css:95`, 0,2,0). Run-page parts load
  before it. So any `display` set on `:is(.rd,.hd) .rd-bar-end > .tool-icons` (0,3,0) shows the tools in the panel.
- The live Pause and Resume are ONE button, `.rd-pause` (its `data-action` flips). A class tied to Resume must be
  toggled in `paintRdHeader`, after the Pause guard. The saved `.hd-resume` is Resume only, so markup works there.
- `HOOKS` in `test/ui-design-language.test.mjs` (~:120) holds `rd-stop`, `hd-stop`, `rd-pause` and
  `btn-split-more`. A skin property on a selector whose last compound is one of them fails. Colour Stop's glyph on
  `> svg` instead.
- The Overview icon in the strip has no `data-tool-kind`, and Design is hidden with the `hidden` attribute
  (`tool-panel.mjs:541-595`). Key "visible icon" rules and menu items on `[data-tool-kind]:not([hidden])`. Under 760px
  the whole strip is `display:none`, so a layout-visibility check finds nothing.

**jsdom**
- `runScreenNarrow(el)` reads `getBoundingClientRect().width` and is narrow only when `0 < w < 760`. jsdom's 0 reads
  as wide. Stub the root's `getBoundingClientRect` (pattern `test/ui-run-line.test.mjs:643`); a `clientWidth` stub
  does nothing.
- The person chip shows only when `viewer.shared` (`personShown`), which a boot sets once from a shared whoami.
  Rows that assert it belong in `test/ui-attribution.test.mjs` (`whoami: SHARED`). A kind chip exists only on folder
  and no-project runs (`run-kind.mjs:30`).

**The state line's pins**
- `paintStateLine` builds its children once through the `host.__sl` expando, using `replaceChildren` (run-status-card).
  Any helper that adds children must fill that same cache, or the first paint wipes them.
- Tests that read the whole line's text break as soon as it gains a child:
  - `test/ui-one-model.test.mjs` ~:508, ~:551 (three children);
  - `test/ui-history-detail-tabs.test.mjs` ~:2328 (`data-text === textContent`);
  - `test/ui-history-base-check.test.mjs` ~:432;
  - `test/ui-running-detail.test.mjs` ~:2884, ~:2902 (the question link's `aria-label` is `data-text` + ". Go to the
    questions").
  Check the words through `data-text`.
- `test/ui-run-overview-page.test.mjs` ~:884-893 counts the line's `title` writes to count head paints. Keep writing
  `title` on every paint.
- `.run-state-step` uses `white-space:pre` to keep its leading " · ". A new sibling span needs it too.

**The strip and the masks**
- `test/ui-run-page-head.test.mjs` ~:81 and `test/ui-run-overview-page.test.mjs` (~:515, ~:537, ~:928) pin the strip's
  cell lists. `test/parity-visual.test.mjs:53` pins `tools/parity/visual-masks.json` row for row against
  `docs/parity-harness.md`'s table: change both together.
- `node tools/test.mjs --related` picks 306 files for `app.js` and 811 for `parts.json`. List the pins by hand.
