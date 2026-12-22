// test/requirements-app.test.mjs — app.js wiring of the Requirements page: flag gate, routing, frame relay.
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';
import { useDomRelease } from './helpers/jsdom-release.mjs';
import { readIndexHtml } from '../src/core/read-index-html.mjs';

const trackDom = useDomRelease(afterEach);
// boot() points globalThis.fetch at the test window's fake; put Node's own back after each test.
const realFetch = Object.getOwnPropertyDescriptor(globalThis, 'fetch');
afterEach(() => {
  if (realFetch) Object.defineProperty(globalThis, 'fetch', realFetch);
  else delete globalThis.fetch;
});
const root = join(dirname(fileURLToPath(import.meta.url)), '..', 'ui', 'public');
const html = readIndexHtml();
const tick = () => new Promise((r) => setTimeout(r, 0));
const settle = async () => { for (let i = 0; i < 5; i++) await tick(); };
const hidden = (doc, view) => doc.querySelector(`[data-view="${view}"]`).classList.contains('hidden');

/** `answer(url, opts)`: a test's own answer to a request, or null for the empty one. */
async function boot(flags, answer = () => null) {
  const dom = trackDom(new JSDOM(html, { url: 'http://localhost:4317/' }));
  const { window } = dom;
  window.Element.prototype.scrollIntoView = function () {};
  let ws = null;
  window.WebSocket = class { constructor() { this.readyState = 1; this._l = {}; ws = this; }
    send() {} close() {} addEventListener(t, fn) { (this._l[t] ||= []).push(fn); } };
  const urls = [];
  window.fetch = (u, opts = {}) => {
    urls.push(String(u));
    const body = answer(String(u), opts) || (String(u).includes('/api/requirements') ? { features: [] } : { config: { steps: {}, customModels: [] }, models: [], efforts: [], projects: [], pipelines: 0, workspaces: 0 });
    return Promise.resolve({ ok: true, status: 200, json: async () => body, text: async () => JSON.stringify(body) });
  };
  for (const k of ['window', 'document', 'location', 'localStorage', 'WebSocket', 'fetch', 'navigator']) {
    try { Object.defineProperty(globalThis, k, { value: window[k], configurable: true, writable: true }); } catch {}
  }
  globalThis.window = window; globalThis.document = window.document;
  window.localStorage.clear();
  await import(pathToFileURL(join(root, 'app.js')).href + `?b=${Date.now()}_${Math.random()}`);
  await tick();
  ws._l.open?.forEach((fn) => fn());
  const recv = (obj) => ws._l.message.forEach((fn) => fn({ data: JSON.stringify(obj) }));
  recv({ type: 'hello', bootId: 'b', runs: [], flags });
  await settle();
  const reqCalls = () => urls.filter((u) => u.includes('/api/requirements')).length;
  return { window, doc: window.document, recv, reqCalls };
}

test('flag off: a deep link to the Requirements page lands on Chat', async () => {
  const { window, doc } = await boot({ requirements: false });
  window.location.hash = 'requirements/feature/1';
  await settle();
  assert.equal(hidden(doc, 'requirements'), true);
  assert.equal(hidden(doc, 'chat'), false);
});

test('flag on: #requirements shows the page and loads the list', async () => {
  const { window, doc, reqCalls } = await boot({ requirements: true });
  window.location.hash = 'requirements';
  await settle();
  assert.equal(hidden(doc, 'requirements'), false);
  assert.ok(reqCalls() > 0, 'fetched /api/requirements');
});

test('requirements-changed repaints only the open Requirements page', async () => {
  const { window, doc, recv, reqCalls } = await boot({ requirements: true });
  window.location.hash = 'runs';
  await settle();
  const before = reqCalls();
  recv({ type: 'requirements-changed', seq: 1 });
  await settle();
  assert.equal(reqCalls(), before, 'no fetch while another page is shown');
  window.location.hash = 'requirements';
  await settle();
  const open = reqCalls();
  recv({ type: 'requirements-changed', seq: 1 });
  await settle();
  assert.ok(reqCalls() > open, 'a fetch while the Requirements page is shown');
  assert.equal(hidden(doc, 'requirements'), false);
});

test('turning the flag off while the page is open leaves it for Chat', async () => {
  const { window, doc, recv } = await boot({ requirements: true });
  window.location.hash = 'requirements';
  await settle();
  assert.equal(hidden(doc, 'requirements'), false);
  recv({ type: 'flags', flags: { requirements: false } });
  await settle();
  assert.equal(hidden(doc, 'requirements'), true);
  assert.equal(hidden(doc, 'chat'), false);
});

test('a brief frame reaches the view with its key: the brief page of that scope repaints, another scope does not', async () => {
  const { window, recv } = await boot({ requirements: true });
  const urls = [];
  const was = window.fetch;
  window.fetch = (u, o) => { urls.push(String(u)); return was(u, o); };
  globalThis.fetch = window.fetch;
  window.location.hash = `requirements/brief/workspace/${encodeURIComponent('ws:1')}`;
  await settle();
  const page = '/api/requirements/brief/workspace/ws%3A1';
  const n = () => urls.filter((u) => u === page).length;
  const open = n();
  assert.ok(open > 0, 'the brief page fetched its scope');
  recv({ type: 'requirements-changed', brief: 'workspace:other' });
  await settle();
  assert.equal(n(), open, 'another scope: no fetch');
  recv({ type: 'requirements-changed', brief: 'workspace:ws:1' });
  await settle();
  assert.equal(n(), open + 1, 'its own scope: one fetch');
});

const feature = (ok, over = {}) => ({ seq: 4, id: 'FEAT-4', scopeType: 'project', scopeKey: 'shop-1', title: 'Cancel order', status: 'done', state: ok ? 'ready' : 'decide',
  rounds: 1, costUsd: 0, busy: false, orientation: null, pending: null, lastError: null, starts: [], unaskedRejections: [], changedSinceStart: [],
  spec: { goal: { text: 'Cancel', measure: '' }, actors: [], flow: [], edgeCases: [], rules: [], outOfScope: [], criteria: [], assumptions: [], openQuestions: [], edited: {} },
  readiness: { ok, passed: ok ? 1 : 0, total: 1, overridable: true, checks: [{ key: 'goal', ok, label: 'Goal with a success measure', hint: '' }] }, ...over });

test('leaving the Requirements page closes its open dialog and gives the app back: nothing is left inert', async () => {
  const { window, doc } = await boot({ requirements: true }, (url) => (url === '/api/requirements/4' ? { feature: feature(false), turns: [] } : null));
  window.location.hash = 'requirements/feature/4';
  await settle();
  doc.querySelector('[data-ui="start-anyway"]').click();
  await settle();
  assert.ok(doc.querySelector('.req-dialog'), 'the start-before-Ready dialog');
  assert.equal(doc.getElementById('requirements-host').hasAttribute('inert'), true, 'the page behind it');
  window.location.hash = 'runs';
  await settle();
  assert.equal(hidden(doc, 'runs'), false);
  assert.deepEqual([doc.querySelectorAll('.req-dialog').length, doc.getElementById('requirements-host').hasAttribute('inert')], [0, false]);
});

test('a run started from a feature opens on its own page', async () => {
  const { window, doc, recv } = await boot({ requirements: true }, (url, opts) => {
    if (url === '/api/requirements/4') return { feature: feature(true), turns: [] };
    if (url === '/api/requirements/4/start' && opts.method === 'POST') return { runId: 'r9', version: 1, feature: feature(true, { state: 'started' }), turns: [] };
    return url === '/api/requirements/4/note-check' ? { conflicts: [] } : null;
  });
  window.location.hash = 'requirements/feature/4';
  await settle();
  doc.querySelector('[data-ui="start-go"]').click();
  await settle();
  recv({ type: 'hello', bootId: 'b', flags: { requirements: true }, runs: [{ runId: 'r9', status: 'running', title: 'Cancel order', projectDir: '/p/shop' }] });
  doc.querySelector('[data-ui="runsetup-go"]').click();
  await settle();
  await settle();
  assert.equal(window.location.hash, '#running/r9');
  assert.equal(hidden(doc, 'requirements'), true);
});
