import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { buildRunRecord, RECORD_FIELDS } from '../src/core/metrics/record.mjs';
import { NOW, projectDone } from './fixtures/team-metrics/snapshots.mjs';
import { useTempHome } from './helpers/temp-home.mjs';
import { checkRows } from './helpers/rows.mjs';

useTempHome(after);

test('RunRecord.human: hours + byPhase as the trailing key; absent when nothing earned; after policy when both', async () => {
  await checkRows([
    { name: 'hours and byPhase from the steps; key order = RECORD_FIELDS + human', run: () => {
      const steps = projectDone.steps.map((s, i) => ({ ...s, humanHours: [null, 2.25, 43.05, 11.5, 3.2, 3.9, null][i] }));
      const rec = buildRunRecord({ ...projectDone, steps, humanHours: 56.8 }, { now: new Date(NOW) });
      assert.deepEqual(Object.keys(rec), [...RECORD_FIELDS, 'human']);
      assert.equal(rec.human.hours, 56.8);
      assert.deepEqual(rec.human.byPhase, { plan: 2.25, implement: 46.25, review: 15.4 });
    } },
    { name: 'absent when the run earned nothing', run: () => {
      const rec = buildRunRecord({ ...projectDone, humanHours: 0 }, { now: new Date(NOW) });
      assert.equal('human' in rec, false);
      assert.deepEqual(Object.keys(rec), RECORD_FIELDS);
    } },
    { name: 'human follows policy when both are present', run: () => {
      const rec = buildRunRecord({ ...projectDone, humanHours: 1.5, policy: { home: 'acme/policy', sha: 'abcdef1', overrides: [], exceeded: [], deviations: [], unattended: false, reason: null } }, { now: new Date(NOW) });
      assert.deepEqual(Object.keys(rec).slice(-2), ['policy', 'human']);
    } },
  ]);
});
