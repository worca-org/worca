// test/chat-scope-menu.test.mjs — what a chat is about, on a ctx of its own: how a pick is shown and saved, which late answers are
// dropped, and what the menu lists. The panel's side of it (sends, frames, attached features) is pinned by ask-panel-scope.
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { usePage } from './helpers/fake-host.mjs';
import { createScopeMenu } from '../ui/public/chat/scope-menu.mjs';

const page = usePage({ beforeEach, afterEach });
const OPTIONS = {
  projects: [{ key: 'shop-1', name: 'shop', path: '/w/shop' }, { key: 'gone-2', name: 'gone', path: '/w/gone', exists: false }],
  workspaces: [{ id: 'ws_1', name: 'Platform' }],
};
const NONE = { pinned: false, projectKey: null, workspaceId: null, label: null };
const SHOP = { pinned: true, projectKey: 'shop-1', label: 'shop' };

/** The panel as the menu sees it: the pill, a menu that opens and closes, and the state it shares. */
function rig({ options = async () => OPTIONS, st: over = {}, ctx = {} } = {}) {
  page.body('<div id="c"><button id="pill"><i id="ico"></i><span id="label"></span></button></div>');
  const make = (tag, cls, text) => { const n = page.document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; };
  const st = { destroyed: false, threadId: 'ask_1', scope: { ...NONE }, scopeHeld: null, scopeFollowsPage: true, popover: null, ...over };
  const closePopover = () => { const p = st.popover; st.popover = null; p?.panel.remove(); p?.onClose?.(); };
  const { deps, asked, names } = page.deps({
    doc: page.document, fetch: globalThis.fetch, st, el: { scopeBtn: page.$('#pill'), scopeLabel: page.$('#label'), scopeIco: page.$('#ico') }, make, closePopover,
    chatDeps: null, menuItems: (p) => [...p.querySelectorAll('button:not([disabled])')], guardedScope: async (apply) => { asked.push(['guardedScope']); apply(); },
    menuItem: (cls, onPick) => { const b = make('button', cls); if (onPick) b.addEventListener('click', onPick); return b; },
    openPopover: ({ panelClass, trigger, build, onClose }) => { closePopover(); const panel = make('div', panelClass); build(panel); page.$('#c').append(panel); st.popover = { panel, trigger, onClose }; return panel; },
    loadCardOptions: options, ...ctx,
  });
  return { menu: createScopeMenu(deps), st, asked, names, pill: () => page.$('#label').textContent };
}
const patches = () => page.sent('PATCH');
const rows = () => [...page.$('.ask-pop-scope').querySelectorAll('button')];

test('a pick shows at once, reads the sets and the features again and is saved to the chat; a new chat has nowhere to save it', async () => {
  page.answers['PATCH /api/ask/threads/ask_1'] = { thread: {} };
  const r = rig();
  r.menu.applyPickedScope(SHOP);
  await page.settle();
  assert.deepEqual([r.pill(), page.$('#pill').getAttribute('aria-label'), page.$('#pill').className], ['shop', 'Chat scope: shop', 'is-pinned']);
  assert.deepEqual([patches(), r.st.scopeFollowsPage], [[['/api/ask/threads/ask_1', { scope: { pinned: true, projectKey: 'shop-1' } }]], false]);
  for (const n of ['scheduleMcpRefresh', 'recheckAttached', 'onToolScope', 'focusComposer']) assert.ok(r.names().includes(n), n);
  r.menu.setScope({ pinned: true, workspaceId: 'ws_1' }); r.menu.setScope({ pinned: false });
  await page.settle();
  assert.deepEqual(patches().slice(1).map((p) => p[1].scope), [{ pinned: true, workspaceId: 'ws_1' }, { pinned: false }]);
  assert.deepEqual([r.pill(), page.$('#pill').className], ['No project', 'is-bare']);
  r.st.threadId = null;
  r.menu.setScope(SHOP);
  await page.settle();
  assert.equal(patches().length, 3);
});

test('a pick refused because a reply runs is held for the next send, in the chat it was made in only; a saved one ends the hold', async () => {
  page.answers['PATCH /api/ask/threads/ask_1'] = { status: 409, body: { code: 'TURN_IN_FLIGHT' } };
  const r = rig();
  r.menu.setScope(SHOP);
  await page.settle();
  assert.equal(r.st.scopeHeld, 'ask_1');
  page.answers['PATCH /api/ask/threads/ask_1'] = { thread: {} };
  r.menu.setScope({ pinned: false });
  await page.settle();
  assert.equal(r.st.scopeHeld, null);
  let answer; page.answers['PATCH /api/ask/threads/ask_1'] = () => new Promise((ok) => { answer = ok; });
  r.menu.setScope(SHOP);
  await page.settle();
  r.st.threadId = 'ask_2';
  answer({ status: 409, body: { code: 'TURN_IN_FLIGHT' } });
  await page.settle();
  assert.equal(r.st.scopeHeld, null, 'the refusal belongs to the chat that was left');
  page.answers['PATCH /api/ask/threads/ask_2'] = { status: 409, body: { code: 'OTHER' } };
  r.menu.setScope({ pinned: false });
  await page.settle();
  assert.equal(r.st.scopeHeld, null, 'only a running reply holds a pick');
  page.answers['PATCH /api/ask/threads/ask_2'] = () => new Promise((ok) => { answer = ok; });
  r.menu.setScope(SHOP); await page.settle();
  Object.assign(r.st, { threadId: 'ask_1', scopeHeld: 'ask_1' });
  answer({ thread: {} }); await page.settle();
  assert.equal(r.st.scopeHeld, 'ask_1', 'a pick saved late, in the chat that was left, ends no other chat’s hold');
});

test('a stored scope shows its key until its name is known; a name that comes too late for the scope shown is dropped', async () => {
  const waiting = [];
  const r = rig({ options: () => new Promise((ok) => { waiting.push(ok); }) });
  r.menu.applyThreadScope({ projectKey: 'shop-1' });
  assert.equal(r.pill(), 'shop-1');
  r.menu.applyThreadScope({ pinned: true, workspaceId: 'ws_1' });
  waiting[0](OPTIONS); await page.settle();
  assert.equal(r.pill(), 'ws_1', 'the project’s name belongs to the scope that was left');
  waiting[1](OPTIONS); await page.settle();
  assert.equal(r.pill(), 'Platform');
  r.menu.applyThreadScope({ projectKey: 'shop-1' });
  r.st.destroyed = true;
  waiting[2](OPTIONS); await page.settle();
  assert.equal(r.pill(), 'shop-1', 'the page is gone: nothing is painted');
});

test('a switch the server made ends a held pick and is not sent back; the panel API refuses a scope it cannot read', async () => {
  const r = rig({ st: { scopeHeld: 'ask_1' } });
  r.menu.applyServerScope({ pinned: true, projectKey: 'shop-1' }, 'shop');
  await page.settle();
  assert.deepEqual([r.pill(), r.st.scopeHeld, patches()], ['shop', null, []]);
  assert.equal(r.names().includes('focusComposer'), false, 'the focus stays where the person has it');
  for (const bad of [null, 'shop-1', {}, { pinned: true }, { projectKey: 'shop-1' }]) assert.equal(r.menu.setScopeFromApi(bad), false, JSON.stringify(bad));
  assert.deepEqual([r.pill(), r.st.scopeFollowsPage], ['shop', true]);
  page.answers['PATCH /api/ask/threads/ask_1'] = { thread: {} };
  assert.equal(r.menu.setScopeFromApi({ pinned: true, workspaceId: 'ws_1' }), true);
  await page.settle();
  assert.deepEqual([r.pill(), r.st.scopeFollowsPage, patches().length], ['Platform', false, 1]);
  r.st.destroyed = true;
  assert.equal(r.menu.setScopeFromApi({ pinned: false }), false);
});

test('a message about the page never names the page’s project by itself; a pinned scope adds its one key', () => {
  const r = rig(); const seen = { view: 'run', runId: 'r1', projectDir: '/w/x', projectKey: 'x', workspaceId: 'w', projectSource: 'fallback' };
  assert.deepEqual(r.menu.scopedContext(seen), { view: 'run', runId: 'r1', pinned: false });
  r.st.scope = SHOP;
  assert.deepEqual(r.menu.scopedContext(seen), { view: 'run', runId: 'r1', pinned: true, projectKey: 'shop-1' });
  r.st.scope = { pinned: true, workspaceId: 'ws_1' };
  assert.deepEqual(r.menu.scopedContext(seen), { view: 'run', runId: 'r1', pinned: true, workspaceId: 'ws_1' });
  assert.equal(seen.projectKey, 'x', 'the page’s own context is left alone');
});

test('the menu: one radio per project and workspace, the pick marked; another scope asks first, the same one does not', async () => {
  page.answers['PATCH /api/ask/threads/ask_1'] = { thread: {} };
  const r = rig({ st: { scope: { pinned: true, projectKey: 'shop-1', workspaceId: null, label: 'shop' } }, ctx: { chatDeps: { openAddProject: () => {} } } });
  const open = async () => { r.menu.openScopePopover(page.$('#pill')); await page.settle(); };
  await open();
  assert.deepEqual(rows().map((b) => b.querySelector('.ask-model-name').textContent), ['No project', 'shop', 'gone (missing)', 'Platform', 'Add project…']);
  assert.deepEqual(rows().slice(0, 4).map((b) => b.getAttribute('aria-checked')), ['false', 'true', 'false', 'false']);
  assert.deepEqual([page.$('#pill').getAttribute('aria-expanded'), page.document.activeElement], ['true', rows()[0]]);
  page.click(rows()[1]);
  assert.deepEqual([r.names().includes('guardedScope'), r.st.popover === null, page.$('#pill').getAttribute('aria-expanded')], [false, true, 'false']);
  await open();
  page.click(rows()[3]);
  assert.deepEqual([r.names().includes('guardedScope'), r.pill()], [true, 'Platform']);
  await open();
  page.click(rows()[4]);
  assert.deepEqual([r.asked.at(-1), r.st.popover], [['chatDep', 'openAddProject'], null]);
});

test('a list that lands after its menu closed paints nothing, not even into the next menu', async () => {
  const waiting = [];
  const r = rig({ options: () => new Promise((ok) => { waiting.push(ok); }) });
  r.menu.openScopePopover(page.$('#pill'));
  const first = r.st.popover.panel;
  r.menu.openScopePopover(page.$('#pill'));
  waiting[0](OPTIONS); await page.settle();
  assert.deepEqual([first.querySelectorAll('button').length, rows().length], [0, 0]);
  waiting[1](OPTIONS); await page.settle();
  assert.equal(rows().length, 4, 'no Add project… where the page has no such dialog');
});
