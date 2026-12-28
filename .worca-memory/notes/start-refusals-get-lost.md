---
name: start-refusals-get-lost
description: Read before a new reason to refuse a start is added, before code asks whether a person or an agent pressed Start, before you change where a run gets its models,
paths: src/core/orchestrator.mjs, src/core/run-engine-gate.mjs, ui/server/run-start*.mjs, ui/server/run-sequences.mjs, ui/server/ask-events.mjs, src/core/crew.mjs, src/core/run-crew.mjs, src/core/ask/store.mjs, src/core/migrations/*.mjs, src/shared/run-presets.mjs, src/core/run-presets-*.mjs, ui/server/schedules.mjs
updated: 2026-12-28T05:36:54.044Z
author: Denislav Prinov
---

Found 2026-12-27 at `6046c9b88`, by reading. A plan that hung a new refusal on the program check passed one full review.

- **An error thrown while the graph is resolved for the early check is not a refusal.** `_earlyHarnesses` (`orchestrator.mjs`) has a bare
  `catch { return alone; }`, `engineEarlyRefusal` (`run-engine-gate.mjs`) has `catch { return null; }`, and it returns `null` before its
  own checks when every agent runs on Claude. The start goes on. Put a new refusal into `earlyStartRefusal`
  (`ui/server/run-start-body.mjs`) beside `engineStartRefusal()`, not below it.
- **The callers pass on what the refusal says, but each by hand.** `goLive`, `storeSchedule` (`run-start-targets.mjs`) and the sequence
  probe (`run-sequences.mjs`) used to answer 409 for everything; they take `status`, `code` and `needs` from it since the
  "Who does what" change. A new field has to be added in all of them, and in `requirements/start`, `workspace-map/start`,
  `ask/auto-start` and `src/cli/run-preset`, which copy the answer too.
- **`startedBy` does not say that a person pressed.** The chat's own start runs under the name of the person who watches
  (`ask-events.mjs`), and `agentMayBeCaller` is always false without agent isolation. The server has to mark a pressed start itself.
- Prove a refusal on the answer of the route (`POST /api/run`, a schedule, a sequence), with a run where only Claude works; a row over the
  function alone stays green.

## Where a run gets its models, once "Who does what" is merged (`src/core/crew.mjs` exists)
The team note [[run-model-resolution-traps]] describes the older layers (project, legacy per-role, template `config.model`); none of
them counts any more.
- `crew()` works the picks out once per run from the three rows, the ticks and `words`. To change what a run uses, add a word; a
  value written into the template, the project's node settings or `stepModels` does nothing and says nothing.
- **A field of a node is copied by hand in four places:** `resolveGraph`, `buildGraphManifest`, the `node: { … }` literal of
  `_execCtx`, `resolvedFromManifest`. A missing line is `undefined` without an error, often only after a resume.
- **A program sent with every start is a word for every agent.** New run once sent its usual program along: it put all of them on it.
  Send `engine` only when the person changed it.
- **`updateCardBlock` drops `patch.card` for a run card without an error:** a run card has no `type`, so it is not in
  `PATCHABLE_CARD_TYPES`. A new key of such a card needs its own arm in `cardPatch` (`ask/store.mjs`); read the stored card back in the test.

## What a preset or a planned start keeps for later (review of "Who does what", 2026-12-27: 3 critical and 5 major findings)
A start is judged when it fires, not when it is saved, so a mistake here shows at night and on every firing.
- **A change that rewrites stored requests or presets runs the start's own check over each result before it writes** (`presetRefusals`,
  `checkRunOverlay`). Two shapes that look right and are refused: a reviewer role without `engine` (it is read against the RUN's program,
  not its agent's), and an effort without a model in `overlay`.
- **`overriddenKeys` sees only keys that are in the body,** and with `isWholeSetup` also the missing ones of its `SWITCHES` lists: a new
  preset key a person can switch off goes there, one the form may leave out never. It compares `words` as a whole, so a consent alone (`words.ok`) reads as "changed the models".
- **A consent stored only for what is open right now is gone when a setting changes later.** Store it for every model the person named.
- **A writer that strips old fields must run after the one-time change that saves them,** also when that change failed at boot (the server
  starts all the same): await it in the writer, not only at boot.
- **Rows made by the server and shared by everybody (`created_by = '<worca>'`):** a clause that shows them to all also lets all UPDATE them.

## A fix that adds a question, a wait or a place (review 2 of "Who does what", 2026-12-28: 6 of 14 majors came from the fixes)
- **The answer of one tick is not an answer to the press.** `schedulerTick()` returns `null` while another tick runs, and
  `worca schedule run-now` never sees a tick. What a tick holds back must stand on the ticket or in a notice, not only in `out.held`.
- **Words a card has shown are added up, never replaced.** `card.needs` = "still open now" loops for ever once a second word opens after
  the first press (tick, team, tick, ...). Probe: change the team's list between two presses, then press five times.
- **Consent for "what the person named" needs `pressed` where it is worked out** (`agreedInCrew`), not at each caller: the chat starts
  sequences by itself through the same path.
- **Who pays depends on the place, and `execEnvDefaultFallback` moves a run on two programs back to this computer** after the check. Judge
  again after the move.
- **An `await` put between a conflict check and `writeSettingsKeys` turns the check off.** Do the slow part first, then read, check, write.
- **Work a GLOBAL preset out with the program its models name.** With no project the home's default program answers, and a preset for a
  Claude project got `engine: codex`. "The old text was refused there too" does not make the new text right.
- **A resume is a start too, through four doors:** the server's resume, `worca resume`, the planned resume (`scheduled-runs/schedules.mjs`) and
  the run itself. A check added to `POST /api/run` alone misses all four; they share `resumeCrew()`.
- **A page that keeps settings must read them again on `settings-changed` AND when its socket opens again:** a frame sent while the page was
  away never comes. Keep Start off while it reads.
- **An id that a read found free is not yours until the insert.** `writeGraphWorkflow` ends in `ON CONFLICT DO UPDATE`, so a second Worca on
  the same home loses its workflow without an error. Pass `isNew` and take the next id on `ID_TAKEN`.

## Review 3 (2026-12-28): 3 of 4 majors came from the fixes again
- **"A missing key means the person took it out" holds only when the form sends every key.** New run leaves out `pr` when it equals the project's
  default, `syncBeforeStart` unless set by hand, and the tags after an accepted start. Before such a flag, schedule an UNTOUCHED preset, then
  a second time from the same form, and compare `presetOverrides` with the preset key by key.
- **Retire a chat button only after the new post is out.** With an edit that fails once the person has no button left.
- **A global preset whose models run on two programs decides none, and "write no program" is no way out:** a pick without a program runs on the
  model's FIRST program (`namedBy`, who-does-what.mjs), never on the project's. Leave such a preset as it is and name it in `left`. Test with a model that
  has both (OpenAI Responses) and two projects on different programs.
- **Two writes behind one check are two checks:** make the other key's edit fail or change between them, and look at what the first one left.
