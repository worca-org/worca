// test/ui-shell-modules.test.mjs — the parts every page leans on, each built on its own over a stand-in host: the router, the confirm
// and prompt dialog, the small page helpers, Export, the @ mentions, and Getting started.
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { usePage, LOST } from './helpers/fake-host.mjs';
import { createRouter, VIEW_NAMES } from '../ui/public/router.mjs';
import { createModals } from '../ui/public/shell/modals.mjs';
import { oneWrite, reportStatus, viewApi } from '../ui/public/page-util.mjs';
import { failedTitle } from '../ui/public/action-errors.mjs';
import { createExportModal } from '../ui/public/workflows/export-modal.mjs';
import { createMentions } from '../ui/public/new-run/mentions.mjs';
import { createGuides } from '../ui/public/getting-started/guides.mjs';
import { UNREACHABLE_DETAIL, UNREACHABLE_READ } from '../ui/public/action-errors.mjs';

const page = usePage({ beforeEach, afterEach });
const $ = (sel) => page.$(sel);
const texts = (sel) => [...page.document.querySelectorAll(sel)].map((n) => n.textContent);
const toasts = () => texts('.toast');
const shown = (sel) => { const n = $(sel); return !!n && !n.hidden && !n.classList.contains('hidden'); };
const key = (target, name) => target.dispatchEvent(new page.window.KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true }));
const typed = (node, value) => { node.value = value; node.dispatchEvent(new page.window.Event('input', { bubbles: true })); };
const held = (body) => { let release; const gate = new Promise((r) => { release = r; }); return [async () => { await gate; return body; }, release]; };

// ── The router ──────────────────────────────────────────────────────────────

/** A router over three pages whose table and shell write down, in order, what they were asked. */
function routerRig({ hash = '', known = {} } = {}) {
  page.window.location.hash = hash;
  page.body('<nav><button data-nav="runs"></button><button data-nav="settings"></button><button data-nav="projects"></button></nav>'
    + '<section class="view" data-view="chat"></section><section class="view" data-view="runs"></section><section class="view" data-view="settings"></section><section class="view" data-view="projects"></section>');
  const log = [];
  const row = (name) => ({
    leave: (next, param) => { log.push(`leave ${name} for ${next}/${param}`); },
    enter: (param, prev) => { log.push(`enter ${name}/${param} from ${prev}`); },
    otherwise: () => { log.push(`otherwise ${name}`); },
  });
  const table = { chat: row('chat'), runs: row('runs'), projects: row('projects'), settings: row('settings') };
  const shell = {
    flagOn: () => true, runToReopen: () => '', isDesignRoute: () => false, syncAskSide: (name) => { log.push(`panel ${name}`); }, ...known,
  };
  const { deps, asked } = page.deps(shell);
  const router = createRouter({
    win: page.window, doc: page.document, views: [...page.document.querySelectorAll('.view')], navLinks: [...page.document.querySelectorAll('[data-nav]')],
    movedRoutes: { plugins: 'marketplace', 'settings/providers': 'models/providers' }, table, deps,
  });
  return { router, log, table, asked, take: () => log.splice(0) };
}

test('router: a page change runs leave, then every other page\'s otherwise, then enter; at boot nothing is left', () => {
  const { router, take } = routerRig();
  router.start();
  assert.deepEqual(take(), ['otherwise runs', 'otherwise projects', 'otherwise settings', 'panel chat', 'enter chat/ from null'],
    'the chat panel is moved to its place before Chat paints');
  router.showView('projects', 'p1');
  assert.deepEqual(take(), ['leave chat for projects/p1', 'otherwise chat', 'otherwise runs', 'otherwise settings', 'enter projects/p1 from chat', 'panel projects'],
    'and after a page that does not hold it');
  router.showView('projects', 'p2');
  assert.deepEqual(take(), ['leave projects for projects/p2', 'otherwise chat', 'otherwise runs', 'otherwise settings', 'enter projects/p2 from projects', 'panel projects'],
    'leave runs for the same page too: the page itself decides what a change of address closes');
});

test('router: the address, the section, the nav row and the count of visits follow the page', () => {
  const { router } = routerRig();
  router.start();
  assert.equal(router.newFormVisit, 0);
  router.showView('history', 'key/id/details');
  assert.equal(page.window.location.hash, '#history/key/id/details');
  assert.deepEqual([...page.document.querySelectorAll('.view:not(.hidden)')].map((v) => v.dataset.view), ['runs'], 'every run address shows the one Runs section');
  assert.equal($('[aria-current="page"]').dataset.nav, 'runs');
  assert.ok(page.document.body.classList.contains('view-runs'));
  assert.equal(router.inRunsView(), true);
  router.showView('new');
  assert.equal(router.newFormVisit, 0, 'entering New run counts nothing');
  router.showView('projects');
  assert.equal(router.newFormVisit, 1);
  assert.ok(!page.document.body.classList.contains('view-runs'));
  assert.equal(router.currentShownView, 'projects');
});

test('router: an address nobody has opens Chat and says so; an old one opens the page it means now', async () => {
  const { router, take } = routerRig();
  router.listen();
  router.start();
  take();
  const go = async (hash) => { page.window.location.hash = hash; await page.settle(3); };
  await go('nowhere/1');
  assert.equal(page.window.location.hash, '#chat');
  assert.match(toasts()[0], /Unknown address.*#nowhere\/1 is not a page/s);
  await go('settings/providers');
  assert.equal(page.window.location.hash, '#models/providers');
  assert.equal(router.currentShownView, 'models');
  await go('history');
  assert.equal(page.window.location.hash, '#runs', 'a bare list address is the Runs list');
  await go('design');
  assert.equal(page.window.location.hash, '#chat/new/design/all');
  assert.equal(router.currentShownView, 'chat');
});

test('router: a page behind a switched-off flag lands on Chat, and a run to reopen takes the bare list\'s place', () => {
  const { router } = routerRig({ known: { flagOn: () => false, runToReopen: (name, param) => (name === 'runs' && !param ? 'running/r1' : '') } });
  router.showView('requirements');
  assert.equal(router.currentShownView, 'chat');
  router.showView('design', 'd1');
  assert.equal(router.currentShownView, 'chat');
  router.showView('runs');
  assert.equal(page.window.location.hash, '#running/r1');
  assert.equal(router.currentShownView, 'running');
});

test('router: a nav row on the address already shown routes once more; two routers share nothing', async () => {
  const one = routerRig();
  one.router.listen();
  one.router.showView('projects');
  await page.settle(3);
  one.take();
  page.click($('[data-nav="projects"]'));
  await page.settle(3);
  assert.deepEqual(one.take().filter((l) => l.startsWith('enter')), ['enter projects/ from projects']);
  page.click($('[data-nav="settings"]'));
  await page.settle(3);
  assert.deepEqual(one.take().filter((l) => l.startsWith('enter')), ['enter settings/ from projects'], 'once, by the address');
  const views = [...page.document.querySelectorAll('.view')];
  const other = createRouter({ win: page.window, doc: page.document, views, navLinks: [], movedRoutes: {}, table: {}, deps: page.deps({ flagOn: () => true }).deps });
  assert.deepEqual([other.currentShownView, other.currentSettingsTab, other.newFormVisit], [null, null, 0]);
  one.router.currentSettingsTab = 'tags';
  assert.equal(other.currentSettingsTab, null);
  assert.equal(new Set(VIEW_NAMES).size, VIEW_NAMES.length);
});

// ── The confirm and prompt dialog ───────────────────────────────────────────

const CONFIRM = `<div id="confirm-modal" class="viewer-modal hidden"><div class="card"><h2 id="confirm-title"></h2><p id="confirm-message"></p>
  <div id="confirm-fields"></div><label id="confirm-check-wrap" class="hidden"><input type="checkbox" id="confirm-check"><span id="confirm-check-label"></span></label>
  <button id="confirm-cancel"></button><button id="confirm-ok"></button></div></div>`;
function modalsRig() {
  page.body(CONFIRM);
  const host = { confirmModal: $('#confirm-modal'), confirmTitle: $('#confirm-title'), confirmMessage: $('#confirm-message'), confirmFields: $('#confirm-fields'),
    confirmCheckboxWrap: $('#confirm-check-wrap'), confirmCheckbox: $('#confirm-check'), confirmCheckboxLabel: $('#confirm-check-label'), confirmCancel: $('#confirm-cancel'), confirmOk: $('#confirm-ok') };
  return { modals: createModals({ host }), host };
}

test('confirm: yes, no, a tick and a choice; the red of one question never reaches the next', async () => {
  const { modals, host } = modalsRig();
  const first = modals.confirmModal({ title: 'Delete it?', message: ['Branch ', { strong: '<b>x</b>' }], danger: true, messageTone: 'err' });
  assert.equal(host.confirmMessage.querySelector('strong').textContent, '<b>x</b>', 'a name goes in as text');
  assert.ok(host.confirmOk.classList.contains('btn-danger') && host.confirmMessage.classList.contains('err'));
  page.click(host.confirmOk);
  assert.equal(await first, true);
  const second = modals.confirmModal({ title: 'Go on?', message: 'x', checkbox: { label: 'Always' } });
  assert.ok(!host.confirmOk.classList.contains('btn-danger') && !host.confirmMessage.classList.contains('err') && !host.confirmTitle.classList.contains('danger'));
  assert.equal(host.confirmCheckbox.checked, false);
  host.confirmCheckbox.checked = true;
  page.click(host.confirmOk);
  assert.deepEqual(await second, { ok: true, checked: true });
  const third = modals.confirmModal({ choices: { value: 'b', options: [{ value: 'a', title: 'A' }, { value: 'b', title: 'B' }] } });
  assert.equal(shown('#confirm-check-wrap'), false);
  page.click($('input[value="a"]'));
  page.click(host.confirmCancel);
  assert.deepEqual(await third, { ok: false, choice: 'a' });
  assert.equal(shown('#confirm-modal'), false);
});

test('confirm: a newer question answers the waiting one with no, and its own OK answers only itself', async () => {
  const { modals, host } = modalsRig();
  const older = modals.confirmModal({ title: 'First' });
  const before = modals.modalGen;
  const newer = modals.confirmModal({ title: 'Second' });
  assert.equal(modals.modalGen, before + 1);
  assert.equal(await older, false);
  assert.equal(host.confirmTitle.textContent, 'Second');
  assert.ok(shown('#confirm-modal'), 'the newer question stays up');
  page.click(host.confirmOk);
  assert.equal(await newer, true);
});

test('prompt: a required field holds OK until it is filled; Enter answers with trimmed values, Cancel with nothing', async () => {
  const { modals, host } = modalsRig();
  const ask = () => modals.promptModal({ title: 'Name it', fields: [{ id: 'name', label: 'Name', required: true }, { id: 'kind', label: 'Kind', value: 'b', options: [{ value: 'a' }, { value: 'b' }] }] });
  const first = ask();
  assert.equal(host.confirmOk.disabled, true);
  page.click(host.confirmOk);
  assert.ok(shown('#confirm-modal'), 'a dead button answers nothing');
  typed($('#confirm-f-name'), '  Ann  ');
  assert.equal(host.confirmOk.disabled, false);
  key($('#confirm-f-name'), 'Enter');
  assert.deepEqual(await first, { name: 'Ann', kind: 'b' });
  assert.equal(host.confirmFields.childElementCount, 0);
  const second = ask();
  page.click(host.confirmCancel);
  assert.equal(await second, null);
  assert.equal(host.confirmOk.disabled, false, 'the next plain question can be answered');
});

// ── Small helpers ───────────────────────────────────────────────────────────

test('page helpers: a lost write is never called "not saved"; one write at a time; a view gets the reason, never "HTTP 0"', async () => {
  assert.deepEqual([failedTitle(500), failedTitle(0), failedTitle(409, 'Not sent', 'It may be sent'), failedTitle(0, 'Not sent', 'It may be sent')],
    ['Not saved', 'It may not have been saved', 'Not sent', 'It may be sent']);
  const write = oneWrite();
  let release; let runs = 0;
  const press = write.run(async () => { runs += 1; await new Promise((r) => { release = r; }); });
  const out = press();
  void press(); await page.settle(2);
  assert.deepEqual([runs, write.busy()], [1, true]);
  release(); await out;
  assert.equal(write.busy(), false);
  await assert.rejects(write.run(async () => { throw new Error('refused'); })(), /refused/);
  assert.equal(write.busy(), false, 'a write that threw lets the dialog go');
  Object.assign(page.answers, { 'GET /api/x': LOST, 'POST /api/x': LOST, 'POST /api/y': { status: 409, body: { error: 'taken' } } });
  assert.equal((await viewApi('GET', '/api/x')).data.error, UNREACHABLE_READ);
  assert.equal((await viewApi('POST', '/api/x', {})).data.error, UNREACHABLE_DETAIL);
  assert.equal((await viewApi('POST', '/api/x', {}, { asks: true })).data.error, UNREACHABLE_READ, 'a check stores nothing');
  assert.deepEqual(await viewApi('POST', '/api/y', {}), { ok: false, status: 409, data: { error: 'taken' } });
  const line = page.document.createElement('p');
  reportStatus(line, 'hint', 'Installing…');
  assert.equal(line.textContent, 'Installing…');
  reportStatus(line, 'hint', 'Could not load.', 'err-inline');
  assert.equal(line.className, 'hint err');
  reportStatus(line, 'hint', 'Installed.', 'ok');
  assert.deepEqual([line.textContent, line.className], ['', 'hint']);
  assert.match(toasts().join(), /Installed/);
});

// ── Export ──────────────────────────────────────────────────────────────────

const EXPORT = `<div id="export-modal" class="viewer-modal hidden"><div class="card"><p id="export-subtitle"></p>
  <div id="export-form"><div id="export-format"><button class="seg-btn on" data-format="json"></button><button class="seg-btn" data-format="skill"></button><button class="seg-btn" data-format="plugin"></button></div>
    <span id="export-format-hint"></span><div id="export-use-field" class="hidden"><select id="export-use"></select><span id="export-use-hint"></span></div>
    <div id="export-dest-field"><div id="export-dest"><button class="seg-btn on" data-dest="global"></button><button class="seg-btn" data-dest="project"></button></div></div>
    <div id="export-plugin-dest-field"><div id="export-plugin-dest"><button class="seg-btn on" data-pdest="folder"></button><button class="seg-btn" data-pdest="marketplace"></button></div></div>
    <div id="export-marketplace-field"><select id="export-marketplace"></select><span id="export-marketplace-skipped"></span><input id="export-draft" type="checkbox"></div>
    <div id="export-folder-field"><span id="export-folder-label"></span><input id="export-folder"><button id="export-browse"></button></div>
    <div id="export-plugin-field"><input id="export-plugin-name"><span id="export-plugin-name-preview"></span><label id="export-keep-version-row"><input type="checkbox" id="export-keep-version"></label></div>
    <div id="export-slug-field"><input id="export-slug"><span id="export-slug-preview"></span></div><label id="export-agents-field"><input type="checkbox" id="export-include-agents" checked></label>
    <div id="export-plan" class="hidden"></div><p id="export-msg"></p></div>
  <div id="export-done" class="hidden"><b id="export-done-title"></b><dl id="export-done-lines"></dl><p id="export-done-next"></p></div>
  <button id="export-cancel"></button><button id="export-plan-btn"></button><button id="export-apply-btn"></button><button id="export-done-close"></button></div></div>`;
function exportRig(known) {
  page.body(EXPORT);
  const { deps, asked } = page.deps(known);
  const modal = createExportModal({ deps });
  modal.wire();
  const press = async (sel) => { page.click($(sel)); await page.settle(3); };
  return { modal, asked, press, say: () => $('#export-msg').textContent, bodies: () => page.sent('POST').map(([, body]) => body) };
}
const ITEM = { id: 'wf_one', name: 'Plan it' };
const PLAN = { created: ['a.md'], updated: [], noop: [], conflicts: [] };

test('export: a preview writes nothing; Export writes with the same body, and a new choice drops the plan on screen', async () => {
  const { modal, press, say, bodies, asked } = exportRig();
  page.answers['POST /api/workflows/wf_one/export'] = ({ body }) => (body.dryRun ? PLAN : { written: ['a.md'], skipped: [] });
  modal.openExportModal(ITEM);
  await press('[data-format="skill"]');
  await press('#export-plan-btn');
  assert.match($('#export-plan').textContent, /create a\.md/);
  assert.equal(say(), 'Preview only. Nothing is written until you click Export.');
  typed($('#export-slug'), 'mine');
  assert.equal(shown('#export-plan'), false, 'the plan was for another name');
  await press('#export-apply-btn');
  assert.deepEqual(bodies().slice(1), [{ destination: 'global', includeAgents: true, slug: 'mine', dryRun: true }, { destination: 'global', includeAgents: true, slug: 'mine', resolutions: {} }]);
  assert.equal($('#export-done-title').textContent, 'Claude Code skill exported');
  assert.equal(asked.find((a) => a[0] === 'appendLog')[1].text, 'exported Plan it: 1 written, 0 skipped');
});

test('export: a conflict writes nothing until each file is decided', async () => {
  const { modal, press, say, bodies } = exportRig();
  page.window.CSS ??= {}; page.window.CSS.escape ??= (s) => s.replace(/[^\w-]/g, (c) => `\\${c}`);
  globalThis.CSS = page.window.CSS;
  try {
    page.answers['POST /api/workflows/wf_one/export'] = ({ body }) => (body.dryRun
      ? { ...PLAN, created: [], conflicts: [{ path: 'b.md', reason: 'edited', options: ['overwrite', 'skip'] }] } : { written: ['b.md'], skipped: [] });
    modal.openExportModal(ITEM);
    await press('[data-format="skill"]');
    await press('#export-apply-btn');
    assert.equal(say(), 'Resolve each conflict below, then Export.');
    assert.equal(bodies().length, 1, 'only the dry run went out');
    assert.equal($('#export-apply-btn').disabled, true);
    $('input[value="overwrite"]').checked = true;
    $('input[value="overwrite"]').dispatchEvent(new page.window.Event('change', { bubbles: true }));
    assert.equal($('#export-apply-btn').disabled, false);
    await press('#export-apply-btn');
    assert.deepEqual(bodies()[1].resolutions, { 'b.md': 'overwrite' });
    assert.ok(shown('#export-done'));
  } finally { delete globalThis.CSS; }
});

test('export: a refusal keeps its words, a lost answer says what to check; a preview that outlived its dialog paints nothing', async () => {
  const { modal, press, say } = exportRig();
  page.answers['POST /api/workflows/wf_one/export'] = { status: 400, body: { error: 'No such folder.' } };
  modal.openExportModal(ITEM);
  await press('[data-format="skill"]');
  await press('#export-plan-btn');
  assert.equal(say(), 'Preview failed: No such folder.');
  page.answers['POST /api/workflows/wf_one/export'] = LOST;
  await press('#export-apply-btn');
  assert.equal(say(), `It may not have been exported: ${UNREACHABLE_DETAIL}`);
  assert.equal($('#export-cancel').disabled, false);
  const [answer, release] = held(PLAN);
  page.answers['POST /api/workflows/wf_one/export'] = answer;
  await press('#export-plan-btn');
  modal.openExportModal({ id: 'wf_two', name: 'Other' });
  release(); await page.settle(3);
  assert.equal(shown('#export-plan'), false);
  assert.equal(say(), '');
});

test('export: marketplaces are read once per open and again after a failed read; the dialog keeps nothing of another one', async () => {
  const { modal, press, say } = exportRig();
  const url = '/api/marketplaces/publish-targets';
  page.answers[`GET ${url}`] = LOST;
  modal.openExportModal(ITEM);
  await press('[data-format="plugin"]');
  await press('[data-pdest="marketplace"]');
  assert.ok(say().includes(UNREACHABLE_READ), say());
  assert.equal($('#export-apply-btn').disabled, true);
  page.answers[`GET ${url}`] = { targets: [{ id: 'm1', name: 'Team', repo: 'team/tools' }], skipped: [] };
  await press('[data-pdest="folder"]');
  await press('[data-pdest="marketplace"]');
  assert.equal($('#export-marketplace').value, 'm1');
  await press('[data-pdest="folder"]');
  await press('[data-pdest="marketplace"]');
  assert.equal(page.sent('GET').length, 2, 'a good answer is kept until the dialog opens again');
  const other = createExportModal({ deps: page.deps().deps });
  other.openExportModal({ id: 'wf_two', name: 'Other' });
  assert.match($('#export-subtitle').textContent, /"Other" as a JSON file/, 'a second one starts at its own first choice');
});

test('export: Browse takes the picked folder, stays quiet on a cancel, and falls back to the in-app browser', async () => {
  let said = { status: 'picked', path: '/work/plugin' };
  const { modal, press, asked, say } = exportRig({ pickFolder: async () => said });
  modal.openExportModal(ITEM);
  await press('[data-format="plugin"]');
  await press('#export-browse');
  assert.equal($('#export-folder').value, '/work/plugin');
  said = { status: 'canceled' }; await press('#export-browse');
  said = { status: 'busy' }; await press('#export-browse');
  assert.equal(say(), 'A folder dialog is already open. Finish or cancel it first.');
  assert.ok(!asked.some((a) => a[0] === 'openFolderBrowser'));
  said = { status: 'unsupported' }; await press('#export-browse');
  assert.equal(asked.find((a) => a[0] === 'openFolderBrowser')[1], '/work/plugin');
});

// ── @ mentions ──────────────────────────────────────────────────────────────

function mentionsRig(names) {
  page.body('<div><textarea id="prompt"></textarea></div><div><textarea id="md"></textarea></div>');
  const host = { prompt: $('#prompt'), promptMarkdown: $('#md') };
  const { deps, asked } = page.deps({ shownExtrasNames: () => names, newRunHash: new Map() });
  const mentions = createMentions({ host, deps });
  mentions.wire();
  mentions.rebuildMentionIndex();
  const items = () => (shown('.mention-popup') ? texts('.mention-item') : []);
  const write = (node, value) => { node.value = value; node.setSelectionRange(value.length, value.length); node.dispatchEvent(new page.window.Event('input', { bubbles: true })); };
  return { mentions, host, items, write, asked };
}
const frames = () => new Promise((r) => { setTimeout(r, 40); });

test('mentions: typing @ offers the attached files, the ones that begin with the word first; Enter puts one in', () => {
  const { host, items, write, asked } = mentionsRig(['spec.md', 'my-spec.md', 'a.txt']);
  write(host.prompt, 'see @spec');
  assert.deepEqual(items(), ['spec.md', 'my-spec.md']);
  assert.equal(asked.at(-1)[0], 'newRunHashInput', 'the # search of the form hears every key too');
  key(host.prompt, 'ArrowDown');
  key(host.prompt, 'Enter');
  assert.equal(host.prompt.value, 'see @my-spec.md ');
  assert.deepEqual(items(), []);
  write(host.prompt, 'mail bob@spec');
  assert.deepEqual(items(), [], 'an address is no mention');
  write(host.prompt, '@');
  assert.equal(items().length, 3);
  key(host.prompt, 'Escape');
  assert.deepEqual(items(), []);
  assert.equal(host.prompt.value, '@');
});

test('mentions: only a whole name of an attached file is tinted, and again after the files change', async () => {
  const files = ['a.txt'];
  const { mentions, host, write } = mentionsRig(files);
  const tinted = () => texts('.mention-ok');
  write(host.prompt, 'use @a.txt, not @a.txt.bak or x@a.txt');
  await frames();
  assert.deepEqual(tinted(), ['@a.txt']);
  assert.equal($('.ta-hl-back').textContent, host.prompt.value, 'the layer behind holds the same words');
  files.push('a.txt.bak');
  mentions.rebuildMentionIndex(); mentions.refreshMentionHighlights();
  await frames();
  assert.deepEqual(tinted(), ['@a.txt', '@a.txt.bak']);
});

test('mentions: two pages keep their own popup and their own files', () => {
  const { host, items, write } = mentionsRig(['one.md']);
  const second = page.document.createElement('div');
  second.innerHTML = '<div><textarea></textarea></div><div><textarea></textarea></div>';
  page.document.body.append(second);
  const [prompt, promptMarkdown] = second.querySelectorAll('textarea');
  createMentions({ host: { prompt, promptMarkdown }, deps: page.deps({ shownExtrasNames: () => ['two.md'], newRunHash: new Map() }).deps }).wire();
  write(host.prompt, '@');
  assert.deepEqual(items(), ['one.md']);
  const [firstPop, secondPop] = page.document.querySelectorAll('.mention-popup');
  assert.deepEqual([firstPop.hidden, secondPop.hidden], [false, true]);
  write(prompt, '@');
  assert.deepEqual(texts('.mention-item'), ['one.md', 'two.md']);
});

// ── Getting started ─────────────────────────────────────────────────────────

const GUIDES = `<nav class="nav"></nav><div id="getting-started-host"></div><p id="gsSettingsMsg"></p><button id="gsShowAgain"></button>
  <button id="acct-team-setup" hidden><span class="mi-lbl"></span></button>
  <div id="engine-setup-modal" class="viewer-modal hidden"><div class="card"><h2 id="engine-setup-title"></h2><div id="engine-setup-status"></div><div id="engine-setup-guide"></div>
    <a id="engine-setup-docs"></a><button id="engine-setup-check">Check again</button><button id="engine-setup-close"></button></div></div>`;
const STATUS = { steps: { claude: true, project: false, run: false, realRun: false }, claude: { auth: 'signed-in', bin: 'claude' }, welcomeSeen: true, roleDefaultsNoticeSeen: true, hidden: false };
function guidesRig({ view = 'getting-started', known = {} } = {}) {
  page.body(GUIDES);
  const { deps, asked, names } = page.deps({
    currentView: () => view, router: { get currentShownView() { return view; } }, parseHash: () => [view, ''], state: { projects: [] }, localStorage: page.window.localStorage,
    isPhoneNav: () => false, claudeSignedOutHints: new Map(), serverMock: { on: true }, acctFly: { isOpen: () => false, close() {} }, ...known,
  });
  const guides = createGuides({ host: {}, deps });
  guides.wire();
  return { guides, asked, names, go: (name) => { view = name; } };
}

test('getting started: the answer paints the shelf, the pill and the Settings line; a read that failed says why and paints nothing', async () => {
  const { guides } = guidesRig();
  page.answers['GET /api/onboarding'] = LOST;
  assert.deepEqual(await guides.loadOnboarding(), { ok: false, error: UNREACHABLE_READ });
  assert.equal($('.gs-pill'), null);
  page.answers['GET /api/onboarding'] = STATUS;
  assert.deepEqual(await guides.loadOnboarding(), { ok: true });
  assert.ok($('#getting-started-host').childElementCount > 0);
  assert.ok($('.gs-pill').classList.contains('active'));
  assert.match($('#gsSettingsMsg').textContent, /^In the sidebar · 1 of \d+ done/);
});

test('getting started: a preference that was not saved says so on the Settings line; Show again opens the page only once it was', async () => {
  const { guides, asked } = guidesRig();
  page.answers['GET /api/onboarding'] = { ...STATUS, hidden: true };
  await guides.loadOnboarding();
  const press = async () => { page.click($('#gsShowAgain')); await page.settle(3); };
  page.answers['POST /api/onboarding'] = LOST;
  await press();
  assert.equal($('#gsSettingsMsg').textContent, UNREACHABLE_DETAIL);
  assert.ok(!asked.some((a) => a[0] === 'showView'));
  page.answers['POST /api/onboarding'] = STATUS;
  await press();
  assert.deepEqual(page.sent('POST').at(-1), ['/api/onboarding', { guidesReset: true, hidden: false }]);
  assert.deepEqual(asked.find((a) => a[0] === 'showView'), ['showView', 'getting-started']);
});

test('getting started: a burst of changes reads once', async () => {
  const { guides } = guidesRig();
  page.answers['GET /api/onboarding'] = STATUS;
  for (let i = 0; i < 5; i++) guides.scheduleOnboardingRefresh();
  await new Promise((r) => { setTimeout(r, 300); });
  assert.equal(page.sent('GET').length, 1);
});

test('engine setup: an answer for an engine the dialog left paints nothing; a check that failed says why', async () => {
  const { guides } = guidesRig();
  const [answer, release] = held({ installed: true, bin: 'codex', ready: true });
  Object.assign(page.answers, { 'GET /api/engines/codex/setup': answer, 'GET /api/onboarding': STATUS });
  guides.openEngineSetup('codex');
  assert.equal($('#engine-setup-check').textContent, 'Checking…');
  guides.openEngineSetup('claude');
  await page.settle(3);
  assert.equal($('#engine-setup-status').textContent, "Found claude, installed and signed in. You're set.");
  release(); await page.settle(3);
  assert.equal($('#engine-setup-status').textContent, "Found claude, installed and signed in. You're set.");
  assert.equal($('#engine-setup-check').disabled, false);
  const [lost, letGo] = held(LOST);
  page.answers['GET /api/engines/codex/setup'] = lost;
  guides.openEngineSetup('codex'); guides.openEngineSetup('claude');
  await page.settle(3);
  letGo(); await page.settle(3);
  assert.ok(!$('#engine-setup-modal').textContent.includes(UNREACHABLE_READ), 'the check of Codex failed, not the one on screen');
  page.answers['GET /api/onboarding'] = LOST;
  page.click($('#engine-setup-check')); await page.settle(3);
  assert.ok($('.ob-setup-checked').textContent.includes(UNREACHABLE_READ));
  guides.openEngineSetup('nobody');
  assert.match($('#engine-setup-title').textContent, /Claude/, 'an unknown engine opens nothing');
});

test('getting started: a guide rings the first control that is still to do and lets go of the page when it ends; two pages share none', async (t) => {
  const { guides } = guidesRig();
  const other = createGuides({ host: {}, deps: page.deps().deps });
  page.answers['GET /api/onboarding'] = STATUS;
  page.document.querySelector('.nav').innerHTML = '<button data-nav="projects">Projects</button>';
  const watching = page.listeners(page.document);
  await guides.startGuide('project');
  assert.ok(watching() > 0 && $('.guide-ring'));
  assert.equal(guides.gs.guide.step, 'project');
  assert.deepEqual(guides.gs.guide.target, ['.nav button[data-nav="projects"]']);
  assert.equal(other.gs.guide, null);
  const { poll } = guides.gs; const stop = t.mock.method(globalThis, 'clearInterval');
  assert.ok(poll, 'it watches the page while it runs');
  guides.gs.guide.hop = null;
  await guides.startGuide('claude');   // the one step with no control to ring
  await page.settle();
  assert.deepEqual([guides.gs.guide, guides.gs.spot, guides.gs.poll, watching(), $('.guide-ring')], [null, null, 0, 0, null]);
  assert.ok(stop.mock.calls.some((c) => c.arguments[0] === poll));
  assert.ok(shown('#engine-setup-modal'));
});
