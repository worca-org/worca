import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { usePage, LOST } from './helpers/fake-host.mjs';
import { createMcpPicker } from '../ui/public/chat/mcp-picker.mjs';

const page = usePage({ beforeEach, afterEach });
const set = (id, name, over = {}) => ({ id, name, group: 'set', routes: [{ project: 'p1', route: 'pinned' }], members: 1, started: 1, ...over });
const PREVIEW = {
  sets: [set('general', 'General', { group: 'general', routes: [] }), set('billing', 'Billing', { members: 2, skills: 1, startedSkills: 1 })],
  copies: [{ setId: 'billing', name: 'pg_billing', serverId: 'manual:pg' }],
  skipped: [{ setId: 'billing', copy: 'jira_billing', serverId: 'jira', reason: 'missing:token', why: 'API token not set' }],
  skills: { started: 1, mounted: [{ setId: 'billing', id: 'tools/lint', qualifiedName: 'tools:lint' }], skipped: [], layer: { blocked: null } },
  started: 2,
};

function rig(over = {}) {
  page.body('<div id="c"><button id="chip" hidden><span id="n"></span></button></div>');
  const make = (tag, cls, text) => { const n = page.document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; };
  const st = { open: true, destroyed: false, threadId: null, picker: { model: 'm1' }, popover: null, ...over,
    mcp: { off: { sets: [], members: [] }, preview: null, failed: false, gen: 0, queued: false, render: null, saving: Promise.resolve() } };
  const closePopover = () => { const p = st.popover; st.popover = null; p?.panel.remove(); p?.onClose?.(); };
  const { deps, asked } = page.deps({
    doc: page.document, fetch: globalThis.fetch, st, el: { mcpBtn: page.$('#chip'), mcpBtnLabel: page.$('#n') }, make,
    setTip: (b, text) => { b.dataset.tip = text; }, closePopover,
    menuItems: (p) => [...p.querySelectorAll('button:not([disabled])')],
    menuItem: (cls, onPick) => { const b = make('button', cls); if (onPick) b.addEventListener('click', onPick); return b; },
    openPopover: ({ panelClass, trigger, onClose }) => { closePopover(); const panel = make('div', panelClass); page.$('#c').append(panel); st.popover = { panel, trigger, onClose }; return panel; },
    pageContext: () => ({ view: 'runs' }), scopedContext: (ctx) => ({ ...ctx, pinned: false }),
  });
  const picker = createMcpPicker(deps);
  const open = async () => { picker.openMcpPopover(page.$('#chip')); await page.settle(); return st.popover.panel; };
  return { picker, st, asked, open, press: (sel) => { const b = st.popover.panel.querySelector(sel); assert.ok(b, `no ${sel}`); b.focus(); page.click(b); } };
}
const previews = () => page.calls.filter((c) => c.url === '/api/ask/mcp-preview');
const rows = (panel) => [...panel.children].map((n) => n.textContent);

test('several reasons to look make one preview, of what the next message would say; a hidden or a gone page asks nothing', async () => {
  page.answers['POST /api/ask/mcp-preview'] = PREVIEW;
  const r = rig({ threadId: 'ask_1' });
  r.picker.scheduleMcpRefresh(); r.picker.scheduleMcpRefresh();
  await page.settle();
  assert.deepEqual(previews().map((c) => c.body), [{ context: { view: 'runs', pinned: false }, mcpOff: { sets: [], members: [] }, model: 'm1', threadId: 'ask_1' }]);
  assert.deepEqual([page.$('#n').textContent, page.$('#chip').hidden, page.$('#chip').getAttribute('aria-label')], ['3', false, 'Sets for this chat: 3 start next turn']);
  r.st.open = false; r.picker.scheduleMcpRefresh();
  r.st.open = true; r.st.destroyed = true; r.picker.scheduleMcpRefresh();
  await page.settle();
  assert.equal(previews().length, 1);
});

test('a late preview is dropped: an older one that lands after a newer, and any that lands after the page is gone', async () => {
  const waiting = [];
  page.answers['POST /api/ask/mcp-preview'] = () => new Promise((r) => { waiting.push(r); });
  const r = rig();
  r.picker.scheduleMcpRefresh(); await page.settle();
  r.picker.scheduleMcpRefresh(); await page.settle();
  waiting[1]({ ...PREVIEW, started: 8 }); await page.settle();
  waiting[0]({ ...PREVIEW, started: 1 }); await page.settle();
  assert.deepEqual([page.$('#n').textContent, r.st.mcp.preview.started], ['9', 8]);
  r.picker.scheduleMcpRefresh(); await page.settle();
  r.st.destroyed = true;
  waiting[2]({ ...PREVIEW, started: 0 }); await page.settle();
  assert.deepEqual([page.$('#n').textContent, r.st.mcp.preview.started], ['9', 8]);
});

test('a preview that fails says so in the open menu and leaves the chip up; opening it again asks again', async () => {
  page.answers['POST /api/ask/mcp-preview'] = PREVIEW;
  const r = rig();
  await r.open();
  for (const said of [LOST, { status: 500, body: {} }]) {
    page.answers['POST /api/ask/mcp-preview'] = said;
    r.picker.scheduleMcpRefresh(); await page.settle();
    assert.deepEqual([rows(r.st.popover.panel)[0], page.$('#n').textContent, page.$('#chip').hidden], ['Could not load the sets. Reopen to retry.', '?', false]);
  }
  page.answers['POST /api/ask/mcp-preview'] = PREVIEW;
  assert.match(rows(await r.open())[0], /^General/);
});

test('a switch moves at once and is saved to the chat, one save at a time in the order pressed; a new chat has nowhere to save it yet', async () => {
  const held = []; page.answers['POST /api/ask/mcp-preview'] = PREVIEW;
  page.answers['PATCH /api/ask/threads/ask_1'] = () => new Promise((r) => { held.push(r); });
  const r = rig();
  await r.open();
  r.press('[data-mcp-key="set:general"]');
  await page.settle();
  assert.equal(page.sent('PATCH').length, 0);
  assert.deepEqual([r.st.mcp.off.sets, r.st.popover.panel.querySelector('[data-mcp-key="set:general"]').getAttribute('aria-checked')], [['general'], 'false']);
  r.st.threadId = 'ask_1';
  r.press('[data-mcp-key="set:billing"]'); r.press('[data-mcp-key="set:general"]');
  await page.settle();
  assert.deepEqual(page.sent('PATCH'), [['/api/ask/threads/ask_1', { mcpOff: { sets: ['general', 'billing'], members: [] } }]], 'the second waits for the first');
  held[0]({ thread: {} }); await page.settle();
  assert.deepEqual(page.sent('PATCH')[1][1], { mcpOff: { sets: ['billing'], members: [] } });
  assert.deepEqual(previews().at(-1).body.mcpOff.sets, ['billing'], 'and the counts are read again');
});

test('a choice that could not be saved does not stop the next one from being saved', async () => {
  page.answers['POST /api/ask/mcp-preview'] = PREVIEW;
  page.answers['PATCH /api/ask/threads/ask_1'] = LOST;
  const r = rig({ threadId: 'ask_1' });
  await r.open();
  r.press('[data-mcp-key="set:general"]'); await page.settle();
  page.answers['PATCH /api/ask/threads/ask_1'] = { thread: {} };
  r.press('[data-mcp-key="set:billing"]'); await page.settle();
  assert.deepEqual(page.sent('PATCH').map(([, body]) => body.mcpOff.sets), [['general'], ['general', 'billing']]);
});

test('inside a set: a switch for each server and skill, a reason where one cannot start; back returns to the row it came from', async () => {
  page.answers['POST /api/ask/mcp-preview'] = PREVIEW;
  const r = rig(); const panel = await r.open();
  assert.deepEqual(rows(panel), ['General1 server1/1›', 'Billing2 servers · 1 skill · pinned2/3›', '', 'Manage on the Connectors page']);
  r.press('[data-mcp-key="drill:billing"]');
  assert.deepEqual(rows(panel), ['‹ Billing', '', 'Servers', 'pg_billing', 'jira_billingAPI token not set', 'Skills', 'tools:lint', '', 'Manage in Connectors › Billing']);
  r.press('[data-mcp-key="member:billing|tools/lint"]');
  assert.deepEqual(r.st.mcp.off.members, ['billing|tools/lint']);
  assert.equal(page.document.activeElement.dataset.mcpKey, 'member:billing|tools/lint', 'the pressed switch keeps the focus');
  r.press('[data-ask-pane-back]');
  assert.equal(page.document.activeElement.dataset.mcpKey, 'drill:billing');
  r.press('[data-mcp-key="drill:billing"]'); r.press('[data-mcp-key="manage"]');
  assert.deepEqual([r.asked.at(-1), r.st.popover, r.st.mcp.render], [['goToPage', '#connectors/sets/billing'], null, null]);
});

test('the choices a stored chat carries are copied, and anything unreadable is none', () => {
  const { picker } = rig(); const stored = { sets: ['a'], members: ['a|b'] };
  const mine = picker.mcpOffOf(stored);
  assert.deepEqual(mine, stored);
  assert.notEqual(mine.sets, stored.sets);
  assert.deepEqual([picker.mcpOffOf(null), picker.mcpOffOf({ sets: 'a' })], [{ sets: [], members: [] }, { sets: [], members: [] }]);
});
