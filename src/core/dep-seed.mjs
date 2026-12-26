import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { guardedGitEnvSync } from './git-guard.mjs';
import { readRegularBytesSync } from './regular-file.mjs';
import { redactHead } from './ask/redact.mjs';

const run = promisify(execFile);
const LOCKFILES = ['package-lock.json', 'npm-shrinkwrap.json', 'yarn.lock', 'pnpm-lock.yaml', 'bun.lock', 'bun.lockb'];
const CLONE_TIMEOUT_MS = 120_000;

const readOrNull = (file) => { try { return readRegularBytesSync(file, { follow: true }); } catch { return null; } };

export function seedRefusal(projectDir, worktreeDir) {
  if (process.platform === 'win32') return 'not on Windows';
  if (!existsSync(join(projectDir, 'node_modules'))) return 'the project has no node_modules';
  if (existsSync(join(worktreeDir, 'node_modules'))) return 'the checkout already has node_modules';
  if (!existsSync(join(worktreeDir, 'package.json'))) return 'the checkout has no package.json';
  let locks = 0;
  for (const name of LOCKFILES) {
    const a = readOrNull(join(projectDir, name));
    const b = readOrNull(join(worktreeDir, name));
    if (!a && !b) continue;
    if (!a || !b || !a.equals(b)) return `${name} differs from the project's`;
    locks++;
  }
  return locks ? null : 'no lockfile';
}

export async function seedNodeModules({ projectDir, worktreeDir }) {
  const refusal = seedRefusal(projectDir, worktreeDir);
  if (refusal) return { seeded: false, reason: refusal };
  try {
    await run('git', ['check-ignore', '-q', 'node_modules/'], { cwd: worktreeDir, env: guardedGitEnvSync(worktreeDir), timeout: 10_000 });
  } catch {
    return { seeded: false, reason: 'the checkout does not ignore node_modules' };
  }
  const t0 = Date.now();
  const src = join(projectDir, 'node_modules');
  const dst = join(worktreeDir, 'node_modules');
  const attempt = async (args) => {
    try { await run('cp', args, { timeout: CLONE_TIMEOUT_MS, maxBuffer: 1024 * 1024 }); return null; }
    // Why: Half a tree would look installed, and the plain copy below would nest inside it.
    catch (err) { await rm(dst, { recursive: true, force: true }).catch(() => {}); return err; }
  };
  let err = await attempt(process.platform === 'darwin' ? ['-c', '-R', src, dst] : ['-R', '--reflink=auto', src, dst]);
  if (err && process.platform === 'darwin') err = await attempt(['-R', src, dst]);
  if (err) return { seeded: false, reason: `cp failed: ${redactHead(String(err?.stderr || '').trim() || err?.message || err, 200)}` };
  return { seeded: true, ms: Date.now() - t0 };
}
