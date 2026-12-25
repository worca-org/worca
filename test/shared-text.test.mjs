// The small text and value helpers src/shared used to define per file.
import test from 'node:test';
import assert from 'node:assert/strict';
import { plural, pluralWord, clip, andList, stopAfter } from '../src/shared/text.mjs';
import { isObj, isMaskedEcho } from '../src/shared/is.mjs';
import { maskModelEnvValue } from '../src/core/model-env.mjs';
import { quotesCheck } from '../src/shared/workflow-tests/exact-checks.mjs';

test('plural always says the number', () => {
  assert.deepEqual([0, 1, 2].map((n) => plural(n, 'file')), ['0 files', '1 file', '2 files']);
  assert.deepEqual([1, 3].map((n) => plural(n, 'retry', 'retries')), ['1 retry', '3 retries']);
});

test('pluralWord says the word alone', () => {
  assert.deepEqual([0, 1, 2].map((n) => pluralWord(n, 'file')), ['files', 'file', 'files']);
  assert.deepEqual([1, 3].map((n) => pluralWord(n, 'match', 'matches')), ['match', 'matches']);
});

test('clip keeps a text of the limit whole and ends a longer one with an ellipsis inside the limit', () => {
  assert.equal(clip('abcde', 5), 'abcde');
  assert.equal(clip('abcdef', 5), 'abcd…');
  assert.equal(clip('abcdef', 5).length, 5);
  assert.deepEqual([null, undefined, 12345678].map((v) => clip(v, 5)), ['', '', '1234…']);
});

test('andList: none, one, two, three', () => {
  assert.deepEqual([[], ['a'], ['a', 'b'], ['a', 'b', 'c']].map(andList), ['', 'a', 'a and b', 'a, b and c']);
});

test('stopAfter closes a sentence, and adds nothing to a text that brings its own mark', () => {
  assert.deepEqual(['18:00', '06:00 PM', '06:00 p.m.', 'Done!', 'Why?', ''].map(stopAfter), ['.', '.', '', '', '', '.']);
});

test('isMaskedEcho knows every value the server masks, and no key a person types', () => {
  assert.deepEqual(['sk-ant-0123456789', 'short'].map((key) => isMaskedEcho(maskModelEnvValue(key))), [true, true]);
  assert.deepEqual(['sk-ant-0123456789', '', '•', ' ••••••6789', null, undefined, 5].map(isMaskedEcho), Array(7).fill(false));
});

test('isObj takes a plain record only', () => {
  assert.deepEqual([{}, { a: 1 }, Object.create(null)].map(isObj), [true, true, true]);
  assert.deepEqual([[], null, undefined, '', 'x', 0, 1, true, () => {}].map(isObj), Array(9).fill(false));
});

test('a quote a check could not find is cut at 60 characters', () => {
  const quote = `"${'lorem ipsum dolor sit amet '.repeat(4).trim()}"`;
  const { met, value } = quotesCheck(quote, ['nothing of it']);
  assert.equal(met, false);
  const shown = /^Not in the files: "(.*)"$/.exec(value)[1];
  assert.equal(shown.length, 60);
  assert.ok(shown.endsWith('…'));
});
