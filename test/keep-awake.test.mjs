import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { createKeepAwake } from '../src/core/keep-awake.mjs';

function harness(opts = {}) {
  const calls = [];
  const children = [];
  const logs = [];
  const spawn = opts.spawn || ((cmd, args, o) => {
    const child = new EventEmitter();
    child.kills = 0;
    child.kill = () => { child.kills += 1; return true; };
    child.unref = () => {};
    calls.push({ cmd, args, o });
    children.push(child);
    return child;
  });
  const ka = createKeepAwake({
    platform: 'darwin', deployment: 'local', pid: 4242, log: (m) => logs.push(m), ...opts, spawn,
  });
  return { ka, calls, children, logs };
}

test('update(0) kills the child exactly once; a later update(1) spawns a fresh one', () => {
  const { ka, calls, children } = harness();
  ka.update(1);
  ka.update(0);
  ka.update(0);
  assert.equal(children[0].kills, 1);
  ka.update(1);
  assert.equal(calls.length, 2);
  assert.notEqual(children[0], children[1]);
});

