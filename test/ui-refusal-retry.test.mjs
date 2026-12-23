// test/ui-refusal-retry.test.mjs — a start, a resume or a scan the server refuses with a question: each caller asks its
// own refusals in its own order, sends the same body again with what the person allowed, and after Cancel is left as
// before. The rows drive the real app; the helper itself is pinned at the end.
import { test, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { cardAlertOf, lastToast } from './helpers/feedback.mjs';
import { checkRows } from './helpers/rows.mjs';
import { useSharedApp } from './helpers/shared-app-boot.mjs';
import { UNREACHABLE_DETAIL } from '../ui/public/action-errors.mjs';
import { postJson, postWithAsks } from '../ui/public/runs/refusal-retry.mjs';
import { engineLabel } from '../src/shared/engine-switch.mjs';

const PROJECTS = [{ name: 'svc', path: '/a/svc', exists: true, key: 'svc-00000001' }, { name: 'web', path: '/a/web', exists: true, key: 'web-00000002' },
  { name: 'api', path: '/a/api', exists: true, key: 'api-00000003' }];
const WS = { id: 'wks-a1a1a1a1a1a1000001', name: 'Alpha WS', description: '# Alpha', projectPaths: ['/a/svc', '/a/web'],
  projectKeys: ['svc-00000001', 'web-00000002'], exists: [true, true], scanModels: null, createdAt: '2026-09-01T10:00:00.000Z', updatedAt: '2026-09-18T10:00:00.000Z' };
const PICKED = { scanModel: 'claude-sonnet-5', scanEffort: 'medium', agentModel: 'sonnet', agentEffort: 'medium' };
const CATALOG = [{ id: 'claude-sonnet-5', label: 'Sonnet 5', efforts: ['medium', 'high'], harnesses: ['claude'] }];
const LOST = 'lost';
const CUT = 'cut';   // an ok answer whose body breaks off

// What each POST answers, in order: `[status, body]`, or LOST for a connection that drops. Empty = the good answer.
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
      if (next === LOST) return Promise.reject(new TypeError('Failed to fetch'));
      if (next === CUT) return Promise.resolve({ ok: true, status: 200, json: async () => { throw new SyntaxError('Unexpected end of JSON input'); } });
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
const title = () => $('confirm-title').textContent;
const syncAsk = () => app.document.querySelector('.sync-modal');
const toasts = () => $('toasts').textContent;
/** The open question's answer: a typed reason or a ticked consent, then the button that goes on. */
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

// The refusals a resume asks about, in the order it asks.
const TEAM_CAP = [403, { error: 'over the team cap', code: 'team_pipeline', needsPolicyOverride: true, policy: {} }];
const BASE = [409, { error: 'the base moved', code: 'base-moved', members: [{ base: 'dev', remote: 'origin', movedBy: 2 }] }];
const ENGINE = [409, { error: 'engine codex: a rule it cannot enforce', code: 'engine-refused', overridable: true, engine: 'codex' }];
const COST = [403, { error: 'pipeline cost limit reached', needsOverride: true, budget: {} }];
const RESUME_ASKS = [
  { name: 'the team cap', refusal: TEAM_CAP, title: 'Continue past the team cap?', answer: { reason: 'hotfix' },
    patch: { pastTeamCap: true, policyReason: 'hotfix' }, label: 'Resuming…', cancelled: 'over the team cap' },
  { name: 'a base that moved', refusal: BASE, title: 'The base branch changed', patch: { baseAck: true }, label: 'Resume' },
  { name: 'an engine that cannot enforce the rules', refusal: ENGINE, title: `Not resumed on ${engineLabel('codex')}`, answer: { tick: true },
    patch: { allowUnguardedEngine: true }, label: 'Resume' },
  { name: 'the run\'s own cost limit', refusal: COST, title: 'Continue without cap?', patch: { ignoreCostCap: true }, label: 'Resume', focusBack: true },
];

/** A paused run and a Resume button for it. `held`: this tab has the run; otherwise it knows the saved run only. */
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
const labelOf = (btn) => btn.textContent.trim();
/** What the lists say of a paused run while and after its Resume was refused. */
const staysPaused = (runId) => assert.equal(np().getRun(runId).resumePending, false, 'nothing is resuming: the lists say Paused');
const givenBack = (btn) => assert.deepEqual([btn.disabled, labelOf(btn)], [false, 'Resume'], 'the button is the person\'s again');

test('a refused resume asks once and sends the same body again with the answer', async () => {
  await checkRows(RESUME_ASKS.flatMap((ask) => forBoth(ask.name, async (held) => {
    box.answers = [ask.refusal];
    const { btn, press, pipelineId, runId } = await resumable(held);
    await press();
    assert.equal(title(), ask.title);
    if (held) staysPaused(runId);
    assert.deepEqual([btn.disabled, labelOf(btn), btn.dataset.resumeState], [true, ask.label, held ? undefined : 'busy'], 'the button waits for the answer');
    await yes(ask.answer);
    assert.deepEqual(box.sent, [{ pipelineId, baseCheck: true }, { pipelineId, baseCheck: true, ...ask.patch }]);
    assert.equal(asking(), false);
    assert.equal(toasts().includes('Could not resume'), false);
    btn.remove();
  })));
});

test('Cancel on a refused resume sends nothing more and gives the button back', async () => {
  await checkRows(RESUME_ASKS.flatMap((ask) => forBoth(ask.name, async (held) => {
    box.answers = [ask.refusal];
    const { btn, press, runId } = await resumable(held);
    await press();
    await cancel();
    assert.equal(box.sent.length, 1);
    givenBack(btn);
    // The team cap is the one question whose Cancel still says why the run did not resume.
    assert.equal(lastToast(app.document)?.detail ?? null, ask.cancelled ?? null);
    assert.equal(btn.dataset.resumeState, !held && ask.cancelled ? 'error' : undefined);
    assert.equal(app.document.activeElement === btn, !!ask.focusBack);
    if (held) { assert.equal(np().getRun(runId).status, 'paused'); staysPaused(runId); }
    btn.remove();
  })));
});

test('a resume refused for one reason after another asks each in turn and keeps what was allowed', async () => {
  await checkRows([
    ...forBoth('all four in one press', async (held) => {
      box.answers = RESUME_ASKS.map((ask) => ask.refusal);
      const { btn, press } = await resumable(held);
      await press();
      const allowed = {};
      for (const ask of RESUME_ASKS) {
        assert.equal(title(), ask.title);
        await yes(ask.answer);
        Object.assign(allowed, ask.patch);
        const { pipelineId: _id, baseCheck: _check, ...sent } = box.sent.at(-1);
        assert.deepEqual(sent, allowed);
      }
      assert.equal(box.sent.length, 5);
      btn.remove();
    }),
    ...forBoth('in any order, and a team cap that then wants a reason asks again', async (held) => {
      box.answers = [ENGINE, TEAM_CAP, [403, { ...TEAM_CAP[1], code: 'reason_required' }]];
      const { btn, press } = await resumable(held);
      await press();
      await yes({ tick: true });
      await yes();
      assert.match($('confirm-fields').textContent, /Reason \(required/);
      await yes({ reason: 'agreed' });
      assert.deepEqual([box.sent.length, box.sent.at(-1).allowUnguardedEngine, box.sent.at(-1).policyReason], [4, true, 'agreed']);
      btn.remove();
    }),
    ...forBoth('an engine that still refuses after the consent is not asked about again', async (held) => {
      box.answers = [ENGINE, ENGINE];
      const { btn, press } = await resumable(held);
      await press();
      await yes({ tick: true });
      assert.deepEqual([box.sent.length, asking(), toasts()], [2, false, '']);
      givenBack(btn);
      btn.remove();
    }),
    ...forBoth('a connection lost on the second send says so, and Retry keeps what was allowed', async (held) => {
      box.answers = [TEAM_CAP, LOST];
      const { btn, press } = await resumable(held);
      await press();
      await yes({ reason: 'hotfix' });
      givenBack(btn);
      assert.deepEqual([lastToast(app.document).title, lastToast(app.document).detail], ['No answer from Worca', UNREACHABLE_DETAIL]);
      app.document.querySelector('#toasts .toast-act').click();
      await app.settle(10);
      assert.deepEqual([box.sent.length, box.sent[2]], [3, box.sent[1]]);
      btn.remove();
    }),
    row('a paused run this tab holds: a run that runs again while the question is open is not sent again', async () => {
      box.answers = [BASE];
      const { btn, press, runId, pipelineId } = await resumable(true);
      await press();
      np().onState(np().getRun(runId), { status: 'running', id: pipelineId });
      await yes();
      assert.equal(box.sent.length, 1);
      givenBack(btn);
      btn.remove();
    }),
  ]);
});

test('a saved run that already finished is told so by its row, not by an error', async () => {
  await checkRows([['a refusal', [400]], ['a refusal of the server\'s second check', [409]], ['a finished run after a question', [409], BASE]].map(([name, [status], ask]) => row(name, async () => {
    box.answers = [...(ask ? [ask] : []), [status, { error: 'pipeline is "done", not resumable' }]];
    const { btn, press } = await resumable(false);
    await press();
    if (ask) await yes();
    givenBack(btn);
    assert.deepEqual([toasts(), btn.title, btn.dataset.resumeState], ['', '', undefined]);
    assert.ok(app.calls.some((c) => c.url === '/api/history'), 'History is read again');
    btn.remove();
  })));
});

// The New run form.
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
      assert.match(title(), /^Continue past the team's total cap this week\?$/);
      assert.equal($('start-btn').disabled, true, 'Start waits for the answer');
      await yes({ reason: 'hotfix' });
      assert.deepEqual(box.sent[1], { ...box.sent[0], pastTeamCap: true, policyReason: 'hotfix' });
      assert.equal(box.sent.length, 2);
    }),
    row('the team total, cancelled: the form says why', async () => {
      box.answers = [ACK];
      await fillForm(); await start(); await cancel();
      assert.deepEqual([box.sent.length, formAlert()], [1, { title: 'Run not started', detail: 'over the team total' }]);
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
      assert.equal(title(), 'A feature is already running');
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
        assert.deepEqual([box.sent.length, lastToast(app.document).title, formAlert()], [1, 'Start cancelled', null]);
        formReady();
      })),
  ]);
});

const NO_ANSWER = { title: 'No answer from Worca', detail: UNREACHABLE_DETAIL };

test('a start without an answer says so, and never that nothing was started', async () => {
  await checkRows([
    ['the first send', [LOST]],
    ['the send after a question', [ACK, LOST]],
    ['an answer that breaks off', [CUT]],
  ].map(([name, answers]) => row(name, async () => {
    box.answers = [...answers];
    await fillForm(); await start();
    if (answers.length > 1) await yes();
    assert.deepEqual([box.sent.length, formAlert()], [answers.length, NO_ANSWER]);
    formReady();
    assert.equal($('prompt').value, 'Do the thing', 'the form keeps the task');
  })));
});

test('a resume put off until later: a refusal keeps the server\'s words, a lost answer says so', async () => {
  const REFUSED = [409, { error: 'a resume is already scheduled' }];
  const told = { [LOST]: NO_ANSWER, refused: { title: 'Could not schedule the resume', detail: REFUSED[1].error } };
  /** The page of a run a usage limit paused. */
  const limited = async () => {
    const runId = app.uid('limited-');
    const run = { runId, pipelineId: app.uid('pl-'), title: 'Fix login', projectDir: '/a/svc', kind: 'run', startedAt: '2026-01-01T00:00:00Z' };
    app.recv({ type: 'hello', bootId: app.uid('b'), runs: [{ ...run, status: 'running' }] });
    app.go(`running/${runId}`);
    await app.settle(8);
    app.recv({ type: 'done', runId, status: 'paused', reason: 'usage_limit', limitEngine: 'claude', limitResetAt: new Date(Date.now() + 7_200_000).toISOString() });
    await app.settle(8);
    return app.document.querySelector('#run-detail');
  };
  const WAYS = {
    'after the limit': async (page) => {
      page.querySelector('.limit-resume').click();
      await app.settle(8);
      return page.querySelector('.limit-resume');
    },
    'at a time': async (page) => {
      page.querySelector('.rd-resume-more').click();
      page.querySelector('.rd-resume-at').click();
      await app.settle(8);
      $('schedule-modal').querySelector('.sched-ok').click();
      await app.settle(8);
      return page.querySelector('.rd-resume-more');
    },
  };
  await checkRows(Object.entries(WAYS).flatMap(([way, press]) => ['refused', LOST].map((how) => row(`${way}, ${how}`, async () => {
    box.answers = [how === LOST ? LOST : REFUSED];
    const btn = await press(await limited());
    assert.equal(box.sent.length, 1);
    const toast = lastToast(app.document);
    assert.deepEqual({ title: toast.title, detail: toast.detail }, told[how]);
    assert.equal(btn.disabled, false, 'it can be pressed again');
  }))));
});

// Workspaces: a scan the engine's guardrails refuse.
const SCAN_REFUSED = [409, { code: 'engine-refused', overridable: true, error: 'engine codex: a rule it cannot enforce' }];
const MODEL_REQUIRED = [428, { code: 'SCAN_MODEL_REQUIRED', engine: 'claude', error: 'No scan model is set.' }];
const click = (node) => node.dispatchEvent(new app.window.Event('click', { bubbles: true }));
const page = () => app.document.querySelector('#ws-detail');
async function openWorkspace() {
  app.go('workspaces');
  await app.settle(5);
  app.go(`workspaces/${WS.id}`);
  await app.settle(10);
}
async function rescan() {
  await openWorkspace();
  click(page().querySelector('.ws-rescan'));
  await app.settle(10);
}
async function pickModel() {
  assert.equal($('scan-model-modal').classList.contains('hidden'), false, 'the scan model window is open');
  click($('scan-model-ok'));
  await app.settle(10);
}
/** Add projects on the workspace's page, whose automatic re-scan answers `rescan`. */
async function addMember(rescan) {
  box.rescan = rescan;
  await openWorkspace();
  click(page().querySelector('.wd-members-add'));
  await app.settle(5);
  const tick = app.document.querySelector('#plugin-modal .wd-add-row input');
  tick.checked = true;
  tick.dispatchEvent(new app.window.Event('change', { bubbles: true }));
  click([...app.document.querySelectorAll('#plugin-modal button')].find((b) => b.textContent === 'Add'));
  await app.settle(10);
}
const rescanLine = () => page().querySelector('.wd-members .wd-rescan').textContent;

test('a workspace scan the engine refuses asks for the consent beside the other questions of the press', async () => {
  const reason = () => page().querySelector('.pd-error').textContent;
  const rescanReady = () => assert.equal(page().querySelector('.ws-rescan').disabled, false);
  await checkRows([
    row('a re-scan: a missing model, then the engine', async () => {
      box.answers = [MODEL_REQUIRED, SCAN_REFUSED];
      await rescan();
      await pickModel();
      assert.equal(title(), `Not scanned on ${engineLabel('codex')}`);
      await yes({ tick: true });
      assert.deepEqual(box.sent, [{}, { models: PICKED }, { models: PICKED, allowUnguardedEngine: true }]);
    }),
    row('a re-scan: the engine, then a missing model: the model picked next is asked about anew', async () => {
      box.answers = [SCAN_REFUSED, MODEL_REQUIRED, SCAN_REFUSED];
      await rescan();
      await yes({ tick: true });
      await pickModel();
      assert.equal(title(), `Not scanned on ${engineLabel('codex')}`);
      await yes({ tick: true });
      assert.deepEqual(box.sent, [{}, { allowUnguardedEngine: true }, { models: PICKED }, { models: PICKED, allowUnguardedEngine: true }]);
    }),
    ...[['Cancel', [SCAN_REFUSED], cancel], ['a refusal after the consent', [SCAN_REFUSED, SCAN_REFUSED], () => yes({ tick: true })]].map(([how, answers, leave]) => row(`a re-scan: ${how} leaves the reason on the page`, async () => {
      box.answers = [...answers];
      await rescan();
      assert.equal(page().querySelector('.ws-rescan').disabled, true, 'Re-scan waits for the answer');
      await leave();
      assert.deepEqual([asking(), box.sent.length, reason()], [false, answers.length, SCAN_REFUSED[1].error]);
      rescanReady();
    })),
    row('a re-scan: no model picked says why it did not run', async () => {
      box.answers = [MODEL_REQUIRED];
      await rescan();
      click($('scan-model-cancel'));
      await app.settle(10);
      assert.deepEqual([box.sent.length, reason()], [1, 'Scan cancelled. Choose a scan model to run the scan.']);
      rescanReady();
    }),
    row('a re-scan whose second send is lost', async () => {
      box.answers = [SCAN_REFUSED, LOST];
      await rescan();
      await yes({ tick: true });
      assert.equal(reason(), UNREACHABLE_DETAIL);
      rescanReady();
    }),
    ...[['the engine refused the automatic re-scan', { skipped: SCAN_REFUSED[1].error, engineRefused: { overridable: true, engines: ['codex'] } }, [LOST], []],
      ['the engine refused the re-scan with the picked model', { needsModel: true }, [SCAN_REFUSED, LOST], [{ models: PICKED, autoRescan: true }]]].map(([how, answer, answers, before]) => row(`added projects: ${how}, and the send with the consent is lost`, async () => {
      box.answers = answers;
      await addMember(answer);
      if (answer.needsModel) await pickModel();
      assert.equal(title(), `Not scanned on ${engineLabel('codex')}`);
      assert.deepEqual(box.sent, before, 'an answer that already holds the refusal is asked about before anything is sent');
      await yes({ tick: true });
      assert.deepEqual(box.sent.at(-1), { ...(before[0] || { autoRescan: true }), allowUnguardedEngine: true });
      assert.ok(rescanLine().includes(UNREACHABLE_DETAIL), rescanLine());
    })),
    ...[['the wizard left while the question is open', true], ['the wizard still open', false]].map(([how, left]) => row(`a new workspace: ${how}`, async () => {
      box.answers = [SCAN_REFUSED];
      app.go('workspace-create');
      await app.settle(10);
      $('wiz-name').value = 'New WS';
      for (const cb of app.document.querySelectorAll('#wiz-projects .wiz-proj-cb')) { cb.checked = true; cb.dispatchEvent(new app.window.Event('change', { bubbles: true })); }
      click($('wiz-start-scan'));
      await app.settle(10);
      assert.equal(asking(), true);
      if (left) app.window.__ws.resetWizard();
      await yes({ tick: true });
      assert.equal(box.sent.length, left ? 1 : 2);
      if (!left) assert.deepEqual(box.sent[1], { ...box.sent[0], allowUnguardedEngine: true });
      assert.equal($('wiz-step1-hint').classList.contains('err'), false, 'the new wizard is not told about the old one');
    })),
  ]);
});

// The helper alone: `post` answers from a list and records what it was sent.
function helper(answers, handlers, extra = {}) {
  const sent = [];
  const post = async (body) => {
    sent.push(body);
    const next = answers.shift();
    if (next instanceof Error) throw next;
    return next || { ok: true, status: 200, data: { id: 'x' } };
  };
  return { sent, run: () => postWithAsks({ post, body: { a: 1 }, handlers, ...extra }) };
}
const refused = (code) => ({ ok: false, status: 409, data: { code } });
const asksFor = (code, answer, more = {}) => {
  const asked = [];
  return { asked, when: (data) => data.code === code, ask: async (data, status, sent) => { asked.push([data.code, status, sent]); return answer; }, ...more };
};

test('postWithAsks: what a question answers decides what happens to the request', async () => {
  await checkRows([
    row('a patch: sent once more, with what was allowed', async () => {
      const x = asksFor('x', { patch: { yes: true } });
      const h = helper([refused('x')], [x]);
      assert.deepEqual(await h.run(), { ok: true, status: 200, data: { id: 'x' }, sent: { a: 1, yes: true } });
      assert.deepEqual([h.sent, x.asked], [[{ a: 1 }, { a: 1, yes: true }], [['x', 409, { a: 1 }]]]);
    }),
    row('a stop: nothing more is sent, and the caller gets its word', async () => {
      const h = helper([refused('x')], [asksFor('x', { stop: 'left' })]);
      assert.deepEqual(await h.run(), { ok: false, stopped: true, value: 'left', sent: { a: 1 } });
      assert.equal(h.sent.length, 1);
    }),
    row('a decline: the next one that knows the refusal is asked, else the refusal comes back', async () => {
      const [first, second] = [asksFor('x', { decline: true }), asksFor('x', { decline: true })];
      const h = helper([refused('x')], [first, second]);
      assert.deepEqual(await h.run(), { ...refused('x'), sent: { a: 1 } });
      assert.deepEqual([first.asked.length, second.asked.length, h.sent.length], [1, 1, 1]);
    }),
    row('a refusal nobody knows comes back unasked', async () => {
      const h = helper([refused('y')], [asksFor('x', { patch: {} })]);
      assert.deepEqual(await h.run(), { ...refused('y'), sent: { a: 1 } });
    }),
    row('the same refusal is asked about again, unless it is a question for once a press', async () => {
      const often = asksFor('x', { patch: {} });
      await helper([refused('x'), refused('x')], [often]).run();
      const once = asksFor('x', { patch: {} }, { once: true });
      const h = helper([refused('x'), refused('x')], [once]);
      assert.deepEqual([(await h.run()).ok, often.asked.length, once.asked.length], [false, 2, 1]);
    }),
    row('a question for once a press is not asked after one below it', async () => {
      const [above, below] = [asksFor('x', { patch: {} }, { once: true }), asksFor('y', { patch: {} }, { once: true })];
      const h = helper([refused('y'), refused('x')], [above, below]);
      assert.deepEqual([(await h.run()).data.code, above.asked.length], ['x', 0]);
    }),
    row('an answer that never came, on the first send and after a question', async () => {
      const lost = new TypeError('Failed to fetch');
      assert.deepEqual(await helper([lost], []).run(), { ok: false, lost, sent: { a: 1 } });
      assert.deepEqual(await helper([refused('x'), lost], [asksFor('x', { patch: { yes: true } })]).run(), { ok: false, lost, sent: { a: 1, yes: true } });
    }),
    row('a refusal already in hand is asked about before the first send', async () => {
      const refusal = { status: 409, data: { code: 'x' } };
      const h = helper([], [asksFor('x', { patch: { yes: true } })], { refusal });
      assert.equal((await h.run()).ok, true);
      assert.deepEqual(h.sent, [{ a: 1, yes: true }]);
      const declined = helper([], [asksFor('x', { decline: true })], { refusal });
      const out = await declined.run();
      assert.deepEqual([out.ok, out.data === refusal.data, declined.sent.length], [false, true, 0]);
    }),
    row('beforeSend runs before every send, and a no sends nothing', async () => {
      const seen = [];
      const h = helper([refused('x')], [asksFor('x', { patch: { yes: true } })], { beforeSend: (body) => { seen.push(body); return seen.length < 2; } });
      assert.deepEqual(await h.run(), { ok: false, stopped: true, value: undefined, sent: { a: 1, yes: true } });
      assert.deepEqual([seen, h.sent.length], [[{ a: 1 }, { a: 1, yes: true }], 1]);
    }),
  ]);
});

test('postJson: the answer as it is, and an ok answer that breaks off is no answer', async (t) => {
  const answers = [{ ok: true, status: 200, json: async () => ({ id: 1 }) }, { ok: false, status: 502, json: async () => { throw new SyntaxError('no JSON'); } },
    { ok: true, status: 200, json: async () => null }, { ok: true, status: 200, json: async () => { throw new SyntaxError('no JSON'); } }];
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => { requests.push([url, init.method, init.headers['Content-Type'], init.body]); return answers.shift(); });
  assert.deepEqual(await postJson('/x', { a: 1 }), { ok: true, status: 200, data: { id: 1 } });
  assert.deepEqual(requests, [['/x', 'POST', 'application/json', '{"a":1}']]);
  assert.deepEqual(await postJson('/x', {}), { ok: false, status: 502, data: {} });
  assert.deepEqual(await postJson('/x', {}), { ok: true, status: 200, data: {} });
  await assert.rejects(postJson('/x', {}), /^Error: The answer could not be read$/);
});
