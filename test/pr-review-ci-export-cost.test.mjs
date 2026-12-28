import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { rm } from 'node:fs/promises';
import { useTempHome } from './helpers/temp-home.mjs';
import { seedPipeline } from './helpers/db-seed.mjs';
import { tmpDir } from './helpers/tmp.mjs';
import { getDb } from '../src/core/db.mjs';
import { main } from '../plugins/pr-review/ci/export-cost.mjs';

useTempHome(after, 'pr-review-cost-');
const ROOT = resolve(import.meta.dirname, '..');

const costOf = (out) => JSON.parse(readFileSync(join(out, 'cost.json'), 'utf8'));

test('export-cost: the run\'s recorded cost is written', async () => {
  const proj = tmpDir('worca-cc-cost-');
  const out = tmpDir('worca-cc-cost-out-');
  after(() => Promise.all([rm(proj, { recursive: true, force: true }), rm(out, { recursive: true, force: true })]));
  const { id, dir } = await seedPipeline(proj);
  getDb().prepare('UPDATE pipelines SET total_cost_usd = ? WHERE id = ?').run(1.25, id);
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
