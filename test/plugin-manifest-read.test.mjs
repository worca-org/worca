// test/plugin-manifest-read.test.mjs — one reader for an installed plugin's manifest, and the answers of the loops
// that use it (agents, scripts, skills, assets, models, chat channels, task sources) over a lock with odd entries.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, renameSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { useTempHome } from './helpers/temp-home.mjs';
import { tmpDir } from './helpers/tmp.mjs';
import { pluginCurrentDir, pluginDir, readPluginsLock, writePluginsLock } from '../src/core/plugins-lock.mjs';
import { WORCA_PLUGIN_APIS } from '../src/core/plugin-api.mjs';
import { pluginManifest } from '../src/core/plugin-manifest-read.mjs';
import { pluginAgentLayers } from '../src/core/agent-registry.mjs';
import { pluginAssetDirs, pluginSkillDirs } from '../src/core/skills.mjs';
import { allPluginModels } from '../src/core/plugin-models.mjs';
import { discoverChannels } from '../src/core/chat/channel-host.mjs';
import { listTaskSources } from '../src/core/sources.mjs';

useTempHome(after);

const FILE = 'worca-cc-plugin.json';
const link = (target, at) => symlinkSync(target, at, process.platform === 'win32' ? 'junction' : 'dir');
/** A time long past: a file of that age is one the reader may remember. */
const LONG_AGO = new Date('2026-01-01T00:00:00Z');
const age = (file, at = LONG_AGO) => utimesSync(file, at, at);

/** A plugin linked to a folder of its own, as `worca plugin link` leaves it: `current` leads to the author's checkout. */
function linkPlugin(name, manifest, { entry = {}, dirs = [] } = {}) {
  const checkout = tmpDir(`worca-linked-${name}-`);
  for (const d of dirs) mkdirSync(join(checkout, d));
  const file = join(checkout, FILE);
  if (manifest !== undefined) { writeFileSync(file, typeof manifest === 'string' ? manifest : JSON.stringify(manifest)); age(file); }
  mkdirSync(pluginDir(name), { recursive: true });
  link(checkout, pluginCurrentDir(name));
  writePluginsLock({ ...readPluginsLock(), [name]: entry });
  return { checkout, file };
}
const model = (id) => ({ models: [{ id, label: id }] });
const modelIds = () => allPluginModels().map((m) => m.id);

test('the manifest is read again after every edit of a linked plugin, whatever the edit leaves as it was', async () => {
  const { checkout, file } = linkPlugin('live', { name: 'live', version: '1.0.0' });
  const version = () => pluginManifest('live').manifest.version;
  const same = pluginManifest('live');
  assert.equal(same.manifest.version, '1.0.0');
  assert.equal(pluginManifest('live'), same, 'an unchanged file is not read again');

  writeFileSync(file, JSON.stringify({ name: 'live', version: '1.0.10' }));
  age(file);
  assert.equal(version(), '1.0.10', 'same file, same time, another size');

  const before = statSync(file);
  const next = join(checkout, 'next.json');
  writeFileSync(next, JSON.stringify({ name: 'live', version: '1.0.20' }));
  age(next);
  renameSync(next, file);
  assert.equal(statSync(file).size, before.size);
  assert.equal(version(), '1.0.20', 'same time, same size, another file under the name');

  writeFileSync(file, JSON.stringify({ name: 'live', version: '1.0.30' }));
  age(file, new Date(LONG_AGO.getTime() + 1000));
  assert.equal(version(), '1.0.30', 'same file, same size, another time');

  // Two saves inside one step of the disk's clock leave the same time, size and file: a fresh file is never remembered.
  const now = new Date();
  for (const v of ['1.0.40', '1.0.50']) {
    writeFileSync(file, JSON.stringify({ name: 'live', version: v }));
    age(file, now);
    assert.equal(version(), v);
  }
});

test('the manifest follows `current` to another version, and the lock to another set of plugins', () => {
  linkPlugin('versioned', { name: 'versioned', version: '1', ...model('one') });
  assert.ok(modelIds().includes('one'));
  const other = tmpDir('worca-linked-other-');
  writeFileSync(join(other, FILE), JSON.stringify({ name: 'versioned', version: '2', ...model('two') }));
  age(join(other, FILE));
  rmSync(pluginCurrentDir('versioned'));
  link(other, pluginCurrentDir('versioned'));
  assert.deepEqual(modelIds().filter((id) => ['one', 'two'].includes(id)), ['two']);

  const lock = readPluginsLock();
  writePluginsLock({ ...lock, versioned: { enabled: false } });
  assert.ok(!modelIds().includes('two'), 'switched off');
  writePluginsLock(lock);
  assert.ok(modelIds().includes('two'), 'and on again');
  rmSync(join(other, FILE));
  assert.ok(!modelIds().includes('two'), 'its manifest is gone');
});

test('what a manifest that cannot be used answers: the file\'s own words stay, `manifest` is null', () => {
  linkPlugin('refused', { name: 'Not A Name', engines: { 'worca-cc-api': '>=4 <5' } });
  assert.deepEqual(pluginManifest('refused'), { raw: { name: 'Not A Name', engines: { 'worca-cc-api': '>=4 <5' } }, manifest: null });
  linkPlugin('nothing', 'null');
  assert.deepEqual(pluginManifest('nothing'), { raw: null, manifest: null });
  linkPlugin('broken', '{oops');
  linkPlugin('bare', undefined);
  for (const name of ['broken', 'bare', 'not-installed', '../escape', undefined]) {
    assert.deepEqual(pluginManifest(name), { raw: undefined, manifest: null }, String(name));
  }
  const deep = 20_000;
  linkPlugin('deep', `{"name":"deep","x":${'['.repeat(deep)}${']'.repeat(deep)}}`);
  assert.equal(pluginManifest('deep').manifest.name, 'deep', 'a key Worca does not read may nest as deep as it likes');
});

test('nobody can change the shared answer', () => {
  linkPlugin('frozen', { name: 'frozen', extra: { list: [1] }, modelSecrets: [{ key: 'token' }],
    models: [{ id: 'm', env: { ANTHROPIC_BASE_URL: 'https://a.example', ANTHROPIC_AUTH_TOKEN: { secret: 'token' } } }] });
  const { raw, manifest } = pluginManifest('frozen');
  for (const change of [
    () => { raw.extra.list.push(2); },
    () => { raw.name = 'other'; },
    () => { manifest.models[0].env.ANTHROPIC_AUTH_TOKEN.secret = 'other'; },
    () => { manifest.models.length = 0; },
    () => { allPluginModels().find((m) => m.plugin === 'frozen').env.X = 'y'; },
    () => { pluginManifest('frozen').manifest = null; },
  ]) assert.throws(change, TypeError);
  assert.equal(pluginManifest('frozen').manifest.models[0].env.ANTHROPIC_AUTH_TOKEN.secret, 'token');
});

test('a plugin layer keeps the API its manifest names when the manifest is refused, and stays without one', () => {
  const layer = (name) => { const l = pluginAgentLayers().find((x) => x.plugin === name); return l && [l.builtFor, l.api]; };
  linkPlugin('agents-refused', { name: 'Not A Name', engines: { 'worca-cc-api': '>=4 <5' } }, { dirs: ['agents'] });
  assert.deepEqual(layer('agents-refused'), [4, 4], 'its agents keep their ask forms');
  linkPlugin('agents-broken', '{oops', { dirs: ['agents'] });
  assert.deepEqual(layer('agents-broken'), [null, null]);
  linkPlugin('agents-none', 'null', { dirs: ['agents'] });
  assert.deepEqual(layer('agents-none'), [null, Math.max(...WORCA_PLUGIN_APIS)], 'a file that says nothing asks for nothing');
});

test('skills come from a plugin\'s skills folder, assets from its assets folder', () => {
  linkPlugin('only-skills', { name: 'only-skills' }, { dirs: ['skills'] });
  linkPlugin('only-assets', { name: 'only-assets' }, { dirs: ['assets'] });
  const of = (dirs) => dirs.filter((d) => d.plugin.startsWith('only-'));
  assert.deepEqual(of(pluginSkillDirs()), [{ plugin: 'only-skills', dir: join(pluginCurrentDir('only-skills'), 'skills') }]);
  assert.deepEqual(of(pluginAssetDirs()), [{ plugin: 'only-assets', dir: join(pluginCurrentDir('only-assets'), 'assets') }]);
});

test('a lock entry that holds nothing: no agents, skills, assets or models, but its chat channel and task source show', () => {
  const manifest = { name: 'blank', ...model('blank-model'),
    chatChannels: [{ id: 'chat', platform: 'telegram', module: './chat.mjs' }],
    taskSources: [{ id: 'src', module: './src.mjs', inputs: [{ key: 'task', type: 'task-browser' }] }] };
  const shown = () => ({ agents: pluginAgentLayers().some((l) => l.plugin === 'blank'), skills: pluginSkillDirs().some((d) => d.plugin === 'blank'),
    assets: pluginAssetDirs().some((d) => d.plugin === 'blank'), models: modelIds().includes('blank-model'),
    channel: discoverChannels().some((c) => c.plugin === 'blank'), source: listTaskSources().some((s) => s.plugin === 'blank') });
  linkPlugin('blank', manifest, { dirs: ['agents', 'skills', 'assets'] });
  assert.deepEqual(shown(), { agents: true, skills: true, assets: true, models: true, channel: true, source: true });
  writePluginsLock({ ...readPluginsLock(), blank: null });
  assert.deepEqual(shown(), { agents: false, skills: false, assets: false, models: false, channel: true, source: true });
  writePluginsLock({ ...readPluginsLock(), blank: { enabled: false } });
  assert.deepEqual(shown(), { agents: false, skills: false, assets: false, models: false, channel: false, source: false });
});
