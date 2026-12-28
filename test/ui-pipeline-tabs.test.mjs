import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';
import { useDomRelease } from './helpers/jsdom-release.mjs';
import { checkRows } from './helpers/rows.mjs';
import { readIndexHtml } from '../src/core/read-index-html.mjs';

const trackDom = useDomRelease(afterEach);

const __dir = dirname(fileURLToPath(import.meta.url));
const root = join(__dir, '..', 'ui', 'public');
const appPath = join(root, 'app.js');
const PROJECT = '/tmp/proj';

async function boot() {
  const dom = trackDom(new JSDOM(readIndexHtml(), { url: 'http://localhost:4317/' }));
  const { window } = dom;
  window.Element.prototype.scrollIntoView = function () {};
  let lastWs = null;
  window.WebSocket = class { constructor() { this.readyState = 1; this._l = {}; lastWs = this; }
    send() {} close() {} addEventListener(t, fn) { (this._l[t] ||= []).push(fn); } };
  window.fetch = (url) => String(url).includes('/api/projects')
    ? Promise.resolve({ ok: true, status: 200, json: async () => ({ projects: [{ name: 'proj', path: PROJECT, exists: true }] }) })
    : Promise.resolve({ ok: true, status: 200, json: async () => ({ config: { steps: {}, customModels: [] }, models: [], efforts: [], pipelines: 0, projects: 0, workspaces: 0 }) });
  for (const k of ['window', 'document', 'location', 'localStorage', 'WebSocket', 'fetch', 'navigator']) {
    try { Object.defineProperty(globalThis, k, { value: window[k], configurable: true, writable: true }); } catch {}
  }
  globalThis.window = window; globalThis.document = window.document;
  window.localStorage.clear();
  await import(pathToFileURL(appPath).href + `?b=${Date.now()}_${Math.random()}`);
  await new Promise((r) => setTimeout(r, 0));
  const open = () => lastWs._l.open?.forEach((fn) => fn());
  const recv = (obj) => lastWs._l.message.forEach((fn) => fn({ data: JSON.stringify(obj) }));
  open();
  return { window, recv };
}
const settle = async (n = 3) => { for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 0)); };
const groupRow = (doc, runId) => doc.querySelector(`#runs-list a.runs-row[data-run-id="${runId}"]`);
const showRuns = async (window) => {
  window.location.hash = 'runs';
  window.dispatchEvent(new window.Event('hashchange'));
  await settle();
};
const openRun = async (window, runId) => {
  window.location.hash = `running/${runId}`;
  window.dispatchEvent(new window.Event('hashchange'));
  await settle();
};

const live = (runId, extra = {}) => ({
  runId, title: runId, projectDir: PROJECT, status: 'running', kind: 'run',
  startedAt: '10:00:00', pendingQuestion: null, ...extra,
});

test('hello with two live pipelines lists both in Runs + live badge', async () => {
  const { window, recv } = await boot();
  recv({ type: 'hello', runs: [live('auth-fix'), live('seo-pSEO')] });
  await showRuns(window);
  assert.ok(groupRow(window.document, 'auth-fix') && groupRow(window.document, 'seo-pSEO'));
  assert.equal(window.document.querySelector('#nav-running-children'), null, 'no per-run rows in the sidebar');
  assert.equal(window.document.querySelector('#nav-running-count').textContent, '2');
});

test('#running/<id> opens the run in the pane beside the intact list, and finishing it keeps its detail page (no redirect)', async () => {
  const { window, recv } = await boot();
  recv({ type: 'hello', runs: [live('auth-fix'), live('seo-pSEO')] });
  window.location.hash = 'running/auth-fix';
  window.dispatchEvent(new window.Event('hashchange'));
  await settle();
  await checkRows([
    { name: '#running/<id> opens the run in the pane and leaves the list intact', run: async () => {
      const rows = window.document.querySelectorAll('#runs-list a.runs-row[data-run-id]');
      assert.deepEqual([...rows].map((a) => a.dataset.runId).sort(), ['auth-fix', 'seo-pSEO']);
      assert.ok(window.document.querySelector('#run-shell').classList.contains('detail-open'));
      assert.equal(window.document.querySelector('#run-detail .rd-title').textContent, 'auth-fix');
    } },
    { name: 'finishing the open run keeps its detail page', run: async () => {
      recv({ type: 'done', runId: 'auth-fix', status: 'done' });
      assert.equal(window.location.hash.replace(/^#/, ''), 'running/auth-fix', 'no redirect');
      assert.ok(window.document.querySelector('#run-shell').classList.contains('detail-open'));
    } },
  ]);
});

test('a run finishing live lingers in the Runs list, then drops once opened', async () => {
  const { window, recv } = await boot();
  recv({ type: 'hello', runs: [live('auth-fix')] });
  recv({ type: 'done', runId: 'auth-fix', status: 'done' });
  await showRuns(window);
  const row = groupRow(window.document, 'auth-fix');
  assert.ok(row, 'lingerer still present');
  assert.equal(row.dataset.state, 'ready', 'a finished run with no PR reads Ready');
  await openRun(window, 'auth-fix');
  await showRuns(window);
  assert.equal(groupRow(window.document, 'auth-fix'), null, 'acknowledged run drops from the live rows');
});

test('opening a run while LIVE does not suppress its later linger', async () => {
  const { window, recv } = await boot();
  recv({ type: 'hello', runs: [live('auth-fix')] });
  await openRun(window, 'auth-fix');
  await showRuns(window);
  recv({ type: 'done', runId: 'auth-fix', status: 'done' });
  await settle();
  const row = groupRow(window.document, 'auth-fix');
  assert.ok(row, 'finished run still lingers (not acknowledged by live-open)');
  assert.equal(row.dataset.state, 'ready', 'a finished run with no PR reads Ready');
});

test('a run ending live shows its state: failed reads failed; paused reads paused and stays a live row even once opened', async () => {
  const { window, recv } = await boot();
  recv({ type: 'hello', runs: [live('auth-fix'), live('seo-pSEO')] });
  recv({ type: 'done', runId: 'auth-fix', status: 'paused' });
  recv({ type: 'done', runId: 'seo-pSEO', status: 'error' });
  await checkRows([
    { name: 'a paused run stays a live row with the paused state, even once opened', run: async () => {
      await showRuns(window);
      assert.equal(groupRow(window.document, 'auth-fix').dataset.state, 'paused');
      await openRun(window, 'auth-fix');
      await showRuns(window);
      assert.ok(groupRow(window.document, 'auth-fix'), 'opening a paused run does NOT drop it');
    } },
    { name: 'a run failing live shows the failed state', run: async () => {
      await showRuns(window);
      assert.equal(groupRow(window.document, 'seo-pSEO').dataset.state, 'failed');
    } },
  ]);
});

test('resuming a paused run carries the pre-pause log into the resumed run', async () => {
  const { window, recv } = await boot();
  const origFetch = window.fetch;
  window.fetch = (url, opts) => {
    const u = String(url);
    if (u.includes('/api/resume')) {
      return Promise.resolve({ ok: true, status: 200, json: async () => ({ ok: true, runId: 'auth-fix-2', pipelineId: 'auth-fix' }) });
    }
    if (u.includes('/log')) return Promise.resolve({ ok: true, status: 200, text: async () => '' });
    return origFetch(url, opts);
  };
  globalThis.fetch = window.fetch;

  recv({ type: 'hello', runs: [live('auth-fix', { pipelineId: 'auth-fix' })] });
  recv({ type: 'log', runId: 'auth-fix', text: 'PRE_PAUSE_LINE', ts: 1 });
  recv({ type: 'done', runId: 'auth-fix', status: 'paused' });

  window.location.hash = 'running/auth-fix';
  window.dispatchEvent(new window.Event('hashchange'));
  await settle();
  const btn = window.document.querySelector('#run-detail .rd-pause');
  assert.ok(btn && !btn.hidden, 'the run page offers the control');
  assert.equal(btn.dataset.action, 'resume', 'as Resume on the paused run');
  btn.click();
  await settle();

  assert.equal(window.location.hash, '#running/auth-fix-2', 'resume lands on the resumed run');
  assert.ok(groupRow(window.document, 'auth-fix-2'), 'resumed run (new runId) row present');
  window.location.hash = 'running/auth-fix-2/details/logs';
  window.dispatchEvent(new window.Event('hashchange'));
  for (let i = 0; i < 6; i++) await new Promise((r) => setTimeout(r, 0));
  const box = window.document.querySelector('#run-detail .rd-sec[data-sec="logs"] .log');
  assert.ok(box, 'the run page renders the Live log');
  assert.match(box.textContent, /PRE_PAUSE_LINE/, 'pre-pause log carried into the resumed run');
  assert.equal(
    groupRow(window.document, 'auth-fix'), null,
    'old paused run row dropped (no split/dup)'
  );
});

test('a live non-pipeline run renders nowhere in Runs', async () => {
  const { window, recv } = await boot();
  recv({ type: 'hello', runs: [live('scan-1', { kind: 'scan' })] });
  const tabs = window.document.querySelectorAll('#nav-running-children .nav-child');
  assert.equal(tabs.length, 0, 'scan gets no pipeline tab');
  window.location.hash = 'runs';
  window.dispatchEvent(new window.Event('hashchange'));
  await settle();
  const rows = window.document.querySelectorAll('#runs-list .runs-row');
  assert.equal(rows.length, 0, 'and no row either');
  assert.ok(window.document.querySelector('#runs-list .runs-note'), 'the list shows its empty note');
});

test('Runs badges: the live count is a grey number hidden at zero and behind the Needs-you pill; a paused run counts in the amber Needs-you pill', async () => {
  const { window, recv } = await boot();
  const snap = () => {
    const badge = window.document.querySelector('#nav-running-count');
    const needs = window.document.querySelector('#nav-needs-count');
    return { text: badge.textContent, grey: badge.classList.contains('n-grey'), green: badge.classList.contains('n-run'),
      hidden: badge.hidden, needs: needs.textContent, needsHidden: needs.hidden };
  };
  const zero = snap();
  recv({ type: 'hello', runs: [live('auth-fix'), live('seo-pSEO')] });
  const both = snap();
  recv({ type: 'done', runId: 'auth-fix', status: 'paused' });
  const paused = snap();
  recv({ type: 'done', runId: 'seo-pSEO', status: 'done' });
  const finished = snap();
  await checkRows([
    { name: 'a paused pipeline counts in the amber Needs-you pill, and the live count steps aside for it', run: () => {
      assert.equal(both.needsHidden, true, 'Needs-you pill hidden at zero');
      assert.equal(paused.text, '1', 'the live count still counts the one running');
      assert.equal(paused.hidden, true, 'one badge: hidden while the Needs-you pill shows');
      assert.equal(paused.needs, '1');
      assert.equal(paused.needsHidden, false);
    } },
    { name: 'the live count is a grey number, hidden at zero, never green', run: () => {
      assert.equal(zero.text, '0');
      assert.equal(zero.hidden, true, 'a zero is hidden; the element keeps its number');
      assert.equal(both.text, '2');
      assert.equal(both.hidden, false);
      assert.ok(both.grey, 'a plain grey number');
      assert.equal(finished.text, '0');
      assert.equal(finished.hidden, true);
      for (const s of [zero, both, paused, finished]) assert.equal(s.green, false, 'no green .n-run');
    } },
  ]);
});

test('run-created broadcast lists the run under its project without a reload', async () => {
  const { window, recv } = await boot();
  recv({ type: 'hello', runs: [] });
  recv({ type: 'run-created', runId: 'fresh', title: 'fresh run', projectDir: PROJECT, kind: 'run', status: 'starting', startedAt: '10:00:00' });
  await showRuns(window);
  const row = groupRow(window.document, 'fresh');
  assert.ok(row, 'row present without a reload');
  assert.equal(row.closest('.runs-sec').dataset.section, 'running', 'listed under Running without a reload');
  assert.equal(window.document.querySelector('#nav-running-count').textContent, '1');
});
