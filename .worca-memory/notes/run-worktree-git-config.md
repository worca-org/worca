---
name: run-worktree-git-config
description: Read before a script or a shell loop makes scratch clones or test repositories and sets user.name, user.email or any other git config in them
updated: 2026-12-27T00:30:13.785Z
author: Denislav Prinov
---
**`git config <key> <value>` in a run worktree writes the person's REAL repository** (`<project>/.git/config` is shared by all worktrees). It
happened on 2026-12-27: a zsh loop built a refspec from `$b:refs/…` (`:r` is a zsh modifier), the clone failed, `cd <clone>` failed, and the
`git config user.email a@b` behind a `;` ran in the worktree. Every later commit of the person and of other runs there would have had
that name.

- Never call `git config` for a scratch repository. Give the identity by environment (`GIT_AUTHOR_NAME/EMAIL`, `GIT_COMMITTER_NAME/EMAIL`) or
  `git -C <clone> -c user.name=…`.
- Write such loops as a `bash` script file, with `cd <clone> || exit` and `"${b}:refs/…"`, never inline in zsh.
- After it: `git config --show-scope --get-all user.email` in the worktree must print only `global`. To undo, `--local --unset` each value you
  wrote, then look for commits made meanwhile: `git log --all --reflog --author=<wrong mail>`.
