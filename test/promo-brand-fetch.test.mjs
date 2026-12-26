// test/promo-brand-fetch.test.mjs
// promoBrandFetch: the brand agent reads local copies only. What is fetched, from where, how much, and what is refused.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync, existsSync, symlinkSync, truncateSync } from 'node:fs';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { tmpDir } from './helpers/tmp.mjs';
import promoBrandFetch, { sniffKind, referenceLines, resolveLocal, fetchRef, MAX_FILE_BYTES } from '../scripts/promo-brand-fetch.mjs';

const scratch = tmpDir('worca-brand-fetch-');
let seq = 0;
const PDF = Buffer.concat([Buffer.from('%PDF-1.7\n'), Buffer.alloc(64, 0x20)]);
const PNG = Buffer.concat([Buffer.from([0x89]), Buffer.from('PNG\r\n\x1a\n'), Buffer.alloc(32)]);

function apiFor(values) {
  const dir = join(scratch, `p${++seq}`);
  mkdirSync(join(dir, 'extras'), { recursive: true });
  const answers = join(dir, 'promo-setup.json');
  writeFileSync(answers, JSON.stringify({ form: 'promo-setup', version: 1, values }));
  return { dir, api: { inputs: { answers: { type: 'json', path: answers } }, outputs: { refs: { type: 'json', path: join(dir, 'promo-brand-refs.json') } },
    ctx: { pipelineDir: dir, cwd: dir }, log: () => {} } };
}
/** A transport answering from a URL → {status, headers, body} table, recording every request. */
function fakeTransport(table) {
  const calls = [];
  const transport = async ({ url }) => {
    calls.push(String(url));
    const r = table[String(url)];
    if (!r) throw Object.assign(new Error('ENOTFOUND'), { code: 'ENOTFOUND' });
    return { status: r.status ?? 200, headers: r.headers || {}, body: Readable.from([r.body ?? Buffer.alloc(0)]), destroy: () => {} };
  };
  return { transport, calls };
}
const GUIDE = 'My brand guide or reference';
const refsOf = (dir) => JSON.parse(readFileSync(join(dir, 'promo-brand-refs.json'), 'utf8'));

test('creative freedom fetches nothing and writes an empty list', async () => {
  const { dir, api } = apiFor({ brand: 'Creative freedom', brandReference: 'https://acme.example/guide.pdf' });
  const t = fakeTransport({});
  const r = await promoBrandFetch(api, { transport: t.transport });
  assert.equal(t.calls.length, 0);
  assert.deepEqual(refsOf(dir).refs, []);
  assert.match(r.summary, /creative freedom/);
});

test('an https PDF is saved under promo/brand/; an http link and a non-guide type are refused', async () => {
  const { dir, api } = apiFor({ brand: GUIDE, brandReference: 'https://acme.example/brand/guide.pdf\nhttp://acme.example/x.pdf\nhttps://acme.example/tool.exe' });
  const t = fakeTransport({
    'https://acme.example/brand/guide.pdf': { headers: { 'content-type': 'application/pdf' }, body: PDF },
    'https://acme.example/tool.exe': { headers: { 'content-type': 'application/octet-stream' }, body: Buffer.from([0x4d, 0x5a, 0, 0]) },
  });
  await promoBrandFetch(api, { transport: t.transport, tools: { ffmpeg: null, chrome: null, contactSheet: null } });
  const doc = refsOf(dir);
  assert.equal(doc.refs[0].kind, 'pdf');
  assert.equal(doc.refs[0].file, 'promo/brand/ref-1-guide.pdf');
  assert.ok(existsSync(join(dir, 'promo', 'brand', 'ref-1-guide.pdf')));
  assert.match(doc.refs[1].error, /only https/);
  assert.match(doc.refs[2].error, /not a guide or reference file/);
  assert.deepEqual(t.calls, ['https://acme.example/brand/guide.pdf', 'https://acme.example/tool.exe']);
});

test('a storage link with no real type is judged by its extension and its bytes', async () => {
  const { dir, api } = apiFor({ brand: GUIDE, brandReference: 'https://files.example/b/guide.pdf?sig=1\nhttps://files.example/b/run.pdf' });
  const t = fakeTransport({
    'https://files.example/b/guide.pdf?sig=1': { headers: { 'content-type': 'application/octet-stream' }, body: PDF },
    'https://files.example/b/run.pdf': { headers: { 'content-type': 'application/octet-stream' }, body: Buffer.from([0x4d, 0x5a, 0, 0]) },
  });
  await promoBrandFetch(api, { transport: t.transport });
  const doc = refsOf(dir);
  assert.equal(doc.refs[0].file, 'promo/brand/ref-1-guide.pdf');
  assert.match(doc.refs[1].error, /not a guide or reference file/);
});

test('a page is kept as text; a YouTube link only as its page text', async () => {
  const { dir, api } = apiFor({ brand: GUIDE, brandReference: 'https://acme.example/brand\nhttps://www.youtube.com/watch?v=abc' });
  const html = '<html><head><title>Acme brand</title></head><body><main><h1>Colours</h1><p>Teal #0FA3A3</p></main></body></html>';
  const t = fakeTransport({
    'https://acme.example/brand': { headers: { 'content-type': 'text/html; charset=utf-8' }, body: Buffer.from(html) },
    'https://www.youtube.com/watch?v=abc': { headers: { 'content-type': 'text/html' }, body: Buffer.from('<title>Acme launch</title><p>Launch film</p>') },
  });
  await promoBrandFetch(api, { transport: t.transport });
  const doc = refsOf(dir);
  assert.equal(doc.refs[0].kind, 'page');
  assert.match(readFileSync(join(dir, ...doc.refs[0].file.split('/')), 'utf8'), /Teal #0FA3A3/);
  assert.equal(doc.refs[1].kind, 'video-link');
  assert.match(doc.refs[1].note, /kept as a link/);
});

test('size cap: a declared length over the cap is refused before reading; a redirect is re-checked', async () => {
  const t = fakeTransport({
    'https://acme.example/big.mp4': { headers: { 'content-type': 'video/mp4', 'content-length': String(MAX_FILE_BYTES + 1) }, body: Buffer.alloc(0) },
    'https://acme.example/moved': { status: 302, headers: { location: 'https://127.0.0.1/secret' } },
  });
  await assert.rejects(fetchRef('https://acme.example/big.mp4', { transport: t.transport }), /larger than 50 MB/);
  await assert.rejects(fetchRef('https://acme.example/moved', { transport: t.transport }), /redirect refused: IP-address URLs/);
});

test('the real lookup refuses a name that resolves to a private address', async () => {
  const { makeGuardedLookup, httpsTransport } = await import('../src/core/ask/web-fetch.mjs');
  const lookup = makeGuardedLookup((host, opts, cb) => cb(null, [{ address: '10.0.0.7', family: 4 }]));
  await assert.rejects(fetchRef('https://intranet.example/guide.pdf', { transport: httpsTransport, lookup }), /private or reserved/);
});

test('local references: an attached file by name, a typed path; a file of another type or a network path is refused', async () => {
  const { dir, api } = apiFor({ brand: GUIDE, brandReference: 'logo.png\n//server/share/guide.pdf\nnotes.bin' });
  writeFileSync(join(dir, 'extras', 'logo.png'), PNG);
  writeFileSync(join(dir, 'extras', 'notes.bin'), Buffer.from([0, 1, 2]));
  await promoBrandFetch(api, {});
  const doc = refsOf(dir);
  assert.equal(doc.refs[0].file, 'promo/brand/ref-1-logo.png');
  assert.match(doc.refs[1].error, /network path/);
  assert.match(doc.refs[2].error, /not a guide or reference file/);
  assert.equal(resolveLocal('//h/s', { pipelineDir: dir, cwd: dir }).error, 'a network path is never read');
  writeFileSync(join(dir, 'outside.md'), '# not attached\n');
  assert.match(resolveLocal('extras/../outside.md', { pipelineDir: dir, cwd: join(dir, 'extras') }).error, /no such file/, 'an attached name never climbs out of extras/');
});

test('bytes must match the claimed type; a body over the cap with no declared length is refused', async () => {
  const t = fakeTransport({
    'https://acme.example/fake.pdf': { headers: { 'content-type': 'application/pdf' }, body: Buffer.from([0x4d, 0x5a, 0, 0]) },
    'https://acme.example/long.pdf': { headers: { 'content-type': 'application/pdf' }, body: Buffer.concat([PDF, Buffer.alloc(64, 0x20)]) },
  });
  const { dir, api } = apiFor({ brand: GUIDE, brandReference: 'https://acme.example/fake.pdf' });
  await promoBrandFetch(api, { transport: t.transport });
  assert.match(refsOf(dir).refs[0].error, /not a guide or reference file/);
  await assert.rejects(fetchRef('https://acme.example/long.pdf', { transport: t.transport, maxBytes: 32 }), /larger than/);
});

test('local files: bytes that do not match the extension, a file over the cap, a link to another type or into a hidden home folder are refused', async () => {
  const { dir, api } = apiFor({ brand: GUIDE, brandReference: 'fake.png\nbig.pdf\nlink.md\nkey.md' });
  writeFileSync(join(dir, 'extras', 'fake.png'), Buffer.from('not a png at all'));
  writeFileSync(join(dir, 'extras', 'big.pdf'), PDF);
  truncateSync(join(dir, 'extras', 'big.pdf'), MAX_FILE_BYTES + 1);
  const home = mkdtempSync(join(scratch, 'home-'));
  mkdirSync(join(home, '.aws'), { recursive: true });
  writeFileSync(join(home, '.aws', 'credentials'), '[default]\naws_secret_access_key = x\n');
  writeFileSync(join(home, '.aws', 'notes.md'), '# secret notes\n');
  symlinkSync(join(home, '.aws', 'credentials'), join(dir, 'extras', 'link.md'));
  symlinkSync(join(home, '.aws', 'notes.md'), join(dir, 'extras', 'key.md'));
  await promoBrandFetch(api, {});
  const doc = refsOf(dir);
  assert.match(doc.refs[0].error, /not a guide or reference file/);
  assert.match(doc.refs[1].error, /larger than 50 MB/);
  assert.match(doc.refs[2].error, /another type/);
  assert.equal(resolveLocal('key.md', { pipelineDir: dir, cwd: dir, home }).error, 'a file in a hidden folder of the home (such as ~/.ssh or ~/.aws) is never read');
  assert.equal(resolveLocal('~/.aws/notes.md', { pipelineDir: dir, cwd: dir, home }).error, 'a file in a hidden folder of the home (such as ~/.ssh or ~/.aws) is never read');
  assert.equal(existsSync(join(dir, 'promo', 'brand', 'ref-3-credentials.md')), false);
});

test('a file that looks like a credential is never copied, in the project or attached', async () => {
  const { dir, api } = apiFor({ brand: GUIDE, brandReference: '.env.md\nsecrets/keys.txt\nextras/.env.txt\nbrand.md' });
  writeFileSync(join(dir, '.env.md'), 'API_KEY=x\n');
  mkdirSync(join(dir, 'secrets'), { recursive: true });
  writeFileSync(join(dir, 'secrets', 'keys.txt'), 'k\n');
  writeFileSync(join(dir, 'extras', '.env.txt'), 'API_KEY=x\n');
  writeFileSync(join(dir, 'brand.md'), '# Brand\nTeal\n');
  await promoBrandFetch(api, {});
  const doc = refsOf(dir);
  for (const i of [0, 1, 2]) assert.match(doc.refs[i].error, /a credential file is never read/, doc.refs[i].given);
  assert.equal(doc.refs[3].file, 'promo/brand/ref-4-brand.md', 'a plain guide in the project is still copied');
});

test('sniffKind and referenceLines', () => {
  assert.equal(sniffKind(PDF), 'pdf');
  assert.equal(sniffKind(PNG), 'image');
  assert.equal(sniffKind(Buffer.from([0, 0, 0, 0x18, 0x66, 0x74, 0x79, 0x70])), 'video');
  assert.equal(sniffKind(Buffer.from('# Brand\n')), 'text');
  assert.deepEqual(referenceLines(' a.pdf \n\nhttps://x.example/y, https://z.example/w\n1\n2\n3\n4'), ['a.pdf', 'https://x.example/y', 'https://z.example/w', '1', '2']);
});

test('a presigned storage link is refused with a line that says to attach the file', async () => {
  const token = 'X-Amz-Signature=' + 'a1b2c3d4'.repeat(40);
  await assert.rejects(fetchRef(`https://bucket.example/guide.pdf?${token}`, { transport: fakeTransport({}).transport }),
    { message: 'this link carries a long token; download the file and attach it instead' });
  const { dir, api } = apiFor({ brand: GUIDE, brandReference: `https://bucket.example/guide.pdf?${token}` });
  const r = await promoBrandFetch(api, { transport: fakeTransport({}).transport });
  assert.equal(refsOf(dir).refs[0].error, 'this link carries a long token; download the file and attach it instead');
  assert.doesNotMatch(r.summary, /\u2014/);
});

test('a host that cannot be reached is worded as a refusal line, not a raw error code', async () => {
  const { dir, api } = apiFor({ brand: GUIDE, brandReference: 'https://gone.example/guide.pdf' });
  await promoBrandFetch(api, { transport: fakeTransport({}).transport });
  assert.equal(refsOf(dir).refs[0].error, 'gone.example could not be reached (ENOTFOUND)');
});

test('a home folder whose name only starts with two dots is inside the home: its hidden subfolders stay refused', () => {
  const home = mkdtempSync(join(scratch, 'home-'));
  const dir = mkdtempSync(join(scratch, 'run-'));
  mkdirSync(join(home, '..x', '.aws'), { recursive: true });
  writeFileSync(join(home, '..x', '.aws', 'notes.md'), '# secret notes\n');
  assert.equal(resolveLocal('~/..x/.aws/notes.md', { pipelineDir: dir, cwd: dir, home }).error,
    'a file in a hidden folder of the home (such as ~/.ssh or ~/.aws) is never read');
});

test('summaries carry no em dash', async () => {
  for (const values of [{ brand: 'Creative freedom' }, { brand: GUIDE, brandReference: '' }]) {
    const { api } = apiFor(values);
    const r = await promoBrandFetch(api, {});
    assert.doesNotMatch(r.summary, /\u2014/, r.summary);
  }
});
