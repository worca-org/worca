import { test, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { useSharedApp } from './helpers/shared-app-boot.mjs';
import { held } from './helpers/fake-host.mjs';
import { waitFor } from './helpers/wait.mjs';

const PROJECTS = ['shop', 'docs', 'site', 'files'].map((name) => ({ name, key: `${name}-0a1b2c3d`, path: `/repos/${name}`, exists: true, ...(name === 'files' ? { vcs: 'none', kind: 'folder' } : {}) }));
const [SHOP, DOCS, SITE, FILES] = PROJECTS;
const WORKSPACE = { id: 'wks-all-00000001', name: 'All', description: '', projectPaths: [SHOP.path, DOCS.path], projectKeys: [SHOP.key, DOCS.key], exists: [true, true] };
const PRESET = { id: 'rp_0a1b2c3d', name: 'Careful', scope: { kind: 'project', ref: DOCS.key }, workflowName: 'Default',
  setup: { workflowId: 'wf_default', guardrailsId: 'normal', engine: 'claude', sourceBranch: 'dev' } };
const LIST = { branches: ['main', 'dev'], current: 'main', runs: [] };
const ok = (body) => Promise.resolve({ ok: true, status: 200, json: async () => body });

let posts = [];
let docsList = null;
let shopFresh = null;
let docsFresh = null;
let config = null;
let runAnswer = null;
let workspaces = [];
const app = useSharedApp({ before, beforeEach, after }, { fetchHandler: (url, opts) => {
  const post = opts && opts.method === 'POST';
  if (url.endsWith('/api/projects')) return ok({ projects: PROJECTS });
  if (url.endsWith('/api/workspaces')) return ok({ workspaces });
  if (url.includes('/api/branches')) {
    const docs = url.includes('docs');
    const fresh = url.includes('fresh=1') && (docs ? docsFresh : url.includes('shop') && shopFresh);
    return fresh ? fresh() : docs ? docsList() : ok(LIST);
  }
  if (url.includes('/api/config') && config) return config();
  if (url.endsWith('/api/workflows')) return ok({ workflows: [{ id: 'wf_default', name: 'Default', version: 2 }, { id: 'wf_auto', name: 'Auto' }] });
  if (url.includes('/api/guardrails')) return ok({ guardrails: [{ id: 'permissive', name: 'Permissive', settings: null }, { id: 'normal', name: 'Normal', settings: {} }] });
  if (url.endsWith('/api/presets')) return ok({ presets: [PRESET] });
  if (url.includes('/api/schedules/after/')) return ok({ kind: 'pipeline', id: url.split('/').at(-1), title: 'Before', status: 'running', projectDir: DOCS.path, branchGone: url.endsWith('/gone-1') });
  if (url.endsWith('/api/run') && post) { const body = JSON.parse(opts.body); posts.push(body); return runAnswer ? runAnswer() : ok({ runId: 'run-1', status: body.after ? 'scheduled' : 'running' }); }
  return null;
} });

async function formWaiting(hash = '#new', level) {
  posts = [];
  const [answer, release] = held({ ok: true, status: 200, json: async () => LIST });
  docsList = answer; shopFresh = docsFresh = config = runAnswer = null; workspaces = [WORKSPACE];
  await app.fresh({ hash, level });
  await app.settle(12);
  return release;
}
const $ = (sel) => app.document.querySelector(sel);
const fill = async (prefill) => { app.window.__np.openNewPipeline({ prompt: 'Do it', title: 'Card', workflowId: 'wf_default', ...prefill }); await waitFor(() => $('#title').value === 'Card'); await app.settle(30); };
const start = async () => { $('#prompt').value = 'Do it'; $('#run-form').dispatchEvent(new app.window.Event('submit', { bubbles: true, cancelable: true })); await waitFor(() => posts.length === 1); return posts[0]; };
const pickProject = async (p) => { $('#projectSelect').value = p.path; $('#projectSelect').dispatchEvent(new app.window.Event('change', { bubbles: true })); await app.settle(30); };
const target = async (name) => {
  $(`#target-seg button[data-target="${name}"]`).click(); await app.settle(30);
  if (name === 'workspace') { $('#workspaceSelect').value = WORKSPACE.id; $('#workspaceSelect').dispatchEvent(new app.window.Event('change', { bubbles: true })); await app.settle(20); }
};
const pickPreset = async (name) => { $('#preset-btn').click(); [...app.document.querySelectorAll('[role^="menuitem"]')].find((b) => b.textContent.includes(name)).click(); await app.settle(30); };
const presetOff = async () => { await app.settle(20); $('#preset-clear').click(); await app.settle(20); };
const member = (p) => $(`select.ws-src-select[data-project-key="${p.key}"]`);

test('a chat card for a workspace: the member whose list is late shows and starts from the wanted branch', async () => {
  const release = await formWaiting();
  await fill({ target: 'workspace', workspaceId: WORKSPACE.id, sourceBranchByKey: { [DOCS.key]: 'dev' } });
  assert.deepEqual([member(SHOP).value, member(DOCS).value], ['main', 'dev']);
  release(); await app.settle(30);
  assert.equal(member(DOCS).value, 'dev', 'the list came and did not replace it');
  assert.equal(member(DOCS).querySelectorAll('option[value="dev"]').length, 1);
  assert.deepEqual((await start()).sourceBranchByKey, { [SHOP.key]: 'main', [DOCS.key]: 'dev' });
});

test('Start before the list of a member is here sends the wanted branch', async () => {
  const release = await formWaiting();
  await fill({ target: 'workspace', workspaceId: WORKSPACE.id, sourceBranchByKey: { [DOCS.key]: 'dev' } });
  assert.deepEqual((await start()).sourceBranchByKey, { [SHOP.key]: 'main', [DOCS.key]: 'dev' });
  release();
});

test('a card that names one branch for the whole workspace gives it to every member', async () => {
  const release = await formWaiting();
  await fill({ target: 'workspace', workspaceId: WORKSPACE.id, sourceBranch: 'dev' });
  assert.deepEqual((await start()).sourceBranchByKey, { [SHOP.key]: 'dev', [DOCS.key]: 'dev' });
  release();
});

test('a chat card or a finished run on a project: Start before the list is here sends the wanted branch', async () => {
  const release = await formWaiting();
  await fill({ target: 'project', projectDir: DOCS.path, sourceBranch: 'dev' });
  assert.equal((await start()).sourceBranch, 'dev');
  release(); await app.settle(30);
  assert.equal($('#sourceBranch').value, 'main', 'that run is started: the next one starts from the current branch');
});

test('Start while the setup of the card’s project is still loading sends the branch of the card', async () => {
  const release = await formWaiting(); release();
  const [answer, letConfig] = held({ ok: true, status: 200, json: async () => ({ config: { steps: {}, customModels: [] }, models: [], efforts: [] }) });
  config = answer;
  app.window.__np.openNewPipeline({ prompt: 'Do it', title: 'Card', workflowId: 'wf_default', target: 'project', projectDir: DOCS.path, sourceBranch: 'dev' });
  await app.settle(30);
  const body = await start();
  assert.deepEqual([body.projectDir, body.sourceBranch], [DOCS.path, 'dev']);
  letConfig(); await app.settle(60);
});

test('a workspace card that runs after another run, but not on its branch, keeps the branches it names', async () => {
  const release = await formWaiting(); release();
  await fill({ target: 'workspace', workspaceId: WORKSPACE.id, sourceBranchByKey: { [DOCS.key]: 'dev' }, schedule: { after: { kind: 'pipeline', id: 'p1', title: 'Before', status: 'running' } } });
  const body = await start();
  assert.deepEqual([body.after?.id, body.sourceBranchByKey, body.sourceFromPrevious], ['p1', { [SHOP.key]: 'main', [DOCS.key]: 'dev' }, undefined]);
});

test('a workspace added elsewhere leaves the branch picked for a member of the one on the form', async () => {
  const release = await formWaiting(); release();
  await target('workspace');
  member(DOCS).value = 'dev'; member(DOCS).dispatchEvent(new app.window.Event('change', { bubbles: true }));
  workspaces = [WORKSPACE, { ...WORKSPACE, id: 'wks-new-00000002', name: 'New' }];
  app.recv({ type: 'workspaces-changed', action: 'created', workspaceId: 'wks-new-00000002' });
  await waitFor(() => $('#workspaceSelect option[value="wks-new-00000002"]')); await app.settle(20);
  assert.deepEqual([$('#workspaceSelect').value, member(DOCS).value], [WORKSPACE.id, 'dev']);
});

test('a preset pinned to a project: Start before the list is here sends its branch', async () => {
  const release = await formWaiting();
  await pickPreset('Careful');
  const body = await start();
  assert.deepEqual([body.presetId, body.projectDir, body.sourceBranch], [PRESET.id, DOCS.path, 'dev']);
  release(); await presetOff();
});

test('a run after another one: Start before the list is here still waits for that run and starts from its branch', async () => {
  const release = await formWaiting('#new/after/p1');
  await waitFor(() => !$('#new-sched').hidden);
  const body = await start();
  assert.deepEqual([body.after?.id, body.sourceFromPrevious, body.projectDir], ['p1', true, DOCS.path]);
  release(); await app.settle(30);
});

test('a run after another one: Start while the setup of its project is still loading waits for that run all the same', async () => {
  const release = await formWaiting(); release();
  const [answer, letConfig] = held({ ok: true, status: 200, json: async () => ({ config: { steps: {}, customModels: [] }, models: [], efforts: [] }) });
  config = answer;
  app.go('#new/after/p1'); await app.settle(20);
  const body = await start();
  assert.deepEqual([body.after?.id, body.sourceFromPrevious, body.projectDir], ['p1', true, DOCS.path]);
  letConfig(); await app.settle(60);
});

test('a run after one whose branch is gone starts from the current branch, not from the branch of the card before', async () => {
  const release = await formWaiting(); release();
  await fill({ target: 'project', projectDir: DOCS.path, sourceBranch: 'dev' });
  assert.equal($('#sourceBranch').value, 'dev');
  app.go('#new/after/gone-1');
  await waitFor(() => /its branch is gone/.test($('#new-sched-text').textContent)); await app.settle(30);
  const body = await start();
  assert.deepEqual([body.after?.id, body.sourceFromPrevious, body.sourceBranch], ['gone-1', undefined, 'main']);
});

test('a run after another one: the current branch typed as the feature name is a new branch, not a run on that branch', async () => {
  const release = await formWaiting('#new/after/p1'); release();
  await waitFor(() => !$('#new-sched').hidden); await app.settle(30);
  assert.equal($('#sourceBranch').dataset.current, 'main');
  $('#featureBranch').value = 'main'; $('#featureBranch').dispatchEvent(new app.window.Event('change', { bubbles: true }));
  const body = await start();
  assert.deepEqual([body.sourceFromPrevious, body.featureBranch, body.sameAsSource], [true, 'main', undefined]);
  $('#featureBranch').value = '';
});

test('the list of a workspace member that has left the form does not end what a project card asked for', async () => {
  const letMember = await formWaiting();
  await target('workspace');
  const [answer, release] = held({ ok: true, status: 200, json: async () => LIST });
  docsList = answer;
  await fill({ target: 'project', projectDir: DOCS.path, sourceBranch: 'dev' });
  letMember(); await app.settle(20);
  release(); await app.settle(30);
  assert.equal($('#sourceBranch').value, 'dev');
});

for (const [name, away] of [
  ['No project', async () => { await target('none'); await target('project'); }],
  ['a Folder project', async () => { await pickProject(FILES); await pickProject(DOCS); }],
  ['a workspace', async () => { await target('workspace'); await target('project'); }],
]) {
  test(`what a card asked for ends when the form goes to ${name}, and does not come back`, async () => {
    const release = await formWaiting(); release();
    await fill({ target: 'project', projectDir: DOCS.path, sourceBranch: 'dev' });
    await away();
    assert.deepEqual([$('#projectSelect').value, $('#sourceBranch').value], [DOCS.path, 'main']);
  });
}

test('what a workspace card asked for ends when the form goes to a Folder project', async () => {
  const release = await formWaiting(); release();
  await pickProject(FILES);
  await fill({ target: 'workspace', workspaceId: WORKSPACE.id, sourceBranch: 'dev' });
  await target('project');
  assert.equal($('#projectSelect').value, FILES.path);
  await target('workspace');
  assert.deepEqual([member(SHOP).value, member(DOCS).value], ['main', 'main']);
});

test('New pipeline on the page of a project starts anew, also after a card for the same project', async () => {
  const release = await formWaiting(); release();
  await fill({ target: 'project', projectDir: DOCS.path, sourceBranch: 'dev' });
  app.go(`#projects/${DOCS.key}`); await app.settle(40);
  [...app.document.querySelectorAll('.pd-new')].pop().click(); await app.settle(5);
  app.go('#new'); await app.settle(40);
  assert.deepEqual([$('#projectSelect').value, $('#sourceBranch').value], [DOCS.path, 'main']);
});

for (const [name, away] of [
  ['Projects, which reads the lists again', async () => { app.go('#projects'); await app.settle(40); }],
  ['Runs, which reads nothing again', async () => { app.go('#runs'); await app.settle(40); }],
]) {
  test(`an accepted start spends what a project card asked for: back in New run by way of ${name}`, async () => {
    const release = await formWaiting(); release();
    await fill({ target: 'project', projectDir: DOCS.path, sourceBranch: 'dev' });
    assert.equal((await start()).sourceBranch, 'dev');
    await app.settle(20); posts = [];
    await away();
    app.go('#new'); await app.settle(40);
    assert.equal($('#sourceBranch').value, 'main');
    assert.equal((await start()).sourceBranch, 'main');
  });
}

test('an accepted start spends what a workspace card asked for, not the branch a person picked for another member', async () => {
  const release = await formWaiting(); release();
  await fill({ target: 'workspace', workspaceId: WORKSPACE.id, sourceBranchByKey: { [DOCS.key]: 'gone/x' } });
  member(SHOP).value = 'dev'; member(SHOP).dispatchEvent(new app.window.Event('change', { bubbles: true }));
  await start(); await app.settle(20); posts = [];
  app.go('#runs'); await app.settle(20); app.go('#new'); await app.settle(40);
  assert.deepEqual((await start()).sourceBranchByKey, { [SHOP.key]: 'dev', [DOCS.key]: 'main' });
  assert.equal(member(DOCS).querySelector('option[value="gone/x"]'), null);
});

test('Run on the source branch goes off with the branch it was for, also when the next task is typed before the answer', async () => {
  const release = await formWaiting(); release();
  await fill({ target: 'project', projectDir: DOCS.path, sourceBranch: 'dev', sameAsSource: true });
  const sent = start(); $('#prompt').value = 'The next task';
  assert.deepEqual([(await sent).sourceBranch, posts[0].sameAsSource], ['dev', true]);
  await app.settle(30); posts = [];
  app.go('#runs'); await app.settle(20); app.go('#new'); await app.settle(40);
  assert.deepEqual([$('#prompt').value, $('#sameAsSource').checked, $('#sourceBranch').value], ['The next task', false, 'main']);
  const body = await start();
  assert.deepEqual([body.sourceBranch, !!body.sameAsSource], ['main', false]);
});

test('Reuse last task brings back the branch the task ran on, unless the person has picked one since', async () => {
  const release = await formWaiting(); release();
  const again = async () => {
    await fill({ target: 'project', projectDir: DOCS.path, sourceBranch: 'dev', sameAsSource: true });
    await start(); await app.settle(20); posts = [];
    app.go('#projects'); await app.settle(40); app.go('#new'); await app.settle(40);
  };
  await again(); $('#reuse-task-btn').click();
  assert.equal($('#featureBranch').value, 'dev', 'the branch field names it too');
  await app.settle(20);
  let body = await start();
  assert.deepEqual([body.sourceBranch, body.sameAsSource], ['dev', true]);
  await app.settle(20); posts = [];
  await again();
  $('#sourceBranch').value = 'main'; $('#sourceBranch').dispatchEvent(new app.window.Event('change', { bubbles: true }));
  $('#reuse-task-btn').click(); await app.settle(20);
  body = await start();
  assert.equal(body.sourceBranch, 'main');
});

test('a member picked by hand while the start is on its way: the others still give up the card’s branch', async () => {
  const release = await formWaiting(); release();
  await fill({ target: 'workspace', workspaceId: WORKSPACE.id, sourceBranch: 'dev' });
  const sent = start(); member(SHOP).value = 'main'; member(SHOP).dispatchEvent(new app.window.Event('change', { bubbles: true }));
  await sent; await app.settle(30);
  assert.deepEqual([member(SHOP).value, member(DOCS).value], ['main', 'main']);
});

test('a refused start keeps the branch, and so does an accepted one with the preset that names it still on', async () => {
  const release = await formWaiting(); release();
  await fill({ target: 'project', projectDir: DOCS.path, sourceBranch: 'dev' });
  $('#prompt').value = ''; $('#run-form').dispatchEvent(new app.window.Event('submit', { bubbles: true, cancelable: true })); await app.settle(20);
  assert.equal($('#sourceBranch').value, 'dev');
  await fill({ target: 'project', projectDir: DOCS.path, presetId: PRESET.id });
  await start(); await app.settle(20); posts = [];
  app.go('#projects'); await app.settle(40); app.go('#new'); await app.settle(40);
  const body = await start();
  assert.deepEqual([body.presetId, body.sourceBranch], [PRESET.id, 'dev']);
  await presetOff();
});

test('a card that fills the form while a start is on its way keeps its branch when that start is accepted', async () => {
  const release = await formWaiting(); release();
  await fill({ target: 'project', projectDir: DOCS.path, sourceBranch: 'dev' });
  const [answer, accept] = held({ ok: true, status: 200, json: async () => ({ runId: 'run-1', status: 'running' }) });
  runAnswer = answer;
  await start(); posts = [];
  await fill({ target: 'project', projectDir: DOCS.path, sourceBranch: 'dev' });
  accept(); await app.settle(30);
  app.go('#runs'); await app.settle(20); app.go('#new'); await app.settle(40);
  assert.equal((await start()).sourceBranch, 'dev');
});

test('a workspace card gets its workflow, also when the setup of the form comes last', async () => {
  const release = await formWaiting(); release();
  const [answer, letConfig] = held({ ok: true, status: 200, json: async () => ({ config: { steps: {}, customModels: [], activeWorkflowId: 'wf_auto' }, models: [], efforts: [] }) });
  config = answer;
  app.window.__np.openNewPipeline({ prompt: 'Do it', title: 'Late', workflowId: 'wf_default', target: 'workspace', workspaceId: WORKSPACE.id, sourceBranchByKey: { [DOCS.key]: 'dev' } });
  await app.settle(40); letConfig(); await app.settle(60);
  await waitFor(() => $('#title').value === 'Late');
  const body = await start();
  assert.deepEqual([$('#workflowSelect').value, body.workflowId, body.sourceBranchByKey[DOCS.key]], ['wf_default', 'wf_default', 'dev']);
});

const type = (sel, text) => { $(sel).value = text; $(sel).dispatchEvent(new app.window.Event('input', { bubbles: true })); };
const boxes = ['#prompt', '#promptMarkdown', '[data-plan-request]', '#title', '#featureBranch'];
const texts = () => boxes.map((sel) => $(sel).value);
for (const [name, card, box, untouched] of [
  ['a workspace card', { prompt: 'Card text' }, 0, ['Card text', '', '', 'Late', 'feat/card']],
  ['a Markdown card', { promptMarkdown: 'Card markdown' }, 1, ['', 'Card markdown', '', 'Late', 'feat/card']],
  ['a rerun of a plan', { prompt: 'Card request', plan: { markdown: '# Plan' }, rerun: { setup: null, broken: [], missing: [] } }, 2, ['', '', 'Card request', 'Late', 'feat/card']],
]) {
  test(`${name} that lands late leaves what the person typed meanwhile, and fills in all the rest`, async () => {
    for (const at of [[], [box], [3], [4]]) {
      const release = await formWaiting(); release();
      for (const sel of boxes) type(sel, '');
      type('#prompt', 'From before');
      const [answer, letConfig] = held({ ok: true, status: 200, json: async () => ({ config: { steps: {}, customModels: [], activeWorkflowId: 'wf_auto' }, models: [], efforts: [] }) });
      config = answer;
      app.window.__np.openNewPipeline({ title: 'Late', featureBranch: 'feat/card', workflowId: 'wf_default', target: 'workspace', workspaceId: WORKSPACE.id, ...card });
      await app.settle(30);
      for (const i of at) type(boxes[i], 'Mine');
      letConfig(); await app.settle(80);
      assert.deepEqual(texts(), untouched.map((text, i) => (at.includes(i) ? 'Mine' : text)));
      assert.equal($('#workflowSelect').value, 'wf_default');
    }
  });
}

test('a card over a preset, after the remote has answered for the preset’s branch: the row speaks of the card’s', async () => {
  const release = await formWaiting(); release();
  const remote = { name: 'origin', branches: ['main', 'dev'] };
  docsFresh = () => ok({ ...LIST, remote, sync: { base: 'dev', remote: 'origin', state: 'up-to-date' } });
  await fill({ target: 'project', projectDir: DOCS.path, sourceBranch: 'gone/x', presetId: PRESET.id, overPreset: { sourceBranch: 'gone/x' } });
  assert.equal($('#sourceBranch').selectedOptions[0].textContent, 'gone/x (not found)');
  await waitFor(() => /There is no branch gone\/x here/.test($('#bt-project-outcome').textContent));
  await presetOff();
});

test('a member’s remote that answers for the branch before: the row speaks of the branch that is picked now', async () => {
  const release = await formWaiting(); release();
  const [answer, letRemote] = held({ ok: true, status: 200, json: async () => ({ ...LIST, remote: { name: 'origin', branches: ['main', 'dev'] }, sync: { base: 'main', remote: 'origin', state: 'up-to-date' } }) });
  docsFresh = answer;
  await target('workspace');
  member(DOCS).value = 'dev'; member(DOCS).dispatchEvent(new app.window.Event('change', { bubbles: true }));
  letRemote(); await app.settle(20);
  await waitFor(() => app.calls.some((c) => /\/api\/sync\?projectDir=.*docs&base=dev/.test(c.url)));
  assert.doesNotMatch(member(DOCS).closest('.ws-src-row').querySelector('.bt-outcome').textContent, /Up to date/);
});

test('at the Simple level a branch that only the remote has no longer holds the block open once it is found', async () => {
  const release = await formWaiting('#new', 'simple'); release();
  const [answer, letRemote] = held({ ok: true, status: 200, json: async () => ({ ...LIST, remote: { name: 'origin', branches: ['main', 'release'] }, sync: { base: 'release', remote: 'origin', state: 'remote-only' } }) });
  shopFresh = answer;
  await fill({ target: 'workspace', workspaceId: WORKSPACE.id, sourceBranchByKey: { [SHOP.key]: 'release' } });
  assert.equal($('#branch-fields').dataset.levelKeep, '1');
  letRemote(); await app.settle(30);
  assert.deepEqual([member(SHOP).value, $('#branch-fields').dataset.levelKeep], ['release', undefined]);
});

test('at the Simple level a card that runs on the source branch keeps the branches on screen', async () => {
  const release = await formWaiting('#new', 'simple'); release();
  await fill({ target: 'project', projectDir: DOCS.path, sameAsSource: true });
  assert.deepEqual([$('#sameAsSource').checked, $('#branch-fields').dataset.levelKeep], [true, '1']);
});

test('what one card asked for does not reach the next one, nor a project picked by hand', async () => {
  const release = await formWaiting(); release();
  await fill({ target: 'project', projectDir: DOCS.path, sourceBranch: 'dev' });
  await fill({ target: 'project', projectDir: DOCS.path });
  assert.equal($('#sourceBranch').value, 'main', 'a card without a branch starts from the current one');
  await fill({ target: 'project', projectDir: DOCS.path, sourceBranch: 'dev' });
  await fill({ target: 'project' });
  assert.deepEqual([$('#projectSelect').value, $('#sourceBranch').value], [DOCS.path, 'main'], 'a card that names neither project nor branch');
  await fill({ target: 'project', projectDir: DOCS.path, sourceBranch: 'dev' });
  for (const p of [SITE, DOCS]) {
    await pickProject(p);
    assert.equal($('#sourceBranch').value, 'main', p.name);
  }
});

test('a wanted branch that is not in the list is said to be missing, and is still what Start sends', async () => {
  const release = await formWaiting(); release();
  await fill({ target: 'workspace', workspaceId: WORKSPACE.id, sourceBranchByKey: { [DOCS.key]: 'gone/x' } });
  assert.equal(member(DOCS).selectedOptions[0].textContent, 'gone/x (not found)');
  assert.match(member(DOCS).closest('.ws-src-row').querySelector('.bt-outcome').textContent, /There is no branch gone\/x here/);
  assert.match(member(SHOP).closest('.ws-src-row').querySelector('.bt-outcome').textContent, /No remote/);
  assert.equal($('#branch-fields').dataset.levelKeep, '1', 'at every level of the page');
  assert.equal((await start()).sourceBranchByKey[DOCS.key], 'gone/x');
});

test('a branch name that holds markup is shown as text and adds no element', async () => {
  const release = await formWaiting(); release();
  const name = '<img/src=x/onerror=alert(1)>';
  await fill({ target: 'project', projectDir: DOCS.path, sourceBranch: name });
  await waitFor(() => /There is no branch/.test($('#bt-project-outcome').textContent));
  assert.ok($('#bt-project-outcome').textContent.includes(name));
  assert.equal($('#bt-project-outcome img'), null);
});
