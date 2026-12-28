import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { rm } from 'node:fs/promises';
import { useTempHome } from './helpers/temp-home.mjs';
import { seedPipeline } from './helpers/db-seed.mjs';
import { tmpDir } from './helpers/tmp.mjs';
import { getDb } from '../src/core/db.mjs';
import { main, knownCost } from '../plugins/pr-review/ci/export-cost.mjs';

useTempHome(after, 'pr-review-cost-');
const ROOT = resolve(import.meta.dirname, '..');

const costOf = (out) => JSON.parse(readFileSync(join(out, 'cost.json'), 'utf8'));

test('export-cost: the run\'s recorded cost is written', async () => {
  const proj = tmpDir('worca-cc-cost-');
  const out = tmpDir('worca-cc-cost-out-');
  after(() => Promise.all([rm(proj, { recursive: true, force: true }), rm(out, { recursive: true, force: true })]));
  const { id, dir } = await seedPipeline(proj);
  getDb().prepare("UPDATE pipelines SET total_cost_usd = ?, status = 'done' WHERE id = ?").run(1.25, id);
  const log = join(out, 'run.log');
  writeFileSync(log, `Pipeline directory: ${dir}\n`);
  assert.equal(await main(['--worca-app', ROOT, '--log', log, '--out', out]), 0);
  assert.deepEqual(costOf(out), { version: 1, costUsd: 1.25 });
});

test('export-cost: no log, no directory line, or a directory with no run: costUsd null, and always exit 0', async () => {
  const proj = tmpDir('worca-cc-cost-n-');
  const out = tmpDir('worca-cc-cost-out-n-');
  after(() => Promise.all([rm(proj, { recursive: true, force: true }), rm(out, { recursive: true, force: true })]));
  assert.equal(await main(['--worca-app', ROOT, '--log', join(out, 'missing.log'), '--out', out]), 0);
  assert.deepEqual(costOf(out), { version: 1, costUsd: null });
  const log = join(out, 'run.log');
  writeFileSync(log, 'nothing here\n');
  assert.equal(await main(['--worca-app', ROOT, '--log', log, '--out', out]), 0);
  assert.deepEqual(costOf(out), { version: 1, costUsd: null });
  writeFileSync(log, `Pipeline directory: ${join(proj, 'no-such-run')}\n`);
  assert.equal(await main(['--worca-app', ROOT, '--log', log, '--out', out]), 0);
  assert.deepEqual(costOf(out), { version: 1, costUsd: null });
});

const step = (agent_key, cost_usd, status = 'done') => ({ agent_key, cost_usd, status });
const paused = (reason) => ({ status: 'paused', total_cost_usd: 3, resume_point: JSON.stringify({ pauseReason: reason }) });

test('knownCost: done above 0 is known; done at 0 with no model step is a known 0; done at 0 with a model step is null', () => {
  assert.equal(knownCost({ status: 'done', total_cost_usd: 2.5, resume_point: null }, [step('a', 2.5)]), 2.5);
  assert.equal(knownCost({ status: 'done', total_cost_usd: 0, resume_point: null }, [step(null, 0)]), 0);
  assert.equal(knownCost({ status: 'done', total_cost_usd: 0, resume_point: null }, []), 0);
  assert.equal(knownCost({ status: 'done', total_cost_usd: 0, resume_point: null }, [step('a', 0)]), null);
  assert.equal(knownCost({ status: 'done', total_cost_usd: null, resume_point: null }, []), null);
  assert.equal(knownCost({ status: 'done', total_cost_usd: Number.NaN, resume_point: null }, []), null);
});

test('knownCost: paused at its cost limit with every model step reported is known; one unreported step, another pause reason, running, stopped or error is null', () => {
  assert.equal(knownCost(paused('cost_pipeline'), [step('a', 1), step('b', 2), step(null, 0)]), 3);
  assert.equal(knownCost(paused('cost_pipeline'), [step('a', 1), step('b', 2), step('prReviewChallenge', 0, 'paused')]), 3);
  assert.equal(knownCost(paused('cost_pipeline'), [step('a', 1), step('b', 0)]), null);
  assert.equal(knownCost(paused('cost_pipeline'), [step('a', 1), step('b', 0, 'error')]), null);
  assert.equal(knownCost({ ...paused('cost_pipeline'), total_cost_usd: 0 }, []), null);
  assert.equal(knownCost(paused('cost_total'), [step('a', 3)]), null);
  assert.equal(knownCost({ ...paused('cost_pipeline'), resume_point: 'not json' }, [step('a', 3)]), null);
  assert.equal(knownCost({ ...paused('cost_pipeline'), resume_point: null }, [step('a', 3)]), null);
  for (const status of ['running', 'pausing', 'stopped', 'error', 'created']) assert.equal(knownCost({ status, total_cost_usd: 2, resume_point: null }, [step('a', 2)]), null);
});

async function exportFor(setup) {
  const proj = tmpDir('worca-cc-cost-m-');
  const out = tmpDir('worca-cc-cost-out-m-');
  after(() => Promise.all([rm(proj, { recursive: true, force: true }), rm(out, { recursive: true, force: true })]));
  const { id, dir } = await seedPipeline(proj);
  const db = getDb();
  setup(db, id);
  const log = join(out, 'run.log');
  writeFileSync(log, `Pipeline directory: ${dir}\n`);
  assert.equal(await main(['--worca-app', ROOT, '--log', log, '--out', out]), 0);
  return costOf(out);
}
const addStep = (db, id, key, agentKey, cost) => db.prepare('INSERT INTO pipeline_steps (pipeline_id, key, agent_key, cost_usd) VALUES (?, ?, ?, ?)').run(id, key, agentKey, cost);

test('export-cost: an aborted run writes costUsd null', async () => {
  const c = await exportFor((db, id) => db.prepare("UPDATE pipelines SET status = 'running', total_cost_usd = 2 WHERE id = ?").run(id));
  assert.deepEqual(c, { version: 1, costUsd: null });
});

test('export-cost: a done run the gate skipped writes a known 0', async () => {
  const c = await exportFor((db, id) => db.prepare("UPDATE pipelines SET status = 'done', total_cost_usd = 0 WHERE id = ?").run(id));
  assert.deepEqual(c, { version: 1, costUsd: 0 });
});

test('export-cost: a run paused at its cost limit with every model step reported writes the total', async () => {
  const c = await exportFor((db, id) => {
    db.prepare("UPDATE pipelines SET status = 'paused', total_cost_usd = 3, resume_point = ? WHERE id = ?").run(JSON.stringify({ pauseReason: 'cost_pipeline' }), id);
    addStep(db, id, '0:a', 'agent-a', 1);
    addStep(db, id, '1:b', 'agent-b', 2);
  });
  assert.deepEqual(c, { version: 1, costUsd: 3 });
});

async function seededLog(out, name, cost) {
  const proj = tmpDir('worca-cc-cost-m-');
  after(() => rm(proj, { recursive: true, force: true }));
  const log = join(out, name);
  if (cost === undefined) { writeFileSync(log, 'nothing here\n'); return log; }
  const { id, dir } = await seedPipeline(proj);
  getDb().prepare("UPDATE pipelines SET total_cost_usd = ?, status = 'done' WHERE id = ?").run(cost, id);
  writeFileSync(log, `Pipeline directory: ${dir}\n`);
  return log;
}

test('export-cost: several logs: a missing log counts 0, an unknown run at --cost-limit, also when none is known', async () => {
  const out = tmpDir('worca-cc-cost-multi-');
  after(() => rm(out, { recursive: true, force: true }));
  const a = await seededLog(out, 'a.log', 1.25);
  const b = await seededLog(out, 'b.log', 2.5);
  const none = await seededLog(out, 'none.log');
  assert.equal(await main(['--worca-app', ROOT, '--log', a, '--log', b, '--cost-limit', '5', '--out', out]), 0);
  assert.deepEqual(costOf(out), { version: 1, costUsd: 3.75 });
  assert.equal(await main(['--worca-app', ROOT, '--log', a, '--log', none, '--cost-limit', '5', '--out', out]), 0);
  assert.deepEqual(costOf(out), { version: 1, costUsd: 6.25 });
  assert.equal(await main(['--worca-app', ROOT, '--log', none, '--log', none, '--cost-limit', '5', '--out', out]), 0);
  assert.deepEqual(costOf(out), { version: 1, costUsd: 10 });
  const missing = join(out, 'never-written.log');
  assert.equal(await main(['--worca-app', ROOT, '--log', a, '--log', none, '--log', missing, '--cost-limit', '5', '--out', out]), 0);
  assert.deepEqual(costOf(out), { version: 1, costUsd: 6.25 });
  assert.equal(await main(['--worca-app', ROOT, '--log', missing, '--log', missing, '--log', missing, '--cost-limit', '5', '--out', out]), 0);
  assert.deepEqual(costOf(out), { version: 1, costUsd: 0 });
  assert.equal(await main(['--worca-app', ROOT, '--log', a, '--log', none, '--out', out]), 0);
  assert.deepEqual(costOf(out), { version: 1, costUsd: null });
  assert.equal(await main(['--worca-app', ROOT, '--log', a, '--cost-limit', '5', '--out', out]), 0);
  assert.deepEqual(costOf(out), { version: 1, costUsd: 1.25 });
  assert.equal(await main(['--worca-app', ROOT, '--log', missing, '--cost-limit', '5', '--out', out]), 0);
  assert.deepEqual(costOf(out), { version: 1, costUsd: 0 });
  assert.equal(await main(['--worca-app', ROOT, '--log', none, '--cost-limit', '5', '--out', out]), 0);
  assert.deepEqual(costOf(out), { version: 1, costUsd: 5 });
  assert.equal(await main(['--worca-app', ROOT, '--log', none, '--out', out]), 0);
  assert.deepEqual(costOf(out), { version: 1, costUsd: null });
});
