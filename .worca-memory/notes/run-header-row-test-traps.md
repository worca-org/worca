---
name: run-header-row-test-traps
description: Testing the run page's header row, ⋯ menu and state line (run page restyle 09 on): jsdom value forms, fixture arms the plan's rows assume, equivalent chip-order
paths: test/ui-running-detail.test.mjs, test/ui-functional-css.test.mjs, test/ui-attribution.test.mjs, test/ui-history-detail-tabs.test.mjs, ui/public/runs/run-chrome.css, ui/public/run-status-card.mjs
updated: 2026-12-01T10:44:17.135Z
author: Denislav Prinov
---

Found implementing run page restyle 09 (the header row, 2026-12-01). Each cost a cycle or contradicted the plan.

**`winning()` in `test/ui-functional-css.test.mjs` reads jsdom's normalised value, not the source text.**
- A corner written `0` (the source must say `0`, `ui-design-language:34`) reads back `0px`; `gap:0` reads `0px`.
- `flex:none` reads `0 0 auto`. Assert the value and `winning(el, p).by` (which rule won), e.g. Stop's
  `flex:none` by `.rd-stop,.hd-stop`, not by `.btn-danger`.
- A shorthand holding `var()` (`border-left:1px solid var(--line)`, `.btn`'s `border:`) reads `''` under every
  longhand: write single-value properties and read them by the name the rule writes.

**The state line's `textContent` holds the facts and chips since run 09.** `stateLineParts` builds five children
(dot, word, step, facts, chips). A check of the state words reads `line.dataset.text` (word + step + reason only);
`title` is data-text plus the facts. A `textContent === data-text` row stays true only for a line painted with no
facts (the unit rows in `ui-one-model`).

**⋯ menu rows (`runMoreItems`).**
- The tools are listed only while `runScreenNarrow(root)`; jsdom reads 0 (wide). Stub
  `root.getBoundingClientRect = () => ({ width: 700, … })` on `#run-detail > .rd` / `#hist-detail .hd`.
- Close a `toggleMenu` menu by clicking its anchor again. Removing `body > .wfv-menu` by hand leaves menu.mjs's
  `current` set, so the next anchor click CLOSES instead of opening.
- The live ⋯ lists Save as preset only once `GET /api/pipelines/<pid>/setup` answers a truthy `setup`. The
  shared app's default body hides it, so a row expecting "Save as preset, Rerun, |, Away…" needs an arm
  (`ctx.box.setup` in `ui-running-detail`'s `bootRunning`).
- Selecting a tool item clicks the strip's icon; tool-panel.mjs's document listener then opens the kind. In a row,
  count the click with a listener on the icon that calls `stopPropagation()`, so no panel opens.

**Equivalent mutants, do not chase:** the person chip's `prepend` → `append` (both hosts). Live, `paintRdHeader` writes
the person and then re-appends the kind chip on every paint. Saved, every path that repaints the person also repaints
the glance after it (`hdSyncPr` ends with `paintHdGlance`), except Create PR's success
(`paintHdHeaderMeta` after `patchHistoryPr`). Only a git run reaches that, and a git run has no kind chip.

**What the run 09 review's mutation sweep left green (2026-12-01, 41 of 45 killed).** Pin these when a header slice
touches them; plans' Tests lists name only the live twin and the behaviour rows:
- **The saved twin's markup class.** `btn-danger` back on `.hd-stop` stayed green: the C1 row checks `.rd-stop` only,
  and `ui-functional-css` builds its own fixture. Every class a slice changes on BOTH bars (`.rd-*` / `.hd-*`) needs a
  row per screen. The saved bar's row is the `HD_BAR_ORDER` test in `ui-history-detail-tabs`.
- **Layout-only declarations the plan names.** `.run-state-facts{white-space:pre}` and `.run-state-chips:empty{display:none}`
  stayed green. Add a `winning()` row for each declaration the plan gives a reason for.
- **A cut order cannot be pinned by `flex-shrink` values.** `winning()` reads the declared value, not which span loses
  first. See the Chrome-measured trap in [[run-page-header-row-traps]].
- **Run 10's review (2026-12-01): the plan's Tests list skipped Look-table lines, and the implementer's "every style
  declaration killed" claim was wrong for three.** `align-items:center` on the group (full page and panel) matters:
  a `.rd-head-note` in a `display:flex` group without it sits 8px above the button labels. Mutate EVERY declaration
  of the Look table, not just the plan's row list.
- **`winning()` is blind to `:hover`** (jsdom `matches(':hover')` is false). A hover arm such as the busy
  `:is(.rd-head-acts,.rd-bar-result) > .rd-head-btn[aria-disabled="true"]:hover` needs a CSS-text row, or a helper
  that strips `:hover` before `matches()`.

**Fixtures that silently show another run (implementing run 10, 2026-12-01).** Each passed its boot, then asserted on
the wrong state with no error:
- `ui-running-detail` mints `P1`, `R1`, `P2` per test (`mintIds()` → `app.uid`, `:37`). A module-level row
  `const X = { ...HISTORY_ROW, id: P1, … }` keeps the id of module load, so the History row matches no run: a
  not-merged-back row painted "Ready to ship · not in the base branch yet" with a pending PR slot. Build such rows in a
  function called inside the test, and assert the state line's `data-text` first.
- A saved run that failed has status `'error'`, not `'failed'` (`run-model.mjs:148` maps `error` → `failed`).
  `saved({ status: 'failed' })` in `ui-run-overview-page` reads "Stopped" and shows no Report.
