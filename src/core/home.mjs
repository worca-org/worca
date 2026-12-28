import { readFileSync, realpathSync } from 'node:fs';
import { homedir, userInfo } from 'node:os';
import { dirname, join, resolve, sep } from 'node:path';

export function defaultRoot() {
  // Why: On Windows homedir() ignores HOME: whoever sets HOME would get another, empty data folder.
  return process.env.HOME || process.env.USERPROFILE || homedir();
}

export function settingsFile() {
  const override = process.env.WORCA_SETTINGS_FILE;
  if (override && override.trim()) return resolve(override.trim());
  return join(defaultRoot(), '.worca-cc', 'settings.json');
}

export function homeGuarded() {
  return !!process.env.NODE_TEST_CONTEXT && !process.env.WORCA_TEST_ALLOW_HOME_FALLBACK;
}

function realHome() {
  if (process.env.NODE_TEST_CONTEXT && process.env.WORCA_TEST_REAL_HOME) return process.env.WORCA_TEST_REAL_HOME;
  try { return userInfo().homedir || null; } catch { return null; }
}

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

export function getWorcaRoot() {
  try {
    const root = JSON.parse(readFileSync(settingsFile(), 'utf8').replace(/^\uFEFF/, ''))?.root;
    return typeof root === 'string' && root.trim() ? root : '';
  } catch {
    return '';
  }
}

export function worcaHome() {
  const env = process.env.WORCA_HOME;
  if (!(env && env.trim()) && homeGuarded()) {
    throw new Error(
      'worcaHome(): WORCA_HOME is unset under the node:test runner; ' +
      'tests must never touch the real ~/.worca-cc (use test/helpers/temp-home.mjs#useTempHome)'
    );
  }
  const base = env && env.trim() ? env : (getWorcaRoot() || defaultRoot());
  return join(resolve(base), '.worca-cc');
}
