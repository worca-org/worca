// The Product brief page on its own (ui/public/requirements/brief-page.mjs), over a stand-in page: what Create, Refresh, an edit and the
// notes send, what a repaint keeps, and that an answer for a brief that is no longer shown paints nothing.
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { usePage } from './helpers/fake-host.mjs';
import { createMenus } from '../ui/public/requirements/parts.mjs';
import { createBriefPage } from '../ui/public/requirements/brief-page.mjs';

const page = usePage({ beforeEach, afterEach });
const SHOP = { scopeType: 'project', scopeKey: 'shop-1' };
const BRIEF = '/api/requirements/brief/project/shop-1';
const body = (over = {}) => ({ brief: null, target: { name: 'shop', branch: 'main', leftOut: [], slow: [] }, notes: { body: 'Shoppers order things.', lookAtCode: true },
  estimate: { costUsd: 1.5, model: { id: 'claude-opus-5-5', label: 'Opus 5.5' } }, usedBy: [], staleness: null, documents: [], ...over });
const made = (over = {}, brief = {}) => body({ usedBy: [{ seq: 2, id: 'FEAT-2' }], brief: { id: 3, status: 'ready', sections: { product: 'An online shop.', users: [{ name: 'Shopper', can: 'orders.' }], terms: [], areas: [] },
  edited: {}, sources: [{ branch: 'main', sha: '3f9c2a1deadbeef00' }], files: ['README.md'], costUsd: 1.42, error: null, madeAt: new Date().toISOString(), ...brief }, ...over });
const CATALOG = { harnesses: [{ name: 'claude', label: 'Claude Code', ready: true, readsRepo: true }], defaults: { claude: { model: 'claude-opus-5-5', effort: 'medium' } }, recommended: {},
  models: [{ id: 'claude-opus-5-5', label: 'Opus 5.5', harnesses: ['claude'], efforts: ['medium'] }] };
const DEFAULT = { choice: { engine: 'claude', model: 'claude-opus-5-5', effort: 'medium' }, fallbackReason: null };

const held = () => { let give; const p = new Promise((r) => { give = r; }); return { route: () => p, give }; };

/** The brief page of the shop over a stand-in page. `state.server` is what a repaint reads. */
function rig(data = body()) {
  page.body('<main id="host"></main>');
  const host = page.$('#host');
  const state = { said: [], failed: [], keys: [], seen: [], routes: [], server: data, reads: 0, gen: 0, dialog: null, menu: null };
  const { menu } = createMenus({ host, openKey: () => state.menu, setOpenKey: (k) => { state.menu = k; } });
  const fail = (err) => state.failed.push(err.message);
  const close = () => { if (!state.dialog) return; state.dialog.remove(); state.dialog = null; state.gen += 1; };
  const part = createBriefPage({
    host, menu, fail, paintHost: (...kids) => host.replaceChildren(...kids.filter(Boolean)), paintOver: (key, draw) => { state.keys.push(key); draw(); },
    route: (to) => state.routes.push(to), say: (text) => { if (text) state.said.push(text); }, act: async (run) => { try { await run(); } catch (err) { fail(err); } },
    repaint: async () => { state.reads += 1; part.paintBrief(state.server); },
    openModal: (card) => { state.gen += 1; state.dialog = card; page.document.body.append(card); }, closeDialog: close, dialogGen: () => state.gen,
    scopeSeen: (seq, id) => state.seen.push([seq, id]), docsCard: () => null,
  });
  part.setBriefShown(SHOP);
  const paint = (d) => part.paintBrief(d);
  paint(data);
  const ui = (key) => page.document.querySelector(`[data-ui="${key}"]`);
  const type = (key, text) => { ui(key).value = text; };
  const press = (key) => ui(key).dispatchEvent(new page.window.Event('click'));   // reaches a disabled button too
  const button = (words) => [...page.document.querySelectorAll('button')].find((b) => b.textContent === words);
  return { part, host, state, paint, close, ui, type, press, button, $: (sel) => page.document.querySelector(sel) };
}

test('Create posts once, and the answer is painted over whatever was being fetched', async () => {
  const { state, ui, press } = rig();
  const hold = held();
  page.answers[`POST ${BRIEF}`] = hold.route;
  press('brief-create');
  assert.equal(ui('brief-create').disabled, true);
  press('brief-create');
  hold.give(body({ brief: { status: 'making' } }));
  await page.settle();
  assert.deepEqual(page.sent('POST'), [[BRIEF, {}]]);
  assert.deepEqual([state.keys, ui('brief-create').textContent, ui('brief-create').disabled], [['brief/project:shop-1'], 'Creating…', true]);
  assert.match(state.said.at(-1), /^Worca is making the brief\./);
});

test('a refused Create says why and can be pressed again', async () => {
  const { state, ui, press } = rig();
  page.answers[`POST ${BRIEF}`] = { status: 409, body: { error: 'busy' } };
  press('brief-create');
  await page.settle();
  assert.deepEqual([state.failed.length, ui('brief-create').disabled, ui('brief-create').textContent], [1, false, 'Create the brief']);
  press('brief-create');
  await page.settle();
  assert.equal(page.sent('POST').length, 2);
});

test('an answer for a brief that is no longer shown paints nothing', async () => {
  const { part, host, state, press } = rig();
  const hold = held();
  page.answers[`POST ${BRIEF}`] = hold.route;
  press('brief-create');
  part.resetBrief();
  part.setBriefShown({ scopeType: 'project', scopeKey: 'other' });
  host.replaceChildren('Another page');
  hold.give(made());
  await page.settle();
  assert.deepEqual([host.textContent, state.keys], ['Another page', []]);
});

test('a brief that ends its make while the page is open is said once', () => {
  const { state, paint } = rig(body({ brief: { status: 'making' } }));
  paint(made());
  paint(made());
  assert.deepEqual(state.said, ['The product brief is ready.']);
  paint(made({}, { status: 'making' }));
  paint(made({}, { error: { message: 'no answer' } }));
  assert.equal(state.said.at(-1), 'The product brief could not be made: no answer');
});

test('the page tells the scope of the features it names, and its links go through the page', () => {
  const { part, state, $ } = rig(made());
  assert.deepEqual(state.seen, [[2, 'project:shop-1']]);
  page.click($('.req-brief-used .req-brief-link'));
  page.click($('.req-back'));
  page.click(part.briefLink('brief/project/shop-1'));
  assert.deepEqual(state.routes, ['feature/2', '', 'brief/project/shop-1']);
  assert.match(part.briefLine(SHOP, 'shop', { madeAt: new Date().toISOString(), lookAtCode: false }).textContent, /^Worca knows shop from its product brief \(made today\), so it starts asking right away\.$/);
});

test('an open section keeps its text, focus and caret across a paint; Save sends it once', async () => {
  const { state, paint, ui, type, button } = rig(made());
  page.click(ui('brief-edit-users'));
  assert.equal(ui('brief-edit-text').value, 'Shopper: orders.');
  assert.equal(page.document.activeElement, ui('brief-edit-text'));
  type('brief-edit-text', 'Shopper: orders and pays.');
  ui('brief-edit-text').setSelectionRange(3, 5);
  paint(made());
  assert.deepEqual([ui('brief-edit-text').value, ui('brief-edit-text').selectionStart, page.document.activeElement === ui('brief-edit-text')], ['Shopper: orders and pays.', 3, true]);
  const hold = held();
  page.answers[`PUT ${BRIEF}/sections/users`] = hold.route;
  page.click(button('Save'));
  page.click(button('Save'));
  hold.give(made({}, { edited: { users: true } }));
  await page.settle();
  assert.deepEqual(page.sent('PUT'), [[`${BRIEF}/sections/users`, { value: 'Shopper: orders and pays.' }]]);
  assert.deepEqual([ui('brief-edit-text'), page.document.activeElement === ui('brief-edit-users'), state.keys.length], [null, true, 1]);
});

test('a refused Save keeps the editor and lets it be sent again; another scope starts with nothing typed', async () => {
  const { part, state, paint, ui, type, button } = rig(made());
  page.click(ui('brief-edit-product'));
  type('brief-edit-text', 'Mine.');
  page.answers[`PUT ${BRIEF}/sections/product`] = { status: 502, body: { error: 'no answer' } };
  for (let i = 0; i < 2; i += 1) { page.click(button('Save')); await page.settle(); }
  assert.deepEqual([page.sent('PUT').length, state.failed.length, ui('brief-edit-text').value], [2, 2, 'Mine.']);
  part.resetBrief();
  paint(made());
  assert.equal(ui('brief-edit-text'), null);
});

test('the notes keep what is typed across a paint, and saving them sends both parts', async () => {
  const { state, paint, ui, type } = rig();
  type('notes-body', 'Shoppers and packers.');
  ui('notes-look').checked = false;
  paint(body());
  assert.deepEqual([ui('notes-body').value, ui('notes-look').checked], ['Shoppers and packers.', false]);
  page.answers['PUT /api/requirements/context/project/shop-1'] = {};
  state.server = body({ notes: { body: 'Shoppers and packers.', lookAtCode: false } });
  page.click(ui('notes-save'));
  await page.settle();
  assert.deepEqual([page.sent('PUT')[0][1], state.said, state.reads], [{ body: 'Shoppers and packers.', lookAtCode: false }, ['Notes saved.'], 1]);
  assert.equal(ui('brief-create').disabled, true, 'code looks are off now');
});

test('Refresh asks who makes it; a dialog opened meanwhile, or another brief, wins', async () => {
  const data = made({ briefDefault: DEFAULT, staleness: { known: true, commits: 3, touching: 0, areas: [], checked: true, sources: [] } });
  const pressed = async (meanwhile) => {
    const models = held();
    page.answers['GET /api/requirements/models'] = models.route;
    const r = rig(data);
    r.press('brief-refresh');
    assert.equal(r.ui('brief-refresh').disabled, true, 'off while the models are asked for');
    meanwhile(r);
    models.give(CATALOG);
    await page.settle();
    return r.state.dialog;
  };
  assert.notEqual(await pressed(() => {}), null);
  assert.equal(await pressed((r) => { r.state.gen += 1; }), null, 'another dialog came and went');
  assert.equal(await pressed((r) => r.part.setBriefShown({ scopeType: 'project', scopeKey: 'other' })), null, 'the brief it was pressed on is not shown any more');
  assert.deepEqual(page.sent('POST').filter(([url]) => url === BRIEF), []);
});

test('without the models Refresh starts at once', async () => {
  const data = made({ briefDefault: DEFAULT, staleness: { known: true, commits: 3, touching: 0, areas: [], checked: true, sources: [] } });
  page.answers[`POST ${BRIEF}`] = made({}, { status: 'making' });
  const { state, press } = rig(data);
  await page.settle();
  press('brief-refresh');
  await page.settle();
  assert.deepEqual([state.dialog, page.sent('POST').length], [null, 1]);
  assert.match(state.said.at(-1), /^Worca is refreshing the brief\./);
});

test('Delete names who loses the brief, asks first, and leaves the focus on Create', async () => {
  const { state, ui } = rig(made({ documents: [{ id: 'd' }] }));
  const asked = [];
  let yes = false;
  page.window.confirm = (text) => { asked.push(text); return yes; };
  page.answers[`DELETE ${BRIEF}`] = body();
  for (yes of [false, true]) { page.click(ui('brief-more')); page.click(ui('mi-brief-delete')); await page.settle(); }
  assert.equal(asked[0], 'Delete the brief? FEAT-2 uses this brief; it goes back to doing its own code look when asked. Its 1 document is deleted too.');
  assert.deepEqual([page.sent('DELETE').length, state.said.at(-1), page.document.activeElement === ui('brief-create')], [1, 'The brief is deleted.', true]);
});

test('the models are asked for once while they are on their way, and Create can be pressed again after an answer', async () => {
  const models = held();
  page.answers['GET /api/requirements/models'] = models.route;
  const { paint, ui, press } = rig();
  paint(body());
  assert.equal(page.calls.length, 1);
  models.give(CATALOG);
  await page.settle();
  page.answers[`POST ${BRIEF}`] = body();
  press('brief-create');
  await page.settle();
  assert.equal(ui('brief-create').disabled, false);
});

test('while a make is on its way Refresh opens nothing; another scope says nothing about the last one\'s make', async () => {
  page.answers['GET /api/requirements/models'] = CATALOG;
  const { part, state, paint, press } = rig(made({ briefDefault: DEFAULT, staleness: { known: true, commits: 3, touching: 0, areas: [], checked: true, sources: [] } }));
  await page.settle();
  press('brief-refresh');
  await page.settle();
  const hold = held();
  page.answers[`POST ${BRIEF}`] = hold.route;
  page.click([...state.dialog.querySelectorAll('.btn-primary')].at(-1));
  assert.equal(page.sent('POST').length, 1);
  press('brief-refresh');
  await page.settle();
  assert.equal(state.dialog, null);
  hold.give(made({}, { status: 'making' }));
  await page.settle();
  state.said.length = 0;
  part.resetBrief();
  part.setBriefShown({ scopeType: 'project', scopeKey: 'other' });
  paint(made());
  assert.deepEqual(state.said, []);
});
