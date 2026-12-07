---
name: agent-folder-walk-traps
description: Read before writing or reviewing code that lists, walks or mirrors or REMOVES a folder an agent can write (writable memory copy, rules copy, Folder copies, plug
paths: src/core/memory-sync.mjs, src/core/memory-store.mjs, src/core/folder-copy.mjs, src/core/agent-user.mjs, src/core/run-harness.mjs, src/core/run-plan.mjs, src/core/plugin-subagents.mjs, src/core/ask/turn.mjs
updated: 2026-12-07T20:44:20.295Z
author: Denislav Prinov
---

The memory-writes-need-no-approval run (2026-11-29) needed three review cycles of hardening. Each of these traps was
found only after a "fixed" cycle. All of them hold for any server-side walk over agent-written folders.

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

**5. A walk that refuses links still removes a real folder an agent MOVES into its path.** Seen in the expert agents
run (2026-12-07, review cycle 3, major). The plugin sub-agent removal opened each level O_NOFOLLOW through its parent's
handle and was sound against links. Hosted, though, `store/<key>` and `<pipeline.dir>` are group-writable with no
sticky bit, and `pipelines` keeps group write under its sticky bit (`claimForAgent`). So a pool agent could
`mv store/<keyB>/pipelines <pipeline.dir>/subagents/x`, and the next run start deleted another person's runs.
- Moving a folder to another parent needs write on the folder itself. So check the HANDLE before listing it: fstat,
  then refuse unless `st.uid === process.geteuid()` and `(st.mode & 0o022) === 0` (`onlyOurs`,
  plugin-subagents.mjs). Check the same right after a `mkdir(0o750)` and before adopting it: a mode with group
  write means the folder was swapped in.
- This holds only if every folder the server makes there is fchmod-ed 0750. A plain mkdir under the hosted umask
  0007 makes 2770, which the check then refuses. So does `docker/entrypoint.sh`'s once-per-volume `chmod -R g+rwX`
  over `store/` (`.agent-isolation`) and `ask/` (`.agent-pool`): every folder the server left there before isolation
  was switched on is refused on every later attempt, forever (review cycle 4, major). Re-tighten such folders in that
  same one-time block, as `.design-share` does with its `-exec chmod 0700` (pinned in `test/docker-files.test.mjs`).
  In `find -path`, `*` matches `/` too: pin the depth with `-mindepth N -maxdepth N` and anchor the pattern on
  `"$wh/store/..."`, or `*/pipelines/*/subagents` also closes a `subagents` folder deeper in a run's folder. Run the
  lines in `sh` over a fixture tree in the test (BSD and GNU find both take them).
- `onlyOurs` does NOT cover a SAME-PARENT rename: rename(2) inside one folder needs write on that folder only, not on
  the moved one (Linux asks MAY_WRITE on the moved dir only when its parent changes). Server folders kept 0750/2750 in
  an agent-writable folder pass it: `<pipeline.dir>/extras` (2750, `claimExtrasDir`: the run's attached files) and
  `<pipeline.dir>/skills` (`mkdirShared`). `mv extras subagents`, then any resume: the drop empties it (probed
  2026-12-07). The older `skills` rm by path (`_planSkills`, `_resolveSkills`, skills mount.mjs `rmSync(base)`) does
  the same with no check at all. A removal must check identity (a `dev:ino` recorded when the mount was made) or shape.
  Shape is what landed (fix cycle 4, `MOUNT_SHAPE`): before removing ANY entry of a folder, `lstat` every listed name
  against what the writer puts at that level, and throw on the first misfit. Accept SUBSETS (a mount the writer left
  half-way, an empty plugin folder), or a failed write is refused on every later attempt too. Accept files the OS
  leaves behind as files at EVERY level, the base included (Finder's `.DS_Store`, AppleDouble `._*`). One `.DS_Store`
  written when a person opens the mount in Finder made every later remount of that run throw `not a mount` (review
  cycle 5, probed). Off Linux the shape check protects nothing, because agents run as the server's user there. The level regex must
  match the writer's GENERATED names (`<plugin>-agents-<k>` passes `DIR_NAME_RE`'s 64 characters). An entry that was a
  file at `lstat` and opens as a folder is a misfit too. The shape also bounds the depth, so a depth cap goes dead.
  Pin "checked before any goes" by sorting the misfit LAST with a `readdirSync` hook: readdir order differs per disk.
- Rows that run on macOS: `chmod 0770` a folder with contents and `renameSync` it in as the base, inside an agent-made
  base, and inside a mount. Stub `process.geteuid = () => uid + 1` for the owner term. Fix test fixtures with
  `process.umask(0o022)`, or a host umask of 002 makes them group-writable.

Review tip: run each probe against the checkpoint code too. Two of these traps were new only because direct writes (D1)
moved ordinary runs from `captureProposals`, which listed outside the lock and only proposed deletions, onto `syncBack`.
