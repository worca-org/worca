import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { rm, writeFile } from 'node:fs/promises';
import { readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fetchRemote, syncStatus, fastForward, fastForwardTo, syncBaseForRun, listBranches, remoteInfo, resolveSourceRef, scrubGitText, scrubGitTail, _testing } from '../src/core/git-sync.mjs';
import { templateWorld } from './helpers/git-dir.mjs';
import { checkRows } from './helpers/rows.mjs';
import { tmpDir } from './helpers/tmp.mjs';
import '../src/core/exec-env/registry.mjs';

let root; const saved = {};
before(async () => {
  root = tmpDir('git-sync-');
  for (const k of ['HOME', 'GIT_CONFIG_GLOBAL', 'GIT_CONFIG_NOSYSTEM']) saved[k] = process.env[k];
  process.env.HOME = root; process.env.GIT_CONFIG_GLOBAL = join(root, 'gitconfig'); process.env.GIT_CONFIG_NOSYSTEM = '1';
  await writeFile(process.env.GIT_CONFIG_GLOBAL, '[user]\n\tname = t\n\temail = t@t\n[commit]\n\tgpgsign = false\n[init]\n\tdefaultBranch = dev\n');
});
after(async () => {
  for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  await rm(root, { recursive: true, force: true });
  await Promise.all(worlds.map((d) => rm(d, { recursive: true, force: true, maxRetries: 3 })));
});
beforeEach(() => _testing.reset());

const g = (cwd, ...args) => {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
};
function buildWorld(dir) {
  g(dir, 'init', '-q', '--bare', 'origin.git');
  g(dir, 'clone', '-q', join(dir, 'origin.git'), 'a');
  const a = join(dir, 'a');
  writeFileSync(join(a, 'f.txt'), 'one\n');
  g(a, 'add', '-A'); g(a, 'commit', '-qm', 'init'); g(a, 'push', '-q', 'origin', 'dev');
  g(dir, 'clone', '-q', join(dir, 'origin.git'), 'b');
}
const worlds = [];
function world() {
  const dir = templateWorld('git-sync', buildWorld, 'git-sync');
  worlds.push(dir);
  const push = async (file, msg, branch = 'dev') => {
    const b = join(dir, 'b');
    g(b, 'fetch', '-q', '--prune', 'origin');
    const known = spawnSync('git', ['rev-parse', '--verify', '-q', `origin/${branch}`], { cwd: b }).status === 0;
    g(b, 'checkout', '-q', '-B', branch, known ? `origin/${branch}` : 'origin/dev');
    await writeFile(join(b, file), `${msg}\n`); g(b, 'add', '-A'); g(b, 'commit', '-qm', msg);
    g(b, 'push', '-q', 'origin', branch);
  };
  return { a: join(dir, 'a'), b: join(dir, 'b'), push };
}

test('syncBaseForRun: behind→fast-forwarded; diverged+fail→diverged; diverged+origin→remote-start; dirty→remote-start', async () => {
  const w1 = await world(); await w1.push('g.txt', 'two');
  const r1 = await syncBaseForRun(w1.a, { base: 'dev' });
  assert.equal(r1.result, 'fast-forwarded'); assert.equal(r1.commits, 1); assert.equal(r1.startRef, undefined);

  const w2 = await world(); await w2.push('g.txt', 'r');
  await writeFile(join(w2.a, 'l.txt'), 'l\n'); g(w2.a, 'add', '-A'); g(w2.a, 'commit', '-qm', 'l');
  assert.equal((await syncBaseForRun(w2.a, { base: 'dev', onDiverged: 'fail' })).result, 'diverged');
  const r2 = await syncBaseForRun(w2.a, { base: 'dev', onDiverged: 'origin' });
  assert.equal(r2.result, 'remote-start'); assert.equal(r2.startRef, g(w2.a, 'rev-parse', 'origin/dev'));

  const w3 = await world(); await w3.push('g.txt', 'two'); await writeFile(join(w3.a, 'f.txt'), 'dirty\n');
  const r3 = await syncBaseForRun(w3.a, { base: 'dev' });
  assert.equal(r3.result, 'remote-start'); assert.equal(r3.reason, 'dirty'); assert.equal(r3.startRef, g(w3.a, 'rev-parse', 'origin/dev'), 'the run is told to start from the remote');

  const w4 = await world(); await fetchRemote(w4.a); renameSync(join(w4.a, '..', 'origin.git'), join(w4.a, '..', 'gone.git'));
  const r4 = await syncBaseForRun(w4.a, { base: 'dev' });
  assert.deepEqual([r4.result, r4.stale, r4.fetch.ok], ['fetch-failed', true, false], 'a remote out of reach never reads as up to date');
});

test('a git that gives no answer is not read as "no remote" or "up to date"', async () => {
  const { a, push } = await world();
  await push('g.txt', 'two');
  const head = g(a, 'rev-parse', 'dev');
  const silent = (word) => _testing.setRunner((args, opts) => (args.includes(word)
    ? Promise.resolve({ ok: false, stdout: '', stderr: '', code: -1, timedOut: true }) : _testing.defaultRun(args, opts)));

  silent('get-url');
  const info = await remoteInfo(a);
  assert.deepEqual([info.ok, info.kind], [false, 'timeout']);
  assert.equal((await syncBaseForRun(a, { base: 'dev' })).fetch.kind, 'timeout', 'the run is told, it does not read as a project without a remote');

  _testing.reset();
  await fetchRemote(a);
  silent('--left-right');
  const s = await syncStatus(a, { base: 'dev' });
  assert.deepEqual([s.ok, s.state, s.uncompared, s.ahead, s.behind], [true, 'unknown', true, 0, 0]);
  const ff = await fastForward(a, { base: 'dev' });
  assert.deepEqual([ff.ok, ff.kind], [false, 'failed']);
  const r = await syncBaseForRun(a, { base: 'dev' });
  assert.deepEqual([r.result, r.reason, r.to], ['skipped', 'uncompared', head]);
  assert.equal(g(a, 'rev-parse', 'dev'), head, 'nothing moved');
  assert.deepEqual(await resolveSourceRef(a, 'dev', { fetch: false }), { ok: true, ref: 'dev', local: true, remoteOnly: false }, 'no counts, not 0');
  const row = (await listBranches(a, { fresh: false })).branches.find((b) => b.name === 'dev');
  assert.deepEqual([row.ahead, row.behind], [null, null]);
  g(a, 'checkout', '-q', '--detach');
  const to = g(a, 'commit-tree', 'dev^{tree}', '-p', 'dev', '-m', 'work');
  assert.equal((await fastForwardTo(a, { base: 'dev', to })).ok, true);
  assert.equal(g(a, 'rev-parse', 'dev'), to);
});

test('scrubGitText redacts Azure DevOps PAT shapes', () => {
  const pat84 = `${'A1'.repeat(38)}AZDOab12`;
  const pat52 = 'abcdefghijklmnopqrstuvwxyz234567abcdefghijklmnopqrst';
  assert.equal(scrubGitText(`fatal: token ${pat84} refused`), 'fatal: token <redacted> refused');
  assert.equal(scrubGitText(`fatal: token ${pat52} refused`), 'fatal: token <redacted> refused');
  assert.equal(scrubGitText('fatal: repository not found'), 'fatal: repository not found');
  const hook = `${'remote: checking the branch rules\n'.repeat(120)}remote: refused for https://bot:pw@host/x\nerror: failed to push some refs`;
  const tail = scrubGitTail(hook);
  assert.match(tail, /^remote: checking[\s\S]*\nremote: refused for https:\/\/\*\*\*@host\/x\nerror: failed to push some refs$/);
  assert.ok(tail.length > 1500 && scrubGitText(`git push failed: ${tail}`).endsWith(tail), 'whole after a caller scrubs it again behind a prefix');
  assert.equal(scrubGitTail(`${'a'.repeat(3000)} https://bot:pw@host/x`, 12), '//***@host/x', 'the cut never splits a login');
  assert.equal(scrubGitTail('error: refused'), 'error: refused');
});

const treeOf = (dir) => Object.fromEntries(readdirSync(dir).filter((f) => f !== '.git').map((f) => [f, readFileSync(join(dir, f), 'utf8')]));
const OURS = { 'f.txt': 'one\n', 'g.txt': 'one\n' };
const NEXT = { 'f.txt': 'two\n', 'g.txt': 'one\n', 'added.txt': 'theirs\n', 'ignored.txt': 'theirs\n' };
function behind() {
  const dir = templateWorld('git-sync-behind', (d) => {
    const put = (files, msg) => { for (const [f, text] of Object.entries(files)) writeFileSync(join(d, 'a', f), text); g(join(d, 'a'), 'add', '-A'); g(join(d, 'a'), 'commit', '-qm', msg); };
    g(d, 'init', '-q', '--bare', 'origin.git'); g(d, 'clone', '-q', join(d, 'origin.git'), 'a');
    put({ 'g.txt': 'one\n' }, 'first'); put({ 'f.txt': 'one\n' }, 'second'); put(NEXT, 'third');
    g(join(d, 'a'), 'push', '-q', 'origin', 'dev'); g(join(d, 'a'), 'reset', '-q', '--hard', 'HEAD~1');
    writeFileSync(join(d, 'a', '.git', 'info', 'exclude'), 'ignored.txt\n');
  }, 'git-sync-behind');
  worlds.push(dir);
  return join(dir, 'a');
}

test('a fast-forward moves a branch only when nothing of the person is lost', async () => {
  const doors = {
    'from the remote': (dir) => fastForward(dir, { base: 'dev' }),
    'a run back into its source': (dir) => fastForwardTo(dir, { base: 'dev', to: g(dir, 'rev-parse', 'origin/dev') }),
  };
  const mine = (file) => (dir) => { writeFileSync(join(dir, file), 'mine\n'); return { [file]: 'mine\n' }; };
  const away = (dir) => { g(dir, 'switch', '-q', '-c', 'other'); };
  const ownCommit = (dir) => { g(dir, 'commit', '-q', '--allow-empty', '-m', 'mine'); };
  const refused = {
    'a dirty checkout': mine('f.txt'),
    'an untracked file where a new one comes': mine('added.txt'),
    'a base that went its own way': ownCommit,
    'a base that went its own way, not checked out': (dir) => { ownCommit(dir); away(dir); },
    'a base open in another worktree': (dir) => { away(dir); g(dir, 'worktree', 'add', '-q', join(dir, '..', 'theirs'), 'dev'); },
    'a list of worktrees that fails': (dir) => {
      away(dir);
      _testing.setRunner((args, opts) => (args[0] === 'worktree' ? Promise.resolve({ ok: false, stdout: '', stderr: 'fatal: no', code: 128 }) : _testing.defaultRun(args, opts)));
    },
  };
  const refusedIntoTheSource = {
    'an ignored file where a new one comes': mine('ignored.txt'),
    'an edit right before the merge, with merge.autoStash on': (dir) => {
      g(dir, 'config', 'merge.autoStash', 'true');
      _testing.setRunner((args, opts) => { if (args[0] === 'merge') mine('f.txt')(dir); return _testing.defaultRun(args, opts); });
      return { 'f.txt': 'mine\n' };
    },
    'a rebase of the base in progress': (dir) => { spawnSync('git', ['rebase', '-q', '-x', 'false', 'HEAD~1'], { cwd: dir }); },
    'a bisect of the base in progress': (dir) => { g(dir, 'bisect', 'start', 'HEAD', 'HEAD~1'); g(dir, 'switch', '-q', '--detach', 'dev'); },
  };
  const moves = { 'checked out and clean': [() => {}, NEXT], 'not checked out': [away, OURS] };
  const rows = (name, prepare, tree, ok, through = Object.keys(doors)) => through.map((door) => ({ name: `${name}, ${door}`, run: async () => {
    _testing.reset();
    const dir = behind();
    const files = { ...tree, ...prepare(dir) };
    const want = g(dir, 'rev-parse', ok ? 'origin/dev' : 'refs/heads/dev');
    assert.deepEqual([(await doors[door](dir)).ok, g(dir, 'rev-parse', 'refs/heads/dev'), treeOf(dir)], [ok, want, files]);
  } }));
  await checkRows([...Object.entries(refused).flatMap(([name, prepare]) => rows(name, prepare, OURS, false)),
    ...Object.entries(refusedIntoTheSource).flatMap(([name, prepare]) => rows(name, prepare, OURS, false, ['a run back into its source'])),
    ...Object.entries(moves).flatMap(([name, [prepare, tree]]) => rows(name, prepare, tree, true))]);
});
