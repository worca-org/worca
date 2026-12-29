import { test, before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { rm, readFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { useTempHome } from './helpers/temp-home.mjs';
import { gitDir } from './helpers/git-dir.mjs';
import { createOrchestrator } from '../src/core/orchestrator.mjs';
import { readPipelineForResume } from '../src/core/artifacts.mjs';
import { getDb } from '../src/core/db.mjs';
import { _testing } from '../src/core/graph/executor.mjs';
import { runClaude } from '../src/core/claude-runner.mjs';
import { writeGraphWorkflow } from '../src/core/workflows.mjs';
import { roleLabelOf } from '../src/shared/review/perspectives.mjs';
import { tmpDir } from './helpers/tmp.mjs';

useTempHome(after);

let sandboxHome;
const prevEnv = {};
const ENV = ['HOME', 'USERPROFILE', 'WORCA_TEST_ALLOW_HOME_FALLBACK', 'WORCA_MOCK_ROLE_REVIEW'];
before(async () => {
  sandboxHome = tmpDir('worca-roles-home-');
  for (const k of ENV) prevEnv[k] = process.env[k];
  process.env.HOME = sandboxHome;
  process.env.USERPROFILE = sandboxHome;
  process.env.WORCA_TEST_ALLOW_HOME_FALLBACK = '1';
  delete process.env.WORCA_MOCK_ROLE_REVIEW;
});
afterEach(() => { delete process.env.WORCA_MOCK_ROLE_REVIEW; _testing.runClaude = null; });
after(async () => {
  for (const k of ENV) {
    if (prevEnv[k] === undefined) delete process.env[k]; else process.env[k] = prevEnv[k];
  }
  await rm(sandboxHome, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
});

const COPY = JSON.parse(readFileSync(new URL('./fixtures/old-shaper/saved-copy.json', import.meta.url), 'utf8'));
let copies = 0;
async function savedCopy(keys = ['product', 'qa', 'ux'], from = COPY) {
  const nodes = from.nodes.map((n) => (n.id !== 'n_roles' || !keys ? n : {
    ...n, config: { ...n.config, roleReview: { ...n.config.roleReview, source: 'declared', roles: keys.map((key) => ({ key, label: roleLabelOf(key) })) } },
  }));
  const { id } = await writeGraphWorkflow({ ...from, id: `wf_mine_rr${(copies += 1)}`, nodes });
  return id;
}
const waitFor = async (pred, ms = 60000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (pred()) return; await new Promise((r) => setTimeout(r, 10)); }
  throw new Error('waitFor timed out');
};
const severities = (table) => { process.env.WORCA_MOCK_ROLE_REVIEW = JSON.stringify(table); };

function start(opts = {}, onClarify = null) {
  const dir = opts.projectDir || gitDir('roles');
  const orch = createOrchestrator({ projectDir: dir, prompt: 'demo', claude: { mock: true }, ...opts });
  const plans = []; const execs = []; const asks = [];
  orch.on('exec', (e) => execs.push(e));
  orch.on('question', (q) => {
    asks.push(q);
    if (q.kind === 'plan') { plans.push(q); setImmediate(() => orch.answer(q.id, { decision: 'stop' })); return; }
    if (q.kind === 'gate') { setImmediate(() => orch.answer(q.id, { decision: 'continue' })); return; }
    if (q.kind === 'clarify' || q.kind === 'questions') {
      setImmediate(() => (onClarify ? onClarify(q, orch) : orch.answer(q.id, { answers: [] })));
    }
  });
  const done = opts.resume ? orch.resume() : orch.run();
  return { orch, plans, execs, asks, done, dir };
}
const shells = (execs, nodeId, status = 'start') => execs.filter((e) => e.nodeId === nodeId && e.kind !== 'task' && e.status === status);
const slices = (execs, status = 'start') => execs.filter((e) => e.nodeId === 'n_roles' && e.kind === 'task' && e.status === status);
const planRounds = (orch) => orch.state.roleReviews.rounds.filter((r) => r.node === 'n_roles');

test('1-3 one round: 3 parallel reviewers, each with only its own brief; Refine runs once on all their findings', async () => {
  const prompts = [];
  _testing.runClaude = (o) => { prompts.push(o.prompt); return runClaude(o); };
  const h = start({ workflowId: await savedCopy() });
  const res = await h.done;
  assert.equal(res.status, 'done', res.error);

  const idx = (e) => h.execs.indexOf(e);
  const starts = slices(h.execs, 'start');
  const dones = slices(h.execs, 'done');
  assert.equal(starts.length, 3);
  assert.ok(Math.max(...starts.map(idx)) < Math.min(...dones.map(idx)), 'all 3 start before any finishes');
  assert.ok(idx(shells(h.execs, 'n_refine')[0]) > Math.max(...dones.map(idx)), 'Refine waits for every reviewer');

  const roles = prompts.filter((p) => /^MOCK_ROLE: plan-review$/m.test(p)).map((p) => /^MOCK_PERSPECTIVE: (\S+)$/m.exec(p)[1]);
  assert.deepEqual(roles.sort(), ['product', 'qa', 'ux'], 'each reviewer reviews for one role');

  assert.equal(shells(h.execs, 'n_refine').length, 1);
  assert.equal(shells(h.execs, 'n_roles').length, 1, 'no blocker: one round');
  const snapExecs = h.orch._graphSnapshot.execs;
  const ref = snapExecs.find((e) => e.nodeId === 'n_refine' && e.ordinal === 1);
  
  const findings = await readFile(ref.bindings.findings.path, 'utf8');
  for (const s of ['Product', 'UX', 'QA']) assert.match(findings, new RegExp(`^## ${s}$`, 'm'));

  assert.deepEqual(planRounds(h.orch).map((r) => [r.pass, r.round]), [[1, 1]]);
  const kinds = getDb().prepare('SELECT kind FROM reviews WHERE pipeline_id = ?').all(h.orch.getState().id).map((r) => r.kind);
  for (const k of ['role-product', 'role-ux', 'role-qa']) assert.ok(kinds.includes(k), `${k} in ${kinds}`);
});

test('8 pause while round 2\'s slice runs: the resume keeps round 1 and re-runs only the ux slice', async () => {
  severities({ ux: { 1: 'critical' } });
  const dir = gitDir('roles-resume');
  const workflowId = await savedCopy();
  const h = start({ projectDir: dir, workflowId });
  await waitFor(() => slices(h.execs).some((e) => e.executionId.startsWith('x:n_roles:2:')));
  h.orch.pause();
  assert.equal((await h.done).status, 'paused');
  const saved = readPipelineForResume(h.orch.getState().id);
  assert.deepEqual(saved.resumePoint.roleReviews.rounds.map((r) => r.round), [1]);

  const h2 = start({ projectDir: dir, workflowId, resume: saved });
  const res = await h2.done;
  assert.equal(res.status, 'done', res.error);
  assert.deepEqual(slices(h2.execs).map((e) => e.title), ['UX']);
  assert.deepEqual(planRounds(h2.orch).map((r) => [r.pass, r.round]), [[1, 1], [1, 2]]);
});
