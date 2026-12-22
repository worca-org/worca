// test/ui-running-order-first-hello.test.mjs — the first hello a page gets after it loads: it lists runs the page never
// knew, so none of them is a finish the user missed. One page has one first hello: this file has the one test, on the
// app as it loaded. Every later hello is in ui-running-order.test.mjs.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { useSharedApp } from './helpers/shared-app-boot.mjs';

const app = useSharedApp({ before, beforeEach: () => {}, after });   // no reset: it sends a hello of its own
const hrun = (runId, pipelineId, status) => ({ runId, title: 'T', projectDir: '/tmp/proj', status, pipelineId, kind: 'run', pendingQuestion: null });

test('a finished run the tab never knew is not marked unread, on the first hello or a reconnect', async () => {
  const { window, recv } = app;
  const np = window.__np;
  const lingerIds = () => JSON.parse(window.localStorage.getItem('worca-cc.lingerRuns') || '[]');
  // The page-load hello: b1 finished after a paused copy of its pipeline — still nothing this tab missed.
  recv({ type: 'hello', bootId: 'b1', runs: [hrun('a1', 'pa', 'done'), hrun('b0', 'pb', 'paused'), hrun('b1', 'pb', 'done')] });
  await app.settle(1);
  assert.notEqual(np.getRun('b1')._finished, true, 'the first hello takes no finish path (no made-up finish time)');
  recv({ type: 'hello', bootId: 'b1', runs: [hrun('a1', 'pa', 'done'), hrun('x1', 'px', 'done')] });
  await app.settle(1);
  assert.deepEqual(lingerIds(), [], 'neither the page-load run nor a stranger finish lingers');
});
