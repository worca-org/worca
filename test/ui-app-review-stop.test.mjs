// test/ui-app-review-stop.test.mjs — the run page names a reviewer stop (live and saved) and keeps the user's stop as it was.
// boot() is a local copy of the jsdom harness in test/ui-attribution.test.mjs.
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { JSDOM } from 'jsdom';
import { useDomRelease } from './helpers/jsdom-release.mjs';
import { checkRows } from './helpers/rows.mjs';
import { readIndexHtml } from '../src/core/read-index-html.mjs';

const appPath = fileURLToPath(new URL('../ui/public/app.js', import.meta.url));

const trackDom = useDomRelease(afterEach);

const ok = (body) => Promise.resolve({ ok: true, status: 200, json: async () => body });
const fail = (status, body) => Promise.resolve({ ok: false, status, json: async () => body });

async function boot({ fetchHandler, whoami = null } = {}) {
  const dom = new JSDOM(readIndexHtml(), { url: 'http://localhost:4317/' });
  trackDom(dom);
  const { window } = dom;
  window.Element.prototype.scrollIntoView = function () {};
  const wsBox = { ws: null };
  window.WebSocket = class {
    constructor() { this.readyState = 1; this._listeners = {}; wsBox.ws = this; }
    send() {}
    close() {}
    addEventListener(type, fn) { (this._listeners[type] ||= []).push(fn); }
    dispatch(type, evt) { (this._listeners[type] || []).forEach((fn) => fn(evt)); }
  };
  const calls = [];
  window.fetch = (u, opts) => {
    calls.push(String(u));
    if (whoami && String(u).endsWith('/api/whoami')) return ok(whoami);
    if (fetchHandler) { const r = fetchHandler(String(u), opts || {}); if (r) return r; }
    if (String(u).includes('/api/projects')) return ok({ projects: [] });
    return ok({ config: { steps: {}, customModels: [] }, models: [], efforts: [] });
  };
  for (const k of ['window', 'document', 'location', 'localStorage', 'WebSocket', 'fetch', 'navigator']) {
    try { Object.defineProperty(globalThis, k, { value: window[k], configurable: true, writable: true }); } catch { /* read-only */ }
  }
  globalThis.window = window;
  globalThis.document = window.document;
  await import(pathToFileURL(appPath).href + `?b=${Date.now()}_${Math.random()}`);
  await settle(window);
  const dispatch = (msg) => wsBox.ws.dispatch('message', { data: JSON.stringify(msg) });
  return { window, doc: window.document, wsBox, dispatch, calls };
}

async function settle(window, n = 4) {
  for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 0));
}
function go(window, hash) {
  window.location.hash = hash;
  window.dispatchEvent(new window.Event('hashchange'));
}

const KEY = 'proj-alpha-abcd1234';
const DETAIL_ROW = { id: 'fcec04e8', projectKey: KEY, projectName: 'Alpha', projectDir: '/tmp/proj', title: 'Fix it', status: 'done', startedAt: '2026-08-17T20:54:42Z', mtime: 1 };
const detailOf = (state) => ({
  state: { id: DETAIL_ROW.id, title: 'Fix it', status: 'done', startedAt: DETAIL_ROW.startedAt, stepper: null, steps: [], subAgents: [], totalCostUsd: 1, totalActiveMs: 60000, branch: null, prompt: 'x', ...state },
  results: null, overview: null, clarify: { questions: [], answers: [] }, reviews: [], stepQuestions: [], artifacts: [], auditMarkdown: '# saved',
});


const stopRow = (doc, screen) => doc.querySelector(`${screen} .rd-sheet .rov-lead > .rov-need`);
const hello = (ctx, runId) => ctx.dispatch({ type: 'hello', runs: [{ runId, pipelineId: DETAIL_ROW.id, title: 'Fix it', projectDir: '/tmp/proj',
  status: 'running', kind: 'run', startedAt: DETAIL_ROW.startedAt }] });
const liveBoot = () => boot({ fetchHandler: (u) => (u.endsWith('/api/history') ? ok({ pipelines: [], ghAvailable: false }) : null) });

test('the run page says who ended a stopped run: the reviewer with its reason, a person as before', async () => {
  await checkRows([
    { name: 'live: a state frame with reviewStop reads "Stopped by the reviewer: …"', run: async () => {
      const ctx = await liveBoot();
      hello(ctx, 'r-rs1');
      go(ctx.window, 'running/r-rs1');
      await settle(ctx.window, 6);
      ctx.dispatch({ type: 'state', runId: 'r-rs1', id: DETAIL_ROW.id, status: 'stopped', reviewStop: { reason: 'The base check failed.', nodeId: 'n_review' } });
      ctx.dispatch({ type: 'done', runId: 'r-rs1', status: 'stopped' });
      await settle(ctx.window, 6);
      const row = stopRow(ctx.doc, '#run-detail');
      assert.equal(row.dataset.need, 'stopped');
      assert.match(row.querySelector('.rov-need-text').textContent, /^Stopped by the reviewer: The base check failed\. Finished at \d\d:\d\d\.$/);
    } },
    { name: 'saved: the detail state\'s reviewStop gives the same text', run: async () => {
      const detail = detailOf({ status: 'stopped', reviewStop: { reason: 'The base check failed.', nodeId: 'n_review' } });
      const ctx = await boot({ fetchHandler: (u) => {
        if (u.endsWith('/api/history/pr')) return ok({ ok: true });
        if (u.endsWith('/diff')) return fail(404, { error: 'no diff' });
        if (u.endsWith('/log')) return fail(404, { error: 'no log' });
        if (u.endsWith('/api/history')) return ok({ pipelines: [{ ...DETAIL_ROW, status: 'stopped' }], ghAvailable: false });
        if (u.endsWith(`/api/history/${KEY}/${DETAIL_ROW.id}`)) return ok(detail);
        return null;
      } });
      go(ctx.window, `history/${KEY}/${DETAIL_ROW.id}`);
      await settle(ctx.window, 8);
      const row = stopRow(ctx.doc, '#hist-detail');
      assert.match(row.querySelector('.rov-need-text').textContent, /^Stopped by the reviewer: The base check failed\./);
    } },
    { name: 'a user stop without reviewStop still reads "Stopped by you."', run: async () => {
      const ctx = await boot({ whoami: { name: 'me@example.com', source: 'access', shared: true },
        fetchHandler: (u) => (u.endsWith('/api/history') ? ok({ pipelines: [], ghAvailable: false }) : null) });
      hello(ctx, 'r-rs3');
      go(ctx.window, 'running/r-rs3');
      await settle(ctx.window, 6);
      ctx.dispatch({ type: 'state', runId: 'r-rs3', id: DETAIL_ROW.id, status: 'stopped', lastAction: { kind: 'stop', by: 'me@example.com' } });
      ctx.dispatch({ type: 'done', runId: 'r-rs3', status: 'stopped' });
      await settle(ctx.window, 6);
      assert.match(stopRow(ctx.doc, '#run-detail').querySelector('.rov-need-text').textContent, /^Stopped by you\. Finished at \d\d:\d\d\.$/);
    } },
  ]);
});

test('the Runs list: a saved run the reviewer stopped reads "Stopped by the reviewer", its reason is the line\'s tooltip', async () => {
  const ctx = await boot({ fetchHandler: (u) => (u.endsWith('/api/history')
    ? ok({ pipelines: [{ ...DETAIL_ROW, status: 'stopped', reviewStop: { reason: 'The base check failed.' } }], ghAvailable: false }) : null) });
  go(ctx.window, 'runs');
  await settle(ctx.window, 8);
  const sub = ctx.doc.querySelector(`.runs-item[data-row-key*="${DETAIL_ROW.id}"] .runs-row-sub`);
  assert.ok(sub, 'the saved row is listed');
  assert.match(sub.textContent, /^Stopped by the reviewer/);
  assert.equal(sub.title, 'Stopped by the reviewer: The base check failed.');
});
