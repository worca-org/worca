import { join, resolve } from 'node:path';

export const SETTINGS_FILE_VAR = 'WORCA_SETTINGS_FILE';

export function isolatedHomeEnv(home, { keepHome = false } = {}) {
  if (typeof home !== 'string' || !home.trim()) throw new TypeError('isolatedHomeEnv: home is required');
  const abs = resolve(home);
  if (keepHome) return { WORCA_HOME: abs, [SETTINGS_FILE_VAR]: join(abs, '.worca-cc', 'settings.json') };
  return { HOME: abs, USERPROFILE: abs, WORCA_HOME: abs, [SETTINGS_FILE_VAR]: join(abs, '.worca-cc', 'settings.json') };
}

export function applyIsolatedHome(home, { keepHome = false, env = process.env } = {}) {
  const set = isolatedHomeEnv(home, { keepHome });
  const earlier = Object.keys(set).map((k) => [k, env[k]]);
  Object.assign(env, set);
  return {
    env: set,
    restore() { for (const [k, v] of earlier) { if (v === undefined) delete env[k]; else env[k] = v; } },
  };
}
