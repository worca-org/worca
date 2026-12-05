# Run sequences

A run sequence is a list of 2 to 20 ordinary runs for one Git project that Worca starts one after another. Run 1
starts at once; each later run waits for the one before it and starts on that run's feature branch. Nothing in a
sequence knows which workflow wrote its plans: each member is a run request, with a brief or a plan, as `POST /api/run`
takes one.

## Starting one

Over the API:

```
POST /api/run-sequences
{ "title": "Team accounts", "projectKey": "<key>", "workflowId": "wf_auto",
  "members": [ { "title": "Roles", "prompt": "Add roles" },
               { "title": "Invites", "plan": { "artifact": { "run": "<pipelineId>", "path": "p1t1-plan.md" } }, "dependsOn": [1] } ],
  "sourceBranch": "main", "pr": { "open": "draft", "mode": "one" },
  "guardrailsId": "normal", "engine": "claude", "execEnv": "local", "tags": [], "labels": [], "nightMode": false,
  "mock": false, "overlay": { } }
```

- `title` (1 to 120 characters), `projectKey`, `workflowId` and `members` are required. Every other field is optional;
  an unknown field answers 400 `unknown field "<name>"`.
- Each member has a `title` (1 to 120 characters) and exactly one of `prompt` (a brief of at most 32,000 characters)
  or `plan` (the same shapes `POST /api/run` takes for `plan`, see [Runs](runs.md)). A member may name its own
  `workflowId`; a member with a plan needs a workflow that takes one.
- `dependsOn` lists earlier members (1-based) a member builds on. The runs still go strictly in list order; a member
  that names a later one is refused ("Run 2 builds on run 3, which does not come before it. List the runs in build
  order.").
- `sourceBranch` is where run 1 starts; without it, the branch checked out in the project. A project with a detached
  HEAD and no `sourceBranch` is refused. As for `POST /api/run`, it may be a branch that is only on the project's
  remote (run 1 makes the local branch); one that is nowhere answers 400 "The branch … does not exist in …".
- The run settings (`guardrailsId`, `engine`, `execEnv`, `tags`, `labels`, `nightMode`, `mock`) go to every member;
  `overlay` only to the members that run the sequence's own `workflowId`.
- The answer is 201 `{ "id": "seq_<12 hex>" }`, 400 `{ "error" }` with the first refusal, or 503 while Worca is
  stopping (the same answer as `POST /api/run`). A refusal stores nothing.

A workspace, a Folder project, a run with no project and an unknown project key are refused with "A run sequence needs
one Git project."

## From a chat

A chat can propose a sequence as a card (type `run-sequence`): the title, the project, the workflow, the runs in order
and the settings it names. Its Start posts the card's own door of the same route:

```
POST /api/run-sequences
{ "askThreadId": "<chat id>", "askCardId": "<card id>", "sourceBranch": "<branch picked on the card>" }
```

- That is the whole body: everything else is read from the stored card. Any other field answers 400
  `unknown field "<name>"`. Both ids are needed ("askThreadId and askCardId must be provided together"); an id that is
  not a chat or card id answers 400 `invalid askThreadId or askCardId`, and one that names nothing answers 400
  `unknown askThreadId` or `unknown askCardId`.
- A card of another kind answers 400 "This card does not propose a run sequence."; a card that was already started,
  declined or replaced answers 409 `card is <state>`. While one press is being started, another press of the same card
  answers 409 "This card is being started.", so two presses start one sequence.
- **The branch rule.** `sourceBranch` is taken only when the card names no branch; a card that names one and a body
  that names another (or the same one) answers 400 "This card already names its branch." When neither names one, the
  project's **Chat runs: source branch** setting ([Runs](runs.md#chat-runs-source-branch)) decides, as for a run
  card's Start:
  - **Auto (HEAD)** (the default) and **Chat decides**: the sequence starts from the branch checked out in the
    project.
  - **Chat asks me**: the door answers 400 with `code: "source-branch-required"` and the project's key in `members`,
    and nothing is queued.
  - **Fixed branch**: the sequence starts from the project's fixed branch (a local branch, or one that is only on the
    remote). When that branch no longer exists, the door answers 400 with `code: "source-branch-fixed-missing"` and a
    message that names the branch and points at the setting; with no branch picked for the option it answers the
    same code. Nothing is queued.

  A branch named on the card or picked for it may also be one that is only on the project's remote, as for a run
  card's Start: run 1 makes the local branch.
- The answer is 201 `{ "id" }`, and the card turns `started` and names the sequence (`sequenceId`). Run 1 starts by
  Worca's next scheduler pass, usually at once.

**Each run is linked to the chat.** When a run of the sequence starts, it is linked to the chat the card is in, and
followed there: the chat shows its progress, its questions and its usual end notice (for a failure, "Run failed: …").
The link names no card, so a run that fails never turns the sequence's card failed; the sequence's own state says that.
A run that is resumed keeps its link. A chat deleted before a run starts gets no link, and the run starts all the same.

## Reading one

`GET /api/run-sequences/<id>` reads one: its state, how many runs are done of how many, each member (position, title,
state, its run's id, what it builds on, how many earlier attempts), the branch it started from, its pull request
setting and, while it is stopped, which run stopped it and how many wait after it. An unknown id answers 404
`No run sequence <id>.`

## How the runs go

Every member is a scheduled run ([Scheduled runs](scheduled-runs.md)), written in one go when the sequence is created:
run 1 is due now, run k waits **after** run k−1 and starts from its branch. The tickets carry the `hold` policy:

- While the run before works, asks a question, is paused or was interrupted and can still be resumed, the next run
  waits.
- When the run before is done, the next run starts on its feature branch.
- When the run before ends badly (an error, stopped by you, canceled, missed or archived), the runs after it are not
  marked missed: they keep waiting, and the sequence reads **stopped**. No notice is sent for each of them.

A member's ticket is changed only from its sequence. Run now, Cancel and Change… on the Schedules page, `worca schedule
run-now|cancel|move` and the chat's schedule changes all refuse it with "Part of a run sequence. Use Retry, Skip or
Cancel the rest there." Stop or Delete on the sequence's row in Runs leaves its waiting members alone and names each
as skipped.

## When a run fails

A sequence stops when one of its runs fails, is stopped by you, or could not start. Worca finds that stop on its next
scheduler pass (and right after each answer below) and tells it **once**, in one message:

- **A notice** in the Activity feed, kind `sequence_stopped`, for example "“Invites” failed. 2 runs after it are
  waiting." (or "was stopped", "could not start"; "It was the last run." when none wait).
- **A card in the chat** the sequence was started from (type `sequence-stop`), when that chat still exists and is not
  archived. It names the run, how many wait after it and, when Skip would leave out more, "Skip also leaves out: …".
  The chat's list marks it unread.
- **On a chat channel** bound to that chat, the card is posted as text that says to choose in Worca, with an
  **Open in worca** link. A channel that also receives notifications gets the card's post only, not the notice too:
  one stop is told once in each place. A channel not bound to the chat gets the notice as usual, labelled "Run
  sequence".

The same stop is never told twice. A new stop (another run, or the same run after a Retry) is told again. If Worca
stops between writing the stop down and posting the message, that stop is not posted; the sequence still reads
stopped in Runs, and the answers below still work. Away mode never answers a stopped sequence: it waits for you.

The three answers, on the card or over the API:

```
POST /api/run-sequences/<id>/retry
POST /api/run-sequences/<id>/skip
POST /api/run-sequences/<id>/cancel
{ "askThreadId": "<chat id>", "askCardId": "<card id>" }   (only from a card; otherwise send {})
```

- **Retry** starts the stopped run again as a new run, from the branch of the run before it (or from the sequence's
  source branch when it is the first). The failed run and its branch stay. A paused or interrupted run is resumed
  instead.
- **Skip** leaves out the stopped run and every later run that builds on it (`dependsOn`). The next run left starts
  after the last run that finished, from its branch; the runs after it keep waiting in order.
- **Cancel the rest** cancels every run still waiting and stops nothing: a run that is working finishes.

Each answer turns every open stop card of the sequence into its result ("Retried", "Skipped" or "Canceled the rest",
then the run's title), clears the notice, and answers 200 `{ "ok": true, "view" }` with the sequence as `GET` reads it.
Refusals:

- 404 `No run sequence <id>.` for an unknown id; 400 `unknown field "<name>"`, "askThreadId and askCardId must be
  provided together" or `invalid askThreadId or askCardId` for a bad body.
- 409 "This run sequence was canceled.", "This run sequence is done." or "This run sequence is not stopped." A card
  pressed after the sequence moved on reads "No longer stopped".
- 409 "This run sequence is busy. Try again in a moment." while another answer for the same sequence is running.

## The pull request

The sequence decides its pull requests, from its `pr` (`open`: `none`, `draft` or `ready`; `mode`: `one` or
`stacked`). A member's own PR setting is never read, so no member opens a PR of its own.

- **One pull request at the end** (`mode: "one"`, the default). Each run's page says "This run opens no PR of its own:
  the run sequence opens one pull request when every run is done." When every run is done or skipped, Worca opens one
  pull request from the branch of the last run that finished (and kept its branch) into the sequence's source branch,
  pushed as the person who started the sequence. Its body has a section per run: the run's last code review summary
  (at most 600 characters), or "Skipped." for a run that was skipped. The other runs show the same pull request, and
  Watch PR is turned on for it.
- **A pull request per run** (`mode: "stacked"`). Each run opens its own pull request as it finishes, based on the run
  before it until that one merges.
- **No pull request** (`open: "none"`). Nothing is opened, and no run logs why.

A run's page reads "From the run sequence" beside the PR setting, and its breadcrumb reads "Runs › {sequence title} ›
Run {k} of {n}".

When the one pull request is not opened, every finished run says why, and the Activity feed has a notice:

- A run whose work could not be committed blocks it: "One pull request for “{title}” was not opened: run {k} kept
  uncommitted work, so the last branch does not hold every run's work. Create each run's PR from its page."
- The person who started the sequence has no account that can push (when pull requests go out as a person), or the
  host refused it: "Pull request not opened for “{title}”: {reason}". Worca does not try again on its own.
- No run kept a branch with work on it: nothing is opened, and the runs read "the runs committed no work".

After **Cancel the rest**, one pull request at the end is never opened, also when the run that was working finishes
well later. With a pull request per run, that run still opens its own when it finishes well.

A lost pull request: if Worca restarts between the moment the last run ends and the moment the one pull request is
opened, that pull request is not opened later. Create it from the last run's page.

## In Runs

A sequence is one group row in [the Runs list](runs-list.md) (kind `sequence`), holding the runs that started and the
ones still waiting. **Add to group** never offers a sequence, and a run of a sequence cannot leave it or join a group of
your own.

## Its files

When a sequence is created, each member's plan and files are copied into `<worcaHome>/sequences/<id>/<position>/`, so a
later run of that member still has them after the scheduled run that first used them is gone. See
[Where Worca keeps its state](storage.md).

## Good to know

- Fired scheduled runs are deleted after 30 days; the sequence keeps each member's run id in its own rows, so a member
  stays linked to its run after its ticket is gone.
- A sequence keeps its rows when its project is removed from Worca; its waiting runs then start like any scheduled
  run whose project is gone, and their start fails.
