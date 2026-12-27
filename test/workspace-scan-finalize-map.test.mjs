import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { rm, writeFile, readFile } from 'node:fs/promises';
import { basename, join } from 'node:path';

import { templateRepo } from './helpers/git-dir.mjs';
import { useTempHome } from './helpers/temp-home.mjs';
import { sampleMap, DISPLAYS } from './helpers/wsmap-stored.mjs';
import { projectKey } from '../src/core/store.mjs';
import { createWorkspace, readWorkspace, workspaceKey, readWorkspaceMap, setWorkspaceEdgeState, addWorkspaceManualEdge } from '../src/core/workspaces.mjs';
import { finalizeWorkspaceScan, WORKSPACE_SCAN_OUTPUT_FILE, WORKSPACE_MAP_FILE, WORKSPACE_SYNTHESIS_FILE } from '../src/core/workspace-scan-run.mjs';
import { renderWorkspaceDescription } from '../src/shared/workspace-map/render.mjs';
import { tmpDir } from './helpers/tmp.mjs';

useTempHome(after);
const created = [];
after(() => Promise.all(created.map((d) => rm(d, { recursive: true, force: true, maxRetries: 3 }))));

function freshRepo() {
  const dir = templateRepo('wsmap', { branch: 'main', user: true, files: { 'README.md': '# hi\n' } });
  created.push(dir);
  return dir;
}
function membersOf(paths) {
  const sorted = [...paths].sort((x, y) => (projectKey(x) < projectKey(y) ? -1 : 1));
  return { keys: sorted.map((p) => projectKey(p)), names: sorted.map((p) => basename(p)) };
}
async function runFolder({ name, map, synthesis, graphJson = null, markdown = true }) {
  const dir = tmpDir('worca-cc-wsmap-pl-');
  created.push(dir);
  if (markdown) await writeFile(join(dir, WORKSPACE_SCAN_OUTPUT_FILE), renderWorkspaceDescription({ name, map, synthesis, budget: 300 }));
  if (map) await writeFile(join(dir, WORKSPACE_MAP_FILE), JSON.stringify(map));
  if (synthesis) await writeFile(join(dir, WORKSPACE_SYNTHESIS_FILE), JSON.stringify(synthesis));
  if (graphJson) await writeFile(join(dir, 'workspace-graph.json'), graphJson);
  return dir;
}

test('a first scan with a map creates the workspace and stores map + synthesis, origin generated', async () => {
  const a = await freshRepo();
  const b = await freshRepo();
  const { keys, names } = membersOf([a, b]);
  const { map, synthesis } = sampleMap({ keys, names, name: 'Mapped' });
  const id = workspaceKey({ name: 'Mapped', projectPaths: [a, b] });
  const res = await finalizeWorkspaceScan({ workspaceId: id, name: 'Mapped', projectPaths: [a, b], pipelineDir: await runFolder({ name: 'Mapped', map, synthesis }) });
  assert.deepEqual(res, { outcome: 'created', workspaceId: id });
  const stored = await readWorkspaceMap(id);
  assert.deepEqual(stored.map, map);
  assert.equal(stored.synthesis.overview, synthesis.overview);
  assert.equal(stored.descriptionOrigin, 'generated');
  const ws = await readWorkspace(id);
  for (const d of Object.values(DISPLAYS)) assert.ok(ws.description.includes(d), d);
  assert.equal(ws.mapSummary.edges, 3);
  const steps = ws.description.split('## Suggested change order')[1].match(/^\d+\. .*$/gm);
  assert.deepEqual(steps.map((line) => names.filter((n) => line.includes(n))), [[names[1]], [names[0]]], 'the project that gives an API changes before the one that uses it');
});

test('a re-scan keeps the overrides and re-applies them: a rejected edge stays out of the new description', async () => {
  const a = await freshRepo();
  const b = await freshRepo();
  const ws = await createWorkspace({ name: 'Rescan Map', projectPaths: [a, b] });
  const { map, synthesis, ids } = sampleMap({ keys: ws.projectKeys, names: ws.projectPaths.map((p) => basename(p)), name: ws.name });
  await finalizeWorkspaceScan({ workspaceId: ws.id, name: ws.name, projectPaths: [a, b], pipelineDir: await runFolder({ name: ws.name, map, synthesis }) });
  await setWorkspaceEdgeState(ws.id, ids.http, 'rejected');
  const manual = await addWorkspaceManualEdge(ws.id, { from: ws.projectKeys[1], to: ws.projectKeys[0], kind: 'db', display: 'table zz_audit' });

  const folder = await runFolder({ name: ws.name, map: { ...map, runId: 'run00002' }, synthesis });
  assert.ok((await readFile(join(folder, WORKSPACE_SCAN_OUTPUT_FILE), 'utf8')).includes(DISPLAYS.http), 'precondition');
  const res = await finalizeWorkspaceScan({ workspaceId: ws.id, name: ws.name, projectPaths: [a, b], pipelineDir: folder });
  assert.deepEqual(res, { outcome: 'updated', workspaceId: ws.id });
  const stored = await readWorkspaceMap(ws.id);
  assert.equal(stored.map.runId, 'run00002');
  assert.equal(stored.overrides.edges[ids.http].state, 'rejected', 'finalize never touches the overrides');
  assert.equal(stored.overrides.manual[0].id, manual.edge.id);
  const text = (await readWorkspace(ws.id)).description;
  assert.ok(!text.includes(DISPLAYS.http), 'the rejected edge is re-applied');
  assert.ok(text.includes('table zz_audit'), 'the manual edge is re-applied');
});

