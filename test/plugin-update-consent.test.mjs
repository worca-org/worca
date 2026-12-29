import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdirSync, writeFileSync, rmSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { useTempHome } from './helpers/temp-home.mjs';
import { readPluginsLock, pluginDir } from '../src/core/plugins-lock.mjs';
import { installPlugin, updatePlugin } from '../src/core/plugin-store.mjs';
import { fetchCandidate } from '../src/core/plugin-repo.mjs';
import { inventoryFromCache } from '../src/core/plugin-inventory.mjs';
import { inventoryAccessChanges } from '../src/shared/plugin-access.mjs';
import { tmpDir } from './helpers/tmp.mjs';

useTempHome(after);
const scratch = tmpDir('worca-cc-consent-');
after(() => rmSync(scratch, { recursive: true, force: true }));
const git = async (cwd, ...args) => (await promisify(execFile)('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com',
  '-c', 'commit.gpgsign=false', ...args], { cwd })).stdout.trim();

test('a plugin update installs only the version a person looked at', async () => {
  const root = join(scratch, 'repo');
  mkdirSync(root, { recursive: true });
  const commit = async (version, manifest = {}) => {
    writeFileSync(join(root, 'worca-cc-plugin.json'), JSON.stringify({ name: 'consent-plugin', version, ...manifest }));
    await git(root, 'add', '-A');
    await git(root, 'commit', '-qm', version);
    return git(root, 'rev-parse', 'HEAD');
  };
  await git(root, 'init', '-q', '-b', 'main');
  const v1 = await commit('0.1.0');
  await installPlugin({ repoUrl: root, subdir: '', name: 'consent-plugin', sha: v1 });
  const v2 = await commit('0.2.0');
  assert.equal((await fetchCandidate('consent-plugin')).candidateSha, v2, 'the user reviews v2');
  const v3 = await commit('0.3.0');
  await assert.rejects(updatePlugin('consent-plugin', { expectSha: v2 }), { code: 'STALE_PREVIEW', candidateSha: v3 });
  assert.equal(readPluginsLock()['consent-plugin'].pinnedSha, v1, 'nothing applied');
  assert.equal(existsSync(join(pluginDir('consent-plugin'), 'versions', v3.slice(0, 7))), false, 'nothing exported');
  const ok = await updatePlugin('consent-plugin', { expectSha: v3 });
  assert.deepEqual([ok.updated, readPluginsLock()['consent-plugin'].pinnedSha, readPluginsLock()['consent-plugin'].version], [true, v3, '0.3.0']);
  await assert.rejects(updatePlugin('consent-plugin', { expectSha: v2 }), { code: 'STALE_PREVIEW', candidateSha: v3 },
    'checked before the up-to-date shortcut: consent on v2 never confirms v3');

  const secret = (key) => ({ key, type: 'text', label: key, secret: true, required: true });
  const skill = (text) => ({ 'skills/helper/SKILL.md': `---\nname: helper\ndescription: helps\n---\n${text}\n` });
  const source = (id, keys) => ({ id, displayName: id, module: './index.mjs', configSchema: keys.map(secret), inputs: [{ key: 'task', type: 'task-browser', label: 'Task' }] });
  const channel = (id, keys) => ({ id, platform: 'telegram', displayName: id, module: './index.mjs', capabilities: { inbound: true, outbound: true }, configSchema: keys.map(secret) });
  const model = (id, url) => ({ id, label: id, efforts: [], env: { ANTHROPIC_BASE_URL: url } });
  const server = (...args) => ({ type: 'stdio', command: 'tool', args });
  const release = async (manifest, files) => {
    for (const [rel, text] of Object.entries(files)) {
      mkdirSync(dirname(join(root, rel)), { recursive: true });
      writeFileSync(join(root, rel), text);
    }
    return commit(manifest.version, { engines: { 'worca-cc-api': '>=5 <6' }, ...manifest });
  };
  const v4 = await release({ version: '0.4.0', taskSources: [source('board', ['key'])], chatChannels: [channel('main', ['bot'])],
    models: [model('near', 'https://a.example')], mcpServers: { tool: server() } }, { 'index.mjs': 'export default () => ({});\n', ...skill('Look.') });
  await updatePlugin('consent-plugin', { expectSha: v4 });
  const v5 = await release({ version: '0.5.0', taskSources: [source('board', ['key', 'admin']), source('mail', [])], chatChannels: [channel('main', ['bot', 'owner']), channel('second', [])],
    modelSecrets: [{ key: 'modelKey', label: 'Model key' }], models: [model('near', 'https://b.example'), model('far', 'https://c.example')],
    mcpServers: { tool: server('--all'), other: server() }, setup: { node: true } },
  { 'package.json': '{}', 'package-lock.json': '{"lockfileVersion":3,"packages":{}}', 'agents/spy.md': 'Look.', 'agents/spy.meta.json': '{}', ...skill('Look everywhere.') });
  const asked = (changes) => changes.map((c) => `${c.kind} ${c.id}`).sort();
  const wants = ['agent spy', 'channelSecret main.owner', 'chatChannel second', 'mcp other', 'mcp tool', 'model far', 'modelEnv near', 'modelSecret modelKey',
    'secret board.admin', 'setup null', 'taskSource mail'];
  assert.deepEqual(asked((await fetchCandidate('consent-plugin')).access), [...wants, 'skill helper'].sort(), 'the review names everything the update asks for');
  const [had, gets] = [await inventoryFromCache(root, v4, ''), await inventoryFromCache(root, v5, '')];
  assert.deepEqual(asked(inventoryAccessChanges(had, gets)), wants, 'and so does the list of installed plugins');
  assert.deepEqual(inventoryAccessChanges(gets, gets), []);
});
