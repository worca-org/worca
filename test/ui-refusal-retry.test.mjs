import { test, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { cardAlertOf } from './helpers/feedback.mjs';
import { checkRows } from './helpers/rows.mjs';
import { useSharedApp } from './helpers/shared-app-boot.mjs';

const PROJECTS = [{ name: 'svc', path: '/a/svc', exists: true, key: 'svc-00000001' }, { name: 'web', path: '/a/web', exists: true, key: 'web-00000002' },
  { name: 'api', path: '/a/api', exists: true, key: 'api-00000003' }];
const WS = { id: 'wks-a1a1a1a1a1a1000001', name: 'Alpha WS', description: '# Alpha', projectPaths: ['/a/svc', '/a/web'],
  projectKeys: ['svc-00000001', 'web-00000002'], exists: [true, true], scanModels: null, createdAt: '2026-09-01T10:00:00.000Z', updatedAt: '2026-09-18T10:00:00.000Z' };
const PICKED = { scanModel: 'claude-sonnet-5', scanEffort: 'medium', agentModel: 'sonnet', agentEffort: 'medium' };
const CATALOG = [{ id: 'claude-sonnet-5', label: 'Sonnet 5', efforts: ['medium', 'high'], harnesses: ['claude'] }];

const box = { answers: [], sent: [], rescan: null };
const json = (status, body) => Promise.resolve({ ok: status < 300, status, json: async () => body });
const GOOD = {
  '/api/resume': () => ({ runId: app.uid('new-') }),
  '/api/run': () => ({ runId: app.uid('run-') }),
  '/api/schedules/resume': () => ({ runId: app.uid('tk-'), status: 'scheduled', scheduledFor: new Date(Date.now() + 3_600_000).toISOString() }),
  '/api/workspaces/scan': () => ({ runId: app.uid('scan-'), workspaceId: 'wks-new', title: 'Workspace scan: New', projectDir: '/a/svc', projectNames: ['svc', 'web'] }),
  [`/api/workspaces/${WS.id}/scan`]: () => ({ runId: app.uid('scan-'), workspaceId: WS.id, title: 'Workspace scan: Alpha WS', projectDir: '/a/svc', projectNames: ['svc', 'web'] }),
};

const app = useSharedApp({ before, beforeEach, after }, {
  fetchHandler: (url, opts) => {
    const path = url.split('?')[0];
    if (GOOD[path] && opts.method === 'POST') {
      box.sent.push(JSON.parse(opts.body));
      const next = box.answers.shift();
      return next ? json(...next) : json(200, GOOD[path]());
    }
    if (path === '/api/projects') return json(200, { projects: PROJECTS });
    if (path === '/api/branches') return json(200, { branches: ['main'], current: 'main' });
    if (path === '/api/history') return json(200, { pipelines: [], live: [], ghAvailable: false });
    if (path === '/api/workspaces') return json(200, { workspaces: [WS] });
    if (path === '/api/settings') return json(200, { workspaceScan: null, workspaceScanDefault: PICKED });
    if (path === '/api/config') return json(200, { config: { steps: {}, customModels: [] }, models: CATALOG, efforts: ['medium', 'high'] });
    if (path === '/api/team-metrics/scopes' || path === '/api/policy/scopes') return json(200, { projects: [], workspaces: [], scopes: {}, anyEnabled: false });
    if (path === '/api/workspaces/metrics-scan') return json(200, { members: [] });
    if (path === `/api/workspaces/${WS.id}/scan-models`) return json(200, { workspace: WS });
    if (path === `/api/workspaces/${WS.id}/members`) return json(200, { workspace: WS, clearedHomes: [], rescan: box.rescan });
    return null;
  },
});

const $ = (id) => app.document.getElementById(id);
const np = () => app.window.__np;
const asking = () => !$('confirm-modal').classList.contains('hidden');
const syncAsk = () => app.document.querySelector('.sync-modal');
async function yes({ reason, tick = false } = {}) {
  assert.equal(asking(), true, 'a question is open');
  if (reason) {
    const input = $('confirm-fields').querySelector('input');
    input.value = reason;
    input.dispatchEvent(new app.window.Event('input', { bubbles: true }));
  }
  if (tick) $('confirm-checkbox').checked = true;
  $('confirm-ok').click();
  await app.settle(10);
}
async function cancel() {
  assert.equal(asking(), true, 'a question is open');
  $('confirm-cancel').click();
  await app.settle(10);
}
const row = (name, run) => ({ name, run: async () => {
  box.answers = []; box.sent = []; box.rescan = null;
  $('toasts').replaceChildren();
  try { await run(); } finally { if (asking()) await cancel(); }
} });

const TEAM_CAP = [403, { error: 'over the team cap', code: 'team_pipeline', needsPolicyOverride: true, policy: {} }];
const BASE = [409, { error: 'the base moved', code: 'base-moved', members: [{ base: 'dev', remote: 'origin', movedBy: 2 }] }];
const ENGINE = [409, { error: 'engine codex: a rule it cannot enforce', code: 'engine-refused', overridable: true, engine: 'codex' }];
const COST = [403, { error: 'pipeline cost limit reached', needsOverride: true, budget: {} }];
const RESUME_ASKS = [
  { name: 'the team cap', refusal: TEAM_CAP, answer: { reason: 'hotfix' }, patch: { pastTeamCap: true, policyReason: 'hotfix' } },
  { name: 'a base that moved', refusal: BASE, patch: { baseAck: true } },
  { name: 'an engine that cannot enforce the rules', refusal: ENGINE, answer: { tick: true }, patch: { allowUnguardedEngine: true } },
  { name: 'the run\'s own cost limit', refusal: COST, patch: { ignoreCostCap: true } },
];

async function resumable(held) {
  const runId = app.uid('paused-');
  const pipelineId = app.uid('pl-');
  if (held) {
    app.recv({ type: 'hello', bootId: app.uid('b'), runs: [{ runId, pipelineId, title: 'Fix login', projectDir: '/a/svc', status: 'paused', kind: 'run', startedAt: '2026-01-01T00:00:00Z' }] });
    await app.settle(3);
  }
  const btn = app.document.createElement('button');
  btn.textContent = 'Resume';
  app.document.body.append(btn);
  const press = async () => {
    void np().chatRunControls.resume(held ? { runId, pipelineId } : { pipelineId, title: 'Fix login', projectDir: '/a/svc', status: 'paused' }, btn);
    await app.settle(10);
  };
  return { runId, pipelineId, btn, press };
}
const CALLERS = [['a paused run this tab holds', true], ['a saved run', false]];
const forBoth = (name, run) => CALLERS.map(([who, held]) => row(`${who}: ${name}`, () => run(held)));
const staysPaused = (runId) => assert.equal(np().getRun(runId).resumePending, false, 'nothing is resuming: the lists say Paused');

test('a refused resume asks once and sends the same body again with the answer', async () => {
  await checkRows(RESUME_ASKS.flatMap((ask) => forBoth(ask.name, async (held) => {
    box.answers = [ask.refusal];
    const { btn, press, pipelineId, runId } = await resumable(held);
    await press();
    if (held) staysPaused(runId);
    assert.equal(btn.disabled, true, 'the button waits for the answer');
    await yes(ask.answer);
    assert.deepEqual(box.sent, [{ pipelineId, baseCheck: true }, { pipelineId, baseCheck: true, ...ask.patch }]);
    assert.equal(asking(), false);
    btn.remove();
  })));
});

const RUNNING = [409, { code: 'RUN_IN_PROGRESS', error: 'FEAT-7 is already running.' }];
const DIVERGED = [409, { code: 'sync-diverged', error: 'dev diverged', options: ['origin', 'cancel'], members: [{ projectKey: 'svc', base: 'dev', remote: 'origin', ahead: 1, behind: 2 }] }];
const ACK = [409, { error: 'over the team total', code: 'team_total', needsPolicyAck: true, policy: { window: 'week' } }];
const syncButton = (label) => [...syncAsk().querySelectorAll('button')].find((b) => b.textContent === label);
async function fillForm() {
  app.go('runs');
  await app.settle(3);
  app.go('new');
  await app.settle(5);
  $('projectSelect').value = '/a/svc';
  $('projectSelect').dispatchEvent(new app.window.Event('change', { bubbles: true }));
  await app.settle(5);
  $('prompt').value = 'Do the thing';
}
async function start() {
  $('run-form').dispatchEvent(new app.window.Event('submit', { bubbles: true, cancelable: true }));
  await app.settle(10);
}
const formAlert = () => cardAlertOf($('run-form'));
const formReady = () => assert.deepEqual([$('start-btn').disabled, $('start-more').disabled], [false, false], 'both Start buttons work again');

test('a refused start asks once per press and keeps the form after Cancel', async () => {
  await checkRows([
    row('the team total, allowed', async () => {
      box.answers = [ACK];
      await fillForm(); await start();
      assert.equal($('start-btn').disabled, true, 'Start waits for the answer');
      await yes({ reason: 'hotfix' });
      assert.deepEqual(box.sent[1], { ...box.sent[0], pastTeamCap: true, policyReason: 'hotfix' });
      assert.equal(box.sent.length, 2);
    }),
    row('the team total, cancelled: the form says why', async () => {
      box.answers = [ACK];
      await fillForm(); await start(); await cancel();
      assert.equal($('prompt').value, 'Do the thing');
      assert.deepEqual([box.sent.length, formAlert()?.detail], [1, 'over the team total']);
      formReady();
    }),
    row('a reason still missing after the answer is not asked for twice', async () => {
      const missing = [403, { error: 'a reason is required', code: 'reason_required', policy: {} }];
      box.answers = [ACK, missing];
      await fillForm(); await start(); await yes();
      assert.deepEqual([box.sent.length, asking(), formAlert()?.detail], [2, false, 'a reason is required']);
      formReady();
    }),
    row('all three in one press, in order', async () => {
      box.answers = [ACK, RUNNING, DIVERGED];
      await fillForm(); await start();
      await yes();
      await yes();
      syncButton('Start from origin/dev').click();
      await app.settle(10);
      assert.deepEqual(box.sent, [box.sent[0], { ...box.sent[0], pastTeamCap: true }, { ...box.sent[0], pastTeamCap: true, confirmAttachedRunning: true },
        { ...box.sent[0], pastTeamCap: true, confirmAttachedRunning: true, syncPolicy: 'origin' }]);
    }),
    row('a refusal whose turn has passed is not asked about', async () => {
      box.answers = [DIVERGED, RUNNING];
      await fillForm(); await start();
      syncButton('Start from origin/dev').click();
      await app.settle(10);
      assert.deepEqual([box.sent.length, asking(), formAlert()?.detail], [2, false, 'FEAT-7 is already running.']);
      formReady();
    }),
    ...[['a feature already running', RUNNING, cancel], ['a base that diverged', DIVERGED, async () => { syncButton('Cancel').click(); await app.settle(10); }]]
      .map(([name, refusal, leave]) => row(`${name}, cancelled`, async () => {
        box.answers = [refusal];
        await fillForm(); await start(); await leave();
        assert.equal(box.sent.length, 1);
        assert.equal($('prompt').value, 'Do the thing');
        formReady();
      })),
  ]);
});

