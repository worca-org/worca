import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { rm } from 'node:fs/promises';
import { useTempHome } from './helpers/temp-home.mjs';
import { seedPipeline } from './helpers/db-seed.mjs';
import { tmpDir } from './helpers/tmp.mjs';
import { main, readChecked } from '../plugins/pr-review/ci/export-verdict.mjs';
import { NOT_FULLY_CHECKED_REASONS } from '../plugins/pr-review/gate/evidence.mjs';

useTempHome(after, 'pr-review-verdict-');
const ROOT = resolve(import.meta.dirname, '..');
const RESULT = { version: 1, notFullyChecked: true, reasons: ['result'] };

const checkedOf = (out) => JSON.parse(readFileSync(join(out, 'checked.json'), 'utf8'));

async function setup(label) {
  const proj = tmpDir(`worca-cc-${label}-`);
  const out = tmpDir(`worca-cc-${label}-out-`);
  after(() => Promise.all([rm(proj, { recursive: true, force: true }), rm(out, { recursive: true, force: true })]));
  const { dir } = await seedPipeline(proj);
  const log = join(out, 'run.log');
  writeFileSync(log, `Pipeline directory: ${dir}\n`);
  return { dir, out, log };
}

const issues = (dir, n, body) => writeFileSync(join(dir, `pr-issues-cycle${n}.json`), typeof body === 'string' ? body : JSON.stringify(body));

test('export-verdict: the highest cycle decides what checked.json says', async () => {
  const { dir, out, log } = await setup('chk-last');
  issues(dir, 1, { notFullyChecked: false, reasons: [] });
  issues(dir, 2, { notFullyChecked: true, reasons: ['diff'] });
  issues(dir, 10, { notFullyChecked: true, reasons: ['evidence', 'diff'] });
  assert.equal(await main(['--worca-app', ROOT, '--log', log, '--exit', '0', '--out', out]), 0);
  assert.deepEqual(checkedOf(out), { version: 1, notFullyChecked: true, reasons: ['evidence', 'diff'] });
});

test('export-verdict: no issues file, or a value that does not validate, gives not fully checked with the reason result', async () => {
  const { dir, out, log } = await setup('chk-bad');
  assert.equal(await main(['--worca-app', ROOT, '--log', log, '--exit', '0', '--out', out]), 0);
  assert.deepEqual(checkedOf(out), RESULT);
  for (const body of [
    { notFullyChecked: 'yes', reasons: [] },
    { notFullyChecked: false, reasons: ['other'] },
    { notFullyChecked: true, reasons: ['diff', 'diff'] },
    { notFullyChecked: true },
    'not json',
    JSON.stringify({ notFullyChecked: false, reasons: [], pad: 'x'.repeat(1024 * 1024) }),
  ]) {
    issues(dir, 1, body);
    assert.deepEqual(readChecked(dir), RESULT, String(body).slice(0, 60));
  }
});

test('export-verdict: no log still writes checked.json and exits 0', async () => {
  const out = tmpDir('worca-cc-chk-nolog-');
  after(() => rm(out, { recursive: true, force: true }));
  assert.equal(await main(['--worca-app', ROOT, '--log', join(out, 'missing.log'), '--exit', '0', '--out', out]), 0);
  assert.deepEqual(checkedOf(out), RESULT);
});

test('export-verdict: result is a known reason', () => {
  assert.ok(NOT_FULLY_CHECKED_REASONS.includes('result'));
});
