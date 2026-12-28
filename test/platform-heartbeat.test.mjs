import { test, after } from 'node:test';
import assert from 'node:assert/strict';

import { useTempHome } from './helpers/temp-home.mjs';
import { buildHeartbeatBody, heartbeatConfig, PIPELINE_KEYS } from '../src/core/platform-heartbeat.mjs';

useTempHome(after);

const V = '1.9.0';

function nonNumericLeaves(obj, path = '') {
  const out = [];
  for (const [k, v] of Object.entries(obj)) {
    const p = path ? `${path}.${k}` : k;
    if (v && typeof v === 'object') out.push(...nonNumericLeaves(v, p));
    else if (v !== null && typeof v !== 'number' && typeof v !== 'boolean') out.push(p);
  }
  return out;
}

test('suspendable: false for an active run, a bench, an Ask turn, a terminal, an action or a setup job', () => {
  assert.equal(buildHeartbeatBody({ liveRuns: [{ status: 'running', kind: 'agentgen' }], version: V }).suspendable, false);
  assert.equal(buildHeartbeatBody({ liveRuns: [{ status: 'running', kind: 'scriptbench' }], version: V }).suspendable, false);
  for (const k of ['askTurns', 'terminals', 'actions', 'setupJobs']) {
    assert.equal(buildHeartbeatBody({ version: V, busy: { [k]: 1 } }).suspendable, false, k);
    assert.equal(buildHeartbeatBody({ version: V, busy: { [k]: 0 } }).suspendable, true, k);
  }
  assert.equal(buildHeartbeatBody({ liveRuns: [{ status: 'paused', pauseReason: 'cost_total' }], version: V }).suspendable, true);
});

test('the body has no strings besides health and version (no titles, projects or people)', () => {
  const b = buildHeartbeatBody({
    liveRuns: [{ status: 'running', title: 'Secret project', projectDir: '/home/ada/acme', startedBy: 'ada@acme.com', pendingQuestion: { text: 'ship?' } }],
    version: V, nextScheduledAt: 1_900_000_000, today: { done: 1, failed: 0, stopped: 2 },
  });
  assert.deepEqual(Object.keys(b).sort(), ['health', 'nextScheduledAt', 'pipelines', 'suspendable', 'today', 'version']);
  assert.deepEqual(Object.keys(b.pipelines), PIPELINE_KEYS);
  const { health, version, ...rest } = b;
  assert.deepEqual(nonNumericLeaves(rest), []);
  assert.equal(typeof health, 'string');
  assert.equal(typeof version, 'string');
  assert.ok(!/Secret|acme|ada|ship/.test(JSON.stringify(b)));
});

test('config: off unless both vars are set (worca-01 sets neither); https only, http for loopback', () => {
  assert.equal(heartbeatConfig({}), null);
  assert.equal(heartbeatConfig({ WORCA_ALLOWED_HOSTS: 'worca-01.example.com', WORCA_CF_ACCESS_TEAM_DOMAIN: 't.cloudflareaccess.com', WORCA_CF_ACCESS_AUD: 'a' }), null);
  assert.equal(heartbeatConfig({ WORCA_HEARTBEAT_URL: 'https://app.example.com/api/heartbeat' }), null);
  assert.equal(heartbeatConfig({ WORCA_HEARTBEAT_TOKEN: 't' }), null);
  assert.deepEqual(heartbeatConfig({ WORCA_HEARTBEAT_URL: 'https://app.example.com/api/heartbeat', WORCA_HEARTBEAT_TOKEN: 't' }), { url: 'https://app.example.com/api/heartbeat', token: 't' });
  assert.ok(heartbeatConfig({ WORCA_HEARTBEAT_URL: 'http://localhost:8787/api/heartbeat', WORCA_HEARTBEAT_TOKEN: 't' }).url);
  assert.ok(heartbeatConfig({ WORCA_HEARTBEAT_URL: 'http://app.example.com/api/heartbeat', WORCA_HEARTBEAT_TOKEN: 't' }).error);
  assert.ok(heartbeatConfig({ WORCA_HEARTBEAT_URL: 'not a url', WORCA_HEARTBEAT_TOKEN: 't' }).error);
});

