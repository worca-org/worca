---
name: start-refusals-get-lost
description: Read before a new reason to refuse a start is added, before code asks whether a person or an agent pressed Start, or before you change where a run gets its mode
paths: src/core/orchestrator.mjs, src/core/run-engine-gate.mjs, ui/server/run-start*.mjs, ui/server/run-sequences.mjs, ui/server/ask-events.mjs, src/core/crew.mjs, src/core/run-crew.mjs, src/core/ask/store.mjs
updated: 2026-12-27T21:45:55.858Z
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
