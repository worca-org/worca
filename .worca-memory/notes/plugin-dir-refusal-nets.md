---
name: plugin-dir-refusal-nets
description: Read before adding anything that rides `--plugin-dir` (pluginDirs) in a run step or a chat turn, or prompt text tied to it.
paths: src/core/graph/executor.mjs, src/core/ask/turn.mjs, src/core/run-harness.mjs, src/core/phases.mjs
updated: 2026-12-07T20:25:12.959Z
author: Denislav Prinov
---

There are two nets for a Claude Code that refuses `--plugin-dir`. Both read only whether `pluginDirs` is set, so
anything new that rides it is caught too. Two layers ride it today: set skills and agents from plugins (expert-agents,
2026-12-07). A third layer must follow the same four rules.

- **Run step** (`spawnAgent`, `src/core/graph/executor.mjs`): when the net fires, `opts.prompt` is ALREADY BUILT.
  - The net recomputes the agents' block from `full` (`pluginAgentsBlock`). It strips the block from `opts.prompt`
    with a function replacer, then dispatches with `pluginDirs: undefined`.
  - A new prompt block tied to the folders needs the same strip. Without it, the block stays on the refused step, and
    on every sibling whose prompt was built before the refusal.
  - `test/skills-run-spawn.test.mjs:75` pins `calls[1].prompt === calls[0].prompt` for a step without such a block.
- **`onSkillSideloadRefused`** (`run-harness.mjs`): it clears every layer's dirs and types, so later steps neither get
  nor name them.
  - Each warning goes through `this._mcpChain`: `_recordRunWarning` is an unlocked read-modify-write with no dedupe.
  - The order of the merged `pluginDirs` (`runOpts`, `phases.mjs`) is skills first, then agents.
- **Chat turn** (`_attempts`, `src/core/ask/turn.mjs`): the net does `attempt -= 1; continue`, and the options are
  rebuilt from turn fields on every attempt.
  - Only nulling EVERY field that feeds `pluginDirs` (`this.skills`, `this.subagentMount`) ends the loop.
  - The prompt is restored from `_promptBeforeMounts`, saved once in `run()` before both mounts. A section that a
    new mount appends is dropped too, as long as the mount runs after that save.
  - The net REPLACES `_skillsNotices` and makes a fresh reducer, so the other layer's "could not be copied" notice
    vanishes from the reply (probed 2026-12-07: skills mount failed + agents refused shows only the agents' notice).
    A layer whose mount failed never had folders, so keep its notice when you rebuild the list.
- **Test recipe:** a stub that refuses every spawn carrying `pluginDirs` must also cap its own spawn count. Make it
  throw a plain error past ~4 calls (`test/ask-turn-subagents.test.mjs` `refuseFlag`). Without the cap, a mutant that
  keeps one layer loops forever and runs into the 300 s per-file cap, where a failed assertion would take a second.
