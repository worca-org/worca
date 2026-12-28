import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createHmac } from 'node:crypto';
import { rm } from 'node:fs/promises';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { useTempHome } from './helpers/temp-home.mjs';
import { stopAndSettle } from './helpers/stop-and-settle.mjs';
import { seedPipeline } from './helpers/db-seed.mjs';
import { claimEvent, createRule, getRule, updateEvent } from '../src/core/automations.mjs';
import { recordArtifact } from '../src/core/runs/artifact-index.mjs';
import { tmpDir } from './helpers/tmp.mjs';

const REPLY_DEFAULT_ERROR = 'options.replyWorkflowId needs a reply workflow: Default (wf_default) is the coding workflow, not a reply workflow';

useTempHome(after, 'automations-api-');
process.env.WORCA_MOCK = '1';
process.env.WORCA_AUTOMATIONS_POLL = '0';

const SECRET = 'hook-secret-1';
const JSONH = { 'Content-Type': 'application/json' };
let srv, base, repo, adoRepo, server, gitInfo, db, addProject;

const call = (method, p, body) => fetch(`${base}${p}`, { method, headers: JSONH, ...(body ? { body: JSON.stringify(body) } : {}) });
const sign = (raw, secret = SECRET) => `sha256=${createHmac('sha256', secret).update(raw).digest('hex')}`;
const hook = (event, payload, { delivery = `d-${Math.random()}`, sig } = {}) => {
  const raw = JSON.stringify(payload);
  return fetch(`${base}/api/ingress/github`, { method: 'POST', body: raw, headers: { 'Content-Type': 'application/json',
    'X-GitHub-Event': event, 'X-GitHub-Delivery': delivery, ...(sig !== null ? { 'X-Hub-Signature-256': sig ?? sign(raw) } : {}) } });
};

before(async () => {
  repo = tmpDir('worca-cc-aut-repo-');
  const git = (...a) => execFileSync('git', a, { cwd: repo, stdio: 'ignore' });
  git('init', '-q', '-b', 'main');
  git('-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'init');
  git('remote', 'add', 'origin', 'https://github.com/o/r.git');
  ({ addProject } = await import('../src/core/projects.mjs'));
  await addProject({ name: 'aut-repo', path: repo });
  adoRepo = tmpDir('worca-cc-aut-ado-');
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: adoRepo, stdio: 'ignore' });
  execFileSync('git', ['remote', 'add', 'origin', 'https://acme@dev.azure.com/acme/Shop/_git/web'], { cwd: adoRepo, stdio: 'ignore' });
  await addProject({ name: 'aut-ado', path: adoRepo });
  const { writeSyncPrefs } = await import('../src/core/config.mjs');
  const { projectKey } = await import('../src/core/store.mjs');
  writeSyncPrefs(projectKey(repo), { beforeRun: false });
  server = await import('../ui/server.mjs');
  ({ _testing: gitInfo } = await import('../src/core/git-info.mjs'));
  db = await import('../src/core/db.mjs');
  srv = http.createServer(server.app);
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${srv.address().port}`;
});

after(async () => {
  await stopAndSettle(server._testing.ctx.runs, () => true).catch(() => {});
  if (srv) await new Promise((r) => srv.close(r));
  gitInfo.reset();
  delete process.env.WORCA_GH_WEBHOOK_SECRET;
  delete process.env.WORCA_ADO_WEBHOOK_SECRET;
  await rm(repo, { recursive: true, force: true });
  await rm(adoRepo, { recursive: true, force: true });
});

beforeEach(() => {
  process.env.WORCA_GH_WEBHOOK_SECRET = SECRET;
  process.env.WORCA_ADO_WEBHOOK_SECRET = 'ado-secret';
  db.getDb().exec('DELETE FROM automation_rules; DELETE FROM automation_events; DELETE FROM automation_cursors; DELETE FROM automation_deliveries');
  gitInfo.setRunner((cmd, args, o) => (cmd === 'gh' ? Promise.resolve({ ok: false, stdout: '', stderr: 'offline', code: 1 }) : gitInfo.defaultRun(cmd, args, o)));
});

test('with no WORCA_FLAGS every route answers and a signed webhook is accepted', async () => {
  assert.equal(process.env.WORCA_FLAGS, undefined);
  assert.equal((await call('GET', '/api/automations')).status, 200);
  assert.equal((await call('POST', '/api/automations/rules', {})).status, 400);
  assert.equal((await hook('issues', { action: 'opened' }, { sig: null })).status, 404, 'unsigned: still 404');
  assert.equal((await hook('ping', { zen: 'x' })).status, 200);
});

test('rules: create needs a registered project with a GitHub remote; list, patch, delete', async () => {
  assert.equal((await call('POST', '/api/automations/rules', { projectDir: '/nope', event: 'issue.opened', action: 'fix' })).status, 400);
  assert.equal((await call('POST', '/api/automations/rules', { projectDir: repo, event: 'issue.opened', action: 'review' })).status, 400);
  assert.equal((await call('POST', '/api/automations/rules', { projectDir: repo, event: 'issue.opened', action: 'run', workflowId: 'wf_missing' })).status, 400);
  const c = await call('POST', '/api/automations/rules', { projectDir: repo, event: 'issue.opened', action: 'run', workflowId: 'wf_default',
    filter: { labels: ['bug'] }, limits: { dailyRuns: 3 } });
  assert.equal(c.status, 201);
  const { rule } = await c.json();
  assert.equal(rule.repo, 'o/r');
  assert.equal(rule.guardrailsId, 'secure');
  assert.deepEqual(rule.filter.labels, ['bug']);
  const list = await (await call('GET', `/api/automations?projectDir=${encodeURIComponent(repo)}`)).json();
  assert.equal(list.rules.length, 1);
  assert.equal(list.repo, 'o/r');
  assert.deepEqual(list.autoHandle, { propose: false, fix: false, review: false });
  assert.equal(list.webhook.configured, true);
  const p = await call('PATCH', `/api/automations/rules/${rule.id}`, { enabled: false, limits: { maxCostUsd: 2 } });
  assert.equal(p.status, 200);
  const patched = (await p.json()).rule;
  assert.equal(patched.enabled, false);
  assert.equal(patched.limits.maxCostUsd, 2);
  assert.equal((await call('PATCH', `/api/automations/rules/${rule.id}`, { enabled: 'yes' })).status, 400);
  assert.equal((await call('DELETE', `/api/automations/rules/${rule.id}`)).status, 200);
  assert.equal((await call('DELETE', `/api/automations/rules/${rule.id}`)).status, 404);
});

test('rules: a monthly budget is saved on a review rule, refused on a propose rule, and PATCH out of range is 400', async () => {
  const msg = 'Monthly review budget is only for rules that review pull requests';
  const bad = await call('POST', '/api/automations/rules', { projectDir: repo, event: 'issue.opened', action: 'run', workflowId: 'wf_default', limits: { monthlyBudgetUsd: 5 } });
  assert.equal(bad.status, 400);
  assert.equal((await bad.json()).error, msg);
  const c = await call('POST', '/api/automations/rules', { projectDir: repo, event: 'pr.opened', action: 'review', limits: { monthlyBudgetUsd: 50 } });
  assert.equal(c.status, 201);
  const { rule } = await c.json();
  assert.equal(rule.limits.monthlyBudgetUsd, 50);
  const patch = (limits) => call('PATCH', `/api/automations/rules/${rule.id}`, { limits });
  assert.equal((await patch({ monthlyBudgetUsd: 0.01 })).status, 400);
  assert.equal((await (await patch({ dailyRuns: 3 })).json()).rule.limits.monthlyBudgetUsd, undefined, 'an empty value clears it');
  const run = await (await call('POST', '/api/automations/rules', { projectDir: repo, event: 'issue.opened', action: 'run', workflowId: 'wf_default' })).json();
  const refused = await call('PATCH', `/api/automations/rules/${run.rule.id}`, { limits: { monthlyBudgetUsd: 5 } });
  assert.equal(refused.status, 400);
  assert.equal((await refused.json()).error, msg);
  await call('DELETE', `/api/automations/rules/${rule.id}`);
  await call('DELETE', `/api/automations/rules/${run.rule.id}`);
});

test('rules: fixConflicts is stored on a review rule that re-runs on comments, and refused without comments', async () => {
  const post = (options) => call('POST', '/api/automations/rules', { projectDir: repo, event: 'pr.opened', action: 'review', options });
  const c = await post({ comments: true, fixConflicts: true });
  assert.equal(c.status, 201);
  const { rule } = await c.json();
  assert.equal(rule.options.fixConflicts, true);
  const listed = await (await call('GET', `/api/automations?projectDir=${encodeURIComponent(repo)}`)).json();
  assert.equal(listed.rules.find((r) => r.id === rule.id).options.fixConflicts, true);
  const bad = await post({ fixConflicts: true });
  assert.equal(bad.status, 400);
  assert.match((await bad.json()).error, /fixConflicts needs a pull request review rule that runs again on comments/);
  const off = await (await post({ comments: true })).json();
  assert.equal('fixConflicts' in off.rule.options, false);
  await call('DELETE', `/api/automations/rules/${rule.id}`);
  await call('DELETE', `/api/automations/rules/${off.rule.id}`);
});

test('GET /api/automations: a review rule with a budget carries budget {spentUsd, heldUsd, running, limitUsd, unknown, reached, resetsAt}; others carry none', async () => {
  const mk = async (body) => (await (await call('POST', '/api/automations/rules', { projectDir: repo, ...body })).json()).rule;
  const withBudget = await mk({ event: 'pr.opened', action: 'review', limits: { monthlyBudgetUsd: 50 } });
  const without = await mk({ event: 'pr.opened', action: 'review' });
  const list = await (await call('GET', `/api/automations?projectDir=${encodeURIComponent(repo)}`)).json();
  const b = list.rules.find((r) => r.id === withBudget.id).budget;
  assert.deepEqual(Object.keys(b).sort(), ['heldUsd', 'limitUsd', 'reached', 'resetsAt', 'running', 'spentUsd', 'unknown']);
  assert.deepEqual([b.spentUsd, b.heldUsd, b.running, b.limitUsd, b.unknown, b.reached], [0, 0, 0, 50, 0, false]);
  assert.equal('budget' in list.rules.find((r) => r.id === without.id), false);
  await call('DELETE', `/api/automations/rules/${withBudget.id}`);
  await call('DELETE', `/api/automations/rules/${without.id}`);
});

test('PATCH limits without dailyRuns resets it to the default and removes the budget', async () => {
  const rule = (await (await call('POST', '/api/automations/rules', { projectDir: repo, event: 'pr.opened', action: 'review', limits: { dailyRuns: 50, monthlyBudgetUsd: 50 } })).json()).rule;
  const res = await (await call('PATCH', `/api/automations/rules/${rule.id}`, { limits: { maxCostUsd: 3 } })).json();
  assert.deepEqual(res.rule.limits, { dailyRuns: 10, maxCostUsd: 3, maxConcurrent: 1 });
  await call('DELETE', `/api/automations/rules/${rule.id}`);
});

test('Auto-handle: one switch per call, propose and full fix exclusive', async () => {
  const put = (key, on) => call('PUT', '/api/automations/auto-handle', { projectDir: repo, key, on });
  assert.equal((await put('merge', true)).status, 400);
  assert.deepEqual((await (await put('propose', true)).json()).autoHandle, { propose: true, fix: false, review: false });
  assert.deepEqual((await (await put('fix', true)).json()).autoHandle, { propose: false, fix: true, review: false });
});

test('webhook: missing or bad signature, no secret: 404; a repeat delivery is dropped', async () => {
  const payload = { action: 'opened', repository: { full_name: 'o/r' }, issue: { number: 1 } };
  assert.equal((await hook('issues', payload, { sig: null })).status, 404);
  assert.equal((await hook('issues', payload, { sig: sign('{}', SECRET) })).status, 404);
  assert.equal((await hook('issues', payload, { sig: sign(JSON.stringify(payload), 'wrong') })).status, 404);
  assert.equal((await hook('ping', { zen: 'x' })).status, 200);
  assert.equal((await hook('issues', payload, { delivery: 'same' })).status, 202);
  const again = await hook('issues', payload, { delivery: 'same' });
  assert.equal(again.status, 200);
  assert.equal((await again.json()).duplicate, true);
  delete process.env.WORCA_GH_WEBHOOK_SECRET;
  assert.equal((await hook('issues', payload)).status, 404);
});

test('an opened issue from a collaborator starts one run whose source is the issue; an outsider\'s starts none', async () => {
  const c = await call('POST', '/api/automations/rules', { projectDir: repo, event: 'issue.opened', action: 'run', workflowId: 'wf_default' });
  assert.equal(c.status, 201);
  const at = new Date(Date.now() + 1000).toISOString();
  const issue = (n, assoc) => ({ number: n, html_url: `https://github.com/o/r/issues/${n}`, title: `Crash ${n}`, body: 'Steps…', state: 'open',
    user: { login: 'alice' }, author_association: assoc, labels: [], created_at: at, updated_at: at });
  const { automations } = server._testing;
  const { _testing: { ctx: { runs } } } = server;
  await automations.handleWebhook('issues', { action: 'opened', repository: { full_name: 'o/r' }, issue: issue(9, 'NONE') });
  await automations.handleWebhook('issues', { action: 'opened', repository: { full_name: 'o/r' }, issue: issue(7, 'COLLABORATOR') });
  const events = (await (await call('GET', '/api/automations')).json()).events;
  const started = events.find((e) => e.number === 7);
  const skipped = events.find((e) => e.number === 9);
  assert.equal(skipped.status, 'skipped');
  assert.equal(skipped.reason, 'untrusted-author');
  assert.equal(skipped.runId, null);
  assert.equal(started.status, 'starting', JSON.stringify(started));
  const entry = runs.get(started.runId);
  assert.ok(entry, 'the run is live');
  assert.equal(entry.startedBy, 'github:alice');
  const t0 = Date.now();
  while (!entry.pipelineId && Date.now() - t0 < 20_000) await new Promise((r) => setTimeout(r, 50));
  let row = null;
  while (Date.now() - t0 < 20_000) {
    row = db.getDb().prepare('SELECT source_type, source_ref, guardrails_id FROM pipelines WHERE id = ?').get(entry.pipelineId);
    if (row) break;
    await new Promise((r) => setTimeout(r, 50));
  }
  assert.equal(row.source_type, 'github');
  assert.equal(JSON.parse(row.source_ref).url, 'https://github.com/o/r/issues/7');
  assert.equal(row.guardrails_id, 'secure');
  await stopAndSettle(runs, (e) => e === entry);
});

async function finishedRunFor(action) {
  const run = await seedPipeline(repo, { status: 'done', title: 'Crash' });
  const rule = createRule({ projectKey: run.key, projectDir: repo, repo: 'o/r', event: 'issue.opened', action });
  const subject = { subject: 'issue:7', repo: 'o/r', kind: 'issue', number: 7, url: 'https://github.com/o/r/issues/7', title: 'Crash' };
  return { run, event: updateEvent(claimEvent(rule, subject, { via: 'poll', status: 'running' }).event.id, { pipelineId: run.id }) };
}

test('the plan posted on the issue for approval is the refined one, not the first draft', async () => {
  const { run, event } = await finishedRunFor('propose');
  mkdirSync(join(run.dir, 'plans'), { recursive: true });
  for (const [file, text] of [['plans/1-draft.md', 'First draft.'], ['plans/2-refined.md', 'Refined plan.']]) {
    writeFileSync(join(run.dir, file), text);
    recordArtifact(run.id, 'plan', file);
  }
  const posted = [];
  gitInfo.setRunner((cmd, args) => {
    posted.push(JSON.parse(readFileSync(args[args.indexOf('--input') + 1], 'utf8')).body);
    return Promise.resolve({ ok: true, stdout: 'HTTP/2.0 201 Created\n\n{}', stderr: '', code: 0 });
  });
  assert.equal((await server._testing.automations.observe(event)).status, 'awaiting-approval');
  assert.deepEqual(posted.map((body) => [body.includes('Refined plan.'), body.includes('First draft.')]), [[true, false]]);
});

test('a run that says done while its work is still being saved does not end its automation yet', async () => {
  const { run, event } = await finishedRunFor('run');
  const { _testing: { automations, ctx: { runs } } } = server;
  const entry = { id: 'uuid-saving', kind: 'run', orch: {}, pipelineId: run.id, status: 'done', settled: false };
  runs.set(entry.id, entry);
  try {
    assert.equal((await automations.observe(event)).status, 'running');
    entry.settled = true;
    assert.equal((await automations.observe(event)).status, 'done');
  } finally { runs.delete(entry.id); }
});

test('Azure DevOps: a rule on an Azure remote keys on dev.azure.com/org/project/repo; the service hook needs its Basic password', async () => {
  const c = await call('POST', '/api/automations/rules', { projectDir: adoRepo, event: 'issue.opened', action: 'fix' });
  assert.equal(c.status, 201);
  assert.equal((await c.json()).rule.repo, 'dev.azure.com/acme/Shop/web');
  const list = await (await call('GET', `/api/automations?projectDir=${encodeURIComponent(adoRepo)}`)).json();
  assert.deepEqual([list.repo, list.forge, list.azureWebhook.configured], ['dev.azure.com/acme/Shop/web', 'azure', true]);
  const ado = (payload, password) => fetch(`${base}/api/ingress/azure`, { method: 'POST', body: JSON.stringify(payload),
    headers: { 'Content-Type': 'application/json', ...(password ? { Authorization: `Basic ${Buffer.from(`hook:${password}`).toString('base64')}` } : {}) } });
  const payload = { id: 'n-1', eventType: 'build.complete', resource: {} };
  assert.equal((await ado(payload)).status, 404);
  assert.equal((await ado(payload, 'wrong')).status, 404);
  assert.equal((await ado(payload, 'ado-secret')).status, 202);
  const again = await ado(payload, 'ado-secret');
  assert.equal(again.status, 200);
  assert.equal((await again.json()).duplicate, true);
  delete process.env.WORCA_ADO_WEBHOOK_SECRET;
  assert.equal((await ado({ id: 'n-2' }, 'ado-secret')).status, 404);
});

test('rule options: comment rounds and a debounce on a run rule; refused elsewhere; a patch merges', async () => {
  const bad = await call('POST', '/api/automations/rules', { projectDir: repo, event: 'issue.opened', action: 'fix', options: { comments: true } });
  assert.equal(bad.status, 400);
  assert.match((await bad.json()).error, /run a workflow/);
  const c = await call('POST', '/api/automations/rules', { projectDir: repo, event: 'issue.opened', action: 'run', workflowId: 'wf_default',
    options: { comments: true } });
  assert.equal(c.status, 201);
  const { rule } = await c.json();
  assert.deepEqual(rule.options, { comments: true, debounceMinutes: null, labelMap: {}, labelGroups: [], createLabels: true });
  const p = await call('PATCH', `/api/automations/rules/${rule.id}`, { options: { debounceMinutes: 10 } });
  assert.equal(p.status, 200);
  assert.deepEqual((await p.json()).rule.options, { comments: true, debounceMinutes: 10, labelMap: {}, labelGroups: [], createLabels: true });
  assert.equal((await call('PATCH', `/api/automations/rules/${rule.id}`, { options: { debounceMinutes: 600 } })).status, 400);
  assert.equal((await call('PATCH', `/api/automations/rules/${rule.id}`, { options: 'x' })).status, 400);
});

test('PATCH: a review rule names its workflow; null clears it; an unknown workflow is refused; a propose rule cannot name one', async () => {
  const c = await call('POST', '/api/automations/rules', { projectDir: repo, event: 'pr.opened', action: 'review' });
  assert.equal(c.status, 201);
  const { rule } = await c.json();
  const url = `/api/automations/rules/${rule.id}`;
  const on = await call('PATCH', url, { workflowId: 'wf_lean_build' });
  assert.equal(on.status, 200);
  assert.equal((await on.json()).rule.workflowId, 'wf_lean_build');
  const asDefault = await call('PATCH', url, { workflowId: 'wf_default' });
  assert.equal(asDefault.status, 200);
  const asDefaultRule = (await asDefault.json()).rule;
  assert.equal(asDefaultRule.workflowId, null);
  assert.equal(asDefaultRule.guardrailsId, 'confined');
  const cleared = await call('PATCH', url, { workflowId: null });
  assert.equal(cleared.status, 200);
  assert.equal((await cleared.json()).rule.workflowId, null);
  assert.equal((await call('PATCH', url, { workflowId: 'wf_missing' })).status, 400);
  const p = await call('POST', '/api/automations/rules', { projectDir: repo, event: 'issue.opened', action: 'propose' });
  const bad = await call('PATCH', `/api/automations/rules/${(await p.json()).rule.id}`, { workflowId: 'wf_default' });
  assert.equal(bad.status, 400);
  assert.equal((await bad.json()).error, 'only a "run", "triage" or "review" rule names its workflow');
});

test('POST/PATCH: a review rule that names a workflow is saved Confined unless a set is given; a bare one stays Strict', async () => {
  const post = async (extra) => { const r = await call('POST', '/api/automations/rules', { projectDir: repo, event: 'pr.opened', action: 'review', ...extra }); assert.equal(r.status, 201); return (await r.json()).rule; };
  const patch = async (rule, body) => { const r = await call('PATCH', `/api/automations/rules/${rule.id}`, body); assert.equal(r.status, 200); return (await r.json()).rule; };
  assert.equal((await post({ workflowId: 'wf_lean_build' })).guardrailsId, 'confined');
  assert.equal((await post({ workflowId: 'wf_lean_build', guardrailsId: 'normal' })).guardrailsId, 'normal');
  const defaultNamed = await post({ workflowId: 'wf_default' });
  assert.equal(defaultNamed.workflowId, null);
  assert.equal(defaultNamed.guardrailsId, 'secure');
  const bare = await post({});
  assert.equal(bare.guardrailsId, 'secure');
  assert.equal((await patch(bare, { workflowId: 'wf_lean_build' })).guardrailsId, 'confined');
  assert.equal((await patch(await post({}), { workflowId: 'wf_default' })).guardrailsId, 'secure');
  const normal = await post({ guardrailsId: 'normal' });
  assert.equal((await patch(normal, { workflowId: 'wf_lean_build' })).guardrailsId, 'normal');
  const again = await post({});
  assert.equal((await patch(again, { workflowId: 'wf_lean_build', guardrailsId: 'secure' })).guardrailsId, 'secure');
  const conf = await post({ workflowId: 'wf_lean_build' });
  assert.equal((await patch(conf, { workflowId: null })).guardrailsId, 'confined');
  const reply = { comments: true, replyWorkflowId: 'wf_lean_build' };
  assert.equal((await post({ options: reply })).guardrailsId, 'confined');
  assert.equal((await post({ options: reply, guardrailsId: 'normal' })).guardrailsId, 'normal');
  assert.equal((await patch(await post({}), { options: reply })).guardrailsId, 'confined');
  assert.equal((await patch(await post({ guardrailsId: 'normal' }), { options: reply })).guardrailsId, 'normal');
  assert.equal((await patch(await post({}), { options: reply, guardrailsId: 'secure' })).guardrailsId, 'secure');
  const issueRule = await call('POST', '/api/automations/rules', { projectDir: repo, event: 'issue.opened', action: 'run', workflowId: 'wf_default' });
  assert.equal((await issueRule.json()).rule.guardrailsId, 'secure');
});

test('POST/PATCH: a PR review rule takes comments and replyWorkflowId; an unknown reply workflow is refused; comments on a PR run rule are refused', async () => {
  const body = { projectDir: repo, event: 'pr.opened', action: 'review', options: { comments: true } };
  const unknown = await call('POST', '/api/automations/rules', { ...body, options: { comments: true, replyWorkflowId: 'wf_missing' } });
  assert.equal(unknown.status, 400);
  const asDefault = await call('POST', '/api/automations/rules', { ...body, options: { comments: true, replyWorkflowId: 'wf_default' } });
  assert.equal(asDefault.status, 400);
  assert.equal((await asDefault.json()).error, REPLY_DEFAULT_ERROR);
  const c = await call('POST', '/api/automations/rules', { ...body, options: { comments: true, replyWorkflowId: 'wf_lean_build' } });
  assert.equal(c.status, 201);
  const { rule } = await c.json();
  assert.equal(rule.options.replyWorkflowId, 'wf_lean_build');
  const url = `/api/automations/rules/${rule.id}`;
  const refused = await call('PATCH', url, { options: { replyWorkflowId: 'wf_default' } });
  assert.equal(refused.status, 400);
  assert.equal((await refused.json()).error, REPLY_DEFAULT_ERROR);
  assert.equal(getRule(rule.id).options.replyWorkflowId, 'wf_lean_build');
  assert.equal((await call('PATCH', url, { options: { replyWorkflowId: 'wf_missing' } })).status, 400);
  assert.equal((await call('PATCH', url, { options: { debounceMinutes: 4 } })).status, 200);
  const run = await call('POST', '/api/automations/rules', { projectDir: repo, event: 'pr.opened', action: 'run', workflowId: 'wf_default', options: { comments: true } });
  assert.equal(run.status, 400);
});

test('PATCH: a rule stored with replyWorkflowId wf_default still takes an unrelated options change', async () => {
  const stored = createRule({ event: 'pr.opened', action: 'review', workflowId: null, options: { comments: true, replyWorkflowId: 'wf_default' }, scope: 'project', projectKey: 'k', projectDir: repo, repo: 'o/r' });
  assert.equal((await call('PATCH', `/api/automations/rules/${stored.id}`, { options: { debounceMinutes: 4 } })).status, 200);
});

test('a paused review whose run was archived ends; one that only paused keeps its event and takes the run\'s reason', async () => {
  {
    const rule = createRule({ event: 'pr.opened', action: 'review', workflowId: 'wf_default', scope: 'project', projectKey: 'k', projectDir: repo, repo: 'o/r' });
    const seeded = async (number, status) => {
      const { id } = await seedPipeline(repo, { title: `review ${number}`, status: 'paused' });
      db.getDb().prepare('UPDATE pipelines SET resume_point = ? WHERE id = ?').run(JSON.stringify({ pauseReason: 'script_failed', pauseDetail: 'gate' }), id);
      const { event } = claimEvent(rule, { repo: 'o/r', subject: `pr:o/r#${number}@abc`, kind: 'pr', number, url: `https://github.com/o/r/pull/${number}`, title: 't', author: 'a' }, { status: 'queued', via: 'poll' });
      updateEvent(event.id, { status, pipelineId: id });
      return { id, event: () => db.getDb().prepare('SELECT status, reason FROM automation_events WHERE id = ?').get(event.id) };
    };
    const gone = await seeded(71, 'paused');
    db.getDb().prepare('UPDATE pipelines SET archived_at = ? WHERE id = ?').run(new Date().toISOString(), gone.id);
    const waits = await seeded(72, 'running');
    await server._testing.ctx.automations.tick();
    assert.equal(gone.event().status, 'failed');
    assert.deepEqual({ ...waits.event() }, { status: 'paused', reason: 'script_failed: gate' });
  }
});
