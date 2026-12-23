// test/project-file-picker.test.mjs — New run › Plan › From the project › Browse…: the folder browser on
// GET /api/tools/files (ui/public/new-run/project-file-picker.mjs), in jsdom with a fake api and modal shell.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { openProjectFilePicker } from '../ui/public/new-run/project-file-picker.mjs';

const doc = new JSDOM('<!doctype html><body></body>').window.document;
const tick = () => new Promise((r) => setTimeout(r, 0));
const flush = async (n = 4) => { for (let i = 0; i < n; i += 1) await tick(); };
const ok = (data) => ({ ok: true, status: 200, data });

const TREE = {
  'worca-0001': {
    '': [{ name: 'plans', type: 'dir' }, { name: 'src', type: 'dir' }, { name: 'README.md', type: 'file', size: 10 }, { name: 'a.txt', type: 'file', size: 3 }],
    plans: [{ name: 'later', type: 'dir' }, { name: 'billing-page.md', type: 'file', size: 100 }, { name: 'plan.json', type: 'file', size: 4 }, { name: 'ln', type: 'link', target: 'file' }],
    'plans/later': [{ name: 'x.MD', type: 'file', size: 1 }],
  },
  'worca-0002': { '': [{ name: 'notes.md', type: 'file', size: 5 }] },
};
function fakeApi(over = {}) {
  const calls = [];
  return {
    calls,
    files: async (key, path) => {
      calls.push([key, path]);
      const entries = TREE[key] && TREE[key][path];
      return entries ? ok({ path, entries, truncated: false }) : { ok: false, status: 404, data: { error: 'not found' } };
    },
    ...over,
  };
}
function fakeModal() {
  const shell = { title: '', body: null, closed: 0 };
  return {
    shell,
    open(title, bodyEl, actions = []) { shell.title = title; shell.body = bodyEl; shell.actions = actions; },
    onClose(fn) { shell.closeHook = fn; return () => { shell.closeHook = null; }; },
    close() { shell.closed += 1; },
    click(label) { shell.actions.find(([l]) => l === label)[2](); },
  };
}
const names = (modal, sel) => [...modal.shell.body.querySelectorAll(sel)].filter((b) => !b.classList.contains('is-up')).map((b) => b.dataset.name);

test('walks into a folder, goes up, and picks a .md file by its path in the project', async () => {
  const modal = fakeModal();
  const api = fakeApi();
  const picked = openProjectFilePicker({ doc, api, modal, projectKey: 'worca-0001' });
  await flush();
  assert.equal(modal.shell.title, 'Pick a plan file');
  assert.deepEqual(names(modal, '.row-btn-file[data-kind="dir"]'), ['plans', 'src']);
  modal.shell.body.querySelector('.row-btn-file[data-kind="dir"][data-name="plans"]').click();
  await flush();
  assert.deepEqual(api.calls.at(-1), ['worca-0001', 'plans']);
  assert.deepEqual(names(modal, '.row-btn-file[data-kind="dir"]'), ['later']);
  modal.shell.body.querySelector('.row-btn-file[data-kind="dir"][data-name="later"]').click();
  await flush();
  assert.deepEqual(names(modal, '.row-btn-file[data-kind="file"]'), ['x.MD']);
  modal.shell.body.querySelector('.row-btn-file[data-kind="up"]').click();   // plans/later → plans
  await flush();
  assert.deepEqual(api.calls.at(-1), ['worca-0001', 'plans']);
  modal.shell.body.querySelector('.row-btn-file[data-kind="file"][data-name="billing-page.md"]').click();
  assert.equal(await picked, 'plans/billing-page.md');
  assert.equal(modal.shell.closed, 1);
});

test('the breadcrumb jumps back; the root has no Up row', async () => {
  const modal = fakeModal();
  const picked = openProjectFilePicker({ doc, api: fakeApi(), modal, projectKey: 'worca-0001' });
  await flush();
  assert.equal(modal.shell.body.querySelector('.row-btn-file[data-kind="up"]'), null);
  modal.shell.body.querySelector('.row-btn-file[data-kind="dir"][data-name="plans"]').click();
  await flush();
  modal.shell.body.querySelector('.row-btn-file[data-kind="dir"][data-name="later"]').click();
  await flush();
  assert.equal(modal.shell.body.querySelector('.apick-crumbs').textContent.includes('later'), true);
  modal.shell.body.querySelector('.crumb[data-path=""]').click();
  await flush();
  assert.deepEqual(names(modal, '.row-btn-file[data-kind="dir"]'), ['plans', 'src']);
  modal.click('Cancel');
  assert.equal(await picked, null);
});

test('files that are not .md are shown but cannot be picked', async () => {
  const modal = fakeModal();
  const picked = openProjectFilePicker({ doc, api: fakeApi(), modal, projectKey: 'worca-0001' });
  await flush();
  modal.shell.body.querySelector('.row-btn-file[data-kind="dir"][data-name="plans"]').click();
  await flush();
  for (const n of ['plan.json', 'ln']) {
    const row = modal.shell.body.querySelector(`.row-btn-file[data-kind="file"][data-name="${n}"]`);
    assert.ok(row, `${n} is listed`);
    assert.equal(row.disabled, true);
    row.click();
  }
  await flush();
  assert.equal(modal.shell.closed, 0, 'still open');
  assert.equal(modal.shell.body.querySelector('.row-btn-file[data-kind="file"][data-name="billing-page.md"]').disabled, false);
  modal.click('Cancel');
  assert.equal(await picked, null);
});

test('a workspace shows its members first, and a pick is "<projectKey>:<path>"', async () => {
  const modal = fakeModal();
  const api = fakeApi();
  const picked = openProjectFilePicker({ doc, api, modal, members: ['worca-0001', 'worca-0002'] });
  await flush();
  const seg = modal.shell.body.querySelector('.seg');
  assert.deepEqual([...seg.querySelectorAll('button')].map((b) => b.textContent), ['worca-0001', 'worca-0002']);
  assert.deepEqual(api.calls.at(-1), ['worca-0001', '']);
  seg.querySelector('button[data-member="worca-0002"]').click();
  await flush();
  assert.deepEqual(api.calls.at(-1), ['worca-0002', '']);
  assert.equal(seg.querySelector('button[data-member="worca-0002"]').classList.contains('on'), true);
  modal.shell.body.querySelector('.row-btn-file[data-kind="file"][data-name="notes.md"]').click();
  assert.equal(await picked, 'worca-0002:notes.md');
});

test('a failed listing is shown in place; the shell Close settles null; a late listing is dropped', async () => {
  const m1 = fakeModal();
  const p1 = openProjectFilePicker({ doc, api: fakeApi(), modal: m1, projectKey: 'nope-0009' });
  await flush();
  assert.equal(m1.shell.body.querySelector('.apick-err').textContent, 'not found');
  m1.shell.closeHook();
  assert.equal(await p1, null);

  // a slow folder that answers after a newer click must not repaint over it
  const gates = {};
  const api = fakeApi({ files: async (key, path) => {
    if (path === 'plans') await new Promise((r) => { gates.plans = r; });
    return ok({ path, entries: TREE[key][path] || [], truncated: false });
  } });
  const m2 = fakeModal();
  const p2 = openProjectFilePicker({ doc, api, modal: m2, projectKey: 'worca-0001' });
  await flush();
  m2.shell.body.querySelector('.row-btn-file[data-kind="dir"][data-name="plans"]').click();
  await flush();
  m2.shell.body.querySelector('.row-btn-file[data-kind="dir"][data-name="src"]').click();
  await flush();
  gates.plans();
  await flush();
  assert.deepEqual(names(m2, '.row-btn-file[data-kind="dir"]'), [], 'src (empty) stays on screen; plans arrived late and was dropped');
  assert.match(m2.shell.body.querySelector('.hint').textContent, /empty/);
  m2.click('Cancel');
  assert.equal(await p2, null);
});

const WS = ['worca-0001', 'worca-0002'];
const wsTree = { ...TREE, 'worca-0002': { '': [{ name: 'plan.md', type: 'file', size: 5 }] }, 'worca-0001': { ...TREE['worca-0001'], '': [{ name: 'plan.md', type: 'file', size: 5 }, { name: 'plans', type: 'dir' }] } };

test('a pick during a member switch is resolved against the member that is painted', async () => {
  const gates = {};
  const api = fakeApi({ files: async (key, path) => {
    if (key === 'worca-0002') await new Promise((r) => { gates.b = r; });
    return ok({ path, entries: wsTree[key][path] || [], truncated: false });
  } });
  const modal = fakeModal();
  const picked = openProjectFilePicker({ doc, api, modal, members: WS });
  await flush();
  modal.shell.body.querySelector('button[data-member="worca-0002"]').click();   // B's listing is pending
  await flush();
  modal.shell.body.querySelector('.row-btn-file[data-kind="file"][data-name="plan.md"]').click();    // A's row, still on screen
  assert.equal(await picked, 'worca-0001:plan.md');
  gates.b();
});

test('after a failed member listing, picks and folder clicks still use the member on screen', async () => {
  const api = fakeApi({ files: async (key, path) => {
    if (key === 'worca-0002') return { ok: false, status: 500, data: { error: 'boom' } };
    return ok({ path, entries: wsTree[key][path] || [], truncated: false });
  } });
  const modal = fakeModal();
  const picked = openProjectFilePicker({ doc, api, modal, members: WS });
  await flush();
  modal.shell.body.querySelector('button[data-member="worca-0002"]').click();
  await flush();
  assert.equal(modal.shell.body.querySelector('.apick-err').textContent, 'boom');
  assert.equal(modal.shell.body.querySelector('button[data-member="worca-0001"]').classList.contains('on'), true);
  modal.shell.body.querySelector('.row-btn-file[data-kind="dir"][data-name="plans"]').click();
  await flush();
  modal.shell.body.querySelector('.row-btn-file[data-kind="file"][data-name="billing-page.md"]').click();
  assert.equal(await picked, 'worca-0001:plans/billing-page.md');
});
