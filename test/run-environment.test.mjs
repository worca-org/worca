import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';

import { DEFAULT_RUN_LIMITS, runLimits, setRunLimits, assertRunLimitsInput } from '../src/core/settings.mjs';
import { tmpDir } from './helpers/tmp.mjs';

const rmOpts = { recursive: true, force: true, maxRetries: 10, retryDelay: 50 };
const tmp = [];
const mk = (p = 'worca-runenv-') => { const d = tmpDir(p); tmp.push(d); return d; };

let home; const prev = {};
before(() => {
  home = mk('worca-runenv-home-');
  for (const k of ['HOME', 'USERPROFILE', 'WORCA_HOME']) { prev[k] = process.env[k]; process.env[k] = home; }
});
after(() => {
  for (const k of Object.keys(prev)) { if (prev[k] === undefined) delete process.env[k]; else process.env[k] = prev[k]; }
  for (const d of tmp) rmSync(d, rmOpts);
});

test('the daily clean-up is off and 3 runs work at once until somebody sets it; a patch stores its keys, null resets, bad input is refused', async () => {
  assert.deepEqual(runLimits(), { maxConcurrentRuns: 3, testWorkers: null, keepRunsDays: null });
  assert.deepEqual(await setRunLimits({ maxConcurrentRuns: 1, testWorkers: 4 }), { maxConcurrentRuns: 1, testWorkers: 4, keepRunsDays: null });
  assert.deepEqual(await setRunLimits({ testWorkers: null, keepRunsDays: 30 }), { maxConcurrentRuns: 1, testWorkers: null, keepRunsDays: 30 });
  assert.deepEqual(await setRunLimits(null), DEFAULT_RUN_LIMITS);
  for (const bad of [{ maxConcurrentRuns: 0 }, { testWorkers: 2.5 }, { keepRunsDays: -1 }, { other: 1 }, []]) assert.throws(() => assertRunLimitsInput(bad), JSON.stringify(bad));
});

