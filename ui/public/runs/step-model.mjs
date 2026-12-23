// ui/public/runs/step-model.mjs — what a run's steps, sub-agents, times, costs and states read as, on every page that shows a
// run. The helpers are pure; the few that need the model catalogue or the open settings come from createStepModel.
import { ROLE_LABELS, roleOf, subagentAliasLabel, toolDecidesText } from '../../../src/shared/model-roles.mjs';
import { decorFromState, isGraphManifest } from '../graph/run-decor.mjs';
import { runProgress } from '../../../src/shared/run-progress.mjs';
import { ENDED, TERMINAL_SET } from '../../../src/shared/run-status.mjs';
import { escapeHtml } from '../../../src/shared/html.mjs';
import { outcomeNote } from '../run-outcome.mjs';
import { manifestFor } from '../run-page/agent-groups.mjs';
import { engineLabel } from '../../../src/shared/engine-switch.mjs';
import { runsOn } from '../../../src/shared/connections.mjs';
import { buildNodeConfigRows as ntBuildNodeConfigRows } from '../node-tunables.mjs';
import { buildFeedbackRows as ntBuildFeedbackRows } from '../loop-rows.mjs';

// Stable node-id signature of a manifest. Used to detect a manifest REPLACEMENT
// so the live view can re-swap mid-run.
export function manifestSig(stepper) {
  const m = manifestFor(stepper);
  return (Array.isArray(m.steps) ? m.steps : [])
    .map((cell) => (Array.isArray(cell.nodes) ? cell.nodes.map((n) => n.id).join(',') : ''))
    .join('|');
}

// Live ms for one step: finalized activeMs plus the running tail when live.
// History passes live=false so a dangling runningSince never contributes.
function liveStepMs(step, now, live = true) {
  const base = Number(step?.activeMs) || 0;
  return live && step?.runningSince != null ? base + Math.max(0, now - step.runningSince) : base;
}

// Live total = sum of all steps' live ms (finalized + running tails). Running only.
export function liveTotalMs(steps, now = Date.now()) {
  let sum = 0;
  for (const s of Array.isArray(steps) ? steps : []) {
    if (s && s.activeMs != null) sum += liveStepMs(s, now, true);
  }
  return sum;
}

// A step's stepper bucket key: its node id. A v1 row that carries only a phase
// has no node to bucket onto now that the v1 manifest is gone.
function stepBucketKey(s) {
  return (s && typeof s.nodeId === 'string' && s.nodeId) ? s.nodeId : null;
}

// Per-node active-ms bucket, keyed by stepBucketKey.
export function durByNode(steps, now = Date.now(), live = true) {
  const out = {};
  for (const s of Array.isArray(steps) ? steps : []) {
    if (!s || s.activeMs == null || !Number.isFinite(Number(s.activeMs))) continue;
    const key = stepBucketKey(s);
    if (key) out[key] = (out[key] || 0) + liveStepMs(s, now, live);
  }
  return out;
}

// Per-node cost bucket, keyed by stepBucketKey.
export function costByNode(steps) {
  const out = {};
  for (const s of Array.isArray(steps) ? steps : []) {
    if (!s || s.costUsd == null) continue;
    const c = Number(s.costUsd);
    if (!Number.isFinite(c) || c < 0) continue;
    const key = stepBucketKey(s);
    if (key) out[key] = (out[key] || 0) + c;
  }
  return out;
}

// nodeId -> the session's ACTUAL model, stamped on the step by the orchestrator
// from the CLI's init event. Last cycle wins — later attempts of
// a looping node may run a different resolved model.
function modelUsedByNode(steps) {
  const out = {};
  for (const s of Array.isArray(steps) ? steps : []) {
    if (!s || !s.modelUsed) continue;
    const key = stepBucketKey(s);
    if (key) out[key] = s.modelUsed;
  }
  return out;
}

// A single node's sub-agents (for its graph card), preserving insertion order.
// Pure view-adapter consumed by the render layer; r.subAgents is maintained by
// onSubagent (deltas) + onState (authoritative snapshot).
export function subAgentsOf(r, nodeId) {
  const list = r && Array.isArray(r.subAgents) ? r.subAgents : [];
  return list.filter((s) => s && s.nodeId === nodeId);
}

// Find the manifest node with this id across all cells (null if absent).
function findManifestNode(stepper, nodeId) {
  const m = manifestFor(stepper);
  for (const cell of m.steps) for (const n of cell.nodes) if (n.id === nodeId) return n;
  return null;
}

// Sub-agents to render on a graph node. Exact nodeId match first; if none, fall
// back to the node's uiPhase — covers the window before the real s0_0-keyed stepper
// arrives, when the graph is built from the legacy uiPhase-keyed default (its node
// ids ARE uiPhases, and the sub-agents carry uiPhase). `src` = live run r or
// history state st (both expose .subAgents + .stepper).
export function subAgentsForNode(src, nodeId) {
  const exact = subAgentsOf(src, nodeId);
  if (exact.length) return exact;
  const node = findManifestNode(src && src.stepper, nodeId);
  if (node && node.uiPhase) {
    const list = src && Array.isArray(src.subAgents) ? src.subAgents : [];
    return list.filter((s) => s && s.uiPhase === node.uiPhase);
  }
  return exact;
}

// Group sub-agents by nodeId for display (the DB keys by step_key, but the UI
// groups by node). Map<nodeId, {subs, spawned, active}>; active = running.
// Records with no nodeId are skipped (cannot be placed on a card).
export function subsByNode(subAgents) {
  const out = new Map();
  for (const s of Array.isArray(subAgents) ? subAgents : []) {
    if (!s || s.nodeId == null) continue;
    let g = out.get(s.nodeId);
    if (!g) { g = { subs: [], spawned: 0, active: 0 }; out.set(s.nodeId, g); }
    g.subs.push(s);
    g.spawned += 1;
    if (s.status === 'running') g.active += 1;
  }
  return out;
}

// The accordion header's one-line state: how many rows carry an override.
export function agentsHeaderText(rows) {
  const n = rows.filter((r) => r.modified).length;
  if (!rows.length) return '';
  return n === 0 ? 'all defaults' : `${n} modified`;
}

// One row's effective settings as a workflow-defaults block: only what deviates
// from the agent registry is worth storing, and a locked/absent questions toggle
// is never the user's to promote. A row's harness (`engine`) goes beside its model.
export function effectiveDefaultsOf(row) {
  const out = {};
  if (row.model) {
    out.model = row.model;
    if (row.effort) out.effort = row.effort;
    if (row.engine) out.engine = row.engine;
  }
  out.fanOut = !!row.fanOut;
  if (row.askQuestions !== null && !row.questionsLocked) out.askQuestions = !!row.askQuestions;
  // Omitted when unset: sanitizeNodeDefaults drops an empty value anyway, and
  // sending '' would make "promote" look like it stores an inherit.
  if (row.subagentModel) out.subagentModel = row.subagentModel;
  return out;
}

/** nodeId -> text for the reducer. A line stands only for the EXECUTION that wrote it: when a loop
 *  re-runs the card, the new execution starts blank instead of wearing the previous one's last line. */
function liveLinesOf(r) {
  if (!r._lastLines || !r._lastLines.size) return null;
  const running = new Set((Array.isArray(r.active) ? r.active : []).map((a) => a && a.executionId).filter(Boolean));
  const out = new Map();
  for (const [nodeId, v] of r._lastLines) if (v.executionId == null || running.has(v.executionId)) out.set(nodeId, v.text);
  return out;
}

// Single source of truth for "this run is over". The server's terminal statuses
// are done|error|stopped; the remaining synonyms are accepted defensively. Used
// by liveRuns (to exclude finished runs) and postAnswer (to refuse a late POST).
export function isTerminalStatus(status) {
  return TERMINAL_SET.has(String(status || '').toLowerCase());
}

// ---------------------------------------------------------------------------
// Multi-run rendering: one card per live run in the Running view.
// ---------------------------------------------------------------------------

// A run is "live" while it is starting/running/pausing OR has a pending
// question. 'pausing' keeps the card visible through the graceful shutdown;
// 'paused' is NOT live — the done(paused) event routes through finishRun and
// the run's home becomes History. Terminal statuses (done|error|stopped) are
// never live; on finish we also clear pendingQuestion, so a lingering question
// can't keep it live.
// The `!r._finished` guard ensures a run that has been through finishRun can
// never re-enter the live list — even if an out-of-order event or a future
// hello upserts it with a live `status` again. The terminal exclusion routes
// through isTerminalStatus so the done|error|stopped definition lives in one
// place (shared with postAnswer's guard).
export function isLive(r) {
  return !r._finished && !isTerminalStatus(r.status) &&
    (r.status === 'starting' || r.status === 'running' || r.status === 'pausing' || r.pendingQuestion != null);
}

// Orchestration pipelines only (Q&A #1). 'run' covers a missing kind (server default).
export function isPipelineRun(r) {
  return r.kind === 'run' || r.kind === 'workspace-run' || r.kind == null;
}

// A PAUSED run is parked in Running (resumable), NOT a finished result. It stays
// in the Running list until resumed or stopped — never acknowledged, never moved
// to History (suppressed there by pipelineId). Distinct from a lingerer: a
// lingerer is a finished run awaiting a glance; a paused run is mid-flight work.
export function isPaused(r) {
  return r.status === 'paused';
}

// ── v2 (graph-engine) runs: the version arms the v1 label helpers branch on ────
/** A v2 (graph-engine) run — the ONE predicate every branch below reads. */
export function isGraphRun(r) { return isGraphManifest(r && r.stepper); }

const PILL_FAMILIES = new Set(['violet', 'blue', 'peach', 'green', 'red', 'amber']);
/** `.child-dot` families that PULSE (style.css); green/red are the static
 *  done/failed dots and `paused` is static amber — a live run never wears them. */
const DOT_FAMILIES = new Set(['peach', 'blue', 'violet', 'amber']);

/** History Overview DURATION sub-line: `9 executions · 2 loop deliveries`. */
export function histCountsLine(st) {
  const d = decorFromState(st, { live: false, now: 0 });
  const e = d.executions, l = d.loopDeliveries;
  return `${e} execution${e === 1 ? '' : 's'} · ${l} loop deliver${l === 1 ? 'y' : 'ies'}`;
}

/** ` on Reviewer → Implementer (w9)` for the gate panel's intro. '' when unknown. */
export function gateWireCopy(r, wireId) {
  if (!isGraphRun(r) || !wireId) return '';
  const g = r.stepper.graph || {};
  const w = (g.wires || []).find((x) => x && x.id === wireId);
  if (!w) return '';
  const lbl = (id) => { const n = (g.nodes || []).find((x) => x && x.id === id); return (n && (n.label || n.id)) || id; };
  return ` on ${lbl(w.from.node)} → ${lbl(w.to.node)} (${wireId})`;
}

// Derive an HH:MM:SS label from an ISO timestamp; pass through anything that
// already looks like a bare time string.
export function startedLabel(startedAt) {
  if (!startedAt) return '';
  const d = new Date(startedAt);
  if (!isNaN(d.getTime())) return d.toTimeString().slice(0, 8);
  return String(startedAt);
}
/** Two ids name one model: case, a vendor prefix, `[1m]`, a dated snapshot and dots vs dashes aside (model-roles upstreamKey). */
function sameModelId(a, b) {
  const k = (id) => String(id ?? '').trim().toLowerCase().replace(/^[a-z0-9._-]+\//, '').replace(/\[1m\]$/, '').replace(/-\d{8}$/, '').replace(/\./g, '-');
  return k(a) === k(b);
}

// The statuses that END a run for this screen — the ONE predicate the
// header, rdStateCopy, rdAppendLogFrame and paintRdTerminal all share.
// Deliberately NOT isTerminalStatus, whose set also contains 'interrupted',
// 'aborted', 'failed', 'complete' and 'completed'; `interrupted` is a resumable
// park that still offers Pause/Stop. NOT exported on `window.__np` (it is a `const`).
export const RD_TERMINAL = ENDED;

export function createStepModel({ deps }) {
  const { state, buildGraphNodeRows, runSlotDefaults, modelById, scriptIndex, panelPortsFn } = deps;

  function buildNodeConfigRows(workflow, registry, runConfig, opts = {}) {
    if (workflow && workflow.version === 2) return buildGraphNodeRows(workflow, registry, runConfig, opts);
    return ntBuildNodeConfigRows(workflow, registry, runConfig, { models: state.models, engine: state.engine, slotDefaults: runSlotDefaults(), ...opts });
  }

  // One row's collapsed caption: the effective config in one line. "default" when
  // nothing deviates from the CLI/registry baseline; otherwise model · effort and
  // any active flag. Mirrors nodeModelLine's vocabulary so the New-Pipeline row and
  // the run-graph node read the same.
  /** What a step with no model of its own runs, from GET /api/run-defaults effectiveRoles for the run's engine:
   *  { kind: 'worca-default'|'role'|'cli-decides'|'tool-decides', role, label } — null while the payload is not there. */
  function emptyStepRole(row) {
    const engine = state.engine || 'claude';
    const role = roleOf(`steps.${row.key || ''}`, { name: row.label || '' });
    const eff = state.runDefaults?.effectiveRoles?.[engine]?.[role];
    if (!eff || !role) return null;
    const m = eff.model ? modelById(eff.model) : null;
    return { kind: eff.source, role: ROLE_LABELS[role], label: m ? m.label : (eff.model || ''), tool: engine === 'codex' ? 'Codex' : engineLabel(engine) };
  }
  /** The sentence a model-less step reads as on the run card: never the silent "CLI default". */
  function emptyStepText(row) {
    const e = emptyStepRole(row);
    if (!e) return null;
    if (e.kind === 'worca-default') return `No model set: runs on ${e.label} (Worca’s default for ${e.role})`;
    if (e.kind === 'role') return `No model set: runs on your ${e.role} role (${e.label})`;
    if (e.kind === 'cli-decides') return `No model set: ${e.tool} decides (your ${e.role} role)`;
    return toolDecidesText(e.tool === 'Codex' ? engineLabel('codex') : e.tool);
  }
  function agentSummaryText(row) {
    const parts = [];
    if (row.model) {
      const m = modelById(row.model);
      parts.push(m ? m.label : row.model, row.effort || 'default effort');
    }
    // A pick pinned to its harness says which: it runs there whatever the run's default harness.
    if (row.engine) parts.push(`on ${engineLabel(row.engine)}`);
    if (row.fanOut) parts.push('fan-out');
    // A stored policy shows whether or not fan-out is currently on: the value
    // persists across a fan-out toggle, and hiding it while the modified dot
    // counted it read as a contradiction. '' (unset -> auto at run time) shows
    // nothing, like every other unset tunable.
    if (row.subagentModel) {
      parts.push(`subs: ${subagentAliasLabel(row.subagentModel)}`);
    }
    if (row.askQuestions) parts.push('questions');
    // "default" names what it resolves to — the role's model, or who decides.
    const e = row.model ? null : emptyStepRole(row);
    const dflt = !e ? 'default' : e.kind === 'worca-default' || e.kind === 'role' ? `default: ${e.label}` : `default: ${e.tool} decides`;
    if (!parts.length) return dflt;
    if (!row.model) parts.unshift(dflt);
    return parts.join(' · ');
  }

  // Thin wrappers over loop-rows.mjs: this panel supplies its own scripts source and ports source
  // (panelPortsFn, which can fall back to the Composer index).
  function buildFeedbackRows(workflow, registry, runConfig, scripts) {
    const scriptReg = scriptIndex(scripts);
    return ntBuildFeedbackRows(workflow, registry, runConfig, scriptReg, panelPortsFn(registry || {}, scriptReg));
  }

  /** In-flight nodes, most recently started FIRST. [] on a v1 run. The stale-active
   *  filter, the executionId-only row lookup, the composite-parent fallback (a
   *  parent has no row of its own, so its `parentExecutionId` slices stand in for
   *  its start time) and the newest-first order all live in the ONE reducer
   *  (`decorFromState` → `decor.activeNodes`) — this adds only the two fields the
   *  RUNNING surfaces show and History never may: model + effort. */
  function activeNodes(r) {
    if (!isGraphRun(r)) return [];
    const byId = new Map(r.stepper.graph.nodes.filter(Boolean).map((n) => [n.id, n]));
    return runDecorFor(r).activeNodes.map((a) => {
      const n = byId.get(a.nodeId);
      return { ...a, model: (n && n.model) || '', effort: (n && n.effort) || '' };
    });
  }
  /** The pill family + word for a LIVE v2 run: the newest agent, or the count. */
  function activeCopy(r) {
    const list = activeNodes(r);
    if (list.length >= 2) return { family: 'peach', text: `${list.length} agents running` };
    if (list.length === 1) return { family: PILL_FAMILIES.has(list[0].color) ? list[0].color : 'peach', text: list[0].label };
    return { family: 'peach', text: 'Running' };
  }

  /** A model id as the graph's Away mode band names it: the catalog label when known, else the raw id. */
  function graphModelLabel(id) { return id ? (modelById(id)?.label || id) : null; }

  /** The decor bag for a run, memoised per state generation: onState / onSubagent /
   *  onQuestion / onQuestionResolved / finishRun bump `r._decorSeq`, and every caller
   *  in between (the card, the detail, the pill, the progress chip) shares ONE
   *  reducer pass. `decorFromState` is pure, and the cached bag is treated as
   *  IMMUTABLE: each MODE gets its own shallow copy carrying `run` / `runId` /
   *  `mode`. Stamping the shared object instead would let the detail's paint flip
   *  the card's bag to `mode: 'monitor'` — and a mode-less caller (progressText,
   *  runStepLabel) would write `mode: undefined` onto the object every mounted host
   *  is holding. The per-mode copy is memoised too, so run-hosts' `nextDecor ===
   *  decor` skip still recognises an unchanged generation and no repaint is added. */
  function runDecorFor(r, mode = 'monitor') {
    const seq = r._decorSeq || 0;
    if (!r._decorCache || r._decorCache.seq !== seq) {
      const decor = decorFromState(r, { live: isLive(r), now: Date.now(), subsOf: (id) => subAgentsForNode(r, id), lastLines: liveLinesOf(r), modelLabel: graphModelLabel });
      // Run progress: the memo lives on the RUN, not the per-generation bag, so the fill never drops.
      r._progressMemo ||= { fraction: 0, stage: 0 };
      r._decorCache = { seq, views: new Map(), decor: { ...decor, stageProgress: runProgress(r, r._progressMemo) } };
    }
    const cache = r._decorCache;
    let bag = cache.views.get(mode);
    if (!bag) { bag = { ...cache.decor, run: r, runId: r.runId, mode }; cache.views.set(mode, bag); }
    return bag;
  }

  /** The progress line ("Build · task 2 of 4"). '' on a v1 run. */
  function progressText(r) {
    if (!isGraphRun(r)) return '';
    return runDecorFor(r).stageProgress.text;
  }

  // Status dot family for a child row (left edge). Reuses existing color tokens.
  // For a LIVE run the dot matches the color of the current agent/phase (same
  // mapping as the status pill), so the dot reads as "who's running now". The
  // awaiting-input state is surfaced separately by the pulsing '?' end marker, so
  // it no longer hijacks the dot color.
  function runDotClass(r) {
    if (r.status === 'starting' || r.status === 'pausing' || r.resumePending) return 'grey-pulse';
    // Paused: parked + resumable. Static amber (NOT the red "did-not-complete" dot,
    // and NOT a pulse — nothing is running). Checked before the terminal branch
    // because a paused run is _finished.
    if (r.status === 'paused') return 'paused';
    if (r._finished || isTerminalStatus(r.status)) return r.status === 'done' ? 'green' : 'red';
    // The newest active agent's family, PULSING families only. A run whose
    // manifest has not arrived yet has no active agent: neutral peach.
    if (isGraphRun(r)) { const f = activeCopy(r).family; return DOT_FAMILIES.has(f) ? f : 'grey-pulse'; }
    return 'peach';
  }

  // Status-pill copy map (committed — no '?'). Returns { family, text }.
  // pausing/paused are checked BEFORE the pendingQuestion state so an in-flight
  // pause is never mislabeled "awaiting answers".
  function statusPill(r) {
    if (r.status === 'pausing') return { family: 'amber', text: 'Pausing…' };
    if (r.resumePending) return { family: 'amber', text: 'Resuming…' };
    if (r.status === 'paused') {
      // A cost pause names its cause so the pill alone explains why the run parked.
      if (r.pauseReason === 'cost_pipeline') return { family: 'amber', text: 'Paused · cost limit' };
      if (r.pauseReason === 'cost_total') return { family: 'amber', text: 'Paused · total budget' };
      // A team cap names its source too.
      if (r.pauseReason === 'cost_pipeline_policy') return { family: 'amber', text: 'Paused · team cap' };
      if (r.pauseReason === 'cost_total_policy') return { family: 'amber', text: 'Paused · team total' };
      if (r.pauseReason === 'night_guardrail') return { family: 'amber', text: 'Paused · Away mode limit' };
      if (r.pauseReason === 'drain') return { family: 'amber', text: 'Paused · restart' };
      if (r.pauseReason === 'time_limit') return { family: 'amber', text: 'Paused · time limit' };
      if (r.pauseReason === 'model_confirm') return { family: 'amber', text: 'Paused · confirm model' };
      // An error pause is parked and resumable (never dead), so it stays in the amber family.
      if (r.pauseReason === 'error') return { family: 'amber', text: 'Paused · error' };
      if (r.pauseReason === 'recoverable') return { family: 'amber', text: 'Paused · recoverable' };
      if (r.pauseReason === 'usage_limit') return { family: 'amber', text: r.limitEngine ? `Paused · ${engineLabel(r.limitEngine)} usage limit` : 'Paused · usage limit' };
      return { family: 'amber', text: 'Paused' };
    }
    // Same family as `paused`: an interrupted run is parked and resumable, and
    // PAUSED_STATUSES already treats it that way.
    if (r.status === 'interrupted') return { family: 'amber', text: 'Interrupted' };
    if (r.pendingQuestion != null) return { family: 'amber', text: r.pendingQuestion.kind === 'workflow' ? 'Paused · your decision' : 'Paused · awaiting answers' };
    if (r.status === 'starting') return { family: 'peach', text: 'Starting' };
    if (r.status === 'done') {
      // Forced past open issues, or quiesced before End — not a plain success.
      const note = outcomeNote(r);
      return note ? { family: 'amber', text: `Done · ${note.text}` } : { family: 'green', text: 'Done' };
    }
    if (r.status === 'stopped') return { family: 'red', text: 'Stopped' };
    if (r.status === 'error') return { family: 'red', text: 'Error' };
    // Running: the newest active agent names the pill. A run whose manifest has
    // not arrived yet has no active agent, so it reads plainly "Running".
    if (isGraphRun(r)) return activeCopy(r);
    return { family: 'peach', text: 'Running' };
  }

  // Status AVATAR family + glyph for a live run. Mirrors histStatusMeta /
  // paintHistStatusIcon in shape, with one deliberate
  // difference: paintHistStatusIcon toggles the .sic children on `family` because
  // History's four families map 1:1 onto four glyphs. Running's amber family
  // carries TWO glyphs (a pending question vs a pause), so the toggle keys on
  // `glyph` and the family only drives the st-* colour class.
  //
  // Branch order mirrors statusPill exactly (pausing/paused BEFORE pendingQuestion),
  // so the glyph and the word can never disagree about why a run is parked.
  function runStatusMeta(r) {
    const { text: word } = statusPill(r);
    // BRANCH ORDER MIRRORS statusPill: parked-ness outranks the raw status, and
    // pendingQuestion is tested BEFORE done/stopped/error. onHello seeds
    // pendingQuestion regardless of status, so terminal-plus-question is reachable
    // on reload — and testing `done` first would put a green check beside the amber
    // words "Paused · awaiting answers", suppressing the `sic-ask` "?" that is the
    // only cue the user has to act.
    if (r.status === 'paused' || r.status === 'pausing' || r.status === 'interrupted') {
      return { family: 'amber', word, glyph: 'pause' };
    }
    if (r.pendingQuestion != null) return { family: 'amber', word, glyph: 'ask' };
    if (r.status === 'done') return { family: 'green', word, glyph: 'check' };
    if (r.status === 'stopped') return { family: 'red', word, glyph: 'square' };
    if (r.status === 'error') return { family: 'red', word, glyph: 'bang' };
    return { family: 'blue', word, glyph: 'spin' };   // running / starting / created
  }

  // {nodeId: {model, effort}} a MAIN agent ran with, from the run's stepper manifest —
  // manifest.mjs folds the run-config overlay in at build time, so a node's model/effort there IS
  // its effective selection — on the run's engine: a model of the other engine was skipped
  // at run time, so it gets no pill, like '' (inherit the CLI/global default, which the
  // client cannot resolve): no entry, never a guess. An id the catalog does not know is kept, as
  // the run keeps it. v2 graph manifests only (frozen v1 snapshots recorded none).
  function stepModelByNode(stepper, runEngine = 'claude', steps = null) {
    const out = {};
    if (!isGraphManifest(stepper)) return out;
    // The model each node's session actually started ([init], step.modelUsed), and who picks when no one did.
    const used = modelUsedByNode(steps);
    const tool = engineLabel(runEngine || 'claude');
    for (const n of stepper.graph.nodes) {
      if (!n || n.kind !== 'agent' || !n.id) continue;
      if (typeof n.model !== 'string' || !n.model) {
        // No model in the manifest: the tool picked. Show what ran once [init] said so, else who decides.
        // An older manifest (no modelSource) shows nothing new until a model is observed.
        if (used[n.id]) out[n.id] = { model: used[n.id], effort: '', observed: true, tool };
        else if (Object.hasOwn(n, 'modelSource')) out[n.id] = { model: '', effort: '', decides: true, tool };
        continue;
      }
      // A node is judged on its own harness (a step pinned to another one), else the run's.
      const onEngine = typeof n.engine === 'string' && n.engine ? n.engine : runEngine;
      const entry = modelById(n.model);
      if (entry && !runsOn(entry, onEngine)) continue;
      // A node that ran the model the run's own overlay set (the Ask run card's per-agent picks, manifest.runOverlay) says
      // so on its pill — not when another model ran (a pinned Memory pair or the run's engine won), and never for an entry
      // naming only fan-out or questions.
      const ov = stepper.runOverlay && stepper.runOverlay.nodes && typeof stepper.runOverlay.nodes === 'object' && Object.hasOwn(stepper.runOverlay.nodes, n.id)
        ? stepper.runOverlay.nodes[n.id] : null;
      const perRun = !!(ov && typeof ov.model === 'string' && ov.model && typeof n.model === 'string' && ov.model.toLowerCase() === n.model.toLowerCase());
      const ran = used[n.id] && sameModelId(used[n.id], n.model) ? null : used[n.id] || null;
      out[n.id] = { model: n.model, effort: typeof n.effort === 'string' ? n.effort : '', ...(perRun ? { perRun: true } : {}),
        ...(n.modelSource === 'worca-default' ? { worcaDefault: true } : {}), ...(ran ? { ranOn: ran } : {}),
        ...(onEngine !== (runEngine || 'claude') ? { engine: onEngine } : {}) };
    }
    return out;
  }

  // The Agents-tab group header's model pill: the catalog label when the id is
  // known (state.models loads at boot; an unknown/custom id prints raw), plus
  // "· effort" only when one was set. Same quiet outline as the sub-agent rows'
  // run-model pill — it is configuration, not status.
  function stepModelPillHtml(sel) {
    if (sel && sel.decides) return `<span class="sub-model-pill">${escapeHtml(`Default · ${sel.tool || 'Claude Code'} decides`)}</span>`;
    if (!sel || !sel.model) return '';
    const m = modelById(sel.model);
    // "· bridged": the node ran through worca's own
    // bridge — the catalog knows, the manifest does not.
    // " · this run": the model came from the run's own per-run picks (manifest.runOverlay) — said in the text, like
    // " · bridged", because a title is hover-only (touch, keyboard and screen-reader users never get it).
    const text = (m ? m.label : sel.model) + (sel.effort ? ` · ${sel.effort}` : '') + (sel.engine ? ` · on ${engineLabel(sel.engine)}` : '') + (m && m.bridged ? ' · bridged' : '') + (sel.perRun ? ' · this run' : '')
      + (sel.observed ? ` · ${sel.tool || 'Claude Code'}'s pick` : '') + (sel.worcaDefault ? ' · Worca default' : '');
    // The session started another model than the one asked for.
    const ran = sel.ranOn ? (modelById(sel.ranOn)?.label || sel.ranOn) : '';
    const title = ran ? `Asked for ${m ? m.label : sel.model}, ran on ${ran}` : sel.perRun ? 'Picked for this run only' : '';
    return `<span class="sub-model-pill"${title ? ` title="${escapeHtml(title)}"` : ''}>${escapeHtml(text)}</span>`;
  }


  // Frontier step for the compact card row: DONE agent nodes over
  // agent nodes (a count, not the bar; the run progress bar is src/shared/run-progress.mjs), the active-node copy, and the active
  // node's `model · effort` caption. Every run is a graph run now.
  function runStepLabel(r) {
    const d = runDecorFor(r);
    const a = activeNodes(r)[0] || null;
    return { n: d.progress.done, m: d.progress.total, name: activeCopy(r).text,
      model: a && (a.model || a.effort) ? `${a.model || 'default'}${a.effort ? ` · ${a.effort}` : ''}` : '' };
  }

  return {
    buildNodeConfigRows, emptyStepText, agentSummaryText, buildFeedbackRows, activeNodes, graphModelLabel,
    runDecorFor, progressText, runDotClass, statusPill, runStatusMeta, stepModelByNode, stepModelPillHtml,
    runStepLabel,
  };
}
