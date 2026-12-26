import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { rm } from 'node:fs/promises';
import { _resetForTests } from '../src/core/db.mjs';
import { seedPipelineRow } from './helpers/db-seed.mjs';
import { writeStoreMeta, listAllPipelines } from '../src/core/artifacts.mjs';
import { tmpDir } from './helpers/tmp.mjs';

let home, prevHome;
const WKEY = 'ws-abcd1234';
const MEMBERS = ['/repos/worca-api', '/repos/worca-web', '/repos/worca-docs'];

before(async () => {
  home = tmpDir('worca-cc-wsscope-');
  prevHome = process.env.WORCA_HOME;
  process.env.WORCA_HOME = home;
  _resetForTests();
  writeStoreMeta(WKEY, 'workspace', { key: WKEY, name: 'Platform', projectPaths: MEMBERS });
  seedPipelineRow({
    id: 'pipe-ws000001', projectKey: `workspaces/${WKEY}`, workspaceKey: WKEY,
    target: 'workspace', title: 'interrupted by a restart', status: 'interrupted',
  });
});

after(async () => {
  _resetForTests();
  if (prevHome === undefined) delete process.env.WORCA_HOME; else process.env.WORCA_HOME = prevHome;
  await rm(home, { recursive: true, force: true });
});

test('a workspace history row names every member, not just the primary', async () => {
  const rows = await listAllPipelines({ lite: true });
  const row = rows.find((r) => r.id === 'pipe-ws000001');
  assert.ok(row, 'the seeded workspace pipeline is missing from the listing');
  assert.equal(row.target, 'workspace');
  assert.equal(row.projectDir, MEMBERS[0], 'projectDir is still the primary member');
  assert.deepEqual(row.projectNames, ['worca-api', 'worca-web', 'worca-docs']);

  const inScope = (r, scope) => !scope
    || String(r.projectDir || '').split(/[\\/]/).filter(Boolean).pop() === scope
    || (r.projectNames || []).includes(scope);
  for (const name of ['worca-api', 'worca-web', 'worca-docs']) {
    assert.equal(inScope(row, name), true, `a chat scoped to ${name} cannot see the run`);
  }
  assert.equal(inScope(row, 'some-other-project'), false, 'and the scope still excludes non-members');
});
