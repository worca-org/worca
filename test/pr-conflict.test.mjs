import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { rm, writeFile, mkdir, chmod } from 'node:fs/promises';
import { existsSync, writeFileSync, readFileSync, appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { useTempHome } from './helpers/temp-home.mjs';
import { tmpDir } from './helpers/tmp.mjs';
import { world, g, GITCONFIG, teammatePush, commitOnFeat } from './helpers/base-world.mjs';
import { conflictCheck, conflictPrepare, conflictVerify, conflictPush, limitReason, exitOf, RESOLVE_LIMITS } from '../src/core/pr-conflict.mjs';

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
