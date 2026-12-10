---
name: chat-outside-run-sources
description: Which runs carry outside (tracker / forge) text and which chat tools return it; read before changing the chat's C2 "read outside" mark or any run-trust rule.
paths: src/shared/chat-run-start.mjs, src/core/ask/tools.mjs, src/core/ask/turn.mjs, ui/routes/chat/run-events.mjs
updated: 2026-12-10T19:15:31.985Z
author: Denislav Prinov
---

Checked 2026-12-10 at f09e97fcd. The task text that led to it had three of these wrong.

**`pipelines.source_type` is not the whole story.**
- Values: only `prompt`, `markdown`, `plugin`, `github`, `azure`. They are written once at insert (not in the upsert's
  update list), and `resolveTaskInput` throws on anything else. Automations write the forge name (`automations.mjs:1318`).
- `plugin` is NOT always tracker text. A Requirements start with `reportTo` (`src/core/requirements/start.mjs:164`)
  stores `source_type='plugin'` with the same `source_ref` shape, but its task is the person's spec
  (`run-harness.mjs:1746-1758`). The row cannot tell the two apart.
- Outside text inside a `prompt` row:
  - Watch PR fix runs: `started_by='pr-watch'`. The prompt quotes review comments and CI logs (`buildFixTask`).
  - Rerun copies the original's `prompt` into a new `prompt` row and sets `rerun_of` (`ui/public/run-rerun.mjs:28`).
  - Conflict resolve runs are rounds (`branch.roundOf.pipelineId`) and embed the original task
    (`base-conflicts.mjs` `resolveTaskText`).
- `rowToState` maps none of `source_type`/`source_ref`: read the raw row (`findPipelineRowById`, `SELECT *`).

**Chat tools that return a run's text** (`src/core/ask/tools.mjs`):
- `get_run`, and also `track_run`: it returns the full `shapeRun(row)`, the redacted `prompt` included, not only a title.
- `get_run_progress`, `read_run_artifact`, `get_run_diff`, `list_diff_comments` (diff `lineText` and `context`).
- `get_run_progress`, `read_run_artifact` and `list_run_artifacts` take `runId || id`; the others take `id`.
  A check on `input.id` alone misses the first three.
- Titles only: `list_runs`, `list_running_actions`, `list_schedules`/`get_schedule` (request prompt capped at 280).
- No run text: `get_run_checkout` (action labels, paths, branches), `list_run_artifacts`, `show_files`, `get_away_mode`.

**Run-event wakes** run with `noMcp: true` (`ui/routes/chat/run-events.mjs` `runStarter`), so the woken turn reads no
tools. Its text (title, question lines, failure message) is the only way the run's words get in. A wake can still be
dropped after the follower fires (gates, answered meanwhile, no model), so judge right before `start(...)`.

**Where the rule lives now** (built 2026-12-10): `src/shared/chat-run-start.mjs` (`RUN_READER_TOOLS`, `runReaderId`,
`runRowFromOutside`), the DB side in `src/core/ask/outside-runs.mjs` (`runFromOutside`, `chatReadOutside`,
`markIfRunFromOutside`). Every "read outside before" verdict (server `outsideBefore`, tool-deps `startVerdict`, the
widget press) must call `chatReadOutside`, never the two-argument `threadReadOutside`, or stored run reads are missed.

**Pinning a line inside `runStarter` after its gates** (cost a mutation cycle): a row with `chat.replyToRuns` off never
reaches `runStarter`, because the follower's `startRunEventTurn` refuses first (`{ skipped: 'setting' }`). So "moved
above the first `gateOf`" stays green there. Use the deferred wake of `test/ask-api-run-wake.test.mjs`: `busy(thread)`,
emit the event, `release()`, turn the switch off, then `mod._testing.drainAskDeferred(threadId)`: the starter's own
gate drops it.
