// test/ui-new-run-late-projects.test.mjs — a chat card opened in New run before the list of projects is there: the card's project, not
// the last one used. The list is held back from the start of the page, so the file has one boot of its own.
import { test, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { useSharedApp } from './helpers/shared-app-boot.mjs';
import { held } from './helpers/fake-host.mjs';
import { waitFor } from './helpers/wait.mjs';

const PROJECTS = ['shop', 'docs'].map((name) => ({ name, key: `${name}-0a1b2c3d`, path: `/repos/${name}`, exists: true }));
const [SHOP, DOCS] = PROJECTS;
const ok = (body) => Promise.resolve({ ok: true, status: 200, json: async () => body });
const [projects, letProjects] = held({ ok: true, status: 200, json: async () => ({ projects: PROJECTS }) });
let posts = [];
const app = useSharedApp({ before, beforeEach, after }, { local: { 'worca-cc.lastProject': SHOP.name }, fetchHandler: (url, opts) => {
  if (url.endsWith('/api/projects')) return projects();
  if (url.includes('/api/branches')) return ok({ branches: ['main', 'dev'], current: 'main', runs: [] });
  if (url.includes('/api/config')) return ok({ config: { steps: {}, customModels: [], activeWorkflowId: 'wf_auto' }, models: [], efforts: [] });
  if (url.endsWith('/api/workflows')) return ok({ workflows: [{ id: 'wf_default', name: 'Default', version: 2 }, { id: 'wf_auto', name: 'Auto' }] });
  if (url.endsWith('/api/run') && opts.method === 'POST') { posts.push(JSON.parse(opts.body)); return ok({ runId: 'run-1', status: 'running' }); }
  return null;
} });
const $ = (sel) => app.document.querySelector(sel);
const start = async () => { posts = []; $('#prompt').value = 'Do it'; $('#run-form').dispatchEvent(new app.window.Event('submit', { bubbles: true, cancelable: true })); await waitFor(() => posts.length === 1); return posts[0]; };

test('the card waits for the list, then the form stands on its project, branch and workflow', async () => {
  app.window.__np.openNewPipeline({ prompt: 'Do it', title: 'Card', target: 'project', projectDir: DOCS.path, sourceBranch: 'dev', workflowId: 'wf_default' });
  await app.settle(40);
  $('#prompt').value = 'Mine'; $('#prompt').dispatchEvent(new app.window.Event('input', { bubbles: true }));
  letProjects(); await app.settle(80);
  await waitFor(() => $('#title').value === 'Card');
  assert.equal($('#prompt').value, 'Mine', 'typed while the card waited');
  const body = await start();
  assert.deepEqual([body.projectDir, body.sourceBranch, body.workflowId], [DOCS.path, 'dev', 'wf_default']);
});
