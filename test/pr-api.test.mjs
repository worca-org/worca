import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { appServer } from './helpers/app-server.mjs';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { app, _testing as server } from '../ui/server.mjs';
import { _testing as gitInfo } from '../src/core/git-info.mjs';
import { _testing as gitSync } from '../src/core/git-sync.mjs';
import { projectKey } from '../src/core/store.mjs';
import { _resetForTests, getDb } from '../src/core/db.mjs';
import { writeStoreMeta, persistPrState, readPrState, createPipeline, writeState } from '../src/core/artifacts.mjs';
import { getWatch } from '../src/core/pr-watch.mjs';
import { _testing as prDesc } from '../src/core/pr-description.mjs';
import * as azurePr from '../src/core/pr/azure.mjs';
import * as bitbucketPr from '../src/core/pr/bitbucket.mjs';
import { setPrRemotePrefs } from '../src/core/config.mjs';
import { createTicket, markTicketFired } from '../src/core/scheduler.mjs';
import { seedPipeline } from './helpers/db-seed.mjs';
import { createRunGroup, addToGroup } from '../src/core/run-groups.mjs';
import { writeFileSync } from 'node:fs';
import { withEnv } from './helpers/with-env.mjs';
import { tmpDir } from './helpers/tmp.mjs';

const NO_ADO = { WORCA_ADO_TOKEN: undefined, WORCA_ADO_READ_TOKEN: undefined, WORCA_ADO_WRITE_TOKEN: undefined, AZURE_DEVOPS_EXT_PAT: undefined };
const WITH_ADO = { ...NO_ADO, WORCA_ADO_TOKEN: 'pat' };

let srv, base, home, prevHome, betaKey, betaId, betaRepo;

before(async () => {
  home = tmpDir('worca-cc-pr-');
  prevHome = process.env.WORCA_HOME; process.env.WORCA_HOME = home;
  _resetForTests();
  betaRepo = tmpDir('worca-cc-pr-repo-');
  const seeded = await seedPipeline(betaRepo, { title: 'My feature', status: 'stopped',
    startedAt: '2026-06-01T00:00:00Z',
    branch: { source: 'main', feature: 'worca-cc/my-feature-pp', branchKept: true, commit: 'abc' } });
  betaId = seeded.id; betaKey = seeded.key;
  writeStoreMeta(betaKey, 'project', { key: betaKey, name: 'Beta', path: betaRepo });
  srv = appServer(app);
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${srv.address().port}`;
});

after(async () => {
  if (srv) await new Promise((r) => srv.close(r));
  gitInfo.reset();
  gitSync.reset();
  azurePr._testing.reset();
  bitbucketPr._testing.reset();
  _resetForTests();
  if (prevHome === undefined) delete process.env.WORCA_HOME; else process.env.WORCA_HOME = prevHome;
  await rm(home, { recursive: true, force: true });
});

beforeEach(() => { gitInfo.reset(); gitSync.reset(); prDesc.reset(); azurePr._testing.reset(); bitbucketPr._testing.reset(); });

const post = (body) => fetch(`${base}/api/pr`, {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
});

const REMOTES_V = [
  'origin\thttps://github.com/me/repo.git (fetch)',
  'origin\thttps://github.com/me/repo.git (push)',
  'upstream\tgit@github.com:up/repo.git (fetch)',
  'upstream\tgit@github.com:up/repo.git (push)',
].join('\n') + '\n';

function stubForkRepo(seen, { create = 'https://github.com/up/repo/pull/7\n', view = 'MERGEABLE\n', remotesOk = true, refs = REFS, delayMs = 0, ahead = null } = {}) {
  let n = 0;
  gitInfo.setRunner((cmd, args) => {
    seen.push([cmd, ...args]);
    if (cmd === 'gh' && args[0] === '--version') return Promise.resolve({ ok: true, stdout: 'gh 2.x', stderr: '', code: 0 });
    if (cmd === 'git' && args[0] === 'remote') {
      return remotesOk
        ? Promise.resolve({ ok: true, stdout: REMOTES_V, stderr: '', code: 0 })
        : Promise.resolve({ ok: false, stdout: '', stderr: 'fatal: not a git repository', code: 128 });
    }
    if (cmd === 'git' && args[0] === 'for-each-ref') return Promise.resolve({ ok: true, stdout: refs, stderr: '', code: 0 });
    if (ahead !== null && cmd === 'git' && args[0] === 'rev-list' && args[1] === '--count') return Promise.resolve({ ok: true, stdout: `${ahead}\n`, stderr: '', code: 0 });
    if (ahead !== null && cmd === 'git' && args[0] === 'rev-parse') return Promise.resolve({ ok: true, stdout: `${'a'.repeat(40)}\n`, stderr: '', code: 0 });
    if (cmd === 'git' && args[0] === 'push') return Promise.resolve({ ok: true, stdout: '', stderr: '', code: 0 });
    if (cmd === 'gh' && args[0] === 'pr' && args[1] === 'create') {
      const out = typeof create === 'function' ? create(++n) : create;
      const answer = out instanceof Error ? { ok: false, stdout: '', stderr: out.message, code: 1 } : { ok: true, stdout: out, stderr: '', code: 0 };
      return delayMs ? new Promise((r) => setTimeout(() => r(answer), delayMs)) : Promise.resolve(answer);
    }
    if (cmd === 'gh' && args[0] === 'pr' && args[1] === 'view') return Promise.resolve({ ok: true, stdout: view, stderr: '', code: 0 });
    return Promise.resolve({ ok: true, stdout: '', stderr: '', code: 0 });
  });
}

const AZ = 'https://dev.azure.com/acme/Shop/_git/api';
const AZ_REMOTES_V = `origin\t${AZ} (fetch)\norigin\t${AZ} (push)\n`;
function stubAzureRepo(seen, { remotesV = AZ_REMOTES_V, getUrl = (name, push) => (name === 'fork' ? 'https://dev.azure.com/acme/Shop/_git/api-fork' : push ? AZ : 'https://github.com/mirror/api.git') } = {}) {
  gitInfo.setRunner((cmd, args, opts = {}) => {
    seen.push({ argv: [cmd, ...args], env: opts.env });
    const done = (stdout = '') => Promise.resolve({ ok: true, stdout, stderr: '', code: 0 });
    if (cmd === 'gh' && args[0] === '--version') return done('gh 2.x');
    if (cmd === 'git' && args[0] === 'remote' && args[1] === 'get-url') return done(`${getUrl(args[args.length - 1], args.includes('--push'))}\n`);
    if (cmd === 'git' && args[0] === 'remote') return done(remotesV);
    if (cmd === 'git' && args[0] === 'for-each-ref') return done(REFS);
    if (cmd === 'gh') return Promise.resolve({ ok: false, stdout: '', stderr: 'gh must not run for Azure', code: 1 });
    return done();
  });
}
const adoJson = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
function stubAdo(calls, { create = () => adoJson(201, { pullRequestId: 31 }),
  view = { pullRequestId: 31, status: 'active', mergeStatus: 'succeeded' } } = {}) {
  azurePr._testing.setFetch(async (url, init = {}) => {
    const method = init.method || 'GET';
    calls.push({ url: String(url), method, body: init.body ? JSON.parse(init.body) : undefined });
    const path = new URL(url).pathname;
    if (method === 'POST' && path.endsWith('/pullrequests')) return create();
    if (method === 'GET' && path.endsWith('/pullrequests/31')) return adoJson(200, view);
    return adoJson(404, { message: 'not stubbed' });
  });
}
const getRemotes = (q) => fetch(`${base}/api/pr/remotes?${new URLSearchParams(q)}`);
const FEATURE = 'worca-cc/my-feature-pp';
const REFS = [
  'refs/remotes/origin/HEAD', 'refs/remotes/origin/main', 'refs/remotes/origin/release', `refs/remotes/origin/${FEATURE}`,
  'refs/remotes/upstream/dev', 'refs/remotes/upstream/main',
].join('\n') + '\n';

test('GET /api/pr/remotes never sends a remote\'s address, which can hold a password or a token', async () => {
  const remotesV = 'origin\thttps://me:s3cret@github.com/me/repo.git (fetch)\norigin\thttps://ghp-t0ken@github.com/me/repo.git (push)\n'
    + 'own\thttps://bot:s3cret@git.example.com/team/repo.git (fetch)\nown\thttps://bot:s3cret@git.example.com/team/repo.git (push)\n';
  stubAzureRepo([], { remotesV });
  const r = await getRemotes({ projectKey: betaKey, id: betaId });
  assert.equal(r.status, 200);
  const body = await r.text();
  assert.doesNotMatch(body, /s3cret|t0ken|https:/);
  assert.deepEqual(JSON.parse(body).remotes.map((x) => [x.name, x.slug, x.host]), [['origin', 'me/repo', 'github.com'], ['own', 'git.example.com/team/repo', 'git.example.com']]);
});

test('POST /api/pr cross-repo: pushes to the fork, opens the PR in the base repo with owner:branch', async () => {
  const seen = [];
  stubForkRepo(seen);
  const r = await post({ projectKey: betaKey, id: betaId, pushRemote: 'origin', baseRemote: 'upstream' });
  assert.equal(r.status, 200);
  const j = await r.json();
  assert.equal(j.url, 'https://github.com/up/repo/pull/7');
  assert.deepEqual(seen.find((c) => c[1] === 'push'), ['git', 'push', '-u', 'origin', FEATURE]);
  assert.deepEqual(seen.find((c) => c[2] === 'create'),
    ['gh', 'pr', 'create', '--repo', 'up/repo', '--base', 'main', '--head', `me:${FEATURE}`, '--title', 'My feature', '--body', 'My feature']);
  assert.deepEqual(seen.find((c) => c[2] === 'view'),
    ['gh', 'pr', 'view', 'https://github.com/up/repo/pull/7', '--json', 'mergeable', '-q', '.mergeable']);
  const g = await (await getRemotes({ projectKey: betaKey, id: betaId })).json();
  assert.deepEqual(g.remembered, { pushRemote: 'origin', baseRemote: 'upstream' });
  assert.deepEqual(g.defaults, { pushRemote: 'origin', baseRemote: 'upstream' });

  await setPrRemotePrefs(betaRepo, { pushRemote: 'upstream', baseRemote: 'origin' });
  const again = [];
  stubForkRepo(again);
  assert.equal((await post({ projectKey: betaKey, id: betaId })).status, 200);
  assert.deepEqual([again.find((c) => c[1] === 'push'), argOf(again.find((c) => c[2] === 'create'), '--repo')],
    [['git', 'push', '-u', 'upstream', FEATURE], 'me/repo'], 'the remotes picked last time, not the usual ones');
  await setPrRemotePrefs(betaRepo, FORK);

  const { id: early } = await seedPipeline(betaRepo, { title: 'Early', status: 'done', branch: { source: 'only-here', feature: 'worca-cc/early', branchKept: true } });
  gitSync.setRunner(async (args) => ({ ok: true, stdout: args.includes('get-url') ? 'https://github.com/up/repo.git\n' : '', stderr: '', code: 0 }));
  const refused = [];
  stubForkRepo(refused);
  assert.equal((await post({ projectKey: betaKey, id: early })).status, 409, 'a base branch the remote does not have');
  assert.deepEqual([refused.filter((c) => c[1] === 'push' || c[2] === 'create'), readPrState(early)], [[], null]);
});

test('a watched pull request waits for every run that works on its branch, a paused one included', async () => {
  const branch = 'worca-cc/watched';
  const { id } = await seedPipeline(betaRepo, { title: 'Watched', status: 'done', branch: { source: 'main', feature: branch, branchKept: true } });
  const set = (sql) => getDb().prepare(`UPDATE pipelines SET ${sql} WHERE id = ?`).run(id);
  const held = (over = {}) => server.ctx.liveRunOnBranch({ projectDir: betaRepo, branch, ...over });
  const origin = server.ctx.prWatchOrigin({ pipelineId: id, memberKey: '' });
  assert.deepEqual([origin.projectDir, origin.branch, origin.sourceBranch, origin.projectKey], [betaRepo, branch, 'main', betaKey]);
  assert.equal(held(), false);
  set("status = 'paused'");
  assert.deepEqual([held(), held({ branch: 'worca-cc/other' }), held({ projectDir: home })], [true, false, false]);
  set("status = 'done'");
  for (const [status, settled, want] of [['running', false, true], ['paused', false, true], ['done', false, true], ['done', true, false]]) {
    server.ctx.runs.set('live-one', { kind: 'run', orch: {}, pipelineId: id, projectDir: betaRepo, status, settled });
    try { assert.equal(held(), want, `${status}, settled: ${settled}`); } finally { server.ctx.runs.delete('live-one'); }
  }
  set("status = 'paused', archived_at = '2026-01-01T00:00:00.000Z'");
  assert.deepEqual([held(), server.ctx.prWatchOrigin({ pipelineId: id, memberKey: '' })], [false, null], 'no fix run for an archived run');
});

const nth = (k) => `https://github.com/up/repo/pull/${40 + k}\n`;
const argOf = (c, k) => c[c.indexOf(k) + 1];
const prCreates = (seen) => seen.filter((c) => c[0] === 'gh' && c[1] === 'pr' && c[2] === 'create');
const shipChain = (id, body) => fetch(`${base}/api/chains/${encodeURIComponent(id)}/ship`, {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
const chain2 = async (tag) => {
  const run = async (title, source, feature) => (await seedPipeline(betaRepo, { title, status: 'done',
    startedAt: '2026-06-02T00:00:00Z', branch: { source, feature, branchKept: true } })).id;
  const r1 = await run(`${tag}1`, 'dev', `worca-cc/${tag}1`);
  const r2 = await run(`${tag}2`, `worca-cc/${tag}1`, `worca-cc/${tag}2`);
  const t = createTicket({ projectDir: betaRepo, title: 'next', request: { projectDir: betaRepo, prompt: 'next' },
    after: { kind: 'pipeline', id: r1 }, sourceFromPrevious: true });
  markTicketFired(t.id, { pipelineId: r2 });
  return { r1, r2, id: `p:${r1}` };
};

test('the try of a workflow test is never pushed, also when a ship flow asks for its pull request', async () => {
  const { id } = await seedPipeline(betaRepo, { title: 'Try', status: 'done', branch: { source: 'main', feature: 'worca-cc/try-1', branchKept: true } });
  getDb().prepare('UPDATE pipelines SET is_test = 1 WHERE id = ?').run(id);
  const seen = [];
  stubForkRepo(seen);
  const out = await server.ctx.openMemberPr(id);
  assert.deepEqual([out.ok, out.status], [false, 409]);
  assert.deepEqual(seen.filter((c) => c[1] === 'push' || c[2] === 'create'), []);
});

test('chain ship, stacked: a failure on run 2 keeps run 1\'s PR, lists it, and a retry creates only run 2\'s', async () => {
  const { r1, r2, id } = await chain2('cf');
  await setPrRemotePrefs(betaRepo, { pushRemote: 'upstream', baseRemote: 'upstream' });
  const seen = [];
  stubForkRepo(seen, { refs: `${REFS}refs/remotes/origin/worca-cc/cf1\n`, create: (k) => (k === 2 ? new Error('boom') : nth(k)) });
  const r = await shipChain(id, { mode: 'stacked', watch: true });
  assert.notEqual(r.status, 200);
  const j = await r.json();
  assert.deepEqual(j.prs, [nth(1).trim()]);
  assert.equal(readPrState(r1).url, nth(1).trim());
  assert.equal(readPrState(r2), null);
  stubForkRepo(seen, { refs: `${REFS}refs/remotes/origin/worca-cc/cf1\n`, create: () => nth(3) });
  assert.equal((await shipChain(id, { mode: 'stacked' })).status, 200);
  assert.equal(prCreates(seen).length, 3, '2 tries, then 1 retry');
  assert.equal(getWatch(nth(1).trim())?.pushRemote, 'upstream', 'the watch pushes where the run was pushed');
  await setPrRemotePrefs(betaRepo, FORK);
});

const sh = (cwd, ...a) => execFileSync('git', a, { cwd, encoding: 'utf8' }).trim();
const shipGroup = (id, body) => fetch(`${base}/api/run-groups/${encodeURIComponent(id)}/ship`, {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
const combineOf = async (id) => (await fetch(`${base}/api/run-groups/${encodeURIComponent(id)}/combine`)).json();
async function userGroup3(tag, files = ['a.txt', 'b.txt', 'c.txt']) {
  const dir = tmpDir(`worca-ug-${tag}-`);
  for (const a of [['init', '-q', '-b', 'dev'], ['config', 'user.email', 't@t'], ['config', 'user.name', 't'], ['config', 'commit.gpgsign', 'false']]) sh(dir, ...a);
  for (const f of new Set(files)) writeFileSync(join(dir, f), 'base\n');
  sh(dir, 'add', '-A'); sh(dir, 'commit', '-qm', 'init');
  const pids = [];
  for (const [i, f] of files.entries()) {
    const feature = `worca-cc/${tag}${i + 1}`;
    sh(dir, 'checkout', '-q', '-b', feature, 'dev');
    writeFileSync(join(dir, f), `run ${i + 1}\n`); sh(dir, 'commit', '-qam', `run ${i + 1}`);
    sh(dir, 'checkout', '-q', 'dev');
    pids.push((await seedPipeline(dir, { title: `${tag} ${i + 1}`, status: 'done', startedAt: '2026-10-01T00:00:00Z',
      branch: { source: 'dev', feature, branchKept: true } })).id);
  }
  const key = projectKey(dir);
  writeStoreMeta(key, 'project', { key, name: `G ${tag}`, path: dir });
  const g = createRunGroup({ title: 'Login polish', pipelineId: pids[0], by: 't' });
  for (const p of pids.slice(1)) addToGroup({ groupId: g.id, pipelineId: p, by: 't' });
  return { dir, pids, gid: g.id };
}
const repoSnap = (dir, tag) => [sh(dir, 'rev-parse', 'HEAD'), ...[1, 2, 3].map((k) => sh(dir, 'rev-parse', `worca-cc/${tag}${k}`)),
  sh(dir, 'status', '--porcelain')];

test('user group ship, one: a combined branch named after the group is pushed and one PR is recorded on all members', async () => {
  const { dir, pids, gid } = await userGroup3('uo');
  const seen = [];
  stubForkRepo(seen, { create: nth });
  assert.deepEqual((await combineOf(gid)).files, []);
  const snap0 = repoSnap(dir, 'uo');
  const theirs = `worca-cc/login-polish-${gid.slice(4, 12)}`;
  sh(dir, 'branch', theirs, 'worca-cc/uo2');
  assert.equal((await shipGroup(gid, { mode: 'one', title: 'Login polish' })).status, 409, 'a branch of that name with other commits');
  assert.deepEqual([sh(dir, 'rev-parse', theirs), seen.filter((c) => c[1] === 'push' || c[2] === 'create')], [snap0[2], []]);
  sh(dir, 'branch', '-D', theirs);
  const r = await shipGroup(gid, { mode: 'one', title: 'Login polish' });
  assert.equal(r.status, 200, await r.clone().text());
  const j = await r.json();
  assert.equal(j.branch, `worca-cc/login-polish-${gid.slice(4, 12)}`);
  assert.ok(seen.some((c) => c[0] === 'git' && c[1] === 'push' && c.at(-1) === j.branch), 'the combined branch is pushed');
  const creates = prCreates(seen);
  assert.equal(creates.length, 1);
  assert.equal(argOf(creates[0], '--head').replace(/^[^:]+:/, ''), j.branch);
  assert.equal(argOf(creates[0], '--base'), 'dev');
  assert.deepEqual(pids.map((p) => readPrState(p).url), Array(3).fill(nth(1).trim()));
  const parents = sh(dir, 'rev-list', '--parents', '-n', '1', j.branch).split(' ').slice(1);
  assert.deepEqual(parents, snap0.slice(1, 4), 'the member heads, in position order');
  assert.deepEqual(repoSnap(dir, 'uo'), snap0, 'no checkout, member branch or HEAD moved');
});

test('user group: a conflicting group reports the file, refuses One with 409 and pushes nothing; separate still works', async () => {
  const { gid } = await userGroup3('uc', ['a.txt', 'a.txt', 'c.txt']);
  const seen = [];
  stubForkRepo(seen, { create: nth });
  const c = await combineOf(gid);
  assert.deepEqual(c.files, ['a.txt']);
  const r = await shipGroup(gid, { mode: 'one' });
  assert.equal(r.status, 409);
  assert.ok(!seen.some((x) => x[1] === 'push' || x[2] === 'create'), 'nothing pushed or created');
  assert.equal((await shipGroup(gid, { mode: 'separate' })).status, 200);
});

const bodyArg = (seen) => {
  const c = seen.find((x) => x[0] === 'gh' && x[1] === 'pr' && x[2] === 'create');
  return c[c.indexOf('--body') + 1];
};

const AZ_PR = `${AZ}/pullrequest/31`;

test('POST /api/pr on an Azure origin: pushes with the ADO token, creates over REST, persists #31, reads mergeability', () => withEnv(WITH_ADO, async () => {
  await setPrRemotePrefs(betaRepo, {});
  const seen = [];
  const calls = [];
  stubAzureRepo(seen);
  stubAdo(calls);
  const r = await post({ projectKey: betaKey, id: betaId });
  const j = await r.json();
  assert.equal(r.status, 200, JSON.stringify(j));
  assert.equal(j.url, AZ_PR);
  assert.equal(j.mergeable, 'MERGEABLE');
  const push = seen.find((s) => s.argv[1] === 'push');
  assert.ok(push, 'the branch was pushed');
  assert.equal(push.env.WORCA_ADO_GIT_TOKEN, 'pat');
  assert.equal(push.env.GH_TOKEN, undefined);
  assert.equal(push.env.WORCA_ADO_TOKEN, undefined);
  assert.deepEqual(seen.filter((s) => s.argv[0] === 'gh').map((s) => s.argv), [['gh', '--version']], 'gh never ran beyond --version');
  const create = calls.find((c) => c.method === 'POST');
  assert.equal(new URL(create.url).pathname, '/acme/Shop/_apis/git/repositories/api/pullrequests');
  assert.equal(create.body.sourceRefName, `refs/heads/${FEATURE}`);
  assert.equal(create.body.targetRefName, 'refs/heads/main');
  assert.equal('workItemRefs' in create.body, false, 'a prompt run links no work item');
  const pr = readPrState(betaId);
  assert.deepEqual({ number: pr.number, state: pr.state }, { number: 31, state: 'OPEN' });
  assert.equal(pr.url, AZ_PR);
}));

const ISSUE_URL = 'https://github.com/up/repo/issues/42';
async function seedIssueRun({ url = ISSUE_URL, feature = 'worca-cc/issue-run' } = {}) {
  const { id, dir } = await createPipeline(betaRepo, { prompt: 'p', title: 'Issue feature', startedBy: 'grace@example.com',
    sourceMeta: { plugin: 'github-source', sourceId: 'github-issues', taskId: 'up/repo#42', url, title: 'Bug' } });
  await writeState(dir, { projectKey: betaKey, id, title: 'Issue feature', status: 'done',
    branch: { source: 'main', feature, branchKept: true } });
  return id;
}
const FORK = { pushRemote: 'origin', baseRemote: 'upstream' };

test('POST /api/pr body order: description -> Closes line', async () => {
  const id = await seedIssueRun({ feature: 'worca-cc/order-run' });
  let seen = [];
  stubForkRepo(seen);
  assert.equal((await post({ projectKey: betaKey, id, body: 'Did the thing.', ...FORK })).status, 200);
  assert.equal(bodyArg(seen), 'Did the thing.\n\nCloses #42');
  seen = [];
  stubForkRepo(seen);
  assert.equal((await post({ projectKey: betaKey, id, ...FORK })).status, 200);
  assert.equal(bodyArg(seen), 'Issue feature\n\nCloses #42', 'no description: title, then the line');
  seen = [];
  stubForkRepo(seen);
  assert.equal((await post({ projectKey: betaKey, id, body: 'x', pushRemote: 'origin', baseRemote: 'origin' })).status, 200);
  assert.equal(bodyArg(seen), 'x\n\nCloses up/repo#42', 'a PR into me/repo names the repo');
});

const postTo = (path, body) => fetch(`${base}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
const SAME = (mergeBack) => ({ source: 'main', feature: 'worca-cc/same-pp', sameAsSource: true, ...(mergeBack ? { mergeBack } : {}) });
const MERGED = { merged: true, sha: 'a'.repeat(40), commits: 1, at: 't' };

test('POST /api/push: a source branch in the run record that git would read as an option is refused, and git push never runs', async () => {
  const s = await seedPipeline(betaRepo, { title: 'Same', status: 'done', branch: { ...SAME(MERGED), source: '--receive-pack=x' } });
  const seen = [];
  gitInfo.setRunner((cmd, args) => { seen.push(args[0]); return Promise.resolve({ ok: true, stdout: '', stderr: '', code: 0 }); });
  assert.equal((await postTo('/api/push', { projectKey: s.key, id: s.id })).status, 400);
  assert.equal(seen.includes('push'), false);
});

const seqShip = async (tag, { open = 'none', mode = 'one', branches, skip = [], states = null } = {}) => {
  const { createRunSequence, newSequenceId } = await import('../src/core/run-sequences.mjs');
  const feats = branches || [`worca-cc/${tag}1`, `worca-cc/${tag}2`, `worca-cc/${tag}3`];
  const made = createRunSequence({ id: newSequenceId(), title: `Seq ${tag}`, projectKey: betaKey, projectDir: betaRepo, sourceBranch: 'dev', pr: { open, mode },
    actor: 'ana', members: feats.map((_, i) => ({ title: `${tag}${i + 1}`, dependsOn: i ? [i] : [], request: { projectDir: betaRepo, title: `${tag}${i + 1}`, prompt: 'x' } })) });
  const ids = [];
  for (const [i, feature] of feats.entries()) {
    if (skip.includes(i + 1)) {
      getDb().prepare('UPDATE run_sequence_members SET skipped_at = ? WHERE sequence_id = ? AND position = ?').run(new Date().toISOString(), made.id, i + 1);
      getDb().prepare("UPDATE scheduled_runs SET status = 'canceled' WHERE id = ?").run(made.members[i].ticketId);
      ids.push(null);
      continue;
    }
    const source = i ? feats[i - 1] : 'dev';
    const id = (await seedPipeline(betaRepo, { title: `${tag}${i + 1}`, status: states?.[i] || 'done', startedAt: '2026-06-02T00:00:00Z',
      branch: feature ? { source, feature, branchKept: true } : { source, feature: null, branchKept: false } })).id;
    markTicketFired(made.members[i].ticketId, { pipelineId: id });
    ids.push(id);
  }
  return { id: made.id, ids };
};
const seqPrUrl = (id) => getDb().prepare('SELECT pr_url FROM run_sequences WHERE id = ?').get(id).pr_url;

test('sequence ship, stacked: a run whose commit failed refuses the ship before any PR', async () => {
  const s = await seqShip('sf');
  getDb().prepare('UPDATE pipelines SET branch = ? WHERE id = ?').run(JSON.stringify({ source: 'worca-cc/sf1', feature: 'worca-cc/sf2', branchKept: true,
    commitFailed: { code: 'commit_failed', step: 'commit' } }), s.ids[1]);
  const seen = [];
  stubForkRepo(seen, { refs: REFS, create: nth, ahead: '1' });
  const r = await shipChain(s.id, { mode: 'stacked' });
  assert.equal(r.status, 409);
  assert.equal(prCreates(seen).length, 0);
});

test('sequence ship, one: the last kept branch into the source branch; the other runs record the PR', async () => {
  const s = await seqShip('so', { branches: ['worca-cc/so1', 'worca-cc/so2', null] });
  persistPrState(s.ids[2], { url: nth(9).trim(), number: 49, state: 'OPEN' });
  const seen = [];
  stubForkRepo(seen, { create: nth });
  const r = await shipChain(s.id, { mode: 'one' });
  assert.equal(r.status, 200, await r.clone().text());
  const creates = prCreates(seen);
  assert.equal(creates.length, 1);
  assert.deepEqual([argOf(creates[0], '--base'), argOf(creates[0], '--head')].map((x) => x.replace(/^.*:/, '')), ['dev', 'worca-cc/so2']);
  assert.equal(readPrState(s.ids[0])?.url, nth(1).trim(), 'the other kept run shares the PR');
  assert.equal(readPrState(s.ids[2])?.url, nth(9).trim(), 'a run with an open PR of its own keeps it');
  assert.equal(seqPrUrl(s.id), null);
});

