// test/ui-chat-page-app.test.mjs — the Chat page inside the real app (app.js boots once in jsdom, on Chat): the panel is
// mounted in the Chat section and opened by the boot route, the address follows the chat (a first send replaces #chat, the
// Chat row reopens the chat you left, New chat is home), and leaving Chat hides the page while a reply that lands meanwhile
// lights the row's dot. A boot on another page is in ui-chat-page-app-runs-boot.test.mjs, one whose /api/ask requests all
// fail in ui-chat-page-app-ask-down.test.mjs.
import { test, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { useSharedApp } from './helpers/shared-app-boot.mjs';

const MID = 'askm_00000001';
const STORED = 'ask_000000aa';                                          // a chat left open in an earlier session
const THREAD = { id: STORED, title: 'T', createdAt: 't', updatedAt: 't', model: null, effort: null, sessionId: null, context: null, totals: {} };
const ok = (body, status = 200) => Promise.resolve({ ok: true, status, json: async () => body });
let server = { ids: [], next: 0, fetchHandler: null };                  // ids: the chats a POST /api/ask/threads creates, in order
let atBoot = null;                                                      // the page and the requests as the app's boot left them
const app = useSharedApp({ before, beforeEach, after }, {
  hooks: { askMarkdown: async () => { throw new Error('markdown disabled here'); } },
  setup: (window) => { window.localStorage.setItem('worca-cc.ask.thread', STORED); },
  fetchHandler: (url, opts) => {
    const method = (opts.method || 'GET').toUpperCase();
    const own = server.fetchHandler?.(url);                             // a test's own answers first
    if (own) return own;
    if (url === '/api/ask/threads' && method === 'POST') return ok({ thread: { ...THREAD, id: server.ids[server.next++], title: null } }, 201);
    if (/^\/api\/ask\/threads\/ask_[0-9a-f]{8}\/messages$/.test(url) && method === 'POST') return ok({ userMessageId: `askm_u000000${server.next}`, attachments: [], contexts: [] }, 202);
    const one = url.match(/^\/api\/ask\/threads\/(ask_[0-9a-f]{8})/);
    if (one) return ok({ thread: { ...THREAD, id: one[1] }, messages: [], attachments: [], runLinks: [], inFlight: null });
    if (url.startsWith('/api/ask/threads')) return ok({ threads: [], total: 0 });
    return ok({ config: { steps: {}, customModels: [] }, models: [], efforts: [], pipelines: 0, projects: 0, workspaces: 0 });
  },
});
const settle = (n = 6) => app.settle(n);
before(async () => {
  await settle();
  const { window, document: doc, calls } = app;
  const page = doc.querySelector('section.view[data-view="chat"] > div.chat-page[data-chat-page]');
  atBoot = {
    page, view: page?.dataset.view, hash: window.location.hash, title: doc.querySelector('.ask-title')?.textContent,
    composer: !!page?.querySelector('[data-chat-hero-slot] textarea.ask-input'),
    urls: calls.map((c) => `${(c.opts.method || 'GET').toUpperCase()} ${c.url}`),
  };
});

// The app on its home page: no chat open or left on another page, an empty composer, no dialog. The chats a test
// creates get ids of their own (`tid`, `tid2`): the page keeps what it showed of a chat.
const openDialog = (doc) => [...doc.querySelectorAll('[aria-modal="true"]')].find((d) => !d.closest('.hidden, [hidden]'));
async function boot({ fetchHandler = null, hash = null } = {}) {
  const [tid, tid2] = ['a', 'b'].map(() => `ask_${app.uid('').padStart(8, '0')}`);
  server = { ids: [tid, tid2], next: 0, fetchHandler: null };
  await app.fresh();
  const { window, document: doc } = app;
  for (let i = 0; i < 4 && openDialog(doc); i += 1) doc.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  assert.equal(openDialog(doc), undefined, 'no dialog is left open');
  app.go('chat/new');
  await settle();
  doc.querySelector('textarea.ask-input').value = '';
  assert.deepEqual([window.location.hash, doc.querySelector('.chat-page').dataset.view, doc.getElementById('nav-chat-unread').hidden], ['#chat', 'home', true]);
  server.fetchHandler = fetchHandler;
  if (hash) { app.go(hash(tid)); await settle(); }
  app.calls.length = 0;
  return { window, doc, calls: app.calls, recv: app.recv, tid, tid2 };
}
async function send(doc, text) {
  doc.querySelector('textarea.ask-input').value = text;
  doc.querySelector('[data-ask-send]').click();
  await settle(8);
}

test('the panel lives in the Chat section and the boot route opens it: no floating dock; the catalog and the MCP preview load', async () => {
  assert.ok(atBoot.page, 'mounted into the Chat section');
  assert.equal(atBoot.view, 'home');
  assert.ok(atBoot.composer);
  assert.equal(app.document.querySelector('.ask-dock, .ask-pill, .ask-sheet, [data-ask-sheet]'), null);
  for (const u of ['GET /api/ask/models', 'POST /api/ask/mcp-preview']) assert.ok(atBoot.urls.includes(u), u);
});

test('the address follows the chat: a first send replaces #chat with #chat/<id>; the Chat row reopens the chat you left; New chat is home; a pasted address opens that chat', async () => {
  const { window, doc, tid } = await boot();
  await send(doc, 'hello');
  assert.equal(window.location.hash, `#chat/${tid}`, 'replaced, not pushed');
  doc.querySelector('.nav button[data-nav="runs"]').click();
  await settle();
  assert.equal(window.location.hash, '#runs');
  doc.querySelector('.nav button[data-nav="chat"]').click();
  await settle();
  assert.equal(window.location.hash, `#chat/${tid}`, 'the chat you left');
  assert.ok(doc.querySelector('.nav button[data-nav="chat"]').classList.contains('active'));
  doc.querySelector('.chat-head [data-ask-new-btn]').click();
  await settle();
  assert.equal(window.location.hash, '#chat');
  assert.equal(doc.querySelector('.chat-page').dataset.view, 'home');
  window.location.hash = `#chat/${tid}`;                                // Back / Forward / a pasted link
  await settle(8);
  assert.equal(doc.querySelector('.ask-title').textContent, 'T');
});

test('the boot is Chat home, never a restored chat — with a stored chat and an empty hash', () => {
  assert.deepEqual([atBoot.hash, atBoot.view, atBoot.title], ['#chat', 'home', 'New chat']);
  assert.ok(!atBoot.urls.some((u) => u.endsWith(`/api/ask/threads/${STORED}`)), 'the stored chat is not loaded');
});

test('the worca logo is Chat home (a new chat) even after a chat was left on another page', async () => {
  const { window, doc, tid } = await boot();
  assert.equal(doc.querySelector('.brand a.logo').getAttribute('href'), '#chat/new');
  await send(doc, 'hello');
  assert.equal(window.location.hash, `#chat/${tid}`);
  window.location.hash = '#runs';
  await settle();
  window.location.hash = '#chat/new';                                   // what the logo link does
  await settle();
  assert.equal(window.location.hash, '#chat');
  assert.equal(doc.querySelector('.chat-page').dataset.view, 'home');
  assert.equal(doc.querySelector('.ask-title').textContent, 'New chat');
});

test('the Workflows view\'s Back returns to the address Chat swapped to (the logo\'s #chat/new became #chat, a first send #chat/<id>)', async () => {
  const { window, doc, tid } = await boot();
  window.location.hash = '#chat/new';                                   // the worca logo
  await settle();
  await send(doc, 'hello');
  assert.equal(window.location.hash, `#chat/${tid}`);
  window.location.hash = '#workflows';
  await settle(8);
  doc.getElementById('wfv-back').click();
  await settle();
  assert.equal(window.location.hash, `#chat/${tid}`, 'the chat, not #chat/new (a new chat)');
  assert.equal(doc.querySelector('.chat-page').dataset.view, 'thread');
});

test('an entry point with text (openChat) from another page reopens the chat you left and adds the text, unsent', async () => {
  const { window, doc, calls, tid } = await boot();
  await send(doc, 'hello');
  window.location.hash = '#workflows';                // Ask worca beside the page (L7): a page with the side column opens it instead
  await settle(8);
  window.__np.chat.openChat({ text: '[diff comment dc_1 — a.js:3 (new)] "why?"' });
  await settle();
  assert.equal(window.location.hash, `#chat/${tid}`);
  assert.equal(doc.querySelector('textarea.ask-input').value, '[diff comment dc_1 — a.js:3 (new)] "why?"');
  assert.equal(calls.filter((c) => c.url.endsWith('/messages')).length, 1, 'only the first message was ever sent');
});

test('the Chat row with the unread dot opens the chat whose reply is unread, not the last one; an entry point with text still takes the last one', async () => {
  const { window, doc, recv, tid: A, tid2: B } = await boot();
  const done = (threadId) => ({ type: 'ask-done', text: 'ok', blocks: [], usage: { input: 1, output: 1, cacheRead: 0, cacheCreation: 0 }, costUsd: 0, durationMs: 5, model: 'm', status: 'done', threadTotals: {}, threadId, messageId: `askm_${threadId.slice(4)}`, seq: 3 });
  await send(doc, 'first');                                             // chat A
  doc.querySelector('.chat-head [data-ask-new-btn]').click();
  await settle();
  await send(doc, 'second');                                            // chat B, the one Chat shows
  assert.equal(window.location.hash, `#chat/${B}`);
  window.location.hash = '#runs';
  await settle();
  recv(done(A));
  await settle();
  const dot = doc.getElementById('nav-chat-unread');
  assert.equal(dot.hidden, false, 'A replied while Chat was hidden');
  doc.querySelector('.nav button[data-nav="chat"]').click();
  await settle();
  assert.equal(window.location.hash, `#chat/${A}`, 'the unread chat (A), not the last one (B)');
  assert.equal(dot.hidden, true, 'read');
  window.location.hash = '#workflows';                // L7: from Workflows an entry point still goes to the Chat page
  await settle(8);
  recv(done(B));
  await settle();
  assert.equal(dot.hidden, false, 'B replied');
  window.__np.chat.openChat({ text: 'about this run' });
  await settle();
  assert.equal(window.location.hash, `#chat/${A}`, 'an entry point with text goes to the last chat (A), not the unread one');
  assert.equal(dot.hidden, true, 'Chat on screen: read');
});

test('leaving Chat hides the page (an open popover closes); a reply that lands meanwhile lights the Chat row dot; coming back clears it', async () => {
  const { window, doc, recv, tid } = await boot();
  await send(doc, 'hello');
  doc.querySelector('[data-ask-model-btn]').click();
  assert.ok(doc.querySelector('.ask-pop-model'));
  window.location.hash = '#runs';
  await settle();
  assert.equal(doc.querySelector('.ask-pop'), null, 'leaving closed the popover');
  const row = doc.querySelector('.nav button[data-nav="chat"]');
  const dot = doc.getElementById('nav-chat-unread');
  assert.equal(dot.hidden, true);
  recv({ type: 'ask-start', userMessageId: 'askm_u0000001', model: 'm', effort: 'high', startedAt: 't', threadId: tid, messageId: MID, seq: 1 });
  recv({ type: 'ask-delta', text: 'done!', threadId: tid, messageId: MID, seq: 2 });
  recv({ type: 'ask-done', text: 'done!', blocks: [], usage: { input: 1, output: 1, cacheRead: 0, cacheCreation: 0 }, costUsd: 0, durationMs: 5, model: 'm', status: 'done', threadTotals: {}, threadId: tid, messageId: MID, seq: 3 });
  await settle();
  assert.equal(dot.hidden, false, 'a reply landed while Chat was not on screen');
  assert.equal(row.getAttribute('aria-label'), 'Chat, new reply');
  row.click();
  await settle();
  assert.equal(window.location.hash, `#chat/${tid}`);
  assert.equal(dot.hidden, true, 'Chat on screen: read');
  assert.equal(row.getAttribute('aria-label'), null);
});

test('the first send SWAPS the address (no new history entry): Back never lands on an empty new chat', async () => {
  const { window, doc, tid } = await boot();
  const before = window.history.length;
  await send(doc, 'hello');
  assert.equal(window.location.hash, `#chat/${tid}`);
  assert.equal(window.history.length, before, 'replaced, not pushed');
  doc.querySelector('.chat-head [data-ask-new-btn]').click();                      // New chat is pushed
  await settle();
  assert.equal(window.history.length, before + 1);
});

test('going from a chat to a bare #chat (Back to home, a typed #chat) is home, never the chat just left', async () => {
  const { window, doc, tid } = await boot();
  await send(doc, 'hello');
  assert.equal(window.location.hash, `#chat/${tid}`);
  window.location.hash = '#chat';
  await settle();
  assert.equal(window.location.hash, '#chat');
  assert.equal(doc.querySelector('.chat-page').dataset.view, 'home');
});

test('Workflows Back returns to the chat the address was swapped to, even when another chat\'s reply landed meanwhile', async () => {
  const done = (threadId) => ({ type: 'ask-done', text: 'ok', blocks: [], usage: { input: 1, output: 1, cacheRead: 0, cacheCreation: 0 }, costUsd: 0, durationMs: 5, model: 'm', status: 'done', threadTotals: {}, threadId, messageId: `askm_${threadId.slice(4)}`, seq: 3 });
  {
    // B08: the first send's swap (#chat → #chat/<B>) moves Back's target
    const { window, doc, recv, tid: A, tid2: B } = await boot();
    await send(doc, 'first');                                           // chat A
    doc.querySelector('.chat-head [data-ask-new-btn]').click();
    await settle();
    await send(doc, 'second');                                          // chat B, swapped in
    assert.equal(window.location.hash, `#chat/${B}`);
    window.location.hash = '#workflows';
    await settle(8);
    recv(done(A));                                                      // A replies while Chat is hidden: unread
    await settle();
    doc.getElementById('wfv-back').click();
    await settle();
    assert.equal(window.location.hash, `#chat/${B}`, 'Back: the chat the address named (B), not the unread one');
  }
  {
    // B06: the Chat row's restore (#chat → #chat/<B>) moves Back's target
    const { window, doc, recv, tid: A, tid2: B } = await boot();
    await send(doc, 'first');                                           // chat A
    doc.querySelector('.chat-head [data-ask-new-btn]').click();
    await settle();
    await send(doc, 'second');                                          // chat B
    window.location.hash = '#runs';
    await settle();
    doc.querySelector('.nav button[data-nav="chat"]').click();          // restores B: #chat swapped to #chat/<B>
    await settle();
    assert.equal(window.location.hash, `#chat/${B}`);
    window.location.hash = '#workflows';
    await settle(8);
    recv(done(A));
    await settle();
    doc.getElementById('wfv-back').click();
    await settle();
    assert.equal(window.location.hash, `#chat/${B}`, 'Back: the restored chat (B), not the unread one');
  }
});

test('a first send that lands after Chat was left never rewrites the address of the page now shown', async () => {
  const { window, doc } = await boot();
  const real = globalThis.fetch;
  let release;
  const held = new Promise((r) => { release = r; });
  globalThis.fetch = (u, o) => (String(u) === '/api/ask/threads' && ((o && o.method) || 'GET').toUpperCase() === 'POST' ? held.then(() => real(u, o)) : real(u, o));
  try {
    doc.querySelector('textarea.ask-input').value = 'hello';
    doc.querySelector('[data-ask-send]').click();
    await settle();
    window.location.hash = '#runs';
    await settle();
    release();
    await settle(8);
    assert.equal(window.location.hash, '#runs', 'the Runs page keeps its address');
  } finally { globalThis.fetch = real; }
});

test('openChat with nothing to add while Chat shows puts the caret in the composer (the top bar\'s "Ask in Chat" row blurs the search first)', async () => {
  const { window, doc } = await boot();
  doc.getElementById('tsearch-input').focus();
  doc.activeElement.blur();
  window.__np.chat.openChat({ text: '   ' });
  await settle();
  assert.equal(window.location.hash, '#chat');
  assert.equal(doc.activeElement, doc.querySelector('textarea.ask-input'));
});

test('the worca logo on Chat home adds no Back step (it is home already); from a chat it still goes home', async () => {
  const { window, doc } = await boot();
  const before = window.history.length;
  doc.querySelector('.brand a.logo').click();
  await settle();
  assert.equal(window.location.hash, '#chat');
  assert.equal(window.history.length, before, 'no #chat/new entry for Back to stall on');
  await send(doc, 'hello');
  doc.querySelector('.brand a.logo-mark').click();
  await settle();
  assert.equal(window.location.hash, '#chat');
  assert.equal(doc.querySelector('.chat-page').dataset.view, 'home');
});

// The composer's More harnesses in the real app: app.js hands the Chat panel Add model on a harness (openAddModel), which
// steps the side column aside and opens Add model on #models with that harness picked. (05-7: the old run card's lane
// picker was its only real-app pin; the form is gone.)
const HARNESS_CATALOG = {
  models: [{ id: 'claude-opus-5-5', label: 'Opus 5.5', efforts: ['medium', 'high', 'xhigh', 'max'], custom: false }],
  efforts: ['medium', 'high', 'xhigh', 'max'],
  default: { model: 'claude-opus-5-5', effort: 'high' },
  defaults: { claude: { model: 'claude-opus-5-5', effort: 'high' } },
  askEngine: 'claude',
};
const harnessApi = (url) => (url.split('?')[0] === '/api/ask/models' ? Promise.resolve({ ok: true, status: 200, json: async () => HARNESS_CATALOG }) : null);
test('in the real app the composer\'s More harnesses row opens Add model on #models for that harness', async () => {
  const { window, doc } = await boot({ hash: (tid) => `chat/${tid}`, fetchHandler: harnessApi });
  await settle(8);
  doc.querySelector('[data-ask-model-btn]').click();
  await settle(2);
  doc.querySelector('.ask-pop-model [data-ask-more-harnesses]').click();
  await settle(2);
  doc.querySelector('.ask-pop-model [data-ask-harness="qwen"]').click();
  await settle(10);
  assert.deepEqual([window.location.hash, !!doc.querySelector('#model-editor-modal:not(.hidden)'), [...doc.querySelectorAll('.mdl-hx-t[aria-pressed="true"]')].map((e) => e.dataset.engine)],
    ['#models', true, ['qwen']]);
});

// Plan 06 (C8, v3 Δ6): the run-question card is registered with the chat run controls, so its Submit reaches
// POST /api/answer through chatRunControls.answer (the run page's own panel, painted by chatPaintQuestion).
test('a run-question card in the real app: the run page\'s panel paints, and Submit reaches /api/answer', async () => {
  const { window, doc, calls, recv } = await boot();
  const { chatCardBuilder } = await import('../ui/public/chat/extensions.mjs');
  const PQ = { type: 'question', id: 'q1', kind: 'clarify', nodeId: null, questions: [{ id: 'q', question: 'Write these four plans?', options: ['Yes, all four', 'No'] }] };
  recv({ type: 'hello', runs: [{ runId: 'run-q1', title: 'Plan team accounts', projectDir: '/repos/proj', status: 'running', startedAt: '10:00:00', kind: 'run',
    pipelineId: '3f9a1c2e', pendingQuestion: PQ, pauseReason: null }], ask: [] });
  await settle();
  const build = chatCardBuilder('run-question');
  assert.equal(typeof build, 'function', 'registered by the Chat page');
  const block = { kind: 'card', id: 'card_0000000e', state: 'proposed', card: { type: 'run-question', run: '3f9a1c2e', runId: 'run-q1', questionId: 'q1',
    step: '', questionKind: 'clarify', summary: 'A question' } };
  const { el, dispose } = build(block, { doc, win: window, runStore: window.__np.askRunStore });
  doc.body.appendChild(el);
  await settle();
  const panel = el.querySelector('.qpanel');
  assert.equal(panel.classList.contains('hidden'), false, 'the run page renderer painted the question');
  assert.equal(el.querySelector('.chat-run-q-wait').hidden, true);
  const opt = panel.querySelector('.qopt');
  assert.ok(opt, 'the clarify options are drawn');
  opt.click();
  panel.querySelector('[data-qpanel-submit]').click();
  await settle();
  const posts = calls.filter((c) => c.url === '/api/answer' && (c.opts.method || 'GET').toUpperCase() === 'POST');
  assert.equal(posts.length, 1);
  const body = JSON.parse(posts[0].opts.body);
  assert.deepEqual([body.runId, body.id], ['run-q1', 'q1']);
  dispose();
});
