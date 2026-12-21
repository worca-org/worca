// test/mcp-api-trim.test.mjs — what the API bridge hands the model: kept fields only, within a size cap.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyKeep, unwrapList, capText } from '../src/core/mcp/api-trim.mjs';

const BOOKING = { id: 7, bench: 'B2', start: '2026-12-01', owner: { name: 'Ana', email: 'ana@lab.example' }, notes: 'long text' };

test('no keep: the value as it came', () => {
  assert.deepEqual(applyKeep(BOOKING, undefined), BOOKING);
  assert.deepEqual(applyKeep(BOOKING, []), BOOKING);
});

test('an object keeps its paths; a missing path is left out', () => {
  assert.deepEqual(applyKeep(BOOKING, ['id', 'owner.name', 'missing', 'owner.phone']), { id: 7, owner: { name: 'Ana' } });
});

test('a list keeps each item\'s paths; a wrapped list is unwrapped first', () => {
  const list = [BOOKING, { ...BOOKING, id: 8, owner: null }];
  assert.deepEqual(applyKeep(list, ['id', 'owner.name']), [{ id: 7, owner: { name: 'Ana' } }, { id: 8 }]);
  assert.deepEqual(applyKeep({ data: list, next: 'c2', total: 2 }, ['id']), [{ id: 7 }, { id: 8 }]);
});

test('a step onto an array keeps the array with each item trimmed, items stay paired', () => {
  const v = { id: 1, tags: [{ name: 'a', color: 'red' }, { name: 'b', color: 'blue' }, 'plain'] };
  assert.deepEqual(applyKeep(v, ['tags.name']), { tags: [{ name: 'a' }, { name: 'b' }, 'plain'] });
  assert.deepEqual(applyKeep(v, ['tags.name', 'tags.color']), { tags: [{ name: 'a', color: 'red' }, { name: 'b', color: 'blue' }, 'plain'] });
  assert.deepEqual(applyKeep(v, ['tags', 'tags.name']), { tags: v.tags }, 'a whole path wins over its parts');
});

test('unwrapList: only one list key, with nothing but scalars beside it', () => {
  assert.deepEqual(unwrapList({ items: [1], page: 1 }), [1]);
  assert.deepEqual(unwrapList({ items: [1], data: [2] }), { items: [1], data: [2] });
  assert.deepEqual(unwrapList({ items: [1], meta: { page: 1 } }), { items: [1], meta: { page: 1 } });
  assert.deepEqual(unwrapList([1, 2]), [1, 2]);
});

test('capText: short text as it is, long text cut with a note', () => {
  assert.equal(capText('abc', 5), 'abc');
  const cut = capText('abcdefghij', 4);
  assert.ok(cut.startsWith('abcd\n… [cut: 6 more characters'));
});
