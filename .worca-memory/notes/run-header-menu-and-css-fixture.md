---
name: run-header-menu-and-css-fixture
description: Read before planning or testing a split menu (View PR ▾) or any new group in the run page header, in the chat panel or in ui-functional-css rows
paths: ui/public/runs/run-chrome.css, ui/public/runs/running-detail-bar.css, ui/public/chat/chat-run-panel.css, test/ui-functional-css.test.mjs
updated: 2026-12-01T09:38:07.070Z
author: Denislav Prinov
---

Checked at `275ef31d5` (run page restyle 10, refine cycle 2, 2026-12-01). Each item turned a reviewed plan's fix wrong.

**A split menu in a panel row clips on either edge.**
- `openMenu` with a `host` (the `.btn-split`) does no measuring or clamping (`workflows/menu.mjs:124`). CSS places
  the menu: `.btn-split-menu{position:absolute;right:0}` (`scheduled-runs.css:16`), and the PR menu has
  `min-width:260px` (`running-detail-bar.css:144`).
- In the chat panel (`.crp-host{overflow:hidden}`, `.crp .rd-details{overflow-x:hidden}`) a split placed after other
  buttons in a wrapping row fails at 360px both ways:
  - right-aligned, it runs past the left edge;
  - with `left:0`, it runs past the right edge once the split starts beyond about x=100.
- The card's `@container rd-head` flip works only because the slot takes a 100% row there.
- What holds:
  - Anchor the menu to the row itself: the row gets `position:relative`.
  - Only while the menu is open, the slot and the split go static:
    `:is(.rd-pr-slot,.rd-pr-split):has(.rd-pr-menu:not([hidden])){position:static}`.
  - The menu gets `left:0; right:auto; max-width:100%`.
  - The slot must stay positioned at rest for its morph layer.

**`ui-functional-css`'s run-bar fixture is under `.crp`** (`:233-243`, `<div class="crp"><div class="rd">…`). Any new
`.crp …` rule therefore also matches a "full page" row written into that fixture, and the two hosts cannot be told
apart. Give each host its own fixture: a full page with no `.crp`, and a panel shaped as the real DOM. `winning()`
reads top-level rules only, and jsdom matches `:has()`.

**Two rows that pass before any code:**
- Adding a class to the hidden list (`:100`): the global `[hidden]` rule (`shell/self-hosted.css:4`) satisfies it.
- `ui-levels`' per-node loop over a template class that does not exist yet.
- Add an existence assert, or call them guards.
