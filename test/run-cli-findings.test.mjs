import { test } from 'node:test';
import assert from 'node:assert/strict';
import { networkCheck, recoveryQuestion } from '../src/core/run-cli-findings.mjs';

const fakeHarness = () => ({
  claude: { mock: true },
  _netProbe: async () => false,
  _netClock: { now: () => Date.parse('2026-10-17T08:00:00Z') },
  _probeOnce: async () => false,
  _runSignal: () => undefined,
});

async function withEnv(vars, fn) {
  const keep = Object.fromEntries(Object.keys(vars).map((k) => [k, process.env[k]]));
  for (const [k, v] of Object.entries(vars)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  try { return await fn(); } finally {
    for (const [k, v] of Object.entries(keep)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  }
}

const ambient = { WORCA_NETWORK_WAIT: '1', WORCA_NETWORK_WAIT_MAX_MS: '3600000', ANTHROPIC_BASE_URL: 'http://127.0.0.1:9/secret-path' };

test('an unreachable ambient address on a codex step waits under a label naming neither the variable nor the address, with no finding', async () => {
  await withEnv(ambient, async () => {
    const h = fakeHarness();
    const res = await networkCheck(h, null, 'codex');
    assert.ok(res);
    assert.equal(res.reachable, false);
    assert.equal(res.host, 'the endpoint');
    assert.equal(res.finding, null);
    const { origin, ...rest } = res;
    const text = JSON.stringify({ rest, net: { ...h._net, origin: undefined } });
    assert.ok(!text.includes('ANTHROPIC_BASE_URL') && !text.includes('127.0.0.1') && !text.includes('secret-path'));
  });
});

test('a claude step keeps the variable as its label and gets the address finding', async () => {
  await withEnv(ambient, async () => {
    const res = await networkCheck(fakeHarness(), null, 'claude');
    assert.equal(res.host, 'ANTHROPIC_BASE_URL');
    assert.equal(res.finding.reason, 'address');
  });
});

test('with the wait turned off the check returns null for every engine', async () => {
  await withEnv({ ...ambient, WORCA_NETWORK_WAIT: '0' }, async () => {
    for (const engine of ['claude', 'codex']) assert.equal(await networkCheck(fakeHarness(), null, engine), null);
  });
});

test('a paused run with a variable-led other-side finding offers no Retry and says the variable', () => {
  const q = recoveryQuestion('cli', { cliFinding: { engine: 'claude', state: 'cli', reason: 'other-side', worcaIn: 'wsl', variable: 'WORCA_CLAUDE_BIN', fix: 'restart' } }, [{ id: 'retry' }, { id: 'giveup' }]);
  assert.deepEqual(q.options.map((o) => o.id), ['giveup']);
  assert.match(q.message, /WORCA_CLAUDE_BIN/);
  assert.match(q.message, /restart Worca/);
});
