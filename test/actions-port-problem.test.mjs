// test/actions-port-problem.test.mjs — a port of an Actions setup (src/shared/actions-ports.mjs) as its two readers
// answer it: the setup form while a person types, and the server's save.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validatePortValue } from '../src/core/actions/model.mjs';
import { portError } from '../ui/public/actions-config-view.mjs';

const NOT_A_NUMBER = 'a port must be "auto" or a whole number';
const OUT_OF_RANGE = 'a port must be between 1024 and 65535';

test('the form and the save refuse the same ports with the same words, and take both ends of the range', () => {
  for (const [value, text] of [['80', OUT_OF_RANGE], ['1023', OUT_OF_RANGE], ['65536', OUT_OF_RANGE], ['12.5', NOT_A_NUMBER], ['-3000', NOT_A_NUMBER], ['x', NOT_A_NUMBER]]) {
    assert.equal(portError(value), text, value);
    assert.throws(() => validatePortValue(value), { code: 'BAD_REQUEST', message: text }, value);
  }
  for (const value of ['1024', '65535', ' 3000 ']) {
    assert.equal(portError(value), null, value);
    assert.equal(validatePortValue(value), Number(value), value);
  }
});

test('a blank or padded auto is fine in the form and refused by the save', () => {
  for (const value of ['auto', '', undefined]) {
    assert.equal(portError(value), null);
    assert.equal(validatePortValue(value), 'auto');
  }
  for (const value of [' auto ', '   ']) {
    assert.equal(portError(value), null);
    assert.throws(() => validatePortValue(value), { message: NOT_A_NUMBER });
  }
});
