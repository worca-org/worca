---
name: ask-card-app-wiring-mutants
description: Read before planning or reviewing the app.js wiring rows and mutation sweep of a Chat run proposal card (createAskPanel deps, registerChatRunCard), or a card ru
paths: ui/public/ask-panel.mjs, ui/public/app.js, ui/public/chat/run-card.mjs
updated: 2026-11-30T23:39:59.324Z
author: Denislav Prinov
---

**app.js wiring mutants, measured at b7b5be31d (2026-12-01, one scratch copy, one test file per mutant):**
- `openNewPipeline` dep without `askSide?.uncover()` (`app.js:45256`): red in `test/ui-ask-side-shell.test.mjs`
  "where the column covers the page, a topic row and Open in New run … step it aside too". The route to `#new` alone
  does not hide the column.
- `engineRows: () => null` (`:45265`): red in `test/ui-chat-page-app.test.mjs` "a run card's model picker reads
  /api/engines …" (it asserts the `.mdl-st` words). Plans tend to list this line in their wiring rows but forget to
  name its mutant.
- `runStore: null` on `:45271` alone, or on `registerChatRunCard` `:34891` alone: GREEN (equivalent). The controller's
  `storeOf` (`chat/run-card.mjs:1467`) falls back to `entry.ctx.runStore`, and the panel's `cardCtx.runStore` is the
  `:45271` value. Both null: red. The REST fallback cannot rescue it, because the jsdom boot stub's
  `/api/ask/runs/:pid` answer fails the envelope check.
- `chatDeps` dropped: red. Open's click `preventDefault`s and then calls `chatDep('openRunPanel')`, which is a no-op.

**Traps a card plan fell into:**
- `auto: true` is on exactly one workflow object: `AUTO_WORKFLOW_STUB` (`wf_auto`). `rowToTpl` builds stored rows
  from fixed columns. `reloadLane` returns before `loadLane` for `wf_auto` (`ask-panel.mjs:6969`), so a lane never
  holds it. As a result:
  - a client arm `workflow.auto === true` is dead in production. Only a fabricated fixture can kill its mutant: name
    it equivalent;
  - a `workflowId === 'wf_auto'` arm duplicates "no lane, no rows". Pin a lane-null rule with a non-Auto lane that goes
    null (a failed reload), not with an Auto round trip.
- An `<a href="#…">` inside the side column gets the column's step-aside for free: app.js `#ask-side` delegated click
  (`:45340-45343`). Turning it into a `toggleMenu` item (`workflows/menu.mjs`) loses that. The menu is appended to
  `document.body`, and its items are buttons. Route the item through ask-panel `goToPage` (`uncoverSide` →
  `sideActions.uncover`), and the card then uses `sideActions` and needs a real-app row.
- `statusText(m).head` differs from `m.word` only on a plain git run (`ready`: `Ready` vs `Ready to ship`; also
  `Stopped at <step>`). With `prUnknown`, `workMode: 'none'` or `gitChrome: false`, both read `Finished`, so a
  "not m.word" fixture must avoid those.
