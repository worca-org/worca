import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { JSDOM } from 'jsdom';
import { useDomRelease } from './helpers/jsdom-release.mjs';
import { checkRows } from './helpers/rows.mjs';
import { settle } from './helpers/wait.mjs';
import { readIndexHtml } from '../src/core/read-index-html.mjs';

const trackDom = useDomRelease(afterEach);

const appPath = fileURLToPath(new URL('../ui/public/app.js', import.meta.url));

const PROJECT = '/tmp/proj';

async function boot({ url = 'http://localhost:4317/', storage = {}, route = null } = {}) {
  const dom = trackDom(new JSDOM(readIndexHtml(), { url }));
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
  window.fetch = (u, opts) => {
    calls.push({ url: String(u), opts: opts || {} });
    const own = route ? route(String(u)) : undefined;
    if (own !== undefined) return own;
    if (String(u).includes('/api/projects')) {
      return Promise.resolve({
        ok: true, status: 200,
        json: async () => ({ projects: [{ name: 'proj', path: PROJECT, exists: true }] }),
      });
    }
    return Promise.resolve({
      ok: true, status: 200,
      json: async () => ({ config: { steps: {}, customModels: [] }, models: [], efforts: [], pipelines: 0, projects: 0, workspaces: 0 }),
    });
  };

  for (const k of ['window', 'document', 'location', 'localStorage', 'WebSocket', 'fetch', 'navigator']) {
    try {
      Object.defineProperty(globalThis, k, { value: window[k], configurable: true, writable: true });
    } catch {}
  }
  globalThis.window = window;
  globalThis.document = window.document;
  window.localStorage.clear();
  for (const [k, v] of Object.entries(storage)) window.localStorage.setItem(k, v);

  await import(pathToFileURL(appPath).href + `?b=${Date.now()}_${Math.random()}`);
  await new Promise((r) => setTimeout(r, 0));

  const open = () => lastWs._l.open?.forEach((fn) => fn());
  const recv = (obj) => lastWs._l.message.forEach((fn) => fn({ data: JSON.stringify(obj) }));
  open();
  return { window, calls, recv };
}

function go(window, hash) {
  window.location.hash = hash;
  window.dispatchEvent(new window.Event('hashchange'));
}

test('a #running/ link from chat history for a finished run opens its saved page', async () => {
  const answer = (status, body) => Promise.resolve({ ok: status === 200, status, json: async () => body });
  await checkRows([
    { name: 'the server names the saved run: #history/KEY/PID', run: async () => {
      const route = (u) => (u.includes('/api/run-links/') ? answer(200, { pipelineId: 'p-chat', historyKey: 'k' }) : undefined);
      const { window, recv, calls } = await boot({ url: 'http://localhost:4317/#running/run-old-1', route });
      await settle(window);
      recv({ type: 'hello', runs: [] });
      await settle(window, 6);
      assert.ok(calls.some((c) => c.url === '/api/run-links/run-old-1'), 'the server was asked');
      assert.equal(window.location.hash, '#history/k/p-chat');
    } },
    { name: 'the server does not know it either: #runs and one info toast', run: async () => {
      const route = (u) => (u.includes('/api/run-links/') ? answer(404, { error: 'No saved run for that link' }) : undefined);
      const { window, recv } = await boot({ url: 'http://localhost:4317/#running/run-old-1', route });
      await settle(window);
      recv({ type: 'hello', runs: [] });
      await settle(window, 6);
      assert.equal(window.location.hash, '#runs');
      const toasts = [...window.document.querySelectorAll('.toast.info')].filter((t) => t.textContent.includes('no longer open'));
      assert.equal(toasts.length, 1);
    } },
    { name: 'a known run without a link (empty 200): #runs and one info toast', run: async () => {
      const route = (u) => (u.includes('/api/run-links/') ? answer(200, { pipelineId: null, historyKey: null }) : undefined);
      const { window, recv } = await boot({ url: 'http://localhost:4317/#running/run-old-1', route });
      await settle(window);
      recv({ type: 'hello', runs: [] });
      await settle(window, 6);
      assert.equal(window.location.hash, '#runs');
      const toasts = [...window.document.querySelectorAll('.toast.info')].filter((t) => t.textContent.includes('no longer open'));
      assert.equal(toasts.length, 1);
    } },
    { name: 'the person moved on before the answer: no navigation', run: async () => {
      let release;
      const route = (u) => (u.includes('/api/run-links/') ? new Promise((r) => { release = () => r({ ok: true, status: 200, json: async () => ({ pipelineId: 'p-chat', historyKey: 'k' }) }); }) : undefined);
      const { window, recv } = await boot({ url: 'http://localhost:4317/#running/run-old-1', route });
      await settle(window);
      recv({ type: 'hello', runs: [] });
      await settle(window);
      go(window, 'schedules');
      await settle(window);
      release();
      await settle(window, 6);
      assert.equal(window.location.hash, '#schedules');
    } },
  ]);
});

