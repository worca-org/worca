// test/helpers/tmp.mjs
// A temp folder that is removed when the test process exits. `npm test` already gives the whole suite its own
// TMPDIR and removes it at the end (tools/test.mjs suiteTmp); this covers a file run on its own with `node --test`,
// where macOS would otherwise keep every folder in $TMPDIR for days. Use it where a test or fixture makes a folder
// and nothing else owns its cleanup. A file that fails keeps its folders, named on stderr, for a look at what the
// test left.

import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const made = new Set();
let hooked = false;

/** mkdtempSync(join(tmpdir(), prefix)), removed with everything in it when the process exits cleanly. */
export function tmpDir(prefix) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  made.add(dir);
  if (!hooked) {
    hooked = true;
    process.once('exit', (code) => {
      if (code) { console.error(`tmpDir: kept for the failed run: ${[...made].join(' ')}`); return; }
      // Why: A process still writing there fails the delete, and a throw in an exit hook fails the whole file.
      for (const d of made) try { rmSync(d, { recursive: true, force: true }); } catch { /* best effort */ }
    });
  }
  return dir;
}

/** A new temp folder with a capital and an accent in its name: `disk`, its real path as it stands on the disk, and `typed`,
 *  the other ways to type that path that open the same folder here, [{ how, path }]. Empty where letter case and accents
 *  count (Linux): a test that only loops over it takes RESPELLED as its options. */
export function respelledTmpDir(prefix) {
  const disk = join(realpathSync.native(tmpDir(prefix)), 'Worca Cafe\u0301');
  mkdirSync(disk);
  const typed = [['in another letter case', disk.replace('Worca Cafe', 'worca cafe')], ['with the other form of an accent', disk.normalize('NFC')]]
    .map(([how, path]) => ({ how, path })).filter(({ path }) => path !== disk && existsSync(path));
  return { disk, typed };
}

/** Skips a test, with the reason in the report, on a disk that has one way only to type a folder. */
export const RESPELLED = {
  skip: process.platform !== 'darwin' && !existsSync(fileURLToPath(import.meta.url).toUpperCase()) && 'letter case and accents count on this disk',
};
