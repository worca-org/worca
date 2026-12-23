---
name: cli-shares-server-rules-traps
description: Before moving a server rule into src/core so the `worca` CLI (its own process) applies it too: project add/remove/resume, readiness, the runs Map; and before wr
paths: src/core/project-added.mjs, src/core/project-remove.mjs, src/core/run-resume.mjs, src/cli/worca-cc.mjs, src/cli/commands.mjs, src/cli/bare-run.mjs, src/cli/control.mjs, test/cli-bare-run.test.mjs, test/cli-commands.test.mjs, src/core/repo-readiness/cache.mjs, test/wsmap-scan-launch-check.test.mjs
updated: 2026-12-23T01:30:00.398Z
author: Denislav Prinov
---

- **The readiness cache lives in process memory only** (`repo-readiness/cache.mjs` `entries` Map; nothing there writes a file or the
  DB). `evaluateAddedProject` run from the CLI (`worca add` via `projectAddedWork`) fills a cache thrown away on exit and emits
  `added`/`changed` to no listener: the app's chip is NOT warmed, and `worca add` waits up to `INTERACTIVE_TIMEOUT_MS` (8 s, one
  deadline for `collectFacts`) for nothing. Team metrics and team policy discovery do persist (`project_config` prefs): worth running
  in the CLI.
- **The CLI sees only the DB arm of "a run holds this project".** Runs-Map-only states are invisible to another process: a run between
  `POST /api/run`'s 200 and `createPipeline` (no row yet), and a run past `done` still tearing down (`isFinishingRun`; the row
  already reads `done`). `DELETE /api/projects` refuses those; `worca remove` does not. Paused, running, pausing and created rows ARE
  seen (`reconcileStaleRunning({ liveIds: [] })` leaves rows of a live server pid alone).
- **`worca stop` resolves a project dir its own way**: `src/cli/control.mjs` `cliProjectDirFor` matches only `projectKey(p.path)` (no
  "stored key wins" arm); the server's stop uses `projectDirForKey` (`src/core/run-resume.mjs`). Reuse that plus the cwd fallback when
  touching stop.
- **"Keeps the event loop free" rows:** a `setImmediate` scheduled right after an async call and checked when it settles catches only a
  FULLY sync revert; a sync `execFileSync` left after the first real `await` passes it (both `scanMemberProblems` git probes swapped,
  5/5 green). Count ticks of a short `setInterval` while a fake `git` sleeps (`sleep 0.3` wrapper first on PATH), or bound the longest
  gap between ticks.
- **CLI wiring of a shared core rule needs its own CLI-child rows.** Core rows (`test/project-remove.test.mjs`) pin the rule; nothing
  pinned `worca remove`'s exit 1 on `PROJECT_BUSY`/`DELETE_FOLDER_REQUIRED` or that it passes no `deleteFolder` (mutants stayed green
  in `cli-subcommands`). Seed a paused row in the child's home with a plain INSERT into `pipelines` (`id, project_key, target, status,
  title, started_at, updated_at`); an "owned" Folder project is any non-git folder registered directly under
  `<WORCA_HOME>/.worca-cc/projects`.

**A test that runs a CLI command in process** (`cmdX(argv, { out, c, fail })`, `bareRun(argv, …)`; 2026-12-23, each cost a cycle):
- **A stub of `process.stdout.write` swallows the test runner's own report.** A test child sends its rows over the same stdout, in
  Buffers: the file printed 4 of its 7 rows, and the three lost ones included a red. Keep text, pass everything else on
  (`typeof s === 'string' ? got.push(s) > 0 : real(s, ...rest)`), and compare `ℹ tests` with the rows in the file.
- **A broken check hangs the file instead of failing it:** the run goes on to a prompt and reads the runner's stdin until the 300 s
  cap. Make stdin look like /dev/null first: `fs.fstatSync = (fd, ...a) => (fd === 0 ? { isCharacterDevice: () => true } : real(fd, ...a))`,
  then `syncBuiltinESMExports()`. A run that passes every check then ends at "stdin cannot answer prompts", before it writes anything.
  Set `WORCA_MOCK=1` for the file as well.
- **A spawned CLI ignores the `HOME` a test gives it** (settings go to a quarantine folder) unless its env holds
  `WORCA_TEST_ALLOW_HOME_FALLBACK=1`: `settings.json` stays untouched and nothing says why.
- What `main` does with a row of `COMMANDS` (egress, git, `--ui`, standalone) had no pin at all: breaks of it stayed green over 600 CLI
  tests. "main gets the process ready as the row says" in `test/cli-commands.test.mjs` holds it: a new command needs its line there
  only when its traits differ from the usual ones.
