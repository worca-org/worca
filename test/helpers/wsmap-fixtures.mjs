import { mkdir, writeFile, rm } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { spawnSync } from 'node:child_process';
import { templateRepo } from './git-dir.mjs';
import { tmpDir } from './tmp.mjs';

function git(cwd, args) {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${r.stderr}`);
  return r.stdout;
}

export async function makeWorkspace(spec, { prefix = 'worca-cc-wsmap-', remotes = {} } = {}) {
  const root = tmpDir(prefix);
  const members = [];
  for (const name of Object.keys(spec).sort()) {
    const dir = templateRepo(name, { commit: false, into: join(root, name) });
    for (const [rel, content] of Object.entries(spec[name])) {
      const abs = join(dir, ...rel.split('/'));
      await mkdir(dirname(abs), { recursive: true });
      await writeFile(abs, content);
    }
    if (remotes[name]) git(dir, ['remote', 'add', 'origin', remotes[name]]);
    members.push({ key: name, name, dir, projectDir: dir });
  }
  return { root, members, cleanup: () => rm(root, { recursive: true, force: true, maxRetries: 3 }) };
}
