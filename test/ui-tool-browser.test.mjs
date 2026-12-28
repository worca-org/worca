import { test } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { createBrowserKind, classifyUrl, logicalFromProxy } from '../ui/public/tool-browser.mjs';

const tick = async (n = 8) => { for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 0)); };
const PK = 'app-0000aaaa';
const P = { type: 'project', id: PK };

function harness(routes = {}, { url = 'http://localhost:4317/', services = [], waitMs, fail = false, loadTimeoutMs, onPick = null, clock = null } = {}) {
  if (!clock && (waitMs ?? loadTimeoutMs) !== undefined) throw new Error('harness: a test that sets waitMs or loadTimeoutMs passes a fake clock too: on a busy machine a real timer fires too early');
  const dom = new JSDOM('<!doctype html><body><div id="host"></div></body>', { url });
  const win = dom.window;
  if (clock) { win.setTimeout = clock.set; win.clearTimeout = clock.clear; }
  const calls = [];
  const fetch = async (u, opts = {}) => {
    const method = opts.method || 'GET';
    const body = opts.body ? JSON.parse(opts.body) : undefined;
    calls.push({ method, url: u, body });
    if (fail) throw new TypeError('Failed to fetch');
    const h = routes[`${method} ${u.split('?')[0]}`];
    const v = typeof h === 'function' ? h(body, u) : h;
    const status = v?.__status || (v === undefined ? 404 : 200);
    return { ok: status < 400, status, json: async () => v ?? {} };
  };
  const box = { services, listeners: new Set(), opened: [] };
  const tabs = new Map();
  const api = {
    tab: (id) => tabs.get(id), isMounted: (id) => tabs.has(id), scopeFor: (t) => t.scope,
    setTabState: (id, p) => { const t = tabs.get(id); for (const [k, v] of Object.entries(p)) { if (v === undefined) delete t.state[k]; else t.state[k] = v; } },
    openTab: () => null, close: (id) => tabs.delete(id), view: () => ({}),
  };
  const kind = createBrowserKind({ doc: win.document, win, fetch, storage: win.localStorage, loadTimeoutMs: loadTimeoutMs ?? 5, waitMs: waitMs ?? 60000,
    services: () => box.services, onServices: (fn) => { box.listeners.add(fn); return () => box.listeners.delete(fn); },
    openExternal: (u) => box.opened.push(u), onPick });
  const host = win.document.getElementById('host');
  const mount = async (state = {}, scope = P) => {
    const tab = { id: 'tab_b1', kind: 'browser', scope, state };
    tabs.set(tab.id, tab);
    kind.mount(tab, host, api);
    await tick();
    return tab;
  };
  const frame = () => host.querySelector('iframe.tool-browser-frame');
  const post = (data, source = frame().contentWindow) => win.dispatchEvent(new win.MessageEvent('message', { data, source }));
  const press = (label) => host.querySelector(`button[aria-label="${label}"]`).click();
  const setServices = async (list) => { box.services = list; for (const fn of box.listeners) fn(); await tick(); };
  return { win, host, calls, box, kind, tabs, api, mount, frame, post, press, setServices };
}
const mint = (port = 5173, token = 'tok') => ({ 'POST /api/preview/sessions': (b) => ({ __status: 201, port: b.port, token, base: `/preview/${b.port}/${token}/` }) });

test('classifyUrl: local addresses go through the proxy over http; other sites keep their own address; the rest is refused', () => {
  assert.deepEqual(classifyUrl('localhost:5173/a?b#c'), { kind: 'local', port: 5173, path: '/a?b#c', url: 'http://localhost:5173/a?b#c' });
  assert.deepEqual(classifyUrl(':4400'), { kind: 'local', port: 4400, path: '/', url: 'http://localhost:4400/' });
  assert.equal(classifyUrl('http://127.0.0.1:3000/x').url, 'http://localhost:3000/x');
  assert.equal(classifyUrl('http://[::1]:3000').kind, 'local');
  assert.equal(classifyUrl('http://app.localhost:3000').kind, 'local');
  assert.equal(classifyUrl('http://localhost').port, 80);
  assert.deepEqual(classifyUrl('example.com/docs'), { kind: 'external', url: 'https://example.com/docs' });
  assert.equal(classifyUrl('http://10.0.0.5:8080/').kind, 'external', 'a LAN address is not this server\'s loopback');
  for (const bad of ['', 'javascript:alert(1)', 'data:text/html,x', 'file:///etc/passwd', 'ftp://x.org', 'https://localhost:5173',
    'http://user:pw@localhost:5173', 'http://']) assert.ok(classifyUrl(bad).error, bad);
  assert.equal(logicalFromProxy('http://127.0.0.1:4317/preview/5173/tok/about?x=1#y', 5173, '/preview/5173/tok/'), 'http://localhost:5173/about?x=1#y');
  assert.equal(logicalFromProxy('http://127.0.0.1:4317/api/runs', 5173, '/preview/5173/tok/'), null);
});

test('an external page then a local one: a new iframe each time, never the allow-same-origin one reused', async () => {
  const h = harness(mint());
  await h.mount({ url: 'example.com' });
  const ext = h.frame();
  assert.match(ext.getAttribute('sandbox'), /allow-same-origin/);
  const input = h.host.querySelector('.tool-browser-url input');
  input.value = 'localhost:5173';
  h.host.querySelector('form').dispatchEvent(new h.win.Event('submit', { cancelable: true }));
  await tick();
  const loc = h.frame();
  assert.notEqual(loc, ext);
  assert.equal(ext.isConnected, false);
  assert.doesNotMatch(loc.getAttribute('sandbox'), /allow-same-origin/);
  assert.equal(h.host.querySelectorAll('iframe').length, 1);
  h.press('Back');
  await tick();
  assert.notEqual(h.frame(), loc);
  assert.match(h.frame().getAttribute('sandbox'), /allow-same-origin/);
  h.press('Forward');
  await tick();
  assert.doesNotMatch(h.frame().getAttribute('sandbox'), /allow-same-origin/);
});

