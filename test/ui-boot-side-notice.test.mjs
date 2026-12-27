import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { useDomRelease } from './helpers/jsdom-release.mjs';
import { readIndexHtml } from '../src/core/read-index-html.mjs';

const trackDom = useDomRelease(afterEach);

test('boot paints the projects notice when no CLI notice paints', async () => {
  const dom = trackDom(new JSDOM(readIndexHtml(), { url: 'http://localhost:4317/' }));
  const { window } = dom;
  window.WebSocket = class { constructor() { this.readyState = 0; } send() {} close() {} addEventListener() {} };
  window.fetch = (url) => Promise.resolve({
    ok: true,
    json: async () => (String(url).startsWith('/api/engines') && !String(url).includes('/setup')
      ? { engines: [{ name: 'claude', label: 'Claude Code', ready: true, command: 'claude', inUse: true }], runEngine: 'claude', chatEngine: 'claude' }
      : { projects: [{ key: 'shop', name: 'shop-web', path: '/mnt/c/src/shop-web', otherSide: 'windows' }], config: { steps: {}, customModels: [] }, models: [], efforts: [] }),
  });
  for (const k of ['window', 'document', 'location', 'localStorage', 'WebSocket', 'fetch', 'navigator']) {
    try { Object.defineProperty(globalThis, k, { value: window[k], configurable: true, writable: true }); } catch {}
  }
  globalThis.window = window;
  globalThis.document = window.document;
  await import(new URL('../ui/public/app.js', import.meta.url).href + `?b=${Date.now()}_s`);
  for (let i = 0; i < 100 && !window.document.querySelector('.toast'); i += 1) await new Promise((r) => setTimeout(r, 20));
  const toasts = [...window.document.querySelectorAll('.toast')];
  assert.equal(toasts.length, 1);
  assert.equal(toasts[0].dataset.subject, 'wsl-side');
  assert.match(toasts[0].textContent, /Projects are on the Windows drive/);
  assert.match(toasts[0].textContent, /shop-web opens slower/);
});
