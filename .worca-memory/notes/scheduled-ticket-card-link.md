---
name: scheduled-ticket-card-link
description: Read before changing which fired scheduler ticket may start a run linked to a chat card, or any guard keyed on a ticket's card link (ui/server.mjs startRunHandl
paths: ui/server.mjs, src/core/scheduler.mjs, src/core/ask/proposal.mjs, src/core/run-sequence*.mjs, ui/routes/runs/run-sequences.mjs
updated: 2026-12-05T00:32:15.822Z
author: Denislav Prinov
---

**A series ticket's card link lives only in its request body.** `materializeNext` and `runScheduleNow`
(`src/core/scheduler.mjs`) build series tickets without `askThreadId`/`askCardId`. Only a once ticket made by
`scheduleRequest` has them as columns (`ticket.askCardId`). The schedule row has the columns, and the stored
`request` carries `askThreadId`/`askCardId` for both kinds.

Any guard that tests `ticket.askCardId` therefore skips every card-made series. Until 2026-12-01 that did no harm,
because every run of a card-made series was a 409 `card is scheduled`: the card check accepted only
`block.runId === ticket.id`, and a series card has `runId: null`.

The compact-card run's G6 fix added `ownSeries` (a fired ticket whose `scheduleId` equals the card's). That made the
`fireTicket` refusal "a Chat-card ticket whose preset now resolves to Permissive" (D9 / R-sec-2,
`ticket.askCardId && …`) miss series runs. Then `cardGuardrails` read the preset's `permissive` as a pick made on the
card. A probe proved it: a series run started on Permissive, while the once ticket was refused. It was a critical in
review cycle 4.

How to apply:
- Read the card link as `ticket.askCardId || body.askCardId` (body = the ticket's request) in every fire-time guard.
  Fixed that way at `fireTicket` (cycle 5). Each arm has its own row in `test/scheduler-presets.test.mjs`: "a ticket
  from an Ask card never fires on Permissive…" pins the column arm (its fixture keeps the link in the column only; a
  real once ticket has it in both), and "a series from an Ask card never fires on Permissive either…" pins the body
  arm, for both Run now and the timed fire.
- When widening the card-ownership check, list every guard keyed on the card link and run its series twin.
- The card check is doubled: once before the awaits (~2864) and again before launch (~3608). Dropping both still
  survived all 108 server card/schedule tests at cycle 5. A refusal row needs a fake fired ticket of ANOTHER series:
  `mod.invokeStartRun(body, { ticket: { id, scheduleId: 'sch_0badbeef', runAt } })` must answer 409 and add no
  `mod.runs` entry.
- Only the FIRST check's equality is equivalent (the re-check still refuses; only the error text differs: `card is
  scheduled` vs `card is no longer proposed (scheduled)`). The RE-CHECK's series arm is the only guard for a card
  moved DURING the awaits. Hold that window with no product seam: `runs.set(runId, entry)` (~3598) runs right before
  the re-check, so wrap `mod.runs.set` and, for the fired ticket's id, `deleteSchedule(A)` + `updateCardBlock(…,
  {state:'scheduled', scheduleId:'sch_0b0b0b0b'})` inside the wrapper; `_testing.fireTicket(t)` must answer
  `ok:false`. Forcing the arm `true` made it `ok:true` (cycle 5 probe).
- Open (cycle 5, probed): a series DELETED in that window releases the card to `proposed`, and the re-check's
  `proposed` arm lets the deleted series' run launch (card stays proposed, can be started again). A fire that reads
  the card only after the delete passes the first check as a plain proposed start and flips the card to `started`
  (same code at the checkpoint).
- Guardrails asymmetry (D9): with no preset, a Permissive PICKED on the card fires on Permissive (`permissiveCardNote`
  treats a sent set as a pick); with a preset the same pick is kept in `presetOverrides` and `fireTicket` refuses
  every fire with "the run preset … now resolves to Permissive", though scheduling answered 202.
- Older race, still open: two schedule POSTs for one proposed card (`Promise.all` of a `repeat` and a `scheduledFor`)
  both answer 202. The card is left with `runId` T and `scheduleId` S: `scheduleRequest` never re-checks the card, and
  the once flip keeps `scheduleId`.

**Run-sequence member tickets have NO card link at all, by design (plan 04 S16: a card links one ticket).**
`createRunSequence` (`src/core/run-sequences.mjs`) writes neither column nor body `askCardId`. So every card-only
guard in `startRunHandler` skips them: `cardGuardrails`'s "a card start never runs a Permissive it did not pick"
(`proposal.mjs`), `cardEngineRefusal`, the `askLink` block. Probed in the M3 review (laneB1, 2026-12-04): a sequence
card naming no guardrails, on an install whose default (`store_meta` `guardrails:default`) is `permissive`, ran member 1
on `permissive`, where a plain card start runs `normal`. A sequence door must resolve those values at CREATE and store
them in each member's request. Also: fired tickets skip `checkRunOverlay` and the key:value tag rule
(`!internal`, `tagExempt`), so a door that stores a request without POST /api/run's checks runs it unchecked.

**A start-door refusal keyed on how a stored card LOOKS also refuses that card's own fired ticket** (M5 review cycle 2,
2026-12-05). A fired once ticket re-enters `startRunHandler` with the card link, so any new `if (<card predicate>)
return 409` placed before `ownScheduledCard` fails tickets the person scheduled earlier. Seen: the old-Shaper refusal
`closedProposal(card)` (shape or `nudge`). Dev-era `nudge` was only advisory, and its card's Schedule… posted a PLAIN
request (no `shape`, `wf_default`), so the 08-5 migration rightly left the ticket open. After the upgrade, the timed
fire and Run now failed with "card is from an earlier version of Worca", and `releaseAskCard` put the card back to
`proposed`.
- Gate such checks on a fresh press: `!ownScheduledCard && …`, or `state === 'proposed'`. Renderers keyed on the same
  predicate (`chat/card-render.mjs`, `chat/moments.mjs`) must exempt `scheduled` as they exempt `started`.
- Kill row: build the card plain, schedule it once, then add the field to the stored block (`ask_messages.blocks` JSON),
  then `POST /api/schedules/<ticket>/run-now`. Expect the ticket to fire and the card to read `started`.
