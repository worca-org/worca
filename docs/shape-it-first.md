# Shaper

Plan a task with Worca before it builds, in Chat, and cut a large one into slices.
Nothing here changes a run that does not ask for it: a run without `shape` in its
request behaves exactly as before.

## What it is

Worca shapes a thin or large task first. It asks at most 3 questions, writes a plan
for the perspectives you pick, waits for your approval, and only then does the run
build. The decisions are settled before the first line of code, so the run has
nothing left to guess. A feature is built as small runs by default ([Small runs](#small-runs-shapersmallruns)).

The plan is checked by rules, not by a model: the shape check reads the plan text
and tells you what is missing. The approved plan is what the build follows, and the
review later checks the code against the checklists the plan ended with.

## Three ways in

- **Shape a plan.** A card on the Chat home's Build tab (see
  [Chat home](chat-home.md)). Describe the task; Worca proposes a shaped run on a card.
- **The question.** In a browser Chat, a big task gets the "plan it first?" question below; the run card itself
  only shows the run and its settings, with **Start run**.
- **New run.** The New run page links to the same flow.

In a browser Chat, a big task is asked about before it is proposed: Chat writes one line and shows a
"plan it first?" question, **Use Shaper** or **Run as is**. The answer decides which card Chat proposes next, and
nothing starts until you press **Start run** on it. The chip, the Shape a plan card and "just run it" skip the question.
Channel chats (Discord and the like), the Workflows chat and chats that follow a Shaper feature are not asked.
A typed message, "use Shaper" or "run as is" included, leaves the question open; only a pick answers it.
After **Run as is**, a change to that run before it starts gives the updated run card with no new question.

## Questions

A shaping run starts with Clarify. It asks at most 3 questions, each with lettered
options and a recommended pick.

- **Answer** sends your answers; Worca drafts the plan.
- **Use defaults** gives every question its recommended option, or the
  first when none is marked, and drafts the plan at once.

## The plan card

When the plan is drafted the run stops and the plan appears as a card, in Chat and
on the run page.

**Perspectives.** The chips choose who the plan is written for: Product (always on),
Architect, QA, UX, Security, DevOps and infrastructure, and Release. Change them and
choose **Update plan** to have the plan rewritten for the new set. **Devil's advocate**
is a reviewer only: picked, it argues the strongest case that the plan's core approach is
wrong and names the simpler alternative. It adds no plan section and no checklist, and it is
not picked by default.

**The shape check.** Eight deterministic checks run on the plan text:

| Check | Passes when |
| --- | --- |
| Every section its perspectives need is present | each chosen perspective's section has a heading |
| Success criteria must be testable | no criterion is only "works" or "is fast" with nothing measurable |
| Every decision states one choice | the decisions table has one option per row, not "maybe" or "consider" |
| Every repo path exists or is marked (new) | each backticked `src/…`, `ui/…`, `test/…` or `docs/…` path is real, or carries `(new)` |
| Testing covers the new code | the plan names tests for the code it adds |
| No placeholders left | no `TODO`, `TBD`, lorem ipsum or `<…>` marker remains |
| Every perspective ends with a checklist | each perspective has 1–8 checklist items; this check cannot be waived |
| Decisions are grounded in the repo | the plan cites at least 3 real paths |

A failing check shows what is wrong. **Fix all** (in ⋯) sends the failures back to the Planner as
a revision request.

**Decide.** **Approve and build** approves it and starts the build; while a waivable
check fails, approving records the waiver. **Ask for changes** opens a box, and
**Send changes** sends your note back for a new version. In ⋯, **Save to plans/**
writes the plan into the project's `plans/` folder, **Open in New run** (Advanced)
carries the plan to the New run page, and **Stop** ends the run.

**Versions.** Every revision is kept as its own version of the plan; the card shows
the newest and the earlier ones stay readable.

**Role reviews.** Before you see the plan, one independent reviewer per picked perspective
reads it, each as its own role only, and Refine Plan fixes what they found. This is the
engine's role-review step (any workflow can declare one, see
[Per-role models](models.md#per-role-models)): Shaper's Plan Review node declares the
perspectives as its roles, runs the ones you picked, and judges each on its own checklist
items.

**Counts per role.** The card's folded line reads `Reviewed by 5 roles · 1 open`; unfolded, each
role has one row with its counts, for example `Security · 2 fixed · 1 disputed · 1 open`, and
**Show** lists its findings. Refine Plan answers every finding: **fixed**, or **disputed** with a
one-line reason that Show prints under it. A finding it does not answer stays **open**.
The totals per role over finished runs are in the [review quality API](statistics.md#review-quality).

**Decisions.** When two roles ask for opposite changes to the same section, Refine Plan leaves
it to you: the card shows one decision card per pair ("Security and UX disagree on Rollout")
with the options to pick from. **Approve and build** asks you to answer each one first, and your
pick is written into the plan's Clarifications. An approval without you (auto-approve) never
waits on it.

**A model per reviewer.** Product reviews on a different model (Opus 5.5) from the other
reviewers (Sonnet 5.5) by default, so at least one reviewer judges the plan independently.
On an engine that does not run it (Codex, for example), Product runs on the node's model
like the others; the run records the default it could not use, with no warning, since nobody
picked it. In the Chat run card, Advanced › Agents lists one row per reviewer
(`Plan Review · Architect` and so on), each with a model and an effort; a pick on a reviewer
you did not tick is kept but never runs. A model you pick for the Plan Review node itself
does not change Product's own pick.

**Code role reviews.** Review Implementation reviews the diff the same way, as three
independent roles: `correctness`, `security` and `fit` (Project fit). It is the same engine step
on the `diff` target, declared in Shaper's workflow config. Their merged findings go to Build's
fix, and Build answers each one (fixed or disputed). While Review runs, the run status card
lists one row per role (reviewing, then its worst finding, then "Fixing 2 findings from
Correctness and Security" while Build fixes them). A role that was clean is skipped in the
next fix cycle, so a fix cycle reviews only the roles still open. When the review loop runs
out of cycles, its decision card lists the same role rows, and their **Show** lists the
findings. Cost: the first review cycle runs 3 reviewer agents where it ran 1, so it costs
about 3 times as much; each fix cycle runs 1 to 3.

## Checklists in review

Each perspective's checklist ends the plan as `R-…` items. The code review marks
every item **met**, **unmet** or **n/a**, with evidence for the call.

On the run page Overview, the **Perspective checklists** group shows one section per
review cycle: the newest open, older ones folded. On a finished shaped run the Chat
card carries the tally ("Checklist: 3 met · 1 unmet · 1 n/a"), and the pull request
description gets a section with the same items.

## Plan concerns

The implementer of a Shaper run can say that the approved plan would work but its design is wrong. It then writes a
plan concern (`{ "title", "detail", "section" }`, one file per implementer step in the run's folder, called
`plan-concern.json` in the audit) instead of building the part it disagrees with, and builds the rest. Bugs and
missing details stay deviations, as before.

- The plan approval is asked again, for the same plan round, with the concern above the Approve button.
- **Ask for changes** (with your own text) accepts the concern: the plan goes back to the planner with your text and
  the concern. The planner runs again and the plan approval comes back as the next round.
- **Approve** overrides the concern: the implementer runs once more, builds the held-back part as the plan says, and
  the run goes on. It cannot raise a second concern in that step.
- Under `--yes` no one is asked: the concern is overridden, and the audit log reads
  "Plan concern overridden automatically (--yes)".
- In Away mode the concern is approved for you: the plan is built as written, and the answer is flagged *please check*.
- A concern stops a later slice's plan even when its checks pass.
- Only workflows with a plan approval stop offer a concern. Default's implementer is never offered one.

## Plan in slices

A large task is easier to review as a short chain of small changes than as one
large one. Plan in slices cuts the task into slices that each build, review and
ship on their own.

**When it is offered.** After Clarify, the Planner may offer an outline instead of a
plan, only for a task that changes 3 or more subsystems or whose request asks for
slices ("plan this in slices"). A task the Ask model judged large leans toward it.
Say "don't split it", or have the proposal carry `slices: 'off'`, and it is never
offered. Single-project runs only; see [Limits](#limits).

**The outline card.** The Planner's outline stops the run on a card that lists the
slices: each one's goal, scope, acceptance checks and size. A deterministic outline
check runs on it:

| Check | Passes when |
| --- | --- |
| Two to five slices (six to eight need a reason) | the count fits; six to eight come with a reason of at least one sentence; never more than eight |
| Every slice has 1–6 testable acceptance checks | no slice is without checks, over six, or vague |
| Slices are behaviours, not layers | no slice is only "the backend" or "the UI" |
| No two small slices side by side | neighbouring small slices are merged |
| Each slice depends only on earlier slices | every dependency is an earlier slice in the outline |

None of the checks blocks approval. On the card:

- **Approve N runs** approves the outline and plans the first run.
- **Merge with next** and **Remove**, in each run's ⋯, edit the outline on the card.
  They are applied when you approve; an edit that leaves one run reads **Plan it as
  one** and plans the whole task. **Undo edits** puts the outline back.
- **Don't split (plan it as one)**, in ⋯, plans the whole task as one run, as if
  slicing had not been offered.
- **Send changes** asks the Planner to rewrite the outline, and **Fix all** (in ⋯)
  does so for the failing checks. The outline is revised at most 3 times.
- **Stop**, in ⋯, ends the run.

**The Split step, with small runs on.** A run started with the `shaperSmallRuns` flag asks three times before it
builds: Start (Effort), Requirements, and the Split; the Prototype may also ask, before the Split.
Before the Split is shown, the roles challenge the cut once per run:
the run's roles and, at Balanced and Thorough, the **Challenger** (the Devil's advocate perspective). Each round is
one spawn of the plan review step's agent. The objections go back to the Planner's own session, which refines the
outline once per round that raised any. Effort sets the rounds and the run size:

| Effort | Challenge rounds | Challenger | Requirements per run |
| --- | --- | --- | --- |
| Lean | 1 | no | 1 to 3 |
| Balanced | 1 | yes | 1 to 3 |
| Thorough | up to 3, stopping on a round with no objection | yes | 1 to 2 |

A workflow with no plan review step is not challenged, and the card says `Not challenged: no review step in this
workflow`. The card shows each run as one fold row: its title and requirement ids, then **Owns**, **Starts from** and
**Checked by** when unfolded. With the flag on, Starts from names the runs a run builds on (`waits for runs 4, 6`,
`waits for no run`). The checks fold and one challenge fold follow (`Challenged by 3 roles and the Challenger ·
1 change`), then the Effort chosen at the start. There is no "Ask me before each run" switch: runs follow one after
another. Objections still open after the last round are one question, **Keep the split** or **Ask for changes**, and
approving over them is recorded as `Runs approved · 2 objections kept`.

Three rules cannot be waived: every requirement owned by one run only (ownership), owned or confirmed by a person
(coverage), and every confirmation naming an allowed role (confirmRole). When one fails, the card reads `Your turn: fix
the split`, the failing rows (one per rule and requirement) lead the open checks fold, and there is no Approve, on the
card or in the bar. A confirmRole row offers **Ask the role to confirm**, a menu of the roles that confirm at Ship.
Coverage and ownership clear only through **Ask for changes**. The server refuses such an approve too, from the card,
Away mode or the API: `422` with `errors[0].code` `split-not-approvable` and a message naming the rules and ids. A
refused split stays revisable for 5 rounds; after that the card says `Too many rounds: plan it as one or stop`. Away mode
waits while objections are open. Once the Split is approved, run 1 continues with no plan approval unless its plan
check fails, the chat added notes, or a reviewer raised a requirement concern.

**One run, branch and PR per slice.** Approving the outline creates the feature and
one scheduled run for each later slice. Each slice runs the same shaped workflow on
its own: plan, your approval, build, review. Slice k starts from slice k-1's branch
once that slice is done, so the branches stack and each pull request holds only its
own slice. The PR dialog proposes the previous slice's branch as the base until that
slice's PR is merged. Turn on "Automatically delete head branches" in the GitHub
repository so that GitHub retargets the next PR when one merges.

**Pull requests when a run finishes.** The `pr.slices` setting (Settings › Project › Pull requests, or
the team policy's default) says what a sliced feature does when its runs finish; it works together with
`pr.open` ("Don't create a PR", "Create a draft PR", "Create a PR ready for review"). The values are saved on the feature
when you approve the outline, and every slice reads them from there:

- **A PR per slice, stacked** (`each`): each slice that finishes with work committed opens its own PR on the
  previous slice's branch, as a draft or ready for review.
- **One PR for the whole feature** (`one`): a slice opens nothing. When the last run is done, Worca opens one PR from
  the last slice's branch into the feature's base, with the feature's changelog entry, like **Ship as one PR**. A
  follow-up run (it starts from the base, so the last branch does not hold every run's work) stops it: Worca tells you
  in the thread and you ship from the Ship card. With **Requirements** on, it waits until every agreed requirement is
  marked, tells you once, and opens the PR when the last one is marked. A small-runs feature does the same with the
  `shaperSmallRuns` flag on; with it off, it opens nothing this way and ships stacked from its Ship card.

A re-planned feature keeps the setting it had. A person's own Create PR and Ship as are unchanged. Each PR is opened as the
person who started the run, and a run that errored or stopped opens nothing (its log says why; a resume that ends done
decides again). The setting also applies to runs that are not sliced; see
[Pull requests when a run finishes](#pull-requests-when-a-run-finishes).

**Plan once.** Slices 2 and later skip Clarify: they use the answers you gave for
slice 1. Their planner still writes a plan for its own slice.

**Ask before each run** (on the outline card: **Ask me before each run**). Off by default: each run starts when the
one before it is done, as before. On: each later run waits, not started, and the feature card shows **Needs you**,
"Run 2 waits for you to start" and **Start now**. It starts when you press **Start now**, press **Resume**, or turn the
switch off. Either way a later slice's plan stops for you only when its shape check fails or the planner says the
slice can't be built as outlined (it then tells you why on the plan card); a plan whose checks pass continues by
itself. An audit line records what happened. Only a person can change the switch; a proposal from Ask cannot. Away
mode approves the outline with the switch as shown, and never presses **Start now**.

**The feature card.** The planning run's card in Chat becomes the card for the whole
feature, in the thread that started it. Its head reads `Shaping` until the outline is
approved, then `Feature · n/N`. Below the stats:

- a status line for the whole feature, such as `Needs you · Run 2 · Plan`,
  `Running · Run 2 · Build`, `Failed · Run 2 · Review` or `Ready to ship · 3/3`;
- the group bar, one part for planning and one per run, and the current run's bar;
- the step log: each answered step as a named decision (`Clarify · 2 answers`,
  `Split into 3 runs`, `Run 1 · Plan approved`), each with **Show**, which unfolds
  what was answered in place. Once its row is in the log, the step's answer receipt
  is not shown as well, so the card names each answered step once;
- the open step, whichever run asks it: run 2's plan approval is answered in this
  card too;
- a row per run (`Planning · Done`, then `n · title · state`, or its pull request's
  state once it has one); a row opens that run in Chat's panel.

A later run's **Answer** in the top bar's Activity opens that run, and the chat that follows it opens the feature's thread. A slice is planned,
starting, shaping, waiting for your answers, waiting for approval, running, paused,
done, stopped, error, failed, missed or canceled.

**Feature controls.** The feature card carries the feature's controls, the same on
every host. Beside the ⋯ button:

- while a run of the feature is running: **Pause** and **Stop**, which act on that
  run (Pause reads **Pausing…** until the pause lands);
- while a run waits for you (**Ask me before each run** on): **Needs you** ·
  "Run 2 waits for you to start" · **Start now**;
- once the feature halts (`Failed · Run 2 · Review`, `Paused · Run 2 · Build`):
  **Resume**, which resumes a paused run and restarts a stopped one as a new run, then
  re-chains the runs after it, and **Re-plan the rest**. The runs that wait read
  `Waiting · starts after run 2`;
- while re-planning, ready to ship, shipped or canceled: no buttons.

The ⋯ menu lists, in this order:

- **Re-plan the rest**, which cancels the runs that have not started and plans the
  remainder again from the last done run's branch. The re-plan's outline opens as
  the Split step card in the same feature card, and the log says
  `Re-planning runs 3–4`;
- **Cancel the rest**, which cancels the runs that have not started;
- **Ask before each run**, the switch above (checked when on);
- **Open the plan**, the approved plan, or the planning run's Artifacts.

Resume, Re-plan the rest and Cancel the rest act on an active feature. Re-plan the
rest also needs every run to be idle: stop a running one first. A refused action
shows the server's reason on the card.

**One card, two hosts.** The same card shows in the Chat thread
and on the feature's group page (`#feature/…`). Its runs are on the group page. The group page has Runs,
Overview, Decisions and Logs tabs; the feature's log, actions and Ship block sit
under Overview, and the open step's card sits in the page's status card. Saved
notes show on the feature's chat card. The step card itself is the same on the run
page, in Chat and on the group page. With small runs on, a marked feature's page has
Overview, Requirements, Decisions, Cost and Log tabs instead, directly under the title (see "The feature page" below).
With small runs on, a run's stop (Plan approval,
a failed plan check, Split, Verifier gaps) draws the same card, with the same
actions, on the feature's card in Chat, on the group page, on the run page and in
the Chat run side panel. With small runs on, the stop's card lists its findings
under its question (the open issues, the failing checks, the Verifier's gaps or the
concern's detail) on every surface. Answering it on one surface repaints the others (to the
held line, or clears the question). A second answer is refused: the card reads
"Not sent: this stop is already answered". A feature that was re-planned keeps its old
link: it shows the newer feature with "Re-planned: the runs below replace the
earlier outline". The Runs list shows a feature as one row ("Slice 2 of 3 · Build",
or "Needs you"), and a slice's run page says which feature it belongs to and, once
done, which slice comes next.

**Checklist score.** A shaped run's result reads `Checklist 12/14`: met out of the
items that apply (n/a left out, not reported counts against). Pressing it unfolds
the run's Perspective checklists in place.

**Ship card.** Slices no longer open draft pull requests: a finished slice opens no
PR of its own. When the last run is done, a **Ship card** appears once in the chat
that started the feature, and the same card shows on the group page. It reads `Ready to ship · 3 runs · 12 files · +840 −120` with the reason for its
suggestion, and has one **Create PR** button. The button opens the **Create PR**
dialog, the same one a single run uses; the group page's status line has the same
Create PR. The dialog's **Pull requests** zone offers **One** (one PR from the last
run's branch into the feature's base) or **N stacked** (one PR per run, each on the
run before it; merge them in order), with the suggested choice selected (one PR for
a feature under about 1,500 added lines) and its reason under the choice. Once a run
already has its own PR, One is disabled and N counts only the runs still without
one. Features started before this change keep their slice drafts: stacked marks them
ready for review, One closes them with a link to the one PR. Shipped as One, the one
PR counts as every run's PR, so the group page reads `In review · 1 PR`. In the chat, **Not now**
puts the card away; the feature still ships from its page. Until every run is done,
the group page says when the card will come. Either way, one entry for the feature
goes into the project's `CHANGELOG.md` under `## Unreleased`, committed on the last
slice's branch, so it ships with the feature. With the flag on, a small-runs feature ships the whole feature as one
PR, or stacked; with it off, only stacked: see [Small runs](#small-runs-shapersmallruns).

If every PR of a shipped feature is closed without merging, the ship is withdrawn: the
feature reads as not shipped again, and its Ship card and **Create PR** come back, so you
can ship it again.

A Run-after chain ships the same way, without Shaper: once every run in it is done,
its group page reads `Ready to ship · 2 of 2 done` with **Create PR** on the status
line, and the dialog offers One (the last run's branch into the chain's root, with a
title and description) or N stacked (the default). One needs each run to start from the
previous run's branch, in one project; otherwise only N stacked is offered. A run with no
branch of its own (a workspace or Folder run) ships from its own page. A finished chain
stays in the Runs list while one of its PRs is open; with a run still without a PR, for
14 days after its last run, when every run can have one. Archiving a run retires it.

**Release.** A single run's and a feature's **Create PR** dialog carry an optional
release row, under After it opens. **+ Add a release** suggests the next version: the last tag plus a
minor (`v1.11.0` → `v1.12.0`), else the version in `package.json`, else you type
one. Worca records the choice and, once the ship pull request merges (the one PR, or
the last slice's PR when stacked), creates a **draft** GitHub release for that tag
with generated notes. It never publishes the release. The check runs at start-up and
hourly, so the draft can take up to an hour to appear; a failure shows on the card
and is not retried.

**Where plans show.** The Chat home no longer lists shaped plans. A shaped run's card shows in its Chat thread and on the
feature's group page; the runs themselves are in the Runs list.

### Slices and code reviews carry the requirements

When a sliced run agreed its requirements first (the
`R-po-1`, `R-ux-1`, … criteria), the outline cuts the runs by them:

- **Satisfies.** Each run on the Split card lists the ids it delivers under its goal
  (`Satisfies: R-po-1, R-ux-1`). The same line opens the run's task and its PR body,
  under `Part of …`, and the one PR's body lists it under each run.
- **Left out.** An id the Planner moved out of this feature shows on a `Left out:` line
  with its reason. An id no run took fails the outline check's last row,
  **Every agreed requirement is in one run or left out with a reason**. Approving anyway
  is allowed: the id is then recorded as left out, "Not placed in a slice when the
  outline was approved".
- **The code review checks them.** The code review gains a **Requirements** role that
  checks only that run's ids against the diff. An id the diff does not deliver is a
  major finding (`R-ops-1 · not covered by the diff`), so the run goes back to the
  implementer before you are asked to ship it. Once a run is reviewed, its row on the
  feature card unfolds **Requirements 2/3 · 1 to fix**.

### Requirement concerns

Agreed requirements stay agreed. A plan reviewer that thinks one of them is itself wrong or cannot be met names it in
its finding (`"requirement": "R-po-1"`). That finding does not send the plan back to the planner: no extra refine round
runs for it. It rides the plan approval card as one note, **A reviewer says an agreed requirement is wrong or cannot be
met:**, with one line per id and the role that raised it.

- **Approve** keeps the requirement as agreed and builds the plan. The audit log reads
  "Requirement concern overridden: R-po-1 kept as agreed."
- **Ask for changes** sends your answer, with the concern, to the planner.
- The concern stops a later slice's plan even when its checks pass. Away mode approves it, keeps the requirement
  and flags the answer *please check*, as long as the plan's check passed. Under `--yes` the plan approval waits for a person.
- Only a review of the plan raises a concern. A code review's or a requirements review's finding that names an id
  blocks as before. Any workflow with a role review, a requirements input and a plan approval stop gets the same card.

### Mark the requirements before the PR

The Ship card lists every agreed requirement under **Requirements 3/4 · 1 to fix**, each with a **Met**, **Not met**
and **Dropped** picker. Not met asks where it moved, Dropped asks why; a row counts as marked once its text is saved
(Enter, or leaving the field). Nothing is marked for you: a row whose code review covered it says "covered by the
diff". The chat card and the feature page save the same marks.

While a row is unmarked, **Create PR** is not the main button and is disabled, and the card reads "Mark every
requirement before you create the PR · 1 left". Worca checks the marks again when the PR is created, so a stale card
is refused too. Once shipped, the card shows each requirement with its mark in words. A re-plan starts a new feature,
and its marks start empty. With small runs, only the requirements a person confirms are marked: see
[Small runs](#small-runs-shapersmallruns).

### Changes after ship

On a shipped feature with agreed requirements, **Ask for changes** updates the requirements first. The Changes card
says so: "Requirements first: the 4 agreed requirements are updated before the plan." After Start, the run's first
card is the requirements hold, with the agreed requirements and how each was marked; the plan approval comes after it.
This holds for a round on the same PR and for a follow-up run after the PR merged.

## Away mode on a Shaper run

When you're away, you're away: Away mode answers every question a Shaper run asks, the way you could, and flags each
answer that decides what to build *please check*. While Away is active on a Shaper run:

| Stop | What happens |
|---|---|
| Clarify | Away answers, as on any run |
| Requirements hold (first run, or a requirements-first Changes run) whose check passed | Away agrees to the requirements as written; each decision takes its recommended option. Flagged *please check* |
| Requirements hold whose check failed | Away asks for changes once, with the check's findings. If the check still fails, it waits for you: a failing Requirements check cannot be approved |
| Attached requirements to agree to | Away agrees to them as written, flagged *please check* |
| Agents' questions, review gates, failed steps | Away answers, as on any run |
| Slice outline whose check passed | Away approves it, with **Ask me before each run** as shown. If it leaves an agreed requirement out of every slice, Away flags it *please check* and names the requirement |
| Slice outline whose check failed | Away asks for changes once, with the check's findings. If the check still fails, it approves the outline, flagged |
| Plan approval whose checks passed, slice 1 included | Away approves it |
| Plan whose shape check or coverage failed, or could not be read | Away asks for changes once, with the checks' findings. If they still fail, it approves the plan, flagged |
| Later slice's plan | Continues by itself when its check passed; otherwise as above |
| The planner's outline change, or notes from the chat | Away approves the plan as written, flagged. The planner already had the notes |
| Requirement concern or plan concern | Away approves it, keeps the requirement or plan as written, and flags it *please check* |
| Verifier gap (Small runs) | Only for a question that opens while Away is active, and at once (no delay). Each plain gap gets **Add a fix run**; a gap the Verifier calls a judgement call, one whose fix adds a screen or scope, or one whose fix changes the requirement waits for you. Its fix runs are added once you answer the held gaps, together with yours. Away never ships with a gap or changes a requirement. One answer counts against the limits per question |
| A card showing an error | Away tries again, flagged |
| Later run held by **Ask me before each run** | Stays held; the card shows Needs you and Start now until you press it. You set that hold yourself |

Reviewer conflicts left open do not stop Away: it approves with no picks, as you may, and flags the answer.

Away's usual rules apply to every answer: which runs, away hours, delay and limits. Each Shaper stop is a rule, so it
costs nothing. Every answer is on record in the run's **Q&A** tab: the stop it answered, what Away did, why, and a row
per decision it took; the feature's log says `by Away mode`. A question that waits shows no countdown and does not count
against the limits. *Always wait for me on…* keeps Clarify for you; the other Shaper stops have no tick there, so to keep
them, set *Never on this run* or pause Away mode.

Only a Shaper run works this way. On any other run, Away answers a plan approval only when its checks passed, as before.

**Which runs.** Marking a run reaches its later slices, as long as you mark it before the outline is approved: a slice
already planned to start keeps what it was given, and waits for you. *Never on this run* stays on that one run, because
a later slice is a new run. If you want the whole feature to wait, set it on each run, or pause Away mode. Settings, away
hours and the "I'm away" switch are read fresh by every run.

**Set a spend cap.** With Away active, a feature can be built from start to finish with no plan seen by anyone. A spend
cap in **Settings › Runs › Away mode** is the way to bound what that costs. Approving a concern also runs the implementer
once more, which the limits cover but the answer's own cost does not show.

`--yes` is different and unchanged: it never approves a plan, so a plan approval pauses or waits for a person.

## Iterate in the chat (s5)

Iterating is one action: say it in the chat. Every finished run card, finished feature card, Ship card (ready or
shipped) and opened pull-request card carries an **Ask for changes** field. Sending it posts one proposal card,
**Changes**, into the same thread. Worca decides where the change goes (`src/shared/shape/landing.mjs`):

| The run or feature | Card title | Primary |
|---|---|---|
| A run is done, its PR not merged | `Changes to Run 2 · same branch, same PR` | `Start round 2` |
| A feature with runs still to go | `Changes to Charts · into Run 3's plan` | `Add to Run 3's plan` |
| A feature whose last run is still building | `Changes to Charts · as Run 4 after Run 3` | `Add Run 4` |
| A feature that is done, not merged | `Changes to Run 3 · same branch, before Ship` | `Start round 2` |
| Already merged | `Follow-up to Charts · Run 4 from dev, own PR` | `Start Run 4` |

A feature with a stopped or failed run has no landing: resume or re-plan it first. Workspace runs get no field.

**Rounds.** A round runs on the origin run's PR head branch with "Run on the source branch" (`sameAsSource`), so
its work lands on that branch. It adds no member row and no card of its own: the origin's card reads
`Running · Round 2 · Build` while it runs, and its log keeps `Round 1 · …` above `Round 2 · <request>`. The round
is marked on its own `pipelines.branch` record as `branch.roundOf = {pipelineId, round, request}`. `pipelineId`
always names round 1, so "the rounds of run X" is one lookup on the `idx_pipelines_round_of` index. The marker is
set in-process only, never from an HTTP body. A later group-membership record can absorb it as
`{member, of: roundOf.pipelineId, role: 'round', n: roundOf.round}`. A round's number is taken when it starts.
Rounds run the project's default workflow: a round never re-shapes a decided run. They carry the origin's tags.
While a round of a feature's run is live, Ship waits (`a round of run 3 is still going`).

**Rounds in the Runs list.** A round is never a row of its own. Watch PR fix runs, Resolve and Ask for changes all
stack under the run that opened the PR, or under its member row inside a feature group. The row's line is the newest
round's (`Round 8 · merge dev in · pushed 3e4f5a6 · Thu`), and the `7 rounds` toggle at the line's end opens the trail: the
newest 5, then `+2 earlier`. Each line opens that round's page. While a round runs, the row takes its state
(`Running · Round 9 · merge dev in`, chip `Fixing`), and it lists under Running, not Needs you. One open PR raises at
most one Needs-you item: a round never needs you through its PR (only through its own question, pause or unread
failure), and of two runs on the same open PR only the newest counts. The badge, Activity and the Needs-you section
count the same way. A round whose run is gone or filtered out heads its own stack (`… · Round 8`). The rounds of an
archived run leave the active list with it.

**Pushing a round.** Nothing is pushed by itself. A plain run's round updates its PR through the run's Push action
(`POST /api/push`); a feature's goes out with Ship.

**Notes.** "Add to the feature" stores a `plan` note for the next run not started yet, in `shape_feature_notes`. That
run's Planner reads it, and its Plan step always stops for you, even with Ask before each run off; the step card
lists it under **From the chat**. "Save for later" stores an `idea` note: it is shown (`1 idea saved for the next
checkpoint` on the feature card, and on the next Plan step card) but not fed to the Planner. A note made when no
run is left goes to the next run added to the feature.

**Chat and the Route card.** Every message in a chat goes to Chat, as in any other chat: worca never
reroutes it. In a chat that follows a run or a feature, Chat sees the run's state and PR, or the
feature's runs, its next run and its open step, and it has two tools it calls when your message asks for a change:
- **propose_changes** posts the Changes card (where it lands follows the table above). It fits a finished plain run
  or a finished feature.
- **route_message** posts a **Where does this go?** card (chip `Route`) while the feature has runs to go: Add to the
  feature (into the next run's plan, or as an extra run), Own run now (from the base, its own PR), or Save for later.
  The preselected choice and its one-line reason are Chat's guess; you can pick another.

A run either card starts (a round, a follow-up, an added run, Own run now) uses the guardrail set of the run or feature
it changes, never the install's default; one that would land on Permissive starts on Normal and says so in its log.

worca refuses a call that does not fit the chat (the wrong tool for the feature's state, a run that is still going,
an open step), and Chat answers in words instead. A Plan, Split, Clarify or Gate step is answered on its step
card only, never from a chat message.

**Base merge before the next run.** When `dev` (the feature's base) moved while a run was building, run 3 merges it
into its fresh branch before its first agent. A clean merge moves the run's diff base to the merge commit, so the
base's commits never count as the run's changes. The audit line `` Base `dev` moved: merged into `branch` (3 commits). ``
shows on the feature card as `dev moved · run 3 starts from it`. On conflicts nothing is merged and the card says
`dev moved · run 3 has conflicts with it in 2 files`.

**Watch PR fixes are rounds.** A Watch PR fix run is a round of the run whose PR it fixes. Its marker also carries
`by: 'watch'`, the trigger `kinds`, and once the watch lets go of it, its `outcome`. While it runs, the run's card
reads `Running · Round 2 · fix failing checks` (the trigger words: `fix failing checks`, `fix review comments`,
`address changes requested`, `resolve conflicts`, `merge dev in`). Its log line ends with the outcome:
`Round 2 · fix failing checks · pushed a1b2c3d`, or `· nothing pushed: conflict markers left`. No
card is posted per fix run. When the watch gives up, the run card says so under its log
(`Watch stopped · 3 fix runs, checks still failing`) with **View PR** and **Ask for changes**. On the pull-request
card the watch is only the PR link's tooltip (`PR #781 · watched`).

## Requirements first

A medium or large Shaper task agrees its requirements before the plan is written. The
Shaper's Requirements step is a hold, like the plan approval, and it has its own card. Three cards change:

- **The Shaper card.** One facts line (`Large task · ≈ $31 · ~84 min`), then one sentence: `You lead as [Product ▾],
  supported by [QA and Security ▾].` Each picker opens a menu: the lead is one of Product, Engineering, Design, QA,
  Security and DevOps, and the supporters are switches (Product always reviews and is not listed). The first time, the
  lead reads `pick a role` and **Shape requirements** stays off until you pick one; your pick is remembered for next
  time. Medium or large, it shows **Shape requirements** as its primary button, with no **Run as is**. A small or unsized
  one keeps its fields, the facts line and the perspective chips, and **Start planning**.
- **With `shaperSmallRuns` on**, the Shaper card asks no role sentence. Under the facts line it shows two fact rows:
  `Your role` and `Supported by`. A message sent with a role (see Who is asking under Small runs) shows that role as
  plain text in the `Your role` row, and the supporters picker is the card's only control; the card reads no profile
  and that role stays the card's lead for its whole life. With no role sent, the `Your role` row holds the lead picker,
  preset to the role you used last time. **Shape requirements** never waits for a role: started with no pick, the run
  leads as your saved lead, else Product. A pick on the card is remembered when you click it. You can also set or clear
  the role in Settings › Chat, in the `Your role` row (Advanced and up); a card built earlier keeps its role.
- **The Requirements card.** `3 decisions need you · as Product`, then the decisions the perspectives could not settle,
  then the agreed requirements folded away, then the foot. Each decision is one question with its answers stacked under
  it, Worca's pick already chosen and marked `recommended`; change any of them. An answer a perspective asked for says who
  wants it and why, for example `Security: emails are personal data, and exports get forwarded`; an answer nobody asked for
  stays one line. Questions, answers and reasons are worded for the lead you picked: a Product or Design lead never sees
  code terms such as `project:read`; a scope token with no plain wording reads `read access`. The fold reads
  `8 agreed · Product 2 · Engineering 1 · Design 1 · QA 1 · Security 2 · DevOps 1` and opens to the requirements grouped
  by perspective, your own first; a requirement's id is in its tooltip and read out by screen readers. A prefix Worca does
  not know goes under `Other`. **Agree and plan** is the only primary.
  **Ask for changes** opens a field that sends your words and your picks back; the foot steps aside while it is open, so
  **Send changes** is the only primary, and Cancel brings the foot back. When a requirement fails its check the fold reads
  `7 agreed · 1 to fix · …` and opens by itself with the failing row first and its problem beside it, **Ask for changes**
  becomes the primary, and **Agree and plan** is a plain, blocked button. If the requirements cannot be changed any more,
  there is no primary and the foot says `1 to fix`. Agree and plan is also off, with the reason beside it, when no
  requirement was written. If the requirements could not be loaded the card says so and **Try again** is the primary.

  With small runs on (the `shaperSmallRuns` flag, decided when the run starts), the card differs. One fold per role
  replaces the single fold, in a fixed order: Product, Engineering, Design, DevOps, Security, Compliance, QA, then
  Release when it wrote requirements. Each fold head reads ✓ or `?`, the role (`(you ask as)` on your lead), what the
  role did (`wrote 4`, `added 2 · 1 fixed`, `nothing added`), and the chevron. A clean role is closed; a role with a
  question, an open objection or a requirement with no example is open. Every requirement has an example, shown as
  `e.g. …`; one without reads `no example yet`, **Agree requirements** is blocked with `1 requirement has no example
  yet: ask for changes`, and the server refuses the approval too. A disagreement between two roles is one question,
  and the requirements it is about read `in question: the decision above`. Effort sets the review rounds: Lean one round
  by your lead's role and Product, Balanced one round by every picked role, Thorough up to 3 rounds, stopping early on a
  clean round. Compliance can be picked as a perspective and as your lead. A run started without a lead (the API or
  the CLI) leads as your saved lead, else Product.
- **The plan card.** A **Requirements 7/8 · 1 to fix** fold sits above **Shape** and opens when a requirement has no
  step that delivers it; the row reads `R-ops-1 · <the requirement>` and `not covered by any step`. While any row fails,
  **Fix all** is the primary and **Approve and build** is a plain button; when everything is covered, **Approve and
  build** is the primary again. The Chat run card says `Requirements 7/8 · 1 to fix · Plan ✓ · Refine ✓ while planning`
  in place of `Clarify ✓` for such a run.

## Pull requests when a run finishes

`pr.open` decides whether a finished run opens a PR: **Don't create a PR** (the default), **Create a draft PR** or **Open a PR
ready for review**. A run takes the first value it finds, in this order:

1. the run's own choice (the **Pull request when done** field in New run's Advanced section, or a Chat card or preset
   that sets it; only a value you changed is saved as the run's);
2. the project's setting, or the workspace's (Settings › Project › Pull requests; the Workspace page);
3. the team policy (`fields`, or `workspaceRuns` for a workspace run);
4. **Don't create a PR**.

The value is decided once, when the run starts, and saved with it: a later change to a setting never changes a run that
has started. The run's page shows it under **Pull request**, with where it came from and what happened. A run opens a PR
only when it ended done with its work committed and has no live PR yet. An error or a stop, uncommitted work, no commits
and a failed push are all written to the run's log. Runs of the Git automation, Watch PR fixes, rounds, conflict
resolutions, scans, memory runs, runs on the source branch and runs with no project never open one this way. A run
started from the CLI (`worca run`) does not either: there is no server to do it.

When this deployment sends PRs as the person who started the run (`WORCA_GH_AS_PERSON`), a starter with no connected
GitHub account opens nothing: the outcome says why and you get a notification. Worca's own credential is never used for it.

API: `pr: { open?, slices? }` in the `POST /api/run` body (a bad value is a 400 and starts nothing), `pr` in
`GET /api/run-defaults` (the setting with its source; `?workspaceId=` for a workspace), `GET /api/pipelines/:id/pr-auto`
(the run's saved value and outcome, read-only) and `GET`/`PATCH /api/workspaces/:id/settings` (`{ "pr.open": value | null }`).

## Small runs (`shaperSmallRuns`)

The `shaperSmallRuns` flag is in beta and on by default. With it on, a Shaper feature is built as small runs: each run owns at most a few requirements,
and the feature ships as one PR or as one PR per run, stacked ([Ship](#ship)). The flag is read when the planning run starts, and that run carries a
small-runs marker. The Split and its Effort table are in [Plan in slices](#plan-in-slices), and the role folds of the
Requirements card in [Requirements first](#requirements-first).

**Turning it off.** Switch off **Shaper small runs** in Settings › Labs, run `worca flags off shaperSmallRuns`, or start
Worca with `WORCA_FLAGS=-shaperSmallRuns`. It takes effect for the next Shaper start. A feature already started keeps
the marker it started with. Its next runs still start from the latest finished run while the flag is on, and a feature
with no marker started before the flag was on by default now takes its source branch and chain gate from the latest
finished run too.

The Shaper's items are story criteria; the Requirements feature's items are acceptance criteria. On a feature started
with the flag, while the flag is on, the step and its tab read "Story criteria", counts read "1 criterion" or
"{n} criteria", and the first step's button reads "Start shaping". Code names, routes, ids and agent prompts keep
`requirements`.
In those features the Effort reason says "security or compliance rules", and a Not now on the change card reads
"Not now was chosen on the Criterion change card" on the Decisions tab.

**The words.** On screen, nothing says "small runs" except the Labs entry's title, Shaper small runs. The Labs
description reads "a chain of runs that each own a few requirements", and the refusals name what is missing: a
requirement change on a feature that "has no runs that own its requirements", or a Resume with nothing to resume
because "the Shaper Labs switch is off". With the flag off, a marked feature's Ship dialog keeps its old One reason, and
a stored old outcome reads "each run of this feature ships its own pull request".

**Who is asking.** With the Shaper pinned in the Chat composer, a small role button sits right after the pin and asks
who is asking: one of the seven roles (Product, Engineering, Design, QA, Security, DevOps, Compliance) or "No role".
The button reads "As Engineering" ("Your role" while none is picked). The
pick is remembered in the person's answerer profile; "No role" clears it. The role rides the sent Shaper message as one
line after the Shaper lead, for the model only: the bubble and the chat title never show it. Sending never needs a
role, and with no role the message is sent as before. The Shaper card reads the role sent with the message (see
[Requirements first](#requirements-first)), and Settings › Chat › Your role sets or clears it.

**Refiner.** On screen the composer's prompt helper is named Refiner: its switch, its job at Models › Jobs › Helper jobs
and its messages when a change is refused. Stored and API fields, error codes and CSS classes keep the code name `guide`
(`guideModel`, `GUIDE_*`, `.ask-guide-sw`). With the Shaper pinned, the switch sits in the composer's bar, right before
the model picker, at every level. Its tip, on hover and on keyboard focus, reads "Refiner fills in what your message
leaves open, on the feature's card. Applies from your next message. Runs on Sonnet 5.5 (change it in Models › Jobs)."
with the model it runs on, or "Runs on no model yet (pick one in Models › Jobs)." when there is none; a screen reader
hears the same sentence as the switch's description. A change applies from your next message and is announced once:
"Refiner on." or "Refiner off.", or, when it cannot be saved, "Refiner stays on: the change was not saved."

**Refiner reads after Send.** With the switch on, starting a Shaper chat card reads the message you sent once, before
the first step opens: one call, with a 10 s limit, under the same cost limit, model and rate as the switch's job. The
parts it filled in, and the ones it left open, are kept with the planning run, so a reload shows the same ones. With the
switch off, or for a run not started from a chat card (New run, the CLI, the API, a scheduled or chained run, a re-plan,
a slice), nothing is read. The switch counts as it was when the message was sent: a message sent with it off is never
read, even if it is turned on before Start. A card proposed before this change starts without a Story. The run log
holds only a count or a reason, never the message or what was filled in.

**Story on the card.** When Refiner kept a story, the first step shows it as a fold called the Story, under the step
head and above the facts. Its head counts the parts, as in "Story · Refiner filled in 3 parts your message left open
· 1 open". Each part is one row: its label, Refiner's proposal on two lines (the whole text in its tooltip), and two
buttons, Change and Remove. Change turns the proposal into a field in its row: Enter saves your text (counted as "changed
by you"), Escape leaves it as it was, and clicking elsewhere keeps the field and what you typed without saving. Remove
makes the part open, and the head counts it ("· 1 open"); a part you wrote loses its text. While a part is open, Fill in
again asks Refiner once for the open parts only, from your message and the parts you kept, also with the Refiner switch
off. Start shaping with a changed field open saves that change and starts in the same press, with the size the
card showed. A new size that arrived before the Start still refuses it: "Refiner sized the feature again. Check the new
size, then start." Only the person who started the run can change its story. The fold is open, and shut when the card
is 520 px wide or less, where each label sits above its proposal. With a story the step reads "Your turn: check the
story and start", and the feature card "Check the story and start". The first story you ever get adds one sentence
under the head, once: Refiner fills in what your message leaves open, and the Refiner switch in the chat composer
turns it off.

**Sized again after each edit.** Each change, each removal and each Fill in again has Refiner size the feature again,
in the same one call (a Fill in again still makes only its own call), also with the Refiner switch off. While it runs,
the sentence under the step's title reads "Sizing again…", in every tab, and Start shaping stays usable. When the
answer lands, the sentence shows the new size, criteria and runs. Only the latest edit counts: an answer for an
earlier edit is dropped. A call that fails, hits the 10 s limit or finds no model keeps the last size and the sentence
as they were, with one line in the run log. The Effort you picked stays picked; when you have not picked, Worca's pick
and its reason follow the new size. A part you changed and then removed counts only as open. A Start clicked on a card drawn before
the new size reached it is refused with "Refiner sized the feature again. Check the new size, then start.", so the
saved Effort record always holds the size the card showed. A Start clicked on a card drawn before your last change,
removal or Fill in again reached it is refused with "The story changed. Check it, then start.", so the story handed
on is the one the card showed. The sentence is a polite
live region, so a screen reader hears "Sizing again…" and the new size, and also the new run count after an Effort pick.

**While Refiner reads.** While the message is read, the feature's chat card says "Worca is working" with the detail
"Refiner reads your message · Worca sizes the feature", and one quiet Skip button ("Continue from your message alone,
this once"). Skip, or turning the Refiner switch off while it reads, opens the first step at once with no Story. Skip
counts for this once only: the next message is read again. The switch stays off until you turn it back on, and turning
it on does not restart a read that was ended. When the read hits the 10 s limit, fails, or there is no model for it, the
first step opens with no Story and the one line "Story not ready · continue from your message.", written once the card
is on the page so screen readers announce it, and Start shaping works as usual. A message that leaves nothing open
opens the step with neither. A late result, one that arrives after Skip, the limit or the switch-off, changes nothing,
also after a reload and in another tab, and turning the switch off while the first step is already open changes nothing
on that card.

**The first step.** The feature card's detail reads "Pick the effort", or "Check the story and start" with a story. The
step's title reads "Your turn: pick the effort" or "Your turn: check the story and start". Directly under the title one
sentence says the size, about how many criteria and the runs at the picked Effort; it changes as you pick. Then
come the Story fold or the "Story not ready" line, and the Effort row: the Effort line as the picker, with "fixed after
Start" beside it, or under it on a card 520 px wide or less. "Gives up" is a row while you pick below Worca's pick, and
"Models" when you set models. One fold, "Estimate and what Thorough does" (it names the level you pick), shut at
first, holds Does, Estimate and History above the table of what each level does. Then reads "the roles write the
criteria.", and the one button is "Start shaping".

**Quiet composer.** Before you press Send the composer shows nothing from Refiner: no line, no rows and no buttons
between the field and the bar, and no call to the Refiner model while you type. The field keeps its height, and the
message you send is your own words, exactly as typed.

**The story reaches the roles.** At Start shaping the story on the first step goes to the agents that write the
criteria: the drafter, each role reviewer and the criteria refiner in a criteria run, clarify and the
planner in a small run. Their prompt lists each kept part with its author ("by Refiner" or "by the person") and each
removed part as an open point, which they are told to ask you about before they write a criterion for it. Each part's
text is quoted as data, never read as an agreed criterion or an instruction. The receipt reads the Effort line, then
`Story: 3 parts, 1 changed by you, 1 open`; a clause whose count is zero is left out. Once Start hands the story over,
the feature card's Effort row reads `Effort: … · Story: 3 parts, 1 changed by you, 1 open`, in the open tab too. The feature's Decisions tab keeps
a Story row with the same words right after the Effort row; its Show lists each part and who wrote it ("by Refiner",
"by you"). At Start the run's own size becomes the size the first step showed, so the slicing step does what the card
said. A chat message you send while the first step is open is an ordinary turn and leaves the story as it is.

### The card's steps

The feature has one card, and its step heads read as the card shows them:

1. **Start**: the Effort position.
2. **Story criteria**: the roles agree the criteria.
3. **Prototype**: asked when a criterion is about a screen and Design is on. Lean picks **Skip the
   prototype**, Balanced and Thorough **Build prototype**; the other choice is in ⋯. With no criterion with a screen, or with
   Design off, the step is skipped without asking. A skipped step says why (`Prototype skipped · Design is turned off`).
4. **Runs**: the Split step; its chip reads "Runs".
5. **Ship**.

Between Runs and Ship the card shows two states, not steps. **Build** goes run by run: the Planner, the role plan
review, a Test writer separate from the Implementer when Effort asks for one, the Implementer and the reviewers. The
**Verifier** then checks the feature as a whole. While a gap it found is being built, the card reads "Working"; once a
check is clean, or you choose to ship with the gap, it reads "Ready to ship". A feature with no criterion for a run to verify
skips the Verifier: a clean check marked "skipped" is put on record for the head, the Story criteria row reads "No criteria to
verify", and the feature goes on to Ship.

### When the runs it builds on clash

A run starts with the work of every run it builds on. When their work changes the same lines, the run does not start:
it is held, and the card's held row names the runs that clash and the files, as in `Run 4 is held: runs 2 and 3 clash
in src/a.mjs`. Nothing is merged and no branch moves. Settle the clash on one of those runs' branches (merge the other
run's branch into it and commit the fix), then press **Start now**: while the clash is unsettled, Start now refuses with
the same reason and starts nothing. **Re-plan the rest** and **Cancel the rest** stay in ⋯. The hold lives only while
Worca runs: after a restart, the next check finds the clash again and holds the run again. A run it builds on can
also get new work after that check: the run then finds the clash as it sets up, before its first agent, and is held the
same way, with Start now. That attempt is not kept as a failed run: it is archived and leaves History.

**Work taken in after a wait.** When a run that waited at a stop goes on, or a paused run is resumed, it first takes in
the work of every run of its feature that finished meanwhile, from any base, whatever base that run started from, in finish order, and
the log shows `feat/run-9 moved · run 2 starts from it`; its pull request is based on that branch. An answer waits
(`Answered · continues after run 3`) while such a run is still saving its work. On a clash the answer is not sent: the stop stays open and
says why, and nothing moves. Settle it on the waiting run's branch (merge the other run's branch into it in its checkout
and commit), then answer again. A resume whose take-in clashes does not start: the run stays paused, Resume is refused
with the clash reason, and the audit names the clash. An automatic resume (scheduled or network) is refused the same way
and is not retried until you Resume. Settle it the same way, on the paused run's branch, then Resume again.

### Effort and its record

Start offers Lean, Balanced and Thorough, with Worca's pick and its reason. A position other than the pick is recorded as
your choice ("Worca recommended …"). Effort is fixed after Start: pausing and resuming keep it. It is recorded as one line,
`Effort: Balanced · Worca's pick`, shown on the Ship card, in each PR body and in the feature page's Decisions. Once the
feature is finished, the line adds the outcome (criteria met, gaps found at the end, changes after ship). Without a
finished outcome, no figures are shown. With the flag off, a feature started with it on still reads "Care" in each of these places.

While the flag is on, Start has no Size row. One sentence under the first step's title says why the step is here, for
example "This is a large task, about 16 story criteria. Worca writes them down first, then builds in about 8 runs." The
runs follow the level you pick (about 6 at Lean for the same task, "about 1 run" for one), counted as the Effort line's
upper label counts them. The size is the one Refiner gave with the story when it stays inside the run's kind (medium or
large for a run with a story criteria step, small otherwise), else Worca's own. With no size estimate the sentence reads "Worca writes
the story criteria down first, then builds.", with no number and no cost. So the pick's reason leaves the criterion
count to the sentence.

While the flag is on, Start's Effort row is the Effort line: "Lean", a track in three stretches, "Thorough". The fill is
Worca's pick, the upper arrow your choice with its label (for example `Balanced · 3 runs`, with `≈ $` first when there is
an estimate), and the lower arrow the plain task word (Simple, Medium or Complex task). Worca's reason is in the line's
tooltip, never a visible line. You pick with a click or the arrow keys. With the flag off, Start keeps the three-way
control and the reason line under it, also for a feature started with the flag.

### Owned and confirmed criteria

Each criterion is owned by exactly one run, or confirmed by a person in a named role: Product, Engineering, Design,
DevOps, Security, Compliance or QA. A run-owned criterion is checked by its run and the Verifier. A confirmed one gets
one of three marks: Met, Not met or Dropped. Not met and Dropped need a one-line reason of at most 300 characters. Only
Met counts as met. The mark is stored with the role the server records, never one the client sends. The role says
who should confirm; Worca does not check that the person marking holds it. It records who marked and when.

The approved split is what decides: a criterion it confirms is stored with its role, after the person's edits on the
Split card. **Re-plan the rest** (with the flag on) carries every agreed criterion no finished run owns into the new
feature's split, as its agreed list. One a person confirms keeps its role, unless the person changes it on the Split
card. Its mark is not carried: the role marks it again, and Ship waits for it. A criterion a finished run owns stays
with that run, also while a gap or change run of it is still waiting (Re-plan cancels that run). A re-plan that ends
with Don't slice carries nothing into a feature: it is planned and reviewed without the list, as before.

With the flag on, the words say that you confirm and name the role as a detail: a waiting row reads
"waiting for you to confirm · Design", a met one "confirmed by you · Design", and the Story criteria caption counts
"1 you confirm". With the flag off the rows read as before ("confirmed by a person · Design").

On the feature page's Story criteria tab (the Requirements tab of the address, `#feature/ID/requirements`; flag on), each role's fold head shows the role's icon, named by the role (the
role picker's icons; Release gets the person), then the role and "{n} · {k} met · {o} open": the open count always
shows, "0 open" included, and Not met or Dropped only when they are not zero. A role whose criteria are all met
starts shut; any other starts open. The rows sit on the Ship card's row grid: mark, id, the text on one line, and the
note at the row's end, the run link then its word with no dot ("run 4" then "met"). A waiting row reads
"waiting for you to confirm", with no role after it: the fold's icon names it. In the plain wording there are no ids,
in the rows or in their tooltips. The Story criteria step's folds show the same role icons.

### Ship

With the flag on, One ships the whole feature as one PR, from the latest finished run's branch. One is disabled while a
run has a pull request of its own, and the dialog and the server name it: "Run 2 already has pull request #40 open" (or
"Run 2's pull request #40 is already merged"); N stacked stays offered. When that branch lacks a finished run's work
(runs that finished out of order), One is refused with `HEAD_MISSING_WORK`: create one PR per run. The one PR opens with
the feature's Effort line and its Not met / Dropped lines, once, then a section per run with its `Satisfies:` line,
carried runs included; a carried run's draft is closed. With the PR setting "One PR for the whole feature", the PR
auto-finisher opens that one PR once every run is done, and no run opens one of its own. With the flag off, One stays
refused with `STACKED_ONLY` ("small runs ship a PR per run"), as before.

Each gap you shipped from the Verifier's question is one line on the Ship card, with its reason: "R-po-2 ships with a
gap: covered by a later feature". The criterion's own row still reads "gap accepted".

The Verifier can also leave notes that are not verdicts, such as "the import test takes 40 s". The Ship card lists each
note of the check that rules Ship (a clean check, or one whose gaps you shipped) with its own **Acknowledge** button, and
Ship stays disabled until every note is acknowledged: "Acknowledge the Verifier's note to ship" (`FINDINGS_UNACKNOWLEDGED`).
The time you acknowledged it ("acknowledged · 14:02") is in the note row's tooltip. Only a person acknowledges a note. Away mode never acknowledges, and
neither do `--yes` or the PR auto-finisher: with "One PR for the whole feature" the one PR waits for you and opens once
you acknowledge. Until then the feature reads the note's reason under Needs you on the Runs list, and the Runs badge
counts it. A new check needs its own acknowledgement, even for the same note text. A clean result with no notes adds
nothing, and Ship opens as before.

With the flag on, each note of the latest check gets one answer instead of Acknowledge. Under the section's label the card
says "The Verifier left 2 notes. Say what happens to each before you ship." ("1 note" for one). Each note's text shows on
at most two lines, the whole text in its tooltip, with Show (then Hide) only while it is cut. Its answers form a group
"Note 1, what happens to it": **Accept as it is** ("Nothing is built. The note stays on record."), **Fix before
shipping** ("One fix run is added before shipping; the Verifier checks again.") and **Follow up later** ("Listed as a
follow-up in the pull request."). The pick is shown pressed, and one quiet result word ends the note's line: "accepted",
"fix run to add", "fix run added" or "follow-up". A pick saves at once; picking another answer saves once more, and
picking the pressed one saves nothing. Only one answer of a group is in the Tab order (the pressed one, else the first):
the arrow keys move between the answers (Right and Down to the next, Left and Up to the previous, wrapping), and Home and
End jump to the first and the last. The answers sit on their own line under the note's text, so the text keeps the
card's width; on a card 520px wide or less they stack in one full-width column. While more than one note has no answer, **Accept all {k}** beside the count sets each of them to
Accept as it is, one at a time; the first refusal stops the rest and shows in the card's error line. Once a fix run of
the check is added, an answered note reads its word with a quiet **Change** that opens the choices again. A note has one
answer, stored on its check (`POST /api/shape/features/:id/note-answer`): Accept as it is is the acknowledgement, and an
answer switched later replaces it. Accept as it is and Follow up later settle the note; a Follow up later note's text
goes into the pull request's Follow-ups list (below). Fix before shipping keeps Ship waiting until its fix run is added.
While a note waits, the one PR's hold names it by position: "The feature's pull request waits for your answer to the
Verifier's note 1 (Accept as it is, Fix before shipping or Follow up later)." A new check asks again, with nothing
pressed. With the flag off, the card keeps Acknowledge and a stored answer reads as unanswered.

A Fix before shipping note counts as "1 fix run to add", not as a note to answer. The Ship card's main button then reads "Add 1 fix
run, then check again" (`POST /api/shape/features/:id/note-fix-runs`): it adds one run per Fix now note that has none yet,
after the last run, titled "Fix the Verifier's note {n}" (the note's line stays in its goal, fenced as data) and owning
no criterion, and records the run on the note. Pressing it
twice adds nothing more. The note's row then reads "fix run added" (its tooltip names the run, "Fix run {n}"), and Change is gone once the run is added: a
changed answer for that note is refused (`FIX_RUN_ADDED`). The run starts at once; when it is built, the Verifier checks
again, and a note it repeats asks for a new answer. Until the run is added, Create PR is refused with the notes refusal,
and the one PR's hold names the run to add: "The feature's pull request waits for you to add the fix run of the
Verifier's note 1." Away mode, `--yes` and the finisher never answer a note or add its fix run.

The ready Ship card (with the flag on) reads top to bottom: the title from the shared description ("Your turn: mark 2
criteria"), a count line ("2 to mark · 1 note to answer", or "Everything is marked and answered"), then three
sections with counts: **To mark** ("2 left", or "all 3 marked"), **Verifier notes** ("1 left", or "all 2 answered") and
**Checked by the runs and the Verifier** (a fold that starts shut, with its count). A section with no rows is not drawn.
Each list is one row grid: the mark, the role's icon (named by the role), the criterion id (left out in plain
wording), the text (two lines at most), and the control in the row. An open criterion has Met / Not met / Dropped;
Not met and Dropped open the reason field under the text. A marked one reads "Met by you" (or "Not met by you",
"Dropped by you") with a quiet **Change** that reopens it; Escape, or the mark already pressed, closes it again with
nothing saved. Who marked it and when is in the row's tooltip. An open criterion's full text is in its tooltip. A note whose one line is cut gets **Show**, which wraps
it in place and turns to **Hide**. On a card 520px wide or less the control goes under the text. Create PR is drawn by
the stop anatomy: while anything is open it is off (`aria-disabled`, still reachable by Tab), and its reason, "Blocked: 2
to mark, 1 note to answer", is its tooltip and its `aria-description`; no visible reason line is drawn. With the flag
off the card stays as before.

Stacked, with the flag on, opens one PR per run along
the real branches: from the head back along each run's recorded base; each PR is based on the branch of the one before
it, the first on the feature's base (or on the feature's base when the PR before it is merged or its branch still merges
back). A run whose work a listed PR already carries (taken in or combined) gets no pull request of its own. A run's work
also counts as carried when a listed or carried run started from its branch, so after take-ins from other bases each
commit ships in one pull request. Before you ship, the Ship card and the Ship dialog name each carried run, as in
"Run 2's work ships in run 3's pull request (#40 is open)". While Stacked is picked the dialog adds "The open pull
request is not counted."; with One picked it shows neither. Each pull request is named once: when that carried line
already names the PR that turns One off, One's reason reads "Run 2 already has a pull request open", without the number. The button's count is the number of new PRs Ship creates: the listed runs
without a PR or with a closed one ("Create 4 PRs"). When Worca
cannot follow every finished run's work into the list, it falls back to the order the runs finished, and the Shipped
card says so: "stacked in the order runs finished".

With the flag off (and in that fallback) it opens one PR per run, run 1 (the planning run) included, in the order the
runs finished. Each PR is based on the branch of the run that finished before it, or on the feature's base when it is
first or that run's PR is merged. With `pr.slices` `each` and `pr.open` on, a run still opens
its own PR when it finishes, before these blocks. Ship is blocked:

- with `ACCEPTANCE_INCOMPLETE` while a confirmed criterion is unmarked; with the flag on the Ship card reads
  "Waiting for you to confirm R-comp-4" (with the flag off it names the role, as before). With the flag on, once every
  run is done, the feature reads "Needs your confirmation: R-ux-2" in the needs-you tone (up to three ids, then
  "and 2 more") on its page head, its Runs list row and its Chat card, never "Ready to ship". The Runs list lists it
  under Needs you, and the Runs badge counts it. A failed Verifier round or an open confirmation outranks In review,
  also when every run has an open pull request. On the page head the reason is a link to
  `#feature/ID/requirements/ship`: it opens Story criteria, scrolls the Ship card to the top and focuses it, and the
  address then ends in `/requirements`. The disabled **Create N PRs** says the same in a tip drawn above it, never over
  the status line;
- with `ACCEPTANCE_INCOMPLETE` while an agreed criterion is owned by no run and confirmed by no person (with the flag
  on). The reason names it ("R-ops-1 is owned by no run and confirmed by no person"), no mark opens Ship, and the feature
  reads "Waiting" instead of "Ready to ship" everywhere. Re-plan the rest is the way out;
- with `NOT_READY` until the rule below holds. It is checked again when you press Ship, before anything is pushed.

With the flag on, one rule decides: a small-runs feature is ready to ship only when a Verifier check with a clean result is
on record for the exact head it would ship, and nothing of the feature is live, finishing, interrupted or pending. The
exact head is the commit of the latest finished run's branch, and it must be the commit the Verifier read. Choosing to ship
with the gap counts as clean. What follows from it:

- With no check on record, Ship is not ready. If the last run finished while the flag was off, or Worca was stopped
  during its cleanup, the card reads "Stopped" ten minutes after the run's last write, and its **Resume** starts the check.
- A round that ended (done, stopped or failed) is over: the check still starts when the last run or round settles. A
  round that is interrupted or has not ended holds both the check and Ship, until you resume or archive it.
- A commit after the check, by a run or a round, needs a new check on the new head: a new series, round 1. It starts when
  that run or round settles, or, for a commit made while a check was verifying, when that check is done. The other runs'
  branches ship too, so a commit on one of them also needs a new check. The Verifier reads the head's branch, so it does
  not see a round on an earlier run's branch until that work is in the head. For a commit made outside Worca the card
  reads "Stopped" and **Resume** starts the check.
- The changelog commit Ship itself makes keeps the check, so a Ship that failed part-way can go on.
- While the feature is shipping, nothing of it starts: a round, an appended run, a criterion change, a re-plan,
  **Resume** and a run's own **Create PR** are refused with `SHIPPING`. A run's own **Create PR** that is still opening
  when **One** ships refuses that ship with `HAS_SLICE_PR` instead. The rule is asked again before each pull request Ship opens and after the
  changelog commit, and once more when the feature would be recorded as shipped. If it no longer holds, Ship stops with
  `NOT_READY`, names the pull requests made so far and pushes nothing more. Ship again once the Verifier has checked the
  work, or **Resume** on the feature page, if it reads "Stopped".

Each PR body has exactly one `Effort: …` line, then one line per criterion marked Not met or Dropped
(`Not met: R-comp-4 · the reason`).

**Follow-ups.** With the flag on, every note answered Later, across all the feature's checks, is a follow-up: one line
per distinct note text, in check order then note order. A follow-up is a listed line, never a ticket or an issue. Ship
lists them under a `Follow-ups:` heading, one `- ` line each: in the one PR right after the Effort line, or, stacked, only
in the last PR of the stack (the run whose branch ships), right after its slice list, when Ship refreshes that PR's body;
the Effort line stays in every stacked PR. Each line is plain text: line breaks become spaces, every ASCII punctuation
mark gets a backslash escape (so `<img src=x>` shows as literal text), a closing reference ("Fixes #12", or a closing
word before an issue URL) is written as plain words so merging closes no issue, and an `@` mention reaches no one. A note
the secret scan flags is withheld: its line reads "A follow-up is withheld here: it may hold a secret. It is on the
feature's Ship card." Past 8000 characters the last lines give way to "- and {n} more on the feature's Ship card". The
Create PR dialog shows the row **Follow-ups** · "1 follow-up is listed in the pull request" (or "{n} follow-ups are
listed in the pull request") only when there is one, before After it opens. Ship cannot edit the body of an Azure or
Bitbucket pull request, so when the last listed PR is on Azure or Bitbucket, Stacked reads "1 follow-up cannot be listed
in stacked pull requests here; choose One to list it" (plural "choose One to list them"). When the body that should list
them was not written (that refresh failed, or One adopted an open pull request whose body it could not edit), the ship
warns "slice 3: follow-ups not listed in its pull request: …" (or "the one pull request: …"), naming each follow-up, and
the "PR created" toast turns into a warning that shows it until dismissed. The ready card's count line counts them
("2 follow-ups"). The shipped card keeps a **Verifier notes** section after the Effort row: each note of the latest check
with its result word ("accepted", "fix run added", "follow-up"), then the earlier checks' follow-ups; an earlier accepted
note has no row, and a listed text the latest check answered otherwise reads both, as in "accepted · follow-up". The
words are the card's own, and "follow-up" is the singular of the `Follow-ups:` heading. The Decisions log keeps one line
per answered note, with no note text, in its stored form: `Note 2 → Follow-up · decided by you` always, and
`Note 1 → Accepted · decided by you` for a feature started with the flag while the flag is on. With the flag off, and
for a feature started without it, the bodies, the dialog and the log stay as before.

### Runs stop, change and the Verifier

A run stops for one of three reasons: a check failed, a role objects, or a criterion would have to change. Finished
work is never rewritten: when a changed criterion's owner has finished, the change arrives as a new small run. When
the Verifier finds a gap, it asks you before any run is added, from round 1 on, on every round with an open gap. Each gap
gets one of three answers, and **Send answers** stays off until every gap has one:

- **Add a fix run**: one more run closes the gap, then the Verifier checks again.
- **Ship with the gap**: a reason is required ("R-po-2: a reason is required to ship with the gap" without one). The gap
  is not asked again in the same series, and the Ship card lists it with its reason.
- **Change the criterion**: you write the new text (1 to 300 characters). It goes through the same change path as a
  change from chat: the text changes, a change run builds it, and the next Verifier round checks the new text. The run
  that owns it must still be finished.

Each fix run and change run added this way builds on the last run before it, so it starts with all the work so far.
When every gap is shipped, the check reads "Ready to ship". When the criterion changed since the question, or its run
is no longer finished, nothing is added and the check reads Stopped: Resume runs the Verifier again and asks again.
Anything else the Verifier noticed goes in its result file's optional `findings` list, one line each (at most 8); see Ship.

The Verifier also names each gap's kind: plain (one more run closes it), a judgement call, a fix that adds a screen or
scope, or a fix that changes the criterion. With Away mode active when the question opens, Away answers each plain gap
with a fix run and the question asks you only for the rest. Each held gap says why under its title: "Held for you: the
Verifier calls this a judgement call", "Held for you: the fix adds a screen or scope" or "Held for you: the fix changes a
criterion" (a gap held before the rename, or asked with the flag off, keeps "the fix changes a requirement"). The gaps Away answered are listed above the questions, for example "R-po-1 → fix · decided by Away mode".
Once every gap is answered, the feature's log adds one line per gap after the Verifier's line, saying who answered it:
"Gap R-po-1 → fix, run 6 added · decided by Away mode", "Gap R-po-2 → ships with the gap · decided by you". A check
recorded before this shows its Verifier line only. After the gap lines, each note answered Fix now adds one line by its
position: "Note 1 → Fix run to add · decided by you", then "Note {i} → Fix run {n} added · decided by you" once its run is
added. The line never quotes the note's text.

With the flag on, a feature started with it says why the Verifier runs once, as the first line of an open gaps stop or
a stopped Verifier stop, in the same words in both wordings: "All runs are done, so the result is checked against the
story criteria." It comes before the stop's body, and the status detail keeps the stop's own words.

While the Verifier checks such a feature, the Runs list's feature row, the feature page's status head and the chat
card's status all say one line, the same in both wordings: "The Verifier is checking the result against the story
criteria · round 1". From round 2 it also says how many fix runs the round before added: "round 2 · after 4 fix runs"
(only the runs that round added count; a change run does not). The round is the one the app stores for the check, so
after a passed round a note's fix run is followed by round 1 again. In the Runs list the line stays one line, cut at
its end, and its tooltip holds it whole. The feature page's hold text reads the sentence alone, and its Verifier row,
like the chat card's, reads the round alone ("round 2").

Both bars of such a feature, the Overview card's and the thin line under its Runs list row, count the check as one
more stretch. Each bar stays one stretch short of full until the check passes ("All 15 runs done · the Verifier is
checking"), and reads "All 15 runs done · checked" once it has. A waiting, paused, stopped or failed check keeps the runs count,
still short. The Runs list line is a progressbar a screen reader hears, with the same values as the Overview bar.
The Verifier round's check row in the Runs list draws its run's stage block while it checks, and has no word: its
shield pulses like a working dot, on that row, on the feature page's Verifier row and on the chat card's. Under
reduced motion it does not pulse.

Each fix run says why it is there, after its title on the feature page's runs table and the chat card's run list:
"fix from the Verifier's round 3 · R-po-5" for a gap, "fix from the Verifier's round 3" in plain wording (the
criterion id is left out) and "fix from the Verifier's round 3 · note 1" for a note's fix run, in both wordings. A
change run and a planned run have none. A table narrowed to a role uses the plain form, because its row word already
lists the ids. In the Runs list the words are in the run row title's tooltip and read to a screen reader, not drawn. The
cause is stored on the run when the Verifier adds it; a run added before that reads it from the stored checks.

A finished round with gaps says what happened to them on its Runs list check row: "2 gaps · 1 fixed by run 22, 1 shipped
with a reason", "1 gap · fixed by run 22" once run 22 is done and "1 gap · run 22 fixes it" before, "1 gap · changed by
run 23", "3 gaps · shipped with a reason". The row's tooltip carries the same words before the cost. Its shield is grey,
also once every gap was shipped; the green shield is only for a round with no gaps, beside "passed". An older round whose
record was not kept reads "finished" with the grey shield. A feature started without the flag keeps "1 gap" and the
green shield.

From Telegram or Discord, the gate message lists each gap. `/retry` answers every gap it lists with a fix run. `/approve`
is refused: shipping with a gap needs a reason, so that and changing a criterion are answered on the feature card.
A feature started without a chat has no feature card, so both texts say to answer on its feature page in the Worca UI.

### The four places

- **The Runs list group row**: one group per feature, the planning run as run 1, the state word, the runs done of N and
  the cost, once. The Verifier's rounds are check rows after the runs (`Verifier · round 2 · 1 gap`), never standalone
  rows and never counted in the runs done of N; their cost was already counted. A newest round that checks, is paused,
  waits for you, failed or stopped is said on the group row (`Verifier round 2 failed · 1 gap`), so the feature is not
  ready yet: while a listed round checks, waits or failed, the group row says it instead of `Ready to ship`, which is
  said once, on the group row. A Verifier run started now
  is titled `Verifier · Sign-up · round 2` wherever it shows alone. With the flag on, a feature started with it says
  its one next step as text, with the row's own time and the project ("Your turn: mark 2 criteria · 19:50 ·
  worka-cc"), and sits in Needs you; a paused feature reads "Paused · Run 2 · Build"; while Worca works the row keeps
  today's line. The row has no button: only its ⌄ and ⋯, and the ⋯ lists no Answer. A planning run started with the
  flag that waits at its Start, Story criteria, Prototype or Split step before its feature exists says that step on its
  own row the same way ("Your turn: approve 4 runs · 19:50 · worka-cc"), from the step card's title, as text only.
  A re-planning feature waiting at its re-plan's Split says that Split card's own title on its row, its status head and
  its chat card ("Your turn: 2 objections are open", "Your turn: fix the split"), and a refused Split has no button in
  the head.
- **The Verifier row**: with the flag on, a feature started with it shows the Verifier as the last row of the feature
  page's runs table and of the chat card's run list while it checks, waits for you, is paused or is stopped (or failed),
  read from the feature's own Verifier state: "Verifier" and its word, with the Verifier mark (a shield in the state's
  colour) where the run rows have their dot. It is never counted in the runs done, it is not drawn while the table is
  narrowed to a role, and the Runs list's check rows carry the same mark on no ground of their own.
- **The run panel and the Expert run page**: what the run owns and what it starts from. A run started with the flag has
  its agents on the run page's Agents tab at every level: the Effort's roles first, then its sessions under "Sub-agents"
  (Expert only); the tab's count shows at Expert only. Its Overview and the run panel show one line naming who works now
  ("Review · fixing 1 finding · Correctness reviewer"), which links to the Agents tab, and nothing while no agent works
  (a saved run never shows it). With the flag off, the Agents tab and Overview stay as today. The facts add **Waits for** (left out when the run waits for nothing)
  and **Needed by** (`nothing` when no run builds on it). These facts show on a started run's page only: a run that has
  not started has no run page, and its row opens the feature page, where the row's word names the runs it still waits
  for and pointing at the row puts a dashed bar on the runs that build on it. A stopped run's page names the stop and
  links where it is answered (the feature's card in Chat, or the feature page for a feature no chat started); it has no
  answer controls. With the flag on, a feature no chat started gets no chat card: its waiting line reads "Ship card
  comes when all 5 runs are done, on this page.", Chat home's Answer on one of its runs, or on its Verifier's question,
  opens its feature page, and the run panel's Prototype stop links "Answer it on the feature page".
- **The feature page**: Overview (the status card, then the runs), Story criteria (each with its owner run or confirming
  role, and its status) and Decisions, where the Effort row leads its group and the Story row follows it, and Show order on its Overview tab. Its run rows are one line with the same short words as the card and the Runs list ("waiting for
  you", "waits for run 8", "done"). The Overview's status card reads, top to bottom: the status head (dot, state word
  and detail, and the one main button of the feature's next step), then one bar, the "runs done" bar ("5 of 9 runs done",
  a progressbar named "Runs"; hidden with fewer than 2 runs and once the feature is ready, in review or merged). The
  detail says the stage in words, "Run 6 of 9 · Build", so the card draws no Plan / Build / Review / Ready bar; then the label rows Goal, Effort and Story criteria, with no line between Goal and
  Effort; then "Where the work is"; then the Project row (and Labels when there are any), then the tiles: runs done ("3 of 5"), story criteria built ("4 of 9"), cost (only once there is one) and time from the feature's start (to its ship time once shipped). Goal is the first sentence of the request that started the
  feature, never the Planner's reason for the split; with no sentence the row is left out. The Effort row is the read-only Effort line with the
  feature's number of runs ("Balanced · 5 runs") and Worca's stored reason in its tooltip, and no cost, since the feature
  holds no estimate. Story criteria lists the roles that hold a criterion, plus the asking role (your profile's lead)
  first, then the Story criteria tab's order, two columns (one on a card 648px wide or narrower). Each role is one button: a dot, the role's
  icon, its name, one badge and "{b} of {m}" built, as the criteria tile counts them. The name is a fixed column, so
  in each column the badges share one left edge (a longer name is cut with "…" and its button keeps the full name). In
  two columns only the count after the badge may be cut with "…"; its tooltip reads "10 of 12 criteria built". The badge is the first that
  fits: your mark (a confirmed criterion waits for your mark at Ship), asks (the asking role), building (a run that
  builds one of its criteria goes, or is waiting for you), done (all built), shaping (no run of the feature has
  started yet), supports. Its name reads "Design, building, 1 of 3 criteria built". Pressing a role narrows the
  runs to the ones that build its criteria: the line "Design · 2 runs" with Show all takes Show order's place, the
  Ship line is hidden, the open stops stay, and each run row reads that role's ids, then the row's own word as the whole
  table shows it, none for a done run ("R-ux-1, R-ux-2", "R-ux-3 · Review · fixing 1 finding", "R-ux-3 · waiting for
  you"; plain wording "2 criteria"). A role with no run reads "Compliance · 0 runs" and no
  table. Pressing it again, or Show all, brings the whole table back; the filter is not in the address and a return to
  the page starts with none. A press that narrows moves the focus to that line and scrolls the narrowed runs into view
  when the line is out of view; nothing scrolls when it is already in view or when the filter clears, and with reduced
  motion the page jumps instead of gliding. "Where the work is" has three rows: the
  feature's branch ("3 of 5 runs are in it", "All 5 runs are in it", or, before any run finished, the branch the feature
  started from with "Nothing is in it yet"), the Pull request ("Opens at Ship", "Opens after your 2 marks", "#12 is open"
  or "#12 to #14 are open", each number a link to its PR; after Ship with no open PR the row stays with no state words),
  and the base branch ("When the feature ships"). Plain wording names no branch: "The feature's branch", "The base
  branch". Create N PRs is on the Ship card, which follows the ledger: until the feature is ready to ship (the Verifier
  still checks, or waits for your answer) and while the ledger blocks it, it is off and the status line says why. What
  View PR ▾ offered (open, Copy PR link, Watch, Fix conflicts, Watch PRs, Copy PR links) is in the page bar's ⋯ menu.
  An open stop shows its own head and primary, and the page offers no Re-plan beside
  it; the Verifier's stop is asked here too.
  Its tabs read Overview, Story criteria, Decisions, Cost, Log, at every UI level, directly under the title. The status
  card is the first thing in Overview, with the open stops, Show order, the runs and the Ship line under it;
  `#feature/…/runs` and the old `#feature/…/overview` address open Overview too. The Ship card sits at the top of
  Story criteria, above the criterion folds, with the feature's actions under them. The status head says the feature's
  one next step, the same words the Runs list row and the chat card read: the state word ("Needs you", or "Ready to
  ship" when nothing is left), the step as its detail ("Mark 2 criteria", "Run 3 stopped") and one main button.
  While a mark is open (the feature is ready to ship and a confirmed criterion still waits for its mark or a reason),
  the status head's main is **Mark {n} criteria**: it opens Story criteria, scrolls to the Ship card and focuses the
  first open mark. A question stop's main opens its line and focuses that stop's own main, so nothing is answered from
  the head; a stopped or held run's main posts its Resume or Start. While any stop is open below the head, the head
  shows no button and that stop's main is the page's one primary; while Worca works or the feature is paused it shows
  none either. The step follows the feature's status: after Re-plan the rest, the head, the chat card and the
  Runs row read "Working · Re-planning the rest" with no button until the re-plan run asks its Split, and
  "Stopped · The re-plan stopped" when that run ends without asking it (it failed or stopped, or its start was
  canceled); after Cancel the
  rest they read "Canceled · The rest was canceled"; a re-planned feature reads "Re-planned · The rest was re-planned".
  None of them names the stopped run or offers its Resume. The page bar draws no primary and no Answer. Log holds what happened while the feature was built (see
  "The Log tab" below). The Cost tab lists each run with its cost: Planning, each numbered run,
  each Verifier round, and one "Earlier tries and fix runs" row when those cost anything, then the Total, the same
  number as the group row. Verifier rounds count once each in the feature's cost, re-planned rounds included. A round
  that reads "· failed" or "· stopped" is one whose Verifier run failed or was stopped and was run again under the
  same round number.

For a feature started with the `shaperSmallRuns` flag, every new line of that log also keeps a record: whether the entry is a
decision or an event, who answered (you, Worca or Away mode) and when. Lines written before the record, and features
started without the flag, keep only their words. The record adds two lines to a run's audit timeline on its History page:
"Run 8: stopped to ask" when a run stops on a question (once per question), and "Chat: Ship card · not now" (or the
Route, Changes or Criterion change card) when you answer Not now on a feature's card in the chat. The step log does
not show either line.

The feature page's Decisions tab draws that record. It opens with "Every choice made while this feature was built.
Nothing here needs you." While decisions wait, a link follows ("1 decision is waiting for you", "2 decisions are waiting
for you"): it counts the feature's open run stops (a failed run is a Resume, not a decision), plus one for an open
Verifier or re-plan question and one for an open Ship mark, and it opens the first of them. Two groups follow, each
with its count: "Decided for you by Worca" (the answers Away mode gave included, its title says so), then "Decided by
you"; a group with no rows is not drawn. Each row is one plain sentence ("Kept the 30-second timeout", "The plan was
approved after 2 rounds of changes"), then its run ("Run 2 · Email service and queue", or "the whole feature"), then
Show when it has detail; its title says who decided and when. A stop's sentence keeps the criterion's words as they
were when you answered. Rows sit in time order, oldest first, after the Effort row and the Story row. Plans approved
without changes draw no rows: one closed fold ("2 plans approved without changes") holds them, after both groups.
Events stay off the tab: dev moved, stopped to ask, the Prototype step's own lines and the copied Effort. A Prototype
answer, a Not now, a workflow proposal answer and a recovery answer are rows. Each answer picked when the criteria
were agreed is its own row on the whole feature, "{question}: {answer}" ("Who can merge on red? Release managers
only"), with the other answers under its Show; a pick saved before this row existed draws none. When the picks are long,
each row keeps its question and answer, shortened with "…", and the other answers under Show may be left out. Every try of a run counts, so a
restarted run keeps the decisions of its earlier tries. A Verifier note's answer reads "Verifier note {i}: accepted"
(or "fix run to add", "fix run added", "follow-up"), the Ship card's own word, from its stored line, old lines included.
Lines written before the record go to "Decided by you" with no who or time, except an old Away mode line, which goes to
Worca's group.
An older feature's Verifier answers and Clarify answers are rows too, read from their saved line and from the feature's
Clarify answers.
An agent's answered questions are a row on its run ("Run 3 · Retry logic"), with its own answers under Show; the first
Clarify's row stays on the whole feature.
Readers of the Shaper's own saved lines accept both words, the old "requirement" and the new "criterion" or "criteria", so
a line saved before the rename is read as before. A saved Verifier line in the old words ("1 changed requirement") shows
in the new words ("1 changed criterion") on the Decisions tab of a feature started with the flag, while the flag is on;
nothing saved changes. The Prototype step's saved skip line "Prototype skipped · no screen requirements" shows the same
way, as "Prototype skipped · no criteria with a screen", on that feature's Log tab and chat card. A fix run's or change
run's goal, which Worca wrote in the old words, shows under Show in the new words ("the criterion holds in its own run",
"meets the changed criterion") on that feature's chat card and Decisions tab while the flag is on; the saved goal and the
run's prompt do not change.

The Log tab draws the events of that record, never a decision. It opens with "What happened while this feature was
built, the newest first. Nothing here needs you.", then the same waiting link as the Decisions tab. One list follows,
newest first: each row is a time, then one plain sentence. Its rows are the base merges ("The project changed
meanwhile; run 3 starts from the newest version", or "… has conflicts with it in 2 files"), each "Run 8 stopped to ask
you", the Prototype builds ("Design built the prototype · 3 screens · $0.42", the cost the app recorded) and Worca's
skips, one "Run N started" and one "Run N finished" per run ("· 4 criteria built" only when that run's code review
recorded a check), each later round of changes, one receipt per Verifier check, and, while the rest is planned again,
"The rest is being planned again (runs 4–6)" first. A row shows a time only when one is stored; rows without one follow
the timed rows. The list shows the newest 20 rows, then a "Show all 25" button that shows the rest and moves the focus
to the 21st row. "Nothing yet." stands in for an empty list. In plain wording runs are named by their title and no
criterion id is shown. For technical wording at Expert, a closed "Run logs · 3 runs" fold follows the list, with an
"Open logs" link for each run that has one; the page has no separate list of runs.

### The run words

With the flag on, each run of a marked feature reads one word and one mark, the same on every surface:

| Word | Mark | When |
|---|---|---|
| `done` | green dot | The run finished. In a run list (the Runs list, the feature page's Runs tab and the Chat card) a done row shows only its mark and its title, with no word; its name and tooltip read `Retry logic, done`. |
| `Plan · writing the plan`, `Build · writing tests`, `Review · fixing 1 finding`, `Review` | peach, pulsing | The run is going: its stage, then what it does there. |
| `waiting for you` | amber "?" | The run is at a stop or asks you something. |
| `Answered · continues after run 3` | dashed ring | You answered its stop; the answer waits for its turn. Plain wording names the run by its title (`Answered · continues after Retry logic`); with no run to wait for it reads `Answered · next` or `Answered`. |
| `not resumed: the cost limit is reached` | dev's dot | Its resume was held for its turn and refused there; the text names why (`not resumed: ` and the cause). |
| `failed` | red "!" | The run failed. |
| `waits for run 2, 6` | grey ring | It has not started; it builds on runs that are not done. |
| `next` (`next · small change run` for a change run) | ink ring | It has not started and goes on next. |
| no word | grey ring | It has not started, builds on nothing unfinished, and it is not its turn. |
| `cannot start · waits for run 3 (was canceled)` | grey ring | It can never start: a run it builds on can never finish; the list is the one other rows name, plus that run with its cause. |

A working run reads its stage (the stage bar's word), then what it does: `Plan · reviewing the plan, round 2`,
`Build · writing tests`, or `Review · fixing 1 finding` when code review sent work back. A step that adds nothing to its
stage shows the stage alone (`Build`, `Review`). A row with a stage bar beside it (the Runs list's member rows) shows
only the detail (`fixing 1 finding`), or no word, since the bar already names the stage; its title keeps the whole line.
The Runs list's feature row names the run too: `Run 9 · Review · fixing 1 finding`, or in plain wording the run's title
in place of its number (`Retry logic · Review · fixing 1 finding`). The run page head reads `Review` with the step
`fixing 1 finding`, and its Refine line keeps the fuller `Fixing 1 finding from Correctness`, from the same count.
Each of these lines stays one line: when it does not fit, the detail is cut first, with an ellipsis; the stage and the
run number are never cut, and a plain title shrinks only after the detail.

A waiting run names only the unfinished runs nothing else in its list leads to: run 7 builds on runs 2 to 6, but 6
builds on 3, 4 and 5, so it reads `waits for run 2, 6`. A named run at a stop says so inside the word
(`waits for run 2 (needs you), 6`), and a named run that failed adds `(failed)` (`waits for run 5 (failed)`).
`next` comes only from the server's turn: an answer or a resume held for its turn first, lowest run number first (the order held answers are delivered in),
then a change run, then the lowest free run.
A free run without the turn shows no word.

A held answer reads `Answered · continues after run 3` on every surface, and the Runs list's feature row names both
runs: `Run 9 · Answered · continues after run 8`, or in plain wording `Retry logic · Answered · continues after Auth setup`.
Its run page and the run side panel show one receipt line in place of the question, a full sentence such as
`Kept the 30-second timeout · R-ux-4` or `Started another review cycle`, with no frame around it and no buttons.
The held run's stage bar stands still on the stage it stopped in, where it continues, with no pulse.
A refused answer reopens the stop as before.

The Chat card's run rows, the feature page's Runs tab, the Runs list's member rows and the run page head draw these
marks (`markDot` in `ui/public/status-dot.mjs`).
The `waiting for you` word reads in amber ink and `failed` in red ink; every other word keeps the row's grey.
A done run's page keeps its ship line (Ready to ship, Merged) instead of `done`.

Point at a run row on the Chat card or the feature page's Runs tab (hover, or keyboard focus) to see its links: a solid
bar left of each run it builds on, done runs included, and a dashed bar left of each run that builds on it. A click on
the row, or Enter or Space, keeps the marks after you move away; Esc lets go, wherever the focus is. The title still
opens the run. Nothing dims and no row moves.

### Open stops on the card

With the flag on, the Chat card of an active marked feature lists every open stop and every failed run, one line each,
in run order. A line reads `Run 2 · plan approval · holds up 7, 8, 12, 15, 16` for a stop, or
`Run 5 failed · holds up 6, 7, 12, 16` for a failed run, with the run's own mark (amber "?" or red "!"). A line that
holds up nothing has no `holds up` part (`Run 9 · gate`).

"holds up" names the runs that are not done or canceled and build on that run, directly or through others: they cannot
finish while it is open.

The feature page shows the same list, first on its Overview tab (the Runs tab of a feature without the mark); its other
tabs show none.

Every stop line is closed when it first shows, so the list shows no step card. You answer a stop by opening its line:
that mounts one step card, the same one the run page shows, for that run only. Opening another line closes the first,
and closing the open line removes its card. A paused run is not a stop, so it gets no line. A failed line has its own
Resume, which restarts that run only; the card's footer and ⋯ then show no second Resume. An answer held for its turn
(`Answered · continues after run 3`) is not a line. Pause on that run drops the held answer, as before, and after Resume you answer the stop
again. The bar's Answer is not shown while lines are listed: you open a line to answer it. With the flag off the card
shows one open step, as before.

The state line on the card and the feature page names the working run, or each working run once in run order, with
its stage in words and the number of runs said once: `Run 6 of 9 · Build`, `Run 8 of 16 · Build, run 10 · Build`. A run
whose stage is not known yet says its own word (`Run 10 · starting`). With no run working it names the run with the next
turn: `next: run 9`. When neither does, it says who must act: `Nothing can go on until you act` while a stop, a failed, paused or stopped run, or a
run that cannot start waits on you. The card keeps its `2 of 16 runs done` after the line. The head shows `4 need you`
once (the stop lines, failed runs included), and nothing at zero. A second answer to a listed stop, from another open
view, is refused as before.

### One anatomy for every stop

With the flag on, an open stop reads the same on every surface (the Chat card, the feature page, the run page and its
side panel), from one shared description. It has four parts: the title "Your turn: …"; one main button, named by what it
does; a "Then: …" line in the action row, left of the buttons, saying what happens next; at most one other button. When
the main button cannot answer yet, it stays focusable and gives its reason as its tooltip and its `aria-description`,
never as a visible line. Each button sends the stop's own answer, the same as before.

The wording follows your lead: a plain lead (Product, UX, Compliance) reads the run's own title, with no run number and
no criterion id; no lead, or any other lead, reads the technical form. With the flag off, a stop shows its question as
before. A stop listed below has its anatomy; the other stops still show their question.

Under the title, a question stop keeps the body it showed before: its question line, its findings or the outline note,
and for a proposed change its new texts and the "How a change lands" fold. Then comes the action row. The answers Away
mode and `--yes` give are unchanged: a proposed change still answers Keep it.

Two kinds of stop are not questions, and each keeps its place. A held run's stop sits in the feature controls, where its
Start now was; a held stop has no other button. A stopped run's stop sits in the feature controls' footer, where Resume
and Re-plan the rest were; for a failed run it sits on that run's failed line in the stop list instead, and the footer
then drops both buttons (Re-plan the rest stays in ⋯). On the feature page the stop draws on the Story criteria tab,
and the page bar drops its Resume there when that Resume acts on the stopped run. The Runs tab keeps the bar's plain
Resume for a stopped run that has no failed line. A paused run is not a stop. A failed run's title also reads
"stopped", while its line keeps "Run 5 failed". The Then of a proposed change follows the first proposal, as the fold
does.

A failed run's line in the stop list paints closed, like an open stop's line, and keeps its short text "Run 5 failed ·
holds up 6"; it opens on a press to its stop, and a second press closes it. A stopped or failed run's own page and its
side panel name the stop ("Your turn: run 5 stopped") first in the Overview, with one link to where it is answered (the
feature's card in Chat, else the feature page) and no buttons. A run that asks keeps its answer buttons there.

The Verifier's two stops have the anatomy too. When a round finds gaps, the gap question keeps one question per gap,
and its one main button follows your picks and names them: "Add 1 fix run, ship 1 gap, then check again". The parts
keep the order fix, ship, change. Until every pick has its text, the main button is off, with the reason of the first
gap that lacks it: "Why it can ship as is first" for a ship with no reason, "The criterion as it should read first"
for a change with no text. When the Verifier itself stopped, its stop sits in the feature controls, where Resume was,
and the card's line reads "The Verifier stopped". The answers sent are the same as before.

| Stop | Wording | Title | Main | Other | Then |
|---|---|---|---|---|---|
| The plan check did not pass | technical | Your turn: run 3's plan failed 2 of 5 checks | Re-plan run 3 for the 2 failed checks | Build run 3's plan as it is | the Planner rewrites the plan, then the run builds. |
| | plain | Your turn: the plan of Secrets and the CI send check failed 2 of 5 checks | Re-plan it for the 2 failed checks | Build the plan as it is | the Planner rewrites the plan, then the run builds. |
| The plan check could not run | technical | Your turn: run 3's plan check could not run | Re-plan run 3 | Build run 3's plan as it is | the Planner rewrites the plan, then the run builds. |
| | plain | Your turn: the plan check of Secrets and the CI send check could not run | Re-plan it | Build the plan as it is | the Planner rewrites the plan, then the run builds. |
| A criterion would have to change, with a new text | technical | Your turn: change R-arch-2? | Change R-arch-2 and re-plan run 5 | Keep R-arch-2 as agreed | R-arch-2 changes now; run 5 plans from the new text. No undo. |
| | plain | Your turn: change the criterion? | Change it and re-plan | Keep it as agreed | the criterion changes now; this run plans from the new text. No undo. |
| … the run that owns it has not started, or waits | technical | (as above) | (as above) | (as above) | R-arch-2 changes now; run 7 plans from the new text. No undo. |
| | plain | (as above) | (as above) | (as above) | the criterion changes now; the run that owns it plans from the new text. No undo. |
| … the run that owns it is running | technical | (as above) | (as above) | (as above) | R-arch-2 changes now; run 7 stops and re-plans. No undo. |
| | plain | (as above) | (as above) | (as above) | the criterion changes now; the run that owns it stops and re-plans. No undo. |
| … the run that owns it is finished | technical | (as above) | (as above) | (as above) | R-arch-2 changes now; run 11 is added. No undo. |
| | plain | (as above) | (as above) | (as above) | the criterion changes now; one run is added. No undo. |
| A criterion would have to change, with no new text | technical | Your turn: keep R-arch-2 or stop run 5 | Keep R-arch-2 and build run 5 | Stop run 5 so R-arch-2 can change | run 5 builds the plan as written. |
| | plain | Your turn: keep the criterion or stop this run | Keep it and build | Stop this run so it can change | the run builds the plan as written. |
| The outline would have to change | technical | Your turn: the outline does not fit run 2 | Build run 2 as outlined | Stop run 2 | the plan is built as written. |
| | plain | Your turn: the outline does not fit Secrets and the CI send check | Build it as outlined | Stop this run | the plan is built as written. |
| A role objects after the fix cycles | technical | Your turn: Security objects in run 8 | Run one more fix cycle for Security | Accept run 8 with 1 finding open | fixers and reviewers run once more. It can be paused. |
| | plain | Your turn: Security objects on Secrets and the CI send check | Run one more fix cycle for Security | Accept it with 1 finding open | fixers and reviewers run once more. It can be paused. |
| The Implementer still objects | technical | Your turn: the Implementer objects to run 3's plan | Build run 3's plan as written | Re-plan run 3 for this concern | the run builds the plan as written. |
| | plain | Your turn: the Implementer objects to the plan of Secrets and the CI send check | Build the plan as written | Re-plan it for this concern | the run builds the plan as written. |
| Held: the runs it builds on clash | technical | Your turn: settle the clash in run 7 | Start run 7 after settling the clash | (none) | run 7 starts once runs 4 and 6 no longer clash. |
| | plain | Your turn: settle a clash before Secrets and the CI send check | Start it after settling the clash | (none) | it starts once the two no longer clash. |
| Held by Ask before each run | technical | Your turn: start run 7 | Start run 7 now | (none) | run 7 starts and the rest follow. |
| | plain | Your turn: start Secrets and the CI send check | Start it now | (none) | it starts and the rest follow. |
| The run stopped (stopped, error or failed) | technical | Your turn: run 5 stopped | Resume run 5 (Resume after run 4 when it would wait) | Re-plan the rest | run 5 goes on and takes in finished work first. |
| | plain | Your turn: Secrets and the CI send check stopped | Resume the run | Re-plan the rest | the run goes on and takes in finished work first. |
| The Verifier found gaps, a fix run each | both | Your turn: answer 2 gaps | Add 2 fix runs, then check again | (none) | the fix runs start without asking; the Verifier checks again. |
| … one gap ships with a reason | both | Your turn: answer 1 gap | Ship with 1 gap | (none) | the gap is listed at Ship with your reason. Nothing starts. |
| … one criterion changes | technical | Your turn: answer 1 gap | Change R-po-2, then check again | (none) | a change run builds the new text; the Verifier checks again. |
| | plain | Your turn: answer 1 gap | Change it, then check again | (none) | a change run builds the new text; the Verifier checks again. |
| … one fix and one ship | both | Your turn: answer 2 gaps | Add 1 fix run, ship 1 gap, then check again | (none) | the fix run starts without asking; the Verifier checks again. The gap is listed at Ship with your reason. |
| … a ship with no reason, or a change with no text | both | (as above) | off: Why it can ship as is first, or The criterion as it should read first | (none) | (none while off) |
| The Verifier stopped | both | Your turn: the Verifier stopped | Run the Verifier check again | (none) | a fresh check starts. |
| Ship: marks open | both | Your turn: mark {n} criteria | off: Create PR, Blocked: {n} to mark, {k} notes to answer | (none) | (none while off) |
| Ship: notes open | both | Your turn: answer {k} notes | off: Create PR, Blocked: {k} notes to answer | (none) | (none while off) |
| Ship: a fix run chosen | both | Your turn: add 1 fix run | Add 1 fix run, then check again | (none) | 1 fix run starts and the Verifier checks again. |
| Ship: ready, one PR | both | Your turn: create the PR | Create PR | (none) | the branch is pushed and one PR opens. No agents run. |
| Ship: ready, N PRs | both | Your turn: create {N} PRs | Create {N} PRs | (none) | the branches are pushed and {N} stacked PRs open. No agents run. |

Under the Verifier stopped title, its body reads "The check did not finish. Nothing is added or shipped until it runs
again."

Ship rows: the Ship step has its words in the shared description too (the Ship rows of the table above, the same in
both wordings), and the Ship card draws them (title, Create PR and its Then line). The status head and the chat card's
state line name the summarised main: **Mark {n} criteria** opens Story criteria and focuses the first open mark,
**Answer {k} notes** focuses the first unanswered note (a Fix now note waiting for its run is not one), and with
nothing left Create N PRs opens the Create PR dialog under the word "Ready to ship".

Ship: a fix run chosen, with several: "Your turn: add {a} fix runs", the main "Add {a} fix runs, then check again" and
"{a} fix runs start and the Verifier checks again.". The Then line names the notes on Follow up later too: "1 fix run
starts and the Verifier checks again; 2 notes go into the pull request.", and on Create, "… No agents run. 2 follow-ups
are listed in it." (only when there is one). While a criterion or a note is still open, the main keeps that label,
off with the open reason, and has no Then line. The status head and the chat card's state line name it under "Needs
you" and post the same add.

The four feature steps of a run started with the flag (Start, Story criteria, Prototype and Split) have the same anatomy.
Each card keeps its own content (the Effort line and its Estimate row, the role folds, the prototype and its remark
field, the runs and their checks) and takes its title and action row from the shared description. Only the remark row
has two wordings; the other rows read the same for every lead. While a criterion check fails, Agree is the other
button, off: it gives its reason as its tooltip and `aria-description`, and the Then line stays, because the main button
(Ask for changes) is on. The Then line goes only while the main button is off. On a card that can no longer be revised,
Agree is the off main button, with no other button and no Then line. The Split re-reads its row on every edit, so a
merge or a removal changes the count at once. Open objections stay as rows above the action row, whose two buttons are
their two answers.

The card's menu (⋯) closes the action row. On the Split it holds Fix all (while a check fails and the card can be
revised), Don't split (plan it as one) and Stop. On the Prototype it holds Stop only: Skip, Build and Keep are the other
button. The failed prototype has no menu; its way to stop is the feature's Stop in the page bar. Start and Story criteria
have no menu.

| Step | Wording | Title | Main | Other | Then |
|---|---|---|---|---|---|
| Start | both | Your turn: pick the effort | Start shaping | (none) | the roles write the criteria. |
| Story criteria | both | Your turn: agree 16 criteria | Agree 16 criteria | Ask for changes | the prototype is offered. A criterion can still change later. (with no criterion with a screen, or Design off: the runs are proposed. A criterion can still change later.) |
| Story criteria, a check fails | both | Your turn: fix 1 criterion | Ask for changes to 1 criterion | Agree 16 criteria, off, with the app's reason | the roles write another round. |
| Prototype offered | both | Your turn: prototype the screens first? | Build the prototype | Skip the prototype | Design's agents build the screens; you confirm before the split. |
| Prototype offered, Lean | both | Your turn: skip the prototype? | Skip the prototype | Build the prototype | the split follows now. Cannot be undone. |
| Prototype did not build | both | Your turn: the prototype did not build | Build the prototype again | Skip the prototype | Design starts a fresh build. |
| Prototype built | both | Your turn: confirm the prototype | Confirm the prototype of 3 screens | (none; Send remark stays above the row) | this version becomes the reference; the split follows. No undo. |
| A remark changes a criterion | technical | Your turn: change R-ux-2? | Change R-ux-2 and rebuild its screens | Keep R-ux-2 as it is | the criterion is rewritten and Design rebuilds its screens. |
| | plain | Your turn: change the criterion? | Change it and rebuild its screens | Keep it as it is | the criterion is rewritten and Design rebuilds its screens. |
| Split | both | Your turn: approve 4 runs | Start 4 runs, one after another | Ask for changes | run 1 starts now, the rest follow. Pause and Stop stay. |
| Split, objections open | both | Your turn: 2 objections are open | Start 4 runs and keep the split | Ask for changes | run 1 starts now. Recorded as 2 objections kept. |
| Split, a rule nobody can waive fails | both | Your turn: fix the split | (none) | Ask for changes | (none) |
| Split, one run left | both | Your turn: plan it as one? | Plan it as one | Ask for changes | the whole task is planned as one run. |

### Held resumes

With the flag on, a Resume of a paused run of a marked feature while another run of the feature is going is held: the
run stays paused and goes on at its turn, together with held answers. This holds for the run's own Resume and the
feature card's Resume. A held resume holds nothing, so it never keeps another run from its
turn, but it goes before the free runs. Pause or Stop on the held run drops the hold, and so does a restart: the run
is then simply paused. Stopping a run that a restart is about to resume frees its turn at once, and the next held run
goes on. Of several runs of one feature resumed at a restart, only the lowest goes on; the others are
held behind it. A held resume reads `after run N` on its row and on its run page head, and its Resume then reads plain
`Resume`. Before it is pressed, a paused run's Resume reads `Resume after run N` while another run of the feature is
going, and `Resume` otherwise; the server still decides at the press. The same wording shows on the Resume in the
feature page's footer and in the Chat feature card's footer, taken from the run that Resume acts on. A restart of a stopped or failed run is still
refused while another run of the feature is going. While a finished run of the feature is still saving its work, a
resume waits (`after run N`), as an answer does, and goes on once that work is saved, so the resumed run starts with
it. A held resume refused at its turn (for example on cost) leaves the run paused, and a run paused on the network is
then taken up again by the network watch once its endpoint answers inside the wait window.

A run held for its turn says it waits, never `paused`: the Runs list's group line reads `Run 4 waiting for its turn`
(`Waiting for its turn · Run 4` when it is the current run), More ways to resume reads `Waiting for its turn after run 3`,
and the Chat feature card's Resume reads `Waiting for its turn`, disabled with `Goes on after run 3` (Stop stays). A
run whose resume or answer you already gave and that only waits for its turn does not need you: it is not counted
under Needs you (the Runs list's section, the Runs badge and Activity), unless its feature needs you for another
reason. A press that does not go on says why, one text per cause: `Run 3 is still saving its work` (a finished run is
saving), `Run 3 holds the turn` (another run is going), `Not resumed: ` and the clash reason (its work clashes with a
finished run's), and `Not resumed: the cost limit is reached` (cost or budget). A held resume refused at its turn
shows the same text on its row, lower-cased: `not resumed: the cost limit is reached`.

### Show order

With the flag on, the Overview tab of a marked feature (its Runs tab, renamed) offers a `Show order` button above the run rows when
the feature has 5 runs or more and their links branch or join: some run builds on two or more runs, or two or more runs
build on one. A plain chain, separate chains or runs without links get no button: each row's own `waits for run N`
already says it. The button is closed each time the page opens, on another feature and when you come back from another
view; switching the page's tabs keeps it as you left it.

`Show order` opens a still drawing of the order, and `Hide order` closes it. Each run is a dot with the row's own marks,
placed right of every run it builds on. While a run is held back, only the links that hold it are drawn: a line joins a
run that is not done to the runs it holds back. Once none holds a run back, every link is drawn faint. Links another link
already implies are never drawn. A link to the next column is one curve. A link that skips columns curves into the lane
in the gap under its upper row, below that row's dots and above the next row's numbers, runs along it and curves out to
its run, crossing a row only between columns; no link passes through a number, nor within 7px of a dot it does not
join. Pointing at a run's row (hover or focus) or keeping it (click, Enter or Space) lights that run's dot and the links
drawn to and from it, and the other links dim; Esc lets go. A paused or stopped run shows the row's
dot, not the hollow ring of a run not started. A run the Verifier adds (a fix run or a change run) builds on the last run
before it and stands right of it; a change run or an extra run added from the chat card or a run's stop builds on
nothing yet, has no link drawn into it, and still stands right of the last run before it, never in the first column. A
follow-up starts from the feature base and keeps its place. Nothing moves
but the existing pulse of a working run. The drawing fits its card's width at any size, so every run is visible at
once with no sideways scroll: the columns move closer together on a narrow card (never further apart than on a wide
one), and the rule above about links holds while columns stand 28px apart or more. When numbers would touch, only every
2nd, 5th or 10th (and so on) is drawn; the first, last and current run always keep their number. Each point names its run
and state, the word its row shows, in its tooltip and for a screen reader, which reads the drawing as the group "Run order".
The drawing is never on the Chat card or the Runs sidebar.

### Off

Some parts follow the marker and stay with the feature; the rest follow the flag as it is now.

**The flag, read live.** While it is on, these apply to every sliced feature, also for a feature with no marker: a run
waits only for the runs it builds on, so an independent run starts while an earlier one is stopped, failed, waiting
or paused (one run of a feature at a time), an answer or a resume held for its turn waits until no other run is going and held answers go on one at a time, lowest run first, and among
the free runs a change run starts first, then the lowest run number; a run starts from the feature's latest finished run and, on a marked feature, merges in every run it builds on that this branch lacks; a resumed run first merges the
latest finished work (on a marked feature, every finished run it lacks, whatever its base, and it records the branch it now
builds on as its base, and on a clash it stays paused); a run that waited at a stop takes in every finished run it lacks, whatever its base, before its answer goes on; a finished feature's figures are recorded on this machine; and one PR ships the latest finished
run's branch, or is refused with `HEAD_MISSING_WORK` when that branch does not hold every run's work.

**A feature with the marker, flag off.** It keeps its one card, its Care and the Care row on its Ship card, its run
stops, the stacked-only Ship and the marks that block it. It loses what the flag drives:

- no Verifier check starts, neither when a run finishes nor from **Resume** (a stopped or failed check offers none), and
  no check's result is recorded. A feature with no check is ready once its runs are done, so its Ship opens with no
  Verifier check, and a commit after a clean check is not checked. A check already open, or with a gap, keeps Ship at `NOT_READY`. If the check, or the last run for its
  gap, finished while the flag was off, turning the flag on again starts nothing by itself: ten minutes after that run's
  last write the card reads "Stopped", never while Worca is still committing or cleaning up after a run, and its
  **Resume** starts a fresh check. A check that had stopped or failed offers **Resume** at once;
- no figures are recorded, so there is no new Care outcome;
- a requirement owned by no run and confirmed by no person does not block Ship, and a re-plan pressed with the flag off
  carries no requirements;
- the Runs list group row, what a run owns and starts from, a stopped run's head and link, and the feature page's
  Requirements tab, Care line, one-line rows and head button go back to the classic ones;
- the words go back to "Requirements" and "Start requirements" (the tab, the step, its counts and the first step's
  button); lines saved while it was on keep their words.

**Every feature, flag off.** A run started with the flag off gets no marker, except one that re-plans a marked feature.
Existing features continue by the linear chain (each run after the one before it), no figures are recorded, figures
already recorded are kept and stay readable, and nothing is migrated. One PR ships the last run's branch of an unmarked
feature: one whose runs went out of order while the flag was on is not checked, so ship it as one PR per run.

The Requirements page is not changed, on or off.

## Limits

- Workspace runs are not sliced, and their checklists are not merged: a shaped
  workspace run gets a plain plan.
- A workspace run's `pr.open` applies to every member whose branch has commits; `pr.slices` does not apply.
- A manual **Ship as one PR** of a re-planned feature still starts from the last run's base; only the automatic one
  uses the feature's first base.
- Worca does not retarget a stacked PR when an earlier one merges. Use
  "Automatically delete head branches" on GitHub; automatic retargeting is a
  follow-up.
- Cancel the rest does not stop a slice that is already starting. Stop it from its
  own card.
- Slices run at the default effort, like any scheduled run; the effort of the run
  that was sliced is not carried to them.
