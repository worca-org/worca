import { test, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { useSharedApp } from './helpers/shared-app-boot.mjs';
import { waitFor } from './helpers/wait.mjs';

const ok = (body) => ({ ok: true, status: 200, json: async () => body });
const PRESETS = [{ id: 'rp_pppppppppppp', name: 'P', kind: 'project', ref: 'api-22222222' }, { id: 'rp_wwwwwwwwwwww', name: 'W', kind: 'workspace', ref: 'ws_1' }]
  .map(({ id, name, ...scope }) => ({ id, name, scope, updatedAt: '2026-10-16T00:00:00Z', setup: { workflowId: 'wf_default', guardrailsId: 'normal', humanInLoop: false } }));
const WORKSPACES = [{ id: 'ws_1', name: 'Both', description: '', projectPaths: [], projectKeys: [], exists: [], createdAt: 'x', updatedAt: 'x' }];
let named = false;
let workspaces = () => new Promise((r) => setTimeout(() => { named = true; r(WORKSPACES); }, 40));
let labels = null;
const app = useSharedApp({ before, beforeEach, after }, {
  url: 'http://localhost:4317/#new',
  resetHash: 'new',
  local: { 'worca-cc.runTarget': 'project', 'worca-cc.lastProject': 'web' },
  fetchHandler: (u) => {
    if (u.includes('/api/projects')) return Promise.resolve(ok({ projects: [{ name: 'web', key: 'web-11111111', path: '/a/web', exists: true }, { name: 'api', key: 'api-22222222', path: '/a/api', exists: true }] }));
    if (u.includes('/api/workspaces')) return Promise.resolve(workspaces()).then((list) => ok({ workspaces: list }));
    if (u.includes('/api/presets')) return Promise.resolve(ok({ presets: PRESETS }));
    return Promise.resolve(ok({ config: { steps: {}, customModels: [], activeWorkflowId: 'wf_default' }, models: [], efforts: [], workflows: [] }));
  },
});
before(async () => {
  await waitFor(() => named, { timeout: 2_000 });
  await app.settle(12);
  labels = [...app.document.querySelectorAll('#presetSelect optgroup')].map((g) => g.label);
  workspaces = () => [];
});

test('after a fresh load the menu labels pinned presets with the project and workspace names, not their keys', () => {
  assert.deepEqual(labels.sort(), ['Both', 'api']);
});

test('Settings › Presets after a fresh load names the pinned workspace, with no false Workspace gone badge', async () => {
  app.recv({ type: 'workspaces-changed' });
  await app.settle(4);
  let answer;
  workspaces = () => new Promise((r) => { answer = () => r(WORKSPACES); });
  app.window.location.hash = 'settings/presets';
  const list = app.document.querySelector('#presets-list');
  await waitFor(() => answer);
  answer();
  await waitFor(() => /Only workspace/.test(list.textContent));
  assert.match(list.textContent, /Only workspace Both/);
  assert.equal(list.querySelector('.preset-gone'), null);
});
