import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs';
import path from 'node:path';
import { DRY_RUN_ENV } from './ui-update.mjs';
import { runNpm } from './npm-command.mjs';
import { envOptIn } from './model-env.mjs';

const execFileP = promisify(execFile);

export const UPDATE_MESSAGES = Object.freeze({
  shared: 'Updates are turned off on a shared install. Whoever runs this Worca updates it.',
  agent: 'An agent cannot update Worca. Open Worca in your browser to update it.',
  source: 'Run from a git checkout: update with git pull, then worca ui restart.',
  'not-supervised': 'This Worca was not started with worca ui, so it cannot restart itself. Update from a terminal:',
  'not-npm-global': 'This Worca was not installed with npm install -g (pnpm, volta or npx), so it cannot update itself. Update from a terminal:',
  'not-writable': "npm's global folder is not writable without sudo, so Worca cannot update itself. Update from a terminal:",
  'npm-missing': 'npm was not found, so Worca cannot update itself. Update from a terminal:',
  mock: 'Updates are off in mock mode.',
  desktop: 'This is the Worca desktop app, so it cannot update itself. Download and install a newer build of the app to update.',
});

export const DESKTOP_ENV = 'WORCA_DESKTOP';
export function isDesktopBuild(env = process.env) {
  return envOptIn(DESKTOP_ENV, env);
}

const CLOSED_OUTPUT = new Set(['EPIPE', 'ERR_STREAM_DESTROYED']);

export function ignoreClosedDesktopOutput({ env = process.env, streams = [process.stdout, process.stderr] } = {}) {
  if (!isDesktopBuild(env)) return false;
  for (const s of streams) s.on('error', (err) => { if (!CLOSED_OUTPUT.has(err && err.code)) throw err; });
  return true;
}

export function isSharedInstall({ deployment, env = process.env }) {
  return deployment !== 'local' || !!String(env.WORCA_IDENTITY_HEADER || '').trim();
}

const refuse = (reason, extra = '') => ({ canUpdate: false, reason, message: extra ? `${UPDATE_MESSAGES[reason].replace(/ is not writable/, ` (${extra}) is not writable`)}` : UPDATE_MESSAGES[reason], dryRun: false });

export function updateEligibility({ deployment, env = process.env, sourceBuild, supervised, npm, mock }) {
  if (isSharedInstall({ deployment, env })) return refuse('shared');
  if (sourceBuild) return refuse('source');
  if (isDesktopBuild(env)) return refuse('desktop');
  if (!supervised) return refuse('not-supervised');
  if (envOptIn(DRY_RUN_ENV, env)) return { canUpdate: true, reason: null, message: '', dryRun: true };
  if (mock) return refuse('mock');
  if (!npm || !npm.root) return refuse('npm-missing');
  if (!npm.underRoot) return refuse('not-npm-global');
  if (!npm.writable) return refuse('not-writable', (npm.unwritable || []).join(', '));
  return { canUpdate: true, reason: null, message: '', dryRun: false };
}

export async function probeNpmGlobal({ packageRoot, exec = execFileP, platform = process.platform, fsx = fs, env = process.env, execPath = process.execPath } = {}) {
  const opts = { windowsHide: true, timeout: 15_000 };
  const npm = (args) => runNpm(exec, args, opts, { platform, env, execPath, exists: (f) => fsx.existsSync(f) });
  let root; let prefix;
  try {
    const [r, p] = await Promise.all([npm(['root', '-g']), npm(['prefix', '-g'])]);
    root = String(r.stdout || '').trim(); prefix = String(p.stdout || '').trim();
  } catch { return { root: null }; }
  if (!root) return { root: null };
  const P = platform === 'win32' ? path.win32 : path.posix;
  const real = (p) => { try { return fsx.realpathSync(p); } catch { return p; } };
  const norm = (p) => (platform === 'win32' ? p.toLowerCase() : p);
  const realRoot = real(root);
  const onDisk = (p) => { try { return fsx.realpathSync.native(p); } catch { return p; } };
  const underRoot = norm(onDisk(packageRoot)) === norm(P.join(onDisk(root), '@worca', 'app'));
  const binDir = platform === 'win32' ? prefix : P.join(prefix, 'bin');
  const dirs = [realRoot, P.join(realRoot, '@worca'), binDir].filter(Boolean);
  const unwritable = dirs.filter((d) => {
    try { fsx.accessSync(d, fsx.constants.W_OK); return false; } catch (e) { return e.code !== 'ENOENT'; }
  });
  return { root: realRoot, prefix, underRoot, writable: unwritable.length === 0, unwritable };
}
