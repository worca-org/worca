---
name: chat-reconcile-head-of-line
description: Changing or reviewing how conversation-bridge posts, edits and retires buttons in Discord or Slack: one failing part must not block later ones, and an older edi
paths: src/core/chat/conversation-bridge.mjs, src/core/chat/card-render.mjs, plugins/*-chat/channel/worker.mjs
updated: 2026-12-28T07:39:36.925Z
author: Denislav Prinov
---

## One failing part blocks every later part
The freeform Discord bridge's `reconcileOnce` walks messages in order and awaits `send()` with no per-part catch.
A part that fails every time therefore throws first on every pass, and the thread gets no more replies at all.
Examples are an edit of a message someone deleted in Discord (the worker throws 'channel or message not found' on a
404), a 403, or a message that fails `isValidMessage`.

This survived a plan that was replayed and mutation-swept over two refine cycles. Those checks only exercised
transient failures (case 17 rethrows and retries), never a permanent one. Found in implementation review cycle 1,
2026-11-01.

How to check: for any new delivery or reconcile loop, inject a permanent rejection for one part (a fake send that
rejects one messageId's edit). Then assert that a LATER message still arrives. The loop should tell permanent errors
(not found, forbidden, invalid) apart from transient ones (network, 429). A 404 on an edit should post the part as a
new message.

## An older edit can land last, with buttons that are retired
Three review cycles on 2026-12-28 (header, then its dead buttons, then the run card). The Discord worker sleeps as long as a 429 asks
(`withRetryLadder`), but the host gives up after 15 s (`sendMessage`). The next round edits again with new buttons and retires
the old ones; then the first edit lands and the post shows only retired buttons.
- `deliverAll` skips a part whose `shownState` is unchanged, so `reconcile()` on a dead press draws nothing and every later press fails
  the same way. A dead press must force a redraw: `refreshHeader` for a header, a cleared `shownState` for a card.
- A fix for one kind of post (header, card, live status) has to be checked for the others.
- Probe: hold the first PATCH of a stubbed `fetch` past the host's limit, let the second one through, release the first, press twice: the
  number of PATCH calls must grow.

## A Discord edit keeps only the first 2000 characters
The worker sends `splitText(text, 2000)[0]` for an edit; Slack, Teams and Telegram post the rest as further messages. Anything a button
agrees to stands directly under the first line, and no button is offered when it does not fit (`startsFromPost`).
