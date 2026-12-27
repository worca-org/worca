import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { appServer } from './helpers/app-server.mjs';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { useTempHome } from './helpers/temp-home.mjs';
import { createV2Agent } from './helpers/export-fixtures.mjs';
import { gitDir } from './helpers/git-dir.mjs';
import { stopAndSettle } from './helpers/stop-and-settle.mjs';
import { useSandboxHome } from './helpers/source-branch-current.mjs';

useTempHome(after);
useSandboxHome(after);

let homeDir, prevHome, srv, base, mod, runs, schedulerTick, getDb, dir, gitKey;
const JSONH = { 'Content-Type': 'application/json' };
const call = (method, p, b) => fetch(`${base}${p}`, { method, headers: JSONH, ...(b === undefined ? {} : { body: JSON.stringify(b) }) });
const post = (p, b) => call('POST', p, b ?? {});
const settled = new Set(['done', 'stopped', 'error', 'paused', 'interrupted']);
const answered = new Set();
async function untilSettled(runId, ms = 90000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    const e = runs.get(runId);
    if (e && settled.has(String(e.status || ''))) return e;
    const pq = e && e.pendingQuestion;
    if (pq && !answered.has(`${runId}:${pq.id}`)) {
      answered.add(`${runId}:${pq.id}`);
      const payload = (pq.kind === 'clarify' || pq.kind === 'questions')
        ? { answers: (pq.questions || []).map((q) => ({ id: q.id, choice: (q.options || []).find((o) => o && o.trim()) || 'auto' })) }
        : { decision: 'continue' };
      await (await post('/api/answer', { runId, id: pq.id, payload })).arrayBuffer();
    }
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error(`run ${runId} never settled`);
}
async function until(fn, ms = 60_000) {
  const t0 = Date.now();
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() - t0 > ms) throw new Error('condition never became true');
    await new Promise((r) => setTimeout(r, 25));
  }
}
async function rmWithRetry(d) {
  for (let i = 0; i < 12; i++) {
    try { await rm(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); return; }
    catch { await new Promise((r) => setTimeout(r, 25)); }
  }
}
const memberTickets = (id) => getDb().prepare('SELECT ticket_id FROM run_sequence_members WHERE sequence_id = ? ORDER BY position').all(id).map((r) => r.ticket_id);
const branchOf = (pipelineId) => JSON.parse(getDb().prepare('SELECT branch FROM pipelines WHERE id = ?').get(pipelineId).branch);

before(async () => {
  homeDir = await mkdtemp(join(tmpdir(), 'worca-cc-seq-api-'));
  prevHome = process.env.WORCA_HOME;
  process.env.WORCA_HOME = homeDir;
  process.env.WORCA_MOCK = '1';
  mod = await import('../ui/server.mjs');
  ({ _testing: { ctx: { runs, schedulerTick } } } = mod);
  ({ getDb } = await import('../src/core/db.mjs'));
  const { addProject } = await import('../src/core/projects.mjs');
  srv = appServer(mod.app);
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${srv.address().port}`;
  dir = gitDir('seq-api');
  gitKey = (await addProject({ name: 'Team app', path: dir })).find((p) => p.name === 'Team app').key;
});
after(async () => {
  if (srv) await new Promise((r) => srv.close(r));
  delete process.env.WORCA_MOCK;
  if (prevHome === undefined) delete process.env.WORCA_HOME; else process.env.WORCA_HOME = prevHome;
  await rmWithRetry(homeDir);
  await rmWithRetry(dir);
});

async function saveWorkflow(name, agents, wires, { takesPlan = false } = {}) {
  const { writeGraphWorkflow } = await import('../src/core/workflows.mjs');
  const nodes = [['n_task', 'task'], ...agents.map(([id, key]) => [id, 'agent', key]), ['n_end', 'end']];
  return (await writeGraphWorkflow({ name, domain: 'coding', nodes: nodes.map(([id, kind, key], i) => ({ id, kind, ...(key ? { key } : {}), x: i * 200, y: 0, config: kind === 'task' && takesPlan ? { planStoreSeed: true } : {} })),
    wires: wires.map((w, i) => {
      const [from, to] = w.map((end) => { const [node, port] = end.split('.'); return { node, port }; });
      return { id: `w_${i}`, from, to };
    }) })).id;
}
const planAndBuild = (name) => saveWorkflow(name, [['n_pl', 'planner'], ['n_im', 'implementer']],
  [['n_task.task', 'n_pl.task'], ['n_pl.plan', 'n_im.plan'], ['n_im.done', 'n_end.result']]);

test('two mock members run one after another, each on the branch of the one before, and GET shows both done', async () => {
  const workflowId = await planAndBuild('Plan and build');
  const created = await post('/api/run-sequences', { title: 'Team accounts', projectKey: gitKey, workflowId, mock: true,
    members: ['Roles', 'Invites'].map((title) => ({ title, prompt: `Add ${title.toLowerCase()}` })) });
  assert.equal(created.status, 201);
  const made = (await created.json()).id;
  const tickets = memberTickets(made);
  const rows = () => getDb().prepare('SELECT * FROM scheduled_runs ORDER BY id').all();
  const planned = rows();
  for (const id of tickets) {
    for (const [method, verb, body] of [['PATCH', '', { scheduledFor: new Date(Date.now() + 3600_000).toISOString() }], ['DELETE', ''], ['POST', '/run-now']]) {
      assert.equal((await call(method, `/api/schedules/${id}${verb}`, body)).status, 409, `${method}${verb}: a run of a sequence is changed from its sequence`);
    }
  }
  assert.deepEqual(rows(), planned);
  let previousFeature = null;
  for (const [i, t] of tickets.entries()) {
    await until(async () => { await schedulerTick(); return runs.get(t); }, 60000);
    const e = await untilSettled(t);
    assert.equal(e.status, 'done', `member ${i + 1}`);
    const b = branchOf(e.pipelineId);
    assert.ok(b.feature, `member ${i + 1} left a feature branch`);
    if (previousFeature) assert.equal(b.source, previousFeature, `member ${i + 1} builds on member ${i}`);
    previousFeature = b.feature;
  }
  const view = await until(async () => {
    const v = await (await fetch(`${base}/api/run-sequences/${made}`)).json();
    return v.done === 2 ? v : null;
  });
  assert.equal(view.state, 'done');
  assert.equal(view.total, 2);
  assert.deepEqual(view.members.map((m) => [m.position, m.title, m.state]), [[1, 'Roles', 'done'], [2, 'Invites', 'done']]);
  assert.ok(view.members.every((m) => /^[0-9a-f]{8}$/.test(m.run)), 'each member names its run');
  assert.equal(getDb().prepare('SELECT COUNT(*) AS n FROM run_sequence_members WHERE sequence_id = ? AND pipeline_id IS NULL').get(made).n, 0);
  getDb().prepare('UPDATE run_sequence_members SET pipeline_id = NULL WHERE sequence_id = ? AND position = 2').run(made);
  await schedulerTick();
  assert.equal(getDb().prepare('SELECT pipeline_id FROM run_sequence_members WHERE sequence_id = ? AND position = 2').get(made).pipeline_id, view.members[1].run);
});

test('a sequence whose last run reads done but still commits its work does not end, so its pull request waits for that work', async () => {
  const seqs = await import('../src/core/run-sequences.mjs');
  const { markTicketFired } = await import('../src/core/scheduler.mjs');
  const { seedPipelineRow } = await import('./helpers/db-seed.mjs');
  const { _testing: { ctx: { runSequences } } } = mod;
  const line = seqs.createRunSequence({ id: seqs.newSequenceId(), title: 'Last commit', projectKey: gitKey, projectDir: dir, sourceBranch: 'main', pr: { open: 'none', mode: 'one' },
    members: ['One', 'Two'].map((title) => ({ title, request: { projectDir: dir, title, prompt: title, mock: true }, dependsOn: [] })) });
  for (const [i, m] of line.members.entries()) {
    const pipelineId = `7c00000${i}`;
    seedPipelineRow({ id: pipelineId, projectKey: gitKey, title: m.title, status: 'done', startedAt: new Date().toISOString() });
    markTicketFired(m.ticketId, { pipelineId });
    seqs.noteMemberPipeline(m.ticketId, pipelineId);
  }
  const ticketId = line.members[1].ticketId;
  const last = { id: ticketId, kind: 'run', orch: {}, pipelineId: '7c000001', status: 'done', settled: false, events: [], pendingQuestion: null };
  const ended = [];
  const off = seqs.onSequenceEvent((e) => { if (e.id === line.id) ended.push(e.type); });
  runs.set(ticketId, last);
  try {
    await runSequences.noteSequenceStatesNow();
    assert.deepEqual(ended, []);
    last.settled = true;
    await runSequences.noteSequenceStatesNow();
    assert.deepEqual(ended, ['ended']);
  } finally { runs.delete(ticketId); off?.(); }
});

test('a run sequence that a chat proposed starts every run with the guardrails, harness, sandbox, models and tags of its card', async () => {
  const { appendMessage, createThread, findCard, newAskId } = await import('../src/core/ask/store.mjs');
  const { createRunSequenceValidator } = await import('../src/core/ask/sequence-proposal.mjs');
  const { validateRunSequence } = createRunSequenceValidator();
  const workflowId = await saveWorkflow('Build it', [['n_im', 'implementer']], [['n_task.task', 'n_im.plan'], ['n_im.done', 'n_end.result']], { takesPlan: true });
  const planningId = await planAndBuild('Plan it');
  await createV2Agent({ key: 'plansplit', outputs: [{ id: 'index', type: 'json', filename: 'plans.json' }] });
  const splittingId = await saveWorkflow('Split it', [['n_sp', 'plansplit']], [['n_task.task', 'n_sp.task'], ['n_sp.index', 'n_end.result']]);
  execFileSync('git', ['branch', 'release'], { cwd: dir });
  const RULES = { guardrailsId: 'secure', engine: 'claude', execEnv: 'local', tags: ['kind:spike'] };
  const nodes = { n_im: { model: 'claude-sonnet-5-5', effort: 'high' } };
  const thread = createThread({});
  const start = async (input, stepModels = {}) => {
    const proposed = await validateRunSequence({ title: 'Team roles', projectKey: gitKey, workflowId, sourceBranch: 'release', pr: { open: 'draft' }, ...RULES, ...input });
    assert.ok(proposed.ok, JSON.stringify(proposed.errors));
    const cardId = newAskId('card');
    appendMessage(thread.id, { role: 'assistant', text: '', status: 'done', blocks: [{ kind: 'card', id: cardId, state: 'proposed', card: { ...proposed.card, ...stepModels } }] });
    const res = await post('/api/run-sequences', { askThreadId: thread.id, askCardId: cardId });
    const body = await res.json();
    assert.equal(res.status, 201, JSON.stringify(body));
    assert.equal(findCard(thread.id, cardId).block.state, 'started');
    return body.id;
  };
  const requestsOf = (id) => getDb().prepare('SELECT request FROM run_sequence_members WHERE sequence_id = ? ORDER BY position').all(id).map((r) => JSON.parse(r.request));
  const rulesOf = (request) => Object.fromEntries(Object.keys(RULES).map((k) => [k, request[k]]));

  const id = await start({ pr: { open: 'draft', mode: 'stacked' },
    plans: [{ title: 'Roles', brief: 'Add roles' }, { title: 'Invites', brief: 'Add invites', dependsOn: [1], workflowId: planningId }, { title: 'Billing', plan: { text: '# Billing\n\nAdd billing.' }, dependsOn: [1] }] }, { nodes });
  const requests = requestsOf(id);
  for (const request of requests) assert.deepEqual(rulesOf(request), RULES, request.title);
  assert.deepEqual(requests.map((r) => [r.title, r.internal?.planPath ? readFileSync(r.internal.planPath, 'utf8').trim() : r.prompt, r.workflowId, r.overlay?.nodes ?? null]),
    [['Roles', 'Add roles', workflowId, nodes], ['Invites', 'Add invites', planningId, null], ['Billing', '# Billing\n\nAdd billing.', workflowId, nodes]]);
  assert.deepEqual({ ...getDb().prepare('SELECT source_branch, pr_open, pr_mode FROM run_sequences WHERE id = ?').get(id) }, { source_branch: 'release', pr_open: 'draft', pr_mode: 'stacked' });
  assert.deepEqual(getDb().prepare('SELECT depends_on FROM run_sequence_members WHERE sequence_id = ? ORDER BY position').all(id).map((r) => JSON.parse(r.depends_on)), [[], [1], [1]]);

  const [first] = memberTickets(id);
  await until(async () => { await schedulerTick(); return runs.get(first); }, 60000);
  const run = await untilSettled(first);
  assert.equal(run.status, 'done');
  assert.equal(getDb().prepare('SELECT guardrails_id FROM pipelines WHERE id = ?').get(run.pipelineId).guardrails_id, 'secure', 'the run that started works under the guardrails of the card');
  assert.equal((await post(`/api/run-sequences/${id}/cancel`)).status, 200);

  const growing = await start({ plansFirst: { workflowId: splittingId, brief: 'Plan the roles' }, size: { parts: 6, areas: 3, unknowns: 'some', risk: 'low', person: 'plan' } });
  assert.deepEqual(rulesOf(requestsOf(growing)[0]), RULES, 'the run that plans');
  assert.deepEqual(JSON.parse(getDb().prepare('SELECT grow FROM run_sequences WHERE id = ?').get(growing).grow).shared, RULES, 'the runs its plans become');
  assert.equal((await post(`/api/run-sequences/${growing}/cancel`)).status, 200);
  await stopAndSettle(runs);
});
