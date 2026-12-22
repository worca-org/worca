// test/ui-chat-page-app-ask-down.test.mjs — worca Chat in an app that booted on an address it does not know, with a chat
// stored by an earlier session and every /api/ask request failing: still Chat home, a working new chat. The rest of the
// page is in ui-chat-page-app.test.mjs, on an app whose requests are answered.
import { test, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { useSharedApp } from './helpers/shared-app-boot.mjs';

const STORED = 'ask_000000aa';
const unhandled = [];
const onRej = (e) => unhandled.push(e);
let atBoot = null;       // the page and the requests as the app's boot left them
const app = useSharedApp({ before, beforeEach, after }, {
  url: 'http://localhost:4317/#bogus',
  hooks: { askMarkdown: async () => { throw new Error('markdown disabled here'); } },
  setup: (window) => {
    window.localStorage.setItem('worca-cc.ask.thread', STORED);
    process.on('unhandledRejection', onRej);
  },
  fetchHandler: (url) => (url.includes('/api/ask/') ? Promise.reject(new TypeError('Failed to fetch'))
    : Promise.resolve({ ok: true, status: 200, json: async () => ({ config: { steps: {}, customModels: [] }, models: [], efforts: [], pipelines: 0, projects: 0, workspaces: 0 }) })),
});
before(async () => {
  await app.settle(16);
  await new Promise((r) => setImmediate(r));
  const { window, document: doc, calls } = app;
  const page = doc.querySelector('section[data-view="chat"] > .chat-page');
  atBoot = {
    view: page?.dataset.view, hash: window.location.hash, title: doc.querySelector('.ask-title')?.textContent,
    composer: !!page?.querySelector('[data-chat-hero-slot] textarea.ask-input'), urls: calls.map((c) => c.url),
    unhandled: unhandled.map((e) => String(e && e.message)),
  };
});
after(() => process.off('unhandledRejection', onRej));

test('a boot on Chat survives every /api/ask endpoint failing: no unhandled rejection, a working home page', () => {
  assert.ok(atBoot.urls.some((u) => u.includes('/api/ask/')), 'the page asked, and was refused');
  assert.deepEqual([atBoot.view, atBoot.composer], ['home', true]);
  assert.deepEqual(atBoot.unhandled, []);
});

test('the boot is Chat home, never a restored chat — with a stored chat and an unknown hash', () => {
  assert.deepEqual([atBoot.hash, atBoot.view, atBoot.title], ['#chat', 'home', 'New chat']);
  assert.ok(!atBoot.urls.includes(`/api/ask/threads/${STORED}`), 'the stored chat is not loaded');
});
