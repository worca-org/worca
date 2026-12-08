---
name: route-retire-hidden-pins
description: Tests that go red when a page or route is retired or turned into an alias (How it works area loop, design docs bans); read before planning a route removal.
paths: ui/public/how-it-works/**, ui/public/app.js, docs/design.md
updated: 2026-12-08T07:15:32.386Z
author: Denislav Prinov
---

Found refining "Designs in the Chat home" (cycle 2, 2026-12-08, `b90ff1f09`). Two reviews missed both.

- **`test/ui-how-it-works-app.test.mjs:26-56` ("every area shows one How it works button") routes EVERY guide area.**
  The areas are `Object.keys(AREA_GUIDES)` and each is reached by `hashOf(area)` (`ROUTE_OF = { runs: 'history' }`,
  otherwise the area name itself). The test then asserts `btn.dataset.howtoArea === area` and `How <Name> works`.
  When an area's address stops being its own page (`#design` became an alias of the Chat home), the button there
  belongs to another area and the loop goes red. The area's own cases further down (`:109-121`) are not the only
  pins. The fix: skip that area in the loop and keep a row that reaches its guide another way. `isDesignRoute`
  (`app.js:42461`) decides which guide `showView` syncs (`:42005`).
- **`test/design-docs.test.mjs` bans words anywhere in `docs/design.md`, `/worca-cc/` among them** (also `Replay`,
  `In Labs`, `with no sound`). A doc line naming a storage key (`worca-cc.chat.designsOpen`) turns it red; plans
  usually describe that file as "pins the flag, gate, pictures and sound sentences only".
- **In a CSS grid whose items are toggled with `hidden`, place every item by hand.** The global rule
  (`shell/self-hosted.css:4`) makes `hidden` `display:none !important`, so a hidden item is not placed and
  auto-placement shifts the rest left: in a `1fr auto 1fr` foot meant to centre one of two alternating buttons, the
  visible one lands in column 1. Give each item `grid-column`. Under a narrow `@container` step, switch to flex,
  because a kept `grid-column` would create implicit columns. Keep the wide rules above the `@container` block: it
  adds no specificity, so the later rule wins.
