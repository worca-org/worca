// test/ui-run-status-card.test.mjs — the one status block (ui/public/run-status-card.mjs, runs redesign slice 4): the
// status text, the dot or symbol, the bars per state (D20), the model actions (D4), member rows and ship lines.
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { useDomRelease } from './helpers/jsdom-release.mjs';
import { checkRows } from './helpers/rows.mjs';
import { runModel, groupModel } from '../src/shared/run-model.mjs';
import { statusText, memberStatusText, kindLabel, paintRunStatus, paintStateLine, stateLineParts, syncActions, pauseResumeOwn, renderMemberRows, groupShipLine, statusSplit } from '../ui/public/run-status-card.mjs';
import { RUN_STATE_ROWS, NOW, REPLAY_FRAMES } from './helpers/run-states.mjs';
import { readStyleCss } from '../src/core/read-style-css.mjs';

const trackDom = useDomRelease(afterEach);
const dom = () => trackDom(new JSDOM('<!doctype html><body></body>')).window.document;

test('statusText: the word leads only when the line does not already say it', async () => {
  await checkRows(RUN_STATE_ROWS.map(({ state, run }) => ({ name: state, run: () => {
    const m = runModel(run, { now: NOW, timeZone: 'UTC' });
    const t = statusText(m);
    assert.equal(t.line, m.line);
    assert.equal(t.text.toLowerCase().split(m.word.toLowerCase()).length - 1, 1, `${state}: the word appears exactly once`);
  } })));
});

test('statusText: head and detail split the line; text stays the one-line form', () => {
  const rows = [
    [{ word: 'Needs you', line: 'Needs you · 1 question' }, 'Needs you', '1 question'],
    [{ word: 'Working', line: 'Running · Round 2 · Plan', lineSaysState: true }, 'Running', 'Round 2 · Plan'],
    [{ word: 'Working', line: 'Refine Plan' }, 'Working', 'Refine Plan'],
    [{ word: 'Working', line: '' }, 'Working', ''],
    [{ word: 'Ready', line: 'Ready to ship · not in dev yet' }, 'Ready to ship', 'not in dev yet'],
    [{ word: 'Failed', line: 'Failed · Build · Implementation' }, 'Failed', 'Build · Implementation'],
    [{ word: 'Failed', line: 'Build · failed · Implementation' }, 'Failed', 'Build · Implementation'],
    [{ word: 'Needs you', line: 'Round 2 · Needs you' }, 'Needs you', 'Round 2'],
    [{ word: 'Starting', line: 'Copying the folder' }, 'Starting', 'Copying the folder'],
    [{ word: 'Finished', line: 'Finished' }, 'Finished', ''],
  ];
  for (const [m, head, detail] of rows) {
    const t = statusText(m);
    assert.deepEqual([t.head, t.detail], [head, detail], m.line);
  }
  assert.equal(statusText({ word: 'Ready', line: 'Ready to ship · not in dev yet' }).text, 'Ready to ship · not in dev yet');
  // 08-7b: no head is held any more, so a line that is the word itself keeps its own first segment, `still` or not.
  assert.equal(statusText({ word: 'Paused', line: 'paused' }).head, 'paused');
  assert.equal(statusText({ word: 'Paused', line: 'paused', still: true }).head, 'paused');
});

// Run page restyle 09 (C4): the header state line's five children, built once by whichever painter reaches it first
// (paintStateLine, or a chip painter), so a chip put in before the line's first paint survives it.
const stagesOf = (label) => ({ mode: 'stages', label, fraction: 0.5, stages: [{ id: label.toLowerCase(), label, state: 'current', agents: [] }] });
const PAUSED_LINE = { state: 'paused', dot: 'amber', word: 'Paused', line: 'Build · paused · cost limit', progress: stagesOf('Build') };

test('stateLineParts: the dot, word, step, facts and chips, built once in order; a chip put in first survives the paint', () => {
  const host = dom().createElement('div');
  const parts = stateLineParts(host);
  const kids = [parts.dot, parts.word, parts.step, parts.facts, parts.chips];
  assert.deepEqual([...host.children], kids);
  assert.deepEqual(kids.slice(1).map((c) => c.className), ['run-state-word', 'run-state-step', 'run-state-facts', 'run-state-chips']);
  const again = stateLineParts(host);
  assert.deepEqual([again.dot, again.word, again.step, again.facts, again.chips], kids, 'the same nodes on a second call');
  const chip = host.ownerDocument.createElement('span');
  chip.className = 'kind-chip';
  parts.chips.append(chip);
  paintStateLine(host, PAUSED_LINE);
  assert.deepEqual([...host.children], kids, 'the paint builds nothing new');
  assert.equal(parts.chips.firstChild, chip, 'the chip is still there');
  assert.equal(parts.dot.classList.contains('status-dot'), true, 'the paint fills the first-built dot');
  assert.equal(stateLineParts(null), null);
});

test('paintStateLine facts: " · project · time" after the state, empty ones dropped, none hides the span; data-text never holds them', () => {
  const host = dom().createElement('div');
  const { facts } = stateLineParts(host);
  paintStateLine(host, PAUSED_LINE, { rest: true, where: 'Implementation', facts: ['worca', 'started 13:21'] });
  assert.equal(facts.textContent, ' · worca · started 13:21');
  assert.equal(facts.hidden, false);
  assert.equal(host.dataset.text, 'Paused · Implementation · cost limit', 'data-text: the state, the step and the reason only');
  assert.equal(host.title, 'Paused · Implementation · cost limit · worca · started 13:21', 'the title adds the facts');
  paintStateLine(host, PAUSED_LINE, { rest: true, where: 'Implementation', facts: ['', 'started 13:21'] });
  assert.equal(facts.textContent, ' · started 13:21', 'an empty fact is dropped');
  assert.equal(stateLineParts(host).facts, facts, 'a second paint rewrites the same node');
  paintStateLine(host, PAUSED_LINE, { rest: true, where: 'Implementation', facts: ['', ''] });
  assert.equal(facts.textContent, '');
  assert.equal(facts.hidden, true, 'no fact left: hidden');
  assert.equal(host.title, host.dataset.text);
  paintStateLine(host, PAUSED_LINE, { rest: true, facts: ['worca'] });
  assert.equal(host.dataset.text, 'Paused · Build · cost limit', 'rest reads as before');
  paintStateLine(host, PAUSED_LINE, { where: 'Implementation', facts: ['worca'] });
  assert.equal(host.dataset.text, 'Paused · Implementation', 'where reads as before');
  paintStateLine(host, PAUSED_LINE);
  assert.equal(facts.textContent, '', 'no facts given: the line reads as today');
  assert.equal(host.textContent, host.dataset.text);
});

test('paintRunStatus: the state word over a detail line; no detail, no line; data-text keeps the one line', () => {
  const host = dom().createElement('div');
  paintRunStatus(host, { state: 'in-review', word: 'In review', dot: 'green', line: 'In review · waiting for a review', lineSaysState: false });
  assert.equal(host.querySelector('.run-status-word').textContent, 'In review');
  const d = host.querySelector('.run-status-detail');
  assert.equal(d.textContent, 'waiting for a review');
  assert.equal(d.title, 'waiting for a review');
  assert.equal(d.hidden, false);
  assert.equal(host.dataset.text, 'In review · waiting for a review');
  assert.equal(host.querySelector('.run-status-text'), null, 'the one-line element is gone');
  paintRunStatus(host, { state: 'merged', word: 'Merged', dot: 'violet', line: 'Merged', lineSaysState: false });
  assert.equal(host.querySelector('.run-status-word').textContent, 'Merged');
  assert.equal(d.hidden, true, 'an empty detail is hidden');
  assert.equal(host.querySelectorAll('.run-status-word').length, 1, 'idempotent');
});

test('statusText and actions for rounds and a stopped Watch PR: the model\'s words, never a second state word', () => {
  const working = RUN_STATE_ROWS.find((r) => r.state === 'working').run;
  const r2 = runModel({ ...working, round: { n: 2, request: 'add a filter', by: 'person' } }, { now: NOW, timeZone: 'UTC' });
  assert.match(statusText(r2).text, /^Running · Round 2 · (Plan|Build|Review)$/, 'no "Working · " in front of "Running"');
  const done = RUN_STATE_ROWS.find((r) => r.state === 'in-review').run;
  const stopped = runModel({ ...done, watch: { status: 'needs-person', reason: 'cap', fixRuns: 3 } }, { now: NOW });
  assert.equal(statusText(stopped).text, 'Needs you · Watch stopped · 3 fix runs, checks still failing');
  const doc = dom();
  const host = doc.createElement('div');
  syncActions(host, stopped, { onAction: () => {}, disable: { 'ask-changes': "Ask for changes from the run's chat" } });
  const btns = [...host.querySelectorAll('button[data-model-action]')];
  assert.deepEqual(btns.map((b) => [b.textContent, b.disabled]), [['View PR', false], ['Ask for changes', true]]);
  assert.ok(!btns[0].classList.contains('btn-primary'), 'View PR is navigation, never the primary (PR controls)');
  assert.equal(btns[1].title, "Ask for changes from the run's chat");
  // D8: Ask for changes has a flow now (Shaper): with no host reason it is enabled.
  const open = doc.createElement('div');
  syncActions(open, stopped, { onAction: () => {} });
  assert.equal(open.querySelector('[data-model-action="ask-changes"]').disabled, false);
});

test('paintRunStatus: symbol states never paint a plain dot; bars follow D20', async () => {
  await checkRows(RUN_STATE_ROWS.map(({ state, run, symbol, bar }) => ({ name: state, run: () => {
    const doc = dom();
    const host = doc.createElement('div');
    const m = runModel(run, { now: NOW, timeZone: 'UTC' });
    paintRunStatus(host, m);
    paintRunStatus(host, m);                                          // idempotent: no second dot
    const dots = host.querySelectorAll('.status-dot');
    assert.equal(dots.length, 1);
    assert.equal(host.dataset.state, state);
    assert.equal(host.dataset.line, m.line);
    if (symbol) {
      assert.equal(dots[0].dataset.symbol, symbol);
      assert.equal(dots[0].getAttribute('aria-label'), m.word);
    } else assert.equal(dots[0].querySelector('svg'), null);
    assert.equal(host.querySelector('.run-status-bar').hidden, !bar, `${state}: bar ${bar ? 'shown' : 'hidden'}`);
    assert.equal(host.querySelector('.run-status-group').hidden, true, 'a single run has no group bar');
  } })));
});

test('paintRunStatus: live role rows under the status line, the Refine line, hidden without roles (A12)', () => {
  const doc = dom();
  const host = doc.createElement('div');
  const base = runModel({ status: 'running' }, { now: NOW, timeZone: 'UTC' });
  const roles = { rows: [{ key: 'product', label: 'Product', state: 'reviewing', live: true },
    { key: 'ux', label: 'UX', state: '1 major', live: false }], refine: '' };
  paintRunStatus(host, { ...base, roles });
  const rows = [...host.querySelectorAll('.run-status-roles .run-role-row')];
  assert.equal(host.querySelector('.run-status-roles').hidden, false);
  assert.deepEqual(rows.map((r) => [r.dataset.role, r.querySelector('.run-role-name').textContent, r.querySelector('.run-role-state').textContent]),
    [['product', 'Product', 'reviewing'], ['ux', 'UX', '1 major']]);
  assert.ok(rows[0].querySelector('.run-role-dot').classList.contains('is-live'));
  assert.equal(rows[1].querySelector('.run-role-dot').classList.contains('is-live'), false);
  paintRunStatus(host, { ...base, roles: { rows: [], refine: 'Fixing 3 findings from UX and Architect' } });
  assert.equal(host.querySelectorAll('.run-role-row').length, 0);
  assert.equal(host.querySelector('.run-role-refine').textContent, 'Fixing 3 findings from UX and Architect');
  paintRunStatus(host, { ...base, roles: null });
  assert.equal(host.querySelector('.run-status-roles').hidden, true, 'roles:null hides the block');
  assert.equal(host.querySelectorAll('.run-status-roles').length, 1, 'made once');
  // A group model reads its current member's roles.
  const gh = doc.createElement('div');
  const g = groupModel({ kind: 'feature', title: 'F', members: [{ status: 'running' }, { ticket: { status: 'scheduled', after: { index: 1 } } }] }, { now: NOW });
  paintRunStatus(gh, { ...g, current: { ...g.current, roles } });
  assert.equal(gh.querySelectorAll('.run-role-row').length, 2);
  const css = readStyleCss();
  assert.match(css, /prefers-reduced-motion: reduce\)\{[^@]*\.run-role-dot\.is-live\{animation:none;\}/, 'the live dot holds still under reduced motion');
});

test('syncActions: model order, one primary, own buttons follow the model, stale buttons go', () => {
  const doc = dom();
  const host = doc.createElement('div');
  const stop = doc.createElement('button');
  const calls = [];
  syncActions(host, { actions: ['answer', 'stop'] }, { own: { stop }, onAction: (id) => calls.push(id) });
  assert.deepEqual([...host.querySelectorAll('[data-model-action]')].map((b) => b.dataset.modelAction), ['answer']);
  assert.ok(host.querySelector('[data-model-action="answer"]').classList.contains('btn-primary'));
  assert.equal(stop.hidden, false);
  assert.equal(stop.dataset.modelAction, 'stop');
  host.querySelector('[data-model-action="answer"]').click();
  assert.deepEqual(calls, ['answer']);
  syncActions(host, { actions: ['retry', 'report'] }, { own: { stop }, onAction: () => {} });
  assert.deepEqual([...host.querySelectorAll('button[data-model-action]')].map((b) => b.textContent), ['Retry', 'Report']);
  const retry = host.querySelector('[data-model-action="retry"]');
  assert.equal(retry.disabled, true, 'no re-run flow yet (D5)');
  assert.equal(retry.title, 'Start a new run to try again');
  assert.equal(stop.hidden, true);
  assert.equal(stop.dataset.modelAction, undefined);
});

test('syncActions: own buttons inside the host (the chat card footer) are kept and ordered with the made ones', () => {
  const doc = dom();
  const host = doc.createElement('div');
  const pause = doc.createElement('button');
  const stop = doc.createElement('button');
  host.append(pause, stop);
  const own = { pause, resume: pause, stop };
  const shown = () => [...host.children].filter((b) => !b.hidden).map((b) => b.dataset.modelAction);
  syncActions(host, { actions: ['answer', 'stop'] }, { own });
  assert.deepEqual(shown(), ['answer', 'stop'], 'model order, Stop never removed');
  assert.ok(stop.parentNode === host && pause.parentNode === host, 'own buttons stay in the host');
  assert.ok(host.querySelector('[data-model-action="answer"]').classList.contains('btn-primary'));
  syncActions(host, { actions: ['resume', 'stop'] }, { own });
  assert.deepEqual(shown(), ['resume', 'stop']);
  assert.equal(host.querySelector('[data-model-action="answer"]'), null, 'the made Answer went');
  assert.ok(pause.classList.contains('btn-primary'), 'an own Resume inside the host is the primary');
  assert.ok(!stop.classList.contains('btn-primary'));
  syncActions(host, { actions: ['archive'] }, { own });
  assert.deepEqual(shown(), ['archive']);
  assert.ok(!pause.classList.contains('btn-primary'), 'the own button loses the primary once it no longer stands for it');
  assert.equal(host.children.length, 3, 'own buttons stay in the host, hidden');
  syncActions(host, { actions: ['pause', 'ship'] }, { own });
  assert.ok(!pause.classList.contains('btn-primary'), 'Pause is never primary');
  assert.ok(host.querySelector('[data-model-action="ship"]').classList.contains('btn-primary'));
});

test('syncActions: pool hides unowned page buttons; covered actions make no button; disable re-enables', () => {
  const doc = dom();
  const slot = doc.createElement('span');
  const pause = doc.createElement('button');                        // a stale "Pause" the painter left visible
  const cta = doc.createElement('div');                             // the glance's PR call-to-action
  pause.hidden = false;
  syncActions(slot, { actions: ['ship', 'archive'] }, { pool: [pause], covered: { ship: cta } });
  assert.equal(pause.hidden, true, 'an unowned pool button is hidden');
  assert.equal(cta.dataset.modelAction, 'ship');
  assert.deepEqual([...slot.querySelectorAll('button')].map((b) => b.dataset.modelAction), ['archive'], 'no second Ship it');
  syncActions(slot, { actions: ['resume', 'stop'] }, { pool: [pause], disable: { resume: 'Pausing…' } });
  const resume = slot.querySelector('[data-model-action="resume"]');
  assert.equal(resume.disabled, true);
  assert.equal(resume.title, 'Pausing…');
  assert.equal(cta.dataset.modelAction, 'ship', 'a covered element is only re-tagged when passed again');
  syncActions(slot, { actions: ['resume', 'stop'] }, { pool: [pause] });
  assert.equal(slot.querySelector('[data-model-action="resume"]').disabled, false, 'the reason went, so did the disabled state');
});

test('pauseResumeOwn: the button stands for what it reads, never Pause for a parked run', () => {
  const doc = dom();
  const b = doc.createElement('button');
  b.dataset.action = 'pause';
  assert.deepEqual(pauseResumeOwn(b, 'running'), { pause: b });
  for (const st of ['interrupted', 'pausing', 'stopped', 'paused']) assert.deepEqual(pauseResumeOwn(b, st), {}, `${st}: a "Pause" button is not owned`);
  b.dataset.action = 'resume';
  assert.deepEqual(pauseResumeOwn(b, 'paused'), { resume: b });
  assert.deepEqual(pauseResumeOwn(null, 'running'), {});
});

test('a growing sequence (chat flow C15): the planning run has no number, the build runs count from 1; the kind chip says Planning before it grew', () => {
  const doc = dom();
  const grow = { state: 'done' };
  const model = groupModel({ kind: 'sequence', title: 'A', grow, members: [{ status: 'done', plans: true }, { status: 'done', endReached: true }, { status: 'running' }] }, { now: NOW });
  const row = { kind: 'chain', groupKind: 'sequence', title: 'A', grow, model,
    members: model.members.map((m, i) => ({ position: i + 1, title: `M${i + 1}`, href: '#runs', pipelineId: `p${i + 1}`, model: m, ...(i ? {} : { plans: true }) })) };
  assert.deepEqual([...renderMemberRows(doc, row).querySelectorAll('.run-member-num')].map((n) => n.textContent), ['', '1', '2']);
  assert.equal(kindLabel(row), 'Run sequence · 2 runs');
  const pending = { state: 'pending' };
  const before = groupModel({ kind: 'sequence', title: 'A', grow: pending, members: [{ status: 'running', plans: true }] }, { now: NOW });
  assert.equal(kindLabel({ ...row, grow: pending, model: before, members: [{ ...row.members[0], model: before.members[0] }] }), 'Run sequence · Planning');
  // A plain sequence keeps its positions.
  const { grow: _g, ...plain } = row;
  assert.deepEqual([...renderMemberRows(doc, { ...plain, members: plain.members.map(({ plans: _p, ...mb }) => mb) }).querySelectorAll('.run-member-num')]
    .map((n) => n.textContent), ['1', '2', '3']);
});

test('kindLabel, member rows and ship lines for a chain', () => {
  const doc = dom();
  const done = { status: 'done', endReached: true };
  // (groupModel's planning run left in plan 08, slice 08-7a: the rows are the members alone.)
  const model = groupModel({ kind: 'chain', title: 'Run tags',
    members: [done, { status: 'error' }, { ticket: { status: 'scheduled', after: { index: 2 } } }] }, { now: NOW });
  const row = { kind: 'chain', groupKind: 'chain', title: 'Run tags', model,
    members: model.members.map((m, i) => ({ position: i + 1, title: `Slice ${i + 1}`, href: `#history/acme/p${i + 1}`, model: m, cost: 1 })) };
  assert.equal(kindLabel(null), 'Run');
  assert.equal(kindLabel(row), 'Chain · 3 runs');
  assert.equal(kindLabel({ ...row, groupKind: 'sequence' }), 'Run sequence · 3 runs', 'a run sequence names its kind (integration reach)');
  const ol = renderMemberRows(doc, row);
  assert.ok(ol.classList.contains('is-table'), 'one layout for the group page and the chat card');
  const lis = [...ol.querySelectorAll('li.run-member')];
  assert.deepEqual(lis.map((li) => li.querySelector('.run-member-num').textContent), ['1', '2', '3']);
  assert.equal(lis[1].querySelector('.status-dot').getAttribute('aria-label'), 'Failed', 'a failed member draws "!"');
  // A13: no Open button; title over its status line, then PR, cost and a quiet chevron; the title link is the target.
  assert.equal(ol.querySelectorAll('.run-member-open').length, 0);
  assert.equal(ol.querySelectorAll('.run-member-go').length, 3);
  for (const li of lis) {
    const main = li.querySelector(':scope > .run-member-main');
    assert.deepEqual([...main.children].map((c) => c.className), ['run-member-title', 'run-member-line']);
    assert.equal(li.querySelector('.run-member-go').getAttribute('aria-hidden'), 'true');
    assert.ok(li.querySelector('.run-member-go svg'), 'the chevron icon');
  }
  assert.equal(lis[0].querySelector('.run-member-title').getAttribute('href'), '#history/acme/p1');
  assert.equal(lis[0].querySelector('.run-member-title').title, 'Slice 1');
  assert.equal(lis[0].querySelector('.run-member-cost').textContent, '$1.00');
  assert.equal(groupShipLine(row), 'Create PR comes when all 3 runs are done.');
  const ready = groupModel({ kind: 'chain', members: [done, done, done] }, { now: NOW });
  assert.equal(groupShipLine({ ...row, model: ready, members: ready.members.map((m, i) => ({ position: i + 1, model: m })) }),
    'Merge in order 1 → 2 → 3, or ship as one PR');
  assert.equal(groupShipLine({ ...row, groupKind: 'user' }), 'Create PR comes when all 3 runs are done.');
});

test('groupShipLine (one ship flow): a chain waits, then reads the merge order; stacked In review keeps it, One drops it', () => {
  const done = { status: 'done', endReached: true };
  const gh = (n) => ({ url: `https://github.com/o/r/pull/${n}`, number: n, state: 'OPEN' });
  const mk = (members) => { const model = groupModel({ kind: 'chain', members });
    return { groupKind: 'chain', model, members: model.members.map((m, i) => ({ position: i + 1, model: m })) }; };
  assert.equal(groupShipLine(mk([done, { status: 'running' }])), 'Create PR comes when all 2 runs are done.');
  assert.equal(groupShipLine(mk([done, done])), 'Merge in order 1 → 2, or ship as one PR');
  assert.equal(groupShipLine(mk([{ ...done, pr: gh(1) }, done, done])), 'Merge in order 1 → 2 → 3', 'partly shipped: One is disabled, so not offered');
  assert.equal(groupShipLine(mk([{ ...done, pr: gh(1) }, { ...done, pr: gh(2) }])), 'Merge in order 1 → 2');
  assert.equal(groupShipLine(mk([{ ...done, pr: gh(3) }, { ...done, pr: gh(3) }])), '', 'shipped as One');
});

test('groupShipLine (slice 3): a user group reads Any order, or as one PR when the runs combine; Any order in review', () => {
  const done = { status: 'done', endReached: true };
  const gh = (n) => ({ url: `https://github.com/o/r/pull/${n}`, number: n, state: 'OPEN' });
  const mk = (members) => { const model = groupModel({ kind: 'user', members });
    return { groupKind: 'user', model, members: model.members.map((m, i) => ({ position: i + 1, adhoc: true, model: m })) }; };
  assert.equal(groupShipLine(mk([done, { status: 'running' }])), 'Create PR comes when all 2 runs are done.');
  assert.equal(groupShipLine(mk([done, done, done])), 'Any order, or as one PR when the runs combine');
  assert.equal(groupShipLine(mk([{ ...done, pr: gh(1) }, done, done])), 'Any order', 'a member PR turns One off');
  assert.equal(groupShipLine(mk([{ ...done, pr: gh(1) }, { ...done, pr: gh(2) }, { ...done, pr: gh(3) }])), 'Any order');
  assert.equal(groupShipLine(mk([{ ...done, pr: gh(4) }, { ...done, pr: gh(4) }, { ...done, pr: gh(4) }])), '', 'one PR on every run has no order');
  assert.equal(groupShipLine(mk([done])), '', 'a group of one run');
});

test('QA 3: the run page status text names the reason the chip gives', () => {
  const m = runModel({ status: 'done', pr: { url: 'https://github.com/o/r/pull/803', number: 803, state: 'OPEN', checks: { state: 'failing', total: 12, failed: 3, pending: 0 } } });
  assert.equal(statusText(m).text, 'Needs you · Checks failing · PR #803');
});

test('QA 4: a member row never repeats its chip ("Done" + "Merged"); the dot leads the row; the chip opens the PR', async () => {
  const gh = (o) => ({ url: 'https://github.com/o/r/pull/9', number: 9, state: 'OPEN', ...o });
  await checkRows([
    [{ status: 'done', endReached: true, pr: gh({ state: 'MERGED' }) }, 'Done', 'Merged'],
    [{ status: 'done', endReached: true, pr: gh({ checks: { state: 'failing', total: 4, failed: 1, pending: 0 } }) }, 'Needs you', 'Checks failing'],
    [{ status: 'done', endReached: true, pr: gh({ draft: true }) }, 'In review', 'Draft'],
    [{ status: 'done', endReached: true, pr: gh({ state: 'CLOSED' }) }, 'Ready to ship', 'Closed'],
  ].map(([run, line, chip]) => ({ name: chip, run: () => {
    const m = runModel(run, { now: NOW, timeZone: 'UTC' });
    assert.equal(memberStatusText(m), line);
    const doc = dom();
    const li = renderMemberRows(doc, { members: [{ position: 1, title: 'Slice', href: '#running/r1', model: m }] }).querySelector('.run-member');
    assert.equal(li.querySelector('.run-member-line').textContent, line);
    assert.equal(li.querySelector('.runs-pr-word').textContent, chip);
    assert.ok(li.firstElementChild.classList.contains('status-dot'), 'the dot is the row start, not next to the number');
    const a = li.querySelector('a.runs-pr');
    assert.equal(a.getAttribute('href'), 'https://github.com/o/r/pull/9');
    assert.equal(a.getAttribute('target'), '_blank');
  } })));
});

test('a run in Needs you only through its PR has finished: no current-run bar (an empty one read as 0%)', () => {
  const doc = dom();
  for (const pr of [{ checks: { state: 'failing', total: 12, failed: 3, pending: 0 } }, { mergeable: 'CONFLICTING' }]) {
    const m = runModel({ status: 'done', pr: { url: 'https://github.com/o/r/pull/781', number: 781, state: 'OPEN', ...pr } }, { now: NOW });
    assert.deepEqual([m.state, m.prNeeds], ['needs-you', true]);
    const host = doc.createElement('div');
    paintRunStatus(host, { ...m, progress: m.progress || { mode: 'nodes', fraction: 0, total: 4 } });
    assert.equal(host.querySelector('.run-status-bar').hidden, true);
  }
});

test('D4: a member row draws no chip for a pending PR (open, no verdict yet), and one for a known one', () => {
  const doc = dom();
  const pr = { url: 'https://github.com/acme/web/pull/821', number: 821, state: 'OPEN' };
  const rowOf = (p) => renderMemberRows(doc, { members: [{ position: 1, title: 'Slice', href: '#running/r1',
    model: runModel({ status: 'done', pr: p }, { now: NOW }) }] }).querySelector('.run-member');
  const pending = rowOf({ ...pr, pending: true });
  assert.equal(pending.querySelectorAll('.runs-pr').length, 0);
  assert.equal(pending.dataset.state, 'in-review');
  assert.equal(rowOf({ ...pr, checks: { state: 'passing', total: 12, failed: 0, pending: 0 } }).querySelectorAll('.runs-pr').length, 1);
});

test('slice 2: syncActions skip never makes or shows a skipped action', () => {
  const doc = trackDom(new JSDOM('<!doctype html><body><span class="slot"></span></body>')).window.document;
  const slot = doc.querySelector('.slot');
  syncActions(slot, { actions: ['retry', 'report'] }, { skip: ['archive', 'report'] });
  assert.deepEqual([...slot.querySelectorAll('[data-model-action]')].map((b) => b.dataset.modelAction), ['retry']);
  syncActions(slot, { actions: ['archive'] }, { skip: ['archive', 'report'] });
  assert.equal(slot.querySelectorAll('[data-model-action]').length, 0, 'a button made earlier is removed too');
});

test('paintRunStatus: beside the stage bar a working run reads "Working · STEP"; data-line keeps the stage', () => {
  const working = RUN_STATE_ROWS.find((r) => r.state === 'working').run;
  const m = runModel(working, { now: NOW, timeZone: 'UTC' });
  assert.equal(m.progress.mode, 'stages', 'the fixture run is a staged run');
  const host = dom().createElement('div');
  paintRunStatus(host, m);
  assert.equal(host.querySelector('.run-status-bar').hidden, false);
  assert.equal(host.dataset.text, m.barLine ? `Working · ${m.barLine}` : 'Working');
  assert.equal(host.querySelector('.run-status-word').textContent, 'Working');
  assert.equal(host.dataset.line, m.line, 'the canonical line is unchanged');
  assert.ok(!host.dataset.text.includes(`${m.progress.label} ·`), 'the stage is said once, on the bar');
  // statusText without a bar keeps the stage.
  assert.equal(statusText(m).line, m.line);
  assert.equal(statusText(m, { stageBar: true }).line, m.barLine);
  // A model whose bar is hidden (prNeeds) or a non-working state never reads barLine.
  assert.equal(statusText({ ...m, barLine: null }, { stageBar: true }).line, m.line);
});

test('slice 3: without `hold` (the chat card, the run page) a group between runs hides its bar as before', () => {
  const doc = dom();
  const host = doc.createElement('div');
  const F = REPLAY_FRAMES;
  const WAIT2 = { ticket: { status: 'scheduled', after: { index: 1 } } };
  paintRunStatus(host, groupModel({ kind: 'feature', title: 'T', members: [F[15], WAIT2] }, { now: NOW }));
  assert.equal(host.querySelector('.run-status-bar').hidden, false);
  paintRunStatus(host, groupModel({ kind: 'feature', title: 'T', members: [F.at(-1), WAIT2] }, { now: NOW }));
  assert.equal(host.querySelector('.run-status-bar').hidden, true, 'no hold: the waiting group has no bar');
});

// The rows of a group's members.
const rowsOf = (members, opts) => {
  const d = dom();
  const gm = groupModel({ kind: 'chain', title: 'F', members }, { now: NOW });
  const row = { groupKind: 'chain', model: gm,
    members: gm.members.map((m, i) => ({ position: i + 1, title: `Run ${i + 1}`, href: '#runs', pipelineId: `p${i + 1}`, model: m })) };
  return renderMemberRows(d, row, opts);
};
const MEMBERS = [{ status: 'done', endReached: true }, { status: 'running' }, { status: 'running' }];
const member = (ol, i) => ol.querySelectorAll('.run-member')[i];

// ── Slice 7 (D7, D10): the reason links to the Ship card; a feature with no chat says "on this page" ─────────────
const S7_HOLD = 'Needs your confirmation: R-ux-2';
const S7_HREF = '#feature/feat_1/requirements/ship';
/** A held group's model as groupModel's hold arm gave it (that arm left in plan 08, slice 08-7a): its ready model with the
 *  reason as its line, word "Needs you" on the amber dot, and no action. */
const s7Held = () => {
  const done = { status: 'done', endReached: true };
  return { ...groupModel({ kind: 'chain', title: 'F', members: [done, done] }, { now: NOW }),
    word: 'Needs you', dot: 'amber', line: S7_HOLD, actions: [], hold: S7_HOLD };
};
/** The text of `node` without its hidden parts. */
const s7Visible = (node) => { const c = node.cloneNode(true); c.querySelectorAll('[hidden]').forEach((x) => x.remove()); return c.textContent; };

test('s7: with detailHref the status detail is one link, the word is hidden and nothing carries a title', () => {
  const host = dom().createElement('div');
  paintRunStatus(host, s7Held(), { hold: true, detailHref: S7_HREF });
  const detail = host.querySelector('.run-status-detail');
  const links = host.querySelectorAll('a.run-status-link');
  assert.equal(links.length, 1);
  const [link] = links;
  assert.equal(link.parentElement, detail);
  assert.equal(link.getAttribute('href'), S7_HREF);
  assert.equal(link.textContent, S7_HOLD);
  assert.equal(detail.hidden, false);
  assert.equal(host.querySelector('.run-status-word').hidden, true);
  assert.equal(s7Visible(host.querySelector('.run-status-head')).split(S7_HOLD).length - 1, 1, 'the reason, once');
  assert.equal(host.getAttribute('title'), null);
  assert.equal(detail.getAttribute('title'), null);
  paintRunStatus(host, s7Held(), { hold: true, detailHref: S7_HREF });
  assert.equal(host.querySelector('a.run-status-link'), link, 'the link is made once: a repaint keeps it');
  assert.equal(host.querySelectorAll('a.run-status-link').length, 1);
});

test('s7: a paint without detailHref removes the link and leaves the DOM as a plain paint', () => {
  const doc = dom();
  const host = doc.createElement('div');
  paintRunStatus(host, s7Held(), { hold: true, detailHref: S7_HREF });
  assert.equal(host.querySelectorAll('a.run-status-link').length, 1, 'the link was painted first');
  paintRunStatus(host, s7Held(), { hold: true });
  assert.equal(host.querySelector('.run-status-detail').children.length, 0);
  const plain = doc.createElement('div');
  paintRunStatus(plain, s7Held(), { hold: true });
  assert.equal(host.innerHTML, plain.innerHTML);
});

test('M5: a group of the old Shaper (groupKind feature) gets no ship line; nothing makes one any more', () => {
  const done = { status: 'done', endReached: true };
  for (const members of [[done, { status: 'running' }, { ticket: { status: 'scheduled' } }], [done, done, done]]) {
    const model = groupModel({ kind: 'chain', title: 'F', members }, { now: NOW });
    const row = { kind: 'chain', groupKind: 'feature', model, members: model.members.map((m, i) => ({ position: i + 1, model: m })) };
    assert.equal(groupShipLine(row), '', JSON.stringify(members.length));
  }
});

// 08-7b: no head is marked any more, so a step equal to the head is never dropped.
const s7Model = (over = {}) => ({ state: 'working', word: 'Working', dot: 'peach', pulse: true, symbol: null, actions: [],
  line: 'Review · 2nd pass, fixing 1 issue', barLine: '2nd pass, fixing 1 issue', lineSaysState: false,
  progress: { mode: 'stages', stage: 'review', label: 'Review', fraction: 0.6, tone: 'blue', stages: [], fill: [1, 1, 0.4, 0] }, ...over });

test('statusSplit: a step equal to the head stays, whatever the model carries', () => {
  const m = s7Model({ word: 'Review', line: 'Review · Review', barLine: 'Review' });
  const head = statusSplit(m, { stageBar: true }).head;
  assert.equal(statusSplit({ ...m, barLine: head }, { stageBar: true }).step, head);
  assert.equal(statusSplit({ ...m, barLine: head, stageHead: true }, { stageBar: true }).step, head, 'the old Shaper mark drops nothing');
});

test('renderMemberRows: every row keeps its state element, even a done one', () => {
  // The old Shaper's done row (mark done, word done) dropped its state line; a short state of "done" keeps it now.
  const dev = rowsOf(MEMBERS, { oneLine: true, shortState: (mb) => (mb.position === 1 ? 'done' : null) });
  assert.equal(dev.querySelectorAll('.run-member-state').length, 3, 'every row, even a done one');
  assert.equal(member(dev, 0).querySelector('.run-member-state').textContent, 'done');
  assert.equal(member(dev, 0).querySelector('a.run-member-title').getAttribute('aria-label'), null);
  assert.equal(member(dev, 0).querySelector('a.run-member-title').getAttribute('title'), 'Run 1');
  assert.equal(dev.querySelector('[data-mark], [data-run], [data-builds-on], [tabindex]'), null, 'no Shaper mark or link row');
});

