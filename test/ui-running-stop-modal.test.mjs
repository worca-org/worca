import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { useSharedApp } from './helpers/shared-app-boot.mjs';
import { runPageOn } from './helpers/run-page-boot.mjs';
import { cardAlertOf } from './helpers/feedback.mjs';
import { checkRows } from './helpers/rows.mjs';
import { backdropClick, dragOut } from './helpers/popups.mjs';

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
const esc = (window) =>
  window.document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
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

test('the run page Stop pill opens #stop-modal with the run identity and POSTs nothing', async () => {
  const ctx = await boot();
  seed(ctx);

  const modal = ctx.window.document.getElementById('stop-modal');
  assert.ok(modal, '#stop-modal exists in index.html');
  assert.ok(modal.classList.contains('hidden'), 'modal starts closed');

  await openStop(ctx);

  assert.equal(modal.classList.contains('hidden'), false, 'Stop opens the modal');
  assert.equal(modal.dataset.runId, runId, 'the opener stamps the target runId');
  assert.equal(modal.querySelector('.stop-title').textContent, 'Stop this run?');
  assert.equal(
    modal.querySelector('.stop-body').textContent,
    "A stopped run can't be resumed. Its work so far stays on its branch.",
  );
  assert.equal(modal.querySelector('.stop-ident-title').textContent, 'Implement Chat Connectivity Follow-ups');
  assert.equal(modal.querySelector('.stop-ident-title').title, BRANCH, 'the branch is a tooltip');
  assert.equal(modal.querySelector('.stop-ident-branch'), null);
  assert.equal(modal.querySelector('.stop-cancel').textContent, 'Keep running');
  assert.equal(modal.querySelector('.stop-confirm').textContent, 'Stop run');
  assert.equal(ctx.window.document.activeElement, modal.querySelector('.stop-cancel'), 'D11: the safe choice has the focus');
  assert.equal(stopPosts(ctx).length, 0, 'opening the modal must not stop anything');
});

test('"Keep running" and a backdrop click close the modal without POSTing /api/stop; a click inside the card does not close it', async () => {
  const ctx = await boot();
  seed(ctx);
  await checkRows([
    { name: '"Keep running" closes the modal without POSTing /api/stop', run: async () => {
      await openStop(ctx);

      const modal = ctx.window.document.getElementById('stop-modal');
      click(ctx.window, modal.querySelector('.stop-cancel'));

      assert.ok(modal.classList.contains('hidden'), 'Keep running closes it');
      assert.equal(modal.dataset.runId, undefined, 'the runId stamp is cleared on close');
      assert.equal(stopPosts(ctx).length, 0, 'cancel never stops the run');
    } },
    { name: 'a backdrop click (press and release on the overlay) closes; a click inside the card, or a selection dragged out of it, does not', run: async () => {
      await openStop(ctx);
      const modal = ctx.window.document.getElementById('stop-modal');
      click(ctx.window, modal.querySelector('.stop-ident'));
      dragOut(ctx.window, modal.querySelector('.stop-ident'), modal);
      assert.equal(modal.classList.contains('hidden'), false, 'neither closes it');
      backdropClick(ctx.window, modal);
      assert.ok(modal.classList.contains('hidden'), 'a real outside click is the safe "Keep running"');
      assert.equal(stopPosts(ctx).length, 0);
    } },
  ]);
});

test('"Stop run" POSTs /api/stop {runId} and closes the modal', async () => {
  const ctx = await boot({
    fetchHandler: (url) => (url.includes('/api/stop')
      ? Promise.resolve({ ok: true, status: 200, json: async () => ({ ok: true }) })
      : null),
  });
  seed(ctx);
  await openStop(ctx);

  const modal = ctx.window.document.getElementById('stop-modal');
  click(ctx.window, modal.querySelector('.stop-confirm'));
  await new Promise((r) => setTimeout(r, 0));
  await new Promise((r) => setTimeout(r, 0));

  const posts = stopPosts(ctx);
  assert.equal(posts.length, 1, 'exactly one POST /api/stop');
  assert.equal(posts[0].opts.method, 'POST');
  assert.deepEqual(JSON.parse(posts[0].opts.body), { runId });
  assert.ok(modal.classList.contains('hidden'), 'a successful stop closes the modal');
});

test('a failed /api/stop renders inline in the modal and re-arms the button', async () => {
  const ctx = await boot({
    fetchHandler: (url) => (url.includes('/api/stop')
      ? Promise.resolve({ ok: false, status: 409, json: async () => ({ error: 'run already finished' }) })
      : null),
  });
  seed(ctx);
  await openStop(ctx);

  const modal = ctx.window.document.getElementById('stop-modal');
  const ok = modal.querySelector('.stop-confirm');
  click(ctx.window, ok);
  await new Promise((r) => setTimeout(r, 0));
  await new Promise((r) => setTimeout(r, 0));

  assert.equal(modal.classList.contains('hidden'), false, 'the modal stays open on failure');
  const alert = cardAlertOf(modal.querySelector('.stop-card'));
  assert.ok(alert, 'a card alert is shown above the buttons');
  assert.equal(alert.title, 'Could not stop the run');
  assert.match(alert.detail, /run already finished/);
  assert.equal(modal.querySelector('.stop-err'), null, 'the old inline slot is gone');
  assert.equal(ok.disabled, false, 'the confirm button is re-enabled');
  assert.equal(ok.textContent, 'Stop run', 'the busy label is restored');
  assert.equal(modal.querySelector('.stop-cancel').disabled, false, 'Keep running is armed again');
});

test('cancel, Escape and backdrop are inert while the stop POST is in flight', async () => {
  let release;
  const gate = new Promise((r) => { release = r; });
  const ctx = await boot({
    fetchHandler: (url) => (url.includes('/api/stop')
      ? gate.then(() => ({ ok: true, status: 200, json: async () => ({ ok: true }) }))
      : null),
  });
  seed(ctx);
  await openStop(ctx);

  const modal = ctx.window.document.getElementById('stop-modal');
  const cancel = modal.querySelector('.stop-cancel');
  assert.equal(cancel.disabled, false, 'cancel is live before the POST');

  click(ctx.window, modal.querySelector('.stop-confirm'));
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(cancel.disabled, true, 'Keep running is withdrawn once it can no longer take effect');

  click(ctx.window, cancel);
  assert.equal(modal.classList.contains('hidden'), false, 'cancel mid-flight does not fake a cancellation');
  esc(ctx.window);
  assert.equal(modal.classList.contains('hidden'), false, 'Escape mid-flight is ignored');
  backdropClick(ctx.window, modal);
  assert.equal(modal.classList.contains('hidden'), false, 'backdrop mid-flight is ignored');

  release();
  await new Promise((r) => setTimeout(r, 0));
  await new Promise((r) => setTimeout(r, 0));
  assert.ok(modal.classList.contains('hidden'), 'the modal closes when the stop actually lands');
  assert.equal(stopPosts(ctx).length, 1, 'exactly one POST /api/stop');
});

test('Escape closes the modal and does NOT also navigate the detail back', async (t) => {
  const ctx = await boot();
  seed(ctx);
  const shell = ctx.window.document.getElementById('runs-shell');
  const layout = shell.dataset.layout;
  t.after(() => { if (layout === undefined) delete shell.dataset.layout; else shell.dataset.layout = layout; });
  shell.dataset.layout = 'slide';
  openDetail(ctx);
  await new Promise((r) => setTimeout(r, 0));
  click(ctx.window, ctx.window.document.querySelector('#run-detail .rd-stop'));

  const modal = ctx.window.document.getElementById('stop-modal');
  esc(ctx.window);

  assert.ok(modal.classList.contains('hidden'), 'Escape closes the modal');
  assert.equal(ctx.window.location.hash.replace(/^#/, ''), `running/${runId}`,
    'the modal owns Escape — the detail screen stays open');

  esc(ctx.window);
  assert.equal(ctx.window.location.hash.replace(/^#/, ''), 'runs',
    'once the modal is gone Escape navigates back to the list');
});

test('leaving the run page or the Runs view while the modal is open tears the overlay down', async () => {
  await checkRows([
    { name: 'leaving the detail while the modal is open tears the overlay down', run: async () => {
      const ctx = await boot();
      seed(ctx);
      openDetail(ctx);
      await new Promise((r) => setTimeout(r, 0));
      click(ctx.window, ctx.window.document.querySelector('#run-detail .rd-stop'));

      const modal = ctx.window.document.getElementById('stop-modal');
      assert.equal(modal.classList.contains('hidden'), false);

      ctx.window.location.hash = 'new';
      ctx.window.dispatchEvent(new ctx.window.Event('hashchange'));
      await new Promise((r) => setTimeout(r, 0));

      assert.ok(modal.classList.contains('hidden'),
        'closeRunDetail tears the top-level overlay down instead of stranding it over the next view');
    } },
    { name: 'leaving Runs tears down a modal opened from the run page', run: async () => {
      const ctx = await boot();
      seed(ctx);
      await openStop(ctx);

      const modal = ctx.window.document.getElementById('stop-modal');
      assert.equal(modal.classList.contains('hidden'), false, 'open, over the run page');
      assert.ok(ctx.window.document.getElementById('run-shell').classList.contains('detail-open'));

      ctx.window.location.hash = 'new';
      ctx.window.dispatchEvent(new ctx.window.Event('hashchange'));
      await new Promise((r) => setTimeout(r, 0));

      assert.equal(ctx.window.document.getElementById('run-shell').classList.contains('detail-open'), false,
        'leaving the view closed the detail');
      assert.ok(modal.classList.contains('hidden'), 'the overlay does not float over the next view');
      esc(ctx.window);
      assert.ok(modal.classList.contains('hidden'), 'and stays down');
      assert.equal(ctx.window.location.hash, '#new', 'Escape did not route anywhere through the dead modal');
    } },
  ]);
});

function seedPaused(ctx, { status = 'paused' } = {}) {
  ctx.wsBox.ws.dispatch('open', {});
  ctx.dispatch({
    type: 'hello',
    runs: [{ runId, title: 'Parked work', projectDir: '/tmp/p', status,
      startedAt: '2026-01-01T00:00:00Z', kind: 'run', pipelineId }],
  });
  if (status === 'paused') ctx.dispatch({ type: 'done', runId, status: 'paused' });
  ctx.showRunning();
}

test('a PAUSED run: Stop reads "Keep paused" and POSTs its pipeline id with the runId', async () => {
  const ctx = await boot({
    fetchHandler: (url) => (url.includes('/api/stop')
      ? Promise.resolve({ ok: true, status: 200, json: async () => ({ ok: true, pipelineId, runId, status: 'stopped' }) })
      : null),
  });
  seedPaused(ctx);
  const rdStop = await openStop(ctx);
  assert.equal(rdStop.hidden, false, 'a paused run offers Stop on its page');
  const modal = ctx.window.document.getElementById('stop-modal');
  assert.equal(modal.querySelector('.stop-cancel').textContent, 'Keep paused');
  click(ctx.window, modal.querySelector('.stop-confirm'));
  await new Promise((r) => setTimeout(r, 0));
  await new Promise((r) => setTimeout(r, 0));
  assert.deepEqual(stopPosts(ctx).map((c) => JSON.parse(c.opts.body)), [{ runId, pipelineId }]);
  assert.ok(modal.classList.contains('hidden'), 'closed on success');
});

test('a paused run the server no longer holds (runId: null back): the page settles it locally', async () => {
  const ctx = await boot({
    fetchHandler: (url) => (url.includes('/api/stop')
      ? Promise.resolve({ ok: true, status: 200, json: async () => ({ ok: true, pipelineId, runId: null, status: 'stopped' }) })
      : null),
  });
  seedPaused(ctx);
  const rdStop = await openStop(ctx);
  const modal = ctx.window.document.getElementById('stop-modal');
  click(ctx.window, modal.querySelector('.stop-confirm'));
  for (let i = 0; i < 4; i++) await new Promise((r) => setTimeout(r, 0));
  assert.equal(rdStop.hidden, true, 'the run is stopped: no more Stop on its page');
});

const tick = () => new Promise((r) => setTimeout(r, 0));

test('a paused run stopped on the same runId finishes like a live stop: Needs you drops it at once', async () => {
  const rows = () => [{ id: pipelineId, projectKey: 'proj-alpha-abcd1234', projectDir: '/tmp/p', title: 'Parked work',
    status: 'paused', startedAt: '2026-01-01T00:00:00Z', mtime: 1 }];
  const okj = (b) => Promise.resolve({ ok: true, status: 200, json: async () => b });
  const ctx = await boot({ fetchHandler: (url) => (url.endsWith('/api/history/pr') ? okj({ ok: true })
    : url.endsWith('/api/history') ? okj({ pipelines: rows(), ghAvailable: false }) : null) });
  seedPaused(ctx);
  openDetail(ctx);
  for (let i = 0; i < 6; i++) await tick();
  const needs = ctx.window.document.getElementById('nav-needs-count');
  assert.equal(needs.hidden, false, 'paused: it needs you');
  ctx.dispatch({ type: 'state', runId, status: 'stopped', id: pipelineId });
  ctx.dispatch({ type: 'done', runId, status: 'stopped' });
  for (let i = 0; i < 4; i++) await tick();
  assert.equal(needs.hidden, true, 'stopped: nothing needs you (not the stale paused History row)');
  assert.ok(JSON.parse(ctx.window.localStorage.getItem('worca-cc.lingerRuns') || '[]').includes(runId),
    'it lingers like a pipeline stopped live');
});

test('a stray error frame after a pause leaves the run paused', async () => {
  const ctx = await boot();
  seedPaused(ctx);
  ctx.dispatch({ type: 'error', runId, message: 'late' });
  openDetail(ctx);
  await tick();
  const scr = ctx.window.document.querySelector('#run-detail');
  assert.equal(scr.querySelector('.rd-status-word').textContent, 'Paused');
  assert.equal(scr.querySelector('.rd-stop').hidden, false);
});

test('an INTERRUPTED run offers no working Stop on its page (it stays resumable)', async () => {
  const ctx = await boot();
  seedPaused(ctx, { status: 'interrupted' });
  openDetail(ctx);
  await new Promise((r) => setTimeout(r, 0));
  const stop = ctx.window.document.querySelector('#run-detail .rd-stop');
  assert.equal(stop.hidden, true);
  const doc = ctx.window.document;
  doc.querySelector('#run-detail .rd-bar-more').dispatchEvent(new ctx.window.MouseEvent('click', { bubbles: true }));
  const archive = [...doc.querySelectorAll('body > .wfv-menu .menu-item')].find((b) => b.querySelector('.wfv-menu-l').textContent === 'Archive');
  assert.ok(archive, 'Archive is reachable from the ⋯');
  archive.click();
  for (let i = 0; i < 6; i++) await new Promise((r) => setTimeout(r, 0));
  assert.match(doc.getElementById('confirm-modal').textContent, /It is interrupted and can't be resumed afterwards\./);
  doc.getElementById('confirm-cancel').click();
});

const addRun = (ctx, id) => ctx.dispatch({ type: 'run-created', runId: id, title: 'Another run', projectDir: '/tmp/p', status: 'running', kind: 'run', startedAt: '2026-01-01T00:00:00Z' });

test('a Stop pressed for another run while the dialog is open changes nothing: the dialog stops its own run, once', async () => {
  const ctx = await boot();
  seed(ctx);
  const other = app.uid('run-stop-');
  addRun(ctx, other);
  await openStop(ctx);
  ctx.window.__np.chatRunControls.stop({ runId: other });
  const modal = ctx.window.document.getElementById('stop-modal');
  assert.equal(modal.querySelector('.stop-ident-title').textContent, 'Implement Chat Connectivity Follow-ups');
  click(ctx.window, modal.querySelector('.stop-confirm'));
  await tick();
  assert.deepEqual(stopPosts(ctx).map((c) => JSON.parse(c.opts.body)), [{ runId }]);
});

async function answerAfterDialogMovedOn(answer) {
  let release;
  const gate = new Promise((r) => { release = r; });
  const ctx = await boot({ fetchHandler: (url) => (url.includes('/api/stop') ? gate : null) });
  seed(ctx);
  const other = app.uid('run-stop-');
  addRun(ctx, other);
  await openStop(ctx);
  const modal = ctx.window.document.getElementById('stop-modal');
  click(ctx.window, modal.querySelector('.stop-confirm'));
  await tick();
  ctx.go('new');
  await tick();
  assert.ok(modal.classList.contains('hidden'), 'leaving the page took the dialog away');
  ctx.window.__np.chatRunControls.stop({ runId: other });
  release(answer);
  await ctx.settle();
  const now = { open: !modal.classList.contains('hidden'), run: modal.dataset.runId, alert: cardAlertOf(modal.querySelector('.stop-card')) };
  click(ctx.window, modal.querySelector('.stop-cancel'));
  assert.deepEqual(now, { open: true, run: other, alert: null });
}

test('a stop that lands after its dialog was opened again for another run leaves that dialog open', () =>
  answerAfterDialogMovedOn({ ok: true, status: 200, json: async () => ({ ok: true }) }));

test('a stop that fails after its dialog was opened again for another run says nothing in that dialog', () =>
  answerAfterDialogMovedOn({ ok: false, status: 409, json: async () => ({ error: 'run already finished' }) }));
