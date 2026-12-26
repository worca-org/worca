---
name: run-engine-is-not-the-branch
description: Read when a run works on Worca's own repository and a plan or agent relies on a rule, role prompt or engine behaviour that the branch itself changed (worcatmp f
updated: 2026-12-26T22:24:19.287Z
author: Denislav Prinov
---

**The Worca that runs a pipeline is not the code in the run's checkout.** The server runs from another checkout, usually on `dev`, so a
change of an earlier, unmerged run is in the files you edit but not in the engine around you. Seen 2026-12-27 on "Fewer tests 2 of 2":

- The branch's `CLAUDE.md` and `agents/` said that `worcatmp` files never reach the commit. The running server did not know the word, and its
  teardown ran a plain `git add -A`: every working test left behind would have been committed.
- Two rule sets reach an agent at once: the OLD role prompt from the server ("write a failing test first") and the NEW `CLAUDE.md` of the
  branch ("at most three tests stay"). A plan that brings in many tests must name what stays and quote the owner's own sentence, or a
  reviewer who follows the new rule takes them out.

**Check:** `ps -o command= -p <server pid>`, its cwd with `lsof -a -p <server pid> -d cwd -Fn`, then `git log -1` and a `grep` for the new
word in that checkout's `src/` and `agents/`. Your own role prompt compared with `agents/<role>.md` of the branch shows it too.

**A diff pasted into a markdown file can lose its last empty context line**, and `git apply` then says "corrupt patch at line N" (3 of 17 in a
list of planted bugs). `git apply --recount` takes it, and `-R --recount` takes it back to the same bytes. Run `git apply --check` over every
patch of a plan before you call them good.
