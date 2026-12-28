import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, rmSync } from 'node:fs';
import { officePdf } from '../src/core/office-preview.mjs';
import { makeFakeSoffice } from './helpers/fake-soffice.mjs';
import { tmpDir } from './helpers/tmp.mjs';

const posix = process.platform !== 'win32';
const fake = posix ? makeFakeSoffice() : null;
const cacheDir = tmpDir('worca-office-cache-');
after(() => { fake?.cleanup(); rmSync(cacheDir, { recursive: true, force: true }); });
const doc = (s) => Buffer.from(`PK\u0003\u0004 ${s}`);

test('converts through soffice into the cache by content hash; the same bytes never convert twice', { skip: !posix }, async () => {
  fake.mode(null);
  const before = fake.calls();
  const a = await officePdf(doc('one'), 'Quarterly Report.docx', { bin: fake.bin, cacheDir });
  assert.equal(a.cached, false);
  assert.match(readFileSync(a.path, 'utf8'), /^%PDF/);
  const b = await officePdf(doc('one'), 'renamed.docx', { bin: fake.bin, cacheDir });
  assert.deepEqual([b.cached, b.path], [true, a.path]);
  assert.equal(fake.calls() - before, 1);
  assert.deepEqual(readdirSync(cacheDir).filter((n) => n.startsWith('job-')), [], 'no job folder is left behind');
  const c = await officePdf(doc('one'), 'x.docx', { bin: null, cacheDir });
  assert.equal(c.cached, true, 'a cached PDF still previews after LibreOffice is gone');
});

test('soffice runs with the scrubbed env: a secret in the server\'s env never reaches it', { skip: !posix }, async () => {
  fake.mode(null);
  process.env.WORCA_OFFICE_TEST_SECRET = 'sk-not-for-soffice';
  try {
    await officePdf(doc('env'), 'e.docx', { bin: fake.bin, cacheDir });
  } finally { delete process.env.WORCA_OFFICE_TEST_SECRET; }
  const names = fake.envNames();
  assert.ok(names.includes('PATH'), 'the fake recorded its env');
  assert.equal(names.includes('WORCA_OFFICE_TEST_SECRET'), false);
});

