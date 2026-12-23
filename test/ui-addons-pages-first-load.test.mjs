// test/ui-addons-pages-first-load.test.mjs — the rows of test/ui-addons-pages.test.mjs that need a page that has just
// loaded: an address the app reads while it starts, a history with one entry, reads the app sends only at its start, and
// a Models page that has read nothing yet. Each row therefore loads the app itself; they are the rows of one test, so
// the file stays one booting test.
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { JSDOM } from 'jsdom';
import { installAppDom } from './helpers/app-dom.mjs';
import { useDomRelease } from './helpers/jsdom-release.mjs';
import { checkRows } from './helpers/rows.mjs';
import { readIndexHtml } from '../src/core/read-index-html.mjs';

// Release each booted window after its test (see test/helpers/jsdom-release.mjs).
const trackDom = useDomRelease(afterEach);

const html = readIndexHtml();
const appPath = fileURLToPath(new URL('../ui/public/app.js', import.meta.url));

const GSETS = [
  { id: 'gr_org', name: 'Org Policy', origin: null,
    settings: { honorProjectSettings: true, envScrub: true, envAllowlist: [], protectedPaths: [], deny: [] } },
];

const tick = () => new Promise((r) => setTimeout(r, 0));
const settle = async (n = 6) => { for (let i = 0; i < n; i++) await tick(); };

const json = (body) => Promise.resolve({ ok: true, status: 200, json: async () => body });
/** The server's answer to one request. `routes`: a body per URL prefix, or a function returning the whole response (a failure). */
function answer(s, routes = {}) {
  for (const [prefix, body] of Object.entries(routes)) if (s.startsWith(prefix)) return typeof body === 'function' ? Promise.resolve(body()) : json(body);
  if (s.startsWith('/api/providers')) return json({});
  if (s.startsWith('/api/models')) return json({ models: [], predefined: [], efforts: [] });
  if (s.startsWith('/api/plugins')) return json({ plugins: [], orphans: [] });
  if (s.startsWith('/api/marketplaces')) return json({ marketplaces: [] });
  if (s === '/api/mcp/sets') return json({ newer: false, sets: [] });
  if (s.startsWith('/api/mcp/sets/')) return json({ set: { id: 'general', name: 'General', group: 'general', greyed: false, home: null, usedBy: [] }, members: [] });
  if (s.startsWith('/api/guardrails')) return json({ guardrails: GSETS });
  if (s.startsWith('/api/settings')) return json({ root: '/tmp/x', default: '/tmp/x' });
  return json({ config: { steps: {}, customModels: [] }, models: [], efforts: [], projects: 0, pipelines: 0, workspaces: 0, projects_list: [], guardrails: GSETS });
}

// `hash`: the address the page loads on. `routes`: see answer().
async function boot({ hash = '', routes = {} } = {}) {
  const { window } = trackDom(new JSDOM(html, { url: `http://localhost:4319/${hash ? `#${hash}` : ''}` }));
  const { wsBox } = installAppDom(window);
  const calls = [];
  window.fetch = (u, opts = {}) => { calls.push(`${opts.method || 'GET'} ${u}`); return answer(String(u), routes); };
  for (const k of ['window', 'document', 'location', 'localStorage', 'WebSocket', 'fetch', 'navigator']) {
    Object.defineProperty(globalThis, k, { value: window[k], configurable: true, writable: true });
  }
  await import(`${pathToFileURL(appPath).href}?b=${Date.now()}_${Math.random()}`);
  await tick();
  wsBox.ws.dispatch('open', {});
  await settle();
  return { window, doc: window.document, calls };
}

// The assignment pushes one history entry, as a click on a link does. jsdom also delivers its hashchange, on a timer.
async function go(window, hash) {
  window.location.hash = hash;
  window.dispatchEvent(new window.Event('hashchange'));
  await settle();
}

const shownView = (doc) => [...doc.querySelectorAll('section.view[data-view]')].filter((v) => !v.classList.contains('hidden')).map((v) => v.dataset.view);

// Throws in DOM listeners never fail a test (jsdom reports them on window): collect them.
const errorsOf = (window) => { const list = []; window.addEventListener('error', (e) => list.push(e.message)); return list; };
const pvCard = (doc, p) => doc.querySelector(`#providers-list .mv-pv-row[data-provider="${p}"]`)?.closest('.mv-pv-card');
/** An answer that waits for release(): a network failure when the body is an Error. */
const heldRoute = (body) => {
  let release;
  const held = new Promise((r) => { release = r; });
  return { route: () => held.then(() => { if (body instanceof Error) throw body; return json(body); }), release: () => release() };
};

test('a page that just loaded: an old address is replaced, a link finds its row once its page has read, and the Models page reads what it has not read yet', async () => {
  // [old address, the address it becomes, the view that shows]
  const moves = [
    ['settings/plugins', '#marketplace', 'marketplace'],
    ['settings/plugins/x', '#marketplace/x', 'marketplace'],
    ['plugins', '#marketplace', 'marketplace'],
    ['settings/providers', '#models/providers', 'models'],
    ['settings/providers/x', '#models/providers/x', 'models'],
    ['providers', '#models/providers', 'models'],
    ['providers/openai', '#models/providers/openai', 'models'],
    ['settings/models', '#models', 'models'],
    ['settings/models/title-model', '#models/title-model', 'models'],
    ['settings/mcp', '#connectors', 'connectors'],
    ['settings/mcp/sets/billing', '#connectors/sets/billing', 'connectors'],
    ['guardrails/gr_org', '#settings/guardrails/gr_org', 'settings'],
  ];
  // GET /api/providers with two rows set up.
  const P = {
    openai: { configured: true, keyOptional: false, keySet: true, keySource: 'stored', keyRef: null, keyMasked: '••••••abcd', baseUrl: 'https://gw.example/v1', maxConcurrent: 8 },
    images: { service: 'openai', baseUrl: 'https://api.openai.com/v1', model: 'gpt-image-2.6-flare', price: 0.04, configured: true, keySet: true, keySource: 'stored', keyRef: null, keyMasked: '••••••efgh', keyMissing: false },
  };
  const item = (doc, name) => doc.querySelector(`#providers-list .mv-pv-card[data-row="${name}"]`);
  const body = (doc, name) => item(doc, name).querySelector(':scope > .mdl-fold-body');
  await checkRows([
    ...moves.map(([from, to, view]) => ({ name: `#${from} -> ${to} at boot, no entry added`, run: async () => {
      const { window, doc } = await boot({ hash: from });
      assert.equal(window.location.hash, to);
      assert.deepEqual(shownView(doc), [view]);
      assert.equal(window.history.length, 1);
    } })),
    { name: 'a reload on #providers/openai: #models/providers/openai, no entry added, Providers lit, the OpenAI row found once the card loads', run: async () => {
      const { window, doc } = await boot({ hash: 'providers/openai' });
      const errors = errorsOf(window);
      assert.equal(window.location.hash, '#models/providers/openai');
      assert.equal(window.history.length, 1);
      assert.equal(doc.querySelector('#models-tabs [aria-current="page"]')?.dataset.tab, 'providers');
      await settle();
      assert.ok(pvCard(doc, 'openai').classList.contains('is-found'));
      assert.deepEqual(errors, []);
    } },
    { name: 'a reload on #models/model/my-gpt finds the row once the catalogue loads (one hash write, no second route)', run: async () => {
      const routes = { '/api/models': { models: [{ id: 'my-gpt', label: 'My GPT', efforts: ['high'], engine: 'claude', env: {} }], predefined: [], efforts: ['high'] } };
      const { doc } = await boot({ hash: 'models/model/my-gpt', routes });
      await settle();
      const row = doc.querySelector('#models-list .mdl-row[data-id="my-gpt"]');
      assert.ok(row, 'the row is drawn');
      assert.ok(row.classList.contains('is-found'), 'the post-load reveal found it');
    } },
    { name: 'a fresh load on #models/providers/images (the tab not yet painted) unfolds the row, flashes it and focuses its key', run: async () => {
      const { window, doc } = await boot({ hash: 'models/providers/images', routes: { '/api/providers': P } });
      const errors = errorsOf(window);
      await settle();
      const unfolded = [...doc.querySelectorAll('#providers-list .mv-pv-card[data-row]')].map((n) => n.dataset.row).filter((name) => !body(doc, name).hidden);
      assert.deepEqual(unfolded, ['images'], 'the other rows start folded');
      assert.ok(item(doc, 'images').classList.contains('is-found'));
      assert.equal(doc.activeElement, item(doc, 'images').querySelector('.mv-pv-key'), 'the focus is inside the card, on its key');
      window.__np.repaintProviders();
      assert.equal(body(doc, 'images').hidden, false, 'the row is open in the state, not only on screen');
      assert.deepEqual(errors, []);
    } },
    ...[['models/providers/openai', (doc) => pvCard(doc, 'openai')], ['models/model/my-gpt', (doc) => doc.querySelector('#models-list .mdl-row[data-id="my-gpt"]')]].map(([hash, target]) => ({ name: `with a broker on, a reload on #${hash} still draws and finds its row (the boot's credentials re-read overtakes the entry's read)`, run: async () => {
      const routes = {
        '/api/credentials': { enabled: true },
        '/api/models': { models: [{ id: 'my-gpt', label: 'My GPT', efforts: ['high'], engine: 'claude', env: {} }], predefined: [], efforts: ['high'] },
      };
      const { doc, calls } = await boot({ hash, routes });
      await settle();
      assert.ok(calls.filter((c) => c === 'GET /api/providers').length > 1, 'the re-read did run');
      assert.ok(target(doc)?.classList.contains('is-found'), 'the entry revealed its row on the newest read');
    } })),
    { name: 'with a broker on, an entry read that throws while the boot\'s re-read is out waits for it, then draws and finds the row', run: async () => {
      const first = heldRoute(new Error('offline'));
      const second = heldRoute({});
      let n = 0;
      const routes = { '/api/credentials': { enabled: true }, '/api/providers': () => (++n === 1 ? first.route() : second.route()) };
      const { doc } = await boot({ hash: 'models/providers/openai', routes });
      assert.equal(n, 2, 'the entry\'s read and the boot\'s re-read are both out');
      first.release();
      await settle();
      second.release();
      await settle(12);
      assert.ok(pvCard(doc, 'openai')?.classList.contains('is-found'), 'the entry revealed its row on the newest read');
      assert.equal(doc.getElementById('providers-msg').textContent, '');
    } },
    { name: '#models loads the catalog and GET /api/settings into its own section, titled Models; Settings has no Models tab', run: async () => {
      const { window, doc, calls } = await boot({ routes: { '/api/settings': { root: '/tmp/x', default: '/tmp/x', runEngine: 'codex' } } });
      await go(window, 'models');
      assert.deepEqual(shownView(doc), ['models']);
      assert.ok(calls.includes('GET /api/models'));
      assert.ok(calls.includes('GET /api/settings'));
      assert.equal(doc.getElementById('topnav-title').textContent, 'Models');
      assert.equal(doc.querySelector('#settings-tabs button[data-tab="models"]'), null);
      assert.equal(doc.querySelector('[data-view="settings"] #models-list'), null);
      // The Jobs tab opens on the default harness the settings name, its "Default for new runs" pressed.
      await go(window, 'models/jobs');
      assert.equal(doc.querySelector('#jobs-root .mdl-hx [aria-pressed="true"]')?.dataset.engine, 'codex');
      assert.equal(doc.querySelector('#jobs-root .mdl-default-btn').getAttribute('aria-pressed'), 'true');
    } },
    { name: 'a network failure on the page\'s read says so on the Providers tab too', run: async () => {
      const { doc } = await boot({ hash: 'models/providers', routes: { '/api/providers': () => { throw new Error('offline'); } } });
      assert.equal(doc.getElementById('providers-msg').textContent, "Worca's server could not be reached. Try again once the connection is back.");
      assert.equal(doc.querySelector('#providers-list .mv-providers'), null);
    } },
    { name: 'a failed GET /api/models still draws the Providers card; the Catalogue says why', run: async () => {
      const routes = { '/api/models': () => ({ ok: false, status: 500, json: async () => ({ error: 'down' }) }) };
      const { window, doc, calls } = await boot({ hash: 'models/providers', routes });
      assert.ok(doc.querySelector('#providers-list .mv-providers'), 'the providers payload is set before the catalogue\'s early return');
      const reads = calls.filter((c) => c === 'GET /api/models').length;
      await go(window, 'models');
      assert.equal(doc.getElementById('models-msg').textContent, 'down');
      assert.ok(calls.filter((c) => c === 'GET /api/models').length > reads, 'no catalogue yet: a tab switch reads it again');
    } },
  ]);
});
