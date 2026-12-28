import { describe, test, after } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { getDb } from '../src/core/db.mjs';
import { settingsFile } from '../src/core/home.mjs';
import { useSandboxHome } from './helpers/source-branch-current.mjs';
import { useTempHome, useTempHomeUntilRunsStop } from './helpers/temp-home.mjs';
import { tmpDir } from './helpers/tmp.mjs';
import { withEnv } from './helpers/with-env.mjs';

const before = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE, WORCA_HOME: process.env.WORCA_HOME };
let home;
let inner;

describe('useTempHome', () => {
  describe('a nested file-like scope', () => {
    inner = useTempHome(after);
    after(() => {
      assert.equal(process.env.HOME, before.HOME);
      assert.equal(process.env.USERPROFILE, before.USERPROFILE);
      assert.notEqual(process.env.WORCA_HOME, inner);
    });
    test('useTempHome sets HOME, USERPROFILE and WORCA_HOME to one temp folder', () => {
      assert.equal(process.env.HOME, inner);
      assert.equal(process.env.USERPROFILE, inner);
      assert.equal(process.env.WORCA_HOME, inner);
      home = inner;
    });
  });
});

test('after the scope, HOME and USERPROFILE are restored and WORCA_HOME is parked', () => {
  assert.ok(home);
  assert.equal(process.env.HOME, before.HOME);
  assert.equal(process.env.USERPROFILE, before.USERPROFILE);
  assert.notEqual(process.env.WORCA_HOME, home);
});

test('a run that is stopped at the end of a file still finds the temp home, and only then the old home is back', async () => {
  const oldHome = process.env.HOME;
  const hooks = [];
  const runs = new Map();
  const temp = useTempHomeUntilRunsStop((hook) => hooks.push(hook), () => runs);
  let stop;
  const homeAtItsEnd = new Promise((resolve) => { stop = resolve; }).then(() => process.env.HOME);
  runs.set('r1', { orch: { stop }, launch: homeAtItsEnd });
  for (const hook of hooks) await hook();
  assert.equal(await homeAtItsEnd, temp);
  assert.equal(process.env.HOME, oldHome);
});

test('at the end WORCA_HOME is neither the store it was before nor the temp home, so that a late write reaches no store that counts', async () => {
  const live = tmpDir('worca-cc-live-store-');
  await withEnv({ WORCA_HOME: live }, () => {
    let undo;
    const temp = useTempHome((fn) => { undo = fn; });
    undo();
    assert.ok(process.env.WORCA_HOME);
    assert.ok(![live, temp].includes(process.env.WORCA_HOME), process.env.WORCA_HOME);
  });
});

test('useTempHome closes a database that is open, so that no test goes on writing into the store it came from', () => {
  const undo = [];
  useTempHome((fn) => undo.unshift(fn));
  try {
    const old = getDb();
    useTempHome((fn) => undo.unshift(fn));
    assert.equal(old.isOpen, false);
  } finally { for (const fn of undo) fn(); }
});

test('useSandboxHome moves settings.json, which is under HOME and not under WORCA_HOME, until the file ends', () => {
  let undo;
  const usual = settingsFile();
  const sandbox = useSandboxHome((fn) => { undo = fn; });
  try { assert.equal(settingsFile(), join(sandbox, '.worca-cc', 'settings.json')); } finally { undo(); }
  assert.equal(settingsFile(), usual);
});
