import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { previewText, REPORT_PREVIEW_DEBOUNCE_MS } from '../ui/public/report-run.mjs';
import { useSharedApp, restoreAfter } from './helpers/shared-app-boot.mjs';
import { runPageOn } from './helpers/run-page-boot.mjs';
import { checkRows } from './helpers/rows.mjs';
import { useAppTimers } from './helpers/app-timers.mjs';
import { backdropClick, pressEscape, discardPrompt, discardChanges } from './helpers/popups.mjs';

const app = useSharedApp({ before, beforeEach: () => {}, after }, {
  setup: (window) => window.addEventListener('click', (e) => { if (e.target.closest?.('a[href^="https:"]')) e.preventDefault(); }),
});
const openPage = runPageOn(app);

const PKEY = 'proj-alpha-11111111';
const PID = 'abc123de';

const REPORT = {
  payload: { schemaVersion: 1, reason: 'too-slow', run: { id: PID },
             included: { paths: false, prompt: false },
             app: { worca: '1.2.0' }, steps: [], subAgents: [] },
  issue: { url: 'https://github.com/worca-org/worca/issues/new?labels=too-slow',
           truncated: false, filename: `worca-run-report-${PID}-too-slow.json` },
};

const FILED_URL = 'https://github.com/worca-org/worca/issues/512';
const FILED = { ok: true, url: FILED_URL, labeled: true };

async function boot({ fetchHandler, clipboard = null, t = null } = {}) {
  const ctx = await openPage({ fetchHandler });
  if (clipboard) {
    restoreAfter(t, ctx.window.navigator, 'clipboard');
    Object.defineProperty(ctx.window.navigator, 'clipboard', { value: clipboard, configurable: true });
  }
  return ctx;
}

const click = (w, el) => el.dispatchEvent(new w.MouseEvent('click', { bubbles: true, cancelable: true }));
const esc = (w) => w.document.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
const settle = async (w, n = 4) => { for (let i = 0; i < n; i += 1) await new Promise((r) => w.setTimeout(r, 0)); };
const slideLayout = (w, t) => {
  const shell = w.document.getElementById('runs-shell');
  const was = shell.dataset.layout;
  t.after(() => { if (was === undefined) delete shell.dataset.layout; else shell.dataset.layout = was; });
  shell.dataset.layout = 'slide';
};
const go = (w, hash) => { w.location.hash = hash; w.dispatchEvent(new w.Event('hashchange')); };
const reportPosts = (ctx) => ctx.calls.filter((c) => /\/report$/.test(c.url) && c.opts.method === 'POST');
const issuePosts = (ctx) => ctx.calls.filter((c) => /\/report-issue$/.test(c.url) && c.opts.method === 'POST');

const jsonRes = (status, body) => Promise.resolve({
  ok: status < 400, status, json: async () => body, text: async () => JSON.stringify(body),
});

const DETAIL_HASH = `history/${PKEY}/${PID}`;

const ROW = {
  id: PID, projectKey: PKEY, projectName: 'Alpha', projectDir: '/tmp/proj',
  title: 'Alpha', status: 'done', startedAt: '2026-06-01T00:00:00Z',
  branch: 'worca-cc/alpha-abc123de', sourceBranch: 'dev', survived: true,
  added: 12, removed: 3, totalCostUsd: 4.21, totalActiveMs: 640000, mtime: 1,
  pauseReason: null, retainedWork: null,
};

const DETAIL = {
  state: {
    id: PID, title: 'Alpha', status: 'done', startedAt: ROW.startedAt,
    stepper: null, steps: [], subAgents: [], totalCostUsd: 4.21, totalActiveMs: 640000,
    branch: { source: 'dev', feature: ROW.branch, worktreeDir: '/tmp/wt' },
    prompt: 'do the thing',
  },
  results: null, overview: null, clarify: { questions: [], answers: [] },
  reviews: [], stepQuestions: [], artifacts: [], auditMarkdown: '# saved',
};

const DAY = 86400000;
const BUDGET = {
  pipelineLimitUsd: 5, totalLimitUsd: 50, resetPeriod: 'monthly',
  windowStartMs: Date.now() - 3 * DAY, windowEndMs: Date.now() + 4 * DAY,
  msUntilReset: 4 * DAY, windowSpendUsd: 12.5, allTimeSpendUsd: 12.5,
  remainingUsd: 37.5, blocked: false,
};

function arms({ report = REPORT, reportStatus = 200, filed = FILED, filedStatus = 200,
                rows = [ROW], detail = DETAIL, pid = PID } = {}) {
  return (url) => {
    if (url.endsWith('/report-issue')) return jsonRes(filedStatus, filed);
    if (url.endsWith('/report')) return jsonRes(reportStatus, report);
    if (url.endsWith('/api/history/pr')) return jsonRes(200, { ok: true });
    if (url.endsWith('/diff')) return jsonRes(404, { error: 'no diff' });
    if (url.split('?')[0].endsWith('/log')) return jsonRes(404, { error: 'no log' });
    if (url.endsWith('/api/history')) return jsonRes(200, { pipelines: rows, ghAvailable: false });
    if (url.endsWith(`/api/history/${PKEY}/${pid}`)) return jsonRes(200, detail);
    if (url.endsWith('/api/budget')) return jsonRes(200, BUDGET);
    return null;
  };
}

async function openHistoryDetail(ctx) {
  go(ctx.window, 'runs');
  await settle(ctx.window, 6);
  go(ctx.window, DETAIL_HASH);
  await settle(ctx.window, 8);
}

async function openHistoryReport(ctx) {
  await openHistoryDetail(ctx);
  const btn = ctx.window.document.querySelector('#hist-detail .hd-report');
  assert.ok(btn, '#hist-detail painted and carries .hd-report');
  click(ctx.window, btn);
  await settle(ctx.window, 8);
  return btn;
}

async function armRunning(ctx, runId) {
  const status = 'running';
  ctx.wsBox.ws.dispatch('open', {});
  ctx.dispatch({
    type: 'hello',
    runs: [{ runId, title: 'Alpha', projectDir: '/tmp/proj', status,
             startedAt: '2026-06-01T00:00:00Z', kind: 'run', pipelineId: PID }],
  });
  ctx.showRunning();
  await settle(ctx.window, 4);
  ctx.dispatch({ type: 'state', runId, status, branch: { feature: ROW.branch } });
  go(ctx.window, `#running/${runId}`);
  await settle(ctx.window, 8);
}

test('the History ⋯ menu carries "Report this run"; it opens the preview modal (two opt-ins, six reasons) and reports the run PIPELINE id', async () => {
  const ctx = await boot({ fetchHandler: arms() });
  await openHistoryDetail(ctx);
  const doc = ctx.window.document;
  const more = doc.querySelector('#hist-detail .hd-bar-more');
  const moreHidden = more.hidden;
  click(ctx.window, more);
  await settle(ctx.window);
  const item = [...doc.querySelectorAll('body > .wfv-menu .menu-item')].find((b) => b.textContent.trim() === 'Report this run');
  const btn = doc.querySelector('#hist-detail .hd-report');
  const menu = { itemHidden: item?.hidden, role: item?.getAttribute('role'), text: item?.textContent.trim(),
    posts: reportPosts(ctx).length, btnHidden: btn?.hidden };
  click(ctx.window, item);
  await settle(ctx.window, 8);
  const modal = doc.getElementById('report-modal');
  await checkRows([
    { name: 'History detail shows "Report this run" and opens the preview modal', run: () => {
      assert.ok(btn, 'the button exists on History detail');
      assert.equal(menu.btnHidden, false, 'a finished run can be reported');
      assert.equal(modal.classList.contains('hidden'), false, 'the preview opens');
      assert.equal(modal.querySelectorAll('#report-optins input[type="checkbox"]').length, 2);
      assert.equal(modal.querySelector('#report-reason').options.length, 6);
    } },
    { name: 'the History ⋯ menu carries "Report this run" and it opens the report modal', run: () => {
      assert.equal(moreHidden, false, 'a finished run shows the ⋯ trigger');
      assert.ok(item, 'the report item lives inside the ⋯ menu');
      assert.equal(menu.itemHidden, false);
      assert.equal(menu.role, 'menuitem');
      assert.equal(menu.text, 'Report this run');
      assert.equal(menu.posts, 0, 'opening the menu builds nothing');
      assert.equal(modal.classList.contains('hidden'), false,
        'the item opens the report modal');
      assert.equal(reportPosts(ctx).length, 1, 'exactly one call, to build the preview');
      assert.match(reportPosts(ctx).at(-1).url, new RegExp(`/api/pipelines/${PID}/report$`),
        'it reports the run PIPELINE id');
    } },
  ]);
});

test('a still-running pipeline reached by DEEP LINK does not offer the button', async () => {
  const pid = 'def45678';
  const ctx = await boot({ fetchHandler: arms({
    pid,
    rows: [],
    detail: { ...DETAIL, state: { ...DETAIL.state, id: pid, status: 'running' } },
  }) });
  go(ctx.window, `history/${PKEY}/${pid}`);
  await settle(ctx.window, 8);
  const btn = ctx.window.document.querySelector('#hist-detail .hd-report');
  assert.ok(btn, 'the button is in the history-detail template');
  assert.equal(btn.hidden, true, 'a run that is still going cannot be reported');
});

test('the preview renders the EXACT payload the endpoint returned', async () => {
  const ctx = await boot({ fetchHandler: arms() });
  await openHistoryReport(ctx);
  const pre = ctx.window.document.getElementById('report-preview');
  assert.deepEqual(JSON.parse(pre.textContent), REPORT.payload, 'the preview is the payload, verbatim');
  assert.equal(ctx.window.document.getElementById('report-issue').getAttribute('href'), REPORT.issue.url,
    'the issue link is the one the server built');
});

test('nothing is posted until the button is pressed, and worca never calls GitHub', async () => {
  const ctx = await boot({ fetchHandler: arms() });
  await openHistoryDetail(ctx);
  assert.equal(reportPosts(ctx).length, 0, 'no report call before the button is pressed');

  click(ctx.window, ctx.window.document.querySelector('#hist-detail .hd-report'));
  await settle(ctx.window, 8);
  assert.equal(reportPosts(ctx).length, 1, 'exactly one call, to build the preview');
  assert.equal(ctx.calls.some((c) => c.url.includes('github.com')), false,
    'worca makes no network call to GitHub');
});

test('ticking an opt-in re-requests the payload and repaints the preview', async () => {
  const ctx = await boot({ fetchHandler: arms() });
  await openHistoryReport(ctx);
  const box = ctx.window.document.querySelector('#report-optins input[data-optin="prompt"]');
  box.checked = true;
  box.dispatchEvent(new ctx.window.Event('change', { bubbles: true }));
  await settle(ctx.window, 8);
  const last = reportPosts(ctx).at(-1);
  assert.deepEqual(JSON.parse(last.opts.body).include, { paths: false, prompt: true },
    'the opt-in state rides the next request');
});

test('the issue link is inert while a rebuild is in flight', async () => {
  let release;
  const gate = new Promise((r) => { release = r; });
  const base = arms();
  const ctx = await boot({ fetchHandler: (url) => (url.endsWith('/report')
    ? gate.then(() => jsonRes(200, REPORT)) : base(url)) });
  await openHistoryDetail(ctx);
  click(ctx.window, ctx.window.document.querySelector('#hist-detail .hd-report'));
  await settle(ctx.window, 4);

  const link = ctx.window.document.getElementById('report-issue');
  assert.equal(link.hasAttribute('href'), false,
    'the link cannot fire with a payload that disagrees with the preview (D24)');
  release();
  await settle(ctx.window, 8);
  assert.equal(link.getAttribute('href'), REPORT.issue.url, 'and it arrives with the payload');
});

test('a failed (error) run\'s Running header shows Report in its group, which asks for the report; a done or stopped one shows none; ⋯ lists Report this run', async () => {
  await checkRows(['done', 'stopped', 'error'].map((status) => ({
    name: `a ${status} run's Running header`,
    run: async () => {
      const ctx = await boot({ fetchHandler: arms({ rows: [{ ...ROW, live: true }] }) });
      const runId = `run-report-${status}`;
      await armRunning(ctx, runId);
      const doc = ctx.window.document;
      assert.ok(doc.querySelector('#run-detail .rd-report').closest('.run-menu-carriers[hidden]'),
        'the run-detail template carries the report carrier, never shown');
      assert.equal(doc.querySelector('#run-detail .rd-report').hidden, true, 'a running run is not offered it');

      ctx.dispatch({ type: 'state', runId, status });
      await settle(ctx.window, 8);
      const header = doc.querySelector('#run-detail .rd-header');
      const shown = (b) => !b.hidden && !b.closest('[hidden]');
      assert.ok(doc.querySelector('#run-detail .rd-row1 > .rd-bar-end .run-menu-carriers[hidden] .rd-report'),
        'the report carrier rides the bar controls in the title row, never shown');
      assert.deepEqual([...doc.querySelectorAll('#run-detail .rd-report')].filter(shown), [], 'the carrier never shows');
      assert.equal(header.querySelector('.rd-history-link'), null, 'no link to click: the saved run opens on its own');
      const heads = [...doc.querySelectorAll('#run-detail [data-head="report"]')].filter(shown);
      if (status === 'error') {
        assert.equal(heads.length, 1, 'a failed run: one Report');
        assert.ok(heads[0].closest('.rd-row1 > .rd-bar-end > .rd-bar-result'), 'in the header\'s finished-run group');
        assert.equal(heads[0].textContent, 'Report');
        assert.equal(heads[0].title, 'Report this run');
      } else {
        assert.deepEqual(heads, [], `a ${status} run has no Report button`);
        assert.equal([...header.querySelectorAll('button, a')].filter(shown).some((b) => /Report/.test(b.textContent) || /Report this run/.test(b.title)),
          false, 'nothing in the header offers to report the run');
      }
      const more = doc.querySelector('#run-detail .rd-bar-more');
      more.dispatchEvent(new ctx.window.MouseEvent('click', { bubbles: true }));
      const items = [...doc.querySelectorAll('body > .wfv-menu .menu-item')].map((b) => b.querySelector('.wfv-menu-l').textContent);
      assert.ok(items.includes('Report this run'), 'the ⋯ lists Report this run');
      more.dispatchEvent(new ctx.window.MouseEvent('click', { bubbles: true }));
      if (status === 'error') {
        assert.equal(reportPosts(ctx).length, 0);
        click(ctx.window, heads[0]);
        await settle(ctx.window, 8);
        assert.equal(reportPosts(ctx).length, 1, 'the header\'s Report asks for the report');
        assert.equal(doc.getElementById('report-modal').classList.contains('hidden'), false, 'and opens its preview');
      }
    },
  })));
});

test('Escape closes the report modal WITHOUT navigating the detail screen away', async (t) => {
  const ctx = await boot({ fetchHandler: arms() });
  slideLayout(ctx.window, t);
  await openHistoryReport(ctx);
  const before = ctx.window.location.hash;
  esc(ctx.window);
  await settle(ctx.window, 4);
  assert.equal(ctx.window.document.getElementById('report-modal').classList.contains('hidden'), true,
    'the modal closes');
  assert.equal(ctx.window.location.hash, before,
    'the capture-phase guard must bail while the report modal is open');
});

test('leaving the saved run (back to the Runs list, or another view) tears the report modal down', async (t) => {
  const ctx = await boot({ fetchHandler: arms() });
  slideLayout(ctx.window, t);
  await checkRows([
    { name: 'going back to the Runs list tears the report modal down', run: async () => {
      await openHistoryReport(ctx);
      const modal = ctx.window.document.getElementById('report-modal');
      assert.equal(modal.classList.contains('hidden'), false, 'the modal is up');

      go(ctx.window, 'runs');
      await settle(ctx.window, 8);
      assert.equal(ctx.window.document.getElementById('hist-shell').classList.contains('detail-open'), false,
        'the saved run slid away');
      assert.equal(modal.classList.contains('hidden'), true,
        'detail -> list stays inside the Runs view, so closeHistDetail is what must close it');
    } },
    { name: 'switching views tears the report modal down', run: async () => {
      await openHistoryReport(ctx);
      const modal = ctx.window.document.getElementById('report-modal');
      assert.equal(modal.classList.contains('hidden'), false, 'the modal is up on History detail');

      go(ctx.window, 'new');
      await settle(ctx.window, 8);
      assert.equal(modal.classList.contains('hidden'), true,
        'a view change must not leave a dialog for the previous run floating over the next view');
    } },
  ]);
});

test('a pending (debounced) rebuild makes the issue link, Copy JSON and Create inert until the fresh payload lands, which carries the typed text (D24)', async (t) => {
  const copied = [];
  const ctx = await boot({ t, fetchHandler: arms(),
    clipboard: { writeText: async (text) => { copied.push(text); } } });
  await openHistoryReport(ctx);
  const link = ctx.window.document.getElementById('report-issue');
  const firstHref = link.getAttribute('href');

  const timers = useAppTimers(t);
  let pendingHasHref; let pending; let freshHref; let rebuiltWith;
  try {
    const box = ctx.window.document.getElementById('report-expectation');
    box.value = 'the reviewer looped forever';
    box.dispatchEvent(new ctx.window.Event('input', { bubbles: true }));

    pendingHasHref = link.hasAttribute('href');
    click(ctx.window, link);
    click(ctx.window, ctx.window.document.getElementById('report-copy'));
    stubTab(ctx.window, t);
    click(ctx.window, createBtn(ctx.window));
    await timers.settle(4);
    pending = { copied: copied.length, issuePosts: issuePosts(ctx).length };

    await timers.advance(REPORT_PREVIEW_DEBOUNCE_MS + 50);
    await timers.settle(8);
    freshHref = link.getAttribute('href');
    rebuiltWith = JSON.parse(reportPosts(ctx).at(-1).opts.body).expectation;
    click(ctx.window, createBtn(ctx.window));
    await timers.settle(8);
  } finally {
    t.mock.timers.reset();
  }
  await checkRows([
    { name: 'typing an expectation invalidates the issue link BEFORE the debounce fires (D24)', run: () => {
      assert.equal(firstHref, REPORT.issue.url, 'the first build landed');
      assert.equal(pendingHasHref, false,
        'a pending rebuild leaves the link inert, like an in-flight one');
      assert.equal(pending.copied, 0,
        'neither the link nor Copy JSON can ship a payload the preview is not showing');
      assert.equal(freshHref, REPORT.issue.url, 'the fresh payload revives it');
      assert.equal(rebuiltWith,
        'the reviewer looped forever', 'and the rebuild carried the typed text');
    } },
    { name: 'a pending rebuild makes the create button inert, like the link (D24)', run: () => {
      assert.equal(pending.issuePosts, 0,
        'a report cannot be filed from a payload the preview is not showing');
      assert.equal(JSON.parse(issuePosts(ctx)[0].opts.body).expectation, 'the reviewer looped forever',
        'once the rebuild lands, the filed report carries the typed text');
    } },
  ]);
});

test('typing rebuilds the preview once after 1 s of quiet, and a control change inside the wait rebuilds at once and supersedes the queued rebuild', async (t) => {
  const ctx = await boot({ fetchHandler: arms() });
  await openHistoryReport(ctx);
  await checkRows([
    { name: 'typing does not rebuild the preview until the reporter has been quiet for 1s', run: async () => {
      assert.equal(REPORT_PREVIEW_DEBOUNCE_MS, 1000, 'the delay the reporter asked for');
      const before = reportPosts(ctx).length;

      const timers = useAppTimers(t);
      try {
        const box = ctx.window.document.getElementById('report-expectation');
        box.value = 'the diff swallowed my change';
        box.dispatchEvent(new ctx.window.Event('input', { bubbles: true }));
        await timers.advance(REPORT_PREVIEW_DEBOUNCE_MS / 4);
        await timers.settle(8);
        assert.equal(reportPosts(ctx).length, before,
          'a quarter of the window in, no rebuild yet');

        await timers.advance(REPORT_PREVIEW_DEBOUNCE_MS + 50);
        await timers.settle(8);
        assert.equal(reportPosts(ctx).length, before + 1, 'exactly one rebuild once typing stops');
        assert.equal(JSON.parse(reportPosts(ctx).at(-1).opts.body).expectation,
          'the diff swallowed my change', 'carrying the final text');
      } finally {
        t.mock.timers.reset();
      }
    } },
    { name: 'a control change inside the wait supersedes the queued rebuild instead of re-blanking', run: async () => {
      const before = reportPosts(ctx).length;
      const preview = ctx.window.document.getElementById('report-preview');

      const timers = useAppTimers(t);
      try {
        const box = ctx.window.document.getElementById('report-expectation');
        box.value = 'the diff swallowed my change';
        box.dispatchEvent(new ctx.window.Event('input', { bubbles: true }));

        const reason = ctx.window.document.getElementById('report-reason');
        reason.value = reason.options[1].value;
        reason.dispatchEvent(new ctx.window.Event('change', { bubbles: true }));
        await timers.settle(8);
        assert.equal(reportPosts(ctx).length, before + 1, 'the control change rebuilt immediately');
        assert.equal(preview.textContent, previewText(REPORT.payload),
          'and the fresh JSON is on screen — not the building placeholder');

        await timers.advance(REPORT_PREVIEW_DEBOUNCE_MS + 50);
        await timers.settle(8);
        assert.equal(reportPosts(ctx).length, before + 1,
          'the superseded rebuild never ran — the preview is not re-blanked after it');
        assert.equal(preview.textContent, previewText(REPORT.payload), 'and the JSON never left the screen');
      } finally {
        t.mock.timers.reset();
      }
    } },
  ]);
});

async function openHeldReport() {
  const held = [];
  const base = arms();
  const ctx = await boot({ fetchHandler: (url, opts) => (url.endsWith('/report')
    ? new Promise((land) => { held.push({ include: JSON.parse(opts.body).include, land }); }) : base(url)) });
  await openHistoryReport(ctx);
  const land = async ({ include, land: answer }) => {
    answer(await jsonRes(200, { payload: { ...REPORT.payload, included: include }, issue: { ...REPORT.issue, url: `${REPORT.issue.url}&prompt=${include.prompt}` } }));
    for (let i = 0; i < 4; i += 1) await new Promise(setImmediate);
  };
  return { ctx, held, land, link: ctx.window.document.getElementById('report-issue') };
}

test('an opt-in that was unticked again stays out of the preview and the link, even when the build that holds it lands last', async () => {
  const { ctx, held, land, link } = await openHeldReport();
  const box = ctx.window.document.querySelector('#report-optins input[data-optin="prompt"]');
  for (const on of [true, false]) {
    box.checked = on;
    box.dispatchEvent(new ctx.window.Event('change', { bubbles: true }));
  }
  const [, ticked, unticked] = held;
  assert.deepEqual([ticked.include.prompt, unticked.include.prompt], [true, false]);
  await land(unticked);
  await land(ticked);
  assert.equal(JSON.parse(ctx.window.document.getElementById('report-preview').textContent).included.prompt, false);
  assert.match(link.getAttribute('href'), /&prompt=false$/);
});

test('a report build that lands after more was typed leaves the link without an address: it lacks the new text', async (t) => {
  const { ctx, held, land, link } = await openHeldReport();
  useAppTimers(t);
  const box = ctx.window.document.getElementById('report-expectation');
  box.value = 'the reviewer looped forever';
  box.dispatchEvent(new ctx.window.Event('input', { bubbles: true }));
  await land(held[0]);
  assert.equal(link.hasAttribute('href'), false);
});

test('Copy JSON, and opening the issue link, put the exact preview text on the clipboard first', async (t) => {
  const copied = [];
  const ctx = await boot({ t, fetchHandler: arms(),
    clipboard: { writeText: async (text) => { copied.push(text); } } });
  await openHistoryReport(ctx);
  await checkRows([
    { name: 'Copy JSON copies the exact preview text', run: async () => {
      click(ctx.window, ctx.window.document.getElementById('report-copy'));
      await settle(ctx.window, 4);
      assert.equal(copied.length, 1);
      assert.equal(copied[0], ctx.window.document.getElementById('report-preview').textContent,
        'clipboard === preview, byte for byte');
    } },
    { name: 'opening the issue link copies the JSON first, so the body is not lying', run: async () => {
      copied.length = 0;
      click(ctx.window, ctx.window.document.getElementById('report-issue'));
      await settle(ctx.window, 4);
      assert.equal(copied.length, 1, 'the JSON is on the clipboard before GitHub opens (D23)');
      assert.equal(copied[0], ctx.window.document.getElementById('report-preview').textContent);
    } },
  ]);
});

test('a failed build shows an inline error and leaves the modal usable', async () => {
  const ctx = await boot({ fetchHandler: arms({ report: { error: 'boom' }, reportStatus: 500 }) });
  await openHistoryReport(ctx);
  const err = ctx.window.document.querySelector('#report-modal .report-error');
  assert.equal(err.hidden, false);
  assert.match(err.textContent, /boom/, 'the server message is surfaced');
  assert.equal(ctx.window.document.getElementById('report-issue').hasAttribute('href'), false,
    'and the link stays inert');
});

function stubTab(window, t) {
  restoreAfter(t, window, 'open');
  const tab = { location: null, closed: false, close() { this.closed = true; } };
  window.open = () => tab;
  return tab;
}

const createBtn = (w) => w.document.getElementById('report-create-issue');

test('Create GitHub issue opens the tab synchronously in the click, files via the server (reason/include) and points the tab at the new issue; the browser never calls GitHub', async (t) => {
  let release;
  const gate = new Promise((r) => { release = r; });
  const base = arms();
  const ctx = await boot({ fetchHandler: (url, opts) => (url.endsWith('/report-issue')
    ? gate.then(() => jsonRes(200, FILED)) : base(url, opts)) });
  await openHistoryReport(ctx);
  const tab = stubTab(ctx.window, t);
  const openTab = ctx.window.open;
  let openedAt = 0;
  let calls = 0;
  ctx.window.open = (...args) => { openedAt = ++calls; return openTab(...args); };

  click(ctx.window, createBtn(ctx.window));
  const openedInClick = openedAt;
  release();
  await settle(ctx.window, 8);
  await checkRows([
    { name: 'the primary action files the issue and points the opened tab at it', run: () => {
      assert.equal(issuePosts(ctx).length, 1, 'exactly one create call');
      const sent = JSON.parse(issuePosts(ctx)[0].opts.body);
      assert.equal(sent.reason, 'poor-quality', 'the reason the select is showing');
      assert.deepEqual(sent.include, { paths: false, prompt: false });
      assert.equal(tab.location, FILED_URL, 'the tab opened by the click lands on the new issue');
      assert.equal(tab.closed, false);
      assert.equal(ctx.calls.some((c) => c.url.includes('github.com')), false,
        'the browser still never talks to GitHub — the server holds the gh login');
    } },
    { name: 'the tab is opened synchronously, before the request is awaited', run: () => {
      assert.equal(openedInClick, 1, 'the tab exists the moment the click handler runs');
    } },
  ]);
});

test('a gh failure reveals the prefilled link and closes the empty tab', async (t) => {
  const ctx = await boot({ fetchHandler: arms({
    filed: { ok: false, kind: 'auth', error: 'gh auth login',
             issue: { url: REPORT.issue.url, truncated: false, filename: REPORT.issue.filename } },
  }) });
  await openHistoryReport(ctx);
  const link = ctx.window.document.getElementById('report-issue');
  assert.equal(link.hidden, true, 'the fallback link is out of the way while gh is presumed to work');

  const tab = stubTab(ctx.window, t);
  click(ctx.window, createBtn(ctx.window));
  await settle(ctx.window, 8);

  const err = ctx.window.document.querySelector('#report-modal .report-error');
  assert.equal(err.hidden, false);
  assert.match(err.textContent, /gh auth login/, 'the reporter is told how to fix it');
  assert.equal(tab.closed, true, 'no orphan blank tab is left behind');
  assert.equal(link.hidden, false, 'and the browser path is offered instead');
  assert.equal(link.getAttribute('href'), REPORT.issue.url);
});

test('a 500 from the create route is surfaced without losing the modal', async (t) => {
  const ctx = await boot({ fetchHandler: arms({ filed: { error: 'boom' }, filedStatus: 500 }) });
  await openHistoryReport(ctx);
  const tab = stubTab(ctx.window, t);
  click(ctx.window, createBtn(ctx.window));
  await settle(ctx.window, 8);

  const err = ctx.window.document.querySelector('#report-modal .report-error');
  assert.match(err.textContent, /boom/);
  assert.equal(tab.closed, true);
  assert.equal(createBtn(ctx.window).disabled, false, 'the button is usable again');
  assert.equal(ctx.window.document.getElementById('report-modal').classList.contains('hidden'), false);
});

test('a blocked popup still hands the reporter the created issue', async (t) => {
  const ctx = await boot({ fetchHandler: arms() });
  await openHistoryReport(ctx);
  restoreAfter(t, ctx.window, 'open');
  ctx.window.open = () => null;

  click(ctx.window, createBtn(ctx.window));
  await settle(ctx.window, 8);

  const filed = ctx.window.document.getElementById('report-filed');
  assert.equal(filed.hidden, false, 'the created issue is surfaced in the modal');
  const a = filed.querySelector('a');
  assert.equal(a.getAttribute('href'), FILED_URL, 'as a link the reporter can click');
});

test('Report this run: Cancel sits before Create GitHub issue; a backdrop click never closes it; a written expectation makes Escape ask', async () => {
  const ctx = await boot({ fetchHandler: arms() });
  await openHistoryReport(ctx);
  const doc = ctx.window.document;
  const modal = doc.getElementById('report-modal');
  assert.deepEqual([...doc.querySelectorAll('.report-head-actions button')].map((b) => b.textContent), ['Cancel', 'Create GitHub issue']);
  assert.ok(doc.querySelector('#report-modal .card.dlg > .report-top.dlg-head'), 'the pinned head of the shared dialog anatomy');
  backdropClick(ctx.window, modal);
  assert.equal(modal.classList.contains('hidden'), false, 'never on a backdrop click');
  const ta = doc.getElementById('report-expectation');
  ta.value = 'it should have stopped';
  ta.dispatchEvent(new ctx.window.Event('input', { bubbles: true }));
  pressEscape(ctx.window);
  assert.ok(discardPrompt(doc), 'asks first');
  discardChanges(doc);
  await settle(ctx.window, 2);
  assert.equal(modal.classList.contains('hidden'), true);
});

test('Report this run: while the issue is filing, Cancel and Escape wait; once filed the way out says Close and Escape asks nothing, even over a written expectation', async (t) => {
  let release;
  const gate = new Promise((r) => { release = r; });
  const base = arms();
  const ctx = await boot({ fetchHandler: (url, opts) => (url.endsWith('/report-issue') ? gate.then(() => jsonRes(200, FILED)) : base(url, opts)) });
  await openHistoryReport(ctx);
  const doc = ctx.window.document;
  const modal = doc.getElementById('report-modal');
  stubTab(ctx.window, t);
  const timers = useAppTimers(t);
  try {
    const ta = doc.getElementById('report-expectation');
    ta.value = 'it should have stopped';
    ta.dispatchEvent(new ctx.window.Event('input', { bubbles: true }));
    await timers.advance(REPORT_PREVIEW_DEBOUNCE_MS + 50);
    await timers.settle(8);
  } finally {
    t.mock.timers.reset();
  }
  click(ctx.window, createBtn(ctx.window));
  assert.equal(doc.getElementById('report-close').disabled, true, 'Cancel waits while filing');
  pressEscape(ctx.window);
  assert.equal(modal.classList.contains('hidden'), false, 'so does Escape');
  release();
  await settle(ctx.window, 6);
  assert.equal(doc.getElementById('report-close').disabled, false);
  assert.equal(doc.getElementById('report-close').textContent, 'Close');
  pressEscape(ctx.window);
  assert.equal(discardPrompt(doc), null, 'filed: nothing left to lose');
  assert.equal(modal.classList.contains('hidden'), true);
});
