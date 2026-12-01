// test/ask-panel-scope.test.mjs — the #397 project selector: composer-row
// button (right of "+"), popover, per-field context merge on send, PATCH
// persistence, restore on thread load, the scope frame, the divider; no scope warning card (P4).
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { makePanel, key } from './helpers/ask-panel-harness.mjs';
import { registerChatCard, _resetChatExtensions } from '../ui/public/chat/extensions.mjs';

const TID = 'ask_00000001';

const OPTIONS = {
  '/api/projects': { projects: [
    { key: 'demo-00000001', name: 'Demo', path: '/Users/me/demo', displayPath: '~/demo', exists: true, vcs: 'git' },
    { key: 'notes-00000003', name: 'Notes', path: 'C:\\Users\\me\\Notes', displayPath: 'C:\\Users\\me\\Notes', exists: true, vcs: 'none' },
    { key: 'gone-00000002', name: 'Gone', path: '/p/gone', exists: false },
  ] },
  '/api/workflows': { workflows: [] },
  '/api/guardrails': { guardrails: [] },
  '/api/workspaces': { workspaces: [{ id: 'wks-team-0000abcd', name: 'Team', projectKeys: [], projectPaths: [] }] },
};

function handler(state) {
  return (url, opts) => {
    const method = ((opts || {}).method || 'GET').toUpperCase();
    // The workflow pill's tests: `state.workflows` overrides the (empty) workflow list, `state.creates` records the
    // creation bodies, `state.created` adds to the created thread, `state.createReply` answers the creation (a promise
    // holds it), `state.patchReply` answers a PATCH.
    if (url === '/api/workflows' && state.workflows) return { ok: true, status: 200, json: async () => ({ workflows: state.workflows }) };
    if (OPTIONS[url]) return { ok: true, status: 200, json: async () => OPTIONS[url] };
    if (url === '/api/ask/threads' && method === 'POST') {
      if (state.creates) state.creates.push(JSON.parse(opts.body));
      if (state.createReply) return state.createReply(JSON.parse(opts.body));
      return { ok: true, status: 201, json: async () => ({ thread: { id: TID, title: null, createdAt: 't', updatedAt: 't', model: null, effort: null, sessionId: null, context: null, totals: {}, ...(state.created || {}) } }) };
    }
    if (url === `/api/ask/threads/${TID}` && method === 'PATCH') {
      state.patches.push(JSON.parse(opts.body));
      if (state.patchBusy) return { ok: false, status: 409, json: async () => ({ error: 'wait for this reply to finish before changing the chat scope', code: 'TURN_IN_FLIGHT' }) };
      if (state.patchReply) return state.patchReply(JSON.parse(opts.body));
      return { ok: true, status: 200, json: async () => ({ thread: { id: TID } }) };
    }
    if (url === `/api/ask/threads/${TID}` && method === 'GET' && state.snap) {
      return { ok: true, status: 200, json: async () => state.snap };
    }
    if (url === `/api/ask/threads/${TID}/messages` && method === 'POST') {
      state.bodies.push(JSON.parse(opts.body));
      return { ok: true, status: 202, json: async () => ({ userMessageId: 'askm_u0000001', assistantMessageId: 'askm_00000001', ...(state.sendBody || {}) }) };
    }
    return { ok: true, status: 200, json: async () => ({}) };
  };
}

const scopeItems = (doc) => [...doc.querySelectorAll('.ask-scope-item')];
const ticks = async (ctx, n = 3) => { for (let i = 0; i < n; i++) await ctx.tick(); };
const label = (btn) => btn.querySelector('.ask-scope-label').textContent;
const rowNamed = (doc, name) => scopeItems(doc).find((i) => i.querySelector('.ask-model-name').textContent === name);
const storeWith = (id) => { const m = new Map([['worca-cc.ask.thread', id]]); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) }; };
const snapOf = ({ context = null, messages = [] } = {}) => ({ thread: { id: TID, title: 'T', createdAt: 't', updatedAt: 't', model: null, effort: null, sessionId: null, context, totals: {} }, messages, attachments: [], runLinks: [], worktrees: [], inFlight: null });
const send = async (ctx, text) => { ctx.doc.querySelector('textarea.ask-input').value = text; ctx.doc.querySelector('[data-ask-send]').click(); await ticks(ctx); };

test('#397 + P4: pick a project → label, per-field send context, PATCH once a thread exists; No project sends no page target', async () => {
  const state = { patches: [], bodies: [], snap: null };
  const ctx = makePanel({
    fetchHandler: handler(state),
    getPageContext: () => ({ view: 'history-detail', projectDir: '/p/other', pipelineId: '4e1f2a9b', diffPath: 'src/a.js' }),
  });
  ctx.panel.open();
  const btn = ctx.doc.querySelector('[data-ask-scope-btn]');
  assert.ok(btn, 'the composer row carries the scope button');
  assert.equal(btn.textContent.trim(), 'No project');

  btn.click();
  await ctx.tick(); await ctx.tick(); await ctx.tick();
  const items = scopeItems(ctx.doc);
  assert.equal(items[0].querySelector('.ask-model-name').textContent, 'No project', 'No project is the first row');
  assert.ok(!items.some((i) => /Auto/.test(i.textContent)), 'no Auto (U5)');
  assert.ok(items.some((i) => /Gone \(missing\)/.test(i.textContent)), 'a missing project keeps its marker');
  assert.ok(items.some((i) => /Team/.test(i.textContent)), 'workspaces are listed too');
  items.find((i) => /^Demo/.test(i.textContent.trim())).click();
  await ctx.tick();
  assert.equal(btn.textContent.trim(), 'Demo');
  assert.equal(state.patches.length, 0, 'no thread yet — nothing to PATCH');

  // send: the pin replaces the page's target keys; everything else rides along
  ctx.doc.querySelector('textarea.ask-input').value = 'hello';
  ctx.doc.querySelector('[data-ask-send]').click();
  await ctx.tick(); await ctx.tick(); await ctx.tick();
  assert.equal(state.bodies.length, 1);
  const sent = state.bodies[0].context;
  assert.equal(sent.pinned, true);
  assert.equal(sent.projectKey, 'demo-00000001');
  assert.equal(sent.projectDir, undefined, 'the page target is replaced, not merged alongside');
  assert.equal(sent.view, 'history-detail');
  assert.equal(sent.pipelineId, '4e1f2a9b');
  assert.equal(sent.diffPath, 'src/a.js');

  // with a thread: switching back to Auto PATCHes the scope and sends pinned:false
  btn.click();
  await ctx.tick(); await ctx.tick(); await ctx.tick();
  rowNamed(ctx.doc, 'No project').click();
  await ctx.tick();
  assert.deepEqual(state.patches, [{ scope: { pinned: false } }]);
  assert.equal(btn.textContent.trim(), 'No project');
  ctx.doc.querySelector('textarea.ask-input').value = 'again';
  ctx.doc.querySelector('[data-ask-send]').click();
  await ctx.tick(); await ctx.tick(); await ctx.tick();
  const none = state.bodies[1].context;
  assert.equal(none.pinned, false);
  assert.equal(none.projectDir, undefined, 'No project carries no page target (CONTRACT §4)');
  assert.equal(none.pipelineId, '4e1f2a9b', 'the run on screen still rides');
  assert.equal(none.diffPath, 'src/a.js');

  // pinning WITH a thread PATCHes the project scope
  btn.click();
  await ctx.tick(); await ctx.tick(); await ctx.tick();
  scopeItems(ctx.doc).find((i) => /Team/.test(i.textContent)).click();
  await ctx.tick();
  assert.deepEqual(state.patches[1], { scope: { pinned: true, workspaceId: 'wks-team-0000abcd' } });
  assert.equal(btn.textContent.trim(), 'Team');
  ctx.panel.destroy();
});

test('MCP registry §9.1 + P4: a pin and No project both strip the fallback tag with the page target', async () => {
  const state = { patches: [], bodies: [], snap: null };
  const ctx = makePanel({
    fetchHandler: handler(state),
    getPageContext: () => ({ view: 'settings', projectDir: '/p/other', projectSource: 'fallback' }),
  });
  ctx.panel.open();
  const send = async (text) => {
    ctx.doc.querySelector('textarea.ask-input').value = text;
    ctx.doc.querySelector('[data-ask-send]').click();
    await ctx.tick(); await ctx.tick(); await ctx.tick();
  };
  await send('auto');
  assert.equal(state.bodies[0].context.projectSource, undefined, 'No project sends no page target, tagged or not');
  assert.equal(state.bodies[0].context.projectDir, undefined);
  assert.equal(state.bodies[0].context.view, 'settings');
  const btn = ctx.doc.querySelector('[data-ask-scope-btn]');
  btn.click();
  await ctx.tick(); await ctx.tick(); await ctx.tick();
  scopeItems(ctx.doc).find((i) => /^Demo/.test(i.textContent.trim())).click();
  await ctx.tick();
  ctx.panel.pushServerFrame({ type: 'ask-done', threadId: TID, messageId: 'askm_00000001', seq: 1, text: '', blocks: [], status: 'done' });
  await send('pinned');
  const pinned = state.bodies.at(-1).context;
  assert.equal(pinned.projectKey, 'demo-00000001');
  assert.equal(pinned.projectDir, undefined);
  assert.equal(pinned.projectSource, undefined, 'the tag goes with the target keys');
  ctx.panel.destroy();
});

test('#397: reopening a pinned thread restores the selector (name resolved from /api/projects)', async () => {
  const state = { patches: [], bodies: [], snap: {
    thread: { id: TID, title: 'Scoped chat', createdAt: 't', updatedAt: 't', model: null, effort: null, sessionId: null, context: { pinned: true, projectKey: 'demo-00000001', view: 'history' }, totals: {} },
    messages: [], attachments: [], runLinks: [], worktrees: [], inFlight: null,
  } };
  const store = new Map([['worca-cc.ask.thread', TID]]);
  const storage = { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) };
  const ctx = makePanel({ fetchHandler: handler(state), storage });
  ctx.panel.open();
  await ctx.tick(); await ctx.tick(); await ctx.tick(); await ctx.tick();
  const btn = ctx.doc.querySelector('[data-ask-scope-btn]');
  assert.equal(btn.querySelector('.ask-scope-label').textContent, 'Demo', 'restored and resolved to the display name');
  assert.ok(btn.classList.contains('is-pinned'));
  // U5: New chat starts in No project
  ctx.doc.querySelector('.chat-head [data-ask-new-btn]').click();
  await ctx.tick();
  assert.equal(btn.textContent.trim(), 'No project');
  assert.ok(!btn.classList.contains('is-pinned'));
  ctx.panel.destroy();
});

test('P4: no amber scope warning — a stored block still flagged scopeMismatch renders like any proposal', async () => {
  const card = { target: 'project', projectKey: 'other-00000003', projectName: 'Other', projectDir: '/p/other', workspaceId: null, workspaceName: null, members: null, workflowId: 'wf_default', workflowName: 'Default', guardrailsId: 'normal', brief: 'do it', title: 'Do it', sourceBranch: null, featureBranch: 'x/do-it-00000001', sourceBranchByKey: null };
  const state = { patches: [], bodies: [], snap: {
    thread: { id: TID, title: 'T', createdAt: 't', updatedAt: 't', model: null, effort: null, sessionId: null, context: { pinned: true, projectKey: 'demo-00000001' }, totals: {} },
    messages: [
      { id: 'askm_00000002', threadId: TID, seq: 1, role: 'assistant', text: 'a', status: 'done', blocks: [{ kind: 'card', id: 'card_00000001', state: 'proposed', card, scopeMismatch: true }], createdAt: 't' },
      { id: 'askm_00000003', threadId: TID, seq: 2, role: 'assistant', text: 'b', status: 'done', blocks: [{ kind: 'card', id: 'card_00000002', state: 'proposed', card }], createdAt: 't' },
    ],
    attachments: [], runLinks: [], worktrees: [], inFlight: null,
  } };
  const store = new Map([['worca-cc.ask.thread', TID]]);
  const storage = { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) };
  const ctx = makePanel({ fetchHandler: handler(state), storage });
  ctx.panel.open();
  await ctx.tick(); await ctx.tick(); await ctx.tick(); await ctx.tick();
  assert.equal(ctx.doc.querySelectorAll('.ask-card-scope-warn').length, 0, 'no warning card, flagged or not (U16)');
  assert.equal(ctx.doc.querySelectorAll('.ask-rp').length, 2, 'both proposals still render');
  ctx.panel.destroy();
});

test('P4 scope pill and menu (canvas ScopeMenu): every level, the dashed circle, No project · Projects · Workspaces · Add project…, radios', async () => {
  const opened = [];
  const ctx = makePanel({ fetchHandler: handler({ patches: [], bodies: [], snap: null }), deps: { chatDeps: { openAddProject: () => opened.push('add') } } });
  ctx.panel.open();
  const btn = ctx.doc.querySelector('[data-ask-scope-btn]');
  assert.equal(btn.dataset.minLevel, undefined, 'the pill shows at every interface level');
  assert.equal(ctx.doc.querySelector('[data-ask-mcp-btn]').dataset.minLevel, 'advanced', 'Sets · N stays Advanced');
  assert.deepEqual([...['aria-haspopup', 'aria-expanded', 'aria-label'].map((a) => btn.getAttribute(a)), btn.dataset.tip, btn.hasAttribute('title')], ['menu', 'false', 'Chat scope: No project', 'Chat scope: No project', false]);
  assert.equal(label(btn), 'No project');
  assert.ok(btn.querySelector(':scope > svg path[stroke-dasharray="2.6 3.2"]'), 'No project: the dashed folder');
  btn.click();
  await ticks(ctx);
  assert.equal(btn.getAttribute('aria-expanded'), 'true');
  const pop = ctx.doc.querySelector('.ask-pop-scope');
  assert.equal(pop.getAttribute('aria-label'), 'Chat scope');
  assert.deepEqual([...pop.querySelectorAll('.ask-pop-caption')].map((c) => [c.textContent, c.getAttribute('role')]), [['Chat scope', 'presentation'], ['Projects', 'presentation'], ['Workspaces', 'presentation']]);
  assert.equal(pop.querySelectorAll('.ask-pop-divider[role="separator"]').length, 3);
  const rows = scopeItems(ctx.doc);
  assert.deepEqual(rows.map((r) => r.querySelector('.ask-model-name').textContent), ['No project', 'Demo', 'Notes', 'Gone (missing)', 'Team', 'Add project…']);
  assert.deepEqual(rows.map((r) => r.getAttribute('role')), ['menuitemradio', 'menuitemradio', 'menuitemradio', 'menuitemradio', 'menuitemradio', 'menuitem']);
  assert.deepEqual(rows.map((r) => r.getAttribute('aria-checked')), ['true', 'false', 'false', 'false', 'false', null]);
  assert.deepEqual(rows.map((r) => r.querySelector('.kind-chip')?.textContent ?? null), [null, 'Git', 'Folder', null, null, null], 'no vcs on the row: no chip (P1b projectKind); a workspace row: no constant Workspace chip');
  const shape = (r) => [...r.children].map((c) => c.tagName.toLowerCase() + (c.className ? `.${c.className}` : ''));
  assert.deepEqual(rows.slice(0, 5).map((r) => shape(r).at(-1)), Array(5).fill('span.ask-scope-check'), 'every radio row ends in the same check slot, picked or not');
  assert.deepEqual(rows.slice(0, 5).map((r) => r.querySelector(':scope > .ask-scope-check').getAttribute('aria-hidden')), Array(5).fill('true'));
  assert.deepEqual(rows.slice(0, 5).map((r) => r.querySelectorAll('.ask-model-check').length), [1, 0, 0, 0, 0], 'the ✓ only in the picked row\'s slot');
  assert.equal(rows[5].querySelector('.ask-scope-check'), null, 'Add project… is no radio: no slot');
  assert.deepEqual(rows.map((r) => r.querySelector('.ask-scope-sub')?.textContent ?? null), [null, '~/demo', 'C:\\Users\\me\\Notes', '/p/gone', null, null], 'displayPath (S22), else path');
  assert.equal(rows[1].title, '/Users/me/demo', 'the title holds the absolute path');
  assert.equal(rows[0].querySelector('.ask-model-check').getAttribute('aria-hidden'), 'true', 'aria-checked carries the pick');
  assert.ok(rows[1].querySelector(':scope > svg path[d^="M22 19a2"]'), 'a project row: the folder');
  assert.equal(rows[4].querySelectorAll(':scope > svg rect').length, 3, 'a workspace row: the grid');
  assert.equal(rows[5].querySelectorAll(':scope > svg path').length, 2, 'Add project…: the folder with a plus');
  assert.equal(ctx.doc.activeElement, rows[0]);
  key(ctx.window, rows[0], 'ArrowDown');
  assert.equal(ctx.doc.activeElement, rows[1], 'a menuitemradio is a stop for the arrow keys');
  rows[5].click();
  await ctx.tick();
  assert.deepEqual(opened, ['add'], 'Add project… opens the Add project dialog (chatDeps.openAddProject)');
  assert.equal(ctx.doc.querySelector('.ask-pop-scope'), null, 'the menu closed first');
  assert.equal(btn.getAttribute('aria-expanded'), 'false');
  btn.click(); await ticks(ctx);
  rowNamed(ctx.doc, 'Notes').click(); await ctx.tick();
  assert.equal(label(btn), 'Notes');
  assert.equal(btn.getAttribute('aria-label'), 'Chat scope: Notes');
  assert.ok(btn.querySelector(':scope > svg path[d^="M22 19a2"]'), 'a project: the folder');
  ctx.panel.destroy();
});

test('P4 first open (canvas FirstOpen): no projects and no workspaces → No project and Add project… only; no opener → No project alone', async () => {
  const empty = (url) => (url === '/api/projects' ? { projects: [] } : url === '/api/workspaces' ? { workspaces: [] } : null);
  const fetchHandler = (url, opts) => { const e = empty(url); return e ? { ok: true, status: 200, json: async () => e } : handler({ patches: [], bodies: [], snap: null })(url, opts); };
  for (const [deps, want, dividers] of [[{ chatDeps: { openAddProject: () => {} } }, ['No project', 'Add project…'], 1], [{}, ['No project'], 0]]) {
    const ctx = makePanel({ fetchHandler, deps });
    ctx.panel.open();
    ctx.doc.querySelector('[data-ask-scope-btn]').click();
    await ticks(ctx);
    assert.deepEqual(scopeItems(ctx.doc).map((r) => r.querySelector('.ask-model-name').textContent), want);
    assert.deepEqual([...ctx.doc.querySelectorAll('.ask-pop-scope .ask-pop-caption')].map((c) => c.textContent), ['Chat scope']);
    assert.equal(ctx.doc.querySelectorAll('.ask-pop-scope .ask-pop-divider').length, dividers);
    ctx.panel.destroy();
  }
});

test('P4 ask-scope: the open chat\'s pill follows a server-side switch with no PATCH, so the next send keeps the pin; another chat\'s frame changes nothing', async () => {
  const state = { patches: [], bodies: [], snap: snapOf() };
  const ctx = makePanel({ fetchHandler: handler(state), storage: storeWith(TID) });
  ctx.panel.open();
  await ticks(ctx, 4);
  const btn = ctx.doc.querySelector('[data-ask-scope-btn]');
  assert.equal(label(btn), 'No project');
  ctx.panel.pushServerFrame({ type: 'ask-scope', threadId: 'ask_00000099', scope: { pinned: true, projectKey: 'demo-00000001' }, label: 'Demo' });
  assert.equal(label(btn), 'No project', 'another chat\'s switch');
  ctx.panel.pushServerFrame({ type: 'ask-scope', threadId: TID, scope: { pinned: true, projectKey: 'demo-00000001' }, label: 'Demo' });
  assert.equal(label(btn), 'Demo');
  assert.ok(btn.classList.contains('is-pinned'));
  assert.equal(btn.getAttribute('aria-label'), 'Chat scope: Demo');
  await ctx.tick();
  assert.deepEqual(state.patches, [], 'the server stored it already');
  await send(ctx, 'go on');
  assert.equal(state.bodies.at(-1).context.pinned, true, 'the next send cannot overwrite the switch');
  assert.equal(state.bodies.at(-1).context.projectKey, 'demo-00000001');
  ctx.panel.pushServerFrame({ type: 'ask-scope', threadId: TID, scope: { pinned: true, workspaceId: 'wks-team-0000abcd' } });
  await ticks(ctx);
  assert.equal(label(btn), 'Team', 'a frame with no label: the name resolves from /api/workspaces');
  ctx.panel.destroy();
});

test('a 202 with `scope` moves the pill with no ask-scope frame and no PATCH; a 202 without it leaves the pill', async () => {
  const state = { patches: [], bodies: [], snap: snapOf() };
  const ctx = makePanel({ fetchHandler: handler(state), storage: storeWith(TID) });
  ctx.panel.open();
  await ticks(ctx, 4);
  const btn = ctx.doc.querySelector('[data-ask-scope-btn]');
  await send(ctx, 'hello');
  assert.equal(label(btn), 'No project', 'a 202 without scope leaves the pill');
  assert.equal(state.bodies.at(-1).context.pinned, false);
  state.sendBody = { scope: { pinned: true, projectKey: 'demo-00000001', label: 'Demo' } };
  await send(ctx, 'fix https://github.com/Acme/Demo/issues/3');
  assert.equal(label(btn), 'Demo', 'the 202 moved the pill');
  assert.ok(btn.classList.contains('is-pinned'));
  await ctx.tick();
  assert.deepEqual(state.patches, [], 'the server stored it already');
  state.sendBody = null;
  await send(ctx, 'and then');
  assert.deepEqual([state.bodies.at(-1).context.pinned, state.bodies.at(-1).context.projectKey], [true, 'demo-00000001'], 'the next send keeps the switch');
  state.sendBody = { scope: { pinned: true, projectKey: 'notes-00000003' } };
  await send(ctx, 'notes link');
  await ticks(ctx);
  assert.equal(label(btn), 'Notes', 'a scope with no label: the name resolves from /api/projects');
  state.sendBody = { scope: { pinned: false, projectKey: 'demo-00000001' } };
  await send(ctx, 'not a pin');
  await ticks(ctx);
  assert.equal(label(btn), 'Notes', 'a 202 scope that is not a pin leaves the pill');
  ctx.panel.destroy();
});

test('a 202 `scope` whose body lands after the user left the chat moves no pill (review M2)', async () => {
  const state = { patches: [], bodies: [], snap: snapOf() };
  let release = null;
  const gate = new Promise((r) => { release = r; });
  const base = handler(state);
  const ctx = makePanel({
    fetchHandler: (url, opts) => {
      const res = base(url, opts);
      if (url === `/api/ask/threads/${TID}/messages`) {
        state.sendBody = { scope: { pinned: true, projectKey: 'demo-00000001', label: 'Demo' } };
        return { ...res, json: async () => { await gate; return { userMessageId: 'askm_u0000001', assistantMessageId: 'askm_00000001', ...state.sendBody }; } };
      }
      return res;
    },
    storage: storeWith(TID),
  });
  ctx.panel.open();
  await ticks(ctx, 4);
  const btn = ctx.doc.querySelector('[data-ask-scope-btn]');
  await send(ctx, 'fix https://github.com/Acme/Demo/issues/3');
  assert.equal(state.bodies.length, 1, 'the message was posted; its body is held');
  ctx.doc.querySelector('[data-ask-new-btn]').click();   // the user opens a new chat while the 202 body is read
  await ticks(ctx);
  assert.equal(label(btn), 'No project');
  release();
  await ticks(ctx, 5);
  assert.equal(label(btn), 'No project', 'the switch belongs to the chat the user left');
  assert.equal(btn.classList.contains('is-pinned'), false);
  assert.deepEqual(state.patches, []);
  ctx.panel.destroy();
});

test('P4 panel.setScope: a pin or No project, PATCHed on an existing chat, no focus move; a pin without its key is refused', async () => {
  const state = { patches: [], bodies: [], snap: snapOf() };
  const ctx = makePanel({ fetchHandler: handler(state), storage: storeWith(TID) });
  ctx.panel.open();
  await ticks(ctx, 4);
  const btn = ctx.doc.querySelector('[data-ask-scope-btn]');
  btn.focus();
  assert.equal(ctx.panel.setScope({ pinned: true, workspaceId: 'wks-team-0000abcd', label: 'Team' }), true);
  await ctx.tick();
  assert.equal(label(btn), 'Team');
  assert.deepEqual(state.patches, [{ scope: { pinned: true, workspaceId: 'wks-team-0000abcd' } }]);
  assert.equal(ctx.doc.activeElement, btn, 'the API never steals the focus');
  for (const bad of [{ pinned: true }, { pinned: 'yes', projectKey: 'demo-00000001' }, null, 'demo']) assert.equal(ctx.panel.setScope(bad), false, JSON.stringify(bad));
  await ctx.tick();
  assert.equal(state.patches.length, 1);
  assert.equal(ctx.panel.setScope({ pinned: false }), true);
  await ctx.tick();
  assert.equal(label(btn), 'No project');
  assert.deepEqual(state.patches.at(-1), { scope: { pinned: false } });
  ctx.panel.destroy();
  assert.equal(ctx.panel.setScope({ pinned: false }), false, 'a destroyed panel');
});

test('P4 card ctx: a registered card can set the scope and give the composer the focus back', async () => {
  let seen = null;
  registerChatCard('p4-probe', (block, c) => { seen = c; return { el: c.doc.createElement('div') }; });
  try {
    const card = { kind: 'card', id: 'card_0000000a', state: 'proposed', card: { type: 'p4-probe' } };
    const state = { patches: [], bodies: [], snap: snapOf({ messages: [{ id: 'askm_00000002', threadId: TID, seq: 1, role: 'assistant', text: '', status: 'done', blocks: [card], createdAt: 't' }] }) };
    const ctx = makePanel({ fetchHandler: handler(state), storage: storeWith(TID) });
    ctx.panel.open();
    await ticks(ctx, 4);
    assert.ok(seen, 'the probe card was built');
    assert.equal(seen.setScope({ pinned: true, projectKey: 'demo-00000001', label: 'Demo' }), true);
    assert.equal(label(ctx.doc.querySelector('[data-ask-scope-btn]')), 'Demo');
    ctx.doc.body.focus();
    seen.focusComposer();
    assert.equal(ctx.doc.activeElement, ctx.doc.querySelector('textarea.ask-input'));
    ctx.panel.destroy();
  } finally { _resetChatExtensions(); }
});

test('P4 (SEAMS S39): a scope PATCH refused mid-reply (409 TURN_IN_FLIGHT) keeps the pick — a resync does not undo it, the next send carries it', async () => {
  const state = { patches: [], bodies: [], snap: snapOf(), patchBusy: true };
  const ctx = makePanel({ fetchHandler: handler(state), storage: storeWith(TID) });
  ctx.panel.open();
  await ticks(ctx, 4);
  const btn = ctx.doc.querySelector('[data-ask-scope-btn]');
  btn.click(); await ticks(ctx);
  rowNamed(ctx.doc, 'Demo').click();
  await ticks(ctx);
  assert.equal(state.patches.length, 1, 'the PATCH was sent (and refused)');
  assert.equal(label(btn), 'Demo');
  ctx.panel.onHello([]);
  await ticks(ctx, 4);
  assert.equal(label(btn), 'Demo', 'the resync keeps the held pick (the stored row still says No project)');
  await send(ctx, 'next');
  assert.deepEqual([state.bodies.at(-1).context.pinned, state.bodies.at(-1).context.projectKey], [true, 'demo-00000001']);
  ctx.panel.onHello([]);
  await ticks(ctx, 4);
  assert.equal(label(btn), 'No project', 'once a send carried it the hold ends: the stored row speaks again (this fake row never changes)');
  ctx.panel.destroy();
});

test('P4 panel.optionsChanged: the cached lists go, so the next scope menu refetches /api/projects', async () => {
  const ctx = makePanel({ fetchHandler: handler({ patches: [], bodies: [], snap: null }) });
  ctx.panel.open();
  const btn = ctx.doc.querySelector('[data-ask-scope-btn]');
  const fetched = () => ctx.fetchCalls.filter((c) => c.url === '/api/projects').length;
  btn.click(); await ticks(ctx); btn.click();
  const once = fetched();
  btn.click(); await ticks(ctx); btn.click();
  assert.equal(fetched(), once, 'a reopen reads the cache');
  ctx.panel.optionsChanged();
  btn.click(); await ticks(ctx);
  assert.equal(fetched(), once + 1);
  ctx.panel.destroy();
});

test('P4 (SEAMS S41): a stored context without `pinned` restores the scope its key names, as the server reads it; the next send keeps it', async () => {
  const state = { patches: [], bodies: [], snap: snapOf({ context: { projectKey: 'demo-00000001', view: 'new' } }) };
  const ctx = makePanel({ fetchHandler: handler(state), storage: storeWith(TID) });
  ctx.panel.open();
  await ticks(ctx, 4);
  const btn = ctx.doc.querySelector('[data-ask-scope-btn]');
  assert.equal(label(btn), 'Demo', 'a row stored before P4 names its project (P4a chatScopeOf)');
  assert.ok(btn.classList.contains('is-pinned'));
  await send(ctx, 'go on');
  assert.deepEqual([state.bodies.at(-1).context.pinned, state.bodies.at(-1).context.projectKey], [true, 'demo-00000001'], 'the next send does not drop the chat to No project');
  ctx.panel.destroy();
});

test('P4 (SEAMS S39): a hold ends with an accepted PATCH, a server switch or leaving the chat — a later resync shows the stored scope again', async () => {
  const TID2 = 'ask_00000002';
  const held = async (extra = () => null) => {
    const state = { patches: [], bodies: [], snap: snapOf(), patchBusy: true };
    const base = handler(state);
    const ctx = makePanel({ fetchHandler: (url, opts) => extra(url, opts) || base(url, opts), storage: storeWith(TID) });
    ctx.panel.open();
    await ticks(ctx, 4);
    const btn = ctx.doc.querySelector('[data-ask-scope-btn]');
    btn.click(); await ticks(ctx);
    rowNamed(ctx.doc, 'Demo').click(); await ticks(ctx);
    assert.equal(label(btn), 'Demo', 'held (409)');
    return { state, ctx, btn };
  };
  const resync = async ({ state, ctx, btn }) => {
    state.snap = snapOf({ context: { pinned: true, workspaceId: 'wks-team-0000abcd' } });   // switched elsewhere, its frame missed
    ctx.panel.onHello([]);
    await ticks(ctx, 4);
    const got = label(btn);
    ctx.panel.destroy();
    return got;
  };
  const a = await held();
  a.state.patchBusy = false;
  a.btn.click(); await ticks(a.ctx);
  rowNamed(a.ctx.doc, 'Notes').click(); await ticks(a.ctx);
  assert.equal(await resync(a), 'Team', 'an accepted PATCH ends the hold');
  const b = await held();
  b.ctx.panel.pushServerFrame({ type: 'ask-scope', threadId: TID, scope: { pinned: true, projectKey: 'notes-00000003' }, label: 'Notes' });
  await ticks(b.ctx);
  assert.equal(await resync(b), 'Team', 'a server switch (ask-scope) ends the hold');
  const c = await held((url) => (url === `/api/ask/threads/${TID2}` ? { ok: true, status: 200, json: async () => ({ ...snapOf(), thread: { ...snapOf().thread, id: TID2 } }) } : null));
  c.ctx.panel.open({ threadId: TID2 }); await ticks(c.ctx, 4);
  c.ctx.panel.open({ threadId: TID }); await ticks(c.ctx, 4);
  assert.equal(await resync(c), 'Team', 'leaving the chat ends the hold');
});

test('P4 divider (canvas Switched): a system divider block is a centered rule with the scope icon and kind chip; blocks keep their order', async () => {
  const sys = (id, seq, blocks) => ({ id, threadId: TID, seq, role: 'system', text: blocks[0].text, status: null, blocks, createdAt: 't' });
  const state = { patches: [], bodies: [], snap: snapOf({ context: { pinned: true, workspaceId: 'wks-team-0000abcd' }, messages: [
    { id: 'askm_00000002', threadId: TID, seq: 1, role: 'user', text: 'make the photo bigger', status: null, blocks: null, createdAt: 't' },
    sys('askm_00000003', 2, [{ kind: 'divider', text: 'Switched to Notes', scope: { pinned: true, projectKey: 'notes-00000003' } }]),
    sys('askm_00000004', 3, [{ kind: 'divider', text: 'Switched to Team', scope: { pinned: true, workspaceId: 'wks-team-0000abcd' } }, { kind: 'notice', text: 'Context restored from history' }]),
    { id: 'askm_00000005', threadId: TID, seq: 4, role: 'user', text: '[worca event] scope switched', status: null, blocks: [{ kind: 'notice', synthetic: true, quiet: true, text: 'Switched to Team' }], createdAt: 't' },
    { id: 'askm_00000006', threadId: TID, seq: 5, role: 'user', text: '[worca event] workflow saved', status: null, blocks: [{ kind: 'notice', synthetic: true, text: 'Workflow "X" saved' }], createdAt: 't' },
  ] }) };
  const ctx = makePanel({ fetchHandler: handler(state), storage: storeWith(TID) });
  ctx.panel.open();
  await ticks(ctx, 6);
  const divs = [...ctx.doc.querySelectorAll('.ask-msg-system .ask-divider')];
  assert.deepEqual(divs.map((d) => [d.getAttribute('role'), d.getAttribute('aria-label'), d.querySelector('.ask-divider-t').textContent]), [
    ['separator', 'Switched to Notes', 'Switched to Notes'], ['separator', 'Switched to Team', 'Switched to Team']]);
  assert.deepEqual(divs.map((d) => d.querySelector('.kind-chip')?.className ?? null), ['kind-chip kind-folder', 'kind-chip kind-ws'], 'Folder from /api/projects vcs:none; Workspace');
  assert.ok(divs[0].querySelector('.ask-divider-in > svg path[d^="M22 19a2"]'));
  assert.equal(divs[1].querySelectorAll('.ask-divider-in > svg rect').length, 3);
  assert.deepEqual([...divs[1].parentElement.children].map((c) => c.className), ['ask-divider', 'ask-notice'], 'the divider, then the notice: block order');
  assert.equal(ctx.doc.querySelectorAll('.ask-msg-system .ask-notice').length, 1, 'a divider is never also a notice line');
  const quiet = [...ctx.doc.querySelectorAll('.ask-msg-user[hidden]')];
  assert.deepEqual(quiet.map((r) => r.children.length), [0], 'S39: the quiet event row renders nothing');
  assert.deepEqual([...ctx.doc.querySelectorAll('.ask-msg-user:not([hidden])')].map((r) => r.textContent), ['make the photo bigger', 'Workflow "X" saved'], 'a loud synthetic notice still shows');
  ctx.panel.destroy();
});

test('run 1: a scope label that would be cut under 56px hides; the icon stays and the tooltip names the scope', async () => {
  const ctx = makePanel({ fetchHandler: handler({ patches: [], bodies: [], snap: null }), resizeObserver: true });
  ctx.panel.open();
  const btn = ctx.doc.querySelector('[data-ask-scope-btn]');
  const label = btn.querySelector('.ask-scope-label');
  assert.equal(btn.dataset.tip, 'Chat scope: No project');
  const ro = ctx.resizeObservers.find((o) => o.targets.includes(btn.closest('.ask-composer-row')));
  assert.ok(ro, 'the composer row is observed');
  Object.defineProperty(label, 'scrollWidth', { configurable: true, get: () => 70 });
  Object.defineProperty(label, 'clientWidth', { configurable: true, get: () => 22 });
  ro.cb([]);
  assert.ok(btn.classList.contains('is-compact'), 'a 22px slice of a 70px label: icon only');
  Object.defineProperty(label, 'clientWidth', { configurable: true, get: () => 70 });
  ro.cb([]);
  assert.ok(!btn.classList.contains('is-compact'), 'the whole label fits again');
  ctx.panel.destroy();
  assert.equal(ro.disconnected, true, 'destroy() disconnects it');
});

// ── The workflow pill: an optional workflow pinned on the chat ────────────────
const WORKFLOWS = [
  { id: 'wf_default', name: 'Default', pinnable: true },
  { id: 'wf_lean_build', name: 'Lean', pinnable: true },
  { id: 'wf_memory_defrag', name: 'Memory defragment', pinnable: false },
  { id: 'wf_shape', name: 'Shaper', pinnable: false },
  { id: 'wf_mine', name: 'Mine', pinnable: true },
];
const wfState = (over = {}) => ({ patches: [], bodies: [], creates: [], snap: null, workflows: WORKFLOWS, ...over });
const wfBtn = (ctx) => ctx.doc.querySelector('[data-ask-wf-btn]');
const wfItems = (ctx) => [...ctx.doc.querySelectorAll('.ask-pop-wf .ask-wf-item')];
const wfRow = (ctx, text) => wfItems(ctx).find((i) => i.querySelector('.ask-model-name').textContent === text);
const openWf = async (ctx) => { wfBtn(ctx).click(); await ticks(ctx, 5); };
const pinnedSnap = (workflow, over = {}) => { const snap = snapOf(over); return { ...snap, thread: { ...snap.thread, workflowPin: workflow ? workflow.id : null, workflow }, ...(over.inFlight ? { inFlight: over.inFlight } : {}) }; };
const wfReply = (workflow) => () => ({ ok: true, status: 200, json: async () => ({ thread: { id: TID, workflowPin: workflow ? workflow.id : null, workflow } }) });

test('workflow pill lists pinnable workflows and Any workflow; picking a workflow shows its name; Any workflow clears the pin', async () => {
  const state = wfState({ snap: pinnedSnap(null) });
  const ctx = makePanel({ fetchHandler: handler(state), storage: storeWith(TID) });
  ctx.panel.open();
  await ticks(ctx, 4);
  const btn = wfBtn(ctx);
  assert.deepEqual([label(btn), btn.classList.contains('is-bare'), btn.classList.contains('is-pinned'), btn.getAttribute('aria-expanded')], ['Any workflow', true, false, 'false']);
  assert.equal(btn.previousElementSibling, ctx.doc.querySelector('[data-ask-scope-btn]').nextElementSibling, 'scope pill, Requirements, then the workflow pill');
  await openWf(ctx);
  const pop = ctx.doc.querySelector('.ask-pop-wf');
  assert.equal(btn.getAttribute('aria-expanded'), 'true');
  assert.equal(pop.querySelector('.ask-pop-caption').textContent, 'Workflow for this chat');
  assert.deepEqual(wfItems(ctx).map((i) => [i.querySelector('.ask-model-name').textContent, i.getAttribute('role'), i.getAttribute('aria-checked')]), [
    ['Any workflow', 'menuitemradio', 'true'],
    ['Auto: picks the workflow when the run starts', 'menuitemradio', 'false'],
    ['Default', 'menuitemradio', 'false'],
    ['Lean', 'menuitemradio', 'false'],
    ['Mine', 'menuitemradio', 'false'],
  ], 'no Memory defragment, no Shaper');
  assert.equal(wfItems(ctx)[0].querySelectorAll('.ask-model-check').length, 1, 'the check mark sits on the checked row');
  // picking a workflow shows its name
  state.patchReply = wfReply({ id: 'wf_mine', name: 'Mine', missing: false });
  wfRow(ctx, 'Mine').click();
  assert.equal(label(btn), 'Mine', 'painted at once');
  await ticks(ctx);
  assert.equal(ctx.doc.querySelector('.ask-pop-wf'), null, 'the menu closed');
  assert.deepEqual(state.patches, [{ workflowPin: 'wf_mine' }]);
  assert.deepEqual([label(btn), btn.classList.contains('is-pinned'), btn.classList.contains('is-bare'), btn.dataset.tip, btn.getAttribute('aria-label'), btn.hasAttribute('title')],
    ['Mine', true, false, 'Chat workflow: Mine', 'Chat workflow: Mine', false]);
  await openWf(ctx);
  assert.deepEqual(wfItems(ctx).filter((i) => i.getAttribute('aria-checked') === 'true').map((i) => i.querySelector('.ask-model-name').textContent), ['Mine']);
  // Any workflow clears the pin
  state.patchReply = wfReply(null);
  wfRow(ctx, 'Any workflow').click();
  await ticks(ctx);
  assert.deepEqual(state.patches[1], { workflowPin: null });
  assert.deepEqual([label(btn), btn.classList.contains('is-bare'), btn.classList.contains('is-pinned')], ['Any workflow', true, false]);
  ctx.panel.destroy();
});

test('workflow pill: a thread switch restores it; a resync of the same thread keeps the picked workflow; newThread() resets the pill to Any workflow and stores nothing in the browser', async () => {
  const state = wfState({ snap: pinnedSnap({ id: 'wf_lean_build', name: 'Lean', missing: false }) });
  const storage = storeWith(TID);
  const writes = [];
  const setItem = storage.setItem;
  storage.setItem = (k, v) => { writes.push([k, String(v)]); return setItem(k, v); };
  const ctx = makePanel({ fetchHandler: handler(state), storage });
  ctx.panel.open();
  await ticks(ctx, 4);
  const btn = wfBtn(ctx);
  assert.deepEqual([label(btn), btn.classList.contains('is-pinned')], ['Lean', true], 'a thread switch restores the workflow pill');
  // a resync of the same thread keeps the picked workflow (the server still answers the old pin)
  let release = null;
  state.patchReply = () => new Promise((r) => { release = () => r({ ok: true, status: 200, json: async () => ({ thread: { id: TID, workflowPin: 'wf_mine', workflow: { id: 'wf_mine', name: 'Mine', missing: false } } }) }); });
  await openWf(ctx);
  wfRow(ctx, 'Mine').click();
  await ctx.tick();
  await ctx.panel.open({ threadId: TID });
  await ticks(ctx, 4);
  assert.equal(label(btn), 'Mine', 'the resync did not undo the pick');
  release();
  await ticks(ctx);
  assert.equal(label(btn), 'Mine');
  // newThread() resets the pill
  ctx.doc.querySelector('.chat-head [data-ask-new-btn]').click();
  await ticks(ctx);
  assert.deepEqual([label(btn), btn.classList.contains('is-bare')], ['Any workflow', true]);
  assert.ok(!writes.some(([k, v]) => /workflow|wf_/i.test(k) || /wf_(mine|lean_build)/.test(v)), `the pin is never written to the browser: ${JSON.stringify(writes)}`);
  ctx.panel.destroy();
});

test('workflow pill: a new chat sends its pick with the thread creation; an unpinned new chat creates its thread with {}', async () => {
  const state = wfState({ created: { workflowPin: 'wf_mine', workflow: { id: 'wf_mine', name: 'Mine', missing: false } } });
  const ctx = makePanel({ fetchHandler: handler(state) });
  ctx.panel.open();
  await openWf(ctx);
  wfRow(ctx, 'Mine').click();
  await ticks(ctx);
  assert.deepEqual(state.patches, [], 'no thread yet: no request');
  assert.equal(label(wfBtn(ctx)), 'Mine');
  await send(ctx, 'hello');
  assert.deepEqual(state.creates, [{ workflowPin: 'wf_mine' }]);
  assert.equal(label(wfBtn(ctx)), 'Mine');
  ctx.panel.destroy();

  // a pin the server dropped (the workflow vanished) shows as unpinned
  const dropped = wfState({ created: { workflowPin: null, workflow: null } });
  const ctx2 = makePanel({ fetchHandler: handler(dropped) });
  ctx2.panel.open();
  await openWf(ctx2);
  wfRow(ctx2, 'Mine').click();
  await send(ctx2, 'hello');
  assert.deepEqual(dropped.creates, [{ workflowPin: 'wf_mine' }]);
  assert.equal(label(wfBtn(ctx2)), 'Any workflow');
  ctx2.panel.destroy();

  // an unpinned new chat creates its thread with {}
  const plain = wfState();
  const ctx3 = makePanel({ fetchHandler: handler(plain) });
  ctx3.panel.open();
  await send(ctx3, 'hello');
  assert.deepEqual(plain.creates, [{}]);
  assert.equal(label(wfBtn(ctx3)), 'Any workflow');
  ctx3.panel.destroy();
});

// A reply the test lets go later: `hold.reply` is the handler, `hold.release(answer)` answers the oldest held request.
const held = () => { const waiting = []; return { reply: () => new Promise((r) => waiting.push(r)), release: (answer) => waiting.shift()(answer), count: () => waiting.length }; };
const LEAN = { id: 'wf_lean_build', name: 'Lean', missing: false };
const createdWith = (workflow) => ({ ok: true, status: 201, json: async () => ({ thread: { id: TID, title: null, createdAt: 't', updatedAt: 't', model: null, effort: null, sessionId: null, context: null, totals: {}, workflowPin: workflow ? workflow.id : null, workflow } }) });
const threadCalls = (ctx) => ctx.fetchCalls.filter((c) => c.url.startsWith('/api/ask/threads') && ((c.opts || {}).method || 'GET') !== 'GET').map((c) => `${c.opts.method} ${c.url.replace('/api/ask/threads', '') || '/'}`);

test('workflow pill: a pick made while the chat is being created reaches the server before the first message', async () => {
  for (const [name, pickAgain, want] of [['cleared', 'Any workflow', null], ['picked again', 'Default', 'wf_default']]) {
    const create = held();
    const state = wfState({ createReply: create.reply });
    state.patchReply = (body) => wfReply(body.workflowPin ? { id: body.workflowPin, name: 'Default', missing: false } : null)();
    const ctx = makePanel({ fetchHandler: handler(state) });
    ctx.panel.open();
    await openWf(ctx);
    wfRow(ctx, 'Lean').click();
    await send(ctx, 'hello');
    assert.deepEqual([state.creates, create.count()], [[{ workflowPin: 'wf_lean_build' }], 1], name);
    await openWf(ctx);
    wfRow(ctx, pickAgain).click();
    await ticks(ctx);
    assert.deepEqual(state.patches, [], `${name}: no thread yet, no request`);
    create.release(createdWith(LEAN));
    await ticks(ctx, 8);
    assert.deepEqual(state.patches, [{ workflowPin: want }], `${name}: the pick the creation did not carry is sent`);
    assert.deepEqual(threadCalls(ctx), ['POST /', `PATCH /${TID}`, `POST /${TID}/messages`], `${name}: before the message, so the first reply runs on what the pill shows`);
    assert.equal(label(wfBtn(ctx)), pickAgain, name);
    ctx.panel.destroy();
  }
});

test('workflow pill: New chat while the chat is being created never leaves a pin the pill does not show', async () => {
  const create = held();
  const state = wfState({ createReply: create.reply, patchReply: wfReply(null) });
  const ctx = makePanel({ fetchHandler: handler(state) });
  ctx.panel.open();
  await openWf(ctx);
  wfRow(ctx, 'Lean').click();
  await send(ctx, 'hello');
  ctx.doc.querySelector('.chat-head [data-ask-new-btn]').click();
  await ticks(ctx);
  assert.equal(label(wfBtn(ctx)), 'Any workflow');
  create.release(createdWith(LEAN));
  await ticks(ctx, 8);
  assert.deepEqual(state.patches, [{ workflowPin: null }], 'the adopted chat was created pinned: the pin is cleared');
  assert.deepEqual([label(wfBtn(ctx)), wfBtn(ctx).classList.contains('is-bare')], ['Any workflow', true]);
  ctx.panel.destroy();
});

test('workflow pill: quick picks are sent one after another; a refused pick falls back to what the server holds', async () => {
  // two quick picks: the second request waits for the first one's answer, so the server ends on the last pick
  const hold = held();
  const state = wfState({ snap: pinnedSnap(null), patchReply: hold.reply });
  const ctx = makePanel({ fetchHandler: handler(state), storage: storeWith(TID) });
  ctx.panel.open();
  await ticks(ctx, 4);
  const btn = wfBtn(ctx);
  await openWf(ctx);
  wfRow(ctx, 'Mine').click();
  await ticks(ctx);
  await openWf(ctx);
  wfRow(ctx, 'Any workflow').click();
  await ticks(ctx);
  assert.deepEqual([state.patches, label(btn)], [[{ workflowPin: 'wf_mine' }], 'Any workflow'], 'one request at a time');
  hold.release(wfReply({ id: 'wf_mine', name: 'Mine', missing: false })());
  await ticks(ctx);
  assert.deepEqual([state.patches, label(btn)], [[{ workflowPin: 'wf_mine' }, { workflowPin: null }], 'Any workflow'], 'the older answer does not repaint the pill');
  hold.release(wfReply(null)());
  await ticks(ctx);
  assert.deepEqual([label(btn), btn.classList.contains('is-bare')], ['Any workflow', true]);
  ctx.panel.destroy();

  // two refused picks: the pill returns to the stored pin, never to the first refused pick
  const hold2 = held();
  const state2 = wfState({ snap: pinnedSnap(LEAN), patchReply: hold2.reply });
  const ctx2 = makePanel({ fetchHandler: handler(state2), storage: storeWith(TID) });
  ctx2.panel.open();
  await ticks(ctx2, 4);
  const refused = { ok: false, status: 400, json: async () => ({ error: 'that workflow no longer exists; pick another one', code: 'WORKFLOW_NOT_FOUND' }) };
  await openWf(ctx2);
  wfRow(ctx2, 'Mine').click();
  await ticks(ctx2);
  await openWf(ctx2);
  wfRow(ctx2, 'Default').click();
  await ticks(ctx2);
  hold2.release(refused);
  await ticks(ctx2);
  assert.equal(label(wfBtn(ctx2)), 'Default', 'the later pick is still on its way');
  hold2.release(refused);
  await ticks(ctx2);
  assert.deepEqual(state2.patches, [{ workflowPin: 'wf_mine' }, { workflowPin: 'wf_default' }]);
  assert.equal(label(wfBtn(ctx2)), 'Lean');
  ctx2.panel.destroy();

  // a lost answer: the server may have stored the pick, so the pill takes what the chat's row says
  const state3 = wfState({ snap: pinnedSnap(null) });
  const ctx3 = makePanel({ fetchHandler: handler(state3), storage: storeWith(TID) });
  ctx3.panel.open();
  await ticks(ctx3, 4);
  state3.patchReply = () => { state3.snap = pinnedSnap({ id: 'wf_mine', name: 'Mine', missing: false }); return Promise.reject(new Error('network')); };
  await openWf(ctx3);
  wfRow(ctx3, 'Mine').click();
  await ticks(ctx3, 6);
  assert.deepEqual([label(wfBtn(ctx3)), wfBtn(ctx3).classList.contains('is-pinned')], ['Mine', true]);
  ctx3.panel.destroy();
});

test('workflow pill: a missing pin shows Missing workflow and a disabled row; a refused PATCH restores the previous label', async () => {
  const state = wfState({ snap: pinnedSnap({ id: 'wf_gone', name: null, missing: true }) });
  const ctx = makePanel({ fetchHandler: handler(state), storage: storeWith(TID) });
  ctx.panel.open();
  await ticks(ctx, 4);
  const btn = wfBtn(ctx);
  assert.deepEqual([label(btn), btn.classList.contains('is-missing'), btn.classList.contains('is-pinned'), btn.classList.contains('is-bare'), btn.dataset.tip],
    ['Missing workflow', true, false, false, 'Chat workflow: Missing workflow']);
  await openWf(ctx);
  const last = wfItems(ctx).at(-1);
  assert.deepEqual([last.querySelector('.ask-model-name').textContent, last.disabled, last.getAttribute('aria-checked')], ['wf_gone (missing)', true, 'true']);
  assert.equal(wfRow(ctx, 'Any workflow').disabled, false, 'a missing pin can be cleared');
  // a refused PATCH restores the previous label and shows the server's words
  state.patchReply = () => ({ ok: false, status: 400, json: async () => ({ error: 'that workflow no longer exists; pick another one', code: 'WORKFLOW_NOT_FOUND' }) });
  wfRow(ctx, 'Mine').click();
  assert.equal(label(btn), 'Mine');
  await ticks(ctx);
  assert.deepEqual([label(btn), btn.classList.contains('is-missing')], ['Missing workflow', true]);
  assert.equal(ctx.doc.querySelector('.ask-composer-msg').textContent, 'that workflow no longer exists; pick another one');
  ctx.panel.destroy();
});

test('workflow pill: rows are disabled while a reply runs; an empty workflow list shows the retry row; the pill is hidden under a composer ext', async () => {
  // rows disabled while a reply runs
  const busy = wfState({ snap: pinnedSnap({ id: 'wf_mine', name: 'Mine', missing: false }, { inFlight: { messageId: 'askm_00000001' } }) });
  const ctx = makePanel({ fetchHandler: handler(busy), storage: storeWith(TID) });
  ctx.panel.open();
  await ticks(ctx, 4);
  await openWf(ctx);
  assert.equal(ctx.doc.querySelector('.ask-pop-wf .ask-pop-caption').textContent, 'Wait for this reply to finish to change the workflow');
  assert.ok(wfItems(ctx).length >= 5 && wfItems(ctx).every((i) => i.disabled), 'every row is disabled');
  ctx.panel.destroy();

  // an empty list (a failed fetch) shows the retry row plus Any workflow, and leaves the pin alone
  const empty = wfState({ workflows: [], snap: pinnedSnap({ id: 'wf_mine', name: 'Mine', missing: false }) });
  const ctx2 = makePanel({ fetchHandler: handler(empty), storage: storeWith(TID) });
  ctx2.panel.open();
  await ticks(ctx2, 4);
  await openWf(ctx2);
  assert.equal(ctx2.doc.querySelector('.ask-pop-wf .ask-pop-empty').textContent, 'Could not load the workflows. Reopen to retry.');
  assert.deepEqual(wfItems(ctx2).map((i) => i.querySelector('.ask-model-name').textContent), ['Any workflow']);
  assert.equal(label(wfBtn(ctx2)), 'Mine');
  ctx2.panel.destroy();

  // hidden while a composer ext is mounted (a Design chat sends through its own composer)
  let setComposer = null;
  const designChat = { enabled: () => true, mountStart(slot, api) { setComposer = api.setComposer; }, mount() {}, unmount() {} };
  const ctx3 = makePanel({ fetchHandler: handler(wfState()), deps: { designChat } });
  ctx3.panel.open();
  assert.equal(wfBtn(ctx3).hidden, false);
  assert.equal(ctx3.panel.startDesign(), true);
  setComposer({ payload: () => ({}) });
  assert.equal(wfBtn(ctx3).hidden, true);
  setComposer(null);
  assert.equal(wfBtn(ctx3).hidden, false);
  ctx3.panel.destroy();

  // …and on a composer (Workflows view) thread
  const surf = pinnedSnap(null);
  surf.thread.mode = 'composer';
  const ctx4 = makePanel({ fetchHandler: handler(wfState({ snap: surf })), storage: storeWith(TID) });
  ctx4.panel.open();
  await ticks(ctx4, 4);
  assert.equal(wfBtn(ctx4).hidden, true);
  ctx4.panel.destroy();
});
