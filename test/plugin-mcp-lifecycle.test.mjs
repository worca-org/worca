import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { appServer } from './helpers/app-server.mjs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { useTempHome } from './helpers/temp-home.mjs';
import { JIRA, writeMcpPlugin } from './helpers/mcp-plugin-fixture.mjs';
import { disk, put } from './helpers/mcp-store-fixtures.mjs';
import { loadCatalog } from '../src/core/mcp/catalog.mjs';
import { readMcpStore } from '../src/core/mcp/store.mjs';
import { loadSkillCatalog } from '../src/core/skills-registry/catalog.mjs';
import { linkPlugin, reimportPlugin } from '../src/core/plugin-store.mjs';
import { createProfile, listProfiles, readPluginConfig, writePluginConfig } from '../src/core/plugin-config.mjs';
import { listBindingsForScope, setBinding } from '../src/core/source-bindings.mjs';
import { readPluginsLock } from '../src/core/plugins-lock.mjs';
import { loadAgentRegistry } from '../src/core/agent-registry.mjs';
import { loadScriptRegistry } from '../src/core/script-registry.mjs';
import { listTaskSources } from '../src/core/sources.mjs';
import { allPluginModels } from '../src/core/plugin-models.mjs';
import { discoverChannels } from '../src/core/chat/channel-host.mjs';
import { pluginSkillDirs } from '../src/core/skills.mjs';
import { listWorkflows } from '../src/core/workflows.mjs';
import { tmpDir } from './helpers/tmp.mjs';

useTempHome(after);
const run = promisify(execFile);
const scratch = tmpDir('worca-cc-mcp-life-');
let srv, base, repo, sha;

before(async () => {
  process.env.WORCA_MOCK = '1';
  repo = writeMcpPlugin(join(scratch, 'repo'), { name: 'acme-tools' });
  const git = (...a) => run('git', ['-C', repo, '-c', 'user.email=t@t', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', ...a]);
  await run('git', ['init', '-q', '-b', 'main', repo]);
  await git('add', '-A');
  await git('commit', '-qm', 'c1');
  sha = (await git('rev-parse', 'HEAD')).stdout.trim();
  const { app } = await import('../ui/server.mjs');
  srv = appServer(app);
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${srv.address().port}`;
});
after(async () => {
  if (srv) await new Promise((r) => srv.close(r));
  delete process.env.WORCA_MOCK;
  rmSync(scratch, { recursive: true, force: true });
});

const TEAM_ID = 'team-acme-platform-9333';

async function twoPluginsInUse() {
  const installed = await fetch(`${base}/api/plugins/install`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ repoUrl: repo, subdir: '', name: 'acme-tools', sha }) });
  assert.equal(installed.status, 200, await installed.text());
  await linkPlugin('dev-tools', writeMcpPlugin(join(scratch, 'dev'), { name: 'dev-tools' }));
  const at = '2026-09-29T00:00:00Z';
  const member = (server) => ({ server, enabled: true, values: {} });
  const secret = (value) => ({ token: { value, updatedAt: at } });
  const tested = { at, ok: true, tools: ['search'], error: null, fingerprint: '0123456789abcdef' };
  put('sets', {
    sets: { general: { name: 'General', members: [member('plugin:acme-tools/jira')] },
      billing: { name: 'Billing', slug: 'billing', members: ['plugin:acme-tools/jira', 'plugin:dev-tools/jira', 'manual:pg', 'plugin:acme-tools-2/jira'].map(member) } },
    teams: { 'acme/platform': { id: TEAM_ID, slug: 'team-platfor', name: 'Team', members: { 'plugin:acme-tools/jira': { enabled: true, values: {}, seeded: {}, consent: 'h' } } } },
  });
  put('secrets', { sets: { billing: { 'plugin:acme-tools/jira': secret('tok-1'), 'plugin:dev-tools/jira': secret('tok-2') }, [TEAM_ID]: { 'plugin:acme-tools/jira': secret('tok-3') } } });
  put('tests', { tests: { 'billing|plugin:acme-tools/jira': tested, [`${TEAM_ID}|plugin:acme-tools/jira`]: tested, 'billing|plugin:dev-tools/jira': tested } });
}

test('uninstall removes the plugin\'s memberships, Team state, secrets and tests; bases stay reserved', async () => {
  await twoPluginsInUse();
  const r = await fetch(`${base}/api/plugins/acme-tools`, { method: 'DELETE' });
  assert.equal(r.status, 200, await r.text());
  const s = await readMcpStore();
  assert.deepEqual(s.sets.general.members, []);
  assert.deepEqual(s.sets.billing.members.map((m) => m.server), ['plugin:dev-tools/jira', 'manual:pg', 'plugin:acme-tools-2/jira'],
    'a plugin whose name extends acme-tools keeps its membership');
  assert.deepEqual(Object.keys(s.teams['acme/platform'].members), []);
  const secrets = disk('secrets').sets;
  assert.deepEqual(Object.keys(secrets.billing), ['plugin:dev-tools/jira']);
  assert.equal(secrets[TEAM_ID], undefined, 'the Team token is gone, not just hidden');
  assert.deepEqual(Object.keys(disk('tests').tests), ['billing|plugin:dev-tools/jira']);
  assert.equal(s.bases['plugin:acme-tools/jira'], 'jira', 'a later same-named plugin never inherits the base');
});

const KEEPER = 'keeper-tools';
const KEEPER_SCHEMA = [{ key: 'site', type: 'text', label: 'Site' }, { key: 'token', type: 'text', secret: true, required: true, label: 'Token' }];
const keeperFiles = (version, { servers = { jira: JIRA }, agents = ['keeperAgent'], broken = false } = {}) => ({
  'worca-cc-plugin.json': broken ? '{' : JSON.stringify({
    name: KEEPER, version, engines: { 'worca-cc-api': '>=5 <6' }, mcpServers: servers,
    taskSources: [{ id: 'tickets', displayName: 'Tickets', module: './source.mjs', multiProfile: true, configSchema: KEEPER_SCHEMA,
      inputs: [{ key: 'task', type: 'task-browser', label: 'Task' }] }],
    chatChannels: [{ id: 'main', displayName: 'Main', platform: 'keeperchat', module: './channel.mjs', configSchema: [{ ...KEEPER_SCHEMA[1], key: 'botToken' }] }],
    models: [{ id: 'keeper-model', label: 'Keeper model', efforts: [], env: { ANTHROPIC_BASE_URL: 'https://models.example.test' } }],
  }),
  'source.mjs': 'export default () => ({});\n',
  'channel.mjs': 'export default () => ({});\n',
  'mcp/jira.mjs': '',
  'workflows/keeper-flow.json': JSON.stringify({ name: 'Keeper flow', version: 2, domain: 'general',
    nodes: [{ id: 'n_task', kind: 'task', x: 0, y: 0, config: {} }, { id: 'n_a', kind: 'agent', key: 'planner', x: 200, y: 0, config: {} }, { id: 'n_end', kind: 'end', x: 400, y: 0, config: {} }],
    wires: [{ id: 'w1', from: { node: 'n_task', port: 'task' }, to: { node: 'n_a', port: 'task' } }, { id: 'w2', from: { node: 'n_a', port: 'plan' }, to: { node: 'n_end', port: 'result' } }] }),
  'skills/keeper-skill/SKILL.md': '---\nname: keeper-skill\ndescription: Keeps\n---\nKeep.\n',
  'scripts/keeperScript.meta.json': JSON.stringify({ key: 'keeperScript', metaVersion: 2, displayName: 'Keeper script', runtime: 'shell', command: 'true',
    inputs: [], outputs: [{ id: 'log', type: 'md', when: 'always', filename: 'keeper-cycle{cycle}.md' }] }),
  ...Object.fromEntries(agents.flatMap((key) => [[`agents/${key}.md`, `# ${key}\n`], [`agents/${key}.meta.json`, JSON.stringify({ metaVersion: 2, key, displayName: key,
    agentFile: `${key}.md`, runnerType: 'producer', inputs: [{ id: 'task', type: 'md' }], outputs: [{ id: 'plan', type: 'md', filename: '{base}.md' }] })]])),
});
async function inUseOf(plugin) {
  const store = await readMcpStore();
  const mine = (list) => list.some((x) => x.plugin === plugin && x.pluginEnabled !== false);
  const from = (registry) => Object.values(registry).filter((x) => x.origin === `plugin:${plugin}`).map((x) => x.key);
  return [...from(loadAgentRegistry()), ...from(loadScriptRegistry()), ...((await listWorkflows()).some((w) => w.origin === `plugin:${plugin}`) ? ['workflow'] : []),
    ...(mine(listTaskSources()) ? ['task source'] : []), ...(mine(discoverChannels()) ? ['chat channel'] : []),
    ...(mine(allPluginModels()) ? ['model'] : []), ...(mine(pluginSkillDirs()) ? ['skill of a step'] : []),
    ...(mine(await loadCatalog(store)) ? ['MCP server'] : []), ...(mine(loadSkillCatalog()) ? ['skill of a set'] : [])].sort();
}

test('a plugin that a person switched off stays off, with its settings, keys and sets, through an update, a failed update and a new import; only the person switches it on', async () => {
  const root = join(scratch, 'keeper');
  const git = async (...a) => (await run('git', ['-C', root, '-c', 'user.email=t@t', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', ...a])).stdout.trim();
  const commit = async (version, opts) => {
    for (const [rel, text] of Object.entries(keeperFiles(version, opts))) {
      mkdirSync(dirname(join(root, rel)), { recursive: true });
      writeFileSync(join(root, rel), text);
    }
    await git('add', '-A');
    await git('commit', '-qm', version);
    return git('rev-parse', 'HEAD');
  };
  const post = async (path, body) => {
    const r = await fetch(`${base}/api/plugins/${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    return { status: r.status, text: await r.text() };
  };
  const update = (candidateSha) => post(`${KEEPER}/update`, { confirm: true, candidateSha });
  mkdirSync(root, { recursive: true });
  await run('git', ['init', '-q', '-b', 'main', root]);
  const v1 = await commit('1.0.0');
  const installed = await post('install', { repoUrl: root, subdir: '', name: KEEPER, sha: v1, marketplace: 'acme' });
  assert.equal(installed.status, 200, installed.text);
  const everything = ['MCP server', 'chat channel', 'keeperAgent', 'keeperScript', 'model', 'skill of a set', 'skill of a step', 'task source', 'workflow'];
  assert.deepEqual(await inUseOf(KEEPER), everything);

  createProfile(KEEPER, 'work', 'Work');
  for (const [profile, token] of [[undefined, 'tok-default'], ['work', 'tok-work']]) await writePluginConfig(KEEPER, KEEPER_SCHEMA, { site: 'https://acme.example', token }, profile);
  setBinding({ scopeType: 'project', scopeKey: 'proj-k', plugin: KEEPER, sourceId: 'tickets' }, 'work');
  const jira = `plugin:${KEEPER}/jira`;
  const skill = `skill:plugin:${KEEPER}/keeper-skill`;
  put('sets', { sets: {
    general: { name: 'General', members: [{ server: jira, enabled: false, values: { baseUrl: 'https://own.example' } }], skills: [{ skill, enabled: false }] },
    billing: { name: 'Billing', slug: 'billing', members: [{ server: jira, enabled: true, values: {} }], skills: [{ skill, enabled: true }] },
  }, teams: {} });
  put('secrets', { sets: { billing: { [jira]: { token: { value: 'tok-mcp', updatedAt: '2026-09-29T00:00:00Z' } } } } });
  assert.equal((await post(`${KEEPER}/enable`, { enabled: false })).status, 200);
  assert.deepEqual(await inUseOf(KEEPER), [], 'switched off is off for every kind of thing a plugin brings');

  const decided = async () => {
    const { pinnedSha: _p, version: _v, updatedAt: _u, lockfileHash: _h, ...entry } = readPluginsLock()[KEEPER];
    const { sets } = await readMcpStore();
    return structuredClone({ entry, profiles: listProfiles(KEEPER), config: [undefined, 'work'].map((p) => readPluginConfig(KEEPER, KEEPER_SCHEMA, p)),
      bindings: listBindingsForScope('project', 'proj-k'), sets: JSON.parse(JSON.stringify(sets)), secrets: disk('secrets').sets });
  };
  const before = await decided();
  assert.deepEqual([before.entry.enabled, before.entry.marketplace, before.config[1].token], [false, 'acme', 'tok-work']);
  const stillAsDecided = async (step, version) => {
    assert.equal(readPluginsLock()[KEEPER].version, version, step);
    assert.deepEqual(await decided(), before, step);
    assert.deepEqual(await inUseOf(KEEPER), [], step);
  };

  const moved = { jira: { ...JIRA, args: ['./mcp/jira.mjs', '--v2'] }, wiki: { ...JIRA, description: 'Wiki' } };
  const v2 = await commit('2.0.0', { servers: moved, agents: ['keeperAgent', 'newAgent'] });
  const updated = await update(v2);
  assert.equal(updated.status, 200, updated.text);
  await stillAsDecided('after the update', '2.0.0');
  assert.notEqual((await update(await commit('3.0.0', { broken: true }))).status, 200);
  await stillAsDecided('after an update that failed', '2.0.0');
  await reimportPlugin(KEEPER);
  await stillAsDecided('after its workflows were read again', '2.0.0');

  assert.equal((await post(`${KEEPER}/enable`, { enabled: true })).status, 200);
  assert.deepEqual(await inUseOf(KEEPER), [...everything, 'newAgent'].sort());
});
