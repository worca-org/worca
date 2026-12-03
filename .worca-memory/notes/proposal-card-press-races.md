---
name: proposal-card-press-races
description: Read before changing or reviewing the compact run proposal card's press paths (startCard, Shape first, Decline, the sheet's Start) in ui/public/ask-panel.mjs; r
paths: ui/public/ask-panel.mjs, ui/public/chat/run-proposal-card.mjs, ui/public/chat/run-proposal-view.mjs, ui/public/chat/run-proposal-sheet.mjs
updated: 2026-12-03T16:07:07.372Z
author: Denislav Prinov
---

Found by the cycle-1 adversarial review (2026-12-01). The 236 rows of `test/ask-panel-card.test.mjs` and
`test/ui-ask-card.test.mjs` all pass while each of these holds. Each was confirmed with a jsdom probe.

**A side effect placed before startCard's checks.** `shapeUi.commit()` sends the lead PUT to `/api/answerer`.
`startCard` owns the busy, loading and blocker checks (D28), so a commit that runs before it can save a lead on a press
that is then refused.
- The sheet's `onShapeFirst` calls `commit()` with no gate check. A branch-blocked nudge still PUTs the lead the person
  picked in Workflow, and posts 0 runs.
- Safe home for it: inside startCard's `onAccept`, which runs only after every check has passed.

**A deferred press that never re-checks.** `pressShapeFirst` awaits `leadSettled()`, which can take up to 5 s. It then
opens the You lead as menu, or shapes, without re-reading `st.cardBusy` or the gate. Reproduce it like this:
1. Hold the `/api/answerer` GET.
2. Press Shape first.
3. Press Start, so its POST is in flight.
4. Release the GET.

The menu then opens over the starting card and takes the focus from the pressed button, and a pick PUTs the lead. Any
new `await` in a press path needs a busy, gate and `dead` re-check after it.

**Other gaps of the same kind:**
- Decline holds no `cardBusy`, and Start never checks `declining`. A Start pressed while the dismiss POST is out posts
  a run. This was already so at the checkpoint, where Not now never held the card.
- A state frame that lands while a confirmation is open leaves the confirmation live. Cancel then announces
  `Start cancelled.` for a card already Declined. Run again sends a second POST and announces the server's 409.
  `form.local.report` has no `dead` check.
- The compact card's `dispose` does not close the members popover. `form.destroy()` only closes a popover whose trigger
  is inside the hidden form, and the members trigger is on the compact card, so the popover stays open after the frame.
- The compact view puts `loading.lead` into `blocked` for every card. A nudge's plain Start therefore reads
  aria-disabled `Loading…` while the saved lead loads, yet a press posts. That is because startCard checks
  `loading.lead` only for a shaped start.

- `outcome()`'s `accepted` flag is shared by every press. A second Start while the first POST is out returns
  `{busy:true}` and still runs `if (accepted) compact.idle()`: the card reads Start again with no fill, and Decline,
  Advanced and the chips are live mid-start. "2 presses post 1 run" stays green; assert the label after the 2nd press.

**A D31 focus keeper fed by the form's microtask `notify()` steals a click (Chrome only).** A free-text required tag
(`.tag-rule-pick` input, no fixed values) commits on `change`, which Chrome fires INSIDE the focus move of the
person's click. The microtask paint runs before the new element is focused, sees `activeElement === body`, focuses
Start, and Blink then drops the click's focus: the composer never gets it. jsdom fires no change-on-blur, so no jsdom
row can show it, and the keeper's `a !== body` guard survives every jsdom test. Prove a fix with headless Chrome over a
page that imports the module from an http server rooted at the worktree (`file://` module imports fail): type into
the input, click a textarea outside the card, read `document.activeElement`.

**The probe rig, with no worktree edit:**
- Put a `*.test.mjs` file in your own scratch folder. Import
  `<worktree>/test/helpers/ask-card-rig.mjs` and `<worktree>/ui/public/answerer.mjs` by absolute path. The rig exports
  `openWithCard`, `settle`, `cardStart`, `openSheet`, `apiHandler`, `CARD_ID`, `TID` and `MID`.
- Copy the file-local helpers you need from the test file: `answererApi` (with a `hold` promise for the GET), and
  `flipTo`, which pushes an `ask-card` frame at seq 3.
- Run it from the worktree:
  `HOME=<s>/home USERPROFILE=<s>/home WORCA_HOME=<s>/wh TMPDIR=<s>/tmp node --test --test-reporter=spec <s>/probe.test.mjs`.
  It takes about 1 s for 5 probes.

**The rules the cycle-1 fix settled on.** Keep them when you touch a press path.
- **`st.cardBusy` is a Map from card id to a hold token.**
  - `startCard`, and Decline too, take a token. A refusal releases only its own token.
  - The hold otherwise ends in `buildCardNow`, when the card's state changes. It never ends in the card's `dispose`:
    a chat switch prunes and rebuilds the element while the POST is still out.
  - TRAP (reviews of cycles 2 and 3, probed): a card CAN return to `proposed`. `releaseAskCard` (`ui/server.mjs`)
    flips a scheduled card back when its ticket dies or is cancelled or deleted. So "release when a CACHED entry sees
    the state change" misses three paths where the panel never builds the non-proposed state:
    - a chat switch prunes the entry;
    - a hidden browser tab runs no rAF, so `scheduled` and `proposed` frames land in ONE flush (`ask-panel.mjs`
      `scheduleFlush`);
    - an `onHello` resync re-reads the same chat with the cache kept.
    `(hold.done && !cached)` covers only the first; the other two leave `Scheduling…` with every press swallowed. A
    token settled by an ok start must end on ANY later server copy of the block. Killer rows: two frames pushed
    before one `settle`; `ctx.panel.onHello([])` with a snapshot reading `proposed`. Mutation records calling a
    release "equivalent" because "never proposed again" are wrong.
  - A card REBUILT mid-start (chat switch away and back) must paint busy from the live token, and the start's
    refusal must reach the current controller (`st.compactCards.get(id)`): a `report` that returns on the old
    controller's `dead` drops it (cycle 2: the rebuilt card read `Start`, every control live, the 422 never said).
- **Each press keeps its own `{ accepted }` record.** Only the press whose start passed `onAccept` idles the card.
- **Side effects go in `onAccept`, never before `startCard`.** The lead's `commit()` is the case in point.
- **Every `await` in a press path is followed by the same re-check**: busy, the gate, `dead`. See `shapeFirstReady()`.
- **A press that goes ON after a chat switch (a panel-level hold) reads the open chat's state before its first await.**
  `st.threadId`, `st.model` (`requirementsForCard`) and helpers that read them inside a loop (`collectCardExtras`) are
  the OTHER chat's once `loadThread` ran: the run posted without its requirements and the 2nd attachment GET hit the
  new chat (four-line card review cycle 2, a major; the old form's `startCard` had the same shape since the checkpoint
  and also posted the new chat's `askThreadId`). Pin with a held attachment GET, `openChat(ctx, TID2)`, release, then
  assert every GET URL, `askThreadId` and `requirements` (a user row with a `feature` block + `applyFlags({requirements:true})`).
  Equivalent mutants (review cycle 3, probed): dropping the `threadId` argument of a `cardExtras`/`collectCardExtras`
  call made before any await (the default `st.threadId` is read at entry, still the card's chat), and of
  `prefillFromProposal`'s call (its only caller, `pressAdvanced`, drops every outcome on `st.dead`). Only the loop's
  `${threadId}`, the `askThreadId` and the reqs snapshot are live.
- **A focus intent records `at: doc.activeElement` AT THE PRESS, before any await**, and applies only while the
  focus is still there: on body, on a removed node, or inside the old card or its sheet.
  - TRAP (cycle 2, probed): taking `at` in `outcome()` / after `await dismissCard` records wherever the person moved
    DURING the request (the composer), so `a === intent.at` passes and the frame still steals the focus. A row that
    moves the focus only after the POST answered (`:4914`) cannot see it: hold the POST, focus the composer, then
    answer and push the frame.
  - Safari's click and jsdom's `click()` move no focus, so the focus at the press can be the composer.
  - `loadThread` clears the intents on a chat switch.
- **The D31 keeper runs in a `setTimeout(0)`**, after the focus change already under way.

**What fix cycle 2 settled (2026-12-01), and what slice 2 (Undo) breaks:**
- A token records `which` was pressed and `done` once its start (or Decline) went through. A rebuilt card paints the
  live token (`heldBy()`); a dead element's outcome goes to the card shown now only when that card holds the same
  token (`heir`).
- Undo makes a DECLINED card return to proposed. Today `hold.done` on a Decline token is an equivalent mutant (N20
  in mutation-results.md) only because nothing undoes a Decline: the Undo slice must pin "Decline, Undo while the chat
  is away, back: a press posts".
- A late refusal can meet a NEWER hold of the same card (start or Decline out, the card started and cancelled in
  another window, a new start, then the old answer): the own-token checks are live, not equivalent. The rig's
  `rec.runResponse` is ONE promise shared by every POST, so such a row needs a fetch that holds each POST apart.
- The `heir` check `cur.heldBy() === hold` is live too (N07 was wrongly recorded as equivalent, review cycle 3). In
  that interleaving the card shown at the old answer was built BETWEEN the two holds: `heldBy()` is null, and it
  holds the newer token. Without the check the old refusal idles it mid-start (label back, Advanced live, the stale
  409 shown). A POST-count assertion cannot see that, and all 12 `hold:` rows stayed green. Assert the card's look
  after the old answer: aria-busy, Advanced disabled, no error line.
- "An ok start keeps its hold until its frame" had NO row from cycle 1 to cycle 3: making an ok start release its
  token at once (`if (ok) hold.done = true; else …` → `if (false) …`) kept `ask-panel-card` and `ui-ask-card` green.
  Kill row: Start (or the sheet's Start) answers ok, push no frame, press again: 1 POST (the server's 409 hides it).
- The sheet's touch flags are not scope changes: `touchKind` marks `target` for ANY `[data-ask-card-seg]` click, the
  already-selected segment too, so a replay guard built on `mine('target')` drops the card's branch and tags on a
  no-op click (review cycle 3). Compare the sheet's scope with the seed's instead. For `WS_CARD`,
  `holdSecond('/api/branches')` holds the CARD's second member read, not the sheet's: hold `/api/tag-dimensions`.

**A press flag must be cleared when the answer lands, not only on failure (M1 integration, 2026-12-03).** The four-line
card (`chat/run-proposal-card.mjs`) keeps ONE element through every state (`statesInPlace`). `pressDecline` set
`st.declining` and cleared it only on a failed POST, so Decline → Undo brought the card back with every press
swallowed (Start not even aria-disabled). Every slice row built the card already `dismissed`. Any busy flag of an
in-place card is reset where `renderView` takes a non-proposed state; pin it with ONE element: press, push the
answered block, push `proposed`, press again.

**The four-line card (`chat/run-proposal-card.mjs`, Shaper Rebuild M1, 2026-12-03) keeps its press hold in the PANEL.**
`createCardHolds()` lives in ask-panel.mjs (`proposalHolds`, passed as `ctx.cardHolds`); a card built without it makes
its own (unit rigs only, so a unit row cannot see a chat switch: use `test/ui-run-proposal-lines.test.mjs`'s
`openSwitch`/`away` rig with held POSTs). Rules the cycle-2 review settled:
- A rebuilt card paints the live hold and becomes its `owner`; a refusal with no owner is `park`ed and shown on return.
- An ok start ends only on the server's next copy of the card: `serverCopy` runs in `pushServerFrame` (frame text
  names the card id) and in `loadThread` (a resync is a copy), marks the hold `ending`; `settleEnding()` after
  `flushExtra()` calls the card's `ended()`. Needed because a card handed back to `proposed` with the same rev is
  never rebuilt.
- The answered-line branch of `renderView` clears `st.refusal` and `releaseId`s the hold. Each of these four guards
  had a surviving mutant until its own row.
- TRAP (M1 review cycle 2): once a press may outlive its card (no `st.dead` return after an await), every read after
  the await must use press-time values. `ctx.requirementsFor` (searches `st.model`) and `collectCardExtras`
  (`st.threadId` per file) read the chat opened meanwhile: the run started with no requirements, and the second
  attachment 404'd. Snapshot them before the first await.
- The rebuilt card's `ended` (Start or Decline accepted while away, the card handed back to proposed, then come back)
  had no row: dropping `held.ended = ended` or `st.declining = false` in `ended()` stayed green.
