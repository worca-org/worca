import { test, before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { useTempHome } from './helpers/temp-home.mjs';
import { makeOrigin, cloneAs, fakeHarness, useGitSandbox } from './helpers/metrics-git.mjs';
import { addProject } from '../src/core/projects.mjs';
import { enableTeamMetrics, setRecordMyRuns, _testing as syncTesting } from '../src/core/metrics/sync.mjs';
import { _testing as teamGit } from '../src/core/team-branch.mjs';
import { recordRunMetrics, _testing as recordTesting } from '../src/core/metrics/record.mjs';
import { readRunLedger } from '../src/core/metrics/ledger.mjs';
import { getDb } from '../src/core/db.mjs';
import { seedPipelineRow } from './helpers/db-seed.mjs';
import { tmpDir } from './helpers/tmp.mjs';

const skip = process.platform === 'win32';
const root = tmpDir('worca-metrics-rec-');
useGitSandbox(before, after);
useTempHome(after);
after(() => rmSync(root, { recursive: true, force: true }));
afterEach(() => { syncTesting.reset(); teamGit.reset(); recordTesting.reset(); });

let gw;
before(async () => {
  gw = cloneAs(root, 'm', makeOrigin(root, 'gateway'), 'gateway');
  await addProject({ name: 'gateway', path: gw });
  await enableTeamMetrics(gw, { mode: 'here' });
});

test('"Record my runs" off → nothing recorded, ledger says skipped; a workflow test is never recorded', { skip }, async () => {
  seedPipelineRow({ id: 'cafe0002', projectKey: 'gateway-0000aaaa' });
  getDb().prepare("UPDATE pipelines SET is_test = 1 WHERE id = 'cafe0002'").run();
  for (const harness of [fakeHarness({ projectDir: gw, runId: 'cafe0002' }), { ...fakeHarness({ projectDir: gw, runId: 'cafe0003' }), opts: { workflowTest: true } }]) {
    assert.deepEqual(await recordRunMetrics(harness, { status: 'done' }), { recorded: false, reason: 'test' });
  }
  setRecordMyRuns(gw, false);
  const r = await recordRunMetrics(fakeHarness({ projectDir: gw, runId: 'runO0001' }), { status: 'done' });
  assert.deepEqual(r, { recorded: false, reason: 'opted-out' });
  assert.equal(readRunLedger('runO0001').state, 'skipped');
});

