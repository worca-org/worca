// test/ui-run-page-modules.test.mjs — the parts of a run's page and the presets that carry its setup into the next run, each built on
// its own over a stand-in host: the tab bar, the Task, Memory and Overview tabs, the wait for a usage limit, and the presets.
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { usePage, CUT_OFF, LOST } from './helpers/fake-host.mjs';
import { checkRows } from './helpers/rows.mjs';
import { createDetailTabs, reselectHiddenDetailTabs } from '../ui/public/run-page/detail-tabs.mjs';
import { createLimitPanel } from '../ui/public/run-page/limit-panel.mjs';
import { createLiveTabs } from '../ui/public/run-page/live-tabs.mjs';
import { createTaskTab, taskSubWord } from '../ui/public/run-page/task-tab.mjs';
import { createPresets } from '../ui/public/run-presets/presets.mjs';
import { createRunToPreset, paintRerunOf } from '../ui/public/run-presets/run-to-preset.mjs';
import { UNREACHABLE_DETAIL, UNREACHABLE_READ } from '../ui/public/action-errors.mjs';

const page = usePage({ beforeEach, afterEach });
const $ = (sel) => page.$(sel);
const toasts = () => [...page.document.querySelectorAll('.toast')].map((t) => t.textContent);
const held = (body) => { let release; const gate = new Promise((r) => { release = r; }); return [async () => { await gate; return body; }, release]; };
const reads = (path) => page.calls.filter((c) => c.method === 'GET' && c.url.split('?')[0] === path).length;
const level = (name) => { page.document.documentElement.dataset.level = name; };

// ── The tab bar ─────────────────────────────────────────────────────────────

const TABS_OPTS = { tabsSel: '.rd-tabs', secsSel: '.rd-sections', tabClass: 'rd-tab', secClass: 'rd-sec', badgeClass: 'rd-badge', idPrefix: 'rd' };
function tabsRig(opts = {}) {
  page.body('<div class="rd"><div class="rd-tabs"></div><div class="rd-sections"></div></div>');
  const built = [];
  const tab = (key, over = {}) => ({ key, label: key.toUpperCase(), visible: () => true, badge: () => null, build: (sec, ctx) => { built.push(`${key}:${ctx.n}`); sec.textContent = key; }, ...over });
  const tabs = createDetailTabs();
  const open = (ctx, list) => tabs.initDetailTabs($('.rd'), list, ctx, { ...TABS_OPTS, ...opts });
  return { tabs, tab, open, built };
}

test('tabs: a tab is built when it is first opened, and once; a rebuild starts over', () => {
  const { tabs, tab, open, built } = tabsRig({ initial: () => 'b' });
  const list = [tab('a', { badge: () => '3', attn: () => true }), tab('b'), tab('c', { visible: () => false })];
  open({ n: 1 }, list);
  assert.deepEqual([...page.document.querySelectorAll('.rd-tab')].map((b) => b.dataset.sec), ['a', 'b']);
  assert.ok($('#rd-tab-a .rd-badge').classList.contains('is-attn'));
  page.click($('#rd-tab-a')); page.click($('#rd-tab-b')); page.click($('#rd-tab-a'));
  assert.deepEqual(built, ['b:1', 'a:1']);
  assert.deepEqual([$('#rd-tab-a').getAttribute('aria-selected'), $('#rd-sec-b').hidden, $('#rd-sec-a').hidden], ['true', true, false]);
  open({ n: 2 }, list);
  assert.deepEqual(built, ['b:1', 'a:1', 'b:2']);
  assert.equal(tabs.detailTabsOf($('.rd')).cells.size, 2);
  assert.equal(tabs.detailTabsOf(null), null);
  assert.equal(createDetailTabs().detailTabsOf($('.rd')), null, 'a second one knows nothing of these');
});

test('tabs: the bar never opens on a tab the interface mode hides, and leaves one it hides later', () => {
  level('simple');
  const { tab, open } = tabsRig({ initial: () => 'b' });
  open({ n: 1 }, [tab('a'), tab('b', { level: 'advanced' })]);
  assert.ok($('#rd-tab-a').classList.contains('active'));
  level('advanced');
  page.click($('#rd-tab-b'));
  level('simple');
  reselectHiddenDetailTabs();
  assert.ok($('#rd-tab-a').classList.contains('active'));
});

test('tabs: the ones that do not fit go under More, and its menu opens them', () => {
  const { tabs, tab, open } = tabsRig({ overflow: true, initial: () => 'a' });
  const wide = { a: 100, b: 100, c: 100 };
  page.window.HTMLElement.prototype.getBoundingClientRect = function () { return { width: wide[this.dataset?.sec] ?? 60, left: 0, top: 0, right: 0, bottom: 0, height: 20 }; };
  let room = 400;
  Object.defineProperty($('.rd-tabs'), 'clientWidth', { get: () => room });
  open({ n: 1 }, [tab('a'), tab('b'), tab('c')]);
  assert.equal($('.tab-more'), null, 'everything fits');
  room = 200;
  tabs.relayoutDetailTabs();
  assert.deepEqual([...page.document.querySelectorAll('.rd-tab[data-overflow]')].map((b) => b.dataset.sec), ['b', 'c']);
  page.click($('.tab-more'));
  const item = [...page.document.querySelectorAll('[role^="menuitem"]')].find((n) => n.textContent.includes('C'));
  page.click(item);
  assert.equal($('#rd-sec-c').hidden, false);
  room = 400;
  tabs.relayoutDetailTabs();
  assert.equal($('.tab-more'), null);
});

// ── The wait for a usage limit ──────────────────────────────────────────────

const HOUR = 3_600_000;
const at = (ms) => new Date(ms).toISOString().slice(11, 16);
function limitRig(known = {}) {
  page.body('<p><span id="copy">kept</span><span id="acts"></span></p>');
  const tickets = [];
  const posted = [];
  const view = { isLoaded: () => true, tickets: () => tickets, noteTicket: (t) => { tickets.push(t); }, forgetTicket: (id) => { tickets.splice(tickets.findIndex((t) => t.id === id), 1); } };
  const { deps, asked, names } = page.deps({
    hhmm: at, timeEl: (ms) => Object.assign(page.document.createElement('time'), { textContent: at(ms) }), schedulesView: view, runs: new Map(), runDetailState: {}, histDetailState: null,
    postResumeTicket: async (body) => { posted.push(body); return { data: { runId: 't1', scheduledFor: body.scheduledFor } }; }, ...known,
  });
  const limit = createLimitPanel({ deps });
  const run = { pipelineId: 'p1', pauseDetail: 'session limit', limitEngine: 'claude', limitResetAt: new Date(Date.now() + 2 * HOUR).toISOString() };
  const paint = () => limit.paintLimitNotice($('#copy'), $('#acts'), run, paint);
  return { limit, run, paint, tickets, posted, asked, names };
}

test('usage limit: Resume at books one resume, then Cancel stands in its place with the focus; Cancel takes it back', async () => {
  const { paint, tickets, posted } = limitRig();
  assert.equal(paint().state, 'B');
  assert.match($('#copy').textContent, /session limit\. It resets at \d\d:\d\d, in 2h|session limit\. It resets at \d\d:\d\d, in 1h 59m/);
  $('.limit-resume').focus();
  const press = $('.limit-resume'); press.click(); press.click(); await page.settle(3);
  assert.deepEqual(posted.map((b) => b.pipelineId), ['p1']);
  assert.match($('#copy').textContent, /Resumes automatically at/);
  assert.equal(page.document.activeElement, $('.limit-cancel'), 'the keyboard stays on the row');
  page.answers['DELETE /api/schedules/t1'] = LOST;
  page.click($('.limit-cancel')); await page.settle(3);
  assert.ok(toasts().join().includes(UNREACHABLE_DETAIL));
  assert.equal($('.limit-cancel').disabled, false);
  page.answers['DELETE /api/schedules/t1'] = { ok: true };
  page.click($('.limit-cancel')); await page.settle(3);
  assert.equal(tickets.length, 0);
  assert.ok($('.limit-resume'));
});

test('usage limit: a refused booking says so and gives the button back; without a reset time the text of the caller stands', async () => {
  const { limit, paint, run } = limitRig({ postResumeTicket: async () => ({ failed: { tone: 'err', title: 'Could not schedule', detail: 'the run is live' } }) });
  paint();
  page.click($('.limit-resume')); await page.settle(3);
  assert.match(toasts().join(), /Could not schedule.*the run is live/s);
  assert.equal($('.limit-resume').disabled, false);
  assert.equal(limit.limitRowNote({ ...run, pauseReason: 'usage_limit' }), `resets ${at(Date.parse(run.limitResetAt))}`);
  assert.equal(limit.limitRowNote({ ...run, pauseReason: 'error' }), '');
  $('#copy').textContent = 'kept';
  assert.equal(limit.paintLimitNotice($('#copy'), $('#acts'), { ...run, limitResetAt: null }).state, 'A');
  assert.deepEqual([$('#copy').textContent, $('#acts').childElementCount], ['kept', 0]);
  page.document.body.insertAdjacentHTML('beforeend', '<button id="item" hidden><b></b></button>');
  limit.paintLimitItem($('#item'), run);
  assert.equal($('#item').hidden, false);
  limit.paintLimitItem($('#item'), null);
  assert.equal($('#item').hidden, true);
});

test('usage limit: one clock runs while a notice counts down, and stops when none does; two panels have their own', (t) => {
  const ticks = []; const stopped = [];
  t.mock.method(globalThis, 'setInterval', (fn) => { ticks.push(fn); return ticks.length; });
  t.mock.method(globalThis, 'clearInterval', (id) => { stopped.push(id); });
  const one = limitRig({ runDetailState: { runId: 'r1', screen: null }, histDetailState: { data: { x: 1 }, screen: null } });
  one.limit.ensureLimitTick();
  assert.equal(ticks.length, 0, 'nothing counts down');
  one.paint();
  one.limit.ensureLimitTick(); one.limit.ensureLimitTick();
  assert.equal(ticks.length, 1);
  createLimitPanel({ deps: page.deps().deps }).ensureLimitTick();
  assert.equal(ticks.length, 2);
  $('.limit-countdown').dataset.to = String(Date.now() + 5 * 60_000 + 500);
  ticks[0]();
  assert.equal($('.limit-countdown').textContent, 'in 5m');
  $('#copy').replaceChildren(); delete $('#copy').dataset.limitRepaint;
  ticks[0]();
  assert.deepEqual(stopped, [1]);
});

// ── Overview, Q&A and Task of a running run ─────────────────────────────────

function liveRig(known = {}) {
  page.body('<div id="screen"></div><div id="sec"></div>');
  const cards = [];
  const { deps, asked, names } = page.deps({
    runDetailState: { screen: $('#screen') }, rdOpenRun: () => null, hdAwayOthers: () => [], modelById: () => null, historyKeyForRun: () => 'key', runStatusMeta: () => ({ word: 'Stopped' }), personLabel: (p) => p || '',
    adoptRunCard: (sec, wrap, below) => { below.append(wrap); sec.replaceChildren(below); },
    runTaskCard: (prompt, chips, opts) => { cards.push({ prompt, chips, ...opts }); return Object.assign(page.document.createElement('div'), { textContent: prompt || '' }); },
    paintTaskTab: (sec, card) => { sec.replaceChildren(card); }, ...known,
  });
  return { live: createLiveTabs({ deps }), asked, names, cards, sec: $('#sec') };
}
const RUN = () => ({ runId: 'r1', pipelineId: 'p1', projectDir: '/one', status: 'running' });

test('a running run\'s saved data: read once per status, again when asked to; a late or lost read repaints nothing', async () => {
  const r = RUN();
  const { live, names } = liveRig({ rdOpenRun: () => r });
  const url = '/api/runs/p1';
  const [slow, release] = held({ n: 1 });
  page.answers[`GET ${url}`] = slow;
  const first = live.rdLoadData(r);
  assert.equal(live.rdLoadData(r), first);
  page.answers[`GET ${url}`] = { n: 2 };
  assert.deepEqual(await live.rdLoadData(r, { force: true }), { n: 2 });
  assert.equal(names().filter((n) => n === 'paintRdGlance').length, 1);
  release(); assert.deepEqual(await first, { n: 1 });
  assert.equal(names().filter((n) => n === 'paintRdGlance').length, 1, 'a newer read is on screen');
  assert.equal(reads(url), 2);
  r.status = 'done';
  page.answers[`GET ${url}`] = LOST;
  assert.equal(await live.rdLoadData(r), null);
  assert.equal(await live.rdLoadData({ status: 'running' }), null, 'a run with no saved record asks for none');
  assert.equal(reads(url), 3);
  await live.rdLoadData({ ...RUN(), projectDir: '', workspaceId: 'w1' });
  assert.equal(page.calls.at(-1).url, '/api/workspaces/w1/runs/p1');
});

test('Q&A of a running run: what was asked, a word when nothing was, and nothing into a tab that was left', async () => {
  const { live, asked, sec } = liveRig();
  const url = 'GET /api/runs/p1';
  page.answers[url] = {};
  live.buildRdQa(sec, { run: RUN() }); await page.settle(2);
  assert.equal(sec.textContent, 'No questions asked so far.');
  live.buildRdQa(sec, { run: { ...RUN(), pendingQuestion: {} } }); await page.settle(2);
  assert.equal(sec.textContent, 'The question waiting for you is on the run screen.');
  page.answers['GET /api/workspaces/w1/runs/p1'] = { stepQuestions: [{}] };
  live.buildRdQa(sec, { run: { ...RUN(), workspaceId: 'w1' } }); await page.settle(2);
  assert.deepEqual(asked.find((a) => a[0] === 'buildHdClarify')[2], { id: 'p1', projectKey: 'workspaces/w1', target: 'workspace' });
  const [slow, release] = held({});
  page.answers[url] = slow;
  live.buildRdQa(sec, { run: RUN() });
  sec.hidden = true;
  release(); await page.settle(3);
  assert.equal(sec.textContent, 'Loading…');
});

test('Task of a running run: a run whose prompt never came reads it from the saved state; one that has it asks nothing', async () => {
  const { live, cards, sec } = liveRig();
  live.buildRdTask(sec, { run: { ...RUN(), prompt: 'Do it', subAgents: [{ name: 'x' }] } });
  assert.equal(page.calls.length, 0);
  assert.deepEqual(cards[0].chips, ['one', '', taskSubWord([{ name: 'x' }])]);
  page.answers['GET /api/runs/p1'] = { state: { prompt: 'Saved words', planRef: { path: 'p' }, branch: { source: 'dev' } } };
  const r = RUN();
  live.buildRdTask(sec, { run: r }); await page.settle(3);
  assert.equal(sec.textContent, 'Saved words');
  assert.deepEqual([cards.at(-1).plan, cards.at(-1).chips[1], r.prompt], [true, 'dev', 'Saved words']);
  const late = RUN();
  live.buildRdTask(sec, { run: late });
  sec.replaceChildren('another tab');
  await page.settle(3);
  assert.equal(sec.textContent, 'another tab');
  assert.equal(late.prompt, undefined);
});

test('Overview of a running run: the checklists of the reviews are read once it ended, and never before', async () => {
  const { live, sec } = liveRig();
  const run = RUN();
  live.buildRdOverview(sec, { run }); await page.settle(2);
  assert.equal(page.calls.length, 0);
  run.status = 'done';
  sec.__update({ run }); sec.__update({ run }); await page.settle(2);
  assert.equal(page.calls.length, 1);
  assert.equal($('.rd-checklists').hidden, true, 'the answer holds none');
});

test('what a run that stands still says', () => {
  const { live } = liveRig({ modelById: (id) => ({ label: id === 'm' ? 'Fable' : id }) });
  const says = (over, step) => live.rdStateCopy({ ...RUN(), status: 'paused', ...over }, step);
  assert.equal(says({ pendingQuestion: {} }, 'Plan'), 'Parked on Plan until the questions above are answered.');
  assert.match(says({ pauseReason: 'model_confirm', modelConfirm: { model: 'm' } }), /^Paused before this step: it would run on Fable/);
  assert.match(says({ pauseReason: 'usage_limit', limitEngine: 'claude' }), /session\/usage limit reached\. Resume after the reset\.$/);
  assert.match(says({ pauseReason: 'error', pauseDetail: 'x' }), /^Paused after an error: x\./);
  assert.match(says({ lastAction: { kind: 'pause', by: 'Ann' } }), /^Paused by Ann\./);
  assert.equal(says({ status: 'stopped', lastAction: { kind: 'stop', by: 'Ann' } }), 'Stopped by Ann.');
  assert.equal(says({ status: 'running' }), '');
});

// ── Task, Memory and the workflow card ──────────────────────────────────────

const RWF = `<div class="rd"><section class="rwf" hidden><header class="rwf-head"><h2 class="rov-title"></h2><span class="rwf-status" hidden></span><div class="rwf-acts"><a class="rwf-link-head" href="#"></a></div></header>
  <div class="rwf-body" hidden><div class="rwf-well"><div class="run-flow"></div></div><div class="rwf-foot" hidden><span class="rwf-caption"></span><a class="rwf-link" href="#"></a></div></div></section></div>`;
function taskRig(known = {}) {
  page.body(`${RWF}<div id="sec"></div>`);
  const { deps, asked, names } = page.deps({
    state: { projects: [{ path: '/one', key: 'one' }] }, localStorage: page.window.localStorage, hdStoreKey: (r) => r.key, bindMarkdown: (el, text) => { el.textContent = text; return true; },
    bindMarkdownReady: async () => true, rdScreenHash: () => 'running/r1/details/workflow', runDetailState: { runId: 'r1' }, histDetailState: null, GRAPH_MOUNTS: new Set(), ...known,
  });
  return { task: createTaskTab({ deps }), asked, names, sec: $('#sec') };
}

test('Task: the setup a run started with is asked once, and again only when no answer came', async () => {
  const { task, sec } = taskRig();
  const url = 'GET /api/pipelines/p1/setup';
  const paint = async (over) => { task.buildHdTask(sec, { id: 'p1', projectName: 'One' }, { state: { prompt: 'Do it', ...over } }); await page.settle(3); };
  page.answers[url] = LOST;
  await paint();
  assert.doesNotMatch($('.run-task-side').textContent, /Normal/);
  assert.equal($('.run-task-body').textContent, 'Do it');
  page.answers[url] = { setup: { engine: 'claude', workflowId: 'wf_default', guardrailsId: 'normal' } };
  await paint(); await paint();
  assert.equal(page.calls.length, 2);
  assert.match($('.run-task-side').textContent, /Normal/);
  const cut = taskRig();
  const other = async () => { cut.task.buildHdTask(cut.sec, { id: 'p2' }, { state: {} }); await page.settle(3); };
  page.answers['GET /api/pipelines/p2/setup'] = CUT_OFF;
  await other();
  page.answers['GET /api/pipelines/p2/setup'] = { setup: null };
  await other(); await other();
  assert.equal(page.calls.length, 4, 'a setup that could not be read is asked for again, a run without one is not');
  const second = taskRig();
  second.task.buildHdTask(second.sec, { id: 'p1' }, { state: {} }); await page.settle(3);
  assert.equal(page.calls.length, 5, 'another page asks for itself');
  assert.equal($('.run-task-body').textContent, '(no prompt recorded)');
});

test('Memory of a running run: only a changed list is drawn again, and the focused note keeps the focus', () => {
  const { task, sec } = taskRig();
  const change = (kind, name) => ({ agentKey: 'planner', nodeId: 'n1', [kind]: [{ scope: 'project', name }] });
  const run = { ...RUN(), memory: { changes: [change('added', 'one')] } };
  task.buildRdMemory(sec, { run });
  const row = () => $('.rmem-row');
  assert.match(row().getAttribute('href'), /projects\/one/, 'a live run finds its store by its folder');
  const before = row();
  before.focus();
  sec.__update({ run: { ...run, status: 'done' } });
  assert.equal(row(), before);
  sec.__update({ run: { ...run, memory: { changes: [...run.memory.changes, change('deleted', 'two')] } } });
  assert.equal(page.document.querySelectorAll('.rmem-row').length, 2);
  assert.notEqual(row(), before);
  assert.equal(page.document.activeElement, row());
  assert.deepEqual(task.rdMemoryRows({ ...run, memory: null, _rdData: { data: { memory: run.memory } } }), [], 'an empty list of a run that goes is the truth');
});

test('the workflow card: the switch keeps one choice for every run, a plain click on its link stays in the page', () => {
  const { task, asked } = taskRig();
  const screen = $('.rd');
  const stepper = { version: 2, steps: [], graph: { nodes: [{ id: 'n1', kind: 'agent', key: 'planner' }], wires: [] } };
  const args = { stepper, steps: [], decorFor: (mode) => ({ mode, status: { n1: 'active' } }), status: 'running' };
  task.paintWorkflowCard(screen, args);
  assert.deepEqual([$('.rwf').hidden, $('.rwf').dataset.open, $('.rwf-body').hidden], [false, '1', false], 'a run that goes shows its graph');
  assert.equal(asked.filter((a) => a[0] === 'paintGraphFor').length, 1);
  assert.equal($('.rwf-link').getAttribute('href'), '#running/r1/details/workflow');
  $('.rwf-toggle').checked = false;
  $('.rwf-toggle').dispatchEvent(new page.window.Event('change', { bubbles: true }));
  assert.equal($('.rwf-body').hidden, true);
  assert.ok(asked.some((a) => a[0] === 'destroyGraphMounts'));
  task.paintWorkflowCard(screen, args);
  assert.equal($('.rwf').dataset.open, '0', 'the next run opens as it was left');
  assert.equal(page.document.querySelectorAll('.rwf-toggle').length, 1);
  page.click($('.rwf-link'));
  assert.deepEqual(asked.filter((a) => a[0] === 'rdGoDetails'), [['rdGoDetails', 'workflow']]);
  $('.rwf-link').dispatchEvent(new page.window.MouseEvent('click', { bubbles: true, cancelable: true, metaKey: true }));
  assert.equal(asked.filter((a) => a[0] === 'rdGoDetails').length, 1, 'a new tab is the browser\'s');
});

// ── Presets ─────────────────────────────────────────────────────────────────

const PRESET = (id, over = {}) => ({ id, name: `Preset ${id}`, scope: { kind: 'global' }, setup: { workflowId: 'wf_default', engine: 'claude', ...over } });
function presetsRig({ state = {}, known = {} } = {}) {
  page.body('<select id="projects"><option></option><option></option></select><button id="btn"></button><button id="update"></button><span id="chip" hidden></span><div id="broken"></div><div id="notes"></div><textarea id="prompt"></textarea><input type="checkbox" id="mock">');
  const host = { projectSelect: $('#projects'), presetBtn: $('#btn'), presetUpdate: $('#update'), presetChip: $('#chip'), presetBroken: $('#broken'), rerunNotes: $('#notes'), prompt: $('#prompt'), mock: $('#mock') };
  const st = { presets: [PRESET('a'), PRESET('b')], preset: null, rerun: null, runTarget: 'project', projects: [{ key: 'one', name: 'One', path: '/one' }], workspaces: [], models: [], guardrailSets: [], config: {}, tagDims: { dims: [] }, sync: {}, workflowId: 'wf_default', ...state };
  const { deps, asked, names } = page.deps({
    state: st, router: { currentShownView: 'new', newFormVisit: 0 }, selectedProjectPath: () => '/one', runPrFields: () => ({ apply() {} }), buildRunBody: () => ({ projectDir: '/one', workflowId: 'wf_default' }),
    listWorkflowsApi: async () => [], EXTRAS_MAX_BYTES: 1000, ...known,
  });
  const presets = createPresets({ host, deps });
  presets.wire();
  return { presets, state: st, asked, names, said: () => asked.filter((a) => a[0] === 'setFormMsg').map((a) => a[1]) };
}
const check = (id) => `POST /api/presets/${id}/check`;

test('a preset: the check of the one picked last is the only one that lands; one that failed says so', async () => {
  const { presets, state, said } = presetsRig();
  const [slow, release] = held({ broken: [{ item: 'model', ref: 'n1', message: 'Model gone' }] });
  page.answers[check('a')] = slow;
  page.answers[check('b')] = { broken: [] };
  const first = presets.applyPreset('a');
  await page.settle(2);
  await presets.applyPreset('b');
  release(); await first;
  assert.deepEqual([state.preset.id, state.preset.broken, presets.presetBlockReason()], ['b', [], '']);
  const [lost, letGo] = held(LOST);
  page.answers[check('a')] = lost;
  const overtaken = presets.applyPreset('a');
  await page.settle(2);
  await presets.applyPreset('b');
  letGo(); await overtaken;
  assert.deepEqual(said(), [], 'nobody asks about that preset any more');
  page.answers[check('a')] = { broken: [{ item: 'model', ref: 'n1', message: 'Model gone' }] };
  await presets.applyPreset('a');
  assert.equal(presets.presetBlockReason(), 'Model gone');
  page.answers[check('a')] = LOST;
  await presets.applyPreset('a');
  assert.deepEqual(said(), [`Could not check the preset: ${UNREACHABLE_READ}`]);
  await presets.applyPreset('nobody');
  assert.equal(state.preset, null);
});

test('a preset: a burst of form changes is checked once, and the preset reads as modified', async () => {
  const { presets, state } = presetsRig();
  page.answers[check('a')] = { broken: [] };
  await presets.applyPreset('a');
  page.calls.length = 0;
  presets.notePresetChange(); presets.notePresetChange();
  assert.equal($('#chip').textContent, 'Modified');
  assert.equal($('#update').hidden, false);
  await new Promise((r) => { setTimeout(r, 330); });
  assert.equal(page.calls.length, 1);
  page.answers['PUT /api/presets/a'] = LOST;
  page.click($('#update')); await page.settle(3);
  assert.equal(state.preset.modified, true);
  page.answers['PUT /api/presets/a'] = { preset: { ...PRESET('a'), name: 'Again' } };
  page.click($('#update')); await page.settle(4);
  assert.deepEqual([state.preset.modified, state.presets[0].name], [false, 'Again']);
});

test('Run again: the last click wins, a page left meanwhile keeps its form, a lost read is said', async () => {
  const { presets, asked } = presetsRig();
  const opened = () => asked.filter((a) => a[0] === 'openNewPipeline').map((a) => a[1].prompt);
  const [slow, release] = held({ prompt: 'first', target: { kind: 'none' } });
  page.answers['GET /api/pipelines/p1/rerun'] = slow;
  page.answers['GET /api/pipelines/p2/rerun'] = { prompt: 'second', target: { kind: 'none' }, extras: [{ name: 'spec.md', available: true }] };
  page.answers['GET /api/runs/p2/artifact-raw/extras/spec.md'] = LOST;
  const first = presets.rerunRun('p1');
  await presets.rerunRun('p2');
  release(); await first;
  assert.deepEqual(opened(), ['second']);
  const [lost, letGo] = held(LOST);
  page.answers['GET /api/pipelines/p1/rerun'] = lost;
  const overtaken = presets.rerunRun('p1');
  await presets.rerunRun('p2');
  letGo(); await overtaken;
  assert.deepEqual([opened(), toasts()], [['second', 'second'], []], 'a click that was overtaken says nothing');
  assert.deepEqual(asked.find((a) => a[0] === 'openNewPipeline')[1].rerun.missing, ['spec.md'], 'a file that could not be read is named');
  const [late, go] = held({ prompt: 'third', target: { kind: 'none' } });
  page.answers['GET /api/pipelines/p3/rerun'] = late;
  const third = presets.rerunRun('p3');
  page.window.location.hash = '#history';
  go(); await third;
  assert.deepEqual(opened(), ['second', 'second']);
  page.answers['GET /api/pipelines/p4/rerun'] = LOST;
  await presets.rerunRun('p4');
  assert.match(toasts().join(), /Couldn't load the earlier run/);
});

test('Run again: the form holds the earlier run until it is left, and a preset picked on it takes its place', async () => {
  const visit = { currentShownView: 'new', newFormVisit: 3 };
  const { presets, state } = presetsRig({ known: { router: visit } });
  const earlier = { runId: 'p1', label: 'Old', setup: { humanInLoop: true, engine: 'claude' }, broken: [], missing: ['a.md'], restored: [], lost: [] };
  await presets.applyRerun(earlier, 2);
  assert.equal(state.rerun, null, 'the visit it was asked in is over');
  await presets.applyRerun(earlier, 3);
  assert.equal(presets.presetHumanInLoop(), true);
  assert.match($('#notes').textContent, /a\.md/);
  page.answers[check('a')] = { broken: [] };
  await presets.applyPreset('a');
  assert.deepEqual([state.rerun.setup, state.rerun.unrecorded, presets.activeSetup().id], [{}, true, 'a']);
  presets.clearRerun();
  assert.deepEqual([state.rerun, $('#notes').hidden], [null, true]);
});

test('presets of Settings: Use names New run, and two pages keep their own late answers apart', async () => {
  const one = presetsRig();
  page.answers[check('a')] = { broken: [] };
  await one.presets.usePresetOnNewRun('a');
  assert.equal(page.window.location.hash, '#new');
  assert.equal(page.document.activeElement, $('#prompt'));
  page.answers['GET /api/presets'] = { presets: [PRESET('z')] };
  assert.deepEqual((await one.presets.loadPresets()).map((p) => p.id), ['z']);
  page.answers['GET /api/pipelines/p1/rerun'] = { prompt: 'one', target: { kind: 'none' } };
  const two = presetsRig();
  await Promise.all([one.presets.rerunRun('p1'), two.presets.rerunRun('p1')]);
  assert.deepEqual([one, two].map((r) => r.names().filter((n) => n === 'openNewPipeline').length), [1, 1], 'a click on one page supersedes none on the other');
  assert.equal(two.state.preset, null);
});

// ── A run's setup used again ────────────────────────────────────────────────

function saveRig(known = {}) {
  page.body('<button id="save" hidden></button><button id="again" hidden></button><dl id="of"><dd class="rd-kv-v"></dd></dl>');
  const st = { presets: [PRESET('a')] };
  const { deps, asked } = page.deps({ state: st, presetTargetNames: () => ({}), runs: new Map(), histDetailState: null, ...known });
  return { use: createRunToPreset({ deps }), state: st, asked };
}

test('Save as preset on a run: its setup is asked once, again after a refusal, and never painted on another run', async () => {
  const { use } = saveRig();
  const paint = (id, current = () => true) => use.paintRunSavePreset($('#save'), { id }, current);
  page.answers['GET /api/pipelines/p1/setup'] = LOST;
  await paint('p1');
  assert.equal($('#save').hidden, true);
  page.answers['GET /api/pipelines/p1/setup'] = { setup: { engine: 'claude' } };
  await paint('p1');
  assert.equal($('#save').hidden, false);
  await paint('p1');
  assert.equal(reads('/api/pipelines/p1/setup'), 2);
  page.answers['GET /api/pipelines/p2/setup'] = { setup: { engine: 'claude' } };
  await paint('p2', () => false);
  assert.equal($('#save').hidden, true, 'another run was opened meanwhile');
  const second = saveRig().use;
  await second.paintRunSavePreset($('#save'), { id: 'p1' }, () => true);
  assert.equal(reads('/api/pipelines/p1/setup'), 3, 'a second page asks for itself');
});

test('Save as preset on a run: a name that is taken is said under the name; a run without a setup hides the button', async () => {
  const names = ['Mine', 'Mine too', null];
  const hints = [];
  const { use, state } = saveRig({ promptModal: async ({ fields }) => { hints.push(fields[0].hint || ''); const name = names.shift(); return name ? { name, scope: 'global' } : null; } });
  page.answers['GET /api/pipelines/p1/setup'] = { setup: {} };
  const said = [{ status: 409, body: {} }, { preset: PRESET('n') }];
  page.answers['POST /api/pipelines/p1/preset'] = () => said.shift();
  await use.paintRunSavePreset($('#save'), { id: 'p1' }, () => true);
  page.click($('#save')); await page.settle(5);
  assert.deepEqual(hints, ['', 'A preset with this name already exists']);
  assert.deepEqual(state.presets.map((p) => p.id), ['a', 'n']);
  assert.match(toasts().join(), /Saved preset "Preset n"/);
  names.unshift('Third');
  page.answers['POST /api/pipelines/p1/preset'] = { status: 404, body: { code: 'no-run-setup' } };
  page.click($('#save')); await page.settle(5);
  assert.equal($('#save').hidden, true);
  assert.match(toasts().join(), /Could not save the preset/);
});

test('Run again on a run: offered with a saved record, dead while the run goes; its first run is a link while it is there', async () => {
  await checkRows([
    { name: 'ended', run: () => { const { use, asked } = saveRig(); use.paintRerunCarrier($('#again'), { id: 'p1', status: 'done', title: 'T' }); assert.deepEqual([$('#again').hidden, $('#again').disabled], [false, false]); page.click($('#again')); assert.deepEqual(asked, [['rerunRun', 'p1', 'T']]); } },
    { name: 'live', run: () => { const { use } = saveRig(); use.paintRerunCarrier($('#again'), { id: 'p1', status: 'done', live: true }); assert.equal($('#again').disabled, true); assert.equal($('#again').onclick, null); } },
    { name: 'no record', run: () => { const { use } = saveRig(); use.paintRerunCarrier($('#again'), { status: 'done' }); assert.equal($('#again').hidden, true); } },
    { name: 'live here', run: () => { const { use } = saveRig({ runs: new Map([['r', { pipelineId: 'p1', status: 'running' }], ['s', { pipelineId: 'p2', status: 'done' }]]) }); assert.deepEqual([use.runLiveHere('p1'), use.runLiveHere('p2')], [true, false]); } },
    { name: 'the run it came from', run: () => { saveRig(); paintRerunOf($('#of'), null); assert.equal($('#of').textContent, ''); paintRerunOf(null, null); } },
  ]);
});
