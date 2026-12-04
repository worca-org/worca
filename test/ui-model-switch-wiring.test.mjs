// test/ui-model-switch-wiring.test.mjs — a running or paused run's "Models" button + panel on both detail
// screens (live #running/<runId>, saved #history/<key>/<id>), with the two /api/pipelines/:id/models routes stubbed.
// One boot of the app for the file (test/helpers/shared-app-boot.mjs): each test has its own run and pipeline ids,
// because the app's run list outlives the reset between tests.
import { test, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { useSharedApp } from './helpers/shared-app-boot.mjs';

const app = useSharedApp({ before, beforeEach, after });
const PROJECT = '/tmp/proj';

const PAYLOAD = {
  pipelineId: 'p1', title: 't', runDefault: '', pauseReason: 'error', pauseDetail: 'out of usage credits',
  models: [
    { id: 'claude-fable-5-1', label: 'Fable 5.1', efforts: ['medium', 'high', 'xhigh', 'max'] },
    { id: 'claude-opus-5-5', label: 'Opus 5.5', efforts: ['medium', 'high', 'xhigh', 'max'] },
  ],
  efforts: ['medium', 'high', 'xhigh', 'max'],
  subagentModels: ['sonnet', 'opus', 'fable', 'auto', 'inherit'],
  subagentEfforts: ['medium', 'high', 'xhigh', 'max'],
  stages: [
    { nodeId: 'n_plan', key: 'planner', label: 'Planner', state: 'completed', switchable: false, model: '', effort: '', subagentModel: '', subagentEffort: '', fanOut: true },
    { nodeId: 'n_refine', key: 'refiner', label: 'Refiner', state: 'paused', switchable: true, model: 'claude-fable-5-1', effort: 'xhigh', subagentModel: '', subagentEffort: '', fanOut: true },
  ],
};

/** Reset the shared app for one scenario. `history`: the status of a saved record of this pipeline (#history/k/<pid>). */
async function bootLive({ history = null, payload = PAYLOAD, postReply = null } = {}) {
  const pid = app.uid('p');
  const historyRow = history ? { id: pid, title: 't', status: history, projectKey: 'k' } : null;
  const ok = (body) => Promise.resolve({ ok: true, status: 200, json: async () => body });
  await app.fresh({ fetchHandler: (u, opts) => {
    if (u.includes(`/api/pipelines/${pid}/models`)) {
      if (opts?.method === 'POST') {
        return Promise.resolve({
          ok: postReply?.status ? postReply.status < 400 : true,
          status: postReply?.status ?? 200,
          json: async () => postReply?.body ?? { ok: true, changed: [{ nodeId: 'n_refine' }], skipped: [], stepper: null, warnings: [] },
        });
      }
      return ok({ ...payload, pipelineId: pid });
    }
    if (historyRow && u.endsWith(`/api/history/k/${pid}`)) {
      return ok({ state: { id: pid, title: historyRow.title, status: historyRow.status, steps: [] } });
    }
    if (historyRow && u.endsWith('/api/history')) return ok({ pipelines: [historyRow], live: [] });
    if (u.includes('/api/resume')) return ok({ ok: true, runId: app.uid('r-new'), pipelineId: pid });
    if (u.includes('/api/projects')) return ok({ projects: [{ name: 'proj', path: PROJECT, exists: true }] });
    return null;
  } });
  const settle = (n = 5) => app.settle(n);
  const posts = () => app.calls.filter((c) => c.url.includes(`/api/pipelines/${pid}/models`) && c.opts?.method === 'POST');
  return { window: app.window, go: app.go, settle, fetchCalls: app.calls, recv: app.recv, pid, rid: app.uid('r'), posts };
}

test('a paused live run shows "Models"; Save & resume posts the switch, then resumes', async () => {
  const { window, go, settle, fetchCalls, pid, rid, posts } = await bootLive();
  const { upsertRun, onState } = window.__np;
  const r = upsertRun({ runId: rid, title: 't', projectDir: PROJECT, status: 'running' });
  onState(r, { status: 'running', id: pid });
  onState(r, { status: 'paused' });
  go(`running/${rid}`); await settle();
  const btn = window.document.querySelector('#run-detail .rd-models');
  assert.equal(btn.hidden, false, 'paused → Models offered');
  btn.click(); await settle();
  const host = window.document.querySelector('#run-detail .rd-model-switch');
  assert.equal(host.hidden, false);
  const sel = host.querySelector('tr[data-node="n_refine"] select[data-field="model"]');
  sel.value = 'claude-opus-5-5'; sel.dispatchEvent(new window.Event('change'));
  host.querySelector('.msw-save-resume').click(); await settle();
  assert.deepEqual(JSON.parse(posts()[0].opts.body), { changes: { n_refine: { model: 'claude-opus-5-5', effort: 'xhigh' } } });
  assert.ok(fetchCalls.some((c) => c.url.includes('/api/resume')), 'Save & resume chains into the normal resume');
});

test('a running run offers "Models" with Save only; pausing hides it and closes the panel', async () => {
  const RUN = { ...PAYLOAD, status: 'running', stages: PAYLOAD.stages.map((s) => ({ ...s, state: s.switchable ? 'pending' : 'running' })) };
  const { window, go, settle, fetchCalls, pid, rid, posts } = await bootLive({ payload: RUN });
  const { upsertRun, onState } = window.__np;
  const r = upsertRun({ runId: rid, title: 't', projectDir: PROJECT, status: 'running' });
  onState(r, { status: 'running', id: pid });
  go(`running/${rid}`); await settle();
  const btn = window.document.querySelector('#run-detail .rd-models');
  assert.equal(btn.hidden, false, 'running → Models offered');
  btn.click(); await settle();
  const host = window.document.querySelector('#run-detail .rd-model-switch');
  assert.equal(host.hidden, false, 'the click opens the panel');
  assert.equal(host.querySelector('.msw-save-resume'), null);
  const sel = host.querySelector('tr[data-node="n_refine"] select[data-field="model"]');
  sel.value = 'claude-opus-5-5'; sel.dispatchEvent(new window.Event('change'));
  host.querySelector('.msw-save').click(); await settle();
  assert.deepEqual(JSON.parse(posts()[0].opts.body), { changes: { n_refine: { model: 'claude-opus-5-5', effort: 'xhigh' } } });
  assert.equal(host.hidden, true, 'saved → closed');
  assert.ok(!fetchCalls.some((c) => c.url.includes('/api/resume')), 'nothing to resume');
  btn.click(); await settle();
  assert.equal(host.hidden, false, 'reopened');
  // onState only mutates `r`; the screen repaints on the WS frame (renderRunningView → repaintRunDetail).
  onState(r, { status: 'pausing' }); window.__np.repaintRunDetail(r); await settle();
  assert.equal(btn.hidden, true); assert.equal(host.hidden, true, 'running → pausing closes the panel');
});

// Archive lets a paused pipeline through and the server EVICTS its lingering entry (dropParkedEntries); the
// pipelines-changed frame names it (removedRunIds). The tab drops its copy, and an open run page for it leaves
// instead of offering a Models the server would answer 409 ARCHIVED to.
test('an archived paused run offers no "Models": the eviction frame drops the entry and leaves its open run page', async () => {
  const { window, go, settle, recv, pid, rid } = await bootLive();
  const { upsertRun, onState } = window.__np;
  const r = upsertRun({ runId: rid, title: 't', projectDir: PROJECT, status: 'running' });
  onState(r, { status: 'running', id: pid });
  onState(r, { status: 'paused' });
  go(`running/${rid}`); await settle();
  const btn = window.document.querySelector('#run-detail .rd-models');
  assert.equal(btn.hidden, false, 'paused → Models offered');
  btn.click(); await settle();
  const host = window.document.querySelector('#run-detail .rd-model-switch');
  assert.equal(host.hidden, false, 'the panel is open');
  recv({ type: 'pipelines-changed', action: 'deleted', removedRunIds: [rid] }); await settle();
  assert.equal(window.__np.getRun(rid), undefined, 'the tab dropped its copy');
  assert.equal(window.document.querySelector('#run-shell').classList.contains('detail-open'), false, 'the run page for an evicted run is left');
  recv({ type: 'pipelines-changed', action: 'deleted', removedRunIds: ['r-gone'] }); await settle();
  assert.equal(window.__np.getRun('r-gone'), undefined, 'an eviction never materializes a run');
});

test('a 202 (the owner has not answered) closes the panel without an error', async () => {
  const RUN = { ...PAYLOAD, status: 'running' };
  const { window, go, settle, pid, rid } = await bootLive({ payload: RUN, postReply: { status: 202, body: { ok: false, outcome: 'enqueued' } } });
  const { upsertRun, onState } = window.__np;
  const r = upsertRun({ runId: rid, title: 't', projectDir: PROJECT, status: 'running' });
  onState(r, { status: 'running', id: pid });
  go(`running/${rid}`); await settle();
  window.document.querySelector('#run-detail .rd-models').click(); await settle();
  const host = window.document.querySelector('#run-detail .rd-model-switch');
  const sel = host.querySelector('tr[data-node="n_refine"] select[data-field="model"]');
  sel.value = 'claude-opus-5-5'; sel.dispatchEvent(new window.Event('change'));
  host.querySelector('.msw-save').click(); await settle();
  assert.equal(host.hidden, true);
  // The 202 branch's own toast: without these lines the test also passes with the branch deleted
  // (switchNotice tolerates a missing `changed`, so the normal path closes the panel too).
  const toast = window.document.querySelector(`.toast[data-key="msw-${pid}"]`);
  assert.ok(toast?.classList.contains('info'), 'an info toast, not the "Switched" one');
  assert.match(toast.querySelector('.tt').textContent, /has not confirmed it yet/);
});

test('a host last opened for a paused run does not close a running run\'s panel while it loads', async () => {
  const RUN = { ...PAYLOAD, status: 'running' };
  const { window, go, settle, pid, rid } = await bootLive({ payload: RUN });
  const { upsertRun, onState } = window.__np;
  const r = upsertRun({ runId: rid, title: 't', projectDir: PROJECT, status: 'running' });
  onState(r, { status: 'running', id: pid });
  go(`running/${rid}`); await settle();
  const host = window.document.querySelector('#run-detail .rd-model-switch');
  host.dataset.mode = 'paused';   // what an earlier paused-run panel left on the shared host
  window.document.querySelector('#run-detail .rd-models').click();
  window.__np.repaintRunDetail(r);   // a run frame lands while "Loading models…" shows
  await settle();
  assert.equal(host.hidden, false, 'still open');
  assert.equal(host.dataset.mode, 'running');
  assert.ok(host.querySelector('.msw-save'), 'the panel rendered into a visible host');
});

test('the saved screen offers "Models" for a running record (another process drives it)', async () => {
  const { window, go, settle, pid } = await bootLive({ history: 'running', payload: { ...PAYLOAD, status: 'running' } });
  go('history'); await settle();
  go(`history/k/${pid}`); await settle();
  assert.equal(window.document.querySelector('#hist-detail .hd-models').hidden, false);
});

test('onState adopts a model-only manifest change', async () => {
  const { window, rid } = await bootLive();
  const { upsertRun, onState } = window.__np;
  const r = upsertRun({ runId: rid, title: 't', projectDir: PROJECT, status: 'paused' });
  const m1 = { version: 2, graph: { nodes: [{ id: 'n_a', kind: 'agent', model: 'claude-fable-5-1' }], wires: [] }, steps: [{ kind: 'agents', nodes: [{ id: 'n_a' }] }] };
  const m2 = structuredClone(m1); m2.graph.nodes[0].model = 'claude-opus-5-5';
  onState(r, { stepper: m1 }); onState(r, { stepper: m2 });
  assert.equal(r.stepper.graph.nodes[0].model, 'claude-opus-5-5');
});

test('the saved screen offers "Models" for a paused record only; Save & resume posts then resumes', async () => {
  const { window, go, settle, fetchCalls, pid, posts } = await bootLive({ history: 'paused' });
  go('history'); await settle();
  go(`history/k/${pid}`); await settle();
  const btn = window.document.querySelector('#hist-detail .hd-models');
  assert.equal(btn.hidden, false, 'paused → Models offered');
  btn.click(); await settle();
  const host = window.document.querySelector('#hist-detail .hd-model-switch');
  assert.equal(host.hidden, false);
  const sel = host.querySelector('tr[data-node="n_refine"] select[data-field="model"]');
  sel.value = 'claude-opus-5-5'; sel.dispatchEvent(new window.Event('change'));
  host.querySelector('.msw-save-resume').click(); await settle(8);
  assert.deepEqual(JSON.parse(posts()[0].opts.body), { changes: { n_refine: { model: 'claude-opus-5-5', effort: 'xhigh' } } });
  assert.ok(fetchCalls.some((c) => c.url.includes('/api/resume')), 'Save & resume chains into resume');
});

test('the saved screen hides "Models" for an interrupted record', async () => {
  const { window, go, settle, pid } = await bootLive({ history: 'interrupted' });
  go('history'); await settle();
  go(`history/k/${pid}`); await settle();
  assert.equal(window.document.querySelector('#hist-detail .hd-models').hidden, true);
  const b = await bootLive({ history: 'pausing' });
  b.go('history'); await b.settle();
  b.go(`history/k/${b.pid}`); await b.settle();
  assert.equal(b.window.document.querySelector('#hist-detail .hd-models').hidden, true, 'pausing → hidden');
});
