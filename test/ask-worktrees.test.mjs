import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import { rm, writeFile } from 'node:fs/promises';
import { existsSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { useTempHome } from './helpers/temp-home.mjs';
import { templateRepo } from './helpers/git-dir.mjs';
import { addProject } from '../src/core/projects.mjs';
import { createThread } from '../src/core/ask/store.mjs';
import { prepare, getDb, _resetForTests } from '../src/core/db.mjs';
import { ASK_LIMITS } from '../src/core/ask/limits.mjs';
import { endSession, insertSession } from '../src/core/terminal/store.mjs';
import { openAskWorktree, getAskWorktree, removeThreadWorktrees, sweepAskWorktrees, gitDirHold } from '../src/core/ask/worktrees.mjs';
import { runGitCapture } from '../src/core/worktree.mjs';
import { tmpDir } from './helpers/tmp.mjs';

useTempHome(after);

const realHome = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE };
const fakeHome = tmpDir('worca-cc-awt-home-');
before(() => { process.env.HOME = fakeHome; process.env.USERPROFILE = fakeHome; });
after(() => {
  for (const [k, v] of Object.entries(realHome)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  rmSync(fakeHome, { recursive: true, force: true });
});

const created = [];
after(() => Promise.all(created.map((d) => rm(d, { recursive: true, force: true }))));
const heldByOthers = (count) => Array.from({ length: count }, (_, i) => {
  const thread = createThread();
  const at = new Date().toISOString();
  prepare(`INSERT INTO ask_worktrees (id, thread_id, project_key, project_dir, ref, resolved_commit, worktree_dir, created_at, updated_at)
           VALUES (?, ?, 'p', '/nowhere', 'main', 'c', '/nowhere/wt', ?, ?)`).run(`wt_0000000${i}`, thread.id, at, at);
  return () => prepare('DELETE FROM ask_worktrees WHERE thread_id = ?').run(thread.id);
});
async function freshRepo() {
  const dir = templateRepo('awt', { branch: 'main', user: true, files: { 'README.md': '# hi\n' } });
  created.push(dir);
  const g = (args) => spawnSync('git', args, { cwd: dir });
  g(['checkout', '-qb', 'worca-cc/feat-00000001']);
  await writeFile(join(dir, 'feat.txt'), 'F\n');
  g(['add', '-A']); g(['commit', '-qm', 'feat']);
  g(['checkout', '-q', 'main']);
  return dir;
}

test('global cap: opening frees the oldest clean checkout of an idle chat; changed or recent ones are kept', async () => {
  const repo = await freshRepo();
  const p = (await addProject({ name: 'awt-free', path: repo })).find((x) => x.name === 'awt-free');
  const open = (tid) => openAskWorktree({ threadId: tid, projectKey: p.key, ref: 'main' });
  const idleFor = (wt, minutesAgo) => {
    const ts = new Date(Date.now() - minutesAgo * 60_000).toISOString();
    prepare('UPDATE ask_worktrees SET updated_at = ? WHERE id = ?').run(ts, wt.worktreeId);
    prepare('UPDATE ask_threads SET updated_at = ? WHERE id = ?').run(ts, wt.threadId);
  };
  const threads = [];
  const wts = [];
  for (let i = 0; i < 4; i++) {
    const tt = createThread(); threads.push(tt);
    wts.push(await open(tt.id));
  }
  const release = heldByOthers(ASK_LIMITS.worktreesGlobal - wts.length);
  const [dirty, committed, oldest, newer] = wts;
  idleFor(dirty, 300);
  idleFor(committed, 250);
  idleFor(oldest, 200);
  idleFor(newer, 120);
  await writeFile(join(dirty.path, 'notes.txt'), 'mine\n');
  const commit = spawnSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'mine'], { cwd: committed.path, encoding: 'utf8' });
  assert.equal(commit.status, 0, commit.stderr);

  const t2 = createThread(); threads.push(t2);
  const got = await open(t2.id);
  assert.ok(got && existsSync(got.path), 'the open succeeds at the cap');
  assert.equal(getAskWorktree(oldest.threadId, oldest.worktreeId), null, 'the oldest clean idle checkout was freed');
  assert.ok(!existsSync(oldest.path));
  assert.ok(existsSync(join(dirty.path, 'notes.txt')), 'a checkout with changes is never freed');
  assert.ok(getAskWorktree(committed.threadId, committed.worktreeId) && existsSync(committed.path), 'a checkout with a commit on no branch is never freed');
  assert.ok(getAskWorktree(newer.threadId, newer.worktreeId), 'only one is freed per open');

  const t3 = createThread(); threads.push(t3);
  await open(t3.id);
  assert.equal(getAskWorktree(newer.threadId, newer.worktreeId), null);
  const t4 = createThread(); threads.push(t4);
  await assert.rejects(() => open(t4.id), { name: 'AskWorktreeError' });
  assert.ok(existsSync(join(dirty.path, 'notes.txt')));
  assert.ok(existsSync(committed.path));

  for (const drop of release) drop();
  for (const tt of threads) await removeThreadWorktrees(tt.id);
});

test('global cap: a checkout is kept when git settings hide its work, its chat woke during the check, or a terminal is open in it', async () => {
  const repo = await freshRepo();
  const p = (await addProject({ name: 'awt-keep', path: repo })).find((x) => x.name === 'awt-keep');
  const g = (cwd, ...args) => {
    const r = spawnSync('git', ['-c', 'protocol.file.allow=always', '-c', 'user.email=t@t', '-c', 'user.name=t', ...args], { cwd, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
  };
  const lib = await freshRepo();
  g(repo, 'checkout', '-qb', 'with-sub');
  g(repo, 'submodule', '--quiet', 'add', lib, 'lib');
  g(repo, 'config', '-f', '.gitmodules', 'submodule.lib.ignore', 'all');
  g(repo, 'add', '-A');
  g(repo, 'commit', '-qm', 'lib');
  g(repo, 'checkout', '-q', 'main');
  const threads = [];
  const open = (ref = 'main') => { const t = createThread(); threads.push(t); return openAskWorktree({ threadId: t.id, projectKey: p.key, ref }); };
  const idle = (wt) => {
    const ts = new Date(Date.now() - 200 * 60_000).toISOString();
    prepare('UPDATE ask_worktrees SET updated_at = ? WHERE id = ?').run(ts, wt.worktreeId);
    prepare('UPDATE ask_threads SET updated_at = ? WHERE id = ?').run(ts, wt.threadId);
  };
  const wts = [await open('with-sub'), await open('with-sub')];
  while (wts.length < 6) wts.push(await open());
  const release = heldByOthers(ASK_LIMITS.worktreesGlobal - wts.length);
  const [sub, linked, hidden, left, woken, term] = wts;
  const refused = async (wt, why, during = () => {}) => {
    idle(wt);
    const p2 = open();
    during();
    await assert.rejects(p2, { name: 'AskWorktreeError' }, why);
    assert.ok(existsSync(wt.path) && getAskWorktree(wt.threadId, wt.worktreeId), why);
    prepare('UPDATE ask_threads SET updated_at = ? WHERE id = ?').run(new Date().toISOString(), wt.threadId);
  };

  g(sub.path, 'submodule', '--quiet', 'update', '--init');
  await writeFile(join(sub.path, 'lib', 'README.md'), 'edited\n');
  await refused(sub, 'an edit inside a submodule');

  g(lib, 'worktree', 'add', '-q', '--detach', join(linked.path, 'lib'));
  await writeFile(join(linked.path, 'lib', 'README.md'), 'edited\n');
  assert.equal(await gitDirHold((args) => runGitCapture(linked.path, args)), null, 'only the status check can keep it');
  await refused(linked, 'an edit inside a submodule folder that is a worktree of another repository');

  g(repo, 'config', 'status.showUntrackedFiles', 'no');
  await writeFile(join(hidden.path, 'notes.txt'), 'mine\n');
  await refused(hidden, 'a new file with status.showUntrackedFiles=no');

  g(left.path, 'commit', '-q', '--allow-empty', '-m', 'mine');
  g(left.path, 'checkout', '-q', '--detach', 'main');
  await refused(left, 'a commit left behind by switching away');

  await refused(woken, 'the chat woke during the check', () => {
    prepare('UPDATE ask_threads SET updated_at = ? WHERE id = ?').run(new Date().toISOString(), woken.threadId);
  });

  const typed = term.path.toUpperCase();
  insertSession({ id: 'ts_keep', scope: 'project', cwd: existsSync(typed) ? typed : term.path, shell: 'sh', shellKind: 'posix', mode: 'pty', status: 'running', createdAt: new Date().toISOString() });
  await refused(term, 'an open terminal');
  endSession('ts_keep', { status: 'closed' });
  idle(term);
  await open();
  assert.ok(!existsSync(term.path));

  for (const drop of release) drop();
  for (const tt of threads) await removeThreadWorktrees(tt.id);
});

test('sweep: an unreadable registry skips everything — never guess-delete (three-state doctrine)', async () => {
  const repo = await freshRepo();
  const p = (await addProject({ name: 'awt-throw', path: repo })).find((x) => x.name === 'awt-throw');
  const t = createThread();
  const wt = await openAskWorktree({ threadId: t.id, projectKey: p.key, ref: 'main' });
  getDb().exec('DROP TABLE ask_worktrees');
  const logged = [];
  const r = await sweepAskWorktrees({ log: (lvl, msg) => logged.push(`${lvl}:${msg}`) });
  assert.equal(r.failed, 1, 'the failure is counted, not swallowed');
  assert.equal(r.removedDirs, 0, 'a DB failure must NOT read as "no rows => reclaim everything"');
  assert.equal(r.prunedRows, 0);
  assert.ok(existsSync(wt.path), 'the live checkout survived the unreadable registry');
  assert.ok(logged.some((l) => l.startsWith('warn:')), 'reported in the sweep summary');
  _resetForTests();
  getDb();
});
