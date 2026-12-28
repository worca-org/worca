import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { rmSync, existsSync, readlinkSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { extractTarGz, ARCHIVE_LIMITS } from '../src/core/git-free/archive.mjs';
import { tarGz } from './helpers/tar-writer.mjs';
import { tmpDir } from './helpers/tmp.mjs';

const roots = [];
after(() => { for (const r of roots) rmSync(r, { recursive: true, force: true }); });
const fresh = () => { const d = tmpDir('worca-gf-arch-'); roots.push(d); return d; };
const TOP = 'acme-tools-abc1234';

test('a path that leaves the folder is never written: .., absolute, backslash, drive letter', async () => {
  const dest = fresh();
  const r = await extractTarGz(tarGz([
    { path: `${TOP}/../gf-escape.txt`, body: 'x' },
    { path: '/etc/gf-abs.txt', body: 'x' },
    { path: `${TOP}/a\\..\\..\\gf-bs.txt`, body: 'x' },
    { path: `${TOP}/C:gf-drive.txt`, body: 'x' },
    { path: `${TOP}/ok.txt`, body: 'ok' },
  ]), dest);
  assert.deepEqual(readdirSync(dest), ['ok.txt']);
  assert.equal(existsSync(join(dest, '..', 'gf-escape.txt')), false);
  assert.deepEqual(r.skipped.map((s) => s.why), ['unsafe', 'unsafe', 'unsafe', 'unsafe']);
});

test('a symlink whose target leaves the folder is never written (absolute, drive, .. past the root, backslashes); one inside it is', { skip: process.platform === 'win32' ? 'creating symlinks needs a privilege on Windows' : false }, async () => {
  const dest = fresh();
  const r = await extractTarGz(tarGz([
    { path: `${TOP}/README.md`, body: 'r' },
    { path: `${TOP}/docs/`, type: '5' },
    { path: `${TOP}/docs/in`, type: '2', linkpath: '../README.md' },
    { path: `${TOP}/docs/up`, type: '2', linkpath: '../../outside' },
    { path: `${TOP}/abs`, type: '2', linkpath: '/etc/hosts' },
    { path: `${TOP}/drive`, type: '2', linkpath: 'C:/x' },
    { path: `${TOP}/bs`, type: '2', linkpath: '..\\x' },
    { path: `${TOP}/loop`, type: '2', linkpath: 'docs/../../x' },
  ]), dest);
  assert.equal(readlinkSync(join(dest, 'docs', 'in')), '../README.md');
  assert.deepEqual(readdirSync(dest).sort(), ['README.md', 'docs']);
  assert.deepEqual(r.skipped, ['docs/up', 'abs', 'drive', 'bs', 'loop'].map((p) => ({ path: `${TOP}/${p}`, why: 'escaping-link' })));
  const sub = fresh();
  const s2 = await extractTarGz(tarGz([
    { path: `${TOP}/skills/a/SKILL.md`, body: 's' },
    { path: `${TOP}/skills/a/ok`, type: '2', linkpath: 'SKILL.md' },
    { path: `${TOP}/skills/a/out`, type: '2', linkpath: '../b/SKILL.md' },
  ]), sub, { stripPrefix: 'skills/a' });
  assert.deepEqual([readdirSync(sub).sort(), s2.skipped], [['SKILL.md', 'ok'], [{ path: `${TOP}/skills/a/out`, why: 'escaping-link' }]]);
});

test('caps: total bytes, entries, one file, and the compressed download', async () => {
  const big = tarGz([{ path: `${TOP}/a`, body: 'x'.repeat(10) }, { path: `${TOP}/b`, body: 'y'.repeat(10) }]);
  await assert.rejects(extractTarGz(big, fresh(), { limits: { ...ARCHIVE_LIMITS, extractBytes: 15 } }), { code: 'TOO_LARGE', limit: 'extractBytes' });
  await assert.rejects(extractTarGz(big, fresh(), { limits: { ...ARCHIVE_LIMITS, entries: 1 } }), { code: 'TOO_LARGE', limit: 'entries' });
  await assert.rejects(extractTarGz(big, fresh(), { limits: { ...ARCHIVE_LIMITS, fileBytes: 9 } }), { code: 'TOO_LARGE', limit: 'fileBytes' });
  await assert.rejects(extractTarGz(Readable.from([big]), fresh(), { limits: { ...ARCHIVE_LIMITS, downloadBytes: big.length - 1 } }),
    { code: 'TOO_LARGE', limit: 'downloadBytes' });
});

