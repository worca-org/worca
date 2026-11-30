// test/ui-shape-run-stops-anatomy.test.mjs — slice 8 (R-qa-2): the remaining run stops drawn from the shared description:
// the five question stops on the step card, the held and stopped rows on the feature controls, and the stopped row on a
// failed run's stop line. Every main and other button is pressed and what it posts is today's answer. With no stop list
// (`asks`: unmarked or flag off) the held row, the halted footer and the failed line stay today's DOM.
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { useDomRelease } from './helpers/jsdom-release.mjs';
import { renderGateCard, stepTitle, stepChip } from '../ui/public/shape/step-card.mjs';
import * as actions from '../ui/public/shape/feature-actions.mjs';
import { featureCardModel } from '../ui/public/shape/feature-card.mjs';
import { paintStopList, stopLinesOf } from '../ui/public/shape/stop-list.mjs';
import { closeMenus } from '../ui/public/workflows/menu.mjs';
import { gateStop, planStop, concernStop } from '../src/shared/shape/run-stops.mjs';

const { paintFeatureActions, REPLAN_CONFIRM } = actions;
const trackDom = useDomRelease(afterEach);
const settle = () => new Promise((r) => setTimeout(r, 0));
const newDoc = () => trackDom(new JSDOM('<!doctype html><body></body>', { pretendToBeVisual: true })).window;
/** True when `a` comes before `b` in the document. */
const precedes = (a, b) => !!(a.compareDocumentPosition(b) & 4);

// ── the five question stops on the step card ────────────────────────────────────────────────────────────────────────
const TITLE = 'Secrets and the CI send check';
const RUN_TITLE = `Run 5 · ${TITLE}`;
const REQ = { kind: 'requirement', title: 'Members only is too strict', detail: 'A shared chart link must open for a visitor', requirements: ['R-arch-2'] };
const NEW_TEXT = 'anyone with the link opens a chart';
const CHANGE_CONCERN = { ...REQ, proposals: [{ id: 'R-arch-2', from: 'only members open a chart', text: NEW_TEXT, landsAs: 'running', landsRun: 7 }] };
const NOTE = '## Slice 2: A prerequisite is not in this tree\n\nRun 1 did not add the `tags` table.\n';
const ISSUES = [{ severity: 'major', title: 'Token leaks', detail: 'the log holds it' }];
const REVIEWS = { rounds: [{ pass: 1, round: 1, node: 'n_review', target: 'code', roles: [
  { key: 'security', label: 'Security', findings: [{ id: 'f1', severity: 'major', status: 'open', title: 'Token leaks' }] }] }] };
const IMPL_CONCERN = { title: 'Store jobs in the DB', detail: 'A restart loses them.' };
// Today's payloads, written out: what each option posts.
const APPROVE = { decision: 'approve' };
const STOP_RUN = { decision: 'stop' };
const CHANGE = { decision: 'revise', feedback: `## Requirement changed\n\nR-arch-2 now reads: ${NEW_TEXT}\n`, source: 'requirement' };
const IMPL_REPLAN = { decision: 'revise', feedback: '\n## The implementer\'s plan concern\n\nThe person accepted this concern from the implementer. '
  + 'Change the plan so it no longer applies.\n\n**Store jobs in the DB**\n\n> A restart loses them.\n' };

const QUESTIONS = [
  { name: 'a requirement would have to change, with a new text',
    pq: { id: 'q-change', kind: 'plan', concern: CHANGE_CONCERN, plan: { round: 2 }, stop: planStop({ run: 5, concern: CHANGE_CONCERN }) },
    technical: ['Your turn: change R-arch-2?', 'Change R-arch-2 and re-plan run 5', 'R-arch-2 changes now; run 7 stops and re-plans. No undo.', 'Keep R-arch-2 as agreed'],
    plain: ['Your turn: change the requirement?', 'Change it and re-plan', 'the requirement changes now; the run that owns it stops and re-plans. No undo.', 'Keep it as agreed'],
    main: CHANGE, other: APPROVE },
  { name: 'a requirement would have to change, with no new text',
    pq: { id: 'q-keep', kind: 'plan', concern: REQ, plan: { round: 2 }, stop: planStop({ run: 5, concern: REQ }) },
    technical: ['Your turn: keep R-arch-2 or stop run 5', 'Keep R-arch-2 and build run 5', 'run 5 builds the plan as written.', 'Stop run 5 so R-arch-2 can change'],
    plain: ['Your turn: keep the requirement or stop this run', 'Keep it and build', 'the run builds the plan as written.', 'Stop this run so it can change'],
    main: APPROVE, other: STOP_RUN },
  { name: 'the outline does not fit',
    pq: { id: 'q-outline', kind: 'plan', plan: { round: 1, outlineChange: NOTE }, stop: planStop({ run: 2, outlineChange: NOTE }) },
    technical: ['Your turn: the outline does not fit run 2', 'Build run 2 as outlined', 'the plan is built as written.', 'Stop run 2'],
    plain: [`Your turn: the outline does not fit ${TITLE}`, 'Build it as outlined', 'the plan is built as written.', 'Stop this run'],
    main: APPROVE, other: STOP_RUN },
  { name: 'a role objects after the fix cycles',
    pq: { id: 'q-objection', kind: 'gate', nodeId: 'n_review', issues: ISSUES, roleReviews: REVIEWS,
      stop: gateStop({ run: 8, issues: ISSUES, roleReviews: REVIEWS, fixCycles: 3, nodeId: 'n_review' }) },
    technical: ['Your turn: Security objects in run 8', 'Run one more fix cycle for Security', 'fixers and reviewers run once more. It can be paused.', 'Accept run 8 with 1 finding open'],
    plain: [`Your turn: Security objects on ${TITLE}`, 'Run one more fix cycle for Security', 'fixers and reviewers run once more. It can be paused.', 'Accept it with 1 finding open'],
    main: { decision: 'another' }, other: { decision: 'continue' } },
  { name: 'the Implementer still objects',
    pq: { id: 'q-impl', kind: 'plan', concern: IMPL_CONCERN, plan: { round: 2 },
      stop: concernStop({ run: 3, concern: IMPL_CONCERN, nodeId: 'n_impl', decidedBefore: true }) },
    technical: ['Your turn: the Implementer objects to run 3\'s plan', 'Build run 3\'s plan as written', 'the run builds the plan as written.', 'Re-plan run 3 for this concern'],
    plain: [`Your turn: the Implementer objects to the plan of ${TITLE}`, 'Build the plan as written', 'the run builds the plan as written.', 'Re-plan it for this concern'],
    main: APPROVE, other: IMPL_REPLAN },
];

/** One stop card as the feature card draws it with small runs on, with what it posts. */
function mountStop(pq, extra = {}, submit = async () => true) {
  const doc = newDoc().document;
  const panel = doc.body.appendChild(doc.createElement('div')).appendChild(doc.createElement('div'));
  panel.className = 'qpanel';
  const posts = [];
  renderGateCard(panel, pq, { doc, title: stepTitle(pq), chip: stepChip(pq), tagLevel: () => {}, describe: true, findings: true,
    runTitle: RUN_TITLE, submit: (p) => { posts.push(p); return submit(p); }, ...extra });
  return { doc, panel, posts, $: (s) => panel.querySelector(s), $$: (s) => [...panel.querySelectorAll(s)] };
}

for (const row of QUESTIONS) {
  test(`D7 on the card: ${row.name}: title, main, Then and other in both wordings; each button posts today's answer`, async () => {
    for (const wording of ['technical', 'plain']) {
      const [title, main, then, other] = row[wording];
      const deps = { plain: wording === 'plain' };
      const card = mountStop(row.pq, deps);
      assert.equal(card.$('.ask-mcard-title')?.textContent, title, wording);
      assert.equal(card.$('.stopa-main')?.textContent, main, wording);
      assert.equal(card.$('.stopa-then')?.textContent, `Then: ${then}`, wording);
      assert.equal(card.$('.stopa-other')?.textContent, other, wording);
      // The action row's two buttons (a proposed change's body also has its "How a change lands" fold toggle).
      assert.deepEqual(card.$$('.stopa-actions button.btn').map((b) => b.textContent), [other, main], `${wording}: the two buttons, other first`);
      assert.equal(card.$$('.btn-primary').length, 1, wording);
      assert.equal(card.$$('.qopt').length, 0, `${wording}: no tiles`);
      card.$('.stopa-main').click();
      await settle();
      assert.deepEqual(card.posts, [row.main], `${wording}: main`);
      const second = mountStop(row.pq, deps);
      second.$('.stopa-other').click();
      await settle();
      assert.deepEqual(second.posts, [row.other], `${wording}: other`);
    }
  });
}

test('a described run stop posts one answer at a time: a second press while it is sending posts nothing', async () => {
  for (const row of QUESTIONS) {
    let release;
    const card = mountStop(row.pq, {}, () => new Promise((r) => { release = r; }));
    const main = card.$('.stopa-main');
    assert.ok(main, row.name);
    main.click(); main.click(); card.$('.stopa-other').click();
    assert.deepEqual(card.posts, [row.main], row.name);
    release(true);
    await settle();
  }
});

/** The card's question text, drawn as buildChatQuestion draws one. */
const questionLine = (card, text) => card.$$('.qtext, .qtext-t').find((el) => el.textContent === text);

test('the body of a proposed change: the question, the concern, the new text and how it lands, above the action row', () => {
  const [row] = QUESTIONS;
  const card = mountStop(row.pq);
  const parts = [card.$('.ask-mcard-title'), questionLine(card, row.pq.stop.text), card.$('.issue .issue-detail'),
    card.$('.req-change-texts'), card.$('.req-change-rule'), card.$('.stopa-actions')];
  assert.deepEqual(parts.map(Boolean), [true, true, true, true, true, true]);
  for (let i = 1; i < parts.length; i += 1) assert.ok(precedes(parts[i - 1], parts[i]), `part ${i - 1} before part ${i}`);
  assert.ok(card.$('.req-change-texts').textContent.includes(`“${NEW_TEXT}”`), 'the new text in full');
  assert.equal(card.$$('.req-change-rule .plan-check-row').length, 3, 'How a change lands');
});

test('the body of the other question stops: the question line, then the outline note once or the findings, then the row', () => {
  for (const row of QUESTIONS.slice(1)) {
    const card = mountStop(row.pq);
    assert.ok(card.$('.stopa-actions'), `${row.name}: the action row`);
    const line = questionLine(card, row.pq.stop.text);
    assert.ok(line, `${row.name}: the question text`);
    assert.ok(precedes(line, card.$('.stopa-actions')), row.name);
    const outline = row.pq.stop.head.includes('outline');
    assert.equal(card.$$('.note-body').length, outline ? 1 : 0, row.name);
    if (outline) assert.ok(precedes(line, card.$('.note-body')) && precedes(card.$('.note-body'), card.$('.stopa-actions')), row.name);
    assert.equal(card.$$('.req-change-texts, .req-change-rule').length, 0, `${row.name}: no change fold`);
  }
  const gate = mountStop(QUESTIONS[3].pq);
  assert.equal(gate.$$('.issues > li.issue').length, 1, 'the objection\'s findings list');
});

// ── held and stopped runs on the feature controls ───────────────────────────────────────────────────────────────────
const CLASH = 'runs 4 and 6 clash in src/a.mjs';
const C = (over = {}) => ({ featureId: 'feat_1', active: true, halted: false, rest: true, approveEach: false, planPipelineId: 'p0', held: null,
  target: { index: 7, runId: null, pipelineId: null, status: null, asks: false }, ...over });
const HELD_CLASH = () => C({ held: { index: 7, reason: CLASH, runs: [4, 6] } });
const HELD_ASK = () => C({ approveEach: true, held: { index: 7 } });
const HALTED = (over = {}) => C({ halted: true, target: { index: 5, runId: null, pipelineId: 'p5', status: null, asks: false }, ...over });
const MARKED_HALTED = (over = {}) => HALTED({ describe: true, haltedRun: { index: 5, state: 'stopped' }, ...over });

function mountActions(c, { deps = {}, options = {}, answer = true, reply = { ok: true } } = {}) {
  const win = newDoc();
  const doc = win.document;
  const host = doc.body.appendChild(doc.createElement('div'));
  const acted = []; const confirmed = [];
  paintFeatureActions(doc, host, c, { act: async (a, b) => { acted.push([a, b]); return reply; },
    confirm: async (o) => { confirmed.push(o); return answer; }, openPlan() {}, ...deps }, options);
  return { win, doc, host, acted, confirmed, $: (s) => host.querySelector(s), $$: (s) => [...host.querySelectorAll(s)],
    texts: () => [...host.querySelectorAll('button')].map((b) => b.textContent).filter(Boolean) };
}
/** What today's button of the same controls (without the description) calls. */
async function todays(c, act, answer = true) {
  const { describe: _d, haltedRun: _h, ...bare } = c;
  const t = mountActions(bare, { answer });
  t.$(`[data-act="${act}"]`).click();
  await settle(); await settle();
  return t.acted;
}
const times = (host, text) => host.textContent.split(text).length - 1;

for (const held of [
  { name: 'the runs it builds on clash', c: HELD_CLASH, body: `Run 7 is held: ${CLASH}`,
    technical: ['Your turn: settle the clash in run 7', 'Start run 7 after settling the clash', 'run 7 starts once runs 4 and 6 no longer clash.'],
    plain: ['Your turn: settle a clash before Part seven', 'Start it after settling the clash', 'it starts once the two no longer clash.'] },
  { name: '"Ask before each run"', c: HELD_ASK, body: null,
    technical: ['Your turn: start run 7', 'Start run 7 now', 'run 7 starts and the rest follow.'],
    plain: ['Your turn: start Part seven', 'Start it now', 'it starts and the rest follow.'] },
]) {
  test(`D7 held by ${held.name}: title, main and Then in both wordings, no other button; main is today's Start now`, async () => {
    for (const wording of ['technical', 'plain']) {
      const [title, main, then] = held[wording];
      const c = { ...held.c(), describe: true };
      const asked = [];
      const t = mountActions(c, { deps: { plain: wording === 'plain', runTitleOf: (i) => { asked.push(i); return 'Run 7 · Part seven'; } } });
      assert.equal(t.$('.ask-mcard-title')?.textContent, title, wording);
      assert.equal(t.$('.stopa-main')?.textContent, main, wording);
      assert.equal(t.$('.stopa-then')?.textContent, `Then: ${then}`, wording);
      assert.equal(t.$$('.stopa-other').length, 0, `${wording}: no other button`);
      assert.deepEqual(t.texts(), [main], `${wording}: one button beside ⋯`);
      assert.equal(t.$$('.btn-primary').length, 1, wording);
      assert.ok(t.$('.shape-feature-held .ask-mcard-title') && t.$('.shape-feature-held .stopa-actions'), 'the held block holds both');
      assert.equal(times(t.host, 'Needs you'), 0, 'the title says it once');
      if (held.body) assert.equal(times(t.host, held.body), 1, `${wording}: the reason once`);
      else assert.equal(times(t.host, 'waits for you to start'), 0, wording);
      if (wording === 'plain') assert.ok(asked.includes(7), 'the held run\'s title is asked for by its number');
      assert.ok(t.$('[data-act="feature-more"]'), 'the ⋯ stays');
      t.$('.stopa-main').click();
      await settle(); await settle();
      assert.deepEqual(t.acted, [['start', null]], wording);
      assert.deepEqual(t.acted, await todays(c, 'feature-start'), `${wording}: today's Start now`);
    }
  });
}

test('D7 stopped, on the halted footer: title, main, Then and other in both wordings; main is today\'s Resume', async () => {
  for (const [wording, title, main, then] of [
    ['technical', 'Your turn: run 5 stopped', 'Resume run 5', 'run 5 goes on and takes in finished work first.'],
    ['plain', 'Your turn: Part five stopped', 'Resume the run', 'the run goes on and takes in finished work first.']]) {
    const c = MARKED_HALTED();
    const t = mountActions(c, { deps: { plain: wording === 'plain', runTitleOf: () => 'Run 5 · Part five' } });
    assert.equal(t.$('.ask-mcard-title')?.textContent, title, wording);
    assert.equal(t.$('.stopa-then')?.textContent, `Then: ${then}`, wording);
    assert.deepEqual(t.texts(), ['Re-plan the rest', main], `${wording}: today's two buttons are replaced`);
    assert.equal(t.$('.stopa-main')?.textContent, main);
    assert.equal(t.$('.stopa-other')?.textContent, 'Re-plan the rest');
    assert.equal(t.$$('.btn-primary').length, 1, wording);
    t.$('.stopa-main').click();
    await settle(); await settle();
    assert.deepEqual(t.acted, [['resume', null]], wording);
    assert.deepEqual(t.acted, await todays(c, 'feature-resume'), `${wording}: today's Resume`);
  }
});

test('D7 stopped: "Re-plan the rest" asks first and posts today\'s re-plan; a declined confirm posts nothing', async () => {
  const c = MARKED_HALTED();
  const yes = mountActions(c);
  assert.ok(yes.$('.stopa-other'), 'the stopped block');
  yes.$('.stopa-other').click();
  await settle(); await settle();
  assert.deepEqual(yes.confirmed, [REPLAN_CONFIRM]);
  assert.deepEqual(yes.acted, [['replan', null]]);
  assert.deepEqual(yes.acted, await todays(c, 'feature-replan'), 'today\'s Re-plan the rest');
  const no = mountActions(c, { answer: false });
  no.$('.stopa-other').click();
  await settle(); await settle();
  assert.equal(no.confirmed.length, 1);
  assert.deepEqual(no.acted, []);
});

test('D7 stopped, nothing left to re-plan: no other button; the ⋯ menu is today\'s', async () => {
  const none = mountActions(MARKED_HALTED({ rest: false }));
  assert.equal(none.$('.stopa-main')?.textContent, 'Resume run 5');
  assert.equal(none.$$('.stopa-other').length, 0);
  const menuOf = (c) => {
    const t = mountActions(c);
    t.$('[data-act="feature-more"]').click();
    const items = [...t.doc.querySelectorAll('.wfv-menu-item')].map((i) => i.textContent.trim());
    closeMenus();
    return items;
  };
  assert.deepEqual(menuOf(MARKED_HALTED()), menuOf(HALTED()));
});

test('a refused post from a described held or stopped block says why under it', async () => {
  for (const c of [{ ...HELD_CLASH(), describe: true }, MARKED_HALTED()]) {
    const t = mountActions(c, { reply: { ok: false, error: CLASH.replace('clash', 'still clash') } });
    assert.ok(t.$('.stopa-main'));
    t.$('.stopa-main').click();
    await settle(); await settle();
    assert.equal(t.$('.shape-feature-err').textContent, 'runs 4 and 6 still clash in src/a.mjs');
    assert.equal(t.$('.shape-feature-err').hidden, false);
  }
});

test('D7 stopped, waiting for run 4: the main button names it and still posts the feature resume', async () => {
  const t = mountActions(MARKED_HALTED({ resumeAfter: 4 }));
  assert.equal(t.$('.stopa-main')?.textContent, 'Resume after run 4');
  assert.ok(t.$('.stopa-then'));
  t.$('.stopa-main').click();
  await settle();
  assert.deepEqual(t.acted, [['resume', null]]);
});

test('R-qa-10: a run held for its turn: Resume is aria-disabled with the reason as tooltip and description, no Then, posts nothing', async () => {
  const t = mountActions(MARKED_HALTED({ resumeHeld: 3 }));
  const main = t.$('.stopa-main');
  assert.equal(main?.textContent, 'Waiting for its turn');
  assert.equal(main.getAttribute('aria-disabled'), 'true');
  assert.equal(main.getAttribute('title'), 'Goes on after run 3');
  assert.equal(main.getAttribute('aria-description'), 'Goes on after run 3');
  assert.equal(main.disabled, false, 'reachable by keyboard');
  assert.notEqual(main.getAttribute('tabindex'), '-1');
  assert.equal(t.$('.stopa-then'), null);
  assert.equal(t.host.textContent.includes('Goes on after run 3'), false, 'no visible reason line');
  main.focus();
  assert.equal(t.doc.activeElement, main);
  main.dispatchEvent(new t.win.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  main.click();                         // what Enter does on a button in a browser
  await settle();
  assert.deepEqual(t.acted, []);
});

test('a paused run is not a stop, and a halt with no run and no halted Verifier names none: both keep today\'s Resume', () => {
  for (const haltedRun of [{ index: 5, state: 'paused' }, null]) {
    const t = mountActions(HALTED({ describe: true, haltedRun }));
    assert.equal(t.$$('.stopa-actions, .ask-mcard-title').length, 0, JSON.stringify(haltedRun));
    assert.deepEqual(t.texts(), ['Resume', 'Re-plan the rest']);
    assert.ok(t.$('[data-act="feature-resume"]'));
  }
});

test('Decision 14: when the failed stop line holds the stop, the footer drops Resume and Re-plan the rest; the ⋯ keeps Re-plan', () => {
  const t = mountActions(MARKED_HALTED(), { options: { resumeListed: true } });
  assert.deepEqual(t.texts(), [], 'only ⋯ is left');
  assert.equal(t.$$('.stopa-actions, .ask-mcard-title').length, 0, 'no second stopped block');
  t.$('[data-act="feature-more"]').click();
  const items = [...t.doc.querySelectorAll('.wfv-menu-item')].map((i) => i.textContent.trim());
  closeMenus();
  assert.equal(items.filter((i) => i === 'Re-plan the rest').length, 1);
});

// ── no stop list (`asks`): today's DOM, byte for byte (captured from the checkpoint ad3d916f8) ─────────────────────
const held = (why) => '<div class="shape-feature-held"><span class="status-dot is-amber" data-state="needs-you" role="img" aria-label="Needs you"></span>'
  + `<span class="shape-feature-held-word">Needs you</span><span class="shape-feature-held-why">${why}</span>`
  + '<button type="button" class="btn btn-sm btn-primary shape-feature-act shape-feature-start" data-act="feature-start">Start now</button></div>'
  + '<div class="shape-feature-err" role="alert" hidden=""></div>';
const TODAY_FOOTER = '<button type="button" class="btn btn-sm btn-primary shape-feature-act shape-feature-resume" data-act="feature-resume">Resume</button>'
  + '<button type="button" class="btn btn-sm btn-quiet shape-feature-act shape-feature-replan" data-act="feature-replan">Re-plan the rest</button>'
  + '<div class="shape-feature-err" role="alert" hidden=""></div>';
const TODAY_FAILED = '<button type="button" class="btn btn-sm chat-rc-stop-resume" aria-label="Resume run 5">Resume</button>'
  + '<span class="chat-rc-stop-err" role="status" hidden=""></span>';

test('R-qa-11: with no `asks` the held rows and the halted footer are today\'s DOM, whatever the wording deps say', () => {
  const deps = { plain: true, runTitleOf: () => 'Part seven' };
  for (const [c, want] of [[HELD_CLASH(), held(`Run 7 is held: ${CLASH}`)], [HELD_ASK(), held('Run 7 waits for you to start')], [HALTED(), TODAY_FOOTER]]) {
    assert.equal(mountActions(c, { deps, options: { menu: false } }).host.innerHTML, want);
  }
});

// ── from the feature view to the DOM ───────────────────────────────────────────────────────────────────────────────
const sliceOf = (index, state) => ({ index, title: `Part ${index}`, state, runId: null, pipelineId: state === 'held' || state === 'planned' ? null : `p${index}`,
  ticketId: `t${index}`, pr: null });
const viewOf = (states, over = {}) => ({ id: 'feat_1', title: 'Charts', status: 'active', total: states.length, done: states.filter((s) => s === 'done').length,
  open: true, halted: null, held: null, approveEach: false, ask: null, asks: [], log: [], originPipelineId: 'p0', ship: { ready: false, mode: null },
  slices: states.map((s, i) => sliceOf(i + 1, s)), ...over });
const controlsOf = (view) => featureCardModel({ own: null, card: { pipelineId: 'p0', feature: view, log: [] } }).controls;
const HELD_VIEW = (over = {}) => viewOf(['done', 'done', 'done', 'done', 'done', 'done', 'held'], { held: { index: 7, ticketId: 't7', reason: CLASH, runs: [4, 6] }, ...over });
const FAILED_VIEW = (over = {}) => viewOf(['done', 'done', 'done', 'done', 'failed', 'planned'], { halted: { index: 5, state: 'failed', waiting: [6] }, ...over });
const VERIFY_VIEW = (over = {}) => viewOf(['done', 'done'], { verify: { state: 'halted', pipelineId: 'pv' }, ...over });

test('describesRunStops: only a view that carries `asks` (marked, flag on) has its run stops described', () => {
  assert.equal(typeof actions.describesRunStops, 'function', 'exported by feature-actions.mjs');
  const stop = { index: 5, failed: true };
  assert.deepEqual([[], [stop]].map((asks) => actions.describesRunStops({ asks })), [true, true]);
  for (const view of [{}, { asks: null }, null, undefined]) assert.equal(actions.describesRunStops(view), false, JSON.stringify(view));
});

test('view to DOM: a marked view held for a clash paints the held block whose Then names runs 4 and 6', () => {
  const c = controlsOf(HELD_VIEW());
  assert.equal(c.describe, true);
  assert.deepEqual(c.held, { index: 7, reason: CLASH, runs: [4, 6] });
  const t = mountActions(c);
  assert.equal(t.$('.ask-mcard-title')?.textContent, 'Your turn: settle the clash in run 7');
  assert.equal(t.$('.stopa-then')?.textContent, 'Then: run 7 starts once runs 4 and 6 no longer clash.');
});

test('view to DOM: a marked view with a failed run 5 carries it as haltedRun and paints its stopped title', () => {
  const c = controlsOf(FAILED_VIEW());
  assert.equal(c.describe, true);
  assert.deepEqual(c.haltedRun, { index: 5, state: 'failed' });
  assert.equal(mountActions(c).$('.ask-mcard-title')?.textContent, 'Your turn: run 5 stopped');
});

test('view to DOM: a marked view whose only halt is the Verifier has haltedRun null and draws the Verifier stopped stop', () => {
  const c = controlsOf(VERIFY_VIEW());
  assert.equal(c.halted, true);
  assert.equal(c.haltedRun, null);
  assert.equal(c.verifyHalted, true);
  const t = mountActions(c);
  assert.equal(t.$('.ask-mcard-title')?.textContent, 'Your turn: the Verifier stopped');
  assert.equal(t.$('.shape-feature-held.stopa-block .stopa-main')?.textContent, 'Run the Verifier check again');
  assert.equal(t.$$('.stopa-actions').length, 1);
  assert.deepEqual(t.texts(), ['Run the Verifier check again', 'Re-plan the rest'], 'the footer\'s Resume is left out');
});

// ── run 10 (D7, R-qa-11): the halted Verifier's stop on the feature controls ────────────────────────────────────────
const VERIFY_BODY = 'The check did not finish. Nothing is added or shipped until it runs again.';

test('D7 Verifier stopped: title, body, main and Then in both wordings, no other button; main is today\'s Resume', async () => {
  for (const wording of ['technical', 'plain']) {
    const c = controlsOf(VERIFY_VIEW());
    const t = mountActions(c, { deps: { plain: wording === 'plain' } });
    assert.equal(t.$('.ask-mcard-title')?.textContent, 'Your turn: the Verifier stopped', wording);
    assert.equal(times(t.host, VERIFY_BODY), 1, `${wording}: the body once`);
    assert.equal(t.$('.stopa-main')?.textContent, 'Run the Verifier check again', wording);
    assert.equal(t.$('.stopa-then')?.textContent, 'Then: a fresh check starts.', wording);
    assert.equal(t.$$('.stopa-other').length, 0, `${wording}: no other button`);
    assert.equal(t.$$('.btn-primary').length, 1, wording);
    assert.equal(t.$('.stopa-main').dataset.act, 'feature-resume', `${wording}: today's control, so focus follows it`);
    assert.ok(t.$('[data-act="feature-more"]'), 'the ⋯ stays');
    t.$('.stopa-main').click();
    await settle(); await settle();
    assert.deepEqual(t.acted, [['resume', null]], wording);
    assert.deepEqual(t.acted, await todays(c, 'feature-resume'), `${wording}: today's Resume`);
  }
});

test('H1: the Verifier stopped stop says why the Verifier runs once, before its body, in both wordings', () => {
  const WHY = 'All runs are done, so the result is checked against the requirements.';
  for (const wording of ['technical', 'plain']) {
    const t = mountActions(controlsOf(VERIFY_VIEW()), { deps: { plain: wording === 'plain' } });
    assert.equal(times(t.host, WHY), 1, `${wording}: once`);
    assert.deepEqual(t.$$('.stopa-block .shape-feature-held-why').map((e) => [e.tagName, e.textContent]),
      [['SPAN', WHY], ['SPAN', VERIFY_BODY]], `${wording}: the first line, then the body`);
    assert.ok(precedes(t.$('.stopa-block .ask-mcard-title'), t.$('.stopa-block .shape-feature-held-why')), `${wording}: under the title`);
  }
  // Only the Verifier's stop says it: a held run and a failed run keep their own lines.
  for (const view of [HELD_VIEW(), FAILED_VIEW()]) assert.equal(times(mountActions(controlsOf(view)).host, WHY), 0);
});

test('D7 Verifier stopped: Re-plan the rest stays where it is, and a refused resume says why under the stop', async () => {
  const c = controlsOf(VERIFY_VIEW({ open: true }));
  const t = mountActions(c, { reply: { ok: false, error: 'the check is still locked' } });
  assert.deepEqual(t.texts().sort(), ['Re-plan the rest', 'Run the Verifier check again']);
  assert.ok(t.$('[data-act="feature-replan"]'));
  assert.equal(t.$$('.stopa-block [data-act="feature-replan"]').length, 0, 'not part of the stop');
  t.$('.stopa-main').click();
  await settle(); await settle();
  assert.equal(t.$('.shape-feature-err').textContent, 'the check is still locked');
  assert.equal(t.$('.shape-feature-err').hidden, false);
  assert.deepEqual(mountActions(controlsOf(VERIFY_VIEW({ open: false }))).texts(), ['Run the Verifier check again'], 'nothing left to re-plan');
});

test('D7 Verifier stopped: a halted run wins, so only one stop draws', () => {
  const c = controlsOf(FAILED_VIEW({ verify: { state: 'halted', pipelineId: 'pv' } }));
  assert.equal(c.verifyHalted, false);
  const t = mountActions(c);
  assert.equal(t.$$('.stopa-block').length, 1);
  assert.equal(t.$('.ask-mcard-title').textContent, 'Your turn: run 5 stopped');
});

test('D7 Verifier stopped: only a halted check of an active feature is the stop', () => {
  for (const [name, view] of Object.entries({
    paused: VERIFY_VIEW({ verify: { state: 'paused', pipelineId: 'pv' } }),
    asking: VERIFY_VIEW({ verify: { state: 'asking', pipelineId: 'pv' } }),
    'not active': VERIFY_VIEW({ status: 'done' }),
    'no check': VERIFY_VIEW({ verify: null }),
  })) {
    const c = controlsOf(view);
    assert.equal(c.verifyHalted, false, name);
    assert.equal(mountActions(c).host.textContent.includes('the Verifier stopped'), false, name);
  }
});

test('D7 Verifier stopped: an open stop question, or a host whose own footer draws Resume, keeps the block out', () => {
  const c = controlsOf(VERIFY_VIEW());
  const open = mountActions(c, { options: { stopOpen: true } });
  assert.equal(open.$$('.stopa-block').length, 0);
  const own = mountActions(c, { options: { omit: ['resume'] } });
  assert.equal(own.$$('.stopa-block').length, 0);
  assert.deepEqual(own.texts(), ['Re-plan the rest'], 'the Resume shows once, on the host\'s footer');
});

test('view to controls: an unmarked view carries none of describe, haltedRun or held.runs', () => {
  for (const view of [HELD_VIEW(), FAILED_VIEW(), VERIFY_VIEW()]) {
    const { asks: _asks, ...bare } = view;
    const c = controlsOf(bare);
    assert.equal('describe' in c, false);
    assert.equal('haltedRun' in c, false);
    assert.equal('verifyHalted' in c, false);
    assert.deepEqual(c.held, bare.held ? { index: 7, reason: CLASH } : null);
  }
});

// ── the failed run's stop line ─────────────────────────────────────────────────────────────────────────────────────
const FAILED_ASK = { index: 5, runId: null, pipelineId: 'p5', id: null, kind: null, reason: null, failed: true, holdsUp: [] };
function mountList(extra = {}) {
  const doc = newDoc().document;
  const host = doc.body.appendChild(doc.createElement('ol'));
  const log = { resumed: [], replanned: 0 };
  const answers = [];
  const deps = { paintQuestion: () => null, releaseQuestion() {}, bindQuestion: () => () => {},
    resume: (index) => { log.resumed.push(index); return new Promise((r) => answers.push(r)); },
    replan: () => { log.replanned += 1; return Promise.resolve({ ok: true }); }, ...extra };
  const lines = stopLinesOf({ asks: [FAILED_ASK], slices: [{ index: 5, state: 'error' }] });
  const paint = () => paintStopList(doc, host, lines, deps);
  paint();
  // Run 10 (D10): a described failed line paints closed; press it open before its body is read.
  if (extra.describe) host.querySelector('li[data-run="5"] button.chat-rc-stop-line')?.click();
  const body = () => host.querySelector('li[data-run="5"] .chat-rc-stop-body');
  return { doc, host, log, paint, body, $: (s) => body().querySelector(s), answer: (r) => answers.shift()(r) };
}

test('D7 stopped, on a failed run\'s line: the line keeps "Run 5 failed"; its body is the stopped stop in both wordings', async () => {
  for (const [wording, title, main, then] of [
    ['technical', 'Your turn: run 5 stopped', 'Resume run 5', 'run 5 goes on and takes in finished work first.'],
    ['plain', 'Your turn: Part five stopped', 'Resume the run', 'the run goes on and takes in finished work first.']]) {
    const t = mountList({ describe: true, rest: true, plain: wording === 'plain', runTitleOf: () => 'Run 5 · Part five' });
    assert.equal(t.host.querySelector('.chat-rc-stop-text').textContent, 'Run 5 failed');
    assert.equal(t.$('.ask-mcard-title')?.textContent, title, wording);
    assert.equal(t.$('.stopa-then')?.textContent, `Then: ${then}`, wording);
    assert.deepEqual([...t.body().querySelectorAll('button')].map((b) => b.textContent), ['Re-plan the rest', main], `${wording}: no second Resume`);
    assert.equal(t.$('.stopa-main').textContent, main);
    t.$('.stopa-main').click();
    await settle();
    assert.deepEqual(t.log.resumed, [5], `${wording}: today's resume of run 5`);
    t.answer({ ok: true });
    await settle();
    t.$('.stopa-other').click();
    await settle();
    assert.equal(t.log.replanned, 1, `${wording}: re-plan`);
    assert.deepEqual(t.log.resumed, [5]);
  }
});

test('the failed line\'s stop: one resume at a time, a refusal is said under it, and a repaint keeps one stop', async () => {
  const t = mountList({ describe: true });
  const main = t.$('.stopa-main');
  assert.ok(main);
  main.click(); main.click();
  await settle();
  assert.deepEqual(t.log.resumed, [5], 'a second press while resuming posts nothing');
  t.answer({ ok: false, error: CLASH });
  await settle();
  assert.equal(t.$('.chat-rc-stop-err').textContent, CLASH);
  assert.equal(t.$('.chat-rc-stop-err').hidden, false);
  t.paint();
  assert.equal(t.body().querySelectorAll('.stopa-actions').length, 1);
});

test('the failed line\'s Re-plan the rest: a refusal is said under it, and both buttons are off while it runs', async () => {
  const pending = [];
  const t = mountList({ describe: true, rest: true, replan: () => new Promise((r) => pending.push(r)) });
  t.$('.stopa-other').click();
  await settle();
  assert.equal(t.$('.stopa-main').disabled, true, 'Resume waits for the re-plan');
  assert.equal(t.$('.stopa-other').disabled, true);
  t.$('.stopa-other').click();
  t.$('.stopa-main').click();
  await settle();
  assert.equal(pending.length, 1, 'a second press posts nothing');
  assert.deepEqual(t.log.resumed, []);
  pending.shift()({ ok: false, error: 'Re-plan is not possible now.' });
  await settle();
  assert.equal(t.$('.chat-rc-stop-err').textContent, 'Re-plan is not possible now.');
  assert.equal(t.$('.chat-rc-stop-err').hidden, false);
  assert.equal(t.$('.stopa-main').disabled, false);
  // A refusal with no text reads the feature controls' own line.
  const u = mountList({ describe: true, rest: true, replan: () => Promise.resolve({ ok: false }) });
  u.$('.stopa-other').click();
  await settle(); await settle();
  assert.equal(u.$('.chat-rc-stop-err').textContent, actions.FAILED);
  // A declined confirm answers { ok: true }: no error line.
  const v = mountList({ describe: true, rest: true });
  v.$('.stopa-other').click();
  await settle(); await settle();
  assert.equal(v.$('.chat-rc-stop-err').hidden, true);
});

test('the failed line offers Re-plan the rest only while the feature does (`rest`)', () => {
  const t = mountList({ describe: true, rest: false });
  assert.deepEqual([...t.body().querySelectorAll('button')].map((b) => b.textContent), ['Resume run 5']);
});

test('the failed line\'s Resume held for its turn: disabled with its reason, no Then', () => {
  const c = controlsOf(FAILED_VIEW({ slices: FAILED_VIEW().slices.map((sl) => (sl.index === 5 ? { ...sl, heldResume: { after: 4 } } : sl)) }));
  assert.equal(c.resumeHeld, 4);
  assert.deepEqual(actions.haltedResumeOf(c, 6), {}, 'another run carries none');
  const t = mountList({ describe: true, rest: true, resumeOf: (i) => actions.haltedResumeOf(c, i) });
  const main = t.$('.stopa-main');
  assert.equal(main.getAttribute('aria-disabled'), 'true');
  assert.ok(main.getAttribute('aria-description'), 'the reason is said to a screen reader');
  assert.equal(main.title, main.getAttribute('aria-description'));
  assert.equal(t.$('.stopa-then'), null);
  main.click();
  assert.deepEqual(t.log.resumed, [], 'a held Resume posts nothing');
});

test('R-qa-11: with no `describe` the failed line keeps today\'s Resume, byte for byte', () => {
  const t = mountList({ plain: true, runTitleOf: () => 'Part five' });
  assert.equal(t.body().innerHTML, TODAY_FAILED);
});
