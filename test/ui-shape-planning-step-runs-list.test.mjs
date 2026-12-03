// test/ui-shape-planning-step-runs-list.test.mjs — the booted Runs list while a marked planning run waits at a step and
// no feature exists yet (R-po-4): its own row reads the step's "Your turn: …" title, time and project, as text only.
// The flag off, and every other ask, keep today's line.
import { test, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { applyFlags } from '../ui/public/flags.mjs';
import { _resetAnswerer } from '../ui/public/answerer.mjs';
import { gateStop } from '../src/shared/shape/run-stops.mjs';
import { useSharedApp } from './helpers/shared-app-boot.mjs';

const json = (b, status = 200) => Promise.resolve(new Response(JSON.stringify(b), { status, headers: { 'content-type': 'application/json' } }));
/** Who the reader is; the plain-wording test swaps it. */
const served = { answerer: () => json({ lead: null }), groups: [], history: [] };
const app = useSharedApp({ before, beforeEach, after }, { flags: { shaperSmallRuns: true }, fetchHandler: (url) => (url.startsWith('/api/run-groups') ? json({ groups: served.groups })
  : url.startsWith('/api/history') ? json({ pipelines: served.history })
  : url.startsWith('/api/answerer') ? served.answerer() : null) });

// ---- the asks --------------------------------------------------------------------------------------------------------

const slice = (id, requirements, dependsOn = []) => ({ id, title: `Slice ${id}`, goal: `Make ${id} possible for people`, inScope: ['a'], outOfScope: ['b'],
  acceptance: ['GET /api/x returns 200'], dependsOn, requirements, estimate: 'medium' });
const AGREED = ['R-po-1', 'R-po-2', 'R-qa-1', 'R-sec-1'].map((id) => ({ id, text: `text of ${id}` }));
const outline = (slices) => ({ why: 'w', slices, agreed: AGREED, leftOut: [], confirmed: [] });
const TWO = outline([slice('s1', ['R-po-1', 'R-po-2']), slice('s2', ['R-qa-1', 'R-sec-1'], ['s1'])]);
const FOUR = outline([slice('s1', ['R-po-1']), slice('s2', ['R-po-2'], ['s1']), slice('s3', ['R-qa-1'], ['s2']), slice('s4', ['R-sec-1'], ['s3'])]);
const SPLIT = (o, over = {}) => ({ kind: 'plan', nodeId: 'plan', executionId: 'e1',
  plan: { port: 'outline', round: 1, revisable: true, nodeId: 'plan', outline: o, smallRuns: true, care: 'balanced', runSize: 3,
    requirements: AGREED.map((a) => ({ ...a, example: `example of ${a.id}`, role: 'Product' })), challenge: { roles: [], challenger: false, rounds: 0, open: 0 }, ...over } });
const CARE = { kind: 'care', care: { size: 'large', facts: { touches: [], requirements: 16, subsystems: [], screens: false, size: 'large' },
  pick: { position: 'balanced', reason: 'Worca picks Balanced' },
  positions: { lean: { description: 'Lean does', estimate: null }, balanced: { description: 'Balanced does', estimate: null }, thorough: { description: 'Thorough does', estimate: null } },
  estimateCap: null,
  history: { lean: { enough: false, features: 0, line: 'Lean: not enough history yet' }, balanced: { enough: false, features: 0, line: 'Balanced: not enough history yet' },
    thorough: { enough: false, features: 0, line: 'Thorough: not enough history yet' } },
  names: { everyday: 'Sonnet', strong: 'Opus', second: 'GPT' }, modelsLine: null } };
const REQUIREMENTS = { kind: 'plan', nodeId: 'requirements', executionId: 'e1', plan: { file: '/x/requirements.md', round: 1, revisable: true, nodeId: 'requirements',
  smallRuns: true, roleNode: 'n_reqroles', decisions: [], lead: 'architect',
  criteria: { ok: true, passed: 4, total: 4, items: AGREED.map(({ id, text }) => ({ id, label: `${id} · ${text}`, pass: true, example: `case for ${id}` })), criteria: AGREED } } };
const PROTOTYPE = (prototype) => ({ kind: 'prototype', prototype });
const REQS = [{ id: 'R-ux-1', text: 'The template editor shows a preview' }, { id: 'R-ux-2', text: 'The preview shows light mode' }];
const OFFERED = PROTOTYPE({ moment: 'offered', offer: { primary: 'build', menu: 'skip', review: false }, requirements: REQS, screenIds: ['R-ux-1', 'R-ux-2'] });
const REMARK = PROTOTYPE({ moment: 'remark', remark: { id: 'R-ux-2', text: 'show dark mode',
  proposed: { text: 'The preview shows dark mode', example: 'Dark theme: dark preview', was: 'The preview shows light mode' } } });

// ---- the booted list -------------------------------------------------------------------------------------------------

/** A hello with one live planning run (no feature yet) waiting at `pq`. */
function hello(runId, pq) {
  app.wsBox.ws.dispatch('open', {});
  app.dispatch({ type: 'hello', runs: [{ runId, title: 'Plan the export', projectDir: '/tmp/worka-cc', status: 'running', kind: 'run',
    startedAt: new Date().toISOString(), shaping: { perspectives: ['ux'], rounds: [], approved: null, savedTo: null }, pendingQuestion: pq }] });
}
async function openList(pq) {
  const runId = app.uid('planning');
  const asked = { id: app.uid('q'), ...pq };
  hello(runId, asked);
  app.window.localStorage.removeItem('worca-cc.runs.last');
  app.go('runs');
  await app.settle(12);
  return { runId, asked };
}
/** The run waits at another question. */
async function ask(runId, pq) {
  const asked = { id: app.uid('q'), ...pq };
  app.dispatch({ type: 'question', runId, ...asked });
  await app.settle(6);
  return asked;
}
const rowOf = (runId) => app.document.querySelector(`#runs-list a.runs-row[data-run-id="${runId}"]`);
const itemOf = (runId) => rowOf(runId).closest('.runs-item');
const subOf = (runId) => rowOf(runId).querySelector(':scope > .runs-row-sub').textContent;
const badge = () => { const n = app.document.getElementById('nav-needs-count'); return [n.hidden, n.textContent, n.getAttribute('aria-label')]; };
async function menuOf(runId) {
  itemOf(runId).querySelector(':scope > .runs-row-tail .runs-more').dispatchEvent(new app.window.MouseEvent('click', { bubbles: true }));
  await app.settle(3);
  const labels = [...app.document.querySelectorAll('.wfv-menu [role^="menuitem"]')].map((n) => (n.querySelector('.wfv-menu-l') || n).textContent.trim());
  for (const m of app.document.querySelectorAll('body > .wfv-menu')) m.remove();
  return labels;
}
/** "Your turn: … · 12:34 · worka-cc": the title, the row's own time, the project. */
const yourTurn = (title) => new RegExp(`^${title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} · \\d{2}:\\d{2} · worka-cc$`);

test('booted: a planning run at a 2-run Split reads "Your turn: approve 2 runs · time · project" under Needs you', async () => {
  const { runId } = await openList(SPLIT(TWO));
  assert.ok(rowOf(runId), `the planning run's own row is listed: ${app.document.getElementById('runs-list').textContent}`);
  assert.match(subOf(runId), yourTurn('Your turn: approve 2 runs'));
  assert.equal(subOf(runId).split('worka-cc').length - 1, 1, 'the project once');
  assert.equal(itemOf(runId).closest('section').dataset.section, 'needs');
});

test('R-po-4 example: at a 4-run Split the Runs list and the run\'s open card both read "Your turn: approve 4 runs"', async () => {
  const { runId } = await openList(SPLIT(FOUR));
  assert.match(subOf(runId), yourTurn('Your turn: approve 4 runs'));
  app.go(`running/${runId}`);
  await app.settle(12);
  const card = [...app.document.querySelectorAll('.qpanel')].find((p) => p.querySelector('.stopa-main'));
  assert.ok(card, 'the Split card is open');
  assert.equal(card.querySelector('.ask-mcard-title').textContent, 'Your turn: approve 4 runs');
  assert.equal(card.querySelector('.stopa-main').textContent, 'Start 4 runs, one after another');
  assert.equal(card.querySelector('.stopa-then').textContent, 'Then: run 1 starts now, the rest follow. Pause and Stop stay.');
  assert.deepEqual([...card.querySelectorAll('.stopa-actions button')].filter((b) => b.textContent === 'Stop'), [], 'Stop is not in the action row');
  card.querySelector('.plan-more').dispatchEvent(new app.window.MouseEvent('click', { bubbles: true }));
  await app.settle(3);
  assert.ok([...app.document.querySelectorAll('.wfv-menu .wfv-menu-item')].some((b) => b.textContent === 'Stop'), 'Stop is in the card\'s menu');
  assert.match(subOf(runId), yourTurn('Your turn: approve 4 runs'), 'the list beside the open run');
});

test('booted: the row stays text only: no button, today\'s attributes, dot, badge and ⋯ menu', async () => {
  const { runId } = await openList(SPLIT(TWO));
  const read = async () => ({ line: rowOf(runId).dataset.line, word: itemOf(runId).dataset.stateWord,
    dot: itemOf(runId).querySelector('.runs-pick > :first-child').outerHTML, section: itemOf(runId).closest('section').dataset.section,
    buttons: rowOf(runId).querySelectorAll('button, [role="button"]').length, badge: badge(), menu: await menuOf(runId) });
  const on = await read();
  assert.match(subOf(runId), /^Your turn: approve 2 runs · /);
  assert.equal(on.buttons, 0);
  assert.equal(on.line, 'Needs you · approve the slices');
  assert.equal(on.word, 'Needs you');
  assert.ok(on.menu.includes('Stop'), on.menu.join());
  assert.deepEqual(on.menu.filter((l) => /^(Answer|Approve|Start)\b/.test(l)), [], on.menu.join());
  applyFlags({ shaperSmallRuns: false }, app.document);
  hello(runId, { id: app.uid('q'), ...SPLIT(TWO) });
  await app.settle(12);
  assert.doesNotMatch(subOf(runId), /Your turn/, 'the fixture: the flag is off');
  assert.deepEqual(await read(), on);
});

test('booted: the answered Split gives way to the next step the run asks: "Your turn: pick the effort"', async () => {
  const { runId, asked } = await openList(SPLIT(TWO));
  app.dispatch({ type: 'question-resolved', runId, id: asked.id });
  await app.settle(6);
  assert.doesNotMatch(subOf(runId), /Your turn/, 'no open step, nothing to say');
  await ask(runId, CARE);
  assert.match(subOf(runId), yourTurn('Your turn: pick the effort'));
});

test('booted: a new Split with another count repaints the row, although its status line is the same', async () => {
  const { runId } = await openList(SPLIT(TWO));
  assert.match(subOf(runId), yourTurn('Your turn: approve 2 runs'));
  await ask(runId, SPLIT(FOUR));
  assert.equal(rowOf(runId).dataset.line, 'Needs you · approve the slices', 'the fixture: the status line does not move');
  assert.match(subOf(runId), yourTurn('Your turn: approve 4 runs'));
});

test('booted: the Requirements and Prototype steps say their step too', async () => {
  const { runId } = await openList(REQUIREMENTS);
  assert.match(subOf(runId), yourTurn('Your turn: agree 4 criteria'));
  await ask(runId, OFFERED);
  assert.match(subOf(runId), yourTurn('Your turn: prototype the screens first?'));
  await ask(runId, REMARK);
  assert.match(subOf(runId), yourTurn('Your turn: change R-ux-2?'));
});

test('booted: a plain-wording lead\'s row reads the plain remark title', async () => {
  served.answerer = () => json({ lead: 'product' });
  try {
    _resetAnswerer();
    // The flag going off and on again makes the app read the lead once more.
    applyFlags({ shaperSmallRuns: false }, app.document);
    applyFlags({ shaperSmallRuns: true }, app.document);
    await app.settle(6);
    const { runId } = await openList(REMARK);
    assert.match(subOf(runId), yourTurn('Your turn: change the criterion?'));
    assert.doesNotMatch(subOf(runId), /R-ux-2/);
  } finally {
    served.answerer = () => json({ lead: null });
    _resetAnswerer();
    applyFlags({ shaperSmallRuns: false }, app.document);   // the next reset turns the boot flags on again
  }
});

test('booted: with the flag off the planning row keeps today\'s line', async () => {
  applyFlags({ shaperSmallRuns: false }, app.document);
  for (const pq of [SPLIT(TWO), CARE, REQUIREMENTS, OFFERED]) {
    const { runId } = await openList(pq);
    assert.equal(subOf(runId), 'Needs you', pq.kind);
    if (pq.plan?.outline) assert.equal(rowOf(runId).dataset.line, 'Needs you · approve the slices');
    assert.doesNotMatch(itemOf(runId).textContent, /Your turn/);
    app.dispatch({ type: 'hello', runs: [{ runId, status: 'paused', kind: 'run' }] });
    app.dispatch({ type: 'pipelines-changed', removedRunIds: [runId] });
    await app.settle(6);
  }
});

test('booted: an unmarked Split, a plain approval, a Clarify, a working Prototype and a run stop keep today\'s line', async () => {
  const unmarked = (pq) => { const { smallRuns, ...plan } = pq.plan; return { ...pq, plan }; };
  const { runId } = await openList(SPLIT(TWO));
  for (const [name, pq] of [
    ['an unmarked Split', unmarked(SPLIT(TWO))],
    ['a plain plan approval', { kind: 'plan', nodeId: 'plan', plan: { file: '/x/plan.md', round: 1, revisable: true } }],
    ['a Clarify ask', { kind: 'clarify', questions: [{ id: 'c1', question: 'Where?', options: ['a', 'b'] }] }],
    ['a Prototype being built', PROTOTYPE({ state: 'building', screenIds: ['R-ux-1'], screens: [], findings: [] })],
    ['a run stop', { ...SPLIT(TWO), stop: gateStop({ run: 3, issues: [{ severity: 'major', what: 'x' }] }) }],
  ]) {
    await ask(runId, pq);
    assert.equal(subOf(runId), 'Needs you', name);
  }
});

// ---- a feature's group on the same list (slice 11 of the small-runs story, D7, D9, D10, D2b): app.js hands the list each
// check's outcome and record and each fix run's cause, in the lead's wording, and the list repaints when only those change.

const CAUSE = "fix from the Verifier's round 3 · R-po-5";
const CAUSE_PLAIN = "fix from the Verifier's round 3";
const OUTCOME = (done) => ({ fixed: [{ run: 2, done }], changed: [], shipped: 1, reason: true });
/** A marked feature as GET /api/run-groups sends it: two done runs, run 2 a fix run, and one finished Verifier round. */
function featureGroup(check = {}) {
  const ids = [app.uid('pcause'), app.uid('pcause'), app.uid('pverify')];
  const at = '2026-09-29T09:30:00Z';
  const member = (position, slice) => ({ position, title: `Slice ${position}`, pipelineId: ids[position - 1], ticketId: null, status: 'done', pr: null,
    ticket: null, adhoc: false, after: null, slice });
  return { id: app.uid('feat_cause_'), kind: 'feature', title: 'Sign-up', smallRuns: true, projectKey: null, planning: null,
    cost: { usd: 5, byPipeline: { [ids[0]]: 2, [ids[1]]: 2, [ids[2]]: 1 }, checks: { [ids[2]]: { round: 2, at, status: 'done' } } },
    members: [member(1, { kind: null, state: 'done', buildsOn: [] }), member(2, { kind: 'change', state: 'done', buildsOn: [1], cause: { round: 3, id: 'R-po-5' } })],
    checks: [{ round: 2, pipelineId: ids[2], at, state: 'gaps', gaps: 2, ...check }] };
}
/** The booted Runs list showing `group`, open. `reload(next)` serves `next` and says the groups changed. */
async function openGroup(t, group) {
  t.after(() => { served.groups = []; served.history = []; });
  // The list shows a group over its members' History rows.
  served.history = [...group.members.map((m) => m.pipelineId), group.checks[0].pipelineId].map((id) => ({ id, projectKey: 'proj-0000abcd',
    projectName: 'worka-cc', projectDir: '/tmp/worka-cc', title: id, status: 'done', startedAt: '2026-09-29T09:00:00Z', mtime: 10 }));
  served.groups = [group];
  const reload = async (next) => {
    served.groups = [next];
    app.dispatch({ type: 'run-groups-changed' });
    await app.settle(8);
  };
  app.window.localStorage.removeItem('worca-cc.runs.last');
  app.go('runs');
  await app.settle(6);
  await reload(group);
  const item = () => app.document.querySelector(`#runs-list .runs-item[data-row-key="chain:${group.id}"]`);
  assert.ok(item(), 'the group row');
  const expand = item().querySelector(':scope > .runs-row-tail .runs-expand');
  if (expand.getAttribute('aria-expanded') !== 'true') {
    expand.dispatchEvent(new app.window.MouseEvent('click', { bubbles: true }));
    await app.settle(6);
  }
  const checkRow = () => item().querySelector(':scope > .runs-members > .runs-item[data-level="check"]');
  const fixRow = () => item().querySelector(`:scope > .runs-members > .runs-item[data-level="member"] > a.runs-row[data-pipeline-id="${group.members[1].pipelineId}"]`);
  assert.ok(checkRow() && fixRow(), 'the fix run row and the check row');
  return { item, checkRow, fixRow, reload };
}

test('booted: the check row says the round\'s outcome, and repaints when only the outcome changes', async (t) => {
  const group = featureGroup({ outcome: OUTCOME(false) });
  const w = await openGroup(t, group);
  const sub = () => w.checkRow().querySelector('.runs-row-sub').textContent;
  assert.equal(sub(), '2 gaps · run 2 fixes 1, 1 shipped with a reason');
  assert.equal(w.checkRow().querySelector('.vmark').dataset.tone, 'other');
  await w.reload({ ...group, checks: [{ ...group.checks[0], outcome: OUTCOME(true) }] });
  assert.equal(sub(), '2 gaps · 1 fixed by run 2, 1 shipped with a reason');
  assert.equal(w.checkRow().querySelector(':scope > a.runs-row').title,
    'Verifier · round 2 · 2 gaps · 1 fixed by run 2, 1 shipped with a reason · Cost $1.00');
});

test('booted: the check row of a round with no record reads "finished" with the grey shield', async (t) => {
  const w = await openGroup(t, featureGroup({ state: 'passed', gaps: null, record: false }));
  assert.equal(w.checkRow().querySelector('.runs-row-sub').textContent, 'finished');
  assert.equal(w.checkRow().querySelector('.vmark').dataset.tone, 'other');
});

test('booted: the fix run row carries its cause, and repaints when only the cause changes', async (t) => {
  const group = featureGroup();
  const w = await openGroup(t, group);
  const tip = () => w.fixRow().querySelector('.runs-row-title').getAttribute('title');
  const spoken = [...w.fixRow().querySelectorAll('.sr-only')].map((e) => e.textContent).filter((x) => x.includes('Verifier'));
  assert.equal(tip(), `2 · Slice 2, done · ${CAUSE}`);
  assert.deepEqual(spoken, [` · ${CAUSE}`]);
  const [first, second] = group.members;
  await w.reload({ ...group, members: [first, { ...second, slice: { ...second.slice, cause: { round: 3, note: 1 } } }] });
  assert.equal(tip(), "2 · Slice 2, done · fix from the Verifier's round 3 · note 1");
});

test('booted: for a plain-wording lead the fix run row leaves the requirement id out', async (t) => {
  served.answerer = () => json({ lead: 'product' });
  try {
    _resetAnswerer();
    applyFlags({ shaperSmallRuns: false }, app.document);
    applyFlags({ shaperSmallRuns: true }, app.document);
    await app.settle(6);
    const w = await openGroup(t, featureGroup());
    assert.equal(w.fixRow().querySelector('.runs-row-title').getAttribute('title'), `2 · Slice 2, done · ${CAUSE_PLAIN}`);
    assert.equal(w.fixRow().textContent.includes('R-po-5'), false);
  } finally {
    served.answerer = () => json({ lead: null });
    _resetAnswerer();
    applyFlags({ shaperSmallRuns: false }, app.document);
  }
});

test('booted: with the flag off the list says no cause', async (t) => {
  const group = featureGroup();
  const w = await openGroup(t, group);
  const said = () => app.document.getElementById('runs-list').innerHTML.includes('fix from the Verifier');
  assert.equal(said(), true, 'the fixture: with the flag it does');
  applyFlags({ shaperSmallRuns: false }, app.document);
  await w.reload({ ...group, title: 'Sign-up again' });
  assert.match(w.item().textContent, /Sign-up again/, 'the fixture: repainted with the flag off');
  assert.equal(said(), false);
});
