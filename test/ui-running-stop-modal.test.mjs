import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { useSharedApp } from './helpers/shared-app-boot.mjs';
import { runPageOn } from './helpers/run-page-boot.mjs';

const app = useSharedApp({ before, beforeEach: () => {}, after });
const openPage = runPageOn(app);

let runId = null;
let pipelineId = null;
async function boot(options) {
  runId = app.uid('run-stop-');
  pipelineId = app.uid('p');
  return openPage(options);
}

const BRANCH = 'worca-cc/chat-connectivity-followups-9c21ae44';

function seed(ctx) {
  ctx.wsBox.ws.dispatch('open', {});
  ctx.dispatch({
    type: 'hello',
    runs: [{
      runId, title: 'Implement Chat Connectivity Follow-ups', projectDir: '/tmp/p',
      status: 'running', startedAt: '2026-01-01T00:00:00Z', kind: 'run', pipelineId,
    }],
  });
  ctx.showRunning();
  ctx.dispatch({ type: 'state', runId, status: 'running', branch: { feature: BRANCH } });
}

const click = (window, node) => node.dispatchEvent(new window.Event('click', { bubbles: true }));
const stopPosts = (ctx) => ctx.calls.filter((c) => c.url.includes('/api/stop'));

function openDetail(ctx) {
  ctx.window.location.hash = `running/${runId}`;
  ctx.window.dispatchEvent(new ctx.window.Event('hashchange'));
}
async function openStop(ctx) {
  openDetail(ctx);
  await new Promise((r) => setTimeout(r, 0));
  const rdStop = ctx.window.document.querySelector('#run-detail .rd-stop');
  assert.ok(rdStop, '.rd-stop present on the run page header');
  click(ctx.window, rdStop);
  return rdStop;
}

const tick = () => new Promise((r) => setTimeout(r, 0));

const addRun = (ctx, id) => ctx.dispatch({ type: 'run-created', runId: id, title: 'Another run', projectDir: '/tmp/p', status: 'running', kind: 'run', startedAt: '2026-01-01T00:00:00Z' });

test('a Stop pressed for another run while the dialog is open changes nothing: the dialog stops its own run, once', async () => {
  const ctx = await boot();
  seed(ctx);
  const other = app.uid('run-stop-');
  addRun(ctx, other);
  await openStop(ctx);
  ctx.window.__np.chatRunControls.stop({ runId: other });
  const modal = ctx.window.document.getElementById('stop-modal');
  click(ctx.window, modal.querySelector('.stop-confirm'));
  await tick();
  assert.deepEqual(stopPosts(ctx).map((c) => JSON.parse(c.opts.body)), [{ runId }]);
});

