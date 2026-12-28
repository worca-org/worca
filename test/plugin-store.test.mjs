import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdirSync, writeFileSync, rmSync, existsSync, readdirSync, readlinkSync, lstatSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { useTempHome } from './helpers/temp-home.mjs';
import { checkRows } from './helpers/rows.mjs';
import { pluginDir, pluginCurrentDir, pluginDataDir, readPluginsLock } from '../src/core/plugins-lock.mjs';
import { writePluginConfig } from '../src/core/plugin-config.mjs';
import { setBinding, listBindingsForScope } from '../src/core/source-bindings.mjs';
import { installPlugin, uninstallPlugin, linkPlugin } from '../src/core/plugin-store.mjs';
import { setNodeModel } from '../src/core/config.mjs';
import { writeGraphWorkflow } from '../src/core/workflows.mjs';
import { tmpDir } from './helpers/tmp.mjs';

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

test('an installed plugin is unpacked at its pinned commit, set up without install scripts, locked and listed', async () => {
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

test('uninstalling a plugin keeps its data unless a purge is asked for', async () => {
  await writePluginConfig(NAME, [{ key: 'token', secret: true }], { token: 'keep' });
  setBinding({ scopeType: 'project', scopeKey: 'proj-x', plugin: NAME, sourceId: 'demo' }, 'work');
  const r = await uninstallPlugin(NAME);
  assert.equal(r.ok, true);
  assert.equal(r.dataKept, true);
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

test('an install that fails half way leaves nothing behind', async () => {
  const bad = await makeOriginRepo('origin-bad', 'bad-plugin');
  const { exec } = makeExec({ npmFails: true });
  await assert.rejects(
    () => installPlugin({ repoUrl: bad.root, subdir: '', name: 'bad-plugin', sha: bad.sha }, { exec }),
    /npm ci exploded/,
  );
  assert.equal(existsSync(pluginDir('bad-plugin')), false, 'partial versions/<sha7> cleaned, dir tidied');
  assert.equal(readPluginsLock()['bad-plugin'], undefined);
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

const pluginInWorkflow = async ({ name, files, workflowId, kind, key }) => {
  const dev = join(scratch, `dev-${name}`);
  writeTree(dev, { 'worca-cc-plugin.json': manifestFor(name), ...files });
  await linkPlugin(name, dev);
  await writeGraphWorkflow({
    id: workflowId, name: workflowId, domain: 'general', wires: [],
    nodes: [{ id: 'n_task', kind: 'task', x: 0, y: 0, config: {} }, { id: 'n_x', kind, key, x: 200, y: 0, config: {} }],
  });
};

test('a plugin whose script, agent or model a workflow uses cannot be uninstalled: the refusal names the workflows', async () => {
  await checkRows([
    { name: 'a script', files: guardScriptFiles('soloScript'), kind: 'script', key: 'soloScript' },
    { name: 'an agent', files: GUARD_AGENT_FILES, kind: 'agent', key: 'guardAgent' },
  ].map((row) => ({ name: row.name, run: async () => {
    const name = `${row.kind}-plugin`;
    await pluginInWorkflow({ ...row, name, workflowId: `wf_${row.kind}` });
    await assert.rejects(() => uninstallPlugin(name), (err) => {
      assert.equal(err.code, 'REFERENCED');
      assert.deepEqual(err.references.map((r) => [r.workflowId, r.keys]), [[`wf_${row.kind}`, [row.key]]]);
      return true;
    });
    assert.ok(readPluginsLock()[name], 'nothing uninstalled');
  } })));
  const dev = join(scratch, 'dev-model-plugin');
  writeTree(dev, { 'worca-cc-plugin.json': JSON.stringify({ ...JSON.parse(manifestFor('model-plugin')),
    models: [{ id: 'plugin-model', label: 'Plugin model', efforts: [], env: { ANTHROPIC_BASE_URL: 'https://models.example.test' } }] }) });
  await linkPlugin('model-plugin', dev);
  const project = join(scratch, 'uses-the-model');
  mkdirSync(project);
  await setNodeModel(project, 'wf_agent', 'n_x', { model: 'plugin-model' });
  await assert.rejects(() => uninstallPlugin('model-plugin'), (err) => err.code === 'REFERENCED' && err.references[0].id === 'plugin-model');
  assert.ok(readPluginsLock()['model-plugin'], 'nothing uninstalled');
});
