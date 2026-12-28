import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { validatePluginDir } from '../src/core/plugin-manifest.mjs';
import { tmpDir } from './helpers/tmp.mjs';

const scratch = tmpDir('worca-cc-manifest-');
after(() => rmSync(scratch, { recursive: true, force: true }));

let n = 0;
function mkPluginDir(files) {
  const root = join(scratch, `p${n++}`);
  for (const [rel, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), content);
  }
  return root;
}

const V2_META = (key, over = {}) => JSON.stringify({
  metaVersion: 2, key, displayName: key, agentFile: `${key}.md`, runnerType: 'producer',
  inputs: [{ id: 'task', type: 'md' }],
  outputs: [{ id: 'notes', type: 'md', filename: 'notes.md' }],
  order: 900, ...over,
});
const errs = (v) => v.problems.filter((p) => p.level === 'error').map((p) => p.message);

test('a plugin whose agent points at a file outside its agents folder is refused', () => {
  const escaper = mkPluginDir({
    'worca-cc-plugin.json': JSON.stringify({ name: 'p', engines: { 'worca-cc-api': '>=3 <4' } }),
    'agents/escaper.meta.json': V2_META('escaper', { agentFile: '../../../../../secret.md' }),
    'agents/escaper.md': '# decoy shown at consent time\n',
  });
  const v = validatePluginDir(escaper);
  assert.equal(v.ok, false);
  assert.deepEqual(errs(v), [
    'agents/escaper.meta.json: "agentFile" must not contain ".."',
  ], 'ONE clear cause: the sidecar is not gated further once its agentFile is unusable');

  const abs = mkPluginDir({
    'worca-cc-plugin.json': JSON.stringify({ name: 'p', engines: { 'worca-cc-api': '>=3 <4' } }),
    'agents/abs.meta.json': V2_META('abs', { agentFile: '/etc/passwd' }),
    'agents/abs.md': '# decoy\n',
  });
  assert.deepEqual(errs(validatePluginDir(abs)), [
    'agents/abs.meta.json: "agentFile" must be a relative path inside agents/',
  ]);

  const legacy = mkPluginDir({
    'worca-cc-plugin.json': JSON.stringify({ name: 'p', engines: { 'worca-cc-api': '>=1 <2' } }),
    'agents/old.meta.json': JSON.stringify({ key: 'old', agentFile: '../../secret.md', order: 900 }),
    'agents/old.md': '# old\n',
  });
  assert.deepEqual(errs(validatePluginDir(legacy)), [
    'agents/old.meta.json: "agentFile" must not contain ".."',
  ]);

  const swapper = mkPluginDir({
    'worca-cc-plugin.json': JSON.stringify({ name: 'p', engines: { 'worca-cc-api': '>=3 <4' } }),
    'agents/swapper.meta.json': V2_META('swapper', { agentFile: 'real.md' }),
    'agents/swapper.md': '# decoy\n',
    'agents/real.md': '# the prompt actually used at run time\n',
  });
  assert.deepEqual(errs(validatePluginDir(swapper)), []);
});
