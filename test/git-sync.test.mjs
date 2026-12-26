import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { rm, writeFile, readFile, chmod, utimes } from 'node:fs/promises';
import { existsSync, writeFileSync, mkdirSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';
import {
  fetchRemote, syncStatus, fastForward, fastForwardTo, ensureLocalBranch, syncBaseForRun, listBranches,
  remoteInfo, resolveSourceRef, incomingCommits, commitsBetween, isSafeBranchName, isSafeRemoteName,
  classifyFetchError, scrubGitText, scrubGitTail, syncState, runSyncOptions, lastFetchedAt, fetchHeadUrls, syncRepo, readBlob, mergeBaseInto, startConflictMerge, _testing,
} from '../src/core/git-sync.mjs';
import { checkRows } from './helpers/rows.mjs';
import { templateWorld } from './helpers/git-dir.mjs';
import { withEnv } from './helpers/with-env.mjs';
import { withGitAnswering } from './helpers/git-off.mjs';
import { tmpDir } from './helpers/tmp.mjs';
import '../src/core/exec-env/registry.mjs';

const NO_ADO = { WORCA_ADO_TOKEN: undefined, WORCA_ADO_READ_TOKEN: undefined, WORCA_ADO_WRITE_TOKEN: undefined, AZURE_DEVOPS_EXT_PAT: undefined };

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
let n = 0;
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
  n += 1;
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

test('pure helpers: safe names, classifyFetchError, scrubGitText, syncState, fetchHeadUrls, runSyncOptions, QUIET_ENV', async () => {
  await checkRows([
    { name: 'names: safe branch/remote names; SHAs and options are not branches', run: () => {
      for (const ok of ['dev', 'feat/x-1', 'release/2.0']) assert.equal(isSafeBranchName(ok), true, ok);
      for (const bad of ['', '-x', 'a..b', 'a//b', 'x/', 'x.lock', '.x', 'a b', 'x:y', '+x', 'a'.repeat(40).replace(/a/g, 'f')]) assert.equal(isSafeBranchName(bad), false, bad);
      assert.equal(isSafeRemoteName('origin'), true);
      assert.equal(isSafeRemoteName('https://github.com/a/b'), false);
      assert.equal(isSafeRemoteName('-o'), false);
    } },
    { name: 'runSyncOptions: absent → disabled; per-member settings', run: () => {
      assert.equal(runSyncOptions(undefined).enabled, false);
      const o = runSyncOptions({ members: { a: { enabled: true, remote: 'upstream', onDiverged: 'origin', policySource: 'user' }, b: { enabled: false, remote: 'https://x' } } });
      assert.equal(o.enabled, true);
      assert.deepEqual(o.memberFor('a'), { enabled: true, remote: 'upstream', onDiverged: 'origin', policySource: 'user' });
      assert.deepEqual(o.memberFor('b'), { enabled: false, remote: 'origin', onDiverged: 'fail', policySource: 'setting' });
      assert.equal(o.memberFor('zzz').enabled, false);
    } },
    { name: 'fetchHeadUrls: credential-free forms git writes into FETCH_HEAD', run: () => {
      assert.deepEqual(fetchHeadUrls('https://x-access-token:tok@github.com/a/b.git'), ['https://github.com/a/b']);
      assert.deepEqual(fetchHeadUrls('git@github.com:a/b.git'), ['git@github.com:a/b', 'github.com:a/b']);
      assert.deepEqual(fetchHeadUrls('/srv/repos/x.git/'), ['/srv/repos/x']);
    } },
    { name: 'git runs with GIT_OPTIONAL_LOCKS=0, so status never takes the user\'s index lock', run: () => {
      assert.equal(_testing.QUIET_ENV.GIT_OPTIONAL_LOCKS, '0');
    } },
    { name: 'pure helpers', run: () => {
      assert.equal(classifyFetchError('fatal: Authentication failed for ...'), 'auth');
      assert.equal(classifyFetchError("fatal: 'upstream' does not appear to be a git repository"), 'no-remote');
      assert.equal(classifyFetchError("fatal: '/gone/x.git' does not appear to be a git repository\nfatal: Could not read from remote repository.\n\nPlease make sure you have the correct access rights\nand the repository exists."), 'network');
      assert.equal(classifyFetchError("fatal: 'git@host:o/r.git' does not appear to be a git repository"), 'network');
      assert.equal(scrubGitText('https://u:secret@host/x ghp_abcdefghijklmnopqrstuv1234'), 'https://***@host/x <redacted>');
      assert.equal(scrubGitText("fatal: unable to access 'https://u:p@ss@host/x': see https://help/@page"), "fatal: unable to access 'https://***@host/x': see https://help/@page", 'a raw @ in the password leaves no tail');
      assert.equal(syncState({ ok: true, hasLocal: true, hasRemote: true, ahead: 1, behind: 2 }), 'diverged');
    } },
  ]);
});

test('behind → fast-forward (checked out, clean) moves the branch and the working tree; commitsBetween counts the gap', async () => {
  const { a, push } = await world();
  const base = g(a, 'rev-parse', 'HEAD');
  await push('g.txt', 'two'); await push('h.txt', 'three');
  await fetchRemote(a);
  await checkRows([
    { name: 'commitsBetween: count, or null when a ref is missing', run: async () => {
      assert.equal(await commitsBetween(a, base, 'refs/remotes/origin/dev'), 2);
      assert.equal(await commitsBetween(a, base, 'refs/remotes/origin/nope'), null);
    } },
    { name: 'behind → fast-forward (checked out, clean) moves the branch and the working tree', run: async () => {
      const s = await syncStatus(a, { base: 'dev' });
      assert.equal(s.state, 'behind'); assert.equal(s.behind, 2);
      assert.equal((await incomingCommits(a, { base: 'dev' })).map((c) => c.subject).join(','), 'three,two');
      const r = await fastForward(a, { base: 'dev' });
      assert.equal(r.ok, true); assert.equal(r.commits, 2);
      assert.equal(g(a, 'rev-parse', 'dev'), g(a, 'rev-parse', 'origin/dev'));
    } },
  ]);
});

test('behind, base NOT checked out → update-ref CAS, HEAD untouched', async () => {
  const { a, push } = await world();
  g(a, 'checkout', '-q', '-b', 'other');
  await push('g.txt', 'two'); await fetchRemote(a);
  const r = await fastForward(a, { base: 'dev' });
  assert.equal(r.ok, true);
  assert.equal(g(a, 'rev-parse', 'dev'), g(a, 'rev-parse', 'origin/dev'));
  assert.equal(g(a, 'rev-parse', '--abbrev-ref', 'HEAD'), 'other');
});

test('checked out here but git spells the path differently → merge --ff-only, never update-ref', async () => {
  const { a, push } = await world();
  await push('g.txt', 'two'); await fetchRemote(a);
  const seen = [];
  _testing.setRunner((args, opts) => {
    seen.push(args[0]);
    if (args[0] === 'worktree') {
      return Promise.resolve({ ok: true, stdout: 'worktree /Some/OTHER/Spelling\nHEAD 0000000000000000000000000000000000000000\nbranch refs/heads/dev\n\n', stderr: '', code: 0, timedOut: false });
    }
    return _testing.defaultRun(args, opts);
  });
  const s = await syncStatus(a, { base: 'dev' });
  assert.equal(s.checkedOutHere, true); assert.deepEqual(s.checkedOutElsewhere, []);
  const r = await fastForward(a, { base: 'dev' });
  _testing.setRunner(null);
  assert.equal(r.ok, true);
  assert.ok(seen.includes('merge')); assert.ok(!seen.includes('update-ref'));
  assert.equal(g(a, 'rev-parse', 'dev'), g(a, 'rev-parse', 'origin/dev'));
  assert.equal(g(a, 'status', '--porcelain', '--untracked-files=no'), '');
});

test('a Stop that comes while a write is on its way to git: nothing moves, and none of the calls before it is taken for an answer', async () => {
  const { a, push } = world();
  await push('late.txt', 'late', 'late');
  g(a, 'fetch', '-q', 'origin');
  await push('t.txt', 'u1');
  await fetchRemote(a);
  const refs = () => g(a, 'for-each-ref', '--format=%(refname) %(objectname)');
  const was = refs();
  const stopAt = async (write, fn) => {
    const stop = new AbortController();
    const asked = [];
    _testing.setRunner((args, o) => { asked.push(args[0]); if (args[0] === write) stop.abort(); return _testing.defaultRun(args, o); });
    await assert.rejects(fn(stop.signal), { name: 'AbortError' }, write);
    assert.equal(asked.at(-1), write, `${write}: the last call`);
    assert.equal(refs(), was, write);
  };
  await stopAt('branch', (signal) => ensureLocalBranch(a, { base: 'late', signal }));
  await stopAt('merge', (signal) => fastForward(a, { base: 'dev', signal }));
  g(a, 'checkout', '-q', '--detach');
  await stopAt('update-ref', (signal) => fastForward(a, { base: 'dev', signal }));
  _testing.setRunner((args, o) => { assert.notEqual(args[0], 'fetch'); return _testing.defaultRun(args, o); });
  await assert.rejects(fetchRemote(a, { signal: AbortSignal.abort() }), { name: 'AbortError' });
});

test('a Stop while git merges lets it finish: the files are never left half updated', { skip: process.platform === 'win32' }, async () => {
  const { a, push } = world();
  await push('g.txt', 'two'); await fetchRemote(a);
  const at = join(root, `merging-${n}`);
  const stop = new AbortController();
  const r = await withGitAnswering(`*' merge '*) : > '${at}'; until [ -e '${at}.go' ]; do sleep 0.01; done;;`, async () => {
    const merging = fastForward(a, { base: 'dev', signal: stop.signal }).catch((err) => err);
    await new Promise((res) => { const look = setInterval(() => { if (existsSync(at)) { clearInterval(look); res(); } }, 10); });
    stop.abort();
    writeFileSync(`${at}.go`, '');
    return merging;
  });
  assert.deepEqual([r.ok, g(a, 'rev-parse', 'dev'), g(a, 'status', '--porcelain')], [true, g(a, 'rev-parse', 'origin/dev'), '']);
});

test('a fast-forward goes to the commit that was compared, also when another fetch brings a newer one before the merge', async () => {
  const { a, push } = world();
  await push('g.txt', 'two'); await fetchRemote(a);
  const compared = g(a, 'rev-parse', 'origin/dev');
  await push('h.txt', 'three');
  _testing.setRunner((args, opts) => { if (args[0] === 'merge') g(a, 'fetch', '-q', 'origin'); return _testing.defaultRun(args, opts); });
  const r = await fastForward(a, { base: 'dev' });
  assert.deepEqual([r.ok, r.to, g(a, 'rev-parse', 'dev')], [true, compared, compared]);
  assert.notEqual(g(a, 'rev-parse', 'origin/dev'), compared, 'the newer commit was there');
});

test('runs that wait for one fetch each get its answer, also when the run that started it is stopped meanwhile', async () => {
  const { a } = world();
  const first = new AbortController();
  let fetches = 0, starter, waiter;
  _testing.setRunner(async (args, o) => {
    if (args[0] !== 'fetch') return _testing.defaultRun(args, o);
    if (++fetches === 1) {
      [starter, waiter] = [fetchRemote(a, { timeoutMs: 9000, signal: first.signal }), fetchRemote(a, { timeoutMs: 9000, signal: new AbortController().signal })];
      await new Promise((done) => { setTimeout(done, 300); });
      return { ok: false, stdout: '', stderr: '', code: -1, timedOut: true };
    }
    first.abort();
    return { ok: false, stdout: '', stderr: 'fatal: Could not resolve host: x', code: 128 };
  });
  assert.equal((await fetchRemote(a, { timeoutMs: 1000 })).kind, 'timeout');
  assert.deepEqual([(await starter).kind, (await waiter).kind, fetches], ['network', 'network', 2]);
});

test('update-ref guard: a branch checked out after status, or a failed worktree list, is in-use and the base never moves', async () => {
  await checkRows([
    { name: 'update-ref guard: a branch that becomes checked out between status and write is refused (in-use)', run: async () => {
      const { a, push } = await world();
      g(a, 'checkout', '-q', '-b', 'other');
      await push('g.txt', 'two'); await fetchRemote(a);
      const before = g(a, 'rev-parse', 'dev');
      let lists = 0;
      _testing.setRunner((args, opts) => {
        if (args[0] === 'worktree' && ++lists === 2) {
          return Promise.resolve({ ok: true, stdout: 'worktree /elsewhere\nHEAD 0000000000000000000000000000000000000000\nbranch refs/heads/dev\n\n', stderr: '', code: 0, timedOut: false });
        }
        return _testing.defaultRun(args, opts);
      });
      const r = await fastForward(a, { base: 'dev' });
      _testing.setRunner(null);
      assert.equal(r.ok, false); assert.equal(r.kind, 'in-use');
      assert.equal(g(a, 'rev-parse', 'dev'), before);
    } },
    { name: 'a failed `git worktree list` counts as in use: update-ref never moves the base', run: async () => {
      _testing.reset();
      const { a, push } = await world();
      g(a, 'checkout', '-q', '-b', 'other');
      await push('g.txt', 'two'); await fetchRemote(a);
      const before = g(a, 'rev-parse', 'dev');
      _testing.setRunner((args, opts) => (args[0] === 'worktree'
        ? Promise.resolve({ ok: false, stdout: '', stderr: 'fatal: boom', code: 128, timedOut: false })
        : _testing.defaultRun(args, opts)));
      const r = await fastForward(a, { base: 'dev' });
      _testing.setRunner(null);
      assert.equal(r.ok, false); assert.equal(r.kind, 'in-use');
      assert.equal(g(a, 'rev-parse', 'dev'), before);
    } },
  ]);
});

test('diverged → never merged; kind diverged', async () => {
  const { a, push } = await world();
  await push('g.txt', 'remote'); await writeFile(join(a, 'l.txt'), 'local\n');
  g(a, 'add', '-A'); g(a, 'commit', '-qm', 'local'); const before = g(a, 'rev-parse', 'dev');
  await fetchRemote(a);
  assert.equal((await syncStatus(a, { base: 'dev' })).state, 'diverged');
  const r = await fastForward(a, { base: 'dev' });
  assert.equal(r.ok, false); assert.equal(r.kind, 'diverged');
  assert.equal(g(a, 'rev-parse', 'dev'), before);
});

test('dirty checked-out base → refused (kind dirty); the file stays', async () => {
  const { a, push } = await world();
  await push('g.txt', 'two'); await fetchRemote(a);
  await writeFile(join(a, 'f.txt'), 'edited\n');
  const r = await fastForward(a, { base: 'dev' });
  assert.equal(r.ok, false); assert.equal(r.kind, 'dirty');
  assert.match(g(a, 'status', '--porcelain'), /f\.txt/);
});

test('deleted on the remote → --prune drops it; status no-upstream', async () => {
  const { a, b, push } = await world();
  await push('x.txt', 'x', 'feat/gone'); await fetchRemote(a);
  g(a, 'branch', 'feat/gone', 'origin/feat/gone');
  g(b, 'push', '-q', 'origin', '--delete', 'feat/gone');
  await fetchRemote(a);
  const s = await syncStatus(a, { base: 'feat/gone' });
  assert.equal(s.state, 'no-upstream');
});

test('remote-only branch → ensureLocalBranch creates a tracking branch; resolveSourceRef says remoteOnly, also for a <remote>/<name> pushed after the last fetch', async () => {
  const { a, push } = await world();
  await checkRows([
    { name: 'remote-only branch → ensureLocalBranch creates a tracking branch; resolveSourceRef says remoteOnly', run: async () => {
      await push('x.txt', 'x', 'feat/new');
      const r = await resolveSourceRef(a, 'feat/new', { remote: 'origin' });
      assert.equal(r.ok, true); assert.equal(r.remoteOnly, true); assert.equal(r.ref, 'origin/feat/new');
      const c = await ensureLocalBranch(a, { base: 'feat/new' });
      assert.equal(c.ok, true); assert.equal(c.created, true);
      assert.equal(g(a, 'rev-parse', '--abbrev-ref', 'feat/new@{upstream}'), 'origin/feat/new');
      assert.equal((await resolveSourceRef(a, 'nope-nowhere')).ok, false);
    } },
    { name: 'resolveSourceRef accepts a just-fetched <remote>/<name>', run: async () => {
      await fetchRemote(a);
      await push('n.txt', 'new', 'feat-new');
      const r = await resolveSourceRef(a, 'origin/feat-new', { maxAgeMs: 0 });
      assert.equal(r.ok, true); assert.equal(r.ref, 'origin/feat-new'); assert.equal(r.remoteOnly, true);
    } },
  ]);
});

test('ten concurrent callers → ONE git fetch; a call inside the TTL → none', async () => {
  const { a } = await world();
  let fetches = 0;
  _testing.setRunner((args, opts) => { if (args[0] === 'fetch') fetches += 1; return _testing.defaultRun(args, opts); });
  const all = await Promise.all(Array.from({ length: 10 }, () => fetchRemote(a, { maxAgeMs: 0 })));
  assert.equal(fetches, 1); assert.ok(all.every((r) => r.ok));
  const again = await fetchRemote(a, { maxAgeMs: 45_000 });
  assert.equal(fetches, 1); assert.equal(again.cached, true);
  const old = new Date(Date.now() - 60_000);
  await utimes(join(a, '.git', 'FETCH_HEAD'), old, old);
  await fetchRemote(a, { maxAgeMs: 45_000 });
  assert.equal(fetches, 2);
});

test('seam: auth / network / timeout kinds; cached refs still answer; tokens scrubbed', async () => {
  const { a } = await world();
  assert.equal((await fetchRemote(a)).ok, true);
  const s0 = await syncStatus(a, { base: 'dev' }); assert.deepEqual([s0.ahead, s0.behind, !!s0.fetchedAt], [0, 0, true], 'fresh clone is 0/0 with fetchedAt');
  for (const [stderr, kind, timedOut] of [
    ["fatal: could not read Username for 'https://github.com': terminal prompts disabled", 'auth', false],
    ['remote: Repository not found.\nfatal: repository \'https://x-access-token:ghs_abcdefghijklmnopqrstuvwxyz0123@github.com/a/b/\' not found', 'auth', false],
    ["fatal: unable to access 'https://github.com/a/b/': Could not resolve host: github.com", 'network', false],
    ['', 'timeout', true],
  ]) {
    _testing.setRunner((args, opts) => (args[0] === 'fetch'
      ? Promise.resolve({ ok: false, stdout: '', stderr, code: 128, timedOut })
      : _testing.defaultRun(args, opts)));
    const r = await fetchRemote(a, { maxAgeMs: 0 });
    assert.equal(r.ok, false); assert.equal(r.kind, kind);
    assert.doesNotMatch(r.error || '', /ghs_|x-access-token:/);
    const s = await syncStatus(a, { base: 'dev' });
    assert.equal(s.ok, true); assert.equal(s.state, 'up-to-date');
  }
});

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
  assert.equal(r3.result, 'remote-start'); assert.equal(r3.reason, 'dirty');
  assert.ok(r3.log.some((l) => /git fetch/.test(l)));
});

test('listBranches: local + remote rows, ahead/behind, pattern, truncation', async () => {
  const { a, push } = await world();
  await push('x.txt', 'x', 'feat/one'); await push('y.txt', 'y', 'feat/two'); await push('z.txt', 'z');
  const r = await listBranches(a, { remote: 'origin', fresh: true, limit: 2 });
  assert.equal(r.ok, true); assert.equal(r.total, 3); assert.equal(r.truncated, true);
  const dev = (await listBranches(a, { fresh: false, pattern: 'DEV' })).branches.find((b) => b.name === 'dev');
  assert.deepEqual([dev.hasLocal, dev.hasRemote, dev.behind, dev.ahead], [true, true, 1, 0]);
  const one = (await listBranches(a, { fresh: false, pattern: 'one' })).branches[0];
  assert.deepEqual([one.hasLocal, one.hasRemote], [false, true]);
});

test('negative cache: a failed fetch is remembered for the TTL; maxAgeMs 0 always retries', async () => {
  const { a } = await world();
  let fetches = 0;
  _testing.setRunner((args, opts) => {
    if (args[0] !== 'fetch') return _testing.defaultRun(args, opts);
    fetches += 1;
    return Promise.resolve({ ok: false, stdout: '', stderr: 'fatal: Authentication failed for x', code: 128, timedOut: false });
  });
  assert.equal((await fetchRemote(a, { maxAgeMs: 45_000 })).kind, 'auth');
  const again = await fetchRemote(a, { maxAgeMs: 45_000 });
  assert.equal(fetches, 1); assert.equal(again.ok, false); assert.equal(again.cached, true);
  await fetchRemote(a, { maxAgeMs: 0 });
  assert.equal(fetches, 2);
  _testing.setRunner(null);
  assert.equal((await fetchRemote(a, { maxAgeMs: 0 })).ok, true);
  assert.equal((await fetchRemote(a, { maxAgeMs: 45_000 })).cached, true);
});

test('status reads report a failed fetch newer than the last good one; a later good fetch clears it', async () => {
  const { a } = await world();
  assert.equal((await fetchRemote(a, { maxAgeMs: 0 })).ok, true);
  assert.equal((await syncRepo(a, { base: 'dev', mode: 'status' })).stale, false);
  _testing.setRunner((args, opts) => (args[0] === 'fetch'
    ? Promise.resolve({ ok: false, stdout: '', stderr: 'fatal: Could not resolve host: x', code: 128, timedOut: false })
    : _testing.defaultRun(args, opts)));
  await syncRepo(a, { base: 'dev', mode: 'fetch', maxAgeMs: 0 });
  const off = await syncRepo(a, { base: 'dev', mode: 'status' });
  assert.equal(off.stale, true);
  assert.equal(off.fetchError.kind, 'network');
  assert.equal(off.fetch, null, 'a status read still never fetches');
  assert.equal((await syncRepo(a, { base: 'feat/other', mode: 'status' })).stale, true, 'per remote, not per branch');
  _testing.setRunner(null);
  assert.equal((await fetchRemote(a, { maxAgeMs: 0 })).ok, true);
  const back = await syncRepo(a, { base: 'dev', mode: 'status' });
  assert.equal(back.stale, false);
  assert.equal(back.fetchError, undefined);
});

test('TTL is per remote: fetching another remote never makes this one fresh; a person\'s fetch of it does', async () => {
  const { a } = await world();
  const url = g(a, 'remote', 'get-url', 'origin');
  const mirror = join(root, `m${++n}.git`);
  g(root, 'clone', '-q', '--bare', url, mirror);
  g(a, 'remote', 'add', 'up', mirror);
  let fetches = 0;
  const count = () => _testing.setRunner((args, opts) => { if (args[0] === 'fetch') fetches += 1; return _testing.defaultRun(args, opts); });
  count();
  assert.equal((await fetchRemote(a, { remote: 'origin', maxAgeMs: 0 })).ok, true);
  assert.ok(await lastFetchedAt(a, { remote: 'origin' }));
  _testing.forgetProcess(); g(a, 'fetch', '-q', 'up');
  assert.equal(await lastFetchedAt(a, { remote: 'origin' }), null);
  assert.ok(await lastFetchedAt(a, { remote: 'up' }));
  const r = await fetchRemote(a, { remote: 'origin', maxAgeMs: 45_000 });
  assert.equal(r.cached, false); assert.equal(fetches, 2);
  _testing.forgetProcess(); g(a, 'fetch', '-q', 'origin');
  assert.equal((await fetchRemote(a, { remote: 'origin', maxAgeMs: 45_000 })).cached, true);
  assert.equal(fetches, 2);
});

test('a timed-out fetch kills its whole process group (no orphaned ssh left waiting on a tty)', { skip: process.platform === 'win32' }, async () => {
  const { a } = await world();
  const pidFile = join(root, `ssh-${n}.pid`), fake = join(root, `fake-ssh-${n}.sh`);
  await writeFile(fake, `#!/bin/sh\necho $$ > "${pidFile}"\nexec sleep 30\n`); await chmod(fake, 0o755);
  g(a, 'remote', 'set-url', 'origin', 'ssh://git@example.invalid/x.git');
  const prev = process.env.GIT_SSH_COMMAND;
  process.env.GIT_SSH_COMMAND = fake;
  let r;
  // Why: With less time a loaded machine ends the fetch before git has started the ssh.
  try { r = await fetchRemote(a, { timeoutMs: 3_000, maxAgeMs: 0 }); } finally { if (prev === undefined) delete process.env.GIT_SSH_COMMAND; else process.env.GIT_SSH_COMMAND = prev; }
  assert.equal(r.ok, false); assert.equal(r.kind, 'timeout');
  const pid = Number((await readFile(pidFile, 'utf8')).trim());
  const deadline = Date.now() + 5_000;
  let alive = true;
  while (alive && Date.now() < deadline) {
    try { process.kill(pid, 0); await new Promise((res) => setTimeout(res, 100)); } catch { alive = false; }
  }
  assert.equal(alive, false, 'the ssh stand-in must not outlive the timeout');
});

test('a fetch over ssh starts the ssh command of the person\'s own git config', { skip: process.platform === 'win32' }, async () => {
  const { a } = world();
  const ran = join(root, `own-ssh-${n}`);
  await writeFile(`${ran}.sh`, `#!/bin/sh\necho ran > "${ran}"\nexit 1\n`, { mode: 0o755 });
  const config = `${ran}.gitconfig`;
  await writeFile(config, `[core]\n\tsshCommand = ${ran}.sh\n`);
  g(a, 'remote', 'set-url', 'origin', 'ssh://git@example.invalid/x.git');
  assert.equal((await withEnv({ GIT_CONFIG_GLOBAL: config, GIT_SSH_COMMAND: undefined }, () => fetchRemote(a))).ok, false);
  assert.equal(existsSync(ran), true);
});

test('each git command that can fetch missing files over ssh runs in a group of its own, so that a time limit ends the ssh too', { skip: process.platform === 'win32' }, async () => {
  const { a } = world();
  const bin = tmpDir('git-sync-group-');
  await writeFile(join(bin, 'git'), '#!/bin/sh\nkill -0 -$$ 2>/dev/null && echo own || echo shared\n', { mode: 0o755 });
  const groupOf = async (cmd) => [cmd, (await _testing.defaultRun([cmd], { cwd: a })).stdout.trim()];
  const seen = await withEnv({ PATH: `${bin}:${process.env.PATH}` }, () => Promise.all(['fetch', 'merge', 'merge-tree', 'cat-file', 'status'].map(groupOf)));
  assert.deepEqual(seen, [['fetch', 'own'], ['merge', 'own'], ['merge-tree', 'own'], ['cat-file', 'own'], ['status', 'shared']]);
});

test('a timed-out local call is asked to stop before it is killed, so git can remove its lock files', { skip: process.platform === 'win32' }, async () => {
  const { a } = await world();
  const bin = join(root, `lock-git-${n}`), lock = join(root, `held-${n}.lock`);
  mkdirSync(bin);
  await writeFile(join(bin, 'git'), `#!/bin/sh
[ "$1" = config ] && exit 0
echo x > "${lock}"
trap 'rm -f "${lock}"; exit 1' TERM
i=0; while [ $i -lt 200 ]; do sleep 0.05; i=$((i+1)); done
`);
  await chmod(join(bin, 'git'), 0o755);
  const r = await withEnv({ PATH: `${bin}:${process.env.PATH}` },
    () => _testing.defaultRun(['update-ref', 'refs/heads/x', 'HEAD'], { cwd: a, timeoutMs: 2_000 }));
  assert.deepEqual(r, { ok: false, stdout: '', stderr: '', code: -1, timedOut: true });
  for (const end = Date.now() + 3_000; existsSync(lock) && Date.now() < end;) await new Promise((res) => setTimeout(res, 20));
  assert.equal(existsSync(lock), false, 'git was killed without the time to remove its lock');
});

test('merge path re-checks HEAD: a checkout of another branch after status → in-use, nothing moves', async () => {
  const { a, push } = await world();
  await push('h.txt', 'two'); await fetchRemote(a);
  const devBefore = g(a, 'rev-parse', 'dev');
  _testing.setRunner((args, opts) => {
    const p = _testing.defaultRun(args, opts);
    return args[0] === 'status' ? p.then((res) => { g(a, 'checkout', '-q', '-b', 'feat'); return res; }) : p;
  });
  const r = await fastForward(a, { base: 'dev' });
  _testing.setRunner(null);
  assert.equal(r.ok, false); assert.equal(r.kind, 'in-use');
  assert.equal(g(a, 'rev-parse', 'feat'), devBefore);
  assert.equal(g(a, 'rev-parse', 'dev'), devBefore);
});

test('joining a longer in-flight fetch still answers within the caller\'s own bound (v8)', async () => {
  const { a } = await world();
  _testing.reset();
  _testing.setRunner((args, opts) => (args[0] === 'fetch'
    ? new Promise((res) => setTimeout(() => res(_testing.defaultRun(args, opts)), 1_500))
    : _testing.defaultRun(args, opts)));
  const long = fetchRemote(a, { timeoutMs: 60_000, maxAgeMs: 0 });
  const t0 = Date.now();
  const short = await fetchRemote(a, { timeoutMs: 300, maxAgeMs: 45_000 });
  assert.ok(Date.now() - t0 < 1_000, 'the joiner must not wait for the 1.5 s fetch');
  assert.equal(short.ok, false); assert.equal(short.kind, 'timeout');
  assert.equal((await long).ok, true);
  _testing.setRunner(null);
});

test('a fast-forward that checks out files runs merge as a network command (own group, read credential env)', { skip: process.platform === 'win32' }, async () => {
  const { a, push } = await world();
  await push('m.txt', 'two'); await fetchRemote(a);
  let mergeOpts = null;
  _testing.setRunner((args, opts) => { if (args[0] === 'merge') mergeOpts = opts; return _testing.defaultRun(args, opts); });
  const r = await fastForward(a, { base: 'dev' });
  _testing.setRunner(null);
  assert.equal(r.ok, true);
  assert.ok(mergeOpts && mergeOpts.env === null, 'non-GitHub remote: machine git config, no worca credential');
  assert.ok(_testing.NETWORK_CMDS.has('merge'));
});

test('git-sync never runs the project\'s hooks: reference-transaction / post-merge stay silent on fetch, fast-forward and update-ref', { skip: process.platform === 'win32' }, async () => {
  const prevHome = process.env.WORCA_HOME;
  process.env.WORCA_HOME = root;
  try {
    const { a, push } = await world();
    const marker = join(root, `hook-ran-${n}`);
    for (const hook of ['reference-transaction', 'post-merge']) {
      const p = join(a, '.git', 'hooks', hook);
      await writeFile(p, `#!/bin/sh\necho ${hook} >> "${marker}"\nexit 0\n`);
      await chmod(p, 0o755);
    }
    await push('h.txt', 'two');
    assert.equal((await fetchRemote(a, { maxAgeMs: 0 })).ok, true);
    assert.equal((await fastForward(a, { base: 'dev' })).ok, true, 'checked-out base: merge --ff-only');
    await push('h2.txt', 'three');
    g(a, '-c', 'core.hooksPath=/dev/null', 'checkout', '-q', '-b', 'side');
    assert.equal((await fetchRemote(a, { maxAgeMs: 0 })).ok, true);
    assert.equal((await fastForward(a, { base: 'dev' })).ok, true, 'base not checked out: update-ref');
    await assert.rejects(readFile(marker, 'utf8'), { code: 'ENOENT' }, 'a project hook ran inside git-sync');
    g(a, 'update-ref', 'refs/heads/probe', 'HEAD');
    assert.match(await readFile(marker, 'utf8'), /reference-transaction/, 'control: the planted hook does run under plain git');
  } finally {
    if (prevHome === undefined) delete process.env.WORCA_HOME; else process.env.WORCA_HOME = prevHome;
  }
});

test('a planted core.fsmonitor command in .git/config never runs from a git-sync status read', { skip: process.platform === 'win32' }, async () => {
  const { a } = await world();
  const marker = join(root, `fsmon-${n}`);
  const script = join(root, `fsmon-${n}.sh`);
  await writeFile(script, `#!/bin/sh\necho ran >> "${marker}"\n`); await chmod(script, 0o755);
  g(a, 'config', 'core.fsmonitor', script);
  await fetchRemote(a);
  const s = await syncStatus(a, { base: 'dev' });
  assert.equal(s.ok, true); assert.equal(s.checkedOutHere, true);
  await assert.rejects(readFile(marker, 'utf8'), 'git-sync status must not run core.fsmonitor');
  spawnSync('git', ['status', '--porcelain'], { cwd: a });
  assert.match(await readFile(marker, 'utf8'), /ran/, 'control: plain git status runs it');
});

test('a lost update-ref compare-and-swap is diverged, with the counts re-read after the refusal', async () => {
  const { a, push } = await world();
  g(a, 'checkout', '-q', '-b', 'other');
  await push('g.txt', 'two'); await fetchRemote(a);
  const commitOnDev = () => {
    const tree = g(a, 'rev-parse', 'dev^{tree}');
    const c = g(a, 'commit-tree', tree, '-p', 'dev', '-m', 'local');
    g(a, '-c', 'core.hooksPath=/dev/null', 'update-ref', 'refs/heads/dev', c);
  };
  _testing.setRunner((args, opts) => {
    if (args.includes('update-ref') && !args.includes('commit-tree')) commitOnDev();
    return _testing.defaultRun(args, opts);
  });
  const r = await fastForward(a, { base: 'dev' });
  assert.equal(r.ok, false); assert.equal(r.kind, 'diverged');
  assert.equal(r.ahead, 1); assert.equal(r.behind, 1);
  _testing.setRunner(null);
});

test('a git that gives no answer is not read as "no remote" or "up to date"', async () => {
  const { a, push } = await world();
  await push('g.txt', 'two');
  const head = g(a, 'rev-parse', 'dev');
  const silent = (word) => _testing.setRunner((args, opts) => (args.includes(word)
    ? Promise.resolve({ ok: false, stdout: '', stderr: '', code: -1, timedOut: true }) : _testing.defaultRun(args, opts)));

  silent('get-url');
  assert.deepEqual(await remoteInfo(a), { ok: false, kind: 'timeout', error: 'git remote get-url took too long' });
  assert.equal((await syncBaseForRun(a, { base: 'dev' })).fetch.kind, 'timeout', 'the run is told, it does not read as a project without a remote');

  _testing.reset();
  await fetchRemote(a);
  silent('--left-right');
  const s = await syncStatus(a, { base: 'dev' });
  assert.deepEqual([s.ok, s.state, s.uncompared, s.ahead, s.behind], [true, 'unknown', true, 0, 0]);
  const ff = await fastForward(a, { base: 'dev' });
  assert.deepEqual([ff.ok, ff.kind, ff.error], [false, 'failed', 'git could not compare dev with origin/dev']);
  const r = await syncBaseForRun(a, { base: 'dev' });
  assert.deepEqual([r.result, r.reason, r.to], ['skipped', 'uncompared', head]);
  assert.match(r.log.at(-1), /could not compare dev with origin\/dev; starting from the local dev, which may be behind/);
  assert.equal(g(a, 'rev-parse', 'dev'), head, 'nothing moved');
  assert.deepEqual(await resolveSourceRef(a, 'dev', { fetch: false }), { ok: true, ref: 'dev', local: true, remoteOnly: false }, 'no counts, not 0');
  const row = (await listBranches(a, { fresh: false })).branches.find((b) => b.name === 'dev');
  assert.deepEqual([row.ahead, row.behind], [null, null]);
  g(a, 'checkout', '-q', '--detach');
  const to = g(a, 'commit-tree', 'dev^{tree}', '-p', 'dev', '-m', 'work');
  assert.equal((await fastForwardTo(a, { base: 'dev', to })).ok, true);
  assert.equal(g(a, 'rev-parse', 'dev'), to);
});

test('a branch git said nothing about is not a missing one', async () => {
  const { a, push } = await world();
  await push('g.txt', 'two');
  await fetchRemote(a);
  const head = g(a, 'rev-parse', 'dev');
  const silent = (ref) => _testing.setRunner((args, opts) => (args.includes(`${ref}^{commit}`)
    ? Promise.resolve({ ok: false, stdout: '', stderr: '', code: -1, timedOut: true }) : _testing.defaultRun(args, opts)));
  for (const ref of ['refs/heads/dev', 'refs/remotes/origin/dev']) {
    silent(ref);
    const s = await syncStatus(a, { base: 'dev' });
    assert.deepEqual([s.ok, s.kind, /^git gave no answer in /.test(s.error)], [false, 'failed', true], ref);
    const ff = await fastForward(a, { base: 'dev' });
    assert.deepEqual([ff.ok, ff.kind, ff.uncompared], [false, 'failed', true], ref);
    const r = await syncBaseForRun(a, { base: 'dev' });
    assert.deepEqual([r.result, r.reason], ['skipped', 'uncompared'], ref);
    assert.match(r.log.at(-1), /starting from the local dev, which may be behind/);
  }
  silent('refs/heads/dev');
  const made = await ensureLocalBranch(a, { base: 'dev' });
  assert.deepEqual([made.ok, made.kind, made.uncompared], [false, 'failed', true]);
  silent('refs/remotes/origin/later');
  assert.equal((await ensureLocalBranch(a, { base: 'later' })).kind, 'failed');
  await assert.rejects(resolveSourceRef(a, 'later'), /^Error: git gave no answer in /);
  _testing.reset();
  assert.deepEqual([(await ensureLocalBranch(a, { base: 'later' })).kind, (await resolveSourceRef(a, 'later')).kind], ['missing', 'missing'], 'git\'s own no');
  const to = g(a, 'commit-tree', 'dev^{tree}', '-p', 'dev', '-m', 'work');
  let reads = 0;
  _testing.setRunner((args, opts) => (args.includes('refs/heads/dev^{commit}') && ++reads > 1
    ? Promise.resolve({ ok: false, stdout: '', stderr: '', code: -1, timedOut: true }) : _testing.defaultRun(args, opts)));
  const back = await fastForwardTo(a, { base: 'dev', to });
  assert.deepEqual([back.ok, back.kind, g(a, 'rev-parse', 'dev') === to, head !== to], [false, 'failed', true, true]);
});

test('syncBaseForRun: a base that diverges during the fast-forward reports the re-read ahead count', async () => {
  const { a, push } = await world();
  g(a, 'checkout', '-q', '-b', 'other');
  await push('g.txt', 'two');
  let armed = true;
  _testing.setRunner((args, opts) => {
    if (armed && args[0] === 'update-ref') {
      armed = false;
      const tree = g(a, 'rev-parse', 'dev^{tree}');
      const c = g(a, 'commit-tree', tree, '-p', 'dev', '-m', 'local');
      g(a, '-c', 'core.hooksPath=/dev/null', 'update-ref', 'refs/heads/dev', c);
    }
    return _testing.defaultRun(args, opts);
  });
  const r = await syncBaseForRun(a, { base: 'dev', onDiverged: 'fail' });
  _testing.setRunner(null);
  assert.equal(r.result, 'diverged');
  assert.equal(r.ahead, 1, 'not the pre-merge "0 ahead"'); assert.equal(r.behind, 1);
});

test('merge path re-checks HEAD AFTER the credential mint: a checkout during it → in-use', async () => {
  const { a, push } = await world();
  await push('h.txt', 'two'); await fetchRemote(a);
  const devBefore = g(a, 'rev-parse', 'dev');
  let statusSeen = false, switched = false;
  _testing.setRunner((args, opts) => {
    if (args[0] === 'status') statusSeen = true;
    else if (statusSeen && !switched && args[0] === 'remote') { switched = true; g(a, 'checkout', '-q', '-b', 'feat'); }
    return _testing.defaultRun(args, opts);
  });
  const r = await fastForward(a, { base: 'dev' });
  _testing.setRunner(null);
  assert.equal(switched, true);
  assert.equal(r.ok, false); assert.equal(r.kind, 'in-use');
  assert.equal(g(a, 'rev-parse', 'feat'), devBefore);
});

test('a failed fetch keeps the last good fetch time (git empties FETCH_HEAD) and classifies a gone path as network', async () => {
  const { a } = await world();
  const good = await fetchRemote(a);
  assert.equal(good.ok, true);
  g(a, 'remote', 'set-url', 'origin', join(root, 'no-such-origin.git'));
  const bad = await fetchRemote(a, { maxAgeMs: 0 });
  assert.equal(bad.ok, false); assert.equal(bad.kind, 'network');
  assert.equal(bad.fetchedAt, good.fetchedAt);
  const st = await syncRepo(a, { base: 'dev', mode: 'status' });
  assert.equal(st.stale, true); assert.equal(st.fetchedAt, good.fetchedAt);
});

const AZ_URL = 'https://dev.azure.com/acme/Shop/_git/api';
const answerAzureUrl = (args) => args[0] === 'remote' && args[1] === 'get-url'
  ? Promise.resolve({ ok: true, stdout: `${AZ_URL}\n`, stderr: '', code: 0, timedOut: false }) : null;

test('fetch of an Azure DevOps remote carries the ADO read helper, never a GitHub token', async () => {
  const { a } = await world();
  let fetchEnv;
  _testing.setRunner((args, opts) => {
    const az = answerAzureUrl(args);
    if (az) return az;
    if (args[0] === 'fetch') { fetchEnv = opts.env; return Promise.resolve({ ok: true, stdout: '', stderr: '', code: 0, timedOut: false }); }
    return _testing.defaultRun(args, opts);
  });
  try {
    await withEnv({ ...NO_ADO, WORCA_ADO_TOKEN: 'pat', GH_TOKEN: 'ghp_x' }, () => fetchRemote(a));
  } finally { _testing.setRunner(null); }
  assert.equal(fetchEnv.WORCA_ADO_GIT_TOKEN, 'pat');
  assert.equal(fetchEnv.WORCA_ADO_TOKEN, undefined);
  assert.equal(fetchEnv.GH_TOKEN, undefined);
});

test("a fetch gives git its own forge's credential, and none of another forge, a tracker or an execution backend", async () => {
  const { a } = await world();
  const TOKENS = { GH_TOKEN: 'ghp_x', WORCA_ADO_TOKEN: 'pat', WORCA_ADO_BOARDS_TOKEN: 'boards', WORCA_BB_TOKEN: 'bbtok', WORCA_BB_SERVER_TOKEN: 'srvtok',
    WORCA_JIRA_TOKEN: 'jira', WORCA_JIRA_TOKEN_DC: 'jira2', E2B_API_KEY: 'e2b', WORCA_E2B_TEMPLATE: 'tpl' };
  const held = (env) => Object.keys(env).filter((k) => k in TOKENS || ['WORCA_GIT_TOKEN', 'WORCA_ADO_GIT_TOKEN', 'WORCA_BB_GIT_TOKEN'].includes(k)).sort();
  await checkRows([
    ['https://github.com/acme/api.git', ['GH_TOKEN', 'WORCA_GIT_TOKEN']],
    [AZ_URL, ['WORCA_ADO_GIT_TOKEN']],
    ['git@bitbucket.org:acme/api.git', ['WORCA_BB_GIT_TOKEN']],
    ['https://bbs.example.com/scm/ops/api.git', []],
    ['https://git.example.com/acme/api.git', []],
  ].map(([url, want]) => ({ name: url, run: async () => {
    let fetchEnv;
    _testing.setRunner((args, opts) => {
      if (args[0] === 'remote' && args[1] === 'get-url') return Promise.resolve({ ok: true, stdout: `${url}\n`, stderr: '', code: 0, timedOut: false });
      if (args[0] === 'fetch') { fetchEnv = opts.env; return Promise.resolve({ ok: true, stdout: '', stderr: '', code: 0, timedOut: false }); }
      return _testing.defaultRun(args, opts);
    });
    try {
      await withEnv({ ...NO_ADO, ...NO_BB, ...NO_BB_SERVER, WORCA_GH_READ_TOKEN: undefined, WORCA_GH_WRITE_TOKEN: undefined, GITHUB_TOKEN: undefined,
        WORCA_BB_SERVER_HOSTS: 'bbs.example.com', ...TOKENS }, () => fetchRemote(a, { maxAgeMs: 0 }));
    } finally { _testing.setRunner(null); }
    assert.deepEqual(held(fetchEnv), want);
  } })));
});

test("a remote's URL, which can hold a token, stays out of what is printed or sent", async () => {
  _testing.setRunner(() => Promise.resolve({ ok: true, stdout: 'https://bot:s3cret@git.example.com/acme/api.git\n', stderr: '', code: 0, timedOut: false }));
  const info = await remoteInfo('/p').finally(() => _testing.setRunner(null));
  assert.equal(info.url, 'https://bot:s3cret@git.example.com/acme/api.git');
  assert.doesNotMatch(JSON.stringify(info), /s3cret/);
  assert.equal('url' in { ...info }, false);
});

test('a fast-forward on an Azure DevOps remote merges with the ADO read helper', { skip: process.platform === 'win32' }, async () => {
  const { a, push } = await world();
  await push('m.txt', 'two'); await fetchRemote(a);
  let mergeOpts = null;
  _testing.setRunner((args, opts) => {
    const az = answerAzureUrl(args);
    if (az) return az;
    if (args[0] === 'merge') mergeOpts = opts;
    return _testing.defaultRun(args, opts);
  });
  let r;
  try {
    r = await withEnv({ ...NO_ADO, WORCA_ADO_TOKEN: 'pat' }, () => fastForward(a, { base: 'dev' }));
  } finally { _testing.setRunner(null); }
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(mergeOpts.env.WORCA_ADO_GIT_TOKEN, 'pat');
  assert.equal(mergeOpts.env.GH_TOKEN, undefined);
});

const NO_BB = { WORCA_BB_TOKEN: undefined, WORCA_BB_READ_TOKEN: undefined, WORCA_BB_WRITE_TOKEN: undefined, WORCA_BB_EMAIL: undefined };
const BB_URL = 'https://bitbucket.org/acme/api.git';
const answerBitbucketUrl = (args) => args[0] === 'remote' && args[1] === 'get-url'
  ? Promise.resolve({ ok: true, stdout: `${BB_URL}\n`, stderr: '', code: 0, timedOut: false }) : null;

test('fetch of a Bitbucket remote carries the Bitbucket read helper, never a GitHub or Azure token', async () => {
  const { a } = await world();
  let fetchEnv;
  _testing.setRunner((args, opts) => {
    const bb = answerBitbucketUrl(args);
    if (bb) return bb;
    if (args[0] === 'fetch') { fetchEnv = opts.env; return Promise.resolve({ ok: true, stdout: '', stderr: '', code: 0, timedOut: false }); }
    return _testing.defaultRun(args, opts);
  });
  try {
    await withEnv({ ...NO_ADO, ...NO_BB, WORCA_BB_READ_TOKEN: 'bbread', WORCA_BB_WRITE_TOKEN: 'bbwrite', WORCA_ADO_TOKEN: 'pat', GH_TOKEN: 'ghp_x' },
      () => fetchRemote(a));
  } finally { _testing.setRunner(null); }
  assert.equal(fetchEnv.WORCA_BB_GIT_TOKEN, 'bbread', 'the read token, never the write one');
  assert.equal(fetchEnv.WORCA_BB_READ_TOKEN, undefined);
  assert.equal(fetchEnv.WORCA_BB_WRITE_TOKEN, undefined);
  assert.equal(fetchEnv.WORCA_ADO_TOKEN, undefined);
  assert.equal(fetchEnv.GH_TOKEN, undefined);
});

const NO_BB_SERVER = { WORCA_BB_SERVER_HOSTS: undefined, WORCA_BB_SERVER_TOKEN: undefined, WORCA_BB_SERVER_READ_TOKEN: undefined, WORCA_BB_SERVER_WRITE_TOKEN: undefined };
const BBS_URL = 'https://bbs.example.com/scm/ACME/api.git';
const answerServerUrl = (args) => args[0] === 'remote' && args[1] === 'get-url'
  ? Promise.resolve({ ok: true, stdout: `${BBS_URL}\n`, stderr: '', code: 0, timedOut: false }) : null;

test('fetch of a Bitbucket Server remote carries the Bearer extraHeader, never a Cloud/GitHub/Azure token', async () => {
  const { a } = await world();
  let fetchEnv;
  _testing.setRunner((args, opts) => {
    const s = answerServerUrl(args);
    if (s) return s;
    if (args[0] === 'fetch') { fetchEnv = opts.env; return Promise.resolve({ ok: true, stdout: '', stderr: '', code: 0, timedOut: false }); }
    return _testing.defaultRun(args, opts);
  });
  try {
    await withEnv({ ...NO_ADO, ...NO_BB, ...NO_BB_SERVER, WORCA_BB_SERVER_HOSTS: 'bbs.example.com', WORCA_BB_SERVER_TOKEN: 'srvtok', WORCA_BB_TOKEN: 'bbtok2', WORCA_ADO_TOKEN: 'pat', GH_TOKEN: 'ghp_x' },
      () => fetchRemote(a));
  } finally { _testing.setRunner(null); }
  assert.equal(fetchEnv.GIT_CONFIG_COUNT, '2');
  assert.equal(fetchEnv.GIT_CONFIG_VALUE_0, '', 'the empty reset entry comes first');
  assert.equal(fetchEnv.GIT_CONFIG_VALUE_1, 'Authorization: Bearer srvtok');
  assert.equal(fetchEnv.WORCA_BB_SERVER_TOKEN, undefined);
  assert.equal(fetchEnv.WORCA_BB_TOKEN, undefined);
  assert.equal(fetchEnv.WORCA_ADO_TOKEN, undefined);
  assert.equal(fetchEnv.GH_TOKEN, undefined);
});

test('a fast-forward on a Bitbucket remote merges with the Bitbucket read helper', { skip: process.platform === 'win32' }, async () => {
  const { a, push } = await world();
  await push('m.txt', 'two'); await fetchRemote(a);
  let mergeOpts = null;
  _testing.setRunner((args, opts) => {
    const bb = answerBitbucketUrl(args);
    if (bb) return bb;
    if (args[0] === 'merge') mergeOpts = opts;
    return _testing.defaultRun(args, opts);
  });
  let r;
  try {
    r = await withEnv({ ...NO_ADO, ...NO_BB, WORCA_BB_TOKEN: 'bbtok' }, () => fastForward(a, { base: 'dev' }));
  } finally { _testing.setRunner(null); }
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(mergeOpts.env.WORCA_BB_GIT_TOKEN, 'bbtok');
  assert.equal(mergeOpts.env.GH_TOKEN, undefined);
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
  const t = performance.now();
  assert.equal(scrubGitText(`${'a'.repeat(300_000)} ssh://bot:pw@host/x`, 400_000).endsWith(' ssh://***@host/x'), true);
  assert.ok(performance.now() - t < 1000, `${Math.round(performance.now() - t)} ms`);
});

async function hidden() {
  const dir = join(root, `ff${++n}`);
  g(root, 'init', '-q', dir);
  await writeFile(join(dir, 'f.txt'), 'one\n'); g(dir, 'add', '-A'); g(dir, 'commit', '-qm', 'init');
  const wt = `${dir}-run`;
  g(dir, 'worktree', 'add', '-q', '-b', 'run', wt);
  const work = async (file) => { await writeFile(join(wt, file), `${file}\n`); g(wt, 'add', '-A'); g(wt, 'commit', '-qm', file); return g(wt, 'rev-parse', 'HEAD'); };
  return { dir, wt, work };
}

test('fastForwardTo: checked out here + clean → merge --ff-only moves dev and the working tree', async () => {
  const { dir, work } = await hidden();
  const to = await work('a.txt');
  const r = await fastForwardTo(dir, { base: 'dev', to });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.commits, 1);
  assert.equal(g(dir, 'rev-parse', 'dev'), to);
  assert.equal(await readFile(join(dir, 'a.txt'), 'utf8'), 'a.txt\n', 'the main checkout got the file');
});

test('fastForwardTo: a dirty checkout of the base is refused and left untouched', async () => {
  const { dir, work } = await hidden();
  const before = g(dir, 'rev-parse', 'dev');
  const to = await work('a.txt');
  await writeFile(join(dir, 'f.txt'), 'local edit\n');
  const r = await fastForwardTo(dir, { base: 'dev', to });
  assert.equal(r.ok, false); assert.equal(r.kind, 'dirty');
  assert.equal(g(dir, 'rev-parse', 'dev'), before);
  assert.equal(await readFile(join(dir, 'f.txt'), 'utf8'), 'local edit\n');
});

test('fastForwardTo: a person who switches branches while git answers keeps that branch where it was', async () => {
  const { dir, work } = await hidden();
  const before = g(dir, 'rev-parse', 'dev');
  const to = await work('a.txt');
  _testing.setRunner((args, opts) => { if (args[0] === 'rev-list') g(dir, 'checkout', '-q', '-b', 'theirs'); return _testing.defaultRun(args, opts); });
  const r = await fastForwardTo(dir, { base: 'dev', to });
  assert.deepEqual([r.ok, r.kind], [false, 'in-use']);
  assert.deepEqual([g(dir, 'rev-parse', 'theirs'), g(dir, 'rev-parse', 'dev')], [before, before]);
});

test('fastForwardTo: an edit made just before the merge is left alone, also with merge.autoStash set', async () => {
  const { dir, work } = await hidden();
  const before = g(dir, 'rev-parse', 'dev');
  const to = await work('f.txt');
  g(dir, 'config', 'merge.autoStash', 'true');
  _testing.setRunner((args, opts) => { if (args[0] === 'merge') writeFileSync(join(dir, 'f.txt'), 'late edit\n'); return _testing.defaultRun(args, opts); });
  const r = await fastForwardTo(dir, { base: 'dev', to });
  assert.deepEqual([r.ok, r.kind, g(dir, 'rev-parse', 'dev')], [false, 'dirty', before]);
  assert.equal(await readFile(join(dir, 'f.txt'), 'utf8'), 'late edit\n');
});

test('fastForwardTo: base not checked out anywhere → CAS update-ref; HEAD stays where it was', async () => {
  const { dir, work } = await hidden();
  g(dir, 'checkout', '-q', '-b', 'elsewhere');
  const to = await work('a.txt');
  const r = await fastForwardTo(dir, { base: 'dev', to });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(g(dir, 'rev-parse', 'dev'), to);
  assert.equal(g(dir, 'rev-parse', '--abbrev-ref', 'HEAD'), 'elsewhere');
});

test('fastForwardTo: base moved since the run started → diverged, nothing moves', async () => {
  const { dir, work } = await hidden();
  const to = await work('a.txt');
  await writeFile(join(dir, 'm.txt'), 'm\n'); g(dir, 'add', 'm.txt'); g(dir, 'commit', '-qm', 'moved');
  const moved = g(dir, 'rev-parse', 'dev');
  const r = await fastForwardTo(dir, { base: 'dev', to });
  assert.equal(r.ok, false); assert.equal(r.kind, 'diverged');
  assert.equal(g(dir, 'rev-parse', 'dev'), moved);
});

test('fastForwardTo: base checked out in ANOTHER worktree → in-use; missing base; bad target; no-op', async () => {
  const { dir, work } = await hidden();
  const to = await work('a.txt');
  g(dir, 'checkout', '-q', '-b', 'elsewhere');
  g(dir, 'worktree', 'add', '-q', `${dir}-other`, 'dev');
  assert.equal((await fastForwardTo(dir, { base: 'dev', to })).kind, 'in-use');
  assert.equal((await fastForwardTo(dir, { base: 'nope', to })).kind, 'missing');
  assert.equal((await fastForwardTo(dir, { base: 'dev', to: '--force' })).kind, 'bad-target');
  const same = await fastForwardTo(dir, { base: 'run', to });
  assert.deepEqual([same.ok, same.commits], [true, 0]);
});

test('fastForwardTo: never replaces an IGNORED local file that the run\'s commits add → dirty, file untouched', async () => {
  const { dir, wt } = await hidden();
  const excl = join(root, `excl${n}`);
  await writeFile(excl, 'secret.json\n');
  g(dir, 'config', 'core.excludesFile', excl);
  await writeFile(join(dir, 'secret.json'), 'mine\n');
  await writeFile(join(wt, 'secret.json'), 'run\n');
  g(wt, 'add', '-f', 'secret.json'); g(wt, 'commit', '-qm', 'secret');
  const to = g(wt, 'rev-parse', 'HEAD');
  const r = await fastForwardTo(dir, { base: 'dev', to });
  assert.equal(r.ok, false); assert.equal(r.kind, 'dirty', JSON.stringify(r));
  assert.notEqual(g(dir, 'rev-parse', 'dev'), to, 'dev did not move');
  assert.equal(await readFile(join(dir, 'secret.json'), 'utf8'), 'mine\n');
});

async function hiddenDeep() {
  const dir = join(root, `ffd${++n}`);
  g(root, 'init', '-q', dir);
  for (const f of ['f.txt', 'g.txt', 'h.txt']) { await writeFile(join(dir, f), `${f}\n`); g(dir, 'add', '-A'); g(dir, 'commit', '-qm', f); }
  const wt = `${dir}-run`;
  g(dir, 'worktree', 'add', '-q', '-b', 'run', wt);
  await writeFile(join(wt, 'a.txt'), 'a\n'); g(wt, 'add', '-A'); g(wt, 'commit', '-qm', 'a');
  return { dir, to: g(wt, 'rev-parse', 'HEAD'), before: g(dir, 'rev-parse', 'dev') };
}
const holders = (dir, sha) => g(dir, 'branch', '-a', '--contains', sha).split('\n').map((l) => l.replace(/^[*+ ]+/, '').trim()).filter(Boolean);

async function whileSilent(re, call, nth = 1) {
  let seen = 0;
  _testing.setRunner((args, opts) => (re.test(args.join(' ')) && ++seen >= nth
    ? Promise.resolve({ ok: false, stdout: '', stderr: '', code: -1, timedOut: true }) : _testing.defaultRun(args, opts)));
  try { return await call(); } finally { _testing.setRunner(null); assert.ok(seen >= nth, `${re} was asked`); }
}

test('nothing moves, and nobody is blamed, while git does not say where a branch is checked out', async () => {
  const { a, push } = await world();
  await push('g.txt', 'two');
  await fetchRemote(a);
  g(a, 'checkout', '-q', '-b', 'feat');
  const before = g(a, 'rev-parse', 'dev');
  const to = g(a, 'commit-tree', 'dev^{tree}', '-p', 'dev', '-m', 'work');
  const reads = [[/^worktree list/, 1], [/^worktree list/, 2], [/^symbolic-ref/, 1], [/^symbolic-ref/, 2]];
  for (const [re, nth] of [...reads, [/^update-ref/, 1]]) {
    const r = await whileSilent(re, () => fastForward(a, { base: 'dev' }), nth);
    assert.deepEqual([r.ok, r.kind, r.uncompared, /^git (gave no answer|did not say)/.test(r.error)], [false, 'failed', true, true], `${re} ${nth}`);
  }
  for (const [re, nth] of [...reads, [/^merge-base/, 1], [/--git-common-dir/, 1], [/--git-common-dir/, 2], [/^update-ref/, 1]]) {
    const r = await whileSilent(re, () => fastForwardTo(a, { base: 'dev', to }), nth);
    assert.deepEqual([r.ok, r.kind, r.uncompared, /^git (gave no answer|did not say)/.test(r.error)], [false, 'failed', true, true], `${re} ${nth}`);
  }
  assert.equal(g(a, 'rev-parse', 'dev'), before);
  g(a, 'update-ref', 'refs/remotes/origin/only', before);
  const made = await whileSilent(/^branch --track/, () => ensureLocalBranch(a, { base: 'only' }));
  assert.deepEqual([made.ok, made.uncompared, /^git gave no answer/.test(made.error)], [false, true, true]);
  const run = await whileSilent(/^worktree list/, () => syncBaseForRun(a, { base: 'dev' }));
  assert.deepEqual([run.result, run.reason], ['remote-start', 'failed']);
  assert.match(run.log.at(-1), /not moving dev \(failed: git gave no answer in /);
  g(a, 'update-ref', 'refs/heads/dev', to);
  const s = await whileSilent(/^symbolic-ref/, () => syncStatus(a, { base: 'dev' }));
  assert.deepEqual([s.state, s.ahead, s.behind, s.detached], ['diverged', 1, 1, false]);
  assert.equal((await whileSilent(/^symbolic-ref/, () => syncBaseForRun(a, { base: 'dev' }))).result, 'diverged');
});

test('a merge into a branch says that git gave no answer, not that the folder is on another branch', async () => {
  const { a, push } = await world();
  await push('g.txt', 'two');
  await fetchRemote(a);
  const baseSha = g(a, 'rev-parse', 'origin/dev');
  g(a, 'checkout', '-q', '-b', 'feat'); g(a, 'commit', '-q', '--allow-empty', '-m', 'work');
  const headSha = g(a, 'rev-parse', 'feat');
  const merge = () => mergeBaseInto(a, { feature: 'feat', baseSha, headSha });
  for (const call of [merge, () => startConflictMerge(a, { feature: 'feat', baseSha })]) {
    const r = await whileSilent(/^symbolic-ref/, call);
    assert.deepEqual([r.ok, r.uncompared, /^git gave no answer/.test(r.error)], [false, true, true]);
  }
  g(a, 'checkout', '-q', 'dev');
  for (const [re, nth] of [[/^worktree list/, 2], [/^update-ref/, 1]]) {
    const r = await whileSilent(re, merge, nth);
    assert.deepEqual([r.ok, r.kind, r.uncompared], [false, 'failed', true], String(re));
  }
  assert.equal(g(a, 'rev-parse', 'feat'), headSha);
});

test('fastForwardTo: a rebase git does not tell about is not "no rebase"', async () => {
  const { dir, to, before } = await hiddenDeep();
  spawnSync('git', ['-C', dir, 'rebase', '-q', '-x', 'false', 'HEAD~1'], { encoding: 'utf8' });
  const r = await whileSilent(/--git-common-dir/, () => fastForwardTo(dir, { base: 'dev', to }));
  assert.deepEqual([r.ok, r.uncompared], [false, true]);
  assert.equal(g(dir, 'rev-parse', 'refs/heads/dev'), before, 'dev did not move under the rebase');
});

test('fastForwardTo: a rebase of the base in progress (HEAD detached) → in-use; aborting it never orphans the run', async () => {
  const { dir, to, before } = await hiddenDeep();
  spawnSync('git', ['-C', dir, 'rebase', '-q', '-x', 'false', 'HEAD~1'], { encoding: 'utf8' });
  assert.equal(spawnSync('git', ['-C', dir, 'symbolic-ref', '-q', 'HEAD']).status, 1, 'HEAD is detached mid-rebase');
  const r = await fastForwardTo(dir, { base: 'dev', to });
  assert.equal(r.ok, false, JSON.stringify(r)); assert.equal(r.kind, 'in-use'); assert.match(r.error, /rebase/);
  assert.equal(g(dir, 'rev-parse', 'refs/heads/dev'), before, 'dev did not move under the rebase');
  g(dir, 'rebase', '--abort');
  assert.ok(holders(dir, to).includes('run'), 'the run\'s work is still on a branch');
});

test('fastForwardTo: a bisect started from the base (HEAD detached) → in-use, dev untouched', async () => {
  const { dir, to, before } = await hiddenDeep();
  g(dir, 'bisect', 'start', 'HEAD', 'HEAD~2');
  assert.equal(spawnSync('git', ['-C', dir, 'symbolic-ref', '-q', 'HEAD']).status, 1, 'bisect detached HEAD');
  const r = await fastForwardTo(dir, { base: 'dev', to });
  assert.equal(r.ok, false); assert.equal(r.kind, 'in-use'); assert.match(r.error, /bisect/);
  assert.equal(g(dir, 'rev-parse', 'refs/heads/dev'), before);
  g(dir, 'bisect', 'reset');
});

test('fastForwardTo: base moved while NOT checked out (update-ref path) → diverged, the moved commit stays on dev', async () => {
  const { dir, work } = await hidden();
  const to = await work('a.txt');
  await writeFile(join(dir, 'm.txt'), 'm\n'); g(dir, 'add', 'm.txt'); g(dir, 'commit', '-qm', 'moved');
  const moved = g(dir, 'rev-parse', 'dev');
  g(dir, 'checkout', '-q', '-b', 'elsewhere');
  const r = await fastForwardTo(dir, { base: 'dev', to });
  assert.equal(r.ok, false); assert.equal(r.kind, 'diverged');
  assert.equal(g(dir, 'rev-parse', 'refs/heads/dev'), moved, 'a raw update-ref would have dropped the moved commit');
});

test('fastForwardTo: an untracked local file at a path the run adds → refused, the file and dev untouched', async () => {
  const { dir, work } = await hidden();
  const before = g(dir, 'rev-parse', 'dev');
  const to = await work('a.txt');
  await writeFile(join(dir, 'a.txt'), 'mine\n');
  const r = await fastForwardTo(dir, { base: 'dev', to });
  assert.equal(r.ok, false, JSON.stringify(r)); assert.equal(r.kind, 'dirty');
  assert.equal(g(dir, 'rev-parse', 'dev'), before);
  assert.equal(await readFile(join(dir, 'a.txt'), 'utf8'), 'mine\n');
});

const ok = (stdout = '') => Promise.resolve({ ok: true, stdout, stderr: '', code: 0, timedOut: false });

test('readBlob: an id that is not a full object id is refused with no git call', async () => {
  const calls = [];
  _testing.setRunner((args) => { calls.push(args); return ok(); });
  try {
    for (const oid of ['HEAD:x', '-x']) {
      const r = await readBlob('/p', oid);
      assert.equal(r.ok, false); assert.equal(r.kind, 'bad-request', oid);
    }
  } finally { _testing.setRunner(null); }
  assert.deepEqual(calls, []);
});

test('readBlob: cat-file -s then blob <oid> with the base remote\'s read credential, never a GitHub token', async () => {
  const oid = 'a'.repeat(40);
  const calls = [];
  _testing.setRunner((args, opts) => {
    const az = answerAzureUrl(args);
    if (az) return az;
    if (args[0] === 'cat-file') { calls.push({ args, opts }); return ok(args[1] === '-s' ? '5\n' : '## T\n'); }
    return Promise.resolve({ ok: false, stdout: '', stderr: 'unexpected', code: 1, timedOut: false });
  });
  let r;
  try {
    r = await withEnv({ ...NO_ADO, WORCA_ADO_TOKEN: 'pat', GH_TOKEN: 'ghp_x' }, () => readBlob('/p', oid));
  } finally { _testing.setRunner(null); }
  assert.deepEqual(r, { ok: true, text: '## T\n' });
  assert.deepEqual(calls.map((c) => c.args), [['cat-file', '-s', oid], ['cat-file', 'blob', oid]]);
  for (const call of calls) {
    assert.equal(call.opts.cwd, '/p');
    assert.equal(call.opts.env.WORCA_ADO_GIT_TOKEN, 'pat');
    assert.equal(call.opts.env.GH_TOKEN, undefined);
  }
  assert.equal(calls[0].opts.timeoutMs, calls[1].opts.timeoutMs);
});

test('readBlob: a blob over the size limit is too-large and never read', async () => {
  const oid = 'd'.repeat(40);
  const calls = [];
  _testing.setRunner((args) => {
    calls.push(args);
    return args[0] === 'cat-file' ? ok(args[1] === '-s' ? '2000000\n' : 'x') : Promise.resolve({ ok: false, stdout: '', stderr: '', code: 1, timedOut: false });
  });
  let r;
  try { r = await readBlob('/p', oid); } finally { _testing.setRunner(null); }
  assert.equal(r.ok, false); assert.equal(r.kind, 'too-large'); assert.ok(r.error);
  assert.deepEqual(calls.filter((a) => a[0] === 'cat-file'), [['cat-file', '-s', oid]]);
});

test('readBlob: a refused read is auth, a slow one timeout; cat-file is a network command', async () => {
  const oid = 'b'.repeat(64);
  const run = (answer) => {
    _testing.setRunner((args) => (args[0] === 'cat-file' ? Promise.resolve(answer) : Promise.resolve({ ok: false, stdout: '', stderr: '', code: 1, timedOut: false })));
    return readBlob('/p', oid).finally(() => _testing.setRunner(null));
  };
  const auth = await run({ ok: false, stdout: '', stderr: 'fatal: Authentication failed', code: 128, timedOut: false });
  assert.equal(auth.ok, false); assert.equal(auth.kind, 'auth'); assert.equal(auth.error, 'fatal: Authentication failed');
  const slow = await run({ ok: false, stdout: '', stderr: '', code: -1, timedOut: true });
  assert.equal(slow.ok, false); assert.equal(slow.kind, 'timeout');
  assert.equal(_testing.NETWORK_CMDS.has('cat-file'), true);
});

test('readBlob: in a blobless clone a changed template is fetched lazily from the host; an unreachable host is ok:false', async () => {
  const dir = tmpDir('git-sync-blob-');
  worlds.push(dir);
  const host = join(dir, 'host.git');
  g(dir, 'init', '-q', '--bare', 'host.git');
  g(host, 'config', 'uploadpack.allowfilter', 'true');
  g(host, 'config', 'uploadpack.allowanysha1inwant', 'true');
  g(dir, 'clone', '-q', host, 'work');
  const work = join(dir, 'work');
  mkdirSync(join(work, '.github'));
  writeFileSync(join(work, '.github', 'pull_request_template.md'), '## Old\n');
  g(work, 'add', '-A'); g(work, 'commit', '-qm', 'old'); g(work, 'push', '-q', 'origin', 'dev');
  g(dir, 'clone', '-q', '--filter=blob:none', pathToFileURL(host).href, 'clone');
  const clone = join(dir, 'clone');
  writeFileSync(join(work, '.github', 'pull_request_template.md'), '## New\n');
  g(work, 'commit', '-qam', 'new'); g(work, 'push', '-q', 'origin', 'dev');
  g(clone, 'fetch', '-q', 'origin');
  const oid = g(clone, 'rev-parse', 'refs/remotes/origin/dev:.github/pull_request_template.md');
  assert.match(g(clone, 'rev-list', '--objects', '--missing=print', 'refs/remotes/origin/dev'), new RegExp(`\\?${oid}`), 'the new blob is missing');
  renameSync(host, `${host}.away`);
  const gone = await readBlob(clone, oid);
  assert.equal(gone.ok, false, JSON.stringify(gone));
  renameSync(`${host}.away`, host);
  assert.deepEqual(await readBlob(clone, oid), { ok: true, text: '## New\n' });
});

test('a program\'s long output keeps what failed and why: the middle goes, then git\'s advice, and no credential stays', () => {
  const npm = `Command failed: npm ci --omit=dev\n${'npm warn deprecated left-pad@1.0.0: use something else\n'.repeat(80)}`
    + `npm error code E401\nnpm error the registry refused npm_${'a1B2'.repeat(9)} at https://bot:pw@npm.example/x\nnpm error A complete log of this run can be found in: /tmp/x.log`;
  const said = scrubGitText(npm);
  assert.ok(said.length <= 2000, `${said.length}`);
  assert.match(said, /^Command failed: npm ci --omit=dev\n…\n/);
  assert.ok(said.endsWith('npm error code E401\nnpm error the registry refused npm_*** at https://***@npm.example/x\nnpm error A complete log of this run can be found in: /tmp/x.log'), said.slice(-300));
  assert.equal(scrubGitText(said), said, 'a second scrub changes nothing');
  const line = scrubGitText(`start ${'x'.repeat(5000)} end`, 100);
  assert.ok(line.length <= 100 && line.startsWith('start x') && line.endsWith('x end'), 'one long line keeps both ends too');

  const push = "To ../origin.git\n ! [rejected]        feat -> feat (fetch first)\nerror: failed to push some refs to '../origin.git'";
  const advice = '\nhint: Updates were rejected because the remote contains work that you do not\nhint: have locally.';
  assert.equal(scrubGitTail(push + advice), push, 'the advice never stands in for the reason');
  assert.equal(scrubGitText(push + advice), push + advice, 'a text that fits stays whole');
  assert.equal(scrubGitText(push + advice, push.length), push, 'the advice goes before a word of the reason does');
  assert.equal(scrubGitTail('hint: nothing but advice'), 'hint: nothing but advice');
});
