// test/ui-chat-run-card-flag-off-golden.test.mjs — slice 9 of the small runs (D11), written before any source change:
// the Chat run card of a feature that is not flag-started renders byte-identical to the checkpoint while its runs go,
// while the Verifier checks, at an open gaps stop and once it passed. Two kinds of "not flag-started": a marked feature
// (its card carries `smallRuns`) with the UI flag `shaperSmallRuns` off, and its unmarked twin with the flag on. The
// two draw different cards by design (the one card, dev's feature card), so each has its own entry. The helpers below
// are COPIED from test/ui-chat-run-card.test.mjs (not imported), so this file runs on its own inside the checkpoint
// archive.
//
// The fixture was captured ONCE, on the checkpoint, never from a changed tree:
//   D=$(mktemp -d "$TMPDIR/golden.XXXXXX"); git archive <checkpoint> | tar -x -C "$D"
//   ln -s "$PWD/node_modules" "$D/node_modules"; mkdir -p "$D/test/fixtures/shaper"
//   cp test/ui-chat-run-card-flag-off-golden.test.mjs "$D/test/"
//   (cd "$D" && UPDATE_SHAPER_CHAT_CARD_GOLDEN=1 node --test test/ui-chat-run-card-flag-off-golden.test.mjs)
//   cp "$D/test/fixtures/shaper/chat-run-card-flag-off-golden.json" test/fixtures/shaper/
// Do NOT regenerate it on a later tree: it is the proof that this output never moved.
// (Re-taken once for the agent icon picker: an icon-less agent's canvas tile now draws the placeholder icon; nothing
// else in the cases changed.)
import { test, afterEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';
import { useDomRelease } from './helpers/jsdom-release.mjs';
import { snapshotFromState } from '../ui/public/ask-run-card.mjs';
import { createChatRunCard } from '../ui/public/chat/run-card.mjs';
import { askKindOf } from '../ui/public/ask/registry.mjs';
import { NOW } from './helpers/run-states.mjs';
import { groupModel } from '../src/shared/run-model.mjs';
import { renderGateCard, stepChip, stepTitle } from '../ui/public/shape/step-card.mjs';
import { noteAnswer, forgetAnswer } from '../ui/public/shape/step-receipt.mjs';
import { verifyStop } from '../src/shared/shape/verifier.mjs';
import { applyFlags } from '../ui/public/flags.mjs';

const FIXTURE = new URL('./fixtures/shaper/chat-run-card-flag-off-golden.json', import.meta.url);
const CAPTURED_AT = '582095194';
const UPDATE = process.env.UPDATE_SHAPER_CHAT_CARD_GOLDEN === '1';
if (UPDATE && process.env.CI) throw new Error('the flag-off chat run card golden is never regenerated on CI');
const golden = UPDATE ? { capturedAt: CAPTURED_AT, cases: {} } : JSON.parse(readFileSync(FIXTURE, 'utf8'));
after(() => { if (UPDATE) writeFileSync(FIXTURE, `${JSON.stringify(golden, null, 2)}\n`); });

const trackDom = useDomRelease(afterEach);

// ── Copied from test/ui-chat-run-card.test.mjs ───────────────────────────────────────────────────────────────────────
const agent = (id, key, over = {}) => ({
  id, kind: 'agent', key, x: 0, y: 0, label: key[0].toUpperCase() + key.slice(1), color: 'violet',
  ports: { inputs: [{ id: 'task', type: 'md', loop: false }], outputs: [{ id: 'out', type: 'md', when: 'always' }], await: true }, ...over,
});
const END = { id: 'n_end', kind: 'end', key: null, x: 600, y: 0, label: 'End', color: '', ports: { inputs: [{ id: 'result', type: 'any' }], outputs: [], await: false } };
const MANIFEST = { version: 2, template: { id: 'wf_t', name: 'T' }, graph: {
  nodes: [agent('n_plan', 'planner'), agent('n_impl', 'implementer', { x: 300, color: 'green' }), END],
  wires: [
    { id: 'w1', from: { node: 'n_plan', port: 'out' }, to: { node: 'n_impl', port: 'task' }, loop: false },
    { id: 'w2', from: { node: 'n_impl', port: 'out' }, to: { node: 'n_end', port: 'result' }, loop: false },
  ] } };
const step = (over) => ({ key: over.executionId, stepIndex: null, cycle: over.ordinal ?? 1, status: 'done', activeMs: 1000, costUsd: 0.1, startedAt: '2026-08-26T10:00:00Z', ...over });
const STATE = (over = {}) => ({ id: 'abcd1234', title: 'Fix login', projectKey: 'proj-00000001', projectDir: '/repos/proj', status: 'running', stepper: MANIFEST,
  steps: [step({ executionId: 'x:n_plan:1', nodeId: 'n_plan', ordinal: 1 }), step({ executionId: 'x:n_impl:1', nodeId: 'n_impl', ordinal: 1, status: 'running', runningSince: null, trigger: { wireIds: ['w1'] } })],
  active: [{ nodeId: 'n_impl', executionId: 'x:n_impl:1' }], totalCostUsd: 0.42, totalActiveMs: 65_000, startedAt: '2026-09-07T10:00:00Z', ...over });
const IDENT = { cardId: 'card_00000001', pipelineId: 'abcd1234', runId: 'run-uuid-1', projectKey: 'proj-00000001', workspaceId: null, title: 'Fix login', label: 'proj' };
const live = (over = {}, stateOver = {}, extras = null) => ({ ...snapshotFromState(STATE(stateOver), { now: 0, extras }), source: 'live', runId: 'run-uuid-1', ...over });

function mk({ controls = {} } = {}) {
  const dom = trackDom(new JSDOM('<!doctype html><html><body></body></html>'));
  const doc = dom.window.document;
  const ctx = { openRunPanel() {}, openArtifact() {}, announce() {}, mountFeature() {} };
  const card = createChatRunCard({ doc, win: dom.window, snapshot: null, ctx, controls, ident: { ...IDENT }, refresh() {} });
  doc.body.appendChild(card.el);
  return { dom, doc, card };
}

/** A controls.paintQuestion that mounts the REAL step card. */
function stepStub(pq, render) {
  return {
    paintQuestion(ref, host) {
      const panel = host.querySelector('.qpanel');
      if (panel.dataset.qid !== pq.id) {
        panel.replaceChildren();
        render(panel, pq, { doc: host.ownerDocument, run: {}, title: stepTitle(pq, 'Implementer'), chip: stepChip(pq, {}), tagLevel() {},
          confirm: async () => true, openFull() {}, fetchPlan: async () => null, markdown: { ensure: async () => false, render: () => ({ kind: 'plain' }) },
          submit: async (payload) => { noteAnswer(ref.runId, pq, payload); return true; } });
        panel.classList.remove('hidden'); panel.dataset.qid = pq.id;
      }
      return { id: pq.id, kind: askKindOf(pq), heading: stepTitle(pq, 'Implementer'), step: 'Implementer', stepCard: true };
    },
    releaseQuestion(host) { const p = host.querySelector('.qpanel'); p.replaceChildren(); delete p.dataset.qid; },
  };
}

const SL = (i, state, over = {}) => ({ index: i, title: `Part ${i}`, state, runId: null, pipelineId: null, ticketId: `t${i}`, pr: null, ...over });
const VIEW3 = (slices, over = {}) => ({ id: 'feat-1', title: 'Charts', status: 'active', total: 3, done: slices.filter((s) => s.state === 'done').length,
  halted: null, slices, ask: null, log: [], originPipelineId: 'abcd1234', ship: { ready: false, mode: null }, ...over });
const PLAN_PROG = { mode: 'stages', stage: 'plan', label: 'Plan', fraction: 0.1, tone: 'blue', text: 'Plan', stages: [], passes: 0 };
const shaped = (card, snaps = {}, over = {}, stateOver = {}) => live({ shaping: { rounds: [] }, stageProgress: PLAN_PROG, shaper: { card, snaps }, ...over }, stateOver);
const DONE_RUN = { status: 'done', endReached: true };
const WAITING = { ticket: { status: 'scheduled', after: { index: 2 } } };
const ASKING_RUN = { status: 'running', pendingQuestion: { id: 'plan-n_refine-1', kind: 'plan' } };
const featureRow = (members) => {
  const model = groupModel({ kind: 'feature', title: 'Charts', planning: DONE_RUN, members }, { now: NOW });
  return { kind: 'chain', groupKind: 'feature', groupId: 'feat-1', title: 'Charts', model, count: model.count.text,
    planning: { title: 'Planning', href: '#running/r0', model: model.planning },
    members: model.members.map((m, i) => ({ position: i + 1, title: `Part ${i + 1}`, href: '#runs', model: m })) };
};
const L = (text, key = text, detail = []) => ({ key, run: null, text, detail });
const LOG = [L('Clarify · 2 answers', 'clarify', ['Where? → Redis', 'How? → JSON']), L('Runs approved')];
const DONE_OWN = [{ status: 'done', terminal: true }, { status: 'done', active: [] }];

// ── The feature, in four states ──────────────────────────────────────────────────────────────────────────────────────
const VF_PID = 'beef0009';
const GAPS = [{ id: 'R-po-2', why: 'sign-up never calls the email service', run: 4 }, { id: 'R-po-3', why: 'the export skips empty charts', run: 5 }];
const GAPS_PQ = { id: 'verify-1-golden', kind: 'gate', nodeId: 'n_verify', issues: [],
  stop: verifyStop({ gaps: GAPS, round: 1, fixCycles: 0, texts: { 'R-po-2': 'Sign-up sends mail', 'R-po-3': 'Charts export' } }) };
const CARE = { choice: "Balanced · Worca's pick", outcome: null, line: '' };
const ORDER = [1, 2, 3].map((i) => ({ index: i, pipelineId: i === 1 ? 'abcd1234' : `beef000${i}`, title: `Part ${i}`, pr: null, onto: null }));
// The server gives a marked feature `ship.smallRuns` (rows without `shown`) even with the flag off; an unmarked one never.
const LEDGER = { confirmed: [], owned: [], waiting: [], blocked: false, reason: null, met: { met: 0, total: 0 }, unmet: [], care: CARE, base: 'main', order: ORDER };

const verify = (state, over = {}) => ({ state, round: 1, fixCycles: 0, held: 3, owned: 3, gaps: [], gapsFound: 0, head: { index: 3, pipelineId: 'beef0003' },
  headSha: null, pipelineId: VF_PID, ticketId: 'tv', ...over });
const STATES = {
  running: { slices: ['done', 'running', 'planned'], view: {}, ship: { ready: false, mode: null }, members: [DONE_RUN, ASKING_RUN, WAITING] },
  checking: { slices: ['done', 'done', 'done'], view: { status: 'done', verify: verify('verifying') }, ship: { ready: false, mode: null }, members: [DONE_RUN, DONE_RUN, DONE_RUN] },
  asking: { slices: ['done', 'done', 'done'], view: { status: 'done', verify: verify('asking', { gaps: GAPS, gapsFound: 2 }),
    ask: { index: null, runId: 'run-v', pipelineId: VF_PID, id: GAPS_PQ.id, kind: 'gate' } }, ship: { ready: false, mode: null }, members: [DONE_RUN, DONE_RUN, DONE_RUN] },
  passed: { slices: ['done', 'done', 'done'], view: { status: 'done', verify: verify('clean') }, ship: { ready: true, mode: null }, members: [DONE_RUN, DONE_RUN, DONE_RUN] },
};

/** One state's card, `marked` (the card carries the marker) or its unmarked twin. */
function paint(name, { marked, flagOnUi }) {
  const state = STATES[name];
  const slices = state.slices.map((st, i) => SL(i + 1, st, { pipelineId: st === 'planned' ? null : (i ? `beef000${i + 1}` : 'abcd1234') }));
  const view = VIEW3(slices, { log: LOG, ...state.view, ...(marked ? { care: CARE } : {}), ship: { ...state.ship, ...(marked ? { smallRuns: LEDGER } : {}) } });
  const card = { pipelineId: 'abcd1234', feature: view, log: LOG, ...(marked ? { smallRuns: true } : {}) };
  const snaps = name === 'asking' ? { [VF_PID]: { source: 'live', status: 'running', runId: 'run-v', pipelineId: VF_PID, pendingQuestion: GAPS_PQ } } : {};
  const row = featureRow(state.members);
  const stub = name === 'asking' ? stepStub(GAPS_PQ, renderGateCard) : { paintQuestion: () => null, releaseQuestion() {} };
  const f = mk({ controls: { ...stub, memoFor: () => ({}), groupOf: () => row, modelOpts: () => ({ now: NOW }) } });
  applyFlags({ shaperSmallRuns: flagOnUi }, f.doc);
  f.card.update(shaped(card, snaps, ...DONE_OWN));
  return f.card.el;
}
// Signatures, durations, clock text and the Ship card's per-process id counter are not the card's DOM shape.
const stable = (html) => html.replace(/ data-sig="[^"]*"/g, ' data-sig=""')
  .replace(/(ask-shipcard-[a-z-]+?)-\d+/g, '$1-N')
  .replace(/\b\d+(\.\d+)?\s?(ms|s|m|h|d)\b/g, 'T').replace(/\d{1,2}:\d{2}(:\d{2})?/g, 'T');

const TWINS = [['flag-off marked', { marked: true, flagOnUi: false }], ['unmarked, flag on', { marked: false, flagOnUi: true }]];

test('slice 9 golden: the chat run card of a flag-off marked feature and of its unmarked twin is the checkpoint\'s, in four states', () => {
  assert.equal(golden.capturedAt, CAPTURED_AT);
  const names = Object.keys(STATES).flatMap((s) => TWINS.map(([twin]) => `${s} · ${twin}`));
  if (!UPDATE) assert.deepEqual(Object.keys(golden.cases), names, 'the 8 cases');
  try {
    for (const state of Object.keys(STATES)) {
      for (const [twin, opts] of TWINS) {
        const name = `${state} · ${twin}`;
        const html = stable(paint(state, opts).outerHTML);
        if (UPDATE) golden.cases[name] = html;
        else assert.equal(html, golden.cases[name], name);
      }
    }
  } finally { forgetAnswer('run-uuid-1', GAPS_PQ.id); }
});

test('slice 9 golden: the fixture can tell a flag-started card apart (a flag-on marked card of a checking feature differs)', () => {
  const on = paint('checking', { marked: true, flagOnUi: true });
  assert.notEqual(stable(on.outerHTML), golden.cases['checking · flag-off marked']);
  const off = paint('checking', { marked: true, flagOnUi: false });
  assert.equal(off.querySelector('.chat-rc-status .run-status-detail').textContent, 'the Verifier walks the main flow · 3 of 3 runs done', 'today\'s words');
  assert.equal(off.querySelector('.vmark'), null, 'no Verifier row with the flag off');
});
