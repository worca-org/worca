import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { useTempHome } from './helpers/temp-home.mjs';
import { tmpDir } from './helpers/tmp.mjs';
import { projectKey, projectStorePath, workspaceStorePath } from '../src/core/store.mjs';
import { workspaceKey } from '../src/core/workspaces.mjs';

const home = useTempHome(after);

test('the name a project and a workspace are stored under never changes', { skip: process.platform === 'win32' && 'the names are made from POSIX paths' }, async () => {
  const at = (name) => `/srv/no such place/${name}`;
  assert.deepEqual(['shop', 'Mein Büro & Café', '***'].map((name) => projectKey(at(name))), ['shop-f17ed719', 'mein-b-ro-caf-3505850e', 'project-07ec08d2']);
  for (const projectPaths of [[at('shop'), at('***')], [at('***'), at('shop')]]) assert.equal(workspaceKey({ name: 'Shop & Büro', projectPaths }), 'wks-shop-buro-a3427693');
  assert.equal(projectStorePath('shop-f17ed719'), join(home, '.worca-cc/store/shop-f17ed719'));
  assert.equal(workspaceStorePath('wks-shop-1'), join(home, '.worca-cc/store/workspaces/wks-shop-1'));

  const root = tmpDir('worca-names-');
  const [repo, worktree, link] = ['repo', 'worktree', 'link'].map((name) => join(root, name));
  mkdirSync(repo);
  const git = (...args) => execFileSync('git', ['-c', 'user.name=ada', '-c', 'user.email=ada@example.com', ...args], { cwd: repo, stdio: 'pipe' });
  const plain = (await import('../src/core/store.mjs?before-git')).projectKey(repo);
  git('init', '-q');
  git('commit', '-q', '--allow-empty', '-m', 'one');
  git('worktree', 'add', '-q', worktree);
  symlinkSync(repo, link);
  assert.match(plain, /^repo-/);
  assert.deepEqual([repo, worktree, link].map((dir) => projectKey(dir)), [plain, plain, plain]);
});
