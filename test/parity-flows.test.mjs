import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PAGES, FLOWS, chromePath, chromeArgs, CRAWL_CHROME_ARGS, DONE_WORDS, FlowError, flowError, go, newPage } from '../tools/parity/flows.mjs';

test('the 9 main pages with their hashes and views', () => {
  const seed = { projectKey: 'k1', pipelineId: 'p1', runId: 'r1', threadId: 't1', heldRunId: 'r2' };
  assert.deepEqual(PAGES.map((p) => [p.name, p.hash(seed), p.view]), [
    ['chat-home', '#chat/new', 'chat'], ['chat-thread', '#chat/t1', 'chat'], ['new-run', '#new', 'new'],
    ['runs', '#runs', 'runs'], ['live-run', '#running/r2', 'runs'], ['history', '#history/k1/p1', 'runs'],
    ['settings', '#settings', 'settings'], ['labs', '#settings/experimental', 'settings'], ['stats', '#stats', 'stats']]);
});

test('the 6 flows: the 5 of slice 2 plus opening the finished run in History', () => {
  assert.deepEqual(FLOWS.map((f) => f.name), ['open-pages', 'chat-send', 'run-finish', 'history-open', 'setting-persists', 'labs-flag']);
});

test('history-open without a finished run fails with a fixed reason, and refuses an odd pipeline id', async () => {
  const flow = FLOWS.find((f) => f.name === 'history-open');
  await assert.rejects(flow.run({ page: {}, state: {} }), (e) => e instanceof FlowError && e.message === 'no finished run to open (run-finish failed)');
  await assert.rejects(flow.run({ page: {}, state: { finished: { pipelineId: 'a"]b' } } }), (e) => e instanceof FlowError && /unexpected pipeline id/.test(e.message));
});

test('DONE_WORDS are the History words for a finished run', () => {
  assert.ok(DONE_WORDS.includes('Ready to ship'));
  assert.equal(DONE_WORDS.includes('Needs you'), false);
});

test('flowError keeps our own reasons and drops foreign message text (no page data in a snapshot)', () => {
  const canary = 'parity-canary-7f3e';
  const pw = Object.assign(new Error(`locator.waitFor: Timeout 30000ms exceeded. waiting for text "${canary}"`), { name: 'TimeoutError' });
  const page = { parityErrors: ['GET /api/x -> 500'], parityPageErrors: 2 };
  const r = flowError(pw, page);
  assert.deepEqual(r, { error: 'TimeoutError in locator.waitFor', apiErrors: ['GET /api/x -> 500'], pageErrors: 2 });
  assert.equal(JSON.stringify(flowError(new Error(canary))).includes(canary), false);
  assert.equal(flowError(new FlowError('live run handed off before capture')).error, 'live run handed off before capture');
});

test('chromePath prefers CHROME_BIN and fails with a hint', () => {
  assert.equal(chromePath({ CHROME_BIN: '/x/chrome' }, () => true), '/x/chrome');
  assert.throws(() => chromePath({}, () => false), /set CHROME_BIN/);
});

test('CRAWL_CHROME_ARGS holds every flag that two runs of one tree need to give the same pixels', () => {
  assert.deepEqual([...CRAWL_CHROME_ARGS].sort(), ['--disable-gpu', '--disable-gpu-rasterization', '--disable-lcd-text', '--disable-partial-raster',
    '--font-render-hinting=none', '--force-color-profile=srgb', '--num-raster-threads=1', '--password-store=basic', '--use-mock-keychain']);
});

test('chromeArgs: every parity Chrome gets the deterministic raster flags, plus no sandbox when asked or as root', () => {
  assert.deepEqual(chromeArgs({}, 501), CRAWL_CHROME_ARGS);
  assert.deepEqual(chromeArgs({ CHROME_NO_SANDBOX: '1' }, 501), [...CRAWL_CHROME_ARGS, '--no-sandbox', '--disable-dev-shm-usage']);
  assert.deepEqual(chromeArgs({}, 0).slice(-2), ['--no-sandbox', '--disable-dev-shm-usage']);
});

test('newPage keeps a count of page errors and the path and status of a failed API call, never text of the page', async () => {
  const browserPage = Object.assign(new EventEmitter(), { goto: async () => {} });
  const page = await newPage({ newContext: async () => ({ newPage: async () => browserPage }) }, { port: 1 });
  page.emit('pageerror', new Error('cannot read page-canary'));
  page.emit('response', { url: () => 'http://localhost:1/api/x?name=page-canary', status: () => 500, statusText: () => 'page-canary', request: () => ({ method: () => 'GET' }) });
  assert.equal(page.parityPageErrors, 1);
  assert.deepEqual(page.parityErrors, ['GET /api/x -> 500']);
});

test('go returns only once the page has no lookup under way, or after the time limit for that', async () => {
  for (const end of ['resolve', 'reject']) {
    const idle = Promise.withResolvers(); const asked = Promise.withResolvers();
    let back = false;
    const nothing = async () => {};
    const page = { evaluate: nothing, reload: nothing, waitForFunction: nothing, waitForSelector: nothing, waitForLoadState: (state) => { asked.resolve(state); return idle.promise; } };
    const went = go(page, '#runs', 'runs').then(() => { back = true; });
    assert.equal(await Promise.race([asked.promise, went]), 'networkidle');
    await new Promise(setImmediate);
    assert.equal(back, false);
    idle[end](new Error('Timeout 10000ms exceeded'));
    await went;
  }
});
