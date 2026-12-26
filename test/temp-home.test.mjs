import { describe, test, after } from 'node:test';
import assert from 'node:assert/strict';
import { useTempHome, useTempHomeUntilRunsStop } from './helpers/temp-home.mjs';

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
