---
name: git-pathspec-traps
description: Read before you hand file names or excludes to git (add, rm --cached, diff, clean, ls-tree), or move a branch that is open in a person's folder forward or back
paths: src/core/secret-paths.mjs, src/core/worktree.mjs, src/core/run-teardown.mjs, src/core/run-harness.mjs, src/core/run-only-files.mjs, src/core/git-sync.mjs, src/core/tasks/put-in.mjs, src/core/tasks/open-changes.mjs
updated: 2026-12-28T11:07:55.012Z
author: Denislav Prinov
---
Probed with git on macOS.

- **On a Mac git respells accents in its arguments** (`core.precomposeunicode`): a name stored decomposed in a commit (e + U+0301) comes back
  so from `ls-tree -z`, but as `:(exclude,literal)<name>` it is composed first and matches nothing. `git rm --cached` then takes out the very
  file the exclude should keep, exit 0. Run index-only commands that get such names with `-c core.precomposeunicode=false`. A test
  fixture needs `git update-index --index-info` (a file on disk is composed by `git add`).
- **`git add` fails on an exclude below an ignored folder** (exit 1, a hint about `-f`); `diff`, `rm --cached` and `clean` take it. So add
  with the mark alone, then take out again.
- **`git add -A -- <mark>` ends with 128 when nothing matches**, also when the only match was already taken out by `git rm`: ask `ls-files -co
  --exclude-standard -z` first. One file it cannot read makes it stage nothing at all; `git add -u -- <mark>` still stages the tracked ones.
- **In a sparse checkout `git add -A -- <mark>` and `git add -u -- <mark>` both end with 1** when every match lies outside the cone, while
  `ls-files -co` lists those files: "listed, so stage them" then refuses every commit of that project for good (a run's worktree inherits
  the cone). `--sparse` ends with 128. **The exit status says nothing about the files:** `add -u` (and plain `git add -A`) also ends with 0
  while a changed file outside the cone stays unstaged. So ask `git diff --name-only -z -- <mark>` AFTER the last try, and refuse only for
  names it still lists (it lists a file it cannot read too). Probe: `git sparse-checkout set src` with the marked file in `out/`.
  - A NEW file outside the cone makes plain `git add -A` end with 1 (open on `dev` too: such a run never commits). The mock agent writes
    `src/feature.mjs` and `test/feature.test.mjs`, so a mock run on a sparse project needs the cone `src test`, or it is red for this reason.
- **`:(exclude,literal)<file>` also covers everything below that name**: a file replaced by a folder hides the folder's new files too.
- **`git ls-tree` refuses `:(icase)`** ("pathspec magic not supported"): list the names and filter in JS.
- **The diff base of a run (`checkpointRefs[key]`) can be a synthetic merge commit** whose ref is dropped at teardown: after a `gc` it
  may be gone. Whoever stores its sha needs an answer for "git cannot read it" (`markedProjectFiles` adds HEAD's names).
- **Moving a branch that is open in a person's folder** (git 2.54): `git reset --keep <sha>` ends with 0, overwrites an IGNORED file the person made
  anew and drops what lies only in the index; `git merge --ff-only` overwrites ignored files too. Forward: `merge --ff-only --no-overwrite-ignore
  --no-autostash` (as `fastForwardTo` does). Back: `git checkout --no-overwrite-ignore -B <branch> <sha>`; both refuse, and the second keeps staged and
  index-only content.
- **An exclude does not take a file out of a private index:** with `GIT_INDEX_FILE` = a copy of the person's index, `git add -A -- . ':(exclude).env'`
  and `write-tree` still hold an `.env` that was staged before. Set such paths back to HEAD's entry (or remove them) before `write-tree`.
- **Joining a branch whose work was taken out of main erases that work, exit 0** (tried): its commits are already in main's history, so `merge-tree` or a
  merge of main into the branch takes only the revert. First commit the way from the take-out's after-state back to its before-state on the newest main,
  then join with that commit. The same holds for a stacked branch: reverting both needs the start of the LOWEST one, the upper one's start holds the lower work.
- **`merge-tree --write-tree` of a snapshot commit made on another branch's HEAD needs `--merge-base=<that HEAD>`** (git 2.40), else it brings that
  branch's commits along and calls a conflict clean.
- **`secretPathsFor(project)` with a registry row gives only the six built-in patterns** (rows have no `secretPaths`): pass
  `{ secretPaths: resolveSetting("secretPaths", { projectDir, projectKey }).value }`, as `src/core/exec-env/harness-exec.mjs` does.
- **`git update-index --remove -z --stdin` reads a name in three ways nobody expects** (git 2.54): a deleted file whose folder is a link by now ends the
  whole call with 128 ("beyond a symbolic link"), so hand deletions over with `--force-remove` first; a staged file outside a sparse cone is taken OUT of the
  index, exit 0, unless `--ignore-skip-worktree-entries` is given; a missing file is no error.
- **`git reset -q HEAD -- <name>` with `--literal-pathspecs` still covers a folder of that name**: a staged file `conf` that replaced the folder `conf/` brings all of
  `conf/…` back. Take a name HEAD does not have out with `update-index --force-remove`.
