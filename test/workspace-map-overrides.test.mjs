import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { rm } from 'node:fs/promises';
import { basename } from 'node:path';

import { templateRepo } from './helpers/git-dir.mjs';
import { useTempHome } from './helpers/temp-home.mjs';
import { sampleMap, DISPLAYS } from './helpers/wsmap-stored.mjs';
import { createWorkspace, readWorkspace, updateWorkspace, readWorkspaceMap, saveWorkspaceScanResult, setWorkspaceEdgeState, addWorkspaceManualEdge, regenerateWorkspaceDescription, removeWorkspaceMember } from '../src/core/workspaces.mjs';

useTempHome(after);
const created = [];
after(() => Promise.all(created.map((d) => rm(d, { recursive: true, force: true, maxRetries: 3 }))));

function freshRepo() {
  const dir = templateRepo('wsmap', { branch: 'main', user: true, files: { 'README.md': '# hi\n' } });
  created.push(dir);
  return dir;
}
let seq = 0;
async function scanned() {
  const a = await freshRepo();
  const b = await freshRepo();
  const ws = await createWorkspace({ name: `Ovr WS ${++seq}`, projectPaths: [a, b] });
  const sample = sampleMap({ keys: ws.projectKeys, names: ws.projectPaths.map((p) => basename(p)), name: ws.name });
  await saveWorkspaceScanResult(ws.id, { map: sample.map, synthesis: sample.synthesis });
  return { ws, ...sample, from: ws.projectKeys[0], to: ws.projectKeys[1] };
}
const desc = async (id) => (await readWorkspace(id)).description;

test('a hand-edited description is never overwritten by an override or a new name; Regenerate applies them; a project that leaves takes only its own links along', async () => {
  const { ws, ids } = await scanned();
  await updateWorkspace(ws.id, { description: 'my own words' });
  const rej = await setWorkspaceEdgeState(ws.id, ids.http, 'rejected');
  assert.equal(rej.rerendered, false);
  assert.equal(await desc(ws.id), 'my own words');
  const add = await addWorkspaceManualEdge(ws.id, { from: ws.projectKeys[1], to: ws.projectKeys[0], kind: 'db', display: 'table zz_audit' });
  assert.equal(add.rerendered, false);
  assert.equal(await desc(ws.id), 'my own words');
  await updateWorkspace(ws.id, { name: `${ws.name} renamed` });
  assert.equal(await desc(ws.id), 'my own words');
  assert.equal((await readWorkspaceMap(ws.id)).descriptionOrigin, 'edited');
  const regen = await regenerateWorkspaceDescription(ws.id);
  assert.ok(!regen.description.includes(DISPLAYS.http), 'the rejection applies');
  assert.ok(regen.description.includes('table zz_audit'), 'the manual edge applies');

  const trio = await createWorkspace({ name: 'Three', projectPaths: [freshRepo(), freshRepo(), freshRepo()] });
  const [a, b, c] = trio.projectKeys;
  const { map, synthesis, ids: links } = sampleMap({ keys: trio.projectKeys, names: trio.projectPaths.map((p) => basename(p)), name: trio.name });
  await saveWorkspaceScanResult(trio.id, { map, synthesis });
  await setWorkspaceEdgeState(trio.id, links.http, 'rejected');
  await setWorkspaceEdgeState(trio.id, links.topic, 'confirmed');
  await addWorkspaceManualEdge(trio.id, { from: b, to: a, kind: 'db', display: 'table stays' });
  await addWorkspaceManualEdge(trio.id, { from: c, to: a, kind: 'db', display: 'table goes' });
  const before = (await readWorkspaceMap(trio.id)).overrides;
  await updateWorkspace(trio.id, { policyProject: trio.projectPaths[0] });
  await removeWorkspaceMember(trio.id, trio.projectPaths[2]);
  assert.deepEqual((await readWorkspaceMap(trio.id)).overrides, { ...before, manual: before.manual.filter((m) => m.display === 'table stays') });
  assert.equal((await readWorkspace(trio.id)).policyProject, trio.projectPaths[0], 'the project whose team rules hold is still a member');
});

