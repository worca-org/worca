---
name: ask-panel-popover-under-modal
description: Before re-hosting an Ask panel form (run proposal card, any card with @ or chip popovers) inside a body-level modal, or before writing an Escape exemption for o
paths: ui/public/ask-panel.mjs, ui/public/feature-pull/modal.mjs
updated: 2026-11-30T23:10:12.831Z
author: Denislav Prinov
---

**Panel popovers do not follow a form into a modal** (checked at b7b5be31d, 2026-11-30).
- `openPopover` (`ask-panel.mjs` ~:2857) appends every popover whose trigger is outside the composer to the panel's
  conversation column (`el.sheet`), as `.ask-pop{position:absolute;z-index:3}` (`chat/workflow-card.css:151`).
- A form moved into `createDocumentModal` (`feature-pull/modal.mjs`, `div.viewer-modal`, fixed, inset 0, z 50) still opens
  its popovers there. Example: the run card's brief `@` picker (`openAtPopover`).
- Three things then go wrong:
  - the popover renders UNDER the modal's backdrop;
  - the modal's Tab trap (`!wrap.contains(at)`) pulls the focus out of it;
  - Escape goes to the modal's `guardModal` (close, or "Discard changes?"), not to the popover.
- jsdom has no stacking, so a jsdom "type @ and pick a file" row stays green. Host such popovers inside the modal wrap,
  and prove it in Chrome with `elementFromPoint` at the popover's first row.

**`onDocKeydown` already stands down under any modal.** `ownsKey` returns false while
`.viewer-modal:not(.hidden), .guide-layer` is shown (`modalUp()`, ~:2781). It claims Escape only while a panel popover,
the chats overlay (below 1100 px) or the moments card is open. The team note line "`ownsKey` claims every Escape below
1100 px" is stale.
- A new "stand down while a dialog is open / the target is inside the sheet" exemption is an equivalent mutant.
- Its kill row:
  1. At 900 px, open the chats overlay, then open the modal.
  2. Press Escape inside the modal.
  3. Assert the modal closed and the overlay is still open.
- `onDocKeydown` never touches `location.hash`, and `makePanel` has no router, so a "hash unchanged" assertion there pins nothing.

**Trap: a popover re-hosted INSIDE the modal has no Escape at all** (plan v2 assumed "it closes on its own Escape";
round-2 QA blocked on it, 2026-12-01).
- `onPopKeydown` (~:2834) handles only arrows, Home/End, Enter/Space; the `@` picker relies on `onDocKeydown` for
  Escape (comment ~:6208). Under the modal `ownsKey` returns false (`modalUp()`), so Escape reaches `guardModal`'s
  bubble listener: "Discard changes?" (typing `@` already touched the form) or a closed sheet.
- Fix: one `ownsKey` arm before the `!st.open` / `modalUp()` / `[inert]` checks for an open `st.popover` whose trigger
  is inside the modal; `onDocKeydown`'s `preventDefault` then makes the guard stand down (`modal-guard.mjs:87-93`
  returns on `defaultPrevented`). Mutant: drop the arm; kill row: Escape in the `@` picker closes only it.
- `onDocPointerdown` (~:2809) exempts `.viewer-modal`, so a press elsewhere inside the modal does not close such a
  popover either: drop that exemption for it.
