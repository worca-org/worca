import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { held, usePage, LOST } from './helpers/fake-host.mjs';
import { checkRows } from './helpers/rows.mjs';
import { readIndexHtml } from '../src/core/read-index-html.mjs';
import { createAgentsView } from '../ui/public/workflows/agents-page.mjs';

const page = usePage({ beforeEach, afterEach });
const $ = (sel) => page.$(sel);
const SHEET = new JSDOM(readIndexHtml()).window.document.getElementById('wfv-sheet').outerHTML;
const toasts = () => [...page.document.querySelectorAll('.toast')].map((t) => t.textContent);

const AGENTS = [
  { key: 'planner', displayName: 'Plan', origin: 'builtin', runnerType: 'producer', inputs: [], outputs: [{ id: 'plan', type: 'md', filename: 'plan.md' }] },
  { key: 'docsWriter', displayName: 'Docs Writer', origin: 'user', runnerType: 'producer', inputs: [], outputs: [{ id: 'notes', type: 'md', filename: 'notes.md' }] },
];
const DRAFT = { meta: { key: 'notes', displayName: 'Notes', description: 'Writes notes.', runnerType: 'producer', outputs: [{ id: 'notes', type: 'md', filename: 'n.md' }] }, markdown: '# Notes' };

function rig(known = {}) {
  page.body(SHEET);
  Object.assign(page.answers, { 'GET /api/agents': { agents: AGENTS, mockWriterRoles: ['reviewer'] }, 'GET /api/agent-icons': { icons: [] },
    'GET /api/agents/docsWriter': { meta: AGENTS[1], markdown: '# Docs' }, 'GET /api/agents/planner': { meta: AGENTS[0], markdown: '# Plan' } });
  const host = { agentsList: $('#agents-list'), agentsMsg: $('#agents-msg') };
  for (const n of page.document.querySelectorAll('[id^="agw-"]')) host[n.id.replace(/-(\w)/g, (_, c) => c.toUpperCase())] = n;
  Object.assign(host, { agwOwnToggle: $('#agw-own-md-toggle'), agwOwnPane: $('#agw-own-md-pane'), agwStep1Hint: $('#agw-step1-hint') });
  const sent = [];
  const state = { ws: { send: (s) => sent.push(JSON.parse(s)) }, wsReady: true };
  const { deps, asked, names } = page.deps({ state, wfvSheet: 'agent', wfvEls: () => ({ sheetTitle: $('#wfv-sheet-title') }),
    claudeSignedOutHints: new Map(), wfvPendingDraft: { agent: null }, gvLoadAgents: async () => {}, confirmModal: async () => true, ...known });
  const view = createAgentsView({ host, deps });
  view.wire();
  return { view, sent, asked, names };
}
const card = () => $('#agents-list .agent-card');
const type = (sel, value) => { const n = $(sel); n.value = value; n.dispatchEvent(new page.window.Event('input', { bubbles: true })); };
const step = () => [1, 2, 3].filter((n) => !$(`#agw-step-${n}`).classList.contains('hidden'));

test('the agent sheet knows its agent and its unsaved work until it is left', async () => {
  const { view } = rig();
  const listening = page.listeners(page.document);
  await view.openAgentSheet('docsWriter', { edit: true });
  assert.deepEqual([view.agentSheetKey, view.hasAgent('docsWriter'), view.hasAgent('nobody')], ['docsWriter', true, false]);
  assert.equal($('#wfv-sheet-title').textContent, 'Docs Writer');
  assert.equal(view.agentSheetDirty(), false, 'as painted, nothing is unsaved');
  type('.agent-f-name', 'Docs Editor');
  assert.equal(view.agentSheetDirty(), true);
  const one = listening();
  assert.ok(one > 0);
  await view.openAgentSheet('docsWriter', { edit: true });
  assert.equal(listening(), one, 'an editor opened over another replaces it');
  view.leaveAgentSheet();
  assert.deepEqual([view.agentSheetKey, listening()], ['', 0]);
});

test('Save sends the edited agent once and goes back to the canvas; a sheet that moved on stays where it is', async () => {
  const { view, names } = rig();
  await view.openAgentSheet('docsWriter', { edit: true });
  type('.agent-f-name', 'Docs Editor');
  page.answers['PUT /api/agents/docsWriter'] = { meta: AGENTS[1] };
  page.click(card().querySelector('.agent-edit-save'));
  await page.settle();
  assert.deepEqual(page.sent('PUT').map(([url, body]) => [url, body.meta.displayName, body.markdown]), [['/api/agents/docsWriter', 'Docs Editor', '# Docs']]);
  assert.deepEqual(names().filter((n) => /invalidate|GoCanvas/.test(n)), ['invalidateAgentCaches', 'wfvGoCanvas']);

  await view.openAgentSheet('docsWriter', { edit: true });
  page.answers['PUT /api/agents/docsWriter'] = () => { view.leaveAgentSheet(); return { meta: AGENTS[1] }; };
  page.click(card().querySelector('.agent-edit-save'));
  await page.settle();
  assert.equal(names().filter((n) => n === 'wfvGoCanvas').length, 1, 'the sheet was left during the save');
});

test('Delete asks first; a yes deletes the card\'s own agent and forgets it', async () => {
  let answer = false;
  const questions = [];
  const { view } = rig({ confirmModal: async (q) => { questions.push(q.message); return answer; } });
  await view.openAgentSheet('docsWriter');
  page.answers['DELETE /api/agents/docsWriter'] = { ok: true };
  page.click(card().querySelector('.agent-delete'));
  await page.settle();
  assert.match(questions[0], /^Delete agent "Docs Writer"\?/);
  assert.deepEqual([page.sent('DELETE'), view.hasAgent('docsWriter')], [[], true], 'a no deletes nothing');
  answer = true;
  page.click(card().querySelector('.agent-delete'));
  await page.settle();
  assert.deepEqual(page.sent('DELETE').map(([url]) => url), ['/api/agents/docsWriter']);
  assert.equal(view.hasAgent('docsWriter'), false);
  assert.equal(page.window.location.hash, '#workflows/agents');
});

test('the wizard says what closing it loses at each step, and leaving it stops a running generation', async () => {
  const { view, sent } = rig();
  await view.enterAgentWizard();
  assert.deepEqual([step(), view.agentWizardLoss()], [[1], '']);
  type('#agw-name', 'Notes'); type('#agw-purpose', 'Writes notes.');
  page.answers['POST /api/agents/generate'] = { genId: 'g1' };
  page.click($('#agw-start'));
  await page.settle();
  assert.deepEqual([step(), sent], [[2], [{ type: 'subscribe', genId: 'g1' }]]);
  assert.match(view.agentWizardLoss(), /still being generated/);
  view.onAgentGenEvent({ type: 'agentgen-done', genId: 'someone-else', draft: DRAFT });
  assert.deepEqual(step(), [2], 'another generation\'s draft is not ours');
  view.onAgentGenEvent({ type: 'agentgen-done', genId: 'g1', draft: DRAFT });
  assert.deepEqual([step(), $('#agw-step-3 .agent-f-name').value], [[3], 'Notes']);
  assert.match(view.agentWizardLoss(), /not saved yet/);

  view.leaveAgentWizard();
  assert.deepEqual(page.sent('POST').at(-1), ['/api/agents/generate/stop', { genId: 'g1' }]);
  assert.deepEqual(sent.at(-1), { type: 'unsubscribe', genId: 'g1' });
  assert.equal(view.agentWizardLoss(), '');
  await view.enterAgentWizard();
  assert.deepEqual(step(), [1], 'the next entry starts over');
});

test('a chat\'s draft opens at step 3, is only lost once it is edited, and is saved under the chat\'s key', async () => {
  const { view, asked } = rig();
  await view.enterAgentWizard({ draft: DRAFT });
  assert.deepEqual([step(), view.agentWizardLoss()], [[3], '']);
  type('#agw-step-3 .agent-f-name', 'Better Notes');
  assert.match(view.agentWizardLoss(), /Your changes to this draft/);
  const [lost, letGo] = held(LOST);
  page.answers['POST /api/agents'] = lost;
  const form = $('#agw-step-3 .agent-form');
  page.click($('#agw-save'));
  assert.equal(form.inert, true, 'the new agent will close the form: it takes no text until the answer');
  letGo();
  await page.settle();
  assert.equal(form.inert, false);
  assert.ok($('#agw-msg').textContent, 'a save nobody answered keeps the step and says so');
  assert.deepEqual([step(), $('#agw-save').disabled], [[3], false]);
  page.answers['POST /api/agents'] = { status: 201, body: { meta: { key: 'notes' } } };
  page.click($('#agw-save'));
  await page.settle();
  assert.deepEqual(page.sent('POST').map(([, body]) => [body.meta.key, body.meta.displayName]), [['notes', 'Better Notes'], ['notes', 'Better Notes']]);
  assert.ok(toasts().some((t) => t.includes('Agent "notes" created')));
  assert.deepEqual(asked.filter(([name]) => name === 'wfvLibrary.highlight'), [['wfvLibrary.highlight', 'agent', 'notes']], 'the Library points at the new agent');
});

test('entering the wizard again keeps a chat\'s draft on its review step, with what was typed into it', async () => {
  const { view } = rig();
  await view.enterAgentWizard({ draft: DRAFT });
  type('#agw-step-3 .agent-f-name', 'Typed by hand');
  await view.enterAgentWizard();
  assert.deepEqual([step(), $('#agw-step-3 .agent-f-name').value], [[3], 'Typed by hand']);
});

test('Regenerate on a chat\'s draft asks for an agent with the name and the purpose of that draft', async () => {
  const { view } = rig();
  await view.enterAgentWizard({ draft: DRAFT });
  page.answers['POST /api/agents/generate'] = { genId: 'g1' };
  page.click($('#agw-regen'));
  await page.settle();
  assert.deepEqual(page.sent('POST').map(([url, body]) => [url, body.name, body.purpose]), [['/api/agents/generate', 'Notes', 'Writes notes.']]);
});

test('the wizard does not save an agent while two of its forms share an id: it names the id instead', async () => {
  const { view } = rig();
  await view.enterAgentWizard({ draft: { ...DRAFT, meta: { ...DRAFT.meta, ask: { forms: { 'pick-one': { version: 1, title: 'Pick one' } } } } } });
  page.click($('#agw-step-3 .afm-add'));
  [...page.document.querySelectorAll('#agw-step-3 .afm-id')].at(-1).value = 'pick-one';
  page.click($('#agw-save'));
  await page.settle();
  assert.deepEqual(page.sent('POST'), []);
  assert.equal($('#agw-msg').textContent, 'duplicate form id "pick-one"');
});

const OTHER = { key: 'tester', displayName: 'Tester', origin: 'user', runnerType: 'producer', inputs: [], outputs: [{ id: 'log', type: 'md', filename: 'log.md' }] };
async function editOther(view) {
  await view.openAgentSheet('tester', { edit: true });
  type('.agent-f-name', 'Typed by hand');
}
const typedName = () => $('#agents-list .agent-edit-pane .agent-f-name')?.value;

test('an answer to another agent\'s Save, Delete or Duplicate leaves the open editor, its text and the page alone', async () => {
  await checkRows([
    { name: 'Save', answer: 'PUT /api/agents/docsWriter', body: { meta: AGENTS[1] }, edit: true, press: '.agent-edit-save', toast: /saved/i },
    { name: 'Delete', answer: 'DELETE /api/agents/docsWriter', body: { ok: true }, press: '.agent-delete', toast: /Agent deleted/ },
    { name: 'Duplicate', answer: 'POST /api/agents', body: { status: 201, body: { meta: { key: 'docsWriterCopy' } } }, press: '.agent-duplicate', toast: /Duplicated as/ },
  ].map(({ name, answer, body, edit = false, press, toast }) => ({ name, run: async () => {
    const { view, names } = rig();
    page.answers['GET /api/agents'] = { agents: [...AGENTS, OTHER], mockWriterRoles: ['reviewer'] };
    page.answers['GET /api/agents/tester'] = { meta: OTHER, markdown: '# Tests' };
    const [late, release] = held(body);
    page.answers[answer] = late;
    await view.openAgentSheet('docsWriter', { edit });
    page.click(card().querySelector(press));
    await page.settle();
    page.window.location.hash = 'workflows/agents/tester/edit';
    await editOther(view);
    release();
    await page.settle();
    assert.equal(typedName(), 'Typed by hand');
    assert.equal(page.window.location.hash, '#workflows/agents/tester/edit');
    assert.equal(names().includes('wfvGoCanvas'), false);
    assert.ok(toasts().some((t) => toast.test(t)), `the answer is still said: ${toasts()}`);
  } })));
});

test('an editor opened on a slow read: a second Edit, or a list that comes after the person moved on, takes no text away', async () => {
  const { view } = rig();
  await view.openAgentSheet('docsWriter');
  const [slow, release] = held({ meta: AGENTS[1], markdown: '# Docs' });
  page.answers['GET /api/agents/docsWriter'] = slow;
  page.click(card().querySelector('.agent-edit'));
  page.answers['GET /api/agents/docsWriter'] = { meta: AGENTS[1], markdown: '# Docs' };
  page.click(card().querySelector('.agent-edit'));
  await page.settle();
  type('.agent-f-name', 'Typed by hand');
  release();
  await page.settle();
  assert.equal(typedName(), 'Typed by hand', 'the slower answer of the first press');

  const [list, releaseList] = held({ agents: AGENTS, mockWriterRoles: ['reviewer'] });
  page.answers['GET /api/agents'] = list;
  const unknown = view.openAgentSheet('gone', { edit: true });
  await view.openAgentSheet('docsWriter', { edit: true });
  type('.agent-f-name', 'Typed again');
  releaseList();
  await unknown;
  assert.equal(typedName(), 'Typed again', 'the list asked for by an address left since');

  view.leaveAgentSheet();
  const [read, releaseRead] = held({ meta: AGENTS[1], markdown: '# Docs' });
  await view.openAgentSheet('docsWriter');
  page.answers['GET /api/agents/docsWriter'] = read;
  page.click(card().querySelector('.agent-edit'));
  view.leaveAgentSheet();
  releaseRead();
  await page.settle();
  assert.equal(typedName(), undefined, 'the sheet was left: no editor opens in it');
});

test('a Save answered after its sheet was left: a refusal is said in a toast; the agent opened anew shows what was saved', async () => {
  const { view, names } = rig();
  const save = async (body, then) => {
    const [late, release] = held(body);
    await view.openAgentSheet('docsWriter', { edit: true });
    page.answers['PUT /api/agents/docsWriter'] = late;
    page.click(card().querySelector('.agent-edit-save'));
    await page.settle();
    view.leaveAgentSheet();
    await then?.();
    release();
    await page.settle();
  };
  await save({ status: 409, body: { error: 'someone else changed it' } });
  assert.match(toasts().at(-1), /Not saved.*Docs Writer.*someone else changed it/);
  await save({ meta: AGENTS[1] }, async () => {
    await view.openAgentSheet('docsWriter');
    page.answers['GET /api/agents'] = { agents: [AGENTS[0], { ...AGENTS[1], displayName: 'Docs Editor' }], mockWriterRoles: [] };
  });
  assert.match(card().textContent, /Docs Editor/);
  const [read, readDone] = held({ meta: { ...AGENTS[1], displayName: 'Docs Editor' }, markdown: '# Docs' });
  let editing;
  await save({ meta: AGENTS[1] }, async () => {
    page.answers['GET /api/agents/docsWriter'] = read;
    editing = view.openAgentSheet('docsWriter', { edit: true });
    await page.settle();
  });
  readDone();
  await editing;
  await page.settle();
  assert.equal(card().querySelector('.agent-edit-pane').hidden, false, 'an Edit still on its way opens all the same');
  assert.equal(names().includes('wfvGoCanvas'), false);
});

test('an agent and its own Save: opened again meanwhile it shows what was saved, and text typed since the press stays unsaved', async () => {
  const rigged = () => {
    const { view } = rig();
    let disk = { meta: AGENTS[1], markdown: '# Docs' };
    page.answers['GET /api/agents/docsWriter'] = () => disk;
    page.answers['GET /api/agents'] = () => ({ agents: [AGENTS[0], disk.meta], mockWriterRoles: ['reviewer'] });
    const [late, release] = held({ meta: AGENTS[1] });
    const put = async () => { const answer = await late(); const { meta, markdown } = page.sent('PUT').at(-1)[1]; if (!answer.body?.error) disk = { meta: { ...AGENTS[1], ...meta }, markdown }; return answer; };
    page.answers['PUT /api/agents/docsWriter'] = put;
    return { view, release, name: () => disk.meta.displayName };
  };
  const save = async () => { page.click(card().querySelector('.agent-edit-save')); await page.settle(); };
  await checkRows([
    { name: 'opened again, nothing typed', run: async () => {
      const { view, release, name } = rigged();
      await view.openAgentSheet('docsWriter', { edit: true });
      type('.agent-f-name', 'Docs Editor');
      await save();
      view.leaveAgentSheet();
      const again = view.openAgentSheet('docsWriter', { edit: true });
      await page.settle();
      assert.equal(card().querySelector('.agent-edit-pane:not([hidden]) .agent-f-name'), null, 'no editor with the old text to type in');
      release();
      await again;
      await page.settle();
      assert.deepEqual([typedName(), view.agentSheetDirty()], ['Docs Editor', false]);
      await save();
      assert.equal(name(), 'Docs Editor', 'the next Save brings no old name back');
    } },
    ...[['the editor opened again before the list came, and typed in', async ({ view }) => { page.click(card().querySelector('.agent-edit')); await page.settle(); assert.equal(view.agentSheetDirty(), false); }],
      ['the sheet opened anew before the list came, and typed in', async ({ view }) => { view.leaveAgentSheet(); await view.openAgentSheet('docsWriter', { edit: true }); }]]
      .map(([name, again]) => ({ name, run: async () => {
        const { view, release } = rigged();
        await view.openAgentSheet('docsWriter', { edit: true });
        type('.agent-f-name', 'Docs Editor');
        const [list, showList] = held(() => ({ agents: AGENTS, mockWriterRoles: ['reviewer'] }));
        page.answers['GET /api/agents'] = list;
        await save();
        release();
        await page.settle();
        await again({ view });
        type('.agent-f-name', 'Typed since');
        showList();
        await page.settle();
        assert.equal(typedName(), 'Typed since');
        assert.equal(card().querySelector('.agent-edit-pane').hidden, false);
      } })),
    { name: 'another agent opened before the list came', run: async () => {
      const { view, release } = rigged();
      await view.openAgentSheet('docsWriter', { edit: true });
      type('.agent-f-name', 'Docs Editor');
      const [list, showList] = held(() => ({ agents: AGENTS, mockWriterRoles: ['reviewer'] }));
      page.answers['GET /api/agents'] = list;
      await save();
      release();
      await page.settle();
      view.leaveAgentSheet();
      await view.openAgentSheet('planner');
      showList();
      await page.settle();
      assert.deepEqual([view.agentSheetKey, card().dataset.agentKey], ['planner', 'planner']);
    } },
    { name: 'the same editor, typed since', run: async () => {
      const { view, release, name } = rigged();
      await view.openAgentSheet('docsWriter', { edit: true });
      type('.agent-f-name', 'Docs Editor');
      await save();
      type('.agent-f-name', 'Typed since');
      release();
      await page.settle();
      assert.deepEqual([name(), typedName(), view.agentSheetDirty()], ['Docs Editor', 'Typed since', true]);
      assert.equal(card().querySelector('.agent-edit-pane').hidden, false);
      type('.agent-f-name', 'Docs Editor');
      assert.equal(view.agentSheetDirty(), false, 'what was sent counts as saved');
    } },
  ]);
});

test('the wizard: a save answered after it was left closes nothing; a chat\'s draft is not replaced by a generation still running', async () => {
  const { view } = rig();
  await view.enterAgentWizard({ draft: DRAFT });
  const [late, release] = held({ status: 201, body: { meta: { key: 'notes' } } });
  page.answers['POST /api/agents'] = late;
  page.click($('#agw-save'));
  await page.settle();
  view.leaveAgentWizard();
  page.window.location.hash = 'workflows/agents/new';
  await view.enterAgentWizard({ draft: { ...DRAFT, meta: { ...DRAFT.meta, key: 'other', displayName: 'Other' } } });
  assert.equal($('#agw-step-3 .agent-form').inert, false, 'only the draft being saved waits');
  type('#agw-step-3 .agent-f-name', 'Typed by hand');
  release();
  await page.settle();
  assert.deepEqual([step(), $('#agw-step-3 .agent-f-name').value, page.window.location.hash], [[3], 'Typed by hand', '#workflows/agents/new']);

  view.leaveAgentWizard();
  await view.enterAgentWizard();
  type('#agw-name', 'Slow'); type('#agw-purpose', 'Takes long.');
  page.answers['POST /api/agents/generate'] = { genId: 'g9' };
  page.click($('#agw-start'));
  await page.settle();
  await view.enterAgentWizard({ draft: DRAFT });
  type('#agw-step-3 .agent-f-name', 'Typed by hand');
  view.onAgentGenEvent({ type: 'agentgen-done', genId: 'g9', draft: { ...DRAFT, meta: { ...DRAFT.meta, displayName: 'Slow' } } });
  assert.equal($('#agw-step-3 .agent-f-name').value, 'Typed by hand');

  view.leaveAgentWizard();
  await view.enterAgentWizard();
  type('#agw-name', 'Slower'); type('#agw-purpose', 'Not even started.');
  const [start, started] = held({ genId: 'g10' });
  page.answers['POST /api/agents/generate'] = start;
  page.click($('#agw-start'));
  await page.settle();
  await view.enterAgentWizard({ draft: DRAFT });
  type('#agw-step-3 .agent-f-name', 'Typed by hand');
  started();
  await page.settle();
  view.onAgentGenEvent({ type: 'agentgen-done', genId: 'g10', draft: { ...DRAFT, meta: { ...DRAFT.meta, displayName: 'Slower' } } });
  assert.equal($('#agw-step-3 .agent-f-name').value, 'Typed by hand', 'a generation that had not even started');
});

test('the wizard entered on a slow agent list: a chat\'s draft is not lost to a second entry, and one left meanwhile paints nothing', async () => {
  const slowList = () => { const [list, release] = held({ agents: AGENTS, mockWriterRoles: [] }); page.answers['GET /api/agents'] = list; return release; };
  const { view } = rig();
  let release = slowList();
  const entries = [view.enterAgentWizard({ draft: DRAFT }), view.enterAgentWizard()];
  release();
  await Promise.all(entries);
  assert.deepEqual([step(), $('#agw-step-3 .agent-f-name').value], [[3], 'Notes']);

  const next = rig().view;
  release = slowList();
  const first = next.enterAgentWizard({ draft: DRAFT });
  next.leaveAgentWizard();
  page.answers['GET /api/agents'] = { agents: AGENTS, mockWriterRoles: [] };
  await next.enterAgentWizard({ draft: { ...DRAFT, meta: { ...DRAFT.meta, key: 'other', displayName: 'Other' } } });
  type('#agw-step-3 .agent-f-name', 'Typed by hand');
  release();
  await first;
  assert.equal($('#agw-step-3 .agent-f-name').value, 'Typed by hand');
});

test('the wizard: a save refused after it was left is said in a toast, not in the next draft', async () => {
  const { view } = rig();
  await view.enterAgentWizard({ draft: DRAFT });
  const [late, release] = held({ status: 409, body: { error: 'agent "notes" exists' } });
  page.answers['POST /api/agents'] = late;
  page.click($('#agw-save'));
  await page.settle();
  await view.enterAgentWizard({ draft: { ...DRAFT, meta: { ...DRAFT.meta, key: 'other', displayName: 'Other' } } });
  release();
  await page.settle();
  assert.equal($('#agw-msg').textContent, '');
  assert.match(toasts().at(-1), /"Notes".*agent "notes" exists/);
});

test('two views hold their own state', async () => {
  const one = rig().view;
  await one.openAgentSheet('docsWriter');
  await one.enterAgentWizard({ draft: DRAFT });
  const two = rig().view;
  assert.deepEqual([two.agentSheetKey, two.hasAgent('docsWriter'), two.agentWizardLoss()], ['', false, '']);
});
