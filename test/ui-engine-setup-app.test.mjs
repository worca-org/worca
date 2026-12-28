import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { JSDOM } from 'jsdom';
import { useDomRelease } from './helpers/jsdom-release.mjs';
import { readIndexHtml } from '../src/core/read-index-html.mjs';
import { CHAT_ENGINE_NAMES } from '../src/shared/engine-switch.mjs';

const trackDom = useDomRelease(after);
const appPath = fileURLToPath(new URL('../ui/public/app.js', import.meta.url));
const settle = async (n = 8) => { for (let i = 0; i < n; i += 1) await new Promise((r) => setTimeout(r, 0)); };
const NOT_READY = Object.fromEntries(CHAT_ENGINE_NAMES.map((e) => [e, `${e} is not installed: ${e} was not found.`]));
const CATALOG = { models: [], efforts: ['low', 'medium', 'high'], default: null, defaults: {}, askEngine: 'claude', notReady: NOT_READY,
  setupDocs: Object.fromEntries(CHAT_ENGINE_NAMES.map((e) => [e, `https://docs.example.test/${e}`])) };
const ONBOARDING = { steps: { claude: false }, done: 0, total: 9, hidden: false, welcomeSeen: true, setupFinished: true,
  claude: { bin: 'claude', hint: null, auth: null } };

const answers = { setup: {}, engines: null };
let app = null;
async function boot() {
  const dom = trackDom(new JSDOM(readIndexHtml(), { url: 'http://localhost:4317/' }));
  const { window } = dom;
  window.Element.prototype.scrollIntoView = function () {};
  let lastWs = null;
  window.WebSocket = class {
    constructor() { this.readyState = 1; this._l = {}; lastWs = this; }
    send() {}
    close() {}
    addEventListener(t, fn) { (this._l[t] ||= []).push(fn); }
  };
  const calls = [];
  const opened = [];
  window.open = (...a) => { opened.push(a); return null; };
  window.fetch = (u, opts) => {
    const url = String(u);
    if (!/^\/api\/engines\/[a-z]+\/setup$/.test(url)) calls.push(url);
    const ok = (body, status = 200) => Promise.resolve({ ok: status < 400, status, json: async () => body });
    if (url === '/api/ask/models') return ok(CATALOG);
    if (url.startsWith('/api/onboarding')) return ok(ONBOARDING);
    if (url === '/api/models') return ok({ predefined: [{ id: 'claude-sonnet-5', label: 'Sonnet 5' }], models: [], efforts: [] });
    if (url === '/api/engines' && answers.engines) return ok({ engines: answers.engines });
    const m = url.match(/^\/api\/engines\/([a-z]+)\/setup$/);
    if (m) {
      calls.push(`${opts?.method || 'GET'} ${url}`);
      const s = typeof answers.setup === 'function' ? answers.setup(m[1], opts?.method === 'POST') : answers.setup[m[1]];
      return s ? ok(s) : ok({ error: 'not a chat engine' }, 404);
    }
    if (url.startsWith('/api/ask/threads')) return ok({ threads: [], total: 0 });
    return ok({ config: { steps: {}, customModels: [] }, models: [], efforts: [], pipelines: 0, projects: 0, workspaces: 0 });
  };
  for (const k of ['window', 'document', 'location', 'localStorage', 'WebSocket', 'fetch', 'navigator']) {
    try { Object.defineProperty(globalThis, k, { value: window[k], configurable: true, writable: true }); } catch {}
  }
  globalThis.window = window;
  globalThis.document = window.document;
  window.localStorage.clear();
  window.__worcaTestHooks = { askMarkdown: async () => { throw new Error('markdown disabled here'); } };
  await import(pathToFileURL(appPath).href + `?b=${Date.now()}_${Math.random()}`);
  await settle();
  lastWs._l.open?.forEach((fn) => fn());
  await settle();
  return { window, doc: window.document, calls, opened };
}
before(async () => { app = await boot(); });
beforeEach(() => {
  const { doc } = app;
  if (!modal(doc).classList.contains('hidden')) doc.getElementById('engine-setup-close').click();
  if (doc.querySelector('.ask-pop-model')) doc.dispatchEvent(new app.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  app.calls.length = 0;
  app.opened.length = 0;
});
const page = (doc) => doc.querySelector('[data-chat-page]');
async function openRow(doc, engine) {
  page(doc).querySelector('[data-ask-model-btn]').click();
  await settle();
  const row = doc.querySelector(`.ask-pop-model [data-ask-harness="${engine}"]`);
  assert.ok(row, `a setup row for ${engine}`);
  row.click();
  await settle();
}
const modal = (doc) => doc.getElementById('engine-setup-modal');

const MISSING = (e) => ({ engine: e, state: 'missing', reason: 'not-found' });

test('Chat with no harness installed: each engine\'s row opens its dialog, never the docs', async () => {
  answers.setup = Object.fromEntries(CHAT_ENGINE_NAMES.map((e) => [e, { name: e, bin: e, installed: false, missing: NOT_READY[e], ready: false, reason: null, finding: MISSING(e) }]));
  const { doc, opened } = app;
  assert.equal(page(doc).querySelector('.ask-model-btn-label').textContent, 'Set up a harness');
  for (const e of CHAT_ENGINE_NAMES) {
    await openRow(doc, e);
    assert.equal(modal(doc).classList.contains('hidden'), false, `${e}: the dialog is open`);
    assert.equal(doc.getElementById('engine-setup-state').textContent, 'Not found');
    doc.getElementById('engine-setup-close').click();
    assert.equal(modal(doc).classList.contains('hidden'), true);
  }
  assert.deepEqual(opened, [], 'no docs tab');
});

test('OpenAI Codex: asked on open with a GET, Check again is a POST, a line every time', async () => {
  let installed = false;
  answers.setup = (e) => (e === 'codex'
    ? (installed ? { name: 'codex', bin: 'codex', installed: true, missing: null, ready: false, reason: 'Codex is not signed in', finding: { engine: 'codex', state: 'signin', reason: 'signed-out' }, uses: [], shell: null }
      : { name: 'codex', bin: 'codex', installed: false, missing: NOT_READY.codex, ready: false, reason: null, finding: MISSING('codex'), uses: [], shell: null })
    : null);
  const { doc, calls } = app;
  await openRow(doc, 'codex');
  assert.equal(doc.getElementById('engine-setup-title').textContent, 'OpenAI Codex');
  const cmds = [...doc.querySelectorAll('#engine-setup-guide pre code')].map((n) => n.textContent);
  assert.deepEqual(cmds, ['npm install -g @openai/codex', 'codex login']);
  const docs = doc.getElementById('engine-setup-docs');
  assert.ok(docs.closest('.dlg-foot .stop-actions'), 'the docs link sits in the foot');
  assert.equal(docs.nextElementSibling, doc.getElementById('engine-setup-close'), 'Docs, then Close, then Check again');
  assert.equal(doc.getElementById('engine-setup-close').nextElementSibling, doc.getElementById('engine-setup-check'));
  assert.deepEqual([docs.textContent, docs.getAttribute('href'), docs.target, docs.rel, docs.getAttribute('aria-label')],
    ['Docs ↗', 'https://github.com/worca-org/worca/blob/dev/docs/models.md#codex', '_blank', 'noopener noreferrer', 'OpenAI Codex setup in the docs']);
  assert.deepEqual(calls.filter((u) => u.includes('/api/engines/')), ['GET /api/engines/codex/setup'], 'asked on open with no recheck');
  assert.equal(doc.getElementById('engine-setup-state').textContent, 'Not found');
  assert.equal(doc.querySelector('#engine-setup-status .ob-setup-checked'), null, 'the check on open leaves no "Checked just now" line');
  installed = true;
  doc.getElementById('engine-setup-check').click();
  await settle();
  assert.equal(calls.filter((u) => u.includes('/codex/setup')).at(-1), 'POST /api/engines/codex/setup', 'Check again is the POST');
  assert.equal(doc.getElementById('engine-setup-state').textContent, 'Not signed in');
  assert.equal(doc.querySelector('#engine-setup-status .ob-setup-checked').textContent, 'Checked just now: still not signed in.');
  assert.equal(doc.getElementById('engine-setup-check').disabled, false);
});

test('a failed check says so; Claude\'s dialog reads its own setup route and asks /api/onboarding?recheck=1 on open', async () => {
  answers.setup = {};
  const { doc, calls } = app;
  await openRow(doc, 'goose');
  assert.equal(doc.getElementById('engine-setup-title').textContent, 'Goose');
  doc.getElementById('engine-setup-check').click();
  await settle();
  assert.equal(doc.querySelector('#engine-setup-status .ob-setup-checked').textContent, "Couldn't check just now: not a chat engine");
  doc.getElementById('engine-setup-close').click();
  answers.setup = { claude: { name: 'claude', bin: 'claude', installed: false, ready: false, finding: MISSING('claude'), uses: [], shell: null } };
  await openRow(doc, 'claude');
  assert.equal(doc.getElementById('engine-setup-title').textContent, 'Claude Code');
  assert.deepEqual([...doc.querySelectorAll('#engine-setup-guide pre code')].map((n) => n.textContent), ['npm install -g @anthropic-ai/claude-code', 'claude']);
  const docs = doc.getElementById('engine-setup-docs');
  assert.deepEqual([docs.getAttribute('href'), docs.getAttribute('aria-label')],
    ['https://github.com/worca-org/worca/blob/dev/docs/models.md#claude-code', 'Claude Code setup in the docs']);
  assert.ok(calls.includes('GET /api/engines/claude/setup'));
  assert.ok(calls.some((u) => u.includes('recheck=1')), 'opening Claude asks a fresh sign-in state');
  assert.equal(doc.querySelector('#engine-setup-status .ob-setup-checked'), null, 'no line left over from Goose');
});

test('Check again reads the engine list again and the open Catalogue shows the new state', async () => {
  const { window, doc, calls } = app;
  const cannotRun = { engine: 'claude', state: 'cli', reason: 'other' };
  const row = (over) => ({ name: 'claude', bin: 'claude', installed: true, ready: true, reason: null, finding: null, uses: [], shell: null, ...over });
  answers.setup = { claude: row({ ready: false, finding: cannotRun }) };
  answers.engines = [answers.setup.claude];
  window.location.hash = 'models';
  window.dispatchEvent(new window.Event('hashchange'));
  await settle();
  const list = doc.getElementById('models-list');
  list.querySelector('.mdl-grp[data-engine="claude"] .mdl-grp-more').click();
  await settle();
  [...doc.querySelectorAll('.menu .menu-item')].find((n) => n.textContent.includes('Check Claude Code')).click();
  await settle();
  doc.getElementById('engine-setup-check').click();
  await settle();
  assert.match(list.textContent, /Can't run/, 'a failing check reaches the Catalogue');
  answers.setup = { claude: row() };
  answers.engines = [row()];
  calls.length = 0;
  doc.getElementById('engine-setup-check').click();
  await settle();
  assert.equal(calls.filter((u) => u === '/api/engines').length, 1);
  assert.doesNotMatch(list.textContent, /Can't run/);
});
