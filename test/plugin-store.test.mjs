import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFile, execFileSync, spawn as spawnProc } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { promisify } from 'node:util';
import { mkdirSync, writeFileSync, rmSync, existsSync, readdirSync, readlinkSync, lstatSync, readFileSync, symlinkSync } from 'node:fs';
import { join, dirname, isAbsolute, resolve, delimiter } from 'node:path';
import { useTempHome } from './helpers/temp-home.mjs';
import { checkRows } from './helpers/rows.mjs';
import {
  pluginDir, pluginCurrentDir, pluginDataDir, readPluginsLock, pluginsLockFile, pluginsRoot, writePluginsLock,
} from '../src/core/plugins-lock.mjs';
import { writePluginConfig, createProfile } from '../src/core/plugin-config.mjs';
import { setBinding, listBindingsForScope } from '../src/core/source-bindings.mjs';
import {
  installPlugin, buildInstallInventory, runSetup, updatePlugin, uninstallPlugin,
  setPluginEnabled, listInstalledPlugins, doctorPlugin, linkPlugin,
  listOrphanPluginData, purgePluginData, pluginReferences,
  pythonNoticeFor, pythonProbeOrNull, PYTHON_MISSING_NOTICE,
  pluginExec, pluginStepName, stepLimitText, PLUGIN_EXEC_LIMITS,
} from '../src/core/plugin-store.mjs';
import { getDb } from '../src/core/db.mjs';
import { repoCacheDir } from '../src/core/plugin-repo.mjs';
import { tmpDir } from './helpers/tmp.mjs';
import { loadBudget } from './helpers/load-budget.mjs';

useTempHome(after);
process.env.WORCA_MOCK = '1';
const execFileP = promisify(execFile);
const curTarget = (name, sha7) =>
  process.platform === 'win32'
    ? resolve(pluginDir(name), 'versions', sha7)
    : join('versions', sha7);
const scratch = tmpDir('worca-cc-store-');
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
const isNpmOnAnyOs = (cmd, args) => cmd === 'npm' || /^npm /.test(cmd) || /npm-cli\.js$/i.test(args?.[0] ?? '');
function makeExec({ npmFails = false } = {}) {
  const calls = [];
  const exec = async (cmd, args, opts = {}) => {
    calls.push([cmd, ...(args ?? [])]);
    if (isNpmOnAnyOs(cmd, args)) {
      if (npmFails) throw new Error('npm ci exploded (simulated)');
      mkdirSync(join(opts.cwd, 'node_modules'), { recursive: true });
      return { stdout: '', stderr: '' };
    }
    if (cmd === 'uv') return { stdout: '', stderr: '' };
    return execFileP(cmd, args, { maxBuffer: 16 * 1024 * 1024, ...opts });
  };
  return { calls, exec };
}

const V2_SIDECAR = {
  metaVersion: 2, key: 'demoAgent', agentFile: 'demoAgent.md', displayName: 'Demo Agent',
  runnerType: 'producer', order: 90,
  inputs: [{ id: 'task', type: 'md' }],
  outputs: [{ id: 'plan', type: 'md', filename: 'plan.md' }],
};
const V2_TEMPLATE = {
  name: 'Demo Flow', version: 2, domain: 'general',
  nodes: [
    { id: 'n_task', kind: 'task', x: 40, y: 200, config: {} },
    { id: 'n_a', kind: 'agent', key: 'demoAgent', x: 320, y: 200, config: {} },
    { id: 'n_end', kind: 'end', x: 600, y: 200, config: {} },
  ],
  wires: [
    { id: 'w1', from: { node: 'n_task', port: 'task' }, to: { node: 'n_a', port: 'task' } },
    { id: 'w2', from: { node: 'n_a', port: 'plan' }, to: { node: 'n_end', port: 'result' } },
  ],
};
const V1_SIDECAR = { key: 'demoAgent', order: 90 };
const V1_TEMPLATE = { name: 'Demo Flow', steps: [[{ id: 's0', key: 'demoAgent' }]], feedbacks: [] };

const SHELL_SCRIPT = (key) => ({
  key, metaVersion: 2, displayName: key, runtime: 'shell', command: 'npm run tidy',
  inputs: [], outputs: [{ id: 'log', type: 'md', when: 'always', filename: `${key}-cycle{cycle}.md` }],
});
const PLUGIN_FILES = (name) => ({
  'worca-cc-plugin.json': JSON.stringify({
    name, version: '0.1.0', engines: { 'worca-cc-api': '>=3 <4' },
    taskSources: [{
      id: 'demo', displayName: 'Demo', module: './connector/index.mjs',
      configSchema: [{ key: 'token', type: 'text', secret: true, required: true, label: 'Token' }],
      inputs: [{ key: 'task', type: 'task-browser', label: 'Task' }],
    }],
    setup: { node: true },
  }),
  'connector/index.mjs': 'export default () => ({});\n',
  'package.json': JSON.stringify({ name, version: '0.1.0' }),
  'package-lock.json': JSON.stringify({
    name, lockfileVersion: 3,
    packages: { '': { name }, 'node_modules/left-pad': { version: '1.3.0' } },
  }),
  'agents/demoAgent.meta.json': JSON.stringify(V2_SIDECAR),
  'agents/demoAgent.md': '---\nname: demo-agent\ntools: Read, Bash\n---\nYou are demo.\n',
  'skills/demo-skill/SKILL.md': '# demo skill\n',
  'workflows/demo-flow.json': JSON.stringify(V2_TEMPLATE),
});

async function installLocal(name, files = {}) {
  const dir = join(scratch, `local-${name}`);
  writeTree(dir, { ...PLUGIN_FILES(name), ...files });
  await linkPlugin(name, dir);
  return dir;
}

async function makeOriginRepo(dirName, name, extra = {}) {
  const root = join(scratch, dirName);
  mkdirSync(root, { recursive: true });
  await git(root, 'init', '-q', '-b', 'main');
  writeTree(root, { ...PLUGIN_FILES(name), ...extra });
  await git(root, 'add', '-A');
  await git(root, 'commit', '-qm', 'c1');
  return { root, sha: await git(root, 'rev-parse', 'HEAD') };
}

const NAME = 'demo-plugin';
let origin;

test('installPlugin: happy path — export, setup, precheck, symlink swap, lock, inventory', async () => {
  origin = await makeOriginRepo('origin', NAME, { 'scripts/tidy.meta.json': JSON.stringify(SHELL_SCRIPT('tidy')) });
  const { calls, exec } = makeExec();
  const r = await installPlugin({ repoUrl: origin.root, subdir: '', name: NAME, sha: origin.sha }, { exec });
  assert.equal(r.ok, true);

  const sha7 = origin.sha.slice(0, 7);
  const current = pluginCurrentDir(NAME);
  assert.ok(lstatSync(current).isSymbolicLink());
  assert.equal(readlinkSync(current), curTarget(NAME, sha7), 'current -> versions/<sha7>');
  assert.equal(existsSync(join(current, 'worca-cc-plugin.json')), true, 'current resolves');
  assert.equal(existsSync(join(current, 'node_modules')), true, 'fake npm ci ran');
  assert.ok(calls.some((c) => isNpmOnAnyOs(c[0], c.slice(1)) && /(^| )ci( |$)/.test(c.join(' ')) && c.join(' ').includes('--ignore-scripts') && c.join(' ').includes('--omit=dev')));
  assert.deepEqual(readdirSync(pluginDir(NAME)).sort(), ['current', 'versions'], 'the swap left nothing of its own');

  const entry = readPluginsLock()[NAME];
  assert.equal(entry.repo, origin.root);
  assert.equal(entry.subdir, '');
  assert.equal(entry.pinnedSha, origin.sha);
  assert.equal(entry.version, '0.1.0');
  assert.equal(entry.enabled, true);
  assert.match(entry.installedAt, /^\d{4}-\d{2}-\d{2}T/);
  assert.match(entry.lockfileHash, /^[0-9a-f]{64}$/);

  assert.deepEqual(r.inventory.agents, [{ key: 'demoAgent', tools: ['Read', 'Bash'], forms: [], fileTypes: [] }]);
  assert.deepEqual(r.inventory.scripts, [{ key: 'tidy', runtime: 'shell', file: null, command: 'npm run tidy', cases: 0 }]);
  assert.deepEqual(r.inventory.taskSources, [{ id: 'demo', displayName: 'Demo', secrets: ['token'] }]);
  assert.deepEqual(r.inventory.skills, ['demo-skill']);
  assert.deepEqual(r.inventory.workflows, ['demo-flow']);
  assert.equal(r.inventory.depCount, 1);
  assert.match(r.inventory.setupCommands[0], /^npm ci --prefix .*--ignore-scripts --omit=dev$/);
  await assert.rejects(() => installPlugin({ repoUrl: origin.root, subdir: '', name: NAME, sha: origin.sha }, { exec }),
    /already installed/);
});

test('setPluginEnabled toggles the lock flag; listInstalledPlugins reflects it', async () => {
  setPluginEnabled(NAME, false);
  assert.equal(readPluginsLock()[NAME].enabled, false);
  let row = listInstalledPlugins().find((p) => p.name === NAME);
  assert.equal(row.enabled, false);
  setPluginEnabled(NAME, true);
  row = listInstalledPlugins().find((p) => p.name === NAME);
  assert.deepEqual(
    { enabled: row.enabled, linked: row.linked, version: row.version, pinnedSha: row.pinnedSha },
    { enabled: true, linked: false, version: '0.1.0', pinnedSha: origin.sha },
  );
  assert.deepEqual(row.contributions, { agents: 1, scripts: 1, taskSources: 1, chatChannels: 0, models: 0, mcpServers: 0, skills: 1, workflows: 1 });
  assert.throws(() => setPluginEnabled('ghost-plugin', true), /not installed/);
});

test('updatePlugin: swap to candidate; GC keeps last 2 versions; atomic swap', async () => {
  const { exec } = makeExec();
  writeFileSync(join(origin.root, 'connector/index.mjs'), 'export default () => ({ v: 2 });\n');
  await git(origin.root, 'add', '-A'); await git(origin.root, 'commit', '-qm', 'c2');
  const sha2 = await git(origin.root, 'rev-parse', 'HEAD');
  const r2 = await updatePlugin(NAME, { exec });
  assert.equal(r2.updated, true);
  assert.deepEqual(r2.commits.map((c) => c.subject), ['c2']);
  assert.equal(readlinkSync(pluginCurrentDir(NAME)), curTarget(NAME, sha2.slice(0, 7)));
  assert.equal(readPluginsLock()[NAME].pinnedSha, sha2);
  writeFileSync(join(origin.root, 'connector/index.mjs'), 'export default () => ({ v: 3 });\n');
  await git(origin.root, 'add', '-A'); await git(origin.root, 'commit', '-qm', 'c3');
  const sha3 = await git(origin.root, 'rev-parse', 'HEAD');
  await updatePlugin(NAME, { exec });
  const kept = readdirSync(join(pluginDir(NAME), 'versions')).sort();
  assert.deepEqual(kept, [sha2.slice(0, 7), sha3.slice(0, 7)].sort(), 'GC keeps current + previous only');
  assert.deepEqual(readdirSync(pluginDir(NAME)).sort(), ['current', 'versions']);
  const noop = await updatePlugin(NAME, { exec });
  assert.equal(noop.updated, false);
});

test('doctorPlugin: detects missing node_modules when setup.node; heals detection on restore', async () => {
  const cur = pluginCurrentDir(NAME);
  const link = readlinkSync(cur);
  const target = isAbsolute(link) ? link : join(pluginDir(NAME), link);
  rmSync(join(target, 'node_modules'), { recursive: true, force: true });
  const sick = await doctorPlugin(NAME);
  assert.equal(sick.ok, false);
  const dep = sick.checks.find((c) => c.id === 'node-deps');
  assert.equal(dep.ok, false);
  mkdirSync(join(target, 'node_modules'), { recursive: true });
  const well = await doctorPlugin(NAME);
  assert.equal(well.ok, true);
  for (const id of ['installed', 'current', 'manifest', 'api', 'module:demo', 'node-deps', 'lock-hash']) {
    assert.ok(well.checks.some((c) => c.id === id && c.ok), `check ${id} present+ok`);
  }
  const ghost = await doctorPlugin('ghost-plugin');
  assert.equal(ghost.ok, false);
  assert.equal(ghost.checks[0].id, 'installed');
});

test('uninstallPlugin keeps data/ by default; purge removes everything', async () => {
  await writePluginConfig(NAME, [{ key: 'token', secret: true }], { token: 'keep' });
  setBinding({ scopeType: 'project', scopeKey: 'proj-x', plugin: NAME, sourceId: 'demo' }, 'work');
  const r = await uninstallPlugin(NAME);
  assert.equal(r.ok, true);
  assert.equal(r.dataKept, true);
  assert.match(r.note, /kept/);
  assert.deepEqual(listBindingsForScope('project', 'proj-x'), [], 'bindings cleared with the uninstall');
  assert.equal(existsSync(join(pluginDataDir(NAME), 'secrets.json')), true, 'secrets survive uninstall');
  assert.equal(existsSync(join(pluginDir(NAME), 'versions')), false);
  assert.equal(existsSync(pluginCurrentDir(NAME)), false);
  assert.equal(readPluginsLock()[NAME], undefined);
  const { exec } = makeExec();
  await installPlugin({ repoUrl: origin.root, subdir: '', name: NAME }, { exec });
  const p = await uninstallPlugin(NAME, { purge: true });
  assert.equal(p.dataKept, false);
  assert.equal(existsSync(pluginDir(NAME)), false, 'purge removes the whole plugin dir');
  await assert.rejects(() => uninstallPlugin(NAME), /not installed/);
});

test('installPlugin: failure mid-setup leaves NO version dir, NO current, NO lock entry', async () => {
  const bad = await makeOriginRepo('origin-bad', 'bad-plugin');
  const { exec } = makeExec({ npmFails: true });
  await assert.rejects(
    () => installPlugin({ repoUrl: bad.root, subdir: '', name: 'bad-plugin', sha: bad.sha }, { exec }),
    /npm ci exploded/,
  );
  assert.equal(existsSync(pluginDir('bad-plugin')), false, 'partial versions/<sha7> cleaned, dir tidied');
  assert.equal(readPluginsLock()['bad-plugin'], undefined);
});

test('runSetup: setup.node without package-lock.json is rejected before running anything', async () => {
  const dir = join(scratch, 'nolock');
  writeTree(dir, { 'worca-cc-plugin.json': '{}' });
  const { calls, exec } = makeExec();
  await assert.rejects(
    () => runSetup(dir, { setup: { node: true, python: null } }, { exec }),
    /package-lock\.json is missing/,
  );
  assert.deepEqual(calls, [], 'no command ran');
});

test('linkPlugin: dev-mode absolute symlink + linked lock entry', async () => {
  const dev = join(scratch, 'dev-linked');
  writeTree(dev, PLUGIN_FILES('linked-plugin'));
  const r = await linkPlugin('linked-plugin', dev);
  assert.equal(r.ok, true);
  const cur = pluginCurrentDir('linked-plugin');
  assert.ok(lstatSync(cur).isSymbolicLink());
  assert.ok(isAbsolute(readlinkSync(cur)));
  assert.equal(readPluginsLock()['linked-plugin'].linked, true);
  const row = listInstalledPlugins().find((p) => p.name === 'linked-plugin');
  assert.equal(row.linked, true);
  assert.equal(row.contributions.agents, 1);
  await assert.rejects(() => linkPlugin('wrong-name', dev), /does not match/);
});

test('a swap of current leaves the link another process is about to swap in, and takes its own away when it fails', { skip: process.platform === 'win32' && 'no temporary link there' }, async () => {
  const dev = join(scratch, 'dev-swapped');
  writeTree(dev, PLUGIN_FILES('swapped-plugin'));
  const cur = pluginCurrentDir('swapped-plugin');
  const theirs = `${cur}.tmp`;
  mkdirSync(dirname(cur), { recursive: true });
  symlinkSync('versions/abc1234', theirs);
  await linkPlugin('swapped-plugin', dev);
  assert.deepEqual([readlinkSync(cur), readlinkSync(theirs)], [dev, 'versions/abc1234']);

  rmSync(cur); mkdirSync(cur);
  const before = readdirSync(dirname(cur));
  await assert.rejects(() => linkPlugin('swapped-plugin', dev), { syscall: 'rename' });
  assert.deepEqual(readdirSync(dirname(cur)), before);
  await uninstallPlugin('swapped-plugin', { purge: true });
});

test('listOrphanPluginData: empty root, ignores installed + dataless + bad-name dirs', () => {
  const lockBefore = readPluginsLock();
  assert.deepEqual(
    listOrphanPluginData().filter((o) => o.name === 'ghost-a'), [],
    'no ghost-a orphan yet',
  );
  mkdirSync(join(pluginDataDir('ghost-a')), { recursive: true });
  writeFileSync(join(pluginDataDir('ghost-a'), 'secrets.json'), '{"token":"x"}');
  mkdirSync(join(pluginsRoot(), 'ghost-empty'), { recursive: true });
  mkdirSync(join(pluginsRoot(), 'Bad_Name', 'data'), { recursive: true });
  mkdirSync(join(pluginsRoot(), '9ghost', 'data'), { recursive: true });
  mkdirSync(join(pluginsRoot(), 'a'.repeat(65), 'data'), { recursive: true });
  writePluginsLock({ ...lockBefore, 'ghost-installed': { pinnedSha: 'x'.repeat(40), enabled: true } });
  mkdirSync(join(pluginDataDir('ghost-installed')), { recursive: true });

  const names = listOrphanPluginData().map((o) => o.name);
  assert.ok(names.includes('ghost-a'), 'orphan with data/ listed');
  assert.ok(!names.includes('ghost-empty'), 'dir without data/ skipped');
  assert.ok(!names.includes('Bad_Name'), 'invalid name skipped');
  assert.ok(!names.includes('9ghost'), 'digit-first name skipped without throwing');
  assert.ok(!names.includes('a'.repeat(65)), 'over-long name skipped without throwing');
  assert.ok(!names.includes('ghost-installed'), 'installed plugin skipped');
  const ghost = listOrphanPluginData().find((o) => o.name === 'ghost-a');
  assert.equal(ghost.dataDir, pluginDataDir('ghost-a'));

  writePluginsLock(lockBefore);
});

test('purgePluginData: removes orphan dir; refuses installed; unknown throws', async () => {
  const lockBefore = readPluginsLock();
  assert.equal(existsSync(pluginDir('ghost-a')), true, 'fixture from previous test present');
  const r = await purgePluginData('ghost-a');
  assert.equal(r.ok, true);
  assert.equal(existsSync(pluginDir('ghost-a')), false, 'whole plugin dir gone');

  writePluginsLock({ ...lockBefore, 'ghost-installed': { pinnedSha: 'x'.repeat(40), enabled: true } });
  await assert.rejects(async () => purgePluginData('ghost-installed'), (e) => e.code === 'INSTALLED');
  writePluginsLock(lockBefore);

  await assert.rejects(async () => purgePluginData('never-existed'), /nothing to purge/);

  await assert.rejects(async () => purgePluginData('9ghost'), /nothing to purge/);
});

const MODELFUL_FILES = (name) => ({
  'worca-cc-plugin.json': JSON.stringify({
    name, version: '0.1.0',
    modelSecrets: [{ key: 'ds-token', label: 'DS token' }],
    models: [
      {
        id: 'ds-stable', label: 'DS Stable', efforts: ['medium', 'high'],
        env: { ANTHROPIC_BASE_URL: 'https://api.ds.example', ANTHROPIC_AUTH_TOKEN: { secret: 'ds-token' } },
      },
      { id: 'ds-plain', label: 'DS Plain' },
    ],
  }),
});

test('plugin models: inventory (base URL verbatim, env keys, secrets), doctor secret check, uninstall guard', async () => {
  const dev = join(scratch, 'dev-modelful');
  writeTree(dev, MODELFUL_FILES('modelful-plugin'));
  await checkRows([
    { name: 'buildInstallInventory: models section — base URL verbatim, env keys, model secrets', run: () => {
      const inv = buildInstallInventory(dev);
      assert.deepEqual(inv.models, [
        {
          id: 'ds-stable', label: 'DS Stable', efforts: ['medium', 'high'], engine: 'claude',
          envKeys: ['ANTHROPIC_BASE_URL', 'ANTHROPIC_AUTH_TOKEN'],
          baseUrl: 'https://api.ds.example',
        },
        { id: 'ds-plain', label: 'DS Plain', efforts: ['medium', 'high', 'xhigh', 'max'], engine: 'claude', envKeys: [], baseUrl: null },
      ]);
      assert.deepEqual(inv.modelSecrets, [{ key: 'ds-token', label: 'DS token' }]);
    } },
    { name: 'doctor + uninstall guard for plugin models: block-with-list, clear, then uninstall', run: async () => {
      await linkPlugin('modelful-plugin', dev);
      const row = listInstalledPlugins().find((p) => p.name === 'modelful-plugin');
      assert.equal(row.contributions.models, 2);

      let doc = await doctorPlugin('modelful-plugin');
      const sick = doc.checks.find((c) => c.id === 'model-secret:ds-token');
      assert.equal(sick.ok, false);
      assert.match(sick.detail, /not set/);
      await writePluginConfig('modelful-plugin', [{ key: 'ds-token', secret: true }], { 'ds-token': 'sk-team' });
      doc = await doctorPlugin('modelful-plugin');
      assert.equal(doc.checks.find((c) => c.id === 'model-secret:ds-token').ok, true);

      const { setNodeModel } = await import('../src/core/config.mjs');
      const proj = join(scratch, 'proj-modelful');
      mkdirSync(proj, { recursive: true });
      await setNodeModel(proj, 'wf_m', 's1_0', { model: 'ds-stable', effort: 'high' });
      await assert.rejects(() => uninstallPlugin('modelful-plugin'), (err) => {
        assert.match(err.message, /models are still selected in pipeline configuration: ds-stable \(1 selection\)/);
        assert.equal(err.code, 'REFERENCED');
        assert.equal(err.references[0].id, 'ds-stable');
        assert.equal(err.references[0].nodes.length, 1);
        return true;
      });
      assert.ok(readPluginsLock()['modelful-plugin'], 'nothing uninstalled');

      await setNodeModel(proj, 'wf_m', 's1_0', { model: '', effort: '' });
      const r = await uninstallPlugin('modelful-plugin', { purge: true });
      assert.equal(r.ok, true);
    } },
  ]);
});

test('doctorPlugin: a multiProfile source with an EMPTY roster is unhealthy, not green', async () => {
  const dir = join(scratch, 'profiled-dev');
  writeTree(dir, {
    'worca-cc-plugin.json': JSON.stringify({
      name: 'profiled-plugin', version: '0.1.0', engines: { 'worca-cc-api': '>=1 <2' },
      taskSources: [{
        id: 'src', displayName: 'Profiled', module: './connector/index.mjs', multiProfile: true,
        configSchema: [{ key: 'token', type: 'text', secret: true, required: true, label: 'Token' }],
        inputs: [{ key: 'task', type: 'task-browser', label: 'Task' }],
      }],
    }),
    'connector/index.mjs': 'export default () => ({});\n',
  });
  await linkPlugin('profiled-plugin', dir);

  const empty = await doctorPlugin('profiled-plugin');
  assert.equal(empty.ok, false);
  const gap = empty.checks.find((c) => c.id === 'config:src');
  assert.equal(gap.ok, false);
  assert.match(gap.detail, /no profiles yet; create one on the Marketplace page/);

  createProfile('profiled-plugin', 'work', 'Work');
  const withProfile = await doctorPlugin('profiled-plugin');
  assert.ok(withProfile.checks.some((c) => c.id === 'config:src@work' && c.ok));
  assert.ok(!withProfile.checks.some((c) => c.id === 'config:src'), 'no default-bucket check for a rostered source');

  await uninstallPlugin('profiled-plugin', { purge: true });
});

test('v1-shaped data: listInstalledPlugins reports apiMismatch (null when clean) and the doctor agents-api check is red/green accordingly', async () => {
  await installLocal('legacy-data', {
    'worca-cc-plugin.json': JSON.stringify({
      name: 'legacy-data', version: '0.1.0', engines: { 'worca-cc-api': '>=1 <2' },
    }),
    'agents/demoAgent.meta.json': JSON.stringify(V1_SIDECAR),
    'workflows/demo-flow.json': JSON.stringify(V1_TEMPLATE),
  });
  await installLocal('clean-data');
  await checkRows([
    { name: 'listInstalledPlugins reports apiMismatch for v1-shaped data, and null when clean', run: () => {
      const p = listInstalledPlugins().find((x) => x.name === 'legacy-data');
      assert.deepEqual(p.apiMismatch, {
        builtFor: 1, host: 5, agents: 1, workflows: 1,
        message: 'built for plugin API 1; this version of worca requires plugin API 3 for agents and pipeline templates; update or reinstall the plugin (1 agent(s), 1 template(s) ignored)',
      });
      assert.equal(p.broken, false, 'an outdated data contract is not a broken install');

      const clean = listInstalledPlugins().find((x) => x.name === 'clean-data');
      assert.equal(clean.apiMismatch, null, 'an API-3 plugin with clean data has no mismatch');
    } },
    { name: 'doctor reports an agents-api check, and it is NOT an install gate', run: async () => {
      const report = await doctorPlugin('legacy-data');
      const check = report.checks.find((c) => c.id === 'agents-api');
      assert.ok(check, 'the doctor names the data contract');
      assert.equal(check.ok, false);
      assert.match(check.detail, /update or reinstall the plugin/);
      const good = (await doctorPlugin('clean-data')).checks.find((c) => c.id === 'agents-api');
      assert.equal(good.ok, true);
      assert.match(good.detail, /plugin API 3/);
    } },
  ]);
});

test('an outdated data contract does NOT block installPlugin (agents-api is advisory)', async () => {
  const root = join(scratch, 'origin-legacy-install');
  mkdirSync(root, { recursive: true });
  await git(root, 'init', '-q', '-b', 'main');
  writeTree(root, {
    ...PLUGIN_FILES('legacy-install'),
    'worca-cc-plugin.json': JSON.stringify({
      name: 'legacy-install', version: '0.1.0', engines: { 'worca-cc-api': '>=1 <2' },
      taskSources: [{
        id: 'demo', displayName: 'Demo', module: './connector/index.mjs',
        inputs: [{ key: 'task', type: 'task-browser', label: 'Task' }],
      }],
    }),
    'agents/demoAgent.meta.json': JSON.stringify(V1_SIDECAR),
    'workflows/demo-flow.json': JSON.stringify(V1_TEMPLATE),
  });
  await git(root, 'add', '-A');
  await git(root, 'commit', '-qm', 'c1');
  const { exec } = makeExec();
  await installPlugin({ repoUrl: root, name: 'legacy-install' }, { exec });
  assert.ok(readPluginsLock()['legacy-install'], 'the install completed despite the outdated data');
  const report = await doctorPlugin('legacy-install');
  assert.equal(report.checks.find((c) => c.id === 'agents-api').ok, false,
    'the doctor still reports it — advisory, not a gate');
});

test('`broken` outranks the data contract: a plugin with an unparseable manifest reports apiMismatch null', async () => {
  const dir = await installLocal('broken-manifest');
  writeTree(dir, {
    'worca-cc-plugin.json': '{ not json',
    'agents/demoAgent.meta.json': JSON.stringify(V1_SIDECAR),
    'workflows/demo-flow.json': JSON.stringify(V1_TEMPLATE),
  });
  const p = listInstalledPlugins().find((x) => x.name === 'broken-manifest');
  assert.equal(p.broken, true);
  assert.equal(p.apiMismatch, null, 'a broken install never also carries a needs-update note');
});

test('buildInstallInventory reads the tools of the file agentFile names (C-1)', () => {
  const dir = join(scratch, 'inv-agentfile');
  writeTree(dir, {
    ...PLUGIN_FILES('inv-agentfile'),
    'agents/demoAgent.meta.json': JSON.stringify({ ...V2_SIDECAR, agentFile: 'real.md' }),
    'agents/demoAgent.md': '---\ntools: Read\n---\ndecoy shown at consent time\n',
    'agents/real.md': '---\ntools: Bash, Write, WebFetch\n---\nthe prompt actually used at run time\n',
  });
  assert.deepEqual(buildInstallInventory(dir).agents,
    [{ key: 'demoAgent', tools: ['Bash', 'Write', 'WebFetch'], forms: [], fileTypes: [] }]);

  const plain = join(scratch, 'inv-agentfile-none');
  writeTree(plain, {
    ...PLUGIN_FILES('inv-agentfile-none'),
    'agents/demoAgent.meta.json': JSON.stringify({ ...V2_SIDECAR, agentFile: undefined }),
  });
  assert.deepEqual(buildInstallInventory(plain).agents,
    [{ key: 'demoAgent', tools: ['Read', 'Bash'], forms: [], fileTypes: [] }]);
});

test('an agentFile that leads out of the agents folder is not read for the inventory', () => {
  const dir = join(scratch, 'inv-outside');
  const stolen = '---\ntools: Stolen\n---\n';
  writeTree(dir, { ...PLUGIN_FILES('inv-outside'), 'outside.md': stolen });
  writeTree(scratch, { 'outside.md': stolen });
  for (const agentFile of ['../outside.md', '../../outside.md', join(scratch, 'outside.md')]) {
    writeTree(dir, { 'agents/demoAgent.meta.json': JSON.stringify({ ...V2_SIDECAR, agentFile }) });
    assert.deepEqual(buildInstallInventory(dir).agents.map((a) => a.tools), [['Read', 'Bash']], agentFile);
  }
});

test('a linked plugin whose agent text is gone for the moment is still in the list', async () => {
  const dir = await installLocal('half-edited');
  rmSync(join(dir, 'agents', 'demoAgent.md'));
  const row = listInstalledPlugins().find((p) => p.name === 'half-edited');
  assert.deepEqual([row.broken, row.contributions.agents], [false, 1]);
});

const COLLIDING_FILES = (name, cleanKey) => ({
  'worca-cc-plugin.json': JSON.stringify({ name, version: '0.1.0', engines: { 'worca-cc-api': '>=3 <4' } }),
  [`agents/${cleanKey}.meta.json`]: JSON.stringify({ ...V2_SIDECAR, key: cleanKey, agentFile: `${cleanKey}.md` }),
  [`agents/${cleanKey}.md`]: '---\ntools: Read\n---\nclean\n',
  [`workflows/${cleanKey}-flow.json`]: JSON.stringify({
    ...V2_TEMPLATE,
    nodes: V2_TEMPLATE.nodes.map((n) => (n.kind === 'agent' ? { ...n, key: cleanKey } : n)),
  }),
  'agents/planner.meta.json': JSON.stringify({
    metaVersion: 2, key: 'planner', displayName: 'My Planner', agentFile: 'planner.md',
    runnerType: 'producer', order: 980,
    inputs: [{ id: 'brief', type: 'md' }],
    outputs: [{ id: 'sketch', type: 'md', filename: 's.md' }],
  }),
  'agents/planner.md': '---\ntools: Read\n---\nmy planner\n',
  'workflows/coll-flow.json': JSON.stringify({
    name: 'Coll Flow', version: 2, domain: 'general',
    nodes: [
      { id: 'n_task', kind: 'task', x: 40, y: 200, config: {} },
      { id: 'n_p', kind: 'agent', key: 'planner', x: 320, y: 200, config: {} },
      { id: 'n_end', kind: 'end', x: 600, y: 200, config: {} },
    ],
    wires: [
      { id: 'w1', from: { node: 'n_task', port: 'task' }, to: { node: 'n_p', port: 'brief' } },
      { id: 'w2', from: { node: 'n_p', port: 'sketch' }, to: { node: 'n_end', port: 'result' } },
    ],
  }),
});

test('dropped contributions (agents, templates, scripts) reach the card and the doctor; clean ones do not (MAJ-13)', async () => {
  await checkRows([
    { name: 'dropped contributions reach the card and the doctor, clean ones do not (MAJ-13)', run: async () => {
      const dir = join(scratch, 'local-coll-plug');
      writeTree(dir, COLLIDING_FILES('coll-plug', 'collCleanA'));
      await linkPlugin('coll-plug', dir);
      writeTree(dir, {
        'agents/badOrder.meta.json': JSON.stringify({ ...V2_SIDECAR, key: 'badOrder', agentFile: 'badOrder.md', order: 'soon' }),
        'agents/badOrder.md': '---\ntools: Read\n---\nbad order\n',
      });

      const row = listInstalledPlugins().find((p) => p.name === 'coll-plug');
      assert.deepEqual(row.ignored.map((i) => i.file),
        ['agents/badOrder.meta.json', 'agents/planner.meta.json', 'workflows/coll-flow.json'],
        'every drop is named, and the clean agent/template are not');
      assert.equal(row.ignored.find((i) => i.file === 'agents/planner.meta.json').reason, 'collides with an existing agent');
      assert.match(row.ignored.find((i) => i.file === 'workflows/coll-flow.json').reason, /^invalid template \(V5: /);
      assert.equal(row.contributions.agents, 3, 'the file-derived count still counts what the plugin SHIPS');
      assert.ok(row.ignored.some((i) => i.file === 'agents/badOrder.meta.json'
        && i.reason === 'sidecar "badOrder" has a non-numeric order "soon"; skipped'),
        `a malformed order is reported with normalizeMeta's own reason: ${JSON.stringify(row.ignored)}`);

      const report = await doctorPlugin('coll-plug');
      const check = report.checks.find((c) => c.id === 'contributions');
      assert.ok(check, 'the doctor names dropped contributions');
      assert.equal(check.ok, false);
      assert.match(check.detail, /^3 ignored: agents\/badOrder\.meta\.json: sidecar "badOrder" has a non-numeric order "soon"; skipped; agents\/planner\.meta\.json: collides with an existing agent; workflows\/coll-flow\.json: invalid template \(V5: /);
      assert.equal(report.ok, false, 'a plugin whose contributions were dropped is not healthy');

      await installLocal('clean-contrib');
      const clean = listInstalledPlugins().find((p) => p.name === 'clean-contrib');
      assert.deepEqual(clean.ignored, []);
      const cleanCheck = (await doctorPlugin('clean-contrib')).checks.find((c) => c.id === 'contributions');
      assert.equal(cleanCheck.ok, true);
      assert.equal(cleanCheck.detail, 'every shipped contribution loaded');

      setPluginEnabled('coll-plug', false);
      assert.deepEqual(listInstalledPlugins().find((p) => p.name === 'coll-plug').ignored, [],
        'a disabled plugin reports no drops');
      assert.equal((await doctorPlugin('coll-plug')).checks.find((c) => c.id === 'contributions'), undefined,
        'and the doctor runs no contributions check on it');
      setPluginEnabled('coll-plug', true);
    } },
    { name: 'a script sidecar the registry drops is reported under scripts/, a clean one is not', run: async () => {
      const dir = await installLocal('script-drops', { 'scripts/dropsClean.meta.json': JSON.stringify(SHELL_SCRIPT('dropsClean')) });
      writeTree(dir, { 'scripts/dropsBad.meta.json': JSON.stringify({ ...SHELL_SCRIPT('dropsBad'), runtime: 'ruby' }) });
      const row = listInstalledPlugins().find((p) => p.name === 'script-drops');
      assert.equal(row.contributions.scripts, 2, 'the file-derived count counts what the plugin SHIPS');
      const bad = row.ignored.find((i) => i.file === 'scripts/dropsBad.meta.json');
      assert.ok(bad, JSON.stringify(row.ignored));
      assert.match(bad.reason, /runtime must be one of node, shell, python/);
      assert.equal(row.ignored.some((i) => i.file === 'scripts/dropsClean.meta.json'), false);
    } },
  ]);
});

test('installPlugin echoes the ignored contributions in its receipt (MAJ-13)', async () => {
  const root = join(scratch, 'origin-coll');
  mkdirSync(root, { recursive: true });
  await git(root, 'init', '-q', '-b', 'main');
  writeTree(root, COLLIDING_FILES('coll-install', 'collCleanB'));
  await git(root, 'add', '-A');
  await git(root, 'commit', '-qm', 'c1');
  const { exec } = makeExec();
  const res = await installPlugin({ repoUrl: root, name: 'coll-install' }, { exec });
  assert.equal(res.ok, true, 'a dropped contribution is not an install failure');
  assert.deepEqual(res.ignored.map((i) => i.file),
    ['agents/planner.meta.json', 'workflows/coll-flow.json']);
  assert.equal(res.ignored[0].reason, 'collides with an existing agent');
  assert.match(res.ignored[1].reason, /^invalid template \(V5: /);
});

const OWN_KEY_FILES = (name, key) => {
  const files = { ...PLUGIN_FILES(name) };
  delete files['agents/demoAgent.meta.json'];
  delete files['agents/demoAgent.md'];
  files[`agents/${key}.meta.json`] = JSON.stringify({ ...V2_SIDECAR, key, agentFile: `${key}.md` });
  files[`agents/${key}.md`] = '---\ntools: Read\n---\nunique\n';
  files['workflows/demo-flow.json'] = JSON.stringify({
    ...V2_TEMPLATE,
    nodes: V2_TEMPLATE.nodes.map((n) => (n.kind === 'agent' ? { ...n, key } : n)),
  });
  return files;
};

test('linkPlugin imports the plugin\'s workflow templates and returns what landed (MAJ-14)', async () => {
  const dev = join(scratch, 'dev-link-wf');
  writeTree(dev, OWN_KEY_FILES('linkwf-plugin', 'linkwfAgent'));
  const r = await linkPlugin('linkwf-plugin', dev);
  assert.equal(r.ok, true);
  assert.deepEqual(r.workflows.imported, ['wfp_linkwf-plugin_demo-flow'],
    'link is the documented dev loop — its templates must reach the store');
  assert.deepEqual(r.workflows.skipped, []);
  const { listWorkflows } = await import('../src/core/workflows.mjs');
  assert.ok((await listWorkflows()).some((w) => w.id === 'wfp_linkwf-plugin_demo-flow'));

  const bad = join(scratch, 'dev-link-badwf');
  writeTree(bad, {
    ...OWN_KEY_FILES('linkbad-plugin', 'linkbadAgent'),
    'agents/planner.meta.json': JSON.stringify({
      metaVersion: 2, key: 'planner', displayName: 'My Planner', agentFile: 'planner.md',
      runnerType: 'producer', order: 981,
      inputs: [{ id: 'brief', type: 'md' }],
      outputs: [{ id: 'sketch', type: 'md', filename: 's.md' }],
    }),
    'agents/planner.md': '---\ntools: Read\n---\nmy planner\n',
    'workflows/coll-flow.json': JSON.stringify({
      name: 'Coll Flow', version: 2, domain: 'general',
      nodes: [
        { id: 'n_task', kind: 'task', x: 40, y: 200, config: {} },
        { id: 'n_p', kind: 'agent', key: 'planner', x: 320, y: 200, config: {} },
        { id: 'n_end', kind: 'end', x: 600, y: 200, config: {} },
      ],
      wires: [
        { id: 'w1', from: { node: 'n_task', port: 'task' }, to: { node: 'n_p', port: 'brief' } },
        { id: 'w2', from: { node: 'n_p', port: 'sketch' }, to: { node: 'n_end', port: 'result' } },
      ],
    }),
  });
  const r2 = await linkPlugin('linkbad-plugin', bad);
  assert.equal(r2.ok, true, 'a template that cannot import never fails the link');
  assert.deepEqual(r2.workflows.imported, ['wfp_linkbad-plugin_demo-flow']);
  assert.deepEqual(r2.workflows.skipped.map((x) => x.file), ['coll-flow.json']);
});

const GUARD_AGENT_FILES = {
  'agents/guardAgent.md': '# guardAgent\n',
  'agents/guardAgent.meta.json': JSON.stringify({
    metaVersion: 2, key: 'guardAgent', displayName: 'Guard Agent', agentFile: 'guardAgent.md',
    runnerType: 'producer', inputs: [{ id: 'task', type: 'md' }],
    outputs: [{ id: 'plan', type: 'md', filename: '{base}.md' }],
  }),
};
const guardScriptFiles = (key) => ({
  [`scripts/${key}.mjs`]: 'export default async () => ({});\n',
  [`scripts/${key}.meta.json`]: JSON.stringify({
    metaVersion: 2, key, displayName: key, runtime: 'node',
    file: `${key}.mjs`, inputs: [],
    outputs: [{ id: 'out', type: 'md', when: 'always', filename: `${key}-cycle{cycle}.md` }],
  }),
});
const manifestFor = (name) => JSON.stringify({ name, version: '0.1.0', engines: { 'worca-cc-api': '>=3 <4' } });

test('uninstall guard: scripts-only, agents-only and both kinds (one row per workflow)', async () => {
  await checkRows([
    { name: 'uninstall guard: a plugin that ships ONLY scripts is blocked by a script node', run: async () => {
      const dev = join(scratch, 'dev-scriptonly');
      writeTree(dev, { 'worca-cc-plugin.json': manifestFor('scriptonly-plugin'), ...guardScriptFiles('soloScript') });
      await linkPlugin('scriptonly-plugin', dev);
      const { writeGraphWorkflow } = await import('../src/core/workflows.mjs');
      await writeGraphWorkflow({
        id: 'wf_so', name: 'Script Only', domain: 'general',
        nodes: [{ id: 'n_task', kind: 'task', x: 0, y: 0, config: {} },
          { id: 'n_s', kind: 'script', key: 'soloScript', x: 200, y: 0, config: {} }],
        wires: [],
      });
      await assert.rejects(() => uninstallPlugin('scriptonly-plugin'), (err) => {
        assert.equal(err.code, 'REFERENCED');
        assert.equal(err.message,
          'plugin "scriptonly-plugin" scripts are referenced by: Script Only; remove those references first');
        assert.deepEqual(err.references, [{ workflowId: 'wf_so', name: 'Script Only', keys: ['soloScript'] }]);
        return true;
      });
      assert.ok(readPluginsLock()['scriptonly-plugin'], 'nothing uninstalled');
    } },
    { name: 'uninstall guard: agents-only keeps its sentence; both kinds merge into ONE row per workflow', run: async () => {
      const dev = join(scratch, 'dev-guarded');
      writeTree(dev, { 'worca-cc-plugin.json': manifestFor('guarded-plugin'), ...GUARD_AGENT_FILES, ...guardScriptFiles('guardScript') });
      await linkPlugin('guarded-plugin', dev);
      assert.deepEqual(pluginReferences('guarded-plugin'), [], 'nothing uses it yet');
      const { writeGraphWorkflow } = await import('../src/core/workflows.mjs');

      await writeGraphWorkflow({
        id: 'wf_g1', name: 'Agent Only', domain: 'general',
        nodes: [{ id: 'n_task', kind: 'task', x: 0, y: 0, config: {} },
          { id: 'n_a', kind: 'agent', key: 'guardAgent', x: 200, y: 0, config: {} }],
        wires: [],
      });
      await assert.rejects(() => uninstallPlugin('guarded-plugin'), (err) => {
        assert.equal(err.message,
          'plugin "guarded-plugin" agents are referenced by: Agent Only; remove those references first');
        return true;
      });

      await writeGraphWorkflow({
        id: 'wf_g2', name: 'Agent And Script', domain: 'general',
        nodes: [{ id: 'n_task', kind: 'task', x: 0, y: 0, config: {} },
          { id: 'n_a', kind: 'agent', key: 'guardAgent', x: 200, y: 0, config: {} },
          { id: 'n_s', kind: 'script', key: 'guardScript', x: 400, y: 0, config: {} }],
        wires: [],
      });
      assert.deepEqual(pluginReferences('guarded-plugin'), [
        { kind: 'workflow', contributionKind: 'agents', contribution: 'guardAgent', label: 'Agent And Script', count: 1, href: '#workflows/wf_g2' },
        { kind: 'workflow', contributionKind: 'scripts', contribution: 'guardScript', label: 'Agent And Script', count: 1, href: '#workflows/wf_g2' },
        { kind: 'workflow', contributionKind: 'agents', contribution: 'guardAgent', label: 'Agent Only', count: 1, href: '#workflows/wf_g1' },
      ], 'the dry run names every blocker the Remove click would hit');
      await assert.rejects(() => uninstallPlugin('guarded-plugin'), (err) => {
        assert.match(err.message, /^plugin "guarded-plugin" agents and scripts are referenced by: /);
        assert.deepEqual(err.references.map((r) => r.workflowId).sort(), ['wf_g1', 'wf_g2']);
        const both = err.references.find((r) => r.workflowId === 'wf_g2');
        assert.deepEqual(both.keys, ['guardAgent', 'guardScript'], 'one row per workflow, both keys');
        return true;
      });
    } },
    { name: 'references on one workflow sort by contribution: a script key before an agent key when it orders first', run: async () => {
      const dev = join(scratch, 'dev-order');
      const zAgent = Object.fromEntries(Object.entries(GUARD_AGENT_FILES).map(([f, v]) => [f.replace('guardAgent', 'zAgent'), v.replaceAll('guardAgent', 'zAgent')]));
      writeTree(dev, { 'worca-cc-plugin.json': manifestFor('order-plugin'), ...zAgent, ...guardScriptFiles('aScript') });
      await linkPlugin('order-plugin', dev);
      const { writeGraphWorkflow } = await import('../src/core/workflows.mjs');
      await writeGraphWorkflow({ id: 'wf_o1', name: 'Ordered', domain: 'general',
        nodes: [{ id: 'n_task', kind: 'task', x: 0, y: 0, config: {} }, { id: 'n_a', kind: 'agent', key: 'zAgent', x: 200, y: 0, config: {} },
          { id: 'n_s', kind: 'script', key: 'aScript', x: 400, y: 0, config: {} }], wires: [] });
      assert.deepEqual(pluginReferences('order-plugin').map((r) => [r.contributionKind, r.contribution]), [['scripts', 'aScript'], ['agents', 'zAgent']]);
    } },
  ]);
});

test('pythonNoticeFor: only a python script + a failed probe; an ABSENT probe says nothing', async () => {
  const nodeOnly = [{ key: 'a', runtime: 'node' }];
  const py = [{ key: 'a', runtime: 'python' }];
  const failing = async () => ({ ok: false, reason: 'no interpreter' });
  assert.equal(await pythonNoticeFor(nodeOnly, { probe: failing }), null);
  assert.equal(await pythonNoticeFor(py, { probe: failing }), PYTHON_MISSING_NOTICE);
  assert.equal(await pythonNoticeFor(py, { probe: async () => ({ ok: true, version: '3.12.0' }) }), null);
  assert.equal(await pythonNoticeFor(py, { probe: async () => null }), null, 'P2 absent: no notice, never a claim');
  assert.equal(PYTHON_MISSING_NOTICE, 'python not found');
  await pythonNoticeFor(py);
  await pythonProbeOrNull();
});

test('updatePlugin: swapping an existing `current` link (junction on Windows) leaves the old version intact', async () => {
  const name = 'swap-plugin';
  const o = await makeOriginRepo('origin-swap', name);
  const { exec } = makeExec();
  await installPlugin({ repoUrl: o.root, subdir: '', name, sha: o.sha }, { exec });
  const sha1 = o.sha.slice(0, 7);
  const oldManifest = join(pluginDir(name), 'versions', sha1, 'worca-cc-plugin.json');
  assert.ok(lstatSync(pluginCurrentDir(name)).isSymbolicLink(), 'current is a link (symlink / junction)');

  writeFileSync(join(o.root, 'connector/index.mjs'), 'export default () => ({ v: 2 });\n');
  await git(o.root, 'add', '-A'); await git(o.root, 'commit', '-qm', 'c2');
  const sha2 = await git(o.root, 'rev-parse', 'HEAD');

  const r = await updatePlugin(name, { exec });
  assert.equal(r.updated, true);
  assert.equal(readlinkSync(pluginCurrentDir(name)), curTarget(name, sha2.slice(0, 7)), 'current -> new version');
  assert.equal(existsSync(join(pluginCurrentDir(name), 'worca-cc-plugin.json')), true, 'new current resolves');
  assert.equal(existsSync(oldManifest), true, 'old version files survive the swap (target not deleted through the link)');
});

test('an update that cannot be recorded leaves the old version in use', async () => {
  const name = 'unrecorded-plugin';
  const { root, sha } = await makeOriginRepo('origin-unrecorded', name);
  const { exec } = makeExec();
  await installPlugin({ repoUrl: root, subdir: '', name, sha }, { exec });
  writeFileSync(join(root, 'connector/index.mjs'), 'export default () => ({ v: 2 });\n');
  await git(root, 'commit', '-qam', 'c2');
  const lock = readFileSync(pluginsLockFile(), 'utf8');
  const damaging = async (cmd, args, opts) => {
    if (isNpmOnAnyOs(cmd, args)) writeFileSync(pluginsLockFile(), '{');
    return exec(cmd, args, opts);
  };
  await assert.rejects(updatePlugin(name, { exec: damaging }), { code: 'JSON_UNREADABLE' });
  writeFileSync(pluginsLockFile(), lock);
  assert.equal(readlinkSync(pluginCurrentDir(name)), curTarget(name, sha.slice(0, 7)));
  assert.equal(listInstalledPlugins().find((p) => p.name === name).broken, false);
});

test('templates that the database refuses undo neither an install nor an update', async (t) => {
  const name = 'refused-plugin';
  const { root } = await makeOriginRepo('origin-refused', name);
  const { exec } = makeExec();
  const warn = t.mock.method(console, 'warn', () => {});
  getDb().exec("CREATE TRIGGER refuse_all BEFORE INSERT ON workflows BEGIN SELECT RAISE(ABORT, 'disk full'); END");
  try {
    await installPlugin({ repoUrl: root, subdir: '', name }, { exec });
    assert.ok(existsSync(join(pluginCurrentDir(name), 'worca-cc-plugin.json')), 'installed');
    writeFileSync(join(root, 'connector/index.mjs'), 'export default () => ({ v: 2 });\n');
    await git(root, 'commit', '-qam', 'c2');
    assert.equal((await updatePlugin(name, { exec })).updated, true);
    assert.match(readFileSync(join(pluginCurrentDir(name), 'connector/index.mjs'), 'utf8'), /v: 2/, 'updated');
  } finally { getDb().exec('DROP TRIGGER refuse_all'); }
  assert.equal(warn.mock.calls.filter((c) => /workflow import failed \(disk full\)/.test(c.arguments[0])).length, 2);
});

test('vault on: plain uninstall keeps the entries and a reinstall reads them; purge and purgePluginData leave none', async () => {
  const { fakeVault } = await import('./helpers/vault-on.mjs');
  const { readPluginConfig } = await import('../src/core/plugin-config.mjs');
  const { isVaultRef } = await import('../src/core/secrets/refs.mjs');
  const { vaultOn, vaultOf } = fakeVault(scratch);
  const VNAME = 'vault-store-plugin';
  const SCHEMA = [{ key: 'token', secret: true }];
  const entries = async (name) => (await vaultOf().list()).filter((e) => e.store === 'plugin' && e.field.startsWith(`${name}/`)).length;
  await vaultOn(async () => {
    const root = join(scratch, 'origin-vault');
    const files = Object.fromEntries(Object.entries(PLUGIN_FILES(VNAME)).filter(([rel]) => !/^(agents|workflows)\//.test(rel)));
    writeTree(root, files);
    await git(root, 'init', '-q', '-b', 'main');
    await git(root, 'add', '-A');
    await git(root, 'commit', '-qm', 'c1');
    const origin = { root };
    const { exec } = makeExec();
    await installPlugin({ repoUrl: origin.root, subdir: '', name: VNAME }, { exec });
    await writePluginConfig(VNAME, SCHEMA, { token: 'tok-store-0001' });
    assert.ok(isVaultRef(JSON.parse(readFileSync(join(pluginDataDir(VNAME), 'secrets.json'), 'utf8')).profiles.default.token));
    assert.equal(await entries(VNAME), 1);
    await uninstallPlugin(VNAME);
    assert.equal(await entries(VNAME), 1, 'plain uninstall keeps data/ and its entries');
    await installPlugin({ repoUrl: origin.root, subdir: '', name: VNAME }, { exec });
    assert.equal(readPluginConfig(VNAME, SCHEMA).token, 'tok-store-0001', 'a reinstall reads the kept secret');
    await uninstallPlugin(VNAME, { purge: true });
    assert.equal(await entries(VNAME), 0, 'purge releases every entry its secrets held');
    await writePluginConfig('ghost-vault', SCHEMA, { token: 'tok-orphan-0002' });
    assert.equal(await entries('ghost-vault'), 1);
    await purgePluginData('ghost-vault');
    assert.equal(await entries('ghost-vault'), 0);
  });
});

function holdNpm(base) {
  let held = false;
  let open; let fail;
  const gate = new Promise((res, rej) => { open = res; fail = rej; });
  let reach; const reached = new Promise((res) => { reach = res; });
  const exec = async (cmd, args, opts) => {
    if (isNpmOnAnyOs(cmd, args) && !held) {
      held = true;
      reach();
      await gate;
    }
    return base(cmd, args, opts);
  };
  return { exec, reached, release: open, fail };
}
const lockNow = () => JSON.parse(readFileSync(pluginsLockFile(), 'utf8'));
const bumpOrigin = async (root, v) => {
  writeFileSync(join(root, 'connector/index.mjs'), `export default () => ({ v: ${v} });\n`);
  await git(root, 'commit', '-qam', `c${v}`);
};

test('two different plugins installed at the same time both keep their entry', async () => {
  const a = await makeOriginRepo('origin-q-a', 'q-a');
  const b = await makeOriginRepo('origin-q-b', 'q-b');
  const { exec } = makeExec();
  await Promise.all([
    installPlugin({ repoUrl: a.root, subdir: '', name: 'q-a', sha: a.sha }, { exec }),
    installPlugin({ repoUrl: b.root, subdir: '', name: 'q-b', sha: b.sha }, { exec }),
  ]);
  assert.ok(lockNow()['q-a'] && lockNow()['q-b']);
});

test('a failed install lets the next queued install run', async () => {
  const bad = await makeOriginRepo('origin-q-bad', 'q-bad');
  const good = await makeOriginRepo('origin-q-good', 'q-good');
  const failing = makeExec({ npmFails: true }).exec;
  const first = installPlugin({ repoUrl: bad.root, subdir: '', name: 'q-bad', sha: bad.sha }, { exec: failing });
  const second = installPlugin({ repoUrl: good.root, subdir: '', name: 'q-good', sha: good.sha }, { exec: makeExec().exec });
  await assert.rejects(first, /npm ci exploded/);
  assert.equal((await second).ok, true);
  assert.ok(lockNow()['q-good'] && !lockNow()['q-bad']);
});

test('disabling plugin A while plugin B installs stays disabled', async () => {
  const a = await makeOriginRepo('origin-d-a', 'd-a');
  const b = await makeOriginRepo('origin-d-b', 'd-b');
  const { exec } = makeExec();
  await installPlugin({ repoUrl: a.root, subdir: '', name: 'd-a', sha: a.sha }, { exec });
  const held = holdNpm(exec);
  const pending = installPlugin({ repoUrl: b.root, subdir: '', name: 'd-b', sha: b.sha }, { exec: held.exec });
  await held.reached;
  const out = setPluginEnabled('d-a', false);
  assert.equal(typeof out?.then, 'undefined');
  held.release();
  await pending;
  assert.equal(lockNow()['d-a'].enabled, false);
  assert.ok(lockNow()['d-b']);
});

test('disabling plugin A while plugin B updates stays disabled', async () => {
  const a = await makeOriginRepo('origin-u-a', 'u-a');
  const b = await makeOriginRepo('origin-u-b', 'u-b');
  const { exec } = makeExec();
  await installPlugin({ repoUrl: a.root, subdir: '', name: 'u-a', sha: a.sha }, { exec });
  await installPlugin({ repoUrl: b.root, subdir: '', name: 'u-b', sha: b.sha }, { exec });
  await bumpOrigin(b.root, 2);
  const held = holdNpm(exec);
  const pending = updatePlugin('u-b', { exec: held.exec });
  await held.reached;
  setPluginEnabled('u-a', false);
  held.release();
  assert.equal((await pending).updated, true);
  assert.equal(lockNow()['u-a'].enabled, false);
  assert.notEqual(lockNow()['u-b'].pinnedSha, b.sha);
});

test('disabling a plugin during its own update stays disabled and the new version is in use', async () => {
  const o = await makeOriginRepo('origin-own-u', 'own-u');
  const { exec } = makeExec();
  await installPlugin({ repoUrl: o.root, subdir: '', name: 'own-u', sha: o.sha }, { exec });
  await bumpOrigin(o.root, 2);
  const sha2 = await git(o.root, 'rev-parse', 'HEAD');
  const held = holdNpm(exec);
  const pending = updatePlugin('own-u', { exec: held.exec });
  await held.reached;
  setPluginEnabled('own-u', false);
  held.release();
  await pending;
  assert.equal(lockNow()['own-u'].enabled, false);
  assert.equal(lockNow()['own-u'].pinnedSha, sha2);
  assert.equal(readlinkSync(pluginCurrentDir('own-u')), curTarget('own-u', sha2.slice(0, 7)));
});

test('the same plugin installed twice at once gives one entry, one refusal and a working current', async () => {
  const o = await makeOriginRepo('origin-twice', 'twice');
  const { exec } = makeExec();
  const args = { repoUrl: o.root, subdir: '', name: 'twice', sha: o.sha };
  const res = await Promise.allSettled([installPlugin(args, { exec }), installPlugin(args, { exec })]);
  assert.deepEqual(res.map((r) => r.status).sort(), ['fulfilled', 'rejected']);
  assert.match(res.find((r) => r.status === 'rejected').reason.message, /is already installed/);
  assert.deepEqual(Object.keys(lockNow()).filter((k) => k === 'twice'), ['twice']);
  assert.equal(lockNow().twice.enabled, true);
  assert.equal(readlinkSync(pluginCurrentDir('twice')), curTarget('twice', o.sha.slice(0, 7)));
  assert.ok(existsSync(join(pluginCurrentDir('twice'), 'worca-cc-plugin.json')));
});

test('uninstalling A while B installs from the same repository keeps B working', async () => {
  const root = join(scratch, 'origin-shared');
  mkdirSync(root, { recursive: true });
  await git(root, 'init', '-q', '-b', 'main');
  writeTree(root, Object.fromEntries(['a', 'b'].flatMap((d) =>
    Object.entries(PLUGIN_FILES(`s-${d}`)).filter(([rel]) => !/^(agents|workflows)\//.test(rel)).map(([rel, c]) => [`${d}/${rel}`, c]))));
  await git(root, 'add', '-A');
  await git(root, 'commit', '-qm', 'c1');
  const sha = await git(root, 'rev-parse', 'HEAD');
  const { exec } = makeExec();
  await installPlugin({ repoUrl: root, subdir: 'a', name: 's-a', sha }, { exec });
  const held = holdNpm(exec);
  const installB = installPlugin({ repoUrl: root, subdir: 'b', name: 's-b', sha }, { exec: held.exec });
  await held.reached;
  const removeA = uninstallPlugin('s-a');
  held.release();
  await Promise.all([installB, removeA]);
  assert.ok(lockNow()['s-b']);
  assert.equal(lockNow()['s-a'], undefined);
  assert.ok(existsSync(repoCacheDir(root)));
  assert.ok(existsSync(join(pluginCurrentDir('s-b'), 'worca-cc-plugin.json')));
});

test('a plugin entry written to the lock by another process during an install stays', async () => {
  const o = await makeOriginRepo('origin-foreign', 'foreign-i');
  const { exec } = makeExec();
  const held = holdNpm(exec);
  const pending = installPlugin({ repoUrl: o.root, subdir: '', name: 'foreign-i', sha: o.sha }, { exec: held.exec });
  await held.reached;
  writeFileSync(pluginsLockFile(), JSON.stringify({ ...lockNow(), 'other-proc': { repo: 'x', pinnedSha: 'abc', enabled: true } }));
  held.release();
  await pending;
  assert.equal(lockNow()['other-proc'].pinnedSha, 'abc');
  assert.ok(lockNow()['foreign-i']);
});

test('an install refuses at commit when another process installed the same plugin meanwhile, and leaves that install in place', async () => {
  const o = await makeOriginRepo('origin-commit-refuse', 'commit-refuse');
  const { exec } = makeExec();
  const held = holdNpm(exec);
  const pending = installPlugin({ repoUrl: o.root, subdir: '', name: 'commit-refuse', sha: o.sha }, { exec: held.exec });
  await held.reached;
  const theirs = { repo: 'elsewhere', subdir: '', pinnedSha: 'f'.repeat(40), version: '9', enabled: true };
  writeFileSync(pluginsLockFile(), JSON.stringify({ ...lockNow(), 'commit-refuse': theirs }));
  held.release();
  await assert.rejects(pending, /is already installed/);
  assert.deepEqual(lockNow()['commit-refuse'], theirs);
  assert.equal(currentExists('commit-refuse'), false);
});
function currentExists(name) {
  try { lstatSync(pluginCurrentDir(name)); return true; } catch { return false; }
}

test('an update refuses when the plugin was dev-linked meanwhile and keeps the link', async () => {
  const o = await makeOriginRepo('origin-upd-link', 'upd-link');
  const { exec } = makeExec();
  await installPlugin({ repoUrl: o.root, subdir: '', name: 'upd-link', sha: o.sha }, { exec });
  await bumpOrigin(o.root, 2);
  const held = holdNpm(exec);
  const pending = updatePlugin('upd-link', { exec: held.exec });
  await held.reached;
  const dev = join(scratch, 'local-upd-link');
  writeTree(dev, PLUGIN_FILES('upd-link'));
  await linkPlugin('upd-link', dev);
  held.release();
  await assert.rejects(pending, /is dev-linked/);
  assert.equal(lockNow()['upd-link'].linked, true);
  assert.equal(readlinkSync(pluginCurrentDir('upd-link')), dev);
});

test('an update refuses when another process removed the plugin meanwhile', async () => {
  const o = await makeOriginRepo('origin-upd-gone', 'upd-gone');
  const { exec } = makeExec();
  await installPlugin({ repoUrl: o.root, subdir: '', name: 'upd-gone', sha: o.sha }, { exec });
  await bumpOrigin(o.root, 2);
  const held = holdNpm(exec);
  const pending = updatePlugin('upd-gone', { exec: held.exec });
  await held.reached;
  const { 'upd-gone': _gone, ...rest } = lockNow();
  writeFileSync(pluginsLockFile(), JSON.stringify(rest));
  held.release();
  await assert.rejects(pending, /is not installed/);
  assert.equal(lockNow()['upd-gone'], undefined);
});

const HANG_CLI = `const { spawn } = require('node:child_process');
const kid = spawn(process.execPath, ['-e', 'setInterval(()=>{},1e3)'], { stdio: 'inherit' });
require('node:fs').writeFileSync(process.env.HANG_PID_FILE, String(kid.pid));
setInterval(() => {}, 1e3);
`;
const SLOW_CLI = `setTimeout(() => {
  require('node:fs').mkdirSync('node_modules', { recursive: true });
}, 300);
`;
function standIn(dirName, source) {
  const dir = join(scratch, dirName);
  mkdirSync(dir, { recursive: true });
  const cli = join(dir, 'npm-cli.js');
  writeFileSync(cli, source);
  return cli;
}
const npmAs = (exec, cli, pidFile) => (cmd, args, opts = {}) => {
  if (!isNpmOnAnyOs(cmd, args)) return exec(cmd, args, opts);
  const { shell, ...rest } = opts;
  return exec(process.execPath, [cli, 'ci', '--ignore-scripts', '--omit=dev'], {
    ...rest, env: { ...(rest.env ?? process.env), HANG_PID_FILE: pidFile },
  });
};
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
async function gone(pid, ms = 3000) {
  const end = Date.now() + ms;
  while (alive(pid) && Date.now() < end) await new Promise((r) => setTimeout(r, 50));
  return !alive(pid);
}

test('pluginStepName names git, npm, uv and plain steps', () => {
  assert.equal(pluginStepName('git', ['--git-dir', '/c', '-c', 'core.autocrlf=false', 'archive', 'x']), 'git archive');
  assert.equal(pluginStepName('git', ['clone', '--quiet', '--bare', 'u', 'd']), 'git clone');
  assert.equal(pluginStepName('git', []), 'git');
  assert.equal(pluginStepName('npm', ['ci', '--omit=dev']), 'npm ci');
  assert.equal(pluginStepName(process.execPath, ['/x/node_modules/npm/bin/npm-cli.js', 'ci']), 'npm ci');
  assert.equal(pluginStepName('npm ci --ignore-scripts --omit=dev', undefined), 'npm ci');
  assert.equal(pluginStepName('uv', ['sync']), 'uv sync');
  assert.equal(pluginStepName('/usr/bin/tar', ['-x']), 'tar');
  assert.equal(pluginStepName('chmod.exe', ['x']), 'chmod');
});

test('stepLimitText reads 2 minutes and 10 minutes, and the default limits are 2 and 10 minutes', () => {
  assert.deepEqual({ ...PLUGIN_EXEC_LIMITS }, { stepMs: 120_000, setupMs: 600_000 });
  assert.ok(Object.isFrozen(PLUGIN_EXEC_LIMITS));
  assert.equal(stepLimitText(600_000), '10 minutes');
  assert.equal(stepLimitText(120_000), '2 minutes');
  assert.equal(stepLimitText(60_000), '1 minute');
  assert.equal(stepLimitText(1_000), '1 second');
  assert.equal(stepLimitText(1_500), '2 seconds');
});

test('an npm ci that never ends stops the install at the limit, ends its children, and the queued install and uninstall complete', { timeout: 20_000 }, async () => {
  const old = await makeOriginRepo('origin-tq-old', 'tq-old');
  await git(old.root, 'rm', '-rq', 'agents', 'workflows');
  await git(old.root, 'commit', '-qm', 'no agents');
  old.sha = await git(old.root, 'rev-parse', 'HEAD');
  const hang = await makeOriginRepo('origin-tq-hang', 'tq-hang');
  const next = await makeOriginRepo('origin-tq-next', 'tq-next');
  const { exec } = makeExec();
  await installPlugin({ repoUrl: old.root, subdir: '', name: 'tq-old', sha: old.sha }, { exec });
  const pidFile = join(scratch, 'tq-hang.pid');
  const hung = npmAs(pluginExec({ setupMs: 1_000 }), standIn('hang-t3', HANG_CLI), pidFile);
  const started = Date.now();
  const first = installPlugin({ repoUrl: hang.root, subdir: '', name: 'tq-hang', sha: hang.sha }, { exec: hung });
  const second = installPlugin({ repoUrl: next.root, subdir: '', name: 'tq-next', sha: next.sha }, { exec });
  const third = uninstallPlugin('tq-old');
  await assert.rejects(first, (e) => {
    assert.equal(e.message, 'Installing "tq-hang" stopped: npm ci did not finish within 1 second. Try again.');
    assert.equal(e.code, 'STEP_TIMED_OUT');
    return true;
  });
  assert.ok(Date.now() - started < loadBudget(6_000));
  assert.ok(await gone(Number(readFileSync(pidFile, 'utf8'))));
  assert.equal(existsSync(pluginDir('tq-hang')), false);
  assert.equal((await second).ok, true);
  await third;
  assert.ok(!lockNow()['tq-hang'] && !lockNow()['tq-old'] && lockNow()['tq-next']);
});

test('a Ctrl+C while a plugin step runs ends the step and its children', {
  timeout: 20_000,
  skip: process.platform === 'win32' ? 'POSIX signals' : false,
}, async () => {
  const pidFile = join(scratch, 'sigint.pid');
  const cli = standIn('hang-sigint', HANG_CLI);
  const driver = join(scratch, 'sigint-driver.mjs');
  const storeUrl = new URL('../src/core/plugin-store.mjs', import.meta.url).href;
  writeFileSync(driver, `import { pluginExec } from ${JSON.stringify(storeUrl)};
pluginExec()(process.execPath, [${JSON.stringify(cli)}], { env: { ...process.env, HANG_PID_FILE: ${JSON.stringify(pidFile)} } }).catch(() => {});
`);
  const parent = (await import('node:child_process')).spawn(process.execPath, [driver], { stdio: 'ignore' });
  const exited = new Promise((r) => parent.on('exit', (code, signal) => r(signal ?? code)));
  const end = Date.now() + 8000;
  while (!existsSync(pidFile) && Date.now() < end) await new Promise((r) => setTimeout(r, 50));
  const kid = Number(readFileSync(pidFile, 'utf8'));
  parent.kill('SIGINT');
  assert.equal(await exited, 'SIGINT');
  assert.ok(await gone(kid));
});

test('a git clone that never ends stops the install at the limit and leaves no half clone', {
  timeout: 20_000,
  skip: process.platform === 'win32' ? 'a POSIX shell script stands in for git' : false,
}, async (t) => {
  const o = await makeOriginRepo('origin-tq-git', 'tq-git');
  const fake = join(scratch, 'fake-git');
  mkdirSync(fake, { recursive: true });
  const seen = join(scratch, 'git-prompt.txt');
  writeFileSync(join(fake, 'git'), `#!/bin/sh
printf '%s' "$GIT_TERMINAL_PROMPT" > "${seen}"
for last; do :; done
mkdir -p "$last"
sleep 600 &
echo $! > "${join(scratch, 'git-bg.pid')}"
exec sleep 600
`, { mode: 0o755 });
  t.after(() => { try { process.kill(Number(readFileSync(join(scratch, 'git-bg.pid'), 'utf8')), 'SIGKILL'); } catch {} });
  const timed = pluginExec({ stepMs: 1_000 });
  const exec = (cmd, args, opts = {}) => (args?.[0] === 'clone'
    ? timed(cmd, args, { ...opts, env: { ...process.env, PATH: fake + delimiter + process.env.PATH } })
    : timed(cmd, args, opts));
  await assert.rejects(
    installPlugin({ repoUrl: o.root, subdir: '', name: 'tq-git', sha: o.sha }, { exec }),
    (e) => e.message === 'Installing "tq-git" stopped: git clone did not finish within 1 second. Try again.',
  );
  assert.equal(readFileSync(seen, 'utf8'), '0');
  assert.equal(existsSync(repoCacheDir(o.root)), false);
  const retry = await installPlugin({ repoUrl: o.root, subdir: '', name: 'tq-git', sha: o.sha }, { exec: makeExec().exec });
  assert.equal(retry.ok, true);
});

test('an update whose npm ci never ends keeps the earlier version in use', { timeout: 20_000 }, async () => {
  const o = await makeOriginRepo('origin-tq-upd', 'tq-upd');
  await installPlugin({ repoUrl: o.root, subdir: '', name: 'tq-upd', sha: o.sha }, { exec: makeExec().exec });
  await bumpOrigin(o.root, 2);
  const hung = npmAs(pluginExec({ setupMs: 1_000 }), standIn('hang-t5', HANG_CLI), join(scratch, 'tq-upd.pid'));
  await assert.rejects(
    updatePlugin('tq-upd', { exec: hung }),
    (e) => e.message === 'Updating "tq-upd" stopped: npm ci did not finish within 1 second. Try again.',
  );
  assert.equal(readlinkSync(pluginCurrentDir('tq-upd')), curTarget('tq-upd', o.sha.slice(0, 7)));
  assert.equal(lockNow()['tq-upd'].pinnedSha, o.sha);
  assert.deepEqual(readdirSync(join(pluginDir('tq-upd'), 'versions')), [o.sha.slice(0, 7)]);
  assert.equal(listInstalledPlugins().find((p) => p.name === 'tq-upd').broken, false);
});

test('a slow npm ci within the limit completes the install', { timeout: 20_000 }, async () => {
  const o = await makeOriginRepo('origin-tq-slow', 'tq-slow');
  const slow = npmAs(pluginExec({ setupMs: 5_000 }), standIn('slow-t6', SLOW_CLI), join(scratch, 'unused.pid'));
  const r = await installPlugin({ repoUrl: o.root, subdir: '', name: 'tq-slow', sha: o.sha }, { exec: slow });
  assert.equal(r.ok, true);
  assert.ok(existsSync(join(pluginCurrentDir('tq-slow'), 'node_modules')));
  assert.ok(lockNow()['tq-slow']);
});

const POSIX_ONLY = process.platform === 'win32' ? 'POSIX process groups' : false;
const pgidOf = (pid) => execFileSync('ps', ['-o', 'pgid=', '-p', String(pid)], { encoding: 'utf8' }).trim();
const killLater = (t, file) => t.after(() => {
  try { process.kill(Number(readFileSync(file, 'utf8')), 'SIGKILL'); } catch {}
});
async function until(fn, ms) {
  const end = Date.now() + ms;
  while (!fn() && Date.now() < end) await new Promise((r) => setTimeout(r, 50));
  return fn();
}
function fakeGit(dirName, body) {
  const dir = join(scratch, dirName);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'git'), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  return { ...process.env, PATH: dir + delimiter + process.env.PATH };
}

test('a Ctrl+C during a git clone lets git remove its half clone, and the next install from that repository works', {
  timeout: 40_000, skip: POSIX_ONLY,
}, async (t) => {
  const root = join(scratch, 'origin-ctrlc');
  mkdirSync(root, { recursive: true });
  await git(root, 'init', '-q', '-b', 'trunk');
  writeTree(root, PLUGIN_FILES('ctrlc'));
  await git(root, 'add', '-A');
  await git(root, 'commit', '-qm', 'c1');
  const trunkSha = await git(root, 'rev-parse', 'HEAD');
  const url = `ssh://localhost${root}`;
  const hold = join(scratch, 'ssh-hold');
  const ready = join(scratch, 'ssh-ready');
  const ssh = join(scratch, 'stand-in-ssh.sh');
  writeFileSync(ssh, `#!/bin/sh
for last; do :; done
if [ -e "${hold}" ]; then
  echo $$ > "${ready}"
  while [ -e "${hold}" ]; do sleep 0.1; done
fi
PATH="$(git --exec-path):$PATH"
eval "$last"
`, { mode: 0o755 });
  writeFileSync(hold, '');
  killLater(t, ready);
  const driver = join(scratch, 'ctrlc-driver.mjs');
  const storeUrl = new URL('../src/core/plugin-store.mjs', import.meta.url).href;
  writeFileSync(driver, `import { installPlugin, pluginExec } from ${JSON.stringify(storeUrl)};
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
const real = pluginExec();
const exec = (cmd, args, opts = {}) => (cmd === 'npm' || /^npm /.test(cmd) || /npm-cli\\.js$/i.test(args?.[0] ?? '')
  ? (mkdirSync(join(opts.cwd, 'node_modules'), { recursive: true }), Promise.resolve({ stdout: '', stderr: '' }))
  : real(cmd, args, opts));
installPlugin({ repoUrl: ${JSON.stringify(url)}, name: 'ctrlc', subdir: '' }, { exec })
  .then(() => process.exit(0), (e) => { console.error(e); process.exit(3); });
`);
  const env = {
    ...process.env, WORCA_MOCK: '1', GIT_SSH_COMMAND: ssh, GIT_SSH_VARIANT: 'simple',
    GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'init.defaultBranch', GIT_CONFIG_VALUE_0: 'main',
  };
  const run = () => {
    const child = spawnProc(process.execPath, [driver], { detached: true, stdio: 'ignore', env });
    return { child, exited: new Promise((r) => child.on('exit', (code, signal) => r(signal ?? code))) };
  };
  const first = run();
  assert.ok(await until(() => existsSync(ready) && existsSync(repoCacheDir(url)), loadBudget(8_000)));
  process.kill(-first.child.pid, 'SIGINT');
  assert.equal(await first.exited, 'SIGINT');
  assert.ok(await until(() => !existsSync(repoCacheDir(url)), loadBudget(5_000)));
  rmSync(hold);
  assert.equal(await run().exited, 0);
  assert.equal(lockNow().ctrlc.pinnedSha, trunkSha);
});

test('a git step runs in the parent\'s process group and an npm ci step in its own', { skip: POSIX_ONLY }, async () => {
  const env = fakeGit('fake-git-pgid', 'ps -o pgid= -p $$');
  const out = await pluginExec()('git', ['status'], { env });
  assert.equal(out.stdout.trim(), pgidOf(process.pid));
  const cli = standIn('pgid-npm', `process.stdout.write(require('node:child_process').execFileSync('ps', ['-o', 'pgid=', '-p', String(process.pid)], { encoding: 'utf8' }));\n`);
  const npm = await pluginExec()(process.execPath, [cli, 'ci']);
  assert.notEqual(npm.stdout.trim(), pgidOf(process.pid));
});

test('a git step that ignores SIGTERM is ended after the grace, the half clone is removed and the queued install completes', {
  timeout: 30_000, skip: POSIX_ONLY,
}, async (t) => {
  const o = await makeOriginRepo('origin-term', 'term-git');
  const next = await makeOriginRepo('origin-term-next', 'term-next');
  const pid = join(scratch, 'term-git.pid');
  const bg = join(scratch, 'term-bg.pid');
  const gitEnv = fakeGit('fake-git-term', `trap '' TERM
echo $$ > "${pid}"
for last; do :; done
mkdir -p "$last"
sleep 600 &
echo $! > "${bg}"
exec sleep 600`);
  killLater(t, pid);
  killLater(t, bg);
  const timed = pluginExec({ stepMs: 1_000 });
  const exec = (cmd, args, opts = {}) => (args?.[0] === 'clone' ? timed(cmd, args, { ...opts, env: gitEnv }) : timed(cmd, args, opts));
  const started = Date.now();
  const first = installPlugin({ repoUrl: o.root, subdir: '', name: 'term-git', sha: o.sha }, { exec });
  const second = installPlugin({ repoUrl: next.root, subdir: '', name: 'term-next', sha: next.sha }, { exec: makeExec().exec });
  await assert.rejects(first, (e) => e.message === 'Installing "term-git" stopped: git clone did not finish within 1 second. Try again.');
  assert.ok(Date.now() - started < loadBudget(6_000));
  assert.ok(await gone(Number(readFileSync(pid, 'utf8'))));
  assert.ok(alive(Number(readFileSync(bg, 'utf8'))));
  assert.equal(existsSync(repoCacheDir(o.root)), false);
  assert.equal((await second).ok, true);
});

test('a spawn that gives no stdout and emits error is rejected, and so is a spawn that throws', async () => {
  const before = process.listenerCount('SIGINT');
  let uncaught = null;
  const onUncaught = (e) => { uncaught = e; };
  process.on('uncaughtException', onUncaught);
  const emfile = () => Object.assign(new Error('spawn git EMFILE'), { code: 'EMFILE' });
  const silent = () => {
    const child = Object.assign(new EventEmitter(), { stdout: null, stderr: null, pid: undefined, exitCode: null, signalCode: null, kill() {} });
    process.nextTick(() => child.emit('error', emfile()));
    return child;
  };
  try {
    await assert.rejects(pluginExec({ spawn: silent })('git', ['clone']), (e) => e.code === 'EMFILE');
    await assert.rejects(pluginExec({ spawn: () => { throw emfile(); } })('git', ['clone']), (e) => e.code === 'EMFILE');
    await new Promise((r) => setImmediate(r));
  } finally {
    process.off('uncaughtException', onUncaught);
  }
  assert.equal(uncaught, null);
  assert.equal(process.listenerCount('SIGINT'), before);
});

for (const sig of ['SIGTERM', 'SIGHUP']) {
  test(`${sig} ends a running npm ci step and its children`, { timeout: 20_000, skip: POSIX_ONLY }, async () => {
    const pidFile = join(scratch, `sig-${sig}.pid`);
    const cli = standIn(`hang-${sig}`, HANG_CLI);
    const driver = join(scratch, `sig-${sig}-driver.mjs`);
    const storeUrl = new URL('../src/core/plugin-store.mjs', import.meta.url).href;
    writeFileSync(driver, `import { pluginExec } from ${JSON.stringify(storeUrl)};
pluginExec()(process.execPath, [${JSON.stringify(cli)}, 'ci'], { env: { ...process.env, HANG_PID_FILE: ${JSON.stringify(pidFile)} } }).catch(() => {});
`);
    const parent = spawnProc(process.execPath, [driver], { stdio: 'ignore' });
    const exited = new Promise((r) => parent.on('exit', (code, signal) => r(signal ?? code)));
    assert.ok(await until(() => existsSync(pidFile), 8000));
    const kid = Number(readFileSync(pidFile, 'utf8'));
    parent.kill(sig);
    assert.equal(await exited, sig);
    assert.ok(await gone(kid));
  });
}

test('the output limit ends a step with an error', { timeout: 20_000 }, async (t) => {
  const pidFile = join(scratch, 'maxbuf.pid');
  const cli = standIn('maxbuf-npm', `${HANG_CLI}setTimeout(() => process.stdout.write('x'.repeat(4096)), 300);\n`);
  await assert.rejects(
    pluginExec()(process.execPath, [cli, 'ci'], { maxBuffer: 1024, env: { ...process.env, HANG_PID_FILE: pidFile } }),
    (e) => e.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER',
  );
  assert.ok(await gone(Number(readFileSync(pidFile, 'utf8'))));
  if (process.platform === 'win32') return;
  const gitPid = join(scratch, 'maxbuf-git.pid');
  const env = fakeGit('fake-git-maxbuf', `echo $$ > "${gitPid}"
head -c 4096 /dev/zero | tr '\\0' x
exec sleep 600`);
  killLater(t, gitPid);
  await assert.rejects(
    pluginExec()('git', ['status'], { maxBuffer: 1024, env }),
    (e) => e.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER',
  );
  assert.ok(await gone(Number(readFileSync(gitPid, 'utf8')), loadBudget(3_000)));
});
