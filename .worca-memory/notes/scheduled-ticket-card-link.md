---
name: scheduled-ticket-card-link
description: Read before changing which fired scheduler ticket may start a run linked to a chat card, or any guard keyed on a ticket's card link (ui/server.mjs startRunHandl
paths: ui/server.mjs, src/core/scheduler.mjs, src/core/ask/proposal.mjs
updated: 2026-12-01T09:47:58.264Z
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
- The card check is doubled: once before the awaits (~2864) and again before launch (~3608). Dropping either equality
  alone is caught by the other, so it is equivalent. Dropping both still survived all 108 server card/schedule tests at
  cycle 5. A refusal row needs a fake fired ticket of ANOTHER series: `mod.invokeStartRun(body, { ticket: { id,
  scheduleId: 'sch_0badbeef', runAt } })` must answer 409 and add no `mod.runs` entry.
- Older race, still open: two schedule POSTs for one proposed card (`Promise.all` of a `repeat` and a `scheduledFor`)
  both answer 202. The card is left with `runId` T and `scheduleId` S: `scheduleRequest` never re-checks the card, and
  the once flip keeps `scheduleId`.
