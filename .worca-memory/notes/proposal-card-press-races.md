---
name: proposal-card-press-races
description: Changing the run proposal card: press paths, holds, focus, reloadLane, failure words, popovers in a modal, branch and Scheduled line widths
paths: ui/public/ask-panel.mjs, ui/public/chat/run-proposal*.mjs, ui/public/chat/chat-run-cards.css, ui/public/chat/chat-widgets.css, ui/public/chat/workflow-card.css, ui/public/action-errors.mjs, ui/public/feature-pull/modal.mjs
updated: 2026-12-22T05:53:34.982Z
author: Denislav Prinov
---

236 card rows passed while each of these held (found by jsdom probes).

## Press paths
- **Side effects go in `onAccept`, never before `startCard`'s checks** (busy, loading, blockers, D28): the sheet's `onShapeFirst`
  `commit()` saved the lead on a blocked nudge and posted no run.
- **Every `await` in a press path is followed by busy, gate and `dead` re-checks** (`shapeFirstReady()`): `pressShapeFirst` awaits
  `leadSettled()` (up to 5 s) then opened the menu over a starting card (hold `/api/answerer`, Start, release).
- Decline held no `cardBusy` and Start never checked `declining`. A state frame during an open confirmation leaves it live (Cancel
  announces on a Declined card, Run again double-POSTs; `local.report` lacks `dead`).
- Compact `dispose` closes popovers on the compact card (`form.destroy()` only the hidden form's). The compact view puts
  `loading.lead` in `blocked`, so a nudge's plain Start reads "Loading..." but posts. `outcome()`'s `accepted` is per press (shared, a
  second Start ran `compact.idle()`); only a press that passed `onAccept` idles.
- **A D31 focus keeper fed by microtask `notify()` steals a click in Chrome only** (tag `change` fires inside the click's focus move;
  the keeper's `a !== body` guard survives every jsdom test): prove in headless Chrome (type in the input, click an outside textarea,
  read `activeElement`).

## Holds, focus, chat switch (keep when touching a press path)
- **`st.cardBusy` is Map card id -> hold token.** Start and Decline take one; a refusal releases only its own. Released in
  `buildCardNow` on state change, never `dispose`. The token records `which` and `done`; a rebuilt card paints it (`heldBy()`); a dead
  element's outcome goes to the shown card only if it holds the same token (`heir`).
- TRAP: a card CAN return to `proposed` (`releaseAskCard`, `ui/server.mjs`). "Release when a cached entry sees the change" misses a chat
  switch, a hidden tab (no rAF: `scheduled`+`proposed` in one flush) and `onHello` resync. An ok-start token ends on ANY later server
  copy. Killers: two frames before one `settle`; `panel.onHello([])` with `proposed`.
- A card rebuilt mid-start paints busy from the token and gets the refusal via `st.compactCards.get(id)`. Keep-hold kill: ok Start,
  no frame, press again: 1 POST. Undo returns Declined to proposed (pin Decline, Undo while away, press posts). A late refusal may
  meet a newer hold: assert aria-busy, Advanced disabled, no error line. `rec.runResponse` is one shared promise.
- **A press continuing after a chat switch reads the open chat's state before its first await** (`st.threadId`, `st.model`,
  `collectCardExtras`): pin with a held attachment GET, `openChat(ctx, TID2)`, release, assert URLs, `askThreadId`, `requirements`.
  Dropping the `threadId` arg of `cardExtras`/`collectCardExtras` before any await, or of `prefillFromProposal`, is equivalent.
- **jsdom's `el.click()` never moves the focus.** "After the press the focus is on X" stays green without its guard when X had the
  focus before (the composer after `setQuote`): focus the pressed control first. For `undoAt`, leave the focus on `body`.
- **A focus intent records `at: doc.activeElement` at the press, before any await**, applies only while focus is still there (or
  body/removed/old card/sheet). `loadThread` clears intents.
- The sheet's `touchKind` marks `target` for any `[data-ask-card-seg]` click (selected too): compare sheet vs seed scope. `WS_CARD`:
  `holdSecond('/api/branches')` holds the CARD's read; hold `/api/tag-dimensions` for the sheet.

## Four-line card (`chat/run-proposal-card.mjs`): one element (`statesInPlace`), hold in the PANEL
`createCardHolds()` as `ctx.cardHolds` (a card without it makes its own; use `ui-run-proposal-lines` `openSwitch`/`away` with held
POSTs).
- Clear a press flag when the answer lands, not only on failure (`st.declining`: Decline, Undo swallowed presses): reset where
  `renderView` takes a non-proposed state; pin on ONE element.
- A rebuilt card paints the live hold and becomes `owner`; an ownerless refusal is `park`ed. An ok start ends on the server's next
  copy: `serverCopy` (`pushServerFrame`, `loadThread`) marks `ending`, `settleEnding()` after `flushExtra()` calls `ended()`. The
  answered-line branch clears `st.refusal` and `releaseId`s. Each guard needs a row.
- A press outliving its card snapshots press-time values (`requirementsFor`, per-file `st.threadId`) before the first await.

## reloadLane and failure words
- `reloadLane()` nulls `local.lane` synchronously (`laneSeq` drops all but newest): a handler mid-reload reads `null` and carried state
  (`keep: pinnedEdits(lane)`) is lost. Keep it in `local.pendingKeep` until a lane lands; pin two changes, no tick.
- Failure words: `actionError(what, err)` (`action-errors.mjs`) gives `Could not {what}` + `UNREACHABLE_DETAIL` or `{reason}. Nothing
  was changed; try again.`: no new "Could not reach Worca" sentences. The Schedules page's `act()` also wraps server text
  (`httpError`, `failReason`), so `actionError` only for no-text failures gives two wordings; its 404/409 `NEXT` says "Reload the
  list…" (wrong on a chat line: pass `next`). Page ticket Cancel asks first (`/api/schedules/dependents`), the chat card's asks
  nothing.
- **Probe rig:** scratch `*.test.mjs` importing `<worktree>/test/helpers/ask-card-rig.mjs` (`openWithCard`, `settle`, `cardStart`,
  `openSheet`, `apiHandler`) by absolute path, HOME/WORCA_HOME/TMPDIR in scratch. `openScheduleSheet` writes to the global `document`:
  wrap clicks in `withGlobalDoc` (from `ask-panel-card`).

## A panel popover does not follow a form into a modal
`openPopover` appends outside-composer popovers to `el.sheet` (z 3), so in `createDocumentModal` (z 50) the brief `@` picker opens
UNDER the backdrop and Tab/Escape go to the modal (jsdom green): host it inside the modal wrap, prove with `elementFromPoint`.
`onDocKeydown` already stands down under `modalUp()` (kill at 900px: Escape closes the modal only). A popover inside the modal gets no
Escape: add an `ownsKey` arm before the `!st.open`/`modalUp()`/`[inert]` checks; kill: Escape in the `@` picker closes only it.
`onDocPointerdown` must not exempt `.viewer-modal`. It claims Escape only for a popover, the chats overlay (<1100px) or the moments
card (a team note saying it claims every Escape there is stale).

## Widths in card lines
**Branch line** (614px at 1280, 288 at 390, 257 in the 360 column; mono 12px = 7.2px/char; gaps 4×6 incl. the empty `.ask-rpc-need`
span). Measure short names (`main`, `dev`) too.
- All `flex-shrink:1` shrinks by flex-basis, so a long feature takes the line (`main` -> `i ▾`): the feature gives way first (`flex:1
  1000 auto`, `overflow:hidden`), stops at its tail (`min-width: calc(var(--rpc-tail)*1ch + 1px)`, `branchTail`), the picked line
  `min-width:0`. At 360 a long pick beats the feature tail.
- Sub-pixel loss matters: dropping `flex-shrink:0` on the source/pick host painted `.note-mid-head` ellipsis (`m…in`) with the proof
  green (`SRC_SEEN` compares integer widths). Prove whole with a `Range` width ≤ head rect, plus a screenshot.

**Scheduled line:** time is `flex:none`, only the title gives way; in 360 the line is 291px (~105 for time+title; `.ask-card-sched-text`
`500 12px Poppins`). A char cap isn't a width bound (`SHORT_MAX` 16 / once 17 overflow: `Wed May 26, 09:00`, `Monthly 04:44 +4`):
measure widest strings (`04:44` widest digits) and seed them. Canvas `measureText` after `document.fonts.load` equals DOM; per-glyph
sums are exact. Bounds: once without weekday ≤83.4px; repeat with `SHORT_MAX` 15 ≤100.2px (no `ui-run-proposal-view` rule row changes).
Shorter minute words don't fit.
