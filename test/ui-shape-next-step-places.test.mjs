// test/ui-shape-next-step-places.test.mjs — one next step per feature (R-po-5, R-qa-3, I1): one feature view, one
// nextStepOf result, painted by the 3 places that say it: the feature page's status head, the Runs list row and the
// chat card's state line.
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { useDomRelease } from './helpers/jsdom-release.mjs';
import { rowOf, featureOf, RUN, visiblePrimaries } from './helpers/shape-overview-card.mjs';
import { groupModel } from '../src/shared/run-model.mjs';
import { buildGroupPage, paintGroupPage } from '../ui/public/group-page.mjs';
import { groupRow, listLine } from '../ui/public/runs-list.mjs';
import { createRunCardController } from '../ui/public/chat/run-card.mjs';
import { PROGRESS_CARD_TYPE } from '../ui/public/ask-run-card.mjs';
import { applyFlags } from '../ui/public/flags.mjs';

const trackDom = useDomRelease(afterEach);
// Loaded inside each test, so each case fails on its own while the module is missing.
const load = () => import('../src/shared/shape/next-step.mjs');
const newDoc = () => trackDom(new JSDOM('<!doctype html><body></body>')).window;

const NOOP = { onAction: () => {}, onTab: () => {}, mountQuestion: () => {}, mountOverview: () => {}, mountDecisions: () => {},
  mountRequirements: () => null, logsHref: (mb) => mb.href };
const COST = { rows: [], totalLabel: 'Total', totalUsd: 1 };

/** The 3 fixtures: the run names, and the feature view the server would send for them (featureView's fields). */
const SCENES = {
  // A run that stopped on its own (it failed): the server lists it in `asks`, so both surfaces draw it as a closed line.
  stopped: () => {
    const runs = ['done', 'done', 'failed', 'scheduled'];
    const asks = [{ index: 3, runId: null, pipelineId: 'p3', id: null, kind: null, reason: null, failed: true, holdsUp: [4] }];
    return { runs, view: { ...featureOf({ runs }), asks, held: null, replan: null, halted: { index: 3, state: 'error', waiting: [4] }, open: true } };
  },
  marks: () => {
    const runs = ['done', 'done', 'done'];
    const view = featureOf({ runs, ledger: [{ id: 'R-ux-1', role: 'design' }, { id: 'R-comp-1', role: 'compliance' }] });
    // The 2 marks block Ship, as the server's ledger says: the chat card's own Create PR is off.
    const smallRuns = { ...view.ship.smallRuns, blocked: true, reason: 'Waiting for Design to confirm R-ux-1' };
    return { runs, view: { ...view, ship: { ...view.ship, smallRuns }, status: 'done', asks: [], held: null, replan: null, halted: null, open: false } };
  },
  paused: () => {
    const runs = ['done', 'paused'];
    return { runs, view: { ...featureOf({ runs }), asks: [], held: null, replan: null, halted: { index: 2, state: 'paused', waiting: [] }, open: false } };
  },
  // After Re-plan the rest, before the re-plan run asks: the stopped run keeps its state, the feature's status changed.
  replanning: (third) => closedScene('replanning', { replan: { ticketId: 't9', pipelineId: null, runId: null } }, third),
  // After Cancel the rest.
  canceled: (third) => closedScene('canceled', {}, third),
  // The re-plan is done: another feature replaced the rest.
  replanned: (third) => closedScene('replanned', { replan: { ticketId: 't9', pipelineId: 'rp1', runId: null } }, third),
};

/** The `stopped` scene under another feature status. `third`: `failed` is that scene's own runs; `stopped` is a run a
 *  person stopped with no run left after it, where the group model alone reads "Stopped at run 3 of 3". */
function closedScene(status, over, third = 'failed') {
  const { asks, ...view } = SCENES.stopped().view;   // featureView lists open stops only for an active feature
  if (third === 'failed') return { runs: ['done', 'done', 'failed', 'scheduled'], view: { ...view, status, ...over } };
  const runs = ['done', 'done', 'stopped'];
  return { runs, view: { ...view, ...featureOf({ runs }), status, held: null, replan: null,
    halted: { index: 3, state: 'stopped', waiting: [] }, open: false, ...over } };
}

/** The status head of the feature page, painted with the reader's step. */
function headOf({ runs, view }, next, plain) {
  const doc = newDoc().document;
  const root = buildGroupPage(doc);
  doc.body.append(root);
  paintGroupPage(root, { row: rowOf(runs), project: 'worca-cc', tab: 'runs', requirements: true, cost: COST, feature: view, plain,
    next: next[plain ? 'plain' : 'technical'] }, NOOP);
  const status = root.querySelector('.gpage-card .run-status');
  return { word: status.querySelector('.run-status-word').textContent, detail: status.querySelector('.run-status-detail').textContent,
    state: status.dataset.state,
    buttons: [...root.querySelectorAll('.gpage-card .rd-sheet-head button')].filter((b) => !b.closest('[hidden]')).map((b) => b.textContent) };
}

/** The Runs list row, over the group as app.js hands it to the list. */
function rowOfScene({ runs, view }, next, plain) {
  const { kind, title, word, detail, state } = next[plain ? 'plain' : 'technical'];
  return groupRow({ id: 'feat_1', groupKind: 'feature', title: 'Run tags', smallRuns: true, groupName: 'worca-cc', next: { kind, title, word, detail, state },
    members: runs.map((n, i) => ({ position: i + 1, title: view.slices[i].title, pipelineId: `p${i + 1}`, kind: 'hist', run: RUN[n] })) },
  { now: Date.parse('2026-11-29T12:00:00Z') });
}

/** The Runs list row's sub line. */
const rowLineOf = (scene, next, plain) => listLine(rowOfScene(scene, next, plain), { time: '12:34' });

/** The chat card's state line, the card as the app builds the one card of a marked feature. */
function chatOf({ runs, view }, next, plain) {
  const win = newDoc();
  const doc = win.document;
  applyFlags({ shaperSmallRuns: true }, doc);
  const members = runs.map((n) => RUN[n]);
  const feature = { ...view, id: 'feat-1', log: [], originPipelineId: 'p0', ask: null, next };
  const rest = { source: 'rest', terminal: true, status: 'done', pipelineId: 'p0' };
  const runStore = { subscribe: () => () => {}, byPipeline: (pid) => (pid === 'p0' ? rest : null), get: () => null };
  const gm = groupModel({ kind: 'feature', title: 'Run tags', planning: RUN.done, members });
  const row = { kind: 'chain', groupKind: 'feature', groupId: 'feat-1', title: 'Run tags', model: gm, count: gm.count.text,
    planning: { title: 'Planning', href: '#running/r0', model: gm.planning },
    members: gm.members.map((m, i) => ({ position: i + 1, title: view.slices[i].title, href: '#runs', model: m, pipelineId: view.slices[i].pipelineId, run: members[i] })) };
  const controls = { paintQuestion: () => null, releaseQuestion() {}, groupOf: () => row, memoFor: () => ({}), stopPlain: () => plain,
    featureAct: async () => ({ ok: true }) };
  const ctl = createRunCardController({ controls, runStore, tickMs: 0 });
  const built = ctl.build({ id: 'card_places', card: { type: PROGRESS_CARD_TYPE, pipelineId: 'p0', runId: 'run-p0', title: 'Run tags' } },
    { doc, win, shaperCard: () => ({ pipelineId: 'p0', feature, log: [], smallRuns: true }) });
  doc.body.appendChild(built.el);
  const out = { word: built.el.querySelector('.chat-rc-status .run-status-word').textContent,
    detail: built.el.querySelector('.chat-rc-status .run-status-detail').textContent,
    state: built.el.querySelector('.chat-rc-status').dataset.state,
    mains: [...built.el.querySelectorAll('[data-act="next-main"]')].filter((b) => !b.closest('[hidden]')).map((b) => b.textContent),
    primaries: visiblePrimaries(built.el).map((b) => b.textContent) };
  built.dispose();
  ctl.destroy();
  return out;
}

async function places(name, plain = false) {
  const { nextStepOf } = await load();
  const scene = SCENES[name]();
  const next = nextStepOf(scene.view);
  return { next, head: headOf(scene, next, plain), row: rowLineOf(scene, next, plain), card: chatOf(scene, next, plain) };
}
const says = (text, words, where) => assert.ok(String(text).toLowerCase().includes(words.toLowerCase()), `${where}: ${text}`);

for (const [name, words, word, main] of [
  ['stopped', 'run 3 stopped', 'Needs you', 'Resume run 3'],
  ['marks', 'mark 2 requirements', 'Needs you', 'Mark 2 requirements'],
]) {
  test(`${name}: the status head, the Runs list row and the chat card say the same step, "${words}"`, async () => {
    const p = await places(name);
    says(p.head.detail, words, 'head');
    says(p.row, words, 'row');
    says(p.card.detail, words, 'card');
    assert.ok(p.row.startsWith(`Your turn: ${words}`), p.row);
    assert.deepEqual([p.head.word, p.card.word], [word, word]);
    assert.deepEqual([p.head.buttons, p.card.mains], [[main], [main]], 'the same one main in the head and on the card');
    assert.doesNotMatch(p.row, /\bResume\b/, 'the row names no action of its own');
  });
}

test('a plain-wording lead: stopped run 3 reads "{title} stopped" in all 3 places, with no run number', async () => {
  const p = await places('stopped', true);
  for (const [where, text] of [['head', p.head.detail], ['row', p.row], ['card', p.card.detail]]) {
    says(text, 'Slice 3 stopped', where);
    assert.doesNotMatch(text, /run 3/i, where);
  }
  assert.deepEqual([p.head.buttons, p.card.mains], [['Resume the run'], ['Resume the run']]);
});

test('a paused feature reads "Paused" in all 3 places, with no main anywhere', async () => {
  const p = await places('paused');
  assert.equal(p.head.word, 'Paused');
  assert.equal(p.row.split(' · ')[0], 'Paused');
  assert.equal(p.card.word, 'Paused');
  assert.deepEqual([p.head.buttons, p.card.mains], [[], []]);
});

// ── A feature that is no longer active (slice 22, D4, D5): no stale stopped run, and no action, in any place ─────────
for (const [name, after, word, detail, state] of [
  ['replanning', 'Re-plan the rest', 'Working', 'Re-planning the rest', 'working'],
  ['canceled', 'Cancel the rest', 'Canceled', 'The rest was canceled', 'stopped'],
  ['replanned', 'a finished re-plan', 'Re-planned', 'The rest was re-planned', 'stopped'],
]) {
  test(`after ${after}: head and card read ${word} · ${detail}, and the row starts with ${detail}`, async () => {
    const { nextStepOf } = await load();
    for (const third of ['failed', 'stopped']) {
      for (const plain of [false, true]) {
        const why = `run 3 ${third}, ${plain ? 'plain' : 'technical'}`;
        const scene = SCENES[name](third);
        const next = nextStepOf(scene.view);
        const head = headOf(scene, next, plain);
        const row = rowLineOf(scene, next, plain);
        const card = chatOf(scene, next, plain);
        assert.deepEqual([head.word, head.detail], [word, detail], `head: ${why}`);
        assert.deepEqual([card.word, card.detail], [word, detail], `card: ${why}`);
        assert.equal(row, `${detail} · 12:34 · worca-cc`, `row: ${why}`);
        assert.deepEqual([head.state, card.state], [state, state], `the dot's state: ${why}`);
        for (const [where, text] of [['head word', head.word], ['head', head.detail], ['row', row], ['card word', card.word], ['card', card.detail]]) {
          assert.doesNotMatch(text, /stopped|Stopped at|Resume|run 3/i, `${where}: ${why}`);
        }
        assert.deepEqual([head.buttons, card.mains], [[], []], `no button: ${why}`);
        assert.deepEqual(card.primaries, [], `no main button anywhere on the card, its footer included: ${why}`);
      }
    }
  });
}

test('after Re-plan the rest or Cancel the rest the Runs row says its step without asking for you: it does not need you', async () => {
  const { nextStepOf } = await load();
  for (const name of ['replanning', 'canceled', 'replanned']) {
    const scene = SCENES[name]('stopped');
    assert.equal(rowOfScene(scene, nextStepOf(scene.view), false).needs, false, name);
  }
});

test('the head, the card and the Runs row say the step\'s own words, none of their own', async () => {
  const { nextStepOf } = await load();
  const scene = SCENES.replanning('stopped');
  const own = { kind: 'replanning', key: null, word: 'Working', title: null, detail: 'Words only the step holds', main: null, offReason: null, state: 'working' };
  const next = { ...nextStepOf(scene.view), kind: 'replanning', key: null, technical: own, plain: own };
  assert.equal(headOf(scene, next, false).detail, own.detail, 'head');
  assert.equal(chatOf(scene, next, false).detail, own.detail, 'card');
  assert.equal(rowLineOf(scene, next, false), `${own.detail} · 12:34 · worca-cc`, 'row');
});
