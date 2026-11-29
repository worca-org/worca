// test/ui-shape-next-step-places.test.mjs — one next step per feature (R-po-5, R-qa-3, I1): one feature view, one
// nextStepOf result, painted by the 3 places that say it: the feature page's status head, the Runs list row and the
// chat card's state line.
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { useDomRelease } from './helpers/jsdom-release.mjs';
import { rowOf, featureOf, RUN } from './helpers/shape-overview-card.mjs';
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
};

/** The status head of the feature page, painted with the reader's step. */
function headOf({ runs, view }, next, plain) {
  const doc = newDoc().document;
  const root = buildGroupPage(doc);
  doc.body.append(root);
  paintGroupPage(root, { row: rowOf(runs), project: 'worca-cc', tab: 'runs', requirements: true, cost: COST, feature: view, plain,
    next: next[plain ? 'plain' : 'technical'] }, NOOP);
  const status = root.querySelector('.gpage-card .run-status');
  return { word: status.querySelector('.run-status-word').textContent, detail: status.querySelector('.run-status-detail').textContent,
    buttons: [...root.querySelectorAll('.gpage-card .rd-sheet-head button')].filter((b) => !b.closest('[hidden]')).map((b) => b.textContent) };
}

/** The Runs list row's sub line, over the group as app.js hands it to the list. */
function rowLineOf({ runs, view }, next, plain) {
  const { kind, title, word } = next[plain ? 'plain' : 'technical'];
  const row = groupRow({ id: 'feat_1', groupKind: 'feature', title: 'Run tags', smallRuns: true, groupName: 'worca-cc', next: { kind, title, word },
    members: runs.map((n, i) => ({ position: i + 1, title: view.slices[i].title, pipelineId: `p${i + 1}`, kind: 'hist', run: RUN[n] })) },
  { now: Date.parse('2026-11-29T12:00:00Z') });
  return listLine(row, { time: '12:34' });
}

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
    mains: [...built.el.querySelectorAll('[data-act="next-main"]')].filter((b) => !b.closest('[hidden]')).map((b) => b.textContent) };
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
