import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';
import { useDomRelease } from './helpers/jsdom-release.mjs';
import { readIndexHtml } from '../src/core/read-index-html.mjs';

const trackDom = useDomRelease(afterEach);
const realFetch = Object.getOwnPropertyDescriptor(globalThis, 'fetch');
afterEach(() => {
  if (realFetch) Object.defineProperty(globalThis, 'fetch', realFetch);
  else delete globalThis.fetch;
});
const root = join(dirname(fileURLToPath(import.meta.url)), '..', 'ui', 'public');
const html = readIndexHtml();
const tick = () => new Promise((r) => setTimeout(r, 0));
const settle = async () => { for (let i = 0; i < 5; i++) await tick(); };

async function boot(flags, extra = {}, { answer = null, raf = false, hooks = null, seed = null } = {}) {
  const dom = trackDom(new JSDOM(html, { url: 'http://localhost:4317/' }));
  const { window } = dom;
  window.Element.prototype.scrollIntoView = function () {};
  if (hooks) window.__worcaTestHooks = hooks;
  if (raf) {
    window.requestAnimationFrame = (fn) => window.setTimeout(() => fn(window.performance.now()), 0);
    window.cancelAnimationFrame = (id) => window.clearTimeout(id);
  }
  let ws = null;
  const sent = [];
  window.WebSocket = class { constructor() { this.readyState = 1; this._l = {}; ws = this; }
    send(d) { sent.push(JSON.parse(d)); } close() {} addEventListener(t, fn) { (this._l[t] ||= []).push(fn); } };
  const urls = [];
  const calls = [];
  window.fetch = (u, init = {}) => {
    urls.push(String(u));
    calls.push({ url: String(u), method: String(init.method ?? 'GET').toUpperCase() });
    const own = answer?.(String(u), init);
    if (own) return Promise.resolve(own);
    const body = String(u).includes('/api/requirements') ? { features: [] }
      : String(u).includes('/api/design') ? []
        : { config: { steps: {}, customModels: [] }, models: [], efforts: [], projects: [], pipelines: 0, workspaces: 0 };
    return Promise.resolve({ ok: true, status: 200, json: async () => body, text: async () => JSON.stringify(body) });
  };
  for (const k of ['window', 'document', 'location', 'localStorage', 'WebSocket', 'fetch', 'navigator']) {
    try { Object.defineProperty(globalThis, k, { value: window[k], configurable: true, writable: true }); } catch {}
  }
  globalThis.window = window; globalThis.document = window.document;
  window.localStorage.clear();
  for (const [k, v] of Object.entries(seed || {})) window.localStorage.setItem(k, v);
  await import(pathToFileURL(join(root, 'app.js')).href + `?b=${Date.now()}_${Math.random()}`);
  await tick();
  ws._l.open?.forEach((fn) => fn());
  const recv = (obj) => ws._l.message.forEach((fn) => fn({ data: JSON.stringify(obj) }));
  recv({ type: 'hello', bootId: 'b', runs: [], flags, ...extra });
  await settle();
  return { window, doc: window.document, recv, urls, calls, sent };
}

const APP_DID = 'd_0000000000a1';

const APP_BID = 'b_0000000000a1';
function designAnswer(url, init = {}) {
  const reply = (body) => ({ ok: true, status: 200, json: async () => body, text: async () => JSON.stringify(body) });
  const method = String(init.method ?? 'GET').toUpperCase();
  if (method === 'GET' && url === '/api/design') {
    return reply([{ id: APP_DID, title: 'Apsida landing page', kind: 'web', status: 'building', updatedAt: '2026-11-05T10:00:00Z', costUsd: 0, thumb: null }]);
  }
  if (method === 'GET' && url === `/api/design/${APP_DID}`) {
    return reply({
      design: { id: APP_DID, kind: 'web', title: 'Apsida landing page', version: 0, threadId: null },
      plan: null, sections: [], versions: [],
      build: { id: APP_BID, designId: APP_DID, round: 1, kind: 'first', status: 'building', reason: null, agentsTotal: 1, layers: 0, costUsd: 0, costKnown: true, startedAt: '2026-11-05T10:00:00Z', endedAt: null },
    });
  }
  if (method === 'POST' && url === `/api/design/${APP_DID}/preview-token`) {
    return reply({ base: '/design-preview/TOK', expiresAt: Date.now() + 43200000 });
  }
  return null;
}
const APP_TID = 'ask_00000001';
const designChatAnswer = (messages = []) => (url, init = {}) => {
  const reply = (body) => ({ ok: true, status: 200, json: async () => body, text: async () => JSON.stringify(body) });
  const method = String(init.method ?? 'GET').toUpperCase();
  if (method === 'GET' && url === `/api/design/${APP_DID}`) {
    return reply({
      design: { id: APP_DID, kind: 'web', title: 'Apsida landing page', version: 0, threadId: APP_TID },
      plan: null, sections: [], versions: [],
      build: { id: APP_BID, designId: APP_DID, round: 1, kind: 'first', status: 'building', reason: null, agentsTotal: 1, layers: 0, costUsd: 0, costKnown: true, startedAt: '2026-11-05T10:00:00Z', endedAt: null },
    });
  }
  if (method === 'GET' && url === '/api/ask/models') return reply({ default: { model: 'm', effort: 'e' }, models: [] });
  if (method === 'POST' && url === '/api/ask/threads') return { ok: false, status: 409, json: async () => ({ error: 'this design already has its chat', threadId: APP_TID }), text: async () => '' };
  if (method === 'GET' && url === `/api/ask/threads/${APP_TID}`) {
    return reply({ thread: { id: APP_TID, mode: 'design', title: 'Apsida landing page', designId: APP_DID }, messages, attachments: [], runLinks: [], inFlight: null });
  }
  return designAnswer(url, init);
};
async function openFromLibrary(window, doc) {
  window.location.hash = 'design';
  await settle(); await settle();
  doc.querySelector('.chat-feat-designs .dz-designs a.dz-tile').click();
  await settle(); await settle();
}
test('in the real app: a chat with a design draws its replies and its round cards in its own transcript; Back to before this asks through the app\'s confirm', async () => {
  let release = null;
  const loaded = new Promise((r) => { release = r; });
  const askMarkdown = () => loaded.then(async () => ({ marked: (await import('marked')).marked, createDOMPurify: (await import('dompurify')).default }));
  const messages = [
    { id: 'msg_00000001', seq: 1, role: 'assistant', text: 'Built the **hero**', blocks: [], status: 'done' },
    { id: 'msg_00000002', seq: 2, role: 'assistant', text: '', status: 'done', blocks: [{ kind: 'card', id: 'card_00000002', state: 'done', card: { type: 'design-round', round: 2, baseVersion: 1, agents: 1, elapsedMs: 1000, costUsd: 0, costKnown: true, summary: 's' } }] },
  ];
  const { window, doc, calls } = await boot({ design: true }, {}, { answer: designChatAnswer(messages), raf: true, hooks: { askMarkdown } });
  const errors = [];
  window.addEventListener('error', (e) => { errors.push(String(e.error?.stack ?? e.message)); });
  await openFromLibrary(window, doc);
  release();
  await settle(); await settle();
  const transcript = doc.querySelector('.chat-convo > .ask-transcript');
  assert.match(transcript.textContent, /hero/, 'the reply is the chat\'s');
  const card = transcript.querySelector('.dsc-card-host[data-design-card="card_00000002"]');
  assert.ok(card, 'the round card is a card of the chat\'s transcript');
  assert.ok(card.querySelector('.dsc-root .dsc-thread'), 'the plan and the build sit under the newest round\'s card');
  assert.equal(doc.querySelector('[data-chat-design] .dsc-root'), null, 'not at the end of the chat, where later messages would pass under it');
  const restores = () => calls.filter((c) => c.method === 'POST' && c.url === `/api/design/${APP_DID}/versions/1/restore`).length;
  card.querySelector('.dsc-round button').click();
  await settle();
  assert.equal(doc.getElementById('confirm-modal').classList.contains('hidden'), false, 'the app\'s confirm opened');
  assert.equal(restores(), 0, 'nothing restores before the answer');
  doc.getElementById('confirm-cancel').click();
  await settle();
  assert.equal(restores(), 0, 'Stay restores nothing');
  assert.deepEqual(errors, [], 'no listener threw');
});

