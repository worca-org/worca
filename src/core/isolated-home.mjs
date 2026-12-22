// src/core/isolated-home.mjs
// One place that points a process's Worca state at a throwaway folder, so a tool, a smoke script or a scratch UI never
// changes the person's own settings file (<HOME>/.worca-cc/settings.json).
//   full (default)   HOME, USERPROFILE, WORCA_HOME and the settings file all move (an inherited WORCA_SETTINGS_FILE outranks HOME) to the folder: mock tools, which need no real engine.
//   keepHome         HOME stays the person's (Claude Code stays signed in; git, ssh and npm keep their config). Only
//                    WORCA_HOME and the settings file move (WORCA_SETTINGS_FILE, read by settings.mjs#settingsFile).
// Imports only node:path and reads no env at module load, so it can be imported before anything else.
import { join, resolve } from 'node:path';

export const SETTINGS_FILE_VAR = 'WORCA_SETTINGS_FILE';

/** The env entries that isolate `home`. @throws {TypeError} when `home` is blank. */
export function isolatedHomeEnv(home, { keepHome = false } = {}) {
  if (typeof home !== 'string' || !home.trim()) throw new TypeError('isolatedHomeEnv: home is required');
  const abs = resolve(home);
  if (keepHome) return { WORCA_HOME: abs, [SETTINGS_FILE_VAR]: join(abs, '.worca-cc', 'settings.json') };
  return { HOME: abs, USERPROFILE: abs, WORCA_HOME: abs, [SETTINGS_FILE_VAR]: join(abs, '.worca-cc', 'settings.json') };
}

/** Assign isolatedHomeEnv(...) into `env`; `restore()` puts every assigned key back (deleting the unset ones). */
export function applyIsolatedHome(home, { keepHome = false, env = process.env } = {}) {
  const set = isolatedHomeEnv(home, { keepHome });
  const earlier = Object.keys(set).map((k) => [k, env[k]]);
  Object.assign(env, set);
  return {
    env: set,
    restore() { for (const [k, v] of earlier) { if (v === undefined) delete env[k]; else env[k] = v; } },
  };
}
