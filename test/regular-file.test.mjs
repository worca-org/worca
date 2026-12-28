import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, constants as fsc, closeSync, existsSync, mkdirSync, openSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { createRequire, syncBuiltinESMExports } from 'node:module';
import { open } from 'node:fs/promises';
import { join } from 'node:path';
import { appendRegularFile, appendRegularFileSync, copyRegularFile, openFolderIn, readAtMost, readRegularBytes, readRegularText, readRegularTextSync, regularFileUnder } from '../src/core/regular-file.mjs';
import { gitPointerIn, worktreeEntryOf } from '../src/core/git-pointer.mjs';
import { swappedWhileOpened } from './helpers/folder-flipper.mjs';
import { watchOpens } from './helpers/fs-gate.mjs';
import { tmpDir } from './helpers/tmp.mjs';

const POSIX = { skip: process.platform === 'win32' };
const mkfifo = (p) => assert.equal(spawnSync('mkfifo', [p]).status, 0);

test('a file swapped for a pipe after the check is refused, not waited on', POSIX, async () => {
  const p = join(tmpDir('worca-regular-'), 'log');
  writeFileSync(p, 'x');
  const fsp = createRequire(import.meta.url)('node:fs/promises');
  const real = fsp.lstat;
  fsp.lstat = async (path, ...a) => {
    const st = await real(path, ...a);
    if (path === p) { rmSync(p); mkfifo(p); }
    return st;
  };
  syncBuiltinESMExports();
  let timer;
  try {
    const read = readRegularBytes(p).then(() => 'read', (err) => err.code);
    assert.equal(await Promise.race([read, new Promise((r) => { timer = setTimeout(r, 3000, 'waited'); })]), 'EINVAL');
  } finally {
    clearTimeout(timer);
    fsp.lstat = real;
    syncBuiltinESMExports();
    closeSync(openSync(p, fsc.O_RDWR | fsc.O_NONBLOCK));
  }
});

test('a file swapped for a link after the check is refused, not followed', POSIX, async () => {
  const dir = tmpDir('worca-regular-');
  const [log, secret] = [join(dir, 'log'), join(dir, 'secret')];
  writeFileSync(log, 'x');
  writeFileSync(secret, 'SECRET');
  const { result, flips } = await swappedWhileOpened({ folder: log, target: secret }, async () => [
    await readRegularText(log).catch((err) => err.code),
    await Promise.resolve().then(() => readRegularTextSync(log)).catch((err) => err.code),
  ]);
  assert.deepEqual([result, flips], [['ELOOP', 'ELOOP'], 2]);
});

test('swappedWhileOpened: two opens at once each meet the swap, and the real folder is back after them', POSIX, async () => {
  const base = tmpDir('worca-regular-');
  const [docs, vault] = [join(base, 'docs'), join(base, 'vault')];
  for (const [dir, text] of [[docs, 'IN'], [vault, 'SECRET']]) { mkdirSync(dir); for (const name of ['a', 'b']) writeFileSync(join(dir, name), text); }
  const read = async (name) => { const fh = await open(join(docs, name)); try { return await fh.readFile('utf8'); } finally { await fh.close(); } };
  const { result, flips } = await swappedWhileOpened({ folder: docs, target: vault }, () => Promise.all(['a', 'b'].map(read)));
  assert.deepEqual([result, flips], [['SECRET', 'SECRET'], 2]);
  assert.equal(await read('a'), 'IN');
});

test('a small file takes a small buffer however much may be read, and what it says it holds is no limit', async () => {
  const p = join(tmpDir('worca-regular-'), 'f');
  writeFileSync(p, 'abc');
  const small = await readRegularBytes(p, { maxBytes: 8 << 20 });
  assert.equal(String(small), 'abc');
  assert.ok(small.buffer.byteLength < 1 << 20, `${small.buffer.byteLength} bytes for 3`);
  await assert.rejects(readRegularBytes(p, { maxBytes: 2 }), { code: 'EFBIG' });
  const fh = await open(p);
  try {
    for (const [limit, size, text] of [
      [10, 3, 'abc'], [10, 2, 'abc'], [10, 1, 'abc'],
      [10, 0, 'abc'],
      [10, 9, 'abc'],
      [2, 3, 'ab'], [2, 0, 'ab'], [3, 3, 'abc'], [10, undefined, 'abc'],
    ]) assert.equal(String(await readAtMost(fh, limit, size)), text, `${limit}, ${size}`);
  } finally { await fh.close(); }
  const firstReadOnly = { read: async (buf, at, length, from) => ({ bytesRead: from ? 0 : buf.write('4194304\n', at, length) }) };
  assert.equal(String(await readAtMost(firstReadOnly, 65537, 0)), '4194304\n', 'as a number under /proc/sys');
  writeFileSync(p, '');
  assert.equal((await readRegularBytes(p, { maxBytes: 10 })).length, 0);
});

test('regularFileUnder: the file itself, never one behind a link at any level below the base', POSIX, () => {
  const base = tmpDir('worca-regular-');
  mkdirSync(join(base, 'a'));
  writeFileSync(join(base, 'a', 'f'), 'x');
  symlinkSync(join(base, 'a'), join(base, 'linked'));
  symlinkSync(join(base, 'a', 'f'), join(base, 'f'));
  assert.equal(regularFileUnder(base, 'a/f').size, 1);
  for (const rel of ['linked/f', 'f', 'a', 'none', '../x']) assert.equal(regularFileUnder(base, rel), null, rel);
});

test('a file added to is the file itself, never one behind a link; a copy takes the mode and the time only when asked', POSIX, async () => {
  const dir = tmpDir('worca-regular-');
  const at = (n) => join(dir, n);
  writeFileSync(at('theirs'), 'x');
  symlinkSync(at('theirs'), at('link'));
  await assert.rejects(appendRegularFile(at('link'), 'y'), { code: 'ELOOP' });
  assert.throws(() => appendRegularFileSync(at('link'), 'y'), { code: 'ELOOP' });
  await assert.rejects(readRegularBytes(at('link')), { code: 'EINVAL' });
  assert.equal(String(await readRegularBytes(at('link'), { follow: true })), 'x', 'asked for: a file of the person\'s own checkout');
  await appendRegularFile(at('log'), 'a');
  appendRegularFileSync(at('log'), 'b');
  assert.deepEqual([readFileSync(at('theirs'), 'utf8'), readFileSync(at('log'), 'utf8')], ['x', 'ab']);
  chmodSync(at('theirs'), 0o700);
  await copyRegularFile(at('theirs'), at('plain'));
  await copyRegularFile(at('theirs'), at('kept'), { keepMode: true });
  assert.deepEqual([statSync(at('plain')).mode & 0o100, statSync(at('kept')).mode & 0o777], [0, 0o700]);
  utimesSync(at('theirs'), 1000.7, 1000.7);
  await copyRegularFile(at('theirs'), at('timed'), { keepTime: true });
  assert.equal(statSync(at('timed')).mtimeMs, 1000_000, 'the time, in whole seconds');
  writeFileSync(at('empty'), '');
  writeFileSync(at('over'), 'older text');
  await copyRegularFile(at('empty'), at('over'));
  assert.equal(readFileSync(at('over'), 'utf8'), '', 'an empty file is copied as one, over what was there');
});

test('a copy whose source cannot be sized once it is open fails, and leaves neither an open file nor a copy', async () => {
  const dir = tmpDir('worca-regular-');
  const src = join(dir, 'unsized');
  writeFileSync(src, 'x');
  const files = watchOpens((file) => file === src, (fh) => {
    const stat = fh.stat.bind(fh);
    let looks = 0;
    fh.stat = async () => { if ((looks += 1) > 1) throw Object.assign(new Error('EIO: i/o error, fstat'), { code: 'EIO' }); return stat(); };
  });
  try {
    await assert.rejects(copyRegularFile(src, join(dir, 'unsized-copy')), { code: 'EIO' });
    assert.deepEqual([files.opened, files.leftOpen, existsSync(join(dir, 'unsized-copy'))], [1, 0, false]);
  } finally { await files.stop(); rmSync(dir, { recursive: true, force: true }); }
});

test('a synchronous read or append never waits on a pipe an agent put in its place', POSIX, () => {
  const dir = tmpDir('worca-regular-pipes-');
  const src = (m) => JSON.stringify(new URL(`../src/core/${m}`, import.meta.url).href);
  const pipe = join(dir, 'pipe');
  mkfifo(pipe);
  mkdirSync(join(dir, 'repo'));
  mkfifo(join(dir, 'repo', '.git'));
  const code = `
    const pipe = ${JSON.stringify(pipe)}, repo = ${JSON.stringify(join(dir, 'repo'))};
    const say = async (name, fn) => { let r; try { r = await fn(); } catch (err) { r = 'threw'; } console.log(name + ':' + JSON.stringify(r)); };
    const { readMcpServers } = await import(${src('engines/turn.mjs')});
    const { projectFileOwned } = await import(${src('engines/project-files.mjs')});
    const { worktreeIsOwnCheckout } = await import(${src('git-guard.mjs')});
    const { gitMarkerTargetOk } = await import(${src('store.mjs')});
    const { readGitPointer } = await import(${src('git-pointer.mjs')});
    const { appendRegularFileSync } = await import(${src('regular-file.mjs')});
    await say('append', () => appendRegularFileSync(pipe, 'x'));
    await say('mcp', () => readMcpServers(pipe, 'x'));
    await say('project file', () => projectFileOwned('cursor', pipe));
    await say('own checkout', () => worktreeIsOwnCheckout(repo, '..'));
    await say('marker', () => gitMarkerTargetOk(JSON.stringify([repo, 0, 1])));
    await say('pointer', () => readGitPointer(repo + '/.git'));
    process.exit(0);`;
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', code], { encoding: 'utf8', timeout: 30_000, env: { ...process.env, WORCA_HOME: dir, HOME: dir } });
  assert.deepEqual(r.stdout.trim().split('\n'), ['append:"threw"', 'mcp:"threw"', 'project file:false', 'own checkout:false', 'marker:false', 'pointer:"threw"'], `waited after the last line; ${r.stderr}`);
});

test('no plain synchronous read of an MCP config or a .git file is left', async () => {
  const { readFileSync, readdirSync } = await import('node:fs');
  const root = new URL('../src/', import.meta.url).pathname;
  const plain = [];
  for (const e of readdirSync(root, { recursive: true })) {
    if (!String(e).endsWith('.mjs')) continue;
    readFileSync(join(root, String(e)), 'utf8').split('\n').forEach((line, i) => {
      if (/readFile(?:Sync)?\((?:[A-Za-z_$]+\.)?mcpConfigPath|readFile(?:Sync)?\((?:dotGit|join\([^)]*'\.git'\)|join\([^)]*'commondir'\)|cd),?/.test(line)) plain.push(`${e}:${i + 1}`);
    });
  }
  assert.deepEqual(plain, []);
});

test('a .git pointer is read as git reads it, in one pass: `gitdir: ` at the start, only the line ends taken off', () => {
  assert.equal(gitPointerIn('gitdir: ../.git/modules/m\r\n'), '../.git/modules/m');
  assert.equal(gitPointerIn('gitdir: /repo/.git/worktrees/x \n'), '/repo/.git/worktrees/x ', 'the space belongs to the name');
  for (const none of ['', 'gitdir:', 'gitdir: \n', ' gitdir: x', 'gitdir:\tx', 'ref: x\ngitdir: y']) assert.equal(gitPointerIn(none), null, JSON.stringify(none));
  const started = performance.now();
  gitPointerIn(`gitdir: x${' '.repeat(200_000)}y`);
  gitPointerIn(`gitdir: x${'\n'.repeat(100_000)}y`);
  assert.ok(performance.now() - started < 1000, `${Math.round(performance.now() - started)} ms`);
});

test('a worktree is known by the link back from its git folder: a `.git` that names the git folder of another one leads nowhere', async () => {
  const base = realpathSync(tmpDir('worca-regular-'));
  const entry = join(base, 'entry');
  for (const name of ['own', 'other', 'entry']) mkdirSync(join(base, name));
  for (const name of ['own', 'other']) writeFileSync(join(base, name, '.git'), `gitdir: ${entry}\n`);
  writeFileSync(join(entry, 'gitdir'), `${join(base, 'own', '.git')}\n`);
  const entryOf = (name) => worktreeEntryOf({ path: join(base, name), at: (file) => join(base, name, file) });
  assert.deepEqual([await entryOf('own'), await entryOf('other')], [entry, null]);
});

test('with a root, what counts is where the opened file is: a folder swapped for a link only while it is opened leads nowhere', POSIX, async () => {
  const base = realpathSync(tmpDir('worca-regular-'));
  const [root, vault, out] = [join(base, 'project'), join(base, 'vault'), join(base, 'copy')];
  mkdirSync(join(root, 'docs'), { recursive: true });
  mkdirSync(vault);
  writeFileSync(join(root, 'docs', 'a.md'), 'IN');
  writeFileSync(join(vault, 'a.md'), 'SECRET');
  symlinkSync('docs/a.md', join(root, 'link.md'));
  symlinkSync(join(vault, 'a.md'), join(root, 'out.md'));
  const file = join(root, 'docs', 'a.md');
  const code = (fn) => Promise.resolve().then(fn).then(() => 'read', (err) => err.code);
  assert.equal(await readRegularText(file, { root }), 'IN');
  assert.equal(await readRegularText(join(root, 'link.md'), { root, follow: true }), 'IN', 'a link that stays in the folder');
  assert.equal(await code(() => readRegularText(join(root, 'out.md'), { root, follow: true })), 'EOUTSIDE');
  assert.equal(await code(() => readRegularTextSync(join(root, 'out.md'), { root, follow: true })), 'EOUTSIDE');
  assert.equal(await code(() => readRegularText(file, { root: '' })), 'EOUTSIDE', 'no folder holds nothing');
  assert.equal(await code(() => readRegularText(file, { root: join(root, 'doc') })), 'EOUTSIDE', 'a name that only starts the same');
  const { result, flips } = await swappedWhileOpened({ folder: join(root, 'docs'), target: vault }, async () => [
    await readRegularText(file), await code(() => readRegularText(file, { root })), await code(() => readRegularTextSync(file, { root })),
    await code(() => copyRegularFile(file, out, { root })), await code(() => openFolderIn(root, join(root, 'docs'))),
  ]);
  assert.deepEqual(result, ['SECRET', 'EOUTSIDE', 'EOUTSIDE', 'EOUTSIDE', 'EOUTSIDE'], 'without a root the swap is read, so the rows prove something');
  assert.equal(flips, 5);
  assert.equal(existsSync(out), false);
});
