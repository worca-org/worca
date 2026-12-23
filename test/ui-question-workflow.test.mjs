// test/ui-question-workflow.test.mjs — the `workflow` question arm (spec §7.4/§5.4): Auto's proposal
// rendered in the run page's question panel ("Review the workflow"): the name row, the always-visible
// preview button (opens the pan/zoom popup), the "Customize agents" tunables and "Why this?" facts
// disclosures, and the Accept / Revise / Cancel payloads. The panel mounts only on the run page
// (test/helpers/run-page-boot.mjs); the Runs list row just reads "Workflow review" in Needs you.
import { test, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { confirmDialog, cancelDialog, dialogText } from './helpers/confirm-modal.mjs';
import { proposalFor, WEB_TASK } from './helpers/auto-proposal-fixture.mjs';
import { runPageOn, helloRun, runPanel } from './helpers/run-page-boot.mjs';
import { wellTemplate } from '../ui/public/graph/proposal-host.mjs';
import { manifestPortsFn, manifestTemplate } from '../src/shared/graph/manifest.mjs';
import { useSharedApp } from './helpers/shared-app-boot.mjs';

const app = useSharedApp({ before, beforeEach, after });
const bootApp = runPageOn(app);


async function boot({ answerOk = true } = {}) {
  const answers = [];
  const ctx = await bootApp({
    fetchHandler: (url, opts) => {
      if (url.endsWith('/api/answer') && (opts.method || 'GET') === 'POST') {
        answers.push(JSON.parse(opts.body));
        if (!answerOk) return Promise.resolve({ ok: false, status: 503, json: async () => ({ error: 'the run went away' }) });
        return Promise.resolve({ ok: true, status: 200, json: async () => ({ ok: true }) });
      }
      return null;                                   // falsy => the default 200 for the boot fetches
    },
  });
  return { ...ctx, answers };
}

const RUN_ID = 'run-aaa';
const settle = async (window, n = 3) => { for (let i = 0; i < n; i += 1) await new Promise((r) => setTimeout(r, 0)); };

const DECIDING = { version: 2, template: { id: 'wf_auto', name: 'Auto' }, auto: { status: 'deciding', humanInLoop: true }, graph: { nodes: [], wires: [] }, bookends: { preflight: true, done: true }, steps: [{ kind: 'preflight', nodes: [{ id: 'preflight', label: 'Preflight', sub: 'checks' }] }, { kind: 'done', nodes: [{ id: 'done', label: 'Done', sub: 'complete' }] }], feedbacks: [] };

const ask = (ctx, p = proposalFor()) => { ctx.dispatch({ type: 'question', runId: RUN_ID, id: `auto-${p.round}`, kind: 'workflow', workflow: p }); return p; };
const panelOf = (ctx) => runPanel(ctx);
// hello a deciding Auto run, open its run page, then park it on the round-1 proposal.
// The "Why this?" facts are a <dl>: the value <dd> following the <dt> with this label.
const factOf = (panel, label) => {
  const dt = [...panel.querySelectorAll('.wf-facts dt')].find((n) => n.textContent === label);
  return dt ? dt.nextElementSibling.textContent : null;
};
async function openWf(ctx) {
  helloRun(ctx, { runId: RUN_ID, stepper: DECIDING });
  ctx.go(`running/${RUN_ID}`); await settle(ctx.window);
  ask(ctx); await settle(ctx.window);
  return panelOf(ctx);
}

test('Accept posts the §5.4 payload with only the changed tunables and the edited name', async () => {
  const ctx = await boot(); const panel = await openWf(ctx); const p = proposalFor();
  const row = panel.querySelector(`.qtune tr[data-node-id="${p.order[1]}"]`);
  // the model `change` re-fills the effort select from the fixture's MODELS (opus: medium/high/max)
  // BEFORE `.value = 'max'` — jsdom silently drops a value the select does not offer
  const model = row.querySelector('select[aria-label^="Model"]'); model.value = 'claude-opus-5-5'; model.dispatchEvent(new ctx.window.Event('change'));
  const effort = row.querySelector('select[aria-label^="Effort"]');
  assert.equal(effort.value, 'high', 'the mockup rule: the planner had no effort, so the new model\'s SECOND effort is picked');
  assert.deepEqual([...effort.options].map((o) => o.value), ['medium', 'high', 'max'], 'only the model\'s own efforts — no choosable "default" (the sanitiser would drop it)');
  effort.value = 'max'; effort.dispatchEvent(new ctx.window.Event('change'));
  assert.deepEqual([...panel.querySelectorAll(`.ask-wfcard-graph [data-node-id="${p.order[1]}"] .nband .bchip`)].map((c) => c.textContent).slice(0, 2), ['Opus 5.5', 'max'], 'the band mirrors the table');
  panel.querySelector('.ask-wfcard-edit').click();
  const field = panel.querySelector('.ask-wfcard-field'); field.value = 'Theme switch'; field.dispatchEvent(new ctx.window.KeyboardEvent('keydown', { key: 'Enter' }));
  panel.querySelector('.wf-accept').click(); await settle(ctx.window);
  assert.deepEqual(ctx.answers.at(-1), { runId: RUN_ID, id: 'auto-1', payload: { decision: 'accept', name: 'Theme switch', nodes: { [p.order[1]]: { model: 'claude-opus-5-5', effort: 'max' } } } });
  assert.equal(panel.querySelector('.wf-accept').disabled, true, 'busy while the answer is in flight');
  assert.equal(panel.querySelector('select').disabled, true, 'selects are disabled too (A25)');
});

test('B1: a model change posts its effort even when that effort equals the base\'s (the resolver would otherwise drop it)', async () => {
  const ctx = await boot(); const panel = await openWf(ctx); const p = proposalFor();
  // the fixture's FIRST node (clarify) carries model claude-sonnet-5 + effort medium; opus offers medium too, so
  // the "keep the current effort" rule leaves effort at the BASE value — and the old diff dropped it.
  const row = panel.querySelector(`.qtune tr[data-node-id="${p.order[0]}"]`);
  assert.deepEqual([p.nodes[p.order[0]].model, p.nodes[p.order[0]].effort], ['claude-sonnet-5', 'medium'], 'fixture precondition');
  const model = row.querySelector('select[aria-label^="Model"]'); model.value = 'claude-opus-5-5'; model.dispatchEvent(new ctx.window.Event('change'));
  assert.equal(row.querySelector('select[aria-label^="Effort"]').value, 'medium', 'effort kept');
  panel.querySelector('.wf-accept').click(); await settle(ctx.window);
  assert.deepEqual(ctx.answers.at(-1).payload.nodes, { [p.order[0]]: { model: 'claude-opus-5-5', effort: 'medium' } }, 'model AND effort travel together');
});

test('Revise reveals the box, refuses empty text, posts the text; the next round shows the note', async () => {
  const ctx = await boot(); const panel = await openWf(ctx);
  panel.querySelector('.wf-revise').click();
  const ta = panel.querySelector('.qfree-area'); assert.equal(ta.hidden, false); assert.equal(panel.querySelector('.wf-send').hidden, false);
  panel.querySelector('.wf-send').click(); await settle(ctx.window);
  assert.equal(ctx.answers.length, 0, 'empty text never posts'); assert.ok(ta.classList.contains('qfree-err'));
  ta.value = 'drop the manual web check'; ta.dispatchEvent(new ctx.window.Event('input')); panel.querySelector('.wf-send').click(); await settle(ctx.window);
  assert.deepEqual(ctx.answers.at(-1).payload, { decision: 'revise', text: 'drop the manual web check' });
  ctx.dispatch({ type: 'question-resolved', runId: RUN_ID, id: 'auto-1' });
  ask(ctx, proposalFor(WEB_TASK, { round: 2 }));
  const p2 = panelOf(ctx);
  assert.equal(p2.querySelector('.qpanel-head b').textContent, 'Auto proposes a workflow · round 2');
  assert.match(p2.querySelector('.qnote').textContent, /Round 1 revised: “drop the manual web check”/);
  assert.equal(p2.querySelector('.wf-accept').disabled, false, 'a new round re-arms the panel');
});

// The echo is a claim about what the SERVER was told (A23). A transport/HTTP failure
// re-enables the panel and logs — it must not leave the next round quoting text the
// classifier never saw.
test('a revise that fails to POST leaves the panel usable and records no echo', async () => {
  const ctx = await boot({ answerOk: false }); const panel = await openWf(ctx);
  panel.querySelector('.wf-revise').click();
  const ta = panel.querySelector('.qfree-area');
  ta.value = 'never arrives'; ta.dispatchEvent(new ctx.window.Event('input'));
  panel.querySelector('.wf-send').click(); await settle(ctx.window);
  assert.deepEqual(ctx.answers.at(-1).payload, { decision: 'revise', text: 'never arrives' }, 'it was attempted');
  assert.equal(panel.querySelector('.wf-accept').disabled, false, 'the panel is handed back on a non-200');
  assert.equal(panel.querySelector('select').disabled, false, 'the tunables are usable again');
  ctx.dispatch({ type: 'question-resolved', runId: RUN_ID, id: 'auto-1' });
  ask(ctx, proposalFor(WEB_TASK, { round: 2 }));
  assert.equal(panelOf(ctx).querySelector('.qnote'), null, 'no round-1 echo for text the server never received');
});

test('Cancel run asks first, then posts cancel; a kept run posts nothing; resolving the question disposes the graph', async () => {
  const ctx = await boot();
  const observers = [];
  ctx.window.ResizeObserver = class { constructor() { this.disconnected = false; this.t = []; observers.push(this); } observe(t) { this.t.push(t); } unobserve() {} disconnect() { this.disconnected = true; } };
  const panel = await openWf(ctx);
  const wellObs = () => observers.filter((o) => o.t.some((t) => t.classList?.contains('ask-wfcard-graph')));
  assert.ok(wellObs().length > 0 && wellObs().every((o) => !o.disconnected), 'the well observes its host while the question is open');
  panel.querySelector('.wf-cancel').click(); await settle(ctx.window);
  assert.equal(ctx.window.document.getElementById('confirm-modal').classList.contains('hidden'), false, 'the confirm opened (cancelDialog asserts nothing itself)');
  assert.equal(dialogText(ctx.window).title, 'Cancel this run?'); assert.equal(dialogText(ctx.window).confirmLabel, 'Cancel run');
  await cancelDialog(ctx.window);
  assert.equal(ctx.answers.length, 0);
  panel.querySelector('.wf-cancel').click(); const msg = await confirmDialog(ctx.window);
  assert.match(msg, /Nothing is saved/); await settle(ctx.window);
  assert.deepEqual(ctx.answers.at(-1).payload, { decision: 'cancel' });
  ctx.dispatch({ type: 'question-resolved', runId: RUN_ID, id: 'auto-1' });
  assert.equal(panel.querySelector('.gv-stage'), null, 'the mount is gone with the panel');
  assert.ok(panel.classList.contains('hidden'));
  assert.equal(panel.classList.contains('qpanel-workflow'), false, 'clearQpanel drops the arm class — else the delegates would swallow a later clarify Submit in this card (A34)');
  assert.equal(panel.__wf, null);
  assert.ok(wellObs().every((o) => o.disconnected), 'the well\'s ResizeObserver is disconnected');
});

test('B5: the cost line is max(Σ auto-classify rows, proposal.costUsd) — rows that undercount after a resume never hide the spend', async () => {
  const ctx = await boot();
  helloRun(ctx, { runId: RUN_ID, stepper: DECIDING });
  ctx.go(`running/${RUN_ID}`); await settle(ctx.window);
  // resume() rehydrates no sub-agent rows: a resumed run's state carries only the rounds spawned since (here round 2's $0.01),
  // while the proposal's own costUsd (restored from the resume point) is the whole spend ($0.02).
  ctx.dispatch({ type: 'state', runId: RUN_ID, status: 'running', steps: [], stepper: DECIDING, subAgents: [{ id: 'auto-classify-2', label: 'Auto workflow (round 2)', subagentType: 'auto-classify', status: 'finished', nodeId: 'preflight', uiPhase: 'preflight', stepKey: 'x:preflight:1', costUsd: 0.01 }] });
  ask(ctx, proposalFor(WEB_TASK, { round: 2 })); await settle(ctx.window);
  assert.equal(factOf(panelOf(ctx), 'Classifier cost'), '≈ $0.02 · 2 rounds');
});

// ---- the canvas well + popup (the run page draws the proposal like the run monitor)
const nodeOf = (root, id) => root.querySelector(`[data-node-id="${id}"]`);
const xyOf = (el) => { const m = /translate\(([-\d.]+)px, ([-\d.]+)px\)/.exec(el.style.transform); return m ? `translate(${m[1]}px, ${m[2]}px)` : null; };
const wantTpl = (p) => wellTemplate(manifestTemplate(p.manifest), manifestPortsFn(p.manifest), { restack: true, band: true });

test('the proposal is drawn on the canvas layout; the Expand button opens the popup, which uses it too', async () => {
  const ctx = await boot(); const panel = await openWf(ctx); const p = proposalFor();
  const doc = ctx.window.document;
  const well = panel.querySelector('.ask-wfcard-graph');
  assert.ok(well.querySelector('.gv-stage.gv-monitor') && !panel.querySelector('.gv-flow') && !panel.querySelector('.wf-preview'));
  assert.equal(well.getAttribute('role'), 'group');
  for (const n of wantTpl(p).nodes) assert.equal(xyOf(nodeOf(well, n.id)), `translate(${n.x}px, ${n.y}px)`, `${n.id} on the canvas layout`);
  const expand = well.querySelector('[data-nav="expand"]');
  assert.equal(expand.getAttribute('aria-label'), 'Open a larger view');
  expand.focus(); expand.click(); await settle(ctx.window);
  const pops = doc.querySelectorAll('.wf-pop');
  assert.equal(pops.length, 1);
  const pop = pops[0];
  assert.ok(pop.querySelector('.gv-stage') && !pop.querySelector('.gv-flow'));
  for (const n of wantTpl(p).nodes) assert.equal(xyOf(nodeOf(pop, n.id)), `translate(${n.x}px, ${n.y}px)`, `${n.id} in the popup`);
  pop.dispatchEvent(new ctx.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  assert.equal(doc.querySelector('.wf-pop'), null, 'Escape closes the popup');
  assert.equal(doc.activeElement, expand, 'focus returns to Expand');
});

test('the popup reads the edited tunables', async () => {
  const ctx = await boot(); const panel = await openWf(ctx); const p = proposalFor();
  const row = panel.querySelector(`.qtune tr[data-node-id="${p.order[1]}"]`);
  const model = row.querySelector('select[aria-label^="Model"]'); model.value = 'claude-opus-5-5'; model.dispatchEvent(new ctx.window.Event('change'));
  panel.querySelector('[data-nav="expand"]').click(); await settle(ctx.window);
  const chips = [...ctx.window.document.querySelectorAll(`.wf-pop [data-node-id="${p.order[1]}"] .nband .bchip`)].map((c) => c.textContent);
  assert.equal(chips[0], 'Opus 5.5');
});

test('clicks inside the well stay in the well', async () => {
  const ctx = await boot(); const panel = await openWf(ctx);
  const doc = ctx.window.document; let seen = 0;
  doc.getElementById('run-detail').addEventListener('click', () => { seen += 1; });
  const well = panel.querySelector('.ask-wfcard-graph');
  well.querySelector('[data-nav="in"]').click();
  const wheel = new ctx.window.WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY: 40 });
  let wheelSeen = 0; doc.getElementById('run-detail').addEventListener('wheel', () => { wheelSeen += 1; });
  well.querySelector('.gv-stage').dispatchEvent(wheel);
  assert.equal(wheelSeen, 1, 'a wheel still bubbles (the chat transcript notes scroll intent from it)');
  assert.equal(wheel.defaultPrevented, false, 'a plain vertical wheel still scrolls the page');
  const stage = well.querySelector('.gv-stage');
  const ev = (type) => new ctx.window.MouseEvent(type, { bubbles: true, clientX: 10, clientY: 10 });
  stage.dispatchEvent(ev('pointerdown')); stage.dispatchEvent(ev('pointerup'));
  assert.equal(seen, 0);
});

test('a wide proposal opens fitted, then pans from its start edge', async () => {
  const ctx = await boot();
  const base = proposalFor();
  const bn = base.manifest.graph.nodes;
  const task = bn.find((n) => n.kind === 'task'); const end = bn.find((n) => n.kind === 'end'); const planner = bn.find((n) => n.key === 'planner');
  const ids = Array.from({ length: 12 }, (_, i) => `a${i}`);
  const nodes = [{ ...task, x: 60 }, ...ids.map((id, i) => ({ ...planner, id, label: id, x: 380 + 320 * i, config: {} })), { ...end, x: 380 + 320 * 12 }];
  const endIn = end.ports.inputs[0].id;
  const wires = ids.map((id, i) => ({ id: `w${i}`, from: i ? { node: ids[i - 1], port: 'plan' } : { node: task.id, port: 'task' }, to: { node: id, port: 'task' }, loop: false }));
  wires.push({ id: 'wend', from: { node: ids[11], port: 'plan' }, to: { node: end.id, port: endIn }, loop: false });
  const p = { ...base, manifest: { ...base.manifest, graph: { nodes, wires } }, order: ids, nodes: {} };
  helloRun(ctx, { runId: RUN_ID, stepper: DECIDING });
  ctx.go(`running/${RUN_ID}`); await settle(ctx.window);
  const orig = ctx.window.Element.prototype.getBoundingClientRect;
  ctx.window.Element.prototype.getBoundingClientRect = function () { return this.classList?.contains('gv-stage') ? { left: 0, top: 0, width: 600, height: 300, right: 600, bottom: 300 } : orig.call(this); };
  ask(ctx, p); await settle(ctx.window);
  const panel = panelOf(ctx);
  const world = panel.querySelector('.ask-wfcard-graph .gv-world');
  const m = /translate\(([-\d.]+)px,\s*([-\d.]+)px\)\s*scale\(([-\d.]+)\)/.exec(world.style.transform);
  assert.ok(m, `world transform: ${world.style.transform}`);
  const [x, , z] = [Number(m[1]), Number(m[2]), Number(m[3])];
  assert.ok(Math.abs(z - 0.3) < 1e-9, `a 12-stage chain at 600px fits down to the 0.3 floor (z ${z})`);
  const taskEl = nodeOf(panel, 'n_task');
  const tx = Number(/translate\(([-\d.]+)px/.exec(taskEl.style.transform)[1]);
  assert.ok(tx * z + x >= 0 - 1e-6, 'the Task card starts inside the well');
});

test('Fit fills the popup: it magnifies a small graph past 1x (up to 2.5x) and centres the padded bounds', async () => {
  const ctx = await boot(); const panel = await openWf(ctx);
  const proto = ctx.window.HTMLElement.prototype;
  const cw = Object.getOwnPropertyDescriptor(proto, 'clientWidth'); const ch = Object.getOwnPropertyDescriptor(proto, 'clientHeight');
  const big = (d, v) => ({ configurable: true, get() { return this.classList.contains('wf-pop-canvas') ? v : d?.get ? d.get.call(this) : 0; } });
  Object.defineProperty(proto, 'clientWidth', big(cw, 6000)); Object.defineProperty(proto, 'clientHeight', big(ch, 3000));
  try {
    panel.querySelector('[data-nav="expand"]').click(); await settle(ctx.window);
    const pop = ctx.window.document.querySelector('.wf-pop');
    pop.querySelector('[aria-label="Fit workflow to view"]').click();
    const m = /translate\(([-\d.]+)px,\s*([-\d.]+)px\)\s*scale\(([-\d.]+)\)/.exec(pop.querySelector('.gv-world').style.transform);
    assert.ok(m, 'a transform is set');
    const z = Number(m[3]);
    assert.ok(z > 1 && z <= 2.5, `z ${z} magnifies past 1x`);
  } finally {
    if (cw) Object.defineProperty(proto, 'clientWidth', cw); else delete proto.clientWidth;
    if (ch) Object.defineProperty(proto, 'clientHeight', ch); else delete proto.clientHeight;
  }
});
