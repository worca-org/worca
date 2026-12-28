import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { loadAgentRegistry } from '../src/core/agent-registry.mjs';
import { tmpDir } from './helpers/tmp.mjs';

const tmpDirs = [];
after(async () => {
  await Promise.all(tmpDirs.map((d) => rm(d, { recursive: true, force: true })));
});

test('CANARY: the workspaceScanner sidecar declares its typed ports and fanOut (the scan\'s survey stage)', () => {
  const reg = loadAgentRegistry();
  assert.equal(reg.workspaceScanner.metaVersion, 2);
  assert.deepEqual(reg.workspaceScanner.inputs.map((p) => p.id), ['brief']);
  assert.deepEqual(reg.workspaceScanner.outputs.map((p) => p.id), ['survey']);
  assert.equal(reg.workspaceScanner.placeable, false, 'off-pipeline: never placeable on a canvas');
  assert.equal(reg.workspaceScanner.fanOut, true);
});

test('workspaceReviewer mirrors reviewer wiring (code->review->implementer loop)', () => {
  const reg = loadAgentRegistry();
  assert.equal(reg.workspaceReviewer.runnerType, 'verifier');
  assert.deepEqual(reg.workspaceReviewer.outputs.map((p) => p.id), reg.reviewer.outputs.map((p) => p.id));
  assert.deepEqual(reg.workspaceReviewer.inputs.map((p) => p.id), reg.reviewer.inputs.map((p) => p.id));
  assert.equal(reg.workspaceReviewer.fanOut, true);
});

test('scope coercion fails SAFE: a bogus scope value coerces to "project" (visible, not hidden)', async () => {
  const dir = tmpDir('worca-cc-scope-');
  tmpDirs.push(dir);
  await writeFile(join(dir, 'typoAgent.meta.json'), JSON.stringify({
    key: 'typoAgent', displayName: 'Typo', description: 'd', color: 'blue',
    icon: '<path d="M0 0"/>', agentFile: 'worca-cc-typo.md',
    runnerType: 'producer', order: 9, scope: 'workspace-onlyy',
  }), 'utf8');
  await writeFile(join(dir, 'wsOnly.meta.json'), JSON.stringify({
    key: 'wsOnly', displayName: 'WS', description: 'd', color: 'blue',
    icon: '<path d="M0 0"/>', agentFile: 'worca-cc-ws.md',
    runnerType: 'producer', order: 10, scope: 'workspace-only',
  }), 'utf8');

  const reg = loadAgentRegistry(dir);
  assert.equal(reg.typoAgent.scope, 'project', 'a typo coerces to project (fails safe to visible)');
  assert.equal(reg.wsOnly.scope, 'workspace-only', 'the exact marker is preserved');
  for (const m of Object.values(loadAgentRegistry())) {
    assert.ok(m.scope === 'project' || m.scope === 'workspace-only', `bad scope for ${m.key}: ${m.scope}`);
  }
});
