import { test, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { restoreAfter, useSharedApp } from './helpers/shared-app-boot.mjs';
import { checkRows } from './helpers/rows.mjs';

const app = useSharedApp({ before, beforeEach, after }, {
  level: 'expert',
  resetHash: 'getting-started',
  fetchHandler: (u) => {
    const path = u.replace(/^https?:\/\/[^/]+/, '').split('?')[0];
    const body = { '/api/projects': { projects: [] }, '/api/workspaces': { workspaces: [] }, '/api/config': { config: { steps: {}, customModels: [] }, models: [], efforts: [] } }[path];
    return Promise.resolve({ ok: !!body, status: body ? 200 : 404, json: async () => body || { error: 'not here' } });
  },
});

let appFetch;
before(() => { appFetch = app.window.fetch; });

const run = (id) => app.window.__np.getRun(id);
const send = async (msg) => { app.recv(msg); await app.settle(2); };
const asked = (part) => app.calls.some((c) => c.url.includes(part));
const hello = (runId, over = {}) => send({ type: 'hello', runs: [{ runId, status: 'running', title: 'Fix it', projectDir: '/p', kind: 'run', ...over }] });

test('a frame that names no run, or only adds to one, makes no run', async () => {
  const rows = [
    ...['log', 'state', 'done', 'title', 'artifact', 'run-created', 'some-later-type'].map((type) => ({ name: `${type} without a run id`, run: async () => {
      const tabs = app.document.querySelectorAll('.pipe-tab, [data-run-id]').length;
      await send({ type, text: 'x', status: 'running', title: 'x' });
      assert.equal(run(undefined), undefined);
      assert.equal(app.document.querySelectorAll('.pipe-tab, [data-run-id]').length, tabs, 'nothing new is listed');
    } })),
    ...['subagent', 'stepskills', 'stepgraphify', 'question-resolved', 'night-decision'].map((type) => ({ name: `${type} for a run this tab does not hold`, run: async () => {
      const runId = app.uid('gone_');
      await send({ type, runId, key: 'plan', executionId: 'x:n_plan:1' });
      assert.equal(run(runId), undefined);
    } })),
    { name: 'workflow-tests-changed carries a test run, never a run', run: async () => {
      const runId = app.uid('test_');
      await send({ type: 'workflow-tests-changed', testRunId: runId, runId });
      assert.equal(run(runId), undefined);
    } },
    { name: 'the same types land on a run this tab holds', run: async () => {
      const runId = app.uid('r_');
      await hello(runId);
      await send({ type: 'sessionHost', runId });
      assert.equal(run(runId).sessionSeq, 1);
    } },
  ];
  await checkRows(rows);
});

test('a frame of an unknown type that names a run makes the run and tells the page, as before', async () => {
  const runId = app.uid('r_');
  const seen = [];
  const off = app.window.__np.askRunStore.subscribe((id, type) => { seen.push(`${id} ${type}`); });
  await send({ type: 'some-later-type', runId });
  if (typeof off === 'function') off();
  assert.ok(run(runId), 'the run is listed');
  assert.deepEqual(seen, [`${runId} some-later-type`]);
});

test('run-created carries the run\'s own facts and is told once', async () => {
  const runId = app.uid('r_');
  const seen = [];
  const off = app.window.__np.askRunStore.subscribe((id, type) => { seen.push(`${id} ${type}`); });
  await send({ type: 'run-created', runId, title: 'From the CLI', projectDir: '/p', status: 'running', tags: ['kind:bug'] });
  if (typeof off === 'function') off();
  assert.equal(run(runId).title, 'From the CLI');
  assert.deepEqual(run(runId).tags, ['kind:bug']);
  assert.deepEqual(seen, [`${runId} run-created`]);
});

test('a replayed frame is applied once', async () => {
  const runId = app.uid('r_');
  await hello(runId);
  for (let i = 0; i < 2; i += 1) await send({ type: 'sessionHost', runId, seq: 7 });
  assert.equal(run(runId).sessionSeq, 1);
});

test('a frame with its own handler does not fall to the family of its prefix, and each family reaches its part', async () => {
  await checkRows([
    { name: 'actions-changed is not an action-* frame: the running actions are read again', run: async () => {
      app.calls.length = 0;
      await send({ type: 'actions-changed' });
      assert.ok(asked('/api/actions/running'), app.calls.map((c) => c.url).join(' '));
    } },
    { name: 'ask-tool-tabs is not an ask-* frame: a closed chat stays as it is', run: async () => {
      app.calls.length = 0;
      await send({ type: 'ask-tool-tabs', threadId: 'ask_00000001' });
      assert.equal(app.calls.length, 0);
    } },
    { name: 'ask-done moves the spend: the budget is read again', run: async () => {
      app.calls.length = 0;
      await send({ type: 'ask-done', threadId: 'ask_00000001' });
      assert.ok(asked('/api/budget'), app.calls.map((c) => c.url).join(' '));
    } },
    { name: 'ask-message moves no spend', run: async () => {
      app.calls.length = 0;
      await send({ type: 'ask-message', threadId: 'ask_00000001' });
      assert.ok(!asked('/api/budget'));
    } },
    { name: 'design-attached and design-build reach the design parts and make no run', run: async () => {
      await send({ type: 'design-attached', threadId: 'ask_00000001', designId: 'd_0123456789ab' });
      await send({ type: 'design-build', designId: 'd_0123456789ab', buildId: 'b1', runId: 'not_a_run' });
      assert.equal(run('not_a_run'), undefined);
    } },
    { name: 'every *-changed frame lets the next list read ask again', run: async () => {
      let dropped = 0;
      const { fetch } = app.window;
      fetch.dedupInvalidate = () => { dropped += 1; };
      try {
        for (const type of ['projects-changed', 'budget-changed', 'a-new-list-changed', 'flags', 'git']) await send({ type, flags: {}, git: { available: true } });
        await send({ type: 'log', runId: app.uid('r_'), text: 'x' });
      } finally { delete fetch.dedupInvalidate; }
      assert.equal(dropped, 5);
    } },
  ]);
});

test('a log line repaints the badges only when it brought a new run; the runs that listen hear every line', async () => {
  const known = app.uid('r_');
  await hello(known);
  const badge = app.document.querySelector('.nav [data-nav="runs"]');
  const paints = [];
  const watch = new app.window.MutationObserver((l) => paints.push(l.length));
  watch.observe(badge, { childList: true, subtree: true, characterData: true, attributes: true });
  const heard = [];
  const off = app.window.__np.askRunStore.subscribe((id, type) => { heard.push(type); });
  await send({ type: 'log', runId: known, source: 'plan', text: 'one more line' });
  const quiet = paints.length;
  const fresh = app.uid('r_');
  await send({ type: 'log', runId: fresh, source: 'plan', text: 'a run this tab did not start' });
  watch.disconnect();
  if (typeof off === 'function') off();
  assert.deepEqual(heard, ['log', 'log']);
  assert.equal(quiet, 0, 'a line of a known run moves no badge');
  assert.ok(run(fresh), 'the new run is held');
  assert.ok(paints.length > 0, 'and the badge counts it');
});

test('a projects-changed frame reads the projects afresh: the app never joins a read asked before the change', async () => {
  const held = [];
  await app.fresh({ fetchHandler: (u) => (u.endsWith('/api/projects') ? new Promise((r) => { held.push(r); }) : null) });
  app.window.fetch = globalThis.fetch = appFetch;
  const older = appFetch('/api/projects');
  await app.settle(1);
  assert.equal(held.length, 1);
  await send({ type: 'projects-changed' });
  const reads = held.length;
  for (const land of held) land({ ok: true, status: 200, json: async () => ({ projects: [] }), clone() { return this; } });
  await older;
  assert.ok(reads > 1, 'the frame asked again');
});

test('each connection asks once for what every open run did so far, a paused run too', async (t) => {
  const { ws } = app.wsBox;
  const sent = [];
  restoreAfter(t, ws, 'send');
  ws.send = (text) => { sent.push(JSON.parse(text)); };
  const ids = { running: app.uid('r_'), paused: app.uid('r_') };
  const asks = () => Object.values(ids).map((runId) => sent.filter((m) => m.type === 'subscribe' && m.runId === runId).length);
  const listed = () => send({ type: 'hello', runs: Object.entries(ids).map(([status, runId]) => ({ runId, status, title: 'Fix it', projectDir: '/p', kind: 'run' })) });
  await listed();
  await listed();
  assert.deepEqual(asks(), [1, 1], 'a second hello on the same connection asks nothing again');
  ws.dispatch('open', {});
  await listed();
  assert.deepEqual(asks(), [2, 2], 'a new connection asks again: the log has a gap');
});
