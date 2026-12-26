import { mock, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { tmpDir } from './helpers/tmp.mjs';
import { withNoGit } from './helpers/git-off.mjs';
import { gitCalls } from './helpers/git-calls.mjs';
import { withEnv } from './helpers/with-env.mjs';
import { checkRows } from './helpers/rows.mjs';
import { gitMissingResult, notSeenBy, unseenIn } from '../src/core/git-available.mjs';
import { _testing as guard } from '../src/core/git-guard.mjs';
import { runGit, GIT_ENV_DROP } from '../src/core/git-run.mjs';
import { workInBase, _testing as inBase } from '../src/core/in-base.mjs';
import { clearStaleGitLocks } from '../src/core/git-lock.mjs';
import { importCandidates } from '../src/core/workspace-import.mjs';
import { gitOutput as mapGit } from '../src/core/workspace-map/files.mjs';
import { ensureTestCopy, projectUnsupported } from '../src/core/workflow-tests/project-copy.mjs';
import { pushBranch, _testing as gitInfo } from '../src/core/git-info.mjs';
import { commitStagedWork, runGitCapture } from '../src/core/worktree.mjs';
import { _resetForTests } from '../src/core/db.mjs';
import { templateRepo } from './helpers/git-dir.mjs';

const POSIX = { skip: process.platform === 'win32' ? 'the stand-in git is a shell script' : false };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

function fakeGit(body) {
  const dir = tmpDir('git-run-');
  const bin = join(dir, 'bin');
  const log = join(dir, 'log');
  mkdirSync(bin);
  writeFileSync(join(bin, 'git'), `#!/bin/sh
LOG='${log}'
if [ "$1 $2" = 'config --list' ]; then echo listing >> "$LOG"; exit 0; fi
[ "$1" = warm ] && exit 0
echo "call $*" >> "$LOG"
${body}
`);
  chmodSync(join(bin, 'git'), 0o755);
  const lines = () => (existsSync(log) ? readFileSync(log, 'utf8').split('\n').filter(Boolean) : []);
  const PATH = `${bin}${delimiter}${process.env.PATH}`;
  const run = (args, { env, ...opts } = {}) => runGit(dir, args, { env: { PATH, ...env }, ...opts });
  // Why: macOS checks a new script on its first run, which can outlast a time limit: call warm() first.
  return { dir, lines, first: (fn) => withEnv({ PATH }, fn), run, warm: () => run(['warm'], { guard: false }) };
}
const checkRowsTogether = (rows) => checkRows(rows.map(({ name, run }) => {
  const done = run();
  done.catch(() => {});
  return { name, run: () => done };
}));
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const logged = (g, word) => Number(g.lines().find((l) => l.startsWith(`${word} `)).split(' ')[1]);
async function until(ok, ms) {
  for (const end = Date.now() + ms; Date.now() < end; await wait(20)) if (ok()) return true;
  return ok();
}
const BUSY = 'i=0; while [ $i -lt 200 ]; do sleep 0.05; i=$((i+1)); done';

test('without git the answer is the shared "git is missing" one, and nothing is started', POSIX, async (t) => {
  withNoGit(t);
  const g = fakeGit('echo hi');
  const before = guard.listings();
  assert.deepEqual(await g.run(['status']), gitMissingResult());
  assert.deepEqual(await g.run(['status'], { guard: false }), gitMissingResult());
  assert.deepEqual(g.lines(), []);
  assert.equal(guard.listings(), before);
});

test('the answer of a call that ends by itself', POSIX, async () => {
  const g = fakeGit('echo out; echo err >&2; [ "$1" = bad ] && exit 3; exit 0');
  await checkRows([
    { name: 'exit 0', run: async () => assert.deepEqual(await g.run(['good']), { ok: true, stdout: 'out\n', stderr: 'err\n', code: 0 }) },
    { name: 'its own exit code', run: async () => assert.deepEqual(await g.run(['bad']), { ok: false, stdout: 'out\n', stderr: 'err\n', code: 3 }) },
    { name: 'ended by a signal of someone else: no exit code', run: async () => assert.deepEqual(await fakeGit('kill -9 $$').run(['x']), { ok: false, stdout: '', stderr: '', code: -1 }) },
    { name: 'arguments pass as they are', run: async () => {
      await g.run(['log', '--format=%H %s', '--', 'a b']);
      assert.ok(g.lines().includes('call log --format=%H %s -- a b'));
    } },
    { name: 'no such folder is an answer, not a throw', run: async () => {
      const r = await runGit(join(g.dir, 'gone'), ['status']);
      assert.equal(r.ok, false);
      assert.equal(r.code, -1);
      assert.match(r.stderr, /ENOENT/);
    } },
    { name: 'timeout 0 is no limit', run: async () => {
      const slow = fakeGit('sleep 0.3; echo late');
      assert.deepEqual(await slow.run(['x'], { timeout: 0 }), { ok: true, stdout: 'late\n', stderr: '', code: 0 });
    } },
    { name: 'a call its caller gave up on', run: async () => {
      const slow = fakeGit(BUSY);
      const stop = new AbortController();
      setTimeout(() => stop.abort(), 200);
      const r = await slow.run(['x'], { signal: stop.signal });
      assert.equal(r.ok, false);
      assert.equal(r.code, -1);
      assert.match(r.stderr, /aborted/);
      assert.equal('timedOut' in r, false);
    } },
  ]);
});

test('git only warns about a folder it cannot open: an answer without what is in it is a failed call, whatever language the server runs in', POSIX, async () => {
  const says = (why) => fakeGit(`echo "language $LANGUAGE"; echo "warning: could not open directory 'a: deep/': ${why}" >&2`);
  await withEnv({ LANGUAGE: 'de' }, () => checkRows([
    ['Too many open files', false], ['Too many open files in system', false], ['Input/output error', false],
    ['No such file or directory', true], ['Not a directory', true],
    ['Permission denied', true], ['Operation not permitted', true], ['File name too long', true], ['Filename too long', true],
  ].map(([why, ok]) => ({ name: why, run: async () => {
    const r = await says(why).run(['status', '--porcelain']);
    assert.deepEqual([r.ok, r.code, r.stdout, r.stderr.includes(why)], [ok, 0, 'language en\n', true]);
  } }))));
  assert.equal(await withEnv({ LANGUAGE: 'de' }, async () => (await fakeGit('echo "$LANGUAGE"').run(['commit'], { hooks: true })).stdout), 'de\n', 'a hook of the person speaks their language');
});

test('notSeenBy: git\'s line about a folder or a tracked file that it could not look at; nothing for a file of its own, or for words that are not git\'s', () => {
  const shut = 'could not open directory \'a: deep/\': Permission denied';
  for (const [stderr, want] of [
    [`warning: in the working copy of 'x', LF will be replaced by CRLF the next time Git touches it\nwarning: ${shut}\n`, shut],
    ['src/a: b.txt: Permission denied\nsrc/c.txt: Permission denied\n', 'src/a: b.txt: Permission denied'],
    ...['Operation not permitted', 'Input/output error', 'Stale file handle', 'Stale NFS file handle'].map((why) => [`src/a.txt: ${why}\n`, `src/a.txt: ${why}`]),
    ['warning: unable to access \'.gitignore\': Permission denied\nwarning: unable to access \'/home/x/.config/git/ignore\': Permission denied\n', ''],
    ['error: cannot lstat \'src/a.txt\': Permission denied\n', ''],
    ['the filter says: Permission denied to read the news\n', ''],
    ...['/opt/filter.sh', '../filter.sh', './filter.sh'].map((prog) => [`${prog} 'a.dat': ${prog}: Permission denied\nerror: external filter '${prog} %f' failed 126\n`, '']),
    ['', ''], [undefined, ''],
  ]) assert.deepEqual([notSeenBy({ stderr }), unseenIn({ stderr: '' }, { stderr })], [want, want ? { unseen: true } : {}], stderr);
});

test('a character split over two reads arrives whole, on both streams', POSIX, async () => {
  const g = fakeGit("printf 'caf\\303'; printf 'na\\303' >&2; sleep 0.2; printf '\\251.txt'; printf '\\257ve' >&2");
  const r = await g.run(['ls-files']);
  assert.equal(r.stdout, 'café.txt');
  assert.equal(r.stderr, 'naïve');
});

test('env adds to the process environment, fullEnv replaces it', POSIX, async () => {
  const g = fakeGit('echo "${WORCA_ROW_A-gone} ${WORCA_ROW_B-gone}"');
  await withEnv({ WORCA_ROW_A: 'a', WORCA_ROW_B: undefined }, () => checkRows([
    { name: 'neither', run: async () => assert.equal((await g.run(['x'])).stdout, 'a gone\n') },
    { name: 'env adds a key and keeps the rest', run: async () => assert.equal((await g.run(['x'], { env: { WORCA_ROW_B: 'b' } })).stdout, 'a b\n') },
    { name: 'env wins over the same key', run: async () => assert.equal((await g.run(['x'], { env: { WORCA_ROW_A: 'z' } })).stdout, 'z gone\n') },
    ...[true, false].map((guarded) => ({ name: `a key taken out of fullEnv stays out (guard: ${guarded})`, run: async () => {
      const fullEnv = { ...process.env, WORCA_ROW_B: 'b', PATH: `${join(g.dir, 'bin')}${delimiter}${process.env.PATH}` };
      delete fullEnv.WORCA_ROW_A;
      const env = { WORCA_ROW_A: 'not read beside fullEnv' };
      assert.equal((await g.run(['x'], { fullEnv, env, guard: guarded })).stdout, 'gone b\n');
    } })),
  ]));
});

test('GIT_ENV_DROP names the keys that point git at another repository; a caller drops them itself', POSIX, async () => {
  assert.deepEqual([...GIT_ENV_DROP], ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_OBJECT_DIRECTORY', 'GIT_COMMON_DIR', 'GIT_PREFIX']);
  const g = fakeGit('echo "$GIT_INDEX_FILE"');
  assert.equal((await g.run(['x'], { env: { GIT_INDEX_FILE: '/tmp/own-index' } })).stdout, '/tmp/own-index\n');
});

test('the guard lists the config first; guard: false skips it', POSIX, async () => {
  const g = fakeGit('env | grep -c core.hooksPath');
  const listingsOf = async (opts) => { const n = guard.listings(); const r = await g.run(['x'], opts); return { r, n: guard.listings() - n }; };
  await checkRows([
    { name: 'guarded by default: one listing, hooks off', run: async () => {
      const { r, n } = await listingsOf();
      assert.equal(n, 1);
      assert.equal(r.stdout, '1\n');
      assert.deepEqual(g.lines().slice(-2), ['listing', 'call x']);
    } },
    { name: 'hooks: true keeps the hooks of the repository, still guarded', run: async () => {
      const { r, n } = await listingsOf({ hooks: true });
      assert.equal(n, 1);
      assert.equal(r.stdout, '0\n');
    } },
    { name: 'guard: false adds no listing', run: async () => {
      const before = g.lines().length;
      const { n } = await listingsOf({ guard: false });
      assert.equal(n, 0);
      assert.deepEqual(g.lines().slice(before), ['call x']);
    } },
  ]);
});

test('a repository the guard refuses: the refusal is the answer and git does not run', POSIX, async () => {
  const g = fakeGit('echo ran');
  const bin = join(g.dir, 'bin', 'git');
  writeFileSync(bin, readFileSync(bin, 'utf8').replace('echo listing >> "$LOG"; exit 0',
    () => "printf 'local\\0file:.git/config\\0remote.origin.uploadpack\\nevil\\0'; exit 0"));
  const r = await g.run(['fetch']);
  assert.deepEqual({ ok: r.ok, stdout: r.stdout, code: r.code }, { ok: false, stdout: '', code: -1 });
  assert.match(r.stderr, /will not run git in .*remote\.origin\.uploadpack/);
  assert.deepEqual(g.lines(), []);
  assert.equal((await g.run(['fetch'], { guard: false })).stdout, 'ran\n');
});

test('startSignal keeps a call from starting, and leaves one that runs alone', POSIX, async () => {
  const stopped = fakeGit('echo done');
  assert.deepEqual([(await stopped.run(['x'], { startSignal: AbortSignal.abort() })).ok, stopped.lines()], [false, []]);
  const late = new AbortController();
  const calls = await gitCalls(() => stopped.run(['x'], { startSignal: late.signal }), { before: () => late.abort() });
  assert.deepEqual(calls.map((c) => c.split(' ')[1]), ['config'], 'stopped while the config is read');
  const stop = new AbortController();
  const held = fakeGit('until [ -e "$LOG.go" ]; do sleep 0.01; done; echo done');
  const r = held.run(['x'], { startSignal: stop.signal });
  assert.ok(await until(() => held.lines().includes('call x'), 10_000));
  stop.abort();
  writeFileSync(join(held.dir, 'log.go'), '');
  assert.deepEqual([(await r).ok, (await r).stdout], [true, 'done\n']);
});

test('past the time limit', POSIX, async () => {
  const past = async (body, opts) => {
    const g = fakeGit(body);
    await g.warm();
    const at = Date.now();
    const r = await g.run(['x'], { timeout: 1_500, guard: false, ...opts });
    return { g, r, took: Date.now() - at };
  };
  await checkRowsTogether([
    { name: "'now' (the default) kills git and answers at once with what git had said", run: async () => {
      const { g, r } = await past(`echo "pid $$" >> "$LOG"; trap 'echo term >> "$LOG"; exit 1' TERM; echo part; echo why >&2; ${BUSY}`);
      assert.deepEqual(r, { ok: false, stdout: 'part\n', stderr: 'why\n', code: -1, timedOut: true });
      assert.ok(await until(() => !alive(logged(g, 'pid')), 2_000), 'git is gone');
      assert.equal(g.lines().includes('term'), false, 'a plain kill: git got no request to stop');
    } },
    { name: "'close' asks git to stop and answers when it has", run: async () => {
      const { g, r } = await past(`trap 'sleep 0.4; echo closed >> "$LOG"; exit 0' TERM; ${BUSY}`, { kill: 'close' });
      assert.ok(g.lines().includes('closed'), 'git had closed before the answer');
      assert.deepEqual(r, { ok: false, stdout: '', stderr: '', code: -1, timedOut: true }, 'a late exit 0 does not make cut output an answer');
    } },
    { name: "'close' does not wait for a program git left running", run: async () => {
      const { g, r, took } = await past('sleep 8 & echo "kid $!" >> "$LOG"; wait', { kill: 'close' });
      process.kill(logged(g, 'kid'));
      assert.equal(r.timedOut, true);
      assert.ok(took < 6_000, `answered after ${took} ms`);
    } },
    { name: "'term' answers at once, asks git to stop, and kills it a second later", run: async () => {
      const { g, r } = await past(`echo "pid $$" >> "$LOG"; trap 'echo term >> "$LOG"' TERM; ${BUSY}`, { kill: 'term' });
      assert.equal(r.timedOut, true);
      assert.ok(alive(logged(g, 'pid')), 'answered while git still runs');
      assert.ok(await until(() => g.lines().includes('term'), 2_000), 'git got the request to stop');
      assert.ok(alive(logged(g, 'pid')), 'and the time to act on it');
      assert.ok(await until(() => !alive(logged(g, 'pid')), 3_000), 'one that does not is killed');
    } },
    { name: 'group: true ends the programs git started too', run: async () => {
      const { g, r } = await past('sleep 8 & echo "kid $!" >> "$LOG"; wait', { kill: 'term', group: true });
      assert.equal(r.timedOut, true);
      assert.ok(await until(() => !alive(logged(g, 'kid')), 3_000), 'the program git started is gone');
    } },
  ]);
});

test('a slow config listing is part of the time limit', POSIX, async () => {
  const g = fakeGit('echo ran');
  const bin = join(g.dir, 'bin', 'git');
  await g.warm();
  writeFileSync(bin, readFileSync(bin, 'utf8').replace('echo listing >> "$LOG"; exit 0', () => 'exec sleep 8'));
  const at = Date.now();
  const r = await g.run(['x'], { timeout: 500 });
  assert.equal(r.ok, false);
  assert.match(r.stderr, /config could not be read/);
  assert.ok(Date.now() - at < 5_000, `answered after ${Date.now() - at} ms`);
});

test('calls for one repository that start together share one config listing, whatever their usual time limits', async () => {
  const dir = templateRepo('git-run', { branch: 'main', user: true, files: { 'a.txt': 'a\n' } });
  const was = guard.setRacyMs(-60_000);
  try {
    guard.clearMemo();
    const before = guard.listings();
    const all = await Promise.all([120_000, undefined, 0, 30_000].map((timeout) => runGit(dir, ['rev-parse', 'HEAD'], { timeout })));
    assert.equal(new Set(all.map((r) => r.stdout)).size, 1);
    assert.equal(guard.listings() - before, 1);
  } finally { guard.setRacyMs(was); }
});

function inAProcessThatExits(g, code) {
  const child = spawnSync(process.execPath, ['--input-type=module', '-e', `
    import { existsSync, readFileSync } from 'node:fs';
    import { runGit } from ${JSON.stringify(new URL('../src/core/git-run.mjs', import.meta.url).href)};
    const [dir, bin, log] = process.argv.slice(1);
    const fetch = (opts) => runGit(dir, ['fetch'], { group: true, guard: false, env: { PATH: bin + ':' + process.env.PATH }, ...opts });
    ${code}
  `, g.dir, join(g.dir, 'bin'), join(g.dir, 'log')], { env: { ...process.env, WORCA_GIT: '1' }, encoding: 'utf8', timeout: 7_000 });
  assert.equal(child.status, 0, child.stderr);
}

test('a group still running when this process ends is ended with it', POSIX, async () => {
  const g = fakeGit('echo "pid $$" >> "$LOG"; exec sleep 8');
  inAProcessThatExits(g, "fetch(); setInterval(() => { if (existsSync(log) && readFileSync(log, 'utf8').includes('pid ')) process.exit(0); }, 20);");
  assert.ok(await until(() => !alive(logged(g, 'pid')), 2_000), 'the detached git is gone');
});

test('a git that ignores the request to stop is killed when this process exits, even right after its call was answered', POSIX, async () => {
  const g = fakeGit(`trap '' TERM; echo "pid $$" >> "$LOG"; printf 0123456789; ${BUSY}`);
  inAProcessThatExits(g, "fetch({ kill: 'term', maxBytes: 4 }).then((r) => process.exit(r.truncated ? 0 : 1));");
  assert.ok(await until(() => !alive(logged(g, 'pid')), 2_000), 'the detached git is gone');
});

test('past maxBytes the call answers ok with what fits, and git is stopped', POSIX, async () => {
  await checkRowsTogether(['now', 'close', 'term'].map((mode) => ({ name: mode, run: async () => {
    const g = fakeGit(`echo "pid $$" >> "$LOG"; printf 0123456789abcdef; ${BUSY}`);
    assert.deepEqual(await g.run(['log'], { maxBytes: 10, kill: mode }), { ok: true, stdout: '0123456789', stderr: '', code: 0, truncated: true });
    assert.ok(await until(() => !alive(logged(g, 'pid')), 3_000), 'git is gone');
  } })));
  const g = fakeGit('printf 0123456789');
  assert.deepEqual(await g.run(['log'], { maxBytes: 10 }), { ok: true, stdout: '0123456789', stderr: '', code: 0 }, 'exactly the limit is not past it');
});

const plainGit = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
function mergedRepo() {
  const dir = templateRepo('git-run', { branch: 'main', user: true, files: { 'a.txt': 'a\n' } });
  const start = plainGit(dir, 'rev-parse', 'HEAD');
  plainGit(dir, 'checkout', '-q', '-b', 'work');
  plainGit(dir, 'commit', '-q', '--allow-empty', '-m', 'work');
  plainGit(dir, 'checkout', '-q', 'main');
  plainGit(dir, 'merge', '-q', '--ff-only', 'work');
  return { dir, start };
}
function staleLock(dir) {
  const lock = join(dir, '.git', 'index.lock');
  writeFileSync(lock, '');
  const old = Date.now() / 1000 - 3600;
  utimesSync(lock, old, old);
  return lock;
}

test('without git its callers start none, a swapped-in runner included', POSIX, async (t) => {
  const { dir, start } = mergedRepo();
  const lock = staleLock(dir);
  const seen = [];
  inBase.setRunner((args) => { seen.push(args); return { ok: true, code: 0, stdout: '' }; });
  t.after(() => inBase.reset());
  withNoGit(t);
  const g = fakeGit('echo ran');
  await g.first(() => checkRows([
    { name: 'in-base', run: async () => {
      assert.equal(await workInBase({ repoDir: dir, feature: 'work', source: 'main', startSha: start }), null);
      assert.deepEqual(seen, []);
    } },
    { name: 'git-lock', run: async () => { assert.deepEqual(await clearStaleGitLocks(dir), []); assert.ok(existsSync(lock)); } },
    { name: 'workspace-import', run: async () => assert.equal((await importCandidates([dir])).candidates.length, 1) },
    { name: 'the workspace map', run: async () => assert.equal(await mapGit(dir, ['ls-files']), null) },
  ]));
  assert.deepEqual(g.lines(), []);
});

test('a repository whose config the guard refuses still answers the read-only callers', POSIX, async (t) => {
  t.after(() => inBase.reset());
  const { dir, start } = mergedRepo();
  plainGit(dir, 'config', 'remote.origin.uploadpack', 'evil');
  assert.equal((await runGit(dir, ['rev-parse', 'HEAD'])).ok, false, 'the guard refuses this one');
  await checkRows([
    { name: 'in-base', run: async () => assert.deepEqual(await workInBase({ repoDir: dir, feature: 'work', source: 'main', startSha: start }), { base: 'main' }) },
    { name: 'git-lock', run: async () => { const lock = staleLock(dir); assert.deepEqual((await clearStaleGitLocks(dir)).map((l) => l.kind), ['index']); assert.equal(existsSync(lock), false); } },
    { name: 'workspace-import', run: async () => assert.equal((await importCandidates([dir])).candidates[0].problem ?? null, null) },
  ]);
});

test('an answer cut at the size cap is a failed call where half of it would mislead', POSIX, async () => {
  const g = fakeGit('head -c 70000000 /dev/zero');
  await g.first(() => checkRows([
    { name: 'the workspace map: no listing rather than a short one', run: async () => {
      assert.equal(await mapGit(g.dir, ['ls-files'], { maxBuffer: 1000 }), null);
      assert.equal((await mapGit(g.dir, ['ls-files'])).length, 70_000_000);
    } },
    { name: 'the test copy', run: () => assert.rejects(projectUnsupported({ projectDir: g.dir, sha: 'HEAD' }), { code: 'NOT_READY' }) },
  ]));
});

test('git-info and worktree keep their own words for a call past its limit', POSIX, async () => {
  const g = fakeGit(`echo half >&2; [ "$1" = quiet ] && exit 0; ${BUSY}`);
  await g.warm();
  await g.first(() => checkRowsTogether([
    { name: 'git-info names the limit', run: async () => assert.equal((await gitInfo.defaultRun('git', ['x'], { cwd: g.dir, timeout: 1_500 })).stderr, 'git timed out after 1500 ms') },
    { name: 'worktree adds what git said', run: async () => assert.equal((await runGitCapture(g.dir, ['x'], { timeoutMs: 1_500 })).stderr, 'git timed out: half\n') },
    { name: 'a call inside its limit has only what git said', run: async () => assert.equal((await runGitCapture(g.dir, ['quiet'], { timeoutMs: 9_000 })).stderr, 'half\n') },
  ]));
});

test('a push has no time limit: one that takes a day still ends by itself', POSIX, async () => {
  const g = fakeGit('until [ -e "$LOG.go" ]; do sleep 0.01; done');
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    const pushed = g.first(() => pushBranch(g.dir, 'feat'));
    await new Promise((r) => { const look = setInterval(() => { if (g.lines().includes('call push -u origin feat')) { clearInterval(look); r(); } }, 10); });
    mock.timers.tick(24 * 3_600_000);
    writeFileSync(join(g.dir, 'log.go'), '');
    assert.equal((await pushed).ok, true);
  } finally { mock.timers.reset(); }
});

test('what a caller took out of the environment does not reach git, nor a hook git starts', POSIX, async () => {
  const g = fakeGit('echo "seen ${WORCA_ROW_A-no} ${GIT_DIR-no}" >> "$LOG"');
  const seen = () => [...new Set(g.lines().filter((l) => l.startsWith('seen ')))];
  await withEnv({ WORCA_ROW_A: 'a', GIT_DIR: join(g.dir, 'elsewhere') }, () => g.first(() => checkRows([
    { name: 'the workspace map and the test copy: no GIT_DIR of a hook Worca runs in', run: async () => {
      await mapGit(g.dir, ['ls-files']);
      await projectUnsupported({ projectDir: g.dir, sha: 'HEAD' }).catch(() => {});
      assert.deepEqual(seen(), ['seen a no']);
    } },
    { name: 'git-info: a key its caller stripped', run: async () => {
      const env = { ...process.env };
      delete env.WORCA_ROW_A; delete env.GIT_DIR;
      await gitInfo.defaultRun('git', ['push'], { cwd: g.dir, env });
      assert.deepEqual(seen(), ['seen a no', 'seen no no']);
    } },
  ])));
  const dir = templateRepo('git-run-hook', { branch: 'main', user: true, files: { 'a.txt': 'a\n' } });
  const out = join(tmpDir('git-run-hook-out-'), 'env');
  writeFileSync(join(dir, '.git', 'hooks', 'pre-commit'), `#!/bin/sh\nenv > '${out}'\n`, { mode: 0o755 });
  writeFileSync(join(dir, 'a.txt'), 'b\n');
  await withEnv({ GH_TOKEN: 'ghp_row', WORCA_JIRA_TOKEN: 'jira-row', WORCA_ROW_A: 'a', WORCA_AGENT_USER: undefined }, async () => {
    assert.equal((await commitStagedWork(dir, { message: 'b' })).committed, true);
  });
  const hookEnv = readFileSync(out, 'utf8');
  assert.match(hookEnv, /^WORCA_ROW_A=a$/m, 'the hook ran with the rest of the environment');
  assert.doesNotMatch(hookEnv, /ghp_row|jira-row/);
});

test("a project's test copy is not taken for a broken one, and removed, while git is missing", async (t) => {
  await withEnv({ WORCA_HOME: tmpDir('git-run-home-') }, async () => {
    _resetForTests();
    t.after(() => _resetForTests());
    const real = templateRepo('git-run-copy', { branch: 'main', user: true, files: { 'a.txt': 'a\n' } });
    const { dir } = await ensureTestCopy('proj-00000000', { projectDir: real });
    plainGit(dir, 'update-ref', 'refs/worca-tests/kept', 'HEAD');
    const back = withNoGit();
    try { await assert.rejects(ensureTestCopy('proj-00000000', { projectDir: real }), { code: 'NOT_READY', message: /git is not installed/ }); }
    finally { back(); }
    assert.equal((await ensureTestCopy('proj-00000000', { projectDir: real })).created, false);
    assert.equal(plainGit(dir, 'rev-parse', 'refs/worca-tests/kept'), plainGit(real, 'rev-parse', 'HEAD'), 'the pinned start is still there');
  });
});
