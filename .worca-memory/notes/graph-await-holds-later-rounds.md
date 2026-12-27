---
name: graph-await-holds-later-rounds
description: Adding, moving or generating wires in a workflow graph (await, and, or, loop inputs), or judging whether a graph that validates also runs to its end
paths: src/shared/graph/**, src/core/graph/**
updated: 2026-12-27T19:38:49.316Z
author: Denislav Prinov
---

**A graph that passes `validateGraph` can still never reach End.** After its first run an agent or script with a wired `await` runs again only when
`await` is fresh or a LOOP input is fresh (`isReady`, `src/core/graph/dataflow.mjs`). Every other fresh input is held (`noteGateHold`), the run goes
quiet and stops without End. No rule reports it.

- Wrong: an `await` from OUTSIDE a loop on a step INSIDE it that is not the loop's start. Example: Plan reviewer `pass` -> Reviewer `await` in
  Builder <-> Reviewer: round 2 brings a new `done`, never a new `pass`. Hang the wait on the step that takes the findings (the Builder).
- The same with `and`, `combine` and `End` (they need ALL inputs fresh each time) when one source repeats and the other does not.
- A finding sent to an agent whose new round does not bring the checker back holds the run too.
- `refiner.revise` is the refiner's own last notes (an output and a loop input of the same name), not a place for another agent's review.

**Check it by running, not by reading:** `createScheduler({ template, portsFn, execute, log, onAsk })` from `src/core/graph/dataflow.mjs` with a made-up
`execute` that gives each checker (`verdict` agents) one issue the first time; `getState().ended` must not be null. All shipped workflows times all agents
take 2 s. Happy-path runs show nothing: the shipped graphs never reach the loop rule, so draw a small graph where the planner feeds only the Reviewer
and the Builder reads the task.
