import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import { checkRows } from './helpers/rows.mjs';
import { chmod, rm, writeFile, mkdir } from 'node:fs/promises';
import { existsSync, mkdirSync, readdirSync, realpathSync, rmSync, symlinkSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { useTempHome } from './helpers/temp-home.mjs';
import { seedPipeline, seedWorkspacePipeline } from './helpers/db-seed.mjs';
import { templateRepo } from './helpers/git-dir.mjs';
import { addProject, worcaHome } from '../src/core/projects.mjs';
import { createThread, deleteThread } from '../src/core/ask/store.mjs';
import { prepare, getDb, _resetForTests } from '../src/core/db.mjs';
import { ASK_LIMITS } from '../src/core/ask/limits.mjs';
import { endSession, insertSession } from '../src/core/terminal/store.mjs';
import {
  openAskWorktree, listAskWorktrees, getAskWorktree, removeAskWorktree,
  removeThreadWorktrees, noteWorktreeNavigation, sweepAskWorktrees,
  worktreesDir, worktreeDirFor, AskWorktreeError, WT_ID_RE, gitDirHold,
} from '../src/core/ask/worktrees.mjs';
import { runGitCapture } from '../src/core/worktree.mjs';
import { _testing as gitSyncTesting } from '../src/core/git-sync.mjs';
import { _testing as gitInfo } from '../src/core/git-info.mjs';
import { tmpDir } from './helpers/tmp.mjs';
import { withDiskError } from './helpers/fs-gate.mjs';
import { withGitAnswering } from './helpers/git-off.mjs';
import { withEnv } from './helpers/with-env.mjs';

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

test('open/list/get/remove round trip; row shape; detached checkout on disk', async () => {
  const repo = await freshRepo();
  const p = (await addProject({ name: 'awt-one', path: repo })).find((x) => x.name === 'awt-one');
  const t = createThread();
  const wt = await openAskWorktree({ threadId: t.id, projectKey: p.key, ref: 'main' });
  assert.match(wt.worktreeId, WT_ID_RE);
  assert.equal(wt.projectKey, p.key);
  assert.equal(wt.ref, 'main');
  assert.match(wt.commit, /^[0-9a-f]{40}$/);
  assert.ok(wt.path.startsWith(worktreesDir(t.id)), 'placed under <askRoot>/<tid>/wt');
  assert.ok(existsSync(join(wt.path, 'README.md')));
  assert.deepEqual(listAskWorktrees(t.id).map((w) => w.worktreeId), [wt.worktreeId]);
  assert.equal(getAskWorktree(t.id, wt.worktreeId).path, wt.path);
  const out = await removeAskWorktree({ threadId: t.id, wtId: wt.worktreeId });
  assert.equal(out.ok, true);
  assert.ok(!existsSync(wt.path));
  assert.deepEqual(listAskWorktrees(t.id), []);
  await assert.rejects(() => removeAskWorktree({ threadId: t.id, wtId: wt.worktreeId }), AskWorktreeError);
});

test('a link in place of the chat\'s worktrees folder: no checkout is made behind it', { skip: process.platform === 'win32' && 'links' }, async () => {
  const repo = await freshRepo();
  const p = (await addProject({ name: 'awt-link', path: repo })).find((x) => x.name === 'awt-link');
  const t = createThread();
  const away = tmpDir('worca-cc-awt-away-');
  created.push(away);
  mkdirSync(join(worcaHome(), 'ask', t.id), { recursive: true });
  symlinkSync(away, join(worcaHome(), 'ask', t.id, 'wt'), 'dir');
  await assert.rejects(() => openAskWorktree({ threadId: t.id, projectKey: p.key, ref: 'main' }), { code: 'CHAT_FOLDER' });
  assert.deepEqual(readdirSync(away), []);
  assert.deepEqual(listAskWorktrees(t.id), []);
});

test('the worktrees folder of a chat: links above it are resolved as git does, a link in place of it is not followed', { skip: process.platform === 'win32' && 'links' }, async () => {
  const id = 'ask_0000ab01';
  const root = tmpDir('worca-cc-awt-linked-');
  for (const name of ['home', 'away']) mkdirSync(join(root, name));
  symlinkSync(join(root, 'home'), join(root, 'link'), 'dir');
  await withEnv({ WORCA_HOME: join(root, 'link') }, () => {
    const ask = join(worcaHome(), 'ask');
    mkdirSync(join(ask, id), { recursive: true });
    const own = join(realpathSync(ask), id, 'wt');
    assert.notEqual(own, join(ask, id, 'wt'));
    assert.equal(worktreesDir(id), own, 'the home is reached through a link');
    symlinkSync(join(root, 'away'), own, 'dir');
    assert.equal(worktreesDir(id), own, 'the agent put a link in place of the folder');
  });
});

test('errors: unknown thread, unknown project, bad ref, both-or-neither target, non-repo dir', async () => {
  const repo = await freshRepo();
  const p = (await addProject({ name: 'awt-err', path: repo })).find((x) => x.name === 'awt-err');
  const t = createThread();
  await assert.rejects(() => openAskWorktree({ threadId: 'ask_ffffffff', projectKey: p.key, ref: 'main' }), /unknown thread/);
  await assert.rejects(() => openAskWorktree({ threadId: t.id, projectKey: 'nope-00000000', ref: 'main' }), /unknown projectKey/);
  await assert.rejects(() => openAskWorktree({ threadId: t.id, projectKey: p.key, ref: 'no-such' }), /does not resolve/);
  await assert.rejects(() => openAskWorktree({ threadId: t.id, projectKey: p.key, ref: '--force' }), /does not resolve/);
  await assert.rejects(() => openAskWorktree({ threadId: t.id }), /give \(projectKey and ref\) or runId/);
  assert.throws(() => worktreesDir('..'), /never minted/);
  assert.throws(() => worktreeDirFor(t.id, '../etc'), /never minted/);
  const plain = tmpDir('worca-cc-awt-plain-');
  created.push(plain);
  const np = (await addProject({ name: 'awt-nogit', path: plain })).find((x) => x.name === 'awt-nogit');
  await assert.rejects(() => openAskWorktree({ threadId: t.id, projectKey: np.key, ref: 'main' }), /has no git repository/);
});

test('caps: 6th per-thread and 16th global are refused with actionable errors', async () => {
  const repo = await freshRepo();
  const p = (await addProject({ name: 'awt-cap', path: repo })).find((x) => x.name === 'awt-cap');
  const t = createThread();
  for (let i = 0; i < ASK_LIMITS.worktreesPerThread; i++) {
    await openAskWorktree({ threadId: t.id, projectKey: p.key, ref: 'main' });
  }
  await assert.rejects(() => openAskWorktree({ threadId: t.id, projectKey: p.key, ref: 'main' }), /cap reached \(5 per chat\)/);
  const others = [];
  for (let i = 0; i < ASK_LIMITS.worktreesGlobal - ASK_LIMITS.worktreesPerThread; i++) {
    const tt = createThread(); others.push(tt);
    await openAskWorktree({ threadId: tt.id, projectKey: p.key, ref: 'main' });
  }
  const t2 = createThread();
  await assert.rejects(() => openAskWorktree({ threadId: t2.id, projectKey: p.key, ref: 'main' }), /global worktree cap/);
  await removeThreadWorktrees(t.id);
  for (const tt of others) await removeThreadWorktrees(tt.id);
});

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
  for (let i = 0; i < ASK_LIMITS.worktreesGlobal; i++) {
    const tt = createThread(); threads.push(tt);
    wts.push(await open(tt.id));
  }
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
  await assert.rejects(() => open(t4.id), /global worktree cap reached \(15\): every checkout is in use or holds something that would go with it \(changes, commits of its own, a submodule or a lock\)\. Held by: /);
  assert.ok(existsSync(join(dirty.path, 'notes.txt')));
  assert.ok(existsSync(committed.path));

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
  while (wts.length < ASK_LIMITS.worktreesGlobal) wts.push(await open());
  const [sub, linked, hidden, left, woken, term] = wts;
  const refused = async (wt, why, during = () => {}) => {
    idle(wt);
    const p2 = open();
    during();
    await assert.rejects(p2, /global worktree cap reached/, why);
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

  for (const tt of threads) await removeThreadWorktrees(tt.id);
});

test('global cap: a checkout with a folder that git may not open is kept: git calls it clean, and nobody has seen what is in there', { skip: process.platform === 'win32' || process.getuid?.() === 0 }, async () => {
  const repo = await freshRepo();
  const p = (await addProject({ name: 'awt-shut', path: repo })).find((x) => x.name === 'awt-shut');
  const threads = [];
  const open = () => { const t = createThread(); threads.push(t); return openAskWorktree({ threadId: t.id, projectKey: p.key, ref: 'main' }); };
  const wts = [];
  while (prepare('SELECT count(*) AS n FROM ask_worktrees').get().n < ASK_LIMITS.worktreesGlobal) wts.push(await open());
  const [wt] = wts;
  const ts = new Date(Date.now() - 200 * 60_000).toISOString();
  prepare('UPDATE ask_worktrees SET updated_at = ? WHERE id = ?').run(ts, wt.worktreeId);
  prepare('UPDATE ask_threads SET updated_at = ? WHERE id = ?').run(ts, wt.threadId);
  const shut = join(wt.path, 'notes');
  await mkdir(shut);
  await writeFile(join(shut, 'only-copy.txt'), 'mine\n');
  await chmod(shut, 0);
  try { await assert.rejects(open(), /global worktree cap reached/); }
  finally { if (existsSync(shut)) await chmod(shut, 0o755); }
  await sweepAskWorktrees();
  assert.ok(existsSync(join(shut, 'only-copy.txt')) && getAskWorktree(wt.threadId, wt.worktreeId));
  for (const tt of threads) await removeThreadWorktrees(tt.id);
});

async function submoduleProject(name) {
  const repo = await freshRepo();
  const p = (await addProject({ name, path: repo })).find((x) => x.name === name);
  const g = (cwd, ...args) => {
    const r = spawnSync('git', ['-c', 'protocol.file.allow=always', '-c', 'user.email=t@t', '-c', 'user.name=t', ...args], { cwd, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout.trim();
  };
  const lib = await freshRepo();
  g(repo, 'checkout', '-qb', 'with-sub'); g(repo, 'submodule', '--quiet', 'add', lib, 'lib'); g(repo, 'add', '-A'); g(repo, 'commit', '-qm', 'lib'); g(repo, 'checkout', '-q', 'main');
  return { repo, p, g, lib };
}
const gitDirOf = (g, wtPath) => g(wtPath, 'rev-parse', '--absolute-git-dir');

test('gitDirHold: null for a plain checkout, an uninitialised submodule and an empty modules folder; submodule once initialised; locked after git worktree lock', async () => {
  const { repo, p, g } = await submoduleProject('awt-hold');
  const t = createThread();
  const plain = await openAskWorktree({ threadId: t.id, projectKey: p.key, ref: 'main' });
  const probeOf = (wt) => (args) => runGitCapture(wt.path, args);
  assert.equal(await gitDirHold(probeOf(plain)), null);
  await mkdir(join(gitDirOf(g, plain.path), 'modules'));
  assert.equal(await gitDirHold(probeOf(plain)), null, 'an empty modules folder');
  const sub = await openAskWorktree({ threadId: createThread().id, projectKey: p.key, ref: 'with-sub' });
  assert.equal(await gitDirHold(probeOf(sub)), null, 'not initialised');
  g(sub.path, 'submodule', '--quiet', 'update', '--init');
  assert.equal(await gitDirHold(probeOf(sub)), 'submodule');
  g(repo, 'worktree', 'lock', plain.path);
  assert.equal(await gitDirHold(probeOf(plain)), 'locked');
  g(repo, 'worktree', 'unlock', plain.path);
  for (const w of [plain, sub]) await removeThreadWorktrees(w.threadId);
});

test('gitDirHold: a failed, truncated or empty rev-parse, or a modules path that cannot be read, gives unknown', async () => {
  for (const r of [{ ok: false, stdout: '' }, { ok: true, stdout: '/x', truncated: true }, { ok: true, stdout: '' }, { ok: true, stdout: 'relative/dir' }, { ok: true, stdout: '/x' }, null]) {
    assert.equal(await gitDirHold(async () => r), 'unknown');
  }
  assert.equal(await gitDirHold(async () => { throw new Error('boom'); }), 'unknown');
  const { p, g } = await submoduleProject('awt-hold-bad');
  const wt = await openAskWorktree({ threadId: createThread().id, projectKey: p.key, ref: 'main' });
  await writeFile(join(gitDirOf(g, wt.path), 'modules'), 'a file');
  assert.equal(await gitDirHold((args) => runGitCapture(wt.path, args)), 'unknown');
  await removeThreadWorktrees(wt.threadId);
});

async function nestedRepoCheckout(p, g, lib, threadId) {
  const wt = await openAskWorktree({ threadId, projectKey: p.key, ref: 'with-sub' });
  g(wt.path, 'clone', '-q', lib, join(wt.path, 'lib'));
  await writeFile(join(wt.path, 'lib', 'README.md'), 'stashed\n');
  g(join(wt.path, 'lib'), 'stash', '--include-untracked');
  return wt;
}

test('gitDirHold: a recorded link path that holds a repository of its own (with a stash) gives submodule', async () => {
  const { p, g, lib } = await submoduleProject('awt-hold-nested');
  const wt = await nestedRepoCheckout(p, g, lib, createThread().id);
  assert.equal(g(wt.path, 'status', '--porcelain', '--untracked-files=all', '--ignore-submodules=none'), '', 'the clean check is not what keeps it');
  assert.ok(!existsSync(join(gitDirOf(g, wt.path), 'modules')));
  assert.equal(await gitDirHold((args) => runGitCapture(wt.path, args)), 'submodule');
  await removeThreadWorktrees(wt.threadId);
});

test('gitDirHold: a nested repository that .gitmodules does not name gives submodule', async () => {
  const { repo, p, g, lib } = await submoduleProject('awt-hold-unnamed');
  g(repo, 'checkout', '-q', 'with-sub'); g(repo, 'rm', '-q', '.gitmodules'); g(repo, 'commit', '-qm', 'no names'); g(repo, 'checkout', '-q', 'main');
  const wt = await nestedRepoCheckout(p, g, lib, createThread().id);
  assert.ok(!existsSync(join(wt.path, '.gitmodules')));
  assert.equal(await gitDirHold((args) => runGitCapture(wt.path, args)), 'submodule');
  await removeThreadWorktrees(wt.threadId);
});

test('gitDirHold: a failed or truncated index read, or a malformed record, gives unknown', async () => {
  const top = await tmpDir('awt-fake-top');
  const gd = await tmpDir('awt-fake-gd');
  for (const ls of [{ ok: false, stdout: '' }, { ok: true, stdout: '', truncated: true }, { ok: true, stdout: '160000 abc 0 lib\0' }]) {
    const probe = async (args) => (args[0] === 'rev-parse' ? { ok: true, stdout: `${gd}\n${top}\n` } : ls);
    assert.equal(await gitDirHold(probe), 'unknown');
  }
});

test('global cap: a checkout is kept when git cannot say what work is in it', { skip: process.platform === 'win32' && 'a shell script stands in for git' }, async () => {
  const repo = await freshRepo();
  const p = (await addProject({ name: 'awt-silent', path: repo })).find((x) => x.name === 'awt-silent');
  const open = () => openAskWorktree({ threadId: createThread().id, projectKey: p.key, ref: 'main' });
  const wt = await open();
  const recent = createThread();
  for (let i = 1; i < ASK_LIMITS.worktreesGlobal; i++) {
    prepare(`INSERT INTO ask_worktrees (id, thread_id, project_key, project_dir, ref, resolved_commit, worktree_dir, created_at, updated_at)
             VALUES (?, ?, ?, ?, 'main', '', ?, ?, ?)`).run(`wt_${i}`, recent.id, p.key, repo, join(repo, `none-${i}`), recent.createdAt, recent.createdAt);
  }
  const ts = new Date(Date.now() - 200 * 60_000).toISOString();
  prepare('UPDATE ask_worktrees SET updated_at = ? WHERE id = ?').run(ts, wt.worktreeId);
  prepare('UPDATE ask_threads SET updated_at = ? WHERE id = ?').run(ts, wt.threadId);
  for (const [why, arms] of [
    ['git status fails', `*' status '*) exit 1;;`],
    ['the reflog cannot be read', `*' reflog '*) exit 1;;`],
    ['the reflog holds more commits than are checked', `*' reflog '*) awk 'BEGIN { for (i = 1; i <= 501; i++) printf "%040d\\tcommit: x\\n", i }'; exit 0;;`],
    ['git log fails', `*' log '*) exit 1;;`],
  ]) {
    await withGitAnswering(arms, () => assert.rejects(open(), /global worktree cap reached/, why));
    assert.ok(existsSync(wt.path), why);
  }
  const next = await open();
  assert.ok(!existsSync(wt.path), 'freed once git answers');
  await removeThreadWorktrees(next.threadId);
  prepare('DELETE FROM ask_worktrees WHERE thread_id = ?').run(recent.id);
});

test('global cap: a chat turn cannot last long enough for its checkout to count as idle', () => {
  assert.ok(ASK_LIMITS.worktreeCapIdleMs > ASK_LIMITS.turnTimeoutMs + ASK_LIMITS.jobGraceMs);
});

test('global cap: a checkout whose recorded link path holds a repository of its own with a stash is kept; a plain clean checkout and an uninitialised submodule are freed', async () => {
  const { p, g, lib } = await submoduleProject('awt-cap-nested');
  const threads = [];
  const fresh = () => { const t = createThread(); threads.push(t); return t; };
  const open = (ref = 'main') => openAskWorktree({ threadId: fresh().id, projectKey: p.key, ref });
  const idle = (wt) => {
    const ts = new Date(Date.now() - 200 * 60_000).toISOString();
    prepare('UPDATE ask_worktrees SET updated_at = ? WHERE id = ?').run(ts, wt.worktreeId);
    prepare('UPDATE ask_threads SET updated_at = ? WHERE id = ?').run(ts, wt.threadId);
  };
  const nested = await nestedRepoCheckout(p, g, lib, fresh().id);
  const uninit = await open('with-sub');
  const plain = await open();
  while (prepare('SELECT count(*) AS n FROM ask_worktrees').get().n < ASK_LIMITS.worktreesGlobal) await open();
  idle(nested);
  await assert.rejects(open(), /global worktree cap reached/);
  assert.ok(existsSync(nested.path) && getAskWorktree(nested.threadId, nested.worktreeId));
  idle(uninit);
  await open();
  assert.ok(!existsSync(uninit.path));
  idle(plain);
  await open();
  assert.ok(!existsSync(plain.path));
  for (const tt of threads) await removeThreadWorktrees(tt.id);
});

test('global cap: a checkout with an initialised submodule (recorded, own branch or stash), a lock or an unreadable modules folder is kept; an uninitialised one is freed', async () => {
  const { repo, p, g } = await submoduleProject('awt-cap-hold');
  const threads = [];
  const open = (ref = 'main') => { const t = createThread(); threads.push(t); return openAskWorktree({ threadId: t.id, projectKey: p.key, ref }); };
  const idle = (wt) => {
    const ts = new Date(Date.now() - 200 * 60_000).toISOString();
    prepare('UPDATE ask_worktrees SET updated_at = ? WHERE id = ?').run(ts, wt.worktreeId);
    prepare('UPDATE ask_threads SET updated_at = ? WHERE id = ?').run(ts, wt.threadId);
  };
  const wts = [await open('with-sub'), await open('with-sub'), await open('with-sub'), await open(), await open(), await open('with-sub')];
  while (wts.length < ASK_LIMITS.worktreesGlobal) wts.push(await open());
  const [recorded, own, stash, locked, unreadable, uninit] = wts;
  const refused = async (wt, why) => {
    idle(wt);
    await assert.rejects(open(), /global worktree cap reached/, why);
    assert.ok(existsSync(wt.path) && getAskWorktree(wt.threadId, wt.worktreeId), why);
    prepare('UPDATE ask_threads SET updated_at = ? WHERE id = ?').run(new Date().toISOString(), wt.threadId);
  };
  for (const w of [recorded, own, stash]) g(w.path, 'submodule', '--quiet', 'update', '--init');
  g(join(recorded.path, 'lib'), 'commit', '-q', '--allow-empty', '-m', 'sub'); g(recorded.path, 'checkout', '-qb', 'rec'); g(recorded.path, 'add', 'lib'); g(recorded.path, 'commit', '-qm', 'bump');
  const sha = g(join(own.path, 'lib'), 'rev-parse', 'HEAD');
  g(join(own.path, 'lib'), 'checkout', '-qb', 'mine'); g(join(own.path, 'lib'), 'commit', '-q', '--allow-empty', '-m', 'x'); g(join(own.path, 'lib'), 'checkout', '-q', '--detach', sha);
  await writeFile(join(stash.path, 'lib', 'README.md'), 's\n'); g(join(stash.path, 'lib'), 'stash');
  g(repo, 'worktree', 'lock', locked.path);
  await writeFile(join(gitDirOf(g, unreadable.path), 'modules'), 'a file');
  await refused(recorded, 'a submodule commit recorded on a branch');
  await refused(own, "a commit on the submodule's own branch");
  await refused(stash, 'a submodule stash');
  await refused(locked, 'a locked checkout');
  await refused(unreadable, 'a modules folder that cannot be read');
  idle(uninit);
  await open();
  assert.ok(!existsSync(uninit.path));
  g(repo, 'worktree', 'unlock', locked.path);
  for (const tt of threads) await removeThreadWorktrees(tt.id);
});

test('run-id sugar: a single-project run resolves the feature branch; a workspace run needs projectKey and resolves the member branch; a deleted branch errors with the get_run_diff hint', async () => {
  await checkRows([
    { name: 'run-id sugar: single-project run resolves the feature branch; deleted branch errors with the diff hint', run: async () => {
      const repo = await freshRepo();
      (await addProject({ name: 'awt-run', path: repo }));
      const t = createThread();
      const run = await seedPipeline(repo, { status: 'done',
        branch: { source: 'main', feature: 'worca-cc/feat-00000001' } });
      const wt = await openAskWorktree({ threadId: t.id, runId: run.id });
      assert.equal(wt.ref, 'worca-cc/feat-00000001');
      assert.equal(wt.runId, run.id);
      assert.ok(existsSync(join(wt.path, 'feat.txt')));
      spawnSync('git', ['branch', '-D', 'worca-cc/feat-00000001'], { cwd: repo });
      await assert.rejects(() => openAskWorktree({ threadId: t.id, runId: run.id }), /no longer exists.*get_run_diff/);
      gitInfo.setRunner(async () => ({ ok: false, stdout: '', stderr: 'spawn git EACCES', code: -1 }));
      try { await assert.rejects(() => openAskWorktree({ threadId: t.id, runId: run.id }), /could not be checked: git gave no answer in .*: spawn git EACCES; try again/); } finally { gitInfo.reset(); }
      await assert.rejects(() => openAskWorktree({ threadId: t.id, runId: 'ffffffff' }), /run not found/);
      spawnSync('git', ['branch', 'worca-cc/feat-00000001'], { cwd: repo });
      const dropped = await seedPipeline(repo, { status: 'error', branch: { source: 'main', feature: 'worca-cc/feat-00000001',
        branchKept: false, branchDeleted: { reason: 'unchanged', at: 'x' } } });
      await assert.rejects(() => openAskWorktree({ threadId: t.id, runId: dropped.id }), /has no feature branch/);
    } },
    { name: 'run-id sugar: workspace run needs projectKey and resolves the member branch', run: async () => {
      const repoA = await freshRepo();
      const repoB = await freshRepo();
      const t = createThread();
      const members = [
        { projectKey: 'alpha-00000001', projectDir: repoA, projectName: 'alpha' },
        { projectKey: 'beta-00000002',  projectDir: repoB, projectName: 'beta'  },
      ];
      const run = await seedWorkspacePipeline(repoA, 'wks-demo-00000001', {
        status: 'done',
        projects: members,
        projectKeys: members.map((m) => m.projectKey),
        branches: {
          'alpha-00000001': { source: 'main', feature: 'worca-cc/feat-00000001' },
          'beta-00000002':  { source: 'main', feature: 'worca-cc/feat-00000001' },
        },
      }, members);
      await assert.rejects(() => openAskWorktree({ threadId: t.id, runId: run.id }), /workspace run.*alpha-00000001.*beta-00000002/s);
      const wt = await openAskWorktree({ threadId: t.id, runId: run.id, projectKey: 'beta-00000002' });
      assert.equal(wt.projectDir, repoB);
      assert.equal(wt.ref, 'worca-cc/feat-00000001');
      spawnSync('git', ['branch', '-D', 'worca-cc/feat-00000001'], { cwd: repoB });
      await assert.rejects(() => openAskWorktree({ threadId: t.id, runId: run.id, projectKey: 'beta-00000002' }),
        /no longer exists.*get_run_diff/);
      const dropped = await seedWorkspacePipeline(repoA, 'wks-demo-00000001', { status: 'done', projects: members,
        projectKeys: members.map((m) => m.projectKey), branches: {
          'alpha-00000001': { source: 'main', feature: 'worca-cc/feat-00000001', branchKept: false, branchDeleted: { reason: 'unchanged', at: 'x' } },
          'beta-00000002': { source: 'main', feature: 'worca-cc/feat-00000002' } } }, members);
      await assert.rejects(() => openAskWorktree({ threadId: t.id, runId: dropped.id, projectKey: 'alpha-00000001' }),
        /no member alpha-00000001 with a feature branch/);
    } },
  ]);
});

test('navigation note updates ref + commit; thread delete removes checkouts, rows and git registrations', async () => {
  const repo = await freshRepo();
  const p = (await addProject({ name: 'awt-nav', path: repo })).find((x) => x.name === 'awt-nav');
  const t = createThread();
  const wt = await openAskWorktree({ threadId: t.id, projectKey: p.key, ref: 'main' });
  spawnSync('git', ['checkout', '-q', '--detach', 'worca-cc/feat-00000001'], { cwd: wt.path });
  const upd = await noteWorktreeNavigation(t.id, wt.worktreeId, { ref: 'worca-cc/feat-00000001' });
  assert.equal(upd.ref, 'worca-cc/feat-00000001');
  assert.notEqual(upd.commit, wt.commit);
  await removeThreadWorktrees(t.id);
  deleteThread(t.id);
  assert.ok(!existsSync(wt.path));
  assert.equal(prepare('SELECT count(*) AS n FROM ask_worktrees WHERE thread_id = ?').get(t.id).n, 0, 'rows gone after teardown');
  assert.ok(!String(spawnSync('git', ['worktree', 'list', '--porcelain'], { cwd: repo }).stdout).includes('/wt/'), 'no stale registration');
});

test('cascade: deleting the ask_threads row ALONE reaps its ask_worktrees rows (FK, not bookkeeping)', async () => {
  const repo = await freshRepo();
  const p = (await addProject({ name: 'awt-casc', path: repo })).find((x) => x.name === 'awt-casc');
  const t = createThread();
  const wt = await openAskWorktree({ threadId: t.id, projectKey: p.key, ref: 'main' });
  assert.deepEqual(listAskWorktrees(t.id).map((w) => w.worktreeId), [wt.worktreeId]);
  getDb().prepare('DELETE FROM ask_threads WHERE id = ?').run(t.id);
  assert.deepEqual(listAskWorktrees(t.id), [], 'ON DELETE CASCADE reaped the registry rows');
  rmSync(wt.path, { recursive: true, force: true });
});

test('sweep: orphan dir removed, stale row dropped+git-pruned, both reported', async () => {
  const repo = await freshRepo();
  const p = (await addProject({ name: 'awt-sweep', path: repo })).find((x) => x.name === 'awt-sweep');
  const t = createThread();
  const a = await openAskWorktree({ threadId: t.id, projectKey: p.key, ref: 'main' });
  const b = await openAskWorktree({ threadId: t.id, projectKey: p.key, ref: 'main' });
  rmSync(a.path, { recursive: true, force: true });
  getDb();
  prepare('DELETE FROM ask_worktrees WHERE id = ?').run(b.worktreeId);
  const reg = () => String(spawnSync('git', ['worktree', 'list', '--porcelain'], { cwd: repo }).stdout);
  assert.ok(reg().includes(a.worktreeId), 'precondition: git still holds the stale registration');
  const r = await sweepAskWorktrees({ log: () => {} });
  assert.equal(r.prunedRows, 1);
  assert.equal(r.removedDirs, 1);
  assert.equal(r.failed, 0);
  assert.deepEqual(listAskWorktrees(t.id), []);
  assert.ok(!existsSync(b.path));
  assert.ok(!reg().includes(b.worktreeId), 'the orphan\'s registration was pruned in the source repo');
  assert.ok(!reg().includes(a.worktreeId), 'the stale registration was pruned');
});

test('sweep: a checkout that a disk error hides for a moment keeps its row and its files', async () => {
  const repo = await freshRepo();
  const p = (await addProject({ name: 'awt-eio', path: repo })).find((x) => x.name === 'awt-eio');
  const t = createThread();
  const wt = await openAskWorktree({ threadId: t.id, projectKey: p.key, ref: 'main' });
  await writeFile(join(wt.path, 'mine.txt'), 'x');
  await withDiskError((at) => at === wt.path, () => sweepAskWorktrees({ log: () => {} }));
  assert.deepEqual([listAskWorktrees(t.id).length, existsSync(join(wt.path, 'mine.txt'))], [1, true]);
  await removeThreadWorktrees(t.id);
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

test('a thread deleted while `git worktree add` runs: open rolls the checkout back and throws', async () => {
  const repo = await freshRepo();
  const p = (await addProject({ name: 'awt-race', path: repo })).find((x) => x.name === 'awt-race');
  const t = createThread();
  const pending = openAskWorktree({ threadId: t.id, projectKey: p.key, ref: 'main' });
  deleteThread(t.id);
  await assert.rejects(pending, AskWorktreeError);
  assert.equal(prepare('SELECT count(*) AS n FROM ask_worktrees WHERE thread_id = ?').get(t.id).n, 0, 'no row');
  const wtl = String(spawnSync('git', ['worktree', 'list', '--porcelain'], { cwd: repo }).stdout);
  assert.ok(!wtl.includes(t.id), 'no orphan checkout registered in the source repo');
  assert.ok(!existsSync(join(repo, '..', t.id)), 'nothing on disk');
});

async function clonedRepo(preClone = []) {
  const root = tmpDir('worca-cc-awt-remote-');
  created.push(root);
  const g = (cwd, args) => {
    const r = spawnSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...args], { cwd, encoding: 'utf8' });
    assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
  };
  const origin = join(root, 'origin.git');
  const seed = join(root, 'seed');
  const clone = join(root, 'clone');
  g(root, ['init', '-q', '--bare', '-b', 'main', origin]);
  g(root, ['init', '-q', '-b', 'main', seed]);
  await writeFile(join(seed, 'README.md'), '# hi\n');
  g(seed, ['add', '-A']); g(seed, ['commit', '-qm', 'init']);
  g(seed, ['remote', 'add', 'origin', origin]);
  g(seed, ['push', '-q', 'origin', 'main']);
  const push = async (name) => {
    g(seed, ['checkout', '-qB', name, 'main']);
    await writeFile(join(seed, `${name.replace(/\//g, '_')}.txt`), `${name}\n`);
    g(seed, ['add', '-A']); g(seed, ['commit', '-qm', name]);
    g(seed, ['push', '-q', 'origin', name]);
  };
  for (const b of preClone) await push(b);
  g(root, ['clone', '-q', origin, clone]);
  return { clone, push };
}

test('#527 open_worktree: a bare remote-only branch resolves to origin/<name> (resolvedFrom); <remote>/<name> without a remote is a plain "does not resolve"', async () => {
  await checkRows([
    { name: '#527 open_worktree: a bare remote-only branch resolves to origin/<name> with resolvedFrom', run: async () => {
      const { clone, push } = await clonedRepo();
      await push('feat/remote');
      const p = (await addProject({ name: 'awt-remote', path: clone })).find((x) => x.name === 'awt-remote');
      const t = createThread();
      const wt = await openAskWorktree({ threadId: t.id, projectKey: p.key, ref: 'feat/remote' });
      assert.equal(wt.ref, 'origin/feat/remote');
      assert.equal(wt.resolvedFrom, 'feat/remote');
      assert.equal('stale' in wt, false);
      assert.ok(existsSync(join(wt.path, 'feat_remote.txt')));
      await assert.rejects(() => openAskWorktree({ threadId: t.id, projectKey: p.key, ref: 'nowhere' }), /ref does not resolve: "nowhere"/);
      const local = await openAskWorktree({ threadId: t.id, projectKey: p.key, ref: 'main' });
      assert.equal(local.ref, 'main');
      assert.equal('resolvedFrom' in local, false);
      await removeThreadWorktrees(t.id);
    } },
    { name: '#527 open_worktree: <remote>/<name> in a project with no remote is a plain "does not resolve" (no fetch note)', run: async () => {
      const { clone } = await clonedRepo();
      spawnSync('git', ['remote', 'remove', 'origin'], { cwd: clone });
      const p = (await addProject({ name: 'awt-noremote', path: clone })).find((x) => x.name === 'awt-noremote');
      const t = createThread();
      await assert.rejects(() => openAskWorktree({ threadId: t.id, projectKey: p.key, ref: 'origin/feat' }),
        (err) => /ref does not resolve: "origin\/feat"$/.test(err.message));
      await removeThreadWorktrees(t.id);
    } },
  ]);
});

test('#527 open_worktree: origin/<name> pushed since the last fetch is fetched and opened; a failed fetch still opens a previously fetched branch, marked stale', async () => {
  await checkRows([
    { name: '#527 open_worktree: origin/<name> pushed since the last fetch is fetched and opened as given', run: async () => {
      const { clone, push } = await clonedRepo();
      await push('feat/late');
      const p = (await addProject({ name: 'awt-late', path: clone })).find((x) => x.name === 'awt-late');
      const t = createThread();
      const wt = await openAskWorktree({ threadId: t.id, projectKey: p.key, ref: 'origin/feat/late' });
      assert.equal(wt.ref, 'origin/feat/late');
      assert.equal('resolvedFrom' in wt, false);
      await assert.rejects(() => openAskWorktree({ threadId: t.id, projectKey: p.key, ref: 'origin/never' }), /ref does not resolve/);
      await removeThreadWorktrees(t.id);
    } },
    { name: '#527 open_worktree: a failed fetch still opens a previously fetched remote-only branch, stale', run: async () => {
      const { clone } = await clonedRepo(['feat/old']);
      const p = (await addProject({ name: 'awt-stale', path: clone })).find((x) => x.name === 'awt-stale');
      const t = createThread();
      gitSyncTesting.setRunner(async (args, o) => (args[0] === 'fetch'
        ? { ok: false, stdout: '', stderr: 'fatal: unable to access: Could not resolve host: github.com', code: 128, timedOut: false }
        : gitSyncTesting.defaultRun(args, o)));
      try {
        const wt = await openAskWorktree({ threadId: t.id, projectKey: p.key, ref: 'feat/old' });
        assert.equal(wt.ref, 'origin/feat/old');
        assert.equal(wt.resolvedFrom, 'feat/old');
        assert.equal(wt.stale, true);
        assert.ok('fetchedAt' in wt);
        await assert.rejects(() => openAskWorktree({ threadId: t.id, projectKey: p.key, ref: 'feat/missing' }), /the remote could not be fetched/);
      } finally { gitSyncTesting.reset(); }
      await removeThreadWorktrees(t.id);
    } },
  ]);
});

test('global cap error names the chats that hold slots and what to do, and removes nothing while every chat is recent', async () => {
  const repo = await freshRepo();
  const p = (await addProject({ name: 'awt-holders', path: repo })).find((x) => x.name === 'awt-holders');
  const chats = [createThread({ title: 'private title' }), ...Array.from({ length: 6 }, (_, i) => createThread({ title: `chat ${i}` }))];
  const per = [3, 2, 2, 2, 2, 2, 2];
  const ts = new Date().toISOString();
  chats.forEach((c, ci) => {
    for (let i = 0; i < per[ci]; i++) {
      prepare(`INSERT INTO ask_worktrees (id, thread_id, project_key, project_dir, ref, resolved_commit, run_id, worktree_dir, created_at, updated_at)
               VALUES (?, ?, ?, ?, 'main', '', NULL, ?, ?, ?)`)
        .run(`wt_${ci}${i}000000`.slice(0, 11), c.id, p.key, repo, join(repo, `nope-${ci}-${i}`), ts, ts);
    }
  });
  const asker = createThread({ title: 'asker' });
  const err = await openAskWorktree({ threadId: asker.id, projectKey: p.key, ref: 'main' }).then(() => null, (e) => e);
  assert.ok(err instanceof AskWorktreeError);
  assert.match(err.message, new RegExp(`^global worktree cap reached \\(15\\): every checkout .+ Held by: ${chats[0].id} \\(3\\), `));
  assert.doesNotMatch(err.message, /private title|chat \d/, 'ids only: a title can be another person\'s');
  assert.match(err.message, /, … \(\+2 more chats\)\. Remove one in the Worktrees list of the chat that holds it\.$/);
  assert.doesNotMatch(err.message, /Settings/);
  assert.equal((err.message.match(/\(\d\)/g) || []).length, 5);
  assert.equal(prepare('SELECT count(*) AS n FROM ask_worktrees').get().n, ASK_LIMITS.worktreesGlobal);
  assert.equal(new AskWorktreeError('x').name, 'AskWorktreeError');
  prepare('DELETE FROM ask_worktrees').run();
});
