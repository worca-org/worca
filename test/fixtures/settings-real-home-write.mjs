// Run by test/settings-real-home-guard.test.mjs as a plain `node --test` child: it writes one setting and
// reports nothing else. FIXTURE_MODE=temp-home calls useTempHome() first, like most test files do.
import { test, after } from 'node:test';
import { setAskMaxTurns } from '../../src/core/settings.mjs';
import { useTempHome } from '../helpers/temp-home.mjs';

if (process.env.FIXTURE_MODE === 'temp-home') useTempHome(after);

test('writes a setting', async () => {
  await setAskMaxTurns(5);
});
