import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { extrasNameKey, extrasUploadName, uniqueExtrasNames, addedExtrasName } from '../src/shared/extras-names.mjs';

const bytes = (s) => new TextEncoder().encode(s).length;
const strict = new TextDecoder('utf-8', { fatal: true });

test('NFC and NFD forms of one name are one name; the first keeps its own form', () => {
  const nfc = 'café.md';
  const nfd = 'café.md';
  const out = uniqueExtrasNames([nfd, nfc]);
  assert.equal(out[0], nfd);
  assert.equal(out[1], 'café-2.md');
});

test('trailing dots and spaces do not make a different name', () => {
  assert.deepEqual(uniqueExtrasNames(['notes.md', 'notes.md.', 'notes.md ']), ['notes.md', 'notes-2.md', 'notes-3.md']);
});

test('case is ignored', () => {
  assert.deepEqual(uniqueExtrasNames(['Notes.md', 'notes.md']), ['Notes.md', 'notes-2.md']);
  assert.equal(extrasNameKey('Notes.MD. '), 'notes.md');
});

test('a 255-byte ASCII name given twice stays within 255 bytes and keeps the suffix', () => {
  const name = `${'a'.repeat(252)}.md`.slice(0, 255);
  assert.equal(bytes(name), 255);
  const out = uniqueExtrasNames([name, name]);
  assert.equal(out[0], name);
  assert.ok(bytes(out[1]) <= 255);
  assert.ok(out[1].endsWith('-2.md'));
  assert.ok(out[1].startsWith('aaaa'));
});

test('multi-byte stems are cut on a character, never inside one', () => {
  const long = `${'日'.repeat(60)}${'😀'.repeat(15)}.md`;
  assert.ok(bytes(long) > 240 && bytes(long) <= 255);
  const out = uniqueExtrasNames([long, long]);
  assert.ok(bytes(out[1]) <= 255);
  assert.doesNotThrow(() => strict.decode(new TextEncoder().encode(out[1])));
  assert.ok(out[1].endsWith('-2.md'));
});

test('the cut never leaves a lone combining mark at the end of the stem', () => {
  const full = `${'e\u0301'.repeat(84)}.md`;
  assert.ok(bytes(full) <= 255);
  const out = uniqueExtrasNames([full, full]);
  const stem = out[1].slice(0, -'-2.md'.length);
  assert.ok(bytes(out[1]) <= 255);
  assert.ok(stem.endsWith('e\u0301'));
  assert.equal(stem.length % 2, 0);
});

test('an extension so long that suffix plus ext is over 255 bytes shortens the whole core', () => {
  const name = `a.${'x'.repeat(253)}`;
  assert.equal(bytes(name), 255);
  const out = uniqueExtrasNames([name, name]);
  assert.equal(out[0], name);
  assert.ok(bytes(out[1]) <= 255);
  assert.notEqual(extrasNameKey(out[1]), extrasNameKey(name));
});

test('a first name over 255 bytes is returned unchanged', () => {
  const name = `${'a'.repeat(300)}.md`;
  assert.deepEqual(uniqueExtrasNames([name]), [name]);
});

test('reserved names are never taken, and a generated name avoids later real names', () => {
  assert.deepEqual(uniqueExtrasNames(['a.md'], ['A.md']), ['a-2.md']);
  assert.deepEqual(uniqueExtrasNames(['a.md', 'a.md', 'a-2.md']), ['a.md', 'a-3.md', 'a-2.md']);
  assert.deepEqual(uniqueExtrasNames(['b.md'], ['a.md']), ['b.md']);
});

test('dotfiles are not split at index 0', () => {
  assert.deepEqual(uniqueExtrasNames(['.env', '.env']), ['.env', '.env-2']);
});

test('identity invariant', () => {
  const cases = [
    [['a.md', 'a.md', 'A.md', 'a-2.md'], ['a.md']],
    [['notes.md', 'notes.md.', 'x'], []],
    [[`${'a'.repeat(252)}.md`, `${'a'.repeat(252)}.md`], []],
  ];
  for (const [a, r] of cases) {
    const once = uniqueExtrasNames(a, r);
    assert.deepEqual(uniqueExtrasNames(once, r), once);
  }
});

test('extrasUploadName', () => {
  assert.equal(extrasUploadName('  a/b.md ', 0), 'b.md');
  assert.equal(extrasUploadName('..\\..\\x.md', 0), 'x.md');
  assert.equal(extrasUploadName('a\\b.md', 0), 'b.md');
  assert.equal(extrasUploadName('', 0), 'extra-1');
  assert.equal(extrasUploadName('..', 2), 'extra-3');
  assert.equal(extrasUploadName('a/', 0), 'a');
  assert.equal(extrasUploadName(undefined, 1), 'extra-2');
});

test('addedExtrasName: the first notes.md keeps its name, the next is notes-2.md, a freed name is given again, held names never change', () => {
  assert.equal(addedExtrasName([], 'notes.md'), 'notes.md');
  assert.equal(addedExtrasName(['notes.md'], 'notes.md'), 'notes-2.md');
  assert.equal(addedExtrasName(['notes-2.md'], 'notes.md'), 'notes.md');
  assert.equal(addedExtrasName(['notes.md', 'notes-3.md'], 'notes.md'), 'notes-2.md');
  assert.equal(addedExtrasName(['notes.md'], 'Notes.md'), 'Notes-2.md');
});

test('the module is browser-safe: no node: import', () => {
  const text = readFileSync(new URL('../src/shared/extras-names.mjs', import.meta.url), 'utf8');
  assert.ok(!/from ['"]node:/.test(text));
});
