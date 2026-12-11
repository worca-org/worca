---
name: cdp-checks-that-cannot-fail
description: Writing or reviewing a geometry check in a tools/verify-*-cdp.mjs proof: two measurements that read as proof but pass whatever the page draws
paths: tools/verify-*-cdp.mjs, test/verify-*-cdp.test.mjs
updated: 2026-12-11T12:48:30.774Z
author: Denislav Prinov
---

Found reviewing the chat widgets "tighter cards" proof (2026-12-11, `tools/verify-chat-layout-cdp.mjs` stackChecks and
the board-3 gallery). Both were probed in headless Chrome with a `--dump-dom` page.

**A pseudo-element's box computed from its own `left`/`top` is arithmetic, not a measurement.**
`getComputedStyle(el, '::before').left` returns the px written in the rule (`30px`, `-15px`) whatever the containing
block is. A check that adds those to the host card's padding box (`card.l + border + left`) passes even when the card
lost `position:relative` and the line is drawn against another ancestor (probe: the check said x=40, the line was at
x=30, y off by the column's padding). Same for dots on a head's `::before/::after` if the head became positioned.
Such a check proves only the CSS numbers against the real card gap. To measure the drawn box, use CDP
`DOM.getDocument({pierce:true})` / `DOM.describeNode` for the pseudo node and `DOM.getBoxModel` on its `nodeId`, or
sample pixels; otherwise call the check what it is and keep the containing-block pins in jsdom
(`test/ui-chat-widgets-css.test.mjs` shadow-fit row: docked card `position:relative`; `test/ui-chat-run-cards-css.test.mjs`
"the tie": head not positioned).

**`scrollWidth === clientWidth` on a `flex:none` item is always true.** A `flex:none` span is sized to its own
max-content, so it never overflows itself; the parent `.chat-run-file-name` has no `overflow` clip. Probe: tail
`scrollWidth` 214 = `clientWidth` 214 while its right edge stood 154px past its 60px parent. A "the tail is wholly
visible" check must compare the tail's `right` with the row's (or the name's) content right edge, and should also show
the head did give way (`head.scrollWidth > head.clientWidth`).
