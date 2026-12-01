---
name: chat-answered-line-rebuild
description: Read before giving a Chat card's answered one-line state (scheduled, failed, declined) a focus target, an error line or a value that changes while its state hol
paths: ui/public/ask-panel.mjs, ui/public/chat/run-proposal-lines.mjs
updated: 2026-12-01T03:50:22.851Z
author: Denislav Prinov
---

Probed in jsdom on 2026-12-01 (compact proposal card review, checkpoint b7b5be31d plus the cycle-1 diff). Neither
trap shows in the card's own tests, which build one line and never send a second frame.

**A typeless card that is not `proposed` and not a run card is rebuilt on every reconcile.** `buildCardNow`
(`ui/public/ask-panel.mjs`) returns the cached element only for typed cards, run cards (`isProgress`) and
`state === 'proposed'`. A `scheduled`, `failed` (no runId) or `dismissed` line is built again each time
`renderTranscript` runs. Its `cardsAway` check calls `buildCard`, and the new element is not in the row, so the row
rebuilds too. Any unrelated new row in the chat triggers it, for example a follower notice of another run.
- An error line written under the Scheduled line is gone after the rebuild. An answer that lands after it is written
  into the detached element, but it is still announced.
- A focus put on Edit or on the Declined line falls to `<body>`.
- The cache rule dates from before the compact card. It became a defect once the lines got focus targets (D22).
- Probe: push the scheduled block at seq 3 and an `ask-done`, then focus `[data-ask-card-edit]`. Push an
  `ask-message` holding a new system row. The line element is replaced, and `activeElement` is BODY.

**`tailSignature` reads a card's id, state, type, runId and error only.** An `ask-card` frame that changes only
`sentence` or `scheduledFor` (`flipCard` after an Edit PATCH, sent while a turn of that chat is live) repaints
nothing, so the line keeps the old time. With no live turn `flipCard` broadcasts `ask-message`, and the row repaints.
Probe both frame types.

Rig: a scratch `*.test.mjs` that imports `<worktree>/test/helpers/ask-card-rig.mjs` by absolute path (see
[[proposal-card-press-races]]).
