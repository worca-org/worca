// test/helpers/temp-home.mjs
// Shared test isolation for the durable store. worcaHome() resolves to
// <WORCA_HOME or os.homedir()>/.worca-cc (src/core/home.mjs), and the
// store key for a temp repo is <basename>-<sha1(path)[:8]> (src/core/store.mjs).
// Tests that run a pipeline therefore write meta/plans/reviews under the REAL
// ~/.worca-cc/store unless WORCA_HOME is overridden — orphaning a dir per run.
//
// useTempHome() points WORCA_HOME at a throwaway dir and registers cleanup on
// the caller's `after` hook, so the store lands in temp and is reaped with the
// rest of the test's scratch. Synchronous (mkdtempSync) so the env var is set
// at module-eval time, before any test body runs.

import { rmSync } from 'node:fs';
import { _resetForTests } from '../../src/core/db.mjs';
import { tmpDir } from './tmp.mjs';

let quarantine = null;
/** Where late writes land once a file's home is gone: one folder per test process, removed when the process exits,
 *  so it never grows across runs. */
function quarantineHome() {
  if (!quarantine) {
    quarantine = tmpDir('worca-cc-test-quarantine-');
    const dir = quarantine;
    process.once('exit', () => { try { rmSync(dir, { recursive: true, force: true }); } catch { /* best effort */ } });
  }
  return quarantine;
}

/**
 * Isolate WORCA_HOME for the current test file.
 *
 * The db.mjs singleton opened against an earlier home stays cached when this
 * file flips WORCA_HOME (multiple suites can share one process, e.g. plain
 * `node file.mjs` or --test with isolation disabled). So we reset the
 * singleton on both edges: after setting the env var (so the next getDb()
 * reopens against THIS home, before the first service call) and again in
 * teardown (so whatever runs next starts clean). This folds the
 * Phase-6 §0 "DB-touching test must reset the singleton" rule into the helper,
 * giving every useTempHome() caller DB isolation for free.
 *
 * Importing db.mjs here is safe: it is synchronous, Node-builtin-only, and does
 * NOT open the DB on import (only on first getDb()).
 *
 * @param {(fn: () => void) => void} after  the node:test `after` hook
 * @param {string} [prefix]                 mkdtemp prefix (for debuggability)
 * @returns {string} the isolated home dir
 */
export function useTempHome(after, prefix = 'worca-cc-home-') {
  const home = tmpDir(prefix);
  // HOME and USERPROFILE move too: the settings file is <HOME>/.worca-cc/settings.json, and a setter must never reach
  // the real one. They are restored (unlike WORCA_HOME, see below).
  const prevHome = process.env.HOME;
  const prevProfile = process.env.USERPROFILE;
  const prevSettingsFile = process.env.WORCA_SETTINGS_FILE;
  delete process.env.WORCA_SETTINGS_FILE; // an inherited override outranks HOME: the file is the temp home's own
  process.env.HOME = home;
  process.env.USERPROFILE = home;
  process.env.WORCA_HOME = home;
  // Why: An open database keeps its old home: without this reset the tests would write into that store.
  // Why: Without this reset a database opened earlier stays on its old home, which may be a live store.
  _resetForTests(); // db reopens at this home on the next getDb()
  after(() => {
    // Why: node:test runs after hooks in the order they were added, so a run may still write
    // here: never put back the old WORCA_HOME, it can be a live store.
    process.env.WORCA_HOME = quarantineHome();
    if (prevHome === undefined) delete process.env.HOME; else process.env.HOME = prevHome;
    if (prevProfile === undefined) delete process.env.USERPROFILE; else process.env.USERPROFILE = prevProfile;
    if (prevSettingsFile === undefined) delete process.env.WORCA_SETTINGS_FILE; else process.env.WORCA_SETTINGS_FILE = prevSettingsFile;
    _resetForTests(); // next getDb() reopens against the restored home
    // Why: On Windows a just-closed handle can still block the delete: that must not fail the file.
    try { rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); } catch { /* best effort */ }
  });
  return home;
}
