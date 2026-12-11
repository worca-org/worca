---
name: chat-run-card-facts-traps
description: Traps in the chat widget column's run facts (run-card-facts.mjs) and the frames that feed it; read before planning or reviewing a change to how a run's card bes
paths: ui/public/chat/run-card-facts.mjs, ui/public/chat/widgets-column.mjs, ui/public/ask-run-card.mjs
updated: 2026-12-11T06:27:41.512Z
author: Denislav Prinov
---

Found refining "Chat widgets fixes" (2026-12-11, base `095496445`). Each one was in a reviewed plan that read right.

- **`held.terminal` is true for a PAUSED run.** The store's snapshot (`app.js` `askRunSnapshot`, ~:34206) sets
  `terminal: !!r._finished || isTerminalStatus(r.status)`, and `finishRun` marks a paused run `_finished`. A rule
  meant for "ended runs" must test the status against `TERMINAL_RUN_STATUS` (`ask-run-card.mjs:15`), not
  `held.terminal`. A paused run's REST read is never `terminal`, so an "only a read of this ending" rule matches
  nothing for it.
- **The REST read is keyed on the status alone** (`restRun` `forStatus`, `readFor`). A run that ends, is resumed
  (new live id) and ends with the same status is never read again. Today only hello copies with no step rows use the
  read whole; any change that draws more from it must key it on the lineage (`runId|status`).
- **Failed reads and `readFor`.** `readFiles` and `readTasks` set `readFor` even on failure. Keeping it unchanged
  on failure without a timer makes `readTasks`'s own `if (e.readFor !== e.want) readTasks(...)` loop forever, and
  `tasksOf` / `filesOf` refetch on every paint and the 1 s tick. `filesOf`'s `e.timer` is the 400 ms
  `filesSoon` debounce: a retry timer needs its own field.
- **Frames:** `run-pr-changed` fires only when a recorded PR is new or changes URL, state or draft flag; watch and
  check changes are `pr-watch-changed` (`prWatchFrame`, has `pipelineId`). Only `pipelines-changed` from
  `/api/run` and resume carries `settledRunId`, and that id is the LIVE run id; a sequence member's follow names
  the pipeline id only. `pipelines-changed` has ~38 send sites (labels, checkouts, setup): not rare.
- **`restRun` keeps a stale `want`.** It sets `e.want` only when it starts a read (`:145`) and returns early while
  any timer is pending (`:143`); the timer read (`:127-130`) records `readFor = e.want`, the OLD key. A paused run's
  read is non-terminal, so it arms a 30 s timer that holds back the next ending's read. And after a 404
  (`e.snap === null`) a held run is never read again (`:144`). Set the key before the early return; re-read when a
  read lands under a moved key.
- **`TERMINAL_RUN_STATUS` holds `interrupted`** (`ask-run-card.mjs:15`), which the model reads as parked
  (`run-model.mjs:87`). "Ended" for C1/follows is `done`/`stopped`/`error` only.
- **The groups rig answers `/api/ask/runs/<id>` 404 by default** (`test/ui-chat-widgets-groups.test.mjs:103`), and
  its ~11 ended `held(..., moment(7))` fixtures set no `run.settled`. Any rule that words an unsettled ended run
  differently (Finishing, no actions) turns them red (`:671` first): give the fixtures `settled: true`.
- **jsdom measures 0.** Any "fit to content" code that writes an attribute before checking the measure breaks
  `test/ui-chat-widgets-column.test.mjs` "relayout with nothing changed fetches and writes nothing"; the column
  (`createChatWidgets`) has no measure dep to inject.
