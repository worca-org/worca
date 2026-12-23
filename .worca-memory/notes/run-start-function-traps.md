---
name: run-start-function-traps
description: Adding a field, a refusal or a caller to run start (startRun), or writing a test row about a start or a resume
paths: ui/server/run-start*.mjs, ui/server/resume.mjs, ui/server/workspace-scans.mjs, ui/server/memory.mjs, ui/routes/runs/control.mjs, src/core/run-start-checks.mjs, test/run-start.test.mjs
updated: 2026-12-23T00:25:14.593Z
author: Denislav Prinov
---

Run start is `startRun(body, origin)` -> `{ status, body }` (`ui/server/run-start.mjs`) since 2026-12-23. Move traps: [[module-move-plan-traps]].

**What the code depends on without saying it at each place**
- `origin` is what only the server may say. POST /api/run gives `{ caller }` alone. A new server-only field goes into the `RunOrigin`
  typedef; in-process callers send it as `_x` (`startRunAs`, `originFrom` makes it `x`) or as an `invokeStartRun` option. An `_x` that
  loses its name on the way raises no error: add it to the mapping row and to the "reaches the run" row of `test/run-start.test.mjs`.
- A rule about a start the server made (the tag rule's exemption) reads `origin.startedBy`, never the resolved `startedBy`: a person
  whose sign-in header says `pr-watch` would pass.
- `startRun` changes the `body` it is given (branch, tags, run place), because a schedule stores it. Never hand it a copy you keep using.
- The team gate's `discover` is left out for a workspace and given for a project and a resume. The two are not the same.

**Rows that pass with the guard deleted**
- A mock run (`WORCA_MOCK=1`) skips the key check and the signed-out check. Set `WORCA_MOCK` to `''` for that row and let the NEXT check
  refuse (`guardrailsId: 5`), so nothing starts.
- "A Folder run looks for no team policy": in a plain folder the look leaves nothing behind, so the row is green either way. Use a git
  repository registered with `vcs: 'none'` and read `readTeamPolicyPrefs(projectKey(dir))`.
- `resolveIdentity(anything)` answers `local`: check a start's caller with two named people (`WORCA_IDENTITY_HEADER`), never with the default.

**A start without a real run:** replace `RunHarness.prototype.run` and `resume` with a promise that waits, and read the options the server built in
`engineStartRefusal`, which is asked of a schedule's probe too. Clear `mod.runs` before each row: a held defragment run refuses every later one of its scope.
`rerunOf` must name a seeded run. `createRunStart(ctx, deps)` runs on `createServerContext()` plus about 20 small members (`ownRunStart` in that file).
