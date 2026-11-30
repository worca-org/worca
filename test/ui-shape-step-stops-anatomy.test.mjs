// test/ui-shape-step-stops-anatomy.test.mjs — the Start, Requirements, Prototype and Split cards drawn from the shared
// description (deps.describe): for each of the twelve rows of brief D7 the title, main, Then and other in both wordings,
// what each button posts (today's answer for that option), what moved to the card's ⋯, and the off Agree.
// Harness: the real bodies in a fresh jsdom document per mount, with the flags on its <html>; no app boot.
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { useDomRelease } from './helpers/jsdom-release.mjs';
import { renderCareStart } from '../ui/public/shape/proposal.mjs';
import { renderPlanBody } from '../ui/public/shape/plan-body.mjs';
import { renderPrototypeBody } from '../ui/public/shape/prototype-body.mjs';
import { renderOutlineBody } from '../ui/public/shape/outline-body.mjs';
import { answerFieldOpen } from '../ui/public/shape/step-card.mjs';
import { closeMenus } from '../ui/public/workflows/menu.mjs';
import { _resetAnswerer } from '../ui/public/answerer.mjs';
import { objectionFeedback, outlineFixAllFeedback, checkSlices, settleLeftOut } from '../src/shared/shape/slices.mjs';

const trackDom = useDomRelease(afterEach);
afterEach(() => { closeMenus(); _resetAnswerer(); });
const flush = () => new Promise((r) => setTimeout(r, 0));
const HOST_TITLE = 'the host\'s own title';

// ---- the mounts ------------------------------------------------------------------------------------------------------

function newDoc(flags = 'shaperSmallRuns design') {
  return trackDom(new JSDOM(`<!doctype html><html data-flags="${flags}"><body></body></html>`, { pretendToBeVisual: true })).window.document;
}
/** A shown question panel in a fresh document, with the deps every step card gets and the posts it makes. */
function host({ flags, submit, plain = false, ...extra } = {}) {
  const doc = newDoc(flags);
  const root = doc.body.appendChild(doc.createElement('div'));
  const panel = root.appendChild(doc.createElement('div'));
  panel.className = 'qpanel';
  const posts = [];
  const confirms = [];
  let primaries = 0;
  panel.addEventListener('step-primary', () => { primaries += 1; });
  const deps = { doc, run: {}, extras: true, fetchPlan: async () => null, title: HOST_TITLE, describe: true, plain,
    submit: (p) => { posts.push(p); return submit ? submit(p) : Promise.resolve(true); },
    confirm: async (o) => { confirms.push(o); return true; }, ...extra };
  return { doc, root, panel, deps, posts, confirms, primaries: () => primaries,
    $: (s) => panel.querySelector(s), $$: (s) => [...panel.querySelectorAll(s)] };
}
function careCard(pq, o = {}) {
  const m = host(o);
  renderCareStart(m.doc, pq, { ...m.deps, chip: 'Start' }).render(m.panel);
  return m;
}
function reqCard(pq, o = {}) {
  const m = host(o);
  renderPlanBody(m.panel, pq, { ...m.deps, chip: 'Requirements' });
  return m;
}
function protoCard(prototype, o = {}) {
  const m = host(o);
  renderPrototypeBody(m.panel, { id: 'proto-1', kind: 'prototype', prototype }, { ...m.deps, chip: 'Prototype' });
  return m;
}
function splitCard(pq, o = {}) {
  const m = host(o);
  renderOutlineBody(m.panel, pq, { ...m.deps, chip: 'Runs' });
  return m;
}

// ---- the fixtures ----------------------------------------------------------------------------------------------------

const careEst = (costUsd) => ({ costUsd, minutes: 10, perRun: costUsd });
const CARE_PQ = () => ({ id: 'care-1', kind: 'care', care: {
  size: 'large', facts: { touches: ['payments'], requirements: 16, subsystems: [], screens: false, size: 'large' },
  pick: { position: 'thorough', reason: 'Worca picks Thorough: it touches payments' },
  positions: { lean: { description: 'Lean does', estimate: careEst(18) }, balanced: { description: 'Balanced does', estimate: careEst(18) }, thorough: { description: 'Thorough does', estimate: careEst(24) } },
  estimateCap: null,
  history: { lean: { enough: false, features: 0, line: 'Lean: not enough history yet' }, balanced: { enough: false, features: 0, line: 'Balanced: not enough history yet' },
    thorough: { enough: false, features: 0, line: 'Thorough: not enough history yet' } },
  names: { everyday: 'Sonnet', strong: 'Opus', second: 'GPT' }, modelsLine: null } });

const SIX = [
  ['R-po-1', 'A person can export their own runs as CSV'], ['R-arch-1', 'The export reads the stored runs only'],
  ['R-sec-1', 'The export never includes secrets'], ['R-ux-1', 'The export button says what it downloads'],
  ['R-comp-1', 'The export is logged for audit'], ['R-rel-1', 'The export ships behind a flag'],
];
/** No `ux` id and no screen word: no prototype comes next. */
const NO_SCREENS = [['R-po-1', 'A person can export their own runs as CSV'], ['R-arch-1', 'The export reads the stored runs only']];
const criteria = ({ list = SIX, noExample = [], failing = [] } = {}) => {
  const items = list.map(([id, text]) => ({ id, label: `${id} · ${text}`, pass: true, example: noExample.includes(id) ? null : `case for ${id}` }));
  for (const id of noExample) items.push({ id, label: `${id} · no example`, pass: false, code: 'no-example', detail: 'no example yet' });
  for (const id of failing) items.push({ id, label: `${id} · listed twice`, pass: false });
  return { ok: !noExample.length && !failing.length, passed: list.length, total: items.length, items, criteria: list.map(([id, text]) => ({ id, text })) };
};
const REQ_PQ = (over = {}) => ({ id: 'q-req-1', kind: 'plan', nodeId: 'requirements', executionId: 'e1',
  plan: { file: '/x/requirements.md', round: 1, revisable: true, nodeId: 'requirements', smallRuns: true, roleNode: 'n_reqroles', criteria: criteria(), decisions: [], lead: 'architect', ...over } });
const NO_EXAMPLE = '1 requirement has no example yet: ask for changes';

const REQS = [{ id: 'R-ux-1', text: 'The template editor shows a preview' }, { id: 'R-ux-2', text: 'The preview shows light mode' }];
const SCREENS = [{ section: 'editor', name: 'Template editor', ids: ['R-ux-1'], pieces: [{ tag: 'h1', text: 'Editor' }] },
  { section: 'preview', name: 'Preview', ids: ['R-ux-2'], pieces: [{ tag: 'h1', text: 'Preview' }] }];
const OFFERED = (primary = 'build') => ({ moment: 'offered', offer: { primary, menu: primary === 'skip' ? 'build' : 'skip', review: false }, requirements: REQS, screenIds: ['R-ux-1', 'R-ux-2'] });
const FAILED = { moment: 'failed', findings: [{ role: 'design', text: 'the build timed out', objection: false }] };
const BUILT = { moment: 'built', offer: { primary: 'build', menu: 'skip', review: false }, screens: SCREENS, costUsd: 2.8, designId: 'd_1', findings: [] };
const REMARK = { moment: 'remark', remark: { id: 'R-ux-2', text: 'show dark mode',
  proposed: { text: 'The preview shows dark mode', example: 'Dark theme: dark preview', was: 'The preview shows light mode' } } };

const slice = (id, requirements, dependsOn = []) => ({ id, title: `Slice ${id}`, goal: `Make ${id} possible for people`, inScope: ['a'], outOfScope: ['b'],
  acceptance: ['GET /api/x returns 200'], dependsOn, requirements, estimate: 'medium' });
const AGREED = ['R-po-1', 'R-po-2', 'R-qa-1', 'R-sec-1'].map((id) => ({ id, text: `text of ${id}` }));
const SPLIT_REQS = AGREED.map((a) => ({ ...a, example: `example of ${a.id}`, role: a.id.startsWith('R-qa') ? 'QA' : a.id.startsWith('R-sec') ? 'Security' : 'Product' }));
const outline = (slices, confirmed = []) => ({ why: 'w', slices, agreed: AGREED, leftOut: [], confirmed });
const FOUR = outline([slice('s1', ['R-po-1']), slice('s2', ['R-po-2'], ['s1']), slice('s3', ['R-qa-1'], ['s2']), slice('s4', ['R-sec-1'], ['s3'])]);
const TWO = outline([slice('s1', ['R-po-1', 'R-po-2']), slice('s2', ['R-qa-1'], ['s1'])], [{ id: 'R-sec-1', role: 'Security' }]);
const ONE = outline([slice('s1', ['R-po-1', 'R-po-2', 'R-qa-1', 'R-sec-1'])]);
/** A confirm by a role that cannot confirm: a rule nobody can waive. */
const ROLE_BROKEN = outline(TWO.slices, [{ id: 'R-sec-1', role: 'Legal' }]);
const OPEN = { id: 'f2', severity: 'major', section: 'split', fix: 'Too many runs for one export', status: 'open', ids: [] };
const challenge = (open = []) => ({ roles: [{ key: 'product', label: 'Product', findings: [] }, { key: 'devil', label: 'Challenger', findings: open }], challenger: true, rounds: 1, open: open.length });
const SPLIT_PQ = (o, over = {}) => ({ id: 'q-split-1', kind: 'plan', nodeId: 'plan', executionId: 'e1',
  plan: { port: 'plan', round: 1, revisable: true, nodeId: 'plan', outline: o, smallRuns: true, care: 'balanced', runSize: 3, requirements: SPLIT_REQS, challenge: challenge(), ...over } });
const OBJECTIONS_ANSWER = objectionFeedback([{ ...OPEN, label: 'Challenger' }]);

// ---- reading a card --------------------------------------------------------------------------------------------------

const textOf = (m, sel) => m.$(sel)?.textContent ?? null;
const shownPrimaries = (m) => m.$$('.btn-primary').filter((b) => !b.closest('[hidden]'));
const isOff = (b) => b.getAttribute('aria-disabled') === 'true';
const read = (m) => ({ title: textOf(m, '.ask-mcard-title'), main: textOf(m, '.stopa-main'), then: textOf(m, '.stopa-then'), other: textOf(m, '.stopa-other') });

/** Presses `sel`. `typed`: the button opens the card's field and posts nothing until Send changes. */
async function press(m, sel, typed) {
  const b = m.$(sel);
  assert.ok(b, `${sel} is drawn`);
  b.click();
  await flush();
  if (!typed) return;
  assert.deepEqual(m.posts, [], 'opening the field posts nothing');
  assert.equal(m.$('.plan-typed').hidden, false, 'the field opens');
  m.$('.plan-feedback').value = typed;
  m.$('.plan-revise').click();
  await flush();
}
function openMenu(m) {
  const more = m.$('.plan-more');
  assert.ok(more, 'the card has a ⋯');
  more.click();
  const items = [...m.doc.querySelectorAll('.wfv-menu .wfv-menu-item')];
  return { labels: items.map((b) => b.textContent), pick: (label) => items.find((b) => b.textContent === label).click(), close: () => closeMenus() };
}
function rowMenu(m, i, label) {
  m.$$('.outline-row-more')[i].click();
  [...m.doc.querySelectorAll('.wfv-menu .wfv-menu-item')].find((b) => b.textContent === label).click();
}

// ---- the table: the twelve rows of D7 --------------------------------------------------------------------------------
// `post` per button: the payload today's card posts for that option; `typed` the words sent through the card's field.

const ROWS = [
  { name: 'Start', card: (o) => careCard(CARE_PQ(), o), title: 'Your turn: pick the effort', main: 'Start requirements',
    then: 'the roles write the requirements.', other: null,
    onMain: { post: { care: { position: 'thorough' } }, hook: 'care-go' } },
  { name: 'Requirements', card: (o) => reqCard(REQ_PQ(), o), title: 'Your turn: agree 6 requirements', main: 'Agree 6 requirements',
    then: 'the prototype is offered. A requirement can still change later.', other: 'Ask for changes',
    onMain: { post: { decision: 'approve', decisions: {} }, hook: 'plan-approve' },
    onOther: { typed: 'Add a size limit', post: { decision: 'revise', feedback: 'Add a size limit', decisions: {} }, hook: 'plan-ask-changes' } },
  // The failing stop's main is on, so it keeps its Then line (D4 drops it only while the main button is off).
  { name: 'Requirements, a check fails', card: (o) => reqCard(REQ_PQ({ criteria: criteria({ noExample: ['R-po-1'] }) }), o),
    title: 'Your turn: fix 1 requirement', main: 'Ask for changes to 1 requirement', then: 'the roles write another round.', other: 'Agree 5 requirements',
    onMain: { typed: 'Name an example', post: { decision: 'revise', feedback: 'Name an example', decisions: {} }, hook: 'plan-ask-changes' },
    onOther: { off: NO_EXAMPLE, hook: 'plan-approve' } },
  { name: 'Prototype offered, Balanced or Thorough', card: (o) => protoCard(OFFERED('build'), o), title: 'Your turn: prototype the screens first?',
    main: 'Build the prototype', then: 'Design\'s agents build the screens; you confirm before the split.', other: 'Skip the prototype',
    onMain: { post: { decision: 'build' }, hook: 'proto-go' }, onOther: { post: { decision: 'skip' } } },
  { name: 'Prototype offered, Lean', card: (o) => protoCard(OFFERED('skip'), o), title: 'Your turn: skip the prototype?', main: 'Skip the prototype',
    then: 'the split follows now. Cannot be undone.', other: 'Build the prototype',
    onMain: { post: { decision: 'skip' }, hook: 'proto-go' }, onOther: { post: { decision: 'build' } } },
  { name: 'Prototype did not build', card: (o) => protoCard(FAILED, o), title: 'Your turn: the prototype did not build',
    main: 'Build the prototype again', then: 'Design starts a fresh build.', other: 'Skip the prototype',
    onMain: { post: { decision: 'build' } }, onOther: { post: { decision: 'skip' } } },
  { name: 'Prototype built', card: (o) => protoCard(BUILT, o), title: 'Your turn: confirm the prototype', main: 'Confirm the prototype of 2 screens',
    then: 'this version becomes the reference; the split follows. No undo.', other: null,
    onMain: { post: { decision: 'confirm' }, hook: 'proto-confirm' } },
  { name: 'A remark changes a requirement', card: (o) => protoCard(REMARK, o), title: 'Your turn: change R-ux-2?',
    main: 'Change R-ux-2 and rebuild its screens', then: 'the requirement is rewritten and Design rebuilds its screens.', other: 'Keep R-ux-2 as it is',
    plain: { title: 'Your turn: change the requirement?', main: 'Change it and rebuild its screens', other: 'Keep it as it is' },
    onMain: { post: { decision: 'change' }, hook: 'proto-change' }, onOther: { post: { decision: 'keep' } } },
  { name: 'Split', card: (o) => splitCard(SPLIT_PQ(FOUR), o), title: 'Your turn: approve 4 runs', main: 'Start 4 runs, one after another',
    then: 'run 1 starts now, the rest follow. Pause and Stop stay.', other: 'Ask for changes',
    onMain: { post: { decision: 'approve' }, hook: 'outline-approve' },
    onOther: { typed: 'fewer runs', post: { decision: 'revise', feedback: 'fewer runs' }, hook: 'plan-ask-changes' } },
  { name: 'Split, objections open', card: (o) => splitCard(SPLIT_PQ(FOUR, { challenge: challenge([OPEN]) }), o), title: 'Your turn: 1 objection is open',
    main: 'Start 4 runs and keep the split', then: 'run 1 starts now. Recorded as 1 objection kept.', other: 'Ask for changes',
    onMain: { post: { decision: 'approve', openObjections: 'kept' }, hook: 'outline-approve' },
    onOther: { post: { decision: 'revise', feedback: OBJECTIONS_ANSWER } } },
  { name: 'Split, a rule nobody can waive fails', card: (o) => splitCard(SPLIT_PQ(ROLE_BROKEN), o), title: 'Your turn: fix the split', main: null,
    then: null, other: 'Ask for changes',
    onOther: { typed: 'drop the confirm', post: { decision: 'revise', feedback: 'drop the confirm' }, hook: 'plan-ask-changes' } },
  { name: 'Split, one run left', card: (o) => splitCard(SPLIT_PQ(ONE), o), title: 'Your turn: plan it as one?', main: 'Plan it as one',
    then: 'the whole task is planned as one run.', other: 'Ask for changes',
    onMain: { post: { decision: 'approve' }, hook: 'outline-approve' },
    onOther: { typed: 'split it again', post: { decision: 'revise', feedback: 'split it again' }, hook: 'plan-ask-changes' } },
];

for (const row of ROWS) {
  for (const wording of ['technical', 'plain']) {
    test(`R-po-4 (${wording}): ${row.name}: the card draws the title, one main, the Then line and at most one other`, () => {
      const m = row.card({ plain: wording === 'plain' });
      const want = { title: row.title, main: row.main, then: row.then, other: row.other, ...(wording === 'plain' ? row.plain : {}) };
      assert.deepEqual(read(m), { ...want, then: want.then ? `Then: ${want.then}` : null });
      assert.equal(m.$$('.stopa-actions').length, 1, 'one action row');
      assert.equal(m.$$('.qpanel-foot').length, 1, 'and no foot beside it');
      const bar = m.$('.stopa-actions');
      assert.ok(bar.classList.contains('qpanel-foot') && bar.classList.contains('plan-actions'), 'the foot the focus rule reads');
      for (const b of bar.querySelectorAll('button')) {
        assert.ok(['stopa-main', 'stopa-other', 'plan-more'].some((c) => b.classList.contains(c)), `${b.textContent}: no button beside the anatomy and the ⋯`);
      }
      assert.equal(shownPrimaries(m).length, want.main ? 1 : 0, shownPrimaries(m).map((b) => b.textContent).join(' | '));
      assert.equal(bar.hasAttribute('data-no-primary'), !want.main);
    });
  }
  if (row.onMain) {
    test(`R-po-4: ${row.name}: the main button posts today's answer`, async () => {
      const m = row.card({});
      if (row.onMain.hook) assert.ok(m.$(`.stopa-main.${row.onMain.hook}`), `the main keeps its hook .${row.onMain.hook}`);
      await press(m, '.stopa-main', row.onMain.typed);
      assert.deepEqual(m.posts, [row.onMain.post]);
    });
  }
  if (row.onOther) {
    test(`R-po-4: ${row.name}: the other button ${row.onOther.off ? 'is off with the app\'s reason and posts nothing' : 'posts today\'s answer'}`, async () => {
      const m = row.card({});
      if (row.onOther.hook) assert.ok(m.$(`.stopa-other.${row.onOther.hook}`), `the other keeps its hook .${row.onOther.hook}`);
      await press(m, '.stopa-other', row.onOther.typed);
      if (row.onOther.off) {
        assert.deepEqual(m.posts, []);
        assert.equal(m.$('.stopa-other').getAttribute('title'), row.onOther.off);
      } else assert.deepEqual(m.posts, [row.onOther.post]);
    });
  }
}

// ---- Start -----------------------------------------------------------------------------------------------------------

test('Start: the main posts the picked effort, the Estimate row stays and the card has no ⋯', async () => {
  const m = careCard(CARE_PQ());
  assert.ok(m.$('.stopa-main'), 'the described row');
  assert.ok(m.$('.rd-kv-row[data-fact="estimate"]'), 'D3: the Estimate row stays');
  assert.equal(m.$('.plan-more'), null);
  assert.deepEqual(m.$$('.stopa-actions button').map((b) => b.textContent), ['Start requirements'], 'the step\'s one action');
  const radio = m.$$('[role="radiogroup"] [role="radio"]')[1];
  radio.click();
  await press(m, '.stopa-main');
  assert.deepEqual(m.posts, [{ care: { position: 'balanced' } }]);
});

test('Start: while the answer is in flight the main is busy; a refused answer says why and gives the button back', async () => {
  let done;
  const m = careCard(CARE_PQ(), { submit: () => new Promise((r) => { done = r; }) });
  const main = m.$('.stopa-main');
  assert.ok(main, 'the described row');
  main.click();
  assert.equal(main.disabled, true);
  main.click();
  assert.equal(m.posts.length, 1, 'one post at a time');
  done('this question is no longer pending');
  await flush(); await flush();
  assert.equal(m.$('.stopa-main').disabled, false);
  assert.match(m.$('.plan-err').textContent, /Not sent: this question is no longer pending/);
});

// ---- Requirements ----------------------------------------------------------------------------------------------------

test('R-qa-11: while a check fails, Agree m requirements is aria-disabled, reachable by Tab, says the reason as tooltip and aria-description, and nowhere in view', async () => {
  const m = reqCard(REQ_PQ({ criteria: criteria({ noExample: ['R-po-1'] }) }));
  const agree = m.$('.stopa-other');
  assert.ok(agree, 'Agree is the other button');
  assert.equal(agree.textContent, 'Agree 5 requirements');
  assert.equal(agree.getAttribute('aria-disabled'), 'true');
  assert.equal(agree.getAttribute('title'), NO_EXAMPLE);
  assert.equal(agree.getAttribute('aria-description'), NO_EXAMPLE);
  assert.equal(agree.hasAttribute('disabled'), false);
  assert.notEqual(agree.getAttribute('tabindex'), '-1');
  agree.focus();
  assert.equal(m.doc.activeElement, agree);
  agree.click();
  await flush();
  assert.deepEqual(m.posts, []);
  assert.equal(m.panel.textContent.includes(NO_EXAMPLE), false, 'no visible reason line');
  assert.equal(m.$('.qanswered')?.textContent || '', '');
  assert.equal(m.$('.plan-more'), null, 'the Requirements card has no ⋯');
});

test('two failing requirements: "fix 2 requirements", and the off Agree keeps the app\'s "2 to fix" reason', () => {
  const m = reqCard(REQ_PQ({ criteria: criteria({ failing: ['R-po-1', 'R-arch-1'] }) }));
  assert.deepEqual(read(m), { title: 'Your turn: fix 2 requirements', main: 'Ask for changes to 2 requirements',
    then: 'Then: the roles write another round.', other: 'Agree 4 requirements' });
  assert.equal(m.$('.stopa-other').title, '2 to fix: ask for changes');
  assert.equal(m.$('.stopa-other').getAttribute('aria-description'), '2 to fix: ask for changes');
  assert.equal(m.panel.textContent.includes('2 to fix: ask for changes'), false);
});

test('a failing check on a card that cannot be revised: Agree is the off main, with no other button and no Then line', async () => {
  const m = reqCard(REQ_PQ({ revisable: false, criteria: criteria({ noExample: ['R-po-1'] }) }));
  assert.deepEqual(read(m), { title: 'Your turn: fix 1 requirement', main: 'Agree 5 requirements', then: null, other: null });
  const main = m.$('.stopa-main');
  assert.ok(isOff(main));
  assert.equal(main.title, '1 requirement has no example yet');
  assert.equal(main.getAttribute('aria-description'), '1 requirement has no example yet');
  main.click();
  await flush();
  assert.deepEqual(m.posts, []);
});

test('Requirements Then: no screen requirement, or Design off, reads "the runs are proposed"', () => {
  const PROPOSED = 'Then: the runs are proposed. A requirement can still change later.';
  assert.equal(textOf(reqCard(REQ_PQ({ criteria: criteria({ list: NO_SCREENS }) })), '.stopa-then'), PROPOSED);
  assert.equal(textOf(reqCard(REQ_PQ(), { flags: 'shaperSmallRuns' }), '.stopa-then'), PROPOSED);
});

test('Requirements Ask for changes: the row hides while the field is open (the bar draws no primary); Cancel brings it back with the focus', () => {
  const m = reqCard(REQ_PQ());
  const ask = m.$('.stopa-other');
  assert.ok(ask, 'the described row');
  ask.focus();
  ask.click();
  assert.equal(m.$('.stopa-actions').hidden, true);
  assert.equal(answerFieldOpen(m.root), true);
  assert.equal(m.doc.activeElement, m.$('.plan-feedback'));
  m.$('.plan-typed-cancel').click();
  assert.equal(m.$('.stopa-actions').hidden, false);
  assert.equal(m.$('.plan-typed').hidden, true);
  assert.equal(m.doc.activeElement, m.$('.stopa-other'));
});

test('Requirements while the lead loads: Agree is off with "Loading your role…" and no Then; once the decisions show it is on, with its Then, and posts the picks', async () => {
  _resetAnswerer({ timeoutMs: 5000 });   // answered by hand below; short, so a failing card does not hold the process
  let answer;
  const decisions = [{ id: 'd-1', text: 'Email in export', options: [{ value: 'leave-out', label: 'Leave them out' }, { value: 'include', label: 'Include them' }], recommended: 'leave-out' }];
  const m = reqCard(REQ_PQ({ lead: undefined, decisions }), { fetch: () => new Promise((r) => { answer = r; }) });
  const off = m.$('.stopa-main');
  assert.ok(off, 'the described row');
  assert.equal(off.textContent, 'Agree 6 requirements');
  assert.ok(isOff(off));
  assert.equal(off.title, 'Loading your role…');
  assert.equal(off.getAttribute('aria-description'), 'Loading your role…');
  assert.equal(m.$('.stopa-then'), null);
  assert.equal(m.$('.qanswered')?.textContent || '', '');
  off.click();
  await flush();
  assert.deepEqual(m.posts, []);
  const before = m.primaries();
  await flush();
  answer({ ok: true, json: async () => ({ lead: 'architect' }) });
  await flush(); await flush();
  assert.equal(m.$$('.stopa-actions').length, 1, 'the row is repainted, not repeated');
  assert.equal(isOff(m.$('.stopa-main')), false);
  assert.equal(m.$('.stopa-main').hasAttribute('title'), false);
  assert.equal(textOf(m, '.stopa-then'), 'Then: the prototype is offered. A requirement can still change later.');
  assert.ok(m.primaries() > before, 'the host\'s bar is told (step-primary)');
  await press(m, '.stopa-main');
  assert.deepEqual(m.posts, [{ decision: 'approve', decisions: { 'd-1': 'leave-out' } }]);
});

test('Requirements: Ask for changes opened while the lead loads stays open when the row repaints; Cancel brings the new row back', async () => {
  _resetAnswerer({ timeoutMs: 5000 });
  let answer;
  const decisions = [{ id: 'd-1', text: 'Email in export', options: [{ value: 'leave-out', label: 'Leave them out' }, { value: 'include', label: 'Include them' }], recommended: 'leave-out' }];
  const m = reqCard(REQ_PQ({ lead: undefined, decisions }), { fetch: () => new Promise((r) => { answer = r; }) });
  m.$('.stopa-other').click();
  assert.equal(answerFieldOpen(m.root), true);
  await flush();
  answer({ ok: true, json: async () => ({ lead: 'architect' }) });
  await flush(); await flush();
  const shown = (el) => !el.closest('[hidden]');
  assert.deepEqual(m.$$('.btn-primary').filter(shown).map((b) => b.textContent), ['Send changes'], 'one live primary');
  assert.equal(answerFieldOpen(m.root), true);
  const ask = m.$('.stopa-other');
  assert.equal(ask.getAttribute('aria-expanded'), 'true');
  m.$('.plan-typed-cancel').click();
  assert.equal(m.$('.stopa-actions').hidden, false);
  assert.equal(ask.hidden, false);
  assert.equal(ask.getAttribute('aria-expanded'), 'false');
  assert.equal(m.doc.activeElement, ask, 'Cancel refocuses the connected button');
});

// ---- Prototype -------------------------------------------------------------------------------------------------------

for (const [name, moment] of [['offered', OFFERED('build')], ['offered under Lean', OFFERED('skip')], ['built', BUILT], ['remark', REMARK]]) {
  test(`D8: the Prototype's ⋯ (${name}) holds Stop only, after the main; Stop confirms and posts today's answer`, async () => {
    const m = protoCard(moment);
    assert.equal(m.$('.stopa-actions')?.lastElementChild, m.$('.plan-more'), 'the ⋯ closes the action row');
    const menu = openMenu(m);
    assert.deepEqual(menu.labels, ['Stop']);
    menu.pick('Stop');
    await flush();
    assert.equal(m.confirms.length, 1);
    assert.deepEqual(m.posts, [{ decision: 'stop' }]);
  });
}

test('Prototype did not build: its findings read as a quote, with no option list and no ⋯', () => {
  const m = protoCard(FAILED);
  assert.ok(m.$('.stopa-actions'), 'the described row');
  assert.match(textOf(m, '.proto-quote') || '', /the build timed out/);
  assert.equal(m.$('.qopt'), null);
  assert.equal(m.$('[data-qpanel-submit]'), null);
  assert.equal(m.$('.plan-more'), null);
});

test('Prototype built: the remark field and Send remark stay above the row and post the remark', async () => {
  const m = protoCard(BUILT);
  const field = m.$('.proto-remark-field');
  const row = m.$('.stopa-actions');
  assert.ok(field && row);
  assert.ok(field.compareDocumentPosition(row) & m.doc.defaultView.Node.DOCUMENT_POSITION_FOLLOWING, 'the field is above the row');
  field.value = 'Preview should show dark mode';
  field.dispatchEvent(new m.doc.defaultView.Event('input', { bubbles: true }));
  await press(m, '.proto-remark-send');
  assert.deepEqual(m.posts, [{ decision: 'remark', remark: 'Preview should show dark mode' }]);
});

test('plain wording shows no requirement id in the Prototype\'s rows; technical keeps them', () => {
  for (const [name, moment, id] of [['offered', OFFERED('build'), 'R-ux-1'], ['remark', REMARK, 'R-ux-2']]) {
    const plain = protoCard(moment, { plain: true });
    assert.ok(plain.$('.stopa-actions'), `${name}: the described row`);
    assert.equal(plain.panel.textContent.includes(id), false, `${name}: plain`);
    assert.ok(protoCard(moment).panel.textContent.includes(id), `${name}: technical`);
  }
});

test('the read-only Prototype panel shows the described title and no action row, and still says where to answer', () => {
  for (const [moment, title] of [[OFFERED('build'), 'Your turn: prototype the screens first?'], [FAILED, 'Your turn: the prototype did not build'],
    [BUILT, 'Your turn: confirm the prototype'], [REMARK, 'Your turn: change R-ux-2?']]) {
    const m = protoCard(moment, { readOnly: true, answerHref: '#feature/feat_1' });
    assert.equal(textOf(m, '.ask-mcard-title'), title);
    assert.equal(m.$('.stopa-actions'), null);
    assert.equal(m.$$('button').filter((b) => /stopa-|plan-more|proto-remark-send/.test(b.className)).length, 0);
    assert.equal(textOf(m, 'a.link'), 'Answer it on the feature page');
  }
});

// ---- Split -----------------------------------------------------------------------------------------------------------

const MENU = ['Don\'t split (plan it as one)', 'Stop'];

test('D8: the Split\'s ⋯ holds Don\'t split and Stop after the main; each posts today\'s answer', async () => {
  const m = splitCard(SPLIT_PQ(FOUR));
  assert.equal(m.$('.stopa-actions')?.lastElementChild, m.$('.plan-more'), 'the ⋯ closes the action row');
  let menu = openMenu(m);
  assert.deepEqual(menu.labels, MENU, 'nothing fails: no Fix all');
  menu.pick('Don\'t split (plan it as one)');
  await flush();
  assert.deepEqual(m.posts, [{ decision: 'flat' }]);
  menu = openMenu(m);
  menu.pick('Stop');
  await flush();
  assert.equal(m.confirms.length, 1);
  assert.deepEqual(m.posts[1], { decision: 'stop' });
});

test('D8: with a failing check the Split\'s ⋯ leads with Fix all, which sends the checks back', async () => {
  const m = splitCard(SPLIT_PQ(ONE));
  assert.ok(m.$('.stopa-actions .plan-more'), 'the ⋯ is in the action row');
  const menu = openMenu(m);
  assert.deepEqual(menu.labels, ['Fix all', ...MENU]);
  menu.pick('Fix all');
  await flush();
  const check = checkSlices(settleLeftOut(ONE), { smallRuns: true, care: 'balanced' });
  assert.deepEqual(m.posts, [{ decision: 'revise', feedback: outlineFixAllFeedback(check.items) }]);
});

test('Split objections: the rows stay and there is no option list: the two buttons are the two answers', () => {
  const m = splitCard(SPLIT_PQ(FOUR, { challenge: challenge([OPEN]) }));
  assert.ok(m.$('.stopa-main'), 'the described row');
  assert.equal(m.$('.chat-q'), null);
  assert.equal(m.$('.qopt'), null);
  assert.equal(m.panel.textContent.split('Too many runs for one export').length - 1, 1, 'the open objection appears once');
  assert.ok(m.$('.split-objection-rows'));
  assert.deepEqual(openMenu(m).labels, MENU);
});

test('Split with one run and open objections: "Plan it as one", still recorded as kept', async () => {
  const m = splitCard(SPLIT_PQ(ONE, { challenge: challenge([OPEN]) }));
  assert.equal(textOf(m, '.ask-mcard-title'), 'Your turn: plan it as one?');
  await press(m, '.stopa-main');
  assert.deepEqual(m.posts, [{ decision: 'approve', openObjections: 'kept' }]);
});

test('Split edits move the counts at once: merge, then "Start 3 runs" posts the edits; Undo goes back with the focus on the main', async () => {
  const m = splitCard(SPLIT_PQ(FOUR));
  assert.equal(textOf(m, '.stopa-main'), 'Start 4 runs, one after another');
  rowMenu(m, 0, 'Merge with next');
  assert.equal(textOf(m, '.ask-mcard-title'), 'Your turn: approve 3 runs');
  assert.equal(textOf(m, '.stopa-main'), 'Start 3 runs, one after another');
  assert.equal(m.$$('.stopa-actions').length, 1);
  await press(m, '.stopa-main');
  assert.deepEqual(m.posts, [{ decision: 'approve', edits: [{ op: 'merge', id: 's1' }] }]);
  m.$('.outline-undo').click();
  assert.equal(textOf(m, '.ask-mcard-title'), 'Your turn: approve 4 runs');
  assert.equal(m.doc.activeElement, m.$('.stopa-main'));
});

test('Split merged down to one run becomes "Plan it as one" and posts the approve answer with the edits', async () => {
  const m = splitCard(SPLIT_PQ(TWO));
  rowMenu(m, 0, 'Merge with next');
  assert.deepEqual(read(m), { title: 'Your turn: plan it as one?', main: 'Plan it as one',
    then: 'Then: the whole task is planned as one run.', other: 'Ask for changes' });
  await press(m, '.stopa-main');
  assert.deepEqual(m.posts, [{ decision: 'approve', edits: [{ op: 'merge', id: 's1' }] }]);
});

test('R-qa-10: a refused Split has no main until its rule is met: a confirm brings it back and is announced; Undo removes it and focuses the failing row', async () => {
  const m = splitCard(SPLIT_PQ(ROLE_BROKEN));
  assert.deepEqual(read(m), { title: 'Your turn: fix the split', main: null, then: null, other: 'Ask for changes' });
  assert.equal(shownPrimaries(m).length, 0);
  assert.equal(answerFieldOpen(m.root), true, 'the host\'s bar draws no primary');
  assert.deepEqual(openMenu(m).labels, ['Fix all', ...MENU]);
  closeMenus();
  m.$('.split-confirm').click();
  [...m.doc.querySelectorAll('.wfv-menu .wfv-menu-item')].find((b) => b.textContent === 'Security').click();
  assert.equal(textOf(m, '.ask-mcard-title'), 'Your turn: approve 2 runs');
  assert.equal(textOf(m, '.stopa-main'), 'Start 2 runs, one after another');
  assert.equal(textOf(m, '.split-live'), 'The split can be approved now');
  assert.equal(answerFieldOpen(m.root), false);
  await press(m, '.stopa-main');
  assert.deepEqual(m.posts, [{ decision: 'approve', edits: [{ op: 'confirm', id: 'R-sec-1', role: 'Security' }] }]);
  m.$('.outline-undo').click();
  assert.equal(m.$('.stopa-main'), null);
  assert.equal(m.$('.stopa-then'), null);
  assert.equal(answerFieldOpen(m.root), true);
  assert.equal(m.doc.activeElement, m.$('.split-confirm'));
});

test('a Split that cannot be revised has no Ask for changes; refused too, it has no button but the ⋯', () => {
  const m = splitCard(SPLIT_PQ(FOUR, { revisable: false }));
  assert.equal(textOf(m, '.stopa-main'), 'Start 4 runs, one after another');
  assert.equal(m.$('.stopa-other'), null);
  const refused = splitCard(SPLIT_PQ(ROLE_BROKEN, { revisable: false }));
  assert.equal(textOf(refused, '.ask-mcard-title'), 'Your turn: fix the split');
  assert.equal(refused.$('.stopa-main'), null);
  assert.equal(refused.$('.stopa-other'), null);
  assert.deepEqual([...refused.$('.stopa-actions').querySelectorAll('button')].map((b) => b.classList.contains('plan-more')), [true]);
  assert.equal(answerFieldOpen(refused.root), true);
});
