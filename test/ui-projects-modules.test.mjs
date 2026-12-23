// test/ui-projects-modules.test.mjs — the parts of the Projects page on a host of their own: which answer wins, what a refused or
// lost request leaves behind, what stops with the page, and that two of them in one window keep apart. The page they make together
// is pinned by the tests that boot the app.
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { usePage, LOST } from './helpers/fake-host.mjs';
import { UNREACHABLE_READ } from '../ui/public/action-errors.mjs';
import { createFolderBrowser } from '../ui/public/projects/folder-browser.mjs';
import { createBulkAdd } from '../ui/public/projects/bulk-add.mjs';
import { createAddDialogs, pickedPaths, pickFolder, routePickedFolders } from '../ui/public/projects/add-dialogs.mjs';
import { createSyncBar, wsShortName } from '../ui/public/projects/sync-bar.mjs';
import { createReadinessMenu } from '../ui/public/projects/readiness-menu.mjs';
import { createProjectPage, parseProjParam, projParamFor, scheduleDependentsNote } from '../ui/public/projects/project-page.mjs';
import { mcpApi } from '../ui/public/page-util.mjs';
import { basenameOf, createProjectsView } from '../ui/public/projects/projects-page.mjs';

const page = usePage({ beforeEach, afterEach });
const byId = (id) => page.document.getElementById(id);
const toasts = () => [...page.document.querySelectorAll('.toast')].map((t) => t.textContent);
/** An answer that waits: `[route, release]`. */
function held(body) { let release; const gate = new Promise((r) => { release = r; }); return [async () => { await gate; return body; }, release]; }
const later = (ms) => new Promise((r) => setTimeout(r, ms));
/** A host made of `name:tag` words (a plain div without a tag), put into `box`. */
function hostOf(box, words) {
  const made = {};
  for (const word of words.trim().split(/\s+/)) {
    const [name, tag = 'div'] = word.split(':');
    made[name] = page.document.createElement(tag);
    made[name].id = name;
    box.append(made[name]);
  }
  return made;
}
const modalBox = (id) => { page.document.body.insertAdjacentHTML('beforeend', `<div id="${id}" class="viewer-modal hidden"><div class="card"></div></div>`); return byId(id); };
const PROJECT = { key: 'api-1', name: 'api', path: '/w/api', exists: true, vcs: 'git', readiness: { level: 'ready' } };
const projState = (extra = {}) => ({ projects: [{ ...PROJECT }], workspaces: [], syncChips: {}, runTarget: 'project', ...extra });

// ---- the folder browser -------------------------------------------------------

function folderBrowser() {
  const modal = modalBox('folder-browser');
  const host = { folderBrowser: modal, ...hostOf(modal, 'folderBrowserTitle:h2 folderSelectMany:button folderPickCount:span folderSelect:button folderScope folderCurrent:code folderUp:button folderList:ul folderMsg:p folderHome:button folderBrowserClose:button newProjectPath:input newProjectName:input newProjectBrowse:button') };
  const d = page.deps({ localStorage: page.window.localStorage, pickFolder: async () => ({ status: 'unsupported' }), pickedPaths, routePickedFolders });
  const box = createFolderBrowser({ host, deps: d.deps });
  box.wire();
  return { ...box, ...d, host };
}
const LISTING = (path, dirs = []) => ({ path, parent: path === '/' ? null : '/', home: '/home', dirs: dirs.map((n) => ({ name: n, path: `${path === '/' ? '' : path}/${n}` })) });

test('the folder browser: a start folder that cannot be read gives way to home; ticks outlive a walk; several go back together', async () => {
  const a = folderBrowser();
  page.answers['GET /api/fs/dirs?path=%2Fgone'] = { status: 400, body: { error: 'no such folder' } };
  page.answers['GET /api/fs/dirs?path='] = LISTING('/home', ['a', 'b']);
  page.answers['GET /api/fs/dirs?path=%2Fhome%2Fa'] = LISTING('/home/a');
  const got = [];
  await a.openFolderBrowser('/gone', null, { multiple: true, onSelectMany: (paths) => got.push(paths) });
  assert.deepEqual(page.calls.map((c) => c.url), ['/api/fs/dirs?path=%2Fgone', '/api/fs/dirs?path=']);
  assert.deepEqual([a.host.folderCurrent.textContent, a.host.folderMsg.textContent, a.host.folderSelectMany.disabled], ['/home', '', true]);
  const tick = (name) => { const cb = a.host.folderList.querySelector(`[aria-label="Select ${name}"]`); cb.checked = !cb.checked; cb.dispatchEvent(new page.window.Event('change')); };
  tick('a'); tick('b');
  page.click(a.host.folderList.querySelector('.folder-item')); await page.settle();
  assert.deepEqual([a.host.folderCurrent.textContent, a.host.folderSelectMany.textContent], ['/home/a', 'Add 2 selected']);
  page.click(a.host.folderHome); await page.settle();
  assert.equal(a.host.folderList.querySelector('[aria-label="Select b"]').checked, true);
  page.click(a.host.folderSelectMany);
  assert.deepEqual([got, a.host.folderBrowser.classList.contains('hidden')], [[['/home/a', '/home/b']], true]);
});

test('the folder browser: a listing that never came keeps the folders on screen and says so', async () => {
  const a = folderBrowser();
  page.answers['GET /api/fs/dirs?path='] = LISTING('/home', ['a']);
  const got = [];
  await a.openFolderBrowser('', (p) => got.push(p));
  page.answers['GET /api/fs/dirs?path=%2Fhome%2Fa'] = LOST;
  page.click(a.host.folderList.querySelector('.folder-item')); await page.settle();
  assert.match(a.host.folderMsg.textContent, /could not be reached\. Try again/);
  assert.equal(a.host.folderMsg.classList.contains('err'), true);
  page.click(a.host.folderSelect);
  assert.deepEqual(got, ['/home'], 'Select answers with the folder shown, not the one that failed');
});

// ---- several folders at once ----------------------------------------------------

function bulkAdd(state) {
  const modal = modalBox('project-bulk-modal');
  const host = { projectBulkModal: modal, ...hostOf(modal.querySelector('.card'), 'projBulkTitle:h2 projBulkList:ul projBulkMsg:p projBulkSave:button projBulkClose:button') };
  const d = page.deps({ state, localStorage: page.window.localStorage, basenameOf });
  const box = createBulkAdd({ host, deps: d.deps });
  box.wire();
  return { ...box, ...d, host };
}

test('several folders: a known one starts unticked; answers go to their row by index; a lost answer keeps the rows and does not say nothing was added', async () => {
  const state = projState();
  const a = bulkAdd(state);
  const done = [];
  a.openProjectBulkModal(['/w/api', '/w/ui', '/w/ui', '/w/docs'], { onDone: (r) => done.push(r) });
  const rows = () => [...a.host.projBulkList.children].map((li) => [li.dataset.path, li.querySelector('.pb-include').checked, li.querySelector('.pb-status').textContent]);
  assert.deepEqual(rows(), [['/w/api', false, 'already registered as “api”'], ['/w/ui', true, ''], ['/w/docs', true, '']]);
  page.answers['POST /api/projects/bulk'] = LOST;
  await a.saveProjectBulk();
  assert.match(a.host.projectBulkModal.textContent, /The projects may not have been added/);
  assert.deepEqual([rows().length, a.host.projBulkSave.disabled, done.length], [3, false, 0]);
  page.answers['POST /api/projects/bulk'] = { projects: [...state.projects, { key: 'docs-1', name: 'docs', path: '/w/docs' }], results: [{ index: 1, status: 'added', name: 'docs' }, { index: 0, status: 'skipped', reason: 'name taken' }] };
  await a.saveProjectBulk();
  assert.deepEqual(rows().slice(1), [['/w/ui', true, 'name taken'], ['/w/docs', false, 'Added']]);
  page.answers['POST /api/projects/bulk'] = { results: [{ index: 0, status: 'added', name: 'ui' }] };
  await a.saveProjectBulk();
  assert.deepEqual(page.sent('POST').at(-1)[1], { projects: [{ name: 'ui', path: '/w/ui' }] }, 'only what is left goes again');
  a.closeProjectBulkModal();
  assert.deepEqual(done, [{ added: ['docs', 'ui'], skipped: [] }], 'told once');
});

test('several folders: closing while the answer is out keeps the list the server gave and touches no other window', async () => {
  const state = projState({ projects: [] });
  const a = bulkAdd(state); const b = bulkAdd(projState({ projects: [] }));
  const [route, release] = held({ projects: [{ key: 'ui-1', name: 'ui' }], results: [{ index: 0, status: 'added', name: 'ui' }] });
  page.answers['POST /api/projects/bulk'] = route;
  a.openProjectBulkModal(['/w/ui']);
  b.openProjectBulkModal(['/w/docs']);
  const saving = a.saveProjectBulk();
  assert.equal(b.host.projBulkSave.disabled, false, 'the other window is not saving');
  a.closeProjectBulkModal();
  a.openProjectBulkModal(['/w/api', '/w/cli']);
  release(); await saving;
  assert.deepEqual([state.projects.map((p) => p.name), b.host.projBulkList.children.length], [['ui'], 1]);
  assert.deepEqual([a.host.projBulkList.children.length, a.host.projectBulkModal.classList.contains('hidden')], [2, false], 'the next choice in the same window stays as it was');
});

// ---- Add project, Use git, Clone --------------------------------------------------

test('a picked folder: no answer of the native dialog falls back to Worca\'s own; one goes to the form, several to the review', async () => {
  page.answers['POST /api/fs/pick-folder'] = LOST;
  assert.deepEqual(await pickFolder('project', { multiple: true }), { status: 'unsupported' });
  assert.deepEqual(page.sent('POST'), [['/api/fs/pick-folder', { purpose: 'project', multiple: true }]]);
  assert.deepEqual([pickedPaths({ paths: ['/a', null, '/b'] }), pickedPaths({ path: '/a' }), pickedPaths({ status: 'busy' })], [['/a', '/b'], ['/a'], []]);
  const went = [];
  const to = { single: (p) => went.push(p), many: (l) => went.push(l) };
  for (const l of [['/a', '/a'], ['/a', '/b'], []]) routePickedFolders(l, to);
  assert.deepEqual(went, ['/a', ['/a', '/b']]);
});

function addDialogs(state, extra = {}) {
  const git = modalBox('project-git-modal'); const add = modalBox('project-add-modal');
  const host = {
    projectGitModal: git, projectAddModal: add,
    ...hostOf(git, 'projGitTitle:h2 projGitLead:p projGitUrlOpt:span projGitUrl:input projGitMsg:p projGitSave:button projGitCancel:button'),
    ...hostOf(add, `projAddNameField projAddNewPane projAddFolderPane projAddClonePane projAddGitRow projAddDetect projAddRoot:button projAddName:input projAddPath:input projAddLocation:input projAddGit:input
      projAddMsg:p projAddSave:button projAddCancel:button projAddBrowse:button projCloneUrl:input projCloneBranch:input projCloneName:input projAddSourceBranchField projAddSourceBranch:select projAddFixedBranch:input projAddTabs`),
  };
  host.projAddGit.type = 'checkbox';
  host.projAddSourceBranchField.innerHTML = '<label></label><p class="hint"></p>';
  host.projAddTabs.innerHTML = ['new', 'folder', 'clone'].map((m) => `<button class="md-tab" data-mode="${m}"></button>`).join('');
  const d = page.deps({ state, localStorage: page.window.localStorage, projectByKey: (k) => state.projects.find((p) => p.key === k) || null, basenameOf, wsIcon: () => page.document.createElement('i'), projDetail: null, syncChipsAwait: new Set(), ...extra });
  const box = createAddDialogs({ host, deps: d.deps });
  box.wire();
  return { box, ...d, host };
}

test('Use git: a lost answer keeps the dialog and the address; a good one repaints the list and drops the old sync state', async () => {
  const state = projState({ syncChips: { 'api-1': { remote: null } } });
  const { box, host, names, deps } = addDialogs(state);
  page.document.body.insertAdjacentHTML('beforeend', '<button id="opener"></button>');
  box.openProjectGitModal('api-1', 'link', () => byId('opener'));
  page.click(host.projGitSave); await page.settle();
  assert.deepEqual([page.sent('POST'), host.projGitMsg.textContent], [[], 'Remote URL is required.']);
  host.projGitUrl.value = 'https://git.example/x.git';
  page.answers['POST /api/projects/api-1/git-init'] = LOST;
  page.click(host.projGitSave); await page.settle();
  assert.match(host.projGitMsg.textContent, /check what was changed before you try again/);
  assert.deepEqual([host.projectGitModal.classList.contains('hidden'), host.projGitSave.disabled, host.projGitUrl.value], [false, false, 'https://git.example/x.git']);
  page.answers['POST /api/projects/api-1/git-init'] = { projects: state.projects, remote: 'https://git.example/x.git' };
  page.click(host.projGitSave); await page.settle();
  assert.equal(host.projectGitModal.classList.contains('hidden'), true);
  assert.deepEqual([state.syncChips, [...deps.syncChipsAwait]], [{}, ['api-1']]);
  assert.ok(['renderProjectsList', 'refreshSyncChips', 'renderProjectOptions', 'setProjectsMsg'].every((n) => names().includes(n)));
});

test('Add project: a folder is asked about before it is added; a refusal keeps the form; the project goes to whoever asked for it', async () => {
  const state = projState({ projects: [] });
  const { box, host } = addDialogs(state);
  const got = [];
  box.openProjectAddModal('/w/ui', { onAdded: (p) => got.push(p.name) });
  assert.deepEqual([box.projAddMode, host.projAddName.value], ['folder', 'ui']);
  page.answers['GET /api/projects/probe'] = LOST;
  await box.saveProjectAdd();
  page.answers['GET /api/projects/probe'] = { exists: true, isDir: true, vcs: 'git' };
  page.answers['POST /api/projects'] = { status: 409, body: { error: 'name taken' } };
  host.projAddName.value = 'ui';
  await box.saveProjectAdd();
  assert.deepEqual([host.projAddMsg.textContent, host.projectAddModal.classList.contains('hidden'), host.projAddSave.disabled], ['name taken', false, false]);
  page.answers['POST /api/projects'] = { projects: [{ key: 'ui-1', name: 'ui', path: '/w/ui' }] };
  await box.saveProjectAdd();
  assert.deepEqual([got, state.projects.map((p) => p.key), host.projectAddModal.classList.contains('hidden')], [['ui'], ['ui-1'], true]);
  box.destroy();
});

test('Clone: only the job this dialog started counts; hidden, its end is told on the page; destroy() stops the asking', async () => {
  const state = projState({ projects: [] });
  const a = addDialogs(state); const b = addDialogs(state);
  a.box.openProjectAddModal('', { mode: 'clone' });
  a.host.projCloneUrl.value = 'https://git.example/o/r';
  page.answers['POST /api/projects/clone'] = { jobId: 'j1', job: { id: 'j1', state: 'running' } };
  await a.box.saveProjectAdd();
  assert.deepEqual([a.box.cloneFollow.id, b.box.cloneFollow, a.host.projAddCancel.textContent], ['j1', null, 'Hide']);
  a.box.onCloneJob({ id: 'j2', state: 'error', error: 'other' });
  b.box.onCloneJob({ id: 'j1', state: 'error', error: 'not mine' });
  assert.ok(a.box.cloneFollow && !b.names().includes('setProjectsMsg'));
  page.click(a.host.projAddCancel);
  assert.ok(toasts().some((t) => /Cloning in the background/.test(t)));
  a.box.onCloneJob({ id: 'j1', state: 'error', error: 'no access' });
  assert.deepEqual(a.asked.filter(([n]) => n === 'setProjectsMsg').at(-1), ['setProjectsMsg', 'Clone failed: no access', 'err']);
  assert.equal(a.box.cloneFollow, null);

  const kept = globalThis.setInterval; const stopped = globalThis.clearInterval;
  const live = new Set();
  globalThis.setInterval = () => { const t = { unref() {} }; live.add(t); return t; };
  globalThis.clearInterval = (t) => live.delete(t);
  try {
    b.box.openProjectAddModal('', { mode: 'clone' });
    b.host.projCloneUrl.value = 'https://git.example/o/r';
    await b.box.saveProjectAdd();
    assert.equal(live.size, 1);
    b.box.destroy();
    assert.equal(live.size, 0);
  } finally { globalThis.setInterval = kept; globalThis.clearInterval = stopped; }
  a.box.destroy();
});

// ---- origin and sync ------------------------------------------------------------

function syncBar(state, extra = {}) {
  const d = page.deps({ state, projectByKey: (k) => state.projects.find((p) => p.key === k) || null, projDetail: null, OUTCOME_ICONS: {}, wsTableOpen: new Map(), ...extra });
  return { ...d, bar: createSyncBar({ host: { projectsSyncAll: byId('sync-all') }, deps: d.deps }) };
}
const BEHIND = { base: 'main', remote: 'origin', state: 'behind', behind: 2, ahead: 0, fetchedAt: '2026-01-01T00:00:00Z' };

test('the sync chips: a lost read keeps them, a good one is painted; the bar beside it keeps its own state', async () => {
  page.body('<button id="sync-all"></button><div class="proj-sync" data-key="api-1"></div>');
  const state = projState({ syncChips: { 'api-1': BEHIND } }); const other = projState();
  const a = syncBar(state); const b = syncBar(other);
  let first = 0;
  a.bar.syncChipsWaiters.add(() => { first += 1; });
  page.answers['GET /api/sync/projects'] = LOST;
  a.bar.refreshSyncChips(); a.bar.refreshSyncChips();
  await later(360);
  assert.deepEqual([page.calls.length, state.syncChips['api-1'], a.bar.syncChipsLoaded, first], [1, BEHIND, false, 0]);
  page.answers['GET /api/sync/projects'] = { projects: { 'api-1': { ...BEHIND, behind: 3 } } };
  a.bar.refreshSyncChips();
  await later(360);
  assert.deepEqual([state.syncChips['api-1'].behind, a.bar.syncChipsLoaded, first, a.bar.syncChipsWaiters.size], [3, true, 1, 0]);
  assert.deepEqual([other.syncChips, b.bar.syncChipsLoaded], [{}, false]);
  assert.equal(byId('sync-all').textContent, 'Sync all (1)');
});

test('the sync chips: after destroy() a read that was due is not sent', async () => {
  page.body('<button id="sync-all"></button>');
  const { bar } = syncBar(projState());
  bar.wire();
  bar.refreshSyncChips();
  bar.destroy();
  await later(360);
  assert.equal(page.calls.length, 0);
});

test('Check origin and Sync all: a refused or lost answer leaves the rows as they were, says so, and the button works again', async () => {
  page.body('<button id="sync-all"></button><div id="head"></div>');
  const state = projState({ syncChips: { 'api-1': BEHIND } });
  const { bar } = syncBar(state);
  bar.wire();
  byId('head').append(bar.syncCheckedNodes());
  const check = page.$('.sync-check-now');
  page.answers['POST /api/sync/all'] = LOST;
  page.click(check); await page.settle();
  assert.ok(toasts().some((t) => t.includes('Check origin failed') && t.includes(UNREACHABLE_READ)), 'a check moves nothing, so there is nothing to look after');
  assert.deepEqual([state.syncChips['api-1'], check.disabled], [BEHIND, false]);
  page.answers['POST /api/sync/all'] = { status: 500, body: {} };
  page.click(byId('sync-all')); await page.settle();
  assert.ok(toasts().some((t) => /Sync all failed/.test(t) && /The server answered 500\./.test(t)));
  assert.deepEqual([byId('sync-all').disabled, byId('sync-all').textContent], [false, 'Sync all (1)']);
  page.answers['POST /api/sync/all'] = { projects: { 'api-1': { ...BEHIND, state: 'synced', behind: 0 } } };
  page.click(byId('sync-all')); await page.settle();
  assert.ok(toasts().some((t) => /Synced 1 project/.test(t)));
  assert.deepEqual(page.sent('POST').map(([, b]) => b.mode), ['fetch', 'ff', 'ff']);
  bar.destroy();
});

test('Sync all of one workspace: the ones that failed are counted, the others are synced', async () => {
  page.body('<button id="sync-all"></button>');
  const state = projState({ syncChips: { a: BEHIND, b: BEHIND } });
  const { bar } = syncBar(state);
  page.answers['POST /api/projects/a/sync'] = { sync: { ...BEHIND, state: 'synced', behind: 0 } };
  page.answers['POST /api/projects/b/sync'] = LOST;
  await bar.syncBehindProjects(['a', 'b']);
  assert.ok(toasts().some((t) => /1 of 2 may not have synced/.test(t)), toasts().join('|'));
  assert.deepEqual([state.syncChips.a.behind, state.syncChips.b.behind], [0, 2]);
  assert.deepEqual([wsShortName('Shop api', 'Shop'), wsShortName('Shop', 'Shop')], ['api', 'Shop']);
});

// ---- readiness --------------------------------------------------------------------

const REPORT = { level: 'ready', counts: { mustFix: 0, shouldFix: 0 }, tools: [], checks: [] };
function readiness(state, extra = {}) {
  const d = page.deps({ state, router: { currentShownView: 'projects' }, projectByKey: (k) => state.projects.find((p) => p.key === k) || null, projDetail: null, ...extra });
  return { ...d, menu: createReadinessMenu({ deps: d.deps }) };
}
const cold = (key) => ({ ...PROJECT, key, readiness: null });

test('readiness: each project without a verdict is asked for once per page; "off" stops the asking', async () => {
  const state = projState({ projects: [cold('a'), { ...cold('b'), exists: false }, PROJECT, cold('c')] });
  const one = readiness(state);
  page.answers['GET /api/projects/a/readiness'] = { readiness: REPORT };
  page.answers['GET /api/projects/c/readiness'] = LOST;
  page.answers['GET /api/projects'] = { projects: [{ key: 'a', readiness: { level: 'ready' } }] };
  await one.menu.warmReadiness();
  await one.menu.warmReadiness();
  assert.deepEqual(page.calls.map((c) => c.url), ['/api/projects/a/readiness', '/api/projects/c/readiness', '/api/projects']);
  assert.deepEqual(state.projects.map((p) => !!p.readiness), [true, false, true, false]);

  page.calls.length = 0;
  const other = projState({ projects: [cold('a'), cold('c')] });
  const two = readiness(other);
  page.answers['GET /api/projects/a/readiness'] = { disabled: true };
  await two.menu.warmReadiness();
  assert.deepEqual(page.calls.map((c) => c.url), ['/api/projects/a/readiness'], 'the second page asks for itself, and stops there');
});

test('readiness: a save that was refused and one whose answer was lost are two messages, and the buttons come back', async () => {
  const { menu } = readiness(projState());
  page.answers['GET /api/projects/api-1/settings'] = { own: {} };
  page.answers['GET /api/projects/api-1/readiness'] = { readiness: { ...REPORT, engines: { codex: { level: 'ready', setting: 'detect', used: true, reasons: [] } } } };
  const card = page.document.body.appendChild(menu.buildReadinessSettingsCard('api-1'));
  await page.settle();
  const unused = [...card.querySelectorAll('.seg button')].at(-1);
  for (const [answer, words] of [[{ status: 500, body: {} }, 'Could not save.'], [LOST, 'It may not have been saved.']]) {
    page.answers['PATCH /api/projects/api-1/settings'] = answer;
    page.click(unused); await page.settle();
    assert.deepEqual([card.lastChild.textContent, unused.disabled], [words, false]);
  }
  assert.deepEqual(page.sent('PATCH')[0][1], { 'readiness.tools': { codex: 'unused' } });
});

test('readiness: an open report closes when the address changes, and no longer after destroy()', () => {
  const { menu } = readiness(projState());
  const listens = [];
  const { addEventListener: add, removeEventListener: off } = page.window;
  page.window.addEventListener = (type, fn) => { if (type === 'hashchange') listens.push(fn); };
  page.window.removeEventListener = (type, fn) => { const i = listens.indexOf(fn); if (type === 'hashchange' && i >= 0) listens.splice(i, 1); };
  try {
    menu.wire();
    assert.equal(listens.length, 1);
    menu.destroy();
    assert.equal(listens.length, 0);
  } finally { Object.assign(page.window, { addEventListener: add, removeEventListener: off }); }
});

// ---- one project's page -------------------------------------------------------------

test('a project address: the key, the tab and what is under it; an old tab name is sent on', () => {
  assert.deepEqual(parseProjParam(''), null);
  assert.equal(projParamFor('api-1'), 'api-1');
  assert.equal(projParamFor('api-1', 'settings'), 'api-1/settings');
  assert.deepEqual([parseProjParam('api-1').tab, parseProjParam('api-1/settings').tab, parseProjParam('api-1/nope').tab], ['overview', 'settings', 'overview']);
});

test('what depends on a project is named before it is removed; a failed look keeps quiet and never stops the removal', async () => {
  page.answers['GET /api/schedules/dependents'] = LOST;
  assert.equal(await scheduleDependentsNote('projectDir=x', 'Removing the project cancels them.'), '');
  page.answers['GET /api/schedules/dependents'] = { dependents: [{ title: 'Nightly' }, { kind: 'recurring' }] };
  const said = await scheduleDependentsNote('projectDir=x', 'Removing the project cancels them.');
  assert.match(said, /2 scheduled runs depend/);
  assert.match(said, /“Nightly”/);
});

function projectPage(state, extra = {}) {
  page.body(`<div id="shell"><div class="proj-screen-list"></div><div id="detail"></div></div><template id="proj-detail-tpl"><div class="pd"><header class="pd-header">
    <button class="pd-back"></button><h1 class="pd-title"></h1><span class="pd-kind"></span><span class="pd-rd-slot"></span><span class="pd-path"></span><button class="pd-path-copy"></button><p class="pd-nested-hint"></p>
    <button class="pd-new"></button><button class="pd-history"></button><button class="pd-git"><span class="pd-git-label"></span></button><button class="pd-remove"></button><div class="pd-error" hidden></div></header>
    <div class="pd-tabs"></div><div class="pd-sections"></div></div></template>`);
  const d = page.deps({
    state, localStorage: page.window.localStorage, nestedRepoBadge: () => null, detailTabsOf: () => null, confirmModal: async () => true,
    historyCache: { historyAll: [] }, runs: new Map(), ...extra,
  });
  const host = { projShell: byId('shell'), projDetail: byId('detail') };
  return { ...d, host, box: createProjectPage({ host, deps: d.deps }) };
}

test('a project page: opened by its key; an unknown key closes it and says so; closing gives the state back', () => {
  const state = projState();
  const { box, asked, host } = projectPage(state);
  box.routeProjectDetail('api-1', { instant: true });
  assert.deepEqual([box.projDetail.key, host.projDetail.querySelector('.pd-title').textContent], ['api-1', 'api']);
  const drawn = box.projDetail.screen;
  box.routeProjectDetail('api-1', { instant: true });
  assert.equal(box.projDetail.screen, drawn, 'the same address does not draw the page again');
  box.routeProjectDetail('gone-1', { instant: true });
  assert.equal(box.projDetail, null);
  assert.deepEqual(asked.filter(([n]) => n === 'setProjectsMsg').at(-1), ['setProjectsMsg', 'project "gone-1" is not registered here', 'err']);
});

test('removing a project: no answer keeps it on the list; a folder of Worca\'s own is named and asked about again', async () => {
  const state = projState();
  const asks = [];
  const { box, asked } = projectPage(state, { confirmModal: async (q) => { asks.push(q.title); return true; } });
  const err = page.document.body.appendChild(page.document.createElement('p'));
  page.answers['DELETE /api/projects'] = LOST;
  assert.equal(await box.deleteProject(state.projects[0], err), false);
  assert.match(err.textContent, /check what was changed/);
  assert.equal(state.projects.length, 1);
  page.answers['DELETE /api/projects?name=api'] = { status: 409, body: { code: 'DELETE_FOLDER_REQUIRED', displayPath: '~/w/api' } };
  page.answers['DELETE /api/projects?name=api&deleteFolder=1'] = { projects: [], notice: 'The folder stays.' };
  page.window.localStorage.setItem('worca-cc.lastProject', 'api');
  assert.equal(await box.deleteProject(state.projects[0], err), true);
  assert.deepEqual(asks, ['Remove project', 'Remove project', 'Remove project and folder']);
  assert.deepEqual([state.projects, page.window.localStorage.getItem('worca-cc.lastProject')], [[], null]);
  assert.deepEqual(asked.filter(([n]) => n === 'setProjectsMsg').at(-1), ['setProjectsMsg', 'The folder stays.', 'warn']);
});

test('a project the team shares notes for: turning them on, or not now, whose answer was lost is said and can be pressed again', async () => {
  const state = projState();
  state.projects[0].teamMemoryOffer = true;
  // The stand-in builds the Overview alone, as the tab bar does for the tab that shows.
  const { box } = projectPage(state, {
    memoryApi: (method, url, body) => mcpApi(method, url, body),
    initDetailTabs: (screen, tabs, p) => { const sec = screen.appendChild(page.document.createElement('section')); tabs[0].build(sec, p.key); },
  });
  page.document.body.appendChild(page.document.createElement('div')).id = 'toasts';
  box.routeProjectDetail('api-1', { instant: true });
  const said = () => [...page.document.querySelectorAll('.toast')].map((t) => t.textContent).join('\n');
  for (const [sel, call, title] of [
    ['.mem-team-turn-on', 'PATCH /api/projects/api-1/settings', 'Team memory may not have changed'],
    ['.mem-team-not-now', 'POST /api/memory/team/api-1/available/dismiss', 'It may not have been dismissed'],
  ]) {
    page.answers[call] = LOST;
    page.click(page.$(sel)); await page.settle();
    assert.ok(said().includes(title), `${title}: ${said()}`);
    assert.equal(page.$(sel).disabled, false);
  }
  assert.doesNotMatch(said(), /still off|Not dismissed/);
});

// ---- the page --------------------------------------------------------------------

function projectsView(state, extra = {}) {
  const box = page.document.body.appendChild(page.document.createElement('div'));
  const own = box.appendChild(page.document.createElement('div'));
  own.className = 'list';
  const syncAll = box.appendChild(page.document.createElement('button'));
  const router = { currentShownView: 'projects' };
  const d = page.deps({ state, router, localStorage: page.window.localStorage, loadProjects: async () => {}, parseHash: () => ['projects', ''], ...extra });
  return { ...d, router, list: own, view: createProjectsView({ host: { projectsList: own, projectsSyncAll: syncAll, projectsMsg: box.appendChild(page.document.createElement('p')) }, deps: d.deps }) };
}

test('the Projects page: an entry a newer one overtook, or one that ends on another page, draws nothing', async () => {
  const state = projState();
  const gates = [];
  const { view, list, router } = projectsView(state, { loadProjects: () => new Promise((r) => gates.push(r)) });
  const older = view.load(); const newer = view.load();
  gates[0](); await older;
  assert.equal(list.children.length, 0);
  gates[1](); await newer;
  assert.equal(list.querySelectorAll('.pl-item').length, 1);
  list.replaceChildren();
  const left = view.load();
  router.currentShownView = 'runs';
  gates[2](); await left;
  assert.equal(list.children.length, 0);
  view.destroy();
});

test('the Projects page: no project is said in its own words; two pages keep their own list and filter', () => {
  const a = projectsView(projState()); const b = projectsView(projState({ projects: [] }));
  a.view.paint(); b.view.paint();
  assert.deepEqual([a.list.querySelector('.pl-name').textContent.trim().startsWith('api'), b.list.querySelector('.proj-zero-txt').textContent], [true, 'No projects yet']);
  a.view.projFilter = 'folder';
  assert.deepEqual([a.view.projFilter, b.view.projFilter], ['folder', 'all']);
  a.view.destroy(); b.view.destroy();
});
