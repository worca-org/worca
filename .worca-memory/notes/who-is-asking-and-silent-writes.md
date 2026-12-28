---
name: who-is-asking-and-silent-writes
description: Read before code needs "the person of this request" without an argument, writes a one-time record into store_meta, removes a key or a box from the settings, or
paths: src/core/billing.mjs, src/core/settings.mjs, src/core/db.mjs, src/core/migrations/**, ui/server/settings.mjs, ui/public/chat-settings-view.mjs, src/core/chat/conversation*.mjs, ui/server/run-start*.mjs, ui/server/run-sequences.mjs, ui/server/schedules.mjs, src/shared/run-presets.mjs
updated: 2026-12-28T06:52:53.619Z
author: Denislav Prinov
---

Found 2026-12-27 while checking plan 1 of the new chat at `6046c9b88`, by reading.

- **`currentBillTo()` is not "the person of this request".** `withBillTo` wraps every request, chat turn and run, but
  `normalizeBillTo` (`src/core/billing.mjs`) keeps only e-mail addresses in small letters and `local`. A sign-in name without
  an `@` (a header identity such as `mila`) reads as null, so a per-person lookup falls back to the server's value without a
  word. Use `currentPerson()` / `currentCaller()` of the same file: they keep the plain name and its source.
- **A new `withBillTo(name, fn)` without `{ caller }` drops the source**, unless the name is the one already at work, and
  `currentPerson()` then answers nobody: the work runs with the server's rows, no error. Pass
  `{ caller: { name, source } }` wherever a stored starter (`started_by`, `started_by_source`) is brought back.
- **A test that signs in by header needs TWO variables:** `WORCA_IDENTITY_HEADER` and `WORCA_IDENTITY_TRUSTED_PROXIES`
  (`127.0.0.1`). With the first alone the header is ignored, the save answers 200 and lands in the server's settings.
- **`INSERT OR IGNORE` hides a missing NOT NULL column.** `store_meta.kind` is NOT NULL. A one-time record without it writes
  nothing, raises nothing, and "0 changes" reads as "it was there already". Give `kind` (`'migration'`), then read the row back.
- **A removed box in the settings can switch a value.** `collectRunStartToggle` (`ui/public/chat-settings-view.mjs`) answers
  `auto` when its box is not on the page, and the save sends it. Remove the collector together with the box. On the server a
  POST that names no known key clears `root`: a retired key stays known.

## A yes and a button belong to one screen (review 4 of "Who does what", 2026-12-28, both major)
- **The stored card does not say what the pressing screen showed.** A 409 for one tab writes new questions on the card, and a second tab that
  is not redrawn yet then agrees to them with its plain Start, money included. The press has to send the `ok` words it showed; the server
  counts only those that also stand on the card. Probe: two screens, press on A, then the same old body from B: B must get 409 too.
- **What the bridge writes into a post is not what the person sees** (review 5, major). An EDIT in Discord keeps only the first 2,000 characters and
  still carries the buttons (`plugins/discord-chat/channel/worker.mjs`, `options.edit`); Slack posts the rest as a new message. Put what a press
  agrees to at the top of the post, and leave Start out when not all of it fits, else every press answers the same 409. Probe: a card with a
  600-character brief, a plan and three keyed models; edit it, cut the text with the worker's own `splitText`, then press.
- **"Send, then retire every button but mine" kills the newer set when two redraws overlap** (a thread's header is redrawn from the parent
  channel's queue and from the thread's own). Note what is live before the new buttons are made and retire only that. Probe: hold the answer
  of the first edit, redraw once more, let it go, press the visible button.

## Models written into a planned start that follows a preset (same review, major)
- **`overlay` and `words` name steps by id, and the workflow still comes from the preset.** A start with `overlay` in `internal.presetOverrides`
  but without `workflowId` there is refused at every firing once the preset gets another workflow ("no longer an agent of workflow …").
  Whoever writes models into such a start writes `workflowId` and its override in the same step.
- **A key in `presetOverrides` with no value in the request removes the preset's value** (`setupLeft`). That is how "Use my three models" frees a start
  from the models of its preset. Probe: change the preset's workflow, fire, press "Use my three models", fire, Undo, fire.

## A project's saved models stand in more than one place (review 5, major)
- `config_workflow_nodes` (per workflow), `project_config.steps`, `stepModels` in `project_config.extra`, the team's `models.steps`. A check "what does this
  start lose" that reads one of them is silent about the others. Compare the picks worked out with and without the project instead.
