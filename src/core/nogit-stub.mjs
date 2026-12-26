import { mkdirSync, readFileSync, writeFileSync, chmodSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { worcaHome } from './projects.mjs';
import { gitAvailable, currentGitState, GIT_MISSING } from './git-available.mjs';

export const NOGIT_STUB = `#!/bin/sh\necho "${GIT_MISSING.message}" >&2\nexit 127\n`;
let _platform = null;
const gitKnownMissing = () => !gitAvailable() && currentGitState().reason !== 'not-probed';

export function noGitBinDir(home = worcaHome()) { return join(home, 'nogit-bin'); }

export function ensureNoGitStub({ home, platform = _platform ?? process.platform, available = !gitKnownMissing() } = {}) {
  if (platform !== 'darwin' || available) return null;
  const dir = noGitBinDir(home ?? worcaHome());
  const file = join(dir, 'git');
  let same = false;
  try { same = readFileSync(file, 'utf8') === NOGIT_STUB && (process.platform === 'win32' || (statSync(file).mode & 0o111) === 0o111); } catch {}
  if (!same) {
    try {
      mkdirSync(dir, { recursive: true });
      writeFileSync(file, NOGIT_STUB);
      chmodSync(file, 0o755);
    } catch { return null; }
  }
  return dir;
}

export function withNoGitPath(env, { home, platform, available } = {}) {
  const dir = ensureNoGitStub({ home, platform, available });
  if (!dir) return env;
  const cur = env.PATH ?? env.Path ?? '';
  if (cur === dir || cur.startsWith(`${dir}:`)) return env;
  return { ...env, PATH: cur ? `${dir}:${cur}` : dir };
}

export const _testing = {
  setPlatform(p) { _platform = p ?? null; },
};
