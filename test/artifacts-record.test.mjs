// test/artifacts-record.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { useTempHome } from './helpers/temp-home.mjs';
import { seedPipeline } from './helpers/db-seed.mjs';
import { recordArtifact } from '../src/core/artifacts.mjs';
import { getDb } from '../src/core/db.mjs';

useTempHome(after);

test('recordArtifact stamps attribution on the first insert', async () => {
  const { id } = await seedPipeline(process.cwd(), { title: 'A', status: 'done' });
  recordArtifact(id, 'plan', 'plans/plan.md', { stepKey: 'exec-1', nodeId: 'planner', cycle: 0 });
  const row = getDb().prepare(
    'SELECT step_key, node_id, cycle, created_at FROM artifacts WHERE pipeline_id=? AND kind=? AND rel_path=?',
  ).get(id, 'plan', 'plans/plan.md');
  assert.equal(row.step_key, 'exec-1');
  assert.equal(row.node_id, 'planner');
  assert.equal(row.cycle, 0);
  assert.ok(row.created_at, 'created_at is stamped');
});

// One row per FILE, attributed to whoever LAST wrote it. A fix loop rewrites the
// same paths every cycle — deck-manifest.md, deck/deck.html, and shots/sNN.png,
// which the audit deletes and recreates — so first-write-wins left a three-cycle
// run claiming its rebuilt deliverables came from cycle 1, which for the reshot
// screenshots was not merely stale but false. created_at stays first-seen,
// because listRunArtifacts orders by it.
test('recordArtifact re-attributes a rewritten file to the latest writer', async () => {
  const { id } = await seedPipeline(process.cwd(), { title: 'B', status: 'done' });
  recordArtifact(id, 'plan', 'plans/plan.md', { stepKey: 'exec-1', nodeId: 'planner', cycle: 0 });
  const first = getDb().prepare('SELECT created_at FROM artifacts WHERE pipeline_id=? AND rel_path=?')
    .get(id, 'plans/plan.md').created_at;
  recordArtifact(id, 'plan', 'plans/plan.md', { stepKey: 'exec-2', nodeId: 'refiner', cycle: 1 });

  const rows = getDb().prepare('SELECT step_key, node_id, cycle, created_at FROM artifacts WHERE pipeline_id=? AND kind=? AND rel_path=?')
    .all(id, 'plan', 'plans/plan.md');
  assert.equal(rows.length, 1, 'still one row per file — the path is the identity');
  assert.equal(rows[0].step_key, 'exec-2');
  assert.equal(rows[0].node_id, 'refiner');
  assert.equal(rows[0].cycle, 1);
  assert.equal(rows[0].created_at, first, 'created_at is first-seen and never moves');
});

// Shaper slice 16: the one owner of the audit record's size cap, asked before a writer hands over a record.
test('R-qa-11: metaFits is true for a 4096-character record, false for 4097, and true for no record', async () => {
  const { metaFits } = await import('../src/core/artifacts.mjs');
  assert.equal(typeof metaFits, 'function', 'artifacts.mjs exports metaFits');
  const sized = (n) => ({ facts: 'x'.repeat(n - JSON.stringify({ facts: '' }).length) });
  assert.equal(JSON.stringify(sized(4096)).length, 4096);
  assert.deepEqual([metaFits(sized(4096)), metaFits(sized(4097))], [true, false]);
  // What is stored as NULL has no size to exceed.
  for (const meta of [null, undefined, 'x'.repeat(5000), 7, ['x'.repeat(5000)]]) assert.equal(metaFits(meta), true, typeof meta);
});

test('recordArtifact without attribution never erases the attribution already there', async () => {
  const { id } = await seedPipeline(process.cwd(), { title: 'B2', status: 'done' });
  recordArtifact(id, 'plan', 'plans/plan.md', { stepKey: 'exec-1', nodeId: 'planner', cycle: 0 });
  recordArtifact(id, 'plan', 'plans/plan.md');                       // a 2-arg legacy call
  const row = getDb().prepare('SELECT step_key, node_id, cycle FROM artifacts WHERE pipeline_id=? AND kind=? AND rel_path=?')
    .get(id, 'plan', 'plans/plan.md');
  assert.equal(row.step_key, 'exec-1');
  assert.equal(row.node_id, 'planner');
  assert.equal(row.cycle, 0);
});
