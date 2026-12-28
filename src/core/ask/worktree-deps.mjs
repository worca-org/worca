import {
  openAskWorktree, listAskWorktrees, getAskWorktree, removeAskWorktree,
  noteWorktreeNavigation,
} from './worktrees.mjs';
import { runGitCapture } from '../worktree.mjs';
import { validateGitArgs } from './git-allowlist.mjs';

export function defaultWorktreeDeps({ threadId }) {
  return {
    worktrees: {
      open: (input) => openAskWorktree({ ...input, threadId }),
      list: () => listAskWorktrees(threadId),
      get: (wtId) => getAskWorktree(threadId, wtId),
      remove: (wtId) => removeAskWorktree({ threadId, wtId }),
      noteNav: (wtId, patch) => noteWorktreeNavigation(threadId, wtId, patch),
      runGit: (cwd, args, opts) => runGitCapture(cwd, args, opts),
      validateGitArgs,
    },
  };
}
