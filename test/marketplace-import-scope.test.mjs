// test/marketplace-import-scope.test.mjs — "Repositories this connection covers" (FEAT-2 D3): the section on its own and inside the
// manage sheet, with the experimental flags OFF. A GitHub-shaped source (importScope: "projects") shows it; Jira's group does not
// and makes no import-scope call.
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { useDomRelease } from './helpers/jsdom-release.mjs';
import { sheetHarness, ok, fail, settle } from './helpers/marketplace-sheet-harness.mjs';
import { createImportScope } from '../ui/public/marketplace/import-scope-section.mjs';
import { createManageSheet } from '../ui/public/marketplace/manage-sheet.mjs';
import { ROW, DETAIL, CONFIG } from './helpers/marketplace-manage-fixtures.mjs';

const trackDom = useDomRelease(afterEach);
const S = '/api/plugins/github-source/import-scope';
const Q = '?sourceId=github';
const REPOS = [{ value: 'octo/hello', label: 'octo/hello', name: 'hello' }, { value: 'octo/world', label: 'octo/world', name: 'world' }];
const GET = (over = {}) => ({ available: true, connection: 'saved', profile: null, saved: false, projects: [], ...over });
const routes = (get = GET(), more = {}) => ({ [`GET ${S}${Q}`]: ok(get), [`GET ${S}/projects${Q}`]: ok({ projects: REPOS }), ...more });

async function section(r = routes()) {
  const h = sheetHarness({ trackDom, routes: r });
  const sc = createImportScope({ doc: h.doc, api: h.deps.api, plugin: 'github-source', sourceId: 'github', tracker: 'GitHub Issues' });
  h.doc.body.append(sc.el);
  const info = await sc.load();
  await settle();
  const $ = (s) => sc.el.querySelector(s);
  const $$ = (s) => [...sc.el.querySelectorAll(s)];
  const addByName = (v) => { $('.mk-scope-name').value = v; $('.mk-scope-addname').click(); };
  return { ...h, sc, info, $, $$, addByName, chips: () => $$('.mk-tu-chip').map((c) => c.dataset.value) };
}

test('a saved connection: the heading, the hint and the chosen repositories as chips; not dirty', async () => {
  const m = await section(routes(GET({ saved: true, projects: [{ value: 'octo/hello', label: 'octo/hello' }] })));
  assert.deepEqual(m.info, { available: true, saved: true, connection: 'saved' });
  assert.equal(m.$('.mk-tu-h').textContent, 'Repositories this connection covers');
  assert.equal(m.$('.hint').textContent, 'Requirements brings in issues only from these repositories. None chosen: nothing can be brought in.');
  assert.deepEqual([m.chips(), m.$('.mk-tu-x').getAttribute('aria-label')], [['octo/hello'], 'Remove octo/hello']);
  assert.equal(m.sc.dirty(), false);
});

test('not available: hidden; a connection not saved yet shows only the line', async () => {
  let m = await section(routes(GET({ available: false })));
  assert.deepEqual([m.info, m.sc.el.hidden], [{ available: false }, true]);
  m = await section(routes(GET({ connection: 'new' })));
  assert.equal(m.$('.mk-tu-new').textContent, 'Save this connection first. The covered repositories are read through GitHub Issues.');
  assert.equal(m.sc.dirty(), false);
});

test('picking through the popover marks it dirty; removing and adding by name too; the body is what Save sends', async () => {
  const m = await section();
  m.$('.mk-tu-add-projects').click();
  await settle();
  m.doc.querySelector('.mk-tu-prow[data-value="octo/hello"]').click();
  m.doc.querySelector('.mk-tu-prow[data-value="octo/world"]').click();
  assert.equal(m.doc.querySelector('.mk-tu-projpop').getAttribute('aria-label'), 'Repositories this connection covers');
  assert.deepEqual(m.chips(), ['octo/hello', 'octo/world']);
  assert.equal(m.sc.dirty(), true);
  m.$('.mk-tu-chip[data-value="octo/world"] .mk-tu-x').click();
  m.addByName('Acme/Web-App.js');
  assert.deepEqual(m.sc.body(), { sourceId: 'github', projects: [{ value: 'octo/hello', label: 'octo/hello' }, { value: 'Acme/Web-App.js', label: 'Acme/Web-App.js' }] });
  m.sc.markSaved(m.sc.body());
  assert.equal(m.sc.dirty(), false);
  m.addByName('acme/web-app.js');
  assert.deepEqual(m.chips(), ['octo/hello', 'Acme/Web-App.js'], 'a name already chosen (any case) is not added twice');
});

test('Add by name rejects what is not owner/repo and adds nothing', async () => {
  const m = await section();
  for (const bad of ['foo', 'a/b/c', './x', 'octo/..', 'octo/.', '-a/b', '', 'a b/c']) {
    m.addByName(bad);
    assert.equal(m.$('.mk-scope-msg').textContent, 'A repository is written owner/repo, for example octo/hello.', bad);
    assert.equal(m.$('.mk-scope-name').getAttribute('aria-invalid'), 'true');
  }
  assert.deepEqual(m.chips(), []);
  assert.equal(m.sc.dirty(), false);
  m.addByName('octo/hello');
  assert.deepEqual([m.chips(), m.$('.mk-scope-msg').textContent], [['octo/hello'], '']);
});

// ---- inside the manage sheet ----
const GCONFIG = (importScope) => ok({ sources: [{ ...CONFIG.sources[0], ...(importScope ? { importScope: 'projects' } : {}) }], channels: [] });
async function sheet(r = {}, { scoped = true, flags = '' } = {}) {
  const h = sheetHarness({ trackDom, plugins: [ROW], routes: { 'GET /api/plugins/github-source': ok(DETAIL), 'GET /api/plugins/github-source/config': GCONFIG(scoped), ...routes(), ...r } });
  h.doc.documentElement.dataset.flags = flags;
  const manage = createManageSheet({ doc: h.doc, win: h.window, page: h.page, deps: h.deps, wait: h.wait, now: h.now });
  await manage.open('github-source', { opener: h.doc.getElementById('opener') });
  await settle();
  const $ = (s) => h.doc.querySelector(`#mk-sheet ${s}`);
  const puts = () => h.calls.filter((c) => c[0] === 'PUT').map((c) => c[1]);
  return { ...h, manage, $, puts };
}

test('the section sits after Test connection with the flag off; Ticket updates stays out', async () => {
  const m = await sheet();
  const sc = m.$('[data-group="source:github"] .mk-scope');
  assert.ok(sc && !sc.hidden);
  assert.ok(sc.previousElementSibling.classList.contains('mk-test-row'));
  assert.equal(m.$('.mk-tu'), null);
  assert.equal(m.calls.some((c) => String(c[1]).includes('/ticket-updates')), false);
});

test('Jira group has no section and no import-scope call', async () => {
  const m = await sheet({}, { scoped: false });
  assert.equal(m.$('.mk-scope'), null);
  assert.equal(m.calls.some((c) => String(c[1]).includes('/import-scope')), false);
});

test('Save PUTs the chosen repositories (after the config PUT); a refusal is shown under Settings and the sheet stays', async () => {
  let m = await sheet({ [`PUT ${S}`]: ok({ ok: true }) });
  m.$('.mk-scope-name').value = 'octo/hello';
  m.$('.mk-scope-addname').click();
  m.$('[data-act="save"]').click();
  await settle();
  assert.deepEqual(m.puts(), [S]);
  assert.deepEqual(m.calls.find((c) => c[1] === S)[2], { sourceId: 'github', projects: [{ value: 'octo/hello', label: 'octo/hello' }] });
  assert.deepEqual([m.manage.isOpen(), m.notified.map((n) => n.title)], [false, ['Settings saved.']]);
  m = await sheet({ [`PUT ${S}`]: fail(400, { error: 'Choose at most 200 repositories.' }) });
  m.$('.mk-scope-name').value = 'octo/hello';
  m.$('.mk-scope-addname').click();
  m.$('[data-act="save"]').click();
  await settle();
  assert.equal(m.$('[data-sec="settings"] .mk-save-err .mk-wash-text').textContent, 'Choose at most 200 repositories.');
  assert.equal(m.manage.isOpen(), true);
});
