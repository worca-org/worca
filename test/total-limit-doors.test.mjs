import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { appServer } from './helpers/app-server.mjs';
import { seedPipeline } from './helpers/db-seed.mjs';
import { writeKeyGraph } from './helpers/export-fixtures.mjs';
import { templateRepo } from './helpers/git-dir.mjs';
import { checkRows } from './helpers/rows.mjs';
import { useTempHome } from './helpers/temp-home.mjs';
import { waitFor } from './helpers/wait.mjs';
import { createRule, issueEvent } from '../src/core/automations.mjs';
import { recordAskCostDelta } from '../src/core/cost-budget.mjs';
import { getDb } from '../src/core/db.mjs';
import { createBuild, createDesign, updateBuild } from '../src/core/design/store.mjs';
import { addProject } from '../src/core/projects.mjs';
import { listTurns } from '../src/core/requirements/store.mjs';
import { setTotalCostLimitUsd } from '../src/core/settings.mjs';
import { putLiked } from '../src/core/workflow-tests/criteria-store.mjs';
import { createExample, createTestRun } from '../src/core/workflow-tests/store.mjs';

const ENV = ['WORCA_MOCK', 'WORCA_FLAGS', 'WORCA_NO_REAL_CLAUDE_LOG'];
const prev = Object.fromEntries(ENV.map((k) => [k, process.env[k]]));
let srv; let base; let ctx;
after(() => {
  srv?.close(); srv?.closeAllConnections();
  for (const k of ENV) { if (prev[k] === undefined) delete process.env[k]; else process.env[k] = prev[k]; }
});
const paidCalls = join(useTempHome(after, 'worca-limit-doors-'), 'paid-calls.log');

before(async () => {
  delete process.env.WORCA_MOCK;
  Object.assign(process.env, { WORCA_FLAGS: 'design,requirements,workflowTests', WORCA_NO_REAL_CLAUDE_LOG: paidCalls });
  const mod = await import('../ui/server.mjs');
  ({ ctx } = mod._testing);
  srv = appServer(mod.app);
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${srv.address().port}`;
});

async function send(method, path, body = {}) {
  const r = await fetch(`${base}${path}`, { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return { status: r.status, json: await r.json().catch(() => null) };
}
const post = (path, body) => send('POST', path, body);

test('at the total limit no paid door starts anything', async () => {
  await setTotalCostLimitUsd(1);
  recordAskCostDelta({ threadId: 'askt_00000000', amountUsd: 1.5 });
  const dir = templateRepo('limit-doors', { branch: 'main', user: true, files: { 'README.md': '# hi\n' } });
  const { key, path: projectDir } = (await addProject({ name: 'shop', path: dir })).find((p) => p.name === 'shop');
  const paused = await seedPipeline(projectDir, { status: 'paused', resumePoint: { version: 2, kind: 'boundary' } });
  const thread = (await post('/api/ask/threads')).json.thread.id;
  const design = createDesign({ kind: 'web', title: 'New', engine: 'claude' });
  const halted = createDesign({ kind: 'web', title: 'Halted', engine: 'claude' });
  const build = createBuild({ designId: halted.id, kind: 'first', brief: 'A page' });
  updateBuild(build.id, { status: 'paused' });
  const workflowId = (await writeKeyGraph({ name: 'Brief writer', keys: ['planner'] })).id;
  const tests = `/api/workflows/${workflowId}/tests`;
  const example = createExample(workflowId, { name: 'Export', request: 'Write it.', criteria: [{ text: 'Names a metric' }], judge: { model: 'claude-haiku-4-5' } });
  putLiked(example.id, { kind: 'text', name: 'good.md', data: Buffer.from('The metric is export time.') });
  const testRun = createTestRun({ workflowId, b: 'live', bFp: 'x', exampleIds: [example.id], tries: 1 });

  const interview = async (lookAtCode) => {
    await send('PUT', `/api/requirements/context/project/${key}`, { body: '', lookAtCode });
    const { seq } = (await post('/api/requirements', { scopeType: 'project', scopeKey: key, title: 'Cancel', description: 'Before it ships' })).json.feature;
    const stopped = await waitFor(() => listTurns(seq).find((t) => t.kind === 'error'));
    return { status: stopped.payload.code, seq };
  };
  const { seq } = await interview(false);
  createRule({ projectKey: key, projectDir, repo: 'o/r', event: 'issue.opened', action: 'propose', now: Date.now() - 60_000 });
  const issue = issueEvent('o/r', { number: 1, html_url: 'https://github.com/o/r/issues/1', title: 'Export', body: 'It is slow', state: 'open',
    user: { login: 'alice', type: 'User' }, author_association: 'MEMBER', labels: [], created_at: new Date().toISOString() });

  const doors = {
    'a run': [403, () => post('/api/run', { projectDir, prompt: 'x' })],
    'a resume': [403, () => post('/api/resume', { pipelineId: paused.id, ignoreCostCap: true })],
    'a chat turn': [403, () => post(`/api/ask/threads/${thread}/messages`, { text: 'hi', model: 'claude-sonnet-5', effort: 'high' })],
    'a pinpoint answer': [403, () => post('/api/pinpoint', { action: 'explain', quote: 'x' })],
    'a design build': [403, () => ctx.designBuilds.start({ designId: design.id, brief: 'A page' }).catch((e) => e)],
    'a design build that goes on': [403, () => post(`/api/design/${halted.id}/builds/${build.id}/continue`)],
    'a requirements round': ['BUDGET', () => interview(false)],
    'a requirements look at the code': ['BUDGET', () => interview(true)],
    'a requirements helper message': [409, () => post(`/api/requirements/${seq}/helper/messages`, { text: 'hi' })],
    'a requirements note check': ['skipped', async () => ({ status: (await post(`/api/requirements/${seq}/note-check`, { note: 'Ship it fast' })).json.skipped && 'skipped' })],
    'a product brief': [409, () => post(`/api/requirements/brief/project/${key}`)],
    'suggested criteria': [422, () => post('/api/workflow-tests/suggest-criteria', { workflowId, note: 'It names one clear metric.' })],
    'a check of the checker': [422, () => post(`${tests}/examples/${example.id}/checker`, { criterionId: example.criteria[0].id })],
    'an issue that an automation reads': ['failed', async () => (await ctx.automations.handleEvent(issue))[0]],
    'a check of a test run': [422, () => post(`${tests}/runs/${testRun.id}/criteria/check`)],
  };
  const started = () => ['pipelines', 'ask_messages', 'wf_test_judgements', 'req_helper_messages', 'req_briefs']
    .map((t) => [t, getDb().prepare(`SELECT COUNT(*) AS n FROM ${t}`).get().n]);
  const before = started();
  await checkRows(Object.entries(doors).map(([name, [refusal, open]]) => ({ name, run: async () => assert.equal((await open()).status, refusal) })));
  assert.deepEqual(started(), before);
  const later = await post('/api/run', { projectDir, prompt: 'x', scheduledFor: new Date(Date.now() + 3600_000).toISOString() });
  assert.deepEqual([later.status, 'budgetWarning' in later.json], [202, true]);
  assert.equal(existsSync(paidCalls), false, 'no model call was made');
});
