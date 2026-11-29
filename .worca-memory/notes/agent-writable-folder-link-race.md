---
name: agent-writable-folder-link-race
description: Read before writing code that unlinks, writes or reads inside a folder an agent can write (a run cwd's .claude, <pipeline.dir>/memory, a run root); lstat checks
updated: 2026-11-29T17:58:45.872Z
author: Denislav Prinov
---

A check-then-act on a PATH inside a folder an agent can write does not hold under agent isolation (hosted Linux:
the agent is `worca-agent`, the server's database and settings are private to `worca`). This held even with an
lstat of every folder right before each unlink. Memory write split, review cycles 1-2 (2026-11-29):
- the C9 put-back of `<cwd>/.claude/rules/worca` checked from `rules` down, so a `.claude/rules` link above it was
  never seen;
- the harness guard (`realDirsBelow`) ran once and accepted a missing folder;
- a background loop flipping `.claude/rules` between absent and a link deleted files under the target in 1 728 of
  17 867 put-backs. The sync's write-back into the writable copy had the same gap.

What holds:
- **Start at a trusted base** (the run cwd, the pipeline dir). Reach every level below it one at a time, never through
  a link. Make a missing level with a bare `mkdir`, never `mkdir -p`. A missing level is no pass.
- **Act through a handle on Linux:** open each level `O_DIRECTORY|O_NOFOLLOW` through the one above, then act on
  `/proc/self/fd/<fd>/<name>`. Precedents: `design/paths.mjs` `inFolder`, folder-copy's walk, memory-sync `Folder`.
  Off Linux (no agent isolation) the path walk is accepted; say so in the comment.
- **Prefer writing nothing there.** The sync's write-back was dropped: a `stored:<mountHash>:<storeHash>` baseline
  lets the writable copy keep the run's bytes.

Testing traps:
- This Mac cannot traverse `/dev/fd/<n>/<name>` (ENOTDIR), so the handle branch never runs locally. A Linux-only row
  returns early off Linux (`checkRows` has no `skip`). Prove it bites by deleting the early return in a scratch copy:
  it must go red under the path walk.
- On Linux, hooks see `/proc/self/fd/...` paths. Match with `realpathSync` (`resolvesTo` in
  `test/memory-sync.test.mjs`), never a string compare, or the hook never fires and only the precondition goes red.
- Inside an `fs.promises` hook, swap with the SYNC fs calls (`renameSync`, `symlinkSync`, `unlinkSync`). An
  `fs.promises` call made inside the hook can re-enter it.
