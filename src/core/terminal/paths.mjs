import { join } from 'node:path';

export const terminalPidFile = (home) => join(home, 'terminal', 'live.json');
export const zshDotDir = (home) => join(home, 'terminal', 'zsh');
export const branchWorktreeRoot = (home) => join(home, 'terminal', 'worktrees');
