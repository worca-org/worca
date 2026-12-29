import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { writeFile, rm, realpath } from 'node:fs/promises';
import { join, basename } from 'node:path';
import { spawnSync } from 'node:child_process';
import { getDb } from '../src/core/db.mjs';
import { templateRepo } from './helpers/git-dir.mjs';
import { useTempHome } from './helpers/temp-home.mjs';

after(stopActionsAndServer);
const homeDir = useTempHome(after, 'worca-cc-apiact-home-');
const created = [];
let srv, base, repo, key, id, SRV;
const JSONH = { 'Content-Type': 'application/json' };
const NODE = `"${process.execPath}"`;
const git = (cwd, args) => spawnSync('git', args, { cwd, encoding: 'utf8' });

function freshRepo(prefix = 'worca-cc-apiact-') {
  const dir = templateRepo('apiact', { branch: 'main', user: true, files: { 'README.md': '# hi\n' }, prefix });
  created.push(dir);
  return dir;
}

const post = (p, body) => fetch(`${base}${p}`, { method: 'POST', headers: JSONH, body: JSON.stringify(body) });
const put = (p, body) => fetch(`${base}${p}`, { method: 'PUT', headers: JSONH, body: JSON.stringify(body) });
const getJson = async (p) => (await fetch(`${base}${p}`)).json();
let RUN;
async function seed(feature) {
  const { seedPipeline } = await import('./helpers/db-seed.mjs');
  const { worcaHome } = await import('../src/core/projects.mjs');
  git(repo, ['branch', feature]);
  const s = await seedPipeline(repo, { status: 'done',
    branch: { source: 'main', feature, runRootMode: 'detached', worktreeRemoved: true, branchKept: true } });
  getDb().prepare(`UPDATE pipelines SET branch = json_set(branch, '$.worktreeDir', ?) WHERE id = ?`)
    .run(join(worcaHome(), 'runs', s.id, 'repos', s.key), s.id);
  return s;
}
const configure = (setup) => put(`/api/projects/${key}/actions`, { setup, actions: [RUN] });

before(async () => {
  SRV = join(homeDir, 'srv.mjs');
  await writeFile(SRV, `import http from 'node:http';
http.createServer((q, s) => s.end('ok')).listen(Number(process.env.PORT), '127.0.0.1');
console.log('listening on ' + process.env.PORT);
`);
  RUN = { id: 'run', label: 'Run', kind: 'service', cmd: `${NODE} "${SRV}"`,
    env: [{ name: 'PORT', type: 'port', value: 'auto' }], openUrl: 'http://localhost:{PORT}', ready: { kind: 'port' } };

  const { addProject } = await import('../src/core/projects.mjs');
  repo = await realpath(await freshRepo());
  await addProject({ name: basename(repo), path: repo });
  ({ id, key } = await seed('worca-cc/x'));

  const mod = await import('../ui/server.mjs');
  srv = mod.server;
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const port = srv.address().port;
  base = `http://127.0.0.1:${port}`;
  assert.equal((await configure(`${NODE} -e "console.log('installing')"`)).status, 200);
});

async function stopActionsAndServer() {
  delete process.env.WORCA_AGENT_USER; delete process.env.WORCA_AGENT_HOME;
  if (base) {
    for (const s of await getJson('/api/actions/running').catch(() => [])) {
      await post(`/api/actions/instances/${encodeURIComponent(s.instanceId)}/stop`, {}).catch(() => {});
    }
  }
  if (srv) await new Promise((r) => srv.close(r));
  await Promise.all(created.map((d) => rm(d, { recursive: true, force: true, maxRetries: 3 })));
}

test('raw command bodies are rejected', async () => {
  const r = await post(`/api/runs/${id}/actions/run/start?projectKey=${key}`, { cmd: 'rm -rf /' });
  assert.equal(r.status, 400);
  assert.equal((await r.json()).code, 'RAW_COMMAND');
});

test('agent isolation: a loopback caller cannot start actions or set the actions settings', async () => {
  process.env.WORCA_AGENT_USER = 'worca-agent';
  process.env.WORCA_AGENT_HOME = join(homeDir, 'agent');
  try {
    const r = await post(`/api/runs/${id}/actions/run/start?projectKey=${key}`, {});
    assert.equal(r.status, 403);
    assert.equal((await r.json()).code, 'AGENT_CALLER_BLOCKED');
    const p = await put(`/api/projects/${key}/actions`, { setup: 'true', actions: [] });
    assert.equal(p.status, 403);
    assert.equal((await p.json()).code, 'AGENT_CALLER_BLOCKED');
    const s = await post('/api/settings', { actions: { editor: '/tmp/x.sh' } });
    assert.equal(s.status, 403);
    assert.equal((await s.json()).code, 'AGENT_CALLER_BLOCKED');
    assert.equal((await post('/api/settings', { schedule: {} })).status, 403);
    const t = await post('/api/actions/launchers/try', { kind: 'editor', line: 'true' });
    assert.equal(t.status, 403, 'Try runs a command line: the same guard as saving one');
    assert.equal((await t.json()).code, 'AGENT_CALLER_BLOCKED');
  } finally {
    delete process.env.WORCA_AGENT_USER; delete process.env.WORCA_AGENT_HOME;
  }
  assert.equal((await getJson('/api/settings')).actions.editor, '');
  assert.equal((await getJson(`/api/projects/${key}/actions`)).config.actions[0].id, 'run');
});

