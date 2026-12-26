import { execFileSync } from 'node:child_process';

const LARGEST_ANSWER = 1 << 30;

export function git(folder, args, options = {}) {
  return execFileSync('git', args, { cwd: folder, encoding: 'utf8', maxBuffer: LARGEST_ANSWER, stdio: 'pipe', ...options });
}

export const gitLine = (folder, args, options) => git(folder, args, options).trim();

export const gitNames = (folder, args) => git(folder, args).split('\0').filter(Boolean);
