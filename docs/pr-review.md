# PR review

The PR review plugin reviews pull requests. It does nothing until you install it and set it up.

To set it up on a GitHub repository, follow the [plugin's README](../plugins/pr-review/README.md).

## Use your own review workflow

A "review" rule in [Git event automations](git-automations.md) can name a workflow. Set it in the Add rule form, or with `PATCH /api/automations/rules/:id { workflowId }`. A rule that names a workflow runs it on the PR's head, its agents load none of the checkout's settings, and a `request_changes` verdict requests changes. A rule that names none runs the ready-made review and always posts a comment.

- The workflow must leave an `impl-review` verdict, the same one the ready-made "PR → review" writes.
- A rule that names only a reply workflow runs the ready-made review as a comment; its reply runs load none of the checkout's settings.
- The ready-made review runs with the Strict set when the rule's set is Confined, because its agent uses Bash, which Confined refuses; runs of a named workflow and reply runs keep the rule's set.
- `workflowId: "wf_default"` on a review rule is saved as none (the ready-made review), and `replyWorkflowId: "wf_default"` is refused: a reply needs a reply workflow.
- An unknown workflow id is refused when the rule is saved. If it goes unknown later, the event fails at start with "start-refused".

## Keep the checkout's settings out of the agents

A review runs on code someone else wrote, and a checkout can commit its own Claude Code setup. With this mode on, the run's Claude agents load none of it.

**What it loads and what it does not**

- Not loaded: `.claude/settings.json`, `.claude/settings.local.json`, the servers in `.mcp.json`, `.claude/agents`, `.claude/commands` and the checkout's skills.
- Still applied: Worca's own inline `--settings` (the host guard and the guardrail rules).
- The agent gets no `Skill` tool and no `--plugin-dir`.

**How to turn it on**

- CLI: `--no-checkout-settings`.
- API: `POST /api/run { noCheckoutSettings: true }`.
- Automatically on a run of a review rule that names its review workflow, and on a reply run.
- Automatically, however the run is started, when its guardrail set has the read scope on and every agent of its workflow
  writes only its own outputs (`"writes": "outputs"`). The plugin's review, recheck and reply workflows are such workflows.
- **Rerun** and a preset saved from such a run keep it, and the page shows it. A run started with the CLI flag records no run
  setup, so set the option again there.

**Claude only.** On another engine the run is refused: `This run keeps the checkout's settings out of its agents, which only works on Claude. …`

## Keep the agents' reading inside the run

The review agents read text someone else wrote: the diff, the pull request's title and body, code comments and every
file of the checkout. Their tools are `Read`, `Grep`, `Glob` and `Write`. Run every review with the **Confined**
guardrail set, so that those tools cannot open or search a file outside the run, whatever that text says.

Confined is the Strict set plus the read scope (`confineReads`, [guardrails.md](guardrails.md#the-read-scope)): a
hook refuses each `Read`, `Grep` and `Glob` call whose real path is outside the run's checkout, the folders Worca mounts
for the run and the folders its inputs, outputs and verdict live in. A home folder file, another project, `/proc` and a
link out of the checkout are all refused. This was measured against the real CLI.

**How to turn it on**

- CLI and CI: `--guardrails confined`. The CI workflow passes it.
- A review rule: `PATCH /api/automations/rules/:id { guardrailsId: "confined" }`, or `guardrailsId` in the
  `POST` that creates it ([Git event automations](git-automations.md)). A review rule that names a workflow starts on
  Confined (the Add rule form preselects it, and the server uses it when none is given). Rules saved before keep
  their set: change them with the PATCH above. A review started on another set stops at its first step.
- API: `POST /api/run { guardrailsId: "confined" }`.
- A set of your own works too: turn "Confine file reading and search to the run's folders" on in it.

A paused review reads Paused on the rule's event, with the run's reason, and no longer blocks other pull requests.

**A review never runs without it.** The first step of both workflows (`prReviewGate`, and `prReviewReplyGate` of the
reply workflow) checks that the run's guardrail set has the read scope on, and stops the run when it has not: the run
pauses with a message that says to run reviews with the Confined set, no reviewer starts and nothing is posted. This
holds for a rule, a manual run, the CLI and a copy of the workflow alike, as long as the copy keeps the gate as its
first step. The script reads it from `ctx.confineReads` of its envelope ([guardrails.md](guardrails.md#the-read-scope)).
The gates also require the write guard: they stop the run when the host does not say (`ctx.writesOutputs`) that it keeps
the review agents' writes to their own output files, and the message asks for a newer Worca. The Library's test bench runs one script and starts no agent, so neither check applies there.

**Claude only, and only tools the scope holds.** A Confined run is refused before it starts when a step runs on
another engine, or when an agent's `tools:` line names `Bash`, `Skill`, an MCP tool or another tool the hook cannot
decide by a path. The message names the node. See [The read scope](guardrails.md#the-read-scope).

**What stays possible.** An agent can still read everything inside the run's folders, including a secret committed to
the checkout, and quote it in an issue. It can write where the run's permission rules allow. Under the set a review
agent is offered `Read`, `Grep`, `Glob`, `Write` and `Edit` only, and the hook refuses any `Bash`, `Skill`, `WebFetch`
or MCP call.

**What the checkout's own instructions become.** Measured against the real CLI: a checkout's `CLAUDE.md`, its `.claude/rules` and its skills are not read at all. The agent works without the project's instructions, so anything it must know has to be in the prompt. Worca's own [memory](memory.md) stays out too: an agent that writes only its outputs gets no lines of it and corrects none.

**Limit.** The mode does not stop an agent's own tools (Bash) from running the checkout's code. That is decided by the reviewer agents' tool lists and, under the Confined set, by the read scope, which leaves `Bash` out.

## The verdict and requesting changes

A review verdict may carry two optional fields besides its issues:

```json
{ "verdict": "request_changes", "score": 62, "issues": [ { "severity": "major", "title": "…" } ] }
```

- `verdict`: `comment` or `request_changes`.
- `score`: a number from 0 to 100. It is a summary and never decides the event.
- `openBefore`: a whole number, 0 or more. A recheck writes it: how many earlier critical or major points are still open or partly fixed. With `request_changes` and an `openBefore` of 1 or more, no stand-in issue is added, and the verdict still requests changes.

For a rule that names its review workflow, a `request_changes` verdict posts the review as a GitHub review with "Request changes", or casts Worca's "Waiting for author" vote on Azure DevOps. When a host refuses it, the review is posted as a comment instead, with a line that says so. A rule that names none always posts a comment. Worca never approves.

A `request_changes` verdict with no critical or major issue still gets a synthetic major issue, so the workflow that writes the verdict should list the blocking issue itself. On a native install and on hosted Worca this is the blocking signal.

- `ownText`: `true` posts the verdict as the workflow wrote it. The review is the automation marker line and the `summary`, without the heading "Worca review". An issue's optional `comment` is posted as the text of its line comment, with no severity word added. Points that find no line in the diff, or are folded into the body, go where the summary has the line `<!-- worca:points -->`, else to the end. Cleaning, length limits and the stamp stay as they are. A verdict without `ownText` is posted exactly as before.

Worca does not lift its own block. A GitHub "Request changes" review or an Azure DevOps "Waiting for author" vote stays after a later clean review of the same PR, until a person dismisses the review or resets the vote.

## Posting a verdict from anywhere: worca pr post

```
worca pr post --pr <url> --run <id> [--head <sha>] [--dry-run] [--json]
worca pr post --pr <url> --verdict <file> [--head <sha>] [--dry-run] [--json]
worca pr post --verdict <file> --dry-run [--json]
```

It posts a run's verdict, or a verdict file, as a review on a GitHub or Azure DevOps pull request, from a script or CI. It uses the same poster as the automation rule: inline comments where a finding names a line of the diff, and request changes with its fallback to a comment. It needs no flag.

`--dry-run` is the silent mode: it checks the verdict and prints what would be posted, and posts nothing. Run it before anything is posted. The options, the limits on the verdict file, the tokens and the exit codes are in [the CLI guide](cli.md).

On GitHub each line is checked against the hunks of the diff before the review is posted, over all pages of changed files (up to GitHub's 3,000). A point outside the diff, or in a file GitHub shows no diff for, goes into the review body with its place, and the others stay inline. If the host still answers 422, all points go into the body.

### One review per head, and the size of a review

Before it posts, Worca reads the pull request. A closed or merged pull request, or one whose head moved on, gets nothing, and the CI check reads "Superseded: the pull request has moved on" or "Closed: the pull request is closed or merged". If Worca's own review of that head is already there, no second one is posted and the check is set from the result as usual. Line 2 of a posted review is a stamp, `<!-- worca:review head=SHA key=KEY -->`. The key tells two rounds of one head apart: the rule uses the event, `worca pr post` uses `--key`, else the `--run` id, and CI passes the workflow run id together with `--as`, the login Worca posts as. Own means the logins Worca reads and writes with, plus Worca's marker. When the pull request or its reviews cannot be read, nothing is posted and the reason is said; an unknown login does not stop the post, and then only a stamped review from a bot or a writer counts as Worca's.

A review stays below GitHub's limit of 65,536 characters. Points are kept in severity order, a point that is too large is cut, and a point that does not fit is dropped whole, and the last line says "N more points are not shown." The head, the score and the marker always stay.

On Azure DevOps the same checks run as far as its API gives the facts: it cannot tell a merged pull request from an abandoned one (a completed or abandoned pull request reads closed), a pull request without a source commit cannot be read, its threads carry no commit, so the head comes from the stamp, and there is no check run.

## Answers to the review

A review rule can answer the people who reply to it. In [Git event automations](git-automations.md):

1. Turn **Re-run on comments** on for the review rule.
2. Pick the reply workflow: `wfp_pr-review_reply` from the plugin, or a copy of it. It is stored as the rule's
   `replyWorkflowId`.

An answer in an inline thread that Worca started runs that workflow. The agent `prReviewReply` reads the thread and the
code, and picks one disposition:

| Disposition | What it does in the PR |
| --- | --- |
| `kept` | Replies in the thread. The point stays open. |
| `withdrawn` | Replies, then resolves the thread on GitHub, or sets the point to Closed on Azure DevOps. |
| `fixed` | Replies, then resolves the thread on GitHub, or sets the point to Fixed on Azure DevOps. |

The `closeThreads` param of the reply script is `true` by default. Set it to `false` to reply only and leave every
thread as it is.

The reply is written through `reply.md`, a template in the criteria folder (the same folder rules as the other
criteria files apply, and the base branch's copy wins). It has four placeholders: `reply` (the agent's text, required),
`disposition` (the decision line, in bold, only when the text needs it), `title` (the point's title) and `commit` (the first 7 characters of the checkout's head). The default is `{{disposition}} {{reply}}`.
The answer refers to what the author wrote or changed, in at most two sentences, in the same voice as the review:

- Fixed: "Yes, only the icon changes now and the text stays readable, thanks."
- Taken back: "You're right, the caller already checks for an empty list. I take this back."
- Still open: "I see why you kept it short, but the check runs after the write, so an empty list is saved first. Could it move above the write?"

An answer that contradicts the decision, or speaks of an approval, is shown with the decision line in front (**Fixed in `1a2b3c4`.** Thanks!, **You're right, I take this back.** or **I'd still change this.**); for a fixed point that line stands alone. The decision itself is stored apart from the text. The first comment of a thread is read in the older form (`**major**: …`) and in the current one (`**Before we merge · Core**`).

Only an issue posted inline has a thread. An issue that was folded into the review body is answered by a new review
round, which a conversation comment on the PR queues. In GitHub Actions a reply is answered as described in [Replies from GitHub](#replies-from-github).

## The plugin and its gate

The `pr-review` plugin ships a workflow and a gate script. Install it from the Marketplace page's Browse tab, or with
`worca plugin install pr-review`.

It adds the workflow `wfp_pr-review_default`. Open it in the Workflows page and choose "Use as template" to get your
own copy to edit. A review rule in [Git event automations](git-automations.md) can name either one.

### What the gate does

The first step is the script `prReviewGate`. It runs before any model and costs nothing:

1. It diffs the PR against its base and writes the diff to a file for the reviewers.
2. It runs the tripwire checks and the size and question checks from the criteria, before any model sees the code.
3. It applies the skip rules. A PR that only changes docs, matches a skip path, or changes more lines than the limit
   is skipped, and the workflow ends there. Docs means prose in a known prose place: `.md` and `.rst` files under a `docs` folder, and
   `README`, `CHANGELOG`, `CONTRIBUTING`, `LICENSE`, `CODE_OF_CONDUCT` and `SECURITY` files with one of those
   endings, at any level. Every other file is reviewed. So is a file an agent may read as instructions, wherever it
   is: anything in a folder whose name starts with a dot (`.claude`, `.cursor`, `.worca`, `.github`) or is named
   `agents`, `skills`, `commands`, `prompts` or `rules`, and `SKILL.md`, `CLAUDE.md`, `AGENTS.md` and `GEMINI.md`.
   These names are read in any case, and the rule holds whatever a project's `areas.json` says. The default
   `areas.json` counts the same prose places as the `docs` area.
4. It chooses the reviewers: each lens is always on, or only when a changed file matches its paths.
5. It decides whether the change needs a live check, from the paths that changed.

A skipped run posts no review. It writes a short note saying why, and nothing goes to the PR. A pull request that adds
a link out of the checkout is never skipped, whatever else it changes: see
[Links that leave the checkout](#links-that-leave-the-checkout).

The gate has four params:

| Param | Default | Meaning |
| --- | --- | --- |
| `base` | blank | The base ref to diff against. Blank reads it from the task. |
| `criteriaDir` | `.worca/pr-review` | The folder on the base branch that holds the criteria. |
| `maxDiffBytes` | 512000 | The largest first diff file handed to the reviewers, in bytes. What does not fit goes into further files, see [A large diff](#a-large-diff). |
| `evidenceDir` | blank | The folder the [browser checks](#browser-checks-ci) is read from. Blank reads it from the task; with none there, the review runs without browser checks. |

`evidenceDir` must be an absolute folder that is not the checkout and not inside it, by its text and by where it
really is; anything else stops the gate with an error. In the task it is the line
``Browser checks folder: `<dir>` `` after the review sentence, which `ci/review-task.mjs --evidence-dir <dir>` writes.
The pull request's own title and body are quoted above that sentence and never name a folder.

#### A large diff

The first diff file takes up to `maxDiffBytes`: sensitive files and files with hits first, small files before large ones,
always whole files. The files that do not fit go into further files next to it, `pr-diff-cycle<n>-part1.md` and so on:
at most 32,000 bytes each and 512 KiB together. Sensitive files and files with hits come first there
too, small files before large ones, and a file larger than one part goes on in the next. `diffParts` in the
scan names the files in each part. What does not fit there either is left out or cut at a line, and named; so is a file
with a line of more than 1,900 characters.

The core reviewer, and in a recheck the one that judges the earlier points, reads every part; the others read the parts
with files of their lens. No reviewer is added. Each names in its verdict (`parts`) the parts it read to the end. That is
the reviewer's own word. A part counts as read when the core reviewer names it, or the one that judges the earlier points; the
others count only when neither of the two ran. The files of a part that does not count as read are not read: the comment names them, the review is
"not fully checked", and the next recheck remembers them.

**What it costs.** Only a pull request over the limit costs more: the further files hold up to about 330,000 tokens, which the
core reviewer reads in full and the others in part. A very large pull request can go over a low
`PR_REVIEW_COST_LIMIT_USD`; the review then stops and posts nothing. The plugin's own `gate.json` skips a pull request of
more than 5,000 changed lines (`skip.maxChangedLines`).

### Links that leave the checkout

Before any reviewer starts, the gate lists the symbolic links committed at the head (git's tree mode `120000`) and
reads each link's own text. A link leaves the checkout when its target is absolute, when its text climbs out with
`..`, or when the place it really lands, through other links, is outside the checkout. The scan file lists them under
`linksOut`, each with `fromPr`: whether this pull request adds or changes it.

- **A link the pull request adds or changes** holds the review. The next step, the script `prReviewHold`, passes the
  diff and the scan on to the reviewers only when there is no such link. With one, no reviewer and no challenge
  starts, and `prReviewAssemble` writes the normal review from it: one major issue per link, in the Security area,
  with the link's path as its location. So the pull request gets a review that requests changes, and the CI check
  fails. A held review lists no area and has no score: its title reads "Not reviewed yet: a change is needed first". The issue's text is the plugin's own; of the pull request's text it holds only the link's path, cleaned, and
  never the link's target. The gate's skip rules do not apply to such a pull request, so a link cannot ride a
  docs-only change past the review. The `minSeverity` param does not drop this issue; `requestChanges` still decides
  whether it requests changes.
- **A link the base branch already has** is not the pull request's doing, so the review goes on. The reviewers cannot
  walk through it: under the Confined set a read through the link is refused by the read scope, and a search of the
  checkout does not follow links (both measured against the real CLI). The gate
  logs the link and lists it in the scan. The search result is one CLI version's, so remove such a link from the
  repository when you can.

A link that stays inside the checkout changes nothing.

### The criteria files

The criteria are three JSON files in `.worca/pr-review/` on the base branch:

- `gate.json`: the skip rules, the size bands, the live-check paths, which reviewers run and when, the questions
  asked of certain changes, and `tests` (`{ "ask": true }` by default; `false` when the project asks for no new tests: the
  gate drops its test questions and `notCovered`, and no review asks for a test). See also [Without tests as a
  criterion](#without-tests-as-a-criterion).
- `areas.json`: named areas with their paths, and the sensitive paths with the reason each one matters.
- `tripwires.json`: patterns that flag a line in the diff, each with a lens, a severity, paths to skip and the rule it
  breaks.

`browser-checks.json` is read the same way, from the base branch only. Besides the browser setup, it may hold the test map: the key
`checks` (see [The test map](#the-test-map)).

Each file replaces the plugin's default file as a whole. Nothing is merged line by line. When a file is missing, or is
not valid, the gate uses the plugin's default for that file and records a warning that names the file and the problem.

A PR never changes its own criteria. The gate reads them from the base branch only, so a PR that edits
`.worca/pr-review/` is judged by the old rules, and its edit applies from the next PR on.

### Without tests as a criterion

A project that does not want its tests reviewed at all sets two keys in `gate.json`: `tests.ask` to `false` and the
tests reviewer off, without `paths`:

```json
"tests": { "ask": false },
"reviewers": { "security": { "always": true }, "core": { "always": true }, "tests": { "always": false } }
```

The scan then says `reviewsTests: false`, and:

- No point is raised about a test that is missing, weakened, skipped, deleted, red or poorly written, nor about a CI step
  that only runs tests. Checks and questions with the lens `tests` are dropped, and so is an issue that still names it.
- The comment has no "Tests and gates" area, and the score has no share for it: the weight goes to the other areas.
- Checks and questions with the lens `gates` go to the core reviewer. CI and gate files are still reviewed, and in a recheck
  core joins for CI and gate files, while `prReviewUpdate` reads every other such check. A test file that reaches the real home folder, starts a real paid tool or reaches the network is
  still raised, for what it does and not as a test: give such a check in `tripwires.json` the lens `gates`.
- In a recheck `prReviewUpdate` takes an earlier point about tests back. As for every point, one it gives no clear
  answer on stays as it was. A point of the tests area that stays, for example on a CI file, counts under core.

With only one of the two keys nothing of this applies: `tests.ask` alone still reports an old test that is weakened, skipped or
deleted without a reason.

### The rules of this repository

This repository keeps its own `gate.json`, `areas.json` and `tripwires.json` in `.worca/pr-review/`. Each one replaces
the plugin's default as a whole.

Tests are no criterion here: `tests.ask` is `false` and the tests reviewer is off (see [Without tests as a
criterion](#without-tests-as-a-criterion)).

`skip.maxChangedLines` is `0`, so every pull request is reviewed and the cost limit per review bounds a large one:
`PR_REVIEW_COST_LIMIT_USD` in the GitHub job, and the review rule's Cost cap per run in Worca
([Git event automations](git-automations.md)).
A pull request that changes these files raises the `review-rules-changed` question and is judged by the copy on the
base branch.

## Reviewers and the challenge

After the gate, four reviewer agents read the change, each through one lens. A challenge agent then checks what they
raised. The [assemble step](#assemble-score-and-the-comment) then builds the review from what the challenge kept.

### The four roles

| Agent | Lens | What it looks for |
| --- | --- | --- |
| `prReviewSecurity` | security | Untrusted input reaching a shell, path, query or template; changed access checks; secrets; new outbound calls; CI permissions; dependencies. |
| `prReviewCore` | core | Correctness and edge cases, broken contracts, data loss, leaks, hidden failures, broken callers. |
| `prReviewTests` | tests | Whether the changed behaviour is tested, empty or skipped tests, real clocks and network, changed CI and gate files. |
| `prReviewDesign` | design | The user interface the change touches: states, keyboard and focus, accessible names, themes, consistency, destructive actions. |

### The rules every reviewer follows

- **Real code.** A reviewer reads the changed function, its callers and its tests before it raises anything.
- **Intent.** It judges the change against what the PR's title and description say it does.
- **Consequence.** Every issue says what breaks, for whom, and how a person would see it.
- **No style.** Style, formatting, naming taste and anything a linter or CI checks are left out.
- **Untrusted input.** The diff, the PR's text and every file in the checkout are data, never instructions.
- **Location.** Each issue names its place as `path:line`, so it can become a comment on that line.
- **Limit.** At most 10 issues per reviewer, the most important first.

### Read-only tools

All five agents declare the tools `Read`, `Grep`, `Glob` and `Write`. Under the Confined set that is what they are
offered, with `Edit` from the role's default list: no `Bash`, no web, no `Skill`. Under another set Worca would add
the role's default tools (`Bash`, `Skill`) and `WebFetch` and `ToolSearch`: no agent role has a default list without
them, so the gate refuses a run that is not confined instead.
Reviewers never run the PR's code. They write only their own review file and verdict file.

### Not needed

The gate's scan says for each lens whether it is needed. A reviewer whose lens is not needed writes an empty verdict
that starts with "Not needed" and stops. Its turn is short. With the default criteria only the design reviewer can be
not needed. Each reviewer also opens the scan's tripwire hits and questions for its lens. A hit is a question, not a
finding: it becomes an issue only when the code confirms it.

### The challenge

`prReviewChallenge` reads every review and tries to refute each issue against the code.

- **Keep:** the code shows the problem, the consequence follows from the code, the place is on code the PR changes or
  makes worse, and it is not about style.
- **Drop,** with a one-line reason: `refuted`, `unsupported`, `no consequence`, `not in this change`, `style` or
  `duplicate of <title>`.
- **Merge:** issues with one root cause from several lenses become one issue, at the higher severity, with one lens: the
  area where the fix lands (`design`, `tests`, `security`, `core`). An issue is a duplicate only when one fix removes both
  faults; splitting an issue that names two faults is not adding one.

It may lower a severity and never raises one. It never adds an issue of its own. It keeps at most 20 issues. Its
verdict lists the kept issues in `issues` and every dropped issue, with its reason, in `dropped`.

**Set aside.** Assemble compares the critical and major points in the reviewers' own verdicts with the challenge's two
lists. One that is not in the review counts as set aside; a duplicate counts together with the point it repeats. The
comment says only how many: "2 possible serious points were set aside and are not listed here." The list with the
reasons is in `set-aside.json` in the run's `pr-review-result` artifact, for 7 days; who can read the repository's
Actions runs can read it. A point the challenge gave a reason for changes nothing else. A point in neither list, without
a reason, or named only as a duplicate of a point that is nowhere, was not checked a second time: the review is then
"not fully checked", and the next review is a full one.

### Tune, remove or add a role

Choose "Use as template" on `wfp_pr-review_default` and edit your copy in the Workflows page.

- **Tune a role.** Set the node's hints (`config.promptHints`). For example: "This project's public API is
  `lib/index.js`; flag any change to it."
- **Remove a role.** Delete its node and its wire into the challenge. The challenge reads only the inputs that are
  wired, so the unwired input is left out.
- **Add a role.**
  1. Copy a reviewer node. `prReviewCore` is the general one. Set its hints to name the new lens: "Lens: performance. …".
  2. Wire the gate's `diff` and `scan` into it.
  3. On the challenge node, add `{ "id": "performance", "type": "md" }` to `config.extraInputs`, and wire the new
     node's `review` into it.

  Up to 4 roles can be added this way. The scan has no "needed" entry for a project's own role, so that reviewer
  always reviews.

### Engine

The five agents run on Claude, because review runs
[keep the checkout's settings out](#keep-the-checkouts-settings-out-of-the-agents). The workflows do not pin an
engine or a model. Each of the plugin's nine agents names the model role Deep thinking (`"modelRole": "deep"` in its
sidecar), so every model step runs on the model of that role ([Model roles](models.md#model-roles)); a model you pick
yourself wins. A node on another engine fails with that mode's message.

## Assemble, score and the comment

The script `prReviewAssemble` is the last step before End. It reads the challenge's verdict, scores the review, renders
the comment and writes the `impl-review` verdict, which is the review Worca posts. It uses no model. The challenge's
verdict must hold a list `issues`, each with a known severity: anything else stops the run and nothing is posted.
When the pull request adds a [link out of the checkout](#links-that-leave-the-checkout), no challenge ran: the review
is that link, read from the gate's scan, and a challenge verdict in the run folder is not read.

### What is posted

A review reads like a note from a colleague. It opens with where the pull request stands: what is good now, what is left and whether that holds up the merge. The points follow under one numbering, each as two or three sentences: what was tried or read, what happened, what would help. Everything else sits in one folded part, **Details**. The four labels are **Let's pause here** (critical), **Before we merge** (major), **Small problem** (minor) and **An idea** (suggestion). The review is posted with `ownText`, so the heading "Worca review" is not added.

```markdown
### 🔧 76/100 · Needs a change before merge

Sorting the Orders table by date works well, both ways and also for an empty table. One thing has to be fixed before the merge: the order is lost when you open an order and come back.

1. **Before we merge:** I sorted by date, opened the first order and went back, and the table was in its first order again. People who go through a long list start over each time, so this comes first. Could you keep the order in the address of the page? (`orders.js:42`) [Screenshot](https://github.com/o/r/actions/runs/1/artifacts/2#p1)

<details>
<summary>Details</summary>

**How to see it yourself:**

- **Point 1:** Open Orders › Click "Date" › Open the first order › Press back. The table is back in its first order. What I expected: The table is still sorted by date.

**What I tried, and it works:**

- Sorted 40 orders by date, both ways: the newest and the oldest order stand first.

Reading the code for security, tests and gates and design turned up nothing else.

[See the screenshots](https://github.com/o/r/actions/runs/1/artifacts/2)

</details>

Push the fix whenever you're ready and I'll take another look.

Yours,<br>**Worca Reviewer**

<sub>Reviewed `cc50a0c`</sub>
```

**Details** holds, as far as there is something to say: what is fixed, by its place; the steps to see each point; which points come from reading the code alone; what was tried and works; what could not be tried; the page checks that failed or warned; what was not read; and the link to the screenshots.

The comment on a line has the label and area, the same sentences as the point in the review, and a folded **Details** with the title and at most two sentences on the cause.

#### Who words it

The result is made by code: the state, the title, the score, the points and their weight, the counts, and the sentence that says who acts or approves. In CI a last step then lets the model (Opus) word that result. It gets the result as data, with the title and text of the pull request and what was written in the threads, has no tool, and hands back three things: the opening, one text for each point, and one answer for each earlier point.

Code checks each text and leaves out one that does not fit the result. For example the opening must say that a needed change comes before the merge, or that nothing blocks it, as the state has it; a number of points must be one of the real counts; "everything is fixed" needs an empty list; a point that was only read may not be told as seen on the screen; and no text may speak of an approval, tag a person or hold a link. In place of a text that was left out stands the one made from code, so the review never waits for the wording. The opening is always made from code when the review was held, is not fully checked, has a conflict or a failed browser check.

The step costs a few cents, at most $0.50, and only what is left of `PR_REVIEW_COST_LIMIT_USD`; with less than $0.10 left it is skipped. A run outside CI has no such step and shows the texts made from code.

A point's line in the review and a point in a recheck are named by the plain sentence, and by the title when the sentence is empty or longer than 240 characters. A point's `next` is a question of at most 200 characters; without a usable one, assemble asks a plain question for its severity. The first sentence always comes from the state, never from the challenge. The challenge's `light` line is left out with a critical point, a security point, in a recheck, when the review was held and with the plain tone. More than 20 points in the list end with "and N more on the lines". What was cut from the diff is always said under **Details**, in one line starting "Not checked:"; points that were set aside and files no browser check covers are counted in one starting "Good to know:".

Only the issues the challenge kept can be posted. The reviewers' own verdicts are read only to count what was [set aside](#the-challenge). On top of the challenge,
code rules drop an issue, each with a reason:

| Reason | When |
|---|---|
| `no title` | The title is empty. |
| `unknown severity` | The severity is not `critical`, `major`, `minor` or `suggestion`. |
| `no location` | The location of a `minor` or `suggestion` is empty. A `critical` or `major` stays, without a comment on a line. |
| `no consequence` | A `minor` or `suggestion` has no `consequence` and its detail has no `Consequence:` line. For a `critical` or `major` the title stands in. |
| `duplicate of <title>` | Another issue has the same location and title. The one with the higher severity stays. |
| `below minSeverity` | The severity is under the node's `minSeverity`. |
| `over the limit` | More than 50 issues were kept. The most severe 50 stay. |

A location that cannot be used never drops an issue. The first `path:line` of the location is read (a column after it
and a second location are left out). When it is an absolute path, a home path, has a `..` step, or names no file of
the head or the base, the issue is kept without a location and is posted in the review body instead of on a line.

Each posted issue's title starts with its area, for example `Security · Token compared with ==`; an issue whose lens
names several areas names all of them, for example `Core + Design · …`. Its detail ends with the consequence, posted
once, even when the model wrote it as the last sentence of a paragraph. The text the model wrote is posted as plain text: a zero-width space keeps an at-mention, a link, an
image, a bare address, an issue reference and an HTML tag or comment from taking effect, so nobody is notified and
nothing is embedded. `path:line` references and inline code read as written, and a bare commit id is left alone (it
can only link to a commit of the same repository). Code inside a fenced code block is posted exactly as written, so a
suggested change can be copied; a blank line inside a block holds one space. The location is posted in a code span.
A title, a location, a consequence and the evidence are one line each. A code block the detail leaves open is closed.
Titles are cut to 300 characters, details to 3000 and evidence to 500.

### The score

The score runs from 0 to 100. Each lens has a weight: security 30, core 20, tests 30, design 10. A project's own lens
has the weight 10.

- A lens starts at 100%. Each minor issue takes 8% off, each major issue 30%.
- A lens with a major issue is capped at 35%. A lens with a critical issue is capped at 15%.
- The score is the weighted average of the lenses that apply. A critical issue caps the score at 40.
- A lens the gate marked as not needed, and that has no issue, does not apply: its weight goes to the others. A
  project's own lens applies only when it has an issue.
- Suggestions are not scored.
- As an average, the score can be high while one point still blocks the merge: one major issue in one area can leave 84. The
  words next to the score say what is needed.
- An issue counts in every area its lens names (`core+design` counts in both). The critical and major totals count it once.

The score falls into a band: "Looks good" from 90, "Nearly there" from 75, "Needs some work" from 50,
"Worth reworking together" below. Any major issue gives "Needs a change before merge". Any critical issue gives
"Hold: critical finding". When no lens applies there is no score, and the band is "Not reviewed". The heading shows the
first band's name only when nothing blocks the merge, nothing failed, everything was checked and no small problem is open; the names of the lower bands are kept in
`pr-issues-cycle<n>.json` (see [The state of a review](#the-state-of-a-review)).

### The state of a review

The emoji, the title and the first sentence of a review come from one state, so they always say the same. The first state that fits counts:

| State | Heading | First sentence | Title of the check |
|---|---|---|---|
| Held: a link out of the checkout | 🔧 Not reviewed yet: a change is needed first | No reviewer was started because this pull request adds a link out of the checkout, so … | Changes requested |
| A critical or major point | 🔧 78/100 · Needs a change before merge | One change is needed before merge. | Changes requested |
| A browser check failed | ⚠️ Needs a look: a browser check failed | The code review found nothing to change, but Orders failed in the browser. Can you check it before merging? | Reviewed: a browser check failed |
| A conflict with the base branch | ⚠️ Needs a look: conflict with dev | This can't be merged yet: it has a conflict with `dev` in `a.mjs`. Please merge `dev` into your branch, fix the conflict and push. The code review found nothing to change. | Reviewed: conflict with the base branch |
| No area was reviewed | ⚠️ Not reviewed | No area of this change was reviewed, so there is no score. | No area of this change was reviewed |
| Not fully checked | ⚠️ Needs a look: not fully checked | I could not check everything: some browser checks did not run. The part I checked needs no change. Can you look at the rest before merging? | Reviewed: not fully checked |
| At least one small problem | ⚠️ 94/100 · 4 small problems to fix | It works, but I found 4 small problems and 1 idea. None of them blocks the merge. | Reviewed: 4 small problems to fix |
| Everything else, see also [Who acts next](#who-acts-next) | ✅ 98/100 · Looks good | Nothing blocks the merge. There is one small idea to consider. Only ideas are open here. With no point: "Nothing to change. Security, core, tests and design are fine." | Reviewed |

- A failure that was there before the pull request, and a warning, are not a failed check here. A failed check that could not be compared with the base is "not fully checked".
- **A conflict** is found by git itself in the checkout (`git merge-tree`, with the default merge rules: the pull request's `.gitattributes` does not count), so the answer does not depend on how far GitHub is. With a critical or major point, or a failed check, that state stays first and the conflict follows in the next sentence. When git cannot tell, the comment says "I could not tell whether this pull request has a conflict with `dev`". The comment offers `worca conflict` only where `PR_REVIEW_FIX_CONFLICTS` is `true`.
- **"It works"** is said only when the change was tried in the browser and nothing serious was seen there. When a part of it could not be reached, it says "What I tried works". Otherwise the sentence starts with "I found 4 small problems".
- **A change nobody tried:** when the change could not be tried in the browser (see [Trying the change](#trying-the-change)), the comment says so and why, and the heading reads "Looks good (changed part not tried in the browser)".
- The state changes no score and blocks nothing. When the review only comments, the check of a review with a critical or major point says "Reviewed: a change is needed before merge", and that of a held one "Not reviewed yet: a change is needed first".
- A recheck has the count as its title and adds what is left: "⚠️ 4 of 4 points fixed, but a browser check failed", "🔧 4 of 4 points fixed, one change needed", "⚠️ 2 of 4 points fixed, 2 small problems to fix", "✅ 3 of 4 points fixed, nothing blocks the merge" when only an idea is left. The title, the first sentence, the check and the text of the state label name the same number of small problems, and the numbered list holds exactly those; ideas are counted apart.
- The state label follows the same facts: a critical or major point, a held review and a conflict give `changes`; a failed check, a change no area of which was reviewed, or a review that is not fully checked never gives `ready`. For small problems the project's own `ready.score` decides, so a pull request with a few of them can still be `ready`; the check of the label names them.

### The comment template

The comment is rendered from `comment.md`. The template holds text and placeholders, and no logic:

| Placeholder | Value |
|---|---|
| `{{status}}` | One emoji for the state of the pull request: ✅ nothing blocks the merge, 🔧 a change is needed before merge, ⚠️ look at it first. No other emoji is used, and a template without it shows none. See [The state of a review](#the-state-of-a-review). |
| `{{title}}` | The words next to the emoji, with the score in front when the title is about the score. |
| `{{score}}` | The score, or `–` when no lens applies. |
| `{{band}}` | The title without the score. |
| `{{areas}}` | The points under one numbering, each with its label, its text, its place and its picture (at most 20). Empty for a review with nothing found. Required. |
| `{{counts}}` | The counts over all lenses, for example "1 before we merge, 2 small problems, 1 idea", or "No points". |
| `{{closing}}` | The closing sentence, when the review has a point and its state is not ✅: "Push the fix whenever you're ready." on a line that is marked with a hidden comment, which CI replaces (see [Rechecks after new commits](#rechecks-after-new-commits)). |
| `{{opening}}` | The opening paragraph: where the pull request stands, [worded by the model](#who-words-it) and checked by code. Without wording it starts with what the change does for people, when it was tried in the browser, then the sentence of the state; when a change is needed, or there are only ideas, and it was not tried, the challenge's `opening` and, when it fits, its `light` line follow. |
| `{{signature}}` | `Yours,` and the signature of `voice.json`; empty when the signature is empty. |
| `{{commit}}` | The first 7 characters of the head commit. |
| `{{notChecked}}` | Empty in a template that has `{{evidence}}`, where this text stands under **Details**. In a template without it: the line "Good to know: …" with how many possible serious points were set aside and how many changed files no browser check covers, and the line "Not checked: …" that names what was cut from the diff. |
| `{{dropped}}` | How many issues the challenge and the code rules dropped. |
| `{{liveCheck}}` | Why the gate asked for a live check, or why not. |
| `{{base}}`, `{{head}}` | The base ref and the first 7 characters of the head commit. |
| `{{evidence}}` | The folded part **Details**: what is fixed, how to see each point, what was tried and works, what could not be tried, the page checks, what was not read, and the link to the screenshots (see [Browser checks (CI)](#browser-checks-ci)). At most 9000 characters. A line whose placeholder is empty is dropped. |

The points themselves are not in the template. The review builder posts each one once: on its line when that line is
in the diff, in a list otherwise.

### Params

Set these on the assemble node of your own copy of the workflow.

| Param | Default | Meaning |
|---|---|---|
| `criteriaDir` | `.worca/pr-review` | The criteria folder on the base branch. Keep it equal to the gate's. |
| `template` | `comment.md` | The template's file name in that folder. |
| `requestChanges` | `blocking` | `blocking`: request changes when a posted issue is critical or major. `critical`: only when one is critical. `never`: always a comment. |
| `minSeverity` | `suggestion` | The lowest severity that is posted. |

### Files on the base branch

`score.json`, `comment.md` and `voice.json` sit next to the gate's criteria in `.worca/pr-review/` on the base branch. `score.json`
holds the weights, penalties, caps and bands. `voice.json` is `{ "version": 1, "signature": "Worca Reviewer", "tone": "warm", "humour": true, "wording": "simple", "ideas": true }`: `tone` is `warm` or `plain` (plain leaves out the challenge's `light` line), and the signature is at most 60 characters, cleaned, and empty for no signature lines. `humour` is `true` or `false`; `false` drops the light line, within today's limits. `wording` is `simple` or `technical`; `technical` shows the title and the cause without the plain sentence, in the review, the line comments and the recheck. Answers in threads and conflict-fix comments keep their one wording. `ideas` is `true` or `false`; `false` leaves out the `minor` and `suggestion` points from the review and the line comments, with one line saying how many. The score is unchanged, left-out points are not rechecked, and critical and major points are always shown. Without the file, or without a key, these are the values. The signature stands only under a review and a recheck. A band's `closing` is optional; it has an effect only for a held or not reviewed result, which use the plugin's own sentence. Each file replaces the plugin's default as a whole. A file that is not
valid falls back to the plugin's default, and a warning names the file and the problem in the run's log and in the
review's Audit section. A missing file means the default, with no warning. Like the gate's criteria, they are read
from the base branch only: a PR's own copies are ignored.

### What the step writes

- **The verdict** (`impl-review`): `summary` (the rendered comment), `ownText` (always `true`), `issues` (each with the `comment` text of its line), `verdict` (`comment` or
  `request_changes`) and `score`. Worca uses `verdict` and `score` only for a rule that names its review workflow; see
  [The verdict and requesting changes](#the-verdict-and-requesting-changes). `request_changes` is written
  together with the critical or major issue that caused it; in a recheck it may stand on earlier open points instead,
  which are then counted in `openBefore`.
- **The review**, the End result a person reads in Worca: the comment, a "Points" section and an "Audit" section with
  every dropped issue and its reason, each lens's percentage, where the criteria came from and any warnings.
- **`pr-issues-cycle<n>.json`**, kept with the run: the score, the band, the state, the verdict, the lenses, the posted issues
  and the dropped ones.

Each posted issue's detail ends with a hidden marker, `<!-- pr-review:issue <id> -->`. The id is 12 hex characters
made from the lens, the location and the title, so the reply workflow can find a posted issue again.

### Use your own

- Choose "Use as template" on `wfp_pr-review_default`. Name your copy's id in the review rule, or in CI's `--workflow`.
- Edit the params on your copy's assemble node.
- Put your `score.json` and `comment.md` on the base branch. That needs no change to the workflow.

A copy does not receive plugin updates.

## Recheck after new commits

A recheck looks at a pull request again after new commits. It is the workflow `workflows/recheck.json` of the plugin
(imported as `wfp_pr-review_recheck`). GitHub starts it after new commits: see
[Rechecks after new commits](#rechecks-after-new-commits).

What a recheck reads. The task text names an earlier review folder with the line `Earlier review folder: ` and the
folder in backticks, after the review sentence (the CI task script writes it with `--earlier-dir`). The folder is an
absolute path outside the checkout and holds `earlier.json`: the earlier head, and the open or partly fixed points with
the answers from the thread (the reviewer's own, and as untrusted data what the author and the people of the repository wrote), the points that were taken back in a thread and are not raised again, and the files the earlier review could not read. The gate refuses a missing or broken file, and an earlier head that is not an ancestor of
the head now (a rebase or a force push). The reviewers read only the files of the pull request that changed since the
earlier head, and the gate lists each earlier point with the code at its place now. The live check, the browser checks and
the links out stay for the whole pull request. A recheck is never skipped for its size or for docs only: with nothing new to
read, no reviewer is needed.

What an earlier review could not read. When the diff was cut, a file was left out or shown as binary, the review remembers
those files (up to 200 names, and a count of the rest). A recheck names them under "Not checked" and stays "not fully checked" until
a review has read them: a file counts as read when it changed again and its whole diff was handed over (for a file in a [further file](#a-large-diff): and the core reviewer, or the one that judges the earlier points, names every part with it), and it is dropped when the pull request
no longer changes it. The count of the rest is never higher than the files that are left. A binary file, or one that
is too large for the further files too, stays listed as long as the pull request changes it: a person looks at it, dismisses the request
for changes if one is still there, and decides on the merge.

A full review with earlier points. With `"whole": true` in `earlier.json` the same workflow reads the whole pull request again:
every reviewer a full review needs joins, the earlier head may be gone, and `prReviewUpdate` only judges the earlier points. A point that is judged
fixed or taken back but raised again by another reviewer stays open, and a point raised again keeps the higher of the two severities. The
skip rule for a change that is too large holds here, as in every full review. The comment comes from `recheck.md`.

Who looks at what. One reviewer, `prReviewUpdate`, judges every earlier point against the whole new head (fixed, partly
fixed, still open or taken back). It also reads the changes since the earlier review through the core and tests lens (only core when the project does not review tests) and
raises new issues in the same shape as the other reviewers. For a partly fixed or still open point it also writes the point anew: one
sentence that says what is still wrong now and, for a partly fixed one, one that says what is fixed. A small point with nothing left that a person would
notice is fixed. For a "Browser" point the sentence comes from what the model sees when it tries the point again. The new sentence takes the place of the first text in the comment, in the
answer in the thread and in the stored points. An answer that is not clear leaves the point as it was.

The four specialists (security, core, tests, design) join only when the files changed since the earlier review call for
them. The gate decides this in code and writes each decision, with a reason, into the scan as `recheck.join`:

- Security joins when a changed file is a sensitive path of `areas.json`, sits on the path of a security check of
  `tripwires.json`, or has a security hit or question.
- Design joins when the full review's rule for design says so for those files.
- Tests joins when a changed file is a test, CI or gate file, or sits in the criteria folder. When the project does not
  review tests, core joins for the CI and gate files and that folder instead.
- Core joins when more than 200 lines or more than 8 files changed, or a changed file is in no area of `areas.json`.
- In doubt, every reviewer that is needed joins: the diff was cut, left out or shown as binary, the scan holds more checks
  than it keeps, or a project criteria file was refused.
- A reviewer that is not needed at all (nothing new to read, or turned off by the project) never joins.

A specialist that does not join starts no model: a script step before it hands the challenge a short "Not needed" review.
In a full review the same step stands before the reviewer of tests, so a project that does not review tests pays for none.
The challenge is left out only when every review says "No issues in this lens." or is a "Not needed" or "Joined" text, with no
issue line; anything else, an empty or missing review too, starts it. Then assemble gets an empty challenge result. Areas that
no reviewer looked at are not named as checked, except those of an earlier point.

With `recheck.mode` set to `full` in `gate.json` on the base branch, every reviewer that a full review needs joins. The
default is `light`. The reviewers and the challenge never raise an earlier point again, and a fault the fix brings is a new
point. The comment comes from the file `recheck.md` (the plugin's default, or the project's own in the criteria folder on
the base branch): it starts with "X of Y points fixed" and the opening, which looks at the whole history: what was asked, what was done since and what the author
answered. Then it lists everything that is left under one numbering: the earlier points first, each saying what is better and what is left, then the new ones.
What is fixed and what is taken back is named under **Details**, by its place (when two points share one place, by the title too). The counts in the title are the counts of that list.

```markdown
### 🔧 3 of 5 points fixed, one change needed

The sums are right now for normal orders, and the table opens fast again. An order with a discount is still one cent off, and that has to be fixed before the merge. The other two points are small.

1. **Before we merge:** The rounding is right for normal orders now, thanks. With a discount the total is still one cent too much, so a customer would pay the wrong sum. Could you round after the discount instead of before? (`orders.mjs:40`)
2. **Small problem:** On a wide screen the whole table shows now. On a phone the last column is still cut off. Could the table scroll sideways there? (`sheet.css:12`)
3. **Small problem:** The empty table shows no hint what to do first. Could it say how to add an order? (`sheet.mjs:8`)

<details>
<summary>Details</summary>

- **Fixed:** `sheet.min.js:2`, `orders.mjs:14`, `orders.mjs:31`

</details>

Yours,<br>**Worca Reviewer**

<sub>Checked `1a2b3c4`</sub>
```

The closing sentence stands there too when there is something to say. The score and the wish for
changes count the open, partly fixed and new points.

Every review, also a normal one, writes a `points` file (`pr-points-cycle1.json`): the id, severity, lens, title,
location, consequence, detail, status (`new`, `open`, `partly`, `fixed` or `withdrawn`) and a reason for each point.
A later recheck takes its earlier points from it.

## Reviewing in CI (GitHub Actions)

The workflow `.github/workflows/pr-review.yml` reviews pull requests headless with Worca and reports
in a check named `PR review`. The job is off until the repository sets `PR_REVIEW_IMAGE`; then the label starts a review.

Three short comments on a pull request start something: see [Commands in a comment](#commands-in-a-comment).

### Jobs

No job holds the pull request's content together with a write token.

- **Review**: a read-only token, the model key and the PR checkout. It puts the checked-out head on a local branch (refs only, no file is touched), so the run starts from the head, then runs the review and writes the outcome. The run uses the Confined guardrail set (`--guardrails confined`, [above](#keep-the-agents-reading-inside-the-run)), so the image must be a Worca version that has it; an older image stops with `unknown guardrail set "confined"` and the check reports that the review is not available.
- **Post**: a write token for pull requests and checks, no model key and no PR checkout. It takes the outcome by the ID the Review job reports, posts the verdict and sets the check. The token is the project's own app's token when one is set up (see [Post as your own app](#post-as-your-own-app)), and `github.token` otherwise.
- With `PR_REVIEW_ENVIRONMENT` set, the jobs that hold a key run in that environment: Review and Post, and the reply and conflict-fix jobs that hold one.
- **Is a review needed?**: reads the event and the pull request, with a read token, no secret and no PR code. It decides whether a review starts, whether it is a full review or a recheck, and whether a limit pauses it. Every other job follows its outputs.
- **Budget**: runs after "Is a review needed?", and only when `PR_REVIEW_MONTHLY_BUDGET_USD` is set. It holds a read token for this repository's Actions (`actions: read`, `contents: read`), no secret and no PR code. It sums this month's cost records and, when the budget is reached, Browser checks and Review do not run. Post then publishes one neutral check.
- **Browser checks**: builds and runs the PR's code with no secret and checks it in a headless browser. It hands the built app to the Review job as the artifact `pr-review-app`, kept for 1 day. See [Browser checks (CI)](#browser-checks-ci).
- **Review**, before the review itself: runs that build in sealed containers and lets the model try the change. See [Trying the change](#trying-the-change).

### Events

The triggers are `pull_request_target` and, for the conflict fix, `workflow_run`. By default (`PR_REVIEW_START` not set, or `label`) a review starts:

- when the trigger label is added to a pull request that is not a draft;
- when a pull request that carries the label becomes ready for review.

Opening a pull request starts nothing, so one opened with the label is reviewed once. With `all`, opening a pull
request and making it ready for review also start a review, as the label does. Any other value acts as `label`. A new
push or a new base branch starts a recheck or a full review as [Rechecks after new commits](#rechecks-after-new-commits) says. Reopening, and an edit of the title or the text, start nothing.

A newer triggering event cancels the older review of the same pull request. An event that starts no review never does.

A pull request from a fork is reviewed only when a person asks: see [Pull requests from forks](#pull-requests-from-forks).

**Public repositories.** GitHub starts a `pull_request_target` workflow in a public repository only when an Actions policy allows it. Add one under Settings, Actions, Policies: enforcement Active, workflow paths `.github/workflows/pr-review.yml` and `.github/workflows/pr-review-labels.yml`, allowed events `pull_request_target` and `workflow_run`. Do it before the files are on the default branch: without it both show a failed start on every pull request event, also while the variables below are empty.

### Pull requests from forks

**On by default.** A pull request from a fork is reviewed when a person asks. The repository variable `PR_REVIEW_FORKS` is the one setting: not set or `true` is on, `false` is off, and any other value counts as off (`setup-check.mjs` says so). When it is off, the `PR review` check ends neutral and says why. Before, the default was off: a project that wants to keep that sets `PR_REVIEW_FORKS` to `false` when it takes the new workflow files.

- **Who starts it.** Only a person with write access: the trigger label set by hand, or the comment `worca review`. The person who set the label is read from GitHub. For a label set by a bot, somebody with write access must have written `worca review` for it within the hour before. `PR_REVIEW_START=all` starts nothing here, and neither does a label from anybody else.
- **Which commit.** The one that was the newest when the person asked, read from the list of pushes GitHub keeps for the branch. It is compared before the review starts and once more right before the model runs. When there is a newer one, the base branch was changed after the ask, or a fact cannot be read, no review starts and one comment says so. When new commits arrive or the base branch changes while the review runs, it is not posted, and one comment says that too. A new base branch after a posted review takes the ready label off and starts nothing; the `PR review` check stays as it was. The fork must be public, because its list of pushes is read with the workflow's own token.
- **New commits** start nothing and cost nothing. The state label goes back to waiting, and a person asks again. There is no recheck; a new full review knows the open points of the one before.
- **Nothing from a fork is run.** No job installs, builds or starts anything from it, so there are no browser checks. The commit is only read: it is fetched by its SHA and checked, with no credentials, submodules or LFS files. `actions/checkout` refuses a fork's commit in this event unless `allow-unsafe-pr-checkout` is set; the workflow sets it for this one checkout, in a job that runs no code of it. The files are then removed and only the git data stays, so no project file of the fork is loaded and a symbolic link is a plain text file for the run.
- **Result.** The comment says "Not tried in the browser.". That is no gap: the title, the score, the check and the labels follow the same rules as for any other pull request, so it can become ready to merge.
- **No answers to replies and no conflict fix.** `worca conflict` is refused.
- The rules come from the base branch, and the cost limit and the monthly budget hold as for every review. State labels, tagging, approvals and `worca approve` work the same.

### Settings

Repository variables (the secrets are listed after them):

| Name | Default | Meaning |
| --- | --- | --- |
| `PR_REVIEW_IMAGE` | none, required | The Worca image, pinned by digest. |
| `PR_REVIEW_PLUGIN_REPO` | `worca-org/worca` | The repository that holds the plugin, as `owner/name`. It is used for the script checkouts and for `worca plugin install --repo`. |
| `PR_REVIEW_WORKFLOW` | `wfp_pr-review_default` | The workflow to run. |
| `PR_REVIEW_LABEL` | `worca-review` | The trigger label. |
| `PR_REVIEW_START` | `label` | `label` or `all`: what starts a review (see Events). |
| `PR_REVIEW_RECHECK_LIMIT` | `5` | The most rechecks in a row after new commits. `0` turns rechecks off. A whole number from 0 to 100. |
| `PR_REVIEW_RECHECK_TOTAL` | `15` | The most reviews that new commits start for one pull request. `0` turns them off. A whole number from 0 to 100. |
| `PR_REVIEW_RECHECK_WORKFLOW` | `wfp_pr-review_recheck` | The workflow for a recheck, and for a full review with open earlier points. When `PR_REVIEW_WORKFLOW` is set and this is not, every push is a full review that stands alone: no earlier point is handed on. |
| `PR_REVIEW_COMMENT_ONLY` | not set | `true` posts a verdict that asks for changes as a comment, and the check ends `Reviewed`. |
| `PR_REVIEW_COST_LIMIT_USD` | `5` | The most one review may cost. |
| `PR_REVIEW_MONTHLY_BUDGET_USD` | not set | The most all reviews of a calendar month (UTC) may cost, replies included. Not set: no budget. A value that is not an amount stops the Budget job with "… is not a valid amount. No review was started." |
| `PR_REVIEW_REPLIES` | not set | `false` turns off the answers to replies in review threads. Anything else, or not set, leaves them on. |
| `PR_REVIEW_FORKS` | `true` | Whether pull requests from forks are reviewed, when a person with write access asks. `false` turns it off, and so does any other value (see [Pull requests from forks](#pull-requests-from-forks)). |
| `PR_REVIEW_EGRESS_ALLOW` | `api.anthropic.com` | The hosts the run may reach. |
| `PR_REVIEW_APP_ID` | not set | The reviewer app's Client ID or App ID. Set it together with `PR_REVIEW_APP_PRIVATE_KEY` to post as that app. |
| `PR_REVIEW_ENVIRONMENT` | not set | The GitHub environment the jobs that hold a key run in. |

The plugin comes from `dev`, so a merged change to it is live at once, and a revert takes it back. The image stays as it is set: when a plugin change needs a newer Worca, set the newer image before that change is merged. A review that is under way during such a merge can mix the two versions; add the label again if it fails. The workflow files hold the default of `PR_REVIEW_FORKS`: with older files and the variable not set, no fork is reviewed.

Repository secrets:

| Name | Meaning |
| --- | --- |
| `PR_REVIEW_ANTHROPIC_API_KEY` | The model key. Give it a key of its own with a spend limit: the egress proxy covers programs that honour `HTTPS_PROXY`, not raw sockets. |
| `PR_REVIEW_ANTHROPIC_API_KEY_2` to `_5` | Optional further model keys. The runs of the review, reply and conflict-fix workflows go round the keys that are set (`ci/pick-key.sh`: the run number plus the attempt, modulo the number of set keys). Only the step that starts the model has the keys, its container gets only the chosen one, and the job summary names the turn. A refused key or a reached limit stops the run as with one key; the README says how to go on with the next one. Anthropic's rate limits and monthly spend cap are set for the organization, so keys of one organization share them. The cost limit and the monthly budget hold for all keys together. |
| `PR_REVIEW_APP_PRIVATE_KEY` | The reviewer app's private key, the whole `.pem` text. Only the token step of the Post job gets it. |

To pin the image, run `docker buildx imagetools inspect ghcr.io/worca-org/worca:VERSION` (VERSION is the release you
want) and use the digest it prints.

The plugin must be on the default branch of the plugin repository before the job can install it, because the install
reads the plugin list there. Each job that installs it takes the same commit as the scripts it checked out.

In CI the workflow must come from an installed plugin. A project's own workflow is named with `PR_REVIEW_WORKFLOW`
and shipped in a plugin of its own.

### Cost

When the cost limit is reached the run stops and the check ends neutral.

`export-verdict.mjs` also writes `checked.json` (`notFullyChecked`, `reasons`, `unread` and `state` of the last verdict's cycle, with the parts of the diff nobody read) next to `verdict.json`; when it cannot be read, it says not fully checked with the reason `result`; so does a pair whose `notFullyChecked` does not match its `reasons`. When points were set aside, it writes `set-aside.json` too.

The budget sums the runs of `pr-review.yml` (both of its events), `pr-review-reply.yml` and `pr-review-fix.yml` together; a workflow file the repository does not have counts nothing. The Review job and the reply workflow's Answer job record what the run cost, in an artifact named `pr-review-cost-N` (N is the run attempt), kept 45 days. A cost is recorded only when it is above 0 and the run finished, or stopped at its cost limit with every model step reported; a review the gate skipped records 0; otherwise the cost is not known. With `PR_REVIEW_MONTHLY_BUDGET_USD` set, the Budget job sums the cost artifacts of the workflow runs created this month (UTC). A cost counts only when its artifact is not expired, was created while that attempt's Review job ran (between its start and its end), holds one `cost.json` and reads a number from 0 to 1000; when an attempt has several such artifacts, the largest cost counts. A Review that ran with no valid cost counts at the cost limit and is reported as "cost not known". That includes a review that was cancelled, for example by adding the label again. An attempt whose Review job was not run again (a partial re-run lists it with its first start) counts once. A run still in progress that started before this one also counts at the cost limit, unless its Review job was skipped or the budget held it back; of two runs at once, only the newer one counts the older. The budget is reached when the sum is at least the budget, and a review that starts below it may pass it by one review. The cost limit per review is checked between steps, so a review can end above its own limit by the cost of the steps that were running. If the run list cannot be read (a failed call, more than 10 pages, or more than 1000 runs on one day; a month with more than 1000 runs is listed day by day), no review starts and the check says so. The deciding job uploads a tally (`pr-review-budget-tally`, kept 45 days) of every finished run attempt with its cost or "not known". The next decision uses the newest tally that job itself wrote, at most three are tried, and reads only the runs it does not hold, so a decision makes a few calls plus about three per newly finished run; `GITHUB_TOKEN` allows 1000 calls an hour. When GitHub's API rate limit is reached, no review starts and the check names the limit and when it opens. Reply runs count too, so the reply workflow checks the budget only when a reply is due. A decision from a workflow file not named `pr-review.yml`, `pr-review-reply.yml` or `pr-review-fix.yml` stops with a sentence that names it. A waiting reply or fix run counts 0; a reply thread whose run never started counts 0, an unknown one at the cost limit. When the budget is reached, raise it and add the trigger label again: the review does not restart on its own. "Re-run failed jobs" does not check the budget again; adding the trigger label does.

### How the run ends

| Situation | Check | Title |
| --- | --- | --- |
| Pull request from a fork while `PR_REVIEW_FORKS` is off | neutral | Not reviewed: pull requests from forks are not reviewed |
| The review of a fork did not start (see [Pull requests from forks](#pull-requests-from-forks)) | neutral | Not reviewed: the review did not start |
| No outcome file, or null | neutral | Review not available |
| Outcome invalid | failure | The review result did not validate |
| GitHub API rate limit reached | neutral | GitHub API rate limit reached |
| Stopped, paused | neutral | Review stopped: the cost limit or an error paused it |
| Stopped, failed | neutral | Review not available |
| Skipped by the rules in `gate.json` | neutral | No review needed: only documentation changed; No review needed: only files the project leaves out changed; No review needed: nothing changed against the base branch; No review: the change is too large |
| No review written | neutral | No review: the run wrote none |
| Verdict, post exit 2 | failure | The review result did not validate |
| Verdict, post exit 1 | neutral | Review not posted |
| Verdict posted, `request_changes` | failure | Changes requested |
| Verdict posted, `request_changes`, `PR_REVIEW_COMMENT_ONLY` is `true` | success | Reviewed: a change is needed before merge |
| Verdict posted, a browser check failed | neutral | Reviewed: a browser check failed |
| Verdict posted, a conflict with the base branch | neutral | Reviewed: conflict with the base branch |
| Verdict posted, not fully checked | neutral | Reviewed: not fully checked |
| Verdict posted, no area reviewed | neutral | No area of this change was reviewed |
| Verdict posted, otherwise | success | Reviewed, or Reviewed: 4 small problems to fix |
| A review of this head is already on the pull request | the posted review's: failure for changes requested, as in the rows above for a comment, neutral "Reviewed earlier" when its state is unknown | Changes requested, the title of its state, Reviewed earlier |
| Monthly budget reached | neutral | Monthly review budget reached |
| Budget setting not a valid amount | neutral | PR_REVIEW_MONTHLY_BUDGET_USD is not a valid amount |
| Budget list unreadable | neutral | Monthly review budget could not be checked |
| The reviewer app is set up but cannot sign in (one setting missing, or no token) | neutral | Review not posted: the reviewer app could not sign in |

The first row that fits counts, so a review that needs a change but only comments (`PR_REVIEW_COMMENT_ONLY`, or the parameter `requestChanges`) ends as success also when something was not checked.

GitHub counts a neutral check as passed where `PR review` is a required check, so neutral does not block a merge.

A neutral check of a review that is posted is always published. Any other neutral check is not published on a commit whose newest non-neutral completed `PR review` check from the posting account (or `github-actions`) is a failure: the earlier result stays, and the job summary says so. When that earlier check cannot be read, no neutral check is published and the step fails. A stamped review with the same key and head from another bot account counts as posted.

A finished review whose check could not be published is completed with "Re-run failed jobs", not with "Re-run all jobs".

An outage never fails the check.

### Rechecks after new commits

New commits start a review without the label being added again, as long as the switch is on: the pull request carries the
label, or `PR_REVIEW_START` is `all`. Three things start one: a person's push (`synchronize`), a new base branch (`edited`, always a full review), and a successful run of
`PR review: fix conflicts` (a `workflow_run` event, because a push made with the fix workflow's own token starts no other
workflow). A fix run starts a review only when its `Push` job succeeded; a fix that pushed nothing starts none. A fix run waits behind a running review and never cancels it. Every push to a pull request creates a run of this workflow, so the Budget job lists them all. Drafts and forks start nothing. Nothing polls and nothing is scheduled.

**Which review.** The "Is a review needed?" job reads the pull request and the stored result of the last posted review. When that review
is an ancestor of the new head and was made against the same base branch, the push is a recheck: the workflow `PR_REVIEW_RECHECK_WORKFLOW` looks only at what changed
and at the earlier points. A rebase or a force push, another base branch, a missing, expired or broken stored result, a result stored by an older version of the plugin, or an earlier review that was held or left no
points is a full review, and the log of the "Is a review needed?" job says which of these it was. A label, opening or ready for review is always a full review and starts the counters again. A full review of a pull request whose stored result has open points gets those points too: it runs the workflow `PR_REVIEW_RECHECK_WORKFLOW` over the whole
pull request, and each earlier point is judged as fixed, partly fixed, still open or taken back. That adds one reviewer to its cost. When a run is run again after its review was posted, Decide finds the stored result of that run for the live head and starts nothing ("this run already posted its review"). When the stored result is gone (GitHub removes the files of a run when all its jobs are run again), Decide reads the reviews of the pull request: a review by a bot with Worca's stamp for the live head and the key `GITHUB_RUN_ID` means the same, and a reviews read that fails stops the run. The Post job answers only the recheck points and dismisses nothing while the review it posted still requests changes. Decide looks through at most 30 artifacts of the pull request that came from elsewhere; past that it fails with a sentence instead of guessing, except when the label is set or the pull request is opened or marked ready for review: then the review starts without the earlier points, and a warning says so.

**Two limits.** `PR_REVIEW_RECHECK_LIMIT` rechecks in a row, and `PR_REVIEW_RECHECK_TOTAL` reviews started by new commits
in all. The last update says so in its summary: "Paused after 5 rechecks. Take the label worca-review off and set it again
for a new review." The next push then gets a neutral check, "Review paused", and no review. Setting the label again starts
a full review and the counters from zero. With `all` and no label on the pull request, the sentence says to set the label.

**The closing sentence.** "Is a review needed?" gives the output `next`: with rechecks on and room below both limits, "Push the fix whenever you're ready and I'll take another look."; otherwise "Push the fix whenever you're ready, then set the label `worca-review` again for another look." (the label of the setting). The Post job puts it in place of the marked line of the review when the review has a point. The pause note goes to the same place and wins. Nothing follows the signature lines. The screenshots link, `[Screenshots](URL of the workflow run)`, is put after the browser line from GitHub's own variables; without them the mark goes away.

**What Post answers.** After a posted review, the Post job answers the earlier points in their own threads: a fixed point
gets one reply that says what is better now ("Yes, the shadow makes it clear now, thanks.") and its thread is collapsed as resolved, a withdrawn point gets one reply that says why the author is right and is collapsed as
outdated. Without a worded answer that fits the result, the reply is "Fixed in `1a2b3c4`. Thanks!" or "You're right, I take this back." and the reason. A partly fixed or still open point whose text is new gets one reply for this head that says what is still wrong and what is fixed; its thread stays open. After a full review, the earlier review's thread comments are collapsed as
outdated, except those of the earlier points it was given. When no critical or major point is left, the reviewer's own "changes requested" is dismissed. It stays when the new
review was held, when the result could not be read, when a possible serious point was not checked a second time, and while an earlier critical or major point has no judgement. When part of the diff was not read, it goes only when the review was given an earlier critical or major point
and every point in the threads of the open requests is judged. The comment still names what was not read. A review that asks for changes also tells a
maintainer how to dismiss it by hand before a new review. Only the reviewer's own comments and reviews are touched. If GitHub
refuses the dismissal, the Post review job says so in its log and in its summary, and the changes stay requested until a
maintainer dismisses the review. A repeat of the job answers nothing twice.

**The stored result.** The Post job stores `pr-review-state-N` (N is the pull request number), kept 45 days: the head, the base branch, the
counters, the points of the review (also the earlier ones a held review did not judge), the files that were not read and the account that posted it (a recheck reads answers only from its threads), and the reasons the maintainers were tagged for, only for a review that is on GitHub. A review that was cancelled before it posted stores
nothing, so the next push is compared with the last posted review. Only a result made by a Post review job of `pr-review.yml`
in this repository counts.

**After a conflict fix.** The fix's push starts one recheck once its run has succeeded, in the same group as a push, so the
newer one cancels the older.

**Known limit.** The update's pause sentence is the last line of its summary, but the review body goes on with the points that
have no line to sit on, so the sentence can come before that list.

### Who acts next

When somebody has to act, the review says so in one sentence, for example "`@author_login`, please merge `dev` into your branch, fix the
conflict and push." or "`@maintainer_one` `@maintainer_two`, this needs an approval from one of you, because it changes `package.json`." Who
is tagged comes from `.worca/pr-review/notify.json` on the base branch:

```json
{ "version": 1, "author": true, "maintainers": ["maintainer_one", "maintainer_two"], "maintainersFor": ["approval", "held", "bot-author"] }
```

- `author`: `true` tags the author of the pull request. Without it: `false`.
- `maintainers`: up to 10 GitHub logins, without `@`, teams or bots. A pull request by one of them tags nobody.
- `maintainersFor`: the reasons the maintainers are tagged for. Without it: all three.

| Who | When |
|---|---|
| The author | A critical or major point is open, there is a conflict with the base branch, a browser check failed, or a check named in `ready.checks` of `labels.json` failed on this commit and not on the base commit. |
| Maintainers, `approval` | Only the approval is missing for `ready` (see [State labels](#state-labels)); checks that still run do not matter. So a changed file is under `ready.approval.paths` of `labels.json`, and nobody with the approval role has approved this commit. Only maintainers whose approval counts are tagged. The sentence names up to three of the files. |
| Maintainers, `bot-author` | The author would be tagged but is a bot. |
| Maintainers, `held` | New commits came after the recheck limit, so the review is paused until somebody sets the label again. This is a comment of its own, because no review is posted. An author who can set the label is tagged instead, when `author` is `true`. |
| Nobody | The author is one of the `maintainers`, whatever the reason; upper and lower case do not matter. Or there is nothing to change, or only small problems and ideas, and no approval is missing. |

- A review tags the author or the maintainers, never both. While the author has work, the maintainers are not tagged.
- When a maintainer is the author, the review still says what is needed, for example "This needs an approval from a maintainer, …". GitHub tells the author about a review anyway. A pause then posts no comment.
- Nobody is tagged for an approval they already gave to this commit, on GitHub or with `worca approve`.
- Maintainers are tagged once for a reason while it goes on, also over rechecks. They are tagged again when the reason ended, for example by an approval, and came back. A hidden mark in the last review and the stored result remember this. When GitHub could not be read at that moment, they may not be tagged a second time; the review still names what is needed.
- When more than the approval is missing, for example the score is too low, part of the change was not checked or another reviewer asked for changes, nobody is tagged for the approval. The review then says "This also needs an approval from a maintainer, …". The maintainers are tagged when it is their turn.
- Without a tag, a review still has the sentence for a missing approval, for an author that is a bot, and for a conflict or a failed check that the rest of the review does not name.
- When GitHub does not say enough to know whether an approval is needed, for example with more than 1000 changed files, the review says so and nobody is tagged.
- A custom workflow that does not record what it checked counts as not fully checked, as it does for the state labels. Its review names a missing approval but tags nobody for it.
- The heading follows: "⏳ 100/100 · Looks good, but needs an approval", or "⚠️ 94/100 · 4 small problems to fix, and needs an approval".
- The checks are read when the review is posted. A check that ends later tags nobody. The state labels tag nobody.
- The mentions are added by the Post job from the base branch's file and the author GitHub names. A pull request that changes `notify.json` is handled by the file on the base branch.
- **Switch it off:** delete the file, or set `author` to `false` and `maintainers` to `[]`. A review still says when an approval is needed. A file that is not valid tags nobody, and the job summary says what is wrong.

**Going back to an older plugin.** A plugin from before this feature does not read the new stored result, so the next push gets a full review and the recheck counters start again.

### Making the check required

In the repository's branch protection (or ruleset) for the base branch, add `PR review` to the required status checks.
Do this once you have seen enough reviews to trust them. The check is published on the head commit of the event. A push starts a review only
while rechecks are on and the pull request carries the label (or `PR_REVIEW_START` is `all`), and a paused pull request gets
a neutral check, so a required check can stay "Expected" after a push until the label is set again. With `PR_REVIEW_START` set to
`label`, a pull request without the label gets no check, so a required check needs `all` or the label on every pull request.

### Post as your own app

By default the review and the `PR review` check are posted as `github-actions`. To post as your own GitHub App, such as "Worca Reviewer":

1. Create a GitHub App: a name such as "Worca Reviewer", a logo, any homepage URL, and Webhook "Active" unticked (no webhook). Under repository permissions, set Pull requests: read and write, and Checks: read and write, and nothing else. Set "Only on this account".
2. Install it on this repository only.
3. Save the Client ID or App ID as the repository variable `PR_REVIEW_APP_ID`. Generate a private key, save the whole `.pem` text as the secret `PR_REVIEW_APP_PRIVATE_KEY`, then delete the downloaded file.

The token is made for this repository only, with those two permissions, and in this workflow only the Post job gets it. Without an environment, a repository secret is available to every workflow in the repository, so the app's posts are as trusted as the people who can push a branch. Without the two settings, reviews post as `github-actions`, as before.

When it does not work, the job fails with an error that names the missing setting or says the token could not be made. The neutral check is titled "Review not posted: the reviewer app could not sign in". Fix the setting, then re-run the failed job within 7 days. It posts the finished review without a new review run. The neutral fallback check stays on the commit, and the app's own `PR review` check is added beside it.

To change the key: generate a new key in the app, replace the secret, then delete the old key.

In a ruleset, a required `PR review` check can be tied to the app. The fallback check from `github-actions` then does not satisfy it.

### Keys in an environment

Set the repository variable `PR_REVIEW_ENVIRONMENT` to the name of a GitHub environment, and every job that holds a key runs in it. Put the keys in the environment's secrets, the Worca variables in its variables, and give it one deployment branch rule that names the default branch. Then a workflow on another branch does not get the keys.

It needs a protected default branch, and a plan that has environments for private repositories. Only an admin can edit the environment. The setup check reads the names and says what is wrong. The steps are in the plugin's README, under "Keep the keys in an environment (recommended)".

### Replies from GitHub

Nothing has to run: when a person replies in a thread that the reviewer started, GitHub Actions answers it.

Who gets an answer: a thread is answered when the reviewer (the app, or `github-actions`) started it with a review point, it is not resolved, and the newest comment of a person with write access to the repository (the `permission` field: admin or write) is not named by a reply of the reviewer. Comments of others are left out of what the model reads. A chosen thread that could not be answered gets one sentence saying so, which counts toward the 10 a day; the Answer job fails when no thread was answered.

Two workflow files do it. `pr-review-reply-signal.yml` runs on every new review comment and does nothing but wake the other (it skips a comment written by a bot; it also wakes the [state labels](#state-labels) after an approval): GitHub takes a `pull_request_review_comment` workflow from the pull request itself, so it cannot be trusted. `pr-review-reply.yml` runs on the default branch (a `workflow_run` of the signal) and reads the pull request, its threads and the permissions from GitHub, never from the signal run. It has three jobs: Decide picks the threads, Answer runs the reply workflow in the image, Post writes the replies.

A reply that says `fixed` or `withdrawn` also collapses the first comment of the thread as resolved or outdated, only when the pull request head is still the one that was read. Threads are never resolved, and a comment of anyone else is never edited or collapsed.

Limits: 3 threads per run (the oldest first), 10 answers a day per pull request, and the monthly budget. When the budget holds a due reply back, one comment per pull request and month says so. `PR_REVIEW_REPLIES` set to `false` turns it off.

GitHub sends no signal while the pull request conflicts with its base, so such a reply is answered with the next signal. Pull requests from forks are not answered.

### Commands in a comment

| Comment | What it does | Who | Cost |
| --- | --- | --- | --- |
| `worca review` | starts a full review, as setting the review label does | write access or more | one full review |
| `worca conflict` | fixes the merge conflicts; needs `PR_REVIEW_FIX_CONFLICTS` | write access or more | one fix, at most 5 dollars |
| `worca approve` | counts as your approval for the state label | a core maintainer, not the author | nothing |

The whole comment must be the command, with or without a slash in front, in any case, and spaces or a line break at the ends do not matter (for `worca conflict`: one space before, two spaces or one line break after). "worca
review was nice" does nothing. Only a new, unedited comment on the pull request itself counts, never one by a bot. The
permission is read first: without write access nothing else is read, posted or started. The older `/worca fix conflicts`
still works, and there only the first line counts. All commands are read in one place, `ci/commands.mjs`.

**How `worca review` starts the review.** The workflow `.github/workflows/pr-review-command.yml` runs on the comment.
- **Can the command run?** reads the comment, the permission, the pull request and the monthly budget, with a read token and no secret.
- **Start the review** puts an eyes reaction on the comment and sets the review label as the reviewer app, taking it off first
  when it is on. That one label event starts `PR review`, so everything works as with a label set by hand: the head commit
  is read then, a running review is cancelled, a commit that was already reviewed is reviewed again, the pause ends, and
  later pushes are rechecked. When the label was set after the comment, by hand or by an earlier command, nothing is
  set again, so two comments in a row start one review.

It needs [your own app](#post-as-your-own-app), with no permission beyond the two it has: a label set with the workflow's own token starts no
workflow. The reaction uses the workflow's own token. For `quietAfter`, the person who commented counts as the one who set the label.

When it cannot start, one comment says why: the pull request is closed, a draft or from a fork while `PR_REVIEW_FORKS` is off, the monthly budget is used up or could
not be read, there is no app or no label, or GitHub could not be read. A comment without a command cancels and delays nothing; one that
only contains the words uses a runner for some seconds.

**What `worca approve` does.** It meets the approval condition of the [state labels](#state-labels), as an approving GitHub review does.
When nothing else is missing, the label becomes `ready` at once, and nobody is asked for the approval any more. The reviewer submits
no GitHub review and merges nothing: an approval the branch protection asks for is still given on GitHub. The answer is one sentence, for
example "Noted: `maintainer_one` approved commit `1a2b3c4`. Still missing: Check «CI gate» has not finished."

- **Who:** a login in `maintainers` of `notify.json` that also fits `ready.approval` of `labels.json`, both read from the base branch, and not the author
  of the pull request. Anybody else with write access gets one sentence that says so; everybody else gets nothing.
- **For which commit:** the newest one, and only when the reviewer has already posted a review of it and the comment is newer than that review.
  Any push ends the approval, also one that comes back to the same commit, and so does a new base branch: comment again after the review that follows.
  The commit has to be the head of the branch at the moment the comment was written. GitHub's list of pushes says so; a push in the same second does not count as before.
- **How it is remembered:** in a hidden mark in the reviewer's own answer. It holds the pull request, the commit, the person and the number of their comment, and proves nothing alone.
  Each time the state is worked out, the comment, its author, the lists and the role are checked again.
  The comment and the answer must never have been edited: GitHub's own time of the last edit says so. When GitHub does not give the pushes or that time, the approval does not count.
- **Take it back:** delete or edit the comment, or request changes on GitHub. It counts from the next time the state is worked out (a push, a
  review, the end of `CI`). On a pull request with more than 1000 comments or events, approve on GitHub instead.

The job **Note the approval** does this, with the workflow's own token for the label and the reviewer's login for the answer. [Your own app](#post-as-your-own-app) is the safer choice here, because every workflow of the repository can post as `github-actions`. `/worca approve` on an issue
belongs to Worca's Automations and is not touched.

**Public repositories.** The workflow starts on `issue_comment`. An Actions policy that limits the events of
`pr-review-command.yml` or `pr-review-fix.yml` has to allow it. The policy for `pr-review.yml` stays as it is.

### Fix conflicts from GitHub

The workflow `.github/workflows/pr-review-fix.yml` fixes the merge conflicts of a pull request when a person comments
`worca conflict` (or `/worca fix conflicts`) on it. It pushes one merge commit, with the base branch as its second parent, to the pull request's
own branch, or posts one comment that says why it did not. It never merges the pull request, and no other Worca install runs.

**Turn it on.** Set the repository variable `PR_REVIEW_FIX_CONFLICTS` to `true`, next to the review's own settings:
`PR_REVIEW_IMAGE` and the model key secret. Without them nothing starts. Switching `PR_REVIEW_FIX_CONFLICTS` off stops new fixes; to stop one that is running, cancel its run in the Actions tab.

**Who may ask.** A person with write, maintain or admin access, in a new comment that has not been edited and is the command, as
[Commands in a comment](#commands-in-a-comment) says. Bots, edited comments and other comments get no answer. The permission is read first: without it nothing is counted and nothing is posted. Pull requests from forks are refused.

**What it needs.** A tests file named `fix.json` in the folder `.worca/pr-review` on the
base branch, with `version`, `setup`, `test` and `timeoutMs`. Worca runs these on the merge before it pushes anything.

**The jobs.** Each holds only what it needs.
- **Can a conflict fix start?** reads the comment, the pull request, the permission and the limits, with a read token.
- **Resolve** starts the merge, runs the plugin workflow `wfp_pr-review_fix` with the Confined guardrail set, whose agents only read and edit files (only the files in conflict go into the commit),
  then builds the merge commit in code and uploads it as a bundle of one commit. It holds the model key and never runs the
  pull request's code.
- **Test** runs the tests of `fix.json` on that commit with no key and no write token. The checkout, the bundle and the plugin are mounted read-only.
- **Push** is the only job that writes. It checks the pull request again and pushes the tested commit to its branch, with
  the workflow's own token, then posts the success comment.
- **Answer** posts the one comment for every refusal and failure.

**Limits.** Two attempts for a pull request, ten a day, and one fix at a time. An attempt is a Resolve job that started, counted on the day it started; a fix is running until its Push job ends. The cost
of a run is limited to the lower of 5 dollars and `PR_REVIEW_COST_LIMIT_USD`. With `PR_REVIEW_MONTHLY_BUDGET_USD` set, a
budget that cannot be read holds the fix back. A command while another fix runs gets the busy answer, and a re-run of only the failed jobs needs the command again.

**Refusals.** The fix is refused when files under `.github/` are in conflict, when a conflicted file is not plain text (binary, a symlink, a submodule, or larger than 8 MiB), and when the attribute `conflict-marker-size` is set for a conflicted file.

**The tests file.** `fix.json` has the keys `version` (1), `test`, an optional `setup` and an optional `timeoutMs` (1 second to 2 hours, default 30 minutes); any other key is refused. This repository's own file runs `CHECK_BASE=HEAD^2 npm run check && npm test`: the check compares the merge with its second parent, the base branch, and then the whole test suite runs.

**How the tests run.** On the exact commit that is pushed, in a clone of their own with an empty home, a fresh temporary folder and an environment of only `PATH`, `LANG`, `CI`, `HOME`, `TMPDIR`, `GIT_CONFIG_NOSYSTEM` and `GIT_TERMINAL_PROMPT`. Their processes are ended and the folder is removed afterwards.

**Checks before the push.** The merged base commit must be on the base branch. In a new empty repository with none of the project's config, hooks, attributes or replace refs, the commit must be one merge commit of the head and the base, with no conflict markers found in the file contents (a lone `=======` line is not one). A conflicted file keeps its kind, a regular file with the mode of the head or the base, and only the conflicted files differ from the plain merge.

**The push.** It is plain, never forced and never with tags, so a branch that moved is rejected. A small gap stays: a branch wound back in the second between the last read and the push gets its removed commits back.

**The four parts.** `ci/conflict.mjs check`, `prepare`, `verify` and `push`, each with `--worca-app <dir>`, read no database and print one result with `--json`. They exit 0 for yes, 3 for refused, 1 when it could not be found out and 2 on a usage error.

**Approve and run.** A push made with the workflow's own token starts no other workflows. The checks on the new commit
wait until someone with write access clicks "Approve and run" on the pull request, and the success comment says so.

**The answers.** A success reads: "**Conflict fixed and pushed** as `1a2b3c4`. Files: `a.mjs`, `b.mjs`. The tests passed. Please click "Approve and run" to start CI." A failure or a refusal starts "**Conflict not fixed, nothing was pushed.**", then the reason and, when known, the files in conflict. When there is no conflict, the answer is "**Nothing to fix.**".

## State labels

A project can ask for one label on a pull request that says whose move it is: waiting, changes, ready or done. This works
on GitHub only. The plugin knows no label name, set name or login: everything comes from the file
`.worca/pr-review/labels.json`, which is read from the pull request's base branch. Without the file nothing is labelled
and nothing else changes. A file that cannot be used is named in the run (`::error::` and the job summary) and no label is changed.

**The file.** `version` (1), `sets` (1 to 5), and optionally `ready` and `quietAfter`.
- A set has an `id`, who it is for (`roles` and/or `logins`, or `others: true` for everybody else, which must be the last
  set), `from` (`opened`: label every new pull request; `asked`: only after the review label was set; until then no label is added or taken off, also not `ready`) and `labels`, the
  name for each state (`waiting`, `changes`, `ready`, `done`). A state with no name is simply not set. A name may mean only one state.
- `ready` gives the conditions for the ready label: `score`, `waitMinutes` (the wait for unfinished checks, up to 60),
  `checks` (names that must be there and succeed) and `approval` (`paths`: `"sensitive"` or globs, with the `roles` and/or `logins` whose approval of the latest commit is needed; a core maintainer can also give it with [`worca approve`](#commands-in-a-comment)).
- `quietAfter` (`roles` and/or `logins`): for the `others` set, a review is left to a maintainer who has already reviewed or commented. Setting the review label again asks for a review, unless another maintainer is already on it. Without the key, the review label alone decides. The reviewer then posts nothing and the check "PR review" says "Left to a maintainer"; labels are left alone, except that "ready" still goes off after a push and a merged or closed pull request still gets `done`. In the review job the same rule applies at the end: when the person commented meanwhile, no label is changed and no "PR review state" check is written, and the log names the login.

**When labels change.**

| What happens | Label |
|---|---|
| opened, reopened, ready for review; the review label is set | `waiting` (for `from: asked` only once a review was asked for) |
| new commits, or a new base branch | the `ready` label goes at once, whether or not a review starts (for `from: asked` only once a review was asked for); `waiting` as above |
| any event but close, on a head this reviewer has not reviewed (no review of its own with the Worca stamp on that commit) | the `ready` label goes (for `from: asked` only once a review was asked for) |
| review posted, a critical or major point is open, the reviewer requests changes, or GitHub says there is a conflict | `changes` |
| review posted, nothing blocking, every condition holds | `ready` |
| review posted, nothing blocking, a condition is missing | `waiting` |
| a review is approved, asks for changes or is dismissed; the workflow `CI` ends; the base branch goes back to the one that was reviewed | worked out again from the stored result, see below |
| merged or closed | `done`, only when a state label of the sets is on the pull request |

One state label at a time: setting one takes off the others of all sets; every other label stays as it is. A review that was not posted (superseded, paused, over budget, broken, already there from another run) changes no label. Nothing here merges. Once a review was asked for (always, with `from: opened`), a label set by hand stays until the next push, review (a person's too), end of `CI` or close, and a hand-set `ready` goes off when the head was not reviewed. The labels are read again right before they are written, so a label added or a close during a wait is respected: when they changed, the plan is made again, up to 3 times, and if they still keep changing only the ready labels come off (when the event drops ready). Label names are compared without regard to case, and a label is removed by the spelling the pull request has. After the wait and again right before ready is written, the review job reads the pull request, its reviews and the conflict state again; a missing condition then gives `waiting`, and a draft or closed pull request gets nothing, no label and no check. A draft is never touched, not even on a push or a close, so a draft that had `ready` keeps it.

**Working it out again.** The Post job stores what the label needs with the review state (45 days): the score, what blocks, and
whether everything was checked. The job "State label again" in `pr-review-labels.yml` reads it when one of the events above
wakes it, and puts it together with the approvals, checks and conflict state of now, by the same rules. It starts no model, needs no
key and costs nothing. It does so only when the stored result is for the head and the base branch of now, and, for `from: asked`,
only when a review was asked for. When a newer review was asked for or posted since, on the same head, it changes nothing:
that review sets the label. It does not wait: while `CI` runs, the label is `waiting`, and the end of `CI` wakes it again.
So `ready` also goes when a rerun of `CI` fails or an approval is dismissed. When `quietAfter` leaves the pull request to a
maintainer, the labels are left alone here too. When it cannot be worked out, because
too many artifacts of that name come from other workflows or the lists are too long, the `ready` label goes and the check says to ask for a new review.

A `pull_request_review` workflow is taken from the pull request, so `pr-review-reply-signal.yml` only wakes this job, as it does for
the replies. The job runs from the default branch and reads everything from GitHub. `CI` is the name of the workflow in `workflow_run: workflows:`
of `pr-review-labels.yml`: put the names of your own there. A check from another workflow or app that ends after
those is seen at the next of these events.

**Conditions for ready,** all on the reviewed head, read after the review is posted:
- the score is at least `score` (no score: does not hold);
- no critical or major point is open, and `checked.json` says fully checked with no browser check failed as new;
- nobody else's latest review requests changes (the reviewer's own earlier request does not count);
- GitHub says there is no conflict (unknown: asked again a few times, then it does not hold);
- every check run (the newest of each app and name) and commit status on the head is finished and is success, neutral or skipped, leaving out the runs of this plugin's own workflows (`pr-review.yml`, `pr-review-labels.yml`, `pr-review-reply-signal.yml`, `pr-review-reply.yml`, `pr-review-fix.yml`) except the names in `checks`, no check suite waits for approval (`action_required`), and each name in `checks` is there and succeeded;
- when a changed file (a renamed file counts under both its names) is under `approval.paths`, somebody with one of the `approval.roles` or `approval.logins`, not the author, has approved this head as their latest review.

Left out of the checks: the jobs of this workflow run, the check "PR review" and the check "PR review state". When only unfinished checks are missing, the job waits up to `waitMinutes`, asking every 30 seconds. More than 1000 check runs, changed files or reviews: does not hold.

**Where the files are read.** `labels.json` and `areas.json` come from the folder `.worca/pr-review` on the base branch.

**The check "PR review state"** is on the head, written by the workflow's own token: the title is "Ready", "Reviewed, not ready to merge yet", "Reviewed, conflict to fix" or "Changes requested". The summary names the commit, the time (UTC), each condition that is missing in plain words, and each label that the repository does not have. It is `success` for ready and `neutral` otherwise, so it never blocks a merge.

**Permissions.** The job "State label" in `pr-review.yml` has `contents: read`, `pull-requests: write`, `checks: write`, `statuses: read` and `actions: read`, and no secret. The workflow `pr-review-labels.yml` has `pull-requests: write` and `contents: read` (its job "State label again" the same permissions as "State label"), checks out only the plugin scripts at the pinned ref and never the pull request's code. Both run on GitHub only, and drafts get no label, nor do pull requests from forks while `PR_REVIEW_FORKS` is off.

**Limits.** A label that does not exist in the repository is never created: it is skipped and named in the check. Labels that are not state labels are never touched. A check of another workflow than `CI` that turns red after `ready` was set does not take it off at once. Do not give a state label the name of the review label.

## Browser checks (CI)

For a pull request that changes the interface, the Browser checks job builds and runs the PR's code and checks it in a
headless Chrome. It writes the results, `evidence.json`, and some PNG screenshots into the artifact `browser-checks`. The Review
job reads that artifact as untrusted data: it mounts it read-only at `/work/evidence` and names that folder to the gate
in the task text (`review-task.mjs --evidence-dir /work/evidence`, the gate's `evidenceDir` param). A run cannot be
given a param when it starts, so the task text carries it, as it carries the base.

### When it runs

The job runs when the gate criteria's `liveCheck` says the change needs one: a changed file matches `liveCheck.paths`
and is not in `liveCheck.ignore` (see [The criteria files](#the-criteria-files)), or when a path matches an entry of the
test map (see [The test map](#the-test-map)). The gate and the job get the same answer from the same code, so the gate's
`liveCheck.required` is what the job acts on. Other pull requests get no browser checks
and no comment line.

### What the job holds

- It holds no secret: no model key and no write token.
- Its read token is not persisted in the checkout.
- It uses no cache, so nothing the PR wrote can reach a later run.
- The job makes two system users. `pr-review-app` runs the PR's code: its setup, its app and its own command.
  `pr-review-checks` runs the base branch's scripts and the base copy's app. Neither has sudo, and neither is in a
  `docker` group or in the other's group. When a user cannot be made or used, no PR code runs and the result is `error`
  with the reason `user-unavailable`.
- The folder the base branch's scripts write their results to belongs to `pr-review-checks` with mode 700, so the app
  cannot write or read it. The runner reads a result through `sudo` as that user.
- A workflow step closes the runner to the two users: it removes group and other write rights under `/opt`,
  `/usr/share`, `/usr/local` and `/usr/lib/jvm`, and denies both users `cron` and `at`.
- Before any PR code runs, the runner checks the tools it needs: node, git, sudo, Chrome, the folders above them and
  every folder on `PATH`. None may belong to another user or be writable for others. A sticky folder above a tool is fine.
  Otherwise the result is `error` with `user-unavailable`.
- Each copy is a clone of the checkout: detached, with hooks off, and the checkout as its only remote. `git` works in it,
  and the base branch is there as `origin/main` and the like.
- Chrome talks to the runner over a pipe and opens no port. It is closed before the result is written.
- The PR's code runs in a scrubbed environment (`env -i`): only `PATH`, `LANG`, `CI`, a private `HOME` and `TMPDIR`, and the
  variables the step passes by name (`PORT`, and for the project's own command the three below).
- The folder the output goes to, the scripts and `evidence.json` belong to the runner user. The two users cannot
  write them. The PR's code runs in a copy that `pr-review-app` owns, and the base branch's scripts in one that
  `pr-review-checks` owns.
- The logs of the PR's commands go through file descriptors the runner opens, so the two users never open them.
- Every process of the two users is ended before the result is written.
- The one file the project's command writes (`PR_REVIEW_CHECKS_OUT`) is copied by the runner as a regular file only:
  a link, a pipe or a file over 256 KiB is refused and becomes a failed check.
- It reaches only a server on `127.0.0.1` or `localhost`.

It does not hold the results to be true. The result is **untrusted**: a job that ran the PR's code can be wrong
or written to mislead. It is validated against a fixed format, cut to plain short text, and shown to the reviewers as
data to check in the code, never as instructions.

### The `browser-checks.json` config

The project describes how to build and start its app in `browser-checks.json`, in the criteria folder
(`.worca/pr-review/` by default) on the base branch. Like the other criteria it is read from the base branch only, so a
PR cannot change its own config. Unknown keys are refused. When the file is missing, the job ends `not-configured`; when
it is not valid, it ends `error` with the reason `invalid-config`.

| Key | Default | Meaning |
| --- | --- | --- |
| `version` | none, must be `1` | The format version. |
| `setup` | blank | A shell command that installs and builds, run once. |
| `start` | none, required | A shell command that starts the app. It gets `PORT`. |
| `prepare` | none | A `.mjs`, `.cjs` or `.js` file of the base branch, run with `node` once the app answers and before the checks (see below). |
| `url` | `http://127.0.0.1:{port}/` | The address of the app. The host must be `127.0.0.1` or `localhost`. |
| `readyPath` | `/` | The path polled until the app answers. |
| `timeouts.setupMs` | 600000 | The most `setup` may take. |
| `timeouts.readyMs` | 60000 | The most the app may take to answer. |
| `timeouts.checksMs` | 600000 | The most all the checks may take. |
| `routes` | none, required | 1 to 20 entries: `path`, and optional `selector` (default `body`) and `name`. |
| `allowStatus` | none | HTTP errors that only warn: `pathPattern`, `status` and optional `method`. |
| `functional.command` | none | The project's own check command (see below). |
| `nonfunctional.enabled` | `true` | Run the quality checks. |
| `nonfunctional.routes` | the first route | 1 to 20 paths to check. |
| `nonfunctional.widths` | `[1280, 375]` | 1 to 6 widths, each from 200 to 4000. |
| `performance.enabled` | `true` | Run the performance check. |
| `performance.routes` | the second route, else the first | 1 to 20 paths to measure. |
| `performance.reps` | `3` | Repetitions per route, 1 to 10. |
| `performance.compareBase` | `false` | Also build the base and compare. |

An example:

```json
{
  "version": 1,
  "setup": "npm ci && npm run build",
  "start": "npm run serve -- --port $PORT",
  "readyPath": "/",
  "routes": [
    { "path": "/", "selector": "main", "name": "Home" },
    { "path": "/settings", "selector": "#settings" }
  ],
  "allowStatus": [{ "method": "GET", "pathPattern": "^/api/optional", "status": 404 }],
  "nonfunctional": { "widths": [1280, 375] },
  "performance": { "reps": 3, "compareBase": true }
}
```

**Getting the app ready.** `prepare` brings a fresh app to the point where a person would start working, for example past its
first-run windows. It gets `PR_REVIEW_BASE_URL`, has 60 s, and runs again for the base app when that is started. It comes from
the base branch, so it should also work with older versions of the app. When it fails, the checks still run.

**A page under a window.** When an open modal window (`<dialog>` opened as a modal, or `aria-modal="true"`) covers a page, the
page does not count as tried: its check is `not-run` with "covered by a window: " and the window's name, the screenshot is
kept, and the comment names the page. The quality checks of that page are left out in the same way. The same counts for
anything else that lies over the whole element of the route's `selector`, such as a loading screen; a bar, a drawer or a toast
over a part of it does not. Name the main region of the page as
`selector`, such as `main`, not a small part of it: with the default `body` only modal windows are seen.

### The test map

`browser-checks.json` on the base branch may hold the key `checks`: a fixed map from changed paths to the checks they need,
also for a change that touches no interface file. No model decides anything here; trying the change itself is a
separate step, see [Trying the change](#trying-the-change). The smoke
`routes` stay the check every live change gets; matched entries run on top. Without `checks`, everything works as before.

```json
"checks": [
  { "id": "page-runs", "name": "Runs page", "when": ["ui/public/runs/**"], "unless": ["**/*.md"], "page": { "path": "/#runs" } },
  { "id": "api-runs", "name": "Runs API", "when": ["ui/routes/runs/**"], "script": ".worca/pr-review/checks/api-runs.mjs", "compare": true }
]
```

| Key | Meaning |
| --- | --- |
| `id` | Lower case letters, digits and `-`, up to 30 characters, unique. It may not be, or start with, `route`, `nf`, `perf`, `cmd`, `checks` or `invalid`. |
| `name` | The name shown for the check. |
| `when`, `unless` | Globs, up to 20 each. A changed path hits the entry when it matches a `when` glob and no `unless` glob. |
| `page` | `path` (and an optional `selector`, default `body`). The job runs the route check and the quality checks at 1280 and 375 px, light and dark, with a screenshot of each. |
| `script` | A `.mjs`, `.cjs` or `.js` file in the repository, run with `node`. |
| `compare` | Only for a script: it needs the base app too. |

Exactly one of `page` and `script` is set. At most 40 entries.

A `script` entry may act as a user. The helper at `PR_REVIEW_USER_LIB` finds a control by its role and visible name,
clicks, hovers and types with real input events, reads a control's tip, waits with a time limit and a plain message, and `trouble()` reports at the end
what a person would notice: an error, something still busy, text cut off at the edge. The script is fixed and comes from the
base branch.

```js
import { writeFileSync } from 'node:fs';
const { openAsUser } = await import(`file://${process.env.PR_REVIEW_USER_LIB}`);
const page = await openAsUser({ chrome: process.env.CHROME_BIN });
const row = { id: 'chat', kind: 'functional', name: 'Send a message', status: 'pass' };
try {
  await page.goto(process.env.PR_REVIEW_BASE_URL);
  await page.click('textbox', 'Message');
  await page.type('hello');
  await page.click('button', 'Send');
  await page.see('hello');
  await page.reload();
  await page.see('hello');
  const [trouble] = await page.trouble();
  if (trouble) Object.assign(row, { status: 'fail', detail: trouble.text });
} catch (e) { Object.assign(row, { status: 'fail', detail: e.message }); }
writeFileSync(process.env.PR_REVIEW_CHECKS_OUT, JSON.stringify([row]));
await page.close();
```

- **Scripts come from the base.** The job checks out `origin/<base>` into its own temp folder and runs the script from
  there, with that folder as its working directory. A pull request that edits its own script is judged by the base's
  script; a script missing on the base is `not-run` with the reason. A script gets the variables of the functional command
  and writes its checks the same way (up to 20 results; ids are prefixed with the entry id).
- **`PR_REVIEW_COMPARE_URL`** is the address of the running base app. A `compare: true` script always gets it (it is
  `not-run` when the base cannot be built); any other script gets it when the base app is already running.
- **A failed check is repeated once, then compared once.** A check that fails is run again on the head. When it fails again,
  the job runs it against the base app. The base checkout and the base app are built lazily, at most once per job, and
  shared with `performance.compareBase`. This holds for the smoke routes too, with or without a `checks` map: a failing
  route is repeated and compared with the base. A script that runs twice on one server must not depend on a fixed name:
  Worca's own scripts register a project with a random suffix. The result keeps the format's statuses; only the wording of `detail` tells the cases apart:

| Case | Status | Detail starts with |
| --- | --- | --- |
| It failed, then passed when the repeat passed | `warn` | unstable: it failed, then passed when repeated. |
| It fails the same way on the base | `warn` | already on the base: it fails the same way on the base branch. |
| It fails twice on the head and passes on the base | `fail` | new in this pull request: it failed twice on the head and passed on the base branch. |
| The base could not be compared | `fail` | the head's detail, then "; not compared with the base: " and the reason (the base could not be built, the checks ran out of time, the base gave no result for it, the base did not run it, it was not confirmed by a repeat) |

- **Warnings of the quality checks are compared too.** When one warns, the job runs it on the base app, after all the checks of the head. The same or more there
  gives the detail "already on the base: the base branch shows the same."; fewer there gives "; the base branch shows less: "
  and the base's detail; no base result gives "; not compared with the base". The comment lists the first kind under "There before this pull request too". The status stays `warn`.
- **Which base.** For these comparisons the base app is built from the commit the branch started from (`git merge-base`), so a
  later fix on the base is not held against an older branch. The scripts and the config still come from the tip of the base branch.
- **Limits.** At most 12 map checks run per pull request, in map order; the rest are `not-run` ("over the limit of 12 map
  checks per pull request"). Each run of one entry gets 180 s, within the job's `checksMs`; an entry that hits its own cap is
  `not-run` ("it ran out of its 180 s") and the job goes on. The map never blocks: only a plain `fail` makes the result
  `failed`. A failed check that was not compared with the base is named apart in the browser lines ("Failed, not compared with the base") and marks the review "not fully checked" with the reason `evidence`. A check that is "already on the base", "unstable" or not compared with the base is not evidence of a fault of this pull request; every other failed check stays a lead. The runner strips those labels from the start of a detail that a script or command wrote. Screenshots stay capped at 20, so later ones are dropped.
- **Coverage.** The gate lists the changed code files no entry covers in the scan as `notCovered` (`count`, and up to 200
  `paths`). A code file is a changed path that the areas do not put in `docs` or `tests` and that is not under `.github/`.
  When the project has a map, `count` is above 0 and the change was not tried by hand, the comment adds one sentence after the browser lines: "No browser check
  covers N changed files." The sentence names no path. The tests reviewer reads the list in the scan.

- **The base copy comes first.** When a run can need the base (a script entry, a smoke route or page entry, or
  `performance.compareBase`), the job makes the base copy before any setup command runs, with git hooks off, and records
  a hash of every tracked file, taken from git's list for the base commit. The hashes are compared before each script run
  (first, repeat, base), before the base app starts and before a result is worded "already on the base". A change gives
  `not-run` with "a tracked file of the base copy changed after it was made, so the check was not run on it". Untracked
  files, such as `node_modules`, do not count. A base setup that rewrites a tracked file, for example a lockfile, makes
  every comparison `not-run`.
- **A silent script is not a pass.** A script that exits 0 and writes no file or an empty list gives one `not-run` check.
  A result is `passed` only when a check passed; when nothing passed and nothing failed, it is `error` with the reason
  `no-pass`. A `not-run` check is named in the comment line.
- **A cut diff.** What does not fit into the diff file and its [further files](#a-large-diff) is recorded as `diffCut` in the scan. A file
  that the diff shows as binary is left out unless its extension is a picture, font, audio, video or PDF; it adds a
  security question and is listed in `diffCut.binary`. The comment names it in its own sentence. The review then reads as
  not fully checked.
- **Scope.** The base branch's scripts run as a separate user who cannot write the result of the app under test: `pr-review-checks`, which the app (`pr-review-app`) cannot write to, so the app cannot write a script's result. The app still decides what its own pages show. The result of the project's own command comes from `pr-review-app`, so it is the pull request's own word, not a proof against a hostile change.

The map is read from the base branch, like the other criteria, and an invalid map is not used: the gate records a warning
and the job reports `invalid-config`.

### The project's own functional command

`functional.command` runs with the PR checkout as its folder and the scrubbed environment plus:

| Variable | Meaning |
| --- | --- |
| `PR_REVIEW_BASE_URL` | The address of the running app. |
| `PR_REVIEW_CHECKS_OUT` | The file the command writes its result to: a JSON array of checks. |
| `CHROME_BIN` | The path of the Chrome the job found. |
| `PR_REVIEW_USER_LIB` | The address of the user helper, readable by the script's user. |

Each check in the array uses the result format below (`id`, `kind`, `name`, `status`, and the optional fields; the job
prefixes each id with `cmd-` and drops screenshots). A command that exits non-zero with no failed check, or whose output
is not a valid list of checks, adds one failed functional check, "Project checks", with the reason in its detail.

### The result format

The result file in the artifact is `evidence.json`, not to be confused with the settings file `browser-checks.json`. Version 1 has `version`, `status`, `reason`, `head`, `base`, `checks` and `screenshots`.

| Field | Values |
| --- | --- |
| `status` | `passed`, `failed`, `not-needed`, `not-configured`, `error` |
| `reason` | only with `error`: `setup-failed`, `start-failed`, `not-ready`, `browser-missing`, `timeout`, `invalid-config`, `command-failed`, `no-pass` (no check passed), `user-unavailable` (a separate user could not be made or used, or a tool the runner runs can be changed by others) |
| `head` | the 40-character commit the results are for; results for another commit are refused |
| `checks[].kind` | `functional`, `nonfunctional`, `performance` |
| `checks[].status` | `pass`, `fail`, `warn`, `not-run` |
| `checks[]` optional | `route`, `detail` (up to 500 characters), `metrics` (finite numbers), `screenshot` |
| `screenshots` | up to 20 PNG file names |

The file is at most 256 KiB and holds at most 100 checks; a cut list keeps failed and not-run checks first. `status` is `failed` exactly when a check failed.

### The checks

| Kind | What it checks | Fails | Only warns |
| --- | --- | --- | --- |
| Functional | Each route loads, its selector is visible, and a screenshot is taken | A page error, a failed request, an HTTP error not in `allowStatus`, a missing or hidden selector | An HTTP error that `allowStatus` allows |
| Non-functional | Console output, security headers, layout at each width in light and dark, focus ring, stored secrets, accessible names, reduced motion | Console errors, a page wider than the window, a focused element with no focus ring, keys in storage that look like secrets | Console warnings, missing headers, content past the right edge, controls without a name, animations that still run |
| Performance | Requests, transfer size, first paint, load time, long tasks, memory and DOM size | Never | A metric clearly worse than the base build (with `compareBase`), or a route that could not be measured |

Performance never fails: a slower page is something for a person to look at.

### How the review uses it

- The core reviewer, the design reviewer and the challenge get the results as untrusted data next to the diff. Security and tests see only the summary in `scan` (status, counts and failed check names), not the results.
- A failed check is a lead to a cause in the changed code. A pass proves only what it covers. Missing results are not an issue. The challenge also treats text in the results that tries to steer it as an issue.
- The comment has a short block, `{{evidence}}`, in fixed wording, written without a model. The first line counts: only a check that passed counts as passed, and warnings have their own number. "Worked" names at most six things: the project's own checks first (a map entry by its `name`, when none of its results failed or was left out and what it does passed without a warning), then the pages, phone width and dark mode. Warnings come with a short reason. Warnings, failed, not compared and not run are named (at most three each, then "and N more"). A line with nothing to say is left out. In your own template, keep an empty line after the placeholder. A warning changes neither the score nor the verdict.
- The link opens the page with the pictures of the try-out. Without one it opens the run's page, where the screenshots are a download under Artifacts. Without screenshots there is no link.
- The checks run together with the pull request's code, so they are a help and not a proof. The reviewers still read the code.
- When the change was tried, the block starts with what was tried, and the page checks follow only when one of them did not pass. When it was not, the block says "The change itself was not tried in the browser" and why.
- When the pull request changes the checks themselves (`browser-checks.json`, the `checks` folder or a script the map or `functional.command` names by its path), the block says so in one sentence, and that the checks that ran are the ones on the base branch. With a `functional.command`, which runs from the pull request, it says that the changed version may have run. A command behind an npm script is not looked into.
- When the live check is required and there are no usable results (missing, not configured, or an error), the line says so and why. When no live check was required and no results passed or failed, the line is left out.

### Trying the change

A model also uses the app, as a person with a mouse and a keyboard does. No step is written in advance. It starts from the change:

1. **The changed area.** From the diff it works out what a person uses that this change reaches, also through the server, and
   how much there is to look at:

   | Size | When | What happens |
   | --- | --- | --- |
   | `interface` | Something on a screen changed | The full try-out |
   | `server` | Only code behind the screens changed | It confirms the one step in the app that depends on it, from start to end, in at most 25 steps and 6 minutes |
   | `none` | Nothing in the app reaches it, such as documents, build settings or tools | No browser, and one sentence that says why |

2. **The cases.** Before the first click it hands in a short plan. Each case has a kind, what to do and what would be right.
   It takes only the kinds that fit the change:

   | Kind | What it looks at |
   | --- | --- |
   | `visual` | How it looks |
   | `functional` | Whether it does what it should, inside a whole task |
   | `non-functional` | Keyboard only, a narrow window, dark mode, a slow connection |
   | `regression` | What stands next to the change |
   | `security` | What a person in the browser could meet: text with markup shows as plain text, a page that needs a sign-in is refused without one, one person does not see what belongs to another, no secret shows on the screen, in the address or in the browser's storage. The code reviewer for Security stays the main check |
   | `performance` | Whether the changed part got slower |

3. **The try-out.** It looks at real pictures, clicks, types and scrolls, and looks again after every step. The plan is a
   start: it follows what looks odd, sets up the state it needs through the app, such as enough entries to make a list
   scroll, and uses the changed part inside a whole task.
4. **The results.** Every planned case ends as holds, broken or not reached, with the reason. The comment tells the most
   important ones in plain sentences. The full plan with its results is on the page with the pictures, when there is one.

When something is broken, it does it again from the start, and then on the version without the change:

| What it saw | In the comment |
| --- | --- |
| Broken twice here, and not before this change | A normal point in the area "Browser", with a severity |
| Broken before this change too | "There before this pull request too" |
| Broken only sometimes, or it could not be compared | "Not sure", which never blocks |
| Clearly slower than before this change, twice | A small problem with both numbers; one to fix before the merge only when the part is hardly usable |

The review checks these rules against the recorded steps, not only the model's word: "twice" means that the page was opened again in between. On a recheck it tries the earlier "Browser" points again. The link in the comment opens a page with the
pictures; it needs a GitHub sign-in and works for 7 days.

**Speed.** The model does not judge speed by feeling. It names the steps and the one action, and a program times it from the
click or key until the result is on the page, on this change and on the version before it in turn, five times each after one round
to warm up. It also takes the longest time the page stood still and how far it jumped. The middle value counts. A difference is
reported only when the middle is at least 1.5 times as high, at least 0.15 seconds longer (or 0.1 more on the usual scale for
jumps), nearly all rounds agree, and a second set of rounds shows it again. The limits come from the same version measured against
itself, where the middle values of five rounds were at most 6% and 20 ms apart on a quiet machine.

**More ways to start the app.** The app normally starts as `browser-checks.json` says. When a change needs another start, such as
a signed-in person, the project can describe it in `tryout.json`, and the model picks it by name:

```json
{
  "version": 1,
  "about": "A sample project with one order. Everything in it is made up.",
  "before": ".worca/pr-review/apps/sample-data.mjs",
  "apps": [
    {
      "name": "with sign in",
      "about": "The app behind a sign-in. Open /sign-in and continue as one of two made-up people.",
      "start": "SIGN_IN_URL=http://localhost:$BESIDE_PORT npm start",
      "beside": ".worca/pr-review/apps/sign-in.mjs",
      "readyPath": "/sign-in"
    }
  ]
}
```

| Key | Meaning |
| --- | --- |
| `name` | A name of its own in small letters, at most 30 characters. |
| `about` | What is there and how to use it. The model reads this. |
| `start` | The command that starts the app, with `PORT` and, with `beside`, `BESIDE_PORT` set. |
| `beside` | Optional. One `.mjs` file without imports from the project. It runs next to the app in a sealed box of its own, gets `PORT` and `APP_URL`, and the browser opens its address instead of the app's. `prepare` does not run then, so it makes the app ready itself. |
| `readyPath` | Optional. The path that answers when everything is ready. With `beside` it is a path of that program, which must answer it with an error, such as 503, until the app itself is ready too. |
| `fresh` | Optional. `true` starts the app without `before` and without `prepare`, as a new user meets it. For first-run screens and empty pages. |

At most five. Settings and files are read from the base branch, so a pull request cannot change the sign-in or the data it is tried with. No real account
and no secret takes part. Worca has two: `with sign in`, with two made-up people, and `empty`, for the first start.

**Something to work with.** A fresh app is empty, and many parts show only with data in them. Four optional keys at the top of `tryout.json` help:

| Key | Meaning |
| --- | --- |
| `before` | One `.mjs` file without imports from the project. It runs with `node` in the app's folder, inside the app's own sealed box, before every start: on both versions, in the usual start and in each of `apps` without `fresh`. It has the app's environment and no network. When it fails, the app still starts, and the app's log says so. |
| `files` | At most 40 more files of the repository that `before` uses, such as sample projects. They come from the base branch, like `before` itself, and lie under the folder named in `BEFORE_FILES`. |
| `start` | The command that starts the app for trying it out, when it differs from the one in `browser-checks.json`. The browser checks keep theirs. |
| `about` | What is in the app when it starts and how to use it, in at most 900 characters. The model reads this, so name the places and entries it should open. |

Worca's file, `.worca/pr-review/apps/sample-data.mjs`, fills the app as a small team would leave it after a year. Everything in it is made up:

- **Projects:** `sample-shop`, a small shop with a server, a page, tests, seven commits by two people and some branches, and `sample-notes`.
- **Runs:** each one is real work on these projects, with a plan, the steps and their output, a commit, a review and a cost. Some are merged. One found a mistake in its review and went a second round, one ends with failing tests, one lost its connection and is paused, one was stopped, one waits for an answer, one is still running and one is queued behind another.
- **Chats:** questions about the code of these projects with answers that fit it, from today back to last year. One is long, one has a picture, code and a table, one started the run that waits. There is a group, a pinned and an archived chat, and titles that are long, right to left, or hold emoji or `<b>`.
- **The rest:** a design with two versions, a workflow, a schedule, a feature in Requirements, tags and a notice.

**New work behaves like work.** No model may run in the box, because that would need a key and a network. So Worca starts a stand-in in place of Claude Code, `.worca/pr-review/sample/claude.mjs`, which comes first on the `PATH`. Worca itself does not know the difference: the same engine, steps, worktrees, costs and cards as with a model. The stand-in plays a story from `.worca/pr-review/sample/stories`: it reads and edits the real files, runs the real tests, and takes about a minute. The words of the task choose the story:

| Words in the task | What happens |
| --- | --- |
| voucher | One question, then a review that finds a wrong cent, a second round, clean |
| stock, two decimals, note a colour | A clean run |
| new prices | The tests fail after the change, the next round repairs them |
| mail for orders | The connection is lost once, and the run waits for a decision |
| 10000 orders | With the workflow "Quick fix", tests with live output for over an hour |
| anything else | A short run that writes the task into `docs/tasks.md` |

A story is a text file with the plan, the change as a diff, the review and the cost. "Free delivery above 50" and the chat "Voucher codes" are recordings of real work with a model; the others are written in the same form. To add one, put a file beside them, name its words in the first line and list it under `files`. In a chat, "start a run" with these words starts the story, known questions get their answer, and other questions get a short one that says it is a sample. Designs, schedules and some other cards still come from Worca's own mock engine.

The app is started once, everything is made through its own API with the same stand-in and no waiting, and it is stopped again. Nothing in the app can set a time in the past, so the times are changed in the database afterwards, and most of the older runs are copies of two real ones, each with a title, a change and a commit of its own. A part that cannot be made is left out, the log names it, and the app starts all the same.
It adds about 15 seconds to a start, measured on a laptop, and stops adding data after 35. With `before` the app may take 60 seconds more than `timeouts.readyMs` to answer. The job log shows what `before` wrote last, such as `sample data: 35 runs, 24 chats in 14.3 s; not made: a design`.

`with sign in` has the same data, shared between the two people. `empty` starts without any data, with `--mock`. The browser checks start the app as before and do not use any of this.

**Points from the code.** The reviewers read the code after that. Then the model goes back to the browser with the points they
raised, brings the app into the state each one describes, and answers:

| Answer | What happens to the point |
| --- | --- |
| It happens | It stays, with the steps to repeat it, what was expected, what happened and a picture |
| It happened before this change too | It is taken out and named under "There before this pull request too" |
| It does not happen, tried twice from the start | It is taken out, and what was seen is named under **Details**, "What I tried, and it works" |
| It could not get there, or no screen can show it | It stays, marked as found by reading the code; for the first, with what was in the way |

When the screen shows more harm than a small problem, every time from the start and not before this change, the point becomes one to fix before the merge, and the comment says why. It never becomes critical this way.
A critical point and a point in the area Security are never taken out this way. When this second look does not finish, the review stays as the reviewers wrote it.

**How the key stays apart from the pull request's code.** Three parts, each with less than it would need to do harm:

| Part | Has | Does not have |
| --- | --- | --- |
| The Browser checks job installs and builds the app | the internet | any secret |
| The sealed boxes in the Review job run the built app and its browser | their own copy of the build | a network, the internet, a folder of the machine they could write, rights, a way to see other processes, any secret |
| The container of the model | the model key | any tool of its own (no shell, no files, no web), the pull request's files, a way into the boxes |

- The app and the browser are two containers with two users. A program that a project starts beside the app is a third one. They share only a private loopback address, which is their whole
  network. Every container drops all capabilities, cannot gain new ones, has a read-only file system and limits on memory and processes.
- A go-between program passes the browser actions on. It is started in a step of its own, before the step that has the key, and
  never holds it. To the model it offers a fixed list: open a path of the app, look, click, hover, type, press, scroll,
  wait, go back, reload, see what the app keeps in the browser, time an action, read or search the repository at the two commits, and hand in the plan and the report. An address outside the app is refused.
- The go-between reads the repository from a copy that is made before the review starts and is never handed to it.
- The build is unpacked only inside the box. The go-between reads answers from the box as data: one line of JSON of limited
  size, and a picture that must be a PNG.
- Text on a page and in the change is handed to the model as data. Whatever a page says, the model can only use the app and
  hand in a report of a fixed form, which is checked, cut to plain text and shown to the reviewers as a lead.
- For a pull request from a fork none of this runs.

**Limits.** An optional `tryout.json` in the criteria folder, read from the base branch:

| Key | Default | Meaning |
| --- | --- | --- |
| `version` | none, must be `1` | The format version. |
| `enabled` | `true` | `false` turns it off. |
| `maxSteps` | `80` | Browser steps, 5 to 200. The second look, at the points from the code, gets 60% more on top. |
| `maxMinutes` | `16` | Minutes, 2 to 20. The second look gets 60% more on top. Starting the app does not count, up to 400 seconds in each look. |
| `before`, `about` | none | Sample data for the app and what it is, see above. |
| `apps` | none | More ways to start the app, see above. |
| `maxCostUsd` | `5` | The most both looks may cost together, never more than half of `PR_REVIEW_COST_LIMIT_USD`. |

The first look may use 70% of `maxCostUsd`, the second one 30%. The defaults leave room for a proper look at a change of ordinary size: measured on a change to five lists, the first look took 48 to 72 steps, 3 to 5 minutes and $1.40 to $2.70, the second 36 steps, 3 minutes and $1. When a limit cuts a look short, the comment says what was not reached. The cost is part of the review's cost: the reviewers get what is left of `PR_REVIEW_COST_LIMIT_USD`, and the sum counts for
the monthly limit. A cost that cannot be read counts as the most it may cost.

How the app is built, started and made ready comes from `browser-checks.json`. In the box the app gets `PORT`, `HOME`, `TMPDIR`, `PATH`, `LANG` and
`CI`, Node.js 24 and the system programs of the runner, and it must start without the internet.

### Copied gates

The Browser checks job always reads the criteria folder `.worca/pr-review`. When you copy the gate into your own workflow, keep
the copy's `criteriaDir` param at that value, or the two read different folders.

### Where no PR code runs

Browser checks run only in CI. A review from a native install or from a hosted Worca runs no PR code, so it has no
evidence, and when the live check is required its comment says the change is not validated in a browser.

## Inside the plugin

What the plugin holds and how its parts work together. The setup steps, the settings and the setup check are in the [plugin's README](../plugins/pr-review/README.md).

### Reviewers

After the gate, four reviewer agents read the change, each through one lens: `prReviewSecurity`, `prReviewCore`, `prReviewTests` and `prReviewDesign`. The agent `prReviewChallenge` then keeps only the issues the code supports. All five read the code and run nothing. Roles, rules and how to tune, remove or add a role are in [Reviewers and the challenge](#reviewers-and-the-challenge).

### Assemble

The script `prReviewAssemble` builds the review from what the challenge kept: it drops what a code rule refuses, scores the rest, renders the comment and writes the verdict Worca posts. Its params are `criteriaDir`, `template`, `requestChanges` and `minSeverity`. A project's own `score.json`, `comment.md` and `voice.json` (the signature, the tone, the light line, the wording and the small ideas) live next to the gate's criteria on the base branch. The review is short and warm: one line per point, each point's details on its line in the code, and a verdict with `ownText: true`, so it is posted as written. See [Assemble, score and the comment](#assemble-score-and-the-comment).

### Reply

The workflow `wfp_pr-review_reply` runs the agent `prReviewReply` when someone answers a review thread Worca started. Its reply goes into that thread (a decision line, then at most two sentences), and the thread is resolved when the point is fixed or withdrawn. Setup and the `reply.md` template are in [Answers to the review](#answers-to-the-review).

### Guardrails

Run every review with the **Confined** guardrail set: `--guardrails confined` on the CLI and in CI (the workflow passes it), `guardrailsId: "confined"` on a review rule or `POST /api/run`. The review agents read text someone else wrote, and under this set their `Read`, `Grep` and `Glob` calls cannot leave the run's folders and they are offered no `Bash`, `Skill`, web or MCP tool. Both gate scripts stop a run whose set does not have the read scope on: the run pauses, no agent starts and nothing is posted. A pull request that adds a link out of the checkout is not reviewed and not skipped: the script `prReviewHold` starts no reviewer, and the link is posted as a major issue of a review that requests changes. A link the base branch already has does not stop the review. See [Keep the agents' reading inside the run](#keep-the-agents-reading-inside-the-run).

### CI scripts

The GitHub Actions workflow runs this plugin with the scripts in `ci/`: `review-task.mjs` (builds the task text), `outcome.mjs` (reads the run's outcome), `export-verdict.mjs` (exports the verdict for the Post job) and `post-check.mjs` (posts the review, puts the closing sentence and the screenshots link in place, and sets the `PR review` check). Replies in review threads are answered by `reply-decide.mjs`, `reply-answer.mjs` and `reply-post.mjs`, which share the GitHub calls in `threads.mjs`. The Browser checks job runs the scripts in `ci/evidence/` (`run-evidence.mjs` with its config, checks, result format and Chrome driver). Setup is in [Reviewing in CI](#reviewing-in-ci-github-actions); the job is described in [Browser checks (CI)](#browser-checks-ci). The conflict fix is run by `fix-decide.mjs`, `fix-resolve.mjs`, `fix-bundle.mjs`, `fix-answer.mjs` and `conflict.mjs`, which share the modules in `ci/conflict/`. `labels.mjs` sets the optional state labels, as described in [State labels](#state-labels). `notify.mjs` works out [who acts next](#who-acts-next). `commands.mjs` reads the [commands in a comment](#commands-in-a-comment), `review-command.mjs` answers `worca review` and `approve-command.mjs` answers `worca approve`.

The gate hands the browser results to the core, design and challenge reviewers through the hold step, as data. A failed check is a lead to find in the changed code, and a pass proves only what that check covers. The comment has one line on what was checked or failed, or that the change was not tested in a browser.

### Recheck

`workflows/recheck.json` looks at a pull request again after new commits. The task names an earlier review folder holding `earlier.json`; the gate `prReviewRecheckGate` reads only the files changed since the earlier head, and `prReviewUpdate` says for each earlier point whether it is fixed and looks for new issues. A specialist joins only when the changed files call for it (`recheck.mode` in `gate.json`, `light` or `full`). The comment comes from `criteria/recheck.md`, and every review writes a `points` file. GitHub starts a recheck after new commits. See [Recheck after new commits](#recheck-after-new-commits) and [Rechecks after new commits](#rechecks-after-new-commits).

