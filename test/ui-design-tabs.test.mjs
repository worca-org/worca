// test/ui-design-tabs.test.mjs — one Design tab per design (ui/public/design/design-tabs.mjs): which tab a design shows
// in, and the tabs of designs that left the chat or were renamed. A fake panel and tab model.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createDesignTabs } from '../ui/public/design/design-tabs.mjs';

const T = 'ask_0000000a';
const A = 'd_00000000000a';
const B = 'd_00000000000b';
const C = 'd_00000000000c';
/** A close for another window's delete: the keyboard focus stays where the person is typing. */
const NO_FOCUS = { focus: false };
const chat = (id = T) => ({ type: 'chat', id });
/** A fake panel recording what it is asked, over a fake model holding `tabs`. */
function rig(tabs, { front = null } = {}) {
  const calls = [];
  const model = { tabs: () => tabs.map((t) => ({ ...t })), active: (view) => (view === 'chat' && tabs.find((t) => t.id === front)) || null };
  const panel = {
    openIn: async (kind, scope, state, opts) => {
      calls.push(['openIn', kind, scope, state, opts.match ? tabs.filter((t) => opts.match(t)).map((t) => t.id) : null]);
      return { id: 'tab_new' };
    },
    closeTab: async (id, opts) => { calls.push(['close', id, opts]); return true; },
    setTabState: (id, patch) => { calls.push(['state', id, patch]); },
    focusTab: async (id) => { calls.push(['focus', id]); return true; },
    view: () => 'chat',
  };
  return { calls, tabs: createDesignTabs({ panel: () => panel, model: () => model }) };
}
const tab = (id, state, scope = chat(), kind = 'design') => ({ id, kind, scope, state, at: 1 });

test('show: the design\'s own tab, else one with no design yet, else a new tab with the design and its title', async () => {
  const r = rig([tab('tab_x', {}, chat('ask_0000000b')), tab('tab_f', {}, chat(), 'files'), tab('tab_b', { designId: B }), tab('tab_plain', {}), tab('tab_a', { designId: A })]);
  await r.tabs.show(T, A, 'Page');
  await r.tabs.show(T, C, 'Film');
  const s = rig([tab('tab_b', { designId: B }), tab('tab_x', {}, chat('ask_0000000b'))]);
  await s.tabs.show(T, A, 'Page');
  assert.deepEqual(r.calls, [
    ['openIn', 'design', chat(), { designId: A, title: 'Page' }, ['tab_a']],
    ['openIn', 'design', chat(), { designId: C, title: 'Film' }, ['tab_plain']],
  ]);
  assert.deepEqual(s.calls, [['openIn', 'design', chat(), { designId: A, title: 'Page' }, null]], 'no tab of it: a new one (match null)');
});

test('sync: a deleted design\'s tab closes, a renamed one is retitled; other chats, other kinds, keep and unstamped tabs are left alone', async () => {
  const r = rig([
    tab('tab_a', { designId: A, title: 'Page' }), tab('tab_b', { designId: B, title: 'Old deck' }), tab('tab_c', { designId: C, title: 'Film' }),
    tab('tab_plain', {}), tab('tab_other', { designId: B }, chat('ask_0000000b')), tab('tab_files', { designId: B }, chat(), 'files'),
  ]);
  assert.deepEqual(r.tabs.sync(T, [{ id: A, title: 'Page' }, { id: B, title: 'Launch deck' }], { keep: C }), [], 'it answers the tabs it closed: none');
  assert.deepEqual(r.calls, [['state', 'tab_b', { title: 'Launch deck' }]], 'C is the active design (keep): never closed');
  r.calls.length = 0;
  assert.deepEqual(r.tabs.sync(T, [{ id: A, title: 'Page' }]), ['tab_b', 'tab_c'], 'the tabs it closed');
  assert.deepEqual(r.calls, [['close', 'tab_b', NO_FOCUS], ['close', 'tab_c', NO_FOCUS]]);
});

test('sync ignores an empty list unless cleared; no panel or no model does nothing', async () => {
  const r = rig([tab('tab_a', { designId: A }), tab('tab_b', { designId: B })]);
  assert.deepEqual(r.tabs.sync(T, []), []);
  r.tabs.sync(T, undefined);
  assert.deepEqual(r.calls, [], 'a thread answer without designs');
  r.tabs.sync(T, [], { cleared: true });
  assert.deepEqual(r.calls, [['close', 'tab_a', NO_FOCUS], ['close', 'tab_b', NO_FOCUS]]);
  const none = createDesignTabs({ panel: () => null, model: () => null });
  assert.equal(await none.show(T, A, 'x'), null);
  assert.deepEqual(none.sync(T, [], { cleared: true }), []);
});

test('sync: a closed tab that was in front hands over to the active design\'s tab (keep), never to its neighbour', async () => {
  const three = () => [tab('tab_a', { designId: A }), tab('tab_b', { designId: B }), tab('tab_c', { designId: C })];
  const r = rig(three(), { front: 'tab_b' });
  assert.deepEqual(r.tabs.sync(T, [{ id: A }, { id: C }], { keep: A }), ['tab_b']);
  assert.deepEqual(r.calls, [['close', 'tab_b', NO_FOCUS], ['focus', 'tab_a']], 'in the same task, after the close');
  const other = rig(three(), { front: 'tab_c' });
  other.tabs.sync(T, [{ id: A }, { id: C }], { keep: A });
  assert.deepEqual(other.calls, [['close', 'tab_b', NO_FOCUS]], 'a tab closed behind the one in front: what shows stays');
  const lone = rig([tab('tab_b', { designId: B }), tab('tab_c', { designId: C })], { front: 'tab_b' });
  lone.tabs.sync(T, [{ id: A }, { id: C }], { keep: A });
  assert.deepEqual(lone.calls, [['close', 'tab_b', NO_FOCUS]], 'the active design has no tab: nothing to bring forward');
});
