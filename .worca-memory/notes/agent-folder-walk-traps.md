---
name: agent-folder-walk-traps
description: Read before writing or reviewing code that lists, walks or mirrors a folder an agent can write (memory writable copy, rules copy, Folder copies): four traps tha
paths: src/core/memory-sync.mjs, src/core/memory-store.mjs, src/core/folder-copy.mjs, src/core/agent-user.mjs
updated: 2026-11-29T17:58:46.020Z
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
