import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { usePage, LOST } from './helpers/fake-host.mjs';
import { createModelMenu } from '../ui/public/chat/model-menu.mjs';
import { UNREACHABLE_DETAIL, UNREACHABLE_READ } from '../ui/public/action-errors.mjs';

const page = usePage({ beforeEach, afterEach });
const OPUS = { id: 'claude-opus-5-5', label: 'Opus 5.5', efforts: ['medium', 'high', 'max'] };
const SONNET = { id: 'claude-sonnet-5-5', label: 'Sonnet 5.5', efforts: ['medium', 'high'] };
const GPT = { id: 'gpt-5.5', label: 'GPT-5.5', efforts: ['low', 'medium'], engine: 'codex' };
const CATALOG = { models: [OPUS, SONNET, GPT], default: { model: SONNET.id, effort: 'medium' }, askEngine: 'claude',
  defaults: { claude: { model: SONNET.id, effort: 'medium' }, codex: { model: GPT.id, effort: 'medium' } } };
const PICK = 'worca-cc.ask.model';

function rig({ stored = null, st: over = {}, ctx = {} } = {}) {
  page.body('<div id="c"><button id="btn"><span id="e"></span><span id="l"></span><span id="f"></span></button></div>');
  const storage = page.window.localStorage;
  if (stored) storage.setItem(PICK, JSON.stringify(stored));
  const make = (tag, cls, text) => { const n = page.document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; };
  const st = { destroyed: false, threadId: null, model: null, picker: null, popover: null, ...over };
  const closePopover = () => { const p = st.popover; st.popover = null; p?.panel.remove(); };
  const { deps, asked, names } = page.deps({
    doc: page.document, win: page.window, fetch: globalThis.fetch, storage, st, make, closePopover, turnBusy: () => false, readStoredThread: () => null,
    openEngineSetup: null, openAddModel: null,
    el: { modelBtnLabel: page.$('#l'), modelBtnEffort: page.$('#f'), modelBtnEngine: page.$('#e') },
    menuItems: (p) => [...p.querySelectorAll('button:not([disabled])')],
    menuItem: (cls, onPick) => { const b = make('button', cls); if (onPick) b.addEventListener('click', onPick); return b; },
    openPopover: ({ panelClass, trigger }) => { closePopover(); const panel = make('div', panelClass); page.$('#c').append(panel); st.popover = { panel, trigger }; return panel; },
    ...ctx,
  });
  const menu = createModelMenu(deps);
  const open = async () => { menu.openModelPopover(page.$('#btn')); await page.settle(); };
  const row = (sel, text) => { const b = [...(st.popover?.panel.querySelectorAll(sel) ?? [])].find((n) => n.textContent.includes(text)); assert.ok(b, `no ${sel} ${text}`); return b; };
  return { menu, st, asked, names, storage, open, row, press: (sel, text) => page.click(row(sel, text)), saved: () => JSON.parse(storage.getItem(PICK)) };
}
const codexChat = { thread: () => ({ engine: 'codex' }), messages: () => [{ role: 'assistant', model: GPT.id }] };
const inCodex = (over = {}) => {
  const r = rig({ st: { threadId: 'ask_1', model: codexChat }, ...over });
  r.menu.applyThreadPick({ model: GPT.id, effort: 'medium' });
  return r;
};
const toOpus = async (r) => { await r.open(); r.press('[data-ask-engine-group]', 'Claude'); r.press('.ask-model-item', 'Opus'); await page.settle(); };
const PLAN = { from: 'codex', to: 'claude', model: OPUS.id, effort: 'high', transcript: { droppedTurns: 0 } };
const switchTo = (call) => (call.body.dryRun ? PLAN : { message: { id: 'm9' }, engineSwitch: { engine: 'claude', model: OPUS.id, effort: 'high' }, thread: {} });

test('a new chat starts on the stored pick, else on the server’s default; a stored effort alone keeps the default model', async () => {
  page.answers['GET /api/ask/models'] = CATALOG;
  const start = async (stored) => { page.window.localStorage.clear(); const r = rig({ stored }); const cold = { ...r.st.picker }; r.menu.ensureFirstOpen(); await page.settle(); return [cold, r.st.picker, r.storage.getItem(PICK) === (stored && JSON.stringify(stored))]; };
  assert.deepEqual(await start(null), [{ model: OPUS.id, effort: 'high' }, { model: SONNET.id, effort: 'medium' }, true], 'nothing is stored for a default');
  assert.deepEqual(await start({ model: OPUS.id, effort: 'max' }), [{ model: OPUS.id, effort: 'max' }, { model: OPUS.id, effort: 'max' }, true]);
  assert.deepEqual(await start({ model: null, effort: 'high' }), [{ model: OPUS.id, effort: 'high' }, { model: SONNET.id, effort: 'high' }, true]);
  assert.deepEqual(await start({ model: GPT.id, effort: 'low' }), [{ model: GPT.id, effort: 'low' }, { model: SONNET.id, effort: 'medium' }, true], 'a pick of the other engine waits for its engine');
  assert.deepEqual((await start({ model: 'gone', effort: 'max' }))[1], { model: SONNET.id, effort: 'medium' });
  page.window.localStorage.clear(); const other = { model: GPT.id, effort: 'low' }; const r = rig({ stored: other });
  r.menu.ensureFirstOpen(); await page.settle(); await r.open(); r.press('.ask-effort-row', 'Effort'); r.press('.ask-effort-item', 'high');
  assert.deepEqual([r.st.picker, r.saved()], [{ model: SONNET.id, effort: 'high' }, other], 'an effort alone does not write over the other engine’s pair');
});

test('the first open reads the models once, and the last chat only where the address names none', async () => {
  page.answers['GET /api/ask/models'] = CATALOG;
  const r = rig({ ctx: { readStoredThread: () => 'ask_7' } });
  r.menu.ensureFirstOpen(); r.menu.ensureFirstOpen();
  await page.settle();
  assert.deepEqual([page.calls.length, r.asked.filter((a) => a[0] === 'switchThread')], [1, [['switchThread', 'ask_7']]]);
  const named = rig({ ctx: { readStoredThread: () => 'ask_7' } });
  named.menu.ensureFirstOpen({ restore: false });
  assert.equal(named.names().includes('switchThread'), false);
});

test('a pick is the browser’s, the engine’s and the open chat’s; a chat’s own model is none of the browser’s', async () => {
  page.answers['GET /api/ask/models'] = CATALOG; page.answers['PATCH /api/ask/threads/ask_1'] = { thread: {} };
  const r = rig();
  await r.open(); r.press('.ask-model-item', 'Opus');
  assert.deepEqual([r.saved(), r.st.popover, page.$('#l').textContent, page.sent('PATCH')], [{ model: OPUS.id, effort: 'medium' }, null, 'Opus 5.5', []]);
  assert.ok(r.names().includes('scheduleMcpRefresh') && r.names().includes('focusComposer'));
  r.st.threadId = 'ask_1';
  r.menu.applyThreadPick({ model: SONNET.id, effort: 'high' });
  assert.deepEqual([page.$('#l').textContent, r.saved().model], ['Sonnet 5.5', OPUS.id]);
  await r.open(); r.press('.ask-effort-row', 'Effort'); r.press('.ask-effort-item', 'medium');
  await page.settle();
  assert.deepEqual([r.saved(), page.sent('PATCH')], [{ model: OPUS.id, effort: 'medium' }, [['/api/ask/threads/ask_1', { model: SONNET.id, effort: 'medium' }]]]);
  r.menu.restoreBrowserPick();
  assert.deepEqual(r.st.picker, { model: OPUS.id, effort: 'medium' });
  r.menu.applyThreadPick({ model: null });
  assert.deepEqual(r.st.picker, { model: OPUS.id, effort: 'medium' }, 'a chat with no model of its own takes the browser’s');
});

test('a browser that cannot store the pick still shows it, closes the menu and saves it to the open chat', async () => {
  page.answers['GET /api/ask/models'] = CATALOG; page.answers['PATCH /api/ask/threads/ask_1'] = { thread: {} };
  const r = rig({ st: { threadId: 'ask_1' }, ctx: { storage: { getItem: () => null, setItem() { throw new Error('QuotaExceededError'); } } } });
  await r.open(); r.press('.ask-model-item', 'Opus');
  await page.settle();
  assert.deepEqual([page.$('#l').textContent, r.st.popover, page.sent('PATCH')], ['Opus 5.5', null, [['/api/ask/threads/ask_1', { model: OPUS.id, effort: 'medium' }]]]);
});

test('models that land after their menu closed do not paint it; the effort list repaints only when they changed it', async () => {
  const waiting = []; page.answers['GET /api/ask/models'] = () => new Promise((ok) => { waiting.push(ok); });
  const r = rig();
  await r.open(); const first = r.st.popover.panel; const before = first.innerHTML;
  r.st.popover = null;
  waiting[0](CATALOG); await page.settle();
  assert.equal(first.innerHTML, before);
  page.answers['GET /api/ask/models'] = LOST; r.menu.openModelPopover(page.$('#btn')); const row = r.row('.ask-model-item', 'Opus'); await page.settle();
  assert.equal(r.row('.ask-model-item', 'Opus'), row, 'no newer list came: the rows stay');
  page.answers['GET /api/ask/models'] = () => new Promise((ok) => { waiting.push(ok); });
  await r.open(); r.press('.ask-effort-row', 'Effort');
  const kept = r.row('.ask-effort-item', 'medium');
  waiting[1](CATALOG); await page.settle();
  assert.equal(r.row('.ask-effort-item', 'medium'), kept, 'the same efforts: the focus is not moved');
  await r.open(); r.press('.ask-effort-row', 'Effort');
  waiting[2]({ ...CATALOG, models: [OPUS, GPT], default: { model: OPUS.id, effort: 'high' } }); await page.settle();
  assert.ok(r.row('.ask-effort-item', 'max'), 'the model left the catalog: the efforts are the new one’s');
});

test('another engine: a preview, a question, then the switch, and the frames of it at once', async () => {
  page.answers['GET /api/ask/models'] = CATALOG; page.answers['POST /api/ask/threads/ask_1/engine'] = switchTo;
  const titles = [];
  const r = inCodex({ ctx: { confirm: async (o) => { titles.push(o.title); return true; } } });
  await toOpus(r);
  assert.deepEqual([titles, page.sent('POST').map((p) => [p[1].model, !!p[1].dryRun])], [['Switch this chat to Claude Code?'], [[OPUS.id, true], [OPUS.id, false]]]);
  assert.deepEqual(r.asked.filter((a) => a[0] === 'pushServerFrame').map((a) => [a[1].type, a[1].threadId]), [['ask-message', 'ask_1'], ['ask-engine', 'ask_1']]);
  r.menu.applyEnginePick({ threadId: 'ask_2', model: SONNET.id, effort: 'high' });
  assert.equal(r.st.picker.model, GPT.id, 'another chat’s switch');
  r.menu.applyEnginePick({ threadId: 'ask_1', model: OPUS.id, effort: 'high' });
  assert.deepEqual([r.st.picker, r.storage.getItem(PICK)], [{ model: OPUS.id, effort: 'high' }, null]);
});

test('a switch whose chat was left stops there: after the preview nothing is asked, after the question nothing is sent', async () => {
  page.answers['GET /api/ask/models'] = CATALOG;
  let answer; let confirms = 0;
  page.answers['POST /api/ask/threads/ask_1/engine'] = () => new Promise((ok) => { answer = ok; });
  const r = inCodex({ ctx: { confirm: async () => { confirms += 1; return true; } } });
  await toOpus(r);
  r.st.threadId = 'ask_2';
  answer(PLAN); await page.settle();
  assert.deepEqual([confirms, page.sent('POST').length], [0, 1]);
  page.answers['POST /api/ask/threads/ask_1/engine'] = switchTo;
  for (const leave of [(st) => { st.threadId = 'ask_2'; }, (st) => { st.destroyed = true; }]) {
    page.calls.length = 0;
    const q = inCodex({ ctx: { confirm: async () => { leave(q.st); return true; } } });
    await toOpus(q);
    assert.deepEqual([page.sent('POST').map((p) => !!p[1].dryRun), q.names().includes('pushServerFrame')], [[true], false]);
  }
});

test('a reply that began while the question was open keeps the chat where it is, and the page says why', async () => {
  page.answers['GET /api/ask/models'] = CATALOG; page.answers['POST /api/ask/threads/ask_1/engine'] = switchTo;
  let busy = false; const r = inCodex({ ctx: { turnBusy: () => busy, confirm: async () => { busy = true; return true; } } });
  await toOpus(r);
  assert.deepEqual([page.sent('POST').map((p) => !!p[1].dryRun), r.names().includes('pushServerFrame')], [[true], false]);
  assert.match(page.$('#toasts .toast').textContent, /A reply is running/);
});

test('one switch at a time; a refused or a lost one says so and can be tried again', async () => {
  page.answers['GET /api/ask/models'] = CATALOG;
  let answer; page.answers['POST /api/ask/threads/ask_1/engine'] = () => new Promise((ok) => { answer = ok; });
  const r = inCodex();
  await toOpus(r);
  await r.open(); r.press('[data-ask-engine-group]', 'Claude');
  assert.equal(r.row('.ask-model-item', 'Opus').disabled, true, 'the rows wait while one is out');
  r.press('.ask-model-item', 'Opus');
  await page.settle();
  assert.equal(page.sent('POST').length, 1);
  answer({ status: 409, body: { error: 'Codex is busy' } }); await page.settle();
  page.answers['POST /api/ask/threads/ask_1/engine'] = LOST;
  await toOpus(r);
  assert.equal(page.sent('POST').length, 2, 'the refusal freed it');
  const toast = page.$('#toasts .toast');
  assert.match(toast.textContent, /Could not switch this chat to Claude/, 'the preview was lost: nothing had been asked to move');
  assert.ok(toast.textContent.includes(UNREACHABLE_READ));
  assert.equal(toast.dataset.subject, 'chat:ask_1');
  page.answers['POST /api/ask/threads/ask_1/engine'] = (call) => (call.body.dryRun ? PLAN : LOST);
  page.$('#toasts').replaceChildren();
  await toOpus(inCodex({ ctx: { confirm: async () => true } }));
  const said = page.$('#toasts .toast').textContent;
  assert.match(said, /This chat may not have moved to Claude/, 'the switch itself was lost: it may have happened');
  assert.ok(said.includes(UNREACHABLE_DETAIL));
});

test('a model just added becomes the pick when its engine can run it, unless the page is gone by then', async () => {
  page.answers['GET /api/ask/models'] = CATALOG;
  const r = rig();
  assert.deepEqual([await r.menu.pickAddedModel([], 'claude'), await r.menu.pickAddedModel(['nope'], 'claude'), await r.menu.pickAddedModel([GPT.id], 'claude')], [false, false, false]);
  assert.equal(await r.menu.pickAddedModel(['CLAUDE-OPUS-5-5'], 'claude'), true);
  assert.equal(r.st.picker.model, OPUS.id);
  let answer; page.answers['GET /api/ask/models'] = () => new Promise((ok) => { answer = ok; });
  const late = r.menu.pickAddedModel([SONNET.id], 'claude');
  await page.settle();
  r.st.destroyed = true;
  answer(CATALOG);
  assert.deepEqual([await late, r.st.picker.model], [false, OPUS.id]);
  page.answers['GET /api/ask/models'] = CATALOG; page.calls.length = 0;
  assert.deepEqual([await r.menu.pickAddedModel([SONNET.id], 'claude'), page.calls], [false, []]);
});
