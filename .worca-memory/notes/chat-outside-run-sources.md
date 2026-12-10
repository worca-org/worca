---
name: chat-outside-run-sources
description: Which runs carry outside (tracker / forge) text and which chat tools return it; read before changing the chat's C2 "read outside" mark or any run-trust rule.
paths: src/shared/chat-run-start.mjs, src/core/ask/tools.mjs, src/core/ask/turn.mjs, ui/routes/chat/run-events.mjs
updated: 2026-12-10T20:08:11.680Z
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
  - Conflict resolve runs embed the DIRECT parent's `prompt` (`base-conflicts.mjs` `resolveTaskText`), but their
    `branch.roundOf.pipelineId` is `roundOrigin(parent)`, i.e. ROUND 1, not the parent
    (`ui/routes/runs/checkout-and-actions.mjs:593`). Only `branch.resolves.runId` names the parent. A resolve of a
    Watch PR fix round therefore holds forge text while roundOf points at the person's origin run.
- Delete (`pipeline-delete.mjs` `purgePipeline`) NULLs `started_by` and `prompt` but keeps `source_type` and
  `rerun_of`: a rerun of a DELETED Watch PR run no longer links to a `pr-watch` row.
- A stored tool block's `input` is the full object only up to 2,048 JSON chars (`events.mjs` `clipJson`); past that it is
  `{ _truncated: true, preview }`, so a stored-reply check that reads `input.id` sees nothing. Helper (sub-agent) tool
  calls are never stored as `kind:'tool'` blocks, only as clipped lines in the agent block's `log`.
- `rowToState` maps none of `source_type`/`source_ref`: read the raw row (`findPipelineRowById`, `SELECT *`).

**Chat tools that return a run's text** (`src/core/ask/tools.mjs`):
- `get_run`, and also `track_run`: it returns the full `shapeRun(row)`, the redacted `prompt` included, not only a title.
- `get_run_progress`, `read_run_artifact`, `get_run_diff`, `list_diff_comments` (diff `lineText` and `context`).
- `get_run_progress`, `read_run_artifact` and `list_run_artifacts` take `runId || id`; the others take `id`.
  A check on `input.id` alone misses the first three.
- Titles only: `list_runs`, `list_people`, `list_run_artifacts`, `get_away_mode`.
- NOT titles only (corrected 2026-12-10 by the reach audit; an earlier version of this note said so):
  - `get_run_checkout` and `list_running_actions` return the run's Actions instances WITH `tail` (up to 40 lines x 400
    chars of the checkout's process output, `actions/registry.mjs` `_writeStateFile`; `ask/actions-deps.mjs`).
  - `show_files` copies a run artifact's or run-folder file's full TEXT into a chat attachment
    (`ask/show-files.mjs` `addAttachment({ text })`); `read_attachment` then returns it. A runArtifacts copy records no
    run origin.
  - `list_schedule_activity` / `get_schedule` notices carry a scheduled run's error text (`ended with an error:
    ${detail}`, `scheduler.mjs` `recordOutcome`), tickets carry `failReason`, requests the tracker `source.title`.
  - `open_worktree({ runId })` + `git diff/log/show` reads the run's diff and commit messages (refused in woken turns).

**Run-event wakes** run with `noMcp: true`, but that drops only REGISTRY MCP servers and skills (`ui/server.mjs`
`resolveAskMcp`/`resolveAskSkills` guards). Worca's own tools still run, limited to `RUN_EVENT_TOOLS_ALLOWED`
(`src/core/ask/run-events.mjs`): `get_run`, `get_run_diff`, `get_run_progress`, `read_run_artifact`, `get_run_checkout`,
`show_files`, `read_attachment` and more. So a woken turn CAN read run text through tools, and `AskTurn._onToolSeen`
judges those calls like any turn's. A wake can still be dropped after the follower fires (gates, answered meanwhile, no
model), so judge the wake's own text right before `start(...)`. Sequence wakes (`sequence-stopped`/`-ended`) carry no
`pipelineId`.

**Where the rule lives now** (built 2026-12-10): `src/shared/chat-run-start.mjs` (`RUN_READER_TOOLS`, `runReaderId`,
`RUN_COPY_TOOLS` + `runReaderIds` for `show_files`' run ids, `runRowFromOutside` following `rerun_of`, `roundOf` and
`resolves`; a stored run read whose input was clipped counts), the DB side in `src/core/ask/outside-runs.mjs` (`runFromOutside`, `chatReadOutside`,
`markIfRunFromOutside`). Every "read outside before" verdict (server `outsideBefore`, tool-deps `startVerdict`, the
widget press) must call `chatReadOutside`, never the two-argument `threadReadOutside`, or stored run reads are missed.

**Pinning a line inside `runStarter` after its gates** (cost a mutation cycle): a row with `chat.replyToRuns` off never
reaches `runStarter`, because the follower's `startRunEventTurn` refuses first (`{ skipped: 'setting' }`). So "moved
above the first `gateOf`" stays green there. Use the deferred wake of `test/ask-api-run-wake.test.mjs`: `busy(thread)`,
emit the event, `release()`, turn the switch off, then `mod._testing.drainAskDeferred(threadId)`: the starter's own
gate drops it.
Moving that mark to just AFTER `await start(...)` is an equivalent mutant: `startAskTurn` returns synchronously after
queuing `turn.run()` (no I/O can interleave), and a woken turn's cards are held for origin `event` before `readOutside`
is read (`runStartVerdict`). Do not demand a row for it.

**Reach of a "run reader" rule** (review 2026-12-10, both blocking): list two-step reads too (`show_files` copies the
text, `read_attachment` returns it), and walk EVERY lineage link that copies a task (`rerun_of`, `roundOf`, AND
`branch.resolves.runId`), not only the ones the plan names.
- A run built from another run's plan (propose_run `plan: {artifact: {run}}`, every `fromRun` sequence member) stores
  `pipelines.plan_ref` = `{from:'run', run, path, …}` (`artifacts.mjs` writeState, `run-plan.mjs` `planRefOf`): its task
  IS that run's plan, so `plan_ref.run` is a lineage link too. Unfollowed by `runLinks` ON PURPOSE: the plan of record
  lists it under "Not outside on their own" (agent-written text); review cycle 2 kept it minor. Re-open only by a decision.
  A follow-up run after a merge (`run-changes.mjs` `startFrom`) stores no link at all.
- An id parser must coerce exactly as the tool does. `show-files.mjs` resolves `String(f.runId)` / `String(a.runId || '')`
  (no `typeof` check), so `runId: ["abcd1234"]` resolves the run (`String(['x']) === 'x'`) while a parser taking only
  strings and numbers returns nothing (probed). `tools.mjs` handlers using `str()` drop arrays instead. Nothing enforces
  the inputSchema (rpc-server checks only that `arguments` is an object).
- ...and it must never throw (review cycle 3, probed). `String({"toString":"x"})` (a JSON object with its own
  non-function `toString`) throws. A stored-reply judgement runs at EVERY turn start (`startAskTurn`'s `outsideBefore`
  sits inside its try, then 500), and on the widget press (no catch). So one stored block answers 500 to every later
  message of that chat. Live, `events.mjs:703` swallows the throw and the mark is skipped. Coerce each item inside its
  own `try`, and pin a mixed list (a good id plus a hostile one) that must not throw.
