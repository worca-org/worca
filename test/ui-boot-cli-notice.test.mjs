import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { useDomRelease } from './helpers/jsdom-release.mjs';
import { readIndexHtml } from '../src/core/read-index-html.mjs';

const trackDom = useDomRelease(afterEach);

test('boot with in-use findings paints one cli notice, for the chat engine', async () => {
  const dom = trackDom(new JSDOM(readIndexHtml(), { url: 'http://localhost:4317/' }));
  const { window } = dom;
  window.WebSocket = class { constructor() { this.readyState = 0; } send() {} close() {} addEventListener() {} };
  const missing = (engine) => ({ engine, state: 'missing', reason: 'not-found' });
  window.fetch = (url) => Promise.resolve({
    ok: true,
    json: async () => (String(url).startsWith('/api/engines') && !String(url).includes('/setup')
      ? { engines: [{ name: 'codex', label: 'Codex CLI', ready: false, finding: missing('codex'), command: 'codex', inUse: true },
        { name: 'copilot', label: 'GitHub Copilot CLI', ready: false, finding: missing('copilot'), command: 'copilot', inUse: true }], runEngine: 'claude', chatEngine: 'copilot' }
      : { projects: [{ key: 'shop', name: 'shop-web', path: '/mnt/c/src/shop-web', otherSide: 'windows' }], config: { steps: {}, customModels: [] }, models: [], efforts: [] }),
  });
  for (const k of ['window', 'document', 'location', 'localStorage', 'WebSocket', 'fetch', 'navigator']) {
    try { Object.defineProperty(globalThis, k, { value: window[k], configurable: true, writable: true }); } catch {}
  }
  globalThis.window = window;
  globalThis.document = window.document;
  await import(new URL('../ui/public/app.js', import.meta.url).href + `?b=${Date.now()}_n`);
  for (let i = 0; i < 30 && !window.document.querySelector('.toast'); i += 1) await new Promise((r) => setTimeout(r, 20));
  const toasts = [...window.document.querySelectorAll('.toast')].filter((t) => t.dataset.subject === 'cli-finding:copilot');
  assert.equal(toasts.length, 1);
  assert.equal(window.document.querySelectorAll('.toast').length, 1);
  assert.match(toasts[0].textContent, /GitHub Copilot CLI wasn't found/);
});
