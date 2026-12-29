# Memory

Worca's memory is two short lists of plain lines. **This project** holds what is true for one project, for example "Tests
need Docker: run `docker compose up -d` first." **Everywhere** holds what is true for every project of yours, for example
"Write commit messages in English." Every agent gets both lists at its start. A list holds at most 40 lines, and a line at
most 160 characters, so you can read all of it in a minute.

You add lines yourself, or you tell the chat to remember something. An agent that finds a line wrong corrects it. Once a
week a scan called [Hindsight](#hindsight) looks through the project's finished runs, corrects what is wrong and adds what
keeps coming back.

## Where to find it

- **This project:** open a project from the sidebar's **Projects** page and click its **Memory** tab. It shows both lists.
- **Everywhere:** **Settings › Memory**. Below the list stands a table of your projects, each with **Open**.
- **In the chat:** say "remember that…", "forget that…" or "what do you remember?" ([chat.md](chat.md#memory)).
- **On the command line:** `worca memory` ([below](#from-the-command-line)).

Both pages are there at every level ([ui-levels.md](ui-levels.md)).

## How a line gets in

- **You add it.** Click **Add memory**, type one line and press Enter. Escape leaves the field without a change.
- **You tell the chat.** It answers with a small card, "Remembered for shop", with **Undo** and **Everywhere instead**.
- **Hindsight adds it,** at most three lines per scan. Such a line has the tag **Hindsight** and says in how many runs it
  was seen.

An agent in a run cannot add a line. It can only correct one.

The number at the top of a list, such as "12 of 40", says how full it is. At 40 the list is full and **Add memory** is
off until you forget a line. In the chat, the card asks which line goes.

A line is refused when it is longer than 160 characters, stands in the list already, or looks like a key or password. An
agent may not put a link to a website into a line.

To change a line, click its pencil. To take it out, click its bin: the row says "Forgotten: …" with **Undo**. Worca keeps a
line you forgot out: no scan adds it again.

## Wrong lines

A wrong line does harm in every run, so an agent that finds one corrects it instead of working around it. It names the old
line, the new one and the reason in one sentence. You see it on the page:

- **Fixed:** the old text is struck through, with the reason, the agent and the date. **Change back** brings the old text
  back. From then on no agent may touch that line.
- **Removed:** nothing of the line was true any more, so an agent took it out. It stays in sight for 30 days with **Bring
  back**. Such a line is safe from agents after that, too.

An agent may correct lines of both lists, yours as well. A run stores its corrections after each step, and also when it is
paused, stopped or fails. The next step and the next run get the corrected line. A correction that was refused is one line
in the run's log, with the reason.

Some agents get the lines only to read: those that work in a sandbox (Docker or E2B), those in a
[locked-down step](models.md#locked-down-steps) and every helper. A helper tells the agent that started it what is wrong.

An agent may not write into the memory's files directly. The guardrail sets Normal and Strict refuse it. This does not hold
on Codex, for a command in a shell, in the set Permissive, or in a set of your own without that rule
([guardrails.md](guardrails.md)).

## Hindsight

Hindsight reads the finished runs of one project and asks two questions: is a line of this project wrong, and did the same
problem come back that one line would prevent? "Nothing to change" is the normal result.

### Start a scan

On the project's **Memory** tab, the card **Hindsight** has **Runs to scan** with 10, 20, 50 and 100. Click **Scan runs and
update memory**. The card shows the three steps while it works, and afterwards what it did, for example "Last scan,
Monday: 1 added, 2 corrected." **Open the run** leads to its report.

You can also start one from **New run** (pick the workflow Hindsight, Advanced level), in the chat ("scan my runs") or with
`worca hindsight`.

The number says how many finished runs it reads:

- The first scan of a project starts with 100 set, every later one with 50.
- A scan reads every run that finished since the last one, up to 100, also when you picked a smaller number. If that is
  fewer than your number, older runs fill it up.
- The first scan reads the newest runs up to your number. The older ones count as seen.
- The newest runs come first. When they hold too much for one scan, the report says how many did not fit. The next scan reads
  those, except after the first scan: there they count as seen. Of more than 100 new runs, the oldest count as seen too.

When no run finished since the last scan, no scan starts and nothing is spent. When the project's folder is missing, no scan
starts either.

While a scan is paused, no other scan starts, and one that was interrupted does not go on: resume or stop the paused one
first. A scan cannot be resumed once a newer scan has read the same runs, unless some of its lines are saved already. Such a
scan holds up nothing, and **Resume** stops it when it was paused.

### What it reads and what it may do

It reads the serious findings of reviews, why a run failed or was stopped, your answers to questions, your comments on
changes, and what you told a run while it worked. Keys and passwords are hidden first. It also gets both lists and the
lines you deleted. On Claude Code it has no shell and no web; the other programs hold that only in part
([models.md](models.md#locked-down-steps)). It writes no code, makes no branch and opens no pull request.

Worca checks its answer before anything changes:

- **Corrections come first.** Only lines of this project, never Everywhere. A line you changed back stays as it is.
- **At most three new lines.** Each needs proof from at least three different runs, one of them new since the last scan. A
  problem that was only ever found in plans is not enough.
- **A line you deleted stays out.**
- **Is the list full?** Then a new line can only take the place of one that Hindsight added itself. When your own lines
  fill the list, it can only correct.

What was not saved stands in the report under "Not saved", with the reason. If the answer cannot be read, the scan fails
and the memory stays as it was.

### Once a week

When a project has three finished runs, Worca makes one schedule for it: **Hindsight**, every Monday at 09:00, 50 runs. You
find it under **Schedules**, where you can change the time and the number, pause it or delete it. If it is the project's
first scan, it reads up to 100 runs. Worca does not make the schedule again after you deleted it. In a week without a
finished run nothing starts, and the row says "Last Monday: no new runs, nothing started"
([scheduled-runs.md](scheduled-runs.md#hindsight-once-a-week)).

The model comes from the role **Deep thinking** ([models.md](models.md#model-roles)).

Hindsight is a part of Worca. You cannot copy it, export it or use it in a sequence of runs.

## What agents get

The two lists stand at the start of each agent's instructions, in this order: Everywhere, then the project. In a run over a
workspace each project of it has its own part. When a line and the task disagree, the task wins. Empty lists add nothing.

The card **What agents get** on the project's **Memory** tab says how many lines and about how many tokens that is. **Show**
opens the text itself. On a run's page, **Run setup** in the **Task** tab has a row **Memory**, such as "12 lines, 1 fixed",
and its **Show** lists which lines each agent got ([runs.md](runs.md)).

| Who | Gets the lines |
|---|---|
| The agents of a run | yes, with every program |
| The chat | yes, with every message |
| Helpers of an agent or a chat on Claude Code, Codex, GitHub Copilot and OpenCode | yes |
| Helpers on Cursor, Antigravity, Goose and Qwen Code | no |
| Helpers that an agent starts while it is a helper of a shared session itself | no |
| The decider of [Away mode](away-mode.md) | yes |
| Script steps | no |
| Agents that write only their own outputs ([workflows.md](workflows.md)) | no |

Agents get the lines at their start; a very long session may lose them.

For a run without any of this, turn on **Run without memory** on the **New run** page or start it with `--no-memory`. Its
agents and its decider get no lines, and nothing is corrected. This helps when you want to compare a run with and without
memory.

## From the command line

```bash
worca memory                          # both lists, each line with its id
worca memory forget ab12              # take a line of this project out
worca memory back ab12                # bring it back, or change a corrected line back
worca memory forget ab12 --everywhere # the same for the list Everywhere
worca hindsight                       # asks how many runs, then scans
worca hindsight --scan-runs 20 --yes  # asks nothing
```

Outside the project's folder, add `--project <dir>`. `--json` gives the result as data. To scan on another day than Monday,
make a schedule of your own:

```bash
worca --workflow wf_hindsight --every "fri 18:00" --scan-runs 20
```

## The files on disk

The lists are plain files in `~/.worca-cc/memory/`: `everywhere.md` for all projects and `<projectKey>.md` for each project.
You may edit them with any editor.

```markdown
- Tests need Docker: run `docker compose up -d` first. <!-- ab12 you 2026-12-29 -->
```

- **A new line** begins with `- `. Write only the text. Worca adds the mark behind it the next time it changes the file.
  Behind a line there is room for that mark only: a comment of your own (`<!-- … -->`) at the end of a line is deleted then.
- **A changed line** counts as a new line of yours. Its earlier text and its tag are gone.
- **Headings and other text** stay in the file, but no agent gets them.
- **Not loaded** are lines after the 40th, lines over 160 characters, and lines that look like a key or password. They stay
  in the file, and the page says how many there are.

Beside each list lies a file with the same name and `.json`. It holds the earlier texts, the reasons, the runs behind a
line, which lines are safe from agents, and the last 200 lines that were taken out. Leave it to Worca. Without it every line
counts as yours, and nothing can be changed back. If it is damaged, the lines still reach the agents, but Worca refuses to
change the list until you repair or delete the file.

When you remove a project from Worca, its list stays on disk. Add the same folder again and its lines are back.

The files of a run stand in [storage.md](storage.md#layout).

## Routes

| Route | What it does |
|---|---|
| `GET /api/memory?project=<projectKey>` | both lists; without `project` only Everywhere, with the table of projects |
| `POST /api/memory/lines` | adds a line |
| `PATCH /api/memory/lines/:id` | changes a line |
| `DELETE /api/memory/lines/:id` | forgets a line |
| `POST /api/memory/lines/:id/back` | changes a line back, or brings it back |
| `POST /api/memory/scan` | starts Hindsight, with `project` and `scanRuns` |

The routes for lines take `where` (`project` or `everywhere`) and `project`. After a change every open page gets the event
`memory-changed`.

## What the first start deleted

Before this version Worca's memory was a set of note files: global notes, project notes and notes shared with a team. The
first start of this version deletes them for good. There is no copy.

- **Gone:** the note files with their history, the local copy of the team's notes, the counts of how often a note was
  loaded, and the copies of notes inside old runs and checkouts.
- **Stays:** everything else, such as projects, runs, chats, settings and the files of your repositories.
- **The branch `worca-memory`** on GitHub, where a team shared its notes, is not touched. When nobody uses it any more,
  remove it with `git push origin --delete worca-memory`.
- **What a team must know** belongs into the repository's `AGENTS.md` now, where every person and every agent reads it.
- **The workflow Memory defragment is gone,** with its schedules, its planned runs, its automations and its presets. If one
  of its schedules was active or paused, the **Schedules** page says so once, under **Needs you**. Those projects get
  Hindsight's weekly scan instead. A workflow of your own that holds the step is not changed, but it does not start until
  you take the step out.

A folder that could not be removed does not stop the start. `worca doctor` names it and tries again, and so does every start
of the server.

## Known limits

- Helpers on Cursor, Antigravity, Goose and Qwen Code get no lines.
- After a change to a list, the next message of an open chat costs more, once.
- An agent that is misled could change a right line. The page shows it, and one press brings it back.
- A correction is lost when its file holds more than 20 of them or more than 64 KB, or when the list stays busy until the
  run is over. The run's log says so.
- A correction made by a run in a terminal does not refresh a page that is already open.
- An edit by hand is lost when you save it in the same few milliseconds in which Worca replaces the file.
- When every change is answered with "The list is being written right now. Try again.", look at the disk first: a full one
  gives the same answer. When it has room, something else holds the lock. Delete `~/.worca-cc/memory/.lock`. No line is lost.
- Runs of a workspace belong to no single project, and Hindsight does not read them.
- Hindsight does not read runs under an older name of a project.
- A problem that comes back only once in many runs is not found after the first scan.
- A copy of Worca's code in a linked worktree, a run's folder or a temp folder does not open your real memory, but a second
  ordinary clone does. [storage.md](storage.md#which-copies-of-worca-may-open-your-data) has the full list.

## Related

- [chat.md](chat.md#memory): remember and forget in the chat.
- [scheduled-runs.md](scheduled-runs.md): the weekly scan and other schedules.
- [models.md](models.md): the model of a scan, and what each program can do.
- [storage.md](storage.md): where Worca keeps its data.
