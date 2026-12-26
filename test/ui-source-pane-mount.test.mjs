import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { JSDOM } from 'jsdom';
import { useDomRelease } from './helpers/jsdom-release.mjs';
import { readIndexHtml } from '../src/core/read-index-html.mjs';

const trackDom = useDomRelease(afterEach);

const appPath = fileURLToPath(new URL('../ui/public/app.js', import.meta.url));

const SOURCES = { sources: [
  { type: 'prompt', displayName: 'Prompt' },
  { type: 'markdown', displayName: 'Markdown' },
  {
    type: 'plugin', plugin: 'jira', sourceId: 'jira', displayName: 'Jira',
    multiProfile: true,
    profiles: [{ id: 'acme', label: 'Acme' }, { id: 'globex', label: 'Globex' }],
    inputs: [{ key: 'task', type: 'task-browser', label: 'Task', options: [], optionsFrom: null, default: null }],
  },
] };

const json = (body) => Promise.resolve({ ok: true, status: 200, json: async () => body });

async function boot(handlers) {
  const dom = trackDom(new JSDOM(readIndexHtml(), { url: 'http://localhost:4319/#new' }));
  const { window } = dom;
  window.Element.prototype.scrollIntoView = function () {};
  window.WebSocket = class {
    constructor() { this.readyState = 1; this._listeners = {}; }
    send() {} close() {}
    addEventListener(t, fn) { (this._listeners[t] ||= []).push(fn); }
  };
  window.fetch = (url, opts) => {
    const u = String(url);
    for (const [prefix, fn] of Object.entries(handlers)) {
      if (u.includes(prefix)) return fn(u, opts || {});
    }
    if (u.includes('/api/projects')) {
      return json({ projects: [
        { name: 'alpha', path: '/tmp/alpha', exists: true },
        { name: 'beta', path: '/tmp/beta', exists: true },
      ] });
    }
    if (u.includes('/api/sources') && !u.includes('/call')) return json(SOURCES);
    if (u.includes('/api/workflows')) return json({ workflows: [] });
    return json({ config: { steps: {}, customModels: [] }, models: [], efforts: [], branches: [] });
  };
  for (const k of ['window', 'document', 'location', 'localStorage', 'WebSocket', 'fetch', 'navigator', 'HTMLInputElement', 'HTMLSelectElement']) {
    try { Object.defineProperty(globalThis, k, { value: window[k], configurable: true, writable: true }); } catch {}
  }
  globalThis.window = window; globalThis.document = window.document;
  await import(pathToFileURL(appPath).href + `?b=${Date.now()}_${Math.random()}`);
  await new Promise((r) => setTimeout(r, 0));
  return { window };
}

async function waitFor(fn, what, { timeoutMs = 3000, everyMs = 10 } = {}) {
  const t0 = Date.now();
  for (;;) {
    const v = fn();
    if (v) return v;
    if (Date.now() - t0 > timeoutMs) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, everyMs));
  }
}

test('a failed profile resolve on project switch clears the stale pane and offers a retry', async () => {
  let bindingsMode = 'ok';
  const { window } = await boot({
    '/api/source-bindings': () => {
      if (bindingsMode === 'fail') return Promise.reject(new TypeError('fetch failed'));
      return json({ scopeType: 'project', scopeKey: 'k', profile: 'acme', via: 'binding' });
    },
    '/api/sources/call': (u, opts) => {
      const body = JSON.parse(opts.body || '{}');
      if (body.op === 'validateConfig') return json({ ok: true, result: { ok: true } });
      if (body.op === 'listTasks') {
        return json({ ok: true, result: { tasks: [
          { id: 'A-1', title: 'Alpha task', state: 'open', labels: [], updatedAt: '' },
        ] } });
      }
      return json({ ok: true, result: null });
    },
  });
  const doc = window.document;

  const projectSelect = doc.querySelector('#projectSelect');
  projectSelect.value = '/tmp/alpha';
  projectSelect.dispatchEvent(new window.Event('change'));
  const srcBtn = await waitFor(() => doc.querySelector('#source-seg button[data-plugin-src="jira/jira"]'), 'plugin source button');
  srcBtn.click();
  const pane = doc.querySelector('#plugin-source-pane');
  await waitFor(() => pane.querySelector('.sp-task-browser'), 'mounted task browser');
  await waitFor(() => pane.querySelector('.sp-row'), 'the initial task listing');
  assert.match(pane.textContent, /Alpha task/);
  assert.equal(pane.querySelector('.sp-profile-bar').dataset.profile, 'acme');

  bindingsMode = 'fail';
  projectSelect.value = '/tmp/beta';
  projectSelect.dispatchEvent(new window.Event('change'));
  await waitFor(() => /Could not resolve the source profile/.test(pane.textContent), 'the resolve-failure notice');
  assert.equal(pane.querySelector('.sp-row'), null, 'stale task list torn down');
  assert.equal(pane.querySelector('.sp-profile-bar'), null, 'stale profile bar torn down');
  const retry = pane.querySelector('button');
  assert.match(retry.textContent, /Retry/);

  bindingsMode = 'ok';
  retry.click();
  await waitFor(() => pane.querySelector('.sp-task-browser'), 'remounted task browser');
  assert.equal(pane.querySelector('.sp-profile-bar').dataset.profile, 'acme');
});

test('the old pane is torn down SYNCHRONOUSLY on remount — nothing submittable while the binding fetch is in flight', async () => {
  let bindingsMode = 'ok';
  const { window } = await boot({
    '/api/source-bindings': () => {
      if (bindingsMode === 'hang') return new Promise(() => {});
      return json({ scopeType: 'project', scopeKey: 'k', profile: 'acme', via: 'binding' });
    },
    '/api/sources/call': (u, opts) => {
      const body = JSON.parse(opts.body || '{}');
      if (body.op === 'validateConfig') return json({ ok: true, result: { ok: true } });
      if (body.op === 'listTasks') {
        return json({ ok: true, result: { tasks: [
          { id: 'A-1', title: 'Alpha task', state: 'open', labels: [], updatedAt: '' },
        ] } });
      }
      return json({ ok: true, result: null });
    },
  });
  const doc = window.document;

  const projectSelect = doc.querySelector('#projectSelect');
  projectSelect.value = '/tmp/alpha';
  projectSelect.dispatchEvent(new window.Event('change'));
  const srcBtn = await waitFor(() => doc.querySelector('#source-seg button[data-plugin-src="jira/jira"]'), 'plugin source button');
  srcBtn.click();
  const pane = doc.querySelector('#plugin-source-pane');
  await waitFor(() => pane.querySelector('.sp-row'), 'the initial task listing');

  bindingsMode = 'hang';
  projectSelect.value = '/tmp/beta';
  projectSelect.dispatchEvent(new window.Event('change'));
  await waitFor(() => /Checking/.test(pane.textContent) && !pane.querySelector('.sp-row'),
    'the placeholder replacing the stale pane');
  assert.equal(pane.querySelector('.sp-row'), null, 'no stale task row to submit');
  assert.equal(pane.querySelector('.sp-profile-bar'), null, 'no stale profile bar');
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(pane.querySelector('.sp-row'), null);
});

test('an HTTP failure on the binding GET offers a retry — never the first-time gate', async () => {
  let bindingsMode = 'ok';
  const { window } = await boot({
    '/api/source-bindings': () => {
      if (bindingsMode === '500') {
        return Promise.resolve({ ok: false, status: 500, json: async () => ({ error: 'db locked' }) });
      }
      return json({ scopeType: 'project', scopeKey: 'k', profile: 'acme', via: 'binding' });
    },
    '/api/sources/call': (u, opts) => {
      const body = JSON.parse(opts.body || '{}');
      if (body.op === 'validateConfig') return json({ ok: true, result: { ok: true } });
      if (body.op === 'listTasks') return json({ ok: true, result: { tasks: [] } });
      return json({ ok: true, result: null });
    },
  });
  const doc = window.document;

  const projectSelect = doc.querySelector('#projectSelect');
  projectSelect.value = '/tmp/alpha';
  projectSelect.dispatchEvent(new window.Event('change'));
  const srcBtn = await waitFor(() => doc.querySelector('#source-seg button[data-plugin-src="jira/jira"]'), 'plugin source button');
  bindingsMode = '500';
  srcBtn.click();
  const pane = doc.querySelector('#plugin-source-pane');
  await waitFor(() => /Could not resolve the source profile/.test(pane.textContent), 'the resolve-failure notice');
  assert.match(pane.textContent, /db locked/, 'the server error is surfaced');
  assert.equal(pane.querySelector('.sp-profile-gate'), null, 'no gate on an HTTP failure');
  assert.equal(pane.querySelector('.sp-profile-use'), null);

  bindingsMode = 'ok';
  const retry = pane.querySelector('button');
  assert.match(retry.textContent, /Retry/);
  retry.click();
  await waitFor(() => pane.querySelector('.sp-profile-bar'), 'the pane on the standing binding');
  assert.equal(pane.querySelector('.sp-profile-bar').dataset.profile, 'acme');
});

const CALLS = {
  '/api/sources/call': (u, opts) => json({ ok: true, result: { validateConfig: { ok: true }, listTasks: { tasks: [] } }[JSON.parse(opts.body).op] ?? null }),
  '/api/source-bindings': () => json({ profile: 'acme', via: 'binding' }),
};
const NOTES = { type: 'plugin', plugin: 'notes', sourceId: 'notes', displayName: 'Notes', inputs: [{ key: 'about', type: 'text', label: 'About' }] };
const pickProject = (window, path) => { const s = window.document.querySelector('#projectSelect'); s.value = path; s.dispatchEvent(new window.Event('change')); };
async function openSource(window, id) {
  (await waitFor(() => window.document.querySelector(`#source-seg button[data-plugin-src="${id}/${id}"]`), 'plugin source button')).click();
  return window.document.querySelector('#plugin-source-pane');
}

test('leaving New run and coming back keeps what is typed in the pane of a source', async () => {
  let asked = 0;
  const { window } = await boot({ ...CALLS, '/api/sources': () => { asked += 1; return json({ sources: [structuredClone(NOTES)] }); } });
  const pane = await openSource(window, 'notes');
  (await waitFor(() => pane.querySelector('input[data-input-key="about"]'), 'the text field')).value = 'Half a thought';
  asked = 0;
  for (const hash of ['#runs', '#new']) { window.location.hash = hash; await waitFor(() => window.document.querySelector(`.view[data-view="${hash.slice(1)}"]:not(.hidden)`), hash); }
  await waitFor(() => asked, 'the sources are read again');
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(pane.querySelector('input[data-input-key="about"]')?.value, 'Half a thought');
});

test('a profile that is saved after another source was picked leaves the pane of that source alone', async () => {
  let saved;
  const { window } = await boot({ ...CALLS,
    '/api/source-bindings': (u, opts) => (opts.method === 'PUT' ? new Promise((r) => { saved = () => r({ ok: true, status: 200, json: async () => ({}) }); }) : json({ profile: null, via: 'none' })),
    '/api/sources': (u, opts) => (u.endsWith('/call') ? CALLS['/api/sources/call'](u, opts) : json({ sources: [...SOURCES.sources, NOTES] })) });
  pickProject(window, '/tmp/alpha');
  const pane = await openSource(window, 'jira');
  (await waitFor(() => pane.querySelector('.sp-profile-use'), 'the profile gate')).click();
  await openSource(window, 'notes');
  await waitFor(() => pane.querySelector('[data-input-key="about"]'), 'the pane of the other source');
  saved(); await new Promise((r) => setTimeout(r, 0));
  assert.ok(pane.querySelector('[data-input-key="about"]'), pane.textContent);
});

for (const [what, op] of [['profile', null], ['connection check', 'validateConfig']]) {
  test(`the ${what} of the project left meanwhile, answered last, leaves the pane of the project shown now`, async () => {
    let answer;
    const late = (now) => new Promise((r) => { answer = () => r(now); });
    const { window } = await boot({
      '/api/source-bindings': (u) => { const b = json({ profile: u.includes('beta') ? 'globex' : 'acme', via: 'binding' }); return !op && u.includes('alpha') ? late(b) : b; },
      '/api/sources/call': (u, opts) => { const r = CALLS['/api/sources/call'](u, opts); return op && JSON.parse(opts.body).op === op && JSON.parse(opts.body).profile === 'acme' ? late(r) : r; } });
    pickProject(window, '/tmp/alpha');
    const pane = await openSource(window, 'jira');
    await waitFor(() => answer, 'the question for alpha');
    pickProject(window, '/tmp/beta');
    await waitFor(() => pane.querySelector('.sp-task-browser'), 'the pane for beta');
    answer(); await new Promise((r) => setTimeout(r, 0));
    assert.equal(pane.querySelector('.sp-profile-bar')?.dataset.profile, 'globex', pane.textContent);
  });
}
