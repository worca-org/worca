// test/git-record.test.mjs — recordGit() sees the git of this file and of the programs it starts, per repository, and nobody else's.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { gitDir } from './helpers/git-dir.mjs';
import { recordGit } from './helpers/git-record.mjs';
import { tmpDir } from './helpers/tmp.mjs';

const record = recordGit();
const worktree = () => join(tmpDir('git-record-'), 'wt');

test('a worktree and a branch made in a checkout are in its record, through a child program too', () => {
  const [mine, other] = [gitDir('mine'), gitDir('other')];
  assert.deepEqual(record.ranIn(mine).filter((c) => /worktree|branch/.test(c)), []);
  const [dir, elsewhere] = [worktree(), worktree()];
  execFileSync('git', ['worktree', 'add', '-q', '--detach', dir], { cwd: mine });
  execFileSync(process.execPath, ['-e', "require('node:child_process').execFileSync('git', ['branch', 'worca-cc/x'])"], { cwd: mine });
  execFileSync('git', ['worktree', 'add', '-q', '--detach', elsewhere], { cwd: other });
  const ran = record.ranIn(mine).filter((c) => /worktree|branch/.test(c));
  assert.deepEqual(ran, [`worktree add -q --detach ${dir}`, 'branch worca-cc/x']);
});

test('every checkout of the repository counts, and the record can be asked for from a folder inside one', () => {
  const [main, dir] = [gitDir('main'), worktree()];
  execFileSync('git', ['worktree', 'add', '-q', '--detach', dir], { cwd: main });
  const inside = join(dir, 'a', 'b');
  mkdirSync(inside, { recursive: true });
  execFileSync('git', ['branch', 'from-main'], { cwd: main });
  execFileSync('git', ['branch', 'from-inside'], { cwd: inside });
  for (const from of [main, dir, inside]) assert.deepEqual(record.ranIn(from).filter((c) => c.startsWith('branch')), ['branch from-main', 'branch from-inside'], from);
});

test('what another session does in the same checkout is not in the record', () => {
  const shared = gitDir('shared');
  const before = record.ranIn(shared);
  const { GIT_TRACE2_EVENT, ...theirs } = process.env;   // a session that was not started from here
  const dir = worktree();
  for (const args of [['worktree', 'add', '-q', '-b', 'theirs', dir], ['worktree', 'remove', dir], ['branch', '-D', 'theirs']]) execFileSync('git', args, { cwd: shared, env: theirs, stdio: 'ignore' });
  assert.deepEqual(record.ranIn(shared), before);
});
