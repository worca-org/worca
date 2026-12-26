import { writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

export const g = (cwd, ...args) => {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
};

export const GITCONFIG = '[user]\n\tname = t\n\temail = t@t\n[commit]\n\tgpgsign = false\n[init]\n\tdefaultBranch = dev\n';

let n = 0;
export function world(root, { feature = 'feat' } = {}) {
  const dir = join(root, `w${++n}`);
  mkdirSync(dir, { recursive: true });
  g(dir, 'init', '-q', '--bare', 'origin.git');
  g(dir, 'clone', '-q', join(dir, 'origin.git'), 'a');
  const a = join(dir, 'a');
  writeFileSync(join(a, 'f.txt'), 'one\n'); writeFileSync(join(a, 'g.txt'), 'g\n');
  g(a, 'add', '-A'); g(a, 'commit', '-qm', 'init'); g(a, 'push', '-q', 'origin', 'dev');
  g(a, 'branch', feature);
  g(dir, 'clone', '-q', join(dir, 'origin.git'), 'b');
  return { dir, a, b: join(dir, 'b'), feature };
}

export function teammatePush(w, file, text) {
  writeFileSync(join(w.b, file), text); g(w.b, 'commit', '-qam', `edit ${file}`); g(w.b, 'push', '-q', 'origin', 'dev');
}

export function commitOnFeat(w, file, text, branch = w.feature || 'feat') {
  const wt = join(w.dir, `wt${++n}`);
  g(w.a, 'worktree', 'add', '-q', wt, branch);
  writeFileSync(join(wt, file), text); g(wt, 'commit', '-qam', `feat ${file}`);
  g(w.a, 'worktree', 'remove', wt);
}

export function mergeBaseOnFeat(w, { resolve = () => 'resolved\n', markers = false, branch = w.feature || 'feat' } = {}) {
  const wt = join(w.dir, `wt${++n}`);
  g(w.a, 'worktree', 'add', '-q', wt, branch);
  g(w.a, 'fetch', '-q', 'origin');
  const r = spawnSync('git', ['merge', '--no-ff', '--no-edit', '-q', 'origin/dev'], { cwd: wt, encoding: 'utf8' });
  if (r.status !== 0) {
    const files = g(wt, 'diff', '--name-only', '--diff-filter=U').split('\n').filter(Boolean);
    for (const f of files) {
      if (!markers) writeFileSync(join(wt, f), resolve(f));
      g(wt, 'add', f);
    }
    g(wt, 'commit', '-q', '--no-edit');
  }
  g(w.a, 'worktree', 'remove', '--force', wt);
}
