---
name: agent-folder-walk-traps
description: Read before writing or reviewing code that lists, walks or mirrors a folder an agent can write (writable memory copy, rules copy, Folder copies): four traps
paths: src/core/memory-sync.mjs, src/core/memory-store.mjs, src/core/folder-copy.mjs, src/core/agent-user.mjs, src/core/run-harness.mjs, src/core/run-plan.mjs
updated: 2026-12-04T02:43:18.920Z
author: Denislav Prinov
---

The memory-writes-need-no-approval run (2026-11-29) needed three review cycles of hardening. Each of these traps was
found only after a "fixed" cycle. All four hold for any server-side walk over agent-written folders.

**1. Checks have to cover the starting folder too.** A walk that checks "every folder below `base`" and calls `base`
trusted is wrong when `base` is a run cwd. On a hosted install `runs/<id>/repos/<key>` can be renamed by the agent and
replaced by a link. Only `runs/` and `store/` entries are sticky (docker/entrypoint.sh).
- Record the folder's `dev:ino` when the run sets it up.
- Open it with `O_DIRECTORY|O_NOFOLLOW` and compare `fstat` with the recorded id.
- In Folder mode, `_folderCopyIntact()` followed by an `await` is a check-then-act pair.
- Probe: `restoreRulesCopy({ cwd: <link> })` created `.claude/rules/worca` in the link target and unlinked files there.
- The same holds for a REGISTERED project folder: `$data/projects` is `chmod 2770` with no sticky bit
  (docker/entrypoint.sh:77), so `$data/projects/<name>` can be renamed and replaced by a link. A reader that takes
  `realpath(projectDir)` as its root (`readProjectFile`, run-plan.mjs, plans-become-runs review 2026-12-04) then
  "contains" any worca-private file, and `fdInside` checks against that same root. Probe: rename the folder, link it to
  a dir holding `credentials.json`, `readRunPlan({ file: 'credentials.json' }, { projectDir })` returns its text.

**2. A walk through `/proc/self/fd/<fd>/<name>` handles has no PATH_MAX bound.** A path walk used to stop on
ENAMETOOLONG near depth 2000, with the folder skipped. The handle walk descends any depth. Every open level holds an fd,
plus a `parts` array and a joined path, so memory grows with depth squared. An agent can make a nest 20,000 deep in
under a second, and that is out of memory.
- Give every recursive walk over agent folders a depth cap and an entry budget.
- Pin each with a nest deeper than the cap, counting `open` calls with `withFsHook`.

**3. Every read under a lock must be non-blocking, the listing's included.** `listMemoryDir` (memory-store.mjs) reads
each listed `.md` with a plain `readFile`. A note can be a regular file at `readdir` time and a FIFO with a writer at read
time. That read then blocks forever, and inside `syncBack` it holds `withStoreLock(root)`, which every store writer in the
process waits on. Pinning only the second read (`readRegularText`) left this open.
- Swap the FIFO right after the real `readdir` (a hook on `fs.promises.readdir`).
- Assert that the sync settles and that a queued `withStoreLock` caller runs.

**4. A failed listing must never read as an empty folder.** `readdirMaybe` returns `[]` on any error. In `syncBack`,
`[]` means "every baselined note was deleted": with `chmod 000` on a scope folder of the writable copy, all its notes left
the store and were queued for removal from the team. A row that makes the PARENT folder unreadable does not cover this,
because the scope folder itself still opens.
- Skip a scope whose listing failed like a missing one.
- Pin it with `chmod 000` on the scope folder itself.

Review tip: run each probe against the checkpoint code too. Two of these traps were new only because direct writes (D1)
moved ordinary runs from `captureProposals`, which listed outside the lock and only proposed deletions, onto `syncBack`.
