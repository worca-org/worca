import { test, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { rm } from 'node:fs/promises';
import { _resetForTests } from '../src/core/db.mjs';
import * as store from '../src/core/workflow-tests/store.mjs';
import { createTestRunner } from '../src/core/workflow-tests/runner.mjs';
import { checkTry } from '../src/core/workflow-tests/result.mjs';
import { useFingerprint } from '../src/core/workflow-tests/uses.mjs';
import { beforeRun, beforeSpecOf } from '../src/core/workflow-tests/before-run.mjs';
import { createCriteriaJudge } from '../src/core/workflow-tests/criteria-runner.mjs';
import { createAgent, updateAgent } from '../src/core/agent-store.mjs';
import { createScript, updateScript } from '../src/core/script-store.mjs';
import { writeGraphWorkflow } from '../src/core/workflows.mjs';
import { createVersion } from '../src/core/workflow-versions.mjs';
import { checkRows } from './helpers/rows.mjs';
import { tmpDir } from './helpers/tmp.mjs';

const homes = [];
let home;
beforeEach(async () => {
  home = tmpDir('worca-cc-wftrun-');
  homes.push(home); _resetForTests(); process.env.WORCA_HOME = home;
});
const holders = new Set();
const keepNodeAliveUntilReleased = () => { const h = setInterval(() => {}, 60_000); holders.add(h); return () => { clearInterval(h); holders.delete(h); }; };
after(() => { for (const h of holders) clearInterval(h); holders.clear(); });
after(async () => { _resetForTests(); delete process.env.WORCA_HOME; await Promise.all(homes.map((d) => rm(d, { recursive: true, force: true }))); });

const WF = 'wf_brief';
const fps = {};
function harness({ plan = () => ({ status: 'done', cost: 0.5 }), refuse = null } = {}) {
  const entries = new Map();
  const started = []; const stopped = [];
  let n = 0; let liveNow = 0; let maxLive = 0;
  const deps = {
    startRun: async (body, { workflowTest }) => {
      if (refuse) return refuse;
      n += 1;
      const runKey = `run-${n}`; const pipelineId = `p${String(n).padStart(7, '0')}`;
      const orch = new EventEmitter(); orch.state = { totalCostUsd: 0 };
      const p = plan(body, workflowTest.use, n);
      let finish;
      const launch = new Promise((r) => { finish = r; });
      const release = keepNodeAliveUntilReleased();
      const e = { orch, launch, status: 'running', pipelineId, text: p.text ?? '# Result\n\nProblem solved here',
        end(status) { if (e.status !== 'running') return; e.status = status; liveNow -= 1; release(); finish(); } };
      orch.answer = (id, payload) => { e.answered = [id, payload]; setImmediate(() => e.end(p.status)); return true; };
      entries.set(runKey, e); liveNow += 1; maxLive = Math.max(maxLive, liveNow);
      workflowTest.onOrch(orch, { runKey });
      started.push({ runKey, use: workflowTest.use, connectors: workflowTest.connectors, mock: !!body.mock, title: body.title });
      setImmediate(() => {
        orch.state.totalCostUsd = p.cost;
        if (p.ask) orch.emit('question', p.ask);
        else if (!p.hold) e.end(p.status);
      });
      return { status: 200, body: { runId: runKey, pipelineId } };
    },
    liveRun: (k) => entries.get(k) || null,
    stopRun: async (k) => { stopped.push(k); entries.get(k)?.end('stopped'); },
    answer: (k, id, payload) => entries.get(k).orch.answer(id, payload),
    outcomeOf: async (pipelineId, { help = [], failReason = null, durationMs = null, loopLimit = null, asked = null } = {}) => {
      const e = [...entries.values()].find((x) => x.pipelineId === pipelineId);
      return { pipelineId, facts: { status: e.status, costUsd: e.orch.state.totalCostUsd, durationMs, sentBack: 0, help, failReason, ...(loopLimit ? { loopLimit } : {}),
        ...(Array.isArray(asked) ? { asked } : {}) },
        text: e.text, name: 'result.md', source: 'work', files: ['work/result.md'] };
    },
    judge: (example, outcome) => checkTry(example, outcome),
    fingerprintOf: async (_wf, use) => fps[store.useRef(use)] ?? `fp-${store.useRef(use)}`,
    mockMode: () => false,
    pollMs: 5,
  };
  return { deps, started, stopped, entries, maxLive: () => maxLive };
}
const example = (over = {}) => store.createExample(WF, { name: 'Bulk invoice export', request: 'Write the brief.', tries: 3, ...over });
const statuses = (runId) => store.triesOfRun(runId).map((t) => `${t.side}${t.tryNo}:${t.status}`);

test('the cost cap stops the running tries, keeps the waiting ones, and finish the rest needs a higher cap', async () => {
  let hold = true;
  const h = harness({ plan: () => (hold ? { status: 'done', cost: 3, hold: true } : { status: 'done', cost: 0.5 }) });
  const runner = createTestRunner(h.deps);
  const ex = example();
  const run = await runner.start({ workflowId: WF, a: 1, b: 'draft', exampleIds: [ex.id], tries: 3, capUsd: 5 });
  await runner.idle(run.id);
  const st = store.readTestRun(run.id);
  assert.deepEqual([st.status, st.stopReason], ['stopped', 'cap']);
  assert.deepEqual(statuses(run.id).sort(), ['a1:stopped', 'a2:stopped', 'a3:waiting', 'b1:stopped', 'b2:waiting', 'b3:waiting'], 'three ran at once');
  assert.equal(store.spentOfRun(run.id), 9, 'the stopped tries count in the cost');
  await assert.rejects(runner.continueRun(run.id), { code: 'BAD_REQUEST' });
  hold = false;
  await runner.continueRun(run.id, { capUsd: 20 });
  await runner.idle(run.id);
  assert.equal(store.readTestRun(run.id).status, 'done');
  assert.deepEqual(statuses(run.id).sort(), ['a1:passed', 'a2:passed', 'a3:passed', 'b1:passed', 'b2:passed', 'b3:passed']);
  assert.equal(store.spentOfRun(run.id), 12);
});

const AGENT = { metaVersion: 2, key: 'briefer', displayName: 'Briefer', runnerType: 'producer', inputs: [{ id: 'task', type: 'md' }], outputs: [{ id: 'brief', type: 'md', filename: 'brief.md' }] };
const SCRIPT = { metaVersion: 2, key: 'tidyBrief', displayName: 'Tidy brief', runtime: 'node', inputs: [], outputs: [{ id: 'log', type: 'md', when: 'always', filename: 'tidy-cycle{cycle}.md' }] };
const saveDraft = (config = {}) => writeGraphWorkflow({ id: WF, name: 'Brief', domain: 'general', wires: [{ id: 'w1', from: { node: 'n_task', port: 'task' }, to: { node: 'n_a', port: 'task' } }],
  nodes: [{ id: 'n_task', kind: 'task', x: 0, y: 0, config: {} }, { id: 'n_a', kind: 'agent', key: AGENT.key, x: 200, y: 0, config }, { id: 'n_s', kind: 'script', key: SCRIPT.key, x: 400, y: 0, config: {} }] });
const pinOf = (over = {}) => ({ key: 'shop-0a1b2c3d', name: 'Shop', startSha: 'a'.repeat(40), startCommit: 'a'.repeat(40), startAt: '2026-01-01T00:00:00.000Z', ...over });

test('a comparison takes over a try, a run before the change and a verdict only for exactly the input they were made from', async () => {
  await createAgent({ meta: AGENT, markdown: '# Briefer\n' });
  await createScript({ meta: SCRIPT, source: 'export default async () => ({});\n' });
  await saveDraft();
  await createVersion(WF);
  const h = harness();
  let mock = false;
  const runner = createTestRunner({ ...h.deps, fingerprintOf: useFingerprint, prepareProject: async () => null, mockMode: () => mock });
  const { id } = example({ answers: [{ question: 'Who reads it?', answer: 'Finance' }] });
  let connectors = 'pretend';
  const compare = async () => {
    const before = h.started.length;
    const run = await runner.start({ workflowId: WF, a: 1, b: 'draft', exampleIds: [id], tries: 1, reuseB: true, connectors });
    await runner.idle(run.id);
    const tries = store.triesOfRun(run.id);
    assert.deepEqual(tries.map((t) => t.status), ['passed', 'passed']);
    const taken = tries.filter((t) => t.runId !== run.id).map((t) => t.side);
    assert.equal(h.started.length - before, 2 - taken.length);
    return { taken, tries };
  };
  const edit = (fields, opts) => () => store.updateExample(WF, id, fields, opts);
  const file = (name, text) => () => store.putExampleFile(WF, id, { name, data: Buffer.from(text) });
  const words = (min) => [{ id: 'c_1', kind: 'words', min }];
  const none = [], both = ['a', 'b'];
  assert.deepEqual((await compare()).taken, none);
  assert.deepEqual((await compare()).taken, both);
  await checkRows([
    ['the name, the note and the number of tries', edit({ name: 'Renamed', note: 'A note', tries: 5 }), both],
    ['the criteria, which have verdicts of their own', edit({ criteria: [{ text: 'It names the export format' }], judge: { model: 'judge-one' } }), both],
    ['the request', edit({ request: 'Write a short brief.' }), none],
    ['a prepared answer', edit({ answers: [{ question: 'Who reads it?', answer: 'Support' }] }), none],
    ['the question of a prepared answer', edit({ answers: [{ question: 'Who uses it?', answer: 'Support' }] }), none],
    ['no prepared answers', edit({ answers: [] }), none],
    ['what happens with a question without an answer', edit({ otherwise: 'fail' }), none],
    ['what always must hold', edit({ basics: { maxCostUsd: 2 } }), none],
    ['a new check', edit({ checks: words(1) }), none],
    ['the limit of a check', edit({ checks: words(2) }), none],
    ['a new file', file('notes.md', 'one'), none],
    ['the text of a file', file('notes.md', 'two'), none],
    ['the file taken away: the tries from before it count again', () => store.deleteExampleFile(WF, id, 'notes.md'), both],
    ['a project', edit({}, { project: pinOf() }), none],
    ['the start commit', edit({}, { project: pinOf({ startCommit: 'b'.repeat(40) }) }), none],
    ['the setup command', edit({}, { project: pinOf({ startCommit: 'b'.repeat(40), setupCmd: 'npm ci' }) }), none],
    ['another project', edit({}, { project: pinOf({ key: 'till-0a1b2c3d', startCommit: 'b'.repeat(40), setupCmd: 'npm ci' }) }), none],
    ['real connectors', () => { connectors = 'real'; }, none],
    ['a real engine in place of the mock, or the other way', () => { mock = true; }, none],
    ['the draft, not the saved version', () => saveDraft({ reviewScope: 'all' }), ['a']],
    ['the text of an agent', () => updateAgent(AGENT.key, { markdown: '# Briefer\n\nBe brief.\n' }), none],
    ['the source of a script', () => updateScript(SCRIPT.key, { source: 'export default async () => ({ log: "x" });\n' }), none],
    ['tries that were stopped', async () => { for (const t of (await compare()).tries) store.updateTry(t.id, { status: 'stopped' }); }, none],
  ].map(([name, change, taken]) => ({ name, run: async () => {
    await change();
    assert.deepEqual((await compare()).taken, taken, 'after the change');
    assert.deepEqual((await compare()).taken, both, 'tried once with it');
  } })));

  let ran = 0;
  const command = { kind: 'command', cmd: 'npm test', timeoutMin: 5, metWhen: 'breaks-nothing' };
  const beforeOf = async (over, pin) => {
    const ex = store.updateExample(WF, id, { checks: [{ ...command, ...over }] }, { project: pinOf(pin) });
    const n = ran;
    const r = await beforeRun(beforeSpecOf(ex, ex.checks[0]), { clone: async () => {}, run: async () => { ran += 1; return { ok: true, exitCode: 0, ms: 1, tail: '' }; } });
    assert.equal(r.ran, true, r.text);
    return [r.cached, ran > n];
  };
  for (const [over, pin] of [[{}, {}], [{ cmd: 'npm run check' }, {}], [{ timeoutMin: 10 }, {}], [{}, { key: 'till-0a1b2c3d' }], [{}, { startCommit: 'c'.repeat(40) }], [{}, { setupCmd: 'npm ci' }]]) {
    assert.deepEqual([await beforeOf(over, pin), await beforeOf(over, pin)], [[false, true], [true, false]], `the command before the change: ${JSON.stringify([over, pin])}`);
  }

  let asked = [];
  const judge = createCriteriaJudge({ subjectOf: async () => 'text', contextOf: () => '', book: () => {}, budget: () => null,
    judgeCriterion: async ({ criterion, model }) => { asked.push([criterion, model]); return { met: true, reason: 'r', proof: 'text', proofFound: true, costUsd: 0, ms: 1 }; } });
  store.updateExample(WF, id, { checks: [] }, { project: null });
  const [t] = (await compare()).tries;
  const [format, reader] = ['It names the export format', 'It names who reads it'];
  for (const [criteria, model, want] of [[[format], 'judge-one', [format]], [[format], 'judge-one', []], [[format, reader], 'judge-one', [reader]], [[format, reader], 'judge-two', [format, reader]]]) {
    asked = [];
    await judge.judgeTry(store.updateExample(WF, id, { criteria: criteria.map((text) => ({ text })), judge: { model } }), t);
    assert.deepEqual(asked, want.map((text) => [text, model]), `the verdicts of ${criteria.join(' and ')} by ${model}`);
  }
});
