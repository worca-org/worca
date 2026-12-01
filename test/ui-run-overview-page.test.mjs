// test/ui-run-overview-page.test.mjs — run page restyle, run 06 (plan 2, pull request 2): the Progress card leads the
// Overview on both run screens. `.rd-sheet.rov` holds two cards: `.rov-lead` (the headline, the numerals and plan 1's
// line in `.rov-line`) and `.rov-rest` (today's card, one column: `.rd-sheet-main`, then `.rd-sheet-nav`, the live graph
// last). One app for the whole file (the line cache lives as long): every case has its own run and pipeline ids.
// jsdom has no layout: cases read the tree, classes, attributes and text; the stylesheet rows read the assembled sheet.
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { useSharedApp } from './helpers/shared-app-boot.mjs';
import { runPageOn, helloRun } from './helpers/run-page-boot.mjs';
import { detailOn, historyFetch, ok, KEY, ROW, DETAIL, retainedRow } from './helpers/history-detail-boot.mjs';
import { at, moment, pipeline } from './helpers/run-line-fixtures.mjs';
import { readStyleCss } from '../src/core/read-style-css.mjs';
import { cssRules } from './helpers/css-rules.mjs';

const app = useSharedApp({ before, beforeEach, after }, { fetchHandler: historyFetch() });
const openRunPage = runPageOn(app);
const openSavedPage = detailOn(app).detail;

// Registered after the helper's before(): every case ends with no page error.
const errors = [];
before(() => { app.window.addEventListener('error', (e) => { errors.push(e.message); }); });
const noErrors = () => assert.deepEqual(errors.splice(0), []);

const NARROW = '@container rd (max-width: 759.98px)';
const liveScreen = () => app.document.querySelector('#run-detail');
const savedScreen = () => app.document.querySelector('#hist-detail');
const classesOf = (el) => [...el.children].map((c) => c.className);
/** The rules of the assembled stylesheet whose selector is exactly `sel`, in `media` ('' for none). */
const rulesOf = (sel, media = '') => cssRules(readStyleCss()).filter((r) => r.sel === sel && r.media === media);

/** A live screen: no History row (a finished run would hand off to the saved screen), `runData` the saved states,
 *  `arms` the test's own answers first. */
async function openLive({ runData = {}, arms = null } = {}) {
  return openRunPage({
    fetchHandler: (url, opts) => {
      const mine = arms ? arms(url, opts) : null;
      if (mine) return mine;
      if (url.endsWith('/api/history')) return ok({ pipelines: [], ghAvailable: false });
      const m = /^\/api\/runs\/([^/?]+)\?/.exec(url);
      if (m && runData[m[1]]) return ok(runData[m[1]]);
      return null;
    },
  });
}

/** The live screen of a fresh run that got `state` as its frame. `run`: more hello fields; `level`: the UI level. */
async function live(state, { run = {}, runData = {}, arms = null, level = null } = {}) {
  const pid = app.uid('p');
  const runId = app.uid('r');
  const ctx = await openLive({ runData: typeof runData === 'function' ? runData(pid) : runData, arms });
  if (level) app.document.documentElement.dataset.level = level;
  helloRun(ctx, { runId, pipelineId: pid, ...run });
  if (state) ctx.dispatch({ type: 'state', runId, id: pid, ...state });
  ctx.go(`running/${runId}`);
  await ctx.settle(8);
  return { ctx, runId, pid, screen: liveScreen() };
}

/** The saved screen of a fresh pipeline whose detail state is `state` (over DETAIL's). `row`: more History row fields;
 *  `arms`: the test's own answers first; `gh`: History says gh is there (the PR cases); `level`: the UI level. */
async function saved(state, row = {}, { detail: more = {}, arms = null, gh = false, level = null } = {}) {
  const pid = app.uid('p');
  const url = `/api/history/${KEY}/${pid}`;
  const detail = { ...DETAIL, ...more, state: { ...DETAIL.state, id: pid, ...state } };
  const rec = { ...ROW, id: pid, status: state.status, ...row };
  // A copy per answer: the app writes into a History row's pr (patchHistoryPr).
  const rows = (box) => box.rows.map((x) => ({ ...x, ...(x.pr ? { pr: { ...x.pr } } : {}) }));
  const ctx = await openSavedPage({ rows: [rec], detail, arms: (u, o, box) => (arms && arms(u, o, box))
    || (gh && u.endsWith('/api/history') ? ok({ pipelines: rows(box), ghAvailable: true }) : null)
    || (u.split('?')[0].endsWith(url) ? ok(detail) : null) });
  if (level) app.document.documentElement.dataset.level = level;
  app.go(`history/${KEY}/${pid}/details/overview`);
  await app.settle(10);
  return { ctx, pid, rec, detail, screen: savedScreen() };
}

/** An Auto run still choosing its workflow: a v2 manifest whose line has no steps (R1 keeps the old bar). */
const CHOOSING = { version: 2, graph: { nodes: [], wires: [] }, auto: { status: 'deciding' },
  steps: [{ kind: 'preflight', nodes: [{ id: 'preflight', label: 'Preflight' }] }, { kind: 'done', nodes: [{ id: 'done', label: 'Done' }] }] };

// ── T8: the template and the bar's host ─────────────────────────────────────────────────────────────────────────────

test('live, page: the Progress card leads the Overview and holds the line', async () => {
  // Plan 1's old slot is gone: neither template holds an `rl-` host of its own (the line's parts are painted).
  const RL = '[class^="rl-"], [class*=" rl-"], .rl';
  for (const id of ['run-detail-tpl', 'hist-detail-tpl']) {
    assert.equal(app.document.getElementById(id).content.querySelector(RL), null, `#${id}: no line host but .rov-line`);
  }
  const { ctx, runId, pid, screen } = await live(moment(3));
  const sheet = screen.querySelector('.rd-glance > .rd-sheet.rov');
  assert.ok(sheet, 'the card is .rd-sheet.rov');
  assert.deepEqual(classesOf(sheet), ['rov-card rov-lead', 'rov-card rov-rest'], 'two cards: Progress, then the rest');
  const lead = sheet.querySelector(':scope > .rov-lead');
  assert.equal(lead.tagName, 'SECTION');
  assert.equal(lead.getAttribute('aria-label'), 'Progress');
  assert.deepEqual(classesOf(lead), ['rov-head', 'rov-line', 'rov-need']);
  assert.equal(lead.querySelector(':scope > .rov-need').hidden, true, 'the row that needs you is run 7\'s');
  const host = lead.querySelector(':scope > .rov-line');
  assert.equal(host.hidden, false, 'a line with steps shows');
  assert.ok(host.querySelector(':scope > .rl'), 'plan 1\'s line is painted into .rov-line');
  assert.equal(screen.querySelectorAll('.rl').length, 1, 'one line on the screen');
  assert.ok([...screen.querySelectorAll(RL)].every((el) => el.closest('.rov-lead > .rov-line > .rl')), 'every line part is in it');
  const rest = sheet.querySelector(':scope > .rov-rest');
  assert.equal(rest.tagName, 'SECTION');
  assert.deepEqual(classesOf(rest), ['rd-sheet-main', 'rd-sheet-nav'], 'today\'s card, one column');
  const nav = rest.querySelector(':scope > .rd-sheet-nav');
  const side = nav.querySelector(':scope > .hd-ov');
  assert.ok(side, 'the Overview\'s short facts are in the nav');
  assert.ok(nav.lastElementChild.matches('.rd-live'), 'the live graph is the card\'s last block');

  // A tab rebuild (the run turns out to work on a folder) adopts the card again: the graph stays last.
  ctx.dispatch({ type: 'state', runId, id: pid, ...moment(3), workMode: 'folder', branch: { workMode: 'folder', copyDir: '/tmp/worca/runs/x/repos/tax' } });
  await ctx.settle(8);
  const side2 = nav.querySelector(':scope > .hd-ov');
  assert.ok(side2 && side2 !== side, 'the Overview was rebuilt');
  assert.equal(nav.querySelectorAll(':scope > .hd-ov').length, 1);
  assert.ok(nav.lastElementChild.matches('.rd-live'), 'after a rebuild the live graph is still last');
  assert.equal(nav.lastElementChild.previousElementSibling, side2, 'the short facts sit right above it');

  // A line with no steps (R1): the old bar keeps the progress, the card's host stays hidden.
  const legacy = await live({ status: 'running', stepper: CHOOSING, steps: [], active: [] });
  const lHost = legacy.screen.querySelector('.rd-sheet.rov > .rov-lead > .rov-line');
  assert.equal(lHost.hidden, true, 'a legacy line keeps the host hidden');
  assert.equal(lHost.querySelector('.rl'), null);

  // The saved page: the same card; its short facts are appended last (it has no live graph).
  const old = await saved(moment(7));
  const sSheet = old.screen.querySelector('.hd-glance > .rd-sheet.rov');
  assert.deepEqual(classesOf(sSheet), ['rov-card rov-lead', 'rov-card rov-rest']);
  assert.ok(sSheet.querySelector(':scope > .rov-lead > .rov-line:not([hidden]) > .rl'), 'the saved line in .rov-line');
  assert.equal(old.screen.querySelectorAll('.rl').length, 1);
  const sNav = sSheet.querySelector(':scope > .rov-rest > .rd-sheet-nav');
  assert.ok(sNav, 'the saved nav is in .rov-rest');
  assert.equal(sNav.querySelector('.rd-live'), null);
  assert.ok(sNav.lastElementChild.matches('.hd-ov'), 'the saved page appends its short facts last');

  // 14px between the head row and the line on a narrow card (18px wide).
  assert.ok(rulesOf('.rov-line', NARROW).some((r) => /(^|;)\s*margin-top:14px\s*(;|$)/.test(r.body)), 'the narrow 14px');
  // The rest card is one column, 16px apart, with a 20px padding on a narrow card.
  const has = (rules, decl) => rules.some((r) => new RegExp(`(^|;)\\s*${decl}\\s*(;|$)`).test(r.body));
  for (const decl of ['display:flex', 'flex-direction:column', 'gap:16px']) assert.ok(has(rulesOf('.rov-rest'), decl), `.rov-rest ${decl}`);
  assert.ok(has(rulesOf('.rov-card.rov-rest', NARROW), 'padding:20px'), 'the narrow rest card\'s 20px');
  // The nav hides only when it holds nothing: with no tile row left, the short facts (.hd-ov, the verdict) and the
  // live graph are what keep it shown on most pages, so the hiding rule must name both. The live .hd-ov keeps its hidden
  // .rd-run-agents (run 07: no state banner), so it counts only with a shown child; the saved one always has its verdict.
  const navHide = cssRules(readStyleCss()).filter((r) => r.media === '' && r.sel.startsWith('.rd-sheet-nav:not(:has('));
  assert.equal(navHide.length, 1, 'one rule hides an empty nav');
  assert.ok(has(navHide, 'display:none'));
  for (const keep of ['> .hd-ov:has(> :not([hidden]))', '> .rd-live:not([hidden])', '> .rd-nowlist:not(:empty)', '> .rd-result:not([hidden]):has(.rd-srow)']) {
    assert.ok(navHide[0].sel.includes(keep), `a nav with ${keep} shows`);
  }
  noErrors();
});

test('live, shaped run waiting: .rd-sheet is the hidden node and .rd-live is inside it', async () => {
  const PLAN_Q = { id: 'plan-q-1', kind: 'plan', plan: { round: 1, file: 'plans/demo-plan.md', revisable: true, perspectives: ['ux'],
    check: { ok: true, passed: 3, total: 4, items: [{ key: 'a', label: 'Has goals', pass: true }], grounding: [] } } };
  const { screen } = await live(null, { run: { shaping: { perspectives: ['ux'], rounds: [], approved: null, savedTo: null }, pendingQuestion: PLAN_Q } });
  const glance = screen.querySelector('.rd-glance');
  assert.equal(glance.dataset.shaperWait, 'plan', 'the glance waits on the person');
  const sheet = glance.querySelector(':scope > .rd-sheet');
  assert.ok(sheet.contains(glance.querySelector('.rd-live')), 'the live graph hides with the card');
  assert.ok(sheet.contains(glance.querySelector('.rov-lead')), 'so does the Progress card');
  assert.ok(sheet.contains(glance.querySelector('.rov-rest')));
  const wait = rulesOf('.rd-glance[data-shaper-wait] > .rd-sheet');
  assert.ok(wait.some((r) => /(^|;)\s*display:none\s*(;|$)/.test(r.body)), 'the wait rule hides .rd-sheet');
  noErrors();
});

// ── T9: the live screen ─────────────────────────────────────────────────────────────────────────────────────────────
/** [id, label, value, href] of every Progress numeral. A value is the `data-text` of its dd, or of its link (Changes). */
const numsOf = (screen) => [...screen.querySelectorAll('.rd-sheet.rov > .rov-lead > .rov-head > .rov-nums > .rov-num')].map((n) => {
  const dd = n.querySelector(':scope > dd.rov-num-v');
  const link = dd.querySelector(':scope > a.rov-num-link');
  return [n.dataset.num, n.querySelector(':scope > dt').textContent, (link || dd).dataset.text, link ? link.getAttribute('href') : null];
});
const headlineOf = (screen) => [screen.querySelector('.rov-lead .rov-headline').textContent, screen.querySelector('.rov-lead .rov-sub')];
const stateLineOf = (screen) => screen.querySelector('.rd-header > .run-state-line');

test('live, page: Time and Cost are numerals and no .rd-stats is left', async () => {
  const realNow = Date.now;
  const t0 = realNow();
  Date.now = () => t0;
  try {
    const { ctx, runId, screen } = await live({ ...moment(3), totalCostUsd: 1.5, elapsedMs: 83_000, elapsedSince: t0,
      runEngine: 'claude', runEngines: ['claude', 'cursor'] }, { run: { tags: ['team:core'] } });
    assert.equal(screen.querySelector('.rd-stats'), null, 'no tiles on the run page');
    assert.equal(screen.querySelector('.rd-facts'), null, 'no tile row');
    // The headline is the line's: a running step with tasks says its stage's verb, then the task.
    const [title, sub] = headlineOf(screen);
    assert.equal(title, 'Building');
    assert.equal(sub.hidden, false);
    assert.equal(sub.textContent, 'task 3 of 8');
    const lead = screen.querySelector('.rov-lead');
    assert.equal(lead.dataset.tone, 'running');
    assert.equal(lead.dataset.state, 'working');
    // Time and Cost; the cost note joins the Cost label; no Changes while the run works.
    assert.deepEqual(numsOf(screen), [['time', 'Time', '1m 23s', null], ['cost', 'Cost · cost partly unknown', '$1.50', null]]);
    // The one ticker moves the Time numeral, as number and unit spans.
    const time = () => screen.querySelector('.rov-lead .rov-num[data-num="time"] > dd.rov-num-v');
    assert.ok(time().classList.contains('rov-time'), 'the ticker\'s target');
    Date.now = () => t0 + 1000;
    ctx.window.__np.timerTick();
    assert.equal(time().dataset.text, '1m 24s', 'the tick moved it');
    assert.ok(time().querySelector(':scope > .rov-num-n') && time().querySelector(':scope > .rov-num-u'), 'still number and unit spans');
    // The Cost tags cell is written with no tile row on the screen.
    const tags = screen.querySelector('.rd-kv [data-fact="tags"]');
    assert.equal(tags.hidden, false, 'syncFacts showed the row');
    assert.ok(tags.querySelector(':scope > .rd-kv-v > .rd-cost-row'), 'the cell holds the chips');
    // A pause: the reason is the state line's; the block says nothing and its head hides.
    ctx.dispatch({ type: 'done', runId, status: 'paused', reason: 'cost_pipeline' });
    await ctx.settle(6);
    assert.match(stateLineOf(screen).textContent, /^Paused · .*cost limit/);
    const block = screen.querySelector('.rd-sheet .run-status');
    assert.equal(block.querySelector('.run-status-detail').textContent, '');
    assert.equal(block.querySelector('.run-status-head').hidden, true);
  } finally { Date.now = realNow; }

  // The rows are synced after the cell is written, on the very paint that writes it (I17): the route's first,
  // synchronous paint shows the Cost tags row, before any later paint could sync it.
  {
    const ctx = await openLive();
    const runId = app.uid('r');
    helloRun(ctx, { runId, pipelineId: app.uid('p'), tags: ['team:core'] });
    ctx.go(`running/${runId}`);
    const row = liveScreen().querySelector('.rd-kv [data-fact="tags"]');
    assert.ok(row.querySelector(':scope > .rd-kv-v > .rd-cost-row'), 'the first paint wrote the cell');
    assert.equal(row.hidden, false, 'and showed its row');
    await ctx.settle(8);
  }

  // A legacy line (R1): the headline is the page model's word, with no sub and no tone.
  const legacy = await live({ status: 'running', stepper: CHOOSING, steps: [], active: [] });
  const [lTitle, lSub] = headlineOf(legacy.screen);
  assert.equal(lTitle, legacy.screen.querySelector('.rd-header .run-state-word').textContent);
  assert.ok(lTitle && lTitle !== 'Choosing the workflow', `the model's word, never the stepless line's own: ${lTitle}`);
  assert.equal(lSub.hidden, true);
  assert.equal(legacy.screen.querySelector('.rov-lead').dataset.tone, undefined);

  // A waiting question: the state line is the way to it; the status block is no control.
  const asking = await live(moment(3), { run: { pendingQuestion: { id: 'q1', kind: 'clarify', questions: [{ id: 'a', question: 'Which one?' }] } } });
  const sl = stateLineOf(asking.screen);
  assert.equal(sl.getAttribute('role'), 'button');
  assert.ok(sl.classList.contains('is-link'));
  const top = asking.screen.querySelector('.rd-now-top');
  assert.equal(top.getAttribute('role'), null);
  assert.equal(top.getAttribute('tabindex'), null);
  assert.equal(top.classList.contains('is-link'), false);
  // Only the state line leads to the question (the open-time bind skips the block).
  const proto = asking.ctx.window.Element.prototype;
  const had = Object.getOwnPropertyDescriptor(proto, 'scrollIntoView');
  let jumps = 0;
  proto.scrollIntoView = function () { if (asking.screen.querySelector('.rd-questions')?.contains(this)) jumps += 1; };
  try {
    top.dispatchEvent(new asking.ctx.window.Event('click', { bubbles: true }));
    assert.equal(jumps, 0, 'a click on the status block goes nowhere');
    sl.dispatchEvent(new asking.ctx.window.Event('click', { bubbles: true }));
    assert.equal(jumps, 1, 'the state line jumps to the question');
  } finally { if (had) Object.defineProperty(proto, 'scrollIntoView', had); else delete proto.scrollIntoView; }

  // A run that finished its work adds Changes: git (never deleted files) to the Diff tab, Folder to the Changes tab.
  const summary = { filesNew: 1, filesChanged: 1, filesDeleted: 5, linesAdded: 12, linesRemoved: 3 };
  const doneState = (pid) => ({ state: { id: pid, status: 'done', steps: [], totalCostUsd: 2, elapsedMs: 83_000 }, results: { summary } });
  const git = await live(null, { run: { status: 'done', projectDir: '/tmp/p' }, runData: (pid) => ({ [pid]: doneState(pid) }) });
  // An ended run seen only through hello reads its saved facts (rdGlanceRun): the saved clock and cost.
  assert.deepEqual(numsOf(git.screen), [['time', 'Time', '1m 23s', null], ['cost', 'Cost', '$2.00', null],
    ['changes', 'Changes', '2 files', `#running/${git.runId}/details/diff`]]);
  const stopped = await live(null, { run: { status: 'stopped', projectDir: '/tmp/p' }, runData: (pid) => ({ [pid]: { ...doneState(pid), state: { ...doneState(pid).state, status: 'stopped' } } }) });
  assert.deepEqual(numsOf(stopped.screen).map(([id]) => id), ['time', 'cost'], 'a stopped run shows no Changes');
  const folderState = (pid) => ({ state: { id: pid, status: 'done', workMode: 'folder', branch: { workMode: 'folder' }, steps: [],
    changes: { state: 'pending', counts: { added: 9, modified: 4, deleted: 1 } } }, results: null });
  const folder = await live(null, { run: { status: 'done', workMode: 'folder', projectDir: '/tmp/tax' }, runData: (pid) => ({ [pid]: folderState(pid) }) });
  assert.deepEqual(numsOf(folder.screen).at(-1), ['changes', 'Changes', '14 files', `#running/${folder.runId}/details/changes`]);
  noErrors();
});

// ── T10: the saved screen ───────────────────────────────────────────────────────────────────────────────────────────
test('saved, finished: Time, Cost and Changes are numerals', async () => {
  const summary = { filesNew: 3, filesChanged: 2, filesDeleted: 4, linesAdded: 10, linesRemoved: 1 };
  const hash = (pid, tab) => `#history/${KEY}/${pid}/details/${tab}`;
  // A finished git run whose agents worked in parallel: agent time is the Time numeral's tooltip.
  const done = await saved({ status: 'done', totalActiveMs: 200_000, elapsedMs: 83_000, totalCostUsd: 2.5 }, {},
    { detail: { results: { summary } } });
  assert.equal(done.screen.querySelector('.rd-stats'), null, 'no tiles on the saved page');
  assert.equal(done.screen.querySelector('.rd-facts'), null, 'no tile row');
  assert.deepEqual(numsOf(done.screen), [['time', 'Time', '1m 23s', null], ['cost', 'Cost', '$2.50', null],
    ['changes', 'Changes', '5 files', hash(done.pid, 'diff')]]);
  const time = done.screen.querySelector('.rov-lead .rov-num[data-num="time"]');
  assert.equal(time.title, 'Agent time 3m 20s: total time of all agents, parallel work added up');
  assert.equal(time.querySelector('dd.rov-num-v').classList.contains('rov-time'), false, 'a saved run does not tick');
  // A stopped run did not finish its work: no Changes (the Diff tab's badge has the count).
  const stopped = await saved({ status: 'stopped', totalCostUsd: 1 }, {}, { detail: { results: { summary } } });
  assert.deepEqual(numsOf(stopped.screen).map(([id]) => id), ['time', 'cost']);
  // A Folder run: the copy's changes, the History row's first (hdChangesOf), to the Changes tab.
  const counts = (added, modified, deleted) => ({ state: 'pending', counts: { added, modified, deleted } });
  const folder = await saved({ status: 'done', workMode: 'folder', branch: { workMode: 'folder' }, changes: counts(9, 4, 1) },
    { workMode: 'folder', changes: counts(2, 1, 0) });
  assert.deepEqual(numsOf(folder.screen).at(-1), ['changes', 'Changes', '3 files', hash(folder.pid, 'changes')]);

  // The Cost tags cell and its open editor survive a repaint (a History broadcast).
  const tagged = await saved({ status: 'done', tags: ['team:web'] });
  const cell = () => tagged.screen.querySelector('.rd-kv [data-fact="tags"] > .rd-kv-v');
  assert.equal(cell().closest('.rd-kv-row').hidden, false);
  const row = cell().querySelector(':scope > .rd-cost-row');
  assert.deepEqual([...row.querySelectorAll(':scope > .tag-chip')].map((c) => c.textContent), ['team:web']);
  row.querySelector('.hd-tags-edit').dispatchEvent(new tagged.ctx.window.Event('click', { bubbles: true }));
  await app.settle(4);
  const editor = cell().querySelector('.hd-tags-editor');
  assert.ok(editor, 'the editor opened in the cell');
  const word = tagged.screen.querySelector('.hd-meta > .hd-status-word');
  tagged.ctx.box.rows = [{ ...tagged.rec, title: 'Renamed' }];
  app.dispatch({ type: 'pipelines-changed' });
  await app.settle(10);
  assert.notEqual(tagged.screen.querySelector('.hd-meta > .hd-status-word'), word, 'the broadcast repainted the page (refreshHdFromRow)');
  assert.equal(cell().querySelector(':scope > .rd-cost-row'), row, 'the cell kept its row');
  assert.equal(cell().querySelector('.hd-tags-editor'), editor, 'and the open editor');
  assert.ok(editor.isConnected);
  noErrors();
});

// ── Run 07: the row that needs you (plan 2, pull request 3) ──────────────────────────────────────────────────────────
const needOf = (screen) => screen.querySelector('.rd-sheet.rov > .rov-lead > .rov-need');
const needText = (screen) => needOf(screen).querySelector('.rov-need-text').textContent;
const act = (screen, id) => [...needOf(screen).querySelectorAll('[data-act]')].find((el) => el.dataset.act === id) || null;
const click = (el) => el.dispatchEvent(new app.window.Event('click', { bubbles: true }));
const posts = (re) => app.calls.filter((c) => re.test(c.url) && String((c.opts && c.opts.method) || 'GET').toUpperCase() === 'POST');
const gets = (re) => app.calls.filter((c) => re.test(c.url) && String((c.opts && c.opts.method) || 'GET').toUpperCase() === 'GET');
const setLevel = (lv) => { app.document.documentElement.dataset.level = lv; app.document.dispatchEvent(new app.window.Event('worca:level')); };
/** An answer the test releases by hand. */
function holder() { let release; const gate = new Promise((r) => { release = r; }); return { gate, release }; }
const PR = { url: 'https://github.com/acme/app/pull/7', number: 7, state: 'OPEN' };
/** GET /api/pr/checks: the watch the test holds in `box.watch` when the request is asked; `box.hold` holds the answer,
 *  `box.fail` answers with a failed read. */
const checksArm = (box) => (u) => {
  if (!u.startsWith('/api/pr/checks')) return null;
  if (box.fail) return Promise.resolve({ ok: false, status: 500, json: async () => ({ error: 'gh failed' }) });
  const body = { checks: box.checks || null, mergeable: box.mergeable || 'MERGEABLE', base: 'main', status: null, watch: box.watch };
  return box.hold ? box.hold.gate.then(() => ok(body)) : ok(body);
};

test('live, cost pause: the row is case 3; a frame with the same figures keeps its button, which resumes past the cap', async () => {
  const { ctx, runId, pid, screen } = await live({ status: 'paused', totalCostUsd: 1.5 }, { run: { status: 'paused', pauseReason: 'cost_pipeline' } });
  const row = needOf(screen);
  assert.equal(row.hidden, false);
  assert.equal(row.dataset.need, 'cost');
  assert.equal(needText(screen), 'Pipeline cost limit reached');
  assert.match(row.querySelector('.rov-need-text').title, /hit \$1\.50 of its/, 'the figures are the tooltip');
  assert.ok(act(screen, 'open-settings'), 'Open Settings');
  const btn = act(screen, 'cost-override');
  assert.equal(btn.disabled, false);
  ctx.dispatch({ type: 'state', runId, id: pid, status: 'paused', totalCostUsd: 1.5 });
  await ctx.settle(6);
  assert.equal(act(screen, 'cost-override'), btn, 'the same node (I2)');
  click(btn);
  await ctx.settle(2);
  app.document.querySelector('#confirm-ok').click();
  await ctx.settle(6);
  const sent = posts(/\/api\/resume$/);
  assert.equal(sent.length, 1, 'one resume');
  assert.equal(JSON.parse(sent[0].opts.body).ignoreCostCap, true);
  // An interrupted run reads the same case, but continuing needs a paused run (D23).
  const halted = await live(null, { run: { status: 'interrupted', pauseReason: 'cost_pipeline' } });
  const hb = act(halted.screen, 'cost-override');
  assert.equal(needOf(halted.screen).dataset.need, 'cost');
  assert.equal(hb.disabled, true);
  assert.equal(hb.title, 'Possible once the run has paused');
  noErrors();
});

test('saved, team cap: Continue past team cap asks in the cap\'s own words, then resumes with pastTeamCap and the reason', async () => {
  for (const [reason, title] of [['cost_total_policy', 'Continue past the team\'s total cap this month?'],
    ['cost_pipeline_policy', 'Continue past the team cap?']]) {
    const arms = (u) => (u === '/api/resume' ? ok({ runId: app.uid('r'), pipelineId: 'unused' }) : null);
    const { pid, screen } = await saved({ status: 'paused', pauseReason: reason }, { pauseReason: reason }, { arms });
    assert.equal(needOf(screen).dataset.need, 'cost', reason);
    const btn = act(screen, 'past-team-cap');
    assert.equal(btn.disabled, false, 'a saved paused run continues at once');
    click(btn);
    await app.settle(2);
    assert.equal(app.document.getElementById('confirm-modal').classList.contains('hidden'), false, `${reason}: the prompt opens first`);
    assert.equal(app.document.getElementById('confirm-title').textContent, title);
    const field = app.document.querySelector('#confirm-fields input');
    field.value = 'release hotfix';
    field.dispatchEvent(new app.window.Event('input', { bubbles: true }));
    app.document.getElementById('confirm-ok').click();
    await app.settle(8);
    const sent = posts(/\/api\/resume$/);
    assert.equal(sent.length, 1, `${reason}: one resume`);
    assert.deepEqual(JSON.parse(sent[0].opts.body), { pipelineId: pid, baseCheck: true, pastTeamCap: true, policyReason: 'release hotfix' });
  }
  noErrors();
});

test('saved, open PR: a click on a Fix conflicts the row is about to replace runs once; the focus lands on the new row', async () => {
  const box = { watch: { watching: false, status: 'idle' }, mergeable: 'CONFLICTING' };
  // POST /api/pr/resolve answers the watch it started.
  const arms = (u) => checksArm(box)(u) || (u === '/api/pr/resolve' ? ok({ watching: true, status: 'fixing', activePipelineId: 'pfix1' }) : null);
  const { pid, screen } = await saved({ status: 'done' }, { pr: { ...PR, mergeable: 'CONFLICTING' } },
    { arms, gh: true, level: 'expert' });
  assert.equal(needOf(screen).dataset.need, 'conflicts');
  assert.match(needText(screen), /^This branch conflicts with main\. The pull request cannot merge/);
  const fix = act(screen, 'fix-conflicts');
  assert.ok(fix, 'case 11 offers Fix conflicts while no watch is fixing it');
  assert.ok(fix.querySelector(':scope > .run-ic'), 'with the run icon (D21)');
  fix.focus();
  box.watch = { watching: true, status: 'fixing', activePipelineId: 'pfix1' };
  box.hold = holder();
  const hold = box.hold;
  app.dispatch({ type: 'pr-watch-changed', projectKey: KEY, pipelineId: pid });
  await app.settle(8);
  assert.equal(act(screen, 'fix-conflicts'), fix, 'while the read is out the row keeps its button');
  box.hold = null;
  hold.release();
  await app.settle(10);
  assert.equal(needOf(screen).dataset.need, 'fixing');
  const fixRun = act(screen, 'fix-run');
  assert.equal(fixRun.getAttribute('href'), `#history/${KEY}/pfix1`);
  assert.equal(app.document.activeElement, fixRun, 'the focus is on the new row\'s first control');
  click(fix);
  await app.settle(6);
  assert.equal(posts(/\/api\/pr\/resolve$/).length, 1, 'the click on the old node runs once');
  // View fix run is a link; while the fix run is live in this tab, its click opens the live page (the head's onFixRun).
  app.dispatch({ type: 'hello', runs: [{ runId: 'rfix1', pipelineId: 'pfix1', title: 'Fix', projectDir: '/tmp/p', status: 'running', kind: 'run', startedAt: '2026-01-01T00:00:00Z' }] });
  await app.settle(4);
  const fixLink = act(screen, 'fix-run');
  fixLink.dispatchEvent(new app.window.MouseEvent('click', { bubbles: true, cancelable: true, button: 0 }));
  await app.settle(4);
  assert.equal(app.window.location.hash, '#running/rfix1', 'the live fix run');
  noErrors();
});

test('saved, open PR: while a PR status re-read is out, a head paint keeps the PR\'s facts, so Fix conflicts stays mid-request', async () => {
  // The server announces the watch (pr-watch-changed) before it answers POST /api/pr/resolve, and the fix run's start
  // brings a pipelines-changed frame: a whole head paint while the PR status is read again. The PR's base (main) is
  // not the run's source branch (ROW.sourceBranch), and the branch's own base check conflicts too.
  const box = { watch: { watching: false, status: 'idle' }, mergeable: 'CONFLICTING' };
  const resolve = holder();
  const arms = (u) => checksArm(box)(u)
    || (u === '/api/pr/resolve' ? resolve.gate.then(() => ok({ watching: true, status: 'fixing', activePipelineId: 'pfix2' })) : null);
  const CONFLICTS = { status: 'conflicts', base: 'main', fileCount: 1, files: ['a.js'], at: new Date().toISOString() };
  const { pid, screen } = await saved({ status: 'done', branch: { ...DETAIL.state.branch, baseCheck: CONFLICTS } },
    { pr: { ...PR, mergeable: 'CONFLICTING' } }, { arms, gh: true, level: 'expert' });
  assert.notEqual(ROW.sourceBranch, 'main');
  const terminal = () => screen.querySelectorAll('[data-head="base-terminal"]').length;
  assert.equal(needOf(screen).dataset.need, 'conflicts');
  assert.match(needText(screen), /^This branch conflicts with main\./);
  assert.equal(terminal(), 0, 'the row\'s menu carries Fix in terminal: the head does not');
  const fix = act(screen, 'fix-conflicts');
  click(fix);
  await app.settle(2);
  assert.equal(fix.disabled, true, 'mid-request');
  box.hold = holder();
  const hold = box.hold;
  app.dispatch({ type: 'pr-watch-changed', projectKey: KEY, pipelineId: pid });
  await app.settle(4);
  app.dispatch({ type: 'pipelines-changed' });
  await app.settle(10);
  const inWindow = (when) => {
    assert.equal(act(screen, 'fix-conflicts'), fix, `${when}: the same Fix conflicts`);
    assert.equal(fix.disabled, true, `${when}: still mid-request`);
    assert.match(needText(screen), /^This branch conflicts with main\./, `${when}: the PR's base, never the source branch`);
    assert.equal(terminal(), 0, `${when}: Fix in terminal stays in one place`);
  };
  inWindow('while the read is out');
  box.hold = null;
  hold.release();                                            // the re-read answers what the page already shows
  await app.settle(10);
  inWindow('after the read');
  resolve.release();
  await app.settle(10);
  assert.equal(posts(/\/api\/pr\/resolve$/).length, 1, 'one resolve');
  assert.equal(needOf(screen).dataset.need, 'fixing');
  noErrors();
});

test('live, question: the card above the tabs keeps the one primary; the row sums it up and leads to it', async () => {
  const notice = { nodeId: 'n_implementer', executionId: 'x:n_implementer:1', count: 1, cross: false, notable: [{ path: '/etc/hosts', tool: 'Read' }] };
  const pq = { id: 'q1', kind: 'clarify', questions: [{ id: 'a', question: 'Which database should it use?' }, { id: 'b', question: 'Which port?' }] };
  const { ctx, runId, screen } = await live({ ...moment(3), scopeNotices: [notice] }, { run: { pendingQuestion: pq } });
  const row = needOf(screen);
  assert.equal(row.dataset.need, 'question');
  assert.match(needText(screen), /"Which database should it use\?"$/);
  assert.equal(row.querySelector('.rov-need-more').textContent, '+1 more');
  const ask = screen.querySelector('.rd-questions');
  assert.ok(ask && !ask.hidden, 'the question card shows');
  assert.ok(ask.compareDocumentPosition(screen.querySelector('.rd-tabs')) & app.window.Node.DOCUMENT_POSITION_FOLLOWING, 'above the tabs');
  const answer = act(screen, 'answer');
  assert.equal(answer.className, 'btn', 'the row\'s Answer is plain (S12)');
  const primaries = [...screen.querySelectorAll('.btn-primary')].filter((b) => !b.closest('[hidden], .hidden'));
  assert.ok(primaries.length >= 1 && primaries.every((b) => ask.contains(b)), 'the card holds the only primary');
  const proto = ctx.window.Element.prototype;
  const had = Object.getOwnPropertyDescriptor(proto, 'scrollIntoView');
  let jumps = 0;
  proto.scrollIntoView = function () { if (ask.contains(this)) jumps += 1; };
  try {
    click(answer);
    assert.equal(jumps, 1, 'Answer goes to the card');
    assert.ok(ask.contains(app.document.activeElement), 'and the focus is inside it');
  } finally { if (had) Object.defineProperty(proto, 'scrollIntoView', had); else delete proto.scrollIntoView; }
  ctx.dispatch({ type: 'question-resolved', runId, id: 'q1' });
  await ctx.settle(8);
  assert.equal(row.dataset.need, 'scope', 'the scope notice shows once the question is gone');
  assert.equal(needText(screen), '1 step touched 1 file outside the checkout');
  noErrors();
});

test('live, usage limit: Resume at keeps its node and its focus; the minute tick stops once the run resumes', async () => {
  const MIN = 60_000;
  const set = globalThis.setInterval;
  const clear = globalThis.clearInterval;
  const made = [];
  const cleared = new Set();
  const realNow = Date.now;
  globalThis.setInterval = (fn, ms, ...rest) => { const id = set(fn, ms, ...rest); if (ms === 60_000) made.push({ id, fn }); return id; };
  globalThis.clearInterval = (id) => { cleared.add(id); return clear(id); };
  try {
    const t0 = realNow();
    const box = { hold: null };
    const arms = (u) => {
      if (!u.includes('/api/schedules/resume')) return null;
      const answer = () => ok({ runId: 'ticket-1', status: 'scheduled', scheduledFor: new Date(t0 + 125 * MIN).toISOString() });
      return box.hold ? box.hold.gate.then(answer) : answer();
    };
    const { ctx, runId, pid, screen } = await live(moment(3), { arms });
    const before = new Set(made.map((m) => m.id));
    ctx.dispatch({ type: 'done', runId, status: 'paused', reason: 'usage_limit', detail: 'Claude hit its session limit', limitEngine: 'claude',
      limitResetAt: new Date(t0 + 2 * 60 * MIN).toISOString() });
    await ctx.settle(8);
    const row = needOf(screen);
    assert.equal(row.dataset.need, 'usage-limit');
    assert.match(needText(screen), /It resets at/);
    const resume = () => row.querySelector('.limit-resume');
    assert.match(resume().textContent, /^Resume at \d\d:\d\d/);
    assert.equal(resume().dataset.act, 'limit-resume');
    const mine = made.filter((m) => !before.has(m.id));
    assert.equal(mine.length, 1, 'one minute tick while the notice counts down');
    // A minute later the words move on (the reset passed, the one-click time is still ahead): the focus stays on Resume at.
    resume().focus();
    Date.now = () => t0 + 2 * 60 * MIN + MIN;
    mine[0].fn();
    assert.match(needText(screen), /It reset at/);
    assert.equal(app.document.activeElement, resume(), 'the focus is back on Resume at');
    // A click holds the request; a frame meanwhile keeps the same disabled node (I2).
    box.hold = holder();
    const btn = resume();
    click(btn);
    await ctx.settle(2);
    assert.equal(btn.disabled, true);
    ctx.dispatch({ type: 'state', runId, id: pid, status: 'paused' });
    await ctx.settle(6);
    assert.equal(resume(), btn, 'the same node');
    assert.equal(btn.disabled, true, 'still busy');
    box.hold.release();
    await ctx.settle(8);
    assert.equal(posts(/\/api\/schedules\/resume$/).length, 1);
    // The run resumes: the row leaves the notice and the tick stops.
    ctx.dispatch({ type: 'state', runId, id: pid, ...moment(3), status: 'running' });
    await ctx.settle(8);
    assert.notEqual(row.dataset.need, 'usage-limit');
    assert.ok(cleared.has(mine[0].id), 'the minute interval is cleared');
  } finally {
    Date.now = realNow;
    for (const m of made) clear(m.id);
    globalThis.setInterval = set;
    globalThis.clearInterval = clear;
  }
  noErrors();
});

test('saved, kept work: the row is case 2 and the head keeps neither Discard nor Apply to branch', async () => {
  const { screen } = await saved({ status: 'done' }, { retainedWork: retainedRow().retainedWork },
    { detail: { artifacts: [{ kind: 'retained-work-patch', relPath: 'retained-work.patch' }] } });
  assert.equal(needOf(screen).dataset.need, 'kept');
  assert.equal(needText(screen), 'The changes could not be committed.');
  assert.deepEqual([...needOf(screen).querySelectorAll('.rov-need-acts [data-act]')].map((el) => [el.dataset.act, el.className]),
    [['patch', 'rov-link'], ['discard-kept', 'btn'], ['apply-kept', 'btn btn-primary']]);
  assert.equal(screen.querySelector('[data-head="discard-kept"], [data-head="apply-kept"]'), null, 'not in the head (S16)');
  assert.match(screen.querySelector('.rd-route').textContent, /Changes not committed/);
  noErrors();
});

test('failed: Open logs opens the Logs tab; on the saved page only where the Logs tab exists', async () => {
  // Live: case 7's only control, at Advanced (rdGoDetails).
  const run = await live(null, { run: { status: 'error' }, level: 'advanced' });
  assert.equal(needOf(run.screen).dataset.need, 'failed');
  const liveLogs = act(run.screen, 'open-logs');
  assert.equal(liveLogs.dataset.minLevel, 'advanced');
  click(liveLogs);
  await run.ctx.settle(6);
  assert.equal(app.window.location.hash, `#running/${run.runId}/details/logs`, 'the live run\'s Logs tab');
  assert.equal(run.screen.querySelector('.rd-tab.active').dataset.sec, 'logs');
  // Saved: at Expert, and only with a `live-log` artifact (hdGoDetails).
  const bare = await saved({ status: 'error' }, {}, { level: 'expert' });
  assert.equal(needOf(bare.screen).dataset.need, 'failed');
  assert.match(needText(bare.screen), /^The run failed\./);
  assert.equal(act(bare.screen, 'open-logs'), null, 'no Logs tab, no link');
  const logged = await saved({ status: 'error' }, {}, { level: 'expert', detail: { artifacts: [{ kind: 'live-log', relPath: 'live-log.ndjson' }] } });
  assert.ok(act(logged.screen, 'open-logs'), 'a run with a log gets Open logs');
  assert.equal(act(logged.screen, 'open-logs').dataset.minLevel, 'expert');
  click(act(logged.screen, 'open-logs'));
  await app.settle(6);
  assert.equal(app.window.location.hash, `#history/${KEY}/${logged.pid}/details/logs`, 'the saved run\'s Logs tab');
  assert.equal(logged.screen.querySelector('.hd-tab.active').dataset.sec, 'logs');
  noErrors();
});

test('saved, sandbox review: the files to review are case 13, listed under Details', async () => {
  const { screen } = await saved({ status: 'done', execEnv: 'e2b', execEnvReview: [{ path: 'package.json', why: 'npm scripts' }, { nope: 1 }] });
  assert.equal(needOf(screen).dataset.need, 'sandbox-review');
  assert.match(needText(screen), /changed 1 file that run on this machine/);
  click(act(screen, 'details'));
  assert.deepEqual([...needOf(screen).querySelectorAll('.rov-need-details li')].map((li) => li.textContent), ['package.json: npm scripts']);
  noErrors();
});

test('saved, away: the stored answers are case 15, with no night-decisions read', async () => {
  const awayAnswers = [{ questionId: 'c-1', kind: 'clarify', choice: 'S', strategy: 'weights', flagged: true, rationale: 'r',
    questions: [{ id: 'size', question: 'Which size?', choice: 'S' }] }];
  const { screen } = await saved({ status: 'done' }, {}, { detail: { awayAnswers } });
  assert.equal(needOf(screen).dataset.need, 'away');
  assert.match(needText(screen), /^Away mode: /);
  assert.ok(act(screen, 'away-answers'));
  assert.equal(gets(/\/api\/night-decisions/).length, 0);
  assert.equal(screen.querySelector('.rd-away-note'), null, 'no Away note of its own');
  noErrors();
});

test('saved, open PR: failing checks show the Watch switch, which posts; a failed read keeps the words and no switch', async () => {
  const box = { watch: { watching: false, status: 'idle' }, checks: { state: 'failing', total: 3, failed: 1, pending: 0 } };
  const failing = { ...PR, checks: { state: 'failing', total: 3, failed: 1, pending: 0 } };
  const { screen } = await saved({ status: 'done' }, { pr: failing }, { arms: checksArm(box), gh: true });
  assert.equal(needOf(screen).dataset.need, 'checks-failing');
  assert.equal(needText(screen), 'Checks are failing on acme/app#7. With Watch on, Worca fixes them in a fix run.');
  const sw = act(screen, 'watch');
  assert.equal(sw.getAttribute('role'), 'switch');
  click(sw);
  await app.settle(6);
  assert.equal(posts(/\/api\/pr\/watch$/).length, 1);
  const broken = await saved({ status: 'done' }, { pr: failing }, { arms: checksArm({ fail: true }), gh: true });
  assert.equal(needText(broken.screen), 'Checks are failing on acme/app#7.');
  assert.equal(act(broken.screen, 'watch'), null);
  noErrors();
});

test('saved, watch stopped: Ask for changes posts to the run\'s chat, then opens it', async () => {
  const stopped = { watching: true, status: 'needs-person', reason: 'cap', fixRuns: 2 };
  const slice = (threadId) => (u) => (/^\/api\/shape\/pipelines\/[^/]+\/slice$/.test(u) ? ok({ threadId }) : null);
  const box = { watch: stopped, changes: 201 };
  const arms = (u, o) => checksArm(box)(u) || slice('ask_0000abcd')(u)
    || (/^\/api\/ask\/threads\/ask_0000abcd\/changes$/.test(u)
      ? Promise.resolve({ ok: box.changes < 300, status: box.changes, json: async () => (box.changes < 300 ? { message: {} } : { error: 'a reply is still being written' }) }) : null);
  const { pid, screen } = await saved({ status: 'done' }, { pr: PR }, { arms, gh: true });
  assert.equal(needOf(screen).dataset.need, 'watch-stopped');
  assert.equal(needText(screen), 'Watch stopped after 2 fix runs. Checks still failing.');
  // C13: the page's model reads Needs you from the stopped watch (History rows never carry one).
  assert.equal(screen.querySelector('.hd-header > .run-state-line .run-state-word, .hd-header .run-state-word').textContent, 'Needs you');
  const ask = act(screen, 'ask-changes');
  assert.equal(ask.disabled, false);
  assert.equal(ask.className, 'btn btn-primary');
  click(ask);
  const field = () => needOf(screen).querySelector('.rov-need-details > .ask-changes');
  assert.ok(field(), 'the field opens under the row');
  const input = field().querySelector('input');
  assert.equal(app.document.activeElement, input);
  // A second click while the field is open only focuses it.
  input.blur();
  click(ask);
  assert.equal(field().querySelector('input'), input, 'the same field');
  assert.equal(app.document.activeElement, input);
  // Escape in the field is the field's: the page stays.
  const hash = app.window.location.hash;
  input.value = 'Rename the flag';
  input.dispatchEvent(new app.window.Event('input', { bubbles: true }));
  // In the slide layout the History arm sends Escape to the list: the field is exempt.
  const shell = app.document.getElementById('runs-shell');
  const layout = shell.dataset.layout;
  shell.dataset.layout = 'slide';
  try {
    input.dispatchEvent(new app.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    await app.settle(2);
  } finally { if (layout === undefined) delete shell.dataset.layout; else shell.dataset.layout = layout; }
  assert.equal(app.window.location.hash, hash, 'Escape keeps the page');
  assert.equal(input.value, 'Rename the flag', 'and the text');
  // A refusal keeps the text and says why.
  box.changes = 409;
  click(field().querySelector('.ask-changes-send'));
  await app.settle(6);
  assert.match(field().querySelector('.ask-changes-err').textContent, /^Not sent: a reply is still being written/);
  assert.equal(input.value, 'Rename the flag');
  box.changes = 201;
  click(field().querySelector('.ask-changes-send'));
  await app.settle(8);
  const sent = posts(/\/api\/ask\/threads\/ask_0000abcd\/changes$/);
  assert.equal(sent.length, 2);
  assert.deepEqual(JSON.parse(sent[1].opts.body), { pipelineId: pid, text: 'Rename the flag' });
  const side = app.document.querySelector('#ask-side');
  assert.ok(app.window.location.hash === '#chat/ask_0000abcd' || (side && !side.hidden), 'the chat opens');

  // No chat follows the run: disabled, and the read is asked once across frames.
  const lone = await saved({ status: 'done' }, { pr: PR }, { arms: (u) => checksArm({ watch: stopped })(u)
    || (/\/slice$/.test(u) ? Promise.resolve({ ok: false, status: 404, json: async () => ({ error: 'not a slice' }) }) : null), gh: true });
  const off = act(lone.screen, 'ask-changes');
  assert.equal(off.disabled, true);
  assert.equal(off.title, 'No chat follows this run');
  for (let i = 0; i < 3; i += 1) { app.dispatch({ type: 'pipelines-changed' }); await app.settle(6); }
  const sliceReads = () => gets(new RegExp(`/api/shape/pipelines/${lone.pid}/slice$`)).length;
  assert.equal(sliceReads(), 1, 'one slice read');
  // Opening the run screen again asks again (a chat may follow it by now).
  app.go('new');
  await app.settle(4);
  app.go(`history/${KEY}/${lone.pid}/details/overview`);
  await app.settle(10);
  assert.equal(sliceReads(), 2, 'a null is dropped when a run screen opens again');
  noErrors();
});

test('saved, Ask for changes: half-typed words survive a History reload and a watch change', async () => {
  const stopped = { watching: true, status: 'needs-person', reason: 'cap', fixRuns: 1 };
  const box = { watch: stopped };
  const arms = (u) => checksArm(box)(u) || (/\/slice$/.test(u) ? ok({ threadId: 'ask_0000abce' }) : null);
  const { pid, screen } = await saved({ status: 'done' }, { pr: PR }, { arms, gh: true });
  click(act(screen, 'ask-changes'));
  const input = needOf(screen).querySelector('.ask-changes input');
  input.value = 'half-typ';
  app.dispatch({ type: 'pipelines-changed' });
  await app.settle(10);
  box.hold = holder();
  const hold = box.hold;
  app.dispatch({ type: 'pr-watch-changed', projectKey: KEY, pipelineId: pid });
  await app.settle(6);
  app.dispatch({ type: 'pipelines-changed' });               // a whole head paint while the PR status is read again
  await app.settle(10);
  // The row keeps the watch the page showed: hidden, it would take the field (and in a browser its focus) with it.
  assert.equal(needOf(screen).hidden, false, 'the row stays while the read is out');
  assert.equal(needOf(screen).dataset.need, 'watch-stopped');
  assert.equal(screen.querySelector('.hd-header .run-state-word').textContent, 'Needs you', 'the page model keeps the watch too (C13)');
  app.dispatch({ type: 'state', runId: app.uid('r'), id: app.uid('p'), status: 'running' });
  await app.settle(6);
  box.hold = null;
  hold.release();
  await app.settle(10);
  assert.ok(input.isConnected, 'the field stays');
  assert.equal(input.value, 'half-typ');
  assert.equal(app.document.activeElement, input);
  noErrors();
});

test('levels: the Watch switch shows at Simple; Fix in terminal never does', async () => {
  const box = { watch: { watching: false, status: 'idle' } };
  const failing = { ...PR, checks: { state: 'failing', total: 3, failed: 1, pending: 0 } };
  const simple = await saved({ status: 'done' }, { pr: failing }, { arms: checksArm(box), gh: true, level: 'simple' });
  assert.ok(act(simple.screen, 'watch'), 'the row\'s Watch switch is Simple (D5)');
  const CONFLICTS = { status: 'conflicts', base: 'feat/log-ux', fileCount: 2, files: ['a.js', 'b.js'], at: new Date().toISOString() };
  const branch = { ...DETAIL.state.branch, baseCheck: CONFLICTS };
  for (const row of [{ pr: { ...PR, mergeable: 'CONFLICTING' } }, {}]) {
    const { screen } = await saved({ status: 'done', branch }, row, { arms: checksArm(box), gh: true, level: 'simple' });
    // Neither a button nor a split's menu that would hold it (the row's and the head's carets).
    const terminal = [...screen.querySelectorAll('[data-act="base-terminal"], [data-head="base-terminal"], [data-act$="-more"], [data-head$="-more"]')];
    assert.deepEqual(terminal.map((el) => el.dataset.act || el.dataset.head), [], `no Fix in terminal at Simple (${row.pr ? 'with' : 'without'} a PR)`);
    if (row.pr) assert.ok(act(screen, 'fix-conflicts'), 'the PR\'s Fix conflicts is the row\'s');
  }
  noErrors();
});

test('saved, base conflict and no PR: a level change shows and hides the conflicts row', async () => {
  const CONFLICTS = { status: 'conflicts', base: 'feat/log-ux', fileCount: 2, files: ['a.js', 'b.js'], at: new Date().toISOString() };
  const { screen } = await saved({ status: 'done', branch: { ...DETAIL.state.branch, baseCheck: CONFLICTS } }, {}, { level: 'simple' });
  assert.notEqual(needOf(screen).dataset.need, 'conflicts', 'Simple offers no fix');
  setLevel('advanced');
  await app.settle(4);
  assert.equal(needOf(screen).dataset.need, 'conflicts');
  assert.equal(needText(screen), 'This branch conflicts with feat/log-ux.');
  assert.ok(act(screen, 'base-pipeline').querySelector(':scope > .run-ic'), 'Fix conflicts keeps the run icon (D21)');
  assert.ok(act(screen, 'base-pipeline-more'));
  setLevel('simple');
  await app.settle(4);
  assert.notEqual(needOf(screen).dataset.need, 'conflicts');
  noErrors();
});

test('saved, quiescent: a v2 run that drained without End says so in the row (case 16); the Overview has no note of its own', async () => {
  const quiet = await saved({ ...moment(7), status: 'done', endReached: false });
  assert.equal(needOf(quiet.screen).dataset.need, 'warnings');
  assert.equal(needText(quiet.screen), 'finished at quiescence — End not reached');
  assert.equal(quiet.screen.querySelector('.hd-ov-note'), null, 'the quiescence note went into the row');
  const ended = await saved(moment(7));
  assert.notEqual(needOf(ended.screen).dataset.need, 'warnings', 'a run that reached End has no warning');
  noErrors();
});

test('live, away: answers stored before the page opened land in the row when their read answers', async () => {
  const box = { hold: holder() };
  const decisions = [{ questionId: 'c-1', kind: 'clarify', choice: 'S', strategy: 'weights', flagged: false, rationale: 'r' }];
  const arms = (u) => (u.startsWith('/api/night-decisions') ? box.hold.gate.then(() => ok({ decisions })) : null);
  const { ctx, screen } = await live(moment(3), { arms });
  assert.notEqual(needOf(screen).dataset.need, 'away', 'nothing read yet');
  box.hold.release();
  await ctx.settle(6);
  assert.equal(needOf(screen).dataset.need, 'away');
  assert.match(needText(screen), /^Away mode: 1 answer while you were away/);
  noErrors();
});

test('the row\'s words for the states the canvas does not draw (C12), and the gates its controls keep', async () => {
  // Interrupted with no reason: case 6's own words, never the plain pause's.
  const halted = await live(null, { run: { status: 'interrupted' } });
  assert.equal(needOf(halted.screen).dataset.need, 'paused');
  assert.equal(needText(halted.screen), 'Interrupted mid-step. Resume continues from here.');
  // A failed run names the stepper's label of its last failed row, never the raw id.
  const failed = await saved(at(pipeline(), 'x:n_implementer:1:p1t2', { row: 'error', status: 'error', active: [] }));
  assert.equal(needOf(failed.screen).dataset.need, 'failed');
  assert.equal(needText(failed.screen), 'Implementation failed.', 'its rows carry no end time: no Finished at');
  // A step's own stop is answered on its card only: the row's summary has no Answer.
  const stop = await live(moment(3), { run: { pendingQuestion: { id: 'q9', kind: 'clarify', stop: true, questions: [{ id: 'a', question: 'Go on?' }] } } });
  assert.equal(needOf(stop.screen).dataset.need, 'question');
  assert.equal(act(stop.screen, 'answer'), null);
  // A usage limit on a run that is not paused (interrupted): the words, but no Resume at and no engine switch.
  const reset = new Date(Date.now() + 2 * 3600_000).toISOString();
  const notPaused = await live(null, { run: { status: 'interrupted', pauseReason: 'usage_limit', pauseDetail: 'Codex hit its session limit',
    limitEngine: 'codex', limitResetAt: reset } });
  assert.equal(needOf(notPaused.screen).dataset.need, 'usage-limit');
  assert.match(needText(notPaused.screen), /^Paused: /);
  assert.equal(needOf(notPaused.screen).querySelector('.limit-resume, .rd-ov-switch, .rd-ov-model'), null);
  // The saved page: a usage-limit pause that cannot resume (archived) shows the words and no Resume at.
  const archived = await saved({ status: 'paused', pauseReason: 'usage_limit', pauseDetail: 'Claude hit its session limit', limitEngine: 'claude',
    limitResetAt: reset, archivedAt: '2026-08-18T00:00:00Z' }, { pauseReason: 'usage_limit' });
  assert.equal(needOf(archived.screen).dataset.need, 'usage-limit');
  assert.equal(needOf(archived.screen).querySelector('.limit-resume'), null, 'an archived run cannot resume');
  noErrors();
});

test('saved, open PR: a Watch flip in flight ignores a second click', async () => {
  const box = { watch: { watching: false, status: 'idle' } };
  const hold = holder();
  const failing = { ...PR, checks: { state: 'failing', total: 3, failed: 1, pending: 0 } };
  const arms = (u, o) => checksArm(box)(u) || (u === '/api/pr/watch' ? hold.gate.then(() => ok({ watching: true, status: 'idle' })) : null);
  const { screen } = await saved({ status: 'done' }, { pr: failing }, { arms, gh: true });
  const sw = act(screen, 'watch');
  click(sw);
  await app.settle(2);
  assert.equal(sw.getAttribute('aria-disabled'), 'true', 'busy');
  click(sw);
  await app.settle(2);
  hold.release();
  await app.settle(6);
  assert.equal(posts(/\/api\/pr\/watch$/).length, 1, 'one POST');
  noErrors();
});

test('live, an ended run seen only through hello: the row reads its end step, warnings and scope from the saved state (S15)', async () => {
  // The hello carries no stepper and no ledger; the saved /api/runs/:pid state (rdLoadData) has both, and the notices.
  const savedAs = (state) => (pid) => ({ [pid]: { state: { id: pid, ...state }, results: null } });
  const failed = await live(null, { run: { status: 'error', projectDir: '/tmp/p' },
    runData: savedAs(at(pipeline(), 'x:n_implementer:1:p1t2', { row: 'error', status: 'error', active: [] })) });
  assert.equal(needOf(failed.screen).dataset.need, 'failed');
  assert.equal(needText(failed.screen), 'Implementation failed.', 'the saved ledger\'s failed step, by its stepper label');
  const warned = await live(null, { run: { status: 'done', projectDir: '/tmp/p' },
    runData: savedAs({ ...moment(7), warnings: ['The reviewer skipped two files.'] }) });
  assert.equal(needOf(warned.screen).dataset.need, 'warnings');
  assert.equal(needText(warned.screen), 'The reviewer skipped two files.');
  const notice = { nodeId: 'n_implementer', executionId: 'x:n_implementer:1', count: 1, cross: false, notable: [{ path: '/etc/hosts', tool: 'Read' }] };
  const scoped = await live(null, { run: { status: 'done', projectDir: '/tmp/p' }, runData: savedAs({ ...moment(7), scopeNotices: [notice] }) });
  assert.equal(needOf(scoped.screen).dataset.need, 'scope');
  assert.equal(needText(scoped.screen), '1 step touched 1 file outside the checkout');
  noErrors();
});

test('saved, a run in this tab fresher than its History row: the row follows the tab\'s run', async () => {
  // History still says running; the run failed in this tab (its done frame came before pipelines-changed).
  const { pid, screen } = await saved({ status: 'running' });
  const runId = app.uid('r');
  app.dispatch({ type: 'hello', runs: [{ runId, pipelineId: pid, title: 'Demo run', projectDir: '/tmp/proj', status: 'running', kind: 'run',
    startedAt: '2026-01-01T00:00:00Z' }] });
  await app.settle(6);
  assert.equal(needOf(screen).hidden, true, 'a working run needs nothing');
  app.dispatch({ type: 'done', runId, status: 'error' });
  await app.settle(8);
  assert.equal(needOf(screen).dataset.need, 'failed', 'the tab\'s run, not the row\'s running');
  assert.match(needText(screen), /^The run failed\./);
  noErrors();
});

test('saved, live in this tab: a waiting question is case 1, and its plain Answer opens the run\'s live page', async () => {
  // The History route never hands a live pipeline to #running: the saved page shows its live run (paintHdLive).
  const { pid, screen } = await saved({ status: 'running' });
  const runId = app.uid('r');
  const pq = { id: 'q1', kind: 'clarify', questions: [{ id: 'a', question: 'Which database should it use?' }] };
  app.dispatch({ type: 'hello', runs: [{ runId, pipelineId: pid, title: 'Demo run', projectDir: '/tmp/proj', status: 'running', kind: 'run',
    startedAt: '2026-01-01T00:00:00Z', pendingQuestion: pq }] });
  await app.settle(8);
  assert.equal(app.window.location.hash, `#history/${KEY}/${pid}/details/overview`, 'still the saved page');
  assert.equal(needOf(screen).dataset.need, 'question');
  assert.match(needText(screen), /"Which database should it use\?"$/);
  const answer = act(screen, 'answer');
  assert.equal(answer.className, 'btn', 'a plain Answer (S12)');
  click(answer);
  assert.equal(app.window.location.hash, `#running/${runId}`, 'the run\'s live page (rdHash)');
  await app.settle(6);
  noErrors();
});
