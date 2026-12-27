import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, mkdirSync, symlinkSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseDriveMounts, worcaSide, sideContext, folderSide, linkedFolderSide } from '../src/core/wsl-side.mjs';

const MOUNTS = [
  'C:\\134 /mnt/c 9p rw,noatime,aname=drvfs;path=C:\;uid=1000,cache=5 0 0',
  'D: /mnt/d drvfs rw,noatime 0 0',
  'tmpfs /mnt/wsl tmpfs rw 0 0',
  'none /mnt/wslg/distro 9p rw,aname=drvfs 0 0',
  'drivers /usr/lib/wsl/drivers 9p ro,aname=drivers;path=C:\\Windows 0 0',
  'E: /mnt/my\\040drive drvfs rw 0 0',
  'garbage',
].join('\n');
const wslEnv = { WSL_DISTRO_NAME: 'Ubuntu-secret-name' };
const reader = (map) => async (p) => { if (p in map) return map[p]; throw new Error('ENOENT'); };

test('parseDriveMounts keeps drvfs and 9p aname=drvfs, decodes escapes, skips /mnt/wsl, wslg, drivers and junk', () => {
  assert.deepEqual(parseDriveMounts(MOUNTS), ['/mnt/c', '/mnt/d', '/mnt/my drive']);
  assert.deepEqual(parseDriveMounts(null), []);
});

test('parseDriveMounts counts virtiofs with a drvfs source and skips other virtiofs', () => {
  const text = ['drvfs:C:\\ /mnt/c virtiofs rw 0 0', 'myshare /data virtiofs rw 0 0', 'drvfs /mnt/wsl/x virtiofs rw 0 0'].join('\n');
  assert.deepEqual(parseDriveMounts(text), ['/mnt/c']);
});

test('a drive mounted under a changed folder counts', () => {
  const drives = parseDriveMounts('C: /win/c/ drvfs rw 0 0');
  assert.deepEqual(drives, ['/win/c']);
  assert.equal(folderSide('/win/c/x', { worcaIn: 'wsl', drives }), 'windows');
});

test('a project on /mnt/c is on the Windows drive', () => {
  const ctx = { worcaIn: 'wsl', drives: ['/mnt/c'] };
  assert.equal(folderSide('/mnt/c/src/shop-web', ctx), 'windows');
  assert.equal(folderSide('/mnt/c', ctx), 'windows');
  assert.equal(folderSide('/mnt/cx/a', ctx), null);
  assert.equal(folderSide('/home/me/dev', ctx), null);
  assert.equal(folderSide('/mnt/wsl/x', ctx), null);
  assert.equal(folderSide('/mnt/c/../home/x', ctx), null);
});

test('/mnt/wsl and /mnt/wslg are not Windows drives', () => {
  const ctx = { worcaIn: 'wsl', drives: parseDriveMounts(MOUNTS) };
  assert.equal(folderSide('/mnt/wsl/x', ctx), null);
  assert.equal(folderSide('/mnt/wslg/distro/x', ctx), null);
});

test('both \\\\wsl forms count in any letter case', () => {
  const ctx = { worcaIn: 'windows', drives: [] };
  for (const p of ['\\\\wsl$\\Ubuntu\\home\\me', '\\\\WSL.LOCALHOST\\Ubuntu\\x', '//wsl.localhost/Ubuntu/x', '//WSL$/Ubuntu']) assert.equal(folderSide(p, ctx), 'wsl', p);
});

test('Windows without WSL paths reports nothing', () => {
  assert.equal(folderSide('C:\\src\\shop', { worcaIn: 'windows', drives: [] }), null);
  assert.equal(folderSide('\\\\server\\share\\x', { worcaIn: 'windows', drives: [] }), null);
});

test('folderSide is null for no context or a bad path', () => {
  assert.equal(folderSide('/mnt/c/x', null), null);
  assert.equal(folderSide('', { worcaIn: 'wsl', drives: ['/mnt/c'] }), null);
  assert.equal(folderSide(42, { worcaIn: 'wsl', drives: ['/mnt/c'] }), null);
});

test('worcaSide: win32 is windows, WSL env names plus linux is wsl, else null', async () => {
  assert.equal(await worcaSide({ platform: 'win32', env: {} }), 'windows');
  assert.equal(await worcaSide({ platform: 'linux', env: wslEnv, readImpl: reader({}) }), 'wsl');
  assert.equal(await worcaSide({ platform: 'linux', env: { WSL_INTEROP: '/run/WSL/1_interop' }, readImpl: reader({}) }), 'wsl');
  assert.equal(await worcaSide({ platform: 'darwin', env: wslEnv, readImpl: reader({}) }), null);
  assert.equal(await worcaSide({ platform: 'linux', env: { WSL_DISTRO_NAME: '  ' }, readImpl: reader({}) }), null);
});

test('a container on a WSL2 kernel is not WSL', async () => {
  const readImpl = reader({ '/proc/version': 'Linux version 5.15 microsoft-standard-WSL2', '/proc/mounts': MOUNTS });
  assert.equal(await sideContext({ platform: 'linux', env: {}, readImpl, hasDir: () => false }), null);
});

test('without WSL variables, a WSL kernel with /run/WSL is wsl', async () => {
  const readImpl = reader({ '/proc/version': 'Linux version 5.15 microsoft-standard-WSL2', '/proc/mounts': MOUNTS });
  const hasDir = (p) => p === '/run/WSL';
  assert.equal(await worcaSide({ platform: 'linux', env: {}, readImpl, hasDir }), 'wsl');
  assert.deepEqual(await sideContext({ platform: 'linux', env: {}, readImpl, hasDir }), { worcaIn: 'wsl', drives: ['/mnt/c', '/mnt/d', '/mnt/my drive'] });
});

test('a blank WSL_DISTRO_NAME on a WSL kernel without /run/WSL is not WSL, and a throwing hasDir counts as no', async () => {
  const readImpl = reader({ '/proc/version': 'Linux version 5.15 microsoft-standard-WSL2' });
  assert.equal(await worcaSide({ platform: 'linux', env: { WSL_DISTRO_NAME: ' ' }, readImpl, hasDir: () => false }), null);
  assert.equal(await worcaSide({ platform: 'linux', env: {}, readImpl, hasDir: () => { throw new Error('x'); } }), null);
});

test('plain Linux never looks for /run/WSL', async () => {
  let calls = 0;
  const readImpl = reader({ '/proc/version': 'Linux version 6.1 generic' });
  assert.equal(await worcaSide({ platform: 'linux', env: {}, readImpl, hasDir: () => { calls++; return true; } }), null);
  assert.equal(calls, 0);
});

test('plain Linux with its own /mnt/c reports nothing', async () => {
  const readImpl = reader({ '/proc/mounts': '/dev/sda1 /mnt/c ext4 rw 0 0' });
  assert.equal(await sideContext({ platform: 'linux', env: {}, readImpl }), null);
});

test('sideContext reads drives for wsl and none for windows; a read error gives no drives', async () => {
  assert.deepEqual(await sideContext({ platform: 'linux', env: wslEnv, readImpl: reader({ '/proc/mounts': MOUNTS }) }), { worcaIn: 'wsl', drives: ['/mnt/c', '/mnt/d', '/mnt/my drive'] });
  assert.deepEqual(await sideContext({ platform: 'linux', env: wslEnv, readImpl: reader({}) }), { worcaIn: 'wsl', drives: [] });
  assert.deepEqual(await sideContext({ platform: 'win32', env: {} }), { worcaIn: 'windows', drives: [] });
});

test('only /proc/mounts is read', async () => {
  const seen = [];
  const readImpl = async (p) => { seen.push(p); return p === '/proc/mounts' ? MOUNTS : ''; };
  const ctx = await sideContext({ platform: 'linux', env: wslEnv, readImpl });
  folderSide('/mnt/c/a', ctx);
  assert.deepEqual(seen, ['/proc/mounts']);
});

test('env values never reach the result', async () => {
  const ctx = await sideContext({ platform: 'linux', env: wslEnv, readImpl: reader({ '/proc/mounts': MOUNTS }) });
  assert.ok(!JSON.stringify(ctx).includes('secret-name'));
});

test('docs: the Windows and WSL section exists and names no timing', () => {
  const doc = readFileSync(new URL('../docs/choose-a-setup.md', import.meta.url), 'utf8');
  const at = doc.indexOf('## Windows and WSL');
  assert.ok(at >= 0);
  const section = doc.slice(at).split(/\n## /)[0];
  assert.ok(!/\d\s?(s|seconds|%)\b/i.test(section));
});

const ctxOf = (drives) => ({ worcaIn: 'wsl', drives });
const linkEnv = () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'wsl-link-')));
  const drive = join(root, 'mnt', 'c');
  mkdirSync(join(drive, 'src', 'shop'), { recursive: true });
  mkdirSync(join(root, 'home', 'src'), { recursive: true });
  return { root, drive, home: join(root, 'home'), ctx: ctxOf([drive]) };
};

test('a folder linking to a drive is on the Windows drive', () => {
  const { root, drive, home, ctx } = linkEnv();
  symlinkSync(join(drive, 'src', 'shop'), join(home, 'src', 'abs'));
  symlinkSync(join('..', '..', 'mnt', 'c', 'src', 'shop'), join(home, 'src', 'rel'));
  symlinkSync(join(drive, 'src'), join(home, 'parent'));
  symlinkSync(join(home, 'src', 'abs'), join(home, 'chain'));
  assert.equal(linkedFolderSide(join(home, 'src', 'abs'), ctx), 'windows');
  assert.equal(linkedFolderSide(join(home, 'src', 'rel'), ctx), 'windows');
  assert.equal(linkedFolderSide(join(home, 'parent', 'shop'), ctx), 'windows');
  assert.equal(linkedFolderSide(join(home, 'chain'), ctx), 'windows');
  assert.equal(linkedFolderSide(join(home, 'src'), ctx), null);
  assert.equal(linkedFolderSide(join(drive, 'src'), ctx), 'windows');
  assert.ok(root);
});

test('following links never touches a path under a drive', () => {
  const ctx = ctxOf(['/mnt/c']);
  const seen = [];
  const lstat = (p) => { seen.push(p); return { isSymbolicLink: () => p === '/home/u/shop' }; };
  const readlink = (p) => { seen.push(p); return '/mnt/c/src/shop'; };
  assert.equal(linkedFolderSide('/home/u/shop', ctx, { lstat, readlink }), 'windows');
  assert.ok(seen.length > 0);
  assert.ok(seen.every((p) => p !== '/mnt/c' && !p.startsWith('/mnt/c/')), seen.join());
  seen.length = 0;
  assert.equal(linkedFolderSide('/mnt/c/src', ctx, { lstat, readlink }), 'windows');
  assert.deepEqual(seen, []);
});

test('a link loop or a dangling link gives null', () => {
  const { home, ctx } = linkEnv();
  symlinkSync(join(home, 'b'), join(home, 'a'));
  symlinkSync(join(home, 'a'), join(home, 'b'));
  symlinkSync(join(home, 'missing'), join(home, 'dangling'));
  assert.equal(linkedFolderSide(join(home, 'a'), ctx), null);
  assert.equal(linkedFolderSide(join(home, 'dangling'), ctx), null);
  assert.equal(linkedFolderSide(join(home, 'nothing', 'here'), ctx), null);
});

test('linkedFolderSide on Windows and without a context keeps the string match', () => {
  const win = { worcaIn: 'windows', drives: [] };
  assert.equal(linkedFolderSide('\\\\wsl$\\Ubuntu\\home', win), 'wsl');
  assert.equal(linkedFolderSide('C:\\x', win), null);
  assert.equal(linkedFolderSide('/mnt/c/x', null), null);
  assert.equal(linkedFolderSide('relative', ctxOf(['/mnt/c'])), null);
});
