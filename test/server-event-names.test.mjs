import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { _testing } from '../ui/server.mjs';
import { alreadyApplied, noteBoot } from '../ui/public/ws-seq.mjs';

test('heartbeat: a socket that answered is pinged again; one that did not is terminated', () => {
  const mk = () => {
    const ws = new EventEmitter();
    ws.pings = 0; ws.terminated = false; ws.readyState = 1; ws.OPEN = 1;
    ws.ping = () => { ws.pings += 1; };
    ws.terminate = () => { ws.terminated = true; };
    return ws;
  };
  const alive = mk();
  const dead = mk();
  _testing.trackHeartbeat(alive);
  _testing.trackHeartbeat(dead);
  const set = new Set([alive, dead]);
  _testing.heartbeatTick(set);
  assert.equal(alive.pings, 1); assert.equal(dead.pings, 1);
  alive.emit('pong');
  _testing.heartbeatTick(set);
  assert.equal(alive.pings, 2);
  assert.equal(alive.terminated, false);
  assert.equal(dead.terminated, true, 'no pong since the last tick: terminated');
});

test('client: a replayed event (seq already applied) is skipped; new ones and seq-less frames pass', () => {
  const r = {};
  assert.equal(alreadyApplied(r, { seq: 1 }), false);
  assert.equal(alreadyApplied(r, { seq: 2 }), false);
  assert.equal(alreadyApplied(r, { seq: 1 }), true, 'a reconnect replay of seq 1');
  assert.equal(alreadyApplied(r, { seq: 2 }), true);
  assert.equal(alreadyApplied(r, { seq: 3 }), false);
  assert.equal(alreadyApplied(r, { type: 'state' }), false, 'a state snapshot has no seq and always applies');
});

test('client: a new server boot resets what was applied (seq starts over after a restart)', () => {
  const st = { serverBootId: null };
  const runsMap = new Map([['r1', { lastSeq: 40 }]]);
  noteBoot(st, 'boot-a', runsMap);
  assert.equal(runsMap.get('r1').lastSeq, 40, 'the first hello keeps what this page applied');
  noteBoot(st, 'boot-a', runsMap);
  assert.equal(runsMap.get('r1').lastSeq, 40, 'a reconnect to the same server keeps it');
  noteBoot(st, 'boot-b', runsMap);
  assert.equal(runsMap.get('r1').lastSeq, 0, 'a restarted server numbers from 1 again');
  assert.equal(st.serverBootId, 'boot-b');
});

