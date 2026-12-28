import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { useTempHome } from './helpers/temp-home.mjs';
import { prepare } from '../src/core/db.mjs';
import { recordDesignCostDelta } from '../src/core/cost-budget.mjs';
import { designRoot, designDir } from '../src/core/design/paths.mjs';
import { createBuild, createDesign, getDesign, deleteDesign, updateBuild, updateDesign, OPEN_BUILD_STATUSES } from '../src/core/design/store.mjs';

useTempHome(after);

test('a design keeps the model and effort picked for each agent; while a build is open it is not deleted; deleteDesign: folder and rows go; the ledger stays, so a delete never lowers spend', () => {
  const models = { lead: { model: 'claude-opus-5-5', effort: 'high' }, builder: { model: 'claude-sonnet-5-5', effort: 'low' } };
  const d = createDesign({ kind: 'web', models });
  assert.deepEqual(getDesign(d.id).models, models);
  assert.deepEqual(updateDesign(d.id, { title: 'Shop' }).models, models);
  const build = createBuild({ designId: d.id, kind: 'first', brief: 'A shop' });
  for (const status of OPEN_BUILD_STATUSES) {
    updateBuild(build.id, { status });
    assert.throws(() => deleteDesign(d.id), { code: 'CONFLICT' }, status);
    assert.ok(getDesign(d.id) && existsSync(designDir(d.id)), status);
  }
  updateBuild(build.id, { status: 'done' });
  recordDesignCostDelta({ designId: d.id, amountUsd: 1, tsMs: 5 });
  assert.equal(deleteDesign(d.id), true);
  assert.equal(existsSync(designDir(d.id)), false);
  assert.equal(getDesign(d.id), null);
  assert.equal(prepare('SELECT COUNT(*) AS n FROM design_cost_ledger WHERE design_id = ?').get(d.id).n, 1);
  assert.equal(deleteDesign(d.id), false);
  assert.equal(deleteDesign('../d_000000000000'), false, 'a malformed id never reaches the disk');
  const canaries = [['../d_0123456789ab', join(designRoot(), '..', 'd_0123456789ab')], ['d_0123456789ab/../../x', join(designRoot(), '..', 'x')],
    ['d_0123456789abc', join(designRoot(), 'd_0123456789abc')]];
  for (const [id, canary] of canaries) {
    mkdirSync(canary, { recursive: true }); writeFileSync(join(canary, 'keep'), 'k');
    assert.equal(deleteDesign(id), false, id);
    assert.ok(existsSync(join(canary, 'keep')), `${id}: nothing outside its own folder is removed`);
    rmSync(canary, { recursive: true, force: true });
  }
});

