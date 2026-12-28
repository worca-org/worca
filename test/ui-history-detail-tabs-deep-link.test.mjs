import { test, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import {
  PROJECT, settle, ROW, DETAIL, DETAIL_URL, retainedRow, okBudget, detailHash, historyArms, openDetail, deliverRows, secOf,
} from './helpers/history-detail-boot.mjs';
import { useSharedApp } from './helpers/shared-app-boot.mjs';
import { checkRows } from './helpers/rows.mjs';

const loadBox = { rows: [], detail: DETAIL, budget: okBudget() };
const loadArms = historyArms(loadBox);
const app = useSharedApp({ before, beforeEach, after }, {
  url: `http://localhost:4317/#${detailHash}`,
  resetHash: detailHash,
  fetchHandler: (u, opts) => loadArms(String(u), opts) || Promise.resolve(String(u).includes('/api/projects')
    ? { ok: true, status: 200, json: async () => ({ projects: [{ name: 'proj', path: PROJECT, exists: true }] }) }
    : { ok: true, status: 200, json: async () => ({ config: { steps: {}, customModels: [] }, models: [], efforts: [] }) }),
});

let deepLinked = false;
const bootDetail = async ({ rows = [ROW], detail = DETAIL, budget = okBudget(), arms = null, deepLink = false } = {}) => {
  if (deepLink) {
    assert.equal(deepLinked, false, 'the app loads its address once');
    deepLinked = true;
    Object.assign(loadBox, { rows, detail, budget });
    return { window: app.window, calls: app.calls, wsBox: app.wsBox, box: loadBox };
  }
  const box = { rows, detail, budget };
  const base = historyArms(box);
  await app.fresh({ hash: '', fetchHandler: (url, opts) => (arms && arms(url, opts, box)) || base(url, opts) });
  return { window: app.window, calls: app.calls, wsBox: app.wsBox, box };
};

test('the WORKTREE card reads retained while running and flips released -> retained in place', async () => {
  await checkRows([
    { name: 'the WORKTREE card flips released -> retained without leaving the tab', run: async () => {
      const ctx = await bootDetail({ rows: [], detail: DETAIL, deepLink: true });
      await settle(ctx.window, 5);
      const doc = ctx.window.document;

      const sec = secOf(doc, 'overview');
      assert.equal(sec.hidden, false, 'results-null -> Overview is the default tab');
      const word = () => sec.querySelector('.rov-strip > [data-fact="worktree"] > .rd-kv-v').firstChild.textContent;
      assert.equal(word(), 'Released', 'the deep-link stub carries no retainedWork');

      await deliverRows(ctx, [retainedRow()]);
      assert.equal(secOf(doc, 'overview'), sec, 'the SAME section node is repainted in place');
      assert.equal(sec.hidden, false, 'and the user never left the tab');
      assert.equal(word(), 'Retained');
      assert.equal(sec.querySelectorAll('.rov-strip > [data-fact="worktree"] > .rd-kv-v > .copy-btn').length, 1, 'the repaint replaces, never stacks');
    } },
    { name: 'the WORKTREE card reads retained while the run is still running', run: async () => {
      const ctx = await bootDetail({
        rows: [{ ...ROW, status: 'running' }],
        detail: { ...DETAIL, state: { ...DETAIL.state, status: 'running' } },
      });
      await openDetail(ctx, 'details/overview');
      assert.ok(ctx.calls.some((c) => c.url.endsWith('/api/history')), 'History re-read this row\'s box');
      assert.ok(ctx.calls.some((c) => c.url.endsWith(DETAIL_URL)), 'the detail was fetched for this row');
      const sec = secOf(ctx.window.document, 'overview');
      const cell = sec.querySelector('.rov-strip > [data-fact="worktree"] > .rd-kv-v');
      assert.equal(cell.firstChild.textContent, 'Retained');
      const copy = cell.querySelector('.copy-btn');
      assert.equal(copy.title, '/tmp/wt', 'and it names the worktree it just called retained');
      assert.match(copy.textContent, /\/tmp\/wt/, 'in the labelled copy button');
      assert.equal(copy.classList.contains('hd-branch-copy'), false, 'never the header\'s branch copy');
    } },
  ]);
});
