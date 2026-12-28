import { test, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { useSharedApp } from './helpers/shared-app-boot.mjs';
import { checkRows } from './helpers/rows.mjs';
import { PROJECT, settle, go, KEY, WKS_KEY, ROW, row, DETAIL, okBudget, ok, fail, remote, REMOTES, historyArms as shipArms } from './helpers/history-shipit-fixtures.mjs';

const realMarkdown = async () => ({ marked: (await import('marked')).marked, createDOMPurify: (await import('dompurify')).default });

const app = useSharedApp({ before, beforeEach, after }, {
  hooks: { askMarkdown: realMarkdown },
  fetchHandler: (u) => Promise.resolve(String(u).includes('/api/projects')
    ? { ok: true, status: 200, json: async () => ({ projects: [{ name: 'proj', path: PROJECT, exists: true }] }) }
    : { ok: true, status: 200, json: async () => ({ config: { steps: {}, customModels: [] }, models: [], efforts: [] }) }),
});

async function boot({ fetchHandler, hooks = null } = {}) {
  await app.fresh({ fetchHandler, ...(hooks ? { hooks } : {}) });
  return { window: app.window, calls: app.calls, wsBox: app.wsBox };
}

let DETAIL_URL, WKS_DETAIL_URL, detailHash, wksDetailHash;

const newRun = () => {
  ROW.id = app.uid('fcec04e8-');
  DETAIL.state.id = ROW.id;
  DETAIL_URL = `/api/history/${KEY}/${ROW.id}`;
  WKS_DETAIL_URL = `/api/workspaces/team-a/runs/${ROW.id}`;
  detailHash = `history/${KEY}/${ROW.id}`;
  wksDetailHash = `history/${WKS_KEY}/${ROW.id}`;
};
beforeEach(newRun);

const historyArms = (box) => shipArms(box, () => [DETAIL_URL, WKS_DETAIL_URL]);

async function bootShip({ rows = [row()], detail = DETAIL, gh = true, prHosts = null, arms = null, remotes = REMOTES, hooks = null } = {}) {
  const box = { rows, detail, gh, prHosts, remotes, budget: okBudget() };
  const base = historyArms(box);
  const ctx = await boot({
    fetchHandler: (url, opts) => (arms && arms(url, opts, box)) || base(url, opts),
    hooks,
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
const hdPr = (w) => w.document.querySelector('#hist-detail .hd-pr');
const hdPrLink = (w) => w.document.querySelector('#hist-detail .hd-pr-link');
const prPosts = (ctx) => ctx.calls.filter((c) => c.url.endsWith('/api/pr') && c.opts.method === 'POST');

const prArm = (...answers) => (url, opts) => (url.endsWith('/api/pr') && opts.method === 'POST' ? answers.shift() : null);
const PR_OK = { ok: true, url: 'https://x/pull/7', mergeable: 'MERGEABLE', existed: false };

const FORK_REMOTES = { ok: true,
  remotes: [remote('origin', 'me'), remote('upstream', 'up')],
  defaults: { pushRemote: 'origin', baseRemote: 'upstream' }, remembered: null,
  chain: ['feat/log-ux'], defaultBase: 'feat/log-ux',
  branches: { origin: ['feat/log-ux', 'main'], upstream: ['feat/log-ux', 'main'] } };
const baseSelOf = (modal) => modal.querySelector('.shipit-base-branch');
const remotesCalls = (ctx) => ctx.calls.filter((c) => /\/api\/pr\/remotes\?/.test(c.url));
const optionValues = (sel) => [...sel.options].map((o) => o.value);

async function openModal(ctx) {
  await openDetail(ctx);
  const btn = hdPr(ctx.window);
  assert.equal(btn.hidden, false, 'an eligible, resolved run offers Create PR');
  click(ctx.window, btn);
  await settle(ctx.window);
  return modalOf(ctx.window);
}

test('the modal offers the remotes of the project, Create PR sends every pick of the person, and a refusal says so and keeps them', async () => {
  const ctx = await bootShip({ remotes: FORK_REMOTES, arms: prArm(fail(500, { error: 'git push failed: denied' }), ok(PR_OK)) });
  const modal = await openModal(ctx);
  await checkRows([
    { name: 'the modal loads the project remotes into both selects with the server defaults', run: async () => {
      assert.equal(modal.querySelector('.shipit-remotes').hidden, false);
      const pushSel = modal.querySelector('.shipit-push-remote');
      const baseSel = modal.querySelector('.shipit-base-remote');
      assert.deepEqual(optionValues(pushSel), ['origin', 'upstream']);
      assert.deepEqual(optionValues(baseSel), ['origin', 'upstream']);
      assert.equal(pushSel.value, 'origin');
      assert.equal(baseSel.value, 'upstream');
      assert.equal(baseSelOf(modal).value, 'feat/log-ux', 'the summary line offers the run\'s source');
      const req = remotesCalls(ctx)[0];
      assert.ok(req && req.url.includes(`projectKey=${KEY}`) && req.url.includes(`id=${ROW.id}`), 'resolved by key + id');
    } },
    { name: 'Create PR sends every pick, and once more after a refusal', run: async () => {
      const field = (sel) => modal.querySelector(sel);
      const set = (sel, value) => { field(sel).value = value; field(sel).dispatchEvent(new ctx.window.Event('change', { bubbles: true })); };
      set('.shipit-push-remote', 'upstream'); set('.shipit-base-remote', 'origin'); set('.shipit-base-branch', 'main');
      set('.shipit-title-input', 'Log pages'); set('.shipit-desc-input', 'Why it matters');
      for (const sel of ['.shipit-draft-input', '.shipit-watch-input', '.release-row-add']) field(sel).click();
      set('.release-row-input', 'v2.1.0');
      const picked = { projectDir: '/tmp/proj', projectKey: KEY, id: ROW.id, pushRemote: 'upstream', baseRemote: 'origin', baseBranch: 'main',
        title: 'Log pages', body: 'Why it matters', draft: true, watch: true, release: { version: 'v2.1.0' } };
      for (const refused of [true, false]) {
        click(ctx.window, field('.shipit-ok'));
        await settle(ctx.window, 6);
        assert.deepEqual(JSON.parse(prPosts(ctx).at(-1).opts.body), picked);
        assert.equal(modal.classList.contains('hidden'), !refused);
        assert.equal(hdPrLink(ctx.window).hidden, refused);
        if (refused) assert.match(field('.card-alert').textContent, /git push failed: denied/);
      }
      assert.equal(prPosts(ctx).length, 2);
    } },
  ]);
});

