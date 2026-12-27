import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { JSDOM } from 'jsdom';
import { readIndexHtml } from '../src/core/read-index-html.mjs';

const appPath = fileURLToPath(new URL('../ui/public/app.js', import.meta.url));

const PROJECT = '/tmp/proj';

async function boot({ fetchHandler, url = 'http://localhost:4317/' } = {}) {
  const dom = new JSDOM(readIndexHtml(), { url });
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

async function settle(window, n = 3) {
  for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 0));
}

function go(window, hash) {
  window.location.hash = hash;
  window.dispatchEvent(new window.Event('hashchange'));
}

const KEY = 'proj-alpha-abcd1234';
const WKS_KEY = 'workspaces/team-a';
const ROW = {
  id: 'fcec04e8', projectKey: KEY, projectName: 'Alpha', projectDir: '/tmp/proj',
  title: 'Implement Log-UX Review Fixes', status: 'done',
  startedAt: '2026-08-17T20:54:42Z', branch: 'worca-cc/log-ux-fcec04e8',
  sourceBranch: 'feat/log-ux', survived: true, added: 12, removed: 3,
  totalCostUsd: 153.21, totalActiveMs: 6000000, mtime: 1,
  pauseReason: null, retainedWork: null, pr: null,
};
const row = (over = {}) => ({ ...ROW, ...over });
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

const DAY = 86400000;
const okBudget = () => ({
  pipelineLimitUsd: 5, totalLimitUsd: 50, resetPeriod: 'monthly',
  windowStartMs: Date.now() - 3 * DAY, windowEndMs: Date.now() + 4 * DAY,
  msUntilReset: 4 * DAY, windowSpendUsd: 12.5, allTimeSpendUsd: 12.5,
  remainingUsd: 37.5, blocked: false,
});

const ok = (body) => Promise.resolve({ ok: true, status: 200, json: async () => body });
const fail = (status, body) => Promise.resolve({ ok: false, status, json: async () => body });

const DETAIL_URL = `/api/history/${KEY}/${ROW.id}`;
const WKS_DETAIL_URL = `/api/workspaces/team-a/runs/${ROW.id}`;
const detailHash = `history/${KEY}/${ROW.id}`;
const wksDetailHash = `history/${WKS_KEY}/${ROW.id}`;

function historyArms(box) {
  return (url) => {
    if (/\/api\/pr\/remotes\?/.test(url)) return box.remotes ? ok(box.remotes) : fail(500, { error: 'git remote failed' });
    if (url.endsWith('/api/history/pr')) return ok({ ok: true });
    if (url.endsWith('/diff')) return fail(404, { error: 'no diff' });
    if (url.split('?')[0].endsWith('/log')) return fail(404, { error: 'no log' });
    if (url.endsWith('/api/history')) return ok({ pipelines: box.rows, ghAvailable: box.gh });
    if (url.endsWith(DETAIL_URL) || url.endsWith(WKS_DETAIL_URL)) return ok(box.detail);
    if (url.endsWith('/api/budget')) return ok(box.budget);
    return null;
  };
}

async function bootShip({ rows = [row()], detail = DETAIL, gh = true, arms = null, deepLink = false, remotes = REMOTES } = {}) {
  const box = { rows, detail, gh, remotes, budget: okBudget() };
  const base = historyArms(box);
  const ctx = await boot({
    fetchHandler: (url, opts) => (arms && arms(url, opts, box)) || base(url, opts),
    url: deepLink ? `http://localhost:4317/#${detailHash}` : 'http://localhost:4317/',
  });
  ctx.box = box;
  ctx.prTokens = () => ctx.calls
    .filter((c) => c.url.endsWith('/api/history/pr') && c.opts.body)
    .map((c) => JSON.parse(c.opts.body).token);
  ctx.dispatchPr = (msg) => ctx.wsBox.ws.dispatch('message', {
    data: JSON.stringify({ type: 'history-pr', done: true, items: [], ...msg }),
  });
  return ctx;
}

async function openDetail(ctx, hash = detailHash) {
  go(ctx.window, hash);
  await settle(ctx.window);
}

const click = (window, node) => node.dispatchEvent(new window.Event('click', { bubbles: true }));

const modalOf = (w) => w.document.querySelector('#shipit-modal');
const isOpen = (w) => !modalOf(w).classList.contains('hidden');
const hdPr = (w) => w.document.querySelector('#hist-detail .hd-pr');
const prPosts = (ctx) => ctx.calls.filter((c) => c.url.endsWith('/api/pr') && c.opts.method === 'POST');

const remote = (name, owner) => ({ name, host: 'github.com', owner, repo: 'repo', slug: `${owner}/repo` });
const REMOTES = { ok: true, remotes: [remote('origin', 'me')],
  defaults: { pushRemote: 'origin', baseRemote: 'origin' }, remembered: null,
  chain: ['feat/log-ux'], defaultBase: 'feat/log-ux', branches: { origin: ['feat/log-ux', 'main'] } };

const TWO_REMOTES = { ...REMOTES, remotes: [remote('origin', 'me'), remote('upstream', 'up')], branches: { origin: ['feat/log-ux', 'main'], upstream: ['feat/log-ux', 'main', 'next'] } };

const member = (memberKey, name, over = {}) => ({
  memberKey, name, projectDir: `/tmp/${name}`, branch: `worca-cc/feat-${name}`, sourceBranch: 'main',
  survived: true, affected: true, added: 5, removed: 1, diffFrozen: true, pr: null, ...over,
});
const API = 'api-00000001', WEB = 'web-00000002';
const wsRow = (members, over = {}) => row({ projectKey: WKS_KEY, target: 'workspace', workspaceName: 'Team A', members, pr: null, ...over });
const WS_DETAIL = { ...DETAIL, state: { ...DETAIL.state, target: 'workspace' },
  results: { summary: { filesNew: 1, filesChanged: 3, linesAdded: 12, linesRemoved: 2 },
    perProject: { [API]: { summary: { filesNew: 1, filesChanged: 1, linesAdded: 7, linesRemoved: 1 } },
                  [WEB]: { summary: { filesNew: 0, filesChanged: 2, linesAdded: 5, linesRemoved: 1 } } } } };
const hdRepos = (w) => w.document.querySelector('#hist-detail .hd-pr-repos');
const crossPosts = (ctx) => ctx.calls.filter((c) => c.url.endsWith('/api/pr/crosslink'));

test('pull requests of several repositories go where the person picked for each; one fails and says why, a retry sends only that one again', async () => {
  let webFails = true;
  const arms = (url, opts) => {
    if (url.endsWith('/api/pr/crosslink')) return ok({ ok: true, edited: [API, WEB], failed: [] });
    if (!(url.endsWith('/api/pr') && opts.method === 'POST')) return null;
    const b = JSON.parse(opts.body);
    if (b.memberKey === WEB && webFails) return fail(500, { error: 'git push failed: denied' });
    return ok({ ok: true, url: `https://x/${b.memberKey}/pull/1`, mergeable: 'MERGEABLE', existed: false, memberKey: b.memberKey });
  };
  const ctx = await bootShip({ detail: WS_DETAIL, arms, remotes: TWO_REMOTES, rows: [wsRow([member(API, 'api'), member(WEB, 'web')])] });
  await openDetail(ctx, wksDetailHash);
  click(ctx.window, hdPr(ctx.window)); await settle(ctx.window, 6);
  const modal = modalOf(ctx.window);
  const [apiRow, webRow] = modal.querySelectorAll('#shipit-repos .shipit-repo');
  const set = (repo, sel, value) => { repo.querySelector(sel).value = value; repo.querySelector(sel).dispatchEvent(new ctx.window.Event('change', { bubbles: true })); };
  set(webRow, '.shipit-repo-push-remote', 'upstream'); set(webRow, '.shipit-repo-base-remote', 'upstream');
  set(webRow, '.shipit-repo-base-branch', 'next');
  modal.querySelector('.shipit-watch-input').click();
  click(ctx.window, modal.querySelector('.shipit-ok')); await settle(ctx.window, 10);

  const bodies = prPosts(ctx).map((c) => JSON.parse(c.opts.body));
  const run = { projectDir: PROJECT, projectKey: WKS_KEY, id: ROW.id, watch: true };
  const webPick = { ...run, memberKey: WEB, pushRemote: 'upstream', baseRemote: 'upstream', baseBranch: 'next' };
  assert.deepEqual(bodies, [{ ...run, memberKey: API, pushRemote: 'origin', baseRemote: 'origin', baseBranch: 'feat/log-ux' }, webPick]);
  assert.equal(isOpen(ctx.window), true, 'stays open on partial failure');
  assert.equal(apiRow.querySelector('.shipit-repo-pick').disabled, true, 'an opened repo is done');
  assert.match(webRow.querySelector('.shipit-repo-status').textContent, /git push failed: denied/);
  assert.equal(crossPosts(ctx).length, 1, 'cross-linked after the round that opened api');
  assert.equal(hdRepos(ctx.window).querySelector('.hd-pr-repo-link').href, 'https://x/api-00000001/pull/1', 'header in step');

  webFails = false;
  click(ctx.window, modal.querySelector('.shipit-ok')); await settle(ctx.window, 10);
  const retry = prPosts(ctx).slice(2).map((c) => JSON.parse(c.opts.body));
  assert.deepEqual(retry, [webPick], 'only the failed repo is retried');
  assert.equal(isOpen(ctx.window), false, 'closes once every picked repo succeeded');
  assert.equal(crossPosts(ctx).length, 2);
  assert.equal(hdPr(ctx.window).hidden, true, 'nothing left to ship');
});

