// test/ui-group-page.test.mjs — the group page (ui/public/group-page.mjs, runs redesign slice 4 D13): header actions,
// title + kind chip, meta, the status card, the tabs Runs · Overview · Decisions · Logs, the Runs table, the ship line,
// and the plan / review receipts of the Decisions tab (D15).
import { test, afterEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { useDomRelease } from './helpers/jsdom-release.mjs';
import { groupModel } from '../src/shared/run-model.mjs';
import { buildGroupPage, paintGroupPage, GROUP_TABS, runReceipts, groupPrList } from '../ui/public/group-page.mjs';
import * as GroupPage from '../ui/public/group-page.mjs';
import { ACTION_LABEL } from '../src/shared/run-model.mjs';
import { RUN_STATE_ROWS, NOW, REPLAY_FRAMES } from './helpers/run-states.mjs';
import { useTempHome } from './helpers/temp-home.mjs';
import { groupRow } from '../ui/public/runs-list.mjs';
import { visiblePrimaries } from './helpers/shape-overview-card.mjs';

useTempHome(after, 'worca-group-page-s4-');
const trackDom = useDomRelease(afterEach);
const done = { status: 'done', endReached: true };
const asking = RUN_STATE_ROWS.find((r) => r.state === 'needs-you').run;
const NOOP = { onAction: () => {}, onTab: () => {}, mountQuestion: () => {}, mountDecisions: () => {}, logsHref: (mb) => `${mb.href}/details/logs` };
const row = () => {
  const model = groupModel({ kind: 'chain', title: 'Run tags', members: [done, asking, { ticket: { status: 'scheduled', after: { index: 2 } } }] }, { now: NOW });
  return { kind: 'chain', groupKind: 'chain', groupId: 'g_1', title: 'Run tags', model, costUsd: 4.2,
    members: model.members.map((m, i) => ({ position: i + 1, title: `Slice ${i + 1}`, href: `#running/r${i + 1}`, runId: `r${i + 1}`, model: m, cost: 1 })) };
};

test('the group page: header, title + kind, meta, status card, tabs, Runs table, ship line', () => {
  const doc = trackDom(new JSDOM('<!doctype html><body></body>')).window.document;
  const root = buildGroupPage(doc);
  paintGroupPage(root, { row: row(), project: 'acme-app', tab: 'runs' }, NOOP);
  assert.equal(root.querySelector('.gpage-title').textContent, 'Run tags');
  assert.equal(root.querySelector('.gpage-head .kind-chip').textContent, 'Chain');   // run 3 (D7): the kind
  assert.equal(root.querySelector('.gpage-meta'), null, 'run 3 (D15): the facts block replaced the meta line');
  assert.equal(root.querySelector('.gpage-card .run-status').dataset.state, 'needs-you');
  assert.equal(root.querySelector('.gpage-card .run-status .status-dot').getAttribute('aria-label'), 'Needs you');
  assert.deepEqual([...root.querySelectorAll('.gpage-tabs .rd-tab')].map((t) => t.textContent), GROUP_TABS.map(([, l]) => l));
  assert.equal(root.querySelector('.gpage-tabs .rd-tab[aria-selected="true"]').dataset.tab, 'runs');
  // A6/A13: no Open button; each row is the target (its title link stretches over it) with a quiet chevron.
  assert.equal(root.querySelectorAll('.gpage-panel[data-tab="runs"] .run-member-open').length, 0);
  assert.equal(root.querySelectorAll('.gpage-panel[data-tab="runs"] .run-member-go').length, 3);
  assert.ok(root.querySelector('.gpage-panel[data-tab="runs"] .run-members').classList.contains('is-table'));
  assert.equal(root.querySelector('.gpage-title').title, 'Run tags', 'D13: the clamped heading carries the full title');
  assert.equal(root.querySelector('.gpage-ship').textContent, 'Create PR comes when all 3 runs are done.');
  // Run 3 (D13): the bar is the primary action, Stop (its own button), then ⋯.
  assert.deepEqual([...root.querySelectorAll('.gpage-bar [data-model-action]')].filter((b) => !b.hidden).map((b) => b.dataset.modelAction), ['answer', 'stop']);
  paintGroupPage(root, { row: row(), project: 'acme-app', tab: 'runs' }, NOOP);
  assert.equal(root.querySelectorAll('.gpage-card .status-dot').length, 1, 'a repaint never doubles the dot');
});

test('Logs links each member; the tabs are Runs, Decisions and Logs', () => {
  const doc = trackDom(new JSDOM('<!doctype html><body></body>')).window.document;
  const root = buildGroupPage(doc);
  paintGroupPage(root, { row: { ...row(), groupKind: 'user' }, project: '', tab: 'logs', logs: true }, NOOP);
  assert.deepEqual(GROUP_TABS.map(([id]) => id), ['runs', 'decisions', 'logs']);
  assert.equal(root.querySelector('.rd-tab[aria-selected="true"]').dataset.tab, 'logs');
  assert.deepEqual([...root.querySelectorAll('.gpage-panel[data-tab="logs"] a')].map((a) => a.getAttribute('href')),
    ['#running/r1/details/logs', '#running/r2/details/logs', '#running/r3/details/logs']);
  assert.equal(root.querySelector('.gpage-ship').textContent, 'Create PR comes when all 3 runs are done.');
});

test('Logs is offered only when the host says so (the run page\'s Logs tab is Expert): /logs falls back to Runs', () => {
  const doc = trackDom(new JSDOM('<!doctype html><body></body>')).window.document;
  const root = buildGroupPage(doc);
  paintGroupPage(root, { row: row(), project: '', tab: 'logs', logs: false }, NOOP);
  assert.equal(root.querySelector('.rd-tab[data-tab="logs"]').hidden, true);
  assert.equal(root.querySelector('.rd-tab[aria-selected="true"]').dataset.tab, 'runs');
  assert.equal(root.querySelector('.gpage-panel[data-tab="logs"]').hidden, true);
  paintGroupPage(root, { row: row(), project: '', tab: 'logs', logs: true }, NOOP);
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

test('a growing sequence\'s page (chat flow C15): a growth stop says its sentence and answers Plan again; the Runs fact counts build runs', () => {
  const doc = trackDom(new JSDOM('<!doctype html><body></body>')).window.document;
  const planner = { position: 1, title: 'Plan accounts', pipelineId: 'p1', status: 'done', plans: true };
  const stop = { position: 1, title: 'Plan accounts', reason: 'open-plans', waiting: 0, alsoSkips: [] };
  const grow = { state: 'held', reason: 'open-plans', plans: 3, open: [{ id: 'b', title: 'Billing' }] };
  const seq = (over = {}) => groupRow({ id: 'seq_0a1b2c3d', groupKind: 'sequence', title: 'Accounts', stop, grow, members: [planner], ...over }, { now: NOW });
  const paint = (r) => { const heads = []; const root = buildGroupPage(doc);
    paintGroupPage(root, { row: r, project: 'p', tab: 'runs' }, { ...NOOP, paintHead: (acts, slot, head) => heads.push(head) });
    return { root, head: heads.at(-1) }; };
  const held = paint(seq());
  assert.equal(held.root.querySelector('.gpage-card .run-status').dataset.text,
    'Stopped · “Plan accounts” has 3 plans. 1 still have open points: Billing. Build anyway, or plan again.');
  assert.deepEqual(held.head.after.map((b) => [b.id, b.label]), [['seq-cancel', 'Cancel the rest'], ['seq-retry', 'Plan again'], ['seq-build', 'Build anyway']]);
  assert.equal(held.root.querySelector('[data-fact="runs"] .rd-kv-v').textContent, 'Planning', 'no build run yet');
  // The planning run itself failed: its head, no "It was the last run.", and no Skip.
  const failed = paint(seq({ stop: { ...stop, reason: 'failed' }, grow: { state: 'pending' }, members: [{ ...planner, status: 'error' }] }));
  assert.equal(failed.root.querySelector('.gpage-card .run-status').dataset.text, '“Plan accounts” failed.');
  assert.deepEqual(failed.head.after.map((b) => b.id), ['seq-cancel', 'seq-retry']);
  // Grown: two build runs, one done.
  const grown = paint(seq({ stop: null, grow: { state: 'done', plans: 2 }, members: [planner,
    { position: 2, title: 'Roles', pipelineId: 'p2', status: 'done' }, { position: 3, title: 'Invites', pipelineId: 'p3', status: 'done' }] }));
  assert.match(grown.root.querySelector('[data-fact="runs"] .rd-kv-v').textContent, /^2 runs/);
  // Every "Run k" counts build runs (the planning run is no run k): Stop, the run logs and the PR list.
  const PR = (n) => ({ url: `https://github.com/o/r/pull/${n}`, number: n, state: 'OPEN' });
  const working = seq({ stop: null, grow: { state: 'done', plans: 2 }, members: [planner,
    { position: 2, title: 'Roles', pipelineId: 'p2', run: { status: 'done', pr: PR(5) } }, { position: 3, title: 'Invites', pipelineId: 'p3', run: { status: 'running', pr: PR(6) } }] });
  assert.equal(paint(working).root.querySelector('.gpage-stop').title, 'Stop Run 2');
  assert.deepEqual(GroupPage.runLogItems(working, () => '#').map((it) => it.title), ['Plan accounts', '1 · Roles', '2 · Invites']);
  assert.deepEqual(groupPrList(working).map((p) => p.name), ['Run 1', 'Run 2']);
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
  const user = paint(mk('user', { members: [done, done], pr: gh(4) }));
  assert.deepEqual(user.bar, [], 'a group shipped as one PR: no Open PR in the bar either');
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
  const model = groupModel({ kind: 'chain', title: 'Run tags', members: [done, done, done] }, { now: NOW });
  const ended = { ...row(), model, members: model.members.map((m, i) => ({ position: i + 1, title: `Slice ${i + 1}`, href: `#running/r${i + 1}`, runId: `r${i + 1}`, model: m, cost: 1 })) };
  paintGroupPage(root, { row: ended, project: 'acme-app', tab: 'runs' }, NOOP);
  assert.ok(['ready', 'in-review', 'merged'].includes(model.state), model.state);
  assert.equal(root.querySelector('.run-status-group').hidden, true, 'no group bar once the group has ended');
  assert.equal(root.querySelector('.rd-kv [data-fact="runs"] .rd-kv-v').textContent, '3 runs · 3 done');
});

test('run 3: the group page shares the run page head — kind word, crumbs, facts in the card, Stop and ⋯', () => {
  const doc = trackDom(new JSDOM('<!doctype html><body></body>')).window.document;
  const root = buildGroupPage(doc);
  doc.body.append(root);
  const more = [];
  paintGroupPage(root, { row: row(), project: 'acme-app', tab: 'runs' }, { ...NOOP, onMore: (b) => more.push(b) });
  assert.equal(root.querySelector('.gpage-head .kind-chip').textContent, 'Chain');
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
  const model = groupModel({ kind: 'chain', title: 'Run tags', members: [done, done] }, { now: NOW });
  const finished = { kind: 'chain', groupKind: 'chain', groupId: 'g_1', title: 'Run tags', model, costUsd: 1,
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
  paintGroupPage(root, { row: row(), project: 'acme-app', tab: 'runs' }, {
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
  const model = groupModel({ kind: 'chain', title: 'Run tags', members: raws, pr }, { now: NOW });
  return { kind: 'chain', groupKind: 'chain', groupId: 'g_1', title: 'Run tags', model, costUsd: 0,
    members: model.members.map((m, i) => ({ position: i + 1, title: `Slice ${i + 1}`, href: `#running/r${i + 1}`, runId: `r${i + 1}`, model: m, cost: null })) };
};
const livePage = (opts = {}) => {
  const doc = trackDom(new JSDOM('<!doctype html><body></body>')).window.document;
  const root = buildGroupPage(doc);
  doc.body.append(root);
  const paint = (raws, more = {}) => paintGroupPage(root, { row: liveRow(raws, more.pr), project: '', tab: 'runs', logs: !!opts.logs }, NOOP);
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


// ── the question slot: an open stop and a plain run's form are the page's one primary ──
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

test('runLogItems lists the members with today\'s titles; hasRun only for a member with a run', () => {
  assert.equal(typeof GroupPage.runLogItems, 'function', 'group-page.mjs exports runLogItems');
  const r = { groupKind: 'chain', members: [
    { position: 1, title: 'Store tags', href: '#running/r1', pipelineId: 'p1' },
    { position: 2, title: 'Run tags', href: '#group/g_1', pipelineId: null, ticketId: 't2' },
    { position: 3, title: '', href: '#running/r3', pipelineId: 'p3' },
    { position: 4, title: 'Hand fix', href: '#running/r4', pipelineId: 'p4', adhoc: true },
  ] };
  const logsHref = (mb) => `${mb.href}/details/logs`;
  const items = GroupPage.runLogItems(r, logsHref);
  assert.deepEqual(items.map((i) => [i.title, i.href, i.hasRun]), [
    ['1 · Store tags', '#running/r1/details/logs', true], ['2 · Run tags', '#group/g_1/details/logs', false],
    ['3 · (untitled)', '#running/r3/details/logs', true], ['Hand fix', '#running/r4/details/logs', true],
  ]);
  assert.equal(new Set(items.map((i) => i.key)).size, items.length, 'each item has its own key');
  assert.deepEqual(GroupPage.runLogItems({ ...r, groupKind: 'user' }, logsHref).map((i) => i.title),
    ['Store tags', 'Run tags', '(untitled)', 'Hand fix'], 'a user group is not numbered');
});

/** An observer of `nodes`; `taken()` gives the records seen since the last call. */
const observe = (doc, nodes, init) => {
  const observer = new doc.defaultView.MutationObserver(() => {});
  for (const n of nodes) observer.observe(n, init);
  return { taken: () => observer.takeRecords(), stop: () => observer.disconnect() };
};

test('showCard: the card under the title is returned as it is, on any tab; a card in a hidden panel selects Runs first', () => {
  assert.equal(typeof GroupPage.showCard, 'function', 'group-page.mjs exports showCard');
  const doc = trackDom(new JSDOM('<!doctype html><body></body>')).window.document;
  const root = buildGroupPage(doc);
  doc.body.append(root);
  const tabs = [];
  const deps = { ...NOOP, onTab: (t) => tabs.push(t) };
  paintGroupPage(root, { row: row(), project: 'p', tab: 'decisions', logs: true }, deps);
  const card = root.querySelector('.gpage-card');
  assert.equal(card.closest('.gpage-panel'), null, 'the card sits under the title, in no panel');
  const everything = { subtree: true, childList: true, attributes: true, characterData: true };
  const seen = observe(doc, [root], everything);
  assert.equal(GroupPage.showCard(root), card);
  assert.deepEqual(tabs, [], 'no tab change');
  assert.deepEqual(seen.taken(), [], 'nothing written');
  seen.stop();
  assert.equal(root.querySelector('.rd-tab[aria-selected="true"]').dataset.tab, 'decisions');
  // A card a host put into a panel (the branch the callers rely on): a hidden panel selects Runs and the hash follows.
  root.querySelector('.gpage-panel[data-tab="logs"]').append(card);
  assert.equal(GroupPage.showCard(root), card);
  assert.deepEqual(tabs, ['runs'], 'the hash follows');
  for (const t of root.querySelectorAll('.gpage-tabs .rd-tab')) {
    assert.equal(t.getAttribute('aria-selected'), String(t.dataset.tab === 'runs'), t.dataset.tab);
    assert.equal(t.classList.contains('active'), t.dataset.tab === 'runs', t.dataset.tab);
  }
  for (const panel of root.querySelectorAll('.gpage-panel')) assert.equal(panel.hidden, panel.dataset.tab !== 'runs', panel.dataset.tab);
});
