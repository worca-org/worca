import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { appServer } from './helpers/app-server.mjs';
import { spawnSync } from 'node:child_process';
import { rm } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { useTempHome } from './helpers/temp-home.mjs';
import { getDb, prepare } from '../src/core/db.mjs';
import { writeGraphWorkflow } from '../src/core/workflows.mjs';
import { checkRows } from './helpers/rows.mjs';
import { tmpDir } from './helpers/tmp.mjs';

useTempHome(after);

let homeDir, srv, base, prevHome;
const CLI = resolve(fileURLToPath(import.meta.url), '..', '..', 'src', 'cli', 'worca-cc.mjs');

before(async () => {
  homeDir = tmpDir('worca-cc-rungate-');
  prevHome = process.env.WORCA_HOME;
  process.env.WORCA_HOME = homeDir;
  process.env.WORCA_MOCK = '1';
  const { app } = await import('../ui/server.mjs');
  srv = appServer(app);
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${srv.address().port}`;
});

after(async () => {
  if (srv) await new Promise((r) => srv.close(r));
  if (prevHome === undefined) delete process.env.WORCA_HOME; else process.env.WORCA_HOME = prevHome;
  delete process.env.WORCA_MOCK;
  // Why: Without retries this rm can fail (ENOTEMPTY) under load: sqlite or git may still write in there.
  await rm(homeDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
});

const MINIMAL = {
  nodes: [{ id: 'n_task', kind: 'task', x: 0, y: 0, config: {} },
    { id: 'n_end', kind: 'end', x: 300, y: 0, config: {} }],
  wires: [{ id: 'w1', from: { node: 'n_task', port: 'task' }, to: { node: 'n_end', port: 'result' } }],
};

const api = async (method, path, body) => {
  const res = await fetch(`${base}${path}`, {
    method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, body: await res.json().catch(() => null) };
};

const projects = [];
const runDir = async () => {
  const d = tmpDir('worca-cc-run-');
  projects.push(d);
  return d;
};
after(() => Promise.all(projects.map((d) => rm(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }))));

test('POST /api/run workflow gate: a graph row dispatches (200); unknown id 400, archived id 400 with the archive message', async () => {
  await checkRows([
    { name: 'POST /api/run accepts a graph row: it dispatches to the graph engine', run: async () => {
      await writeGraphWorkflow({ id: 'wf_graph', name: 'G', ...MINIMAL });
      const r = await api('POST', '/api/run',
        { projectDir: await runDir(), prompt: 'hi', workflowId: 'wf_graph', mock: true });
      assert.equal(r.status, 200);
      assert.equal(typeof r.body.runId, 'string');
    } },
    { name: 'POST /api/run: unknown id 400, archived id 400 with the archive message', run: async () => {
      const unknown = await api('POST', '/api/run',
        { projectDir: await runDir(), prompt: 'hi', workflowId: 'wf_nope', mock: true });
      assert.equal(unknown.status, 400);
      assert.equal(unknown.body.error, 'The workflow "wf_nope" no longer exists. Pick another one.');
      await writeGraphWorkflow({ id: 'wf_arch2', name: 'A', ...MINIMAL });
      getDb();
      prepare('UPDATE workflows SET archived_at = ? WHERE id = ?').run('2026-08-27T00:00:00Z', 'wf_arch2');
      const arch = await api('POST', '/api/run',
        { projectDir: await runDir(), prompt: 'hi', workflowId: 'wf_arch2', mock: true });
      assert.equal(arch.status, 400);
      assert.match(arch.body.error, /was archived by the v2 upgrade/);
    } },
  ]);
});

test('the CLI --workflow gate: an archived row exits 2, a graph row RUNS', async () => {
  await writeGraphWorkflow({ id: 'wf_cligraph', name: 'CG', ...MINIMAL });
  await writeGraphWorkflow({ id: 'wf_cliarch', name: 'CA', ...MINIMAL });
  getDb();
  prepare('UPDATE workflows SET archived_at = ? WHERE id = ?').run('2026-08-27T00:00:00Z', 'wf_cliarch');
  const project = await runDir();
  const run = (id) => spawnSync(process.execPath,
    [CLI, '--project', project, '--prompt', 'x', '--mock', '--yes', '--workflow', id],
    { env: { ...process.env, WORCA_HOME: homeDir, WORCA_MOCK: '1' }, encoding: 'utf8' });
  const graph = run('wf_cligraph');
  assert.equal(graph.status, 0, `expected exit 0, got ${graph.status}: ${graph.stderr}`);
  assert.doesNotMatch(graph.stderr, /not available yet/);
  const archived = run('wf_cliarch');
  assert.equal(archived.status, 2);
  assert.match(archived.stderr, /worca: workflow "wf_cliarch" was archived by the v2 upgrade/);
});
