import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { useSharedApp } from './helpers/shared-app-boot.mjs';

const PROJECT = '/tmp/proj';
const ok = (body) => Promise.resolve({ ok: true, status: 200, json: async () => body });

const app = useSharedApp({ before, beforeEach: () => {}, after }, {
  fetchHandler: (url) => (url.includes('/api/projects') ? ok({ projects: [{ name: 'proj', path: PROJECT, exists: true }] }) : null),
});

test('after a server restart, a running run the new server does not list stops reading as running', async () => {
  const { recv } = app;
  const np = app.window.__np;
  const tick = () => app.settle(1);
  recv({ type: 'hello', bootId: 'b1', runs: [
    { runId: 'r1', title: 'A', status: 'running', pipelineId: 'p1', kind: 'run' },
    { runId: 'r2', title: 'B', status: 'paused', pipelineId: 'p2', kind: 'run' }] });
  await tick();
  assert.equal(np.getRun('r1').status, 'running');
  recv({ type: 'hello', bootId: 'b2', runs: [] });
  await tick();
  assert.equal(np.getRun('r1').status, 'interrupted', 'the old process\'s running run is over');
  assert.equal(np.getRun('r2').status, 'paused', 'a paused run stays resumable');
});

