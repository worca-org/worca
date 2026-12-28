import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { appServer } from './helpers/app-server.mjs';

import { seedPipeline } from './helpers/db-seed.mjs';
import { graphResumePoint } from './helpers/graph-templates.mjs';
import { gitDir } from './helpers/git-dir.mjs';
import { stopAndSettle } from './helpers/stop-and-settle.mjs';
import { useTempHomeUntilRunsStop } from './helpers/temp-home.mjs';
import { tmpDir } from './helpers/tmp.mjs';

let srv, dir, mod, getDb, runs;
useTempHomeUntilRunsStop(after, () => runs);
const prev = {};
const ENV_KEYS = ['WORCA_MOCK', 'WORCA_NETWORK_WAIT', 'WORCA_NETWORK_WAIT_MAX_MS'];

before(async () => {
  for (const k of ENV_KEYS) prev[k] = process.env[k];
  process.env.WORCA_MOCK = '1';
  process.env.WORCA_NETWORK_WAIT = '1';
  delete process.env.WORCA_NETWORK_WAIT_MAX_MS;
  mod = await import('../ui/server.mjs');
  ({ _testing: { ctx: { runs } } } = mod);
  ({ getDb } = await import('../src/core/db.mjs'));
  const { addProject } = await import('../src/core/projects.mjs');
  srv = appServer(mod.app);
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  dir = gitDir('net-watch');
  await addProject({ name: 'net-watch', path: dir });
});

after(async () => {
  await new Promise((r) => srv.close(r));
  for (const k of ENV_KEYS) { if (prev[k] === undefined) delete process.env[k]; else process.env[k] = prev[k]; }
});

const since = () => new Date(Date.now() - 10 * 60_000).toISOString();
const net = (over = {}) => ({ since: since(), origin: 'https://api.anthropic.com', reachable: false, waiting: false, ...over });

async function seedRun(over = {}, status = 'paused') {
  const wt = tmpDir('net-watch-wt-');
  const branch = { source: 'main', feature: 'feat/x', worktreeDir: wt, reusedExisting: false };
  const { id } = await seedPipeline(dir, { title: 'Net feat', status, branch, resumePoint: graphResumePoint({ pipelineDir: dir, ...over }) });
  return id;
}
const retire = (id) => getDb().prepare("UPDATE pipelines SET status = 'stopped' WHERE id = ?").run(id);

test('the watcher resumes only network pauses parked while unreachable, inside the window, no try of a workflow and no archived run, and keeps --yes', async () => {
  const ids = {
    netAuto: await seedRun({ pauseReason: 'recoverable', pauseClass: 'network', network: net(), runAuto: true }),
    netReach: await seedRun({ pauseReason: 'recoverable', pauseClass: 'network', network: net({ reachable: true }) }),
    auth: await seedRun({ pauseReason: 'recoverable', pauseClass: 'auth', network: net() }),
    cost: await seedRun({ pauseReason: 'cost_pipeline', network: net() }),
    usage: await seedRun({ pauseReason: 'usage_limit', network: net() }),
    manual: await seedRun({ pauseReason: null, network: net() }),
    old: await seedRun({ pauseReason: 'recoverable', pauseClass: 'network', network: net({ since: new Date(Date.now() - 5 * 3_600_000).toISOString() }) }),
    legacy: await seedRun({ pauseReason: 'recoverable', pauseDetail: 'network: ECONNRESET' }),
    tryOut: await seedRun({ pauseReason: 'recoverable', pauseClass: 'network', network: net(), runAuto: true }),
    archived: await seedRun({ pauseReason: 'recoverable', pauseClass: 'network', network: net(), runAuto: true }),
  };
  getDb().prepare('UPDATE pipelines SET is_test = 1 WHERE id = ?').run(ids.tryOut);
  getDb().prepare('UPDATE pipelines SET archived_at = ? WHERE id = ?').run(since(), ids.archived);
  const probes = [];
  mod._testing.setNetworkProbe(async (o) => { probes.push(o); return true; });
  const resumed = await mod._testing.networkWatchTick();
  assert.deepEqual(resumed, [ids.netAuto]);
  assert.deepEqual(probes, ['https://api.anthropic.com'], 'one probe for the one origin');
  const entry = [...runs.values()].find((e) => e.pipelineId === ids.netAuto);
  assert.ok(entry, 'a live entry drives the pipeline again');
  assert.equal(entry.orch.auto, true, 'the --yes mode survived the resume');
  assert.equal(entry.lastAction.by, 'worca (network watch)');
  for (const k of ['netReach', 'auth', 'cost', 'usage', 'manual', 'old', 'legacy', 'tryOut', 'archived']) {
    assert.equal(getDb().prepare('SELECT status FROM pipelines WHERE id = ?').get(ids[k]).status, 'paused', k);
    retire(ids[k]);
  }
  await stopAndSettle(runs, (e) => e === entry);
});

