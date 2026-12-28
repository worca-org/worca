import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { worcaHome } from '../src/core/projects.mjs';
import { getWorcaRoot, setWorcaRoot, defaultRoot } from '../src/core/settings.mjs';
import { _resetForTests } from '../src/core/db.mjs';
import { checkRows } from './helpers/rows.mjs';
import { tmpDir } from './helpers/tmp.mjs';

async function withSandbox(fn) {
  const home = tmpDir('worca-cc-set-');
  const prev = {
    HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE, WORCA_HOME: process.env.WORCA_HOME,
    WORCA_TEST_ALLOW_HOME_FALLBACK: process.env.WORCA_TEST_ALLOW_HOME_FALLBACK,
  };
  process.env.HOME = home; process.env.USERPROFILE = home; delete process.env.WORCA_HOME;
  process.env.WORCA_TEST_ALLOW_HOME_FALLBACK = '1';
  try { return await fn(home); }
  finally {
    _resetForTests();
    for (const k of ['HOME', 'USERPROFILE', 'WORCA_HOME', 'WORCA_TEST_ALLOW_HOME_FALLBACK']) {
      if (prev[k] === undefined) delete process.env[k]; else process.env[k] = prev[k];
    }
    await rm(home, { recursive: true, force: true });
  }
}

test('worcaHome precedence: WORCA_HOME env → settings.json root → home default; an empty root resets', async () => {
  await withSandbox(async (home) => {
    await checkRows([
      { name: 'default: no settings, no env -> homedir base', run: () => {
        assert.equal(getWorcaRoot(), '');
        assert.equal(defaultRoot(), home);
        assert.equal(worcaHome(), join(home, '.worca-cc'));
      } },
      { name: 'settings.json root wins over the home default', run: async () => {
        const target = tmpDir('worca-cc-target-');
        await setWorcaRoot(target);
        assert.equal(getWorcaRoot(), target);
        assert.equal(worcaHome(), join(target, '.worca-cc'));
        await rm(target, { recursive: true, force: true });
      } },
      { name: 'WORCA_HOME env wins over settings.json', run: async () => {
        const target = tmpDir('worca-cc-target2-');
        await setWorcaRoot(target);
        const envBase = tmpDir('worca-cc-env-');
        process.env.WORCA_HOME = envBase;
        try {
          assert.equal(worcaHome(), join(envBase, '.worca-cc'), 'env beats settings');
        } finally {
          delete process.env.WORCA_HOME;
          await rm(target, { recursive: true, force: true });
          await rm(envBase, { recursive: true, force: true });
        }
      } },
      { name: 'reset (empty root) falls back to the home default', run: async () => {
        const target = tmpDir('worca-cc-target3-');
        await setWorcaRoot(target);
        await setWorcaRoot('');
        assert.equal(getWorcaRoot(), '');
        assert.equal(worcaHome(), join(home, '.worca-cc'));
        await rm(target, { recursive: true, force: true });
      } },
    ]);
  });
});

