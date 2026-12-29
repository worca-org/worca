import { test, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { useTempHome } from './helpers/temp-home.mjs';
import { getDb } from '../src/core/db.mjs';
import { _testing as azureApi } from '../src/core/pr/azure.mjs';
import { createAzureAutomationHost, workItemIssue } from '../src/core/automation-azure.mjs';
import { createRule, createAutomationEngine, listEvents, forgeOfRepo, issueEvent } from '../src/core/automations.mjs';

useTempHome(after, 'automations-azure-');

const REPO = 'dev.azure.com/acme/Shop/web';
const C = { org: 'acme', project: 'Shop', repo: 'web' };
const T0 = Date.parse('2026-10-22T10:00:00Z');
const iso = (ms) => new Date(ms).toISOString();
const ENV = { WORCA_ADO_TOKEN: 'code-pat', WORCA_ADO_BOARDS_TOKEN: 'boards-pat' };

const workItem = (id, over = {}) => ({ id, fields: { 'System.Id': id, 'System.Title': `Crash ${id}`, 'System.State': 'New',
  'System.Tags': 'bug; urgent', 'System.CreatedDate': iso(T0 + 60_000), 'System.ChangedDate': iso(T0 + 60_000),
  'System.CreatedBy': { uniqueName: 'jane@acme.com', displayName: 'Jane' }, 'System.Description': '<div>It <b>breaks</b> &amp; dies</div>',
  'System.TeamProject': 'Shop', ...over } });
const pull = (id, over = {}) => ({ pullRequestId: id, title: `PR ${id}`, description: 'Adds', status: 'active', isDraft: false,
  createdBy: { uniqueName: 'bob@acme.com' }, creationDate: iso(T0 + 60_000), sourceRefName: 'refs/heads/feat/x',
  targetRefName: 'refs/heads/main', lastMergeSourceCommit: { commitId: 'abc123' }, labels: [{ name: 'needs-review', active: true }],
  repository: { name: 'web', project: { name: 'Shop' } }, ...over });

function fakeAzure(routes) {
  const calls = [];
  azureApi.setFetch(async (url, init) => {
    const call = { url, method: init.method, auth: init.headers.authorization, body: init.body ? JSON.parse(init.body) : null };
    calls.push(call);
    const hit = routes.find(([re]) => re.test(url));
    const [status, json] = hit ? hit[1](call) : [404, { message: 'no route' }];
    return { status, ok: status < 300, json: async () => json, text: async () => '' };
  });
  return calls;
}

beforeEach(() => {
  azureApi.reset();
  getDb().exec('DELETE FROM automation_rules; DELETE FROM automation_events; DELETE FROM automation_cursors');
});
after(() => azureApi.reset());

test('adapter: a PR head is fetched from its source branch; a fork\'s PR is refused', async () => {
  fakeAzure([[/pullrequests\/7$|pullrequests\/7\?/, () => [200, pull(7)]], [/pullrequests\/8/, () => [200, pull(8, { forkSource: { repository: {} } })]]]);
  const seen = [];
  const host = createAzureAutomationHost({ env: ENV, fetchHead: async (a) => { seen.push(a); return { ok: true, ref: 'origin/worca-pr-7', sha: 'abc123', remote: 'origin' }; } });
  assert.deepEqual(await host.fetchPrHead({ projectDir: '/p', repo: REPO, number: 7, headSha: 'abc123' }), { ok: true, ref: 'origin/worca-pr-7', sha: 'abc123', remote: 'origin' });
  assert.equal(seen[0].branch, 'feat/x');
  assert.equal((await host.fetchPrHead({ projectDir: '/p', repo: REPO, number: 7, headSha: 'zzz' })).ok, false);
  assert.equal((await host.fetchPrHead({ projectDir: '/p', repo: REPO, number: 8 })).ok, false);
  assert.deepEqual(seen.map((a) => a.number), [7, 7], 'the fork is not fetched');
});

test('adapter: a line Azure refuses to place is posted on the pull request; a write that fails for another reason is tried again', async () => {
  let status = 400;
  const calls = fakeAzure([[/\/threads/, (c) => (c.method === 'GET' ? [200, { value: [] }] : c.body.threadContext ? [status, { message: 'no such line' }] : [200, { id: 1 }])]]);
  const host = createAzureAutomationHost({ env: ENV });
  const review = { body: 'Summary', event: 'COMMENT', comments: [{ path: 'a.js', line: 0, body: 'Point' }] };
  const posted = () => calls.filter((c) => c.method === 'POST' && !c.body.threadContext).map((c) => c.body.comments[0].content);
  assert.deepEqual(await host.review({ repo: REPO, number: 7, review }), { ok: true, added: 2 });
  assert.deepEqual(posted(), ['Summary', '`a.js:0`\n\nPoint']);
  status = 503;
  assert.equal((await host.review({ repo: REPO, number: 7, review })).ok, false);
  assert.deepEqual(posted(), ['Summary', '`a.js:0`\n\nPoint', 'Summary']);
});

test('engine on Azure DevOps: a work item starts an `azure` run, its plan goes back as a comment, a member\'s approval starts the fix', async () => {
  const started = []; const posted = [];
  let status = 'running'; let approved = false;
  const hostCalls = { github: 0 };
  const azureHost = {
    getIssue: async () => ({ ok: true, issue: workItemIssue(C, workItem(5)) }),
    comment: async (a) => { posted.push(a); return { ok: true }; },
    listComments: async ({ numbers }) => ({ ok: true, items: approved && numbers.includes(5) ? [{ body: '/worca approve', user: { login: 'ann@acme.com' },
      author_association: 'MEMBER', issue_url: '.../workItems/5', created_at: iso(T0 + 600_000), updated_at: iso(T0 + 600_000) }] : [] }),
    listIssues: async () => ({ ok: true, items: [] }),
    ownLogins: async () => ['bot@acme.com'],
  };
  const engine = createAutomationEngine({
    now: () => T0 + 120_000,
    hostFor: (repo) => (forgeOfRepo(repo) === 'azure' ? azureHost : (hostCalls.github++, {})),
    ownLogins: (repo) => azureHost.ownLogins(repo),
    ensureTemplate: async (a) => `wf_${a}`,
    startRun: async (body, opts) => { started.push({ body, opts }); return { status: 200, body: { runId: `r${started.length}` } }; },
    pipelineOfRun: (id) => `p-${id}`,
    pipelineStatus: () => status,
    planText: async () => '## Root cause\nnull',
  });
  createRule({ projectKey: 'shop', projectDir: '/shop', repo: REPO, event: 'issue.opened', action: 'propose', now: T0 });
  await engine.handleEvent(issueEvent(REPO, workItemIssue(C, workItem(5))));
  assert.equal(started.length, 1);
  assert.equal(started[0].body.source.type, 'azure');
  assert.equal(started[0].body.source.url, 'https://dev.azure.com/acme/Shop/_workitems/edit/5');
  assert.equal(started[0].opts.startedBy, 'azure:jane@acme.com');
  status = 'done';
  await engine.tick();
  assert.deepEqual([posted.length, listEvents()[0].status], [1, 'awaiting-approval']);
  status = 'running'; approved = true;
  await engine.tick({ force: true });
  assert.equal(started.length, 2, 'the approval comment starts the fix');
  assert.equal(started[1].body.workflowId, 'wf_fix');
  assert.equal(listEvents()[0].approvedBy, 'azure:ann@acme.com');
  assert.equal(hostCalls.github, 0, 'nothing went to the GitHub host');
});

