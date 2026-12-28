import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pageAttachments } from '../extension/src/page-context.mjs';

const dec = (b64) => Buffer.from(b64, 'base64').toString('utf8');
test('URL + title + selection always; page text only when toggled on', () => {
  const ctx = { url: 'http://fixture.test/page.html', title: 'Rate limits — ACME docs', selection: 'token bucket', text: '# Rate limits\n\nBody' };
  const off = pageAttachments(ctx, { withText: false });
  assert.deepEqual(off.map((a) => a.name), ['page-context.md']);
  const md = dec(off[0].dataBase64);
  assert.match(md, /url: http:\/\/fixture\.test\/page\.html/);
  assert.match(md, /token bucket/);
  assert.deepEqual(pageAttachments(ctx, { withText: true }).map((a) => a.name), ['page-context.md', 'page-text.md']);
});

