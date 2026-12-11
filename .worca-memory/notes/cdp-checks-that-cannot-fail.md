---
name: cdp-checks-that-cannot-fail
description: Writing or reviewing a geometry check in a tools/verify-*-cdp.mjs proof: two measurements that read as proof but pass whatever the page draws
paths: tools/verify-*-cdp.mjs, test/verify-*-cdp.test.mjs
updated: 2026-12-11T15:03:20.395Z
author: Denislav Prinov
---

Found reviewing the chat widgets "tighter cards" proof (2026-12-11, `tools/verify-chat-layout-cdp.mjs` stackChecks and
the board-3 gallery). Both were probed in headless Chrome with a `--dump-dom` page.

**A pseudo-element's box computed from its own `left`/`top` is arithmetic, not a measurement.**
`getComputedStyle(el, '::before').left` returns the px written in the rule (`30px`, `-15px`) whatever the containing
block is. A check that adds those to the host card's padding box (`card.l + border + left`) passes even when the card
lost `position:relative` and the line is drawn against another ancestor (probe: the check said x=40, the line was at
x=30, y off by the column's padding). Same for dots on a head's `::before/::after` if the head became positioned.
Such a check proves only the CSS numbers against the real card gap. To measure the drawn box, use CDP (below) or
sample pixels; otherwise call the check what it is and keep the containing-block pins in jsdom
(`test/ui-chat-widgets-css.test.mjs` shadow-fit row: docked card `position:relative`).

**The CDP route that measures a `::before`, probed in Chrome `--headless=new` (2026-12-11, hairline plan).** It needs no
`DOM.enable`. Both of these work:
- `DOM.getDocument({ depth: -1, pierce: true })`, then `DOM.querySelector` the host's parent. Walk the returned tree to
  the host: each element node carries `pseudoElements: [{ pseudoType: 'before'|'after', nodeId }]`. Then call
  `DOM.getBoxModel({ nodeId })`. `model.border` is the drawn quad (8 numbers; take the min and max of x and y).
- `Runtime.evaluate` the host WITHOUT `returnByValue`, so you get an `objectId`. Then `DOM.describeNode({ objectId,
  depth: 0 })` gives `node.pseudoElements[].backendNodeId`, and `DOM.getBoxModel({ backendNodeId })` gives the same quad.

A pseudo with `content:none`, or a host that is `display:none`, has no `pseudoElements` entry: that is a real "not
drawn" reading. `document.elementFromPoint` on the line answered the PARENT when the pseudo had `pointer-events:none`;
without it, the answer is the host. Before mixing box-model coordinates with `getBoundingClientRect` or
`elementFromPoint`, compare the two (the proof's `domVsRect`, at most 0.5).
- **They agree on a scrolled column too** (hairline run, 2026-12-11): `DOM.getBoxModel` quads are viewport
  coordinates after `col.scrollTop` moves. The working precedent is `hairlines()` / `lineHits()` in
  `tools/verify-chat-layout-cdp.mjs`.
- **Trap: the proof's widget column overflows its 900px window.** With the seed's two run groups and two loose cards,
  the line above the last loose card is about 950px down at scroll 0, and `elementFromPoint` there answers null. A hit
  check must bring each holder to the column's middle (`col.scrollTop += r.top - (c.top + col.clientHeight / 2)`),
  `settle`, measure the box again, press it, then put the scroll back.

**`scrollWidth === clientWidth` on a `flex:none` item is always true.** A `flex:none` span is sized to its own
max-content, so it never overflows itself; the parent `.chat-run-file-name` has no `overflow` clip. Probe: tail
`scrollWidth` 214 = `clientWidth` 214 while its right edge stood 154px past its 60px parent. A "the tail is wholly
visible" check must compare the tail's `right` with the row's (or the name's) content right edge, and should also show
the head did give way (`head.scrollWidth > head.clientWidth`).
