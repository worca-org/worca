---
name: agent-writable-link-guards
description: Before trusting an lstat/realDirsBelow guard on a server write into an agent-writable folder (rules copy, writable memory copy): it is check-then-act, and how t
paths: src/core/memory-sync.mjs, src/core/run-harness.mjs, src/core/run-context.mjs
updated: 2026-11-29T17:58:45.601Z
author: Denislav Prinov
---
Under hosted isolation (docker/entrypoint.sh: the agent is `worca-agent`, the database, settings and plugin secrets
are private to `worca`), every server-side write, unlink or rename inside `<cwd>/.claude/rules/worca` or
`<pipeline.dir>/memory` is a trust-boundary operation: the agent can rename those folders and plant links.

Traps seen on the "memory writes need no approval" fix cycle (2026-11-29):
- **An lstat chain that starts at the target follows links ABOVE it.** `realFolderId(rules, rel)` lstat'ed
  `rules` and below, so `<cwd>/.claude/rules` as a link was resolved by the kernel and never seen. Check from the
  cwd (or pipeline dir) down, never from the folder you act in.
- **`realDirsBelow` returns true for a MISSING folder.** A loop that flips a folder between "absent" and "a link"
  passes such a guard about half the time and the walk after it goes through the link.
- **"lstat before every unlink/write" does not close the race**, it only narrows it. Any path-based
  check-then-act leaves a window. Closing it needs an operation relative to a verified directory handle (Linux:
  `open(dir, O_DIRECTORY|O_NOFOLLOW)` + `/proc/self/fd/<fd>/<name>`, or a child whose cwd's fstat matches), or no
  write at all (e.g. keep the agent's bytes and baseline a marker instead of writing back).

Verification recipe (deterministic tests alone passed while the race was open):
- Hook row: `fs.promises[name] = wrap(real); syncBuiltinESMExports()` (test/memory-sync.test.mjs `withFsHook`),
  swap the folder for a link INSIDE the hooked call that comes right after the check (e.g. `writeFile` of the
  `*.tmp-*` name); the target must stay untouched.
- Realistic probe: a python loop `symlink(victim, p); sleep(0.0005); unlink(p); sleep(0.0005)` (rename a re-made
  real folder away first, with a unique name each time) while node calls the guard + the write in a loop for 15 s,
  re-seeding the victim each round. On 2026-11-29 it deleted files under the target in 1 728 of 17 867 put-backs.
  A rename/symlink/unlink/rename loop with no sleep keeps the link up too briefly and shows nothing.
