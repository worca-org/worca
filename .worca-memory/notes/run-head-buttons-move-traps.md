---
name: run-head-buttons-move-traps
description: Traps when moving the run page's head buttons or PR control (run-head.mjs renderHeadButtons/placeHeadActs, .rd-head-acts, .rd-pr-slot) to another host such as t
paths: ui/public/run-head.mjs, ui/public/runs/runs.html, ui/public/runs/run-chrome.css, ui/public/runs/running-detail-bar.css
updated: 2026-12-01T09:12:52.177Z
author: Denislav Prinov
---

Checked at `275ef31d5` (refining run page restyle 10, 2026-12-01). The input plan had each of these wrong or missing.

**The head model**
- `try-note` (a failed setup, "Checked out") is built by `note()` with NO `group`. Every other Try it item has
  `group: 'try'`. A filter on `group === 'try'` misses it, and so does `withBranchActs`' no-PR conflict filter today.
- Branch buttons are not all `after`. `publish`, `base-update`, `base-recheck`, `how-to-merge`, `merge-local` and
  `discard-folder` sit in `before`; `link-remote`, `base-terminal` and `apply-folder` sit in `after`. `report` and
  `ship` are only ever `after`. `push` is a cta state, never an item.
- `renderHeadButtons` spreads `head.before` and `head.after` unguarded: a head missing either throws.

**Hosts**
- `placeHeadActs` reads only `acts.hidden`. A group with no button is hidden and sent home to `.rd-sheet-head`, so
  `paintRunHead`'s `is-bare` toggle (`acts.parentNode !== home`) reads "not bare" there. The Where card hides the
  empty head anyway (`run-overview.css`, the `:not(:has(> .rd-head-acts:not([hidden]) .btn…))` rule).
- `paintRunHead`'s and `headHandlers`' `screen` is the saved page's `.hd-glance`, and the header lies outside it.
  Find header nodes from `screen.closest('.rd, .hd')`. Pin that on the SAVED page: live, `screen` is the `.rd`, so a
  glance-scoped mutant stays green.
- Rules scoped to the old host do not follow the buttons. The Try it busy look is
  `.rd-head-acts > .rd-head-btn[aria-disabled="true"]`. The narrow flips of the PR menu and of `.rd-tip` live in
  `@container rd-head`. `.rd-head-acts > .rd-pr-slot{min-width:0}` sets the slot's shrink. The label ellipsis covers
  only a `[data-rd-cta]` that is the slot's direct child, never the split's View PR.
- The View PR ▾ menu is 260px and right-aligned (`.btn-split-menu{right:0}`). From a control at the left of the chat
  panel it opens past the edge, and `.crp .rd-details{overflow-x:hidden}` cuts it.
- `.rd-bar-end > *{flex:none;white-space:nowrap}` is (0,1,0): a new bar child that must shrink needs (0,2,0). Moved
  out of `.rd-bar-end`, it has no display rule at all.
- `paintPrCta` and `renderHeadButtons` set no `btn-sm`. Base `.btn` is already 32px, which is what
  `tools/button-audit.mjs` checks under `.rd-bar-end`. The bar's shape-it size list reaches only direct children of
  the listed groups.

**Pins that move with the buttons** (beyond the obvious `.rd-head-acts` selectors)
- `RD_BAR_ORDER` (`ui-running-detail`) and `HD_BAR_ORDER` (`ui-history-detail-tabs`) count hidden bar children too.
- `ui-run-overview-page` (the Where card's head structure, a saved `[data-rd-cta]`) and the `is-bare` rows:
  `ui-running-detail`, `ui-history-detail-tabs`, `ui-history-base-check`, `ui-run-line-page`.
- `ui-report-run` ("the header has no report button") matches on `textContent`. The head's button reads "Report" with
  title "Report this run", so it stays green even when Report is in the header.
