import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync, readFileSync, statSync, chmodSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpDir } from './helpers/tmp.mjs';

const HOME = tmpDir('worca-settings-mode-');
process.env.HOME = HOME;
process.env.USERPROFILE = HOME;
process.env.WORCA_TEST_ALLOW_HOME_FALLBACK = '1';
after(() => rmSync(HOME, { recursive: true, force: true }));

const DIR = join(HOME, '.worca-cc');
const FILE = join(DIR, 'settings.json');
const POSIX = { skip: process.platform === 'win32' };
const modeOf = (f) => statSync(f).mode & 0o777;
const settings = () => import('../src/core/settings.mjs');
const seed = (mode, file = FILE) => { mkdirSync(DIR, { recursive: true }); writeFileSync(file, '{}\n'); chmodSync(file, mode); };
const reset = () => rmSync(DIR, { recursive: true, force: true });

test('persistSettings writes 0600 under umask 022, and the bytes are unchanged', POSIX, async () => {
  reset();
  const prev = process.umask(0o022);
  try {
    const { writeSettingsKeys, readSettings } = await settings();
    await writeSettingsKeys({ foo: 1 });
    assert.equal(modeOf(FILE), 0o600);
    assert.equal(readFileSync(FILE, 'utf8'), JSON.stringify(readSettings(), null, 2) + '\n');
    assert.equal(readFileSync(FILE, 'utf8'), JSON.stringify({ foo: 1 }, null, 2) + '\n');
  } finally { process.umask(prev); }
});

test('a 0644 file is tightened; 0600, missing and win32 change nothing', POSIX, async () => {
  const { tightenSettingsFileMode } = await settings();
  reset(); seed(0o644);
  assert.deepEqual(tightenSettingsFileMode(), { changed: true });
  assert.equal(modeOf(FILE), 0o600);
  assert.deepEqual(tightenSettingsFileMode(), { changed: false, reason: 'already' });
  reset();
  assert.deepEqual(tightenSettingsFileMode(), { changed: false, reason: 'missing' });
  seed(0o644);
  assert.deepEqual(tightenSettingsFileMode({ platform: 'win32' }), { changed: false, reason: 'windows' });
  assert.equal(modeOf(FILE), 0o644);
});

