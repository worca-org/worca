import { test } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { held } from './helpers/fake-host.mjs';
import { openTypedForm } from './helpers/popups.mjs';

const settle = async () => { for (let i = 0; i < 30; i += 1) await new Promise((r) => setImmediate(r)); };
const B = '/api/workflows/wf_a/tests';
const overview = { workflowId: 'wf_a', name: 'Brief writer', ctx: { liveVersionNo: 1, latestVersionNo: 1 },
  columns: [{ use: 1, label: 'v1 · the team uses it' }, { use: 'draft', label: 'v2 draft · yours' }],
  examples: [{ id: 1, name: 'Bulk invoice export', hasRequest: true, files: [], fromAt: null, note: null, tries: 0, basics: 2, checks: 0,
    cells: {} }], running: null, latest: null, pastRuns: [] };
const example = { id: 1, name: 'Bulk invoice export', request: 'Write the brief.', files: [], answers: [], basics: { minWords: null, maxWords: null },
  checks: [], criteria: [], judge: null, project: null, liked: null };

function harness({ more = {} } = {}) {
  const w = new JSDOM('<!doctype html><html data-flags="workflowTests"><body><div id="wfv-tests"></div></body></html>', { url: 'http://localhost/#workflows/wf_a/tests' }).window;
  globalThis.document = w.document;
  const calls = [];
  const bodies = {
    [`GET ${B}`]: { status: 200, body: overview },
    [`GET ${B}/examples/1`]: { status: 200, body: { example } },
    'GET /api/workflow-tests/projects': { status: 200, body: { projects: [] } },
    [`GET ${B}/plan?b=draft&tries=1`]: { status: 200, body: { b: { perTryUsd: 0.1 } } },
    [`GET ${B}/judge-models`]: { status: 200, body: { models: [], suggested: null } },
    [`GET ${B}/examples/1/criteria`]: { status: 200, body: { trust: {} } },
    ...more,
  };
  const fetch = async (path, init = {}) => {
    const method = init.method || 'GET';
    calls.push(`${method} ${path}`);
    const said = bodies[`${method} ${path}`] || { status: 404, body: { error: 'not here' } };
    const out = typeof said === 'function' ? await said(init.body && JSON.parse(init.body)) : said;
    return { ok: out.status < 400, status: out.status, json: async () => out.body };
  };
  const listeners = {};
  const win = { location: w.location, history: w.history, localStorage: w.localStorage, CustomEvent: w.CustomEvent, setTimeout: () => 0, clearTimeout: () => {},
    addEventListener: (type, fn) => { (listeners[type] ||= []).push(fn); } };
  return { w, win, calls, fetch, listeners, root: w.document.getElementById('wfv-tests') };
}
async function openEditor({ answer = true, api = {}, currentView = () => 'workflows', list = false, more = {}, runPageShows = () => false } = {}) {
  const h = harness({ more });
  const asked = [];
  const pages = [];
  const { createWorkflowTests } = await import('../ui/public/workflows/tests-app.mjs');
  const ctl = createWorkflowTests({ doc: h.w.document, win: h.win, fetch: h.fetch, safeJson: (r) => r.json(), composer: () => ({ template: () => ({ id: 'wf_a' }) }),
    api, versions: () => ({ showPage: (p) => { pages.push(p); if (p === 'tests') ctl.enterList(); else h.root.hidden = true; } }), currentView,
    confirmModal: async (o) => { asked.push(o.title); return answer; }, openNewPipeline: () => {}, hdMarkdown: {}, mock: () => false, runPageShows });
  await settle();
  ctl.route('wf_a', list ? 'tests' : 'tests/1', true);
  await settle();
  if (!list) assert.ok(h.root.querySelector('#wft-ex-name'), 'the editor shows');
  return { h, ctl, asked, pages };
}
const type = (h, sel, text) => { const i = h.root.querySelector(sel); i.value = text; i.dispatchEvent(new h.w.Event('input', { bubbles: true })); };
const button = (h, label) => [...h.root.querySelectorAll('button')].find((b) => b.textContent.trim() === label);
const unload = (h) => { const e = { returnValue: undefined, prevented: false, preventDefault() { this.prevented = true; } }; for (const f of h.listeners.beforeunload || []) f(e); return e; };

test('no change: Cancel leaves at once, and closing the tab asks nothing', async () => {
  const { h, asked } = await openEditor();
  assert.equal(unload(h).prevented, false);
  button(h, 'Cancel').click();
  await settle();
  assert.deepEqual(asked, []);
  assert.equal(h.root.querySelector('#wft-ex-name'), null, 'back on the list');
});

for (const label of ['Cancel', 'Tests']) {
  test(`a changed name: ${label} asks first; "keep editing" stays with the change, Discard leaves`, async () => {
    const kept = await openEditor({ answer: false });
    type(kept.h, '#wft-ex-name', 'Bulk invoice export, Q4');
    button(kept.h, label).click();
    await settle();
    assert.deepEqual(kept.asked, ['Discard your changes to this example?']);
    assert.equal(kept.h.root.querySelector('#wft-ex-name').value, 'Bulk invoice export, Q4', 'still editing, the change kept');

    const left = await openEditor({ answer: true });
    type(left.h, '#wft-ex-name', 'Bulk invoice export, Q4');
    button(left.h, label).click();
    await settle();
    assert.equal(left.h.root.querySelector('#wft-ex-name'), null, 'Discard: back on the list');
  });
}

test('a changed example: a page switch asks through guardLeave, and closing the tab asks the browser\'s question', async () => {
  const { h, ctl, asked } = await openEditor({ answer: false });
  type(h, '#wft-ex-request', 'Write the brief, and quote Dana.');
  assert.equal(await ctl.guardLeave(), false, 'kept editing: the page does not switch');
  assert.deepEqual(asked, ['Discard your changes to this example?']);
  const e = unload(h);
  assert.equal(e.prevented, true);
  assert.equal(e.returnValue, '');
});

test('B6: a file over 5 MB is refused in the editor with the store\'s words, and nothing is sent', async () => {
  const { h } = await openEditor();
  const picker = h.root.querySelector('#wft-ex-file');
  const big = { name: 'export.csv', size: 5 * 1024 * 1024 + 1, arrayBuffer: async () => new ArrayBuffer(0) };
  Object.defineProperty(picker, 'files', { configurable: true, get: () => [big] });
  h.calls.length = 0;
  picker.dispatchEvent(new h.w.Event('change'));
  await settle();
  assert.equal(h.root.querySelector('.wft-error').textContent, 'The file export.csv is larger than 5 MB.', 'the file name keeps its own case');
  assert.deepEqual(h.calls.filter((c) => c.startsWith('POST')), [], 'no upload, no save');
});

test('B3: a Tests dialog closes when its page changes (another Tests page) or the address changes (Back, Forward)', async () => {
  for (const leave of ['route', 'hashchange']) {
    const { h, ctl } = await openEditor();
    button(h, 'Add an automatic check').click();
    await settle();
    assert.ok(h.w.document.getElementById('mk-dialog-host'), `${leave}: the dialog is open`);
    if (leave === 'route') ctl.route('wf_a', 'tests', true);
    else for (const f of h.listeners.hashchange || []) f();
    await settle();
    assert.equal(h.w.document.getElementById('mk-dialog-host'), null, `${leave}: no dialog over the page that came`);
  }
});

test('closeTestDialogs closes every tracked dialog once, and one already closed is no trouble', async () => {
  const { trackTestDialog, closeTestDialogs } = await import('../ui/public/workflows/test-ui.mjs');
  let closed = 0;
  const d = trackTestDialog({ close: () => { closed += 1; } });
  trackTestDialog({ close: () => { throw new Error('already gone'); } });
  closeTestDialogs();
  closeTestDialogs();
  assert.equal(closed, 1);
  assert.ok(d);
});

test('B2: Back to the bare workflow while the Tests page shows: the canvas comes (asking first about changes); a Tests address is left to the router', async () => {
  const back = (h, hash) => { h.w.history.replaceState(null, '', hash); for (const f of h.listeners.hashchange || []) f(); };
  const plain = await openEditor();
  back(plain.h, '#workflows');
  await settle();
  assert.equal(plain.pages.at(-1), 'canvas', 'no changes: the canvas, the page the address names');

  const kept = await openEditor({ answer: false });
  type(kept.h, '#wft-ex-name', 'Bulk invoice export, Q4');
  back(kept.h, '#workflows/wf_a');
  await settle();
  assert.deepEqual(kept.asked, ['Discard your changes to this example?']);
  assert.notEqual(kept.pages.at(-1), 'canvas', 'kept editing: the page stays');
  assert.equal(kept.h.w.location.hash, '#workflows/wf_a/tests/1', 'and the address names it again');

  const routed = await openEditor();
  back(routed.h, '#workflows/wf_a/tests/run/2');
  await settle();
  assert.notEqual(routed.pages.at(-1), 'canvas', "a Tests address is routeWorkflows' to open");
});

test('B7: saving an example deleted meanwhile says so, and the changes stay on screen', async () => {
  const { h } = await openEditor();
  const { DELETED_MEANWHILE } = await import('../ui/public/workflows/tests-app.mjs');
  type(h, '#wft-ex-name', 'Bulk invoice export, Q4');
  button(h, 'Save example').click();
  await settle();
  assert.equal(h.root.querySelector('.wft-error').textContent, DELETED_MEANWHILE);
  assert.equal(h.root.querySelector('#wft-ex-name').value, 'Bulk invoice export, Q4');
});

test('U1: "Add an exact check" opens on an exact check (Every quote is in the files), not on "Length in words"', async () => {
  const { h } = await openEditor();
  button(h, 'Add an exact check').click();
  await settle();
  const kind = h.w.document.getElementById('wft-ck-kind');
  assert.equal(kind.value, 'quotes');
  button(h, 'Add an automatic check').click();
  await settle();
  assert.equal(h.w.document.getElementById('wft-ck-kind').value, 'words', 'the other button keeps its own start');
});

const slowly = (body, status = 200) => held({ status, body });
const NAME = 'Bulk invoice export, Q4';
const withCriterion = { ...example, criteria: [{ id: 'k_1', text: 'Names a metric' }] };
const CRITERION = { [`GET ${B}/examples/1`]: { status: 200, body: { example: withCriterion } },
  [`GET ${B}/examples/1/criteria`]: { status: 200, body: { trust: { k_1: { state: 'confirm', n: 0, agree: 0, decides: true } } } } };
const nameField = (h) => h.root.querySelector('#wft-ex-name');
const ok = (body) => ({ status: 200, body });
const testOf = (id, run = {}) => ok({ run: { id, kind: 'once', status: 'done', exampleIds: [1], tries: 1, ...run }, title: `Test ${id}`, done: 1, total: 1, costUsd: 0, rows: [] });
const STOPPED = testOf(9, { status: 'stopped', stopReason: 'changed' });
const TRY_ONCE = `POST ${B}/examples/1/try-once`;
const roundOf = (id, criterion, answers, round = {}) => ok({ round: { id, criterionId: 'k_1', status: 'ready', ...round }, exampleName: 'Bulk invoice export', criterion,
  source: { label: 'From a real result' }, cards: answers.map((answer, i) => ({ judgementId: 20 + i, card: i, planted: i ? 'number removed' : null, excerpt: 'x', met: i === 0, reason: 'r', answer })),
  left: answers.filter((a) => a === null).length, auto: { same: { n: 4, of: 4 }, padding: { n: 4, of: 4 }, proof: { n: 4, of: 4 } }, costUsd: 0.1, canUse: false });

test('an answer that comes once another page is open leaves the editor there: Delete of an example, past runs added, Test a version', async () => {
  const pastRuns = [{ pipelineId: 'p1', title: 'An old run', at: '2026-10-10T10:00:00.000Z' }];
  const run = async ({ more, press, release, api, says }) => {
    const { h, ctl } = await openEditor({ list: true, more, api });
    await press(h);
    await settle();
    ctl.route('wf_a', 'tests/1', true);
    await settle();
    type(h, '#wft-ex-name', NAME);
    release();
    await settle();
    assert.equal(nameField(h)?.value, NAME);
    assert.equal(h.w.location.hash, '#workflows/wf_a/tests/1');
    assert.equal(h.w.document.getElementById('mk-dialog-host'), null, 'and no dialog opens over it');
    if (says) assert.ok(h.calls.includes(says), `${says} went out`);
  };
  const [del, delDone] = slowly({ ok: true });
  await run({ more: { [`DELETE ${B}/examples/1`]: del }, release: delDone, says: `DELETE ${B}/examples/1`, press: async (h) => {
    h.root.querySelector('[aria-label^="More for"]').click();
    [...h.w.document.querySelectorAll('[role="menuitem"]')].find((b) => b.textContent.trim() === 'Delete').click();
  } });
  const [add, addDone] = slowly({ examples: [example], skipped: [] });
  await run({ more: { [`GET ${B}`]: { status: 200, body: { ...overview, examples: [], pastRuns } }, [`POST ${B}/examples/from-runs`]: add },
    release: addDone, says: `POST ${B}/examples/from-runs`, press: async (h) => {
      const box = h.root.querySelector('.wft-pick-box');
      box.checked = true;
      box.dispatchEvent(new h.w.Event('change', { bubbles: true }));
      [...h.root.querySelectorAll('button')].find((b) => /^Add\b/.test(b.textContent.trim())).click();
    } });
  const [versionsRead, versions] = held({ ok: true, overview: { versions: [{ versionNo: 1 }] } });
  await run({ api: { versionsRead }, release: versions, press: async (h) => { button(h, 'Test a version').click(); } });
});

test('an example opened again while its own Save is out opens as it was saved', async () => {
  let disk = example;
  const [put, release] = held(() => { disk = { ...disk, name: NAME }; return { status: 200, body: { example: disk } }; });
  const { h, ctl } = await openEditor({ more: { [`GET ${B}/examples/1`]: () => ({ status: 200, body: { example: disk } }), [`PUT ${B}/examples/1`]: put } });
  type(h, '#wft-ex-name', NAME);
  button(h, 'Save example').click();
  await settle();
  ctl.route('wf_a', 'tests', true);
  await settle();
  ctl.route('wf_a', 'tests/1', true);
  await settle();
  release();
  await settle();
  assert.equal(nameField(h)?.value, NAME);
});

test('an example opened again while "Save and stop" still stops the test opens as it was saved', async () => {
  let disk = example;
  const [stop, stopped] = held({ status: 200, body: { ok: true } });
  const { h, ctl } = await openEditor({ more: {
    [`GET ${B}`]: { status: 200, body: { ...overview, running: { runId: 5, exampleIds: [1], columns: [] } } },
    [`GET ${B}/examples/1`]: () => ({ status: 200, body: { example: disk } }),
    [`PUT ${B}/examples/1`]: () => { disk = { ...disk, request: 'Write two briefs.' }; return { status: 200, body: { example: disk } }; },
    [`POST ${B}/runs/5/stop`]: stop } });
  const request = () => h.root.querySelector('#wft-ex-request');
  type(h, '#wft-ex-request', 'Write two briefs.');
  button(h, 'Save example').click();
  await settle();
  assert.ok(h.calls.includes(`POST ${B}/runs/5/stop`), 'the test is being stopped');
  ctl.route('wf_a', 'tests', true);
  await settle();
  ctl.route('wf_a', 'tests/1', true);
  await settle();
  stopped();
  await settle();
  assert.equal(request()?.value, 'Write two briefs.');
});

test('"Use these words": the example opened at once has the new words, and its next Save keeps them', async () => {
  let disk = { ...withCriterion };
  const NEW = 'Names a metric with a number';
  const [slow, release] = held();
  let first = true;
  const { h, ctl } = await openEditor({ more: { ...CRITERION,
    [`GET ${B}/examples/1`]: () => ({ status: 200, body: { example: structuredClone(disk) } }),
    [`PUT ${B}/examples/1`]: async (body) => { if (first) { first = false; await slow(); } disk = { ...disk, ...body }; return { status: 200, body: { example: disk } }; },
    [`GET ${B}/examples/1/checker/7`]: roundOf(7, 'Names a metric', [true, true, true, null]),
    [`POST ${B}/examples/1/checker/7/answers`]: roundOf(7, 'Names a metric', [true, true, true, false]),
    [`POST ${B}/examples/1/checker/7/reword`]: { status: 200, body: { text: NEW } } } });
  ctl.route('wf_a', 'tests/1/checker/7', true);
  await settle();
  h.root.querySelector('button.wft-cc-wrong').click();
  await settle();
  button(h, 'Use these words and check again').click();
  await settle();
  ctl.route('wf_a', 'tests/1', true);
  await settle();
  release();
  await settle();
  type(h, '#wft-ex-name', NAME);
  button(h, 'Save example').click();
  await settle();
  assert.deepEqual([disk.name, disk.criteria[0].text], [NAME, NEW]);
});

test('a refused Save of an example says so in its editor, and in no toast as well', async () => {
  const { h } = await openEditor({ more: { [`PUT ${B}/examples/1`]: { status: 500, body: { error: 'The disk is full.' } } } });
  type(h, '#wft-ex-name', NAME);
  button(h, 'Save example').click();
  await settle();
  assert.match(h.root.textContent, /The disk is full/);
  assert.equal(h.w.document.querySelector('.toast'), null);
});

test('a refused Save of an example says so in a toast once its editor was left and opened again', async () => {
  const [put, release] = slowly({ error: 'The disk is full.' }, 500);
  const { h, ctl } = await openEditor({ more: { [`PUT ${B}/examples/1`]: put } });
  type(h, '#wft-ex-name', NAME);
  button(h, 'Save example').click();
  await settle();
  ctl.route('wf_a', 'tests', true);
  await settle();
  ctl.route('wf_a', 'tests/1', true);
  await settle();
  release();
  await settle();
  assert.match([...h.w.document.querySelectorAll('.toast')].map((t) => t.textContent).join(), /Not saved.*The disk is full/);
});

test('Confirm 4 results: text typed while the check starts is asked about before the page changes', async () => {
  let view = 'workflows';
  const start = async (answer, { leaves = null, types = true, status = 200, body = { round: { id: 7 } } } = {}) => {
    view = 'workflows';
    const [post, release] = slowly(body, status);
    const opened = await openEditor({ answer, currentView: () => view, more: { ...CRITERION, [`POST ${B}/examples/1/checker`]: post } });
    button(opened.h, 'Confirm 4 results').click();
    await settle();
    if (types) type(opened.h, '#wft-ex-name', NAME);
    leaves?.(opened.h);
    release();
    await settle();
    return opened;
  };
  const said = (o) => [...o.h.w.document.querySelectorAll('.toast')].filter((t) => t.textContent.includes('Check the checker')).map((t) => t.textContent).join();
  const kept = await start(false);
  assert.deepEqual(kept.asked, ['Discard your changes to this example?']);
  assert.equal(nameField(kept.h)?.value, NAME);
  assert.match(said(kept), /started/, 'the check runs, and its page stayed away');
  const refused = await start(false, { status: 422, body: { error: 'The spending limit is reached.' } });
  assert.equal(nameField(refused.h)?.value, NAME);
  assert.match(said(refused), /did not start.*The spending limit is reached/);
  const canvas = await start(true, { status: 422, body: { error: 'The spending limit is reached.' }, types: false, leaves: (h) => { h.root.hidden = true; } });
  assert.match(said(canvas), /The spending limit is reached/, 'the Tests page was left for the canvas');
  const left = await start(true);
  assert.equal(nameField(left.h), null, 'Discard: the checker page opens');
  assert.equal(said(left), '');
  const away = await start(true, { leaves: () => { view = 'running'; } });
  assert.deepEqual([away.asked, nameField(away.h)?.value], [[], NAME], 'on another page by now: nothing is asked over it, and the text waits');
});

test('Confirm 4 results saves first: text typed during that save is still unsaved', async () => {
  const [put, release] = slowly({ example: { ...withCriterion, name: 'First' } });
  const { h, asked } = await openEditor({ answer: false, more: { ...CRITERION,
    [`PUT ${B}/examples/1`]: put, [`POST ${B}/examples/1/checker`]: { status: 200, body: { round: { id: 7 } } } } });
  type(h, '#wft-ex-name', 'First');
  button(h, 'Confirm 4 results').click();
  await settle();
  type(h, '#wft-ex-name', NAME);
  release();
  await settle();
  assert.deepEqual([asked, nameField(h)?.value], [['Discard your changes to this example?'], NAME]);
});

test('Confirm 4 results answered once another example is open changes nothing there', async () => {
  const [post, release] = slowly({ round: { id: 7 } });
  const { h, ctl, asked } = await openEditor({ more: { ...CRITERION, [`POST ${B}/examples/1/checker`]: post } });
  button(h, 'Confirm 4 results').click();
  await settle();
  ctl.route('wf_a', 'tests/1', true);
  await settle();
  type(h, '#wft-ex-name', NAME);
  release();
  await settle();
  assert.deepEqual([asked, nameField(h)?.value], [[], NAME]);
});

test('Use as test example and Test a version: a dialog stays away from a form typed in meanwhile; a refusal is said all the same', async () => {
  const past = { testable: true, workflowId: 'wf_a', pipelineId: 'p1', title: 'An old run', request: 'Write it.', files: [], qa: [] };
  const pastRuns = [{ pipelineId: 'p1', title: 'An old run', at: '2026-10-10T10:00:00.000Z' }];
  const record = { id: 'p1' };
  const data = { state: { status: 'done', target: 'none', stepper: { template: { id: 'wf_a' } } } };
  const cases = {
    'Use as test example': (answer) => ({ more: { 'GET /api/workflow-tests/past-run/p1': answer },
      press: (h, ctl) => { const [item] = ctl.runMenuItems(record, data); assert.ok(item, 'the menu offers it'); item.onSelect(); },
      said: { status: 200, body: past }, refused: { status: 404, body: { error: 'the run is gone' } }, toast: 'Could not read the run' }),
    'Test a version': (answer) => ({ api: { versionsRead: answer }, press: (h) => button(h, 'Test a version').click(),
      said: { ok: true, overview: { versions: [{ versionNo: 1 }] } }, refused: { ok: false, error: 'no answer' }, toast: 'Could not open Test a version' }),
  };
  for (const [name, make] of Object.entries(cases)) for (const typing of [true, false]) for (const ok of [true, false]) {
    const shape = make();
    const [late, release] = held(ok ? shape.said : shape.refused);
    const { more, api, press } = make(late);
    const { h, ctl } = await openEditor({ list: true, runPageShows: () => true, api, more: { [`GET ${B}`]: { status: 200, body: { ...overview, pastRuns } }, ...more } });
    press(h, ctl);
    await settle();
    if (typing) openTypedForm(h.w.document);
    release();
    await settle();
    const row = `${name}, ${typing ? 'typing' : 'nothing typed'}, ${ok ? 'read' : 'refused'}`;
    assert.equal(!!h.w.document.getElementById('mk-dialog-host'), ok && !typing, row);
    assert.equal([...h.w.document.querySelectorAll('.toast')].some((t) => t.textContent.includes(shape.toast)), !ok, row);
  }
});

test('Add example answered once the person went on: another example keeps its text, and a toast says how it ended', async () => {
  const { closeTestDialogs } = await import('../ui/public/workflows/test-ui.mjs');
  const past = { testable: true, workflowId: 'wf_a', pipelineId: 'p1', title: 'An old run', request: 'Write it.', files: [], qa: [] };
  const data = { state: { status: 'done', target: 'none', stepper: { template: { id: 'wf_a' } } } };
  for (const [moves, ok] of [['example', true], ['example', false], ['list', true], [null, true]]) {
    const [post, release] = ok ? slowly({ example: { ...example, id: 2, name: 'From the run' }, skipped: [] }) : slowly({ error: 'the store is full' }, 500);
    const { h, ctl, asked } = await openEditor({ list: true, runPageShows: () => true, more: { 'GET /api/workflow-tests/past-run/p1': { status: 200, body: past },
      [`GET ${B}/examples/2`]: { status: 200, body: { example: { ...example, id: 2, name: 'From the run' } } }, [`POST ${B}/examples/from-run`]: post } });
    ctl.runMenuItems({ id: 'p1' }, data)[0].onSelect();
    await settle();
    [...h.w.document.querySelectorAll('.wft-dlg-ok')].at(-1).click();
    await settle();
    if (moves) {
      closeTestDialogs();
      ctl.route('wf_a', moves === 'list' ? 'tests' : 'tests/1', true);
      await settle();
      if (moves === 'example') type(h, '#wft-ex-name', NAME);
    }
    const reads = () => h.calls.filter((c) => c === `GET ${B}`).length;
    const before = reads();
    release();
    await settle();
    assert.deepEqual([asked, nameField(h)?.value], [[], { example: NAME, list: undefined }[moves] ?? (moves ? undefined : 'From the run')]);
    if (moves === 'list') assert.equal(reads(), before + 1, 'the list is read again, with the new example');
    const said = [...h.w.document.querySelectorAll('.toast')].map((x) => x.textContent).join();
    if (moves) assert.match(said, ok ? /Test example added.*From the run/ : /not added.*The store is full/); else assert.equal(said, '');
  }
});

test('a Tests address and a kept example: its own address asks nothing; one that opens after the person left asks nothing over that page', async () => {
  let view = 'workflows';
  const { h, ctl, asked } = await openEditor({ currentView: () => view });
  type(h, '#wft-ex-name', NAME);
  ctl.route('wf_a', 'tests/1', true);
  await settle();
  assert.deepEqual([asked, nameField(h)?.value, h.w.location.hash], [[], NAME, '#workflows/wf_a/tests/1']);
  view = 'running';
  ctl.route('wf_a', 'tests/run/9', true);
  await settle();
  assert.equal(await ctl.guardOpen('wf_b'), false);
  assert.deepEqual([asked, nameField(h)?.value], [[], NAME]);
  view = 'workflows';
  ctl.route('wf_a', 'tests/run/9', true);
  await settle();
  assert.deepEqual([asked.length, nameField(h)], [1, null]);
});

test('the results toast\'s Open over an example with unsaved changes asks first', async () => {
  for (const answer of [false, true]) {
    const { h, ctl, asked } = await openEditor({ answer });
    type(h, '#wft-ex-name', NAME);
    ctl.changed({ workflowId: 'wf_a', testRunId: 9, finished: true, status: 'done', title: 'v1 against v2' });
    [...h.w.document.querySelectorAll('.toast button')].find((b) => b.textContent.trim() === 'Open').click();
    await settle();
    assert.deepEqual(asked, ['Discard your changes to this example?']);
    assert.equal(nameField(h)?.value, answer ? undefined : NAME);
  }
});

test('a late answer never closes a Tests dialog with typed text: Confirm 4 results and Delete on the page, Save and Start a new test with the person on a run page', async () => {
  let view = 'workflows';
  const start = async (more, press, opts = {}) => {
    view = 'workflows';
    const o = await openEditor({ currentView: () => view, more, ...opts });
    await press(o.h);
    await settle();
    return o;
  };
  const typeNote = (h) => {
    const field = h.w.document.querySelector('.wft-ck-note, #mk-dialog input[type="text"], #mk-dialog input[type="number"], #mk-dialog textarea');
    field.value = '7'; field.dispatchEvent(new h.w.Event('input', { bubbles: true }));
    return () => field.isConnected && field.value;
  };
  const past = { testable: true, workflowId: 'wf_a', pipelineId: 'p1', title: 'An old run', request: 'Write it.', files: [], qa: [] };
  const pastRun = { 'GET /api/workflow-tests/past-run/p1': { status: 200, body: past } };
  const useRun = (ctl) => ctl.runMenuItems({ id: 'p1' }, { state: { status: 'done', target: 'none', stepper: { template: { id: 'wf_a' } } } })[0].onSelect();

  const [post, posted] = slowly({ round: { id: 7 } });
  const one = await start({ ...CRITERION, [`POST ${B}/examples/1/checker`]: post }, (h) => button(h, 'Confirm 4 results').click());
  button(one.h, 'Add an automatic check').click();
  await settle();
  const check = typeNote(one.h);
  posted();
  await settle();
  assert.equal(check(), '7', 'Confirm 4 results');

  const [del, deleted] = slowly({ ok: true });
  const two = await start({ ...pastRun, [`DELETE ${B}/examples/1`]: del }, (h) => {
    h.root.querySelector('[aria-label^="More for"]').click();
    [...h.w.document.querySelectorAll('[role="menuitem"]')].find((b) => b.textContent.trim() === 'Delete').click();
  }, { list: true, runPageShows: () => true });
  useRun(two.ctl);
  await settle();
  const note = typeNote(two.h);
  deleted();
  await settle();
  assert.equal(note(), '7', 'Delete of an example');

  const [put, saved] = slowly({ example });
  const three = await start({ ...pastRun, [`PUT ${B}/examples/1`]: put }, (h) => { type(h, '#wft-ex-name', NAME); button(h, 'Save example').click(); }, { runPageShows: () => true });
  view = 'running';
  useRun(three.ctl);
  await settle();
  const onRun = typeNote(three.h);
  saved();
  await settle();
  assert.equal(onRun(), '7', 'Save, with the dialog on a run page');

  const [begin, begun] = slowly({ run: { id: 31 } }, 201);
  const four = await start({ ...pastRun, [`GET ${B}/runs/9`]: STOPPED, [TRY_ONCE]: begin }, () => {}, { list: true, runPageShows: () => true });
  four.ctl.route('wf_a', 'tests/run/9', true);
  await settle();
  button(four.h, 'Start a new test').click();
  view = 'running';
  useRun(four.ctl);
  await settle();
  const fromRun = typeNote(four.h);
  begun();
  await settle();
  assert.equal(fromRun(), '7', 'Start a new test, with the dialog on a run page');
});

test('Save example and Try your draft once now: what is typed before the answer stays, on the page and in a dialog', async () => {
  const saves = (more = {}) => { const [put, saved] = slowly({ example: { ...example, name: 'First' } }); return { saved, more: { [`PUT ${B}/examples/1`]: put, ...more } }; };
  const tried = { [`POST ${B}/examples/1/try-once`]: { status: 201, body: { run: { id: 31 } } } };
  for (const [label, extra] of [['Save example', {}], ['Try your draft once now', tried]]) {
    const { saved, more } = saves(extra);
    const { h } = await openEditor({ more });
    type(h, '#wft-ex-name', 'First');
    button(h, label).click();
    await settle();
    type(h, '#wft-ex-name', NAME);
    saved();
    await settle();
    assert.equal(nameField(h)?.value, NAME, label);
    assert.equal(unload(h).prevented, true, `${label}: it is not saved yet`);

    const two = saves(extra);
    const { h: h2 } = await openEditor({ more: two.more });
    button(h2, label).click();
    await settle();
    button(h2, 'Add an automatic check').click();
    await settle();
    const field = h2.w.document.querySelector('#mk-dialog input[type="number"], #mk-dialog input[type="text"], #mk-dialog textarea');
    field.value = '7'; field.dispatchEvent(new h2.w.Event('input', { bubbles: true }));
    two.saved();
    await settle();
    assert.equal(field.isConnected && field.value, '7', `${label}: the dialog`);
    assert.equal(unload(h2).prevented, false, 'the example itself is saved');

    const three = saves(extra);
    const { h: h3 } = await openEditor({ more: three.more });
    button(h3, label).click();
    three.saved();
    await settle();
    assert.equal(nameField(h3), null, `${label}: nothing typed since, the next page comes`);
  }
});

test('a test that starts, or a list that is read, once an example is open leaves that example and what was typed in it', async () => {
  const { NO_SOURCE_TEXT } = await import('../src/shared/workflow-tests/criteria-text.mjs');
  const side = (use, short) => ({ use, label: short, short, want: 3, reusable: 0, reusableAt: null, perTryUsd: 0.5, savesUsd: 0 });
  const run31 = slowly.bind(null, { run: { id: 31 } }, 201);
  const cases = {
    'Start a new test': { at: 'tests/run/9', waits: TRY_ONCE, late: run31(), more: { [`GET ${B}/runs/9`]: STOPPED }, press: ['Start a new test'] },
    'Check the checker': { at: 'tests/1/checker/7', waits: TRY_ONCE, late: run31(), press: ['Try again', 'Try your draft once now'],
      more: { [`GET ${B}/examples/1/checker/7`]: roundOf(7, 'Names a metric', [], { status: 'failed', detail: 'Try again.' }), [`POST ${B}/examples/1/checker`]: { status: 422, body: { error: NO_SOURCE_TEXT } } } },
    'Test a version': { at: 'tests', waits: `POST ${B}/runs`, late: run31(), press: ['Test a version', 'Start 6 tries'],
      more: { [`GET ${B}/plan?a=1&b=draft&examples=1&tries=3&connectors=pretend`]: ok({ a: side(1, 'v1'), b: side('draft', 'v2 draft'), examples: 1, tries: 3, perTryMs: 1000 }) } },
    'the list': { at: 'tests', waits: `GET ${B}`, late: slowly(overview), press: [] },
  };
  for (const [name, { at, waits, late: [answer, release], more = {}, press }] of Object.entries(cases)) {
    let asked = 0;
    const { h, ctl } = await openEditor({ list: true, api: { versionsRead: async () => ({ ok: true, overview: { versions: [{ versionNo: 1 }] } }) },
      more: { ...more, [waits]: () => ((asked += 1) === 1 ? answer() : ok(overview)) } });
    if (at !== 'tests') ctl.route('wf_a', at, true);
    await settle();
    for (const label of press) { [...h.w.document.querySelectorAll('button')].find((b) => b.textContent.trim() === label).click(); await settle(); }
    assert.equal(asked, 1, `${name}: its answer is out`);
    ctl.route('wf_a', 'tests/1', true);
    await settle();
    type(h, '#wft-ex-name', NAME);
    release();
    await settle();
    assert.deepEqual([nameField(h)?.value, h.w.location.hash], [NAME, '#workflows/wf_a/tests/1'], name);
  }
});

test('a test opened after another one keeps its page when the first one is read last', async () => {
  const [first, read] = held(testOf(3));
  const { h, ctl } = await openEditor({ list: true, more: { [`GET ${B}/runs/3`]: first, [`GET ${B}/runs/5`]: testOf(5) } });
  for (const id of [3, 5]) { ctl.route('wf_a', `tests/run/${id}`, true); await settle(); }
  read();
  await settle();
  assert.equal(h.root.querySelector('.wft-title').textContent, 'Test 5');
});

test('an answer that broke off says that tests are not available, on the list and on the page of a test', async () => {
  const cut = { status: 200, get body() { throw new SyntaxError('Unexpected end of JSON input'); } };
  for (const [sub, key] of [['tests', `GET ${B}`], ['tests/run/3', `GET ${B}/runs/3`]]) {
    const { h, ctl } = await openEditor({ list: true, more: { [key]: cut } });
    if (sub !== 'tests') ctl.route('wf_a', sub, true);
    await settle();
    assert.match(h.root.textContent, /Tests are not available/, sub);
  }
});

test('an answer to a round, and its clearer words, that come once another round or an example is open change nothing there', async () => {
  const at = (id) => `${B}/examples/1/checker/${id}`;
  const answered = roundOf(7, 'First', [true, true, true, false]);
  for (const late of ['answers', 'reword']) for (const next of ['tests/1/checker/8', 'tests/1']) {
    const [slow, release] = held(late === 'answers' ? answered : ok({ text: 'Clearer words' }));
    const { h, ctl } = await openEditor({ more: { [`GET ${at(7)}`]: roundOf(7, 'First', [true, true, true, null]), [`GET ${at(8)}`]: roundOf(8, 'Second', [true, true, true, false]),
      [`POST ${at(7)}/answers`]: answered, [`POST ${at(7)}/${late}`]: slow } });
    ctl.route('wf_a', 'tests/1/checker/7', true);
    await settle();
    h.root.querySelector('button.wft-cc-wrong').click();
    await settle();
    ctl.route('wf_a', next, true);
    await settle();
    if (next === 'tests/1') type(h, '#wft-ex-name', NAME);
    const shown = () => [h.root.querySelector('.wft-cc-crit')?.textContent, h.root.querySelector('.wft-cc-words')?.textContent, nameField(h)?.value];
    const before = shown();
    assert.ok(before.includes(next === 'tests/1' ? NAME : 'Second'));
    release();
    await settle();
    assert.deepEqual(shown(), before, `${late}, ${next}`);
    await ctl.refresh();
    assert.deepEqual(shown(), before, `${late}, ${next}, painted again`);
  }
});

test('two answers to one round whose replies land in the wrong order: the page keeps the newer one', async () => {
  const [first, older] = held(roundOf(7, 'Names a metric', [true, true, null, null]));
  const [second, newer] = held(roundOf(7, 'Names a metric', [true, true, true, null]));
  const replies = [first, second];
  const { h, ctl } = await openEditor({ more: { [`GET ${B}/examples/1/checker/7`]: roundOf(7, 'Names a metric', [true, null, null, null]),
    [`POST ${B}/examples/1/checker/7/answers`]: () => replies.shift()() } });
  for (const card of [0, 1]) {
    ctl.route('wf_a', 'tests/1/checker/7', true);
    await settle();
    h.root.querySelectorAll('button.wft-cc-right')[card].click();
    await settle();
  }
  newer();
  await settle();
  older();
  await settle();
  assert.equal(h.root.querySelector('.qcount').textContent, '1 of 4 left');
});

test('an upload that ends once another example is open leaves the address and the next Save with that other example', async () => {
  const [post, uploaded] = slowly({ example: { ...example, files: [{ name: 'notes.md', size: 2 }] } });
  const report = ok({ example: { ...example, id: 7, name: 'Weekly report' } });
  const { h, ctl } = await openEditor({ more: { [`POST ${B}/examples/1/files`]: post, [`GET ${B}/examples/7`]: report, [`PUT ${B}/examples/7`]: report } });
  const picker = h.root.querySelector('#wft-ex-file');
  Object.defineProperty(picker, 'files', { configurable: true, value: [{ name: 'notes.md', size: 2, arrayBuffer: async () => new ArrayBuffer(2) }] });
  picker.dispatchEvent(new h.w.Event('change'));
  await settle();
  ctl.route('wf_a', 'tests/7', true);
  await settle();
  uploaded();
  await settle();
  await ctl.refresh();
  assert.equal(h.w.location.hash, '#workflows/wf_a/tests/7');
  button(h, 'Save example').click();
  await settle();
  assert.deepEqual(h.calls.filter((c) => c.startsWith('PUT')), [`PUT ${B}/examples/7`]);
});
