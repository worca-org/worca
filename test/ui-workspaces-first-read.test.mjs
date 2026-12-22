// test/ui-workspaces-first-read.test.mjs — what the Workspaces pages read once in the app's life: the markdown bundle,
// asked for as the app loads, and the browser's own copy of the metrics scopes, read before the first answer. The rest
// of the pages is in ui-workspaces.test.mjs, on an app that has no bundle and has the scopes already.
import { test, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { useSharedApp } from './helpers/shared-app-boot.mjs';
import { checkRows } from './helpers/rows.mjs';

const WS = [
  { id: 'wks-alpha-00000001', name: 'Alpha WS', description: '# Workspace: Alpha\n## Overview\ntwo svcs', projectPaths: ['/a/svc-iam', '/a/svc-ui'], projectKeys: ['k1', 'k2'], exists: [true, true], createdAt: '2026-09-01T10:00:00.000Z', updatedAt: '2026-09-18T10:00:00.000Z' },
  { id: 'wks-beta-00000002', name: 'Beta WS', description: '', projectPaths: ['/b/api', '/b/web'], projectKeys: ['k3', 'k4'], exists: [true, false], createdAt: 'x', updatedAt: 'x' },
];
const PROJECTS = [
  { name: 'svc-iam', path: '/a/svc-iam', exists: true, key: 'k1' },
  { name: 'svc-ui', path: '/a/svc-ui', exists: true, key: 'k2' },
];

const TM_SCOPES = {
  projects: [],
  workspaces: [
    { id: 'wks-alpha-00000001', name: 'Alpha WS', projectPaths: WS[0].projectPaths, home: { state: 'ok', slug: 'acme/gateway', runs: 12 },
      // The route button only renders for a member with no worca-metrics branch (the API always sends members).
      members: [{ path: WS[0].projectPaths[0], slug: 'acme/gateway', state: 'home', reason: null }, { path: WS[0].projectPaths[1], slug: 'acme/console', state: 'not-recording', reason: 'no worca-metrics branch' }],
      counts: { recordsHere: 1, routed: 0, notRecording: 1 } },
    { id: 'wks-beta-00000002', name: 'Beta WS', projectPaths: WS[1].projectPaths, home: { state: 'unset' }, members: [], counts: {} },
  ],
  scopes: { projects: [], workspaces: [] },
  anyEnabled: true,
};

// The real pinned packages, the way the Ask panel loads them in the browser.
const realMarkdown = async () => ({ marked: (await import('marked')).marked, createDOMPurify: (await import('dompurify')).default });

const answer = (body) => Promise.resolve({ ok: true, status: 200, json: async () => body });
let server = { fetchHandler: null, workspaces: WS };
const app = useSharedApp({ before, beforeEach, after }, {
  hooks: { askMarkdown: realMarkdown },
  fetchHandler: (u, opts) => {
    const r = server.fetchHandler && server.fetchHandler(u, opts);
    if (r) return r;
    if (u.includes('/api/projects')) return answer({ projects: PROJECTS });
    if (u.endsWith('/api/workspaces') || u.includes('/api/workspaces?')) return answer({ workspaces: structuredClone(server.workspaces) });
    // No answer to keep: only the test of the browser's copy gives the page its first one.
    if (u.includes('/api/team-metrics/scopes')) return Promise.reject(new TypeError('Failed to fetch'));
    return answer({ config: { steps: {}, customModels: [] }, models: [], efforts: [] });
  },
  setup: (window) => { window.requestAnimationFrame = globalThis.requestAnimationFrame = (fn) => setTimeout(fn, 0); },
});
async function boot({ fetchHandler = null, workspaces = WS } = {}) {
  server = { fetchHandler, workspaces };
  await app.fresh();
  app.recv({ type: 'workspaces-changed' });
  await settle();
  return { window: app.window, show: (hash = 'workspaces') => app.go(hash) };
}
const click = (window, node) => node.dispatchEvent(new window.Event('click', { bubbles: true }));
const settle = (n = 6) => app.settle(n);
const rowOf = (doc, id) => [...doc.querySelectorAll('#ws-list .ws-item')].find((c) => c.dataset.workspaceId === id);
// Open a page: set the hash and let jsdom deliver the hashchange.
async function open(window, id) {
  window.location.hash = `workspaces/${id}`;
  await settle();
}

test('the description renders as sanitized markdown (raw HTML stripped, empty is a plain hint) and the edit pane Preview uses the same pipeline; save re-renders', async () => {
  const { window, show } = await boot({
    workspaces: [{ ...WS[0], description: '# Workspace: Alpha\n## Overview\ntwo svcs <b>raw</b> *em* [x](https://e.x) <script>bad()</script>' }, WS[1]],
    fetchHandler: (u, opts) => {
      if (/\/api\/workspaces\/wks-alpha-00000001$/.test(u) && opts.method === 'PATCH') {
        return Promise.resolve({ ok: true, status: 200, json: async () => ({ workspace: { ...WS[0], description: JSON.parse(opts.body).description } }) });
      }
      return null;
    },
  });
  const doc = window.document;
  await checkRows([
    { name: 'description renders as sanitized markdown once the bundle is ready; raw HTML is stripped, the empty one stays a plain hint', run: async () => {
      show('workspaces/wks-alpha-00000001');
      await settle(8);
      const view = doc.querySelector('#ws-detail .ws-desc-view');
      assert.equal(view.classList.contains('artifact-markdown'), true, 'rendered → the document class');
      assert.equal(view.querySelector('h1').textContent, 'Workspace: Alpha');
      assert.equal(view.querySelector('h2').textContent, 'Overview');
      assert.ok(view.querySelector('em'), 'markdown emphasis rendered');
      assert.equal(view.querySelector('b'), null, 'raw HTML is stripped by the allowlist');
      assert.equal(view.querySelector('script'), null);
      assert.match(view.textContent, /raw/, '…but its words are kept');
      assert.doesNotMatch(view.textContent, /bad\(\)/, 'script content is dropped entirely');
      const a = view.querySelector('a');
      assert.equal(a.getAttribute('target'), '_blank'); assert.equal(a.getAttribute('rel'), 'noopener noreferrer');
      await open(window, 'wks-beta-00000002');
      const empty = doc.querySelector('#ws-detail .ws-desc-view');
      assert.equal(empty.classList.contains('artifact-markdown'), false);
      assert.match(empty.textContent, /no description yet/);
    } },
    { name: 'edit pane: Preview renders the current draft through the same pipeline, Text keeps the raw markdown; save re-renders', run: async () => {
      show('workspaces/wks-alpha-00000001');
      await settle(8);
      const page = doc.querySelector('#ws-detail .pd');
      click(window, page.querySelector('.ws-edit'));
      const pane = page.querySelector('.ws-desc-edit');
      const input = page.querySelector('.ws-desc-input');
      const pv = page.querySelector('.ws-desc-preview');
      const tabs = [...pane.querySelectorAll('.ws-desc-tab')];
      assert.equal(pane.hidden, false);
      assert.deepEqual(tabs.map((t) => t.getAttribute('aria-selected')), ['true', 'false'], 'opens on Text');
      assert.equal(input.hidden, false); assert.equal(pv.hidden, true);
      input.value = '# Draft\n<b>raw</b> **bold**';
      click(window, tabs[1]);
      assert.deepEqual(tabs.map((t) => t.getAttribute('aria-selected')), ['false', 'true']);
      assert.equal(input.hidden, true); assert.equal(pv.hidden, false);
      assert.equal(pv.querySelector('h1').textContent, 'Draft');
      assert.ok(pv.querySelector('strong')); assert.equal(pv.querySelector('b'), null);
      click(window, tabs[0]);
      assert.equal(input.hidden, false); assert.equal(pv.hidden, true);
      assert.equal(input.value, '# Draft\n<b>raw</b> **bold**', 'Text loses nothing');
      click(window, page.querySelector('.ws-desc-save'));
      await settle(8);
      const view = doc.querySelector('#ws-detail .ws-desc-view');
      assert.equal(view.querySelector('h1').textContent, 'Draft', 'the saved description re-renders');
      assert.equal(view.querySelector('b'), null);
      // Re-opening the editor starts on Text again.
      click(window, doc.querySelector('#ws-detail .ws-edit'));
      assert.equal(doc.querySelector('#ws-detail .ws-desc-input').hidden, false);
    } },
  ]);
});

test('the persisted /scopes copy paints the summary at once (stale) and is revalidated; the fresh payload is persisted', async () => {
  const scopeCalls = [];
  let release; const gate = new Promise((r) => { release = r; });
  const { window, show } = await boot({
    fetchHandler: (u) => { if (u.includes('/api/team-metrics/scopes')) { scopeCalls.push(u); return gate.then(() => ({ ok: true, status: 200, json: async () => TM_SCOPES })); } return null; },
  });
  const cached = { ...TM_SCOPES, workspaces: TM_SCOPES.workspaces.map((w) => (w.id === 'wks-alpha-00000001' ? { ...w, home: { ...w.home, slug: 'acme/cached-home' } } : w)) };
  window.localStorage.setItem('worca-cc.tm.scopes.v1', JSON.stringify({ v: 1, ts: Date.now(), data: cached }));
  show(); await settle(2);
  const doc = window.document;
  const alpha = rowOf(doc, 'wks-alpha-00000001');
  assert.match(alpha.querySelector('.ws-projects').textContent, /acme\/cached-home/, 'the home slug in the summary comes from the copy');
  assert.equal(alpha.getAttribute('aria-busy'), null, 'known data, not pending');
  release(); await settle();
  assert.equal(scopeCalls.length, 1, 'the persisted copy is stale by definition: one revalidation');
  assert.match(alpha.querySelector('.ws-projects').textContent, /acme\/gateway/);
  assert.doesNotMatch(alpha.querySelector('.ws-projects').textContent, /cached-home/);
  assert.match(window.localStorage.getItem('worca-cc.tm.scopes.v1'), /acme\/gateway/, 'the fresh payload replaced the copy');
});
