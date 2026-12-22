---
name: chat-settings-card-route-tests
description: Adding a chat settings-card kind, or testing what Apply/Decline does (gates, failure text, page frames, event turn) on the cards route
paths: ui/routes/chat/thread-cards.mjs, src/core/ask/*-proposal.mjs, src/core/ask/proposal-kinds.mjs, src/core/ask/apply-card.mjs, src/core/ask/card-event-text.mjs, test/ask-api-*card*.test.mjs, test/ask-apply-card.test.mjs
updated: 2026-12-22T06:34:18.510Z
author: Denislav Prinov
---

Found 2026-12-22, when 14 card kinds moved into one table; each row below was a break that stayed green at first. The working
rig is `test/ask-api-card-order.test.mjs` (`CARDS`, `seed`, `press`, `settled`).

**A row that looks as if it pins the guard, and does not:**
- **A card's own 403 cannot be tested over HTTP.** With `WORCA_AGENT_USER` set, the server's general check answers every loopback
  request first (`AGENT_CALLER_BLOCKED`), so deleting the card's `gate` stays green. Call the exported `askCardRoute` with a plain
  `req` (`headers.host: 'localhost'`, `socket.remoteAddress: '127.0.0.1'`) and assert the card's OWN `code`. The same way reaches
  the `_chatOrigin` refusal.
- **A `ghp_` token in a failure text proves nothing about the card's own scrub.** `flipCard` runs `redactAskText` over every failed
  patch. The MCP card's `scrub` also hides long opaque words: use 40 hex characters, which only it masks.
- **The page frames of an Apply (`settings-changed`, `scripts-changed`, `workspaces-changed`) show in no answer and no stored card.**
  Listen on `/ws`. Frames sent inside `apply` go out even when the chat was deleted meanwhile (409 `card vanished`); those in `after`
  (proxy, away) do not. Moving one between the two changes what an open page shows.
- **Double press:** send both presses in one `Promise.all` with no `await` between. An `await` before `busy.add` lets both apply.
- Only a few chat turns run at once. A loop that presses card after card waits for `mod._testing.askJobs` to settle each time, or a
  later card's event turn is refused and the row reads as a missing turn.
- A card that applies writes `settings.json` under HOME: give the file its own HOME, never the real one.

**A new kind needs all of these; a missing one fails without an error in most cases:** its row in `PROPOSAL_KINDS`; its event words
in `CARD_EVENT_TEXTS` (`ui/server.mjs`); its steps in `CARD_STEPS` (the route), with a `gate` when an agent on this machine must not
press it; its type in `src/shared/chat-card-types.mjs`; whether its block may be patched (`PATCHABLE_CARD_TYPES`); its place in
`MOMENT_CARD_TYPES` or `NOT_MOMENT_CARD_TYPES` (`ui/public/chat/moments.mjs`). The mock assistant (`tmEvent`, `engines/mock.mjs`)
answers an unknown kind's event with its general reply.

Text from outside in an event line goes through `eventText` (`card-event-text.mjs`), which clips and flattens first and takes the
`[worca …]` tags out last: a tag written over two lines is whole again once the line break is a blank.
