// src/core/home.mjs
// Where Worca keeps its data: the .worca-cc folder, and the settings file whose `root` can move it.
//
// The storage modules (db.mjs, store.mjs, migrate-fs-to-db.mjs) ask here for their folder, so this module imports only
// node: modules. An import of projects.mjs or settings.mjs would be a cycle: the project registry needs the database,
// and the database needs this module to find its folder.
//
// Everything is synchronous and read fresh on every call: a saved root applies to new operations without a restart.

import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

/**
 * The real OS home base, honoring HOME/USERPROFILE so tests can sandbox it.
 * This is the DEFAULT Worca CC root when nothing is configured, and the parent
 * of the fixed settings file. (Mirrors normalizeProjectPath's tilde idiom.)
 */
export function defaultRoot() {
  return process.env.HOME || process.env.USERPROFILE || homedir();
}

/** Fixed bootstrap path — ALWAYS under defaultRoot(), never the movable root. */
export function settingsFile() {
  return join(defaultRoot(), '.worca-cc', 'settings.json');
}

/** The configured root base, or '' when unset/blank or the settings file cannot be read. Synchronous, never throws. */
export function getWorcaRoot() {
  try {
    const root = JSON.parse(readFileSync(settingsFile(), 'utf8'))?.root;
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
  if (!(env && env.trim()) && process.env.NODE_TEST_CONTEXT &&
      !process.env.WORCA_TEST_ALLOW_HOME_FALLBACK) {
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
