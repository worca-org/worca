// test/pr-watch-gitlab.test.mjs — the GitLab adapter behind Watch PR through git-info.mjs's forge dispatch.
// Every REST call goes through pr/gitlab.mjs's injectable fetch (a fake GitLab API), so nothing here reaches
// gitlab.com; gh is forbidden and must never be spawned for a GitLab URL.
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import * as gitlabPr from '../src/core/pr/gitlab.mjs';
import { prWatchSnapshot, prWatchJobLog, prWatchReply, prWatchComment, PR_WATCH_LOG_BYTES, _testing as gitInfo } from '../src/core/git-info.mjs';
import { collectTriggers, buildFixTask, fixTrigger, fixRoundWords } from '../src/core/pr-watch.mjs';
import { withEnv } from './helpers/with-env.mjs';

const MR = 'https://gitlab.com/group/sub/project/-/merge_requests/12';
const ENV = { WORCA_GITLAB_TOKEN: 'glpat-test', WORCA_GITLAB_READ_TOKEN: undefined, WORCA_GITLAB_WRITE_TOKEN: undefined,
  WORCA_GITLAB_HOSTS: undefined, WORCA_GITLAB_API_BASE: undefined };
const PATH = encodeURIComponent('group/sub/project');
const MR_API = `https://gitlab.com/api/v4/projects/${PATH}/merge_requests/12`;
const HEAD = 'a'.repeat(40); const BASE = 'b'.repeat(40);
const res = (status, body, { text = null } = {}) => ({ status, ok: status >= 200 && status < 300,
  headers: { get: () => null }, json: async () => body, text: async () => (text ?? JSON.stringify(body)) });
function fakeFetch(routes) {
  const calls = [];
  const fn = async (url, init = {}) => {
    const u = String(url);
    const method = (init.method || 'GET').toUpperCase();
    calls.push({ url: u, method, body: init.body ? JSON.parse(init.body) : undefined, headers: init.headers || {} });
    for (const r of routes) if (r.match.test(u) && (!r.method || r.method === method)) return typeof r.reply === 'function' ? r.reply(u, init) : r.reply;
    throw new Error(`unrouted ${method} ${u}`);
  };
  fn.calls = calls;
  return fn;
}
const mrJson = (extra = {}) => ({ iid: 12, id: 999, state: 'opened', draft: false, title: 'T', source_branch: 'feat/x', target_branch: 'main',
  author: { username: 'alice' }, detailed_merge_status: 'mergeable', has_conflicts: false, diverged_commits_count: 0, ...extra });
const routes = ({ mr = mrJson(), statuses = [], baseStatuses = [], discussions = [], notes = [], visibility = 'private' } = {}) => [
  { match: /\/merge_requests\/12(?:\?include_diverged_commits_count=true)?$/, reply: res(200, mr) },
  { match: /\/repository\/branches\/feat%2Fx$/, reply: res(200, { commit: { id: HEAD } }) },
  { match: /\/repository\/branches\/main$/, reply: res(200, { commit: { id: BASE } }) },
  { match: new RegExp(`/commits/${HEAD}/statuses\\?per_page=100$`), reply: res(200, statuses) },
  { match: new RegExp(`/commits/${BASE}/statuses\\?per_page=100$`), reply: res(200, baseStatuses) },
  { match: /\/merge_requests\/12\/discussions\?per_page=100$/, reply: res(200, discussions) },
  { match: /\/merge_requests\/12\/notes\?per_page=100$/, reply: res(200, notes) },
  { match: /\/projects\/group%2Fsub%2Fproject$/, reply: res(200, { id: 999, visibility }) },
];
afterEach(() => { gitlabPr._testing.reset(); gitInfo.reset(); });

test('git-info dispatch: an open GitLab MR is watchable and its threads reach collectTriggers as review threads; gh never runs', () => withEnv(ENV, async () => {
  const ran = [];
  gitInfo.setRunner(async (cmd, args) => { ran.push(`${cmd} ${args.join(' ')}`); return { ok: false, stdout: '', stderr: 'gh must not run for GitLab', code: 1 }; });
  const f = fakeFetch(routes({
    statuses: [{ name: 'rspec', status: 'failed', target_url: 'https://gitlab.com/group/sub/project/-/jobs/555' }],
    discussions: [
      { id: 'disc-1', notes: [
        { id: 101, body: 'please rename', author: { username: 'reviewer' }, resolved: false },
        { id: 102, body: 'will do', author: { username: 'alice' }, resolved: false },
      ] },
      { id: 'disc-2', notes: [{ id: 201, body: 'done', author: { username: 'reviewer' }, resolved: true }] },
    ],
    notes: [],
  }));
  gitlabPr._testing.setFetch(f);
  const snap = await prWatchSnapshot({ projectDir: '/p', prUrl: MR });
  assert.equal(snap.ok, true, snap.error);
  assert.equal(snap.pr.state, 'OPEN');
  assert.equal(snap.pr.number, 12);
  assert.equal(snap.pr.branch, 'feat/x');
  assert.equal(snap.pr.base, 'main');
  assert.equal(snap.pr.headSha, HEAD);
  assert.equal(snap.pr.baseSha, BASE);
  const t = collectTriggers(snap.pr, []);
  assert.equal(t.fire, true);
  assert.deepEqual(t.threads.map((x) => [x.nodeId, x.commentIds]), [['disc-1', [101, 102]]]);
  assert.deepEqual(t.failures.map((c) => c.databaseId), [555]);
  assert.deepEqual(ran, [], 'gh is never spawned for a GitLab URL');
  assert.equal(f.calls.every((c) => c.headers['PRIVATE-TOKEN'] === 'glpat-test'), true, 'every call carries the GitLab token, no gh');
}));

test('git-info dispatch: a manual job beside a failed one is settled and the fix run still fires', () => withEnv(ENV, async () => {
  const f = fakeFetch(routes({
    statuses: [
      { name: 'rspec', status: 'failed', target_url: 'https://gitlab.com/group/sub/project/-/jobs/555' },
      { name: 'deploy', status: 'manual', target_url: 'https://gitlab.com/group/sub/project/-/jobs/556' },
    ],
  }));
  gitlabPr._testing.setFetch(f);
  const snap = await prWatchSnapshot({ projectDir: '/p', prUrl: MR });
  assert.equal(snap.ok, true, snap.error);
  assert.deepEqual(snap.pr.contexts.map((c) => [c.name, c.status, c.conclusion]), [
    ['rspec', 'COMPLETED', 'FAILURE'],
    ['deploy', 'COMPLETED', 'SUCCESS'],
  ]);
  const t = collectTriggers(snap.pr, []);
  assert.equal(t.checksSettled, true);
  assert.equal(t.fire, true);
  assert.deepEqual(t.failures.map((c) => c.databaseId), [555]);
}));

test('git-info dispatch: a base job still waiting_for_callback is pending, not a passing base check to merge in', () => withEnv(ENV, async () => {
  const f = fakeFetch(routes({
    mr: mrJson({ diverged_commits_count: 3 }),
    statuses: [
      { name: 'lint', status: 'failed', target_url: 'https://gitlab.com/group/sub/project/-/jobs/555' },
      { name: 'docs', status: 'success', target_url: 'https://gitlab.com/group/sub/project/-/jobs/556' },
    ],
    baseStatuses: [{ name: 'lint', status: 'waiting_for_callback' }],
  }));
  gitlabPr._testing.setFetch(f);
  const snap = await prWatchSnapshot({ projectDir: '/p', prUrl: MR });
  assert.equal(snap.ok, true, snap.error);
  assert.deepEqual(snap.pr.basePending, ['lint']);
  assert.deepEqual(snap.pr.basePassing, []);
  assert.equal(snap.pr.baseSettled, false);
  const t = collectTriggers(snap.pr, []);
  assert.equal(t.conflict, null, 'an in-flight base job is not a passing base check');
  assert.deepEqual(t.waitingOnBase, ['lint']);
  assert.equal(t.fire, false);
}));

test('fix-run words: a GitLab merge request reads merge request / MR, a GitHub PR keeps pull request', () => {
  const fix = buildFixTask({ pr: { url: MR, base: 'main' }, triggers: { failures: [], handledKeys: [] } });
  assert.ok(fix.startsWith(`Fix the newly reported problems on merge request ${MR}.`), fix.slice(0, 120));
  const behind = buildFixTask({ pr: { url: MR, base: 'main', behindBy: 1 },
    triggers: { conflict: { base: 'main', baseSha: 'B', why: 'behind', checks: ['unit'] }, failures: [] } });
  assert.ok(behind.startsWith(`Merge request ${MR} is behind its base branch \`main\``), behind.slice(0, 120));
  assert.equal(fixTrigger(null, MR).label, 'Merge request feedback');
  assert.equal(fixRoundWords(null, '', MR).request, 'address merge request feedback');
  assert.equal(fixTrigger(null, 'https://github.com/o/r/pull/1').label, 'Pull request feedback');
  assert.equal(fixRoundWords(null, '', 'https://github.com/o/r/pull/1').request, 'address pull request feedback');
});

test('git-info dispatch: a merged or closed MR is not watchable (its terminal state ends the watch)', () => withEnv(ENV, async () => {
  const ran = [];
  gitInfo.setRunner(async (cmd, args) => { ran.push(`${cmd} ${args.join(' ')}`); return { ok: false, stdout: '', stderr: 'gh must not run for GitLab', code: 1 }; });
  for (const [state, expected] of [['merged', 'MERGED'], ['closed', 'CLOSED']]) {
    const f = fakeFetch([{ match: /\/merge_requests\/12(?:\?include_diverged_commits_count=true)?$/, reply: res(200, mrJson({ state })) }]);
    gitlabPr._testing.setFetch(f);
    const snap = await prWatchSnapshot({ projectDir: '/p', prUrl: MR });
    assert.equal(snap.ok, true, snap.error);
    assert.equal(snap.pr.state, expected);
    assert.notEqual(snap.pr.state, 'OPEN', 'the watcher ends on a state other than OPEN');
    assert.deepEqual([snap.pr.contexts, snap.pr.threads, snap.pr.comments], [[], [], []]);
    assert.equal(f.calls.length, 1, 'only the MR is read for a terminal MR');
  }
  assert.deepEqual(ran, [], 'gh is never spawned for a GitLab URL');
}));

test('git-info dispatch: the job log is redacted and byte-capped; reply and comment POST through the adapter', () => withEnv(ENV, async () => {
  const ran = [];
  gitInfo.setRunner(async (cmd, args) => { ran.push(`${cmd} ${args.join(' ')}`); return { ok: false, stdout: '', stderr: 'gh must not run for GitLab', code: 1 }; });
  const f = fakeFetch([
    // A broker token (wbt_, the only shape redactSecrets knows) at the END: the 12 KB tail keeps it, so only redaction can remove it.
    { match: /\/projects\/group%2Fsub%2Fproject\/jobs\/555\/trace$/, reply: res(200, null, { text: `${'y'.repeat(20000)}\ntoken=wbt_${'a'.repeat(30)}` }) },
    { match: /\/merge_requests\/12\/discussions\/disc-1\/notes$/, method: 'POST', reply: res(201, { id: 9 }) },
    { match: /\/merge_requests\/12\/notes$/, method: 'POST', reply: res(201, { id: 10 }) },
  ]);
  gitlabPr._testing.setFetch(f);
  const log = await prWatchJobLog({ projectDir: '/p', prUrl: MR, databaseId: 555 });
  assert.equal(log.ok, true);
  assert.ok(Buffer.byteLength(log.text) <= PR_WATCH_LOG_BYTES);
  assert.match(log.text, /token=wbt_\[redacted\]/);
  assert.doesNotMatch(log.text, /wbt_a{30}/, 'redacted like every other adapter\'s log');
  assert.deepEqual(await prWatchReply({ projectDir: '/p', prUrl: MR, threadId: 'disc-1', body: 'fixed' }), { ok: true });
  assert.deepEqual(await prWatchComment({ projectDir: '/p', prUrl: MR, body: 'done' }), { ok: true });
  const posts = f.calls.filter((c) => c.method === 'POST');
  assert.deepEqual(posts.map((c) => [c.url, c.body]), [
    [`${MR_API}/discussions/disc-1/notes`, { body: 'fixed' }],
    [`${MR_API}/notes`, { body: 'done' }],
  ]);
  for (const c of posts) assert.equal(c.headers['PRIVATE-TOKEN'], 'glpat-test');
  assert.deepEqual(ran, [], 'gh is never spawned for a GitLab URL');
}));
