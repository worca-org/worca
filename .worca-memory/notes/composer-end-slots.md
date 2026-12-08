---
name: composer-end-slots
description: The chat composer's two end slots (lent vs add-on) and how to pin a flyout's placement mode in jsdom; read before testing or moving a control in the composer's
paths: ui/public/ask-panel.mjs, ui/public/chat/design-format.mjs, ui/public/side-flyout.mjs, test/ui-chat-home-app.test.mjs, test/ui-chat-design-format.test.mjs
updated: 2026-12-08T07:45:26.127Z
author: Denislav Prinov
---

**The bottom row has TWO end slots after the model button** (designs in the chat home, p1t2, 2026-12-08):
- `[data-ask-composer-ext-end]` (`el.extEndSlot`): owned by `setComposerExt`, which empties it on every clear. A design
  CHAT lends its gear here (`endNodes`). Lent titles become tips and are given back.
- `[data-chat-composer-end]` (`el.addonEndSlot`, `addonCtx.endEl`): a composer add-on's own nodes (the Chat home
  format's gear). `setComposerExt` never touches it. The add-on calls `ctx.refit()` after each add and drop (hide when
  empty, tip its titled buttons, `fitBar`). The tips are never given back.
- `ctx.endEl` is a GETTER. In `design-format.mjs`, `call(name)` only invokes function members, so read `ctx.endEl`
  directly.
- **Trap (cost one cycle):** a Chat home design send routes to `#design/<id>`. That chat mounts its OWN gear in
  `[data-ask-composer-ext-end]`, so "no `.dz-set` on the page after the send" is false. Scope the check to
  `[data-chat-composer-end]` or the lead row.

**A flyout's `mode` CAN be pinned in jsdom.** The plan said only the CDP right-edge check catches a lost
`mode: 'up-end'`. That is wrong. `placeFlyout` (`side-flyout.mjs`) reads `trigger.getBoundingClientRect()` and
`menu.offsetWidth`. Stub both before the click:
- `btn.getBoundingClientRect = () => ({ left: 600, right: 632, top: 700, bottom: 732, width: 32, height: 32 })`;
- `Object.defineProperty(pop, 'offsetWidth', { get: () => 264 })`.
Then `pop.style.left` reads `368px` with up-end and `600px` with `up` (jsdom's `innerWidth` is 1024, so nothing is
clamped). Pinned in `test/ui-chat-home-app.test.mjs`, the first gear test.
