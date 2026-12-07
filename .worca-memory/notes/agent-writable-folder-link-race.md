---
name: agent-writable-folder-link-race
description: Read before writing or reviewing server code that touches a folder an agent can write (the run cwd's .claude, <pipeline.dir>/memory): path checks do not hold
updated: 2026-12-07T19:30:33.061Z
author: Denislav Prinov
---

Under hosted isolation (docker/entrypoint.sh) the agent is `worca-agent`; the database, settings and plugin secrets
are private to `worca`, and the hosted `WORCA_HOME` is literally `/worca`. Every component of a path the server
touches in the writable copy `<pipeline.dir>/memory`, the rules copy `<cwd>/.claude/rules/worca` and `memory.json` is
agent-controlled: `ln -s / <cwd>/.claude/rules` turns a walk or unlink of the rules copy into deleting the DB,
settings and store. Each trap below was a blocking finding in the "memory writes need no approval" reviews
(2026-11-29, cycles 1-2).

Path checks that do NOT hold:
- `lstat(path)` and `stat(dir).isDirectory()` look at the LAST component only; a link above it is followed
  (`lstatSync` through a symlinked parent answers `isDirectory true`, `isSymbolicLink false`). With
  `<pipeline.dir>/memory` -> `/outside`, the sync imported `/outside/project/*.md` into the run's own scopes.
- A chain that starts at the folder you act in follows links above it: the C9 put-back's `realFolderId(rules, rel)`
  never saw a `.claude/rules` link.
- `realDirsBelow` (run-context) answers TRUE for a missing component (ENOENT). A loop flipping a folder between
  absent and a link passes it about half the time; pair it with `existsSync`. A missing level is no pass.
- Re-checking every level right before each read, unlink or write (a parallel step can swap a subfolder mid-walk)
  only narrows the race: a background flip of `.claude/rules` still deleted files under the target in 1 728 of
  17 867 put-backs.
- **A recursive `rm` by path deletes through a folder swapped DURING the removal.** It does this even when the folder
  was a real one at the call.
  - `fs.promises.rm` (and `fs.rmSync` on Node 22) is Node's JS rimraf: `lstat`, `rmdir` (ENOTEMPTY), `readdir(path)`,
    then `rimraf(path/child)`, each step by path.
  - Swap the folder for a link between the `rmdir` and the `readdir`, and the server lists and deletes the link
    target. This was seen on the expert-agents sub-agent mounts (2026-12-07, review cycle 2): a hook on `fs.rmdir`
    emptied a victim holding `worca-cc.db`, and a real racer process won 18 of 4 596 rounds in 10 s.
  - "Through a link it can reach only `<target>/<name>`" is wrong: that only considers a link already in place.
  - The folder is exposed whenever its parent is group-writable with no sticky bit: `<pipeline.dir>` (2770), and
    anything a bare `mkdir` makes under the hosted umask 0007, such as `ask/<thread>/<kind>`.
  - Remove it through a handle: open the entry `O_NOFOLLOW` through its held parent, remove its children via
    `/proc/self/fd/<fd>/<child>`, then `rmdir` the entry through the parent's handle.
  - Pin it with a hook on `fs.rmdir`/`rmdirSync` that swaps on the first ENOTEMPTY.
  - The checkpoint's set-skills removals have the same shape (`ask/turn.mjs`, `run-harness.mjs`).

What holds:
- **Walk down from a trusted base (the pipeline dir, the run cwd), one level at a time, never through a link.** Make
  a missing level with a bare `mkdir`, never `mkdir -p`. Verify the base too: only `runs/` and `store/` entries are
  sticky, so the run cwd `runs/<id>/repos/<key>` can be renamed and replaced by a link ([[agent-folder-walk-traps]] 1).
- **Act through a handle on Linux:** open each level `O_DIRECTORY|O_NOFOLLOW` through the one above, then act on
  `/proc/self/fd/<fd>/<name>`. Precedents: `design/paths.mjs` `inFolder`, folder-copy's walk, memory-sync `Folder`.
  Off Linux (no agent isolation) the path walk is accepted; say so in the comment.
- **The handle walk that holds for removals:** `removeSubagentFolder` (`plugin-subagents.mjs`). It opens each folder
  `O_NOFOLLOW` through the one above, lists it via `readdirSync('/proc/self/fd/<fd>')`, unlinks or rmdirs through the
  handles, only unlinks a link, and caps depth and entries. Pin it with an `fs.openSync` hook that swaps the folder
  right after its open.
- **A handle walk that refuses links still deletes what an agent MOVES in** (expert-agents review cycle 3; traced on
  `docker/entrypoint.sh:78,:84-87` and `agent-user.mjs` `claimForAgent`; the walk was probed on macOS, not on Linux).
  - Moving a folder to another parent needs write on it and on both parents. Only a sticky source parent stops a
    non-owner.
  - `store/<key>` is a plain 2770 worca-share folder (only `store/` itself is sticky), and `pipelines` keeps group
    write under its sticky bit. So any pool agent can move another project's whole `store/<key>/pipelines` into a
    folder it made in its own `<pipeline.dir>`. Any automatic removal there then empties other people's run folders,
    which the agent itself cannot open.
  - Same reach at checkpoint `3de0c8a38`: the run's `<pipeline.dir>/skills` is removed by recursive `rm` on every
    start (`run-harness.mjs` `_planSkills`/`_resolveSkills`). Archive's `rm(runDir)` has it too.
  - What holds: after opening a folder and BEFORE listing it, `fstat` the fd. Refuse unless it is the server's uid with
    no group/other write, since a folder an agent can move is writable by it.
  - A create-then-open (`newFolder`) checks the same before its `fchmod`. `mkdir(0o750)` never yields g+w.
- **Prefer writing nothing there.** The sync's write-back into the writable copy was dropped: a
  `stored:<mountHash>:<storeHash>` baseline lets the copy keep the run's bytes.
- A re-read after a listing uses `readRegularText` (lstat + O_NOFOLLOW + O_NONBLOCK + `isFile`); a write goes to a
  `wx` temp file, then a rename.

Rigs and probes that prove these guards: [[memory-sync-link-guards]] (unit rows), [[link-swap-guard-rows]] (harness rows).
