import { rmSync } from 'node:fs';
import { _resetForTests } from '../../src/core/db.mjs';
import { stopAndSettle } from './stop-and-settle.mjs';
import { tmpDir } from './tmp.mjs';

let quarantine = null;
function quarantineHome() {
  if (!quarantine) {
    quarantine = tmpDir('worca-cc-test-quarantine-');
    const dir = quarantine;
    process.once('exit', () => { try { rmSync(dir, { recursive: true, force: true }); } catch {} });
  }
  return quarantine;
}

export const envWithNoRealHome = (dir) => ({ WORCA_HOME: dir, HOME: dir, USERPROFILE: dir });

export function useTempHome(after, prefix = 'worca-cc-home-') {
  const home = tmpDir(prefix);
  const prevHome = process.env.HOME;
  const prevProfile = process.env.USERPROFILE;
  const prevSettingsFile = process.env.WORCA_SETTINGS_FILE;
  delete process.env.WORCA_SETTINGS_FILE;
  Object.assign(process.env, envWithNoRealHome(home));
  _resetForTests();
  after(() => {
    process.env.WORCA_HOME = quarantineHome();
    if (prevHome === undefined) delete process.env.HOME; else process.env.HOME = prevHome;
    if (prevProfile === undefined) delete process.env.USERPROFILE; else process.env.USERPROFILE = prevProfile;
    if (prevSettingsFile === undefined) delete process.env.WORCA_SETTINGS_FILE; else process.env.WORCA_SETTINGS_FILE = prevSettingsFile;
    _resetForTests();
    // Why: On Windows a just-closed handle can still block the delete: that must not fail the file.
    try { rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); } catch {}
  });
  return home;
}

export function useTempHomeUntilRunsStop(after, runs, prefix) {
  after(() => runs() && stopAndSettle(runs()));
  return useTempHome(after, prefix);
}
