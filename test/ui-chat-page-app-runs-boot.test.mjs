// test/ui-chat-page-app-runs-boot.test.mjs — worca Chat in an app that booted on the Runs page: nothing is fetched from
// /api/ask until Chat shows, and a first visit to Chat that raises the welcome leaves the focus in it. The rest of the
// page is in ui-chat-page-app.test.mjs, on an app that booted on Chat.
import { test, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { useSharedApp } from './helpers/shared-app-boot.mjs';

const ok = (body) => Promise.resolve({ ok: true, status: 200, json: async () => body });
let onboarding = null;   // the welcome's status (getting started); null: a server that has none
let urlsAtBoot = null;
const app = useSharedApp({ before, beforeEach, after }, {
  url: 'http://localhost:4317/#runs',
  resetHash: 'runs',
  hooks: { askMarkdown: async () => { throw new Error('markdown disabled here'); } },
  fetchHandler: (url) => {
    if (onboarding && url.startsWith('/api/onboarding')) return ok(onboarding);
    if (url.startsWith('/api/ask/threads')) return ok({ threads: [], total: 0 });
    return ok({ config: { steps: {}, customModels: [] }, models: [], efforts: [], pipelines: 0, projects: 0, workspaces: 0 });
  },
});
before(async () => {
  await app.settle(6);
  urlsAtBoot = app.calls.map((c) => c.url);
});

test('a boot on another page fetches nothing from /api/ask until Chat shows', async () => {
  assert.ok(urlsAtBoot.length > 0 && urlsAtBoot.every((u) => !u.includes('/api/ask')), 'the repo-wide fence holds off Chat');
  assert.ok(app.calls.every((c) => !c.url.includes('/api/ask')));
  app.window.location.hash = '#chat';
  await app.settle(6);
  assert.ok(app.calls.some((c) => c.url === '/api/ask/models'));
});

test('Chat shown under the welcome (a first visit from another page) leaves focus in the welcome, not in the composer behind it; Skip hands it to the composer', async () => {
  const STEPS = ['claude', 'project', 'run', 'ask', 'realRun', 'workflows', 'workspace', 'teamMetrics', 'teamPolicy'];
  onboarding = { steps: Object.fromEntries(STEPS.map((id) => [id, id === 'claude'])), done: 1, total: 9, claude: { bin: 'claude', hint: null }, hidden: false, welcomeSeen: false };
  const { document: doc } = app;
  app.go('getting-started');   // this page asks for the status while the app has none
  await app.settle(6);
  app.go('runs');
  await app.settle(6);
  const welcome = doc.getElementById('welcome-modal');
  assert.equal(welcome.classList.contains('hidden'), true, 'no welcome on the other pages');
  doc.querySelector('.nav button[data-nav="chat"]').click();
  await app.settle(6);
  assert.equal(welcome.classList.contains('hidden'), false, 'the first visit to Chat: the welcome is up');
  assert.ok(welcome.contains(doc.activeElement), 'focus stays in the welcome dialog');
  welcome.querySelector('.ob-skip').click();
  assert.equal(welcome.classList.contains('hidden'), true);
  assert.equal(doc.activeElement, doc.querySelector('[data-chat-page] textarea.ask-input'), 'Skip hands the focus to the composer');
});
