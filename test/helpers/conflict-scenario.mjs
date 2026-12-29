import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { tmpDir } from './tmp.mjs';
import { world, g, teammatePush, commitOnFeat } from './base-world.mjs';

export function conflictScenario(roots) {
  const root = tmpDir('pr-conflict-w'); roots.push(root);
  const w = world(root);
  commitOnFeat(w, 'f.txt', 'feat\n');
  teammatePush(w, 'f.txt', 'dev\n');
  g(w.a, 'push', '-q', 'origin', 'feat');
  const headSha = g(w.a, 'rev-parse', 'feat');
  g(w.a, 'push', '-q', 'origin', `${headSha}:refs/pull/7/head`);
  g(w.b, 'fetch', '-q', 'origin', 'feat');
  const baseSha = g(w.b, 'rev-parse', 'dev');
  const mergeCommit = () => {
    g(w.b, 'checkout', '-q', '-B', 'run', headSha);
    spawnSync('git', ['merge', '--no-ff', '--no-commit', baseSha], { cwd: w.b });
    writeFileSync(join(w.b, 'f.txt'), 'feat\ndev\n');
    g(w.b, 'add', '-A'); g(w.b, 'commit', '-qm', 'merge');
    const sha = g(w.b, 'rev-parse', 'HEAD');
    g(w.b, 'checkout', '-q', 'dev');
    return sha;
  };
  return { w, headSha, baseSha, mergeCommit, remoteFeat: () => g(w.a, 'ls-remote', 'origin', 'refs/heads/feat').split('\t')[0] };
}
