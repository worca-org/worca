import { rmSync } from 'node:fs';
import { tmpDir } from './tmp.mjs';

export async function setCurrentSourceBranch(...projectDirs) {
  const { writeProjectSettings } = await import('../../src/core/settings-cascade.mjs');
  for (const projectDir of projectDirs) writeProjectSettings({ projectDir }, { 'chat.sourceBranch': 'current' });
}

// Why: settings.json lives under HOME, not WORCA_HOME: without this a test can write the developer's own.
export function useSandboxHome(after) {
  const prev = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE };
  const home = tmpDir('worca-cc-srcbranch-current-');
  process.env.HOME = home; process.env.USERPROFILE = home;
  after(() => {
    for (const [k, v] of Object.entries(prev)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  });
  return home;
}
