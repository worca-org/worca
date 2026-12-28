import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdirSync, writeFileSync, rmSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { useTempHome } from './helpers/temp-home.mjs';
import { addPluginRepo } from '../src/core/plugin-repo.mjs';
import { tmpDir } from './helpers/tmp.mjs';

useTempHome(after);
const execFileP = promisify(execFile);
const scratch = tmpDir('worca-cc-repo-');
after(() => rmSync(scratch, { recursive: true, force: true }));

async function git(cwd, ...args) {
  const { stdout } = await execFileP('git', [
    '-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args,
  ], { cwd });
  return stdout.trim();
}
function writeTree(root, files) {
  for (const [rel, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), content);
  }
}
const MANIFEST = (name) => JSON.stringify({
  name, version: '0.1.0',
  taskSources: [{ id: 'src', module: './index.mjs', inputs: [{ key: 'task', type: 'task-browser' }] }],
});
async function makeRepo(dirName, files) {
  const root = join(scratch, dirName);
  mkdirSync(root, { recursive: true });
  await git(root, 'init', '-q', '-b', 'main');
  await git(root, 'config', 'core.autocrlf', 'false');
  writeTree(root, files);
  await git(root, 'add', '-A');
  await git(root, 'commit', '-qm', 'c1');
  return { root, sha: await git(root, 'rev-parse', 'HEAD') };
}

const MP_MANIFEST = (plugins, extra = {}) => JSON.stringify({
  name: 'Test Market', description: 'fixture marketplace', plugins, ...extra,
});

test('a marketplace that names a plugin folder like a git option cannot make git write a file', async () => {
  const planted = join(scratch, 'planted');
  const { root } = await makeRepo('mkt-inject', {
    'worca-cc-marketplace.json': MP_MANIFEST([`--output=${planted}`]),
    'plugins/ok/worca-cc-plugin.json': MANIFEST('ok-plugin'),
    'plugins/ok/index.mjs': 'export default () => ({});\n',
  });
  const r = await addPluginRepo(root);
  assert.equal(r.warnings.length > 0, true);
  assert.equal(existsSync(planted), false);
  assert.deepEqual(r.discovered.map((d) => d.name), []);
});
