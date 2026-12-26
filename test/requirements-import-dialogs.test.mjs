import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { usePage } from './helpers/fake-host.mjs';
import { createImportDialogs } from '../ui/public/requirements/import-dialogs.mjs';

const page = usePage({ beforeEach, afterEach });
const SCOPE = { scopeType: 'project', scopeKey: 'shop-1' };
const IMP = '/api/requirements/import/project/shop-1';
const profile = (id) => ({ id, label: `${id}.test` });
const CONN = { plugin: 'jira-source', sourceId: 'jira', profile: 'acme' };
const sources = (...ids) => ({ sources: [{ plugin: 'jira-source', sourceId: 'jira', name: 'Jira', profiles: ids.map(profile) }], defaultConnection: CONN, defaultProject: null });
const ticket = (key, over = {}) => ({ key, title: `Title of ${key}`, type: 'Story', status: 'To do', updatedOn: '25 Oct', linkedTo: null, ...over });
const PREVIEW = { key: 'SHOP-1', url: 'https://acme.test/browse/SHOP-1', tracker: 'Jira', connection: 'acme.test', meta: {}, title: 'Title of SHOP-1', description: 'Do <b>it</b>',
  criteria: { from: 'section', name: 'Acceptance criteria', items: ['First', 'Second'] },
  comments: [{ id: '1', author: 'Ann', when: '21 Oct', body: 'Per parcel.', bytes: 60, picked: true }],
  attachments: [{ id: '9', name: 'slip.png', kind: 'image', bytes: 2048, refused: null, picked: true }, { id: '10', name: 'flow.pdf', kind: 'binary', bytes: 4096, refused: null, picked: false }] };

const held = () => { let give; const p = new Promise((r) => { give = r; }); return { route: () => p, give }; };

function rig({ files = { count: 0, bytes: 0 }, targets = { projects: [], workspaces: [] } } = {}) {
  page.body('');
  const state = { gen: 0, dialog: null, refills: 0, closed: [] };
  const close = () => { if (!state.dialog) return; state.dialog.card.remove(); state.dialog = null; state.gen += 1; };
  const part = createImportDialogs({
    openModal: (card, o = {}) => {
      state.gen += 1;
      state.dialog = { card, canClose: o.canClose || (() => true) };
      page.document.body.append(card);
      return { refill: (fn) => { state.refills += 1; fn(); } };
    },
    closeDialog: (restore) => { state.closed.push(restore); close(); },
    dialogGen: () => state.gen, shownDialog: () => state.dialog, errText: (err) => `Said: ${err.message}`, targets: () => targets,
  });
  const used = [];
  const form = { scope: () => SCOPE, trigger: null, formFiles: () => files, onUse: (t) => used.push(t) };
  const ui = (key) => page.document.querySelector(`[data-ui="${key}"]`);
  const change = (key, value) => { ui(key).value = value; ui(key).dispatchEvent(new page.window.Event('change')); };
  const tick = (key, on) => { ui(key).checked = on; ui(key).dispatchEvent(new page.window.Event('change')); };
  const rows = () => [...page.document.querySelectorAll('.req-import-ticket b')].map((b) => b.textContent);
  return { part, state, form, used, close, ui, change, tick, rows, title: () => state.dialog?.card.querySelector('h2').textContent ?? null,
    said: () => page.$('.req-import-status').textContent, alert: () => page.$('[role="alert"]').textContent };
}
const answers = (over = {}) => Object.assign(page.answers, { [`GET ${IMP}`]: sources('acme'), [`POST ${IMP}/options`]: { projects: [{ value: 'SHOP', label: 'Shop' }] },
  [`POST ${IMP}/search`]: { tickets: [ticket('SHOP-1'), ticket('SHOP-2')] }, [`POST ${IMP}/preview`]: PREVIEW }, over);
const searches = () => page.sent('POST').filter(([url]) => url === `${IMP}/search`).map(([, body]) => body);

test('what can import is asked once per target, until a connection changes; nothing to import from is asked again', async () => {
  const { part } = rig();
  answers();
  await Promise.all([part.importInfoFor(SCOPE), part.importInfoFor(SCOPE)]);
  await part.importInfoFor(SCOPE);
  assert.equal(page.calls.length, 1);
  part.importChanged();
  page.answers[`GET ${IMP}`] = { sources: [] };
  await part.importInfoFor(SCOPE);
  await part.importInfoFor(SCOPE);
  assert.equal(page.calls.length, 3);
  page.answers[`GET ${IMP}`] = { status: 502, body: { error: 'down' } };
  await assert.rejects(part.importInfoFor(SCOPE));
  await assert.rejects(part.importInfoFor(SCOPE));
  assert.equal(page.calls.length, 5, 'a failed answer is not kept either');
});

test('the form opens on the first project, else the first workspace, else nothing yet', () => {
  assert.equal(rig().part.firstTarget(), null);
  assert.deepEqual(rig({ targets: { projects: [], workspaces: [{ id: 'ws-1' }] } }).part.firstTarget(), { scopeType: 'workspace', scopeKey: 'ws-1' });
  assert.deepEqual(rig({ targets: { projects: [{ key: 'shop-1' }], workspaces: [{ id: 'ws-1' }] } }).part.firstTarget(), SCOPE);
});

test('a refusal in words: a ticket that is gone says so itself, anything else is the page\'s to say', () => {
  const { part } = rig();
  assert.equal(part.importErr({ message: 'x', status: 404, data: { gone: true, error: 'SHOP-9 no longer exists in Jira.' } }), 'SHOP-9 no longer exists in Jira.');
  assert.equal(part.importErr({ message: 'HTTP 502' }), 'Said: HTTP 502');
});

test('pick a ticket, preview it, untick a part, and the form gets the rest', async () => {
  const { part, state, form, used, ui, tick, rows, title } = rig();
  answers();
  part.openPick(form);
  await page.settle();
  assert.deepEqual(rows(), ['SHOP-1', 'SHOP-2']);
  assert.equal(ui('pick-continue').disabled, true);
  tick('pick-SHOP-1', true);
  page.click(ui('pick-continue'));
  await page.settle();
  assert.equal(title(), 'Start from SHOP-1');
  assert.deepEqual(page.sent('POST').at(-1), [`${IMP}/preview`, { ...CONN, key: 'SHOP-1', formFiles: { count: 0, bytes: 0 } }]);
  assert.equal(page.$('.req-import-desc').textContent, 'Do <b>it</b>', 'the ticket text is text');
  tick('ipv-crit-0', false);
  page.click(ui('ipv-use'));
  assert.equal(state.dialog, null);
  const [t] = used;
  assert.deepEqual([t.key, t.criteria, t.comments.map((c) => c.id), t.commentsFile, t.attachments.map((a) => a.id)],
    ['SHOP-1', ['Second'], ['1'], { name: 'SHOP-1 comments.md', bytes: 60 }, ['9']]);
});

test('the caps count the files the form already holds', async () => {
  const { part, form, ui, tick } = rig({ files: { count: 8, bytes: 0 } });
  answers();
  part.openPick(form);
  await page.settle();
  tick('pick-SHOP-1', true);
  page.click(ui('pick-continue'));
  await page.settle();
  assert.equal(ui('ipv-att-10').disabled, true, 'eight files, the comments file and one attachment make ten');
  assert.equal(page.$('#req-ipv-why-10').textContent, 'A feature takes up to 10 files; 10 are picked.');
  tick('ipv-att-9', false);
  assert.equal(ui('ipv-att-10').disabled, false);
});

test('Back from the preview shows the same tickets and choice', async () => {
  const { part, form, ui, tick, rows, title } = rig();
  answers();
  part.openPick(form);
  await page.settle();
  tick('pick-SHOP-2', true);
  page.click(ui('pick-continue'));
  await page.settle();
  const before = searches().length;
  page.click(ui('ipv-back'));
  await page.settle();
  assert.equal(title(), 'Start from a ticket');
  assert.deepEqual([rows(), ui('pick-SHOP-2').checked, ui('pick-continue').disabled], [['SHOP-1', 'SHOP-2'], true, false]);
  assert.equal(searches().length, before, 'the search is not asked again');
});

test('sources that arrive after the pick closed ask for no projects and no tickets', async () => {
  const { part, form, close } = rig();
  const hold = held();
  answers({ [`GET ${IMP}`]: hold.route });
  part.openPick(form);
  close();
  hold.give(sources('acme'));
  await page.settle();
  assert.deepEqual(page.sent('POST'), []);
});

test('a preview that arrives after Back is not drawn', async () => {
  const { part, state, form, ui, tick } = rig();
  const hold = held();
  answers({ [`POST ${IMP}/preview`]: hold.route });
  part.openPick(form);
  await page.settle();
  tick('pick-SHOP-1', true);
  page.click(ui('pick-continue'));
  page.click(ui('ipv-back'));
  hold.give(PREVIEW);
  await page.settle();
  assert.equal(state.refills, 0);
});

test('two quick connection changes: only the last one fills the projects and is searched, the first answered or refused late', async () => {
  for (const late of [{ projects: [{ value: 'beta', label: 'beta' }] }, { status: 502, body: { error: 'no answer' } }]) {
    const { part, form, ui, change, alert } = rig();
    const beta = held();
    answers({ [`GET ${IMP}`]: sources('acme', 'beta', 'gamma'),
      [`POST ${IMP}/options`]: (c) => (c.body.profile === 'beta' ? beta.route() : { projects: [{ value: c.body.profile, label: c.body.profile }] }) });
    part.openPick(form);
    await page.settle();
    page.calls.length = 0;
    change('pick-conn', 'jira-source|jira|beta');
    change('pick-conn', 'jira-source|jira|gamma');
    await page.settle();
    beta.give(late);
    await page.settle();
    assert.equal(alert(), '');
    assert.deepEqual([...ui('pick-project').options].map((o) => o.value), ['', 'gamma']);
    assert.deepEqual(searches().map((b) => b.profile), ['gamma'], 'the earlier connection is never searched');
  }
});

test('a search answered after a newer one is dropped; a failed one says why and Try again runs it', async () => {
  const { part, form, ui, change, rows, alert } = rig();
  const slow = held();
  answers({ [`POST ${IMP}/search`]: (c) => (c.body.project === 'SHOP' ? slow.route() : { tickets: [ticket('OPS-1')] }) });
  part.openPick(form);
  await page.settle();
  change('pick-project', 'SHOP');
  change('pick-project', '');
  await page.settle();
  slow.give({ tickets: [ticket('SHOP-1')] });
  await page.settle();
  assert.deepEqual(rows(), ['OPS-1']);
  const failing = held();
  page.answers[`POST ${IMP}/search`] = (c) => (c.body.project === 'SHOP' ? failing.route() : { tickets: [ticket('OPS-1')] });
  change('pick-project', 'SHOP');
  change('pick-project', '');
  await page.settle();
  failing.give({ status: 502, body: { error: 'Jira did not answer.' } });
  await page.settle();
  assert.deepEqual([rows(), alert()], [['OPS-1'], ''], 'nor does its refusal show');
  page.answers[`POST ${IMP}/search`] = { status: 502, body: { error: 'Jira did not answer.' } };
  change('pick-project', 'SHOP');
  await page.settle();
  assert.match(alert(), /^Said: /);
  assert.equal(page.$('.req-import-note').hidden, false, 'nothing was changed, and where to mend it');
  page.answers[`POST ${IMP}/search`] = { tickets: [ticket('SHOP-7')] };
  page.click(ui('pick-retry'));
  await page.settle();
  assert.deepEqual([rows(), alert(), ui('pick-retry').hidden], [['SHOP-7'], '', true]);
});

test('typing searches once, after a pause, and not for a pick that closed meanwhile', async (t) => {
  const { part, form, ui, close, said } = rig();
  answers();
  part.openPick(form);
  await page.settle();
  page.calls.length = 0;
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const type = (v) => { ui('pick-search').value = v; ui('pick-search').dispatchEvent(new page.window.Event('input')); };
  type('can');
  t.mock.timers.tick(200);
  type('cancel');
  t.mock.timers.tick(299);
  assert.deepEqual(searches(), []);
  t.mock.timers.tick(1);
  assert.deepEqual(searches().map((b) => b.search), ['cancel']);
  type('again');
  close();
  t.mock.timers.tick(300);
  assert.equal(searches().length, 1);
  t.mock.timers.reset();
  await page.settle();
  assert.equal(page.$('.req-import-status'), null);
  assert.equal(typeof said, 'function');
});

test('an answer or a refusal that comes after its dialog closed changes nothing in it, and asks for nothing more', async () => {
  const REFUSED = { status: 502, body: { error: 'no answer' } };
  const preview = async (r) => { await page.settle(); r.tick('pick-SHOP-1', true); page.click(r.ui('pick-continue')); };
  const one = { ...sources('acme'), defaultProject: 'SHOP' };
  const cases = {
    'the sources, refused': [`GET ${IMP}`, REFUSED], 'the tickets': [`POST ${IMP}/search`, { tickets: [ticket('SHOP-1')] }], 'the tickets, refused': [`POST ${IMP}/search`, REFUSED],
    'the projects': [`POST ${IMP}/options`, { projects: [{ value: 'OPS', label: 'Ops' }] }], 'the projects, refused': [`POST ${IMP}/options`, REFUSED],
    'the projects before the saved one is searched': [`POST ${IMP}/options`, { projects: [{ value: 'SHOP', label: 'Shop' }] }, null, { [`GET ${IMP}`]: one }],
    'the preview, refused': [`POST ${IMP}/preview`, REFUSED, preview],
  };
  for (const [what, [key, answer, on, more = {}]] of Object.entries(cases)) {
    const r = rig();
    const hold = held();
    page.calls.length = 0;
    answers({ ...more, [key]: hold.route });
    r.part.openPick(r.form);
    if (on) await on(r);
    await page.settle();
    const { card } = r.state.dialog;
    r.close();
    const was = [card.outerHTML, page.calls.length, r.state.gen];
    hold.give(answer);
    await page.settle();
    assert.deepEqual([card.outerHTML, page.calls.length, r.state.gen], was, what);
  }
});

test('a sheet\'s way back leaves a dialog that may not close alone', async () => {
  const { part, state, form, ui } = rig();
  answers();
  part.openPick(form);
  await page.settle();
  const pick = state.dialog;
  pick.canClose = () => false;
  page.click(ui('import-back'));
  assert.equal(state.dialog, pick);
  pick.canClose = () => true;
  page.click(ui('import-back'));
  assert.deepEqual([state.dialog, state.closed.at(-1)], [null, true]);
});

test('what other people wrote in a ticket is shown as text everywhere, never run as HTML', async () => {
  const { part, state, form, ui, tick } = rig();
  const evil = (what) => `${what} <img src=x onerror="alert(1)">`;
  answers({ [`POST ${IMP}/search`]: { tickets: [ticket('SHOP-1', { title: evil('listed'), status: evil('status') })] },
    [`POST ${IMP}/preview`]: { ...PREVIEW, title: evil('title'), description: evil('description'), meta: { status: evil('state') },
      criteria: { from: 'section', name: evil('section'), items: [evil('criterion')] },
      comments: [{ ...PREVIEW.comments[0], author: evil('author'), body: evil('comment') }], attachments: [{ ...PREVIEW.attachments[0], name: evil('file') }] } });
  const shows = (...parts) => {
    const { card } = state.dialog;
    assert.equal(card.querySelector('img'), null);
    for (const what of parts) assert.ok(card.textContent.includes(evil(what)), what);
  };
  part.openPick(form);
  await page.settle();
  shows('listed', 'status');
  tick('pick-SHOP-1', true);
  page.click(ui('pick-continue'));
  await page.settle();
  shows('title', 'description', 'state', 'section', 'criterion', 'author', 'comment', 'file');
});
