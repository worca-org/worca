// ui/public/run-page/run-graph.mjs — the graph of a run on both run pages, mounted once per host, and what stands in for it: the chip row
// of a run from before graphs, the Auto badge and the "choosing a workflow" placeholder.
import { fmtUsd, fmtDuration } from '../../../src/shared/format.mjs';
import { createThinkingOrb } from '../thinking-orb.mjs';
import { PAUSED_STATUSES } from '../history/saved-actions.mjs';
import { isGraphManifest } from '../graph/run-decor.mjs';
import { mountRunGraph } from '../graph/run-hosts.mjs';
import { disposeQpanelsIn } from '../runs/question-panel.mjs';
import { isGraphRun } from '../runs/step-model.mjs';

// The palette the graph cards and the frozen-v1 chip strip read for --c.
const COMPOSER_COLORS = { green: 'var(--green)', peach: 'var(--peach)', red: 'var(--red)', blue: 'var(--blue)', violet: 'var(--slate)', amber: 'var(--amber)' };

/** Spec §7.5 / A11: the Auto badge. `Auto` while deciding, `Auto → ‹adopted name›` after adoption
 *  (the adopted manifest is rebuilt from the workflow row, so template.name IS the workflow name). */
export function paintAutoBadge(el, stepper) {
  if (!el) return;
  const auto = stepper && stepper.auto;
  if (!auto) { el.hidden = true; el.textContent = ''; el.title = ''; return; }
  const name = (stepper.template && stepper.template.name) || '';
  const decided = auto.status === 'decided' && name;
  el.hidden = false;
  el.textContent = decided ? `Auto → ${name}` : 'Auto';
  el.title = !decided ? 'Auto is deciding the workflow'
    : auto.via === 'fallback' ? `The Auto classifier was unreachable${auto.reason ? ` (${auto.reason})` : ''}. Running the default workflow "${name}"`
    : auto.via === 'reused' ? `Auto reused the saved workflow "${name}"` : `Auto created the workflow "${name}"`;
  el.classList.toggle('is-deciding', !decided);
}

// ── The legacy (v1) renderer ────────────────────────────────────────────────
// Frozen v1 runs only. This is the ONE place in the client allowed to read the
// v1 phase vocabulary: `pipeline_steps.node_id` is nullable, so the oldest rows
// identify a step by `phase` alone — and the node ids of a v1 manifest ARE its
// phases (or its nodes carry `uiPhase`). No v2 run can reach it: paintGraphFor
// forks on isGraphManifest(stepper), and a v2 manifest is version 2.
// The strip is INERT: no wires, no click handlers, no executions footer — a v1
// run can never be resumed, so there is nothing to drive.
function legacyChipRows(manifest, steps) {
  const nodes = [];
  for (const cell of Array.isArray(manifest?.steps) ? manifest.steps : []) {
    for (const n of Array.isArray(cell?.nodes) ? cell.nodes : []) nodes.push(n);
  }
  const byPhase = new Map();
  for (const n of nodes) {
    for (const p of [n.uiPhase, n.id]) if (p != null && !byPhase.has(p)) byPhase.set(p, n.id);
  }
  const acc = new Map();
  for (const s of Array.isArray(steps) ? steps : []) {
    if (!s) continue;
    const nodeId = s.nodeId != null ? s.nodeId : byPhase.get(s.phase);
    if (nodeId == null) continue;
    const cur = acc.get(nodeId) || { ms: 0, cost: 0, status: 'pending' };
    cur.ms += Number(s.activeMs) || 0;
    cur.cost += Number(s.costUsd) || 0;
    cur.status = s.status === 'start' ? 'active' : (s.status || 'pending');
    acc.set(nodeId, cur);
  }
  return nodes.map((n) => {
    const hit = acc.get(n.id);
    const label = n.label || n.id;
    const parts = hit ? [label, fmtDuration(hit.ms), hit.cost > 0 ? fmtUsd(hit.cost) : null] : [label];
    return { id: n.id, color: n.color || '', status: hit ? hit.status : 'pending',
      text: parts.filter(Boolean).join(' \u00b7 ') };
  });
}

/** @param {Element} host @param {object} manifest the PERSISTED v1 manifest
 *  @param {Array} steps the run's ledger rows (paintGraphFor's 4th argument) */
function paintLegacyStrip(host, manifest, steps) {
  const strip = document.createElement('div');
  strip.className = 'run-strip';
  for (const chip of legacyChipRows(manifest, steps)) {
    const el = document.createElement('span');
    el.className = `rchip is-${chip.status}`;
    el.dataset.id = chip.id;
    if (chip.color) el.style.setProperty('--c', COMPOSER_COLORS[chip.color] || 'var(--ink-3)');
    el.textContent = chip.text;
    strip.appendChild(el);
  }
  host.replaceChildren(strip);
}

export function createRunGraph({ deps }) {
  const { graphModelLabel, openStepLog, openSessionLog, focusQuestionPanel, openRunArtifact, runDecorFor } = deps;

  // The ONE branch point between the frozen-v1 chip strip and the v2 graph
  // renderer. `decor` is runDecorFor(r, mode) — `run`/`runId`/`mode` shallow-added
  // (History passes `record` too) — and `legacySteps` is the run's ledger, which
  // the v1 arm needs and `decor` cannot carry: every caller passes decor = null on
  // the v1 path, so the strip takes its rows explicitly.
  const GRAPH_MOUNTS = new WeakMap();   // .run-flow element -> { m, ctx }
  const AUTO_PLACEHOLDERS = new WeakMap();   // .run-flow element -> { box, label, orb }

  /** Spec §7.3: the Auto bootstrap manifest IS a v2 manifest with zero nodes (isGraphManifest is
   *  true), so this branch runs BEFORE the mount. Live: orb + "Auto is deciding…" / "Waiting for your
   *  decision"; parked mid-decision: a still "Paused before deciding" (resume re-decides); frozen
   *  (decor.live === false and not parked): a still line — an orb on a dead run would lie (A24). */
  function paintAutoDeciding(host, decor) {
    const run = decor && decor.run;
    const live = !(decor && decor.live === false);
    // A24 belongs to a run that can never decide again. A run PARKED mid-decision can:
    // the resume point keeps `auto.status` at 'deciding' and `resume()` re-enters
    // `_decideTopology` (src/core/orchestrator.mjs), and a parked run is
    // resumable from the Running card AND from History. So the frozen line is reserved
    // for a non-live run that is not parked; a park says so. PAUSED_STATUSES is
    // the app's own parked set — deliberately not isTerminalStatus, which counts
    // 'interrupted' as over.
    const parked = PAUSED_STATUSES.includes(String((run && run.status) || '').toLowerCase());
    const frozen = !live && !parked;
    const waiting = !!(run && run.pendingQuestion && run.pendingQuestion.kind === 'workflow');
    const text = frozen ? 'Auto did not decide a workflow'
      : !live ? 'Paused before deciding'
        : waiting ? 'Waiting for your decision' : 'Auto is deciding the workflow…';
    let slot = AUTO_PLACEHOLDERS.get(host);
    if (!slot) {
      const mounted = GRAPH_MOUNTS.get(host);
      if (mounted) { mounted.m.destroy(); GRAPH_MOUNTS.delete(host); }   // a resumed run re-entering `deciding` (A28)
      host.classList.remove('gv-host');                                   // mountRunGraph's absolute-position class
      host.replaceChildren();
      host.classList.add('auto-deciding-host');
      const box = document.createElement('div');
      box.className = 'auto-deciding ask-thinking';
      const label = document.createElement('span');
      label.className = 'ask-thinking-label auto-deciding-label';
      box.appendChild(label);
      host.appendChild(box);
      slot = { box, label, orb: null };
      AUTO_PLACEHOLDERS.set(host, slot);
    }
    // The orb follows `live` on EVERY repaint, not just on construction: the same host
    // survives the run pausing, stopping or resuming while Auto is still deciding, and a
    // canvas that keeps spinning on a parked run is the lie A24 was written to prevent.
    // createThinkingOrb starts its own RAF loop at construction, honours prefers-reduced-motion
    // itself, and listens on the document for a theme switch until destroy() — so an orb that goes is destroyed.
    if (slot.orb && !live) { slot.orb.destroy(); slot.orb.el.remove(); slot.orb = null; }
    else if (!slot.orb && live) { slot.orb = createThinkingOrb({ doc: document, win: window, size: 22 }); slot.box.prepend(slot.orb.el); }
    if (slot.label.textContent !== text) slot.label.textContent = text;
    slot.box.classList.toggle('is-waiting', waiting);
  }

  function dropAutoPlaceholder(host) {
    const slot = AUTO_PLACEHOLDERS.get(host);
    if (!slot) return;
    if (slot.orb) slot.orb.destroy();
    slot.box.remove();
    host.classList.remove('auto-deciding-host');
    AUTO_PLACEHOLDERS.delete(host);
  }

  function paintGraphFor(host, stepper, decor, legacySteps) {
    if (host && stepper && stepper.auto && stepper.auto.status === 'deciding') { paintAutoDeciding(host, decor); return; }
    if (host) dropAutoPlaceholder(host);
    if (!isGraphManifest(stepper)) {
      if (host && stepper) paintLegacyStrip(host, stepper, legacySteps);
      else if (host) host.replaceChildren();
      return;
    }
    if (!host || !decor) return;
    let slot = GRAPH_MOUNTS.get(host);
    if (!slot) {
      host.innerHTML = '';                      // drop any v1 columns this host held
      slot = { m: null, ctx: decor };
      slot.m = mountRunGraph(host, {
        mode: decor.mode || 'monitor',
        onRowClick: (executionId, nodeId) => openStepLog(host, slot.ctx, executionId, nodeId),
        // Running: a card opens its log in the drawer. History links its cards itself (wireHdGraphLogLinks).
        nodeClicks: !decor.record,
        onGateClick: () => focusQuestionPanel(slot.ctx),
        onResultClick: (path) => openRunArtifact(slot.ctx, path),
        modelLabel: graphModelLabel,
        // History without a saved log has nothing to open: its header stays inert like its cards (wireHdGraphLogLinks).
        onSessionClick: decor.record && !decor.logs ? null : (sid) => openSessionLog(host, slot.ctx, sid),
      });
      GRAPH_MOUNTS.set(host, slot);
    }
    // Why: The mount keeps its first callbacks: bound to that first decor they would miss later sessions.
    slot.ctx = decor;                            // callbacks always read the CURRENT bag
    slot.m.update(decor.runId, stepper, decor);
  }

  /** Tear down every graph mount under `root` (a detail screen about to be
   *  dropped): a monitor mount owns two document-level listeners and a
   *  ResizeObserver, which `host.innerHTML = ''` alone would leak. */
  function destroyGraphMounts(root) {
    if (!root || typeof root.querySelectorAll !== 'function') return;
    disposeQpanelsIn(root);
    for (const host of root.querySelectorAll('.run-flow.gv-host')) {
      const slot = GRAPH_MOUNTS.get(host);
      if (slot) { slot.m.destroy(); GRAPH_MOUNTS.delete(host); }
    }
    for (const host of root.querySelectorAll('.run-flow.auto-deciding-host')) dropAutoPlaceholder(host);
  }

  function paintRdGraph(screen, r) {
    const host = screen.querySelector('.rd-graph .run-flow');
    if (!host) return;
    paintGraphFor(host, r.stepper, isGraphRun(r) ? runDecorFor(r, 'monitor') : null, r.steps);
  }

  return { GRAPH_MOUNTS, paintGraphFor, destroyGraphMounts, paintRdGraph };
}
