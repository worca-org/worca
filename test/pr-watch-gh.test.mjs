import { test, afterEach, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { ghPrWatchSnapshot, ghFailedJobLog, _testing as gitInfo } from '../src/core/git-info.mjs';

const PR = 'https://github.com/acme/app/pull/7';
const ENV_KEYS = ['GH_TOKEN', 'GITHUB_TOKEN', 'WORCA_GH_READ_TOKEN', 'WORCA_GH_WRITE_TOKEN', 'WORCA_GH_APP_ID', 'WORCA_BROKER_URL'];
let saved;
beforeEach(() => {
  saved = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
  for (const k of ENV_KEYS) delete process.env[k];
  process.env.WORCA_GH_READ_TOKEN = 'read-token';
  process.env.WORCA_GH_WRITE_TOKEN = 'write-token';
});
afterEach(() => {
  gitInfo.reset();
  for (const [k, v] of Object.entries(saved)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
});

const ok = (data) => ({ ok: true, stdout: JSON.stringify(data), stderr: '', code: 0 });
const page = (nodes, next = null) => ({ nodes, pageInfo: { hasNextPage: !!next, endCursor: next } });

function graphqlArgs(args) {
  const vars = {}; const flags = {}; let query = null;
  for (let i = 2; i < args.length; i += 2) {
    const [k, ...rest] = args[i + 1].split('='); const v = rest.join('=');
    if (k === 'query') query = v; else { vars[k] = v; flags[k] = args[i]; }
  }
  return { query, vars, flags };
}

function runner(answer) {
  const calls = [];
  gitInfo.setRunner(async (cmd, args, opts) => { calls.push({ cmd, args, opts }); return answer(cmd, args, calls); });
  return calls;
}

const check = (id, extra = {}) => ({ __typename: 'CheckRun', databaseId: id, name: `c${id}`, status: 'COMPLETED', conclusion: 'FAILURE', detailsUrl: `https://x/${id}`, isRequired: false, ...extra });
const comment = (id) => ({ databaseId: id, body: `c${id}`, author: { login: 'rev' }, authorAssociation: 'MEMBER' });
const prNode = ({ contexts, threads = page([]), comments = page([]), reviews = page([]), rollup } = {}) => ({ data: { repository: { pullRequest: {
  url: PR, state: 'OPEN', headRefName: 'feat/x', headRefOid: 'sha1', author: { login: 'me' }, mergeable: 'MERGEABLE',
  baseRefName: 'main', baseRefOid: 'base-when-opened', baseRef: { compare: { behindBy: 3 }, target: { oid: 'base-now', statusCheckRollup: { contexts: { nodes: [
    check(90, { name: 'lint' }), check(91, { name: 'unit', conclusion: 'SUCCESS' }), check(92, { name: 'e2e', status: 'IN_PROGRESS', conclusion: null })] } } } },
  statusCheckRollup: rollup !== undefined ? rollup : { contexts: contexts || page([]) }, reviewThreads: threads, issueComments: comments, reviews,
} } } });

test('snapshot pages every dimension independently and uses the read credential with an explicit repo', async () => {
  const calls = runner(async (cmd, args) => {
    const { query, vars } = graphqlArgs(args);
    if (query.startsWith('query PrWatchComments')) {
      return ok({ data: { node: { comments: page([comment(vars.threadId === 'T1' ? 12 : 22)]) } } });
    }
    const contexts = vars.contextsCursor ? page([check(2, { isRequired: true })]) : page([check(1)], 'c1');
    const threads = vars.threadsCursor ? page([{ id: 'T2', isResolved: false, comments: page([comment(21)], 'tc2') }])
      : page([{ id: 'T1', isResolved: false, comments: page([comment(11)], 'tc1') }], 't1');
    const reviews = vars.reviewsCursor ? page([{ databaseId: 32, state: 'CHANGES_REQUESTED', body: 'b', author: { login: 'rev' }, authorAssociation: 'OWNER' }])
      : page([{ databaseId: 31, state: 'COMMENTED', body: 'a', author: { login: 'rev' }, authorAssociation: 'OWNER' }], 'r1');
    return ok(prNode({ contexts, threads, reviews }));
  });
  const snap = await ghPrWatchSnapshot({ projectDir: '/p', prUrl: PR });
  assert.equal(snap.ok, true, snap.error);
  assert.deepEqual(snap.pr.contexts.map((c) => [c.databaseId, c.isRequired]), [[1, false], [2, true]]);
  assert.deepEqual(snap.pr.threads.map((t) => [t.nodeId, t.comments.map((c) => c.databaseId)]), [['T1', [11, 12]], ['T2', [21, 22]]]);
  assert.deepEqual(snap.pr.reviews.map((r) => r.databaseId), [31, 32]);
  const { contexts, threads, comments, reviews, ...facts } = snap.pr;
  assert.deepEqual(facts, { url: PR, state: 'OPEN', branch: 'feat/x', headSha: 'sha1', author: { login: 'me' }, base: 'main', baseSha: 'base-now',
    mergeable: 'MERGEABLE', behindBy: 3, baseFailing: ['lint'], basePassing: ['unit'], basePending: ['e2e'], baseSettled: false });
  for (const c of calls) assert.deepEqual([c.args[0], c.args[1]], ['api', 'graphql']);
  const commentCalls = calls.map((c) => graphqlArgs(c.args)).filter((x) => x.query.startsWith('query PrWatchComments'));
  assert.deepEqual(commentCalls.map((x) => [x.vars.threadId, x.vars.commentsCursor]), [['T1', 'tc1'], ['T2', 'tc2']]);
  const owners = calls.map((c) => graphqlArgs(c.args).vars).filter((v) => v.owner);
  assert.ok(owners.every((v) => v.owner === 'acme' && v.repo === 'app' && v.number === '7'));
});

test('failed job log: a GitHub token, an Anthropic key and a bare broker token printed by CI never reach the fix run', async () => {
  const gh = 'ghp_' + 'A1b2C3d4E5'.repeat(4);
  const ant = 'sk-ant-api03-' + 'q9W8e7R6t5'.repeat(5);
  const wbt = 'wbt_' + 'Z1y2X3w4V5'.repeat(3);
  const line = (msg) => `build\ttest\t2026-10-08T10:00:00.0000000Z ${msg}`;
  runner(async () => ({ ok: true, stdout: [`+ git push https://x-access-token:${gh}@github.com/acme/app`, `ANTHROPIC_API_KEY=${ant}`, wbt, 'FAIL the assertion'].map(line).join('\n'), stderr: '', code: 0 }));
  const r = await ghFailedJobLog({ projectDir: '/p', prUrl: PR, databaseId: 5 });
  assert.equal(r.ok, true);
  for (const secret of [gh, gh.slice(4), ant, ant.slice(7), wbt, wbt.slice(4)]) assert.equal(r.text.includes(secret), false, r.text);
  assert.match(r.text, /github\.com\/acme\/app[\s\S]*FAIL the assertion$/);
});

