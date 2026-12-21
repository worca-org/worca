// test/error-text.test.mjs — the one way server and browser code turn a thrown value into text.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { errText, firstLine } from '../src/shared/error-text.mjs';

test('errText: the message when it is a non-empty string, else String(value), and nothing for null or undefined', () => {
  const rows = [
    ['an Error', new Error('boom'), 'boom'],
    ['an Error with an empty message', new Error(''), 'Error'],
    ['a TypeError with no message', new TypeError(), 'TypeError'],
    ['a thrown string', 'plain text', 'plain text'],
    ['null', null, ''],
    ['undefined', undefined, ''],
    ['an object without a message', { code: 'X' }, '[object Object]'],
    ['an object whose message is not a string', { message: 5 }, '[object Object]'],
    ['an object with a string message', { message: 'from a plain object' }, 'from a plain object'],
    ['a number', 0, '0'],
    ['an object that has no text form', Object.create(null), 'unknown error'],
  ];
  for (const [name, input, want] of rows) assert.equal(errText(input), want, name);
});

test('firstLine: the first non-blank line of errText, trimmed and cut to max', () => {
  const rows = [
    ['one line', new Error('boom'), 80, 'boom'],
    ['a stack-like message keeps only its head', new Error('head line\n    at x (y.mjs:1:1)'), 80, 'head line'],
    ['leading blank lines are skipped', new Error('\n  \r\n  second\nthird'), 80, 'second'],
    ['cut to max', new Error('abcdefghij'), 4, 'abcd'],
    ['a thrown string', 'text\nmore', 80, 'text'],
    ['null', null, 80, ''],
    ['only blank lines', new Error(' \n \n'), 80, ''],
  ];
  for (const [name, input, max, want] of rows) assert.equal(firstLine(input, max), want, name);
});
