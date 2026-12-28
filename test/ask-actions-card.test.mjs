import { test, after } from 'node:test';
import assert from 'node:assert/strict';

import { useTempHome } from './helpers/temp-home.mjs';
import { templateRepo } from './helpers/git-dir.mjs';
import { applyActionsChange, validateActionsChange } from '../src/core/ask/actions-deps.mjs';
import { readProjectActions, writeProjectActions } from '../src/core/config.mjs';
import { insertProject } from '../src/core/projects.mjs';
import { createWorkspace, readWorkspaceStacks, updateWorkspaceStacks } from '../src/core/workspaces.mjs';

useTempHome(after);

const RUN = { id: 'run', label: 'Run', kind: 'service', cmd: 'npm start', env: [{ name: 'PORT', type: 'port', value: 'auto' }],
  openUrl: 'http://localhost:{PORT}', ready: { kind: 'port', port: 'PORT' } };
const TEST = { id: 'test', label: 'Test', kind: 'task', cmd: 'npm test' };

test('apply: a card made before the actions or the stacks changed is refused, and the newer ones stay', async () => {
  const dirs = ['one', 'two'].map((name) => templateRepo(`askact-${name}`, { branch: 'main', user: true, files: { 'package.json': '{}\n' } }));
  const [project] = dirs.map((path, i) => insertProject({ name: `p${i}`, path, vcs: 'git' }));
  const ws = await createWorkspace({ name: 'Act WS', projectPaths: dirs });
  const withToken = (value) => ({ ...RUN, env: [...RUN.env, { name: 'API_TOKEN', type: 'text', value }] });
  writeProjectActions(project.key, { actions: [withToken('old-value'), TEST] });
  const card = (await validateActionsChange({ kind: 'project', projectKey: project.key, actions: [withToken('old-value')] })).card;
  writeProjectActions(project.key, { actions: [withToken('new-value'), TEST] });
  await assert.rejects(applyActionsChange(card), { code: 'STALE' });
  assert.match(JSON.stringify(readProjectActions(project.key)), /new-value/);
  const again = (await validateActionsChange({ kind: 'project', projectKey: project.key, actions: [withToken('new-value')] })).card;
  assert.equal((await applyActionsChange(again)).ok, true, 'a card of the actions as they are applies');

  const dev = { id: 'dev', label: 'Dev', kind: 'service', steps: [{ member: project.key, action: 'run', env: [] }] };
  const other = (label) => [dev, { ...dev, id: 'two', label }];
  const stacks = (await validateActionsChange({ kind: 'stacks', workspaceId: ws.id, stacks: other('Second') })).card;
  await updateWorkspaceStacks(ws.id, other('Meanwhile'));
  await assert.rejects(applyActionsChange(stacks), { code: 'STALE' });
  assert.deepEqual(readWorkspaceStacks(ws.id).map((s) => s.label), ['Dev', 'Meanwhile']);
});
