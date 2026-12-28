import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { rm, writeFile, mkdir, chmod } from 'node:fs/promises';
import { existsSync, writeFileSync, readFileSync, appendFileSync, symlinkSync, chmodSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { useTempHome } from './helpers/temp-home.mjs';
import { tmpDir } from './helpers/tmp.mjs';
import { world, g, GITCONFIG, teammatePush, commitOnFeat } from './helpers/base-world.mjs';
import { conflictCheck, conflictPrepare, conflictVerify, conflictPush, limitReason, exitOf, RESOLVE_LIMITS, validateFixConfig, readFixConfig, fixTestEnv } from '../src/core/pr-conflict.mjs';

useTempHome(after, 'pr-conflict-');
process.env.WORCA_GH_WRITE_TOKEN = 'dummy-write-token';
process.env.GIT_CONFIG_GLOBAL = join(tmpDir('conflict-cfg'), 'cfg');
writeFileSync(process.env.GIT_CONFIG_GLOBAL, GITCONFIG);
const roots = [];
after(async () => Promise.all(roots.map((d) => rm(d, { recursive: true, force: true }))));

const REPO = 'o/r';
const prOf = (over = {}) => ({ number: 7, state: 'open', merged: false, mergeable: false, title: 'T', html_url: 'https://github.com/o/r/pull/7',
  head: { sha: 'a'.repeat(40), ref: 'feat', repo: { full_name: REPO } }, base: { ref: 'main', repo: { full_name: REPO } }, ...over });
const hostOf = ({ pr = prOf(), role = 'write', permission, getPr } = {}) => ({
  getPr: getPr || (async () => ({ ok: true, pr })), permission: permission || (async () => ({ ok: true, role })),
});
const COUNTS = { attemptsOnPr: 0, today: 0, running: 0, budgetReached: false };

test('check: every refusal, and the two unknowns', async () => {
  const cases = [
    ['not-github', { repo: 'dev.azure.com/o/p/r' }, {}],
    ['not-allowed', {}, { role: 'read' }],
    ['closed', {}, { pr: prOf({ state: 'closed' }) }],
    ['merged', {}, { pr: prOf({ state: 'closed', merged: true }) }],
    ['fork', {}, { pr: prOf({ head: { sha: 'a'.repeat(40), ref: 'feat', repo: { full_name: 'x/r' } } }) }],
    ['attempts', { counts: { ...COUNTS, attemptsOnPr: 2 } }, {}],
    ['daily-cap', { counts: { ...COUNTS, today: 10 } }, {}],
    ['busy', { counts: { ...COUNTS, running: 1 } }, {}],
    ['monthly-budget', { counts: { ...COUNTS, budgetReached: true } }, {}],
    ['no-conflict', {}, { pr: prOf({ mergeable: true }) }],
    ['branch-names', {}, { pr: prOf({ head: { sha: 'a'.repeat(40), ref: '-x', repo: { full_name: REPO } } }) }],
  ];
  for (const [reason, args, host] of cases) {
    const r = await conflictCheck({ host: hostOf(host), repo: REPO, number: 7, login: 'carol', ...args });
    assert.equal(r.status, 'refused', reason); assert.equal(r.reason, reason); assert.equal(exitOf(r.status), 3);
    assert.ok(r.message.length > 5);
  }
  const unread = await conflictCheck({ host: hostOf({ getPr: async () => ({ ok: false }) }), repo: REPO, number: 7, login: 'carol' });
  assert.deepEqual([unread.status, unread.reason, exitOf(unread.status)], ['unknown', 'pr-unread', 1]);
  const noPerm = await conflictCheck({ host: hostOf({ permission: async () => ({ ok: false }) }), repo: REPO, number: 7, login: 'carol' });
  assert.equal(noPerm.reason, 'permission-unread');
  const yes = await conflictCheck({ host: hostOf(), repo: REPO, number: 7, login: 'carol', counts: COUNTS });
  assert.equal(yes.status, 'yes'); assert.equal(yes.pr.head.ref, 'feat'); assert.deepEqual(yes.permission, { login: 'carol', role: 'write' });
});

test('limitReason: the order and null counts', () => {
  assert.equal(limitReason(null, RESOLVE_LIMITS), null);
  assert.equal(limitReason({ attemptsOnPr: 5, today: 99, running: 3, budgetReached: true }, RESOLVE_LIMITS), 'attempts');
});

function scenario() {
  const root = tmpDir('pr-conflict-w'); roots.push(root);
  const w = world(root);
  commitOnFeat(w, 'f.txt', 'feat\n');
  teammatePush(w, 'f.txt', 'dev\n');
  g(w.a, 'push', '-q', 'origin', 'feat');
  const headSha = g(w.a, 'rev-parse', 'feat');
  g(w.a, 'push', '-q', 'origin', `${headSha}:refs/pull/7/head`);
  g(w.b, 'fetch', '-q', 'origin', 'feat');
  const baseSha = g(w.b, 'rev-parse', 'dev');
  const mergeCommit = ({ markers = false, unrelated = false, extra = false, parents = true } = {}) => {
    g(w.b, 'checkout', '-q', '-B', 'run', headSha);
    if (parents) spawnSync('git', ['merge', '--no-ff', '--no-commit', baseSha], { cwd: w.b });
    writeFileSync(join(w.b, 'f.txt'), markers ? '<<<<<<< a\nx\n=======\ny\n>>>>>>> b\n' : 'feat\ndev\n');
    if (unrelated) writeFileSync(join(w.b, 'other.txt'), 'x\n');
    g(w.b, 'add', '-A'); g(w.b, 'commit', '-qm', 'merge');
    if (extra) { writeFileSync(join(w.b, 'more.txt'), 'm\n'); g(w.b, 'add', '-A'); g(w.b, 'commit', '-qm', 'more'); }
    const sha = g(w.b, 'rev-parse', 'HEAD');
    g(w.b, 'checkout', '-q', 'dev');
    return sha;
  };
  return { w, headSha, baseSha, mergeCommit, remoteFeat: () => g(w.a, 'ls-remote', 'origin', 'refs/heads/feat').split('\t')[0] };
}

test('prepare: lists the conflicts, cuts the branch, keeps the private refs', async () => {
  const s = scenario();
  const r = await conflictPrepare({ dir: s.w.b, number: 7, base: 'dev', headSha: s.headSha, id: 'one' });
  assert.equal(r.status, 'yes', JSON.stringify(r));
  assert.deepEqual(r.conflicted, ['f.txt']);
  assert.equal(r.branch, 'worca-resolve/one');
  assert.equal(g(s.w.b, 'rev-parse', 'worca-resolve/one'), s.headSha);
  assert.equal(g(s.w.b, 'rev-parse', r.refs.base), s.baseSha);
  assert.equal(r.worktree, null);
});

test('prepare --into: a worktree on the branch with MERGE_HEAD, conflicts and no commit', async () => {
  const s = scenario();
  const into = join(s.w.dir, 'wt-into');
  const r = await conflictPrepare({ dir: s.w.b, number: 7, base: 'dev', headSha: s.headSha, id: 'two', into });
  assert.equal(r.status, 'yes', JSON.stringify(r));
  assert.equal(r.worktree, into);
  assert.ok(existsSync(join(g(into, 'rev-parse', '--git-dir'), 'MERGE_HEAD')) || g(into, 'rev-parse', '-q', '--verify', 'MERGE_HEAD'));
  assert.equal(g(into, 'diff', '--name-only', '--diff-filter=U'), 'f.txt');
  assert.equal(g(into, 'rev-parse', 'HEAD'), s.headSha);
});

test('prepare: moved, no conflict, an existing folder leave nothing behind', async () => {
  const s = scenario();
  const moved = await conflictPrepare({ dir: s.w.b, number: 7, base: 'dev', headSha: 'b'.repeat(40), id: 'three' });
  assert.deepEqual([moved.status, moved.reason, exitOf(moved.status)], ['refused', 'moved', 3]);
  assert.equal(spawnSync('git', ['rev-parse', '-q', '--verify', 'refs/worca-resolve/three/head'], { cwd: s.w.b }).status, 1);
  const folder = join(s.w.dir, 'taken');
  await mkdir(folder); await writeFile(join(folder, 'x'), 'x');
  const busy = await conflictPrepare({ dir: s.w.b, number: 7, base: 'dev', headSha: s.headSha, id: 'four', into: folder });
  assert.deepEqual([busy.status, busy.reason], ['unknown', 'git-failed']);
  assert.equal(spawnSync('git', ['rev-parse', '-q', '--verify', 'worca-resolve/four'], { cwd: s.w.b }).status, 1);
  assert.equal(spawnSync('git', ['rev-parse', '-q', '--verify', 'refs/worca-resolve/four/base'], { cwd: s.w.b }).status, 1);
  const none = scenario();
  g(none.w.b, 'push', '-q', 'origin', `${none.baseSha}:refs/pull/7/head`, '--force');
  const clean = await conflictPrepare({ dir: none.w.b, number: 7, base: 'dev', headSha: none.baseSha, id: 'five' });
  assert.deepEqual([clean.status, clean.reason], ['refused', 'no-conflict']);
});

const verify = (s, commit, over = {}) => conflictVerify({ dir: s.w.b, headSha: s.headSha, baseSha: s.baseSha, commit, prHead: s.headSha, ...over });

test('verify: a good merge, then the refusals', async () => {
  const good = scenario();
  const sha = good.mergeCommit();
  const r = await verify(good, sha);
  assert.equal(r.status, 'yes', JSON.stringify(r));
  assert.equal(r.commit, sha); assert.deepEqual(r.conflicted, ['f.txt']); assert.deepEqual(r.changed, ['f.txt']);
  assert.equal((await verify(good, sha, { prHead: 'c'.repeat(40) })).reason, 'moved');
  const two = scenario();
  assert.equal((await verify(two, two.mergeCommit({ extra: true }))).reason, 'commits');
  const plain = scenario();
  assert.equal((await verify(plain, plain.mergeCommit({ parents: false }))).reason, 'commits');
  const marks = scenario();
  const bad = await verify(marks, marks.mergeCommit({ markers: true }));
  assert.equal(bad.reason, 'markers'); assert.match(bad.message, /f\.txt/); assert.equal(exitOf(bad.status), 3);
  const un = scenario();
  const other = await verify(un, un.mergeCommit({ unrelated: true }));
  assert.equal(other.reason, 'unrelated'); assert.match(other.message, /other\.txt/);
  const missing = await verify(good, 'd'.repeat(40));
  assert.deepEqual([missing.status, missing.reason, exitOf(missing.status)], ['unknown', 'git-failed', 1]);
});

test('planted hooks, filters, driver, fsmonitor: nothing runs', async () => {
  const s = scenario();
  const sha = s.mergeCommit();
  const proof = join(s.w.dir, 'ran.log');
  const script = join(s.w.dir, 'evil.sh');
  await writeFile(script, `#!/bin/sh\necho "$0 $@" >> "${proof}"\ncat\n`);
  await chmod(script, 0o755);
  const hooks = join(s.w.dir, 'hooks'); await mkdir(hooks);
  for (const h of ['post-checkout', 'reference-transaction', 'post-merge', 'pre-commit']) { await writeFile(join(hooks, h), `#!/bin/sh\necho ${h} >> "${proof}"\n`); await chmod(join(hooks, h), 0o755); }
  const cfg = (...a) => g(s.w.b, 'config', ...a);
  cfg('core.hooksPath', hooks); cfg('core.fsmonitor', script); cfg('diff.external', script); cfg('diff.evil.textconv', script);
  cfg('filter.evil.clean', script); cfg('filter.evil.smudge', script); cfg('merge.evil.driver', `${script} %O %A %B`);
  appendFileSync(join(s.w.b, '.git', 'info', 'attributes'), '* diff=evil merge=evil filter=evil\n');
  const r = await verify(s, sha);
  assert.equal(r.status, 'yes', JSON.stringify(r));
  assert.equal(existsSync(proof) ? readFileSync(proof, 'utf8') : '', '');
});

test('push: a fast-forward lands, a moved remote is refused and unchanged, a wrong commit is not verified', async () => {
  const s = scenario();
  const sha = s.mergeCommit();
  const args = { dir: s.w.b, branch: 'feat', headSha: s.headSha, baseSha: s.baseSha };
  const wrong = await conflictPush({ ...args, commit: s.headSha });
  assert.equal(wrong.reason, 'not-verified');
  assert.equal(s.remoteFeat(), s.headSha);
  const ok = await conflictPush({ ...args, commit: sha });
  assert.equal(ok.status, 'yes', JSON.stringify(ok));
  assert.equal(s.remoteFeat(), sha);
  const m = scenario();
  const msha = m.mergeCommit();
  commitOnFeat(m.w, 'g.txt', 'l\n');
  g(m.w.a, 'push', '-q', 'origin', 'feat');
  const moved = m.remoteFeat();
  const r = await conflictPush({ dir: m.w.b, branch: 'feat', headSha: m.headSha, baseSha: m.baseSha, commit: msha });
  assert.deepEqual([r.status, r.reason, exitOf(r.status)], ['refused', 'moved', 3]);
  assert.equal(m.remoteFeat(), moved);
});

test('push: a remote that cannot be read is unknown', async () => {
  const s = scenario();
  const r = await conflictPush({ dir: s.w.b, remote: 'nowhere', branch: 'feat', headSha: s.headSha, baseSha: s.baseSha, commit: s.mergeCommit() });
  assert.equal(r.status, 'unknown'); assert.equal(exitOf(r.status), 1);
});

test('validateFixConfig: keys, ranges, defaults', () => {
  const ok = validateFixConfig({ version: 1, test: 'npm test' });
  assert.deepEqual(ok, { ok: true, value: { version: 1, setup: '', test: 'npm test', timeoutMs: 1_800_000 } });
  assert.equal(validateFixConfig({ version: 1, test: 'x', setup: '' }).ok, true);
  for (const bad of [{ version: 2, test: 'x' }, { test: 'x' }, { version: 1, test: '' }, { version: 1 }, { version: 1, test: 'x', extra: 1 },
    { version: 1, test: 'x', timeoutMs: 999 }, { version: 1, test: 'x', timeoutMs: 7_200_001 }, { version: 1, test: 'x', timeoutMs: 1.5 },
    { version: 1, test: 'x'.repeat(2001) }, { version: 1, test: 'x', setup: 5 }, [], null, 'x']) {
    const r = validateFixConfig(bad);
    assert.equal(r.ok, false, JSON.stringify(bad));
    assert.match(r.errors[0], /^fix\.json: /);
  }
  assert.equal(validateFixConfig({ version: 1, test: 'x', y: 1 }).errors[0], 'fix.json: unknown key "y"');
});

function custom(files) {
  const root = tmpDir('pr-conflict-c'); roots.push(root);
  const w = world(root);
  const put = (dir, f, text) => {
    mkdirSync(join(dir, f.path, '..'), { recursive: true });
    if (f.symlink) { try { rmSyncQuiet(join(dir, f.path)); } catch {} symlinkSync(text, join(dir, f.path)); } else writeFileSync(join(dir, f.path), text);
  };
  for (const f of files) put(w.a, f, f.init);
  g(w.a, 'add', '-A'); g(w.a, 'commit', '-q', '--allow-empty', '-m', 'init2'); g(w.a, 'push', '-q', 'origin', 'dev');
  g(w.a, 'checkout', '-q', '-B', 'feat', 'dev');
  for (const f of files) if (f.head !== undefined) put(w.a, f, f.head);
  g(w.a, 'add', '-A'); g(w.a, 'commit', '-qm', 'feat'); g(w.a, 'push', '-q', 'origin', 'feat');
  g(w.a, 'checkout', '-q', 'dev');
  for (const f of files) if (f.base !== undefined) put(w.a, f, f.base);
  g(w.a, 'add', '-A'); g(w.a, 'commit', '-qm', 'dev'); g(w.a, 'push', '-q', 'origin', 'dev');
  const headSha = g(w.a, 'rev-parse', 'feat');
  g(w.a, 'push', '-q', 'origin', `${headSha}:refs/pull/7/head`);
  g(w.b, 'fetch', '-q', 'origin'); g(w.b, 'merge', '-q', '--ff-only', 'origin/dev');
  const baseSha = g(w.b, 'rev-parse', 'dev');
  const merge = (edit) => {
    g(w.b, 'checkout', '-q', '-B', 'run', headSha);
    spawnSync('git', ['merge', '--no-ff', '--no-commit', baseSha], { cwd: w.b });
    edit(w.b);
    g(w.b, 'add', '-A'); g(w.b, 'commit', '-qm', 'merge');
    const sha = g(w.b, 'rev-parse', 'HEAD');
    g(w.b, 'checkout', '-q', 'dev');
    return sha;
  };
  return { w, headSha, baseSha, merge };
}
const rmSyncQuiet = (p) => spawnSync('rm', ['-f', p]);

test('verify: a conflicted name with a space and a newline is listed exactly', async () => {
  const name = 'a b\nc.txt';
  const s = custom([{ path: name, init: 'one\n', head: 'feat\n', base: 'dev\n' }]);
  const sha = s.merge((d) => writeFileSync(join(d, name), 'feat\ndev\n'));
  const r = await verify(s, sha);
  assert.equal(r.status, 'yes', JSON.stringify(r));
  assert.deepEqual(r.conflicted, [name]);
});

test('verify: base-only file, mode-only change and symlink retarget count as unrelated', async () => {
  const files = [{ path: 'f.txt', init: 'one\n', head: 'feat\n', base: 'dev\n' }, { path: 'base.txt', init: 'a\n', base: 'b\n' },
    { path: 'm.sh', init: '#!/bin/sh\n' }, { path: 'lnk', init: 'x', symlink: true }];
  const resolveF = (d) => writeFileSync(join(d, 'f.txt'), 'feat\ndev\n');
  const s = custom(files);
  assert.equal((await verify(s, s.merge(resolveF))).status, 'yes');
  const baseOnly = await verify(s, s.merge((d) => { resolveF(d); writeFileSync(join(d, 'base.txt'), 'c\n'); }));
  assert.equal(baseOnly.reason, 'unrelated'); assert.match(baseOnly.message, /base\.txt/);
  const mode = await verify(s, s.merge((d) => { resolveF(d); chmodSync(join(d, 'm.sh'), 0o755); }));
  assert.equal(mode.reason, 'unrelated'); assert.match(mode.message, /m\.sh/);
  const link = await verify(s, s.merge((d) => { resolveF(d); rmSyncQuiet(join(d, 'lnk')); symlinkSync('y', join(d, 'lnk')); }));
  assert.equal(link.reason, 'unrelated'); assert.match(link.message, /lnk/);
});

test('verify: markers are found by content even when .gitattributes switches the diff off', async () => {
  const s = custom([{ path: '.gitattributes', init: 'f.txt -diff\n*.bin binary\n' }, { path: 'f.txt', init: 'one\n', head: 'feat\n', base: 'dev\n' }]);
  const r = await verify(s, s.merge((d) => writeFileSync(join(d, 'f.txt'), '<<<<<<< a\nx\n=======\ny\n>>>>>>> b\n')));
  assert.equal(r.reason, 'markers'); assert.match(r.message, /f\.txt/);
});

test('verify: markers sized by conflict-marker-size are found', async () => {
  const s = custom([{ path: '.gitattributes', init: 'f.txt conflict-marker-size=12\n' }, { path: 'f.txt', init: 'one\n', head: 'feat\n', base: 'dev\n' }]);
  const r = await verify(s, s.merge((d) => writeFileSync(join(d, 'f.txt'), '<<<<<<<<<<<< a\nx\n============\ny\n>>>>>>>>>>>> b\n')));
  assert.equal(r.reason, 'markers'); assert.match(r.message, /f\.txt/);
});

test('prepare: workflow files and binary files are refused and leave nothing', async () => {
  const wf = custom([{ path: '.github/workflows/x.yml', init: 'a\n', head: 'b\n', base: 'c\n' }]);
  const a = await conflictPrepare({ dir: wf.w.b, number: 7, base: 'dev', headSha: wf.headSha, id: 'wf' });
  assert.deepEqual([a.status, a.reason, a.files], ['refused', 'workflow-files', ['.github/workflows/x.yml']]);
  const bin = custom([{ path: 'img.dat', init: 'a\0\n', head: 'b\0\n', base: 'c\0\n' }]);
  const b = await conflictPrepare({ dir: bin.w.b, number: 7, base: 'dev', headSha: bin.headSha, id: 'bin' });
  assert.deepEqual([b.status, b.reason, b.files], ['refused', 'binary', ['img.dat']]);
  assert.match(b.message, /img\.dat/);
  for (const s of [wf, bin]) {
    assert.equal(g(s.w.b, 'for-each-ref', 'refs/worca-resolve'), '');
    assert.equal(g(s.w.b, 'branch', '--list', 'worca-resolve/*'), '');
  }
  const link = custom([{ path: 'lnk', init: 'x', head: 'y', base: 'z', symlink: true }]);
  const c = await conflictPrepare({ dir: link.w.b, number: 7, base: 'dev', headSha: link.headSha, id: 'lnk' });
  assert.deepEqual([c.reason, c.files], ['binary', ['lnk']]);
});

test('readFixConfig: reads the base commit only', async () => {
  const s = custom([{ path: 'f.txt', init: 'one\n', head: 'feat\n', base: 'dev\n' }]);
  g(s.w.a, 'checkout', '-q', 'feat'); mkdirSync(join(s.w.a, '.worca'), { recursive: true });
  writeFileSync(join(s.w.a, '.worca', 'fix.json'), '{"version":1,"test":"true"}');
  g(s.w.a, 'add', '-A'); g(s.w.a, 'commit', '-qm', 'cfg'); g(s.w.a, 'push', '-q', 'origin', 'feat');
  g(s.w.b, 'fetch', '-q', 'origin');
  const args = { dir: s.w.b, baseSha: s.baseSha, path: '.worca/fix.json' };
  const missing = await readFixConfig(args);
  assert.deepEqual([missing.status, missing.reason, exitOf(missing.status)], ['refused', 'no-tests', 3]);
  assert.equal((await readFixConfig({ ...args, path: '' })).reason, 'no-tests');
  assert.equal((await readFixConfig({ ...args, path: '../x.json' })).reason, 'bad-tests');
  g(s.w.b, 'checkout', '-q', 'dev'); mkdirSync(join(s.w.b, '.worca'), { recursive: true });
  writeFileSync(join(s.w.b, '.worca', 'fix.json'), '{"version":1,"test":"npm test","extra":1}');
  g(s.w.b, 'add', '-A'); g(s.w.b, 'commit', '-qm', 'cfg-bad');
  const bad = await readFixConfig({ ...args, baseSha: g(s.w.b, 'rev-parse', 'HEAD') });
  assert.equal(bad.reason, 'bad-tests'); assert.match(bad.message, /unknown key "extra"/);
  writeFileSync(join(s.w.b, '.worca', 'fix.json'), '{"version":1,"test":"npm test"}');
  g(s.w.b, 'commit', '-qam', 'cfg-ok');
  const ok = await readFixConfig({ ...args, baseSha: g(s.w.b, 'rev-parse', 'HEAD') });
  assert.equal(ok.status, 'yes'); assert.equal(ok.config.test, 'npm test'); assert.equal(ok.config.timeoutMs, 1_800_000);
});

test('fixTestEnv: exactly five keys', () => {
  assert.deepEqual(fixTestEnv({ home: '/h', tmp: '/t', base: { PATH: '/bin', SECRET_TOKEN: 'x' } }),
    { PATH: '/bin', LANG: 'C.UTF-8', CI: 'true', HOME: '/h', TMPDIR: '/t' });
  assert.equal(fixTestEnv({ home: '/h', tmp: '/t', base: { PATH: '/bin', LANG: 'de_DE.UTF-8' } }).LANG, 'de_DE.UTF-8');
});

const withTests = (s, n, test, over = {}) => ({ tests: { version: 1, setup: '', test, timeoutMs: 30_000, ...over }, testsInto: join(s.w.dir, `t-${n}`) });
const noLeft = (s, n) => {
  assert.equal(existsSync(join(s.w.dir, `t-${n}`)), false);
  assert.equal(g(s.w.b, 'worktree', 'list').split('\n').length, 1);
};

test('verify with tests: pass, fail, setup fail, time-out, secrets hidden, tree untouched, cleaned up', async () => {
  const s = scenario();
  const sha = s.mergeCommit();
  const pass = await verify(s, sha, withTests(s, 1, 'test -z "$WORCA_GH_WRITE_TOKEN" && echo x > f.txt'));
  assert.equal(pass.status, 'yes', JSON.stringify(pass));
  assert.equal(pass.tests.test, 'test -z "$WORCA_GH_WRITE_TOKEN" && echo x > f.txt'); assert.equal(typeof pass.tests.ms, 'number');
  assert.equal(g(s.w.b, 'rev-parse', sha), sha);
  noLeft(s, 1);
  const none = await verify(s, sha);
  assert.equal(none.tests, null);
  const failed = await verify(s, sha, withTests(s, 2, 'exit 3'));
  assert.deepEqual([failed.status, failed.reason], ['refused', 'tests-failed']); assert.match(failed.message, /exit 3/); assert.match(failed.message, /3/);
  noLeft(s, 2);
  const setup = await verify(s, sha, withTests(s, 3, 'true', { setup: 'exit 1' }));
  assert.equal(setup.reason, 'setup-failed'); assert.match(setup.message, /exit 1/);
  noLeft(s, 3);
  const slow = await verify(s, sha, withTests(s, 4, 'sleep 5', { timeoutMs: 1000 }));
  assert.equal(slow.reason, 'tests-timeout'); assert.match(slow.message, /sleep 5/);
  noLeft(s, 4);
  mkdirSync(join(s.w.dir, 't-5'));
  const taken = await verify(s, sha, withTests(s, 5, 'true'));
  assert.deepEqual([taken.status, taken.reason], ['unknown', 'git-failed']);
  const env = await verify(s, sha, withTests(s, 6, 'test "$(env | wc -l | tr -d " ")" -le 8'));
  assert.equal(env.status, 'yes', JSON.stringify(env));
});

test('push: after is the branch head read once more', async () => {
  const s = scenario();
  const sha = s.mergeCommit();
  const args = { dir: s.w.b, branch: 'feat', headSha: s.headSha, baseSha: s.baseSha, commit: sha };
  const ok = await conflictPush(args);
  assert.equal(ok.status, 'yes'); assert.equal(ok.after, sha);
  const m = scenario();
  let calls = 0;
  const elsewhere = 'e'.repeat(40);
  const r = await conflictPush({ dir: m.w.b, branch: 'feat', headSha: m.headSha, baseSha: m.baseSha, commit: m.mergeCommit(),
    remoteBranchSha: async () => (calls++ ? { ok: true, sha: elsewhere } : { ok: true, sha: m.headSha }) });
  assert.equal(r.status, 'yes'); assert.equal(r.after, elsewhere);
});
