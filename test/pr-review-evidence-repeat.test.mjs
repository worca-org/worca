import { test } from 'node:test';
import assert from 'node:assert/strict';
import { settleRepeat, stripOwnLabels, UNSTABLE, ON_BASE, NOT_COMPARED, NEW_IN_PR, isNotCompared } from '../plugins/pr-review/ci/evidence/repeat.mjs';
import { checkError } from '../plugins/pr-review/ci/evidence/format.mjs';

const c = (id, status, detail) => ({ id, kind: 'functional', name: id, status, ...(detail ? { detail } : {}) });
const noBase = { base: null, baseError: null };

test('settleRepeat: unstable', () => {
  const r = settleRepeat({ first: [c('a', 'pass'), c('b', 'fail', 'boom')], repeat: [c('a', 'pass'), c('b', 'pass')], ...noBase });
  assert.equal(r[0].status, 'pass');
  assert.equal(r[1].status, 'warn');
  assert.equal(r[1].detail, `${UNSTABLE}boom`);
  assert.match(UNSTABLE, /^unstable: it failed, then passed when repeated\. $/);
});

test('settleRepeat: already on the base', () => {
  const r = settleRepeat({ first: [c('b', 'fail', 'x')], repeat: [c('b', 'fail', 'again')], base: [c('b', 'fail')], baseError: null });
  assert.equal(r[0].status, 'warn');
  assert.equal(r[0].detail, `${ON_BASE}again`);
  assert.match(ON_BASE, /^already on the base: it fails the same way on the base branch\. $/);
});

test('repeat: fails twice and passes on the base: fail, worded new in this pull request', () => {
  for (const baseStatus of ['pass', 'warn']) {
    const r = settleRepeat({ first: [c('b', 'fail', 'x')], repeat: [c('b', 'fail', 'again')], base: [c('b', baseStatus)], baseError: null });
    assert.deepEqual([r[0].status, r[0].detail], ['fail', `${NEW_IN_PR}again`]);
  }
  assert.match(NEW_IN_PR, /^new in this pull request: it failed twice on the head and passed on the base branch\. $/);
});

test('repeat: the base did not run it: not compared, never worded new', () => {
  const r = settleRepeat({ first: [c('b', 'fail', 'x')], repeat: [c('b', 'fail', 'again')], base: [c('b', 'not-run')], baseError: null });
  assert.deepEqual([r[0].status, r[0].detail], ['fail', `again${NOT_COMPARED}the base did not run it`]);
});

test('repeat: every not-compared case lacks NEW_IN_PR', () => {
  const first = [c('b', 'fail', 'x')];
  const again = [c('b', 'fail', 'again')];
  for (const args of [
    { first, repeat: null, ...noBase },
    { first, repeat: again, base: null, baseError: 'the base could not be built' },
    { first, repeat: again, base: null, baseError: null },
    { first, repeat: again, base: [c('other', 'pass')], baseError: null },
    { first, repeat: again, base: [c('b', 'not-run')], baseError: null },
  ]) {
    const d = settleRepeat(args)[0].detail;
    assert.ok(!d.includes('new in this pull request'), d);
    assert.ok(d.includes(NOT_COMPARED.trim()), d);
  }
});

test('settleRepeat: base could not be built: fail, not compared', () => {
  const r = settleRepeat({ first: [c('b', 'fail', 'x')], repeat: [c('b', 'fail', 'again')], base: null, baseError: 'the base could not be built' });
  assert.deepEqual([r[0].status, r[0].detail], ['fail', `again${NOT_COMPARED}the base could not be built`]);
  assert.equal(NOT_COMPARED, '; not compared with the base: ');
});

test('settleRepeat: base gave no result: fail, not compared', () => {
  const r = settleRepeat({ first: [c('b', 'fail', 'x')], repeat: [c('b', 'fail', 'again')], base: [c('other', 'pass')], baseError: null });
  assert.equal(r[0].status, 'fail');
  assert.match(r[0].detail, /not compared with the base: the base gave no result for it$/);
});

test('settleRepeat: an id absent from the repeat stays fail, not confirmed by a repeat, and is never compared with the base', () => {
  const r = settleRepeat({ first: [c('b', 'fail', 'x')], repeat: [], base: [c('b', 'pass')], baseError: null });
  assert.deepEqual([r[0].status, r[0].detail], ['fail', `x${NOT_COMPARED}it was not confirmed by a repeat`]);
  assert.ok(!r[0].detail.includes(NEW_IN_PR));
});

test('settleRepeat: a repeat that did not run is not unstable', () => {
  for (const status of ['not-run', 'warn']) {
    const r = settleRepeat({ first: [c('b', 'fail', 'x')], repeat: [c('b', status)], ...noBase });
    assert.deepEqual([r[0].status, r[0].detail], ['fail', `x${NOT_COMPARED}it was not confirmed by a repeat`], status);
  }
});

test('settleRepeat: repeat cut by time', () => {
  const r = settleRepeat({ first: [c('b', 'fail', 'x'), c('a', 'pass')], repeat: null, ...noBase });
  assert.deepEqual([r[0].status, r[0].detail], ['fail', `x${NOT_COMPARED}the checks ran out of time`]);
  assert.equal(r[1].status, 'pass');
});

test('settleRepeat: details stay within 500 characters, no control characters', () => {
  const long = `${'x'.repeat(600)}\n\u0007`;
  for (const args of [
    { first: [c('b', 'fail', long)], repeat: [c('b', 'pass')], ...noBase },
    { first: [c('b', 'fail')], repeat: [c('b', 'fail', long)], base: [c('b', 'fail')], baseError: null },
    { first: [c('b', 'fail')], repeat: null, ...noBase },
  ]) {
    const r = settleRepeat(args)[0];
    assert.equal(checkError(r, 0), null);
    assert.ok(r.detail.length <= 500);
  }
  const whole = [
    [{ first: [c('b', 'fail', long)], repeat: [c('b', 'pass')], ...noBase }, (d) => d.startsWith(UNSTABLE)],
    [{ first: [c('b', 'fail')], repeat: [c('b', 'fail', long)], base: [c('b', 'fail')], baseError: null }, (d) => d.startsWith(ON_BASE)],
    [{ first: [c('b', 'fail')], repeat: [c('b', 'fail', long)], base: [c('b', 'pass')], baseError: null }, (d) => d.startsWith(NEW_IN_PR)],
    [{ first: [c('b', 'fail', long)], repeat: [c('b', 'fail', long)], base: [c('o', 'pass')], baseError: null }, (d) => d.endsWith(`${NOT_COMPARED}the base gave no result for it`)],
  ];
  for (const [args, ok] of whole) {
    const d = settleRepeat(args)[0].detail;
    assert.ok(ok(d) && d.length <= 500, d);
  }
});

test('stripOwnLabels: our labels at the start go, in any case and repeated, and a label in the middle stays', () => {
  assert.equal(stripOwnLabels('already on the base: x'), 'x');
  assert.equal(stripOwnLabels('  Unstable: new in this pull request: y'), 'y');
  assert.equal(stripOwnLabels('NEW IN THIS PULL REQUEST z'), 'z');
  assert.equal(stripOwnLabels('unstable'), '');
  assert.equal(stripOwnLabels('it is unstable: x'), 'it is unstable: x');
});

test('stripOwnLabels: invisible characters and non-breaking spaces do not hide a label, and a bare word stays', () => {
  assert.equal(stripOwnLabels('​already on the base: x'), 'x');
  assert.equal(stripOwnLabels('already on the⁠ base: x'), 'x');
  assert.equal(stripOwnLabels('unstable network connection'), 'unstable network connection');
});

test('isNotCompared: true for every not-compared result, false for new-in-PR, unstable and on-base', () => {
  const settle = (first, repeat, base) => settleRepeat({ first: [c('b', ...first)], repeat: [c('b', ...repeat)], base: [c('b', ...base)], baseError: null })[0];
  assert.equal(isNotCompared(settle(['fail', 'x'], ['fail', 'again'], ['not-run'])), true);
  assert.equal(isNotCompared(settle(['fail', 'x'], ['fail', 'again'], ['pass'])), false);
  assert.equal(isNotCompared(settle(['fail', 'x'], ['pass'], ['pass'])), false);
  assert.equal(isNotCompared(settle(['fail', 'x'], ['fail', 'again'], ['fail', 'x'])), false);
});
