# pr-review plugin

Review workflow `wfp_pr-review_default` with a gate script and criteria files.
See [PR review](../../docs/pr-review.md).

## Reviewers

After the gate, four reviewer agents read the change, each through one lens: `prReviewSecurity`, `prReviewCore`,
`prReviewTests` and `prReviewDesign`. The agent `prReviewChallenge` then keeps only the issues the code supports.
All five read the code and run nothing. Roles, rules and how to tune, remove or add a role are in
[Reviewers and the challenge](../../docs/pr-review.md#reviewers-and-the-challenge).

## Assemble

The script `prReviewAssemble` builds the review from what the challenge kept: it drops what a code rule refuses,
scores the rest, renders the comment and writes the verdict Worca posts. Its params are `criteriaDir`, `template`,
`requestChanges` and `minSeverity`. A project's own `score.json`, `comment.md` and `voice.json` (the signature and the
tone, `warm` or `plain`) live next to the gate's criteria on the base branch. The review is short and warm: one line per
point, each point's details on its line in the code, and a verdict with `ownText: true`, so it is posted as written. See [Assemble, score and the comment](../../docs/pr-review.md#assemble-score-and-the-comment).

## Reply

The workflow `wfp_pr-review_reply` runs the agent `prReviewReply` when someone answers a review thread Worca started.
Its reply goes into that thread (a decision line, then at most two sentences), and the thread is resolved when the point is fixed or withdrawn. Setup and the
`reply.md` template are in [Answers to the review](../../docs/pr-review.md#answers-to-the-review).

## Guardrails

Run every review with the **Confined** guardrail set: `--guardrails confined` on the CLI and in CI (the workflow and
the measurement harness pass it), `guardrailsId: "confined"` on a review rule or `POST /api/run`. The review agents
read text someone else wrote, and under this set their `Read`, `Grep` and `Glob` calls cannot leave the run's folders
and they are offered no `Bash`, `Skill`, web or MCP tool. Both gate scripts stop a run whose set does not have the
read scope on: the run pauses, no agent starts and nothing is posted. A pull request that adds a link out of the
checkout is not reviewed and not skipped: the script `prReviewHold` starts no reviewer, and the link is posted as a
major issue of a review that requests changes. A link the base branch already has does not stop the review. See
[Keep the agents' reading inside the run](../../docs/pr-review.md#keep-the-agents-reading-inside-the-run).

## CI

The GitHub Actions workflow runs this plugin with the scripts in `ci/`: `review-task.mjs` (builds the task text),
`outcome.mjs` (reads the run's outcome), `export-verdict.mjs` (exports the verdict for the Post job) and
`post-check.mjs` (posts the review, puts the closing sentence and the screenshots link in place, and sets the `PR review` check). Replies in review threads are answered by `reply-decide.mjs`, `reply-answer.mjs` and `reply-post.mjs`, which share the GitHub calls in `threads.mjs`. The Evidence job runs the scripts in
`ci/evidence/` (`run-evidence.mjs` with its config, checks, result format and Chrome driver). Setup is in
[Reviewing in CI](../../docs/pr-review.md#reviewing-in-ci-github-actions); the job is described in
[Browser evidence (CI)](../../docs/pr-review.md#browser-evidence-ci). `labels.mjs` sets the optional state labels, as described in [State labels](../../docs/pr-review.md#state-labels).

The gate hands the browser results to the core, design and challenge reviewers through the hold step, as data. A failed
check is a lead to find in the changed code, and a pass proves only what that check covers. The comment has one line on
what was checked or failed, or that the change was not tested in a browser.

## Recheck

`workflows/recheck.json` looks at a pull request again after new commits. The task names an earlier review folder
holding `earlier.json`; the gate `prReviewRecheckGate` reads only the files changed since the earlier head, and
`prReviewPoints` says for each earlier point whether it is fixed. The comment comes from `criteria/recheck.md`, and
every review writes a `points` file. GitHub starts a recheck after new commits. See
[Recheck after new commits](../../docs/pr-review.md#recheck-after-new-commits) and
[Rechecks after new commits](../../docs/pr-review.md#rechecks-after-new-commits).

## Measure

The harness in `measure/` runs the review on planted defects and real pull requests in silent mode, with
`node plugins/pr-review/measure/measure.mjs --set <file> --out <dir>`, and writes a report with catch rate, unexpected
issues, valid share, cost and outages. `bar.json` holds the agreed bar and `real-prs.json` the list of real pull
requests; the cost limit and that list are the owner's to fill in. See
[Measuring before release](../../docs/pr-review.md#measuring-before-release).

A case may set `evidence`, a folder that holds `evidence.json` for the case's head commit. The path is relative to the
set file or absolute. A missing folder or file is an error of that case, and the report has an Evidence column.
