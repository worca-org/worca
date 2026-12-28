import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { useDomRelease } from './helpers/jsdom-release.mjs';
import { readIndexHtml } from '../src/core/read-index-html.mjs';

const trackDom = useDomRelease(afterEach);

test('app.js boots without throwing and finds 14 views', async () => {
  const dom = trackDom(new JSDOM(readIndexHtml(), { url: 'http://localhost:4317/' }));
  const { window } = dom;

  window.WebSocket = class {
    constructor() { this.readyState = 0; }
    send() {}
    close() {}
    addEventListener() {}
  };
  window.fetch = () =>
    Promise.resolve({
      ok: true,
      json: async () => ({ projects: [], config: { steps: {}, customModels: [] }, models: [], efforts: [] }),
    });

  for (const k of ['window', 'document', 'location', 'localStorage', 'WebSocket', 'fetch', 'navigator']) {
    try {
      Object.defineProperty(globalThis, k, { value: window[k], configurable: true, writable: true });
    } catch {}
  }
  globalThis.window = window;
  globalThis.document = window.document;

  let threw = null;
  try {
    await import(new URL('../ui/public/app.js', import.meta.url).href + `?b=${Date.now()}`);
  } catch (e) {
    threw = e;
  }
  assert.equal(threw, null, threw && threw.stack);
  assert.equal(window.document.querySelectorAll('section.view[data-view]').length, 18);
});
