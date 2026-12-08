---
name: design-start-browser-walk
description: Testing Your designs on the Chat home (the design start page is gone): where the browser walk lives, and the shared-app jsdom leak of the open list
paths: test/ui-chat-home-app.test.mjs, test/ui-how-it-works-app.test.mjs, test/ui-design-route.test.mjs, ui/public/chat/home.mjs, ui/public/chat/home-features.mjs, ui/public/design/designs-grid.mjs
updated: 2026-12-08T09:31:58.201Z
author: Denislav Prinov
---

**The design start page is gone** (designs in the chat home, 2026-12-08). `#design`, `#chat/new/design` and
`#chat/new/design/all` are aliases of the Chat home (the address then reads `#chat`); `.dz-start-in-chat` and
`[data-view="design"]` no longer exist. The headless-Chrome walk of Your designs (selectors, seeding, the stored open
state) is in [[cdp-proofs-read-real-home]]; the old start-page walk of this note is obsolete.

**Shared-app jsdom trap: the open list leaks from row to row** (cost p3t1 a red row it could not fix; fixed in p4t1).
- Your designs' open state lives in the feature block's MEMORY as well as in `localStorage`
  `worca-cc.chat.designsOpen`. A shared-app file's `fresh()` clears storage only, so the list stays open for every
  later row of the file.
- A row opens it without saying so: a format send that routes to `#design/d_x` (a made-up id fails `DESIGN_ID`, the
  route falls through to the `#design` alias, which calls `showDesign({ designs: true })`), and a tile whose design
  read answers AFTER a `finally` closed the list (the D12 arm of `openDesignChat` reopens it).
- Symptom: a later row's "closed: the tab asks nothing" reads `1 !== 0`, and only in the whole file.
- Fix in the row: pick Design and close the list first when the row needs it closed (`closeDesigns(doc)` in
  `test/ui-chat-home-app.test.mjs`); `await ctx.settle(6)` a tile read inside the `try`, before the `finally` closes it.
  A valid 12-hex id with an answer for its read also avoids the alias.
- Such a leak can also hide a lost pin: with this row red, the app.js lines `chatHome?.pushDesignFrame(msg)` and
  `chatHome?.onHello()` had no live row. Mutate them again after fixing a leak.

**Alias rows must route once.** `test/ui-how-it-works-app.test.mjs`'s `ctx.go()` routes twice (hash then show), so a
mutant that reinstates the old `new/design` branch in app.js `isDesignRoute` survived a row built on it. Boot with the
hash (`boot({ hash: 'chat/new/design' })`) and assert the hash and what one route paints (the shown guide).
