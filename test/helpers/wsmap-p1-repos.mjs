import { spawnSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { templateRepo } from './git-dir.mjs';
import { tmpDir } from './tmp.mjs';

export function git(dir, ...args) {
  const r = spawnSync('git', args, { cwd: dir, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${r.stderr}`);
  return r.stdout.trim();
}

export async function writeFiles(dir, files) {
  for (const [rel, content] of Object.entries(files)) {
    const abs = join(dir, ...rel.split('/'));
    await mkdir(dirname(abs), { recursive: true });
    await writeFile(abs, content);
  }
}

export async function makeRepos(spec, { git: useGit = true } = {}) {
  const root = tmpDir('worca-cc-wsmap-');
  const members = [];
  for (const [key, files] of Object.entries(spec)) {
    const dir = join(root, key);
    if (useGit) {
      templateRepo(key, { commit: false, branch: 'main', user: true, into: dir });
      appendFileSync(join(dir, '.git', 'config'), '[commit]\n\tgpgsign = false\n');
    } else {
      await mkdir(dir, { recursive: true });
    }
    await writeFiles(dir, files);
    if (useGit) {
      git(dir, 'add', '-A');
      git(dir, 'commit', '-q', '--allow-empty', '-m', 'init');
    }
    members.push({ key, name: key, dir, projectDir: dir });
  }
  members.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  return { root, members, cleanup: () => rm(root, { recursive: true, force: true, maxRetries: 3 }) };
}
