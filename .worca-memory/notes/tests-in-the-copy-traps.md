---
name: tests-in-the-copy-traps
description: Read before you run a command in a run's checkout or sandbox from the server, keep an answer per git tree, or hand an optional abort signal on
paths: src/core/tasks/check.mjs, src/core/exec-env/remote-env.mjs, src/core/exec-env/remote-child.mjs, src/core/git-run.mjs, src/core/worktree.mjs
updated: 2026-12-28T09:56:39.104Z
author: Denislav Prinov
---
- **A sandbox gets the code once, at its start** (`_overlay`). `beforeSpawn` only pulls (`_pullFiles`, `_pullCode`); its `_uploadDelta` does not carry the
  checkout's code. What a person types into the host copy later never reaches it. So a tree id worked out on the host is not proof of what a
  command in the sandbox ran on: let the sandbox say its own tree (`treeScript`) and compare. A test that wants new files in the sandbox writes them
  to `box.sb(<path>)` and calls `box.syncBack()`; writing to the host copy alone silently runs the old files.
- **`signal: null` is not "no signal".** `runGit(..., { signal: null })` never starts git: it answers `{ ok: false, code: -1 }` with "options.signal must be
  an instance of AbortSignal". `createDetachedWorktree` then throws, and a caller that treats a failure as "unknown" hides it. Defaults written `signal = null`
  need `signal ?? undefined` before they are handed on.
- **An option left `undefined` takes the callee's default.** A step without a person's signal passed `stop: ctx.signal`, the callee had `stop = signal`, and
  the time limit was taken for a person's stop. Pass `?? null` when "none" is meant.
