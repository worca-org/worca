---
name: start-refusals-get-lost
description: Read before a new reason to refuse a start is added, or before code asks whether a person or an agent pressed Start
paths: src/core/orchestrator.mjs, src/core/run-engine-gate.mjs, ui/server/run-start*.mjs, ui/server/run-sequences.mjs, ui/server/ask-events.mjs
updated: 2026-12-27T17:33:35.749Z
author: Denislav Prinov
---

Found 2026-12-27 at `6046c9b88`, by reading. A plan that hung a new refusal on the program check passed one full review.

- **An error thrown while the graph is resolved for the early check is not a refusal.** `_earlyHarnesses` (`orchestrator.mjs`) has a bare
  `catch { return alone; }`, `engineEarlyRefusal` (`run-engine-gate.mjs`) has `catch { return null; }`, and it returns `null` before its
  own checks when every agent runs on Claude. The start goes on. Put a new refusal into `earlyStartRefusal`
  (`ui/server/run-start-body.mjs`) beside `engineStartRefusal()`, not below it.
- **The callers flatten the status.** `goLive`, `storeSchedule` (`run-start-targets.mjs`) and the sequence probe (`run-sequences.mjs`)
  answer 409 for everything `earlyStartRefusal` returns. A 400 needs a change in all three.
- **`startedBy` does not say that a person pressed.** The chat's own start runs under the name of the person who watches
  (`ask-events.mjs`), and `agentMayBeCaller` is always false without agent isolation. The server has to mark a pressed start itself.
- Prove a refusal on the answer of the route (`POST /api/run`, a schedule, a sequence), with a run where only Claude works; a row over the
  function alone stays green.
