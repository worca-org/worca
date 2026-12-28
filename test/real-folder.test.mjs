import { test } from 'node:test';
import assert from 'node:assert/strict';
import { closeSync, constants as fsc, existsSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync, readlinkSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { createRequire, syncBuiltinESMExports } from 'node:module';
import { dirname, join } from 'node:path';
import { copyTreeEntry, inRealFolder, inRealFolderSync, mayBeThere, openFolder } from '../src/core/real-folder.mjs';
import { snapshotAskFiles } from '../src/core/ask-files.mjs';
import { createSessionTrace } from '../src/core/session-trace.mjs';
import { pretendServers } from '../src/core/workflow-tests/connectors.mjs';
import { createUsageTally, drainMemoryLoads } from '../src/core/memory-usage.mjs';
import { writeChangesFiles, writeChangesJson, writeFolderManifest } from '../src/core/folder-copy.mjs';
import { folderMemberFiles } from '../src/core/folder-members.mjs';
import { refreshMount } from '../src/core/memory-sync.mjs';
import { mountTeamLayer, writeTeamDir } from '../src/core/memory-team.mjs';
import { GLOBAL_SCOPE, memoryRoot, projectScope } from '../src/core/memory-store.mjs';
import { worcaHome } from '../src/core/projects.mjs';
import { refreshAskMemoryMount } from '../src/core/ask/memory-deps.mjs';
import { RunHarness } from '../src/core/run-harness.mjs';
import { tmpDir } from './helpers/tmp.mjs';
import { withEnv } from './helpers/with-env.mjs';
import { patchFs, withDiskError } from './helpers/fs-gate.mjs';

const POSIX = { skip: process.platform === 'win32' };
const MEMBER = 'notes-9c8d7e6f';

async function behindLink(at, write, { holds = {} } = {}) {
  const base = tmpDir('worca-real-folder-');
  const away = tmpDir('worca-real-folder-away-');
  for (const [rel, text] of Object.entries(holds)) { mkdirSync(dirname(join(away, rel)), { recursive: true }); writeFileSync(join(away, rel), text); }
  mkdirSync(dirname(join(base, at)), { recursive: true });
  symlinkSync(away, join(base, at));
  let error = null;
  await Promise.resolve().then(() => write(base)).catch((err) => { error = err; });
  const left = {};
  for (const e of readdirSync(away, { recursive: true, withFileTypes: true })) {
    const p = join(e.parentPath, e.name);
    left[p.slice(away.length + 1)] = e.isFile() ? readFileSync(p, 'utf8') : 'folder';
  }
  assert.ok(lstatSync(join(base, at)).isSymbolicLink(), `${at}: the link is still there`);
  return { left, error };
}

const work = () => { const d = tmpDir('worca-real-folder-work-'); writeFileSync(join(d, 'notes.md'), '# notes\n'); return d; };
const record = async (base) => {
  const trace = createSessionTrace({ pipelineDir: base, sid: 's_aaaaaaaa', runId: 'p1' });
  trace.append('resume', { after: 'x' });
  await trace.close();
};
const answer = (base) => snapshotAskFiles({ refs: [{ path: 'data.a', rel: 'notes.md' }], roots: [work()], destDir: join(base, 'ask-files', 'ask1') });
const member = (base) => folderMemberFiles(base, MEMBER);

const WRITERS = [
  ['an answer\'s files', 'ask-files', answer, true],
  ['an answer\'s files, one level down', 'ask-files/ask1', answer, true],
  ['the session trace', 'sessions', record, false],
  ['the session trace, one level down', 'sessions/s_aaaaaaaa', record, false],
  ['an Away mode review', 'night', (base) => RunHarness.prototype._nightReviewRecord.call({ pipeline: { dir: base } }, 'r1', {}, {}), false],
  ['a pretend server\'s tools', 'connectors', (base) => pretendServers({ servers: { files: {} }, copies: [{ name: 'files', setId: 's', serverId: 'm' }] },
    { pipelineDir: base, store: { tests: { 's|m': { ok: true, tools: [{ name: 'read' }] } } } }), true],
  ['a member\'s file list', 'members', (base) => writeFolderManifest(member(base), { version: 1, files: {} }), true],
  ['a member\'s changes', `members/${MEMBER}`, (base) => writeChangesFiles(member(base), { state: 'pending' }, 'patch'), true],
  ['a member\'s settled state', 'members', (base) => writeChangesJson(member(base), { state: 'applied' }), true],
];

test('a folder a run\'s writer uses is never reached through a planted link', POSIX, async () => {
  for (const [name, at, write, throws] of WRITERS) {
    const { left, error } = await behindLink(at, write);
    assert.deepEqual(left, {}, `${name}: written behind the link at ${at}`);
    if (throws) assert.equal(error?.code, 'ENOTDIR', `${name}: ${error?.stack ?? 'no error'}`);
    else assert.equal(error, null, `${name}: ${error?.stack}`);
  }
});

test('the memory-load files behind a planted link are neither read nor removed', POSIX, async () => {
  const theirs = '{"f":"global/n.md","r":"path_glob_match","t":"a.js"}\n';
  for (const executionId of [null, 'n_impl']) {
    const tally = createUsageTally();
    const { left, error } = await behindLink('memory-loads', (base) => drainMemoryLoads(base, executionId, [{ scope: GLOBAL_SCOPE, rel: 'global' }], tally), { holds: { 'n_impl.jsonl': theirs } });
    assert.deepEqual([left, error, tally.size], [{ 'n_impl.jsonl': theirs }, null, 0], String(executionId));
  }
});

test('a memory mount is never filled or swept through a planted link', POSIX, async () => {
  const root = tmpDir('worca-real-folder-store-');
  mkdirSync(join(root, 'global'));
  writeFileSync(join(root, 'global', 'ours.md'), '---\nname: ours\ndescription: d\n---\n\nours\n');
  const holds = { 'global/theirs.md': 'theirs', 'theirs.md': 'theirs' };
  for (const at of ['memory', 'memory/rules', 'memory/rules/global']) {
    const local = await behindLink(at, (base) => refreshMount({ root, base, mount: join(base, 'memory', 'rules'), dirs: [{ rel: 'global', scope: GLOBAL_SCOPE }] }), { holds });
    assert.deepEqual([local.left, local.error?.code], [{ ...holds, global: 'folder' }, 'ENOTDIR'], `local notes, a link at ${at}`);
    const team = await behindLink(at, (base) => writeTeamDir(join(base, 'memory', 'rules', 'global'), [{ name: 'ours', text: 'ours' }], { base }), { holds });
    assert.deepEqual([team.left, team.error?.code], [{ ...holds, global: 'folder' }, 'ENOTDIR'], `team notes, a link at ${at}`);
    if (at === 'memory/rules/global') continue;
    const dirs = [{ scope: projectScope(MEMBER), rel: 'project' }];
    const plans = new Map([[MEMBER, { load: 'team', team: [{ name: 'ours', text: 'ours' }] }]]);
    const layer = await quiet(() => behindLink(at, (base) => mountTeamLayer({ rules: join(base, 'memory', 'rules'), base, dirs, plans }), { holds }));
    assert.deepEqual([layer.left, layer.error], [{ ...holds, global: 'folder' }, null], `the team layer, a link at ${at}`);
  }
});

test('inRealFolder: makes the levels that are missing, and refuses a file and a path outside its base', async () => {
  const base = tmpDir('worca-real-folder-');
  await inRealFolder(join(base, 'run'), join(base, 'run', 'a', 'b'), async (dir) => { writeFileSync(dir.at('x'), 'x'); });
  assert.equal(readFileSync(join(base, 'run', 'a', 'b', 'x'), 'utf8'), 'x');
  writeFileSync(join(base, 'file'), 'x');
  await assert.rejects(inRealFolder(base, join(base, 'file', 'c'), async () => {}), { code: 'ENOTDIR' });
  await assert.rejects(inRealFolder(join(base, 'run'), join(base, 'other'), async () => {}), { code: 'ENOTDIR' });
  await assert.rejects(inRealFolder(base, join(base, 'none'), async () => {}, { create: false }), { code: 'ENOTDIR' });
  assert.deepEqual([existsSync(join(base, 'other')), existsSync(join(base, 'none'))], [false, false]);
});

async function realFolderOn(platform) {
  const was = Object.getOwnPropertyDescriptor(process, 'platform');
  Object.defineProperty(process, 'platform', { ...was, value: platform });
  try { return await import(`../src/core/real-folder.mjs?on=${platform}`); } finally { Object.defineProperty(process, 'platform', was); }
}

test('openFolder: the flags of the Linux way refuse a link and a file by themselves', POSIX, async () => {
  const { openFolder: openOnLinux } = await realFolderOn('linux');
  const base = tmpDir('worca-real-folder-flags-');
  mkdirSync(join(base, 'real'));
  writeFileSync(join(base, 'file'), 'x');
  symlinkSync(tmpDir('worca-real-folder-flags-away-'), join(base, 'link'));
  const paths = new Map();
  const undo = patchFs('open', (orig) => async (p, flags) => {
    const [, fd, name] = /^\/proc\/self\/fd\/(\d+)(?:\/(.+))?$/.exec(p) || [];
    const path = fd ? join(paths.get(Number(fd)), name || '') : p;
    const fh = await orig(path, flags);
    paths.set(fh.fd, path);
    return fh;
  });
  try {
    const found = async (name) => { const f = await openOnLinux(base, [name]); await f?.close(); return f?.path ?? null; };
    assert.equal(await found('real'), join(base, 'real'));
    for (const name of ['link', 'file']) assert.equal(await found(name), null, name);
  } finally { undo(); }
});

test('openFolder: "no folder" only when nothing, a file or a link stands there; one that cannot be opened throws, on every system', async () => {
  const BASE = join('/', 'home', 'runs');
  const folder = { dev: 1, ino: 1, isDirectory: () => true };
  for (const platform of ['linux', 'darwin', 'win32']) {
    const { openFolder } = await realFolderOn(platform);
    let left = 0;
    const ask = async (code, { atBase = false, create = false } = {}) => {
      const hit = (p) => (String(p) === BASE) === atBase;
      const no = (p) => { throw Object.assign(new Error(`${code}: '${p}'`), { code, syscall: 'open' }); };
      const undo = [
        patchFs('open', () => async (p) => { if (hit(p)) no(p); left += 1; return { fd: 42, stat: async () => folder, close: async () => { left -= 1; } }; }),
        patchFs('lstat', () => async (p) => (hit(p) ? no(p) : folder)),
        patchFs('stat', () => async (p) => (hit(p) ? no(p) : folder)),
      ];
      try { return await openFolder(BASE, ['r1'], { create }); } finally { for (const f of undo.reverse()) f(); }
    };
    for (const code of ['ENOENT', 'ENOTDIR', 'ELOOP']) for (const atBase of [true, false]) assert.equal(await ask(code, { atBase }), null, `${platform}: ${code}`);
    for (const code of ['EMFILE', 'ENFILE', 'EACCES', 'EIO']) {
      for (const [o, at] of [[{ atBase: true }, BASE], [{}, join(BASE, 'r1')], [{ create: true }, join(BASE, 'r1')]]) {
        await assert.rejects(ask(code, o), { code, message: `${at} cannot be opened (${code})` }, `${platform}: ${code} ${JSON.stringify(o)}`);
      }
    }
    assert.equal(left, 0, `${platform}: every handle is closed`);
  }
});

test('a folder that was opened and cannot be looked at again: nobody says that a link or a file took its place', async () => {
  const base = tmpDir('worca-real-folder-again-');
  mkdirSync(join(base, 'run'));
  const folder = await openFolder(base, ['run']);
  try {
    for (const [name, at] of [['statSync', base], ['lstatSync', join(base, 'run')]]) {
      const restore = patchFs(name, (real) => (p, ...a) => {
        if (String(p) === at) throw Object.assign(new Error('EIO: i/o error'), { code: 'EIO' });
        return real(p, ...a);
      });
      try {
        await assert.rejects(folder.assertSame(), { code: 'EIO', message: `${at} cannot be opened (EIO)` });
        assert.equal(await folder.same(), false);
      } finally { restore(); }
    }
    assert.equal(await folder.same(), true);
    rmSync(join(base, 'run'), { recursive: true });
    await assert.rejects(folder.assertSame(), { code: 'ENOTDIR' });
  } finally { await folder.close(); }
});

test('inRealFolderSync: the same rules, for a writer that cannot wait', POSIX, () => {
  const base = tmpDir('worca-real-folder-sync-');
  inRealFolderSync(join(base, 'run'), join(base, 'run', 'a', 'b'), (at) => writeFileSync(at('x'), 'x'));
  assert.equal(readFileSync(join(base, 'run', 'a', 'b', 'x'), 'utf8'), 'x');
  writeFileSync(join(base, 'file'), 'x');
  mkdirSync(join(base, 'away'));
  for (const [what, link] of [['the last level', ['run', 'l']], ['a level above it', ['run', 'a', 'l', 'deeper']]]) {
    symlinkSync(join(base, 'away'), join(base, ...link.slice(0, link.indexOf('l') + 1)), 'dir');
    assert.throws(() => inRealFolderSync(join(base, 'run'), join(base, ...link), (at) => writeFileSync(at('x'), 'x')), { code: 'ENOTDIR' }, what);
  }
  const never = () => assert.fail('not called');
  assert.throws(() => inRealFolderSync(base, join(base, 'file', 'c'), never), { code: 'ENOTDIR' });
  assert.throws(() => inRealFolderSync(join(base, 'run'), join(base, 'away'), never), { code: 'ENOTDIR' });
  assert.throws(() => inRealFolderSync(base, join(base, 'none'), never, { create: false }), { code: 'ENOENT' });
  assert.deepEqual([readdirSync(join(base, 'away')), existsSync(join(base, 'none'))], [[], false]);
});

test('copyTreeEntry: a tree within its limits, never into a folder behind a link; what is left out is named', POSIX, async () => {
  const base = tmpDir('worca-real-folder-');
  const [from, to, away] = ['from', 'to', 'away'].map((n) => { mkdirSync(join(base, n)); return join(base, n); });
  const deep = Array.from({ length: 70 }, () => 'd').join('/');
  mkdirSync(join(from, 'deep', deep), { recursive: true });
  mkdirSync(join(from, 'sub'));
  for (const n of ['a', 'b', 'c']) writeFileSync(join(from, 'sub', n), n);
  symlinkSync('sub/a', join(from, 'link'));
  symlinkSync(away, join(to, 'sub'));
  const copy = async (name, o) => {
    const left = [];
    await inRealFolder(base, from, (f) => inRealFolder(base, to, (t) => copyTreeEntry(f, t, name, left, o)));
    return left;
  };
  assert.deepEqual(await copy('sub'), ['sub']);
  assert.deepEqual(readdirSync(away), [], 'nothing went behind the link');
  rmSync(join(to, 'sub'));
  assert.deepEqual(await copy('sub', { budget: { left: 2 } }), ['sub/c and what comes after it']);
  assert.deepEqual(readdirSync(join(to, 'sub')).sort(), ['a', 'b']);
  for (const time of ['first', 'second']) assert.deepEqual(await copy('link'), [], `the link's ${time} copy`);
  assert.equal(readlinkSync(join(to, 'link')), 'sub/a');
  const [cut] = await copy('deep');
  assert.equal(cut.split('/').length, 66, 'the first folder past the depth limit');
});

async function quiet(fn) {
  const warn = console.warn;
  console.warn = () => {};
  try { return await fn(); } finally { console.warn = warn; }
}

test('the chat\'s memory mount is never filled or swept through a link planted above it', POSIX, async () => {
  for (const at of ['', '/.claude', '/.claude/rules', '/.claude/rules/worca']) {
    const holds = { 'global/theirs.md': 'theirs', 'worca/global/theirs.md': 'theirs', 'rules/worca/global/theirs.md': 'theirs', '.claude/rules/worca/global/theirs.md': 'theirs' };
    const home = tmpDir('worca-real-folder-home-');
    const { left, error } = await withEnv({ WORCA_HOME: home }, async () => {
      const mount = join(worcaHome(), 'ask', 'memory', 'global') + at;
      const away = tmpDir('worca-real-folder-away-');
      for (const [rel, text] of Object.entries(holds)) { mkdirSync(dirname(join(away, rel)), { recursive: true }); writeFileSync(join(away, rel), text); }
      mkdirSync(dirname(mount), { recursive: true });
      symlinkSync(away, mount);
      mkdirSync(join(memoryRoot(), 'global'), { recursive: true });
      writeFileSync(join(memoryRoot(), 'global', 'ours.md'), '---\nname: ours\ndescription: d\n---\n\nours\n');
      let err = null;
      await refreshAskMemoryMount().catch((e) => { err = e; });
      const files = readdirSync(away, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => join(e.parentPath, e.name).slice(away.length + 1));
      return { left: files.sort(), error: err };
    });
    assert.deepEqual([left, error?.code], [Object.keys(holds).sort(), 'ENOTDIR'], `a link at <mount>${at}`);
  }
});

test('a hook file swapped for a link or a pipe is removed unread, and never waited on', POSIX, async () => {
  const hit = '{"f":"global/n.md","r":"path_glob_match","t":"a.js"}\n';
  for (const kind of ['link', 'pipe']) {
    for (const executionId of [null, 'n_impl']) {
      const base = tmpDir('worca-real-folder-loads-');
      const file = join(base, 'memory-loads', 'n_impl.jsonl');
      const theirs = join(base, 'theirs.jsonl');
      mkdirSync(dirname(file));
      writeFileSync(theirs, hit);
      let fd = null;
      if (kind === 'link') symlinkSync(theirs, file);
      else { assert.equal(spawnSync('mkfifo', [file]).status, 0); fd = openSync(file, fsc.O_RDWR | fsc.O_NONBLOCK); }
      const tally = createUsageTally();
      let timer;
      try {
        const done = drainMemoryLoads(base, executionId, [{ scope: GLOBAL_SCOPE, rel: 'global' }], tally).then(() => 'done');
        assert.equal(await Promise.race([done, new Promise((r) => { timer = setTimeout(r, 3000, 'waited on the pipe'); })]), 'done');
      } finally { clearTimeout(timer); if (fd !== null) closeSync(fd); }
      assert.deepEqual([tally.size, lstatSync(file, { throwIfNoEntry: false }), readFileSync(theirs, 'utf8')], [0, undefined, hit], `${kind}, ${executionId}`);
    }
  }
});

test('a member\'s folder swapped for a link between its changes.json and its patch: the patch does not go behind it', POSIX, async () => {
  const base = tmpDir('worca-real-folder-');
  const files = member(base);
  const away = join(tmpDir('worca-real-folder-away-'), 'moved');
  const fsp = createRequire(import.meta.url)('node:fs/promises');
  const real = fsp.rename;
  fsp.rename = async (from, to) => {
    await real(from, to);
    if (String(to).endsWith('changes.json')) { renameSync(files.dir, away); symlinkSync(away, files.dir); }
  };
  syncBuiltinESMExports();
  try { await assert.rejects(writeChangesFiles(files, { state: 'pending' }, 'patch'), { code: 'ENOTDIR' }); }
  finally { fsp.rename = real; syncBuiltinESMExports(); }
  assert.deepEqual(readdirSync(away), ['changes.json'], 'swapped after the first write, and nothing more');
});

test('mayBeThere: only a path with nothing at it, or one that no disk can have, is a "no"', async () => {
  const dir = tmpDir('worca-may-be-');
  assert.deepEqual([dir, join(dir, 'gone'), join(dir, 'x'.repeat(300)), join(dir, 'x\0y'), undefined].map(mayBeThere), [true, false, false, false, false]);
  assert.equal(await withDiskError((p) => p === dir, async () => mayBeThere(dir)), true);
});
