# PR review plugin

Reviews your pull requests on GitHub. A person adds a label, and a few minutes later the pull request has a short, kind review
with a check named `PR review`. Four reviewers read the change, each through one lens (security, core, tests, design), and a
fifth keeps only the points the code supports.

Every model step runs on the model of the role Deep thinking, unless you [pick another](#models). A recheck after
new commits costs less than a full review: one reviewer judges the earlier points and reads the new changes, and a specialist
joins only when the files changed since the earlier review call for it.

## What it is

The plugin holds four Worca workflows (PR review, PR recheck, PR reply and Conflict fix); GitHub Actions starts them, so you
never run them by hand. It also brings five GitHub workflow files that go into your repository, and a setup check. It runs in your repository's
GitHub Actions, with your own model key. Nothing runs on a machine of ours. For how the parts work inside, see
[Inside the plugin](https://github.com/worca-org/worca/blob/dev/docs/pr-review.md#inside-the-plugin).

What it does not do: it works with GitHub only, no other vendor. It never merges a pull request and never signs one off.

What it reads, runs and writes:
- It reads the pull request: its diff, its files, its threads and the rule files of your base branch.
- The reviewers only read. They run no code. Two optional jobs run the code of the pull request, both without a secret: the
  browser job, only when you have written an `browser-checks.json` file, and the test job of the conflict fix, only when you have
  turned the fix on and written a `fix.json` file.
- It writes one review, the check `PR review`, replies in review threads and, if you ask for them, labels. The conflict fix
  pushes one merge commit, only when you ask for it.

## What you need

- A GitHub repository where you are an admin.
- A Worca release that has the command `worca plugin files`, and the GitHub CLI (`gh`) signed in.
- A model key (an Anthropic API key). Give it a key of its own, with a spend limit.
- The image name of Worca, pinned by its digest (see Settings). The image has to be on
  `ghcr.io` and the plugin's repository on GitHub, both public: the workflow signs in to neither.
- GitHub Actions turned on. If your repository allows only chosen actions, allow `actions/checkout`, `actions/setup-node`,
  `actions/upload-artifact`, `actions/download-artifact` and `actions/create-github-app-token`.
- **Private repositories.** Your repository may be private. Only the image and the plugin's repository are read without
  signing in, so they must be public. In a private repository, Actions minutes (up to six jobs per review) and stored
  artifacts (up to 45 days) count against your plan.
- **Plugin location.** The plugin must be in `plugins/pr-review` of the repository named by `PR_REVIEW_PLUGIN_REPO`. The
  image and the plugin must come from the same release, because the plugin's scripts use modules of the image.
- **The app key.** Without an environment, the key of the reviewer app is a repository secret. Anyone who can push a branch can use it in a
  workflow of their own and post as the app. Keep it in an environment instead: see Keep the keys in an environment. Do not let the app's review count as the sign-off a branch requires, and give the app
  no more than the two rights the setup names.
- **Browser checks.** They run the pull request's code as a separate user, and the base branch's scripts as another, both without sudo or
  docker. They end all of their
  processes before the result is written, and need a runner with password-less `sudo`, such as GitHub's own Ubuntu runners.
  The checks run together with the pull request's code, so they are a help and not a proof: the reviewers still read the code. The
  screenshots are a download on the run's page, under Artifacts.
- **Trying the change.** For a change to the interface, a model opens the app, looks at the changed parts, clicks, types and scrolls, and
  says what it saw. It plans this from the change; you write no steps. Points that come from reading the code are tried on the screen too. The app runs in sealed containers with no network and no
  secret, and the model has only browser actions. Set its limits or turn it off in `tryout.json`. See
  [Trying the change](https://github.com/worca-org/worca/blob/dev/docs/pr-review.md#trying-the-change).

## Install

1. Install the plugin: `worca plugin install pr-review`. You should see it in `worca plugin list`. Or install it on the Marketplace page of the app (Interface mode Advanced). The page only installs the
   plugin: the files for your repository still come from `worca plugin files` (steps 2 and 3), and the settings are made on
   GitHub (step 5).
2. In the root folder of your repository, look at what it would write: `worca plugin files pr-review`. You should see eight
   rows marked `new` (six workflow files and two starter rule files), and the setup notes.
3. Write them: `worca plugin files pr-review --write`. You should see the same eight rows as written. Nothing is committed. A
   starter file you already edited is never touched.
4. Commit the files to the default branch. The workflow files must be on the default branch, and the reply signal file
   (`pr-review-reply-signal.yml`) on every base branch you want answers on, and where an approval sets the state label
   at once. A pull request that is already open gets both only after its next push, or after you close and reopen it.
5. Set the settings in the repository settings under Secrets and variables, Actions. The required ones are
   `PR_REVIEW_IMAGE` and `PR_REVIEW_ANTHROPIC_API_KEY`. The section Settings below says where each value
   comes from. You should see both names in the lists of variables and secrets. The place we recommend for the two keys is
   an environment: see Keep the keys in an environment (recommended).
6. Create the trigger label. The plugin never creates a label: `gh label create worca-review`. For state labels (see Project
   rules, `labels.json`), create each one the same way:
   `gh label create needs-review`, `gh label create needs-changes`, `gh label create merge-ready` and `gh label create reviewed`.
   You should see each label in the repository's label list.
7. Check the setup: `node ~/.worca-cc/plugins/pr-review/current/ci/setup-check.mjs --repo OWNER/NAME`. You should see one line
   per setting, one for your access, one for the trigger label and one for each workflow file, and the last line
   `A review can start.` The check reads only names, apart from the values of `PR_REVIEW_START`, `PR_REVIEW_LABEL`,
   `PR_REVIEW_ENVIRONMENT` and `PR_REVIEW_FORKS`: it needs the first three to know the label and the environment, and says when the last is neither `true` nor `false`. When `PR_REVIEW_ENVIRONMENT` is set, it also prints lines for the environment. It does not check whether the other values are right; the first review does. It never prints a value
   and never writes.
8. Open a pull request and add the label `worca-review`. You should see the jobs of the workflow `PR review` start and,
   a few minutes later, the review and the check `PR review`.

## What you can change

| What you want to change | Where | Choices | Default |
| --- | --- | --- | --- |
| When a review starts | `PR_REVIEW_START`, `PR_REVIEW_LABEL` (see [Settings](#settings)) | `label` or `all`; a label name | `label`, `worca-review` |
| Rechecks | `PR_REVIEW_RECHECK_LIMIT`, `PR_REVIEW_RECHECK_TOTAL` (see [Settings](#settings)) | a number; `0` turns them off | `5`, `15` |
| Recheck | `.worca/pr-review/gate.json`, `recheck.mode` | `light`, `full` | `light` |
| Models | a copy of the workflow, or Models › Jobs in Worca (see [Models](#models)) | any Claude model | the role Deep thinking for every step |
| Reviewers | `.worca/pr-review/gate.json`, `reviewers` (see [Project rules](#project-rules)) | which run always, which on file paths | security, core and tests always; design on UI files |
| No review of tests | `gate.json`, `tests.ask` and `reviewers.tests` | `"tests": { "ask": false }` together with `"tests": { "always": false }` under `reviewers`: tests count for nothing, and core reads the CI and gate files | tests are reviewed |
| Skipped files | `gate.json`, `skip` | `docsOnly`, `paths`, `maxChangedLines` | `true`, none, `5000` |
| Signature, tone | `voice.json`, `signature`, `tone` | text up to 60; `warm` or `plain` | `Worca Reviewer`, `warm` |
| Light line | `voice.json`, `humour` | `true`, `false` | `true` |
| Wording | `voice.json`, `wording` | `simple`, `technical` | `simple` |
| Small problems and ideas | `voice.json`, `ideas` | `true`, `false` | `true` |
| Comment layout | `comment.md`, `recheck.md` | the placeholders | the plugin's |
| Ask for changes or only comment | `PR_REVIEW_COMMENT_ONLY` (see [Settings](#settings)) | `true` | not set |
| Labels and "ready" | `labels.json`, `sets`, `ready` | roles, score, checks, wait | no labels |
| Who is tagged when somebody has to act | `notify.json`, `author`, `maintainers`, `maintainersFor` | `true` or `false`; up to 10 logins; `approval`, `held`, `bot-author` | nobody |
| Costs | `PR_REVIEW_COST_LIMIT_USD`, `PR_REVIEW_MONTHLY_BUDGET_USD` (see [Settings](#settings)) | an amount in USD | `5`, not set |
| Replies | `PR_REVIEW_REPLIES` (see [Use](#use)) | `false` turns them off | on |
| Conflict fixes | `PR_REVIEW_FIX_CONFLICTS` and `fix.json` (see [Use](#use)) | `true` | off |

Not configurable, because they keep you safe: nothing from a fork is ever run; only people with write access may ask for a conflict fix; only the commit the fix built and tested is pushed; Worca never merges; the keys never reach the pull request's code.

## Settings

Repository variables and secrets, set in the repository settings. Only the two marked yes are required; every other setting is optional.

| Name | Kind | Required | Default | Meaning | Example |
| --- | --- | --- | --- | --- | --- |
| `PR_REVIEW_IMAGE` | variable | yes | not set | The Worca image, pinned by digest. | ghcr.io/worca-org/worca:VERSION, then its digest |
| `PR_REVIEW_PLUGIN_REPO` | variable | no | `worca-org/worca` | The repository that holds the plugin, as owner/name. | `worca-org/worca` |
| `PR_REVIEW_WORKFLOW` | variable | no | `wfp_pr-review_default` | The workflow a review runs. If you change it, change `PR_REVIEW_RECHECK_WORKFLOW` too, or every recheck is a full review. | `wfp_pr-review_default` |
| `PR_REVIEW_LABEL` | variable | no | `worca-review` | The trigger label. | `worca-review` |
| `PR_REVIEW_START` | variable | no | `label` | label or all: what starts a review. | `all` |
| `PR_REVIEW_RECHECK_LIMIT` | variable | no | `5` | The most rechecks in a row after new commits. 0 turns them off. | `3` |
| `PR_REVIEW_RECHECK_TOTAL` | variable | no | `15` | The most reviews that new commits start for one pull request. 0 turns them off. | `10` |
| `PR_REVIEW_RECHECK_WORKFLOW` | variable | no | `wfp_pr-review_recheck` | The workflow for a recheck, and for a full review with open earlier points. | `wfp_pr-review_recheck` |
| `PR_REVIEW_COMMENT_ONLY` | variable | no | not set | true posts a verdict that asks for changes as a comment. | `true` |
| `PR_REVIEW_COST_LIMIT_USD` | variable | no | `5` | The most one review may cost, in US dollars. | `3` |
| `PR_REVIEW_MONTHLY_BUDGET_USD` | variable | no | not set | The most all reviews of a calendar month (UTC) may cost. Not set: no budget. | `100` |
| `PR_REVIEW_EGRESS_ALLOW` | variable | no | `api.anthropic.com` | The hosts the run may reach. | `api.anthropic.com` |
| `PR_REVIEW_REPLIES` | variable | no | not set | false turns off the answers to replies in review threads. | `false` |
| `PR_REVIEW_FIX_CONFLICTS` | variable | no | not set | true turns on the conflict fix. | `true` |
| `PR_REVIEW_FORKS` | variable | no | `true` | Whether pull requests from forks are reviewed, when a person with write access asks. false turns it off. | `false` |
| `PR_REVIEW_APP_ID` | variable | no | not set | The reviewer app's Client ID or App ID. Set it together with PR_REVIEW_APP_PRIVATE_KEY. | `Iv1.0123456789abcdef` |
| `PR_REVIEW_ENVIRONMENT` | variable | no | not set | The GitHub environment that holds the keys. Recommended; see Keep the keys in an environment. | `pr-review` |
| `PR_REVIEW_ANTHROPIC_API_KEY` | secret | yes | not set | The model key, with a spend limit of its own. | a key from the Anthropic console |
| `PR_REVIEW_ANTHROPIC_API_KEY_2` to `PR_REVIEW_ANTHROPIC_API_KEY_5` | secret | no | not set | Further model keys. The runs go round the keys that are set; see More than one model key. | a key from the Anthropic console |
| `PR_REVIEW_APP_PRIVATE_KEY` | secret | no | not set | The reviewer app's private key, the whole .pem text. | the text of the .pem file |

To get the digest of the image, run `docker buildx imagetools inspect ghcr.io/worca-org/worca:VERSION` (VERSION is the
release you want) and use the digest it prints. Write the image as its name, an at sign, then `sha256:` and 64 hex
characters. The plugin comes from `dev`, as every official plugin does, so there is nothing to set for it. When it needs a newer Worca, set a newer image.

Until a release fits this plugin, use an image from `dev`: a maintainer of `worca-org/worca` starts the workflow "Container image
from dev" (Actions, Run workflow, branch `dev`). It builds the current `dev` commit when its CI is green and prints its value
in the run summary; set it by hand. The tag `dev` moves with every build, so always use the printed digest.

## More than one model key (optional)

1. Make a further key in the Anthropic console. A spend limit is set for a workspace, so give the key a workspace of its own if
   it should have its own limit.
2. Save it as the secret `PR_REVIEW_ANTHROPIC_API_KEY_2`, in the same place as the first key: the environment, if you use one.
   Up to five keys work, with the names `_2` to `_5`. A number may be left out.
3. Run the setup check. You should see `set` for each key.

The number of the workflow run picks the key, so the runs of a review, a reply or a conflict fix go round the keys that are set.
GitHub also counts runs that start no review, so one key can come up twice in a row. The summary of the job names the turn, such as
"model key 2 of 3 (PR_REVIEW_ANTHROPIC_API_KEY_2)", never the key.

When a key is refused or its limit is reached, the run stops as it does with one key. To go on with the next key:

- A review that posted nothing: run all jobs of that run again.
- A reply: replace or delete the refused key, then write a new reply in the thread. Without that, the new reply may get the same
  key again.
- A conflict fix: run all jobs again, once. A pull request gets two attempts.

To stop using a further key, delete its secret. The first one stays required: to retire it, put another key in its place.

Anthropic sets its rate limits and the monthly spend cap for the organization, not for a key, so several keys of one organization
share them ([Rate limits](https://platform.claude.com/docs/en/api/rate-limits)). `PR_REVIEW_COST_LIMIT_USD` and
`PR_REVIEW_MONTHLY_BUDGET_USD` hold for all keys together.

## Permissions

- The workflow files ask GitHub for only what each job needs. The Review job has a read token, the model key and the pull
  request's code; the Post job has a write token (and the app's key, if you use an app), but no model key and no code. The
  conflict fix, when you turn it on, has one job that may push to the branch of the pull request.
- By default the review and the check are posted as `github-actions`.
- A pull request from a fork is reviewed when a person with write access sets the label or comments `worca review`. This is on by default; `PR_REVIEW_FORKS` set to `false` turns it off, and so does any value but `true`. New commits start nothing, and nothing from the fork is run, so there are no browser checks. The details: [Pull requests from forks](https://github.com/worca-org/worca/blob/dev/docs/pr-review.md#pull-requests-from-forks).
- The reviews start from the workflow event `pull_request_target`. Since 2 December 2026 GitHub may block it in a public
  repository by default. An event policy of the repository or the organization has to allow `pull_request_target` and
  `workflow_run` for `pr-review.yml` and `pr-review-labels.yml`, or nothing starts. The workflow file is read from the default branch, so a change to it takes effect after it
  is merged.
- Without an environment, a repository secret is available to every workflow in the repository, so a review is as trusted as the people who can
  push a branch. See Keep the keys in an environment (recommended).

## The app (optional)

To post as your own GitHub App, such as "Reviewer", follow these steps. Set both settings close together.

| Step | What to do |
| --- | --- |
| Create | In GitHub: Settings, Developer settings, GitHub Apps, New GitHub App. Give it a name. The homepage URL is required: any valid address of the project. No logo is needed. |
| Leave alone | Untick Webhook "Active": there is no webhook. Leave the Redirect URI and the post installation address empty, and the checkboxes as they are. |
| Permissions | Under repository permissions set Pull requests: read and write, and Checks: read and write. Nothing else. Metadata is added by GitHub. Without Checks nothing is posted. |
| Where | Choose "Only on this account". |
| ID | Save the Client ID or the App ID, at the top of the app's page, as the variable `PR_REVIEW_APP_ID`. |
| Key | On the app's page, under Credentials, "Key pairs" (not Client secrets), choose "New key". A file is downloaded. Save the whole file, with its first and last line, as the secret `PR_REVIEW_APP_PRIVATE_KEY`: in the browser, or with `gh secret set PR_REVIEW_APP_PRIVATE_KEY < FILE`. Delete the file once the first review is posted. |
| Install | Install the app on the repository: "Only select repositories", then this one. |
| Check | The first review is shown as posted by the app. |

Set both settings, or neither. To renew the key: generate a new key, replace the secret, then delete the old key. To remove
the app: delete both settings, after which reviews post as `github-actions`, and uninstall the app.

## Keep the keys in an environment (recommended)

A GitHub environment can keep the keys so that only the default branch may use them. The jobs that hold a key run in
the environment named by the variable `PR_REVIEW_ENVIRONMENT`. Without that variable, nothing changes.

1. In the repository: Settings, Environments, New environment. Give it a name such as `pr-review`, then Configure
   environment. You should see the environment's page.
2. Under "Deployment branches and tags" choose "Selected branches and tags", then "Add deployment branch or tag rule", and
   type the exact name of the default branch. You should see one rule with that name.
3. Under Environment secrets, "Add environment secret": `PR_REVIEW_ANTHROPIC_API_KEY`, the further model keys if you have any, and `PR_REVIEW_APP_PRIVATE_KEY` when
   you use an app. You should see their names.
4. Under Environment variables add `PR_REVIEW_IMAGE` and `PR_REVIEW_PLUGIN_REPO` (also when it is the
   default `worca-org/worca`) and, when you use them, `PR_REVIEW_EGRESS_ALLOW` and `PR_REVIEW_APP_ID`, with the same values
   as in the repository. The repository keeps them too: the jobs read them before the environment.
5. In Settings, Secrets and variables, Actions, Variables: set `PR_REVIEW_ENVIRONMENT` to the environment's name.
6. Delete these keys from the repository's own secrets.
7. Run the setup check. You should see `set` for the environment, its branch rule, each key and each variable, and no `error`.

What it gives: a workflow on another branch does not get the keys, and a person with write access cannot point the jobs
that hold them at other code.

What it needs:
- The default branch must be protected, or a push to it goes around this.
- Private repositories need GitHub Pro, Team or Enterprise; public ones work on any plan.
- Only an admin can edit an environment's secrets and variables. Write access is enough for the repository's own.

When you change `PR_REVIEW_IMAGE`, change it in both places.

## Project rules

Rules live in the folder `.worca/pr-review/` of your repository.
They are read from the base branch of the pull request, so a pull request cannot change the rules it is reviewed by.
Without a file the plugin's own default applies. Every file below is optional.

- `gate.json`: when a pull request is skipped, the size bands and the reviewers. Copy the starter and change what you need; a file that leaves out `skip`, `size`, `liveCheck`, `reviewers` or `questions` is not valid and the plugin's default applies, with a warning. The part you most often change: `"skip": { "docsOnly": true, "paths": [], "maxChangedLines": 5000 }`.
- `areas.json`: which paths belong to which area, so each reviewer is pointed at its own files. Example: `{ "version": 1, "areas": [ { "id": "deps", "paths": ["**/package.json"] }, { "id": "docs", "paths": ["**/*.md"] }, { "id": "tests", "paths": ["test/**"] } ], "sensitive": [] }`. The areas `docs` and `tests` and the list `sensitive` have to be there. Without it, the plugin's default.
- `tripwires.json`: paths and patterns that always get extra attention. Example: `{ "version": 1, "tripwires": [ { "id": "tls-weaken", "lens": "security", "severity": "strong", "pattern": "rejectUnauthorized\\s*:\\s*false", "rule": "TLS verification is switched off." } ] }`. Without it, the plugin's default.
- `score.json`: how points become a score and a verdict. Example: `{ "version": 1, "weights": { "security": 30, "core": 20, "tests": 30, "design": 10 }, "otherWeight": 10, "penalties": { "minor": 0.08, "major": 0.30 } }`; the plugin's own file also holds `caps` and `bands`, so copy it from the plugin's `criteria` folder to start. Without it, the plugin's default.
- `comment.md`: the template of the comment. Example: the lines `### {{status}} {{title}}`, an empty line, `{{opening}}`, `{{areas}}` and `{{closing}}`. Without it, the plugin's default.
- `recheck.md`: the template of the comment for a recheck after new commits. Example: the lines `### {{status}} {{heading}}`, an empty line and `{{points}}`. Without it, the plugin's default.
- `reply.md`: the template of a reply in a thread. Example: the one line `{{disposition}} {{reply}}`. Without it, the plugin's default.
- `voice.json`: the signature, the tone, the light line (`humour`), the wording (`simple` or `technical`) and whether small problems and ideas are shown (`ideas`). Example: `{ "version": 1, "signature": "Reviewer", "tone": "plain", "humour": false, "wording": "technical", "ideas": false }`. Without it, the signature is `Worca Reviewer`, the tone `warm`, `humour` and `ideas` are `true` and the wording `simple`.
- `labels.json`: state labels. Example: `{ "version": 1, "sets": [ { "id": "all", "others": true, "from": "opened", "labels": { "waiting": "needs-review", "changes": "needs-changes", "ready": "merge-ready", "done": "reviewed" } } ] }`. Without it, no label is set.
- `notify.json`: who a review tags when somebody has to act. Example: `{ "version": 1, "author": true, "maintainers": ["maintainer_one", "maintainer_two"], "maintainersFor": ["approval", "held", "bot-author"] }`. Without it, or when one of the maintainers is the author, nobody is tagged; a review still says what is needed. See [Who acts next](https://github.com/worca-org/worca/blob/dev/docs/pr-review.md#who-acts-next).
- `browser-checks.json`: the browser job. It needs `start` and `routes`. Example: `{ "version": 1, "setup": "npm ci && npm run build", "start": "npm run serve -- --port $PORT", "routes": [ { "path": "/", "selector": "main", "name": "Home" } ] }`. The optional `prepare` names a script that takes the app past its first-run windows. Without the file, no browser job runs. See [Browser checks](https://github.com/worca-org/worca/blob/dev/docs/pr-review.md#browser-checks-ci).
- `tryout.json`: the limits for [trying the change](https://github.com/worca-org/worca/blob/dev/docs/pr-review.md#trying-the-change). Example: `{ "version": 1, "maxSteps": 80, "maxMinutes": 16, "maxCostUsd": 5 }`. Without it, these values hold. With `apps` it also describes more ways to start the app, such as one with a sign-in, or with `fresh` one without any data. With `before` it puts sample data into the app before every start, `files` names more files that `before` uses, `start` replaces the start command for trying the change, and `about` tells the model what is there.
- `fix.json`: the tests the conflict fix runs. Example: `{ "version": 1, "setup": "npm ci", "test": "npm test", "timeoutMs": 1800000 }`. Without it, the conflict fix does nothing.

`gate.json` and `voice.json` are written as starters. They hold the plugin's own defaults, so they change nothing. Edit them as
you like. Delete the starter `gate.json` to follow the plugin's own defaults again. The examples for `labels.json` and
`browser-checks.json` are not starters, because any valid file of those turns something on. See
[State labels](https://github.com/worca-org/worca/blob/dev/docs/pr-review.md#state-labels).

## Use

- Add the label `worca-review` to a pull request, or mark a draft that carries it ready for review. The label on a
  draft starts nothing. With `PR_REVIEW_START` set to `all`, an
  opened pull request starts a review too.
- Three short comments on a pull request do something too. The whole comment must be the command, with or without a slash in front:

  | Comment | What it does | Who | Cost |
  | --- | --- | --- | --- |
  | `worca review` | starts a full review, as setting the review label does | write access or more | one full review |
  | `worca conflict` | fixes the merge conflicts; needs `PR_REVIEW_FIX_CONFLICTS` | write access or more | one fix, at most 5 dollars |
  | `worca approve` | counts as your approval for the state label | a core maintainer, not the author | nothing |

  A core maintainer is a login in `maintainers` of `notify.json` that fits the approval rule of `labels.json`. `worca approve` submits no GitHub review.
  `worca review` needs your own app; without it, set the label. When it cannot start, one comment says why. See
  [Commands in a comment](https://github.com/worca-org/worca/blob/dev/docs/pr-review.md#commands-in-a-comment).
- New commits start a recheck as long as the pull request carries the label (or `PR_REVIEW_START` is `all`). A new base branch starts a full review.
  See [Rechecks](https://github.com/worca-org/worca/blob/dev/docs/pr-review.md#rechecks-after-new-commits).
- A person who answers a review thread gets an answer in the thread. `PR_REVIEW_REPLIES` set to `false` turns that off. A pull
  request that is already open gets answers only after its next push, or after a close and reopen.
- To fix merge conflicts, set `PR_REVIEW_FIX_CONFLICTS` to `true`, write a `fix.json` file and comment `worca conflict`. The new commit starts no
  other workflow until a person with write access clicks "Approve and run".
- To make the check required, add `PR review` to the branch protection. See
  [Making the check required](https://github.com/worca-org/worca/blob/dev/docs/pr-review.md#making-the-check-required).
- The state labels (`labels.json`) say whose move it is. The plugin never creates a label: create each one first. After an
  approval or when CI ends, the label is worked out again from the stored review, without a model. If your CI workflow is not named
  `CI`, put its name in `workflow_run: workflows:` of `pr-review-labels.yml`.

## Models

Each agent of the plugin names the model role Deep thinking, so all its steps run on the model of that role. The workflow editor
shows it on each step as "inherit (Deep thinking)".

- In Worca: pick a model on a step in the workflow editor (in a copy of the workflow), for a step in Models › Jobs, or for the role
  Deep thinking itself. Your pick wins.
- On GitHub Actions: the run uses Worca's default for the role. To use another model, put it in a copy of the plugin: set
  `"modelRole"` in `agents/<agent>.meta.json` to `everyday` or `quick`, or a `model` in a step's `config` in `workflows/*.json`.
  Then point `PR_REVIEW_PLUGIN_REPO` at the copy. The reviews take its branch `dev`.
- The role needs a Worca image that knows `modelRole`. An older one runs the steps on Everyday tasks.

## Costs

- An example, one run each: a full review of the same small pull request, a UI change with browser checks, cost 0.90 US
  dollars on Deep thinking (Opus 5.5), the default, and 0.33 on Everyday tasks (Sonnet 5.5). On Deep thinking the run took
  about 7.5 minutes: 2.5 for the review step and 3 for the browser checks. A recheck costs less than a full review, because a specialist
  joins only when the changed files call for it. With `recheck.mode` set to `full`, every reviewer that a full review needs
  joins again.
- Wording the review at the end, so that it reads like a note from a colleague, came to 0.02 to 0.08 US dollars. See
  [docs/pr-review.md](../../docs/pr-review.md#who-words-it).
- The first look at a change in the browser came to 0.13 US dollars for a change nothing in the app reaches, 0.26 to 0.46 for a
  change behind the screens and 1.70 to 2.20, in 4 to 6 minutes, for a large change to a screen in our trials. It counts inside
  `PR_REVIEW_COST_LIMIT_USD`.
- A diff over 512,000 bytes goes on in further files, which the core reviewer reads in full: up to
  about 330,000 tokens more. A very large pull request can go over a low cost limit; the review then stops and posts
  nothing. Above 5,000 changed lines (`skip.maxChangedLines`) a pull request is skipped.
- `PR_REVIEW_COST_LIMIT_USD` limits one review. `PR_REVIEW_MONTHLY_BUDGET_USD` limits all reviews of a month. A budget
  turned on in the middle of a month counts the earlier reviews of that month at the cost limit.
- When the budget is reached, raise it and add the label again. The review does not restart on its own.
- Details: [Cost](https://github.com/worca-org/worca/blob/dev/docs/pr-review.md#cost).

## Turn off, update, uninstall

- Turn off: remove the variable `PR_REVIEW_IMAGE`. Every job skips, apart from the small reply signal, which
  only passes an event on. For one pull request, remove the label; with `PR_REVIEW_START` set to `all` that does not stop its rechecks.
- Update: the reviews take the newest plugin by themselves. Your workflow files stay as they are until you take new ones: update the plugin in Worca, then run `worca plugin files pr-review` to see whether the workflow files changed. A file you changed is shown as `different` and
  kept unless you pass `--replace`.
- Turn off the conflict fix: switching `PR_REVIEW_FIX_CONFLICTS` off stops new fixes; to stop one that is running, cancel its run in the Actions tab.
- Uninstall: `worca plugin remove pr-review` (`worca plugin purge pr-review` also deletes its data). It does not remove the files
  you committed to a repository. Delete these there:
  - the six files `.github/workflows/pr-review.yml`, `pr-review-labels.yml`, `pr-review-reply-signal.yml`, `pr-review-reply.yml`, `pr-review-fix.yml` and `pr-review-command.yml`;
  - the folder `.worca/pr-review/`: the starters `gate.json` and `voice.json`, and any rule file you wrote.
  The repository variables, secrets and labels stay until you delete them in the repository settings.

## How a review runs

Each job holds only what it needs. The "Is a review needed?" job reads the event and the pull request and decides whether a review starts, and
whether it is a full review or a recheck. The Budget job, only when a monthly budget is set, adds up this month's costs. The
Browser checks job, only with an `browser-checks.json` file, builds the pull request's code with no secret and checks it in a browser. The
Review job has the model key and the code, tries the built app in sealed containers, and writes the result. The Post job has the write token, no model key and no code: it posts the
review and the check, answers the earlier points, and sets the state labels. The reply files answer a person's reply in a
thread. The fix file pushes the conflict fix, in its own Push job. See
[Jobs](https://github.com/worca-org/worca/blob/dev/docs/pr-review.md#jobs).

## When something goes wrong

Each line is a message or a check title you can see, what causes it and what to do.

- The check `PR review` is neutral: the review did not run or did not finish, or it is posted and a person has to look first (a
  browser check failed, there is a conflict, or not everything was checked). Open the check, its summary says why. See
  [How the run ends](https://github.com/worca-org/worca/blob/dev/docs/pr-review.md#how-the-run-ends).
- "Review not available": the review run left no result or did not finish. Open the run's log, then add the label again.
- "Not reviewed: pull requests from forks are not reviewed": the pull request comes from a fork, and `PR_REVIEW_FORKS` is `false` or not a value it knows.
- "Not reviewed: the review did not start": on a pull request from a fork, the check says who has to ask, or that there are newer commits. Look at the newest commit and ask again.
- "Review stopped: the cost limit or an error paused it": the run was paused before it finished. Raise `PR_REVIEW_COST_LIMIT_USD` or read the log, then add the label again.
- "Not posted: the Worca image and the plugin do not match": set `PR_REVIEW_IMAGE` to a newer image.
- "The review result did not validate": the review left a result that could not be used, so nothing was posted. Add the label again.
- "No review needed: only documentation changed", "No review needed: only files the project leaves out changed", "No review needed: nothing changed against the base branch" or "No review: the change is too large": the skip rules in `gate.json` decided it. Nothing to do, or change `skip` there.
- "No review: the run wrote none": read the run's log, then add the label again.
- "Review not posted: the pull request could not be read": GitHub could not be read at that moment. Re-run only the failed job.
- "Review not posted": the review could not be posted. The summary gives the reason.
- "Superseded: the pull request has moved on": a newer commit came, so this review was not posted. The newer commit has its own review.
- "Closed: the pull request is closed or merged": nothing was posted. Nothing to do.
- "Changes requested", "Reviewed" and "Reviewed earlier" are the normal results: the review is on the pull request.
- "Reviewed: a browser check failed", "Reviewed: not fully checked", "Reviewed: 4 small problems to fix", "Reviewed: a change is needed before merge", "Not reviewed yet: a change is needed first" and "No area of this change was reviewed": the review is on the pull request too, and says what to look at.
- "Monthly review budget reached": this month's reviews reached `PR_REVIEW_MONTHLY_BUDGET_USD`. Raise it and add the label again.
- "GitHub API rate limit reached": no review was started. The summary says when it opens. Add the label again then.
- "Workflow file not counted by the budget": the review runs from a workflow file the budget does not count. Use the plugin's own workflow files.
- "Monthly review budget could not be checked": this month's runs could not be read. Add the label again later.
- "PR_REVIEW_MONTHLY_BUDGET_USD is not a valid amount": set a number such as `100`, or remove the variable.
- "Review paused": the limit of rechecks was reached. Take the label off and set it again for a new review.
- "Left to a maintainer": a maintainer has already reviewed. Setting the label again asks for a review.
- The check `PR review state` is the state label check. It never blocks a merge. Its titles are "Ready", "Reviewed, not ready to
  merge yet", "Reviewed, conflict to fix" and "Changes requested". It says which label the repository does not have: "The label ... does not exist in this repository, so it
  was not set." Create the label with `gh label create`.
- "the repository variable PR_REVIEW_APP_ID is set, but the secret PR_REVIEW_APP_PRIVATE_KEY is not": set the key, or
  remove the ID.
- "the secret PR_REVIEW_APP_PRIVATE_KEY is set, but the repository variable PR_REVIEW_APP_ID is not": set the ID, or remove
  the key.
- "the reviewer app token could not be made": check the app's ID, its private key and that the app is installed on this
  repository. The log of the job "Post review", step "Make the reviewer app token", names the cause. The neutral check is
  titled "Review not posted: the reviewer app could not sign in". Fix the setting, then re-run only the failed last job
  ("Post review") within 7 days. It posts the finished review, and the review is not paid for again. The earlier neutral
  check from `github-actions` stays beside the app's check, and the app's check counts.
- "The permissions requested are not granted to this installation": a permission was added to the app later. Save it, then
  accept it under Settings, Applications, Installed GitHub Apps, "Review request". If there is no request, the change was not
  saved; if it is saved but not accepted, it has no effect.
- A missing key file, or "operation not permitted" on a Mac, when you set the key from a file: set the secret in the browser instead.
- "PR_REVIEW_COST_LIMIT_USD must be a number": set a number such as `5`, or remove the variable.
- "PR_REVIEW_IMAGE must be pinned by digest": use the image name, then its digest, as in Settings.
- Nothing happens when the label is added: the workflow files are not on the default branch, `PR_REVIEW_IMAGE` is not set,
  the label does not exist, or the repository or organization blocks `pull_request_target` for the workflow files (see
  Permissions). Run the setup check.
- The setup check prints "GitHub could not be read: ...": the repository name is wrong or you cannot see it. Check it with
  `gh repo view OWNER/NAME`. The reason is "GitHub answered HTTP" and a number, or the first line of what `gh` said, or "the call failed".
- The setup check prints "gh is not installed or not on PATH.": install the GitHub CLI and sign in with `gh auth login`.
- The setup check prints "setup-check: --repo OWNER/NAME is required": pass the repository as owner and name.
- The setup check prints "setup-check: unknown argument" and the argument, or "is given twice": only `--repo OWNER/NAME` and
  `--json` exist, each once.
- The setup check ends with "Something required is missing or wrong.": fix each line that starts with `missing` or `error`.
- The setup check ends with "Some required settings could not be read.": see the next lines, then run it as an admin.
- A line says "listing it needs admin rights on the repository": listing secrets needs admin rights. Run the check as an admin.
- The label line says "the setting that names it could not be read": the value of `PR_REVIEW_LABEL` or `PR_REVIEW_START` could
  not be read. Run it as an admin.
- The label line says "the repository variables could not be read, so the label name is not known": run it as an admin.
- A file line says "no review starts without it" (`pr-review.yml`): commit it to the default branch. The other file lines say
  "without it there are no state labels" (`pr-review-labels.yml`), "without it there are no answers to replies"
  (`pr-review-reply-signal.yml` and `pr-review-reply.yml`), "without it there is no conflict fix" (`pr-review-fix.yml`)
  and "without it the comments worca review and worca approve do nothing" (`pr-review-command.yml`).
- A line says "PR_REVIEW_APP_ID is set, but PR_REVIEW_APP_PRIVATE_KEY is not. Set both, or neither to post as github-actions."
  or "PR_REVIEW_APP_PRIVATE_KEY is set, but PR_REVIEW_APP_ID is not. Set both, or neither to post as github-actions.": set the
  missing one, or remove the other.
- A line says "The environment named by PR_REVIEW_ENVIRONMENT does not exist. GitHub would create it on the first run, without a
  branch rule.": create it as the README part Keep the keys in an environment says, or fix the name in the variable.
- A line says "The environment named by PR_REVIEW_ENVIRONMENT has no branch rule, so a workflow on any branch can use it.": add
  a rule that names the default branch.
- A line says "The environment's branch rule does not name the default branch, so the jobs that hold the keys are refused.": add
  the default branch's exact name to the rule.
- A line says "The environment's branch rule allows more than the default branch. Each branch it allows can use the keys.":
  remove the other branches from the rule.
- A line says "The environment allows protected branches only. Every protected branch can use the keys.": choose
  "Selected branches and tags" and name the default branch.
- A line says "NAME is not in the environment, so a workflow on any branch can read it.": add that secret to the environment.
- A line says "NAME is still in the repository's own secrets too, where a workflow on any branch can read it. Delete it there.":
  delete the repository's copy.
- A line says "NAME is not an environment variable, so the jobs that hold the keys take the repository's value, which anyone with
  write access can change.": add the variable to the environment, with the same value.
- A line says "the environment could not be read": run the check as an admin, and check the environment's name.
- The setup check ends with "A review can start.": everything required is set.
