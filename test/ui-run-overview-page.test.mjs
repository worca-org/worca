// test/ui-run-overview-page.test.mjs — run page restyle, run 06 (plan 2, pull request 2): the Progress card leads the
// Overview on both run screens. `.rd-sheet.rov` holds two cards: `.rov-lead` (the headline, the numerals and plan 1's
// line in `.rov-line`) and `.rov-rest` (today's card, one column: `.rd-sheet-main`, then `.rd-sheet-nav`, the live graph
// last). One app for the whole file (the line cache lives as long): every case has its own run and pipeline ids.
// jsdom has no layout: cases read the tree, classes, attributes and text; the stylesheet rows read the assembled sheet.
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { useSharedApp } from './helpers/shared-app-boot.mjs';
import { runPageOn, helloRun } from './helpers/run-page-boot.mjs';
import { detailOn, historyFetch, ok, KEY, ROW, DETAIL } from './helpers/history-detail-boot.mjs';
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

/** A live screen: no History row (a finished run would hand off to the saved screen), `runData` the saved states. */
async function openLive({ runData = {} } = {}) {
  return openRunPage({
    fetchHandler: (url) => {
      if (url.endsWith('/api/history')) return ok({ pipelines: [], ghAvailable: false });
      const m = /^\/api\/runs\/([^/?]+)\?/.exec(url);
      if (m && runData[m[1]]) return ok(runData[m[1]]);
      return null;
    },
  });
}

/** The live screen of a fresh run that got `state` as its frame. `run`: more hello fields. */
async function live(state, { run = {}, runData = {} } = {}) {
  const pid = app.uid('p');
  const runId = app.uid('r');
  const ctx = await openLive({ runData: typeof runData === 'function' ? runData(pid) : runData });
  helloRun(ctx, { runId, pipelineId: pid, ...run });
  if (state) ctx.dispatch({ type: 'state', runId, id: pid, ...state });
  ctx.go(`running/${runId}`);
  await ctx.settle(8);
  return { ctx, runId, pid, screen: liveScreen() };
}

/** The saved screen of a fresh pipeline whose detail state is `state` (over DETAIL's). `row`: more History row fields. */
async function saved(state, row = {}, { detail: more = {} } = {}) {
  const pid = app.uid('p');
  const url = `/api/history/${KEY}/${pid}`;
  const detail = { ...DETAIL, ...more, state: { ...DETAIL.state, id: pid, ...state } };
  const rec = { ...ROW, id: pid, status: state.status, ...row };
  const ctx = await openSavedPage({ rows: [rec], detail, arms: (u) => (u.split('?')[0].endsWith(url) ? ok(detail) : null) });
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
  // live graph are what keep it shown on most pages, so the hiding rule must name both.
  const navHide = cssRules(readStyleCss()).filter((r) => r.media === '' && r.sel.startsWith('.rd-sheet-nav:not(:has('));
  assert.equal(navHide.length, 1, 'one rule hides an empty nav');
  assert.ok(has(navHide, 'display:none'));
  for (const keep of ['> .hd-ov:not(:empty)', '> .rd-live:not([hidden])']) {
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
