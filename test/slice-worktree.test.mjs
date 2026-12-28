import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ABSENT, workLost, earlierContents } from '../src/core/slice-worktree.mjs';

test('workLost: a path back at earlier content is lost, new content (a user edit) is not', () => {
  const A = { worktree: { p: [['x', 'x0', 'x1']] } };
  const B = { worktree: { p: [['x', 'x1', 'x2']] } };
  const earlier = earlierContents([A, B]);
  const at = (id) => new Map([['p', new Map(id === ABSENT ? [] : [['x', id]])]]);
  assert.equal(workLost(A.worktree, earlier, at('x2')), false, 'nothing reverted');
  assert.equal(workLost(B.worktree, earlier, at('x2')), false);
  assert.equal(workLost(A.worktree, earlier, at('x0')), true, 'checkout back to the start: both lost');
  assert.equal(workLost(B.worktree, earlier, at('x0')), true);
  assert.equal(workLost(A.worktree, earlier, at('x1')), false, 'only B reverted');
  assert.equal(workLost(B.worktree, earlier, at('x1')), true);
  assert.equal(workLost(A.worktree, earlier, at('u')), false, 'the user wrote something new');
  assert.equal(workLost(B.worktree, earlier, at('u')), false);
  const C = { worktree: { p: [['n', ABSENT, 'n1']] } };
  const e2 = earlierContents([C]);
  assert.equal(workLost(C.worktree, e2, new Map([['p', new Map()]])), true);
  assert.equal(workLost({}, e2, new Map()), false, 'a task that changed nothing');
  const empty = 'e69de29bb2d1d6434b8b29ae775ad8c2e48c5391';
  assert.equal(workLost(C.worktree, e2, new Map([['p', new Map([['n', empty]])]])), true, 'a created file emptied by checkout');
  const T = { worktree: { p: [['t', 't0', 't1']] } };
  assert.equal(workLost(T.worktree, earlierContents([T]), new Map([['p', new Map([['t', empty]])]])), false,
    'a tracked file the user emptied is new content');
  const D = { worktree: { p: [['d', '0'.repeat(64), 'd1']] } };
  assert.equal(workLost(D.worktree, earlierContents([D]), new Map([['p', new Map()]])), true);
});
