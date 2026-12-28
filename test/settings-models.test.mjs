import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { settingsFile, listGlobalModels } from '../src/core/settings.mjs';
import { EFFORTS } from '../src/core/model-env.mjs';
import { checkRows } from './helpers/rows.mjs';
import { useTempHome } from './helpers/temp-home.mjs';

after(() => { delete process.env.WORCA_TEST_ALLOW_HOME_FALLBACK; });
const home = useTempHome(after, 'worca-cc-models-');
process.env.WORCA_TEST_ALLOW_HOME_FALLBACK = '1';
async function withNoSettingsYet(fn) {
  await rm(settingsFile(), { force: true });
  return fn();
}

test('reader: hand-edited junk is dropped loudly, salvage is per-entry; a non-array models value reads as []', async () => {
  await withNoSettingsYet(async () => {
    await checkRows([
      { name: 'reader: hand-edited junk is dropped loudly, salvage is per-entry', run: async () => {
        await mkdir(join(home, '.worca-cc'), { recursive: true });
        await writeFile(settingsFile(), JSON.stringify({
          models: [
            'not-an-object',
            { label: 'no id' },
            { id: 'ok', efforts: ['high', 'bogus'], env: { PATH: '/evil', GOOD: 'v', BAD: 7, WORCA_MOCK: '1' } },
            { id: 'OK', label: 'dup of ok' },
            { id: 'plain' },
          ],
        }, null, 2));
        assert.deepEqual(listGlobalModels(), [
          { id: 'ok', label: 'ok', efforts: ['high'], env: { GOOD: 'v' } },
          { id: 'plain', label: 'plain', efforts: [...EFFORTS] },
        ]);
      } },
      { name: 'reader: non-array models value -> [] without throwing', run: async () => {
        await mkdir(join(home, '.worca-cc'), { recursive: true });
        await writeFile(settingsFile(), JSON.stringify({ models: 'oops' }));
        assert.deepEqual(listGlobalModels(), []);
      } },
    ]);
  });
});

