import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { useDomRelease } from './helpers/jsdom-release.mjs';
import { readIndexHtml } from '../src/core/read-index-html.mjs';

const trackDom = useDomRelease(afterEach);

test('boot with an /api/engines finding paints one cli notice', async () => {
  const dom = trackDom(new JSDOM(readIndexHtml(), { url: 'http://localhost:4317/' }));
  const { window } = dom;
  window.WebSocket = class { constructor() { this.readyState = 0; } send() {} close() {} addEventListener() {} };
  const finding = { engine: 'claude', state: 'cli', reason: 'var-no-file', variable: 'WORCA_CLAUDE_BIN', fix: 'restart' };
  window.fetch = (url) => Promise.resolve({
    ok: true,
    json: async () => (String(url).startsWith('/api/engines') && !String(url).includes('/setup')
      ? { engines: [{ name: 'claude', label: 'Claude Code', ready: false, finding, command: 'claude', inUse: true }] }
      : { projects: [], config: { steps: {}, customModels: [] }, models: [], efforts: [] }),
  });
  for (const k of ['window', 'document', 'location', 'localStorage', 'WebSocket', 'fetch', 'navigator']) {
    try { Object.defineProperty(globalThis, k, { value: window[k], configurable: true, writable: true }); } catch {}
  }
  globalThis.window = window;
  globalThis.document = window.document;
  await import(new URL('../ui/public/app.js', import.meta.url).href + `?b=${Date.now()}_n`);
  for (let i = 0; i < 30 && !window.document.querySelector('.toast'); i += 1) await new Promise((r) => setTimeout(r, 20));
  const toasts = [...window.document.querySelectorAll('.toast')].filter((t) => t.dataset.subject === 'cli-finding:claude');
  assert.equal(toasts.length, 1);
  assert.match(toasts[0].textContent, /Claude Code can't run/);
});
