// test/fs-atomic.test.mjs — the one atomic file write (src/core/fs-atomic.mjs), in its sync and its async form: a
// random temp name created exclusively, so a link an agent plants in a shared folder is never written through.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, readlinkSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { createRequire, syncBuiltinESMExports } from 'node:module';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpDir } from './helpers/tmp.mjs';
import { atomicTmpName, writeFileAtomic, writeFileAtomicSync, writeJsonAtomic } from '../src/core/fs-atomic.mjs';
import { writeProjectFiles } from '../src/core/engines/project-files.mjs';
import { mountDirs, refreshMount } from '../src/core/memory-sync.mjs';
import { writeTeamDir } from '../src/core/memory-team.mjs';
import { RunHarness } from '../src/core/run-harness.mjs';

const POSIX = { skip: process.platform === 'win32' ? 'POSIX file modes and links' : false };
const FORMS = [['sync', async (...a) => writeFileAtomicSync(...a)], ['async', writeFileAtomic]];
const modeOf = (f) => statSync(f).mode & 0o777;
const failing = (code) => Object.assign(new Error(`${code}: injected`), { code });

/** One test per form: `fn(write, dir)` in a folder of its own. */
function both(title, opts, fn) {
  for (const [form, write] of FORMS) test(`${form}: ${title}`, opts, () => fn(write, tmpDir('worca-fs-atomic-')));
}

both('text and bytes land whole, over an old file too, and no temp is left', {}, async (write, dir) => {
  const file = join(dir, 'a.json');
  await write(file, 'a long first text\n');
  assert.equal(readFileSync(file, 'utf8'), 'a long first text\n');
  const bytes = Buffer.from([0, 255, 10, 128]);
  await write(file, bytes);
  assert.deepEqual(readFileSync(file), bytes);
  assert.deepEqual(readdirSync(dir), ['a.json']);
});

both('the temp is <path>.<8 hex>.tmp, a new name each time', {}, async (write, dir) => {
  const file = join(dir, 'a.json');
  const seen = [];
  for (let i = 0; i < 2; i += 1) await write(file, 'x', { beforeRename: (tmp) => { seen.push(tmp); } });
  for (const tmp of seen) {
    assert.ok(tmp.startsWith(file), tmp);
    assert.match(tmp.slice(file.length), /^\.[0-9a-f]{8}\.tmp$/);
  }
  assert.notEqual(seen[0], seen[1]);
  assert.match(atomicTmpName('/x/y').slice('/x/y'.length), /^\.[0-9a-f]{8}\.tmp$/);
});

both('a file nobody may write is replaced too, and the new one has exactly its mode', POSIX, async (write, dir) => {
  const file = join(dir, 'a.json');
  for (const mode of [0o444, 0o400, 0o040, 0o640]) {
    const seen = [];
    await write(file, `${mode}`, { mode, prepareTmp: (tmp) => { seen.push(modeOf(tmp) & 0o600); }, beforeRename: (tmp) => { seen.push(modeOf(tmp)); } });
    assert.deepEqual([modeOf(file), seen], [mode, [0o600, mode]], 'the exact mode is set before the last check');
  }
  chmodSync(file, 0o600);
  assert.equal(readFileSync(file, 'utf8'), `${0o640}`);
  assert.deepEqual(readdirSync(dir), ['a.json']);
});

both('a link planted at the temp name is refused, never written through', POSIX, async (write, dir) => {
  const victim = join(dir, 'victim');
  const tmpName = join(dir, 'planted');
  const file = join(dir, 'a.json');
  writeFileSync(victim, 'mine');
  symlinkSync(victim, tmpName);
  await assert.rejects(write(file, 'theirs', { tmpName }), { code: 'EEXIST' });
  assert.equal(readFileSync(victim, 'utf8'), 'mine');
  assert.equal(existsSync(file), false);
  assert.equal(readlinkSync(tmpName), victim, 'what this write did not make, it does not remove');
});

both('a link swapped in for the temp after it was made is not written through either', POSIX, async (write, dir) => {
  const victim = join(dir, 'victim');
  const file = join(dir, 'a.json');
  writeFileSync(victim, 'mine');
  const prepareTmp = (tmp) => { rmSync(tmp); symlinkSync(victim, tmp); };
  await assert.rejects(write(file, 'theirs', { prepareTmp }), { code: 'ELOOP' });
  assert.equal(readFileSync(victim, 'utf8'), 'mine');
  assert.deepEqual(readdirSync(dir), ['victim'], 'no file, and no link left at the temp name');
});

both('prepareTmp sees an empty file that already has its mode; beforeRename sees the whole text', POSIX, async (write, dir) => {
  const file = join(dir, 'a.json');
  const seen = [];
  await write(file, 'text', {
    mode: 0o600,
    prepareTmp: (tmp) => { seen.push([statSync(tmp).size, modeOf(tmp)]); },
    beforeRename: (tmp) => { seen.push([readFileSync(tmp, 'utf8'), modeOf(tmp), existsSync(file)]); },
  });
  assert.deepEqual(seen, [[0, 0o600], ['text', 0o600, false]]);
});

both('the mode is exact whatever the umask; with none given the umask decides', POSIX, async (write, dir) => {
  const prev = process.umask(0o027);
  try {
    await write(join(dir, 'open'), 'x', { mode: 0o666 });
    await write(join(dir, 'plain'), 'x');
  } finally { process.umask(prev); }
  assert.equal(modeOf(join(dir, 'open')), 0o666);
  assert.equal(modeOf(join(dir, 'plain')), 0o640);
});

both('a throw at any step removes the temp and keeps the old file', {}, async (write, dir) => {
  const file = join(dir, 'a.json');
  writeFileSync(file, 'old');
  const boom = () => { throw failing('EIO'); };
  for (const step of ['prepareTmp', 'beforeRename', 'rename']) {
    await assert.rejects(write(file, 'new', { [step]: boom }), { code: 'EIO' }, step);
    assert.deepEqual(readdirSync(dir), ['a.json'], step);
    assert.equal(readFileSync(file, 'utf8'), 'old', step);
  }
});

/** A rename that answers `codes` in turn, then does nothing; `calls` counts the tries. */
function scriptedRename(...codes) {
  const rename = () => { rename.calls += 1; const code = codes.shift(); if (code) throw failing(code); };
  rename.calls = 0;
  return rename;
}

both('a cleanup that fails too never hides why the write failed', {}, async (write, dir) => {
  // A folder at the temp name cannot be removed as a file, as a temp file a Windows scanner holds cannot be.
  const prepareTmp = (tmp) => { rmSync(tmp); mkdirSync(tmp); throw new Error('the real failure'); };
  await assert.rejects(async () => write(join(dir, 'a.json'), 'x', { prepareTmp }), /the real failure/);
});

both('Windows: a rename refused while a scanner holds the file is tried again', {}, async (write, dir) => {
  const file = join(dir, 'a.json');
  const held = scriptedRename('EPERM', 'EBUSY');
  await write(file, 'x', { platform: 'win32', rename: held });
  assert.equal(held.calls, 3);

  const stuck = scriptedRename('EBUSY', 'EBUSY', 'EBUSY');
  await assert.rejects(write(file, 'x', { platform: 'win32', rename: stuck, retries: 2 }), { code: 'EBUSY' });
  assert.equal(stuck.calls, 3, 'the first try and two more');

  const gone = scriptedRename('ENOENT');
  await assert.rejects(write(file, 'x', { platform: 'win32', rename: gone }), { code: 'ENOENT' });
  assert.equal(gone.calls, 1, 'only a held file is worth waiting for');

  const posix = scriptedRename('EPERM');
  await assert.rejects(write(file, 'x', { platform: 'linux', rename: posix }), { code: 'EPERM' });
  assert.equal(posix.calls, 1);
});

test('writeJsonAtomic makes the folder and passes its mode and hooks on', POSIX, () => {
  const dir = join(tmpDir('worca-fs-atomic-'), 'new', 'folder');
  const file = join(dir, 'a.json');
  const seen = [];
  writeJsonAtomic(file, { a: 1 }, {
    mode: 0o600,
    prepareTmp: (tmp) => seen.push(statSync(tmp).size),
    beforeRename: (tmp) => seen.push(readFileSync(tmp, 'utf8')),
  });
  assert.deepEqual(seen, [0, '{\n  "a": 1\n}\n']);
  assert.equal(modeOf(file), 0o600);
  assert.ok(lstatSync(file).isFile());
});

// ── the writers in folders an agent can write in ────────────────────────────────────────────────────────────────────

/** Runs fn while a link to `victim` is planted at every temp name a write of `file` opens, the moment it opens it: what
 *  an agent does that guessed the name. By name, because a write through an open folder has no path (Linux). Answers how
 *  many were planted. */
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
  const logs = [];
  const run = {
    pipeline: { dir }, memory: { mount: dir, rules: null, dirs: [], baseline: {} }, memoryChanges: [],
    _memoryLedgerPath: RunHarness.prototype._memoryLedgerPath, _log: (_s, _l, text) => logs.push(text),
  };
  const writers = [
    ['.agents/mcp_config.json', async () => {
      assert.throws(() => writeProjectFiles('gemini', dir, { '.agents/mcp_config.json': '{}' }, { git: false }), { code: 'EEXIST' });
    }],
    ['memory.json', async () => {
      await RunHarness.prototype._writeMemoryLedger.call(run);
      assert.match(logs.join('\n'), /memory ledger not written: EEXIST/);
    }],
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

// Each module writes in a folder an agent can write in too, or keeps a state file beside others that do. A write moved
// back to a temp name of its own would be redirected again, and nothing else would notice.
const WRITERS = {
  'actions/registry': 3, 'agent-groups': 1, 'agent-store': 5, 'chat/chat-context': 1, 'design/versions': 1,
  'engines/project-files': 1, 'exec-env/box-image': 1, 'exec-env/harness-exec': 0, 'exec-env/remote-env': 1,
  'json-store': 1, 'metrics/prs': 1, 'night/harness-night': 1, 'run-code-graph': 1, 'run-engine-gate': 0, 'run-folder-members': 0,
  'run-git-setup': 0, 'run-harness': 2, 'run-manifest': 3, 'run-memory': 1, 'run-merge-bases': 0, 'run-teardown': 1,
  'run-text': 0, 'terminal/manager': 1, 'ui-instance': 1, 'ui-update': 1, 'workflow-tests/try-profile': 0,
  'workspace-map/graph': 2, 'workspace-scan-run': 1, workspaces: 2, 'worktree': 0,
};
test('the modules that share a folder with an agent write through this helper, and make no guessable temp name', () => {
  const src = fileURLToPath(new URL('../src/core/', import.meta.url));
  for (const [name, least] of Object.entries(WRITERS)) {
    const code = readFileSync(join(src, `${name}.mjs`), 'utf8').replace(/^\s*(?:\/\/|\*|\/\*).*$/gm, '');
    const calls = code.match(/\b(?:writeFileAtomic|writeFileAtomicSync|writeJsonAtomic|rewriteJson|copyRegularFile|atomicTmpName)\(/g) ?? [];
    assert.ok(calls.length >= least, `${name}: ${calls.length} write(s) through the helper, ${least} expected`);
    // A temp name built by hand holds a random part; a fixed one, a pid or a clock can be guessed.
    for (const made of code.match(/\$\{[^`]*\.(?:tmp|part)\b[^`]*`|\+\s*['"]\.(?:tmp|part)['"]/g) ?? []) {
      assert.match(made, /random(?:Bytes|UUID)\(/, `${name}: ${made}`);
    }
  }
});
