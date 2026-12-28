import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { appServer } from './helpers/app-server.mjs';
import { rmSync } from 'node:fs';
import { useTempHome } from './helpers/temp-home.mjs';
import { useGitSandbox, makeOrigin, cloneAs } from './helpers/metrics-git.mjs';
import { seedPipeline } from './helpers/db-seed.mjs';
import { graphResumePoint } from './helpers/graph-templates.mjs';
import { addProject } from '../src/core/projects.mjs';
import { enableTeamPolicy } from '../src/core/policy/sync.mjs';
import { projectKey } from '../src/core/store.mjs';
import { writeTeamPolicyPrefs } from '../src/core/config.mjs';
import { recordCostDelta } from '../src/core/cost-budget.mjs';
import { checkTeamTotalGate } from '../src/core/policy/gate.mjs';
import { readPolicyState } from '../src/core/policy/state.mjs';
import { tmpDir } from './helpers/tmp.mjs';

const skip = process.platform === 'win32';
useTempHome(after);
const root = tmpDir('worca-policy-api-');
let srv, base, mod;
const JSONH = { 'Content-Type': 'application/json' };
const post = (p, body) => fetch(`${base}${p}`, { method: 'POST', headers: JSONH, body: JSON.stringify(body ?? {}) });

useGitSandbox(before, after);
before(async () => {
  mod = await import('../ui/server.mjs');
  srv = appServer(mod.app);
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${srv.address().port}`;
});
after(async () => { if (srv) await new Promise((r) => srv.close(r)); mod?._testing.ctx.runs.clear(); rmSync(root, { recursive: true, force: true }); });

test('run and resume gates: 403 with needsPolicyAck / needsPolicyOverride, 400 reason_required, then through', { skip }, async () => {
  const gw = cloneAs(root, 'm', makeOrigin(root, 'gateway'), 'gateway');
  await addProject({ name: 'gateway', path: gw });
  await enableTeamPolicy(gw, { mode: 'here' });
  const policy = (fields) => writeTeamPolicyPrefs(projectKey(gw), { doc: { schema: 1, fields, workspaceRuns: {}, catalogs: { guardrailSets: [], models: [] } }, acks: {} });
  policy({ 'cost.totalLimitUsd': { kind: 'soft', value: 1, requireReason: true }, 'cost.pipelineLimitUsd': { kind: 'soft', value: 1 } });
  const { id: spent } = await seedPipeline(gw, { title: 'spent', status: 'done' });
  recordCostDelta({ pipelineId: spent, amountUsd: 1.5, tsMs: Date.now() });
  let r = await post('/api/run', { projectDir: gw, prompt: 'x', mock: true });
  assert.equal(r.status, 403);
  let j = await r.json();
  assert.equal(j.code, 'team_total'); assert.equal(j.needsPolicyAck, true); assert.equal(j.policy.home, 'gateway'); assert.equal(j.policy.requireReason, true);
  r = await post('/api/run', { projectDir: gw, prompt: 'x', mock: true, pastTeamCap: true });
  assert.equal(r.status, 400); assert.equal((await r.json()).code, 'reason_required');
  const liveWt = tmpDir('worca-policy-api-wt-');
  const { id: paused } = await seedPipeline(gw, { title: 'paused', status: 'paused', totalCostUsd: 3,
    branch: { source: 'main', feature: 'f', worktreeDir: liveWt, reusedExisting: false }, resumePoint: graphResumePoint({ pipelineDir: gw }) });
  r = await post('/api/resume', { pipelineId: paused });
  assert.equal(r.status, 403); j = await r.json(); assert.equal(j.code, 'team_total');
  r = await post('/api/resume', { pipelineId: paused, pastTeamCap: true, policyReason: 'agreed with Mara', mock: true });
  assert.notEqual(r.status, 403, await r.clone().text());
  const st = readPolicyState(paused);
  assert.deepEqual(st.overrides, ['pipeline']); assert.equal(st.reason, 'agreed with Mara');
  for (const e of [...mod._testing.ctx.runs.values()]) { try { await e.orch?.stop?.(); } catch {} }

  policy({ 'cost.pipelineLimitUsd': { kind: 'soft', value: 1, requireReason: true } });
  const { id: held } = await seedPipeline(gw, { title: 'held', status: 'paused', totalCostUsd: 3,
    branch: { source: 'main', feature: 'f2', worktreeDir: liveWt, reusedExisting: false }, resumePoint: graphResumePoint({ pipelineDir: gw }) });
  for (const [body, status, code] of [[{}, 403, 'team_pipeline'], [{ pastTeamCap: true, policyReason: '  ' }, 400, 'reason_required']]) {
    r = await post('/api/resume', { pipelineId: held, mock: true, ...body });
    assert.deepEqual([r.status, (await r.json()).code], [status, code]);
    assert.deepEqual(readPolicyState(held), {});
  }

  const wednesday = new Date(2031, 4, 14, 12);
  recordCostDelta({ pipelineId: spent, amountUsd: 5, tsMs: new Date(2031, 4, 7, 12).getTime() });
  for (const [period, blocked] of [['weekly', false], ['monthly', true]]) {
    policy({ 'cost.totalLimitUsd': { kind: 'soft', value: 4 }, 'cost.resetPeriod': { kind: 'default', value: period } });
    assert.equal((await checkTeamTotalGate({ projectDir: gw }, { now: wednesday })).blocked, blocked, `the team counts ${period}`);
  }
  rmSync(liveWt, { recursive: true, force: true });
});
