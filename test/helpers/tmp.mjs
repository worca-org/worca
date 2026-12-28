import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const made = new Set();
let hooked = false;

export function tmpDir(prefix) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  made.add(dir);
  if (!hooked) {
    hooked = true;
    process.once('exit', (code) => {
      if (code) { console.error(`tmpDir: kept for the failed run: ${[...made].join(' ')}`); return; }
      // Why: A process still writing there fails the delete, and a throw in an exit hook fails the whole file.
      for (const d of made) try { rmSync(d, { recursive: true, force: true }); } catch {}
    });
  }
  return dir;
}

export const rmEvenIfStillWrittenTo = (dir) => rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });

export function respelledTmpDir(prefix) {
  const disk = join(realpathSync.native(tmpDir(prefix)), 'Worca Cafe\u0301');
  mkdirSync(disk);
  const typed = [['in another letter case', disk.replace('Worca Cafe', 'worca cafe')], ['with the other form of an accent', disk.normalize('NFC')]]
    .map(([how, path]) => ({ how, path })).filter(({ path }) => path !== disk && existsSync(path));
  return { disk, typed };
}

export const RESPELLED = {
  skip: process.platform !== 'darwin' && !existsSync(fileURLToPath(import.meta.url).toUpperCase()) && 'letter case and accents count on this disk',
};
