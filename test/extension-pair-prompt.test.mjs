import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { useDomRelease } from './helpers/jsdom-release.mjs';
import { settle } from './helpers/wait.mjs';
import { readIndexHtml } from '../src/core/read-index-html.mjs';

const trackDom = useDomRelease(afterEach);
const html = readIndexHtml();

const request = (id) => ({ requestId: id, name: 'Worca for Chrome', browser: 'chrome', origin: `chrome-extension://${id}`, code: '482913', expiresAt: Date.now() + 120_000 });

async function boot() {
  const { window } = trackDom(new JSDOM(html, { url: 'http://localhost:4317/' }));
  window.Element.prototype.scrollIntoView = function () {};
  let socket;
  window.WebSocket = class extends window.EventTarget {
    constructor() { super(); this.readyState = 1; socket = this; }
    send() {} close() {}
  };
  const pairCalls = [];
  window.fetch = async (url, { method = 'GET' } = {}) => {
    if (method === 'POST' && String(url).includes('/api/extension/pair/')) pairCalls.push(String(url));
    const answers = { '/api/extension/pairings': { paired: [], pending: [] }, '/api/counts': { schedules: {} }, '/api/projects': { projects: [] } };
    const known = Object.keys(answers).find((path) => String(url).includes(path));
    return { ok: true, status: 200, json: async () => answers[known] ?? { config: { steps: {}, customModels: [] }, models: [], efforts: [] } };
  };
  for (const k of ['window', 'document', 'location', 'localStorage', 'WebSocket', 'fetch', 'navigator']) {
    Object.defineProperty(globalThis, k, { value: k === 'window' ? window : window[k], configurable: true, writable: true });
  }
  await import(`${new URL('../ui/public/app.js', import.meta.url).href}`);
  const receive = async (message) => {
    socket.dispatchEvent(new window.MessageEvent('message', { data: JSON.stringify(message) }));
    await settle(window, 20);
  };
  return { window, receive, pairCalls, asks: () => !window.document.getElementById('confirm-modal').classList.contains('hidden') };
}

test('Worca inside a frame of another page never asks to approve a pairing and answers none', async () => {
  const { window, receive, pairCalls, asks } = await boot();
  window.self = {};
  await receive({ type: 'hello', runs: [], extensionPairs: [request('first')] });
  await receive({ type: 'extension-pair-request', request: request('second') });
  assert.deepEqual([asks(), pairCalls], [false, []]);
  window.self = window;
  await receive({ type: 'extension-pair-request', request: request('second') });
  assert.equal(asks(), true, 'the same request opens the question in a window of its own');
});
