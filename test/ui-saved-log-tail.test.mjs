// test/ui-saved-log-tail.test.mjs — a saved run's Logs tab reads the last lines of its log first, and the whole log once,
// the first time the person narrows, searches or copies. The step drawer shares that one read.
import { test, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { DETAIL, settle, openDetail, secOf, click, detailOn, historyFetch } from './helpers/history-detail-boot.mjs';
import { useSharedApp, restoreAfter } from './helpers/shared-app-boot.mjs';
import { groupedRunningState } from './helpers/session-run-state.mjs';

// The pane's line cap, read once when app.js loads: the tail the page asks for.
const TAIL = 50;
const app = useSharedApp({ before, beforeEach, after }, { hooks: { maxLogLines: TAIL }, fetchHandler: historyFetch() });
const bootDetail = detailOn(app).detail;

const line = (i, over = {}) => JSON.stringify({ source: 'planner', level: 'info', text: `line ${i}`, ts: '2026-10-28T10:00:00Z', ...over });
// 70 Plan lines, then 50 Implementation lines: the last TAIL lines name one node and one source only.
const LONG = [
  ...Array.from({ length: 70 }, (_, i) => line(i, { nodeId: 'n_plan' })),
  ...Array.from({ length: 50 }, (_, i) => line(70 + i, { source: 'implementer', level: 'warn', nodeId: 'n_impl' })),
];
const SHORT = LONG.slice(-30);

// The log route as the server answers it: `?tail=N` gives the last N lines and says whether the log was longer.
function logServer(lines, { holdFull = false, failFull = 0 } = {}) {
  const s = { asked: [], release: null };
  s.arm = (url) => {
    const [path, query = ''] = url.split('?');
    if (!path.endsWith('/log')) return null;
    const tail = new URLSearchParams(query).get('tail');
    s.asked.push(tail === null ? 'whole' : `tail=${tail}`);
    if (tail === null && failFull > 0) {
      failFull -= 1;
      return Promise.resolve({ ok: false, status: 500, text: async () => '' });
    }
    const shown = tail === null ? lines : lines.slice(-Number(tail));
    const head = { 'x-log-total-bytes': '1' };
    if (tail !== null) head['x-log-truncated'] = shown.length < lines.length ? '1' : '0';
    const res = { ok: true, status: 200, headers: { get: (k) => head[k.toLowerCase()] ?? null }, text: async () => `${shown.join('\n')}\n` };
    if (tail === null && holdFull) return new Promise((resolve) => { s.release = () => resolve(res); });
    return Promise.resolve(res);
  };
  return s;
}

const st = groupedRunningState();
const LOGS_DETAIL = {
  ...DETAIL,
  artifacts: [{ kind: 'live-log', relPath: 'live-log.ndjson' }],
  state: { ...DETAIL.state, stepper: st.stepper, steps: st.steps.map((x) => ({ ...x, status: 'done' })), active: [], sessionHosts: st.sessionHosts, runEngine: 'claude' },
};

async function openLogs(server, { tab = 'logs' } = {}) {
  const ctx = await bootDetail({ detail: LOGS_DETAIL, arms: server.arm });
  ctx.window.document.documentElement.dataset.level = 'expert';   // the Logs tab and the step drawer are Expert
  await openDetail(ctx, `details/${tab}`);
  await settle(ctx.window, 6);
  return { ...ctx, doc: ctx.window.document, sec: secOf(ctx.window.document, 'logs') };
}
const shownTexts = (sec) => [...sec.querySelectorAll('.log .log-line')].map((n) => n.textContent);
const optionValues = (sel) => [...sel.options].map((o) => o.value);
const change = (window, sel, value) => {
  sel.value = value;
  sel.dispatchEvent(new window.Event('change', { bubbles: true }));
};
const stubClipboard = (t, window) => {
  const writes = [];
  restoreAfter(t, window.navigator, 'clipboard');
  Object.defineProperty(window.navigator, 'clipboard', { configurable: true, value: { writeText: async (w) => { writes.push(w); } } });
  return writes;
};

test('a saved run opens on the last lines of its log: one request with tail, and a note that the log is longer, with no total', async () => {
  const server = logServer(LONG);
  const { sec } = await openLogs(server);
  assert.deepEqual(server.asked, [`tail=${TAIL}`]);
  assert.equal(shownTexts(sec).length, TAIL);
  const text = sec.querySelector('.log').textContent;
  assert.match(text, new RegExp(`\\(the last ${TAIL} lines of a longer log\\)`));
  assert.doesNotMatch(text, /120/, 'the note names no total');
  const step = sec.querySelector('.log-f-step');
  assert.equal(step.dataset.axis, 'node');
  assert.deepEqual(optionValues(step), ['', 'n_impl'], 'the first facets come from the last lines');
});

test('a filter loads the whole log once, keeps the picks and an injected option; the step drawer then asks nothing', async () => {
  const server = logServer(LONG, { holdFull: true });
  const { window, doc, sec } = await openLogs(server);
  sec.__setLogSource(['refiner']);   // a graph pick the run never logged under: injected
  const source = sec.querySelector('.log-f-source');
  assert.equal(source.value, 'refiner');
  assert.deepEqual(server.asked, [`tail=${TAIL}`, 'whole']);
  change(window, sec.querySelector('.log-f-level'), 'warn');
  assert.deepEqual(server.asked, [`tail=${TAIL}`, 'whole'], 'a second trigger joins the read in flight');
  server.release();
  await settle(window, 6);
  assert.equal(source.value, 'refiner', 'the pick survives the rebuild');
  assert.deepEqual(optionValues(source).sort(), ['', 'implementer', 'planner', 'refiner']);
  assert.equal(sec.querySelector('.log-f-level').value, 'warn');
  const step = sec.querySelector('.log-f-step');
  assert.equal(step.dataset.axis, 'node');
  assert.deepEqual(optionValues(step).sort(), ['', 'n_impl', 'n_plan'], 'the whole log\'s nodes');
  assert.doesNotMatch(sec.querySelector('.log').textContent, /of a longer log/, 'the note goes once the whole log is in');
  change(window, source, '');
  change(window, sec.querySelector('.log-f-level'), '');
  assert.match(sec.querySelector('.log').textContent, new RegExp(`showing the last ${TAIL} of 120 matching lines; copy takes all 120`));
  doc.querySelector('#hist-detail .hd-tab[data-sec="workflow"]').click();
  await settle(window, 4);
  doc.querySelector('#hist-detail .hd-graph .node[data-node-id="n_plan"]').dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
  await settle(window, 4);
  const drawer = doc.querySelector('#hist-detail .wf-log-drawer');
  assert.equal(drawer.hidden, false);
  assert.match(drawer.querySelector('.wf-log-body').textContent, /line 69/, 'the drawer reads the whole log');
  assert.deepEqual(server.asked, [`tail=${TAIL}`, 'whole'], 'the drawer shares the one read');
});

test('every way into the whole log loads it once: search, a select\'s focus or press, Copy, a node pick and a parked graph pick', async (t) => {
  const triggers = [
    ['search', ({ window, sec }) => {
      const box = sec.querySelector('.log-search');
      box.value = 'line 3';
      box.dispatchEvent(new window.Event('input', { bubbles: true }));
    }],
    ['focus on a select', ({ window, sec }) => sec.querySelector('.log-f-cycle').dispatchEvent(new window.FocusEvent('focusin', { bubbles: true }))],
    ['press on a select', ({ window, sec }) => sec.querySelector('.log-f-source').dispatchEvent(new window.Event('pointerdown', { bubbles: true }))],
    ['Copy', ({ window, sec }) => { stubClipboard(t, window); click(window, sec.querySelector('.log-copy')); }],
    ['a node pick', ({ sec }) => sec.__setLogFilter({ node: 'n_plan', execution: '' })],
  ];
  for (const [name, fire] of triggers) {
    const server = logServer(LONG);
    const ctx = await openLogs(server);
    fire(ctx);
    await settle(ctx.window, 6);
    assert.deepEqual(server.asked, [`tail=${TAIL}`, 'whole'], name);
    assert.doesNotMatch(ctx.sec.querySelector('.log').textContent, /of a longer log/, name);
  }
  // The step drawer first, then its Open in Logs: the tab reads its tail, and the parked pick reuses the drawer's read.
  const server = logServer(LONG);
  const { window, doc } = await openLogs(server, { tab: 'workflow' });
  doc.querySelector('#hist-detail .hd-graph .node[data-node-id="n_plan"]').dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
  await settle(window, 4);
  assert.deepEqual(server.asked, ['whole'], 'the drawer reads the whole log');
  doc.querySelector('#hist-detail .wf-log-drawer .wf-log-full').click();
  await settle(window, 6);
  const sec = secOf(doc, 'logs');
  assert.deepEqual(server.asked, ['whole', `tail=${TAIL}`]);
  assert.equal(sec.querySelector('.log-f-step').value, 'n_plan');
  assert.ok(shownTexts(sec).some((s) => s.includes('line 69')), 'the Plan lines, older than the tail');
});

test('a log the tail holds whole loads nothing more: filters, search, Copy and the drawer read what came', async (t) => {
  const server = logServer(SHORT);
  const { window, doc, sec } = await openLogs(server);
  assert.doesNotMatch(sec.querySelector('.log').textContent, /of a longer log/);
  change(window, sec.querySelector('.log-f-level'), 'warn');
  const box = sec.querySelector('.log-search');
  box.value = 'line';
  box.dispatchEvent(new window.Event('input', { bubbles: true }));
  const writes = stubClipboard(t, window);
  click(window, sec.querySelector('.log-copy'));
  await settle(window, 6);
  assert.equal(writes.length, 1);
  assert.equal(writes[0].split('\n').length, 30);
  doc.querySelector('#hist-detail .hd-tab[data-sec="workflow"]').click();
  await settle(window, 4);
  doc.querySelector('#hist-detail .hd-graph .node[data-node-id="n_impl"]').dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
  await settle(window, 4);
  assert.match(doc.querySelector('#hist-detail .wf-log-drawer .wf-log-body').textContent, /line 119/);
  assert.deepEqual(server.asked, [`tail=${TAIL}`], 'one request for the whole page');
});

test('Copy on a cut log waits for the whole log and copies all of it', async (t) => {
  const server = logServer(LONG);
  const { window, sec } = await openLogs(server);
  const writes = stubClipboard(t, window);
  click(window, sec.querySelector('.log-copy'));
  await settle(window, 6);
  assert.equal(writes.length, 1);
  assert.equal(writes[0].split('\n').length, 120);
});

test('a failed whole-log read keeps the last lines, says the rest did not load, and the next filter asks again', async () => {
  const server = logServer(LONG, { failFull: 1 });
  const { window, sec } = await openLogs(server);
  change(window, sec.querySelector('.log-f-level'), 'warn');
  await settle(window, 6);
  assert.match(sec.querySelector('.log').textContent, new RegExp(`the last ${TAIL} lines of a longer log; the rest did not load: HTTP 500`));
  assert.equal(shownTexts(sec).length, TAIL);
  change(window, sec.querySelector('.log-f-level'), '');
  await settle(window, 6);
  assert.deepEqual(server.asked, [`tail=${TAIL}`, 'whole', 'whole']);
  assert.doesNotMatch(sec.querySelector('.log').textContent, /of a longer log/);
});

test('the axis chosen on the first lines stays when the whole log lands', async () => {
  // Older lines name a node, the last ones only a step: the select stays on steps.
  const lines = [
    ...Array.from({ length: 70 }, (_, i) => line(i, { nodeId: 'n_plan' })),
    ...Array.from({ length: 50 }, (_, i) => line(70 + i, { stepIndex: 1 })),
  ];
  const server = logServer(lines);
  const { window, sec } = await openLogs(server);
  const step = sec.querySelector('.log-f-step');
  assert.equal(step.dataset.axis, 'step');
  change(window, step, '1');
  await settle(window, 6);
  assert.deepEqual(server.asked, [`tail=${TAIL}`, 'whole']);
  assert.equal(step.dataset.axis, 'step');
  assert.deepEqual(optionValues(step), ['', '1']);
  assert.equal(step.value, '1');
});

test('a load answered after a later load of the same panel paints nothing, success or failure', async () => {
  const { window } = await bootDetail({ detail: LOGS_DETAIL });
  const np = window.__np;
  for (const late of ['ok', 'fail']) {
    let releaseFirst = null;
    let n = 0;
    app.window.fetch = globalThis.fetch = (u) => {
      if (!String(u).split('?')[0].endsWith('/log')) return Promise.resolve({ ok: true, status: 200, json: async () => ({}) });
      n += 1;
      const res = late === 'fail' && n === 1
        ? { ok: false, status: 500, text: async () => '' }
        : { ok: true, status: 200, headers: { get: () => '1' }, text: async () => SHORT.join('\n') };
      return n === 1 ? new Promise((resolve) => { releaseFirst = () => resolve(res); }) : Promise.resolve(res);
    };
    const panel = window.document.createElement('div');
    window.document.body.appendChild(panel);
    try {
      const first = np.loadLiveLogs(panel, '/api/history/k/p1/log', null);
      await np.loadLiveLogs(panel, '/api/history/k/p1/log', null);
      panel.dataset.loaded = '1';
      releaseFirst();
      await first;
      assert.equal(panel.dataset.loaded, '1', `${late}: the earlier load leaves the panel's stamp alone`);
      assert.doesNotMatch(panel.textContent, /Could not load logs/, late);
      panel.__setLogSource(['refiner']);
      assert.equal(panel.querySelector('.log-f-source').value, 'refiner', `${late}: the shown bar answers the graph`);
    } finally {
      panel.remove();
    }
  }
});

test('a resumed run seeds its log from the last lines only', async () => {
  const server = logServer(LONG);
  const { window } = await bootDetail({ detail: LOGS_DETAIL, arms: server.arm });
  const np = window.__np;
  const runId = app.uid('seed');
  np.upsertRun({ runId, title: 't', projectDir: '/tmp/proj', status: 'starting' });
  await np.seedResumedLog(runId, null, '/api/history/k/p1/log');
  assert.deepEqual(server.asked, [`tail=${TAIL}`]);
  const texts = np.getRun(runId).logLines.map((l) => l.text);
  assert.equal(texts.length, TAIL, 'the pane keeps its cap');
  assert.deepEqual([texts[0], texts.at(-2)], ['line 71', 'line 119'], 'the newest lines, the oldest one making room for the resume rule');
  assert.match(texts.at(-1), /resumed, continuing below/);
});
