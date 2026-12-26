import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { held, usePage, CUT_OFF, LOST } from './helpers/fake-host.mjs';
import { checkRows } from './helpers/rows.mjs';
import { endsAt, readerWrites } from './helpers/reader-clock.mjs';
import { createDetailTabs, reselectHiddenDetailTabs } from '../ui/public/run-page/detail-tabs.mjs';
import { createLimitPanel } from '../ui/public/run-page/limit-panel.mjs';
import { createLiveTabs } from '../ui/public/run-page/live-tabs.mjs';
import { createTaskTab, taskSubWord } from '../ui/public/run-page/task-tab.mjs';
import { createOpenArtifact } from '../ui/public/run-page/open-artifact.mjs';
import { createAwayAnswers } from '../ui/public/run-page/away-answers.mjs';
import { createPrStatus } from '../ui/public/run-page/pr-status.mjs';
import { paintPrCta } from '../ui/public/run-page/pr-button.mjs';
import { parseLogRecs } from '../ui/public/run-page/saved-log.mjs';
import { openTypedForm } from './helpers/popups.mjs';
import { createPresets } from '../ui/public/run-presets/presets.mjs';
import { createRunToPreset, paintRerunOf } from '../ui/public/run-presets/run-to-preset.mjs';
import { UNREACHABLE_DETAIL, UNREACHABLE_READ } from '../ui/public/action-errors.mjs';
import { dueTime } from '../src/shared/format.mjs';

const page = usePage({ beforeEach, afterEach });
const $ = (sel) => page.$(sel);
const toasts = () => [...page.document.querySelectorAll('.toast')].map((t) => t.textContent);
const reads = (path) => page.calls.filter((c) => c.method === 'GET' && c.url.split('?')[0] === path).length;
const level = (name) => { page.document.documentElement.dataset.level = name; };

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

const HOUR = 3_600_000;
function limitRig(known = {}) {
  page.body('<p><span id="copy">kept</span><span id="acts"></span></p>');
  const tickets = [];
  const posted = [];
  const view = { isLoaded: () => true, tickets: () => tickets, noteTicket: (t) => { tickets.push(t); }, forgetTicket: (id) => { tickets.splice(tickets.findIndex((t) => t.id === id), 1); } };
  const { deps, asked, names } = page.deps({
    schedulesView: view, runs: new Map(), runDetailState: {}, histDetailState: null,
    postResumeTicket: async (body) => { posted.push(body); return { data: { runId: 't1', scheduledFor: body.scheduledFor } }; }, ...known,
  });
  const limit = createLimitPanel({ deps });
  const run = { pipelineId: 'p1', pauseDetail: 'session limit', limitEngine: 'claude', limitResetAt: new Date(Date.now() + 2 * HOUR).toISOString() };
  const paint = () => limit.paintLimitNotice($('#copy'), $('#acts'), run, paint);
  return { limit, run, paint, tickets, posted, asked, names };
}

test('usage limit: Resume at books one resume, then Cancel stands in its place with the focus; Cancel takes it back', async () => {
  const { paint, tickets, posted, run } = limitRig();
  assert.equal(paint().state, 'B');
  const resets = `session limit. It resets at ${dueTime(run.limitResetAt)}, in `;
  assert.ok(['2h', '1h 59m'].some((left) => $('#copy').textContent.includes(`${resets}${left}`)), $('#copy').textContent);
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
  assert.equal(limit.limitRowNote({ ...run, pauseReason: 'usage_limit' }), `resets ${dueTime(run.limitResetAt)}`);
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

test('usage limit: a time that brings its own full stop ends its sentence', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date(2026, 9, 21, 12).getTime() });
  readerWrites(t, '06:00 p.m.');
  const { limit, run } = limitRig();
  const says = (ago) => { limit.paintLimitNotice($('#copy'), $('#acts'), { ...run, limitResetAt: new Date(Date.now() - ago).toISOString() }); return $('#copy').textContent.replace(/^.*limit\. /, ''); };
  assert.deepEqual([60_000, HOUR].map(says), ['It reset at 06:00 p.m.', 'It reset at 06:00 p.m. Resume to continue.']);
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

test('what a run that stands still says', (t) => {
  const { live } = liveRig({ modelById: (id) => ({ label: id === 'm' ? 'Fable' : id }) });
  const says = (over, step) => live.rdStateCopy({ ...RUN(), status: 'paused', ...over }, step);
  assert.equal(says({ pendingQuestion: {} }, 'Plan'), 'Parked on Plan until the questions above are answered.');
  assert.match(says({ pauseReason: 'model_confirm', modelConfirm: { model: 'm' } }), /^Paused before this step: it would run on Fable/);
  assert.match(says({ pauseReason: 'usage_limit', limitEngine: 'claude' }), /session\/usage limit reached\. Resume after the reset\.$/);
  assert.match(says({ pauseReason: 'error', pauseDetail: 'x' }), /^Paused after an error: x\./);
  assert.match(says({ lastAction: { kind: 'pause', by: 'Ann' } }), /^Paused by Ann\./);
  assert.equal(says({ status: 'stopped', lastAction: { kind: 'stop', by: 'Ann' } }), 'Stopped by Ann.');
  assert.equal(says({ status: 'running' }), '');
  const ended = { status: 'stopped', finishedAtMs: Date.now() - 86_400_000 };
  assert.equal(says(ended), endsAt('Stopped. Finished at', ended.finishedAtMs));
  readerWrites(t, '09:05 a.m.');
  assert.equal(says(ended), 'Stopped. Finished at 09:05 a.m.');
});

function taskRig(known = {}) {
  page.body('<div id="sec"></div>');
  const { deps } = page.deps({
    state: { projects: [{ path: '/one', key: 'one' }] }, hdStoreKey: (r) => r.key, bindMarkdown: (el, text) => { el.textContent = text; return true; },
    bindMarkdownReady: async () => true, ...known,
  });
  return { task: createTaskTab({ deps }), sec: $('#sec') };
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

test('Memory of a running run: a focused note with a quote in its name keeps the focus when the list is drawn again', () => {
  const { task, sec } = taskRig();
  const change = (kind, name) => ({ agentKey: 'planner', nodeId: 'n1', [kind]: [{ scope: 'project', name }] });
  const run = { ...RUN(), memory: { changes: [change('added', 'the "old" way')] } };
  task.buildRdMemory(sec, { run });
  $('.rmem-row').focus();
  sec.__update({ run: { ...run, memory: { changes: [...run.memory.changes, change('deleted', 'two')] } } });
  assert.equal(page.document.querySelectorAll('.rmem-row').length, 2);
  assert.equal(page.document.activeElement, $('.rmem-row'));
});

const PRESET = (id, over = {}) => ({ id, name: `Preset ${id}`, scope: { kind: 'global' }, setup: { workflowId: 'wf_default', engine: 'claude', ...over } });
function presetsRig({ state = {}, known = {} } = {}) {
  page.body('<select id="projects"><option></option><option></option></select><button id="btn"></button><button id="update"></button><button id="clear"></button><span id="chip" hidden></span><div id="broken"></div><div id="notes"></div><textarea id="prompt"></textarea><input type="checkbox" id="mock"><div id="msg"></div>');
  const host = { formMsg: $('#msg'), projectSelect: $('#projects'), presetBtn: $('#btn'), presetUpdate: $('#update'), presetClear: $('#clear'), presetChip: $('#chip'), presetBroken: $('#broken'), rerunNotes: $('#notes'), prompt: $('#prompt'), mock: $('#mock') };
  const st = { presets: [PRESET('a'), PRESET('b')], preset: null, rerun: null, runTarget: 'project', projects: [{ key: 'one', name: 'One', path: '/one' }], workspaces: [], models: [], guardrailSets: [], config: {}, tagDims: { dims: [] }, sync: {}, workflowId: 'wf_default', ...state };
  const { deps, asked, names } = page.deps({
    state: st, router: { currentShownView: 'new', newFormVisit: 0 }, selectedProjectPath: () => '/one', runPrFields: () => ({ apply() {} }), buildRunBody: () => ({ projectDir: '/one', workflowId: 'wf_default' }),
    listWorkflowsApi: async () => [], ...known,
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
  const FAILED = `Could not check the preset: ${UNREACHABLE_READ}`;
  assert.deepEqual(said(), [FAILED]);
  page.answers[check('a')] = { broken: [] };
  $('#msg').textContent = 'Select a project first.';
  await presets.applyPreset('a');
  assert.deepEqual(said(), [FAILED], 'another message stays');
  page.answers[check('a')] = LOST;
  await presets.applyPreset('a');
  $('#msg').textContent = FAILED;
  page.answers[check('a')] = { broken: [] };
  await presets.applyPreset('a');
  assert.deepEqual(said(), [FAILED, FAILED, ''], 'a later check that went through takes the message away');
  await presets.applyPreset('nobody');
  assert.equal(state.preset, null);
});

test('a preset of a project, picked before the list of projects is there, waits for it; the one picked last is applied', async () => {
  const projects = Promise.withResolvers();
  const { presets, state } = presetsRig({ state: { projects: [], projectsLoaded: false }, known: { bootProjects: projects.promise } });
  state.presets = [PRESET('a'), { ...PRESET('b', { sourceBranch: 'dev' }), scope: { kind: 'project', ref: 'two' } }];
  for (const id of ['a', 'b']) page.answers[check(id)] = { broken: [] };
  const [first, last] = [presets.applyPreset('a'), presets.applyPreset('b')];
  await page.settle(5);
  assert.equal(state.preset, null);
  state.runTarget = 'none';
  Object.assign(state, { projectsLoaded: true, projects: [{ key: 'two', name: 'Two', path: '/two' }] });
  projects.resolve(); await Promise.all([first, last]);
  assert.deepEqual([state.preset.id, $('#projects').selectedIndex], ['b', 1]);
});

test('a preset that waits for the list of projects gives way to a rerun, and a pinned one to a target the person picks', async () => {
  for (const giveWay of [
    async ({ presets }) => { page.answers['GET /api/pipelines/p1/rerun'] = { prompt: 'Again', target: { kind: 'project' }, setup: null, broken: [], extras: [] }; await presets.rerunRun('p1'); },
    async ({ presets, state }) => { state.runTarget = 'none'; void presets.reapplyPresetAfter(); },
    async ({ state }) => { state.selectedWorkspaceId = 'ws_two'; },
  ]) {
    const projects = Promise.withResolvers();
    const rig = presetsRig({ state: { projects: [], projectsLoaded: false, selectedWorkspaceId: 'ws_one' }, known: { bootProjects: projects.promise } });
    rig.state.presets = [{ ...PRESET('b'), scope: { kind: 'project', ref: 'one' } }];
    const picked = rig.presets.applyPreset('b');
    await giveWay(rig);
    Object.assign(rig.state, { projectsLoaded: true, projects: [{ key: 'one', name: 'One', path: '/one' }] });
    projects.resolve(); await picked;
    assert.equal(rig.state.preset, null);
  }
});

test('an earlier run with no recorded setup leaves the project picked next its own engine, workflow and guardrails', async () => {
  const form = { engine: 'claude', workflowId: 'wf_default', guardrailsId: 'permissive' };
  const own = { engine: 'codex', workflowId: 'wf_own', guardrailsId: 'normal' };
  const { presets, state } = presetsRig({ state: form, known: { setRunEngine: (v) => { state.engine = v; },
    loadWorkflowsInto: async (v) => { state.workflowId = v; }, loadGuardrailsInto: async (v) => { state.guardrailsId = v; } } });
  page.answers['POST /api/pipelines/p1/rerun/check'] = { broken: [] };
  await presets.applyRerun({ runId: 'p1', setup: null, broken: [] }, 0);
  await presets.reapplyPresetAfter(Promise.resolve().then(() => { Object.assign(state, own); }));
  assert.deepEqual(Object.fromEntries(Object.keys(own).map((k) => [k, state[k]])), own);
});

test('Save as preset refused while the person typed in a dialog opened since: said in a toast, not asked again over it', async () => {
  const press = { form: () => { page.click($('#btn')); page.click([...page.document.querySelectorAll('[role="menuitem"]')].find((n) => n.textContent.trim() === 'Save as preset')); },
    run: () => page.click($('#save')) };
  for (const from of ['form', 'run']) {
    const [late, release] = held({ status: 409, body: { error: 'taken' } });
    const prompts = [];
    const promptModal = async (o) => { prompts.push(o.title); return prompts.length > 1 ? null : { name: 'Mine', scope: 'global' }; };
    page.answers['POST /api/presets'] = late;
    page.answers['POST /api/pipelines/p1/preset'] = late;
    page.answers['GET /api/pipelines/p1/setup'] = { setup: { engine: 'claude' } };
    if (from === 'form') presetsRig({ known: { promptModal } });
    else await saveRig({ promptModal }).use.paintRunSavePreset($('#save'), { id: 'p1' }, () => true);
    press[from]();
    await page.settle(4);
    assert.equal(page.sent('POST').length, from === 'form' ? 1 : 2, `${from}: the preset is being saved`);
    const said = toasts().length;
    const form = openTypedForm(page.document);
    release();
    await page.settle(4);
    assert.equal(prompts.length, 1, from);
    assert.equal(toasts().length, said + 1);
    assert.match(toasts().at(-1), /Could not save the preset.*already exists/);
    form.close();
  }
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

test('Rename or Edit scope of a preset that waits for its own save stays away once another dialog holds typed text', async () => {
  await checkRows(['Rename', 'Edit scope'].map((name) => ({ name, run: async () => {
    const asked = [];
    const r = presetsRig({ known: { withWorkspaces: async () => {}, loadProjects: async () => {}, promptModal: async (o) => { asked.push(o.title); return o.title === 'Rename preset' ? { name: 'Renamed' } : null; } } });
    page.document.body.insertAdjacentHTML('beforeend', '<div id="presets-list"></div>');
    page.answers['GET /api/presets'] = { presets: [PRESET('a'), PRESET('b')] };
    await r.presets.loadPresetsView();
    const press = async (label) => { page.click([...$('#presets-list').querySelectorAll('button')].find((b) => b.textContent.trim() === label)); await page.settle(3); };
    const [late, release] = held({ preset: { ...PRESET('a'), name: 'Renamed' } });
    page.answers['PUT /api/presets/a'] = late;
    await press('Rename');
    await press(name);
    const form = openTypedForm(page.document);
    release();
    await page.settle(6);
    assert.deepEqual(asked, ['Rename preset'], 'only the first one was shown');
    form.close();
  } })));
});

test("Rename from New run's Preset menu that stays away leaves the focus in the dialog that holds typed text", async () => {
  const r = presetsRig({ known: { promptModal: async () => ({ name: 'Renamed' }) } });
  page.answers[check('a')] = { broken: [] };
  await r.presets.applyPreset('a');
  page.document.body.insertAdjacentHTML('beforeend', '<div id="presets-list"></div>');
  page.answers['GET /api/presets'] = { presets: [PRESET('a')] };
  await r.presets.loadPresetsView();
  const [late, release] = held({ preset: { ...PRESET('a'), name: 'Renamed' } });
  page.answers['PUT /api/presets/a'] = late;
  page.click([...$('#presets-list').querySelectorAll('button')].find((b) => b.textContent.trim() === 'Rename'));
  await page.settle(3);
  page.click($('#btn'));
  page.click([...page.document.querySelectorAll('[role="menuitem"]')].find((n) => /^Rename/.test(n.textContent.trim())));
  await page.settle(3);
  const form = openTypedForm(page.document);
  const box = page.document.querySelector('.viewer-modal input');
  box.focus();
  release();
  await page.settle(6);
  await new Promise((done) => { page.window.requestAnimationFrame(() => page.window.requestAnimationFrame(done)); });
  assert.equal(page.document.activeElement, box);
  form.close();
});

test('a preset that waits for its own save gives way to what is picked after it: another preset, none, an earlier run', async () => {
  await checkRows([['another preset', ({ presets }) => presets.applyPreset('b'), 'b'], ['none', () => page.click($('#clear')), null],
    ['an earlier run', ({ presets, state }) => { state.preset = null; page.answers['GET /api/pipelines/p1/rerun'] = { prompt: 'again', extras: [], broken: [], setup: {} }; return presets.rerunRun('p1'); }, null]]
    .map(([name, pick, want]) => ({ name, run: async () => {
      const r = presetsRig({ known: { promptModal: async () => ({ name: 'Renamed' }) } });
      page.answers[check('a')] = { broken: [] };
      page.answers[check('b')] = { broken: [] };
      const [late, release] = held({ preset: { ...PRESET('a'), name: 'Renamed' } });
      page.answers['PUT /api/presets/a'] = late;
      await r.presets.applyPreset('a');
      page.click($('#btn'));
      page.click([...page.document.querySelectorAll('[role="menuitem"]')].find((n) => /^Rename/.test(n.textContent.trim())));
      await page.settle(3);
      const waiting = r.presets.applyPreset('a');
      await page.settle(2);
      await pick(r);
      release();
      await waiting;
      await page.settle(4);
      assert.equal(r.state.preset?.id ?? null, want);
    } })));
});

test('a preset and its own save: picked or renamed again meanwhile it is as saved; a form change since the press stays a change', async () => {
  const names = [];
  const { presets, state } = presetsRig({ known: { promptModal: async (o) => { names.push(o.fields[0].value); return { name: 'Renamed' }; }, buildRunBody: () => ({ projectDir: '/one', workflowId: 'wf_default', engine: 'codex' }) } });
  page.answers[check('a')] = { broken: [] };
  page.answers[check('b')] = { broken: [] };
  const [late, release] = held({ preset: PRESET('a', { engine: 'codex' }) });
  page.answers['PUT /api/presets/a'] = late;
  await presets.applyPreset('a');
  presets.notePresetChange();
  page.click($('#update'));
  await page.settle(2);
  presets.notePresetChange();
  await page.settle(2);
  const other = presets.applyPreset('b');
  await other;
  const back = presets.applyPreset('a');
  release();
  await back;
  assert.deepEqual([state.preset.setup.engine, state.preset.modified], ['codex', false]);

  const [slow, land] = held({ preset: PRESET('a', { engine: 'codex' }) });
  page.answers['PUT /api/presets/a'] = slow;
  presets.notePresetChange();
  page.click($('#update'));
  await page.settle(2);
  presets.notePresetChange();
  land();
  await page.settle(4);
  assert.equal(state.preset.modified, true, 'the change since the press is not saved');

  const [rename, renamed] = held({ preset: { ...PRESET('a'), name: 'Renamed' } });
  page.answers['PUT /api/presets/a'] = rename;
  const press = async () => { page.click($('#btn')); page.click([...page.document.querySelectorAll('[role="menuitem"]')].find((n) => /^Rename/.test(n.textContent.trim()))); await page.settle(3); };
  await press();
  await press();
  assert.deepEqual(names, ['Preset a'], 'the name on the page is about to change');
  renamed();
  await page.settle(4);
  assert.deepEqual(names, ['Preset a', 'Renamed']);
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

const ARTIFACTS = '/api/runs/p1/artifacts';
const file = (relPath) => ({ kind: 'deck', relPath, nodeId: 'build', stepKey: 'build#1', cycle: 1 });
function artifactsRig(run) {
  const { buildRdArtifacts } = createOpenArtifact(page.deps());
  return () => {
    const sec = page.document.createElement('section');
    page.document.body.replaceChildren(sec);
    buildRdArtifacts(sec, { run });
    return () => [...sec.querySelectorAll('.afb-name')].map((n) => n.textContent);
  };
}

test('Artifacts of a running run: a tab opened again while its files are still read shows them, from the one read', async () => {
  const [answer, land] = held({ artifacts: [file('plan.html')], truncated: false });
  page.answers[`GET ${ARTIFACTS}`] = answer;
  const open = artifactsRig({ id: 'r1', pipelineId: 'p1', artifacts: [] });
  open();
  const shown = open();
  land();
  await page.settle();
  assert.deepEqual(shown(), ['plan.html']);
  assert.equal(reads(ARTIFACTS), 1);
});

test('Artifacts of a running run: files that were read are drawn once, not again and again', async () => {
  let asked = 0;
  const run = { id: 'r1', artifacts: [], get pipelineId() { asked += 1; return asked > 50 ? '' : 'p1'; } };
  page.answers[`GET ${ARTIFACTS}`] = { artifacts: [file('plan.html')], truncated: false };
  const shown = artifactsRig(run)();
  await page.settle();
  assert.deepEqual(shown(), ['plan.html']);
  assert.ok(asked < 50, `painted again and again: ${asked} times`);
});

test('Artifacts of a running run: a file announced live hides no other file of the same name', async () => {
  const run = { id: 'r1', pipelineId: 'p1', artifacts: [{ kind: 'deck', path: '/abs/run/deck/index.html' }] };
  page.answers[`GET ${ARTIFACTS}`] = { artifacts: [file('index.html'), file('deck/index.html')], truncated: false };
  const shown = artifactsRig(run)();
  await page.settle();
  assert.deepEqual(run.artifacts.map((a) => a.relPath || a.path), ['/abs/run/deck/index.html', 'index.html']);
  assert.deepEqual(shown(), ['index.html', 'index.html']);
});

test('Away mode of a running run: a project whose settings cannot be read leaves the pill empty and is not painted again and again', async () => {
  const { paintRdAwayPill } = createAwayAnswers(page.deps({ state: {} }));
  const pill = page.document.createElement('span');
  let paints = 0;
  const screen = { querySelector: () => { paints += 1; return paints > 50 ? null : pill; } };
  page.answers['GET /api/away-mode'] = { status: 500, body: { error: 'down' } };
  paintRdAwayPill(screen, { projectDir: '/one', status: 'running' });
  await page.settle();
  assert.deepEqual([paints, pill.textContent, reads('/api/away-mode')], [1, '', 1]);
});

test('Away mode: the first of two refreshes answers last and does not bring the old state back', async () => {
  const state = {};
  const menu = [];
  const { refreshAwayBodies } = createAwayAnswers(page.deps({ state, rdOpenRun: () => null, paintAwayMenuRow: () => { menu.push(state.awayMode.toggle); } }));
  const body = (toggle) => ({ config: {}, toggle });
  const [older, landOlder] = held(body('off'));
  const answers = [older, () => body('on')];
  page.answers['GET /api/away-mode'] = () => answers.shift()();
  const first = refreshAwayBodies();
  await refreshAwayBodies();
  landOlder();
  await first;
  assert.deepEqual([state.awayMode.toggle, menu], ['on', ['on']]);
});

const PR_SCOPE = { projectKey: 'one-1', id: 'p1' };
const CHECKS = '/api/pr/checks';
function prRig() {
  page.body('<div class="head"><span class="rd-pr-feed" hidden></span></div>');
  const prs = createPrStatus(page.deps({ historyDetail: {} }));
  const open = () => prs.headPrStatus($('.head'), PR_SCOPE, () => {});
  const words = () => prs.prStatusCache.values().next().value?.status?.label;
  return { prs, open, words };
}

test('the pull request of a run: a change announced while its status is read is read once more, and the newer one shows', async () => {
  const { prs, open, words } = prRig();
  const [older, land] = held({ status: { label: 'Review required' } });
  const answers = [older, () => ({ status: { label: 'Ready to merge' } })];
  page.answers[`GET ${CHECKS}`] = () => answers.shift()();
  open();
  prs.refreshRdPrStatus(PR_SCOPE.projectKey, PR_SCOPE.id);
  land();
  await page.settle();
  assert.deepEqual([words(), reads(CHECKS)], ['Ready to merge', 2]);
});

test('the pull request of a run: running checks are read again after a while, only while the head of the page shows', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const landed = async () => { for (let i = 0; i < 8; i++) await new Promise((r) => setImmediate(r)); };
  const { open } = prRig();
  let visible = page.document.body;
  Object.defineProperty($('.head'), 'offsetParent', { get: () => visible });
  page.answers[`GET ${CHECKS}`] = { checks: { state: 'pending' } };
  open();
  await landed();
  t.mock.timers.tick(60_000);
  await landed();
  assert.equal(reads(CHECKS), 2);
  visible = null;
  t.mock.timers.tick(60_000);
  await landed();
  assert.equal(reads(CHECKS), 2, 'nobody looks at it');
});

test('Create PR painted again for other runs keeps its button, which then acts on those runs', () => {
  page.body('<div id="slot"></div>');
  const acted = [];
  const paint = (runs) => paintPrCta($('#slot'), { state: 'create', onClick: () => acted.push(runs) });
  paint('runs 1 and 2');
  const button = $('#slot button');
  paint('runs 1 to 3');
  assert.equal($('#slot button'), button);
  page.click(button);
  assert.deepEqual(acted, ['runs 1 to 3']);
});

test('a saved log with a line cut in the middle still gives every other line', () => {
  const line = (text) => JSON.stringify({ source: 'planner', level: 'info', text });
  assert.deepEqual(parseLogRecs([line('one'), line('two').slice(0, 20), line('three')].join('\n')).map((r) => r.text), ['one', 'three']);
});
