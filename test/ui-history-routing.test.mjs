import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { JSDOM } from 'jsdom';
import { useDomRelease } from './helpers/jsdom-release.mjs';
import { checkRows } from './helpers/rows.mjs';
import { useAppTimers } from './helpers/app-timers.mjs';
import { settle } from './helpers/wait.mjs';
import { readIndexHtml } from '../src/core/read-index-html.mjs';

const trackDom = useDomRelease(afterEach);

const appPath = fileURLToPath(new URL('../ui/public/app.js', import.meta.url));

const PROJECT = '/tmp/proj';

async function boot({ fetchHandler, url = 'http://localhost:4317/' } = {}) {
  const dom = trackDom(new JSDOM(readIndexHtml(), { url }));
  const { window } = dom;

  window.Element.prototype.scrollIntoView = function () {};

  const wsBox = { ws: null };
  window.WebSocket = class {
    constructor() {
      this.readyState = 1;
      this._listeners = {};
      wsBox.ws = this;
    }
    send() {}
    close() {}
    addEventListener(type, fn) {
      (this._listeners[type] ||= []).push(fn);
    }
    dispatch(type, evt) {
      (this._listeners[type] || []).forEach((fn) => fn(evt));
    }
  };

  const calls = [];
  window.fetch = (u, opts) => {
    calls.push({ url: String(u), opts: opts || {} });
    if (fetchHandler) {
      const r = fetchHandler(String(u), opts || {});
      if (r) return r;
    }
    if (String(u).includes('/api/projects')) {
      return Promise.resolve({
        ok: true,
        status: 200,
        json: async () => ({ projects: [{ name: 'proj', path: PROJECT, exists: true }] }),
      });
    }
    return Promise.resolve({
      ok: true,
      status: 200,
      json: async () => ({ config: { steps: {}, customModels: [] }, models: [], efforts: [] }),
    });
  };

  for (const k of ['window', 'document', 'location', 'localStorage', 'WebSocket', 'fetch', 'navigator']) {
    try {
      Object.defineProperty(globalThis, k, { value: window[k], configurable: true, writable: true });
    } catch {}
  }
  globalThis.window = window;
  globalThis.document = window.document;

  await import(pathToFileURL(appPath).href + `?b=${Date.now()}_${Math.random()}`);
  await new Promise((r) => setTimeout(r, 0));

  return { window, calls, wsBox };
}

function go(window, hash) {
  window.location.hash = hash;
  window.dispatchEvent(new window.Event('hashchange'));
}

function slide(window) {
  window.document.getElementById('runs-shell').dataset.layout = 'slide';
}
function split(window) {
  window.document.getElementById('runs-shell').dataset.layout = 'split';
}

const KEY = 'proj-alpha-abcd1234';
const ROW = {
  id: 'fcec04e8', projectKey: KEY, projectName: 'Alpha', projectDir: '/tmp/proj',
  title: 'Implement Log-UX Review Fixes', status: 'done',
  startedAt: '2026-08-17T20:54:42Z', branch: 'worca-cc/log-ux-fcec04e8',
  sourceBranch: 'feat/log-ux', survived: true, added: 12, removed: 3,
  totalCostUsd: 153.21, totalActiveMs: 6000000, mtime: 1,
};
const DETAIL = {
  state: {
    id: ROW.id, title: ROW.title, status: 'done', startedAt: ROW.startedAt,
    stepper: null, steps: [], subAgents: [], totalCostUsd: 153.21, totalActiveMs: 6000000,
    branch: { source: 'feat/log-ux', feature: ROW.branch, worktreeDir: '/tmp/wt' },
    prompt: 'Fix the log UX.',
  },
  results: null, overview: null, clarify: { questions: [], answers: [] },
  reviews: [], stepQuestions: [], artifacts: [], auditMarkdown: '# saved',
};

const ok = (body) => Promise.resolve({ ok: true, status: 200, json: async () => body });

function handlerFor(rows, detail = DETAIL) {
  return (url) => {
    if (url.endsWith('/api/history/pr')) return ok({ ok: true });
    if (url.endsWith('/diff')) return null;
    if (url.split('?')[0].endsWith('/log')) return null;
    if (url.endsWith('/api/history')) return ok({ pipelines: rows, ghAvailable: false });
    for (const r of rows) {
      const key = String(r.projectKey || '');
      const detailUrl = key.startsWith('workspaces/')
        ? `/api/workspaces/${key.slice('workspaces/'.length)}/runs/${r.id}`
        : `/api/history/${key}/${r.id}`;
      if (url.endsWith(detailUrl)) return ok(detail);
    }
    return null;
  };
}

const handler = handlerFor([ROW]);

const detailHash = `history/${KEY}/${ROW.id}`;

async function openDetail(ctx) {
  go(ctx.window, detailHash);
  await settle(ctx.window);
  return ctx.window.document.querySelector('#hist-shell');
}

test('#history/<key>/<id> opens the detail screen and fetches the keyed detail URL', async () => {
  const { window, calls } = await boot({ fetchHandler: handler });
  go(window, detailHash);
  await settle(window);
  const shell = window.document.querySelector('#hist-shell');
  assert.ok(shell, '#hist-shell must exist');
  assert.ok(shell.classList.contains('detail-open'), 'the shell slides to the detail screen');
  assert.ok(calls.some((c) => c.url.includes(`/api/history/${KEY}/${ROW.id}`)), 'keyed detail URL fetched');
  assert.equal(window.document.querySelector('#hist-detail .hd-title').textContent, ROW.title);
});

test('back/Back button/Escape: side by side keeps the saved run, the slide layout returns to the list', async (t) => {
  const ctx = await boot({ fetchHandler: handler });
  await checkRows([
    { name: 'back to #history: side by side it reopens the saved run; in the slide it closes the detail screen', run: async () => {
      split(ctx.window);
      const shell = await openDetail(ctx);
      assert.ok(shell.classList.contains('detail-open'));

      go(ctx.window, 'history');
      await settle(ctx.window);
      assert.equal(ctx.window.location.hash.replace(/^#/, ''), detailHash, 'side by side the pane keeps the saved run');
      assert.ok(shell.classList.contains('detail-open'));

      slide(ctx.window);
      go(ctx.window, 'history');
      await settle(ctx.window);
      assert.equal(ctx.window.location.hash, '#runs', 'the legacy bare hash lands on #runs');
      assert.equal(shell.classList.contains('detail-open'), false, 'the pane slides back to the list');
    } },
    { name: 'the Back button returns to the list in both layouts', run: async () => {
      split(ctx.window);
      let shell = await openDetail(ctx);
      const back = ctx.window.document.querySelector('#hist-detail .hd-back');
      assert.ok(back, 'the detail header carries a Back button');

      back.dispatchEvent(new ctx.window.Event('click', { bubbles: true }));
      await settle(ctx.window);
      assert.equal(ctx.window.location.hash.replace(/^#/, ''), 'runs');
      assert.equal(shell.classList.contains('detail-open'), false);

      slide(ctx.window);
      shell = await openDetail(ctx);
      ctx.window.document.querySelector('#hist-detail .hd-back')
        .dispatchEvent(new ctx.window.Event('click', { bubbles: true }));
      await settle(ctx.window);
      assert.equal(ctx.window.location.hash.replace(/^#/, ''), 'runs');
      assert.equal(shell.classList.contains('detail-open'), false);
    } },
    { name: 'Escape with the detail open and no modal: side by side it keeps the pane; in the slide it navigates back', run: async () => {
      split(ctx.window);
      const shell = await openDetail(ctx);

      ctx.window.document.dispatchEvent(new ctx.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      await settle(ctx.window);
      assert.equal(ctx.window.location.hash.replace(/^#/, ''), detailHash,
        'split: Escape on the glance does nothing, the list is already in view (D16)');
      assert.ok(shell.classList.contains('detail-open'));

      slide(ctx.window);
      ctx.window.document.dispatchEvent(new ctx.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      await settle(ctx.window);
      assert.equal(ctx.window.location.hash.replace(/^#/, ''), 'runs');
      assert.equal(shell.classList.contains('detail-open'), false);
    } },
    { name: 'slide layout: going back to the list empties the saved host after the slide; a run re-opened during the slide keeps its screen', run: async () => {
      const doc = ctx.window.document;
      slide(ctx.window);
      const timers = useAppTimers(t);
      const hop = async (hash) => { go(ctx.window, hash); await timers.settle(); };
      try {
        await hop(detailHash);
        await hop('runs');
        await timers.advance(600);
        assert.equal(doc.querySelector('#hist-detail').children.length, 0, 'no stale screen left in the page host');
        await hop(detailHash);
        await hop('runs');
        await hop(detailHash);
        await timers.advance(600);
        assert.ok(doc.querySelector('#hist-detail .hd'), 'the re-opened screen survives the earlier clear');
      } finally { t.mock.timers.reset(); }
    } },
  ]);
});

test('Escape is swallowed while a modal owns it', async () => {
  const ctx = await boot({ fetchHandler: handler });
  slide(ctx.window);
  const shell = await openDetail(ctx);
  ctx.window.document.querySelector('#confirm-modal').classList.remove('hidden');

  ctx.window.document.dispatchEvent(new ctx.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  await settle(ctx.window);
  assert.equal(ctx.window.location.hash.replace(/^#/, ''), detailHash, 'the modal owns Escape, not the router');
  assert.ok(shell.classList.contains('detail-open'), 'the detail screen stays open');
});

test('Escape is swallowed while ANY pop-up is up, not only the ones a list named (interface mode, a schedule sheet)', async () => {
  await checkRows([
    { name: 'the interface-mode dialog over the detail screen', run: async () => {
      const ctx = await boot({ fetchHandler: handler });
      slide(ctx.window);
      const shell = await openDetail(ctx);
      ctx.window.document.querySelector('#mode-modal').classList.remove('hidden');
      ctx.window.document.dispatchEvent(new ctx.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      await settle(ctx.window);
      assert.equal(ctx.window.location.hash.replace(/^#/, ''), detailHash);
      assert.ok(shell.classList.contains('detail-open'));
    } },
    { name: 'a pop-up built by a module (the schedule sheet\'s .viewer-modal)', run: async () => {
      const ctx = await boot({ fetchHandler: handler });
      slide(ctx.window);
      const shell = await openDetail(ctx);
      const doc = ctx.window.document;
      doc.body.append(Object.assign(doc.createElement('div'), { className: 'viewer-modal sched-modal' }));
      doc.dispatchEvent(new ctx.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      await settle(ctx.window);
      assert.equal(ctx.window.location.hash.replace(/^#/, ''), detailHash);
      assert.ok(shell.classList.contains('detail-open'));
    } },
  ]);
});

test('unknown id renders the detail error state with a working Back', async () => {
  const missing = (url) => {
    if (url.endsWith('/api/history/pr')) return ok({ ok: true });
    if (url.endsWith('/api/history')) return ok({ pipelines: [], ghAvailable: false });
    if (url.endsWith(`/api/history/${KEY}/nope1234`)) {
      return Promise.resolve({ ok: false, status: 404, json: async () => ({ error: 'pipeline not found' }) });
    }
    return null;
  };
  const { window } = await boot({ fetchHandler: missing });
  go(window, `history/${KEY}/nope1234`);
  await settle(window);

  const err = window.document.querySelector('#hist-detail .hd-error');
  assert.ok(err, 'the detail header carries an error slot');
  assert.equal(err.hidden, false, 'the error slot is revealed');
  assert.match(err.textContent, /Could not load run/);

  slide(window);
  window.document.querySelector('#hist-detail .hd-back').dispatchEvent(new window.Event('click', { bubbles: true }));
  await settle(window);
  assert.equal(window.location.hash.replace(/^#/, ''), 'runs');
  assert.equal(window.document.querySelector('#hist-shell').classList.contains('detail-open'), false);
});

test('deep-link boot opens the detail directly and upgrades the stub record when both endpoints answer', async () => {
  await checkRows([
    { name: 'deep-link boot opens the detail directly (the list still loads behind it)', run: async () => {
      const { window, calls } = await boot({
        fetchHandler: handler,
        url: `http://localhost:4317/#${detailHash}`,
      });
      await settle(window, 4);
      assert.ok(window.document.querySelector('#hist-shell').classList.contains('detail-open'));
      assert.ok(calls.some((c) => c.url.includes(`/api/history/${KEY}/${ROW.id}`)));
      assert.ok(calls.some((c) => c.url === '/api/history'), 'the list loads behind the detail');
      assert.ok(window.document.querySelector(`#runs-list .runs-row[data-pipeline-id="${ROW.id}"]`),
        'and its row is in the list beside the pane');
    } },
    { name: 'deep-link boot with BOTH endpoints live still upgrades the record from the stub', run: async () => {
      const titleless = { ...DETAIL, state: { ...DETAIL.state, title: '' } };
      const { window } = await boot({
        fetchHandler: handlerFor([ROW], titleless),
        url: `http://localhost:4317/#${detailHash}`,
      });
      await settle(window, 5);
      assert.equal(
        window.document.querySelector('#hist-detail .hd-title').textContent,
        ROW.title,
        'the authoritative list row won — not the raw run id from the stub',
      );
      assert.equal(
        window.document.querySelector('#hist-detail .hd-branch-name').textContent,
        ROW.branch,
        'the branch row painted from the upgraded record too',
      );
    } },
  ]);
});
