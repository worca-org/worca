# The Runs list

The Runs list is where you find, sort and tidy your runs. Each row is one run, with its status dot and status line.
You can put runs in groups, ship a group with one **Create PR**, tag runs, act on several at once and archive the
ones you are done with. Most of it works from the keyboard.

The status line of a stopped run reads "Stopped" when a person stopped it and "Stopped by the reviewer" when a review
ended it. The line stays on one line (an ellipsis cuts it); hover it to see the whole line and the whole reason. A group
row shows its whole text and, when the reviewer stopped its run, the reason on hover.

**Where to find it:** the **Runs** tab beside **Chats** in the sidebar. A run opens beside the list. With the sidebar folded
to icons, and on tablets and phones, the list is on the Runs page; the Runs icon or tab opens it.

## Find the runs you want

The **View** menu at the top of the list sets what the list shows:

- **Show**: All, Needs you, Running, Waiting, Finished, Ready to ship or Archived, each with a count.
- **Group by**: Date, Project or None. This only arranges the list under headings; it is not the same as a group of
  runs (see below).
- **Started by** lists people when several of them share a Worca. Pick one, or **Everyone**.

When the list is filtered, a chip above it says so (for example `Finished · 4 of 12 runs`). Its **×** resets the view.
Worca remembers your View in this browser.

## Groups

A group puts related runs under one row, so you can follow them together. Open a row's **⋯** menu and choose
**Add to group…** (Advanced and up, see [UI levels](ui-levels.md)). Find a group, or type a name and pick
**Create "…"**. **New group…** at the top opens a dialog with a name. A run joins one group at a time. Adding it to
another moves it, and the toast has an **Undo**. **Remove from group** in the run's **⋯** takes it out again.

Click a group's row to open its page, with its runs and their combined status. Worca's own groups, such as a
Run-after chain and its runs, show up in the list the same way.

A [run sequence](run-sequences.md) shows the same way: its runs in order, the waiting ones too. A waiting run reads
"starts after run N" and opens the sequence's page. Its **⋯** has no **Start now** or **Cancel**, and a run of a
sequence never joins or leaves a group: the sequence starts, retries and skips its runs itself, and it opens its own
pull request unless it is set to none. **Create PR** shows on its page only when it will not open one.

### Create PR for a group

A group whose runs have finished has **Create PR** on its page, on the status line. Once there are
pull requests, it becomes **View PR** or **View PRs ▾**. The dialog's **Pull requests** choice is:

- **One**: a single pull request for the whole group. For your own groups, Worca checks first that the runs combine,
  and it makes a new branch that joins their branches. **One** is greyed, with the reason, when a run already has a
  PR. In a Run-after chain it is also greyed when a run does not start from the previous run's branch; in your own
  groups, when the group has one run ("A group of one run ships as its own PR"), while Worca checks whether the runs
  combine, or when that check says they don't.
- **N separate** (or **N stacked** for a chain): one pull request per run.

For a run sequence, **One** is the branch of the last run that kept one, into the sequence's source branch. Runs that kept
no branch, and skipped runs, get no pull request and are not counted. The fork / loose greying does not apply.

Under **One** you write the title and description. With several PRs, each takes its own run's summary. The button
reads **Create PR**, or **Create 3 PRs** for three.

## Tags

A tag with a key, such as `client:acme`, shows on a run's tag line and allocates cost. A free tag is one word such as `hotfix` or
`needs demo`, shown as a chip after a run's title. Free tags are an experimental feature, so turn on **Free tags** in Settings › Labs
first (see [Feature flags](feature-flags.md)); tags with a key need no flag.

- To tag runs with free tags, select them and click **Tag** in the bar below the list. Tick the tags to add or remove, or type
  a new word and pick **Create "…"**.
- To filter the list, choose **View › Tags**: the keys come first, each with its values, then the free tags. Tick a key for any value, or a value
  for that one. A run must match every key you chose (any of its chosen values), and any of the chosen free tags. You can also search for a free
  tag in the top search bar and pick **Runs tagged …**. A chip row appears above the list; click a chip's **×** to drop it.
- Settings › Tags › Free tags lists the words in use and lets you rename, merge or delete one.

## Select several runs

Choose **Select** in the View menu, or hold Ctrl (⌘ on a Mac) and click a row. **Shift**-click adds every row between
the last one you picked and this one. A checkbox appears on each row, and **Select all** ticks every row you can see.

A bar at the bottom shows `3 selected` and one button per action: **Tag**, **Group**, **Stop**, **Archive** and **Delete**. All but **Tag** show the number of
runs they apply to. **Group** and **Delete** need Advanced and up, and
**Tag** needs the flag above. A run an action can't apply to is skipped, and a note names it. For
example, you can't stop a run that already finished. **Cancel** ends the selection.

Archiving or deleting several runs can take a few seconds, because each run's worktree and local branch are removed. While
that runs, the bar says so (`Archiving 3 runs…`) and its buttons wait until it's done. Archive or Stop picked
elsewhere in the meantime waits too, and a note says why.

## Archive

**Archive** moves a finished run out of the list without deleting it. Pick it in the row's **⋯** menu, the bar or with
**E**. The toast says `Archived 2 runs` and offers **Undo**. Worca asks first in four cases, and the confirm opens
on **Cancel**:
- a run was interrupted and could still resume: it can't be resumed afterwards;
- a run in a Folder project has changes you didn't apply to your folder: they are deleted for good;
- a run with No project has files that are only in its own folder, because Worca stopped before it could save them with
  the run: they are deleted for good;
- a run in a Git project has changes that were never committed, because Worca stopped before it could commit them: they
  are deleted for good. Worca finds these only when the run is about to go, so the bar and **E** archive the other runs
  first and then ask once about all such runs.

That last question also names a run that would lose more than the first confirm named: it ended after you were asked, or it has
both kinds of changes. Where git cannot tell whether a run has such changes, for example because Worca refuses the project's
git settings or because git may not open a folder of the checkout, it asks too and says so. The question names every run; the
toast after it names three of those you keep.

The toast also names what Worca left in place, on the run's own page too, such as a branch that has moved since, or that
another run works on or is going to use. For many runs at once it names only a few. The run's record holds it for every
run: no page shows that record, but `GET /api/history/<project key>/<run id>` gives it (for a workspace run
`GET /api/workspaces/<workspace id>/runs/<run id>`), as `auditMarkdown`.

A branch also stays when its last commit is on no other branch and Worca cannot tell whether a person made some of the
commits on it. That can be so when:
- a commit came after the run had ended, or while it was paused;
- the run was interrupted, for example by a crash, after its agent had made a commit, and has not ended since;
- the run is paused, and works on a branch that was there before it;
- the branch was there before the run, and the run changed nothing on it;
- an older Worca ran it, and did not note where it left the branch.

Delete such a branch yourself when nothing needs it.

When a run ends with new commits on its branch, everything there counts as the run's: also a commit that you made while it
worked or was interrupted, or before it began. Only a commit that came while the run was paused keeps the branch then too,
unless an older Worca had paused it. When a run pauses on a branch that it made, what is on it then can count as the run's
too: a commit that you made while it worked, and one from before the run, on the branch that it started from. So put commits
that you want to keep on a branch of your own.

If you miss a commit after an archive, open the run under **Show › Archived** and choose **Restore**. The question names each
local branch that the archive deleted, or was deleting when Worca stopped, and the commit it was at. So does the run's record.
`git branch <a new name> <that commit>`, run in the project's folder, brings the commits back, for as long as git keeps them.
After **Delete**, only the server's log names them.

**For scripts.** `DELETE /api/runs/<run id>?projectKey=<key>` archives a run. When the run has work that would be lost, it
answers 409 with `{ "error", "code": "UNAPPLIED_CHANGES", "lost" }` and nothing is removed. `lost` names the kinds:
`unapplied` (changes of a Folder project, or files that are only in the run's own folder) and `uncommitted` (changes in a
checkout). Send it again with `&unapplied=1`, `&uncommitted=1` or both to let them go. `POST /api/runs/bulk` answers 200 and
lists such a run under `skipped`, with its `lost`; its body takes the run ids you agree to in the lists `unapplied` and
`uncommitted`.

Worca never deletes a checkout, a Folder copy or files that were out of its sight when you archived the run, for example
because you had moved them or their disk was not there. If they come back, they stay in the run's folder until you choose
**Restore**. Then you can discard the checkout, or apply or discard the changes of the copy.

You can archive or delete any number of runs at once. If the connection breaks halfway, the toast says how many went and
how many may not have; those stay selected.

**Undo** brings back the run in the list, not its files. The local branch and the checkout of a run in a Git project stay
removed too; its remote branch and pull request are never touched.

To see archived runs, choose **Show › Archived** in the View menu. There **Restore** (or **E**) brings a run back.
**Delete** is a different, permanent action (Advanced and up): it removes the run's record, files and local branches, and
its confirm opens on **Cancel**.

## Keyboard shortcuts

Press **?** on the Runs page, or choose **View › Keyboard shortcuts**, to see the sheet. Ctrl is ⌘ on a Mac.

| Key | What it does |
| --- | --- |
| **↑** **↓** or **J** **K** | Move between rows |
| **Enter** | Open the run |
| **→** / **←** | Unfold / fold a group |
| **.** | Open the row's **⋯** menu |
| **S** | Stop the run, or the selected runs |
| **E** | Archive or restore the run, or the selected runs |
| **G** | **Add to group…** (Advanced and up) |
| **Shift+G** | **Remove from group** (Advanced and up) |
| **Backspace** | **Delete** (Advanced and up) |
| **Space** | Select or unselect the row |
| **Shift+↑** **Shift+↓** | Extend the selection |
| **Ctrl+A** | Select all |
| **Esc** | Clear the selection |
| **Ctrl+K** | Search or ask |
| **?** | Open the shortcuts sheet |

With rows selected, **S**, **E** and **G** act on the whole selection.

## Related

- [Runs](runs.md): what a run does and what you can do on its page.
- [UI levels](ui-levels.md): which controls show at Simple, Advanced and Expert.
- [Feature flags](feature-flags.md): turning on Free tags.
