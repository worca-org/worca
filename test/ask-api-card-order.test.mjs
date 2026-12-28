import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdirSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';

import { useTempHome } from './helpers/temp-home.mjs';
import { tmpDir } from './helpers/tmp.mjs';
import { waitFor } from './helpers/wait.mjs';
import { PATCHABLE_CARD_TYPES } from '../src/core/ask/proposal-kinds.mjs';
import { _resetForTests as closeDbForTests } from '../src/core/db.mjs';

useTempHome(after);

let home; let osHome; let mod; let store; let askCardRoute; let kinds;
const saved = {};
const KEYS = ['WORCA_HOME', 'HOME', 'USERPROFILE', 'WORCA_MOCK', 'WORCA_AGENT_USER', 'WORCA_AGENT_HOME', 'WORCA_TEST_ALLOW_HOME_FALLBACK'];

before(async () => {
  home = tmpDir('worca-cc-cardorder-');
  osHome = tmpDir('worca-cc-cardorder-os-');
  for (const k of KEYS) saved[k] = process.env[k];
  delete process.env.WORCA_AGENT_USER; delete process.env.WORCA_AGENT_HOME;
  Object.assign(process.env, { WORCA_HOME: home, HOME: osHome, USERPROFILE: osHome, WORCA_MOCK: '1', WORCA_TEST_ALLOW_HOME_FALLBACK: '1' });
  mod = await import('../ui/server.mjs');
  store = await import('../src/core/ask/store.mjs');
  ({ askCardRoute } = await import('../ui/routes/chat/thread-cards.mjs'));
  kinds = await import('../ui/server/card-kinds.mjs');
});

const settled = async () => {
  const until = Date.now() + 20_000;
  while ([...mod._testing.askJobs.values()].some((job) => job.status === 'running')) {
    if (Date.now() > until) throw new Error('a chat turn did not end');
    await new Promise((r) => setTimeout(r, 20));
  }
};

after(async () => {
  try { await settled(); } catch {}
  for (const k of KEYS) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
  closeDbForTests();
  for (const d of [home, osHome]) await rm(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }).catch(() => {});
});

const GONE = 'nowhere-0000aaaa';
const OPAQUE = 'f3a91c0e7b5d42688e0f1a2b3c4d5e6f7a8b9c0d';
const CARDS = {
  schedule: { card: { action: 'nope', id: 'sch_0000abcd' }, keeps: ['error', 'ok'] },
  model: { card: { kind: 'remove', change: { kind: 'remove', id: 'no-such-model' } }, keeps: ['error', 'ok'] },
  web: { card: { host: 'a.dev', change: { host: 'a.dev' } }, apply: { scope: 'chat' }, keeps: ['error', 'ok'] },
  'script-approval': { card: { kind: 'run', key: 'mark' }, keeps: ['error', 'ok'], agent: 'ACTIONS_AGENT_BLOCKED' },
  workspace: { card: { kind: 'rename', change: { workspaceId: 'wks-gone-0000abcd', name: 'x' } }, keeps: ['code', 'error', 'ok'] },
  actions: { card: { kind: 'project', change: { projectKey: GONE, config: { actions: [{ kind: 'command' }] } } }, keeps: ['code', 'error', 'ok'], agent: 'ACTIONS_AGENT_BLOCKED' },
  mcp: { card: { kind: 'remove', change: { name: OPAQUE } }, keeps: ['code', 'error', 'ok'], agent: 'ACTIONS_AGENT_BLOCKED' },
  proxy: { card: { change: { upstream: 'not a proxy' } }, keeps: ['code', 'error', 'ok'], agent: 'PROXY_AGENT_BLOCKED' },
  environment: { card: { kind: 'spec', projectKey: GONE, change: {} }, keeps: ['code', 'error', 'ok'], agent: 'EXEC_ENV_AGENT_BLOCKED' },
  clone: { card: { change: { url: 'not a url' } }, keeps: ['code', 'error', 'ok'] },
  project: { card: { change: { kind: 'nope' } }, keeps: ['code', 'error', 'ok'] },
  metrics: { card: { kind: 'enable', projectKey: GONE }, keeps: ['code', 'error', 'ok'] },
  policy: { card: { kind: 'enable', projectKey: GONE }, keeps: ['code', 'error', 'ok'] },
  away: { card: { level: 'project', projectKey: GONE, change: {} }, keeps: ['code', 'error', 'ok'] },
  'run-stop': { card: { runId: 'gone', pipelineId: 'aaaa0009', title: 'x', branch: '', status: 'running' }, keeps: ['code', 'error', 'ok'], noTurn: true },
};

let seq = 0;
function seed(type, state = 'proposed', card = CARDS[type]?.card) {
  seq += 1;
  const cardId = `card_${String(seq).padStart(8, '0')}`;
  const thread = store.createThread();
  store.appendMessage(thread.id, { role: 'assistant', status: 'done', blocks: [{ kind: 'card', id: cardId, state, card: { type, summary: `Change ${type}`, ...card } }] });
  return { id: thread.id, cardId };
}
const stateOf = (at) => store.findCard(at.id, at.cardId).block.state;
async function press(at, body, { headers = {}, ...req } = {}) {
  let out = null;
  const res = { statusCode: 200, status(c) { this.statusCode = c; return this; }, json(p) { out = { status: this.statusCode, body: p }; return this; } };
  await askCardRoute({ params: { id: at.id, cardId: at.cardId }, body, headers: { host: 'localhost', ...headers }, socket: { remoteAddress: '127.0.0.1' }, ...req }, res);
  return out;
}
const applyBody = (type) => ({ state: 'applied', ...CARDS[type].apply });

test('every settings card refuses in one order: a wrong verb, a wrong body, a settled card, who asks', async () => {
  for (const type of Object.keys(CARDS)) {
    assert.equal((await press(seed(type, 'applied'), { state: 'nope' })).status, 400, type);
    if (type === 'web') assert.equal((await press(seed(type, 'applied'), { state: 'applied', scope: 'ever' })).status, 400, 'the body, before the state');
    for (const body of [applyBody(type), { state: 'declined' }]) {
      for (const state of ['applied', 'failed', 'declined']) {
        const at = seed(type, state);
        assert.deepEqual([(await press(at, body)).status, stateOf(at)], [409, state], `${type}, ${body.state} on ${state}`);
      }
    }
  }
  process.env.WORCA_AGENT_USER = 'worca-agent';
  process.env.WORCA_AGENT_HOME = join(osHome, 'agent');
  try {
    for (const [type, c] of Object.entries(CARDS)) {
      if (!c.agent) continue;
      assert.equal((await press(seed(type, 'applied'), applyBody(type))).status, 409, `${type}: a settled card says so first`);
      const at = seed(type);
      const r = await press(at, applyBody(type));
      assert.deepEqual([r.status, r.body.code, stateOf(at)], [403, c.agent, 'proposed'], `${type}: an agent on this machine changes nothing`);
    }
  } finally { delete process.env.WORCA_AGENT_USER; delete process.env.WORCA_AGENT_HOME; }
  const at = seed('environment');
  const r = await press(at, applyBody('environment'), { headers: { origin: 'https://elsewhere.test' } });
  assert.deepEqual([r.status, r.body.code, stateOf(at)], [403, 'EXEC_ENV_CROSS_ORIGIN', 'proposed'], 'a page of another site');
});

test('a change that cannot be made fails its card, keeps what the kind keeps, and a second press meanwhile is refused', async () => {
  for (const [type, c] of Object.entries(CARDS)) {
    const at = seed(type);
    const [first, second] = await Promise.all([press(at, applyBody(type)), press(at, applyBody(type))]);
    assert.equal(second.status, 409, type);
    assert.deepEqual([first.status, first.body.block.state], [200, 'failed'], `${type}: ${JSON.stringify(first.body)}`);
    const { result } = first.body.block.card;
    assert.deepEqual(Object.keys(result).sort(), c.keeps, `${type}: ${JSON.stringify(result)}`);
    assert.equal(result.ok, false);
    assert.ok(result.error, type);
    if (type === 'mcp') assert.ok(!result.error.includes(OPAQUE), 'a refusal never quotes a secret');
    assert.equal('turn' in first.body, !c.noTurn, type);
    await settled();
  }
  const { ctx } = mod._testing;
  const { listProjects } = await import('../src/core/projects.mjs');
  const outside = tmpDir('worca-cc-cardorder-outside-');
  const at = seed('project', 'proposed', { change: { kind: 'add', path: outside } });
  ctx.REMOTE_MODE = true;
  try { await press(at, applyBody('project')); } finally { ctx.REMOTE_MODE = false; }
  const { block } = store.findCard(at.id, at.cardId);
  assert.deepEqual([block.state, block.card.result.code], ['failed', 'FS_OUTSIDE_ALLOWED'], 'a hosted Worca adds no folder outside the allowed ones');
  assert.equal((await listProjects()).some((p) => p.path === outside), false);
  await settled();
});

async function changesThatWork() {
  const { ctx } = mod._testing;
  const { insertProject, listProjects } = await import('../src/core/projects.mjs');
  const { createWorkspace, readWorkspace } = await import('../src/core/workspaces.mjs');
  const settings = await import('../src/core/settings.mjs');
  const config = await import('../src/core/config.mjs');
  const { validateMcpChange } = await import('../src/core/ask/mcp-deps.mjs');
  const { readMcpStore } = await import('../src/core/mcp/store.mjs');
  const { createTicket, getTicket } = await import('../src/core/scheduler.mjs');
  const { readScript } = await import('../src/core/script-store.mjs');
  const { seedPipeline } = await import('./helpers/db-seed.mjs');
  await settings.setAskWeb({ enabled: true, anyHost: false, allowedDomains: ['a.dev'], search: null });
  const [one, two, repo] = [['one', 'none'], ['two', 'none'], ['repo', 'git']].map(([name, vcs]) => { mkdirSync(join(osHome, name)); return insertProject({ name, path: join(osHome, name), vcs }); });
  const ws = await createWorkspace({ name: 'Pair', projectPaths: [one.path, two.path] });
  const ticket = createTicket({ title: 'Later', projectDir: one.path, runAtMs: Date.now() + 3_600_000, request: { prompt: 'x' } });
  const run = await seedPipeline(one.path, { title: 'Fix', status: 'running' });
  const orch = Object.assign(new EventEmitter(), { stops: 0, stop() { this.stops += 1; } });
  ctx.runs.set('run-live', { id: 'run-live', orch, projectDir: one.path, pipelineId: run.id, title: 'Fix', status: 'running', startedAt: new Date().toISOString(), events: [], kind: 'run' });
  const clones = [];
  ctx.startCloneJob = async (req) => { clones.push(req.url); return { id: 'cln_fake', state: 'done', project: { name: 'api', path: join(osHome, 'api'), key: 'api-0000aaaa' } }; };
  const meta = { metaVersion: 2, displayName: 'Mark', description: 'Writes a marker.', runtime: 'node', inputs: [], outputs: [] };
  return {
    schedule: { card: { action: 'cancel', id: ticket.id }, read: () => getTicket(ticket.id).status },
    model: { card: { kind: 'add_model', change: { model: { id: 'local-llama', label: 'Local', upstream: { provider: 'openai', api: 'openai-chat', model: 'llama', baseUrl: 'http://127.0.0.1:8080/v1' } } } }, read: () => settings.listGlobalModels().map((m) => m.id) },
    web: { card: { change: { host: 'docs.example.com' } }, apply: { scope: 'always' }, read: () => settings.askWeb().allowedDomains },
    'script-approval': { card: { kind: 'save', key: 'mark', save: { meta, source: 'export default async () => ({ summary: "ran" });\n', cases: null } }, read: async () => (await readScript('mark'))?.source ?? null },
    workspace: { card: { kind: 'rename', change: { workspaceId: ws.id, name: 'Renamed' } }, read: async () => (await readWorkspace(ws.id)).name },
    actions: { card: { kind: 'project', change: { projectKey: one.key, config: { actions: [{ id: 'run', label: 'Run', kind: 'task', cmd: 'npm start' }] } } }, read: () => config.readProjectActions(one.key).actions.map((a) => a.id) },
    mcp: { card: (await validateMcpChange({ kind: 'add', name: 'files', type: 'stdio', command: 'npx', args: ['files-server'] })).card, read: async () => Object.keys((await readMcpStore()).manual) },
    proxy: { card: { kind: 'settings', patch: { upstream: 'proxy.acme.test:3128' } }, read: () => settings.networkProxySettings().upstream },
    environment: { card: { kind: 'spec', projectKey: repo.key, change: { clear: false, spec: { version: 1, tools: [], apt: ['jq'] } } }, read: () => config.readProjectExecEnv(repo.key).spec?.apt ?? null },
    clone: { card: { change: { url: 'https://github.com/acme/api.git', name: 'api' } }, read: () => clones },
    project: { card: { change: { kind: 'create', name: 'landing-page', useGit: false } }, read: async () => (await listProjects()).map((p) => p.name) },
    metrics: { card: { kind: 'record', projectKey: one.key, record: false }, read: () => config.readTeamMetricsPrefs(one.key)?.record ?? null },
    policy: { card: { kind: 'workspace_home', workspaceId: ws.id, homePath: one.path }, read: async () => (await readWorkspace(ws.id)).policyProject },
    away: { card: { level: 'user', set: { graceMinutes: 17 }, unset: [] }, read: () => settings.nightModeSettings() },
    'run-stop': { card: { runId: 'run-live', pipelineId: run.id, title: 'Fix', branch: '', status: 'running' }, read: () => orch.stops },
  };
}

test('every kind of settings card writes nothing when it is declined and its change once when it is applied', async () => {
  const works = await changesThatWork();
  assert.deepEqual(Object.keys(works).sort(), [...PATCHABLE_CARD_TYPES].filter((type) => type === 'clone' || kinds.cardStepsOf(type)).sort(), 'a kind of card without a row here');
  for (const [type, { card, apply, read }] of Object.entries(works)) {
    const stored = async () => JSON.stringify(await read());
    const before = await stored();
    const no = seed(type, 'proposed', card);
    assert.equal((await press(no, { state: 'declined' })).status, 200, type);
    assert.deepEqual([stateOf(no), await stored()], ['declined', before], `${type}, declined`);
    const yes = seed(type, 'proposed', card);
    const answer = await press(yes, { state: 'applied', ...apply });
    assert.equal(answer.status, 200, type);
    await waitFor(() => stateOf(yes) !== 'cloning');
    const after = await stored();
    assert.equal(stateOf(yes), 'applied', `${type}: ${JSON.stringify(answer.body.block)}`);
    assert.notEqual(after, before, `${type}, applied`);
    assert.equal((await press(yes, { state: 'applied', ...apply })).status, 409, type);
    assert.equal(await stored(), after, `${type}, pressed twice`);
    await settled();
  }
});
