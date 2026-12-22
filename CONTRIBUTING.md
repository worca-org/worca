> [!NOTE]
> This project will soon move to a new organization: [github.com/worca-org](https://github.com/worca-org).

# Contributing to Worca

Thanks for your interest in contributing! This document covers developing Worca
from source: setup, testing, the PR workflow, and how releases are cut.

Everyone taking part in this project is expected to follow the
[Code of Conduct](CODE_OF_CONDUCT.md). Report unacceptable behavior to
[conduct@worca.dev](mailto:conduct@worca.dev).

> Just want to **use** Worca? You don't need this repo at all; install it from
> npm as described in the [install guide](docs/install.md).

## The two branch lines

This repository hosts two product lines that **never converge**:

| Branch | Line | Stack | Packages |
| --- | --- | --- | --- |
| `dev` (default) | Worca 1.x | Pure Node.js | [`@worca/app`](https://www.npmjs.com/package/@worca/app) |
| `master` | worca-cc 0.x | Python + Node dashboard | `worca-cc` (PyPI), `@worca/ui` (npm) |

**All new contributions target `dev`.** Nothing is ported between the lines;
don't cherry-pick commits, skills, or docs across them.

## Development setup

Requirements:

- **Node.js >= 22.19.0**: required by the built-in `node:sqlite` store and undici 8. Run
  `nvm use` to pick up the bundled `.nvmrc` (Node 24): CI, the release and the Docker image all run
  that major, and CI's fast tests also run the exact floor and the newest LTS.
- The **`claude` CLI** on your `PATH`; only for real (non-mock) pipeline runs.
  Everything else, including the full test suite, works without it.

```bash
git clone https://github.com/worca-org/worca.git
cd worca-cc          # the default branch is dev
npm install
```

There is **no build step**: the backend is plain Node ESM (`.mjs`), the
frontend is vanilla HTML/CSS/JS served from `ui/public/`. Runtime dependencies
are `express` + `ws` only.

Run from source:

```bash
npm start                                 # web UI (default http://127.0.0.1:4317)
npm run cli -- ui stop                    # stop it (also: status | restart | --port <n>)
npm run cli -- --project <dir> --prompt "<task>"   # CLI pipeline run
```

Development state stays out of your real Worca home: set `WORCA_HOME` to point
the SQLite database and artifact store at a throwaway directory (the test and
smoke scripts already do this: `.worca-cc-test` / `.worca-cc-smoke`).

### Trying a change a Worca run made

When you use Worca to work on Worca, don't start the UI from a run's own
checkout (`~/.worca-cc/runs/<id>/…` or `<project>/.worca-cc/worktrees/<id>`).
Worca deletes those folders when the run is discarded or archived, and the
server would lose its own code, so `npm start` refuses to start there. Running
the tests in that folder is fine.

To try the run's branch `X` in a UI, give it a folder of its own. The run's
checkout still holds `X`, so take its commit detached:

```bash
git worktree add --detach ../try-X X
cd ../try-X && npm install
HOME=/tmp/worca-try WORCA_HOME=/tmp/worca-try PORT=4400 npm start
```

Use a separate `HOME` as well as `WORCA_HOME`: settings live under
`$HOME/.worca-cc`, and a second server on your real home shares the live UI's
database and runs its startup sweeps against your real runs. To commit fixes on
`X` itself, discard the run's checkout first, then `git worktree add ../try-X X`.

## Mock mode

The whole pipeline runs **fully offline** (no `claude` spawn, no tokens) with
a deterministic mock that still produces real artifact files:

```bash
npm run smoke              # single mock pipeline into .worca-cc-smoke
npm run smoke:workspace    # mock workspace (multi-project) run
npm run smoke:plugin       # mock plugin-sourced run
```

Set `WORCA_MOCK=1` (or pass `--mock`) on any run to use the mock path. Use it
for UI work, engine work, and reproducing bugs cheaply.

## Testing

```bash
npm test
```

This runs the full `node:test` suite (`test/*.mjs`) against an isolated
`WORCA_HOME`. No network, no Claude, no API keys needed.

One full suite runs at a time on a machine: a second `npm test` (another
worktree, a Worca run) waits for the first and says so, again when the holder
changes and every 5 minutes. The lock is
`/tmp/worca-cc-full-suite-<uid>.lock` (on Windows, the temp folder), so runs with their own
`TMPDIR` share it; `WORCA_TEST_LOCK_FILE` moves it and `WORCA_TEST_NO_LOCK=1`
skips the wait. The wait has its own limit: 30 minutes by default
(`WORCA_TEST_LOCK_WAIT_MIN`, in minutes, fractions allowed; `0` tries once and
does not wait; a value that is not a number of minutes, 0 or more, is refused
with exit 2). A run that does not get the lock in time starts no test. Once the
lock is taken, the suite itself is stopped after 60 minutes
(`WORCA_TEST_SUITE_TIMEOUT_MIN`); the two limits never add up into one.

The runner's last line on stdout says how the run ended, in which phase, what it
covered and its exit code, for example
`test run: RUN TIMEOUT · phase run · full suite, 1412 files · exit 4 — …`:

| Exit | Outcome | Phase |
|---|---|---|
| 0 | passed | run |
| 1 | red tests, or the real-claude guard failed | run |
| 2 | bad flags or settings (no summary line) | — |
| 3 | queue timeout: the lock was not free in time, no test ran | queue |
| 4 | run timeout: the suite hit its limit; the line names the files that did not finish | run |
| 5 | refused: an unchanged relaunch of a full suite that timed out | preflight, or queue when the run it waited behind timed out |
| 130 / 143 | interrupted by SIGINT / SIGTERM | queue or run |

A full suite that runs past its limit is not started again blind. The runner
records it beside the lock (`/tmp/worca-cc-full-suite-<uid>.timeouts.json`) and
refuses an identical relaunch for 24 hours, or until a run of the same tier in
that checkout finishes (green or red); a fast-tier run never clears the full
suite's record. Identical means the same checkout folder,
`HEAD`, working tree (tracked changes and untracked files), tier, selected
files and Node version; a higher limit, a longer wait or another
`--concurrency` is not a change. Run the unfinished files alone
(`node tools/test.mjs <file>`) and fix what hangs;
`npm test -- --rerun-after-timeout` runs it again on purpose. The guard is off (and says so)
when git cannot fingerprint the checkout, and never applies in CI, to a shard
or to a file list.

Workers default to all cores but one;
`--concurrency N` or `WORCA_TEST_CONCURRENCY` (Worca sets it in its agents'
environment, Settings › Runs › Machine load) lowers that. Timing-budget tests
stretch their budgets by the machine's load locally (`test/helpers/load-budget.mjs`);
CI keeps them strict.

### Watch a suite's progress

Two optional switches for a local suite run (`npm test`, one tier or one shard; never a file list, never CI).
Set them for one run or in your shell profile:

- `WORCA_TEST_PROGRESS=1` keeps a small progress file while the suite runs, for a status line to show:
  `worca tests 62% ▓▓▓▓▓▓░░░░ 19,840/~32,114 1 failed ~4m left`
- `WORCA_TEST_NOTIFY=1` shows a macOS notification when the suite ends, with a sound if it failed. macOS lists it
  under Script Editor: if none appears, allow that app in System Settings › Notifications.

To see progress in Claude Code, copy `tools/statusline-test-progress.sh` into your own status line script and follow
its first lines. It is a copy on purpose: your script never calls anything in this repository. Add
`"refreshInterval": 2` to `statusLine` in `~/.claude/settings.json`, or the line only moves when the chat does. When the
copy is out of date the line says `tests: update the status line snippet`: paste the current one over it.

The percentage weighs each file by its time in `test/timings.json`, and the time left follows this run's own pace. The
total is the test count of your earlier runs (`~/.cache/worca-tests/counts.json`), corrected as files finish, so your
first run shows no total.

Any project's test runner can show up in the same line. It writes `/tmp/test-progress-<uid>/<pid>.json` (in a folder
only you can write to), at least once every two minutes, and removes it at the end:

```json
{"v":1,"label":"worca","pid":4242,"percent":62,"done":19840,"total":32114,"failed":1,"etaSec":240,"updatedAt":1797150000000}
```

`updatedAt` is in milliseconds; `total` and `etaSec` may be `null`. `WORCA_TEST_PROGRESS_DIR` moves the folder.

CI runs on every pull request and every push to `dev`: the fast tier on every code change,
the slow tier when the change touches what it exercises (`test/tiers.json`;
`npm run test:fast` and `npm run test:slow` run one tier locally). A docs-only
pull request runs only the `changed paths` job, the fast tier (its tests read
pages under `docs/`) and the `CI gate` job. CI does not run the smoke scripts. Run `npm test` (and
the relevant smoke script if you touched the engine, workspace, or plugin
paths) locally before opening or updating a PR, and say so in the PR
description. A failed `CI gate` lists each failing test file by shard in its job
summary and marks `(quarantined)` the files on dev's quarantine list.
Pull requests run the fast tier on `.nvmrc`'s Node only, pushes to `dev` run it on
22.19.0, 24 and 26, and the `full-node-matrix` label runs all three on a PR from its next push.
Making the full matrix permanent on PRs is one edit to the matrix expression in
`.github/workflows/ci.yml`, together with `test/supply-chain.test.mjs`.

The shards are balanced by `test/timings.json`. Each Monday the Refresh test timings
workflow (`.github/workflows/refresh-test-timings.yml`) merges the timings of the
newest green `dev` push run into it and opens or updates one "Refresh test timings"
PR, which a maintainer reviews and merges like any other PR. A test file
with no recorded time is priced at the mean recorded time, and a tier run prints
`N test files have no recorded timing` until a refresh measures it. To refresh by
hand: `gh run download <run-id> --pattern 'test-timings-*' --dir .test-timings`, then
`npm run test:timings:merge -- .test-timings`.

To add a browser proof, write `tools/verify-<name>-cdp.mjs` on the shared harness
`tools/lib/cdp.mjs`, give it a `verify:<name>` script, and list it in
`tools/proofs.json` and in that group of the `cdp` job in `ci.yml`;
`test/proofs-manifest.test.mjs` names whatever is missing. A whole proof:

```js
import { arg, connectCdp, createProof, launchChrome, proofChecks, startProofServer } from './lib/cdp.mjs';

const proof = createProof({ checks: proofChecks(import.meta.url), capMs: 20 * 60_000 });
const home = await proof.tempDir('worca-x-home-');
const { base, load } = await startProofServer({ root: arg('--root', undefined), home, env: { WORCA_FLAGS: 'design' } });
const { addProject } = await load('src/core/projects.mjs');
const chrome = await launchChrome({ args: ['--headless=new', '--window-size=1440,900', '--use-mock-keychain'] });
const cdp = await connectCdp(chrome);
const errors = [];
cdp.on('Runtime.exceptionThrown', (p) => errors.push(p.exceptionDetails.exception?.description));
await cdp.send('Page.enable'); await cdp.send('Runtime.enable');
await cdp.send('Page.navigate', { url: `${base}/#runs` });
proof.check('no page errors', errors.length === 0, errors);
await proof.shutdown();
```

- `checks` in `tools/proofs.json` is how many checks the proof must pass; a proof that
  checks less fails. Raise the number when you add checks. A run with any flag may cover
  a part of the proof, so the number does not count for it.
- Seed data with the server's own modules, through `load`.
- To stop early, throw: the last line names the error, the exit code is 1, and Chrome,
  the server and the temp folders end by themselves. Hand anything else the proof starts
  (a CLI child, a run) to `proof.atEnd(fn)`.

A test file, extension Playwright spec or CDP proof that fails at random can be
quarantined: add it to `test/quarantine.json` with three fields, `path`,
`reason` (why it is distrusted) and `exitCondition` (what lets it come back). A
quarantined file leaves `npm test`, `npm run test:fast` and `npm run test:slow`
(and a spec or proof leaves its CI job), but still runs when you name it
(`node tools/test.mjs test/x.test.mjs`). The Quarantined tests workflow
(`.github/workflows/quarantine.yml`) runs every entry on each push to `dev` and
nightly, never blocks a merge, and lists each entry's result and pass rate over
the last 30 runs in its job summary. Leaving quarantine is a manual PR that meets
the `exitCondition` and deletes the entry along with the fix. Repeat offenders
and their verdicts are kept in `docs/test-offenders.md`: a fix or quarantine of
a listed file updates its row. Browser offenders (extension specs and CDP
proofs) are checked by 3 loaded runs of their own harness, see
`docs/test-offenders.md`. The repo admin makes `dev` require these checks by
following `docs/required-checks.md`; a renamed gate, parity or Firefox job fails
`test/required-checks.test.mjs`.

CI force-closes a test file whose process lingers after its tests (a ref'd
timer, a live server or child) and logs a `warning:` line naming the handles it
held, so the file frees its worker at once. To measure how long such a file
would stay up, run `node tools/test.mjs --measure-tails test/x.test.mjs`
(forceExit off; it prints `stayed up N s outside its tests` per file). That
figure includes the file's top-level `before`/`after` hooks, which forceExit
cannot cut. CI's tail lengths are in the
Quarantined tests workflow, in the `tail measure` job summary; they cover the
fast tier only.

A test file whose last results never reach the runner fails the run, with a line that
names it: otherwise its missing tests would look like none.

### Checks that gate merges

Three workflows decide whether a pull request into `dev` can merge; each runs on every
pull request into `dev` with no `paths` filter, so its required check always reports.
A fourth check, the ticket rule, judges the pull request's description instead of its code.
Every other workflow is listed with the reason it does not gate.

| Workflow | Gates merges | Required check | How, or why not |
|---|---|---|---|
| `ci.yml` | yes | `CI gate` | The always-running gate job; every other `ci.yml` job reports through it. |
| `parity-docker.yml` | yes | `parity (tree against the CI image)` | Its own check, on every PR into `dev`. |
| `firefox-e2e.yml` | yes | `Firefox e2e (Playwright Firefox, branch and split tree)` | Its own check, on every PR into `dev`. |
| `docker-image.yml` | no | — | Reusable `workflow_call`: builds images for release tags and the weekly rebuild, never runs on a PR. |
| `docker-rebuild.yml` | no | — | Weekly schedule and manual runs only. |
| `release-npm-app.yml` | no | — | Runs on `worca-app-v*` tags only, after merge. |
| `label-by-author.yml` | no | — | `pull_request_target` labelling: judges who opened the PR, not the change. |
| `worca-metrics-pr-events.yml` | no | — | `pull_request_target` metrics recorder: writes the `worca-metrics` branch, never checks code. |
| `pr-context.yml` | yes | `Linked issue` | The ticket rule: fails a PR whose description names no issue; the `no-issue` label is the bypass. Judges the description, not the change. |
| `quarantine.yml` | no | — | Non-blocking: runs the quarantined tests on `dev` pushes, nightly and by hand, and reports each pass rate; never runs on a pull request. |
| `refresh-test-timings.yml` | no | — | Weekly schedule and manual runs only: opens or updates the timings refresh PR, which then gets the three required checks like any PR. |

A new workflow goes in this table; `test/ci-gating-table.test.mjs` fails until it does.

While you work, `npm run test:related` runs only the test files your
uncommitted changes can affect (`-- --base origin/dev` for everything on your
branch). It follows imports and the paths tests load by name, and falls back to
the full suite when you change the runner, its config or `package.json`: it
then names every such file and says the run is the full suite, not related
tests, with the full suite's lock, queue limit and run limit. It
can't see every link, so run the full `npm test` once before you hand the
change over.

The suite guard (`test/suite-guard.test.mjs`, in the fast tier) keeps the suite from
getting slower. A new test file may not boot `ui/public/app.js` inside each of its
tests: boot it once per file with `useSharedApp` from `test/helpers/shared-app-boot.mjs`,
which resets the app before each test. Today's per-test boot files are listed in
`test/suite-guard-offenders.json`, which only shrinks: remove a file once you convert
it, never add one, and convert a listed file before you rename it. Prove a converted
file with `node tools/test.mjs FILE` (whole) and
`node tools/test-each-alone.mjs FILE` (each test on its own; it must print
`each alone: N/N passed`). The run-page and History helpers adapt to it with `runPageOn(app)`
(`test/helpers/run-page-boot.mjs`) and `detailOn(app)` (`test/helpers/history-detail-boot.mjs`), and `node
tools/ui-boot-speedup.mjs record --before A,B` froze the CI seconds before the conversions in
`test/ui-boot-speedup.json`, which `report --after C,D [--write]` compares with two later ci.yml runs. If a converted
file breaks, quarantine it in `test/quarantine.json` with a reason, or fix it forward; never put it back on the
offender list, which the guard refuses. Reverting a whole batch needs the admin bypass in
[`docs/required-checks.md`](docs/required-checks.md). A new test file
may also cost at most 20 s, read from
`test/timings.json` (the per-file seconds CI measures); it is judged only when its
time is in that file, so run `npm run test:timings` and commit the result. `node
tools/suite-guard.mjs` runs the check by hand; `--list` prints the files that boot
per test today.

It also refuses a top-level `await` below a file's first test: the runner may end the file before the tests below it are
registered, and they are lost without a word. Await above the first test, or inside a test or a hook.

The same guard keeps tests off the text of product source. A test that reads
`ui/public/app.js` and matches a regex fails when code moves or gets a new name,
and says nothing about what the code does. So a new test file may not read source
as text: check the behaviour (boot the app, call the function), and check CSS with
`styleRules()` from `test/helpers/css-rules.mjs`, which gives the rules of the
assembled sheet. The files that still read source are the keys of `sourceText` in
`test/suite-guard-offenders.json`, a second list that only shrinks.

- **What counts:** reading a `.js`, `.mjs`, `.cjs` or `.css` file under `ui/` or
  `src/` (`readFileSync`, `readFile`, `createReadStream`), a call of
  `readStyleCss` or `readServerSource`, and an import of a `test/helpers` module
  that does either. The guard follows a path through constants, `join` pieces,
  `new URL`, a local or helper function's arguments and a loop over a literal list.
- **What does not:** importing product code, `styleRules()`, and reading `.html`,
  `.json` or files outside `ui/` and `src/`.
- **What it can't see:** a path that comes from a folder listing (`readdirSync`) or
  from a loop over `ui/public/parts.json`, and source read by another program
  (`git show`, `grep`). A pass on such a test means nothing: apply the rule by hand.
- **To take a file off:** rewrite its last read, then delete its entry. The guard
  fails while a listed file no longer reads source, is gone, or has a new name, so
  convert a file before you rename it.
- **To keep a read on purpose:** some have no behaviour to test (a static import, a
  state jsdom can't reach). Write one line saying why as the entry's value. `""`
  means nobody has judged the file yet. A reason does not let a new file in.

`node tools/suite-guard.mjs --list sourceText` prints the files that read source
today.

The same guard counts test seams, the things a product module exports only so that a
test can reach in. `seams` in `test/suite-guard-offenders.json` is one number for the
whole repo, and it only shrinks. A new seam fails the check: test what the module
gives its callers, or hand in what the test needs as an argument.

- **What counts:** each member of an exported `_testing` object, and each other export
  named `_…`, `…ForTest` or `…ForTests`, in `src`, `ui`, `plugins` and `extension`.
- **What does not:** a `_testing` property inside another object, a class field, and
  `materializeForTest` and `projectsForTests`, which are product features.
- **The server's context:** tests read what the running server holds through one seam,
  `_testing.ctx` of `ui/server.mjs`. The guard does not count what stands on the
  context, so put a name there for a route or a server module, never for a test alone.
- **To move a seam:** move it. It costs one wherever it sits.
- **To lower the number:** delete the seam, run `node tools/suite-guard.mjs` and set
  `seams` to the number it prints. Run it again after you merge `dev`: when both sides
  lowered the number, git can keep a wrong one without a conflict.

### In a container

The container image ([`docs/docker.md`](docs/docker.md)) is built from the
`npm pack` tarball, so it is a test of the *package*, not the source tree:

```bash
npm run docker:build        # packs this checkout, builds ghcr.io/worca-org/worca:dev
npm run docker:smoke        # offline: CLI mock run, UI health + Host guard, SIGTERM, volume
```

Touch `docker/**`, `package.json` `files`, or anything the CLI needs at runtime,
and run both. To hack on Worca *inside* the box (a Linux `claude`, your edits
live):

```bash
cd docker
docker compose -f compose.yml -f compose.dev.yml up               # server from this checkout
docker compose -f compose.yml -f compose.dev.yml run --rm worca npm test
```

The Claude Code version baked into the image is pinned in
`docker/CLAUDE_CODE_VERSION`; bump it by PR.

## Comments

Write no comments, in code or in tests. A name, a type or a smaller function says what the code does. A test title says
what must hold, and the commit message says why the code changed. Every comment costs each agent that reads the file
tokens, and an agent can take an old one for an instruction.

Two forms may stay:

- `// Why: ` and one short line, where correct code would look wrong and a good engineer could break it. Two lines when
  data could be lost or security is at stake. In a stylesheet it is `/* Why: … */`.
- `// Usage: ` in a file that is started from the command line.

Neither holds a plan, task, review or issue code, a line number, a date or the history of the change. Tool directives
that a program reads and licence lines are not comments in this sense.

`test/comments.test.mjs` refuses everything else in JavaScript, CSS and HTML. `node tools/comments.mjs --changed` lists
what it refuses in the files you changed, and `node tools/comments.mjs --fix --changed` deletes it. In shell, Python,
Docker and workflow files nothing checks the rule: apply it by hand.

If your branch was cut before the comments were removed from `dev`, catch it up before you merge `dev`:
`git fetch --tags origin`, then `node tools/comments-catch-up.mjs`. It removes them on your branch too, so the merge has
no conflict from them. A branch without the tool can use the one of a `dev` checkout: start it from your branch's folder.

## Guards over the source

Some tests read the source tree and fail on a pattern, not on a behaviour. Their message names the file, and often
what to do. The table has the ones that a change is most likely to meet; the guards for the suite, comments,
`src/shared/`, UI levels, looks and flags are described in their own sections.

| Test | It fails on |
|---|---|
| `test/size-caps.test.mjs` | A code file under `src`, `ui` or `tools` that is over 1,000 lines without a cap, or over its cap in `tools/split-by-feature/size-caps.json`. Move code out, then run `node tools/split-by-feature.mjs --write-caps`, which lowers the cap. |
| `test/no-duplicate-imports.test.mjs` | Two import statements for one module in one file, or an imported name that the file does not use. |
| `test/deps-passed.test.mjs` | A `create…({ deps })` function under `ui/public` that is not handed a dep it reads, or is handed one that nobody reads. |
| `test/core-import-floor.test.mjs`, `test/runs-import-floor.test.mjs` | A module at the bottom of `src/core/` (the data folder, the database, the run store) that imports one standing on it, or product code that imports the run store through `src/core/artifacts.mjs`. |
| `test/server-package-files.test.mjs` | A module of the web server that the npm package or the `engine` filter of `ci.yml` leaves out, or one that imports `ui/server.mjs` back. |
| `test/route-errors.test.mjs` | A route that answers a 5xx with an error's own text, unscrubbed. |
| `test/git-raw-spawn-lint.test.mjs` | A git call in `src/` that starts git by itself, turns the git guard off or adds a worktree past `guardedWorktreeAdd`, and is not listed there with its reason. Use `runGit` (`src/core/git-run.mjs`). |
| `test/engine-cli-guard.test.mjs` | An engine under `src/core/engines/` that starts its CLI past the shared resolver, or through a shell. |
| `test/secrets-doors.test.mjs` | A module that opens a secret file which belongs to another store, or that loads the vault from outside `src/core/secrets/`. |
| `test/ask-redact.test.mjs` | Text that is cut before its credentials are masked: half a key is no longer recognised. |
| `test/run-log-tail.test.mjs` | A plain `readFile` on a file that a run left behind: it would follow a link. |
| `test/public-assets.test.mjs` | A test or a tool that reads `ui/public/style.css`, `ui/public/index.html` or `ui/server.mjs` by its path instead of through `readStyleCss`, `readIndexHtml` or `readServerSource`. (A new test reads no source as text, see Testing.) |
| `test/windows-paths.test.mjs` | `new URL(…, import.meta.url).pathname` used as a file path in code that runs in Node: it is wrong on Windows. |
| `test/gate-audit-actor.test.mjs` | `.catch(() => {})` after `appendAudit(…)` or `_persist()` in `src` or `ui`: they never reject. |
| `test/ui-css-collisions.test.mjs` | Two stylesheets that give one property of one selector different values. |
| `test/ui-stacking-layers.test.mjs` | A `z-index` of 10 or more that is not one of the `--z-*` layers. |
| `test/comments.test.mjs` | A comment in JavaScript, CSS or HTML that is not a short `Why: ` or `Usage: ` line, a tool directive or a licence. See Comments. |
| `test/issue-number-names.test.mjs` | An issue number in the name of a tool, a test, an npm script, a workflow or a job. |

## Project structure

```
src/core/        engine: protocol, store (SQLite), runs/ (the run store), preflight,
                 claude-runner, phases, orchestrator
src/cli/         worca-cc.mjs — the `worca` bin; commands.mjs — its commands, one file each
src/shared/      rules and tables that more than one side reads (server, CLI, browser)
src/broker/      `worca broker`: the credential broker, which holds the keys apart from the runs
src/egress/      `worca egress`: the sidecar that holds a corporate proxy's login
ui/              server.mjs (express + ws), server/ (its parts), routes/<feature>/ (its HTTP routes) and
                 public/ (vanilla single-page UI); a feature's JS lives in public/<feature>/
plugins/         the plugins that ship with Worca: task sources, chat channels, MCP servers
extension/       the browser extension's source
agents/          data-driven agent set: prompt (worca-cc-<role>.md)
                 + metadata sidecar (<key>.meta.json) per agent
skills/          worca/SKILL.md — the installable /worca skill
scripts/         built-in script cards: <key>.meta.json + the program it names (see agents/)
tools/           install.mjs (copy agents + skill into a project), smoke runners, CDP verifiers
test/            node:test suite
docs/            RELEASING.md and other docs
```

Put a new UI module in `ui/public/<feature>/`, beside the feature's CSS and markup. Many older ones still sit
directly in `ui/public/`: move such a module into its folder in the change that reworks it, not in a move of its own.

`src/shared/` is pure ESM that the server, the CLI and the browser can all load; the server serves it at `/src/shared`.
A module there imports only other modules of `src/shared/`: no `node:` built-in, nothing of `src/core/`, no package. It
reads no DOM, no `process` and no network, and has no top-level `let` or `var`. A rule that both sides need lives
there once, and `src/core/` may re-export it; a rule that only one side uses may live there too. Nothing outside
`ui/public/` imports a module of `ui/public/`. `test/shared-graph-purity.test.mjs` checks all of this.

Note: `agents/` (the shipped, data-driven agent set) is **not** the same thing
as `.claude/agents/` (Claude Code agents used to develop this repo). Changes to
pipeline agent behavior belong in `agents/`.

## UI levels

The web UI has an interface mode (**Simple**, **Advanced**, **Expert**) that
decides how much is on screen. Anything you add to `ui/public/` that a user can
see needs a level. [`docs/ui-levels.md`](docs/ui-levels.md) has the questions
that decide it, the few rules the mode never breaks (a blocking prompt is never
hidden; a non-default value stays visible; the mode is a view preference, not a
permission), how to tag an element, and the catalogue to update.
`test/ui-levels.test.mjs` fails on a nav item, Settings tab or card, or detail
tab with no level.

A UI change also follows [`docs/design-system.md`](docs/design-system.md) › The rule: feature CSS may place a
library component but not change how it looks (`test/ui-library-look.test.mjs` fails a new violation; the `worca-ui`
skill says which class to use).

### The UI kit and the jig

Two developer tools draw the UI library from `tools/kit/registry.mjs`. Both are off by default and read `WORCA_KIT` once,
when the server starts: unset, empty, `0` and `false` are off, anything else is on.

```bash
WORCA_KIT=1 HOME=/tmp/worca-kit WORCA_HOME=/tmp/worca-kit PORT=4401 npm start
# /kit            every component, light and dark, side by side
# /?jig=1#runs    any page with the inspector (hold Shift) and the token dock
```

The code is in `tools/kit/`, which the npm package and the published image do not ship, so a hosted install answers `/kit`
like any unknown route. Use a scratch `HOME` and `WORCA_HOME`, as in "Trying a change a Worca run made". What each tool
shows and its known gaps are in [`docs/design-system.md`](docs/design-system.md) › The kit and The jig.

## Feature flags

New experimental UI ships behind a flag, off by default: one entry in
`src/shared/flags/registry.mjs`, then `data-flag="key"` in markup or `flagOn('key')` in code, and
`requireFlag('key')` on its routes. Every flag has an owner and a review date at most 90 days out;
CI fails when a flag is past it or when code names a flag the registry does not have. How to add,
graduate and remove one: [`docs/feature-flags.md`](docs/feature-flags.md).

## Pull request workflow

- **An issue comes first.** Every PR names the issue it belongs to in its description:
  `Closes #123`, or `Refs #123` when the issue should stay open. No issue yet? Open one
  and say what the change is for. The **Linked issue** check fails without it, and it is required to merge; a
  maintainer can add the `no-issue` label for a PR that needs none (a typo fix, a release).
- Area labels (`area:chat`, `area:runs`, `area:requirements`, …) are added automatically from the
  feature folders and page modules the PR touches. The mapping is the `AREAS` list in
  [`.github/scripts/pr-context.cjs`](.github/scripts/pr-context.cjs).
- Branch from `dev`, open the PR with **base `dev`**.
- PRs are integrated with **merge commits** (no squash, no rebase-merge).
- Once a PR is under review, **never rebase or force-push it**, reviewers'
  context must stay valid. To pick up newer `dev`, **merge `dev` into your
  branch** instead.
- Stacked PRs are fine: base the child PR on the parent's branch
  (`--base feat/<parent>`) and retarget it to `dev` after the parent merges.
- Run the tests locally first (see [Testing](#testing)); CI runs too, but it
  may skip the slow tier and never runs the smoke scripts.
- A PR that adds UI names the level of each new element and updates the
  catalogue in [`docs/ui-levels.md`](docs/ui-levels.md).

## Releasing

Releases are **tag-driven**: pushing an annotated `worca-app-v<version>` tag
(created by `npm version`) triggers the GitHub Actions workflow that tests and
publishes `@worca/app` to npm with provenance. Nobody runs `npm publish` by
hand for an established package.

See [`docs/RELEASING.md`](docs/RELEASING.md) for the full process, including
release candidates (`-rc.N`), dist-tags, and the one-time setup for new
package names.

## Contributor terms

Opening a pull request means you accept the
[Developer Certificate of Origin 1.1](DCO) (DCO) for that contribution. In
short, you confirm that you have the right to submit the work.

- **License.** Your contribution is accepted under the project's
  [MIT License](LICENSE).
- **No extra setup.** You don't need a `Signed-off-by` line, `git commit -s`,
  or any special Git setup. Opening the pull request is enough.
- **AI help is fine.** AI agents may help write a contribution. The person who
  opens the pull request, or on whose behalf it is opened, is responsible for
  it.
- **Only submit what you may submit.** Don't submit code you don't have the
  right to submit.
- **Employers and others.** If your employer or anyone else may hold rights in
  your contribution, get their permission before you submit it.
- **Unclear origin.** If the origin or licensing of a contribution is unclear,
  maintainers may ask for more information, request changes, or remove it.

This section explains how the project accepts contributions. It is not legal
advice.
