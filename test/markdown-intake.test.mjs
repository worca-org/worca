// test/markdown-intake.test.mjs — the pure helpers behind adding a .md file to "Describe it" (ui/public/markdown-intake.mjs).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isMarkdownName, decodeMarkdown, appendMarkdown, MAX_DESCRIPTION } from '../ui/public/markdown-intake.mjs';
import { LIMITS } from '../src/core/requirements/spec.mjs';

const bytes = (s) => new TextEncoder().encode(s);

test('MAX_DESCRIPTION is the server limit', () => {
  assert.equal(MAX_DESCRIPTION, LIMITS.description);
});

test('a file is Markdown when its name ends .md, in any case', () => {
  for (const n of ['a.md', 'A.MD', 'notes.Md', 'x.y.md']) assert.equal(isMarkdownName(n), true, n);
  for (const n of ['a.markdown', 'a.md.txt', 'md', '.mdx', 'a.txt', '', null, undefined]) assert.equal(isMarkdownName(n), false, String(n));
});

test('decodeMarkdown: UTF-8 text with a BOM dropped and CRLF as LF; bad bytes and a NUL are binary', () => {
  assert.deepEqual(decodeMarkdown(bytes('héllo\r\nwörld\rend')), { ok: true, text: 'héllo\nwörld\nend' });
  assert.deepEqual(decodeMarkdown(new Uint8Array([0xef, 0xbb, 0xbf, 0x68, 0x69])), { ok: true, text: 'hi' }, 'BOM');
  assert.deepEqual(decodeMarkdown(new Uint8Array([0x68, 0xff, 0xfe, 0x69])), { ok: false, reason: 'binary' }, 'not UTF-8');
  assert.deepEqual(decodeMarkdown(bytes('a\u0000b')), { ok: false, reason: 'binary' }, 'NUL');
  assert.deepEqual(decodeMarkdown(new ArrayBuffer(0)), { ok: true, text: '' });
});

test('appendMarkdown: an empty box starts with the heading; the text above stays an exact prefix; one blank line separates blocks', () => {
  assert.equal(appendMarkdown('', 'spec.md', 'Body\n'), '# spec.md\n\nBody\n');
  for (const cur of ['typed', 'typed\n', 'typed\n\n', 'typed\n\n\n', 'typed  ', 'typed\r\n']) {
    const out = appendMarkdown(cur, 'spec.md', '  Body  \n\n');
    assert.ok(out.startsWith(cur), `prefix: ${JSON.stringify(cur)}`);
    assert.match(out.slice(cur.length), /^\n{0,2}# spec\.md\n\nBody\n$/);
    assert.ok(/\n\n# spec\.md\n/.test(out) || out.startsWith('# spec.md'), `blank line before the heading: ${JSON.stringify(out)}`);
  }
  assert.equal(appendMarkdown('typed', 'a b.md', 'x'), 'typed\n\n# a b.md\n\nx\n');
  assert.equal(appendMarkdown('typed\n', 'a.md', 'x'), 'typed\n\n# a.md\n\nx\n');
  assert.equal(appendMarkdown('typed\n\n', 'a.md', 'x'), 'typed\n\n# a.md\n\nx\n');
});

test('several files go in the order given, each under its own heading', () => {
  let box = 'Typed first.';
  for (const [n, t] of [['one.md', '1'], ['two.md', '2'], ['three.md', '3']]) box = appendMarkdown(box, n, t);
  assert.equal(box, 'Typed first.\n\n# one.md\n\n1\n\n# two.md\n\n2\n\n# three.md\n\n3\n');
});

test('the 20,000 limit is measured on the combined, trimmed result', () => {
  const near = 'a'.repeat(MAX_DESCRIPTION - 20);
  assert.equal(appendMarkdown(near, 'x.md', 'short').trim().length <= MAX_DESCRIPTION, true);
  assert.equal(appendMarkdown(near, 'x.md', 'b'.repeat(40)).trim().length > MAX_DESCRIPTION, true);
  assert.equal(appendMarkdown('', 'x.md', 'c'.repeat(MAX_DESCRIPTION)).trim().length > MAX_DESCRIPTION, true, 'the heading counts');
});
