---
name: started-proposal-run-card-hosts
description: Read before changing how a started Chat run proposal renders (run card head, state word) or before writing a test that asserts it.
paths: ui/public/chat/run-card.mjs, ui/public/ask-panel.mjs, ui/public/run-status-card.mjs, ui/public/ask-run-card.mjs
updated: 2026-11-30T22:21:07.525Z
author: Denislav Prinov
---

**Which card a started proposal is depends on the host, and jsdom differs from the real app** (checked at b7b5be31d,
2026-12-01).
- In the real app, `app.js:34891` calls `registerChatRunCard`, so `registeredCardBuilder` (`ask-panel.mjs:7486`)
  renders every started proposal through the chat run card (`chat/run-card.mjs` `createChatRunCard`, `.chat-rc`), on
  the Chat page and in the side column alike. This holds because `isProgressBlock` treats a typeless `started` block,
  or a `failed` block with a `runId`, as a progress block.
- `makePanel` (`test/helpers/ask-panel-harness.mjs`) registers nothing. There, `buildCardNow` falls back to
  `buildProgressCard`, and with it the OLD `ask-run-card.mjs` card ("Pipeline run" kicker, "Open run"), through
  ask-panel's own `progressIdent` (`:7717`).
- So a test of the chat run card's head needs `test/ui-chat-run-card.test.mjs` (the unit) plus a real-app boot row
  (`test/ui-ask-card.test.mjs`). A `makePanel` row never sees that head.
- A research lane misread this as "the side panel uses ask-run-card.mjs". The team note line "Ask sheet
  `ask-run-card.mjs`" is about the jsdom fallback, not the app.

**`paintRunStatus(host, m, { lead: false })` drops the step as well as the word.** With `lead` false the detail is
`statusSplit(m).rest`, which removes the head AND, for a working run, the step (`run-status-card.mjs:170`). That is
right on the run pages, whose header state line shows `head · step`. On a chat card whose head shows only the word, the
step is lost. To show the word once and keep the step, hide only the dot and the word, and keep `statusText(m).detail`.
`statusText(m).head` (what `.run-status-word` shows) is not `m.word`: a round line reads `Running`. `RUN_STATES` has no
`Running` and no `Done`.
