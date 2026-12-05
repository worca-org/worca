---
name: panel-card-collapse-rows
description: Writing or reviewing ask-panel rows where two card frames land in one flush, or a rule keyed on a card cache entry field (undoneAt, rev); which frames reach tai
paths: ui/public/ask-panel.mjs, test/ask-panel-card.test.mjs, test/ui-ask-card.test.mjs
updated: 2026-12-05T21:21:30.658Z
author: Denislav Prinov
---

Checked at 1dfb59394 (slice 2 Undo plan, round-2 QA review, 2026-12-01). Each item turned a planned row green on a
live mutant, or let a rule break only in the real app.

**`tailSignature` gates only live-turn `ask-card` frames.** An `ask-message` frame goes through `upsertRow`, which
sets `dirty.structure` (`ui/public/ask-model.mjs:79`). The row is then rebuilt and `cardsAway` calls `buildCard` for
every card, whatever the signature says. Only the live-turn path (`upsertBlock` + `markBlockDirty` → `renderTail`,
`ask-panel.mjs:9144`) returns early on an unchanged signature. A "field dropped from `tailSignature`" mutant therefore
survives every row built on `openLive`/`openStored`. Kill it with `openWithCard` (the turn stays live) plus `ask-card`
frames from `stampFrames(…, { seqStart: 3 })` (`test/helpers/ask-frames.mjs`).

**"In one flush" needs one flush.** `openLive`'s `frameOf` (`test/ask-panel-card.test.mjs:5153`) flushes after EACH
frame, so two `frameOf` calls never collapse. Push with `ctx.panel.pushServerFrame(f)` N times, then `ctx.flush()` once
(the harness raf is manual). `openLive` sends `ask-message` on a `done` row, which drops any `ask-card` frame.

**Press with `.click()` in a stale-card row.** A held compact card has `disabled` on every button. jsdom's `click()`
skips a disabled button, but `dispatchEvent(new Event('click'))` reaches `pressPrimary` on the STALE element and
posts once the hold is released. A reuse-rule mutant then survives. Also assert a new element (`compactCard(ctx) !==
before`), `disabled === false` and no `aria-disabled`.

**A rule reading a cache entry field must be set on BOTH entry writes.** `buildCardNow` writes entries in two places:
the registered builder's (`:8313`, every started proposal and failed-with-run card once app.js `registerChatRunCard`
runs) and the built-in one (`:8362`). makePanel registers nothing, so a makePanel row uses `:8362`, UNLESS its test
file booted app.js earlier: the registry is a module-level Map in `chat/extensions.mjs` that outlives the `?b=` boot.
`test/ui-git-hide-set.test.mjs` boots first (`test/helpers/git-app-boot.mjs:35`), so its makePanel row at `:316-348`
gets the registered builder (refine of the M1 plan, 2026-12-03). Check the file's imports before you call a row a
"built-in builder" row. A field set
only there (plan v2's `undoneAt`) breaks the rule for started cards in the real app only. It dropped the `view-run`
focus intent after Undo → Start. Pin it with a `test/ui-ask-card.test.mjs` row (boots app.js); the started frame
must carry the same field the server's merge keeps. Reading the block from `st.model` instead is unsafe: the model
updates before the flush, while the entry changes at the flush.

**Equivalent:** an intent set after a chat switch (`loadThread` clears intents and prunes entries, `:9326`).

**A run-card rule that reads the chat's run links applies only at the run's next frame** (plan 06 C9, 2026-12-03).
`cardCtx.questionsCarded(ref)` reads `st.model.runLinks()` (the link's `origin`), but an `ask-run-status` frame only
marks `dirty.runLinks`: the cached chat run card is not repainted, and `paintQuestion` runs again only on a run-store
poke. A row that pushes the frame and asserts at once stays green with the frame's `origin` dropped in
`ask-model.mjs` (mutant survived). Push the frame, then `store.poke(runId)` + `ctx.flush()`, then assert
(`test/ui-chat-run-card-carded.test.mjs`).

**An in-place card loses the focus on every live-turn frame (05-3, 2026-12-03).** `renderTail` removes the row's
cards (those with no `textAt`) BEFORE it calls `buildCard`, so a reused element is detached when its
`handle.blockChanged` runs: `document.activeElement` is already `<body>` (jsdom fires no focusout), and `keepFocus`
cannot refocus a control the repaint hid. A card that swaps its controls in place must remember "focus was inside"
from focusin/focusout (relatedTarget outside the root) and focus its new control in a `queueMicrotask` once
`root.isConnected` again (`run-proposal-card.mjs` `focusWithin`/`focusOwn`). Kill row: `openWith` live turn, focus
Decline, push dismissed then proposed `ask-card` frames, assert the same element and the focus on Start.

**A registered card reads the real clock, not makePanel's `now` (chat flow p4t2, 2026-12-05).** The panel's built-in
drawer passes the panel's `now` to the run line; app.js's registered builders (`registerChatRunLine`,
`registerRunProposalCard`) take none, so the line falls back to `Date.now()`. A tick row that registers a builder
(`registerChatRunLine({ controls: {}, runStore })` before `makePanel`, `_resetChatExtensions()` in `finally`) and moves
only the `now` option sees the tick armed but no re-read: stub `Date.now = () => t` for the row and restore it. The
"a registered line arms the panel tick" call (`made.handle.tick` → `ensureRunTick()`) had no row until then: every panel
tick row used the built-in drawer.
