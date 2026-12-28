import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { validateAttachmentUploads } from '../src/core/attachment-upload.mjs';

const b64 = (x) => Buffer.from(x).toString('base64');
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
const PDF = Buffer.from('%PDF-1.7\nhello\n');
const ASK = { maxFiles: 8, maxBytesPerFile: 1000, maxBytesPerBinaryFile: 1000, maxBytesTotal: 1500 };
const up = (name, data) => ({ name, dataBase64: b64(data) });
const no = (list, o = ASK) => { const r = validateAttachmentUploads(list, o); assert.equal(r.ok, false, JSON.stringify(r)); return r.status; };

test("every allowed type passes with Ask's kinds, the body and a sha256 of the uploaded bytes", () => {
  const r = validateAttachmentUploads([up('a.md', '# hi'), up('b.csv', 'x,y'), up('c.png', PNG), up('d.pdf', PDF), up('e.HTML', '<p>'),
    up('f.xml', '<a/>')], ASK);
  assert.equal(r.ok, true);
  assert.deepEqual(r.files.map((f) => [f.name, f.kind, f.mime, f.bytes]), [['a.md', 'text', 'text/markdown', 4], ['b.csv', 'text', 'text/csv', 3],
    ['c.png', 'image', 'image/png', 12], ['d.pdf', 'binary', 'application/pdf', PDF.length], ['e.HTML', 'text', 'text/html', 3],
    ['f.xml', 'text', 'application/xml', 4]]);
  assert.equal(r.files[5].text, '<a/>');
  assert.equal(r.files[0].text, '# hi');
  assert.ok(r.files.every((f) => Buffer.isBuffer(f.data)));
  assert.equal(r.files[2].sha256, createHash('sha256').update(PNG).digest('hex'));
});

test("no list, too many, empty, one over its limit, all over the limit, and a kind the engine cannot take are refused", () => {
  assert.equal(no('x'), 400);
  assert.equal(no(Array.from({ length: 9 }, (_, i) => up(`${i}.md`, 'x'))), 400);
  assert.equal(no([{ name: 'a.md', dataBase64: '' }]), 400);
  assert.equal(no([up('a.md', 'x'.repeat(1001))]), 413);
  assert.equal(no([up('a.md', 'x'.repeat(800)), up('b.md', 'y'.repeat(800))]), 413);
  const codex = { ...ASK, refuse: (cls, name) => (cls.mime === 'application/pdf' ? `PDFs need a Claude chat: ${name}` : null) };
  assert.equal(no([up('a.pdf', PDF)], codex), 400);
});

const ZIP = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0, 0, 0, 0x01]);
const shape = (r) => r.files.map((f) => [f.name, f.kind, f.mime]);

test('an upload never stores a renderable mime', () => {
  const r = validateAttachmentUploads([up('a.svg', '<svg onload=1/>'), up('b.svg', ZIP), up('c.mp4', ZIP), up('d.html', '<p>')], ASK);
  assert.deepEqual(shape(r), [['a.svg', 'text', 'text/plain'], ['b.svg', 'binary', 'application/octet-stream'],
    ['c.mp4', 'binary', 'application/octet-stream'], ['d.html', 'text', 'text/html']]);
});
