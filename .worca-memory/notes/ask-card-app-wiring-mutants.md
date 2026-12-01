---
name: ask-card-app-wiring-mutants
description: Read before planning or reviewing the app.js wiring rows and mutation sweep of a Chat run proposal card (createAskPanel deps, registerChatRunCard), a card rule
paths: ui/public/ask-panel.mjs, ui/public/app.js, ui/public/chat/run-card.mjs
updated: 2026-12-01T12:16:39.494Z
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

**Kill rows that another guard masks (QA plan review, compact card v5, 2026-12-01; all read at b7b5be31d):**
- A project or workspace card's `local.branchGate` starts as `{ status: 'loading' }` at build (`ask-panel.mjs:6255`).
  So `branchState()` answers `loading, blocked` until the branch list lands (`:6710`). Any row of the form "a press
  before X lands posts nothing" on such a card is refused by the branch gate, whatever X's own check does. Pin a
  non-branch loading check on a No project card, where `branchState()` returns `none`.
- `syncBranchGate` writes `local.branchBlocked` and then calls `refreshStartGate()` on every path (`:6734-6751`). A
  "read the cached flag instead of a fresh `branchState()`" mutant is therefore equivalent, except for data only the
  fresh read carries.
- jsdom has no `Element.prototype.animate` and no `matchMedia`, so the panel's `motionOk()` (`:815`) answers true. A new
  Web Animations call throws in every jsdom row that reaches it. Use the house guard `typeof el.animate === 'function'`
  (`chat/home-flip.mjs:45`).
- Every `buildCardForm` build re-reads its options with `loadCardOptions({ fresh: true })` (`:7029`). A second form
  instance (a sheet) adds GETs to every pinned request count.
- The makePanel rig's `confirm` is `async () => true` (`test/helpers/ask-panel-harness.mjs:78`). A row that only counts
  the request after a confirm stays green with the confirm deleted: record the argument.

**Fix-cycle survivors that cost a review cycle (compact card, review round 3, 2026-12-01):**
- **A guard with several arms gets a row for its first arm only.** The sheet seed replay's `scopeMine` guards the project
  branch, the workspace default and member branches, and the card's tags (`ask-panel.mjs` `replay()`). Only the project
  arm had a row. Dropping `&& !scopeMine` from the workspace or the tag line stayed green. Mutate each arm on its own.
- **A failure row matching `· .+Nothing was changed` cannot catch a dropped server reason.** The fallback reason fills
  the `.+`. Assert the server's own words (R-ux-4).
- **Several role reviewers each list R-qa-8 survivors.** The fix cycle took one review's list. The other's row (the
  role-mode `Your role` label of Shape first's menu) stayed unpinned, and the disposition still said "fixed". Build the
  mutation record from the union of every review's list.

**Rows that cannot see what they claim (Decline/Undo plan v2 QA review, 2026-12-01, read at 1dfb59394):**
- `tailSignature` gates only the live-turn `ask-card` path (`renderTail`, `ask-panel.mjs:9144`). Every `ask-message`
  frame goes through `upsertRow`, which sets `dirty.structure` (`ask-model.mjs:79`) and rebuilds through `buildCardNow`
  whatever the signature says. A signature mutant therefore survives every `ask-message`/reconnect row. To kill it, use
  `openWithCard`, two `ask-card` frames, then ONE flush (`flipTo` flushes after each frame).
- A per-entry field that `applyFocusIntent` compares must also sit on the REGISTERED builder's entry (`:8313`, kept by
  the `:8300` reuse branch). In the real app that entry is the chat run card for every started proposal. `makePanel`
  registers no builder, so only a `test/ui-ask-card.test.mjs` row sees a field missing there.
- G1 answers 403 `AGENT_CALLER_BLOCKED` to paths that do not exist yet. An agent-caller row for a NEW route is
  therefore green at the checkpoint. End it with a `withToken` call that expects 200.
