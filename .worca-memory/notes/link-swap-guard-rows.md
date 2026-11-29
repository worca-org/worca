---
name: link-swap-guard-rows
description: A "never write through a link the agent swapped in" guard stays unpinned when the link target lacks the folder the guarded call needs; and two harness memory ch
paths: src/core/run-harness.mjs, test/folder-run.test.mjs, test/orchestrator-no-project-resume.test.mjs
updated: 2026-11-29T17:58:44.069Z
author: Denislav Prinov
---
A guard in front of a call that writes into the run cwd (`_folderCopyIntact()`, `realDirsBelow(cwd, MEMORY_RULES_REL)`)
is pinned only when the swapped-in link TARGET holds the folder that call would write into. If it does not, the guarded
call fails by itself, and deleting the guard stays green.

Seen 2026-11-29 (C9, `_putBackRulesCopy` → memory-sync `restoreRulesCopy`): in `test/folder-run.test.mjs`, the
"POSIX: an agent that swaps its copy folder (or repos/) for a link …" row planted only `secret.txt`/`notes.txt` in the
canary. `restoreRulesCopy` throws "not a folder" on the missing `<target>/.claude/rules/worca`, so the Folder guard
mutant passed. Its `plant()` now also writes `.claude/rules/worca/mine.md`, which makes "nothing is written into or
removed from the link target" go red. The no-project guard was already pinned: in
`test/orchestrator-no-project-resume.test.mjs`, "a run whose agent swapped work/.claude for a link: teardown removes
nothing …" has a target with `rules/worca/mine.md`, and without the guard C9 unlinks it as `added`.

How to apply: when a new step writes into or removes from the cwd behind such a guard, check that the canary already
holds that step's target folder and a file in it. Then delete the guard and run the row.

Equivalent mutants in `_syncMemoryWith` (do not chase a red row for these):
- `_ordinaryLocalRun()` next to a `this.memory.entries` check. Only `_mountFrozenMemory` sets `entries`. A defragment
  run's `this.memory` (the `mountMemory` arm) has none, and a sandbox run takes `_proposeMemoryWith`. Dropping both
  checks is killed by the defragment rows: "whose write was REJECTED" asserts `failedWrites` 0.
- The `dirs` argument of `_recordFailedWrites` matters only in the resume sync (`this.memory` is still null there).
  Only a resume row with a refused note pins it.
