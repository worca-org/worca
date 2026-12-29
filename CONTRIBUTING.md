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
  that major, and on `dev` CI also runs the tests on the exact floor and on the newest version.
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
the SQLite database and artifact store at a throwaway directory (the tests and
the smoke scripts already do this).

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
HOME=/tmp/worca-try WORCA_HOME=/tmp/worca-try WORCA_SETTINGS_FILE=/tmp/worca-try/.worca-cc/settings.json PORT=4400 npm start
```

Set all three: `HOME`, `WORCA_HOME` and `WORCA_SETTINGS_FILE`. A linked worktree
such as `../try-X` refuses to open your real home and ends with one sentence that
says so. An ordinary second clone does not refuse: started without the three, it
shares the live UI's database and runs its startup sweeps against your real runs.
See [Which copies of Worca may open your data](docs/storage.md#which-copies-of-worca-may-open-your-data).
To commit fixes on `X` itself, discard the run's checkout first, then
`git worktree add ../try-X X`.

## Mock mode

The whole pipeline runs **fully offline** (no `claude` spawn, no tokens) with
a deterministic mock that still produces real artifact files:

```bash
mkdir -p sandbox           # the project of both smoke runs; git ignores it
npm run smoke              # one mock run into .worca-cc-smoke
npm run smoke:auto         # the same, and Worca picks the workflow
```

Set `WORCA_MOCK=1` (or pass `--mock`) on any run to use the mock path. Use it
for UI work, engine work, and reproducing bugs cheaply.

## Testing

```bash
npm test                                  # the whole suite, a few minutes
npm test -- test/<file>.test.mjs          # only the files you name
npm run check                             # no tests, seconds: the rules below, against origin/dev
```

`npm test` runs `test/*.test.mjs` with `node:test`. It needs no Claude and no API keys: the tests get a fresh home folder
without your credentials and settings, and a test that starts the real `claude` makes the run red. The last lines name
each failed test. `--concurrency N` or `WORCA_TEST_CONCURRENCY` (Worca sets it for its agents, Settings › Runs › Machine
load) lowers the number of files that run at once. Some tests drive a headless Chrome; without one they are skipped.

**Which tests stay.** A change leaves no new test behind. Work test-first for every change that can plausibly break, in test
files of your own. In a Worca run the step "Discard tests" removes them; outside of one, delete them before you open the
pull request. An old test that your change made wrong is corrected, or deleted when what it checked is gone.

The workflow "Tests from past runs" looks back over finished runs and adds the few tests that are worth it. Besides that
only the owner asks for one. Each lasting test stands for a way a person loses data, access or a secret, money, the main
flow or a contract with something outside, and nobody would notice. Every table row counts. Write no lasting test for
wording, looks, layout or source text.

**The ceiling.** `test/cap.json` holds the most tests and the most kilobytes of test code the repository may have, and
`npm run check` keeps to it. At the ceiling a new test takes the place of an old one, and only the owner raises it. So that
tests can be counted, one test is one `test()` at the left edge of a file in `test/`: no loop around it, no `describe`, no
subtest. Loop inside the test.

**A red test your change did not touch.** Run it once more alone. If it is red again, look whether your change caused it:
the test uses something you changed, or it is green without your change. Then fix it, also when you cannot tell. Only a test
that is red the same way without your change is left alone, and you name it in the pull request.

**CI** (`.github/workflows/ci.yml`) runs `npm run check` and `npm test` on every pull request that changes more than
documents, and the browser extension and the container image when their files change. A push to `dev` runs everything, the
tests on Node 22.19.0, 24 and 26, and a release needs that run to be green. `CI gate` is the one job that reports for all
of them. [`docs/required-checks.md`](docs/required-checks.md) says how an admin makes it required.

### A branch from before the test cut

`dev` once had 36,000 tests. A branch from that time commits its work and then runs `bash tools/tests-catch-up.sh` in its
folder instead of merging `dev`; a branch without the file uses the one of a `dev` checkout. It takes the branch's tests out
of the merge, merges `dev`, and says which new test files it left out. Solve conflicts in the product code, commit, run it
again. Then `npm run check` and `npm test`. If the branch also has old comments, do the step under [Comments](#comments)
first.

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

`npm run check` refuses everything else in JavaScript, CSS and HTML, and `node tools/comments.mjs --fix --changed` deletes
it from the files you changed. In shell, Python,
Docker and workflow files nothing checks the rule: apply it by hand.

If your branch was cut before the comments were removed from `dev`, do not merge `dev` by hand:
`git fetch --tags origin`, then `node tools/comments-catch-up.mjs`, which removes them on your branch too, then
`bash tools/tests-catch-up.sh`, which merges `dev` (see
[A branch from before the test cut](#a-branch-from-before-the-test-cut)). A branch without these files uses the ones of a
`dev` checkout: start them from your branch's folder.

## What `npm run check` refuses

It compares your work with `origin/dev` (or with the commit in `CHECK_BASE`), so what is there already passes. Each red
line names the file and says what to do.

| Rule | It refuses |
|---|---|
| `comments` | A comment in JavaScript, CSS or HTML that is not a short `Why: ` or `Usage: ` line, a tool directive or a licence. See Comments. |
| `look` | A new look on a library component in feature CSS. See UI levels. |
| `tokens` | A typed colour, or a corner in px, where [`docs/design-system.md`](docs/design-system.md) has a token. |
| `doors` | A git call in `src/` past `runGit` (`src/core/git-run.mjs`), an engine that starts its program by itself, a stored secret read past the store that owns it. |
| `pins` | A GitHub action or a base image that is not pinned to a commit or a digest. |
| `tests` | More tests or more test code than `test/cap.json` allows, a test that cannot be counted, a raised ceiling. See Testing. |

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
tools/           install.mjs (copy agents + skill into a project), test.mjs, check.mjs, builds
test/            node:test suite
docs/            RELEASING.md and other docs
```

Put a new UI module in `ui/public/<feature>/`, beside the feature's CSS and markup. Many older ones still sit
directly in `ui/public/`: move such a module into its folder in the change that reworks it, not in a move of its own.

`src/shared/` is pure ESM that the server, the CLI and the browser can all load; the server serves it at `/src/shared`.
A module there imports only other modules of `src/shared/`: no `node:` built-in, nothing of `src/core/`, no package. It
reads no DOM, no `process` and no network, and has no top-level `let` or `var`. A rule that both sides need lives
there once, and `src/core/` may re-export it; a rule that only one side uses may live there too. Nothing outside
`ui/public/` imports a module of `ui/public/`.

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

A UI change also follows [`docs/design-system.md`](docs/design-system.md) › The rule: feature CSS may place a
library component but not change how it looks (`npm run check` refuses a new violation; the `worca-ui` skill says which
class to use).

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
`requireFlag('key')` on its routes. Every flag has an owner and a review date at most 90 days out. How to add,
graduate and remove one: [`docs/feature-flags.md`](docs/feature-flags.md).

## Pull request workflow

- **An issue comes first.** Every PR names the issue it belongs to in its description:
  `Closes #123`, or `Refs #123` when the issue should stay open. No issue yet? Open one
  and say what the change is for. The **Linked issue** check fails without it; a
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
- Run `npm run check` and `npm test` first (see [Testing](#testing)).
- A PR that adds UI names the level of each new element and updates the
  catalogue in [`docs/ui-levels.md`](docs/ui-levels.md).
- The PR review checks a pull request against the rules in `.worca/pr-review/` on the base branch; see
  [The rules of this repository](docs/pr-review.md#the-rules-of-this-repository).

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
