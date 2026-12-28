import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { JSDOM } from 'jsdom';
import { useDomRelease } from './helpers/jsdom-release.mjs';
import { checkRows } from './helpers/rows.mjs';
import { readIndexHtml } from '../src/core/read-index-html.mjs';

const trackDom = useDomRelease(afterEach);

const appPath = fileURLToPath(new URL('../ui/public/app.js', import.meta.url));

const PROJECT = '/tmp/proj';

async function boot({ fetchHandler } = {}) {
  const dom = trackDom(new JSDOM(readIndexHtml(), { url: 'http://localhost:4317/' }));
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

  window.fetch = (u, opts) => {
    if (fetchHandler) {
      const r = fetchHandler(String(u), opts || {});
      if (r) return r;
    }
    if (String(u).includes('/api/projects')) {
      return Promise.resolve({
        ok: true, status: 200,
        json: async () => ({ projects: [{ name: 'proj', path: PROJECT, exists: true }] }),
      });
    }
    return Promise.resolve({
      ok: true, status: 200,
      json: async () => ({ config: { steps: {}, customModels: [] }, models: [], efforts: [] }),
    });
  };

  for (const k of ['window', 'document', 'location', 'localStorage', 'WebSocket', 'fetch', 'navigator']) {
    try {
      Object.defineProperty(globalThis, k, { value: window[k], configurable: true, writable: true });
    } catch {}
  }
  globalThis.window = window;
  globalThis.document = window.document;

  await import(pathToFileURL(appPath).href + `?b=${Date.now()}_${Math.random()}`);
  await new Promise((r) => setTimeout(r, 0));

  return { window, wsBox };
}

async function settle(window, n = 4) {
  for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 0));
}

function go(window, hash) {
  window.location.hash = hash;
  window.dispatchEvent(new window.Event('hashchange'));
}

const KEY = 'proj-alpha-abcd1234';
const ID = 'fcec04e8';
const DETAIL_URL = `/api/history/${KEY}/${ID}`;
const detailHash = `history/${KEY}/${ID}`;

const ROW = {
  id: ID, projectKey: KEY, projectName: 'Alpha', projectDir: PROJECT,
  title: 'Add the thing', status: 'done', startedAt: '2026-08-18T10:00:00Z',
  branch: 'worca-cc/thing-fcec04e8', sourceBranch: 'master', mtime: 1,
  pauseReason: null, retainedWork: null,
};

const STEPPER = {
  version: 1,
  steps: [
    { kind: 'preflight', nodes: [{ id: 'preflight', label: 'Preflight', sub: 'checks' }] },
    { kind: 'agents', nodes: [{ id: 's0_0', key: 'planner', uiPhase: 'plan', label: 'Plan', color: 'violet', cycles: false }] },
    { kind: 'agents', nodes: [
      { id: 's1_0', key: 'implementer', uiPhase: 'implement', label: 'Implementation', color: 'peach', cycles: false },
      { id: 's1_1', key: 'reviewer', uiPhase: 'review', label: 'Review', color: 'blue', cycles: true },
    ] },
    { kind: 'done', nodes: [{ id: 'done', label: 'Done', sub: 'complete' }] },
  ],
  feedbacks: [],
};

const LOG_NDJSON = [
  { ts: '2026-08-18T10:00:00Z', source: 'preflight', level: 'info', text: 'Detected tool: graphify' },
  { ts: '2026-08-18T10:00:01Z', source: 'planner', level: 'info', text: 'planning the work', stepIndex: 0, cycle: 1 },
  { ts: '2026-08-18T10:00:02Z', source: 'implementer', level: 'info', text: 'writing code', stepIndex: 1, cycle: 1 },
  { ts: '2026-08-18T10:00:03Z', source: 'implementer ▸ research auth', level: 'info', text: 'sub-agent line', stepIndex: 1, cycle: 1, sub: true },
  { ts: '2026-08-18T10:00:04Z', source: 'reviewer', level: 'warn', text: 'one nitpick', stepIndex: 1, cycle: 1 },
].map((r) => JSON.stringify(r)).join('\n');

const DETAIL = {
  state: {
    id: ID, title: ROW.title, status: 'done', startedAt: ROW.startedAt,
    stepper: STEPPER, steps: [], subAgents: [],
    branch: { source: 'master', feature: ROW.branch, worktreeDir: '/tmp/wt' },
    prompt: 'Add the thing.',
  },
  results: null, overview: null, clarify: { questions: [], answers: [] },
  reviews: [], stepQuestions: [],
  artifacts: [{ kind: 'live-log', relPath: 'live-log.ndjson' }],
  auditMarkdown: '# saved',
};

const DAY = 86400000;
const okBudget = () => ({
  pipelineLimitUsd: 5, totalLimitUsd: 50, resetPeriod: 'monthly',
  windowStartMs: Date.now() - 3 * DAY, windowEndMs: Date.now() + 4 * DAY,
  msUntilReset: 4 * DAY, windowSpendUsd: 12.5, allTimeSpendUsd: 12.5,
  remainingUsd: 37.5, blocked: false,
});

const ok = (body) => Promise.resolve({ ok: true, status: 200, json: async () => body });
const okText = (body) => Promise.resolve({ ok: true, status: 200, text: async () => body });
const fail = (status, body) => Promise.resolve({ ok: false, status, json: async () => body });

function historyArms(box) {
  return (url) => {
    if (url.endsWith('/api/history/pr')) return ok({ ok: true });
    if (url.endsWith('/diff')) return fail(404, { error: 'no diff' });
    if (url.split('?')[0].endsWith('/log')) return box.log == null ? fail(404, { error: 'no log' }) : okText(box.log);
    if (url.endsWith('/api/history')) return ok({ pipelines: [ROW], ghAvailable: false });
    if (url.endsWith(DETAIL_URL)) return ok(box.detail);
    if (url.endsWith('/api/budget')) return ok(okBudget());
    return null;
  };
}

async function openDetail({ detail = DETAIL, log = LOG_NDJSON, arms = null } = {}) {
  const box = { detail, log };
  const base = historyArms(box);
  const ctx = await boot({ fetchHandler: (url, opts) => (arms && arms(url, opts)) || base(url, opts) });
  go(ctx.window, detailHash);
  await settle(ctx.window, 6);
  return ctx;
}

const $ = (window, sel) => window.document.querySelector(sel);
const click = (window, node) => node.dispatchEvent(new window.Event('click', { bubbles: true }));
const srcTexts = (sec) => [...sec.querySelectorAll('.log .log-src')].map((n) => n.textContent);

async function openLogsTab(window) {
  click(window, $(window, '#hist-detail .hd-tab[data-sec="logs"]'));
  await settle(window, 4);
  return $(window, '#hist-detail .hd-sec[data-sec="logs"]');
}

test('__setLogSource picks the first candidate the run actually logged under, and keeps sub-agent lines', async () => {
  const ctx = await openDetail();
  const sec = await openLogsTab(ctx.window);

  sec.__setLogSource(['implement', 'implementer']);

  assert.equal(sec.querySelector('.log-f-source').value, 'implementer');
  assert.deepEqual(srcTexts(sec), ['[implementer]', '[implementer ▸ research auth]']);
});

test('__setLogSource injects an option for a source never logged under, exactly once on re-apply', async () => {
  const ctx = await openDetail();
  const sec = await openLogsTab(ctx.window);
  const sel = sec.querySelector('.log-f-source');
  const before = sel.options.length;
  await checkRows([
    { name: '__setLogSource injects an option for a source the run never logged under', run: () => {
      sec.__setLogSource(['refiner']);

      assert.equal(sel.value, 'refiner');
      assert.ok([...sel.options].some((o) => o.value === 'refiner'), 'the absent source is offered, not swallowed');
      assert.equal(sec.querySelector('.log').textContent, '(no lines match the filter)');
    } },
    { name: 're-applying an absent source does not duplicate its injected option', run: () => {
      sec.__setLogSource(['refiner']);
      sec.__setLogSource(['refiner']);
      sec.__setLogSource(['refiner']);

      assert.equal([...sel.options].filter((o) => o.value === 'refiner').length, 1, 'exactly one injected option');
      assert.equal(sel.options.length, before + 1, 'the dropdown does not grow on re-click');
      assert.equal(sel.value, 'refiner');
    } },
  ]);
});

test('a source intent parked before the log fetch resolves is applied on paint and survives a failed fetch for the retry', async () => {
  await checkRows([
    { name: 'a source intent parked BEFORE the fetch resolves is applied once the panel paints', run: async () => {
      const ctx = await openDetail();
      const w = ctx.window;
      const sec = $(w, '#hist-detail .hd-sec[data-sec="logs"]');
      assert.equal(sec.dataset.loaded, undefined, 'the Logs tab starts unbuilt');

      sec.__pendingLogSource = ['planner'];
      click(w, $(w, '#hist-detail .hd-tab[data-sec="logs"]'));
      await settle(w, 4);

      assert.equal(sec.querySelector('.log-f-source').value, 'planner');
      assert.deepEqual(srcTexts(sec), ['[planner]']);
      assert.equal(sec.__pendingLogSource, null, 'the intent is drained exactly once');
    } },
    { name: 'a failed log fetch keeps a parked intent alive for the retry', run: async () => {
      let attempts = 0;
      const ctx = await openDetail({
        arms: (url) => {
          if (!url.split('?')[0].endsWith('/log')) return null;
          attempts += 1;
          return attempts === 1 ? fail(500, { error: 'boom' }) : okText(LOG_NDJSON);
        },
      });
      const w = ctx.window;
      const sec = $(w, '#hist-detail .hd-sec[data-sec="logs"]');

      sec.__pendingLogSource = ['planner'];
      click(w, $(w, '#hist-detail .hd-tab[data-sec="logs"]'));
      await settle(w, 4);

      assert.match(sec.querySelector('.log').textContent, /Could not load logs: HTTP 500/);
      assert.equal(sec.dataset.loaded, '', 'the failed load re-arms the tab');
      assert.deepEqual(sec.__pendingLogSource, ['planner'], 'the intent survives the failure');

      click(w, $(w, '#hist-detail .hd-tab[data-sec="overview"]'));
      click(w, $(w, '#hist-detail .hd-tab[data-sec="logs"]'));
      await settle(w, 4);

      assert.equal(attempts, 2, 'switching back re-issued the fetch');
      assert.equal(sec.querySelector('.log-f-source').value, 'planner');
      assert.deepEqual(srcTexts(sec), ['[planner]']);
      assert.equal(sec.__pendingLogSource, null);
    } },
  ]);
});
