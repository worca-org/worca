import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { JSDOM } from 'jsdom';
import { useDomRelease } from './helpers/jsdom-release.mjs';
import { checkRows } from './helpers/rows.mjs';
import { readIndexHtml } from '../src/core/read-index-html.mjs';

const trackDom = useDomRelease(afterEach);

const appPath = fileURLToPath(new URL('../ui/public/app.js', import.meta.url));
const PROJECT = '/tmp/proj';
const DAY = 86400000;

const okBudget = () => ({
  pipelineLimitUsd: 5, totalLimitUsd: 50, resetPeriod: 'monthly',
  windowStartMs: Date.now() - 3 * DAY, windowEndMs: Date.now() + 4 * DAY,
  msUntilReset: 4 * DAY, windowSpendUsd: 12.5, allTimeSpendUsd: 12.5,
  remainingUsd: 37.5, blocked: false,
});

async function boot({ budget = okBudget(), fetchHandler } = {}) {
  const dom = trackDom(new JSDOM(readIndexHtml(), { url: 'http://localhost:4317/' }));
  const { window } = dom;
  window.Element.prototype.scrollIntoView = function () {};
  const wsBox = { ws: null };
  window.WebSocket = class {
    constructor() { this.readyState = 1; this._listeners = {}; wsBox.ws = this; }
    send() {} close() {}
    addEventListener(type, fn) { (this._listeners[type] ||= []).push(fn); }
    dispatch(type, evt) { (this._listeners[type] || []).forEach((fn) => fn(evt)); }
  };
  const box = { budget };
  const fetchCalls = [];
  window.fetch = (url, opts) => {
    const u = String(url);
    fetchCalls.push({ url: u, opts: opts || {} });
    if (fetchHandler) { const r = fetchHandler(u, opts || {}); if (r) return r; }
    if (u.includes('/api/budget')) {
      return Promise.resolve({ ok: true, status: 200, json: async () => box.budget });
    }
    if (u.includes('/api/resume')) {
      return Promise.resolve({ ok: true, status: 200, json: async () => ({ ok: true, runId: 'r-new', pipelineId: 'pl_1' }) });
    }
    if (u.includes('/api/projects')) {
      return Promise.resolve({ ok: true, status: 200, json: async () => ({ projects: [{ name: 'proj', path: PROJECT, exists: true }] }) });
    }
    return Promise.resolve({ ok: true, status: 200, json: async () => ({ config: { steps: {}, customModels: [] }, models: [], efforts: [] }) });
  };
  for (const k of ['window', 'document', 'location', 'localStorage', 'WebSocket', 'fetch', 'navigator']) {
    try { Object.defineProperty(globalThis, k, { value: window[k], configurable: true, writable: true }); } catch {}
  }
  globalThis.window = window; globalThis.document = window.document;
  await import(pathToFileURL(appPath).href + `?b=${Date.now()}_${Math.random()}`);
  await new Promise((r) => setTimeout(r, 0));
  const tick = () => new Promise((r) => setTimeout(r, 0));
  const recv = (obj) => wsBox.ws.dispatch('message', { data: JSON.stringify(obj) });
  const showRunning = () => {
    window.localStorage.removeItem('worca-cc.runs.last');
    window.location.hash = 'running'; window.dispatchEvent(new window.Event('hashchange'));
  };
  const showHistory = () => { window.location.hash = 'history'; window.dispatchEvent(new window.Event('hashchange')); };
  const showDetail = (key, id) => { window.location.hash = `history/${key}/${id}`; window.dispatchEvent(new window.Event('hashchange')); };
  const settle = async (n = 3) => { for (let i = 0; i < n; i++) await tick(); };
  await tick();
  return { window, wsBox, box, fetchCalls, tick, recv, showRunning, showHistory, showDetail, settle };
}

const groupRow = (ctx, sel) => ctx.window.document.querySelector(`#runs-list .runs-row${sel}`);

async function pausedRun(ctx, reason, detail = undefined) {
  ctx.showRunning();
  ctx.recv({
    type: 'hello',
    runs: [{ runId: 'r1', title: 'Feat', projectDir: PROJECT, status: 'running', startedAt: '00:00:00', pipelineId: 'pl_1' }],
  });
  await ctx.tick();
  ctx.recv({ type: 'done', runId: 'r1', status: 'paused', reason, ...(detail !== undefined ? { detail } : {}) });
  await ctx.settle();
  return groupRow(ctx, '[data-run-id="r1"]');
}

async function openRunPage(ctx, runId = 'r1') {
  ctx.window.location.hash = `running/${runId}`;
  ctx.window.dispatchEvent(new ctx.window.Event('hashchange'));
  await ctx.settle();
  return ctx.window.document.querySelector('#run-detail');
}
const needRow = (page) => page.querySelector('.rd-sheet.rov > .rov-lead > .rov-need');
const needAct = (row, id) => [...row.querySelectorAll('[data-act]')].find((el) => el.dataset.act === id) || null;

test('Continue without cap: confirm -> exactly one resume POST with ignoreCostCap:true; cancel posts nothing', async () => {
  const ctx = await boot();
  await pausedRun(ctx, 'cost_pipeline');
  const page = await openRunPage(ctx);
  await checkRows([
    { name: 'Continue without cap: cancelling the confirm posts nothing', run: async () => {
      needAct(needRow(page), 'cost-override').click();
      await ctx.tick();
      ctx.window.document.querySelector('#confirm-cancel').click();
      await ctx.tick();
      await ctx.tick();
      assert.equal(ctx.fetchCalls.filter((c) => c.url.includes('/api/resume')).length, 0);
    } },
    { name: 'Continue without cap: confirm modal -> single resume POST with ignoreCostCap:true', run: async () => {
      needAct(needRow(page), 'cost-override').click();
      await ctx.tick();
      const modal = ctx.window.document.querySelector('#confirm-modal');
      assert.equal(modal.classList.contains('hidden'), false, 'override asks for confirmation first');
      const before = ctx.fetchCalls.filter((c) => c.url.includes('/api/resume')).length;
      assert.equal(before, 0, 'nothing posted until the user confirms');
      ctx.window.document.querySelector('#confirm-ok').click();
      await ctx.tick();
      await ctx.tick();
      const posts = ctx.fetchCalls.filter((c) => c.url.includes('/api/resume'));
      assert.equal(posts.length, 1, 'exactly one resume POST');
      assert.deepEqual(JSON.parse(posts[0].opts.body), { pipelineId: 'pl_1', baseCheck: true, ignoreCostCap: true });
    } },
  ]);
});

