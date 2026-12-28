import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, readdirSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createRequire, syncBuiltinESMExports } from 'node:module';
import { basename, join } from 'node:path';
import { tmpDir } from './helpers/tmp.mjs';
import { writeFileAtomic, writeFileAtomicSync } from '../src/core/fs-atomic.mjs';
import { writeProjectFiles } from '../src/core/engines/project-files.mjs';
import { mountDirs, refreshMount } from '../src/core/memory-sync.mjs';
import { writeTeamDir } from '../src/core/memory-team.mjs';
import { RunHarness } from '../src/core/run-harness.mjs';

const POSIX = { skip: process.platform === 'win32' ? 'POSIX file modes and links' : false };
const FORMS = [['sync', async (...a) => writeFileAtomicSync(...a)], ['async', writeFileAtomic]];
const failing = (code) => Object.assign(new Error(`${code}: injected`), { code });

const both = (work) => async () => { for (const [form, write] of FORMS) await work(write, tmpDir(`worca-fs-atomic-${form}-`)); };

test('text and bytes land whole, over an old file too, and no temp is left', {}, both(async (write, dir) => {
  const file = join(dir, 'a.json');
  await write(file, 'a long first text\n');
  assert.equal(readFileSync(file, 'utf8'), 'a long first text\n');
  const bytes = Buffer.from([0, 255, 10, 128]);
  await write(file, bytes);
  assert.deepEqual(readFileSync(file), bytes);
  assert.deepEqual(readdirSync(dir), ['a.json']);
}));

test('a link planted at the temp name is refused, never written through', POSIX, both(async (write, dir) => {
  const victim = join(dir, 'victim');
  const tmpName = join(dir, 'planted');
  const file = join(dir, 'a.json');
  writeFileSync(victim, 'mine');
  symlinkSync(victim, tmpName);
  await assert.rejects(write(file, 'theirs', { tmpName }), { code: 'EEXIST' });
  assert.equal(readFileSync(victim, 'utf8'), 'mine');
  assert.equal(existsSync(file), false);
  assert.equal(readlinkSync(tmpName), victim, 'what this write did not make, it does not remove');
}));

test('a link swapped in for the temp after it was made is not written through either', POSIX, both(async (write, dir) => {
  const victim = join(dir, 'victim');
  const file = join(dir, 'a.json');
  writeFileSync(victim, 'mine');
  const prepareTmp = (tmp) => { rmSync(tmp); symlinkSync(victim, tmp); };
  await assert.rejects(write(file, 'theirs', { prepareTmp }), { code: 'ELOOP' });
  assert.equal(readFileSync(victim, 'utf8'), 'mine');
  assert.deepEqual(readdirSync(dir), ['victim'], 'no file, and no link left at the temp name');
}));

test('a throw at any step removes the temp and keeps the old file', {}, both(async (write, dir) => {
  const file = join(dir, 'a.json');
  writeFileSync(file, 'old');
  const boom = () => { throw failing('EIO'); };
  for (const step of ['prepareTmp', 'beforeRename', 'rename']) {
    await assert.rejects(write(file, 'new', { [step]: boom }), { code: 'EIO' }, step);
    assert.deepEqual(readdirSync(dir), ['a.json'], step);
    assert.equal(readFileSync(file, 'utf8'), 'old', step);
  }
}));

async function withPlantedTemps(file, victim, fn) {
  const require = createRequire(import.meta.url);
  const sync = require('node:fs'), async_ = require('node:fs/promises');
  const saved = [];
  let planted = 0;
  const hook = (obj, name) => {
    const orig = obj[name];
    saved.push(() => { obj[name] = orig; });
    obj[name] = (path, ...rest) => {
      if (typeof path === 'string' && basename(path).startsWith(`${basename(file)}.`) && !existsSync(path)) { symlinkSync(victim, path); planted += 1; }
      return orig.call(obj, path, ...rest);
    };
  };
  for (const n of ['openSync', 'writeFileSync']) hook(sync, n);
  for (const n of ['open', 'writeFile']) hook(async_, n);
  syncBuiltinESMExports();
  try { await fn(); } finally { for (const undo of saved) undo(); syncBuiltinESMExports(); }
  return planted;
}

test('an engine\'s config, the memory ledger and a team note are never written through a link planted at their temp name', POSIX, async () => {
  const dir = tmpDir('worca-fs-atomic-');
  const victim = join(tmpDir('worca-fs-atomic-victim-'), 'victim');
  writeFileSync(victim, 'mine');
  const run = {
    pipeline: { dir }, memory: { mount: dir, rules: null, dirs: [], baseline: {} }, memoryChanges: [],
    _memoryLedgerPath: RunHarness.prototype._memoryLedgerPath, _log: () => {},
  };
  const writers = [
    ['.agents/mcp_config.json', async () => {
      assert.throws(() => writeProjectFiles('gemini', dir, { '.agents/mcp_config.json': '{}' }, { git: false }), { code: 'EEXIST' });
    }],
    ['memory.json', () => RunHarness.prototype._writeMemoryLedger.call(run)],
    ['note.md', () => writeTeamDir(dir, [{ name: 'note', text: 'theirs' }])],
    ['global/own.md', async () => {
      const root = tmpDir('worca-fs-atomic-store-');
      mkdirSync(join(root, 'global'));
      writeFileSync(join(root, 'global', 'own.md'), 'Migrate first.\n');
      assert.deepEqual((await refreshMount({ root, mount: dir, dirs: mountDirs({ members: [], isWorkspace: false }) })).failed, ['own']);
    }],
  ];
  for (const [name, write] of writers) {
    const file = join(dir, name);
    assert.equal(await withPlantedTemps(file, victim, write), 1, `${name}: a temp was planted`);
    assert.equal(readFileSync(victim, 'utf8'), 'mine', name);
    assert.equal(existsSync(file), false, name);
  }
});

