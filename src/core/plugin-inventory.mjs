import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, rm } from 'node:fs/promises';
import { rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { repoCacheDir } from './plugin-repo.mjs';
import { buildInstallInventory } from './plugin-store.mjs';
import { findEscapingSymlinks } from './plugin-manifest.mjs';
import { gitAvailable } from './git-available.mjs';

const execFileP = promisify(execFile);
const defaultExec = (cmd, args, opts = {}) =>
  execFileP(cmd, args, {
    maxBuffer: 16 * 1024 * 1024, timeout: 120_000, killSignal: 'SIGKILL',
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0', ...(cmd === 'git' ? { LC_ALL: 'C' } : {}) }, ...opts,
  });

export async function inventoryFromCache(repoUrl, sha, subdir, { exec = defaultExec } = {}) {
  if (!gitAvailable()) return (await import('./git-free/plugin-repo.mjs')).inventoryHttps(repoUrl, sha, subdir);
  const tmp = await mkdtemp(join(tmpdir(), 'worca-cc-consent-'));
  try {
    const tar = join(tmp, 'x.tar');
    // Why: Without --, git takes a plugin folder named --output=x as an option and writes over a file where Worca runs.
    await exec('git', ['--git-dir', repoCacheDir(repoUrl), 'archive', '--format=tar', '-o', tar,
      ...(subdir ? [sha, '--', subdir] : [sha])]);
    // Why: GNU tar on Windows takes the colon of a C:\ path for a host name: give it only a relative name.
    await exec('tar', ['-xf', 'x.tar',
      ...(subdir ? ['--strip-components', String(subdir.split('/').length)] : [])], { cwd: tmp });
    await rm(tar, { force: true });
    // Why: A link that leaves the plugin would let a listed, not yet approved
    // plugin make this read any local file, or hang on a device.
    for (const rel of findEscapingSymlinks(tmp)) rmSync(join(tmp, rel), { force: true });
    const inv = buildInstallInventory(tmp);
    if (Array.isArray(inv.setupCommands)) {
      inv.setupCommands = inv.setupCommands.map((c) => String(c).split(tmp).join('<plugin-dir>'));
    }
    return inv;
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
}
