import { test, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { useSharedApp } from './helpers/shared-app-boot.mjs';
import { checkRows } from './helpers/rows.mjs';

const PROJECTS = [
  { name: 'alpha', path: '/Users/me/dev/alpha', exists: true, key: 'alpha-00000001' },
  { name: 'beta', path: '/Users/me/dev/beta', exists: false, key: 'beta-00000002' },
];
const HISTORY = [
  { id: 'p-old', projectKey: 'alpha-00000001', projectName: 'alpha', title: 'Old run', status: 'done', startedAt: '2026-09-01T10:00:00.000Z' },
  { id: 'p-new', projectKey: 'alpha-00000001', projectName: 'alpha', title: 'Newest run', status: 'stopped', startedAt: '2026-09-10T09:30:00.000Z' },
  { id: 'p-b', projectKey: 'beta-00000002', projectName: 'beta', title: 'Beta run', status: 'done', startedAt: '2026-09-05T08:00:00.000Z' },
];

const FOLDED = {
  'worca-cc.runs.collapsed': JSON.stringify(['project:alpha-00000001']),
  'worca-cc.runs.view': JSON.stringify({ show: 'all', groupBy: 'project' }),
};
const defaultFetch = (u) => {
  if (u.includes('/api/projects')) return Promise.resolve({ ok: true, status: 200, json: async () => ({ projects: PROJECTS }) });
  if (u.includes('/api/history')) return Promise.resolve({ ok: true, status: 200, json: async () => ({ pipelines: HISTORY, ghAvailable: false }) });
  return Promise.resolve({ ok: true, status: 200, json: async () => ({ config: { steps: {}, customModels: [] }, models: [], efforts: [], branches: [], workspaces: [], agents: [], channels: [] }) });
};
const app = useSharedApp({ before, beforeEach, after }, {
  url: 'http://localhost:4321/',
  local: FOLDED,
  setup: (window) => {
    window.confirm = () => true;
    window.requestAnimationFrame = (fn) => setTimeout(fn, 0);
    window.cancelAnimationFrame = clearTimeout;
    globalThis.requestAnimationFrame = window.requestAnimationFrame;
  },
  fetchHandler: defaultFetch,
});

async function boot({ fetchHandler, storage = {} } = {}) {
  assert.deepEqual(storage, FOLDED, 'this file loads app.js with the folded group');
  await app.fresh(fetchHandler ? { fetchHandler } : {});
  return { window: app.window };
}

const tick = () => new Promise((r) => setTimeout(r, 0));
const click = (window, node) => node.dispatchEvent(new window.Event('click', { bubbles: true }));

async function goHash(window, hash) {
  window.location.hash = hash;
  await tick(); await tick(); await tick();
}

test('Show in Runs unfolds the project group and goes to it; New pipeline selects the project, lands on #new and issues ONE config load for it', async () => {
  const cfgDirs = [];
  const { window } = await boot({
    storage: FOLDED,
    fetchHandler: (u) => { if (u.startsWith('/api/config')) cfgDirs.push(decodeURIComponent(u.split('projectDir=')[1] || '')); return null; },
  });
  await goHash(window, 'projects/alpha-00000001');
  await tick(); await tick();
  const doc = window.document;
  const seen = [];
  const { scrollIntoView } = window.Element.prototype;
  window.Element.prototype.scrollIntoView = function () { seen.push(this.dataset.section); };
  doc.querySelector('#proj-detail .pd-history').click();
  const afterHistory = { hash: window.location.hash, collapsed: JSON.parse(window.localStorage.getItem('worca-cc.runs.collapsed')) };
  await tick(); await tick(); await tick();
  const other = doc.querySelector('.runs-sec[data-section="project:beta-00000002"]');
  other.querySelector('button').click();
  await tick();
  window.Element.prototype.scrollIntoView = scrollIntoView;
  await goHash(window, 'projects/alpha-00000001');
  cfgDirs.length = 0;
  click(window, doc.querySelector('#proj-detail .pd-new'));
  const sel = doc.getElementById('projectSelect');
  const afterNew = { hash: window.location.hash, name: sel.options[sel.selectedIndex].dataset.name,
    lastProject: window.localStorage.getItem('worca-cc.lastProject') };
  await tick(); await tick();
  await checkRows([
    { name: 'Show in Runs unfolds the project group on the Runs list; New pipeline selects the project and lands on #new', run: () => {
      assert.equal(afterHistory.hash, '#runs');
      assert.deepEqual(afterHistory.collapsed, [],
        'the project group is unfolded (the folded key is gone)');
      assert.equal(afterNew.hash, '#new');
      assert.equal(afterNew.name, 'alpha');
      assert.equal(afterNew.lastProject, 'alpha');
    } },
    { name: 'Show in Runs goes to the group, once: the list drawn again does not', run: () => {
      assert.deepEqual(seen, ['project:alpha-00000001']);
    } },
    { name: 'New pipeline from a project page issues ONE config load, for the page project', run: () => {
      assert.deepEqual(cfgDirs, ['/Users/me/dev/alpha']);
    } },
  ]);
});

test('Show in Runs: a live frame drawn before the list is on screen does not use up the move to the project', async (t) => {
  const { window } = await boot({ storage: FOLDED });
  await goHash(window, 'projects/alpha-00000001');
  const doc = window.document;
  const seen = [];
  const { scrollIntoView } = window.Element.prototype;
  t.after(() => { window.Element.prototype.scrollIntoView = scrollIntoView; });
  window.Element.prototype.scrollIntoView = function () { seen.push([this.dataset.section, this.closest('.view').classList.contains('hidden') ? 'unseen' : 'on screen']); };
  doc.querySelector('#proj-detail .pd-history').click();
  app.recv({ type: 'phase', runId: app.uid(), phase: 'plan', cycle: 0 });
  await tick(); await tick(); await tick();
  assert.deepEqual(seen, [['project:alpha-00000001', 'on screen']]);
});

test('Show in Runs while the list shows archived runs that are still on their way: All, picked after it, does not move the list', async (t) => {
  let release;
  const gate = new Promise((r) => { release = r; });
  t.after(() => release());
  const { window } = await boot({ storage: FOLDED,
    fetchHandler: (u) => (u.includes('/api/history?archived=1') ? gate.then(() => ({ ok: true, status: 200, json: async () => ({ pipelines: [], ghAvailable: false }) })) : null) });
  const doc = window.document;
  const pick = async (label) => {
    click(window, doc.getElementById('runs-view-btn')); await tick();
    click(window, [...doc.querySelectorAll('[role="menuitemradio"]')].find((n) => n.textContent.trim().startsWith(label))); await tick(); await tick();
  };
  const group = () => doc.querySelector('.runs-sec[data-section="project:alpha-00000001"]');
  await goHash(window, 'runs');
  await pick('Archived');
  await goHash(window, 'projects/alpha-00000001');
  const seen = [];
  const { scrollIntoView } = window.Element.prototype;
  t.after(() => { window.Element.prototype.scrollIntoView = scrollIntoView; });
  window.Element.prototype.scrollIntoView = function () { seen.push(this.dataset.section); };
  doc.querySelector('#proj-detail .pd-history').click();
  await tick(); await tick(); await tick();
  assert.equal(group(), null);
  await pick('All');
  assert.ok(group());
  assert.deepEqual(seen, []);
});
