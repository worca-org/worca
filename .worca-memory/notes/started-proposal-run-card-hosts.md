---
name: started-proposal-run-card-hosts
description: Read before changing how a started Chat run proposal renders (run card head, state word) or before writing a test that asserts it.
paths: ui/public/chat/run-card.mjs, ui/public/ask-panel.mjs, ui/public/run-status-card.mjs, ui/public/ask-run-card.mjs
updated: 2026-12-03T14:41:44.718Z
author: Denislav Prinov
---

**Superseded on the shaper-rebuild branch (plan 05 slice 05-3, 2026-12-03).** While the run-proposal builder is
registered (`registerChatCard(RUN_PROPOSAL_BUILDER, …)`), `registeredCardBuilder` routes EVERY state of a plain
proposal (`isPlainRunProposal`) to `chat/run-proposal-card.mjs` before `isProgressBlock` is asked: a started,
failed-with-run, dismissed, superseded or scheduled card is one `.rpc-line` in the same `.rpc-card` element
(`handle.statesInPlace`, `blockChanged`). Only track_run, Requirements, PR-fix and shaped cards still reach
`registerChatRunCard`. The server also posts no "Run started" row any more. The section below holds for those
cards, and for plain proposals only where the run-proposal builder is not registered.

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
  (`test/ui-ask-card.test.mjs`). A bare `makePanel` row never sees that head.
- Cheaper fix, no app boot: call `registerChatRunCard({ runStore: <fake>, tickMs: 0 })` (`chat/run-card.mjs`) BEFORE
  `makePanel`, and reset it with `_resetChatExtensions()` (`chat/extensions.mjs`). The panel then renders `.chat-rc`
  (`test/ui-chat-run-card-feed.test.mjs:733-750`). A plan's 1.21.0 stored-card fixtures (slice 2 v2, 2026-12-01)
  asserted the fallback `.ask-rc` for started and failed-with-runId blocks instead. That was a fit review major.
- A research lane misread this as "the side panel uses ask-run-card.mjs". The team note line "Ask sheet
  `ask-run-card.mjs`" is about the jsdom fallback, not the app.

**`paintRunStatus(host, m, { lead: false })` drops the step as well as the word.** With `lead` false the detail is
`statusSplit(m).rest`, which removes the head AND, for a working run, the step (`run-status-card.mjs:170`). That is
right on the run pages, whose header state line shows `head · step`. On a chat card whose head shows only the word, the
step is lost. To show the word once and keep the step, hide only the dot and the word, and keep `statusText(m).detail`.
`statusText(m).head` (what `.run-status-word` shows) is not `m.word`: a round line reads `Running`. `RUN_STATES` has no
`Running` and no `Done`.

**The title and a run link show twice in the real app, outside the card** (checked at b7b5be31d, 2026-12-01).
- Every card start appends a system row, `Run started: "<title>"`, whose notice block has `href: '#running/<runId>'`
  (`ui/server.mjs:3635-3640`). `ask-panel.mjs` `buildNotice` draws it right under the run card with an "open" link;
  only `quiet` notices are hidden.
- The follower (`src/core/ask/follow.mjs:87-113`) adds waiting, paused and finished rows, and the server adds a
  resumed row (`ui/server.mjs:5638-5643`). Each carries the title and a link to the runId it was posted with.
- A "title once / one run link" claim must fold these rows on the client, because channels and the model read them,
  or say they stay. A real-app row whose fake server posts no system row passes either way.

**`kindOf` (`chat/run-card.mjs:448-452`) says 'Shaping' only from a LIVE snapshot** (`s.shaping && !s.shaping.approved`).
- It is empty on the first paint (`update(null)`), after approval, and after a reload (the REST snapshot has no
  `shaping`).
- `curRow` (a group) appears only after the lazy group load.
- A head rule keyed on `kindWord`/`curRow` therefore misclassifies shaped and feature cards. Key it on the block
  (`card.shape`).
- `card.shape` misses a NUDGE card started with Shape first. The server flips only `{ state: 'started', runId }`
  (`ui/server.mjs:3616`) and writes the shape to `shape_plans`, which the browser never reads, so no block field says
  the run was shaped. Client signals for such a run: `s.shaper` (from `withShaper`, once `ctx.shaperCard`'s GET lands,
  `chat/run-card.mjs:1514-1536`) and `fm` (the feature-card model, `:1268`). Exclude `fm || s.shaping || s.shaper` too.
  Plan review cycle 3, 2026-12-01.
- Even `fm || s.shaping || s.shaper` misses such a run that never split into a feature, once the server no longer holds
  its entry (restart, eviction): `GET /api/ask/runs/:id` adds `state.shaping` only from a feature row at idx 1
  (`ui/routes/chat/ask.mjs:184`), and `shaperCard` answers null (404) with no live entry and no feature
  (`src/core/shape/features.mjs:1026`). Probed 2026-12-01 (impl review): the card took the proposal head
  (`● Paused · {title} · View run`) for an interrupted `wf_shape` run, for good, not as a first-paint flash. The REST
  snapshot still carries `stepper.template.id === 'wf_shape'`: key on that as well.
- Do not add a `word` option to `paintRunStatus` by plain destructuring. It already declares
  `const { head, dot, word, … } = host.__rs` (`run-status-card.mjs:157`), so `{ word }` in its parameter list is a
  redeclaration SyntaxError. Write it as `{ word: showWord = true }`.
