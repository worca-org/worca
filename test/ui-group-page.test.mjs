// test/ui-group-page.test.mjs — the group page (ui/public/group-page.mjs, runs redesign slice 4 D13): header actions,
// title + kind chip, meta, the status card, the tabs Runs · Overview · Decisions · Logs, the Runs table, the ship line,
// and the plan / review receipts of the Decisions tab (D15).
import { test, afterEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { useDomRelease } from './helpers/jsdom-release.mjs';
import { groupModel } from '../src/shared/run-model.mjs';
import { buildGroupPage, paintGroupPage, GROUP_TABS, runReceipts, groupPrList, syncRequirementsTab } from '../ui/public/group-page.mjs';
import * as GroupPage from '../ui/public/group-page.mjs';
import { ACTION_LABEL } from '../src/shared/run-model.mjs';
import { RUN_STATE_ROWS, NOW, REPLAY_FRAMES } from './helpers/run-states.mjs';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { useTempHome } from './helpers/temp-home.mjs';
import { withEnv as withEnvVars } from './helpers/with-env.mjs';
import { featureView } from '../src/core/shape/features.mjs';
import { world, SIXTEEN_RUN_LINKS } from './helpers/shape-sixteen-runs.mjs';
import { runStatus } from '../src/shared/shape/run-status.mjs';
import { icon } from '../ui/public/icons.mjs';
import { groupRow } from '../ui/public/runs-list.mjs';
import { stopLinesOf } from '../ui/public/shape/stop-list.mjs';
import { sixteenSlices, ORDER_STATES } from './helpers/shape-order-slices.mjs';
import { renderHeadButtons } from '../ui/public/run-head.mjs';
import { rowOf, featureOf, prOf, routeRows, labelValue, tilesOf, NINE_FOUR_BUILT, visiblePrimaries } from './helpers/shape-overview-card.mjs';
// A namespace read, so a missing openStopLine fails only the tests that open a line.
import * as StopList from '../ui/public/shape/stop-list.mjs';

useTempHome(after, 'worca-group-page-s4-');
const trackDom = useDomRelease(afterEach);
const done = { status: 'done', endReached: true };
const asking = RUN_STATE_ROWS.find((r) => r.state === 'needs-you').run;
const NOOP = { onAction: () => {}, onTab: () => {}, mountQuestion: () => {}, mountOverview: () => {}, mountDecisions: () => {}, logsHref: (mb) => `${mb.href}/details/logs` };
const row = () => {
  const model = groupModel({ kind: 'feature', title: 'Run tags', planning: done, members: [done, asking, { ticket: { status: 'scheduled', after: { index: 2 } } }] }, { now: NOW });
  return { kind: 'chain', groupKind: 'feature', groupId: 'feat_1', title: 'Run tags', model, costUsd: 4.2,
    planning: { title: 'Planning', href: '#running/r0', model: model.planning, cost: 0.4 },
    members: model.members.map((m, i) => ({ position: i + 1, title: `Slice ${i + 1}`, href: `#running/r${i + 1}`, runId: `r${i + 1}`, model: m, cost: 1 })) };
};

test('the group page: header, title + kind, meta, status card, tabs, Runs table, ship line', () => {
  const doc = trackDom(new JSDOM('<!doctype html><body></body>')).window.document;
  const root = buildGroupPage(doc);
  paintGroupPage(root, { row: row(), project: 'acme-app', tab: 'runs', overview: true }, NOOP);
  assert.equal(root.querySelector('.gpage-title').textContent, 'Run tags');
  assert.equal(root.querySelector('.gpage-head .kind-chip').textContent, 'Feature');   // run 3 (D7): the kind
  assert.equal(root.querySelector('.gpage-meta'), null, 'run 3 (D15): the facts block replaced the meta line');
  assert.equal(root.querySelector('.gpage-card .run-status').dataset.state, 'needs-you');
  assert.equal(root.querySelector('.gpage-card .run-status .status-dot').getAttribute('aria-label'), 'Needs you');
  assert.deepEqual([...root.querySelectorAll('.gpage-tabs .rd-tab')].map((t) => t.textContent), GROUP_TABS.map(([, l]) => l));
  assert.equal(root.querySelector('.gpage-tabs .rd-tab[aria-selected="true"]').dataset.tab, 'runs');
  // A6/A13: no Open button; each row is the target (its title link stretches over it) with a quiet chevron.
  assert.equal(root.querySelectorAll('.gpage-panel[data-tab="runs"] .run-member-open').length, 0);
  assert.equal(root.querySelectorAll('.gpage-panel[data-tab="runs"] .run-member-go').length, 4);
  assert.ok(root.querySelector('.gpage-panel[data-tab="runs"] .run-members').classList.contains('is-table'));
  assert.equal(root.querySelector('.gpage-title').title, 'Run tags', 'D13: the clamped heading carries the full title');
  assert.equal(root.querySelector('.gpage-ship').textContent, 'Ship card comes when all 3 runs are done, here and in the chat.');
  // Run 3 (D13): the bar is the primary action, Stop (its own button), then ⋯.
  assert.deepEqual([...root.querySelectorAll('.gpage-bar [data-model-action]')].filter((b) => !b.hidden).map((b) => b.dataset.modelAction), ['answer', 'stop']);
  paintGroupPage(root, { row: row(), project: 'acme-app', tab: 'runs', overview: true }, NOOP);
  assert.equal(root.querySelectorAll('.gpage-card .status-dot').length, 1, 'a repaint never doubles the dot');
});

test('Overview is offered only when the host says so; Logs links each member', () => {
  const doc = trackDom(new JSDOM('<!doctype html><body></body>')).window.document;
  const root = buildGroupPage(doc);
  paintGroupPage(root, { row: { ...row(), groupKind: 'user' }, project: '', tab: 'logs', overview: false, logs: true }, NOOP);
  assert.equal(root.querySelector('.rd-tab[data-tab="overview"]').hidden, true);
  assert.equal(root.querySelector('.rd-tab[aria-selected="true"]').dataset.tab, 'logs');
  assert.deepEqual([...root.querySelectorAll('.gpage-panel[data-tab="logs"] a')].map((a) => a.getAttribute('href')),
    ['#running/r0/details/logs', '#running/r1/details/logs', '#running/r2/details/logs', '#running/r3/details/logs']);
  assert.equal(root.querySelector('.gpage-ship').textContent, 'Create PR comes when all 3 runs are done.');
});

test('Logs is offered only when the host says so (the run page\'s Logs tab is Expert): /logs falls back to Runs', () => {
  const doc = trackDom(new JSDOM('<!doctype html><body></body>')).window.document;
  const root = buildGroupPage(doc);
  paintGroupPage(root, { row: row(), project: '', tab: 'logs', overview: true, logs: false }, NOOP);
  assert.equal(root.querySelector('.rd-tab[data-tab="logs"]').hidden, true);
  assert.equal(root.querySelector('.rd-tab[aria-selected="true"]').dataset.tab, 'runs');
  assert.equal(root.querySelector('.gpage-panel[data-tab="logs"]').hidden, true);
  paintGroupPage(root, { row: row(), project: '', tab: 'logs', overview: true, logs: true }, NOOP);
  assert.equal(root.querySelector('.rd-tab[data-tab="logs"]').hidden, false, 'it comes back with the level');
  assert.equal(root.querySelector('.rd-tab[aria-selected="true"]').dataset.tab, 'logs');
});

test('runReceipts: plan and review receipts from the recorded run, no fetch; none for a bare History row', () => {
  const last = REPLAY_FRAMES[REPLAY_FRAMES.length - 1];
  assert.deepEqual(runReceipts(last), ['Plan accepted', 'Refine Plan · pass 2 · passed', 'Review Implementation · pass 2 · passed']);
  const sentBack = { ...last, progressFacts: { tasks: {}, reviews: { n_review: { pass: 1, blocking: 2 } } } };
  assert.equal(runReceipts(sentBack).at(-1), 'Review Implementation · pass 1 · 2 blocking, sent back');
  // A refine pass that fixed its blockers says so instead of reading as a bare clean pass (#996's `fixed` list).
  const refined = { ...last, progressFacts: { tasks: {}, reviews: { n_refine: { pass: 1, blocking: 0, fixed: 3 } } } };
  assert.equal(runReceipts(refined).at(-1), 'Refine Plan · pass 1 · passed, 3 fixed');
  assert.deepEqual(runReceipts({ status: 'done', pr: null }), []);
});

test('plan 04 C10: a stopped run sequence\'s head carries Cancel the rest, Skip, Retry and no Create PR; its line says the stop', () => {
  const doc = trackDom(new JSDOM('<!doctype html><body></body>')).window.document;
  const stop = { position: 2, title: 'Invites', reason: 'failed', waiting: 1, alsoSkips: [] };
  const seq = (over = {}) => groupRow({ id: 'seq_0a1b2c3d', groupKind: 'sequence', title: 'Onboarding', stop, members: [
    { position: 1, title: 'Roles', pipelineId: 'p1', status: 'done' },
    { position: 2, title: 'Invites', pipelineId: 'p2', status: 'error' },
    { position: 3, title: 'Billing page', pipelineId: null, ticketId: 't3', status: null, ticket: { status: 'scheduled', held: true, sequence: true } }], ...over }, { now: NOW });
  const paint = (r) => { const heads = []; const root = buildGroupPage(doc);
    paintGroupPage(root, { row: r, project: 'p', tab: 'runs' }, { ...NOOP, paintHead: (acts, slot, head) => heads.push(head) });
    return { root, head: heads.at(-1) }; };
  const { root, head } = paint(seq());
  assert.equal(head.cta, null, 'owned: no Create PR');
  assert.deepEqual(head.after.map((b) => b.id), ['seq-cancel', 'seq-skip', 'seq-retry']);
  assert.equal(root.querySelector('.gpage-card .run-status').dataset.text, '“Invites” failed. 1 run after it is waiting.');
  // Answered (no stop): no answers, and a done sequence still draws no Create PR.
  const settled = paint(seq({ stop: null, members: [{ position: 1, title: 'Roles', pipelineId: 'p1', status: 'done' }] }));
  assert.deepEqual(settled.head.after, []);
  assert.equal(settled.head.cta, null);
  assert.notEqual(settled.root.querySelector('.gpage-card .run-status').dataset.text, '“Invites” failed. 1 run after it is waiting.');
});

test('one ship flow: PR controls sit on the status line, never in the bar; Create PR, View PR ▾ or View PRs ▾', () => {
  const doc = trackDom(new JSDOM('<!doctype html><body></body>')).window.document;
  const gh = (n) => ({ url: `https://github.com/o/r/pull/${n}`, number: n, state: 'OPEN' });
  const mk = (kind, g) => { const model = groupModel({ kind, title: 'T', ...g }, { now: NOW });
    return { kind: 'chain', groupKind: kind, groupId: 'g', title: 'T', model, costUsd: 0,
      members: model.members.map((m, i) => ({ position: i + 1, title: `S${i + 1}`, pipelineId: `p${i + 1}`, href: `#running/r${i}`, model: m })) }; };
  const paint = (row) => { const heads = []; const root = buildGroupPage(doc);
    paintGroupPage(root, { row, project: 'p', tab: 'runs' }, { ...NOOP, paintHead: (acts, slot, head) => heads.push({ acts, slot, head }) });
    const bar = [...root.querySelectorAll('.gpage-bar [data-model-action]')].filter((b) => !b.hidden).map((b) => b.dataset.modelAction);
    return { root, bar, ...heads.at(-1) }; };
  const ready = paint(mk('chain', { members: [done, done] }));
  assert.deepEqual(ready.bar, []);
  assert.deepEqual(ready.head.cta, { state: 'create' });
  assert.ok(ready.slot.matches('.gpage-card .rd-sheet-head > .rd-head-acts > .rd-pr-slot'));
  assert.ok(ready.acts.matches('.gpage-card .rd-sheet-head > .rd-head-acts'));
  const two = paint(mk('chain', { members: [{ ...done, pr: gh(1) }, { ...done, pr: gh(2) }] }));
  assert.deepEqual(two.bar, []);
  assert.deepEqual(two.head.cta, { state: 'view', label: 'View PRs', menu: true, ws: true });
  assert.ok(two.root.querySelector('.gpage-card .run-status').dataset.text.includes('In review · 2 PRs'));
  assert.equal(two.root.querySelector('.gpage-ship').textContent, 'Merge in order 1 → 2');
  assert.equal(two.root.querySelectorAll('.gpage-runs .run-member-pr .runs-pr').length, 2);
  const one = paint(mk('chain', { members: [{ ...done, pr: gh(3) }, { ...done, pr: gh(3) }] }));
  assert.deepEqual(one.head.cta, { state: 'view', href: gh(3).url, menu: true });
  assert.ok(one.root.querySelector('.gpage-card .run-status').dataset.text.includes('In review · 1 PR'));
  const feature = paint(mk('feature', { members: [done, done], pr: gh(4) }));
  assert.deepEqual(feature.bar, [], 'a feature shipped as one PR: no Open PR in the bar either');
});

test('groupPrList: distinct, not closed, in merge order, named Run K', () => {
  const r = { model: { pr: null }, members: [
    { position: 1, pipelineId: 'p1', model: { pr: { url: 'u1', number: 1, id: 'ready' } } },
    { position: 2, pipelineId: 'p2', model: { pr: { url: 'u1', number: 1, id: 'ready' } } },
    { position: 3, pipelineId: 'p3', model: { pr: { url: 'u3', number: 3, id: 'closed' } } }] };
  assert.deepEqual(groupPrList(r).map((p) => [p.name, p.url, p.key]), [['Run 2', 'u1', 'p2']]);
});

test('groupPrList: a chain\'s One PR shared by its 2 runs is listed once, owned by run 2 (its head branch)', () => {
  const r = { model: { pr: null }, members: [
    { position: 1, pipelineId: 'p1', model: { pr: { url: 'u1', number: 7, id: 'conflicts' } } },
    { position: 2, pipelineId: 'p2', model: { pr: { url: 'u1', number: 7, id: 'conflicts' } } }] };
  const list = groupPrList(r);
  assert.equal(list.length, 1);
  assert.deepEqual([list[0].pipelineId, list[0].key, list[0].name, list[0].position, list[0].conflicts], ['p2', 'p2', 'Run 2', 2, true]);
});

test('said once: an ended group has no group bar, so the Runs fact keeps "{done} done"', () => {
  const doc = trackDom(new JSDOM('<!doctype html><body></body>')).window.document;
  const root = buildGroupPage(doc);
  const model = groupModel({ kind: 'feature', title: 'Run tags', planning: done, members: [done, done, done] }, { now: NOW });
  const ended = { ...row(), model, members: model.members.map((m, i) => ({ position: i + 1, title: `Slice ${i + 1}`, href: `#running/r${i + 1}`, runId: `r${i + 1}`, model: m, cost: 1 })) };
  paintGroupPage(root, { row: ended, project: 'acme-app', tab: 'runs', overview: false }, NOOP);
  assert.ok(['ready', 'in-review', 'merged'].includes(model.state), model.state);
  assert.equal(root.querySelector('.run-status-group').hidden, true, 'no group bar once the group has ended');
  assert.equal(root.querySelector('.rd-kv [data-fact="runs"] .rd-kv-v').textContent, '3 runs · 3 done');
});

test('run 3: the group page shares the run page head — kind word, crumbs, facts in the card, Stop and ⋯', () => {
  const doc = trackDom(new JSDOM('<!doctype html><body></body>')).window.document;
  const root = buildGroupPage(doc);
  doc.body.append(root);
  const more = [];
  paintGroupPage(root, { row: row(), project: 'acme-app', tab: 'runs', overview: false }, { ...NOOP, onMore: (b) => more.push(b) });
  assert.equal(root.querySelector('.gpage-head .kind-chip').textContent, 'Feature');
  assert.equal(root.querySelector('.gpage-meta'), null);
  assert.deepEqual([...root.querySelectorAll('.gpage-bar .rd-crumb')].map((c) => c.textContent), ['Runs', 'Run tags']);
  assert.ok(root.querySelector('.gpage-bar.rd-bar'), 'the run page\'s bar look');
  const kv = root.querySelector('.gpage-card.rd-sheet > .rd-kv');
  assert.ok(kv.previousElementSibling.matches('.rd-sheet-head') && kv.previousElementSibling.querySelector(':scope > .run-status'),
    'facts right under the status head (the one ship flow\'s status line + PR slot)');
  const gHead = root.querySelector('.gpage-card.rd-sheet > .rd-sheet-head');
  assert.ok(gHead.querySelector(':scope > .run-status:first-child'), 's1: a bare .run-status opens the head, so the card-head CSS reaches it');
  assert.ok(gHead.querySelector(':scope > .rd-head-acts'), 's1: the buttons sit beside it in the same head');
  const shown = [...kv.querySelectorAll('.rd-kv-row:not([hidden])')].map((r) => [r.dataset.fact, r.querySelector('.rd-kv-v').textContent]);
  assert.deepEqual(shown, [['project', 'acme-app'], ['runs', '3 runs'], ['cost', '$4.20']]);
  assert.equal(root.querySelector('.run-status-group .run-chain-label').textContent, '1 done', 'said once: on the group bar');
  const moreBtn = root.querySelector('.gpage-bar .gpage-more[aria-haspopup="menu"]');
  assert.ok(moreBtn);
  moreBtn.click();
  assert.deepEqual(more, [moreBtn], 'the ⋯ hands its anchor to the host');
  const stop = root.querySelector('.gpage-bar .gpage-stop.btn.btn-danger');
  assert.ok(stop);
  assert.equal(stop.hidden, false, 'a member runs (it asks): Stop shows');
  assert.equal(stop.title, 'Stop Run 2', 'Stop names the member it stops');
  assert.equal(root.querySelectorAll('.gpage-actions [data-model-action="stop"]').length, 0, 'never a second Stop');
  assert.equal(ACTION_LABEL['open-pr'], 'View PR');
});

test('run 3: the Labels fact is the members\' labels, read-only; a cost of 0 says nothing; Stop hides once all are done', () => {
  const doc = trackDom(new JSDOM('<!doctype html><body></body>')).window.document;
  const root = buildGroupPage(doc);
  paintGroupPage(root, { row: { ...row(), costUsd: 0 }, project: 'acme-app', tab: 'runs', labels: ['hotfix'] }, NOOP);
  const kv = root.querySelector('.gpage-card > .rd-kv');
  const labels = kv.querySelector('[data-fact="labels"]');
  assert.equal(labels.hidden, false);
  assert.deepEqual([...labels.querySelectorAll('.rd-kv-v > *')].map((c) => c.textContent), ['hotfix']);
  assert.equal(labels.querySelector('button'), null, 'read-only: a group has no labels of its own');
  assert.equal(kv.querySelector('[data-fact="cost"]').hidden, true, 'never "$0.00"');
  const model = groupModel({ kind: 'feature', title: 'Run tags', members: [done, done] }, { now: NOW });
  const finished = { kind: 'chain', groupKind: 'feature', groupId: 'feat_1', title: 'Run tags', model, costUsd: 1,
    members: model.members.map((m, i) => ({ position: i + 1, title: `S${i + 1}`, href: `#history/k/p${i}`, model: m })) };
  paintGroupPage(root, { row: finished, project: 'acme-app', tab: 'runs' }, NOOP);
  assert.equal(root.querySelector('.gpage-stop').hidden, true, 'nothing runs: no Stop');
  assert.equal(kv.querySelector('[data-fact="labels"]').hidden, true, 'no member label: no row');
  paintGroupPage(root, { row: { ...finished, groupKind: 'chain' }, project: '', tab: 'runs' }, NOOP);
  assert.equal(root.querySelector('.gpage-head .kind-chip').textContent, 'Chain');
  paintGroupPage(root, { row: { ...finished, groupKind: 'user' }, project: '', tab: 'runs' }, NOOP);
  assert.equal(root.querySelector('.gpage-head .kind-chip').textContent, 'Group');
});

test('run 4 D13: the Back link carries the run page\'s chevron; D2: the made answer button names the question\'s primary', () => {
  const doc = trackDom(new JSDOM('<!doctype html><body></body>')).window.document;
  const root = buildGroupPage(doc);
  const mountQuestion = (slot) => {
    slot.hidden = false;
    slot.innerHTML = '<div class="qpanel"><div class="plan-actions"><button class="btn-primary">Approve 2 runs</button></div></div>';
  };
  paintGroupPage(root, { row: row(), project: 'acme-app', tab: 'runs', overview: true }, {
    ...NOOP, mountQuestion, answerLabel: () => root.querySelector('.gpage-question .btn-primary').textContent });
  const back = root.querySelector('.gpage-back');
  assert.ok(back.querySelector('.ic svg'), 'the chevron');
  // Slice 2: the run page's 28px quiet icon Back, named for the list.
  assert.equal(back.textContent.trim(), '');
  assert.equal(back.getAttribute('aria-label'), 'Back to Runs');
  for (const c of ['btn-sm', 'btn-quiet', 'btn-icon']) assert.ok(back.classList.contains(c), c);
  assert.equal(root.querySelector('.gpage-actions [data-model-action="answer"]').textContent, 'Approve 2 runs');
});

test('slice 3: a user group\'s PR controls sit on the status line; separate reads In review · 3 PRs and Any order, One reads In review · 1 PR', () => {
  const doc = trackDom(new JSDOM('<!doctype html><body></body>')).window.document;
  const gh = (n) => ({ url: `https://github.com/o/r/pull/${n}`, number: n, state: 'OPEN' });
  const mk = (members) => { const model = groupModel({ kind: 'user', title: 'Login polish', members }, { now: NOW });
    return { kind: 'chain', groupKind: 'user', groupId: 'grp_a1b2c3d4e5f6', title: 'Login polish', model, costUsd: 0,
      members: model.members.map((m, i) => ({ position: i + 1, title: `R${i + 1}`, pipelineId: `p${i + 1}`, href: `#running/r${i}`, adhoc: true, model: m })) }; };
  const paint = (row) => { const heads = []; const root = buildGroupPage(doc);
    paintGroupPage(root, { row, project: 'p', tab: 'runs' }, { ...NOOP, paintHead: (acts, slot, head) => heads.push({ acts, slot, head }) });
    const bar = [...root.querySelectorAll('.gpage-bar [data-model-action]')].filter((b) => !b.hidden).map((b) => b.dataset.modelAction);
    return { root, bar, ...heads.at(-1) }; };
  const ready = paint(mk([done, done, done]));
  assert.deepEqual(ready.bar, []);
  assert.deepEqual(ready.head.cta, { state: 'create' });
  assert.equal(ready.root.querySelector('.gpage-ship').textContent, 'Any order, or as one PR when the runs combine');
  const sep = paint(mk([1, 2, 3].map((k) => ({ ...done, pr: gh(k) }))));
  assert.deepEqual(sep.bar, [], 'no Open PR in the bar (D10)');
  assert.deepEqual(sep.head.cta, { state: 'view', label: 'View PRs', menu: true, ws: true });
  assert.ok(sep.root.querySelector('.gpage-card .run-status').dataset.text.includes('In review · 3 PRs'));
  assert.equal(sep.root.querySelector('.gpage-ship').textContent, 'Any order');
  assert.equal(sep.root.querySelectorAll('.gpage-runs .run-member-pr .runs-pr').length, 3);
  const one = paint(mk([1, 2, 3].map(() => ({ ...done, pr: gh(9) }))));
  assert.deepEqual(one.bar, [], 'QA 7\'s Open PR moved to the head');
  assert.deepEqual(one.head.cta, { state: 'view', href: gh(9).url, menu: true });
  assert.ok(one.root.querySelector('.gpage-card .run-status').dataset.text.includes('In review · 1 PR'));
  assert.equal(one.root.querySelector('.gpage-ship').hidden, true, 'no ship line after One');
});

// Slice 3 (no layout jump): the live hand-off the reproduction logged. Run 1 ends → run 2 waits → its ticket fires →
// it runs before its graph is known → it has its graph. The card's stage bar is never hidden or rebuilt.
const F = REPLAY_FRAMES;
const WAIT2 = { ticket: { status: 'scheduled', after: { index: 1 } } };
const liveRow = (raws, pr = null) => {
  const model = groupModel({ kind: 'feature', title: 'Run tags', members: raws, pr }, { now: NOW });
  return { kind: 'chain', groupKind: 'feature', groupId: 'feat_1', title: 'Run tags', model, costUsd: 0, planning: null,
    members: model.members.map((m, i) => ({ position: i + 1, title: `Slice ${i + 1}`, href: `#running/r${i + 1}`, runId: `r${i + 1}`, model: m, cost: null })) };
};
const livePage = (opts = {}) => {
  const doc = trackDom(new JSDOM('<!doctype html><body></body>')).window.document;
  const root = buildGroupPage(doc);
  doc.body.append(root);
  const paint = (raws, more = {}) => paintGroupPage(root, { row: liveRow(raws, more.pr), project: '', tab: 'runs', overview: false, logs: !!opts.logs }, NOOP);
  return { doc, root, paint, bar: () => root.querySelector('.gpage-card .run-status-bar') };
};

test('slice 3: a live hand-off keeps the last stage bar — never hidden, same nodes, edge still', () => {
  const { paint, bar: barOf, root } = livePage();
  paint([F[15], WAIT2]);
  const bar = barOf();
  const track = bar.querySelector('.run-prog-track');
  const marks = bar.querySelector('.run-prog-marks');
  assert.equal(bar.hidden, false);
  assert.equal(bar.dataset.mode, 'stages');
  const text = () => root.querySelector('.gpage-card .run-status').dataset.text;
  for (const [label, raws, line] of [
    ['run 1 done, run 2 waiting', [F.at(-1), WAIT2], 'Run 2 of 2 · waiting for run 1'],
    ['run 2 ticket fired', [F.at(-1), { ticket: { status: 'fired' } }], 'Run 2 of 2 · starting'],
    ['run 2 running before its graph (a blank nodes progress)', [F.at(-1), { status: 'running' }], 'Run 2 of 2 · starting'],
  ]) {
    paint(raws);
    assert.equal(text(), line, `${label}: the status line is the one the model gives, unchanged by the hold`);
    assert.equal(bar.hidden, false, `${label}: the bar row stays`);
    assert.equal(bar.dataset.mode, 'stages', `${label}: no flip to the markless bar`);
    assert.equal(bar.querySelector('.run-prog-track'), track, `${label}: same track node`);
    assert.equal(bar.querySelector('.run-prog-marks'), marks, `${label}: same marks node`);
    assert.equal(bar.dataset.pulse, 'off', `${label}: nothing works on the kept bar`);
  }
  paint([F.at(-1), F[3]]);                                           // run 2 has its graph
  assert.equal(bar.hidden, false);
  assert.equal(bar.querySelector('.run-prog-track'), track, 'run 2\'s stages reuse the same skeleton');
  assert.match(text(), /Run 2 of 2/);
});

test('slice 3: the hold never covers a real change — PR needs you, failed, stopped, ready and in review hide the bar', () => {
  const PR = (extra = {}) => ({ url: 'https://github.com/o/r/pull/781', number: 781, state: 'OPEN', ...extra });
  const prNeedsRun = { status: 'done', pr: PR({ checks: { state: 'failing', total: 12, failed: 3, pending: 0 } }) };
  const openPrRun = { ...F.at(-1), pr: PR() };
  for (const [label, raws, state] of [
    ['a run in Needs you only through its PR', [prNeedsRun, WAIT2], 'needs-you'],
    ['a failed member', [F.at(-1), { status: 'error' }], 'failed'],
    ['a stopped member', [F.at(-1), { status: 'stopped' }], 'stopped'],
    ['a group ready to ship', [F.at(-1), F.at(-1)], 'ready'],
    ['a group in review', [openPrRun, openPrRun], 'in-review'],
  ]) {
    const { paint, bar } = livePage();
    paint([F[15], WAIT2]);
    assert.equal(bar().hidden, false, `${label}: painted first`);
    assert.equal(liveRow(raws).model.state, state, `${label}: the fixture is the state it names`);
    paint(raws);
    assert.equal(bar().hidden, true, `${label}: hides the bar, as before`);
  }
});

test('slice 3 (guard): a real nodes workflow (a step is active) repaints a painted stages bar as nodes', () => {
  const { paint, bar: barOf } = livePage();
  paint([F[15], WAIT2]);
  const nodesRun = { status: 'running', stepper: { version: 2, graph: { nodes: [{ id: 'n1', kind: 'agent', key: 'build', label: 'Build' }] } },
    steps: [], active: [{ nodeId: 'n1', executionId: 'e1' }] };
  const prog = liveRow([F.at(-1), nodesRun]).model.current.progress;
  assert.equal(prog.mode, 'nodes');
  assert.ok(prog.step, 'the fixture has an active step, so it is not a blank progress');
  paint([F.at(-1), nodesRun]);
  const bar = barOf();
  assert.equal(bar.hidden, false);
  assert.equal(bar.dataset.mode, 'nodes', 'a known graph with no stages is the markless bar');
});

test('slice 3: an unchanged repaint keeps the Runs table and the Logs items (same nodes, focus kept); a change replaces them', () => {
  const { doc, root, paint } = livePage({ logs: true });
  paint([F[15], WAIT2]);
  const ol = root.querySelector('.gpage-runs .run-members');
  const log = root.querySelector('.gpage-logs .gpage-log');
  const link = ol.querySelector('.run-member-title');
  link.focus();
  assert.equal(doc.activeElement, link);
  paint([F[15], WAIT2]);
  assert.equal(root.querySelector('.gpage-runs .run-members'), ol, 'same table node');
  assert.equal(root.querySelector('.gpage-logs .gpage-log'), log, 'same Logs item');
  assert.equal(doc.activeElement, link, 'focus stays on the member link');
  paint([F.at(-1), WAIT2]);                                           // run 1's row now reads done
  assert.notEqual(root.querySelector('.gpage-runs .run-members'), ol, 'a changed table is replaced');
});

test('slice 3: a focused member link keeps focus when ANOTHER row changes and the table is replaced', () => {
  const { doc, root, paint } = livePage();
  paint([F.at(-1), WAIT2]);
  const ol = root.querySelector('.gpage-runs .run-members');
  ol.querySelector('.run-member-title').focus();                    // row 1, done
  paint([F.at(-1), F[3]]);                                            // row 2 starts running
  const next = root.querySelector('.gpage-runs .run-members');
  assert.notEqual(next, ol, 'the table was replaced');
  assert.equal(doc.activeElement, next.querySelector('.run-member-title'), 'focus moved to the new row 1 link');
});

test('D3: syncRequirementsTab inserts a role=tab button after Runs and a role=tabpanel panel, and removes them; a repaint keeps one Requirements tab and the focused link; requirements falls back to runs when off', () => {
  const doc = trackDom(new JSDOM('<!doctype html><body></body>')).window.document;
  const root = buildGroupPage(doc);
  doc.body.appendChild(root);
  syncRequirementsTab(root, true);
  syncRequirementsTab(root, true);
  const tabs = () => [...root.querySelectorAll('.gpage-tabs .rd-tab')].map((t) => t.dataset.tab);
  assert.deepEqual(tabs(), ['runs', 'requirements', 'overview', 'decisions', 'logs'], 'once, after Runs');
  const tab = root.querySelector('.rd-tab[data-tab="requirements"]');
  assert.ok(tab.matches('button.rd-tab.tab[type="button"][role="tab"]'));
  assert.equal(tab.textContent, 'Requirements');
  const panel = root.querySelector('.gpage-panel[data-tab="requirements"]');
  assert.ok(panel.matches('div.gpage-panel[role="tabpanel"]'));
  assert.equal(panel.previousElementSibling.dataset.tab, 'runs');
  assert.ok(panel.querySelector(':scope > div.gpage-requirements'));
  syncRequirementsTab(root, false);
  assert.deepEqual(tabs(), GROUP_TABS.map(([id]) => id), 'removed from the DOM, not hidden');
  assert.equal(root.querySelector('.gpage-panel[data-tab="requirements"]'), null);

  let n = 0;
  const node = (key) => { const d = doc.createElement('div'); d.className = 'shape-feature-reqs'; d.innerHTML = `<div class="plan-check-row" data-key="R-po-1"><span class="plan-check-detail"><a class="rd-fact-link" href="#running/r2">run 2</a> · ${key}</span></div>`; return d; };
  let word = 'being built';
  const deps = { ...NOOP, mountRequirements: () => { n += 1; return node(word); } };
  paintGroupPage(root, { row: row(), project: '', tab: 'requirements', overview: true, requirements: true }, deps);
  assert.equal(root.querySelector('.rd-tab[aria-selected="true"]').dataset.tab, 'requirements');
  assert.equal(root.querySelector('.gpage-panel[data-tab="requirements"]').hidden, false);
  assert.equal(root.querySelectorAll('.rd-tab[data-tab="requirements"]').length, 1);
  const link = root.querySelector('.gpage-requirements a.rd-fact-link');
  link.focus();
  paintGroupPage(root, { row: row(), project: '', tab: 'requirements', overview: true, requirements: true }, deps);
  assert.equal(root.querySelector('.gpage-requirements a.rd-fact-link'), link, 'an unchanged repaint keeps the node');
  word = 'met';
  paintGroupPage(root, { row: row(), project: '', tab: 'requirements', overview: true, requirements: true }, deps);
  const fresh = root.querySelector('.gpage-requirements a.rd-fact-link');
  assert.notEqual(fresh, link);
  assert.equal(doc.activeElement, fresh, 'the focus moves to the same row\'s link');
  assert.equal(root.querySelectorAll('.rd-tab[data-tab="requirements"]').length, 1);
  assert.equal(n, 3);
  paintGroupPage(root, { row: row(), project: '', tab: 'requirements', overview: true, requirements: false }, deps);
  assert.equal(root.querySelector('.rd-tab[aria-selected="true"]').dataset.tab, 'runs', 'off: requirements falls back to Runs');
  assert.equal(root.querySelector('.rd-tab[data-tab="requirements"]'), null);
  assert.equal(n, 3, 'nothing mounted while off');
});

// ── small runs: an open stop on the feature page, the one-line rows, Create N PRs and the visible reason ──
const visibleBar = (root) => [...root.querySelectorAll('.gpage-actions [data-model-action]')].filter((b) => !b.hidden);
test('item 6: a stop in the question slot leaves the bar without an answer, so one primary stays; any other ask keeps it', () => {
  const doc = trackDom(new JSDOM('<!doctype html><body></body>')).window.document;
  const mount = (stop) => (slot) => {
    slot.hidden = false;
    if (stop) slot.dataset.stop = ''; else delete slot.dataset.stop;
    slot.innerHTML = '<div class="qpanel"><button class="btn btn-primary" data-qpanel-submit>Re-plan</button></div>';
  };
  const root = buildGroupPage(doc);
  paintGroupPage(root, { row: row(), project: 'p', tab: 'runs' }, { ...NOOP, mountQuestion: mount(true), answerLabel: () => 'Re-plan' });
  assert.deepEqual(visibleBar(root).map((b) => b.dataset.modelAction), []);
  assert.deepEqual([...root.querySelectorAll('.btn-primary')].filter((b) => !b.closest('[hidden]')).map((b) => b.textContent), ['Re-plan']);
  paintGroupPage(root, { row: row(), project: 'p', tab: 'runs' }, { ...NOOP, mountQuestion: mount(false), answerLabel: () => 'Agree and plan' });
  assert.deepEqual(visibleBar(root).map((b) => b.textContent), ['Agree and plan']);
});

test('#1747: a plain run\'s drawn form drops the bar Answer; plainQuestion false or no form keeps it', () => {
  const doc = trackDom(new JSDOM('<!doctype html><body></body>')).window.document;
  const root = buildGroupPage(doc);
  const draw = (slot) => {
    slot.hidden = false;
    slot.innerHTML = '<div class="qpanel"><button class="btn btn-primary" data-qpanel-submit>Submit</button></div>';
  };
  const paint = (deps) => paintGroupPage(root, { row: row(), project: 'p', tab: 'runs' }, { ...NOOP, ...deps });
  const bar = () => [...root.querySelectorAll('.gpage-bar [data-model-action]')].filter((b) => !b.hidden).map((b) => b.dataset.modelAction);
  const asked = [];
  paint({ mountQuestion: draw, plainQuestion: (slot) => { asked.push(slot); return true; } });
  assert.deepEqual(bar(), ['stop']);
  assert.deepEqual(visiblePrimaries(root).map((b) => b.textContent), ['Submit']);
  assert.equal(asked.at(-1), root.querySelector('.gpage-question'), 'asked about the slot it just mounted');
  paint({ mountQuestion: draw, plainQuestion: () => false });
  assert.deepEqual(bar(), ['answer', 'stop']);
  paint({ mountQuestion: (slot) => { slot.hidden = true; slot.innerHTML = ''; },
    plainQuestion: (slot) => !slot.hidden && !!slot.querySelector('.qpanel') });
  assert.deepEqual(bar(), ['answer', 'stop']);
});

test('item 7: shortState draws one-line rows with its words; without it the rows are dev\'s', () => {
  const doc = trackDom(new JSDOM('<!doctype html><body></body>')).window.document;
  const root = buildGroupPage(doc);
  const words = { 1: 'done', 2: 'waiting for you', 3: null };
  paintGroupPage(root, { row: row(), project: 'p', tab: 'runs', shortState: (mb) => words[mb.position] }, NOOP);
  const list = root.querySelector('.gpage-runs .run-members');
  assert.ok(list.classList.contains('is-one-line'));
  assert.deepEqual([...list.querySelectorAll('.run-member-state')].map((x) => x.textContent).slice(1), ['done', 'waiting for you', 'Waiting · starts after run 2']);
  assert.equal(list.querySelector('.run-member-line'), null);
  paintGroupPage(root, { row: row(), project: 'p', tab: 'runs' }, NOOP);
  const dev = root.querySelector('.gpage-runs .run-members');
  assert.equal(dev.className, 'run-members is-table');
  assert.equal(dev.querySelectorAll('.run-member-line').length, 4);
});

test('item 8 (D11): while Ship is blocked the status line ends with the reason; a held row says it itself; unblocked as before', () => {
  const doc = trackDom(new JSDOM('<!doctype html><body></body>')).window.document;
  const reason = 'Waiting for Compliance to confirm R-comp-4';
  const text = (view, hold = null) => {
    const root = buildGroupPage(doc);
    const heads = [];
    const model = groupModel({ kind: 'feature', title: 'T', members: [done, done], hold }, { now: NOW });
    paintGroupPage(root, { row: { ...row(), planning: null, model, members: model.members.map((m, i) => ({ position: i + 1, title: `S${i + 1}`, href: '#x', model: m })) },
      project: 'p', tab: 'runs', ...view }, { ...NOOP, paintHead: (a, s, head) => heads.push(head) });
    return [root.querySelector('.gpage-card .run-status').textContent, heads.at(-1).cta];
  };
  const [blocked, cta] = text({ ship: { n: 2, blocked: true, reason } });
  assert.equal(blocked.split(reason).length - 1, 1, blocked);
  assert.match(blocked, /^Ready to ship/);
  // Slice 7 (D8): the lock's words travel as `tip`, so no native tooltip opens over the status line.
  assert.deepEqual(cta, { state: 'create', label: 'Create 2 PRs', disabled: true, quiet: true, tip: reason });
  const [open, cta2] = text({ ship: { n: 2, blocked: false, reason: '' } });
  assert.equal(open, text({})[0]);
  assert.deepEqual(cta2, { state: 'create', label: 'Create 2 PRs' });
  const [held] = text({ ship: { n: 2, blocked: true, reason: 'R-ops-1 is owned by no run' } }, 'R-ops-1 is owned by no run');
  assert.equal(held.split('R-ops-1 is owned by no run').length - 1, 1, held);
  // The Overview tab's ready Ship card says the reason: the status line does not repeat it.
  const [onOverview] = text({ ship: { n: 2, blocked: true, reason }, overview: true, tab: 'overview' });
  assert.equal(onOverview.includes(reason), false, onOverview);
});


// ---- Shaper small runs s4 (R-ux-1, R-arch-4): the feature page's Runs rows read the shared run status ----
const S4_MEMBER = (sl) => (sl.state === 'done' ? { status: 'done', endReached: true }
  : ['planned', 'held', 'canceled'].includes(sl.state) ? { ticket: { status: 'scheduled' } }
  : sl.state === 'error' ? { status: 'error' } : { status: 'running' });
const s4Row = (slices) => {
  const model = groupModel({ kind: 'feature', title: 'F', planning: done, members: slices.map(S4_MEMBER) }, { now: NOW });
  return { kind: 'chain', groupKind: 'feature', groupId: 'feat_1', title: 'F', model, costUsd: 0,
    planning: { title: 'Planning', href: '#running/r0', model: model.planning, cost: 0 },
    members: model.members.map((m, i) => ({ position: slices[i].index, title: `Run ${slices[i].index}`, href: `#running/r${i}`, model: m, slice: slices[i] })) };
};
const s4Slices = (row) => new Map(row.members.map((mb) => [mb.position, mb.slice]));
const s4Status = (row) => { const slices = s4Slices(row); return (mb) => runStatus({ slice: mb.slice || null, slices, snap: null }); };
const s4Paint = (row, view = {}) => {
  const doc = trackDom(new JSDOM('<!doctype html><body></body>')).window.document;
  const root = buildGroupPage(doc);
  paintGroupPage(root, { row, project: 'acme', tab: 'runs', overview: true, requirements: true, ...view }, NOOP);
  const li = (n) => [...root.querySelectorAll('.gpage-runs .run-member:not([data-key="planning"])')].find((x) => x.querySelector('.run-member-num').textContent === String(n));
  return { root, li, word: (n) => li(n).querySelector('.run-member-state')?.textContent ?? null,   // null: a done row (slice 8)
    name: (n) => li(n).querySelector('a.run-member-title').getAttribute('aria-label'), dot: (n) => li(n).querySelector('.status-dot') };
};
const SL4 = (i, state, over = {}) => ({ index: i, state, kind: 'build', waitsFor: [], buildsOn: [], nextTurn: false, cannotStart: false, stop: null, ...over });

test('s4 feature page: with `status` the rows show the dashed ring, "?" and "!" with their words (R-ux-1)', () => {
  const row = s4Row([SL4(1, 'done'), SL4(2, 'approval', { stop: { reason: 'requirement', held: false }, buildsOn: [1] }), SL4(3, 'running', { buildsOn: [1] }),
    SL4(4, 'held', { stop: { reason: 'check', held: true, after: 3 }, buildsOn: [1, 3] }), SL4(5, 'error', { buildsOn: [3, 4] })]);
  const p = s4Paint(row, { shortState: () => 'dev short', status: s4Status(row) });
  assert.equal(p.word(4), 'Answered · continues after run 3');
  assert.equal(p.dot(4).getAttribute('aria-label'), 'Answered · continues after run 3');
  assert.ok(p.dot(4).classList.contains('is-dashed-ring') && !p.dot(4).classList.contains('has-sym'));
  assert.equal(p.dot(4).dataset.symbol, undefined);
  assert.equal(p.word(2), 'waiting for you');
  assert.equal(p.dot(2).dataset.symbol, 'question');
  assert.equal(p.word(5), 'failed');
  assert.equal(p.dot(5).dataset.symbol, 'alert');
  assert.equal(p.li(4).dataset.mark, 'after');
  assert.equal(p.word(1), null, 'a done row says no word');
  assert.equal(p.name(1), 'Run 1, done');
  assert.equal(p.word(3), 'dev short', 'a live run with no snapshot keeps the surface\'s own short word');
  assert.ok(p.dot(3).classList.contains('is-pulse'));
  assert.ok(![1, 2, 3, 4, 5].some((n) => /^next/.test(p.word(n))));
});

test('s4 feature page base state: run 7 waits for run 2 (needs you), 6; run 12 waits for run 7, 10; run 9 next; a free run no word; run 1 done by its name', async () => {
  const root = mkdtempSync(join(tmpdir(), 'worca-s4-page-'));
  try {
    await withEnvVars({ WORCA_FLAGS: 'shaperSmallRuns' }, () => {
      const fx = world(root, 'base');
      const row = s4Row(featureView(fx.featureId, { live: fx.live }).slices);
      const p = s4Paint(row, { shortState: () => 'dev short', status: s4Status(row) });
      assert.equal(p.word(7), 'waits for run 2 (needs you), 6');
      assert.equal(p.word(12), 'waits for run 7, 10');
      assert.equal(p.word(9), 'next');
      assert.ok(p.dot(9).classList.contains('is-ink-ring'));
      assert.equal(p.word(13), '');
      assert.ok(p.dot(13).classList.contains('is-grey-ring'));
      assert.equal(p.word(1), null, 'a done row says no word');
      assert.equal(p.name(1), 'Run 1, done');
      assert.ok(p.dot(1).classList.contains('is-green'));
      assert.ok(p.dot(12).classList.contains('is-grey-ring'));
      assert.equal(p.root.querySelector('.gpage-runs .run-member-line'), null);
      assert.equal([...p.root.querySelectorAll('.gpage-runs .run-member-state')].filter((n) => n.textContent === 'next').length, 1);
    });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('s4 feature page: without `status` the Runs rows are today\'s (no data-mark, no new dot class)', () => {
  const row = s4Row([SL4(1, 'done'), SL4(2, 'held', { stop: { reason: 'check', held: true, after: 1 } })]);
  const a = s4Paint(row, { shortState: () => 'x' });
  assert.equal(a.root.querySelector('[data-mark]'), null);
  assert.equal(a.root.querySelector('.is-dashed-ring, .is-ink-ring'), null);
  const b = s4Paint(row, { shortState: () => 'x', status: undefined });
  assert.equal(a.root.querySelector('.gpage-runs').outerHTML, b.root.querySelector('.gpage-runs').outerHTML);
});

// ---- Shaper small runs slice 7 (R-po-5): the feature page's state line and need-you count ---------------------------
const S7_LINE = 'Run 6 reviewing · next: run 9';
function s7Page(base = row()) {
  const doc = trackDom(new JSDOM('<!doctype html><body></body>')).window.document;
  const root = buildGroupPage(doc);
  const paint = (more = {}, r = base) => paintGroupPage(root, { row: r, project: 'p', tab: 'runs', overview: true, requirements: true, ...more }, NOOP);
  return { root, paint, detail: () => root.querySelector('.gpage-card .run-status-detail').textContent,
    chips: () => [...root.querySelectorAll('.rd-title-row .kind-chip[data-need]')] };
}

test('s7 T16 feature page: `stateLine` is the status line and `needCount` is one "4 need you" chip after the kind chip', () => {
  const p = s7Page();
  p.paint({ stateLine: S7_LINE, needCount: 4 });
  assert.equal(p.detail(), S7_LINE);
  assert.deepEqual(p.chips().map((c) => c.textContent), ['4 need you']);
  assert.deepEqual([p.chips()[0].tagName, p.chips()[0].className], ['SPAN', 'kind-chip']);
  assert.equal(p.chips()[0].previousElementSibling, p.root.querySelector('.gpage-head .kind-chip:not([data-need])'));
  assert.equal(p.root.querySelector('.gpage-head .kind-chip').textContent, 'Feature', 'the kind chip is untouched');
  // No trailing \b: textContent runs the chip straight into the next word.
  assert.equal(p.root.textContent.match(/\bneed you/g)?.length, 1, 'the count is said once on the page');
  p.paint({ stateLine: S7_LINE, needCount: 4 });
  assert.equal(p.chips().length, 1, 'a repaint adds no second chip');
  p.paint({ stateLine: S7_LINE, needCount: 1 });
  assert.deepEqual(p.chips().map((c) => c.textContent), ['1 needs you']);
  p.paint({ stateLine: S7_LINE, needCount: 0 });
  assert.equal(p.root.querySelector('[data-need]'), null, 'nothing at zero');
  assert.equal(p.detail(), S7_LINE);
});

test('s7 T16 feature page: without `stateLine` and `needCount` the page is today\'s, also after a paint that had them', () => {
  const today = s7Page();
  today.paint();
  assert.equal(today.root.querySelector('[data-need]'), null);
  const empty = s7Page();
  empty.paint({ stateLine: null, needCount: 0 });
  assert.equal(empty.root.outerHTML, today.root.outerHTML);
  const p = s7Page();
  p.paint({ stateLine: S7_LINE, needCount: 4 });
  assert.notEqual(p.detail(), today.detail(), 'the state line replaced the model\'s line');
  p.paint();
  assert.equal(p.root.querySelector('[data-need]'), null);
  assert.equal(p.detail(), today.detail());
});

test('s7 T16 feature page: while Ship is blocked the reason still ends the state line', () => {
  const reason = 'Waiting for Compliance to confirm R-comp-4';
  const model = groupModel({ kind: 'feature', title: 'T', members: [done, done] }, { now: NOW });
  const ready = { ...row(), planning: null, model, members: model.members.map((m, i) => ({ position: i + 1, title: `S${i + 1}`, href: '#x', model: m })) };
  assert.equal(model.state, 'ready');
  const p = s7Page(ready);
  p.paint({ stateLine: S7_LINE, needCount: 0, ship: { n: 2, blocked: true, reason } });
  assert.equal(p.detail(), `${S7_LINE} · ${reason}`);
});

// ---- Shaper small runs slice 10 (R-ux-3): "Show order" on the feature page's Runs tab ------------------------------
const ORDER_HINT = 'A run sits to the right of every run it builds on. While a run is held back, only the links holding it are drawn; once none is, every link is drawn faint.';
/** featureView slice rows from `[run, buildsOn]` pairs; `done` run numbers are finished, every other run is planned. */
const orderRows = (pairs, done = []) => pairs.map(([index, buildsOn]) => SL4(index, done.includes(index) ? 'done' : 'planned',
  { title: `Run ${index}`, buildsOn: [...buildsOn], waitsFor: done.includes(index) ? [] : buildsOn.filter((d) => !done.includes(d)) }));
const SIXTEEN = SIXTEEN_RUN_LINKS.map(({ run, dependsOn }) => [run, dependsOn]);
const FOUR_BRANCHING = [[1, []], [2, [1]], [3, [1]], [4, [2, 3]]];
const SIX_CHAIN = [[1, []], [2, [1]], [3, [2]], [4, [3]], [5, [4]], [6, [5]]];
/** A marked feature's page in a document (so focus works), painted with the 16 runs as `view.order`. */
function orderPage() {
  const doc = trackDom(new JSDOM('<!doctype html><body></body>')).window.document;
  const root = buildGroupPage(doc);
  doc.body.append(root);
  const paint = (view = {}, r = row()) => paintGroupPage(root,
    { row: r, project: 'p', tab: 'runs', overview: true, requirements: true, order: orderRows(SIXTEEN), ...view }, NOOP);
  paint();
  const q = (s) => root.querySelector(s);
  return { doc, root, paint, q, toggle: () => q('.gpage-order-toggle'), body: () => q('.gpage-order-body'),
    maps: () => root.querySelectorAll('.rom').length, panel: () => q('.gpage-panel[data-tab="runs"]') };
}
/** The toggle, which must be there. */
function toggleOf(p) {
  const t = p.toggle();
  assert.ok(t, 'the Runs tab offers Show order');
  return t;
}
function assertClosed(p, why) {
  const t = toggleOf(p);
  assert.equal(t.textContent, 'Show order', why);
  assert.equal(t.getAttribute('aria-expanded'), 'false', why);
  assert.equal(p.body().hidden, true, why);
  assert.equal(p.maps(), 0, why);
  assert.equal(t.lastElementChild.outerHTML, icon(p.doc, 'chevron-down', 12).outerHTML, why);
}
function assertOpen(p, why) {
  const t = toggleOf(p);
  assert.equal(t.textContent, 'Hide order', why);
  assert.equal(t.getAttribute('aria-expanded'), 'true', why);
  assert.equal(p.body().hidden, false, why);
  assert.equal(p.maps(), 1, why);
  assert.equal(t.lastElementChild.outerHTML, icon(p.doc, 'chevron-up', 12).outerHTML, why);
}

test('s10 syncShowOrder: no order slices → no node', async () => {
  const { syncShowOrder } = await import('../ui/public/group-page.mjs');
  assert.equal(typeof syncShowOrder, 'function', 'group-page.mjs exports syncShowOrder');
  const today = s7Page();   // a page that never had the field
  today.paint();
  const todayPanel = today.root.querySelector('.gpage-panel[data-tab="runs"]').innerHTML;
  for (const order of [undefined, null, orderRows(FOUR_BRANCHING), orderRows(SIX_CHAIN)]) {
    const p = orderPage();   // painted with the 16 runs first: the node goes, it is not just hidden
    p.paint({ order });
    assert.equal(p.q('.gpage-order'), null, JSON.stringify(order?.length ?? order));
    assert.equal(p.panel().innerHTML, todayPanel, 'the Runs panel is as without the field');
    syncShowOrder(p.root, order || null, 'feat_1');
    assert.equal(p.q('.gpage-order'), null);
  }
});

test('s10 first paint closed: one Show order toggle above the rows, with the run page\'s quiet button', () => {
  const p = orderPage();
  assert.equal(p.root.querySelectorAll('.gpage-order').length, 1);
  assert.equal(p.root.querySelectorAll('.gpage-order-toggle').length, 1);
  assertClosed(p, 'first paint');
  const t = p.toggle();
  assert.equal(t.tagName, 'BUTTON');
  assert.equal(t.getAttribute('type'), 'button');
  for (const c of ['btn', 'btn-sm', 'btn-quiet']) assert.ok(t.classList.contains(c), c);
  assert.equal(p.panel().firstElementChild, p.q('.gpage-card'), 'the status card is first in the Overview panel');
  assert.equal(p.q('.gpage-order').previousElementSibling, p.q('.gpage-card'), 'Show order right under the card');
  assert.ok(p.q('.gpage-order').compareDocumentPosition(p.q('.gpage-runs')) & 4, 'before the rows');
  assert.match(p.body().id, /^gpage-order-\d+$/);
  assert.equal(t.getAttribute('aria-controls'), p.body().id);
  const other = orderPage();
  assert.notEqual(other.body()?.id, p.body().id, 'two pages, two ids');
});

test('s10 click opens and closes the drawing', () => {
  const p = orderPage();
  const t = toggleOf(p);
  t.click();
  assertOpen(p, 'after a click');
  assert.equal(p.toggle(), t, 'the button is not replaced');
  assert.equal(t.getAttribute('aria-controls'), p.body().id);
  const map = p.body().querySelector('.rom');
  assert.ok(map, 'the drawing is in the body the button controls');
  assert.equal(map.getAttribute('aria-hidden'), null, 'the points name themselves: the map is not hidden');
  assert.deepEqual([map.getAttribute('role'), map.getAttribute('aria-label')], ['group', 'Run order']);
  assert.equal(map.querySelectorAll('.rom-run').length, 16);
  t.click();
  assertClosed(p, 'after a second click');
  assert.equal(p.toggle(), t);
});

test('s10 click keeps focus; a repaint keeps the node', () => {
  const p = orderPage();
  const t = toggleOf(p);
  t.focus();
  t.click();
  assert.equal(p.doc.activeElement, t);
  const map = p.q('.rom');
  p.paint();
  p.paint();   // fresh arrays with the same slices
  assert.equal(p.root.querySelectorAll('.gpage-order').length, 1);
  assert.equal(p.toggle(), t);
  assert.equal(p.doc.activeElement, t, 'focus stays on the toggle');
  assert.equal(p.q('.rom'), map, 'an unchanged drawing keeps its node');
  assertOpen(p, 'repaint while open keeps it open');
});

test('s10 a run turning done repaints the drawing', () => {
  const p = orderPage();
  const t = toggleOf(p);
  t.focus();
  t.click();
  const before = p.q('.rom');
  assert.ok(before.querySelector('.rom-link[data-from="2"]'), 'the fixture: links from run 2 are drawn');
  p.paint({ order: orderRows(SIXTEEN, [2]) });
  assert.notEqual(p.q('.rom'), before);
  assert.equal(p.root.querySelectorAll('.rom-link[data-from="2"]').length, 0);
  assert.ok(p.root.querySelector('.rom-link'), 'the other links stay');
  assert.equal(p.toggle(), t);
  assert.equal(p.doc.activeElement, t);
  assertOpen(p, 'still open');
});

test('s10 opening after a repaint draws the latest slices', () => {
  const p = orderPage();
  toggleOf(p);
  p.paint({ order: orderRows(SIXTEEN, [2]) });
  p.toggle().click();
  assertOpen(p, 'opened');
  assert.equal(p.root.querySelectorAll('.rom-link[data-from="2"]').length, 0, 'run 2 is done in the latest paint');
});

test('s10 another groupId resets to closed', () => {
  const p = orderPage();
  const t = toggleOf(p);
  t.click();
  assertOpen(p, 'opened');
  p.paint({}, { ...row(), groupId: 'feat_2' });
  assertClosed(p, 'another feature');
  assert.equal(p.toggle(), t, 'the button is kept');
  p.paint();
  assertClosed(p, 'back on the first feature');
});

test('s10 a tab switch keeps the choice', () => {
  const p = orderPage();
  toggleOf(p).click();
  const map = p.q('.rom');
  p.paint({ tab: 'overview' });
  p.paint({ tab: 'runs' });
  assertOpen(p, 'back on Runs');
  assert.equal(p.q('.rom'), map);
});

test('s10 a missing state repaints the kept node closed', () => {
  const p = orderPage();
  const t = toggleOf(p);
  t.click();
  assertOpen(p, 'opened');
  delete p.root.__order;
  p.paint();
  assert.equal(p.toggle(), t);
  assertClosed(p, 'no state');
});

test('s10 dropping below the threshold moves focus to the Runs tab', () => {
  const p = orderPage();
  const t = toggleOf(p);
  t.focus();
  assert.equal(p.doc.activeElement, t);
  p.paint({ order: orderRows(FOUR_BRANCHING) });
  assert.equal(p.q('.gpage-order'), null);
  assert.equal(p.doc.activeElement, p.q('.gpage-tabs .rd-tab[data-tab="runs"]'));
  const elsewhere = orderPage();
  toggleOf(elsewhere);
  const more = elsewhere.q('.gpage-tabs .rd-tab[data-tab="decisions"]');
  more.focus();
  elsewhere.paint({ order: orderRows(FOUR_BRANCHING) });
  assert.equal(elsewhere.q('.gpage-order'), null);
  assert.equal(elsewhere.doc.activeElement, more, 'focus elsewhere is left where it is');
});

test('s10 the toggle bar is right-aligned and holds only the toggle; the body carries the one hint, readable', () => {
  const p = orderPage();
  const t = toggleOf(p);
  const bar = p.q('.gpage-order > .gpage-order-bar');
  assert.ok(bar);
  assert.deepEqual([...bar.children], [t]);
  assert.equal(p.q('.gpage-order > .gpage-order-body'), p.body());
  for (const state of ['closed', 'open']) {
    const hints = p.body().querySelectorAll('p.gpage-order-hint');
    assert.equal(hints.length, 1, state);
    assert.equal(hints[0].textContent, ORDER_HINT);
    assert.doesNotMatch(hints[0].textContent, /are not drawn/, 'met links are drawn faint once no link is open');
    assert.equal(hints[0].closest('[aria-hidden="true"]'), null, 'only the drawing is hidden from screen readers');
    assert.equal(p.root.textContent.split(ORDER_HINT).length - 1, 1, 'said once on the page');
    t.click();
  }
});

// ---- R-ux-6: pointing at or keeping a run row marks that run and its drawn links in the open map -------------------
/** The `base` 16 runs (1 and 11 done) with runs 2 done too: a frame that redraws the map and rebuilds the rows. */
const orderAfter2 = () => {
  const { done, states } = ORDER_STATES.base;
  const { 2: _two, ...rest } = states;
  return sixteenSlices({ done: [...done, 2], states: rest });
};
/** Show order's page with link rows, as app.js paints a marked feature: the rows carry the status read from `order`. */
function linkedOrderPage() {
  const p = orderPage();
  const runs = (slices) => { const r = s4Row(slices); p.paint({ order: slices, status: s4Status(r) }, r); };
  runs(sixteenSlices('base'));
  assert.equal(p.root.querySelectorAll('.gpage-runs .run-member[data-run]').length, 16, 'the fixture: 16 link rows');
  const win = p.doc.defaultView;
  const fire = (el, Type, name, init = {}) => el.dispatchEvent(new win[Type](name, { bubbles: true, cancelable: true, ...init }));
  const target = (n) => p.q(`.gpage-runs .run-member[data-run="${n}"] .run-member-num`);
  const keys = (sel) => [...p.root.querySelectorAll(sel)].map((e) => `${e.dataset.from}→${e.dataset.to}`).sort();
  return {
    ...p, runs,
    over: (n) => fire(target(n), 'PointerEvent', 'pointerover'),
    out: (n) => fire(target(n), 'PointerEvent', 'pointerout', { relatedTarget: p.doc.body }),
    click: (n) => fire(target(n), 'MouseEvent', 'click', { button: 0 }),
    esc: () => fire(p.doc.body, 'KeyboardEvent', 'keydown', { key: 'Escape' }),
    /** The map's lit runs and links, and how many links are dimmed. */
    marks: () => ({ runs: [...p.root.querySelectorAll('.rom-run.is-lit')].map((r) => Number(r.dataset.run)),
      lit: keys('.rom path.rom-link.is-lit'), dim: p.root.querySelectorAll('.rom path.rom-link.is-dim').length }),
    marked: () => p.root.querySelectorAll('.rom .is-lit, .rom .is-dim').length,
  };
}
/** Run 3's two drawn links in `base`; the other 13 of 15 dim. */
const ORDER_THREE = { runs: [3], lit: ['3→10', '3→4'], dim: 13 };

test('Show order open: pointing at run 3\'s row lights the map\'s run 3 and its 2 drawn links', () => {
  const p = linkedOrderPage();
  p.toggle().click();
  assertOpen(p, 'opened');
  assert.equal(p.marked(), 0, 'nothing is marked before pointing');
  p.over(3);
  assert.deepEqual(p.marks(), ORDER_THREE);
  p.out(3);
  assert.equal(p.marked(), 0, 'leaving the rows clears the map');
});

test('kept run 3 stays lit after a frame that rebuilds the map', () => {
  const p = linkedOrderPage();
  p.toggle().click();
  p.over(3);
  p.click(3);
  p.out(3);
  assert.deepEqual(p.marks(), ORDER_THREE, 'kept after the pointer left');
  const before = p.q('.rom');
  p.runs(orderAfter2());
  assert.notEqual(p.q('.rom'), before, 'run 2 done: the map is drawn again');
  const drawn = p.root.querySelectorAll('.rom path.rom-link').length;
  assert.deepEqual(p.marks(), { ...ORDER_THREE, dim: drawn - 2 });
  p.esc();
  assert.equal(p.marked(), 0, 'Esc after keep clears every mark');
});

test('kept run 3 is lit when Show order opens after the keep', () => {
  const p = linkedOrderPage();
  p.click(3);
  p.out(3);
  assertClosed(p, 'kept while closed');
  p.toggle().click();
  assert.deepEqual(p.marks(), ORDER_THREE, 'opened');
  p.toggle().click();
  p.toggle().click();
  assert.deepEqual(p.marks(), ORDER_THREE, 'hidden and shown again');
});

test('with Show order closed, pointing changes nothing outside the rows', () => {
  const p = linkedOrderPage();
  assertClosed(p, 'closed');
  const unmarked = () => {
    const c = p.root.cloneNode(true);
    for (const n of c.querySelectorAll('.gpage-runs [data-link]')) n.removeAttribute('data-link');
    return c.outerHTML;
  };
  const before = p.root.outerHTML;
  p.over(3);
  assert.ok(p.root.querySelector('.gpage-runs [data-link]'), 'the rows are marked');
  assert.equal(unmarked(), before);
});

// ── Shaper small runs slice 11 (R-ux-2): the footer's Resume is named by the host ────────────────────────────────
test('s11: deps.resumeLabel names the footer Resume; without it, or when it is empty, it reads "Resume"', () => {
  const doc = trackDom(new JSDOM('<!doctype html><body></body>')).window.document;
  const root = buildGroupPage(doc);
  // Run 2 paused before a working run 3: the group's current member is the paused one.
  const view = { row: liveRow([done, { status: 'paused' }, { status: 'running' }]), project: '', tab: 'runs' };
  const resumes = () => visibleBar(root).filter((b) => b.dataset.modelAction === 'resume').map((b) => b.textContent);
  paintGroupPage(root, view, { ...NOOP, resumeLabel: () => 'Resume after run 6' });
  assert.deepEqual(resumes(), ['Resume after run 6']);
  paintGroupPage(root, view, NOOP);
  assert.deepEqual(resumes(), ['Resume'], 'no dep');
  paintGroupPage(root, view, { ...NOOP, resumeLabel: () => 'Resume after run 6' });
  paintGroupPage(root, view, { ...NOOP, resumeLabel: () => '' });
  assert.deepEqual(resumes(), ['Resume'], 'an empty label');
});

// ── Feature page slice 6 (R-ux-3): the tabs Overview · Requirements · Decisions · Cost · Log, and Mark and ship ──────
const S6_TABS = ['runs', 'requirements', 'decisions', 'cost', 'logs'];
const s6Doc = () => trackDom(new JSDOM('<!doctype html><body></body>')).window.document;
const s6Root = () => { const doc = s6Doc(); const root = buildGroupPage(doc); doc.body.append(root); return { doc, root }; };
const s6TabIds = (root) => [...root.querySelectorAll('.gpage-tabs .rd-tab')].map((t) => t.dataset.tab);
const s6Shown = (root) => [...root.querySelectorAll('.gpage-tabs .rd-tab')].filter((t) => !t.hidden).map((t) => t.textContent);
const s6Panel = (root, id) => root.querySelector(`.gpage-panel[data-tab="${id}"]`);
const s6Selected = (root) => root.querySelector('.rd-tab[aria-selected="true"]').dataset.tab;
/** The feature layout's tab labels (R-po-1): the first tab keeps the id `runs` and reads "Overview". */
const S6_LABELS = ['Overview', 'Requirements', 'Decisions', 'Cost', 'Log'];
const s6Labels = (root) => [...root.querySelectorAll('.gpage-tabs .rd-tab')].map((t) => t.textContent);
/** The skeleton's tabs and panels, as buildGroupPage draws them. */
const s6Shape = (root) => ({
  root: [...root.children].map((c) => c.className),
  tabs: [...root.querySelectorAll('.gpage-tabs .rd-tab')].map((t) => [t.dataset.tab, t.textContent, t.className, t.getAttribute('type'), t.getAttribute('role')]),
  panels: [...root.querySelectorAll(':scope > .gpage-panel')].map((p) => [p.dataset.tab, p.className, p.getAttribute('role'), [...p.children].map((c) => c.className)]),
});
const S6_COST = { rows: [{ key: 'p1', num: 1, label: 'Slice 1', usd: 11.5 }], totalLabel: 'Total', totalUsd: 11.5 };
const s6View = (more = {}) => ({ row: row(), project: 'p', tab: 'runs', overview: true, logs: true, requirements: true, expert: true, cost: S6_COST, markOpen: false, ...more });
const s6Deps = (calls = {}) => ({ ...NOOP, mountRequirements: () => null,
  mountOverview: (...a) => { (calls.overview ||= []).push(a); }, mountStepLog: (...a) => { (calls.steps ||= []).push(a); },
  onMarkShip: () => { calls.mark = (calls.mark || 0) + 1; } });

test('syncFeatureLayout: the tabs read Overview, Requirements, Decisions, Cost, Log, the status card is first in the Overview panel, and the Overview\'s node is first in Requirements', () => {
  const { root } = s6Root();
  const overview = root.querySelector('.gpage-overview');
  GroupPage.syncFeatureLayout(root, true);
  GroupPage.syncFeatureLayout(root, true);
  assert.deepEqual(s6TabIds(root), S6_TABS, 'once each');
  assert.deepEqual(s6Labels(root), S6_LABELS);
  assert.equal(s6Panel(root, 'runs').firstElementChild, root.querySelector('.gpage-card'), 'the status card is the first thing in Overview');
  assert.equal(root.querySelector(':scope > .gpage-card'), null, 'not a sibling above the tabs');
  assert.equal(root.querySelector('.gpage-head').nextElementSibling, root.querySelector('.gpage-tabs'), 'the tabs directly under the title');
  const cost = root.querySelector('.rd-tab[data-tab="cost"]');
  assert.ok(cost.matches('button.rd-tab.tab[type="button"][role="tab"]'));
  assert.ok(s6Panel(root, 'cost').matches('div.gpage-panel[role="tabpanel"]'));
  assert.equal(s6Panel(root, 'cost').previousElementSibling, s6Panel(root, 'decisions'));
  assert.equal(s6Panel(root, 'overview'), null, 'removed, not hidden');
  assert.equal(s6Panel(root, 'requirements').firstElementChild, overview, 'the same node, moved');
  assert.ok(s6Panel(root, 'requirements').querySelector(':scope > .gpage-requirements'));
  assert.equal(root.querySelectorAll('.gpage-overview').length, 1);
  assert.equal(root.querySelectorAll('.gpage-steplog').length, 1);
  assert.ok(s6Panel(root, 'logs').querySelector('.gpage-steplog'));
});

test('R-arch-8: the layout turned on then off leaves the tabs, panels and Overview node of a fresh page', () => {
  const { doc, root } = s6Root();
  const overview = root.querySelector('.gpage-overview');
  GroupPage.syncFeatureLayout(root, true);
  assert.ok(root.querySelector('.gpage-card').closest('.gpage-panel[data-tab="runs"]'), 'on: the card is in the Overview panel');
  root.querySelector('ul.gpage-logs').hidden = true;
  GroupPage.syncFeatureLayout(root, false);
  GroupPage.syncFeatureLayout(root, false);
  assert.deepEqual(s6TabIds(root), ['runs', 'overview', 'decisions', 'logs']);
  assert.deepEqual(s6Shape(root), s6Shape(buildGroupPage(doc)));
  assert.equal(s6Panel(root, 'overview').firstElementChild, overview, 'the same node, back under Overview');
  assert.equal(root.querySelector('ul.gpage-logs').hidden, false);
  assert.equal(root.querySelector('.gpage-steplog'), null);
});

test('a marked feature\'s page offers the five tabs; Requirements mounts the Overview view Ship first', () => {
  const { root } = s6Root();
  const overview = root.querySelector('.gpage-overview');
  const calls = {};
  paintGroupPage(root, s6View({ tab: 'requirements' }), s6Deps(calls));
  assert.deepEqual(s6Shown(root), S6_LABELS);
  assert.equal(s6Selected(root), 'requirements');
  assert.equal(calls.overview.length, 1);
  assert.equal(calls.overview[0][0], overview);
  assert.deepEqual(calls.overview[0][1], { shipFirst: true });
  assert.equal(s6Panel(root, 'requirements').firstElementChild, overview);
});

test('in the layout the old overview address selects the Overview tab; without it today\'s Overview stays', () => {
  const { root } = s6Root();
  const calls = {};
  paintGroupPage(root, s6View({ tab: 'overview' }), s6Deps(calls));
  assert.equal(s6Selected(root), 'runs');
  assert.equal(root.querySelector('.rd-tab[data-tab="runs"]').textContent, 'Overview');
  assert.equal(s6Panel(root, 'runs').hidden, false);
  assert.equal(s6Panel(root, 'requirements').hidden, true);
  assert.equal(calls.overview, undefined, 'the Requirements tab\'s view is not mounted');
  paintGroupPage(root, s6View({ tab: 'overview', requirements: false }), s6Deps());
  assert.equal(s6Selected(root), 'overview', 'a repaint with the layout off restores Overview');
  assert.deepEqual(s6Shown(root), ['Runs', 'Overview', 'Decisions', 'Logs']);
  assert.equal(root.querySelector('.rd-tab[data-tab="cost"]'), null);
});

test('the Cost tab paints the cost table in its panel', () => {
  const { root } = s6Root();
  paintGroupPage(root, s6View({ tab: 'cost' }), s6Deps());
  assert.equal(s6Selected(root), 'cost');
  assert.equal(s6Panel(root, 'cost').hidden, false);
  assert.equal(root.querySelectorAll('.gpage-cost').length, 1);
  assert.match(s6Panel(root, 'cost').querySelector('.gpage-cost tfoot').textContent, /Total\s*\$11\.50/);
  paintGroupPage(root, s6View({ tab: 'cost', cost: { ...S6_COST, totalUsd: 12 } }), s6Deps());
  assert.match(s6Panel(root, 'cost').querySelector('.gpage-cost tfoot').textContent, /\$12\.00/);
  assert.equal(root.querySelectorAll('.gpage-cost').length, 1, 'a repaint replaces the table');
});

// Shaper slice 5 (E2, E3): the layout's Log is drawn into the step log part; the run-log links move into its fold.
test('Log: in the layout the step log part draws the tab and the separate Open logs list stays hidden at every level', () => {
  const { root } = s6Root();
  for (const expert of [false, true, false]) {
    const calls = {};
    const r = row();
    paintGroupPage(root, s6View({ row: r, tab: 'logs', expert }), s6Deps(calls));
    assert.equal(s6Selected(root), 'logs', `expert ${expert}`);
    assert.equal(root.querySelector('.rd-tab[data-tab="logs"]').textContent, 'Log');
    assert.equal(root.querySelector('.rd-tab[data-tab="logs"]').hidden, false);
    assert.equal(root.querySelector('ul.gpage-logs').hidden, true, `no separate runs list, expert ${expert}`);
    assert.equal(calls.steps.length, 1);
    const [host, passed] = calls.steps[0];
    assert.equal(passed, r);
    assert.ok(host.closest('.gpage-steplog'), 'the step log part');
    assert.equal(host.closest('.gpage-panel'), s6Panel(root, 'logs'));
  }
});

test('R-arch-9: runLogItems lists Planning, then the members, with today\'s titles; hasRun only for a member with a run', () => {
  assert.equal(typeof GroupPage.runLogItems, 'function', 'group-page.mjs exports runLogItems');
  const r = { groupKind: 'feature', planning: { title: 'Plan', href: '#running/r0', pipelineId: 'p0' }, members: [
    { position: 1, title: 'Store tags', href: '#running/r1', pipelineId: 'p1' },
    { position: 2, title: 'Run tags', href: '#feature/f1', pipelineId: null, ticketId: 't2' },
    { position: 3, title: '', href: '#running/r3', pipelineId: 'p3' },
    { position: 4, title: 'Hand fix', href: '#running/r4', pipelineId: 'p4', adhoc: true },
  ] };
  const logsHref = (mb) => `${mb.href}/details/logs`;
  const items = GroupPage.runLogItems(r, logsHref);
  assert.deepEqual(items.map((i) => [i.title, i.href, i.hasRun]), [
    ['Planning', '#running/r0/details/logs', true], ['1 · Store tags', '#running/r1/details/logs', true],
    ['2 · Run tags', '#feature/f1/details/logs', false], ['3 · (untitled)', '#running/r3/details/logs', true],
    ['Hand fix', '#running/r4/details/logs', true],
  ]);
  assert.equal(new Set(items.map((i) => i.key)).size, items.length, 'each item has its own key');
  assert.deepEqual(GroupPage.runLogItems({ ...r, planning: null, groupKind: 'user' }, logsHref).map((i) => i.title),
    ['Store tags', 'Run tags', '(untitled)', 'Hand fix'], 'no Planning row of its own, and a user group is not numbered');
});

test('the status line does not repeat the ship reason on the tab that shows the Ship card (Requirements in the layout)', () => {
  const reason = 'Waiting for Compliance to confirm R-comp-4';
  const model = groupModel({ kind: 'feature', title: 'T', members: [done, done] }, { now: NOW });
  const ready = { ...row(), planning: null, model, members: model.members.map((m, i) => ({ position: i + 1, title: `S${i + 1}`, href: '#x', model: m })) };
  const { root } = s6Root();
  const status = (tab) => {
    paintGroupPage(root, s6View({ row: ready, tab, ship: { n: 2, blocked: true, reason } }), s6Deps());
    return root.querySelector('.gpage-card .run-status').textContent;
  };
  assert.ok(status('runs').includes(reason));
  assert.equal(status('requirements').includes(reason), false);
  assert.ok(status('overview').includes(reason), 'the old address opens Overview, which has no Ship card');
});

// One next step per feature (D8): "Mark and ship" is gone; the status head's main button stands for it.
test('Mark and ship is gone: with an open mark the layout\'s page bar holds no .gpage-markship and no primary', () => {
  const { root } = s6Root();
  const calls = {};
  for (const markOpen of [false, true, false]) {
    paintGroupPage(root, s6View({ markOpen }), s6Deps(calls));
    assert.equal(root.querySelector('.gpage-markship'), null, `markOpen ${markOpen}`);
    assert.equal(root.querySelectorAll('.gpage-bar .btn-primary').length, 0, `markOpen ${markOpen}`);
    for (const kept of ['.gpage-back', '.rd-crumbs', '.gpage-stop', '.gpage-more']) assert.ok(root.querySelector(`.gpage-bar > ${kept}`), `${kept} stays`);
  }
  assert.equal(GroupPage.syncMarkShip, undefined, 'group-page.mjs no longer exports syncMarkShip');
});

test('R-arch-7: a page never in the layout gets no Cost tab, step log or Mark and ship, and its Overview stays put', () => {
  const { root } = s6Root();
  const overview = root.querySelector('.gpage-overview');
  const calls = {};
  for (const tab of ['runs', 'overview', 'decisions', 'logs', 'cost']) {
    paintGroupPage(root, s6View({ tab, requirements: false, markOpen: true }), s6Deps(calls));
    assert.equal(root.querySelector('.rd-tab[data-tab="cost"], .gpage-cost, .gpage-steplog, .gpage-markship'), null, tab);
    assert.deepEqual(s6TabIds(root), ['runs', 'overview', 'decisions', 'logs'], tab);
    assert.equal(root.querySelector('.rd-tab[data-tab="runs"]').textContent, 'Runs', tab);
    assert.equal(root.querySelector('.gpage-card').parentElement, root, `${tab}: the card stays above the tabs`);
    assert.equal(root.querySelector('.gpage-card').nextElementSibling, root.querySelector('.gpage-tabs'), tab);
    assert.equal(s6Panel(root, 'overview').firstElementChild, overview, tab);
    assert.equal(root.querySelector('ul.gpage-logs').hidden, false, tab);
  }
  assert.equal(calls.steps, undefined);
  assert.equal(calls.overview.length, 1);
  assert.equal(calls.overview[0][1]?.shipFirst ?? false, false);
});

// ── Slice 7 (D7): the confirmation hold's reason links to the Ship card, only in the marked feature's layout ─────
test('s7: the layout page links a confirmation hold to the Ship card, and the hold wins over the state line', () => {
  const hold = 'Needs your confirmation: R-ux-2';
  const held = (more = {}) => {
    const model = groupModel({ kind: 'feature', title: 'Run tags', members: [done, done], hold }, { now: NOW });
    return { ...row(), planning: null, model, members: model.members.map((m, i) => ({ position: i + 1, title: `S${i + 1}`, href: '#x', model: m })), ...more };
  };
  const { root } = s6Root();
  paintGroupPage(root, s6View({ row: held(), stateLine: 'Run 2 is being built' }), s6Deps());
  const status = root.querySelector('.gpage-card .run-status');
  const link = status.querySelector('a.run-status-link');
  assert.ok(link, status.outerHTML);
  assert.equal(link.getAttribute('href'), '#feature/feat_1/requirements/ship');
  assert.equal(link.textContent, hold);
  assert.doesNotMatch(status.textContent, /Run 2 is being built/);
  const dev = s6Root().root;
  paintGroupPage(dev, { row: held(), project: 'p', tab: 'runs' }, NOOP);
  assert.equal(dev.querySelector('a.run-status-link'), null, 'no layout: no link');
  const unowned = s6Root().root;
  const model = groupModel({ kind: 'feature', title: 'T', members: [done, done], hold: 'R-ops-1 is owned by no run and confirmed by no person' }, { now: NOW });
  paintGroupPage(unowned, s6View({ row: { ...held(), model } }), s6Deps());
  assert.equal(unowned.querySelector('a.run-status-link'), null, 'another hold is plain text');
});

// ── Slice 11 (R-ux-4): the page's header line takes the Verifier's state; the Runs tab lists no round ────────────────
test('s11 group page: the header line of a failed-round feature reads the Verifier line', () => {
  const doc = trackDom(new JSDOM('<!doctype html><body></body>')).window.document;
  const root = buildGroupPage(doc);
  const built = groupRow({ id: 'feat_1', groupKind: 'feature', title: 'Run tags', smallRuns: true, cost: { usd: 3, byPipeline: { p1: 2, v1: 1 } },
    members: [{ position: 1, title: 'Slice 1', pipelineId: 'p1', kind: 'hist', href: '#history/k/p1', run: { status: 'done' } }],
    checks: [{ kind: 'check', round: 2, state: 'failed', gaps: 1, pipelineId: 'v1', runId: '', href: '#history/k/v1', cost: 1 }] }, { now: NOW });
  // A marked feature's page names its members in the card's short word (app.js gives `shortState`), as in the app.
  paintGroupPage(root, { row: built, project: 'acme', tab: 'runs', overview: true, requirements: true, shortState: () => 'done' }, NOOP);
  const status = root.querySelector('.gpage-card .run-status');
  assert.equal(status.querySelector('.run-status-detail').textContent, 'Verifier round 2 failed · 1 gap');
  assert.equal(status.dataset.state, 'failed');
  assert.doesNotMatch(root.textContent, /Ready to ship/);
  assert.equal(root.querySelectorAll('.gpage-runs .run-member').length, 1, 'rounds stay absent from the Runs tab');
});

// ── Slice 12 (R-ux-5): the feature page's stop list, first in the Runs panel; one step card, for the opened stop ─────
const paused = RUN_STATE_ROWS.find((r) => r.state === 'paused').run;
/** A marked feature's group: run 1 done, runs 2, 3 and 4 wait for an answer, run 5 paused. The current member is run 2.
 *  `two` swaps run 2's raw run (it moves on once answered). */
function s12Row(two = asking) {
  const model = groupModel({ kind: 'feature', title: 'Run tags', members: [done, two, asking, asking, paused] }, { now: NOW });
  return { kind: 'chain', groupKind: 'feature', groupId: 'feat_1', title: 'Run tags', model, costUsd: 4.2, planning: null,
    members: model.members.map((m, i) => ({ position: i + 1, title: `Slice ${i + 1}`, pipelineId: `p${i + 1}`, href: `#running/r${i + 1}`, runId: `r${i + 1}`, model: m, cost: 1 })) };
}
const s12Ask = (index) => ({ index, runId: `r${index}`, pipelineId: `p${index}`, id: `q${index}`, kind: 'gate', reason: 'check', failed: false, holdsUp: [] });
const s12Lines = (runs) => stopLinesOf({ asks: runs.map(s12Ask), slices: runs.map((i) => SL4(i, 'questions')) });
/** The page in a document, with recording stop deps and a question slot that behaves as app.js's: shown for a member,
 *  hidden for null. */
function s12Page({ focusOut = null } = {}) {
  const { doc, root } = s6Root();
  const log = { painted: [], bound: [], released: [], disposed: [], mounted: [] };
  const stopDeps = {
    paintQuestion: (ref, host) => {
      const panel = host.querySelector('.qpanel');
      log.painted.push(ref.pipelineId);
      if (!panel.querySelector('input')) { panel.append(doc.createElement('input')); panel.classList.remove('hidden'); }
      return null;
    },
    releaseQuestion: (host) => log.released.push(host),
    bindQuestion: (host, line) => { log.bound.push(line.index); return () => log.disposed.push(line.index); },
    resume: async () => ({ ok: true }),
    ...(focusOut ? { focusOut: () => focusOut(root) } : {}),
  };
  const mountQuestion = (slot, mb) => {
    log.mounted.push(mb ? mb.position : null);
    slot.hidden = !mb;
    if (mb) slot.innerHTML = '<div class="qpanel"><button type="button" class="btn btn-primary" data-qpanel-submit>Send</button></div>';
    else slot.replaceChildren();
  };
  const paint = (view = {}) => paintGroupPage(root, s6View({ row: s12Row(), ...view }), { ...s6Deps(), mountQuestion, stopDeps });
  const q = (sel) => root.querySelector(sel);
  const panel = () => s6Panel(root, 'runs');
  const list = () => q('ol.chat-rc-stops');
  const line = (run) => list()?.querySelector(`li[data-run="${run}"]`);
  const press = (run) => { const b = line(run)?.querySelector('button.chat-rc-stop-line'); assert.ok(b, `run ${run}'s line is a button`); b.click(); };
  const kids = () => [...panel().children].map((c) => c.classList[0]);
  return { doc, root, log, paint, q, panel, list, line, press, kids, cards: () => [...root.querySelectorAll('.chat-rc-stop-q')] };
}
const S12_HEADINGS = 'h1, h2, h3, h4, h5, h6, [role="heading"]';

test('S12 feature layout with view.stops: ol.chat-rc-stops follows the status card in the Overview panel, with 3 lines and 0 step cards; no heading added', () => {
  const today = s12Page();
  today.paint();
  const p = s12Page();
  p.paint({ stops: s12Lines([2, 3, 4]) });
  assert.equal(p.panel().firstElementChild, p.q('.gpage-card'), 'the status card first');
  const list = p.q('.gpage-card').nextElementSibling;
  assert.ok(list.matches('ol.chat-rc-stops'), `under the card: ${list.tagName}.${list.className}`);
  assert.equal(list.getAttribute('aria-label'), 'Open stops');
  assert.equal(list.hidden, false);
  assert.deepEqual([...list.querySelectorAll(':scope > li.chat-rc-stop')].map((li) => li.dataset.run), ['2', '3', '4']);
  assert.deepEqual([...list.querySelectorAll('.chat-rc-stop-text')].map((x) => x.textContent),
    ['Run 2 · plan approval', 'Run 3 · plan approval', 'Run 4 · plan approval']);
  assert.equal(p.cards().length, 0);
  assert.deepEqual([p.log.painted, p.log.bound], [[], []]);
  assert.equal(list.querySelector(S12_HEADINGS), null);
  assert.equal(p.root.querySelectorAll(S12_HEADINGS).length, today.root.querySelectorAll(S12_HEADINGS).length, 'no new heading on the page');
  p.paint({ stops: s12Lines([2, 3, 4]) });
  assert.equal(p.root.querySelectorAll('ol.chat-rc-stops').length, 1, 'one list');
  assert.equal(p.q('.gpage-card').nextElementSibling, list, 'the same node, still under the card');
});

test('S12: opening line 2 mounts 1 step card and .gpage-question stays hidden when the current member is listed', () => {
  const p = s12Page();
  p.paint({ stops: s12Lines([2, 3, 4]) });
  assert.deepEqual(p.log.mounted, [null], 'the listed current member draws no question slot');
  assert.equal(p.q('.gpage-question').hidden, true);
  p.press(3);                                       // the second line
  assert.equal(p.cards().length, 1);
  assert.equal(p.cards()[0].closest('li.chat-rc-stop'), p.line(3));
  assert.deepEqual(p.log.bound, [3]);
  const input = p.cards()[0].querySelector('input');
  input.value = 'half typed';
  input.focus();
  p.paint({ stops: s12Lines([2, 3, 4]) });          // a run frame repaints the page
  assert.equal(p.cards().length, 1);
  assert.equal(p.line(3).querySelector('input'), input);
  assert.equal(input.value, 'half typed');
  assert.equal(p.doc.activeElement, input);
  assert.deepEqual(p.log.bound, [3]);
  assert.equal(p.q('.gpage-question').hidden, true);
  assert.deepEqual(p.log.mounted, [null, null]);
});

test('S12 R-arch-10: no view.stops (flag off, unmarked), none listed, or no feature layout: no .chat-rc-stops node and the question slot is as today', () => {
  for (const view of [{}, { stops: [] }, { requirements: false, stops: s12Lines([2, 3, 4]) }]) {
    const p = s12Page();
    p.paint(view);
    const label = JSON.stringify({ requirements: view.requirements, stops: view.stops?.length });
    assert.equal(p.q('.chat-rc-stops'), null, label);
    assert.deepEqual(p.log.mounted, [2], `${label}: the current member keeps its question`);
    assert.equal(p.q('.gpage-question').hidden, false, label);
    // One next step (D8): in the feature layout the bar draws no Answer; outside it, today's bar.
    assert.deepEqual(visibleBar(p.root).map((b) => b.dataset.modelAction), view.requirements === false ? ['answer'] : [], label);
  }
});

test('S12: when the last stop leaves, the list stays hidden and empty, the open card is released, and the question slot is as today', () => {
  const p = s12Page();
  p.paint({ stops: s12Lines([2, 3, 4]) });
  p.press(3);
  p.paint({ stops: [] });
  assert.ok(p.list(), 'the list node');
  assert.equal(p.list().hidden, true);
  assert.equal(p.list().children.length, 0);
  assert.deepEqual(p.log.disposed, [3]);
  assert.equal(p.log.released.length, 1);
  assert.equal(p.log.mounted.at(-1), 2);
  assert.deepEqual(visibleBar(p.root).map((b) => b.dataset.modelAction), [], 'one next step (D8): the layout\'s bar draws no Answer');
});

test('S12: with view.order offered, the Overview panel reads .gpage-card, ol.chat-rc-stops, .gpage-order, the empty .gpage-narrow, .gpage-runs, on the first paint and after Show order is removed and rebuilt', () => {
  const p = s12Page();
  const stops = s12Lines([2, 3, 4]);
  const order = ['gpage-card', 'chat-rc-stops', 'gpage-order', 'gpage-narrow', 'gpage-runs'];
  p.paint({ stops, order: orderRows(SIXTEEN) });
  assert.deepEqual(p.kids().slice(0, 5), order, 'first paint');
  p.paint({ stops, order: orderRows(SIX_CHAIN) });  // not offered: removed
  assert.deepEqual(p.kids().slice(0, 4), ['gpage-card', 'chat-rc-stops', 'gpage-narrow', 'gpage-runs']);
  assert.equal(p.q('.gpage-order'), null);
  p.paint({ stops, order: orderRows(SIXTEEN) });    // built again: it goes under the card, and the list back above it
  assert.deepEqual(p.kids().slice(0, 5), order, 'after a rebuild');
  assert.equal(p.q('.gpage-narrow').textContent, '', 'nothing is narrowed: it says nothing');
});

test('S12: lines listed, all closed: the head shows no Answer and .gpage-question stays hidden, on the Runs tab and on the Cost tab', () => {
  for (const tab of ['runs', 'cost']) {
    const control = s12Page();
    control.paint({ tab, requirements: false });
    assert.deepEqual(visibleBar(control.root).map((b) => b.dataset.modelAction), ['answer'], `${tab}: the fixture offers Answer outside the layout`);
    const p = s12Page();
    p.paint({ tab, stops: s12Lines([2, 3, 4]) });
    assert.equal(s6Selected(p.root), tab);
    assert.deepEqual(visibleBar(p.root).map((b) => b.dataset.modelAction), [], tab);
    assert.equal(p.q('.gpage-question').hidden, true, tab);
    assert.equal(p.cards().length, 0, tab);
    assert.equal(s6Panel(p.root, 'cost').querySelector('.chat-rc-stops'), null, 'the Cost tab shows no list');
    assert.equal(p.root.querySelectorAll('.chat-rc-stops').length, 1, 'the one list, in the Runs panel');
    assert.ok(s6Panel(p.root, 'runs').querySelector(':scope > .chat-rc-stops'), tab);
  }
});

test('S12: the last listed line leaves with focus inside: the focus lands in .gpage-runs once the page has painted', () => {
  let calls = 0;
  const p = s12Page({ focusOut: (root) => { calls += 1; root.querySelector('.gpage-runs button, .gpage-runs a[href]')?.focus(); } });
  p.paint({ stops: s12Lines([2]) });
  p.press(2);
  p.cards()[0].querySelector('input').focus();
  // Run 2 is answered and moves on: its row is repainted in the same paint that drops its line.
  p.paint({ stops: [], row: s12Row({ status: 'running' }) });
  assert.equal(calls, 1);
  const runs = p.q('.gpage-runs');
  assert.ok(runs.contains(p.doc.activeElement), `focus is on ${p.doc.activeElement.tagName}.${p.doc.activeElement.className}`);
});

// ── Slice 18 (D10): the page head of a feature whose runs all have open PRs says the failed round or the confirmation ─────
test('s18 group page: with every run in an open PR the head reads the failed round, or the confirmation, not In review', () => {
  const pr = { url: 'https://github.com/o/r/pull/9', number: 9, state: 'OPEN', mergeable: 'MERGEABLE' };
  const head = (more) => {
    const built = groupRow({ id: 'feat_1', groupKind: 'feature', title: 'Run tags', smallRuns: true,
      cost: { usd: 4.5, byPipeline: { p1: 2, p2: 2, v1: 0.5 } },
      members: [1, 2].map((i) => ({ position: i, title: `Slice ${i}`, pipelineId: `p${i}`, kind: 'hist', href: `#history/k/p${i}`,
        run: { status: 'done', pr } })), ...more }, { now: NOW });
    const doc = trackDom(new JSDOM('<!doctype html><body></body>')).window.document;
    const root = buildGroupPage(doc);
    paintGroupPage(root, { row: built, project: 'acme', tab: 'runs', overview: true, requirements: true, shortState: () => 'done' }, NOOP);
    return root.querySelector('.gpage-card .run-status');
  };
  assert.match(head({}).textContent, /In review/, 'the control: with neither it reads In review');
  const failed = head({ checks: [{ kind: 'check', round: 2, state: 'failed', gaps: 1, pipelineId: 'v1', runId: '', href: '#history/k/v1', cost: 0.5 }] });
  assert.equal(failed.querySelector('.run-status-detail')?.textContent, 'Verifier round 2 failed · 1 gap', failed.textContent);
  assert.equal(failed.dataset.state, 'failed');
  assert.doesNotMatch(failed.textContent, /In review/);
  const hold = 'Needs your confirmation: R-ux-2';
  const held = head({ hold });
  const link = held.querySelector('a.run-status-link');
  assert.equal(link?.textContent, hold, held.textContent);
  assert.equal(link.getAttribute('href'), '#feature/feat_1/requirements/ship');
  assert.doesNotMatch(held.textContent, /In review/);
});

// ── Slice 3 of the stops outline (R-po-1): the tabs under the title, Overview first, the status card inside it ──────
const s3Card = (root) => root.querySelector('.gpage-card');
/** An observer of `nodes`; `taken()` gives the records seen since the last call. */
const s3Observe = (doc, nodes, init) => {
  const observer = new doc.defaultView.MutationObserver(() => {});
  for (const n of nodes) observer.observe(n, init);
  return { taken: () => observer.takeRecords(), stop: () => observer.disconnect() };
};
const s3Records = (records) => records.map((r) => `${r.type} ${r.target.className}${r.attributeName ? ` [${r.attributeName}]` : ''}`);

test('R-po-1 the card is moved, never rebuilt: the same .gpage-card before, during and after the layout', () => {
  const { root } = s6Root();
  const card = s3Card(root);
  const cards = () => [...root.querySelectorAll('.gpage-card')];
  assert.equal(card.parentElement, root);
  assert.equal(cards().length, 1);
  GroupPage.syncFeatureLayout(root, true);
  assert.deepEqual(cards(), [card]);
  assert.equal(card.parentElement, s6Panel(root, 'runs'), 'on: in the Overview panel');
  assert.equal(s6Panel(root, 'runs').firstElementChild, card);
  GroupPage.syncFeatureLayout(root, false);
  assert.deepEqual(cards(), [card]);
  assert.equal(card.parentElement, root, 'off: back under .gpage');
  assert.equal(card.previousElementSibling, root.querySelector('.gpage-head'));
  assert.equal(card.nextElementSibling, root.querySelector('.gpage-tabs'));
});

test('R-po-1 under the card: the stops, Show order, the narrowed line\'s host, the runs table and the Ship line, in that order', () => {
  const p = s12Page();
  p.paint({ stops: s12Lines([2, 3]), order: orderRows(SIXTEEN) });
  assert.deepEqual([...p.panel().children].map((c) => c.classList[0]),
    ['gpage-card', 'chat-rc-stops', 'gpage-order', 'gpage-narrow', 'gpage-runs', 'gpage-ship']);
  assert.equal(p.q('.gpage-narrow').textContent, '', 'nothing is narrowed: it says nothing');
  assert.equal(p.list().children.length, 2);
  // Closed stop lines: no step card is mounted until a line is pressed.
  assert.deepEqual(p.cards(), []);
  assert.deepEqual(p.log.painted, []);
});

test('R-po-1 a second paint with nothing changed records no childList mutation on .gpage or the Overview panel', () => {
  const p = s12Page();
  const view = { stops: s12Lines([2, 3]), order: orderRows(SIXTEEN) };
  p.paint(view);
  assert.equal(p.panel().firstElementChild, s3Card(p.root), 'the fixture: the card is in the Overview panel');
  const seen = s3Observe(p.doc, [p.root, p.panel()], { childList: true });
  p.paint(view);
  assert.deepEqual(s3Records(seen.taken()), []);
  seen.stop();
});

test('R-po-1 focus in the card survives the move, on and off', () => {
  const { doc, root } = s6Root();
  const button = doc.createElement('button');
  button.type = 'button';
  root.querySelector('.gpage-card .rd-head-acts').append(button);
  const refocus = [];
  const focus = button.focus.bind(button);
  button.focus = (...args) => { refocus.push(args[0]); focus(...args); };
  button.focus();
  for (const on of [true, false]) {
    refocus.length = 0;
    GroupPage.syncFeatureLayout(root, on);
    assert.equal(s3Card(root).parentElement, on ? s6Panel(root, 'runs') : root, `layout ${on}: the card moved`);
    assert.equal(doc.activeElement, button, `layout ${on}`);
    assert.deepEqual(refocus, [{ preventScroll: true }], `layout ${on}: refocused once, without scrolling`);
    refocus.length = 0;
    GroupPage.syncFeatureLayout(root, on);
    assert.deepEqual(refocus, [], `layout ${on}: no move, no refocus`);
  }
});

test('R-po-1 the labels hold at every level: Overview, Requirements, Decisions, Cost, Log', () => {
  for (const expert of [false, true]) {
    const { root } = s6Root();
    paintGroupPage(root, s6View({ expert }), s6Deps());
    assert.deepEqual(s6Shown(root), S6_LABELS, `expert ${expert}`);
    assert.deepEqual(s6TabIds(root), S6_TABS, `expert ${expert}: no new tab id`);
  }
});

test('R-po-1 showCard selects Overview only when the card sits in a hidden panel', () => {
  assert.equal(typeof GroupPage.showCard, 'function', 'group-page.mjs exports showCard');
  const { doc, root } = s6Root();
  const tabs = [];
  const deps = { ...s6Deps(), onTab: (t) => tabs.push(t) };
  paintGroupPage(root, s6View({ tab: 'requirements' }), deps);
  const card = s3Card(root);
  assert.equal(GroupPage.showCard(root), card);
  assert.deepEqual(tabs, ['runs'], 'the hash follows');
  for (const t of root.querySelectorAll('.gpage-tabs .rd-tab')) {
    assert.equal(t.getAttribute('aria-selected'), String(t.dataset.tab === 'runs'), t.dataset.tab);
    assert.equal(t.classList.contains('active'), t.dataset.tab === 'runs', t.dataset.tab);
  }
  for (const panel of root.querySelectorAll('.gpage-panel')) assert.equal(panel.hidden, panel.dataset.tab !== 'runs', panel.dataset.tab);
  // Already on Overview: nothing changes.
  const everything = { subtree: true, childList: true, attributes: true, characterData: true };
  let seen = s3Observe(doc, [root], everything);
  tabs.length = 0;
  assert.equal(GroupPage.showCard(root), card);
  assert.deepEqual(tabs, []);
  assert.deepEqual(s3Records(seen.taken()), []);
  seen.stop();
  // Flag off: the card is never in a panel, whatever tab is open.
  paintGroupPage(root, s6View({ tab: 'decisions', requirements: false }), deps);
  seen = s3Observe(doc, [root], everything);
  tabs.length = 0;
  assert.equal(GroupPage.showCard(root), card);
  assert.deepEqual(tabs, []);
  assert.deepEqual(s3Records(seen.taken()), []);
  assert.equal(s6Selected(root), 'decisions');
  seen.stop();
});

test('R-po-1 a card inside a panel keeps the page\'s 22px gap under it (one scoped rule)', () => {
  const css = readFileSync(new URL('../ui/public/runs/group-page.css', import.meta.url), 'utf8');
  assert.match(css, /^\.gpage-panel\s*>\s*\.gpage-card\s*\{\s*margin:\s*0 0 22px;?\s*\}/m);
});

// ── Overview status card (slice 4, R-po-2): a head with no button, the two bars, the label rows, Where the work is ──
const OV_DONE3 = ['done', 'done', 'done'];
const OV_ALL = [...OV_DONE3, 'done', 'done'];
/** The seven states: the run names, the group's hold, the view keys app.js adds and the feature's own facts. */
const OV_STATES = [
  { name: 'working', runs: [...OV_DONE3, 'working', 'scheduled'] },
  { name: 'needs you', runs: [...OV_DONE3, 'asking', 'scheduled'] },
  { name: 'paused', runs: [...OV_DONE3, 'paused', 'scheduled'] },
  { name: 'verifying', runs: OV_ALL, hold: 'The Verifier is checking the feature', view: { ship: { n: 5, blocked: true, reason: 'The Verifier is checking the feature' } } },
  { name: 'ready, marks open', runs: OV_ALL, hold: 'Needs your confirmation: R-ux-2', ledger: [{ id: 'R-ux-2', role: 'design' }],
    view: { markOpen: true, ship: { n: 5, blocked: true, reason: 'Waiting for you to confirm R-ux-2' } } },
  { name: 'ready', runs: OV_ALL, view: { ship: { n: 5, blocked: false, reason: '' } } },
  { name: 'in review', runs: OV_ALL, mode: 'stacked', prs: Object.fromEntries([1, 2, 3, 4, 5].map((n) => [n, prOf(n)])) },
];
const ovView = (st, more = {}) => {
  const prs = st.prs || {};
  return s6View({ row: rowOf(st.runs, { prs, hold: st.hold || null }), cost: S6_COST,
    feature: featureOf({ runs: st.runs, prs, mode: st.mode || null, ...(st.ledger ? { ledger: st.ledger } : {}) }), ...(st.view || {}), ...more });
};
/** A head painter that draws what app.js's does: the PR slot's control and the head buttons. */
const ovHeadDeps = (calls) => ({ ...s6Deps(), paintHead: (acts, slot, head) => {
  calls.push(head);
  const button = slot.ownerDocument.createElement('button');
  button.type = 'button';
  button.textContent = 'Create PR';
  slot.hidden = false;
  slot.replaceChildren(button);
  renderHeadButtons(acts, head, slot, { onHead: () => {} });
} });
const ovHeadControls = (root) => root.querySelectorAll('.gpage-card .rd-sheet-head :is(button, [role="button"])').length;

// ── One next step per feature (R-po-5, R-qa-3, D6 to D8): the status head's one main button, and no primary in the bar ──
/** The reader's step, as featureView's `next` carries it in one wording. */
const nsStep = (kind, key, word, title, main = null) => ({ kind, key, word, title,
  detail: title ? title.replace(/^Your turn: /, '').replace(/^./, (c) => c.toUpperCase()) : null, main, offReason: null });
const nsShip = (title, label, go, word = 'Needs you') => nsStep('ship', 'ship', word, title, { label, value: go, go, run: null });
const NS = {
  closed: nsStep('stop', 'run-4', 'Needs you', 'Your turn: run 4\'s plan failed 2 of 5 checks', { label: 'Re-plan run 4', value: 'revise', go: 'stop', run: 4 }),
  stopped: nsStep('stop', 'run-3', 'Needs you', 'Your turn: run 3 stopped', { label: 'Resume run 3', value: 'resume', go: 'act', run: 3 }),
  verifier: nsStep('stop', 'verifier', 'Needs you', 'Your turn: answer 1 gap', { label: 'Add 1 fix run, then check again', value: 'answer', go: 'stop', run: null }),
  replan: nsStep('stop', 'replan', 'Needs you', 'Your turn: approve 4 runs', { label: 'Start 4 runs, one after another', value: 'approve', go: 'stop', run: null }),
  held: nsStep('stop', 'run-2', 'Needs you', 'Your turn: start run 2', { label: 'Start run 2 now', value: 'start', go: 'act', run: 2 }),
  marks: nsShip('Your turn: mark 2 requirements', 'Mark 2 requirements', 'mark'),
  notes: nsShip('Your turn: answer 1 note', 'Answer 1 note', 'answer'),
  ready: nsShip('Your turn: create 3 PRs', 'Create 3 PRs', 'create', 'Ready to ship'),
  paused: nsStep('paused', null, 'Paused', null),
  working: nsStep('working', null, null, null),
};
const nsFailed = (index) => ({ index, runId: null, pipelineId: `p${index}`, id: null, kind: null, reason: null, failed: true, holdsUp: [] });
/** The page with the app's two ways a stop opens below the head: its line in the stop list, and the question slot.
 *  `slot(el)` fills the question slot itself (the Verifier's question, the Re-plan the rest Split). */
function nsPage() {
  const { doc, root } = s6Root();
  const pressed = [];
  let last = null;
  let slotFill = null;
  const primary = (label, cls = '') => `<button type="button" class="btn btn-primary ${cls}">${label}</button>`;
  const stopDeps = {
    paintQuestion: (ref, host) => {
      const panel = host.querySelector('.qpanel');
      if (!panel.querySelector('button')) { panel.innerHTML = primary('Re-plan run 4', 'stopa-main'); panel.classList.remove('hidden'); }
      return null;
    },
    releaseQuestion: (host) => { const panel = host.querySelector('.qpanel'); if (panel) { panel.replaceChildren(); panel.classList.add('hidden'); } },
    bindQuestion: () => () => {},
    resume: async () => ({ ok: true }),
    describe: true, plain: false, rest: false, runTitleOf: (n) => `Slice ${n}`, replan: async () => ({ ok: true }),
    onOpenChange: () => paint(last),
  };
  const mountQuestion = (slot) => {
    if (!slotFill) { slot.hidden = true; slot.replaceChildren(); delete slot.dataset.stop; delete slot.dataset.stopTitle; return; }
    slot.hidden = false;
    slotFill(slot, primary);
  };
  function paint(view) {
    last = view;
    slotFill = view.slot || null;
    paintGroupPage(root, view, { ...s6Deps(), mountQuestion, stopDeps, onNextMain: (step, btn) => { pressed.push([step, btn]); } });
  }
  const head = () => root.querySelector('.gpage-card .rd-sheet-head');
  const list = () => root.querySelector('.gpage-panel[data-tab="runs"] > ol.chat-rc-stops');
  const line = (run) => list()?.querySelector(`li[data-run="${run}"]`);
  /** The page for the one-primary rule: the Overview panel and the page bar. */
  const primaries = () => [...visiblePrimaries(s6Panel(root, 'runs')), ...visiblePrimaries(root.querySelector('.gpage-bar'))];
  const open = (key) => {
    assert.equal(typeof StopList.openStopLine, 'function', 'stop-list.mjs exports openStopLine');
    assert.equal(StopList.openStopLine(list(), key), true, key);
    paint(last);
  };
  return { doc, root, paint, head, list, line, open, primaries, pressed,
    headButtons: () => [...head().querySelectorAll('button, [role="button"]')].filter((b) => !b.closest('[hidden]')),
    word: () => head().querySelector('.run-status-word')?.textContent,
    detail: () => head().querySelector('.run-status-detail')?.textContent,
    state: () => root.querySelector('.gpage-card .run-status').dataset.state,
    bar: () => [...root.querySelectorAll('.gpage-actions [data-model-action]')].filter((b) => !b.hidden) };
}
const nsView = (runs, next, more = {}) => ovView({ runs, ...(more.hold ? { hold: more.hold } : {}) }, { next, ...more });
const NS_ASKING = [...OV_DONE3, 'asking', 'scheduled'];
const NS_STOPPED = ['done', 'done', 'stopped', 'scheduled'];
const NS_TABLE = [
  { name: 'a closed stop', view: () => nsView(NS_ASKING, NS.closed, { stops: s12Lines([4]) }), head: 'Re-plan run 4' },
  { name: 'an opened stop', view: () => nsView(NS_ASKING, NS.closed, { stops: s12Lines([4]) }), open: 'run-4', below: 'Re-plan run 4' },
  { name: 'marks open', view: () => nsView(OV_ALL, NS.marks, { hold: 'Needs your confirmation: R-ux-2', markOpen: true }), head: 'Mark 2 requirements' },
  { name: 'notes open', view: () => nsView(OV_ALL, NS.notes), head: 'Answer 1 note' },
  { name: 'ship ready', view: () => nsView(OV_ALL, NS.ready), head: 'Create 3 PRs' },
  { name: 'stopped run 3, closed', view: () => nsView(NS_STOPPED, NS.stopped, { stops: stopLinesOf({ asks: [nsFailed(3)], slices: [SL4(3, 'error')] }) }), head: 'Resume run 3' },
  { name: 'stopped run 3, opened', view: () => nsView(NS_STOPPED, NS.stopped, { stops: stopLinesOf({ asks: [nsFailed(3)], slices: [SL4(3, 'error')] }) }),
    open: 'run-3', below: 'Resume run 3' },
  { name: 'the Verifier asks in the question slot', view: () => nsView(OV_ALL, NS.verifier, { slot: (slot, primary) => {
    slot.dataset.stop = ''; slot.innerHTML = `<div class="qpanel">${primary('Add 1 fix run, then check again')}</div>`; } }), below: 'Add 1 fix run, then check again' },
];

test('overview head: exactly one primary on the page in each state with a step, in the head while the stop is closed, below once it is opened', () => {
  for (const row of NS_TABLE) {
    const p = nsPage();
    p.paint(row.view());
    if (row.open) p.open(row.open);
    const label = row.head || row.below;
    assert.deepEqual(p.primaries().map((b) => b.textContent), [label], row.name);
    if (row.head) {
      const [main] = p.headButtons();
      assert.deepEqual(p.headButtons(), [p.primaries()[0]], `${row.name}: the head holds that one button`);
      assert.equal(main.dataset.act, 'next-main', row.name);
      assert.equal(main.closest('.rd-head-acts')?.hidden, false, row.name);
    } else {
      assert.deepEqual(p.headButtons(), [], `${row.name}: none in the head`);
    }
    if (row.open) assert.ok(p.line(Number(row.open.slice(4))).contains(p.primaries()[0]), `${row.name}: inside the stop line`);
    assert.equal(p.root.querySelectorAll('.gpage-bar .btn-primary').length, 0, `${row.name}: none in the page bar`);
    assert.equal(p.root.querySelector('.gpage-markship'), null, row.name);
  }
});

test('overview head: the state word and detail are the next step\'s ("Needs you · Mark 2 requirements", "Ready to ship")', () => {
  const p = nsPage();
  for (const [name, view, word, detail, state] of [
    ['marks', NS_TABLE[2].view(), 'Needs you', 'Mark 2 requirements', 'needs-you'],
    ['notes', NS_TABLE[3].view(), 'Needs you', 'Answer 1 note', 'needs-you'],
    ['ready', NS_TABLE[4].view(), 'Ready to ship', 'Create 3 PRs', 'ready'],
    ['stopped', NS_TABLE[5].view(), 'Needs you', 'Run 3 stopped', 'needs-you'],
  ]) {
    p.paint(view);
    assert.deepEqual([p.word(), p.detail(), p.state()], [word, detail, state], name);
  }
});

test('overview head: with a run whose PR status is unknown the head never says Ready to ship, and keeps its main', () => {
  const p = nsPage();
  const view = nsView(OV_ALL, NS.ready);
  view.row.model = { ...view.row.model, word: 'Finished', dot: 'grey', icon: 'none', line: 'PR status unknown · 3 of 3 done', prUnknown: true };
  p.paint(view);
  assert.deepEqual([p.word(), p.detail()], ['Finished', 'PR status unknown · 3 of 3 done']);
  assert.doesNotMatch(p.head().textContent, /Ready to ship/);
  assert.deepEqual(p.headButtons().map((b) => b.textContent), ['Create 3 PRs']);
});

test('overview head: the main button survives a repaint with its focus, and a press hands the step to the host', () => {
  const p = nsPage();
  p.paint(NS_TABLE[2].view());
  const [main] = p.headButtons();
  assert.ok(main, 'the head holds its main');
  main.focus();
  p.paint(NS_TABLE[2].view());
  assert.equal(p.headButtons()[0], main, 'the same node');
  assert.equal(p.doc.activeElement, main);
  main.click();
  assert.deepEqual(p.pressed.map(([step, btn]) => [step.main.go, btn === main]), [['mark', true]]);
});

test('overview head: closing the opened stop brings the head\'s main back', () => {
  const p = nsPage();
  p.paint(NS_TABLE[5].view());
  p.open('run-3');
  assert.deepEqual(p.headButtons(), []);
  p.line(3).querySelector('button.chat-rc-stop-line').click();
  assert.deepEqual(p.headButtons().map((b) => b.textContent), ['Resume run 3']);
  assert.deepEqual(p.primaries().length, 1);
});

test('overview head: while the Re-plan the rest Split is mounted, the head reads that card\'s title and holds no button', () => {
  const p = nsPage();
  const view = nsView(['done', 'scheduled'], NS.replan, { slot: (slot, primary) => {
    slot.dataset.stopTitle = 'Your turn: approve 3 runs';            // the person's edits left 3 runs; the server asked 4
    slot.innerHTML = `<div class="qpanel">${primary('Start 3 runs, one after another')}</div>`; } });
  p.paint(view);
  assert.deepEqual([p.word(), p.detail()], ['Needs you', 'Approve 3 runs']);
  assert.deepEqual(p.headButtons(), []);
  assert.deepEqual(p.primaries().map((b) => b.textContent), ['Start 3 runs, one after another']);
  // The card gone, the head reads the server's step again and holds its main.
  p.paint({ ...view, slot: null });
  assert.equal(p.detail(), 'Approve 4 runs');
  assert.deepEqual(p.headButtons().map((b) => b.textContent), ['Start 4 runs, one after another']);
});

test('overview head: no button in any state while Worca works or the feature is paused; paused reads "Paused" and Resume is a plain bar button', () => {
  for (const st of OV_STATES) {
    const p = nsPage();
    p.paint(ovView(st, { next: st.name === 'paused' ? NS.paused : NS.working }));
    assert.deepEqual(p.headButtons(), [], st.name);
    assert.equal(p.root.querySelectorAll('.gpage-bar .btn-primary').length, 0, st.name);
    assert.equal(p.root.querySelector('.gpage-markship'), null, st.name);
    assert.ok(p.word(), `${st.name}: the state word`);
  }
  const p = nsPage();
  p.paint(nsView([...OV_DONE3, 'paused', 'scheduled'], NS.paused));
  assert.deepEqual([p.word(), p.state()], ['Paused', 'paused']);
  assert.deepEqual(p.primaries(), []);
  assert.deepEqual(p.bar().filter((b) => b.dataset.modelAction === 'resume').map((b) => [b.textContent, b.classList.contains('btn-primary')]),
    [['Resume', false]]);
});

test('overview head: the step\'s word keeps the Overview card\'s one bar: no stage bar and no chain bar with any next step', () => {
  for (const [runs, next] of [[[...OV_DONE3, 'paused', 'scheduled'], NS.paused], [[...OV_DONE3, 'working', 'scheduled'], NS.working],
    [NS_ASKING, NS.closed]]) {
    const { next: _, ...without } = nsView(runs, next);
    for (const [name, view] of [[next.kind, nsView(runs, next)], [`without ${next.kind}`, without]]) {
      const p = nsPage();
      p.paint(view);
      const hidden = (sel) => p.root.querySelector(`.gpage-card ${sel}`)?.hidden ?? null;
      assert.deepEqual([hidden('.run-status-bar'), hidden('.run-status-group'), hidden('.gpage-runs-bar')], [true, true, false], name);
    }
  }
});

test('overview head: a head that had a main loses it when Worca goes back to work', () => {
  const p = nsPage();
  p.paint(NS_TABLE[2].view());
  assert.equal(p.headButtons().length, 1);
  p.paint(nsView([...OV_DONE3, 'working', 'scheduled'], NS.working));
  assert.deepEqual(p.headButtons(), []);
});

test('page bar: the action the head\'s main already does is not drawn twice (a stopped run\'s Resume, a held run\'s Start)', () => {
  const p = nsPage();
  const actions = () => p.bar().map((b) => b.dataset.modelAction);
  p.paint(nsView(['done', 'paused'], NS.paused));
  assert.ok(actions().includes('resume'), 'the control: the bar offers Resume');
  p.paint(nsView(['done', 'paused'], NS.stopped));
  assert.equal(actions().includes('resume'), false, `a stopped run's Resume is the head's: ${actions().join()}`);
  p.paint(nsView(['done', 'scheduled'], NS.working));
  assert.ok(actions().includes('start-now'), 'the control: the bar offers Start now');
  p.paint(nsView(['done', 'scheduled'], NS.held));
  assert.equal(actions().includes('start-now'), false, `a held run's Start is the head's: ${actions().join()}`);
  assert.deepEqual(p.headButtons().map((b) => b.textContent), ['Start run 2 now']);
});

test('overview head: outside the feature layout `next` is ignored: today\'s head and bar', () => {
  const p = nsPage();
  p.paint(nsView(NS_ASKING, NS.marks, { requirements: false }));
  assert.equal(p.root.querySelector('[data-act="next-main"]'), null);
  assert.deepEqual(p.bar().map((b) => b.dataset.modelAction), ['answer'], 'today\'s bar Answer');
});

test('overview head: a head painted outside the layout is emptied when the layout comes on, and painted again when it goes', () => {
  const { root } = s6Root();
  const calls = [];
  const st = OV_STATES.find((x) => x.name === 'in review');
  paintGroupPage(root, ovView(st, { requirements: false }), ovHeadDeps(calls));
  assert.equal(ovHeadControls(root) > 0, true, 'the fixture: today\'s head holds its control');
  paintGroupPage(root, ovView(st), ovHeadDeps(calls));
  assert.equal(ovHeadControls(root), 0);
  assert.equal(calls.length, 1, 'the layout never calls paintHead');
  assert.ok(root.querySelector('.gpage-card > .gpage-labels') && root.querySelector('.gpage-card > .gpage-route'), 'the layout\'s parts');
  paintGroupPage(root, ovView(st, { requirements: false }), ovHeadDeps(calls));
  assert.equal(calls.length, 2);
  const acts = root.querySelector('.gpage-card .rd-sheet-head > .rd-head-acts');
  assert.equal(acts.hidden, false);
  assert.ok(acts.querySelector(':scope > .rd-pr-slot > button'), 'the PR slot again');
  assert.equal(root.querySelector('.gpage-labels'), null);
  assert.equal(root.querySelector('.gpage-route'), null);
});

test('layout off (flag off, an unmarked feature, a user group): no label rows, no route, and the PR slot is painted as today', () => {
  const st = OV_STATES.find((x) => x.name === 'working');
  for (const groupKind of ['feature', 'user']) {
    const { root } = s6Root();
    const calls = [];
    paintGroupPage(root, ovView(st, { requirements: false, row: { ...rowOf(st.runs), groupKind } }), ovHeadDeps(calls));
    assert.equal(calls.length, 1, groupKind);
    assert.ok(root.querySelector('.gpage-card .rd-sheet-head > .rd-head-acts > .rd-pr-slot > button'), groupKind);
    assert.equal(root.querySelector('.gpage-labels'), null, groupKind);
    assert.equal(root.querySelector('.gpage-route'), null, groupKind);
    assert.deepEqual([...root.querySelector('.gpage-card').children].map((c) => c.className.split(' ')[0]), ['rd-sheet-head', 'rd-kv', 'gpage-question'], groupKind);
  }
});

/** The feature layout's bar: its children, and the model buttons as [id, text, hidden]. One next step (D8): no Mark and
 *  ship and no Answer; the head's main stands for them. */
const OV_BAR = (stopShown) => ['btn btn-sm btn-quiet btn-icon gpage-back', 'rd-crumbs', 'gpage-spacer',
  'gpage-actions', `btn btn-danger gpage-stop${stopShown ? '' : ' [hidden]'}`, 'btn btn-quiet btn-icon gpage-more'];
const OV_BARS = {
  working: { bar: OV_BAR(true), buttons: [['pause', 'Pause', false]] },
  'needs you': { bar: OV_BAR(true), buttons: [] },
  paused: { bar: OV_BAR(true), buttons: [['resume', 'Resume', false]] },
  verifying: { bar: OV_BAR(false), buttons: [] },
  'ready, marks open': { bar: OV_BAR(false), buttons: [] },
  ready: { bar: OV_BAR(false), buttons: [] },
  'in review': { bar: OV_BAR(false), buttons: [] },
};
test('page bar: its buttons per state, and no primary in any', () => {
  for (const st of OV_STATES) {
    const { root } = s6Root();
    paintGroupPage(root, ovView(st), ovHeadDeps([]));
    assert.deepEqual({
      bar: [...root.querySelectorAll('.gpage-bar > *')].map((c) => `${c.className}${c.hidden ? ' [hidden]' : ''}`),
      buttons: [...root.querySelectorAll('.gpage-actions [data-model-action]')].map((b) => [b.dataset.modelAction, b.textContent, b.hidden]),
    }, OV_BARS[st.name], st.name);
    assert.equal(root.querySelectorAll('.gpage-bar .btn-primary').length, 0, `${st.name}: no primary in the bar`);
  }
});

test('overview card: 3 of 5 runs done reads 3 of 5 runs done on its one bar and 3 of 5 runs are in it', () => {
  const { root } = s6Root();
  paintGroupPage(root, ovView(OV_STATES[0]), s6Deps());
  const runsBar = root.querySelector('.gpage-card .gpage-runs-bar');
  assert.equal(runsBar?.hidden, false);
  assert.equal(runsBar.querySelector('.run-chain-label').textContent, '3 of 5 runs done');
  assert.deepEqual(routeRows(root)[0], ['feat/p3', '3 of 5 runs are in it', 'working']);
  // One bar: neither the status head's chain bar nor the current run's stage bar.
  assert.deepEqual(['.run-status-group', '.run-status-bar'].map((sel) => root.querySelector(`.gpage-card ${sel}`).hidden), [true, true]);
  assert.equal(labelValue(root, 'goal'), 'People tag runs and filter by tag.');
  assert.deepEqual([...root.querySelectorAll('.gpage-card > .rd-kv:not(.gpage-labels) > .rd-kv-row:not([hidden]) .rd-kv-k')].map((x) => x.textContent),
    ['Project'], 'the tiles stand for the Runs and Total cost rows');
});

test('overview card: view.plain gives the plain wording; without it the card is technical', () => {
  const { root } = s6Root();
  paintGroupPage(root, ovView(OV_STATES[0], { plain: true }), s6Deps());
  assert.equal(routeRows(root)[0][0], 'The feature\'s branch');
  paintGroupPage(root, ovView(OV_STATES[0], { plain: false }), s6Deps());
  assert.equal(routeRows(root)[0][0], 'feat/p3');
});

// R-po-2's example. The fixture's feature has no start time, so it draws no time tile.
test('R-po-2 example: 3 of 5 runs done and 4 of 9 requirements built shows the bar "3 of 5 runs done", the Pull request row "Opens at Ship" and the tile "4 of 9"', () => {
  const ledger = NINE_FOUR_BUILT;
  const st = { name: 'example', runs: [...OV_DONE3, 'working', 'scheduled'], ledger };
  const feature = featureOf({ runs: st.runs, ledger });
  const all = [...feature.ship.smallRuns.owned, ...feature.ship.smallRuns.confirmed];
  assert.deepEqual([all.filter((e) => e.shown.mark === 'check').length, all.length], [4, 9], 'the fixture: 4 of 9 built');
  const { root } = s6Root();
  paintGroupPage(root, ovView(st), s6Deps());
  assert.equal(root.querySelector('.gpage-card .gpage-runs-bar .run-chain-label')?.textContent, '3 of 5 runs done');
  assert.deepEqual(routeRows(root).find((r) => r[0] === 'Pull request'), ['Pull request', 'Opens at Ship', 'future']);
  assert.equal(ovHeadControls(root), 0);
  assert.deepEqual(tilesOf(root), [['3 of 5', 'runs done'], ['4 of 9', 'requirements built'], ['$11.50', 'cost']]);
});

test('the Runs and Total cost rows: hidden in the layout in every state, painted as today outside it', () => {
  const factsOf = (root) => ['project', 'runs', 'cost'].map((key) => {
    const row = root.querySelector(`.gpage-card > .rd-kv:not(.gpage-labels) > [data-fact="${key}"]`);
    return [key, row.hidden];
  });
  for (const st of OV_STATES) {
    const { root } = s6Root();
    paintGroupPage(root, ovView(st), ovHeadDeps([]));
    assert.deepEqual(factsOf(root), [['project', false], ['runs', true], ['cost', true]], st.name);
    assert.equal(root.querySelectorAll('.gpage-card > .gpage-tiles > .rd-stats').length, 1, st.name);
    paintGroupPage(root, ovView(st, { requirements: false }), ovHeadDeps([]));
    assert.deepEqual(factsOf(root), [['project', false], ['runs', false], ['cost', false]], `${st.name}, outside the layout`);
    const value = (key) => root.querySelector(`.gpage-card > .rd-kv > [data-fact="${key}"] .rd-kv-v`).textContent;
    assert.match(value('runs'), /^\d+ runs( · \d+ done)?$/, st.name);
    assert.equal(value('cost'), '$4.20', st.name);
    assert.equal(root.querySelector('.gpage-tiles'), null, `${st.name}: no tile host outside the layout`);
  }
});

// ── Slice 6 (R-ux-2): the role buttons and the narrowed line belong to the feature layout alone ──
test('outside the feature layout there is no role button and no narrowed line (flag off, an unmarked feature, a user group)', () => {
  const st = OV_STATES.find((x) => x.name === 'working');
  const found = () => ['.ov-roles', '.ov-role', '.gpage-narrow', '.gpage-narrow-line', '.gpage-narrow-all'];
  for (const groupKind of ['feature', 'user']) {
    const { root } = s6Root();
    const off = ovView(st, { requirements: false, row: { ...rowOf(st.runs), groupKind } });
    const none = () => found().filter((sel) => root.querySelector(sel));
    paintGroupPage(root, off, ovHeadDeps([]));
    assert.deepEqual(none(), [], `${groupKind}: a page never in the layout`);
    assert.equal(root.querySelector('.gpage-ship').hidden, !root.querySelector('.gpage-ship').textContent, groupKind);
    paintGroupPage(root, ovView(st), s6Deps());
    assert.ok(root.querySelector('.gpage-card button.ov-role'), 'the layout lists the roles');
    assert.ok(root.querySelector('.gpage-panel[data-tab="runs"] > .gpage-narrow + .gpage-runs'), 'and has the narrowed line\'s host');
    paintGroupPage(root, off, ovHeadDeps([]));
    assert.deepEqual(none(), [], `${groupKind}: the layout turned off again`);
    assert.equal(root.querySelector('.gpage-runs').hidden, false, groupKind);
  }
});

// ── Shaper small runs (R-po-5): a table narrowed to a role reads the whole table's own word after the role's ids ────
const LEAD_RUNS = ['done', 'working', 'asking', 'scheduled', 'scheduled', 'paused'];
/** The whole table's status by run number, as runStatus words a marked feature's rows; run 6 leaves its word to the page. */
const LEAD_STATUS = {
  1: { word: 'done', mark: 'done' },
  2: { word: 'Review · fixing 1 finding', mark: 'live' },
  3: { word: 'waiting for you', mark: 'ask' },
  4: { word: 'Answered · continues after run 3', mark: 'after', heldAnswer: true },
  5: { word: '', mark: 'ring' },
  6: { word: null, mark: null },
};
/** A feature page whose run n builds the one Design requirement R-ux-n, so the Design role narrows to every run. */
const designView = ({ runs, prs = {}, hold = null, mode = null }, more = {}) => s6View({
  row: rowOf(runs, { prs, hold }), cost: S6_COST,
  feature: featureOf({ runs, prs, mode, ledger: runs.map((_, i) => ({ id: `R-ux-${i + 1}`, run: i + 1 })),
    slices: runs.map((_, i) => ({ requirements: { ids: [`R-ux-${i + 1}`] } })) }), ...more });
const memberRows = (root) => [...root.querySelectorAll('.gpage-runs .run-member:not([data-key="planning"])')];
/** Each run row's state text by run number; '' where the row draws none. */
const statesOn = (root) => Object.fromEntries(memberRows(root).map((li) => [li.querySelector('.run-member-num').textContent,
  li.querySelector('.run-member-state')?.textContent ?? '']));
const pressDesign = (root) => root.querySelector('.gpage-card > .gpage-labels button.ov-role[data-role="design"]').click();
/** The page over every state of LEAD_STATUS: the whole table's texts, then the Design role pressed. */
function leadPage(more = {}) {
  const { root } = s6Root();
  paintGroupPage(root, designView({ runs: LEAD_RUNS }, { shortState: (mb) => `short ${mb.position}`, status: (mb) => LEAD_STATUS[mb.position], ...more }), s6Deps());
  const whole = statesOn(root);
  pressDesign(root);
  assert.equal(memberRows(root).length, LEAD_RUNS.length, 'the fixture: Design narrows to every run');
  return { root, whole, rowAt: (n) => memberRows(root)[n - 1] };
}

test('narrowed rows read the whole table\'s word after the lead', () => {
  const { root, whole } = leadPage();
  assert.deepEqual(whole, { 1: '', 2: 'Review · fixing 1 finding', 3: 'waiting for you', 4: 'Answered · continues after run 3', 5: '', 6: 'short 6' },
    'the fixture: the whole table');
  const narrowed = statesOn(root);
  assert.deepEqual(narrowed, Object.fromEntries(Object.entries(whole).map(([n, word]) => [n, word ? `R-ux-${n} · ${word}` : `R-ux-${n}`])));
  assert.doesNotMatch(root.querySelector('.gpage-runs').textContent, /\bbuil(t|ding)\b/);
});

test('a narrowed working row paints lead, stage and the detail "fixing 1 finding"', () => {
  const line = leadPage().rowAt(2).querySelector('.run-member-state');
  assert.ok(line.querySelector('.run-work-lead'), 'the split line has its lead');
  assert.equal(line.querySelector('.run-work-lead').textContent, 'R-ux-2');
  assert.match(line.querySelector('.run-work-stage')?.textContent || '', /Review$/);
  const detail = line.querySelector('.run-work-detail').cloneNode(true);
  detail.querySelector('.run-work-sep')?.remove();
  assert.equal(detail.textContent, 'fixing 1 finding');
});

test('a narrowed done row reads the lead alone and stays named "{title}, done"', () => {
  const li = leadPage().rowAt(1);
  assert.equal(li.dataset.mark, 'done');
  assert.equal(li.querySelector('.run-member-state')?.textContent, 'R-ux-1');
  const title = li.querySelector('a.run-member-title');
  assert.equal(title.getAttribute('aria-label'), 'Slice 1, done');
  assert.equal(title.getAttribute('title'), 'Slice 1, done');
});

test('a narrowed held answer keeps the dot named by the bare word', () => {
  const li = leadPage().rowAt(4);
  assert.equal(li.querySelector('.run-member-state').textContent, 'R-ux-4 · Answered · continues after run 3');
  assert.equal(li.dataset.mark, 'after');
  assert.equal(li.querySelector('.status-dot').getAttribute('aria-label'), 'Answered · continues after run 3');
});

test('a narrowed row in plain wording leads with the count, then the whole table\'s word', () => {
  const { root } = leadPage({ plain: true });
  assert.equal(statesOn(root)[1], '1 requirement');
  assert.equal(statesOn(root)[2], '1 requirement · Review · fixing 1 finding');
});

test('no narrowed row says built or building in any state of the page, with or without a row status', () => {
  for (const st of OV_STATES) {
    for (const more of [{}, { shortState: () => 'short' }]) {
      const where = `${st.name}${more.shortState ? ', short states' : ''}`;
      const { root } = s6Root();
      paintGroupPage(root, designView(st, { ...(st.view || {}), ...more }), s6Deps());
      const whole = Object.fromEntries(memberRows(root).map((li) => [li.querySelector('.run-member-num').textContent,
        li.querySelector('.run-member-state, .run-member-line')?.textContent ?? '']));
      pressDesign(root);
      assert.equal(memberRows(root).length, st.runs.length, `${where}: narrowed to every run`);
      assert.doesNotMatch(root.querySelector('.gpage-runs').textContent, /\bbuil(t|ding)\b/, where);
      assert.deepEqual(statesOn(root), Object.fromEntries(Object.entries(whole).map(([n, word]) => [n, word ? `R-ux-${n} · ${word}` : `R-ux-${n}`])), where);
    }
  }
});

// ── Slice 14 (R-ux-4): the Verifier row on the Overview's runs table, never counted as a run done ───────────────────
const s14Verify = (state, over = {}) => ({ state, round: 1, fixCycles: 0, held: 0, owned: 2, gaps: [], gapsFound: 0, head: null, headSha: null,
  pipelineId: 'v1', ticketId: 'tv', ...over });
/** A group row's check entry for the Verifier round `v1`, as groupRow gives it. */
const s14Check = (state) => ({ kind: 'check', key: 'check:feat_1/v1', round: 1, state, gaps: null, pipelineId: 'v1', runId: '', href: '#history/k/v1', cost: 1 });
/** The feature layout, all 5 runs done unless `runs` says otherwise, as app.js paints a marked feature (`shortState`
 *  names each run in one word). */
const s14View = (verify, { checks = null, runs = OV_ALL, ...more } = {}) => {
  const row = rowOf(runs);
  return s6View({ row: checks ? { ...row, checks } : row, cost: S6_COST, feature: featureOf({ runs, verify }), shortState: () => 'done', ...more });
};
const s14Rows = (root) => [...root.querySelectorAll('.gpage-runs .run-member[data-key="verifier"]')];
const s14Cells = (li) => [...li.children].map((n) => n.className.split(' ')[0]);
/** What one drawn Verifier row says: its title, word, shield tone, word ink and link. */
const s14Said = (root) => {
  const rows = s14Rows(root);
  assert.equal(rows.length, 1, 'one Verifier row');
  const title = rows[0].querySelector('.run-member-title');
  return [title.textContent, rows[0].querySelector('.run-member-state').textContent, rows[0].querySelector('.vmark')?.dataset.tone,
    rows[0].getAttribute('data-mark'), title.getAttribute('href')];
};

// R-ux-4's example, whole. "Peach" is the `checking` tone (its colour rule: test/ui-shape-verifier-mark.test.mjs).
test('R-ux-4 example: the runs table shows a "Verifier · round 1" row with a pulsing peach shield, lined up with the run rows, and the runs-done tile is unchanged', () => {
  const { root } = s6Root();
  paintGroupPage(root, s14View(null), s6Deps());
  const tiles = tilesOf(root);
  assert.deepEqual(tiles[0], ['5 of 5', 'runs done'], 'the fixture');
  paintGroupPage(root, s14View(s14Verify('verifying'), { checks: [s14Check('verifying')] }), s6Deps());
  const rows = [...root.querySelectorAll('.gpage-runs ol.run-members > li')];
  const verifier = rows.filter((li) => li.dataset.line === 'Verifier · round 1');
  assert.equal(verifier.length, 1, 'a "Verifier · round 1" row in the runs table');
  assert.equal(verifier[0].firstElementChild.matches('.vmark.is-pulse[data-tone="checking"]'), true, 'a pulsing peach shield first, in the mark column');
  assert.ok(rows.filter((li) => li !== verifier[0]).every((li) => li.firstElementChild.matches('.status-dot')), 'where every run row has its dot');
  assert.equal(verifier[0].parentElement, rows[0].parentElement, 'one list with the run rows');
  assert.deepEqual(tilesOf(root), tiles, 'the runs-done tile is unchanged');
});

test('s14 runs table: a checking Verifier is the last row, "Verifier" · "round 1" with a peach shield in the mark column', () => {
  const { root } = s6Root();
  paintGroupPage(root, s14View(s14Verify('verifying'), { checks: [s14Check('verifying')] }), s6Deps());
  assert.deepEqual(s14Said(root), ['Verifier', 'round 1', 'checking', null, '#history/k/v1']);
  const items = [...root.querySelectorAll('.gpage-runs ol.run-members > li')];
  const last = items.at(-1);
  assert.equal(last, s14Rows(root)[0], 'the last row of the runs table');
  assert.equal(last.dataset.line, 'Verifier · round 1');
  assert.equal(items.length, OV_ALL.length + 2, 'Planning, the 5 runs, then the Verifier');
  // The mark column: the shield is the first cell, where every run row has its dot; the other cells are the run rows'.
  assert.ok(last.firstElementChild.classList.contains('vmark'), 'the shield in the mark column');
  assert.equal(last.querySelector('.status-dot'), null);
  assert.ok(items[1].firstElementChild.classList.contains('status-dot'), 'the fixture: a run row\'s mark is its dot');
  assert.deepEqual(s14Cells(last).slice(1), s14Cells(items[1]).slice(1), 'same cells as the run rows');
  assert.deepEqual(['.run-member-num', '.run-member-pr', '.run-member-cost'].map((c) => last.querySelector(c).textContent), ['', '', '']);
  // Under the runs, before the line about Ship.
  const table = root.querySelector('.gpage-panel[data-tab="runs"] > .gpage-runs');
  assert.equal(table.nextElementSibling, root.querySelector('.gpage-panel[data-tab="runs"] > .gpage-ship'));
});

test('s14 runs table: waiting for you amber, halted with a failed check entry "failed" in the failed tone, stopped and paused grey; gaps, clean and accepted draw no row', () => {
  const { root } = s6Root();
  const paint = (state, checkState) => paintGroupPage(root, s14View(s14Verify(state), { checks: [s14Check(checkState)] }), s6Deps());
  for (const [state, checkState, word, tone, mark] of [
    ['asking', 'asking', 'waiting for you', 'waiting', 'ask'],
    ['halted', 'failed', 'failed', 'failed', 'failed'],
    ['halted', 'stopped', 'stopped', 'other', null],
    ['paused', 'paused', 'paused', 'other', null],
    ['verifying', 'verifying', 'round 1', 'checking', null],
  ]) {
    paint(state, checkState);   // one page repainted: each state replaces the row before it
    assert.deepEqual(s14Said(root), ['Verifier', word, tone, mark, '#history/k/v1'], `${state} / ${checkState}`);
  }
  for (const state of ['gaps', 'clean', 'accepted']) {
    paint('verifying', 'verifying');
    assert.equal(s14Rows(root).length, 1, `${state}: the row is there before`);
    paint(state, 'passed');
    assert.equal(s14Rows(root).length, 0, state);
  }
});

test('s14 runs table: a halted Verifier with no check entry links to the feature\'s own page', () => {
  const other = { ...s14Check('failed'), key: 'check:feat_1/v0', pipelineId: 'v0', href: '#history/k/v0' };
  for (const [name, verify, checks] of [
    ['no check entries', s14Verify('halted'), null],
    ['only another round\'s entry', s14Verify('halted'), [other]],
    ['no stored check, so no pipeline id', s14Verify('halted', { pipelineId: undefined }), [other]],
  ]) {
    const { root } = s6Root();
    paintGroupPage(root, s14View(verify, { checks }), s6Deps());
    assert.deepEqual(s14Said(root), ['Verifier', 'stopped', 'other', null, '#feature/feat_1'], name);
  }
});

test('s14 runs table: the runs-done tile and the bar label read the same with the Verifier row', () => {
  const read = (view) => {
    const { root } = s6Root();
    paintGroupPage(root, view, s6Deps());
    return { rows: s14Rows(root).length, tiles: tilesOf(root), bar: root.querySelector('.gpage-card .gpage-runs-bar:not([hidden]) .run-chain-label')?.textContent ?? null };
  };
  // All 5 done draws the tile and no bar; 3 of 5 draws both.
  for (const [runs, tile, bar] of [[OV_ALL, '5 of 5', null], [[...OV_DONE3, 'working', 'scheduled'], '3 of 5', '3 of 5 runs done']]) {
    const without = read(s14View(null, { runs }));
    assert.equal(without.rows, 0, 'no Verifier, no row');
    assert.deepEqual([without.tiles[0], without.bar], [[tile, 'runs done'], bar], 'the fixture');
    for (const state of ['verifying', 'asking', 'paused', 'halted']) {
      const withRow = read(s14View(s14Verify(state), { runs, checks: [s14Check(state === 'halted' ? 'stopped' : state)] }));
      assert.equal(withRow.rows, 1, `${tile} ${state}`);
      assert.deepEqual([withRow.tiles, withRow.bar], [without.tiles, without.bar], `${tile} ${state}`);
    }
  }
});

test('s14 runs table: no Verifier row outside the feature layout', () => {
  const verify = s14Verify('verifying');
  const checks = [s14Check('verifying')];
  for (const groupKind of ['feature', 'user']) {
    const { root } = s6Root();
    const off = s14View(verify, { requirements: false, row: { ...rowOf(OV_ALL), groupKind, checks } });
    paintGroupPage(root, off, s6Deps());
    assert.equal(s14Rows(root).length, 0, `${groupKind}: a page never in the layout (flag off, an unmarked feature)`);
    assert.equal(root.querySelector('.gpage-runs .vmark'), null, groupKind);
    paintGroupPage(root, s14View(verify, { checks }), s6Deps());
    assert.equal(s14Rows(root).length, 1, `${groupKind}: the layout draws it`);
    paintGroupPage(root, off, s6Deps());
    assert.equal(s14Rows(root).length, 0, `${groupKind}: the layout turned off again`);
  }
});

// ── Slice 11 of the small-runs story (H1, H2): why the Verifier runs, once on the page, and a fix run's cause ────────
const WHY_RUNS = 'All runs are done, so the result is checked against the requirements.';
const whyCount = (root) => root.textContent.split(WHY_RUNS).length - 1;
const headDetail = (root) => root.querySelector('.gpage-card .run-status-detail').textContent;
const CHECKING_HOLD = 'The Verifier is checking the feature';
/** Slice 9 (G7): the head's detail while round `n` checks. */
const CHECKING = 'The Verifier is checking the result against the story criteria';
const checkingCount = (root) => root.textContent.split(CHECKING).length - 1;
/** The Overview of a feature whose 5 runs are done and whose Verifier reads `state`, as app.js paints it. */
const whyView = (state, more = {}, verifyOver = {}) => {
  const row = rowOf(OV_ALL, { hold: CHECKING_HOLD });
  return s6View({ row, cost: S6_COST, shortState: () => 'done', next: NS.working,
    feature: featureOf({ runs: OV_ALL, ready: false, verify: s14Verify(state, verifyOver) }), ...more });
};
/** The Verifier's open gaps question in the page's question slot, as app.js mounts it with the flag on. */
const gapsSlot = async () => {
  const { renderGateCard } = await import('../ui/public/shape/step-card.mjs');
  const { verifyStop } = await import('../src/shared/shape/verifier.mjs');
  const pq = { id: 'verify-gpage-why', kind: 'gate', nodeId: 'n_verify', issues: [],
    stop: verifyStop({ gaps: [{ id: 'R-po-2', why: 'no email' }], round: 1, fixCycles: 2, texts: { 'R-po-2': 'Sign-up sends mail' } }) };
  return (slot) => {
    slot.replaceChildren();
    slot.dataset.stop = '';
    const panel = slot.ownerDocument.createElement('div');
    panel.className = 'qpanel';
    slot.append(panel);
    renderGateCard(panel, pq, { doc: slot.ownerDocument, title: pq.stop.head, chip: '', tagLevel() {}, submit: async () => true, describe: true });
  };
};

test('s9 R-po-6: while the Verifier checks, the status head\'s detail is the one checking sentence with its round, said once', () => {
  const p = nsPage();
  p.paint(whyView('verifying'));
  assert.equal(p.detail(), `${CHECKING} · round 1`);
  assert.deepEqual([checkingCount(p.root), whyCount(p.root)], [1, 0]);
  p.paint(whyView('verifying'));
  assert.equal(checkingCount(p.root), 1, 'a repaint keeps one');
});

test('s9 R-po-6: from round 2 the head says why there is another round', () => {
  const p = nsPage();
  p.paint(whyView('verifying', {}, { round: 2, fixRuns: 4 }));
  assert.equal(p.detail(), `${CHECKING} · round 2 · after 4 fix runs`);
  p.paint(whyView('verifying', {}, { round: 2, fixRuns: 0 }));
  assert.equal(p.detail(), `${CHECKING} · round 2`);
});

test('s9 the checking Verifier row reads its round alone, never "checking"; the head says the fix-run count, once on the page', () => {
  const { root } = s6Root();
  paintGroupPage(root, s14View(s14Verify('verifying', { round: 2, fixRuns: 4 }), { checks: [{ ...s14Check('verifying'), round: 2, fixRuns: 4 }] }), s6Deps());
  assert.equal(s14Said(root)[1], 'round 2');
  assert.equal(headDetail(root), `${CHECKING} · round 2 · after 4 fix runs`);
  assert.equal(root.textContent.split('after 4 fix runs').length - 1, 1, 'once per screen');
  paintGroupPage(root, s14View(s14Verify('verifying'), { checks: [s14Check('verifying')] }), s6Deps());
  assert.equal(s14Said(root)[1], 'round 1');
});

test('H1: at the open gaps stop the page says why once, in the stop; the head keeps the stop\'s own detail', async () => {
  const p = nsPage();
  p.paint(whyView('asking', { next: NS.verifier, slot: await gapsSlot() }));
  assert.equal(whyCount(p.root), 1);
  assert.equal(p.root.querySelector('.gpage-question .qwhy').textContent, WHY_RUNS);
  assert.equal(p.detail(), NS.verifier.detail);
});

test('H1: at the stopped Verifier the page says why once, in the stop; the head keeps the stop\'s own detail', async () => {
  const { paintFeatureActions } = await import('../ui/public/shape/feature-actions.mjs');
  const { featureCardModel } = await import('../ui/public/shape/feature-card.mjs');
  const { root } = s6Root();
  const feature = { ...featureOf({ runs: OV_ALL, ready: false, verify: s14Verify('halted') }), asks: [], halted: null, open: false, log: [] };
  const stopped = nsStep('stop', 'verifier', 'Needs you', 'Your turn: the Verifier stopped', { label: 'Run the Verifier check again', value: 'resume', go: 'act', run: null });
  const view = whyView('halted', { next: stopped, feature, tab: 'requirements' });
  const mountOverview = (host) => {
    host.replaceChildren();
    const foot = host.appendChild(host.ownerDocument.createElement('div'));
    paintFeatureActions(host.ownerDocument, foot, featureCardModel({ own: null, card: { pipelineId: 'p1', feature, log: [] } }).controls,
      { act: async () => ({ ok: true }), confirm: async () => true, openPlan() {} });
  };
  paintGroupPage(root, view, { ...s6Deps(), mountOverview });
  assert.equal(root.querySelector('.stopa-block .ask-mcard-title').textContent, 'Your turn: the Verifier stopped', 'the fixture: the stop is drawn');
  assert.equal(whyCount(root), 1);
  assert.equal(root.querySelector('.stopa-block .shape-feature-held-why').textContent, WHY_RUNS);
  assert.equal(headDetail(root), stopped.detail);
});

test('H1: a stale "verifying" view beside a mounted gaps question says why in the question only', async () => {
  const p = nsPage();
  p.paint(whyView('verifying', { slot: await gapsSlot() }));
  assert.equal(whyCount(p.root), 1);
  assert.equal(p.root.querySelector('.gpage-question .qwhy').textContent, WHY_RUNS);
  assert.equal(p.detail().includes(WHY_RUNS), false);
  assert.equal(checkingCount(p.root), 0, 's9: with a stop open the stop\'s words win');
});

test('H1: a page outside the feature layout (flag off, an unmarked feature) says neither why nor the checking line, and draws no pulsing shield', () => {
  const on = s6Root().root;
  paintGroupPage(on, whyView('verifying'), s6Deps());
  assert.equal(checkingCount(on), 1, 'the fixture: the layout says it');
  const off = s6Root().root;
  paintGroupPage(off, whyView('verifying', { requirements: false }), s6Deps());
  assert.deepEqual([whyCount(off), checkingCount(off)], [0, 0]);
  assert.deepEqual([s14Rows(off).length, off.querySelectorAll('.vmark.is-pulse').length], [0, 0]);
});

const FIX = "fix from the Verifier's round 3 · R-po-5";
const FIX_PLAIN = "fix from the Verifier's round 3";
const NOTE_FIX = "fix from the Verifier's round 3 · note 1";
/** Five done runs: run 3 a gap fix, run 4 a note's fix, run 5 a requirement change run (no cause). Run 3 builds the one
 *  Design requirement, so the Design role narrows to it. The cause rides on the view's slice and the row's member. */
function causeView(more = {}, causes = { 3: { round: 3, id: 'R-ux-1' }, 4: { round: 3, note: 1 } }) {
  const over = [1, 2, 3, 4, 5].map((n) => ({ requirements: { ids: n === 1 ? ['R-po-1'] : n === 3 ? ['R-ux-1'] : [] },
    ...(n >= 3 ? { kind: 'change' } : {}), ...(causes[n] ? { cause: causes[n] } : {}) }));
  const feature = featureOf({ runs: OV_ALL, ledger: [{ id: 'R-po-1', run: 1, built: true }, { id: 'R-ux-1', run: 3, built: true }], slices: over });
  const row = rowOf(OV_ALL);
  row.members = row.members.map((mb, i) => ({ ...mb, slice: feature.slices[i] }));
  return s6View({ row, cost: S6_COST, feature, shortState: () => 'done', ...more });
}
/** Each run row's cause text by run number. */
const causesOn = (root) => Object.fromEntries([...root.querySelectorAll('.gpage-runs .run-member')].flatMap((li) => {
  const c = li.querySelector('.run-member-main > .run-member-cause');
  return c ? [[li.querySelector('.run-member-num').textContent, c.textContent]] : [];
}));

test('R-qa-9: the feature page\'s fix run rows name their cause after the title; a change run and a planned run have none', () => {
  const { root } = s6Root();
  const technical = causeView({}, { 3: { round: 3, id: 'R-po-5' }, 4: { round: 3, note: 1 } });
  paintGroupPage(root, technical, s6Deps());
  assert.deepEqual(causesOn(root), { 3: FIX, 4: NOTE_FIX });
  const el = root.querySelector('.gpage-runs .run-member[data-key="p3"] .run-member-cause');
  assert.equal(el.previousElementSibling, el.parentElement.querySelector('.run-member-title'), 'right after the title');
  assert.equal(el.title, FIX);
});

test('R-rel-2: in plain wording the page leaves the requirement id out, and a note keeps its number', () => {
  const { root } = s6Root();
  paintGroupPage(root, causeView({ plain: true }, { 3: { round: 3, id: 'R-po-5' }, 4: { round: 3, note: 1 } }), s6Deps());
  assert.deepEqual(causesOn(root), { 3: FIX_PLAIN, 4: NOTE_FIX });
});

test('R-rel-2 (D7): a table narrowed to a role uses the plain form, its row word already lists the ids', () => {
  const { root } = s6Root();
  paintGroupPage(root, causeView(), s6Deps());
  assert.equal(causesOn(root)[3], "fix from the Verifier's round 3 · R-ux-1", 'the fixture, technical');
  root.querySelector('.gpage-card > .gpage-labels button.ov-role[data-role="design"]').click();
  assert.deepEqual([...root.querySelectorAll('.gpage-runs .run-member')].map((li) => li.dataset.key), ['p3'], 'narrowed to run 3');
  assert.deepEqual(causesOn(root), { 3: FIX_PLAIN });
});

test('R-arch-9: outside the feature layout the page draws no cause', () => {
  const on = s6Root().root;
  paintGroupPage(on, causeView(), s6Deps());
  assert.equal(on.querySelectorAll('.run-member-cause').length, 2, 'the fixture: the layout draws them');
  const off = s6Root().root;
  paintGroupPage(off, causeView({ requirements: false }), s6Deps());
  assert.equal(off.querySelectorAll('.run-member-cause').length, 0);
});

// ── Slice 12 (H1, H2, D2, D4): a marked feature with the flag on names its tab "Story criteria"; its id stays `requirements` ──
/** Runs `fn(doc)` on a fresh page whose <html> carries `flags`; that page is the global document too, so a reader with
 *  no document reads the same flags. */
function onCriteriaPage(flags, fn) {
  const had = Object.hasOwn(globalThis, 'document');
  const prev = globalThis.document;
  const doc = trackDom(new JSDOM(`<!doctype html><html data-flags="${flags}"><body></body></html>`)).window.document;
  globalThis.document = doc;
  try { return fn(doc); } finally { if (had) globalThis.document = prev; else delete globalThis.document; }
}
const criteriaTabOf = (root) => root.querySelector('.gpage-tabs .rd-tab[data-tab="requirements"]');
const CRITERIA_DEPS = { ...NOOP, mountRequirements: () => null };
const criteriaView = (requirements, tab = 'requirements') => ({ row: row(), project: 'p', tab, overview: true, logs: true, requirements });

test('H2: flag on and marked, the tab reads "Story criteria" (id, panel and host unchanged); unmarked has no such tab; flag off reads "Requirements"', () => {
  onCriteriaPage('shaperSmallRuns', (doc) => {
    const root = buildGroupPage(doc);
    doc.body.append(root);
    paintGroupPage(root, criteriaView(true), CRITERIA_DEPS);
    const tab = criteriaTabOf(root);
    assert.ok(tab, 'the tab is drawn');
    assert.equal(tab.textContent, 'Story criteria');
    assert.equal(tab.getAttribute('aria-selected'), 'true');
    assert.ok(root.querySelector('.gpage-panel[data-tab="requirements"] > .gpage-requirements'), 'the panel keeps its id and host');
    assert.deepEqual([...root.querySelectorAll('.gpage-tabs .rd-tab')].filter((t) => !t.hidden).map((t) => t.textContent),
      ['Overview', 'Story criteria', 'Decisions', 'Cost', 'Log']);
    assert.doesNotMatch(root.querySelector('.gpage-tabs').textContent, /requirement|criterions/i);
    paintGroupPage(root, criteriaView(true), CRITERIA_DEPS);
    assert.equal(root.querySelectorAll('.gpage-tabs .rd-tab[data-tab="requirements"]').length, 1, 'a repaint keeps one tab');
    assert.equal(criteriaTabOf(root).textContent, 'Story criteria');
  });
  onCriteriaPage('shaperSmallRuns', (doc) => {
    const root = buildGroupPage(doc);
    doc.body.append(root);
    paintGroupPage(root, criteriaView(false, 'runs'), CRITERIA_DEPS);
    assert.equal(criteriaTabOf(root), null, 'an unmarked feature with the flag on: no such tab');
    assert.deepEqual([...root.querySelectorAll('.gpage-tabs .rd-tab')].map((t) => t.textContent), GROUP_TABS.map(([, l]) => l));
  });
  onCriteriaPage('', (doc) => {
    const root = buildGroupPage(doc);
    doc.body.append(root);
    paintGroupPage(root, criteriaView(true), CRITERIA_DEPS);
    assert.equal(criteriaTabOf(root).textContent, 'Requirements', 'the gate is the live flag AND the marker');
  });
});
