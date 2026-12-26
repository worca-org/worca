// src/core/home.mjs
// Where Worca keeps its data: the .worca-cc folder, and the settings file whose `root` can move it.
//
// The storage modules (db.mjs, store.mjs, migrate-fs-to-db.mjs) ask here for their folder, so this module imports only
// node: modules. An import of projects.mjs or settings.mjs would be a cycle: the project registry needs the database,
// and the database needs this module to find its folder.
//
// Everything is synchronous and read fresh on every call: a saved root applies to new operations without a restart.

import { readFileSync, realpathSync } from 'node:fs';
import { homedir, userInfo } from 'node:os';
import { dirname, join, resolve, sep } from 'node:path';

/**
 * The real OS home base, honoring HOME/USERPROFILE so tests can sandbox it.
 * This is the DEFAULT Worca CC root when nothing is configured, and the parent
 * of the fixed settings file. (Mirrors normalizeProjectPath's tilde idiom.)
 */
export function defaultRoot() {
  // Why: On Windows homedir() ignores HOME: whoever sets HOME would get another, empty data folder.
  return process.env.HOME || process.env.USERPROFILE || homedir();
}

/** Fixed bootstrap path — ALWAYS under defaultRoot(), never the movable root, unless WORCA_SETTINGS_FILE names the
 *  file (isolated-home.mjs: a scratch UI keeps the real HOME but its own settings). */
export function settingsFile() {
  const override = process.env.WORCA_SETTINGS_FILE;
  if (override && override.trim()) return resolve(override.trim());
  return join(defaultRoot(), '.worca-cc', 'settings.json');
}

/**
 * The one rule of the node:test runner: true under it unless the test sandboxes HOME/USERPROFILE and says so with
 * WORCA_TEST_ALLOW_HOME_FALLBACK. settings.json lives under HOME, not WORCA_HOME, so without the sandbox the file is the
 * developer's own. While it holds, a guarded settings reader answers "unset" (their picks and keys never leak into a
 * test), a guarded writer refuses, no write reaches the real home (refuseRealHomeWrite), and worcaHome() never falls
 * back to it.
 */
export function homeGuarded() {
  return !!process.env.NODE_TEST_CONTEXT && !process.env.WORCA_TEST_ALLOW_HOME_FALLBACK;
}

/** The OS account's home, which does not follow HOME. null when the OS has none. */
function realHome() {
  if (process.env.NODE_TEST_CONTEXT && process.env.WORCA_TEST_REAL_HOME) return process.env.WORCA_TEST_REAL_HOME;
  try { return userInfo().homedir || null; } catch { return null; }
}

/** realpath of the deepest existing parent, plus the rest; lower-cased on Windows. */
function canonicalPath(p) {
  let head = resolve(p);
  const rest = [];
  for (;;) {
    try { head = realpathSync.native(head); break; } catch {
      const up = dirname(head);
      if (up === head) break;
      rest.unshift(head.slice(up.length).replace(/^[\\/]+/, ''));
      head = up;
    }
  }
  const full = join(head, ...rest);
  return process.platform === 'win32' ? full.toLowerCase() : full;
}

/** While homeGuarded(), a write into the real home's .worca-cc is refused, whatever HOME or a symlink says. Throws
 *  before anything is read or written. */
export function refuseRealHomeWrite(file) {
  if (!homeGuarded()) return;
  const home = realHome();
  if (!home) return;
  const dir = canonicalPath(join(home, '.worca-cc'));
  const target = canonicalPath(file);
  if (target !== dir && !target.startsWith(dir + sep)) return;
  const err = new Error(`settings write refused under the node:test runner: ${file} is in the real home; call useTempHome(after) from test/helpers/temp-home.mjs (or point HOME at a temp folder)`);
  err.code = 'SETTINGS_REAL_HOME';
  throw err;
}

/** The configured root base, or '' when unset/blank or the settings file cannot be read. Synchronous, never throws. */
export function getWorcaRoot() {
  try {
    // A byte-order mark in front is skipped, as every other reader of the file does (json-file.mjs, not imported: above).
    const root = JSON.parse(readFileSync(settingsFile(), 'utf8').replace(/^\uFEFF/, ''))?.root;
    return typeof root === 'string' && root.trim() ? root : '';
  } catch {
    return '';
  }
}

/**
 * Absolute path to the .worca-cc data directory. Base resolution precedence:
 *   1. WORCA_HOME env (non-empty)  — tests/smoke isolation + CLI override
 *   2. persisted Settings root        — the user-chosen "Worca CC root folder"
 *   3. defaultRoot()                  — the OS home
 * Read fresh every call, so a saved root applies to new operations w/o restart.
 */
export function worcaHome() {
  const env = process.env.WORCA_HOME;
  if (!(env && env.trim()) && homeGuarded()) {
    // Under the node:test runner the real ~/.worca-cc must be unreachable: a test
    // (or a fire-and-forget write outliving its teardown) that resolves the home
    // with no WORCA_HOME set would silently pollute the user's real store.
    // WORCA_TEST_ALLOW_HOME_FALLBACK opts out for tests that exercise the
    // settings/home fallback tiers and sandbox HOME/USERPROFILE themselves.
    throw new Error(
      'worcaHome(): WORCA_HOME is unset under the node:test runner; ' +
      'tests must never touch the real ~/.worca-cc (use test/helpers/temp-home.mjs#useTempHome)'
    );
  }
  const base = env && env.trim() ? env : (getWorcaRoot() || defaultRoot());
  return join(resolve(base), '.worca-cc');
}
