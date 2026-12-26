import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { usePage } from './helpers/fake-host.mjs';
import { createExportDialogs } from '../ui/public/requirements/export-dialogs.mjs';

const page = usePage({ beforeEach, afterEach });
const LINK = { key: 'SHOP-123', url: 'https://acme.test/browse/SHOP-123', tracker: 'Jira' };
const feature = (over = {}, x = {}) => ({ seq: 7, id: 'FEAT-7', scopeType: 'project', scopeKey: 'shop-1', title: 'Cancel an order', status: 'done', spec: {},
  readiness: { ok: true, checks: [] }, ...over, export: { tracker: { name: 'Jira' }, hasSetup: true, link: null, exporting: false, history: [], ...x } });
const SETUP = '/api/requirements/export-setup/project/shop-1';
const EXPORT = '/api/requirements/7/export';
const CONN = { plugin: 'jira-source', sourceId: 'jira', profile: 'acme' };
const FIELDS = { conn: CONN, connection: 'acme', project: { value: 'SHOP', label: 'Shop web' }, issueType: { value: '1', label: 'Story' }, labels: ['worca'],
  fixedLabel: null, priority: null, criteria: { target: 'description' }, summary: 'Cancel an order' };
const PREVIEW = { tracker: 'Jira', key: null, previewHash: 'h1', changes: [], fields: FIELDS, edited: false, gone: false, ticket: { description: '## Goal' } };
const AGAIN = { ...PREVIEW, key: 'SHOP-123', link: { key: 'SHOP-123', madeOn: '26 Oct', lastOn: '26 Oct' }, changes: [{ line: 'Goal changed', id: null }] };

const held = () => { let give; const p = new Promise((r) => { give = r; }); return { route: () => p, give }; };

function rig({ seq = 7 } = {}) {
  const host = page.body('<main id="host"><button data-ui="menu-export">Export</button></main>').querySelector('#host');
  const state = { seq, gen: 0, dialog: null, refills: 0, shown: [], said: [] };
  const close = () => { if (!state.dialog) return; state.dialog.card.remove(); state.dialog = null; state.gen += 1; };
  const { deps, asked, names } = page.deps({
    host,
    openModal: (card, o = {}) => {
      state.gen += 1;
      state.dialog = { card, canClose: o.canClose || (() => true), guard: { isTop: () => state.top !== false } };
      page.document.body.append(card);
      return { refill: (fn) => { state.refills += 1; fn(); } };
    },
    closeDialog: (restore) => { state.said.push(['close', restore]); close(); },
    dialogGen: () => state.gen, shownDialog: () => state.dialog, seqShown: () => state.seq, onScreen: (n) => state.seq === n,
    showAnswer: (data) => { state.shown.push(data); }, errText: (err) => err.data?.error || err.message, targetName: () => 'shop',
  });
  const part = createExportDialogs(deps);
  const ui = (key) => page.document.querySelector(`[data-ui="${key}"]`);
  const item = (f, key) => { host.append(...part.exportItems(f)); return ui(key); };
  return { part, host, state, asked, names, close, ui, item, title: () => state.dialog?.card.querySelector('h2')?.textContent ?? null };
}

test('the menu offers what the feature can do, and an archived one only says why not', () => {
  const { part } = rig();
  const words = (f) => part.exportItems(f).map((el) => (el.getAttribute('role') === 'separator' ? '-' : el.textContent));
  assert.deepEqual(words({ ...feature(), export: null }), []);
  assert.deepEqual(words(feature({}, { tracker: null })), ['-', 'Connect a tracker…']);
  assert.deepEqual(words(feature({}, { tracker: { name: null } })), ['-', 'Export to a tracker…', 'Export setup…']);
  assert.equal(part.exportArchNote(feature()), null);
  const archived = feature({ status: 'archived' });
  const [, go] = part.exportItems(archived);
  assert.equal(go.getAttribute('aria-disabled'), 'true');
  assert.equal(part.exportArchNote(archived).textContent, 'Restore the feature to export it.');
  page.click(go);
  assert.deepEqual(page.calls, []);
});

test('a feature that never went out opens the preview, and a send closes it, paints the answer and says what was made', async () => {
  const { part, state, ui, item, title } = rig();
  page.answers[`POST ${EXPORT}/preview`] = PREVIEW;
  page.answers[`POST ${SETUP}/options`] = { issueTypes: [], priorities: [] };
  const answer = { action: 'created', key: 'SHOP-124', feature: feature({}, { link: { ...LINK, key: 'SHOP-124' } }), turns: [] };
  page.answers[`POST ${EXPORT}`] = answer;
  page.click(item(feature(), 'mi-export'));
  await page.settle();
  assert.equal(title(), 'Export FEAT-7 to Jira');
  page.click(ui('export-go'));
  await page.settle();
  assert.deepEqual(page.sent('POST').at(-1), [EXPORT, { mode: 'create', previewHash: 'h1' }]);
  assert.equal(state.dialog, null);
  assert.deepEqual(state.shown, [answer]);
  assert.equal(part.exportDoneLine(answer.feature).textContent, 'Created SHOP-124');
  assert.equal(part.exportDoneLine(feature({ seq: 8 })).textContent, '', 'another feature says nothing');
  part.exportDoneLine(answer.feature);
  part.clearDone();
  assert.equal(part.exportDoneLine(answer.feature).textContent, '', 'the page moved to another feature');
});

test('a send answered after the dialog closed paints no dialog answer: the feature is fetched again while it is on screen', async () => {
  for (const [seq, repaints] of [[7, 1], [8, 0]]) {
    const { state, ui, item, close, names } = rig();
    const hold = held();
    page.answers[`POST ${EXPORT}/preview`] = PREVIEW;
    page.answers[`POST ${EXPORT}`] = hold.route;
    page.click(item(feature(), 'mi-export'));
    await page.settle();
    page.click(ui('export-go'));
    assert.equal(state.dialog.canClose(), false, 'a dialog that is sending does not close');
    close();
    state.seq = seq;
    hold.give({ action: 'created', key: 'SHOP-124', feature: feature() });
    await page.settle();
    assert.deepEqual([state.shown, names().filter((n) => n === 'repaint').length], [[], repaints], `feature ${seq} on screen`);
  }
});

test('a preview that arrives after its dialog closed asks for nothing more', async () => {
  const { state, item, close } = rig();
  const hold = held();
  page.answers[`POST ${EXPORT}/preview`] = hold.route;
  page.click(item(feature(), 'mi-export'));
  close();
  hold.give(PREVIEW);
  await page.settle();
  assert.equal(state.refills, 0);
  assert.deepEqual(page.sent('POST').map(([url]) => url), [`${EXPORT}/preview`], 'no issue types and priorities for a dialog that is gone');
});

test('without a setup the setup comes first, and saving it goes on to the preview', async () => {
  const { state, asked, ui, item, title } = rig();
  page.answers[`GET ${SETUP}`] = { setup: null, trackers: [{ plugin: 'jira-source', sourceId: 'jira', name: 'Jira', profiles: [{ id: 'acme', label: 'acme' }] }], defaultProfile: CONN };
  page.answers[`POST ${SETUP}/options`] = (c) => ({ projects: [{ value: 'SHOP', label: 'Shop' }], ...(c.body.project ? { issueTypes: [{ value: '1', label: 'Story' }] } : {}),
    ...(c.body.issueType ? { priorities: [], criteriaFields: [] } : {}) });
  page.answers[`PUT ${SETUP}`] = {};
  page.answers[`POST ${EXPORT}/preview`] = PREVIEW;
  page.click(item(feature({}, { hasSetup: false }), 'mi-export'));
  await page.settle(20);
  assert.equal(title(), 'Set up export for shop');
  assert.equal(ui('setup-save').disabled, false);
  page.click(ui('setup-save'));
  await page.settle();
  const [url, sent] = page.sent('PUT')[0];
  assert.deepEqual([url, sent.project, sent.issueType, sent.labels], [SETUP, 'SHOP', '1', ['worca']]);
  assert.deepEqual(asked, [['importChanged']], 'the import dialog starts from the saved setup');
  assert.equal(title(), 'Export FEAT-7 to Jira');
  assert.notEqual(state.dialog, null);
});

test('a setup saved after its dialog closed closes nothing and opens nothing', async () => {
  const { state, ui, item, close, names } = rig();
  const hold = held();
  page.answers[`GET ${SETUP}`] = { setup: { ...CONN, trackerProject: 'SHOP', issueType: '1', priority: null, labels: [], criteria: { target: 'description' } },
    trackers: [{ plugin: 'jira-source', sourceId: 'jira', name: 'Jira', profiles: [{ id: 'acme', label: 'acme' }] }] };
  page.answers[`POST ${SETUP}/options`] = { projects: [{ value: 'SHOP', label: 'Shop' }], issueTypes: [{ value: '1', label: 'Story' }], priorities: [], criteriaFields: [] };
  page.answers[`PUT ${SETUP}`] = hold.route;
  page.click(item(feature({}, { hasSetup: false }), 'mi-export'));
  await page.settle(20);
  page.click(ui('setup-save'));
  close();
  state.said.length = 0;
  const opened = state.gen;
  hold.give({});
  await page.settle();
  assert.deepEqual([state.said, state.gen], [[], opened]);
  assert.deepEqual(names(), ['importChanged'], 'the setup is saved all the same');
});

test('a feature that is not Ready gives a reason first, which goes with the preview', async () => {
  const { ui, item, title } = rig();
  page.answers[`POST ${EXPORT}/preview`] = PREVIEW;
  page.click(item(feature({ readiness: { ok: false, checks: [{ key: 'criteria', ok: false, label: 'Criteria', hint: 'none yet' }, { key: 'goal', ok: true, label: 'Goal' }] } }), 'mi-export'));
  assert.equal(title(), 'Export FEAT-7 before it’s Ready?');
  assert.deepEqual([...page.document.querySelectorAll('.req-dlg-fail li')].map((li) => li.textContent), ['Criteria: none yet']);
  assert.equal(ui('export-anyway').disabled, true);
  ui('export-reason').value = ' the board asked ';
  ui('export-reason').dispatchEvent(new page.window.Event('input'));
  page.click(ui('export-anyway'));
  await page.settle();
  assert.deepEqual(page.sent('POST')[0], [`${EXPORT}/preview`, { mode: 'create', reason: 'the board asked' }]);
});

test('Export again: a late answer draws nothing; the choices lead to the comment or a new ticket', async () => {
  const { state, ui, item, title, close } = rig();
  const hold = held();
  page.answers[`POST ${EXPORT}/preview`] = hold.route;
  const linked = feature({}, { link: LINK });
  page.click(item(linked, 'mi-export'));
  close();
  hold.give(AGAIN);
  await page.settle();
  assert.equal(state.refills, 0);
  page.answers[`POST ${EXPORT}/preview`] = (c) => (c.body.mode === 'comment' ? { ...AGAIN, comment: 'What changed' } : AGAIN);
  page.click(ui('mi-export'));
  await page.settle();
  assert.equal(title(), 'Export FEAT-7 again');
  ui('again-comment').checked = true;
  ui('again-comment').dispatchEvent(new page.window.Event('change'));
  page.click(ui('again-continue'));
  await page.settle();
  assert.equal(title(), 'Comment on SHOP-123');
  assert.equal(page.document.querySelector('.req-export-comment').textContent, 'What changed');
  page.answers[`POST ${EXPORT}`] = { action: 'commented', key: 'SHOP-123', feature: linked };
  page.click(ui('comment-add'));
  await page.settle();
  assert.deepEqual(page.sent('POST').at(-1), [EXPORT, { mode: 'comment', previewHash: 'h1' }]);
});

test('a refusal under the "Discard changes?" question stays in the dialog instead of opening Not Ready over it', async () => {
  for (const top of [true, false]) {
    const { state, item, title } = rig();
    state.top = top;
    page.answers[`POST ${EXPORT}/preview`] = { status: 409, body: { error: 'Not ready any more.', failing: ['goal'] } };
    page.answers['GET /api/requirements/7'] = { feature: feature({ readiness: { ok: false, checks: [{ key: 'goal', ok: false, label: 'Goal' }] } }) };
    page.click(item(feature(), 'mi-export'));
    await page.settle(12);
    assert.equal(title(), top ? 'Export FEAT-7 before it’s Ready?' : 'Export FEAT-7 to Jira');
    if (!top) assert.equal(page.$('[role="alert"]').textContent, 'Not ready any more.');
  }
});

test('a ticket that is gone: Forget the link paints the answer and Report back starts on again', async () => {
  const { part, state, ui, item } = rig();
  page.answers[`POST ${EXPORT}/preview`] = { ...AGAIN, gone: true };
  const linked = feature({}, { link: LINK });
  const row = part.reportRow(linked, 'card');
  page.document.body.append(row);
  const report = row.querySelector('input');
  report.checked = false;
  report.dispatchEvent(new page.window.Event('change'));
  assert.equal(part.reportsBack(7), false);
  assert.equal(part.reportsBack(8), true, 'each feature has its own switch');
  page.click(item(linked, 'mi-export'));
  await page.settle();
  const answer = { feature: feature() };
  page.answers[`DELETE ${EXPORT}/link`] = answer;
  page.click(ui('export-forget'));
  await page.settle();
  assert.deepEqual([state.shown, state.dialog, part.reportsBack(7)], [[answer], null, true]);
});

test('the ticket on the page: a chip that links only to a web address, and the history newest first as it came', () => {
  const { part } = rig();
  assert.equal(part.exportChip(feature()), null);
  assert.equal(part.exportChip(feature({}, { link: LINK })).getAttribute('href'), LINK.url);
  assert.equal(part.exportChip(feature({}, { link: { ...LINK, url: 'javascript:alert(1)' } })).tagName, 'SPAN');
  assert.equal(part.historyCard(feature()), null);
  const card = part.historyCard(feature({}, { history: [{ action: 'updated', tracker: 'Jira', key: 'SHOP-1', when: '2 Nov', by: 'Ann' }, { action: 'created', tracker: 'Jira', key: 'SHOP-1', when: '1 Nov' }] }));
  assert.deepEqual([...card.querySelectorAll('li')].map((li) => li.textContent), ['Updated SHOP-1 in Jira · 2 NovAnn', 'Exported to Jira as SHOP-1 · 1 Nov']);
});

const JIRA = [{ plugin: 'jira-source', sourceId: 'jira', name: 'Jira', profiles: [{ id: 'acme', label: 'acme' }] }];
const SAVED = { ...CONN, trackerProject: 'SHOP', issueType: '1', priority: null, labels: [], criteria: { target: 'description' } };
const OPTIONS = { projects: [{ value: 'SHOP', label: 'Shop' }], issueTypes: [{ value: '1', label: 'Story' }, { value: '2', label: 'Bug' }], priorities: [], criteriaFields: [] };
const REFUSED = { status: 502, body: { error: 'no answer' } };
const LINKED = feature({}, { link: LINK });
const toComment = async (r) => {
  page.click(r.item(LINKED, 'mi-export'));
  await page.settle();
  r.ui('again-comment').checked = true;
  r.ui('again-comment').dispatchEvent(new page.window.Event('change'));
  page.click(r.ui('again-continue'));
};

test('an answer or a refusal that comes after its dialog closed changes nothing in it, and asks for nothing more', async () => {
  const cases = {
    'the setup\'s projects': [`POST ${SETUP}/options`, OPTIONS, (r) => page.click(r.item(feature(), 'mi-export-setup'))],
    'the setup\'s projects, refused': [`POST ${SETUP}/options`, REFUSED, (r) => page.click(r.item(feature(), 'mi-export-setup'))],
    'the setup, refused': [`PUT ${SETUP}`, REFUSED, async (r) => { page.click(r.item(feature(), 'mi-export-setup')); await page.settle(20); page.click(r.ui('setup-save')); }],
    'a preview, refused': [`POST ${EXPORT}/preview`, REFUSED, (r) => page.click(r.item(feature(), 'mi-export'))],
    'the preview\'s issue types': [`POST ${SETUP}/options`, OPTIONS, (r) => page.click(r.item(feature(), 'mi-export'))],
    'a send, refused': [`POST ${EXPORT}`, REFUSED, async (r) => { page.click(r.item(feature(), 'mi-export')); await page.settle(); page.click(r.ui('export-go')); }],
    'Export again, refused': [`POST ${EXPORT}/preview`, REFUSED, (r) => page.click(r.item(LINKED, 'mi-export'))],
  };
  for (const [what, [key, answer, open]] of Object.entries(cases)) {
    const r = rig();
    const hold = held();
    Object.assign(page.answers, { [`GET ${SETUP}`]: { setup: SAVED, trackers: JIRA }, [`POST ${SETUP}/options`]: OPTIONS, [`POST ${EXPORT}/preview`]: PREVIEW, [key]: hold.route });
    await open(r);
    await page.settle(12);
    const { card } = r.state.dialog;
    const look = () => [card.querySelector('[role="alert"]').textContent, card.querySelectorAll('option').length, page.calls.length, r.state.refills, r.state.gen];
    r.close();
    const was = look();
    hold.give(answer);
    await page.settle(12);
    assert.deepEqual(look(), was, what);
    page.calls.length = 0;
  }
});

test('a comment that arrives after its dialog closed is not drawn, whatever it says', async () => {
  for (const answer of [{ ...AGAIN, comment: 'What changed' }, REFUSED]) {
    const r = rig();
    const hold = held();
    page.answers[`POST ${EXPORT}/preview`] = (c) => (c.body.mode === 'comment' ? hold.route() : AGAIN);
    await toComment(r);
    const { card } = r.state.dialog;
    r.close();
    const was = card.textContent;
    hold.give(answer);
    await page.settle();
    assert.equal(card.textContent, was);
  }
});

test('while a comment is on its way a second press sends nothing, and the way back waits', async () => {
  const r = rig();
  const hold = held();
  page.answers[`POST ${EXPORT}/preview`] = (c) => (c.body.mode === 'comment' ? { ...AGAIN, comment: 'What changed' } : AGAIN);
  page.answers[`POST ${EXPORT}`] = hold.route;
  await toComment(r);
  await page.settle();
  const add = r.ui('comment-add');
  page.click(add);
  add.dispatchEvent(new page.window.Event('click'));
  page.click(r.ui('export-back'));
  assert.notEqual(r.state.dialog, null);
  hold.give({ action: 'commented', key: 'SHOP-123', feature: LINKED });
  await page.settle();
  assert.deepEqual([page.sent('POST').filter(([url]) => url === EXPORT).length, r.state.dialog], [1, null]);
});

test('of two quick changes only the last preview is drawn, and a connection taken off drops the answer on its way', async () => {
  const r = rig();
  Object.assign(page.answers, { [`POST ${EXPORT}/preview`]: PREVIEW, [`POST ${SETUP}/options`]: OPTIONS, [`GET ${SETUP}`]: { setup: SAVED, trackers: JIRA } });
  page.click(r.item(feature(), 'mi-export'));
  await page.settle();
  const slow = held();
  page.answers[`POST ${EXPORT}/preview`] = (c) => (c.body.issueType === '2' ? slow.route() : { ...PREVIEW, previewHash: 'last' });
  for (const v of ['2', '1']) { r.ui('export-type').value = v; r.ui('export-type').dispatchEvent(new page.window.Event('change')); }
  await page.settle();
  slow.give({ ...PREVIEW, previewHash: 'older' });
  await page.settle();
  page.click(r.ui('export-go'));
  assert.equal(page.sent('POST').at(-1)[1].previewHash, 'last');
  await page.settle();
  r.close();

  page.click(r.item(feature(), 'mi-export-setup'));
  await page.settle(20);
  const projects = held();
  page.answers[`POST ${SETUP}/options`] = projects.route;
  const conn = r.ui('setup-conn');
  conn.dispatchEvent(new page.window.Event('change'));
  conn.value = '';
  conn.dispatchEvent(new page.window.Event('change'));
  const asked = page.calls.length;
  projects.give(OPTIONS);
  await page.settle(12);
  assert.deepEqual([page.calls.length, r.ui('setup-save').disabled], [asked, true]);
});

test('an answer for a feature that is no longer on screen is not painted; a ticket that was found is, and opens Export again', async () => {
  const go = async (key, answer, press, { seq = 7, gone = false, closed = false } = {}) => {
    const r = rig();
    const hold = held();
    Object.assign(page.answers, { [`POST ${EXPORT}/preview`]: gone ? { ...AGAIN, gone: true } : PREVIEW, [`POST ${SETUP}/options`]: OPTIONS, [`POST ${EXPORT}`]: { status: 409, body: { error: 'Found it.', linked: 'SHOP-123' } }, [key]: hold.route });
    page.click(r.item(gone ? LINKED : feature(), 'mi-export'));
    await page.settle();
    page.click(r.ui(press));
    await page.settle();
    r.state.seq = seq;
    if (closed) r.close();
    page.answers[`POST ${EXPORT}/preview`] = AGAIN;
    hold.give(answer);
    await page.settle();
    return [r.state.shown.length, r.title()];
  };
  const forget = [`DELETE ${EXPORT}/link`, { feature: feature() }, 'export-forget'];
  assert.deepEqual([(await go(...forget, { gone: true }))[0], (await go(...forget, { gone: true, seq: 8 }))[0]], [1, 0]);
  const send = [`POST ${EXPORT}`, { action: 'created', key: 'SHOP-124', feature: feature() }, 'export-go'];
  assert.deepEqual([(await go(...send))[0], (await go(...send, { seq: 8 }))[0]], [1, 0]);
  const found = ['GET /api/requirements/7', { feature: LINKED }, 'export-go'];
  assert.deepEqual(await go(...found), [1, 'Export FEAT-7 again']);
  assert.deepEqual(await go(...found, { seq: 8 }), [0, 'Export FEAT-7 again']);
  assert.deepEqual(await go(...found, { closed: true }), [0, null]);
});

test('export setup: a late answer for an earlier pick changes neither the choices on screen nor what Save sends', async () => {
  const option = (value) => ({ value, label: value });
  const cases = [
    { ui: 'setup-conn', picks: ['jira-source|jira|beta', 'jira-source|jira|gamma'], slow: (b) => b.profile === 'beta', late: { projects: [option('BETA')] }, want: ['gamma', 'SHOP', '1', 'high'] },
    { ui: 'setup-project', picks: ['OPS', 'WEB'], slow: (b) => b.project === 'OPS', late: { issueTypes: [option('ops-type')] }, want: ['acme', 'WEB', '1', 'high'] },
    { ui: 'setup-type', picks: ['2', '3'], slow: (b) => b.issueType === '2', late: { priorities: [], criteriaFields: [] }, want: ['acme', 'SHOP', '3', 'high'] },
  ];
  const choices = { projects: ['SHOP', 'OPS', 'WEB'].map(option), issueTypes: ['1', '2', '3'].map(option), priorities: [option('high')], criteriaFields: [] };
  const trackers = [{ ...JIRA[0], profiles: ['acme', 'beta', 'gamma'].map((id) => ({ id, label: id })) }];
  for (const { ui, picks, slow, late, want } of cases) for (const answer of [late, REFUSED]) {
    const r = rig();
    const hold = held();
    Object.assign(page.answers, { [`GET ${SETUP}`]: { setup: { ...SAVED, priority: 'high' }, trackers }, [`PUT ${SETUP}`]: {},
      [`POST ${SETUP}/options`]: (c) => (slow(c.body) ? hold.route() : choices) });
    page.click(r.item(feature(), 'mi-export-setup'));
    await page.settle(12);
    for (const v of picks) { r.ui(ui).value = v; r.ui(ui).dispatchEvent(new page.window.Event('change')); }
    await page.settle(12);
    hold.give(answer);
    await page.settle(12);
    assert.equal(page.$('[role="alert"]').textContent, '', ui);
    page.click(r.ui('setup-save'));
    const { profile, project, issueType, priority } = page.sent('PUT').at(-1)[1];
    assert.deepEqual([profile, project, issueType, priority], want, ui);
    await page.settle();
  }
});

test('a refused send is explained even when the feature cannot be read again, and its dialog can still be closed', async () => {
  const known = feature({ readiness: { ok: true, checks: [{ key: 'goal', ok: true, label: 'The goal is written' }] } });
  const send = async (refusal) => {
    const r = rig();
    Object.assign(page.answers, { [`POST ${EXPORT}/preview`]: PREVIEW, [`POST ${SETUP}/options`]: OPTIONS, 'GET /api/requirements/7': { status: 500, body: { error: 'down' } },
      [`POST ${EXPORT}`]: { status: 409, body: refusal } });
    page.click(r.item(known, 'mi-export'));
    await page.settle();
    page.click(r.ui('export-go'));
    await page.settle();
    return r;
  };
  const notReady = await send({ error: 'Not ready any more.', failing: ['goal'] });
  assert.equal(notReady.title(), 'Export FEAT-7 before it’s Ready?');
  assert.equal(page.$('.req-dlg-fail li').textContent, 'The goal is written');
  const found = await send({ error: 'An earlier export made SHOP-123.', linked: 'SHOP-123' });
  assert.equal(page.$('[role="alert"]').textContent, 'An earlier export made SHOP-123.');
  page.click(found.ui('export-cancel'));
  assert.equal(found.state.dialog, null);
});

test('an export answer that lands after another dialog opened leaves that dialog and its text alone', async () => {
  const r = rig();
  const hold = held();
  page.answers[`POST ${EXPORT}/preview`] = PREVIEW;
  page.answers[`POST ${EXPORT}`] = hold.route;
  page.click(r.item(feature(), 'mi-export'));
  await page.settle();
  page.click(r.ui('export-go'));
  r.close();
  page.click(r.part.exportItems(feature({ readiness: { ok: false, checks: [] } }))[1]);
  r.ui('export-reason').value = 'the board asked';
  hold.give({ action: 'created', key: 'SHOP-124', feature: feature() });
  await page.settle();
  assert.equal(r.title(), 'Export FEAT-7 before it’s Ready?');
  assert.equal(r.ui('export-reason').value, 'the board asked');
});
