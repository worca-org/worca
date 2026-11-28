// test/ui-shape-stop-plain-repaint.test.mjs — the lead is read after the first paint: an open stop drawn technical
// repaints in the plain wording once a plain lead lands, a removed panel is left alone, a rebuilt panel keeps no stale
// repaint, and the feature page's own lead read feeds the same wording.
// Harness: one boot of the real app.js with small runs on, whose first /api/answerer read the test holds open.
import { test, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { useSharedApp } from './helpers/shared-app-boot.mjs';
import { runPageOn } from './helpers/run-page-boot.mjs';
import { chatCardBuilder } from '../ui/public/chat/extensions.mjs';
import { _resetAnswerer } from '../ui/public/answerer.mjs';
import { planStop } from '../src/shared/shape/run-stops.mjs';

const json = (b, status = 200) => Promise.resolve({ ok: status >= 200 && status < 300, status, json: async () => b });
// The app's own answerer module: the held read below must not time out while the test sets up.
_resetAnswerer({ timeoutMs: 60_000 });
let lead = null;              // null: hold the read open
const held = [];              // the open reads' releases
const release = (value) => { lead = value; for (const done of held.splice(0)) done(value); };
const answererRead = () => (lead ? json({ lead }) : new Promise((resolve) => {
  held.push((value) => resolve({ ok: true, status: 200, json: async () => ({ lead: value }) }));
}));
const app = useSharedApp({ before, beforeEach, after }, {
  flags: { shaperSmallRuns: true },
  fetchHandler: (url) => (url === '/api/answerer' ? answererRead()
    : url.startsWith('/api/run-groups') ? json({ groups: [] })
      : url.startsWith('/api/shape/features/') ? json({ error: 'unknown feature' }, 404)
        : /^\/api\/shape\/pipelines\/[^/]+\/slice$/.test(url) ? json({ featureId: 'feat_plain', index: 3, stop: { held: false } }) : null),
});
const openRunPage = runPageOn(app);

const CHECK = { ok: false, passed: 3, total: 5, items: [{ label: 'Has tests', pass: false }] };
const RUN_TITLE = 'Run 3 · Secrets and the CI send check';
const TECHNICAL = 'Your turn: run 3\'s plan failed 2 of 5 checks';
const PLAIN = 'Your turn: the plan of Secrets and the CI send check failed 2 of 5 checks';

function stopRun() {
  const runId = app.uid('r-plain-');
  const pq = { id: app.uid('plan-plain-'), kind: 'plan', nodeId: 'n_refine', plan: { round: 1, file: 'p.md', check: CHECK },
    stop: planStop({ run: 3, check: CHECK, node: 'n_refine' }) };
  return { runId, pipelineId: app.uid('p-plain-'), title: RUN_TITLE, projectDir: '/tmp/p', status: 'running', kind: 'run',
    startedAt: '2026-01-01T00:00:00Z', pendingQuestion: pq };
}
function card(ctx, run) {
  const doc = ctx.window.document;
  const built = chatCardBuilder('progress')(
    { kind: 'card', id: app.uid('card-plain-'), state: 'tracked', card: { type: 'progress', pipelineId: run.pipelineId, runId: run.runId, projectKey: 'p', title: 'Stop' } },
    { doc, win: ctx.window, fetch: (...a) => ctx.window.fetch(...a), openRunPanel() {}, openArtifact() {}, announce() {} });
  doc.body.appendChild(built.el);
  return built;
}
const titleOf = (root) => root.querySelector('.qpanel .ask-mcard-title')?.textContent;
const buttonsOf = (root) => [...root.querySelectorAll('.qpanel .stopa-actions button')].map((b) => b.textContent);

test('an open stop first drawn technical repaints to the plain wording when the lead lands; a removed panel is left alone and a rebuilt one keeps no stale repaint', async () => {
  const ctx = await openRunPage();
  const open = stopRun();
  const gone = stopRun();
  ctx.dispatch({ type: 'hello', runs: [open, gone] });
  await ctx.settle(4);
  const a = card(ctx, open);
  const b = card(ctx, gone);
  try {
    await ctx.settle(8);   // past the slice read's own repaint
    assert.equal(titleOf(a.el), TECHNICAL, 'technical until the lead is known');
    assert.equal(titleOf(b.el), TECHNICAL);
    assert.ok(held.length >= 1, 'the boot asked for the lead');
    const panel = a.el.querySelector('.qpanel');
    const removed = b.el.querySelector('.qpanel');
    assert.equal(typeof panel.__stopRepaint, 'function', 'an open stop can be repainted');
    b.el.remove();
    const removedTitle = removed.querySelector('.ask-mcard-title');

    panel.__stopBusy = true;               // a post in flight: the lead's repaint waits for it (step-card replays it)
    release('product');
    await ctx.settle(8);
    assert.equal(titleOf(a.el), TECHNICAL, 'a busy stop is not repainted under the press');
    assert.equal(panel.__stopStale, true, 'the skipped repaint is marked for the replay');
    panel.__stopBusy = false; panel.__stopStale = false; panel.__stopRepaint();
    await ctx.settle(4);
    assert.equal(titleOf(a.el), PLAIN);
    assert.deepEqual(buttonsOf(a.el), ['Build the plan as it is', 'Re-plan it for the 2 failed checks']);
    assert.equal(removed.querySelector('.ask-mcard-title'), removedTitle, 'the removed panel is not repainted');
    assert.equal(removedTitle.textContent, TECHNICAL);

    // The card goes away: its panel is released and holds no closure over the old run.
    b.dispose();
    assert.equal(removed.__stopRepaint, undefined);
    // The panel is rebuilt with another question: the stop's repaint goes with the stop.
    ctx.dispatch({ type: 'question', runId: open.runId, id: app.uid('clarify-'), kind: 'clarify', questions: [{ id: 'c1', question: 'Where?', options: ['Redis', 'Disk'] }] });
    await ctx.settle(8);
    const rebuilt = a.el.querySelector('.qpanel');
    assert.equal(rebuilt.querySelector('.stopa-actions'), null, 'the new question is drawn');
    assert.equal(rebuilt.__stopRepaint, undefined);
  } finally { release(lead || 'product'); a.dispose(); b.dispose(); a.el.remove(); }
});

test('the feature page\'s lead read feeds the same wording the stop cards read', async () => {
  _resetAnswerer();                      // the profile is cached per page: the group page asks again
  lead = 'architect';
  try {
    const ctx = await openRunPage();
    ctx.go('feature/feat_plain');
    await ctx.settle(12);
    const run = stopRun();
    ctx.dispatch({ type: 'hello', runs: [run] });
    await ctx.settle(4);
    const built = card(ctx, run);
    try {
      await ctx.settle(8);
      assert.equal(titleOf(built.el), TECHNICAL);
    } finally { built.dispose(); built.el.remove(); }
  } finally { _resetAnswerer(); }
});

// ── slice 8 (R-qa-2): the held and stopped blocks of a feature card follow the lead too ─────────────────────────────
const HELD_RUN = 'Secrets and the CI send check';
const STOPPED_RUN = 'Export the charts';
/** A marked feature whose run 4 is held for a clash, or whose run 5 stopped. */
function featureView(kind, originPipelineId) {
  const states = kind === 'held' ? ['done', 'done', 'done', 'held'] : ['done', 'done', 'done', 'done', 'stopped'];
  const titles = ['Part 1', 'Part 2', 'Part 3', kind === 'held' ? HELD_RUN : 'Part 4', STOPPED_RUN];
  return { id: `feat_${originPipelineId}`, title: 'Charts', status: 'active', total: states.length, done: states.filter((s) => s === 'done').length, open: true,
    halted: kind === 'held' ? null : { index: 5, state: 'stopped', waiting: [] },
    held: kind === 'held' ? { index: 4, ticketId: 't4', reason: 'runs 2 and 3 clash in src/a.mjs', runs: [2, 3] } : null,
    approveEach: false, ask: null, asks: [], log: [], originPipelineId, ship: { ready: false, mode: null },
    slices: states.map((state, i) => ({ index: i + 1, title: titles[i], state, runId: null, pipelineId: state === 'held' ? null : `${originPipelineId}-${i + 1}`,
      ticketId: `t${i + 1}`, pr: null, kind: 'build', waitsFor: [], buildsOn: [], nextTurn: false, cannotStart: false, stop: null })) };
}
function featureCards(ctx) {
  const runs = ['held', 'stopped'].map((kind) => ({ kind, runId: app.uid('r-feature-'), pipelineId: app.uid('p-feature-') }));
  ctx.dispatch({ type: 'hello', runs: runs.map((r) => ({ runId: r.runId, pipelineId: r.pipelineId, title: 'Charts', projectDir: '/tmp/p', status: 'done',
    kind: 'run', startedAt: '2026-01-01T00:00:00Z' })) });
  return () => runs.map((r) => {
    const doc = ctx.window.document;
    const json_ = { pipelineId: r.pipelineId, feature: featureView(r.kind, r.pipelineId), log: [], smallRuns: true };
    const built = chatCardBuilder('progress')(
      { kind: 'card', id: app.uid('card-feature-'), state: 'tracked', card: { type: 'progress', pipelineId: r.pipelineId, runId: r.runId, projectKey: 'p', title: 'Charts' } },
      { doc, win: ctx.window, fetch: (...a) => ctx.window.fetch(...a), openRunPanel() {}, openArtifact() {}, announce() {}, shaperCard: () => json_ });
    doc.body.appendChild(built.el);
    return built;
  });
}

test('switching the lead flips the held and the stopped block titles between the technical and the plain wording', async () => {
  const ctx = await openRunPage();
  /** The profile is read again by a freshly mounted feature page. */
  const readLead = async (value) => {
    _resetAnswerer();
    lead = value;
    ctx.go(`feature/${app.uid('feat_lead_')}`);
    await ctx.settle(12);
  };
  let built = [];
  try {
    await readLead('architect');
    const build = featureCards(ctx);
    await ctx.settle(4);
    built = build();
    await ctx.settle(8);
    const titles = () => built.map((b) => b.el.querySelector('.chat-rc-factions .ask-mcard-title')?.textContent);
    assert.ok(built.every((b) => b.el.querySelector('.chat-rc-factions button')), 'both cards paint their feature controls');
    const TECHNICAL_TITLES = ['Your turn: settle the clash in run 4', 'Your turn: run 5 stopped'];
    assert.deepEqual(titles(), TECHNICAL_TITLES);
    await readLead('product');
    assert.deepEqual(titles(), [`Your turn: settle a clash before ${HELD_RUN}`, `Your turn: ${STOPPED_RUN} stopped`], 'the lead lands: plain');
    await readLead('architect');
    assert.deepEqual(titles(), TECHNICAL_TITLES, 'and back');
  } finally { release(lead || 'product'); for (const b of built) { b.dispose(); b.el.remove(); } _resetAnswerer(); }
});

// ── slice 9: the Prototype's remark stop is the one step stop with two wordings, so it alone repaints with the lead ──
const REMARK = { moment: 'remark', remark: { id: 'R-ux-2', text: 'show dark mode',
  proposed: { text: 'The preview shows dark mode', example: 'Dark theme: dark preview', was: 'The preview shows light mode' } } };
const OFFERED = { moment: 'offered', offer: { primary: 'build', menu: 'skip', review: false }, requirements: [{ id: 'R-ux-1', text: 'The editor shows a preview' }] };
const protoRun = (prototype) => ({ ...stopRun(), pendingQuestion: { id: app.uid('proto-'), kind: 'prototype', prototype } });

test('slice 9: an open remark stop repaints from the technical to the plain wording once the lead turns plain; the other moments register no repaint', async () => {
  const ctx = await openRunPage();
  /** The profile is read again by a freshly mounted feature page. */
  const readLead = async (value) => {
    _resetAnswerer();
    lead = value;
    ctx.go(`feature/${app.uid('feat_remark_')}`);
    await ctx.settle(12);
  };
  const built = [];
  try {
    await readLead('architect');
    const changing = protoRun(REMARK);
    const offering = protoRun(OFFERED);
    ctx.dispatch({ type: 'hello', runs: [changing, offering] });
    await ctx.settle(4);
    built.push(card(ctx, changing), card(ctx, offering));
    await ctx.settle(8);
    const [remarkCard, offeredCard] = built;
    assert.equal(titleOf(remarkCard.el), 'Your turn: change R-ux-2?', 'technical for an architect');
    assert.deepEqual(buttonsOf(remarkCard.el).slice(0, 2), ['Keep R-ux-2 as it is', 'Change R-ux-2 and rebuild its screens']);
    assert.equal(titleOf(offeredCard.el), 'Your turn: prototype the screens first?');
    assert.equal(typeof remarkCard.el.querySelector('.qpanel').__stopRepaint, 'function', 'the remark stop can be repainted');
    assert.equal(offeredCard.el.querySelector('.qpanel').__stopRepaint, undefined, 'one wording: nothing to repaint');
    await readLead('product');
    assert.equal(titleOf(remarkCard.el), 'Your turn: change the requirement?', 'the lead lands: plain');
    assert.deepEqual(buttonsOf(remarkCard.el).slice(0, 2), ['Keep it as it is', 'Change it and rebuild its screens']);
    assert.equal(remarkCard.el.querySelector('.qpanel').textContent.includes('R-ux-2'), false, 'no requirement id in plain');
  } finally { release(lead || 'product'); for (const b of built) { b.dispose(); b.el.remove(); } _resetAnswerer(); }
});
