// test/orchestrator-shape-run-stops.test.mjs — Shaper small runs C3 (D2–D7, D10, D14, D17): each of dev's slice-run
// stops in a marked run is a stop question (check, objection, requirement) or is settled by the agents, run 1 included;
// an unmarked run keeps dev's asks; non-decision pauses are unchanged. Seeded as orchestrator-shape-care-run.test.mjs.
import { test, before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';

// Shaper small runs are on by default; the tests that do not switch them on test the earlier path, so the file locks the flag off.
{
  const was = process.env.WORCA_FLAGS;
  process.env.WORCA_FLAGS = '-shaperSmallRuns';
  after(() => { if (was === undefined) delete process.env.WORCA_FLAGS; else process.env.WORCA_FLAGS = was; });
}
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { useTempHome } from './helpers/temp-home.mjs';
import { gitDir } from './helpers/git-dir.mjs';
import { createOrchestrator } from '../src/core/orchestrator.mjs';
import { readPipelineForResume } from '../src/core/artifacts.mjs';
import { getDb } from '../src/core/db.mjs';
import { createSliceFeature } from '../src/core/shape/features.mjs';
import { normalizeOutline, sliceBrief } from '../src/shared/shape/slices.mjs';
import { MOCK_OUTLINE } from '../src/core/engines/mock.mjs';
import { _testing } from '../src/core/graph/executor.mjs';
import { runClaude } from '../src/core/claude-runner.mjs';
import { STOP_REASONS } from '../src/shared/shape/run-stops.mjs';
import { tmpDir } from './helpers/tmp.mjs';

useTempHome(after);

let sandboxHome;
const prevEnv = {};
const ENV_KEYS = ['HOME', 'USERPROFILE', 'WORCA_TEST_ALLOW_HOME_FALLBACK', 'WORCA_FLAGS', 'WORCA_MOCK_PLAN_CONCERN'];
before(async () => {
  sandboxHome = tmpDir('worca-run-stops-home-');
  for (const k of ENV_KEYS) prevEnv[k] = process.env[k];
  process.env.HOME = sandboxHome;
  process.env.USERPROFILE = sandboxHome;
  process.env.WORCA_TEST_ALLOW_HOME_FALLBACK = '1';
});
afterEach(() => { delete process.env.WORCA_MOCK_PLAN_CONCERN; _testing.runClaude = null; });
after(async () => {
  for (const k of ENV_KEYS) { if (prevEnv[k] === undefined) delete process.env[k]; else process.env[k] = prevEnv[k]; }
  await rm(sandboxHome, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
});

const SHAPE = { perspectives: ['product', 'architect', 'qa'] };
const PASS = { ok: true, passed: 8, total: 8, items: [] };
const FAIL = { ok: false, passed: 3, total: 8, items: [{ label: 'Has a test list', pass: false, detail: 'none' }] };
const CONCERN = { title: 'Store export jobs in the DB, not in memory', detail: 'A restart loses queued exports.', section: 'Decisions' };
const IMPL = /^MOCK_ROLE: implementer$/m;
async function withFlag(on, fn) {
  const prev = process.env.WORCA_FLAGS;
  if (on) process.env.WORCA_FLAGS = 'shaperSmallRuns'; else process.env.WORCA_FLAGS = '-shaperSmallRuns';
  try { return await fn(); } finally { if (prev === undefined) delete process.env.WORCA_FLAGS; else process.env.WORCA_FLAGS = prev; }
}
const auditOf = (pid) => getDb().prepare('SELECT text FROM pipeline_events WHERE pipeline_id = ? ORDER BY id').all(pid).map((r) => r.text);
const C3_LINE = /decided by you|settled by the agents/;

/** Starts a run; `on` maps an ask to its answer (default: dev's), `afterSpawn(prompt, orch)` runs after each agent. */
function start({ on = {}, afterSpawn = null, setup = null, ...opts } = {}) {
  const orch = createOrchestrator({ workflowId: 'wf_shape', prompt: 'demo', claude: { mock: true }, shape: SHAPE, ...opts });
  if (setup) setup(orch);
  const asked = [];
  const execs = [];
  _testing.runClaude = async (o) => {
    if (afterSpawn) { const r = await afterSpawn(o, orch, 'before'); if (r !== undefined) return r; }
    const r = await runClaude(o);
    if (afterSpawn) await afterSpawn(o, orch, 'after');
    return r;
  };
  orch.on('exec', (e) => execs.push(e));
  orch.on('question', (q) => {
    asked.push(q);
    const own = on[q.kind];
    if (own) return setImmediate(() => own(q, orch));
    if (q.kind === 'care') setImmediate(() => orch.answer(q.id, { care: { position: q.care.pick.position } }));
    else if (q.kind === 'plan') setImmediate(() => orch.answer(q.id, { decision: 'approve' }));
    else if (q.kind === 'clarify' || q.kind === 'questions') setImmediate(() => orch.answer(q.id, { answers: [] }));
    else if (q.kind === 'gate') setImmediate(() => orch.answer(q.id, { decision: 'continue' }));
    else if (q.kind === 'recovery') setImmediate(() => orch.answer(q.id, { decision: 'pause' }));
  });
  const done = opts.resume ? orch.resume() : orch.run();
  return { orch, asked, execs, done, pid: () => orch.getState().id };
}

const AGREED = [{ id: 'R-po-1', text: 'People save a chart', example: 'Ana saves a chart.' }, { id: 'R-arch-1', text: 'Charts live in the store' }];
const RAW = { why: 'two steps', leftOut: [], slices: [1, 2].map((i) => ({ ...MOCK_OUTLINE.slices[i === 1 ? 0 : 1], id: `s${i}`, title: `Part ${i}`,
  dependsOn: i === 1 ? [] : ['s1'], requirements: i === 1 ? ['R-po-1'] : ['R-arch-1'] })) };
const OUTLINE = normalizeOutline(RAW, { agreed: AGREED }).outline;

async function feature({ marked = true, tag = 'f', position = 'lean' } = {}) {
  const dir = gitDir(`run-stops-${tag}`);
  const h = await withFlag(marked, async () => { const x = start({ projectDir: dir }); await x.done; return x; });
  const f = createSliceFeature({ pipelineId: h.pid(), projectDir: dir, title: 'Charts', outline: OUTLINE, perspectives: SHAPE.perspectives,
    workflowId: 'wf_shape', smallRuns: true, care: { position, chosenBy: 'person', worcaPick: 'balanced' } });
  return { f, dir, run1: h };
}
function sliceRun(fx, opts = {}) {
  const shape = { ...SHAPE, slices: 'off', slice: { feature: fx.f.id, index: 2, total: 2, outline: OUTLINE } };
  return start({ projectDir: fx.dir, workflowId: 'wf_shape_slice_req', prompt: sliceBrief({ featureTitle: 'Charts', outline: OUTLINE, index: 2 }), shape, ...opts });
}
/** The mock plan fails its shape check (a check stop): pass it where only another stop is under test. */
const passing = (o) => { o._planCheck = async () => PASS; };
const stopsOf = (asked) => asked.filter((q) => q.stop);
function assertStop(q, reason, pick) {
  assert.ok(STOP_REASONS.includes(q.stop.reason));
  assert.equal(q.stop.reason, reason);
  assert.equal(q.stop.options.length, 2);
  assert.ok(q.stop.options.some((o) => o.value === q.stop.pick));
  assert.equal(q.stop.pick, pick);
}

let marked;
let unmarked;
before(async () => { marked = await feature({ tag: 'm' }); unmarked = await feature({ marked: false, tag: 'u' }); });

test('(a) a marked slice run asks no Clarify; (b) its exhausted w9 with a major issue is one objection stop', async () => {
  const h = sliceRun(marked, { setup: passing });
  assert.equal((await h.done).status, 'done');
  assert.equal(h.asked.filter((q) => q.kind === 'clarify' || q.kind === 'questions').length, 0);
  const gates = h.asked.filter((q) => q.kind === 'gate');
  assert.equal(gates.length, 1);
  assertStop(gates[0], 'objection', 'another');
  assert.match(gates[0].stop.head, /^Run 2 · .+ objects?$/);
  const lines = auditOf(h.pid());
  assert.deepEqual(lines.filter((t) => /decided by you/.test(t)), ['Run 2: accepted as is · decided by you']);
  assert.ok(!lines.some((t) => /^Gate \*\*/.test(t)), 'the stop line replaces dev\'s gate line');
});

test('(b) minor issues only: the agents settle the gate, 0 asks, and the settled line is written', async () => {
  const h = sliceRun(marked);
  await h.done;
  const asked = h.asked.length;
  const d = await h.orch._schedulerAsk({ id: 'gate-w9-7', kind: 'gate', wireId: 'w9', nodeId: 'n_review', deliveryNo: 2,
    issues: [{ severity: 'minor', title: 'naming' }, { severity: 'suggestion', title: 'nit' }] });
  assert.equal(d, 'continue');
  assert.equal(h.asked.length, asked, 'no question was raised');
  assert.ok(auditOf(h.pid()).includes('Review loop ran out with 2 minor issue(s): accepted · settled by the agents.'));
});

test('(c) plan concerns: a first plain one re-plans with 0 asks, a second objects (pick approve), a requirement one asks keep', async () => {
  process.env.WORCA_MOCK_PLAN_CONCERN = JSON.stringify(CONCERN);
  let impl = 0;
  const h = sliceRun(marked, { afterSpawn: (o, orch, when) => {
    if (when === 'after' && IMPL.test(o.prompt) && ++impl >= 2) delete process.env.WORCA_MOCK_PLAN_CONCERN;
  } });
  assert.equal((await h.done).status, 'done');
  const concerns = h.asked.filter((q) => q.concern);
  assert.equal(concerns.length, 1, 'the first concern was settled, the second asked');
  assertStop(concerns[0], 'objection', 'approve');
  assert.equal(h.execs.filter((e) => e.nodeId === 'n_plan' && e.kind !== 'task' && e.status === 'start').length, 2, 'one re-plan');
  const lines = auditOf(h.pid());
  assert.ok(lines.some((t) => /plan concern went back to the Planner: re-planned · settled by the agents\.$/.test(t)));
  assert.ok(lines.includes('Run 2: build the plan · decided by you'));

  // Re-plan on the objection: dev's validator trims the stop's feedback, and the line still names the option.
  process.env.WORCA_MOCK_PLAN_CONCERN = JSON.stringify(CONCERN);
  impl = 0;
  const rp = sliceRun(marked, {
    on: { plan: (q, orch) => orch.answer(q.id, q.stop && q.concern ? q.stop.options.find((o) => o.value === 'revise').payload : { decision: 'approve' }) },
    afterSpawn: (o, orch, when) => { if (when === 'after' && IMPL.test(o.prompt) && ++impl >= 2) delete process.env.WORCA_MOCK_PLAN_CONCERN; },
  });
  assert.equal((await rp.done).status, 'done');
  assert.equal(rp.asked.filter((q) => q.concern).length, 1);
  const rpLines = auditOf(rp.pid()).filter((t) => /decided by you/.test(t));
  assert.ok(rpLines.includes('Run 2: re-plan · decided by you'), JSON.stringify(rpLines));

  process.env.WORCA_MOCK_PLAN_CONCERN = JSON.stringify({ ...CONCERN, kind: 'requirement', requirements: ['R-arch-1'] });
  const r = sliceRun(marked, { afterSpawn: (o, orch, when) => { if (when === 'after' && IMPL.test(o.prompt)) delete process.env.WORCA_MOCK_PLAN_CONCERN; } });
  await r.done;
  const rq = r.asked.filter((q) => q.concern);
  assert.equal(rq.length, 1);
  assertStop(rq[0], 'requirement', 'keep');
});

test('(d) an outline change and a failing check hold the plan as requirement and check stops', async () => {
  const h = sliceRun(marked, { setup: (o) => { o._planCheck = async () => FAIL; o._outlineChangeText = async () => 'Slice 1 did not add the tags table.'; } });
  await h.done;
  const plans = h.asked.filter((q) => q.kind === 'plan' && q.stop);
  assert.equal(plans.length, 1);
  assertStop(plans[0], 'requirement', 'keep');
  const c = sliceRun(marked, { setup: (o) => { o._planCheck = async () => FAIL; } });
  await c.done;
  const cs = c.asked.filter((q) => q.kind === 'plan' && q.stop);
  assert.equal(cs.length, 1);
  assertStop(cs[0], 'check', 'revise');
  assert.equal(cs[0].stop.head, 'Run 2 · the plan check did not pass');
  assert.ok(auditOf(c.pid()).includes('Run 2: approved as is · decided by you'));
});

test('notes alone are settled: the plan auto-approves and says the notes went to the Planner', async () => {
  const h = sliceRun(marked, { setup: (o) => {
    o._planCheck = async () => PASS;
    const real = o._shapeSliceScope.bind(o);
    o._shapeSliceScope = async () => ({ ...(await real()), notes: ['Use the tags table'] });
  } });
  await h.done;
  assert.equal(h.asked.filter((q) => q.kind === 'plan').length, 0);
  assert.ok(auditOf(h.pid()).some((t) => /^Chat notes went to the Planner/.test(t)));
});

test('a stop answer takes in the latest finished work first; Change takes in nothing and stops', async () => {
  const calls = [];
  const h = sliceRun(marked, { setup: (o) => { passing(o); o._takeInLatestFinished = async (a) => { calls.push(a); }; } });
  await h.done;
  assert.deepEqual(calls, [{ smallRuns: true, onAnswer: true }]);
  const c = [];
  const s = sliceRun(marked, { on: { plan: (q, orch) => orch.answer(q.id, q.stop ? q.stop.options.find((o) => o.value === 'change').payload : { decision: 'approve' }) },
    setup: (o) => { o._takeInLatestFinished = async (a) => { c.push(a); }; o._planCheck = async () => PASS; o._outlineChangeText = async () => 'No longer fits.'; } });
  assert.equal((await s.done).status, 'stopped');
  assert.deepEqual(c, []);
  assert.ok(auditOf(s.pid()).includes('Run 2: change · decided by you'));
});

test('flag on: the answer took in the finished same-base work, so dev\'s after-answer take-in (latest run, any base) is skipped', async () => {
  const calls = [];
  const applies = await withFlag(true, async () => {
    const x = sliceRun(marked, { setup: (o) => { passing(o); o._takeInLatestFinished = async (a) => { calls.push(a); }; } });
    const res = await x.done;
    assert.equal(res.status, 'done', res.error);
    return x.orch._takesInBeforeAnswerNow();
  });
  assert.equal(applies, true, 'the fixture is a run that takes in before its answer');
  assert.deepEqual(calls, []);
});

test('answer + pause + resume writes one answered line and replays the answer', async () => {
  const h = sliceRun(marked, { setup: passing, on: { gate: (q, orch) => { orch.answer(q.id, { decision: 'continue' }); orch.pause(); } } });
  const res = await h.done;
  assert.equal(res.status, 'paused', res.error);
  const saved = readPipelineForResume(h.pid());
  const r = start({ projectDir: marked.dir, workflowId: 'wf_shape_slice_req', resume: saved, shape: h.orch.runShape, setup: passing });
  assert.equal((await r.done).status, 'done');
  assert.equal(r.asked.filter((q) => q.kind === 'gate').length, 0, 'the answer was replayed, not asked again');
  assert.equal(auditOf(h.pid()).filter((t) => /decided by you/.test(t)).length, 1);
});

test('the emitted question frame and the night q both carry stop', async () => {
  const h = sliceRun(marked, { on: { gate: (q, orch) => {
    assert.equal(orch._night.q?.stop?.reason, 'objection');
    assert.equal(orch.pendingQuestion.stop.reason, 'objection');
    orch.answer(q.id, { decision: 'continue' });
  } } });
  await h.done;
  assert.ok(stopsOf(h.asked).length >= 1);
});

test('run 1 of a marked feature: the feature Clarify is asked as on dev; a plain concern re-plans with 0 asks; an exhausted w9 is one stop', async () => {
  const r1 = marked.run1;
  assert.equal(r1.orch._smallRunsMarked, true);
  assert.ok(r1.asked.some((q) => q.kind === 'clarify' || q.kind === 'questions') || r1.asked.some((q) => q.kind === 'care'), 'run 1 still shapes the feature');
  const gates = r1.asked.filter((q) => q.kind === 'gate');
  for (const g of gates) assertStop(g, 'objection', 'another');
  const d = await r1.orch._schedulerAsk({ id: 'gate-w9-8', kind: 'gate', wireId: 'w9', nodeId: 'n_review', deliveryNo: 1, issues: [{ severity: 'minor', title: 'x' }] });
  assert.equal(d, 'continue');

  process.env.WORCA_MOCK_PLAN_CONCERN = JSON.stringify(CONCERN);
  const dir = gitDir('run-stops-r1-concern');
  const h = await withFlag(true, async () => {
    const x = start({ projectDir: dir, afterSpawn: (o, orch, when) => { if (when === 'after' && IMPL.test(o.prompt)) delete process.env.WORCA_MOCK_PLAN_CONCERN; } });
    await x.done; return x;
  });
  assert.equal(h.orch._smallRunsMarked, true);
  assert.equal(h.asked.filter((q) => q.concern).length, 0);
  assert.ok(auditOf(h.pid()).some((t) => /settled by the agents\.$/.test(t)));
});

test('unmarked: dev\'s gate, concern and plan asks carry no stop and no C3 line', async () => {
  const h = sliceRun(unmarked, { setup: (o) => { o._planCheck = async () => FAIL; } });
  await h.done;
  assert.equal(h.orch._smallRunsMarked, false);
  assert.ok(h.asked.some((q) => q.kind === 'plan'));
  assert.equal(stopsOf(h.asked).length, 0);
  assert.ok(!auditOf(h.pid()).some((t) => C3_LINE.test(t)));
  process.env.WORCA_MOCK_PLAN_CONCERN = JSON.stringify(CONCERN);
  const c = sliceRun(unmarked, { afterSpawn: (o, orch, when) => { if (when === 'after' && IMPL.test(o.prompt)) delete process.env.WORCA_MOCK_PLAN_CONCERN; } });
  await c.done;
  assert.equal(c.asked.filter((q) => q.concern).length, 1);
  assert.equal(stopsOf(c.asked).length, 0);
});

// ── T6: non-decision pauses as on dev ─────────────────────────────────────────────────────────────────────────────
const LIMIT = "claude exited with code 1: You've hit your session limit · resets 6pm (Europe/Sofia)";
const PAUSES = [
  ['cost_pipeline', (orch) => { orch._pipelineCaps = () => ({ spentHere: 5, ownCap: 1, teamPipe: null }); }],
  ['cost_pipeline_policy', () => { throw Object.assign(new Error('team cost cap reached'), { errorClass: 'cost_pipeline_policy' }); }],
  ['usage_limit', () => { throw new Error(LIMIT); }],
  ['error', () => { throw Object.assign(new Error('engine exploded'), { errorClass: 'model' }); }],
  ['idle time_limit', () => { throw Object.assign(new Error('no output for 20m (idle limit)'), { code: 'NODE_IDLE_LIMIT', errorClass: 'time_limit' }); }],
  ['step time_limit', () => { throw Object.assign(new Error('ran 90m (time limit)'), { code: 'NODE_TIME_LIMIT', errorClass: 'time_limit' }); }],
];
const strip = (t) => t.replace(/[0-9a-f]{8,}/g, 'ID').replace(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, 'T').replace(/\$\d+\.\d+/g, '$N');

test('non-decision pauses as on dev: marked and unmarked give the same status, reason, ask kind and audit lines', async () => {
  for (const [name, hit] of PAUSES) {
    const out = [];
    for (const fx of [marked, unmarked]) {
      let from = null;
      const h = sliceRun(fx, { afterSpawn: (o, orch, when) => {
        if (when !== 'before' || !IMPL.test(o.prompt) || from !== null) return undefined;
        from = auditOf(orch.getState().id).length;
        return hit(orch);
      } });
      const res = await h.done;
      const lines = auditOf(h.pid()).slice(from ?? 0);
      out.push({ status: res.status, pauseReason: h.orch.pauseReason || null, kind: h.orch.pendingQuestion?.kind ?? null,
        asks: h.asked.filter((q) => q.kind === 'recovery').length, lines: lines.map(strip) });
      assert.ok(!lines.some((t) => C3_LINE.test(t)), `${name}: no C3 line`);
      assert.equal(h.orch.pendingQuestion?.stop, undefined);
    }
    assert.notEqual(out[0].status, 'done', `${name}: the run paused`);
    assert.deepEqual(out[0], out[1], name);
  }
});

// Small runs C4 (D11): Change it with a proposal re-plans from the new text; the run is not stopped.
test('C4: a Change answer with a proposal re-plans with "R-x now reads:", the slice outline carries the new text, the run is not stopped', async () => {
  const { readdirSync, readFileSync } = await import('node:fs');
  let injected = false;
  const proposalReviews = { rounds: [{ round: 1, pass: 1, target: 'plan', roles: [{ key: 'qa', label: 'QA', findings: [{ id: 'qa-1-1', severity: 'major',
    title: 'the store is too slow', fix: 'use the DB', status: 'open', requirement: 'R-arch-1', proposed: 'Charts live in the DB' }] }] }] };
  const stops = [];
  const s = sliceRun(marked, {
    setup: (o) => {
      passing(o);
      const real = o._planAsk.bind(o);
      o._planAsk = (q) => { if (!injected) { injected = true; o.state.roleReviews = proposalReviews; } return real(q); };
    },
    on: { plan: (q, orch) => {
      stops.push(q.stop || null);
      const change = q.stop && q.stop.change ? q.stop.options.find((o) => o.value === 'change').payload : null;
      orch.answer(q.id, change && stops.length === 1 ? change : q.stop ? q.stop.options.find((o) => o.value === 'keep').payload : { decision: 'approve' });
    } },
  });
  const res = await s.done;
  assert.notEqual(res.status, 'stopped');
  assert.deepEqual(stops[0].change, [{ id: 'R-arch-1', from: 'Charts live in the store', to: 'Charts live in the DB' }]);
  // Slice 8 (D4): the stop says where the change lands: run 2 asks and owns R-arch-1, so run 2 takes it.
  assert.deepEqual([stops[0].landsAs, stops[0].landsRun], ['waiting', 2]);
  // Today's answers: Change it posts the same payload, Keep it (Away's pick) still approves.
  assert.deepEqual(stops[0].options.map((o) => [o.value, o.label, o.payload]), [
    ['keep', 'Keep it', { decision: 'approve' }],
    ['change', 'Change it', { decision: 'revise', feedback: '## Requirement changed\n\nR-arch-1 now reads: Charts live in the DB\n', source: 'requirement' }],
  ]);
  assert.equal(stops[0].pick, 'keep');
  assert.equal(s.orch.runShape.slice.outline.agreed.find((a) => a.id === 'R-arch-1').text, 'Charts live in the DB');
  const dir = s.orch.pipeline.dir;
  const fb = readdirSync(dir).filter((n) => /^plan-feedback-\d+\.md$/.test(n)).map((n) => readFileSync(join(dir, n), 'utf8'));
  assert.ok(fb.some((t) => t.includes('R-arch-1 now reads: Charts live in the DB')), fb.join('\n---\n'));
  assert.ok(auditOf(s.pid()).includes('Run 2: change · decided by you'));
});

// ── The feature log's record (D7): who answered, and decision or event, on the audit rows of a marked run ─────────
const recordsOf = (pid) => getDb().prepare('SELECT text, actor, meta FROM pipeline_events WHERE pipeline_id = ? ORDER BY id').all(pid)
  .map((r) => ({ text: r.text, actor: r.actor, meta: r.meta ? JSON.parse(r.meta) : null }));
const askedOf = (pid) => recordsOf(pid).filter((r) => / stopped to ask$/.test(r.text));
const rowOf = (pid, re) => {
  const row = recordsOf(pid).find((r) => re.test(r.text));
  assert.ok(row, `${re}: ${auditOf(pid).join('\n')}`);
  assert.ok(row.meta, `no record on: ${row.text}`);
  return row;
};
const whoAndKind = (row) => [row.meta.kind, row.meta.by, row.meta.source];

test('D7: a marked gate stop answered by a person: its line is their decision; one "stopped to ask" line with the same question id', async () => {
  const fx = await feature({ tag: 'rec-gate' });
  const h = sliceRun(fx, { setup: passing, on: { gate: (q, orch) => orch.answer(q.id, { decision: 'continue' }, 'ann') } });
  assert.equal((await h.done).status, 'done');
  const [q] = h.asked.filter((x) => x.kind === 'gate');
  const row = rowOf(h.pid(), /^Run 2: accepted as is · decided by you$/);
  assert.equal(row.actor, 'ann');
  assert.deepEqual(whoAndKind(row), ['decision', 'you', 'stop']);
  assert.deepEqual([row.meta.v, row.meta.run, row.meta.qid], [1, 2, q.id]);
  assert.deepEqual([row.meta.facts.ask, row.meta.facts.plan, row.meta.facts.short, row.meta.facts.reason], ['gate', null, 'accepted as is', 'objection']);
  assert.equal(typeof row.meta.facts.option, 'string');
  const asked = askedOf(h.pid());
  assert.deepEqual(asked.map((r) => [r.text, r.actor]), [['Run 2: stopped to ask', null]]);
  assert.deepEqual([...whoAndKind(asked[0]), asked[0].meta.qid, asked[0].meta.run], ['event', 'worca', 'asked', q.id, 2]);
  const texts = auditOf(h.pid());
  assert.ok(texts.indexOf('Run 2: stopped to ask') < texts.indexOf(row.text), 'asked before answered');
  // The base-moved line of the take-in after the answer is an event of Worca's.
  assert.deepEqual(whoAndKind(rowOf(h.pid(), /^Base `[^`]+` moved: /)), ['event', 'worca', 'base']);
});

test('D7: a plan re-planned at a stop, then passing its checks: the record counts one round of changes', async () => {
  const { buildFeatureHistory } = await import('../src/shared/shape/feature-log.mjs');
  let checks = 0;
  const h = sliceRun(marked, {
    setup: (o) => { o._planCheck = async () => (++checks === 1 ? FAIL : PASS); },
    on: { plan: (q, orch) => orch.answer(q.id, q.stop.options.find((o) => o.value === 'revise').payload, 'ann') },
  });
  assert.equal((await h.done).status, 'done');
  const [q] = h.asked.filter((x) => x.kind === 'plan');
  const stop = rowOf(h.pid(), /^Run 2: .+ · decided by you$/);
  assert.deepEqual([...whoAndKind(stop), stop.meta.qid, stop.meta.facts.ask, stop.meta.facts.plan], ['decision', 'you', 'stop', q.id, 'plan', 'revise']);
  const passed = rowOf(h.pid(), /^Plan approval \*\*approve\*\* \(the plan passed its checks\)\.$/);
  assert.deepEqual(whoAndKind(passed), ['decision', 'worca', 'plan']);
  assert.equal(passed.meta.facts.decision, 'approve');
  assert.deepEqual(askedOf(h.pid()).map((r) => r.meta.qid), h.asked.filter((x) => x.stop).map((x) => x.id), 'one line per stop asked');
  const rows = getDb().prepare('SELECT id, ts, text, actor, meta FROM pipeline_events WHERE pipeline_id = ? ORDER BY id').all(h.pid());
  const entry = buildFeatureHistory({ runs: [{ index: 2, rows }] }).find((e) => e.text === passed.text);
  assert.equal(entry.rounds, 1);
});

test('D7: a settled concern is Worca\'s decision, asks nothing, writes no "stopped to ask" and counts a round of changes', async () => {
  const { buildFeatureHistory } = await import('../src/shared/shape/feature-log.mjs');
  process.env.WORCA_MOCK_PLAN_CONCERN = JSON.stringify(CONCERN);
  const h = sliceRun(marked, { setup: passing,
    afterSpawn: (o, orch, when) => { if (when === 'after' && IMPL.test(o.prompt)) delete process.env.WORCA_MOCK_PLAN_CONCERN; },
    on: { gate: (q, orch) => orch.answer(q.id, { decision: 'continue' }) } });
  assert.equal((await h.done).status, 'done');
  const row = rowOf(h.pid(), /plan concern went back to the Planner/);
  assert.deepEqual([...whoAndKind(row), row.meta.facts.settled], ['decision', 'worca', 'settled', 'concern']);
  assert.equal(h.asked.filter((q) => q.concern).length, 0);
  assert.deepEqual(askedOf(h.pid()).map((r) => r.meta.qid), h.asked.filter((q) => q.stop).map((q) => q.id), 'only the stops that were asked');
  const rows = getDb().prepare('SELECT id, ts, text, actor, meta FROM pipeline_events WHERE pipeline_id = ? ORDER BY id').all(h.pid());
  assert.deepEqual(buildFeatureHistory({ runs: [{ index: 2, rows }] }).filter((e) => e.rounds !== undefined).map((e) => e.rounds), [0, 1],
    'the plan before the settled re-plan, then the plan after it');
});

test('D7: run 1 of a marked feature: the Effort, Clarify and plan answers are the person\'s decisions', async () => {
  const x = await withFlag(true, async () => {
    const by = (payload) => (q, orch) => orch.answer(q.id, typeof payload === 'function' ? payload(q) : payload, 'ann');
    const h = start({ projectDir: gitDir('run-stops-rec-first'), on: {
      care: by((q) => ({ care: { position: q.care.pick.position } })), clarify: by({ answers: [] }), plan: by({ decision: 'approve' }) } });
    await h.done;
    return h;
  });
  assert.deepEqual(whoAndKind(rowOf(x.pid(), /^Effort \*\*/)), ['decision', 'you', 'care']);
  assert.deepEqual(whoAndKind(rowOf(x.pid(), /: questions answered by ann\.$/)), ['decision', 'you', 'clarify']);
  const approval = rowOf(x.pid(), /^(Plan|Requirements) approval \*\*approve\*\* by ann\.$/);
  assert.deepEqual(whoAndKind(approval).slice(0, 2), ['decision', 'you']);
});

test('D7: under --yes the Effort line and a stop\'s answered line are Worca\'s decisions, and nothing "stopped to ask"', async () => {
  const first = await withFlag(true, async () => { const h = start({ projectDir: gitDir('run-stops-rec-yes'), auto: true }); await h.done; return h; });
  assert.deepEqual(whoAndKind(rowOf(first.pid(), /^Effort \*\*/)), ['decision', 'worca', 'care']);
  const fx = await feature({ tag: 'rec-yes' });
  const h = sliceRun(fx, { setup: (o) => { o._planCheck = async () => FAIL; }, auto: true });
  assert.equal((await h.done).status, 'done');
  // --yes answers the check stop with no name: the line still says "you", the record says Worca.
  const stop = rowOf(h.pid(), /^Run 2: approved as is · decided by you$/);
  assert.deepEqual(whoAndKind(stop), ['decision', 'worca', 'stop']);
  assert.equal(stop.meta.facts.plan, 'approve');
  assert.deepEqual([...askedOf(first.pid()), ...askedOf(h.pid())], []);
});

test('D7: a stop left open at a pause is asked again on resume with the same id: still one "stopped to ask" line', async () => {
  const h = sliceRun(marked, { setup: passing, on: { gate: (q, orch) => orch.pause() } });
  const res = await h.done;
  assert.equal(res.status, 'paused', res.error);
  assert.equal(askedOf(h.pid()).length, 1);
  const r = start({ projectDir: marked.dir, workflowId: 'wf_shape_slice_req', resume: readPipelineForResume(h.pid()), shape: h.orch.runShape, setup: passing });
  assert.equal((await r.done).status, 'done');
  assert.equal(r.asked.filter((q) => q.kind === 'gate').length, 1, 'asked again');
  assert.equal(r.asked.find((q) => q.kind === 'gate').id, h.asked.find((q) => q.kind === 'gate').id);
  assert.equal(askedOf(h.pid()).length, 1);
});

test('D7: a slice\'s fresh start from a moved base records its base line as Worca\'s event', async () => {
  const { spawnSync } = await import('node:child_process');
  const { writeFileSync } = await import('node:fs');
  const fx = await feature({ tag: 'rec-base' });
  const git = (...args) => {
    const r = spawnSync('git', args, { cwd: fx.dir, encoding: 'utf8' });
    assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
    return r.stdout.trim();
  };
  // The merge commits in this repo: a machine with no git identity of its own (CI) needs one here, or nothing merges.
  git('config', 'user.name', 't');
  git('config', 'user.email', 't@example.com');
  const base = git('rev-parse', '--abbrev-ref', 'HEAD');
  git('branch', 'run-one-work', base);
  writeFileSync(join(fx.dir, 'hotfix.txt'), 'hotfix\n');
  git('add', 'hotfix.txt');
  git('-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-qm', 'hotfix');
  const h = sliceRun(fx, { setup: passing, branch: { source: 'run-one-work' } });
  assert.equal((await h.done).status, 'done');
  const row = rowOf(h.pid(), new RegExp('^Base `' + base + '` moved: merged into '));
  assert.deepEqual(whoAndKind(row), ['event', 'worca', 'base']);
});

test('D7: an unmarked run writes no record and no new line, even with the flag on', async () => {
  const h = await withFlag(true, async () => { const x = sliceRun(unmarked, { setup: (o) => { o._planCheck = async () => FAIL; } }); await x.done; return x; });
  assert.equal(h.orch._smallRunsMarked, false);
  assert.ok(h.asked.some((q) => q.kind === 'plan'));
  const rows = getDb().prepare('SELECT text, meta FROM pipeline_events WHERE pipeline_id = ?').all(h.pid());
  assert.ok(rows.length > 0);
  for (const r of rows) assert.equal(r.meta, null, r.text);
  assert.deepEqual(askedOf(h.pid()), []);
});

// ── Shaper slice 4 (D4): the stop record keeps the requirement ids and, for one agreed id, its text at answer time ────
/** A slice run of `fx` that stops on a requirement concern over `ids`, answered Keep (the plan answer {decision:
 *  'approve'}). `agreed` replaces the run's agreed list; `answer` runs instead of the default answer. */
async function keptRequirement(fx, ids, { agreed = null, answer = null } = {}) {
  process.env.WORCA_MOCK_PLAN_CONCERN = JSON.stringify({ ...CONCERN, kind: 'requirement', requirements: ids });
  const shape = { ...SHAPE, slices: 'off', slice: { feature: fx.f.id, index: 2, total: 2, outline: { ...OUTLINE, agreed: agreed || AGREED } } };
  const h = sliceRun(fx, { shape, setup: passing, ...(answer ? { on: { plan: answer } } : {}),
    afterSpawn: (o, orch, when) => { if (when === 'after' && IMPL.test(o.prompt)) delete process.env.WORCA_MOCK_PLAN_CONCERN; } });
  assert.equal((await h.done).status, 'done');
  assert.equal(h.asked.filter((q) => q.stop?.reason === 'requirement').length, 1, 'the fixture: one requirement stop');
  return rowOf(h.pid(), /^Run 2: keep · decided by you$/);
}

test('D4: a requirement stop answered keep records its id and the agreed text as it was at the answer; its line is unchanged', async () => {
  const fx = await feature({ tag: 'rec-ids' });
  const row = await keptRequirement(fx, ['R-arch-1'], {
    // The text changes after the run started and before the answer: the record keeps what the person answered about.
    answer: (q, orch) => {
      const slice = orch.runShape.slice;
      orch.runShape = { ...orch.runShape, slice: { ...slice, outline: { ...slice.outline,
        agreed: [AGREED[0], { id: 'R-arch-1', text: 'Charts live in one table' }] } } };
      orch.answer(q.id, { decision: 'approve' });
    },
  });
  assert.equal(row.text, 'Run 2: keep · decided by you');
  assert.deepEqual(row.meta.facts.ids, ['R-arch-1']);
  assert.equal(row.meta.facts.text, 'Charts live in one table');
  assert.deepEqual([row.meta.facts.short, row.meta.facts.reason, row.meta.facts.plan], ['keep', 'requirement', 'approve']);
});

test('D4: a long agreed text is stored cut to 160 characters, ending "…"', async () => {
  const fx = await feature({ tag: 'rec-long' });
  const text = 'Charts live in the store '.repeat(16).trim();   // 399 characters
  const row = await keptRequirement(fx, ['R-arch-1'], { agreed: [AGREED[0], { id: 'R-arch-1', text }] });
  assert.equal(row.text, 'Run 2: keep · decided by you');
  const kept = row.meta.facts.text;
  assert.equal(typeof kept, 'string');
  assert.ok(kept.length <= 160 && kept.length >= 150, String(kept.length));
  assert.ok(kept.endsWith('…'), kept);
  assert.ok(text.startsWith(kept.slice(0, -1).trimEnd()), kept);
});

test('D4: two ids, an id the run did not agree, or a stop that names none store the ids and no text', async () => {
  const fx = await feature({ tag: 'rec-none' });
  const two = await keptRequirement(fx, ['R-po-1', 'R-arch-1']);
  assert.deepEqual(two.meta.facts.ids, ['R-po-1', 'R-arch-1']);
  assert.equal('text' in two.meta.facts, false);
  const unknown = await keptRequirement(fx, ['R-ux-4']);
  assert.deepEqual(unknown.meta.facts.ids, ['R-ux-4']);
  assert.equal('text' in unknown.meta.facts, false);
  const gate = sliceRun(fx, { setup: passing });
  assert.equal((await gate.done).status, 'done');
  const row = rowOf(gate.pid(), /^Run 2: accepted as is · decided by you$/);
  assert.deepEqual(row.meta.facts.ids, []);
  assert.equal('text' in row.meta.facts, false);
});

test('D4: a Change answer records the requirement as it read before the change was taken', async () => {
  const fx = await feature({ tag: 'rec-change' });
  const proposalReviews = { rounds: [{ round: 1, pass: 1, target: 'plan', roles: [{ key: 'qa', label: 'QA', findings: [{ id: 'qa-1-1', severity: 'major',
    title: 'the store is too slow', fix: 'use the DB', status: 'open', requirement: 'R-arch-1', proposed: 'Charts live in the DB' }] }] }] };
  let injected = false;
  let asked = 0;
  const h = sliceRun(fx, {
    shape: { ...SHAPE, slices: 'off', slice: { feature: fx.f.id, index: 2, total: 2, outline: structuredClone(OUTLINE) } },
    setup: (o) => {
      passing(o);
      const real = o._planAsk.bind(o);
      o._planAsk = (q) => { if (!injected) { injected = true; o.state.roleReviews = proposalReviews; } return real(q); };
    },
    on: { plan: (q, orch) => {
      asked += 1;
      const pick = q.stop?.options.find((o) => o.value === (asked === 1 ? 'change' : 'keep'));
      orch.answer(q.id, pick ? pick.payload : { decision: 'approve' });
    } },
  });
  await h.done;
  assert.equal(h.orch.runShape.slice.outline.agreed.find((a) => a.id === 'R-arch-1').text, 'Charts live in the DB', 'the fixture: the change was taken');
  const row = rowOf(h.pid(), /^Run 2: change · decided by you$/);
  assert.deepEqual(row.meta.facts.ids, ['R-arch-1']);
  assert.equal(row.meta.facts.text, 'Charts live in the store');
});

// ── Shaper slice 12 (D7): a marked slice run's requirement concern in the new words while the flag is on ────────────
/** A slice run of `fx` whose plan approval carries a reviewer's concern on R-arch-1 (no proposed text), answered Keep. */
async function concernKept(fx, on) {
  const reviews = { rounds: [{ round: 1, pass: 1, target: 'plan', roles: [{ key: 'qa', label: 'QA', findings: [{ id: 'qa-1-1',
    severity: 'major', title: 'the store is too slow', fix: 'use the DB', status: 'open', requirement: 'R-arch-1' }] }] }] };
  let injected = false;
  const stops = [];
  const h = await withFlag(on, async () => {
    const x = sliceRun(fx, {
      shape: { ...SHAPE, slices: 'off', slice: { feature: fx.f.id, index: 2, total: 2, outline: structuredClone(OUTLINE) } },
      setup: (o) => {
        passing(o);
        const real = o._planAsk.bind(o);
        o._planAsk = (q) => { if (!injected) { injected = true; o.state.roleReviews = reviews; } return real(q); };
      },
      on: { plan: (q, orch) => {
        stops.push(q.stop || null);
        orch.answer(q.id, q.stop ? q.stop.options.find((o) => o.value === 'keep').payload : { decision: 'approve' });
      } },
    });
    await x.done;
    return x;
  });
  assert.ok(h.asked.some((q) => q.concern?.kind === 'requirement'), 'the fixture: a requirement concern was asked');
  return { stops: stops.filter(Boolean), lines: auditOf(h.pid()) };
}

test('slice 12: a marked slice run with the flag on holds, asks and overrides a requirement concern in "criterion" words', async () => {
  const { stops, lines } = await concernKept(marked, true);
  assert.equal(stops.length, 1, 'the fixture: one stop');
  assert.equal(stops[0].reason, 'requirement');
  assert.deepEqual(stops[0].options.map((o) => [o.value, o.sub]),
    [['keep', 'The run goes on with the criterion as agreed'], ['change', 'The run stops here so the criterion can change']]);
  assert.ok(lines.includes('Plan approval held: a reviewer raised a concern about a criterion.'), lines.join('\n'));
  assert.ok(lines.includes('Concern about a criterion overridden: R-arch-1 kept as agreed.'), lines.join('\n'));
  assert.ok(!lines.some((t) => /requirement concern/i.test(t)), lines.join('\n'));
});

test('slice 12: the same concern keeps today\'s words on a marked run with the flag off and on an unmarked run with the flag on', async () => {
  const off = await concernKept(marked, false);
  assert.deepEqual(off.stops[0].options.map((o) => o.sub),
    ['The run goes on with the requirement as agreed', 'The run stops here so the requirement can change']);
  assert.ok(off.lines.includes('Plan approval held: a reviewer raised a requirement concern.'), off.lines.join('\n'));
  assert.ok(off.lines.includes('Requirement concern overridden: R-arch-1 kept as agreed.'), off.lines.join('\n'));
  const plain = await concernKept(unmarked, true);
  assert.equal(plain.stops.length, 0, 'unmarked: dev\'s plain approval, no stop');
  assert.ok(plain.lines.includes('Plan approval held: a reviewer raised a requirement concern.'), plain.lines.join('\n'));
  assert.ok(plain.lines.includes('Requirement concern overridden: R-arch-1 kept as agreed.'), plain.lines.join('\n'));
});
