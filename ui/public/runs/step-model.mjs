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

export function manifestSig(stepper) {
  const m = manifestFor(stepper);
  return (Array.isArray(m.steps) ? m.steps : [])
    .map((cell) => (Array.isArray(cell.nodes) ? cell.nodes.map((n) => n.id).join(',') : ''))
    .join('|');
}

function liveStepMs(step, now, live = true) {
  const base = Number(step?.activeMs) || 0;
  return live && step?.runningSince != null ? base + Math.max(0, now - step.runningSince) : base;
}

export function liveTotalMs(steps, now = Date.now()) {
  let sum = 0;
  for (const s of Array.isArray(steps) ? steps : []) {
    if (s && s.activeMs != null) sum += liveStepMs(s, now, true);
  }
  return sum;
}

function stepBucketKey(s) {
  return (s && typeof s.nodeId === 'string' && s.nodeId) ? s.nodeId : null;
}

export function durByNode(steps, now = Date.now(), live = true) {
  const out = {};
  for (const s of Array.isArray(steps) ? steps : []) {
    if (!s || s.activeMs == null || !Number.isFinite(Number(s.activeMs))) continue;
    const key = stepBucketKey(s);
    if (key) out[key] = (out[key] || 0) + liveStepMs(s, now, live);
  }
  return out;
}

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

function modelUsedByNode(steps) {
  const out = {};
  for (const s of Array.isArray(steps) ? steps : []) {
    if (!s || !s.modelUsed) continue;
    const key = stepBucketKey(s);
    if (key) out[key] = s.modelUsed;
  }
  return out;
}

export function subAgentsOf(r, nodeId) {
  const list = r && Array.isArray(r.subAgents) ? r.subAgents : [];
  return list.filter((s) => s && s.nodeId === nodeId);
}

function findManifestNode(stepper, nodeId) {
  const m = manifestFor(stepper);
  for (const cell of m.steps) for (const n of cell.nodes) if (n.id === nodeId) return n;
  return null;
}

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

export function agentsHeaderText(rows) {
  const n = rows.filter((r) => r.modified).length;
  if (!rows.length) return '';
  return n === 0 ? 'all defaults' : `${n} modified`;
}

export function effectiveDefaultsOf(row) {
  const out = {};
  if (row.model) {
    out.model = row.model;
    if (row.effort) out.effort = row.effort;
    if (row.engine) out.engine = row.engine;
  }
  out.fanOut = !!row.fanOut;
  if (row.askQuestions !== null && !row.questionsLocked) out.askQuestions = !!row.askQuestions;
  if (row.subagentModel) out.subagentModel = row.subagentModel;
  return out;
}

function liveLinesOf(r) {
  if (!r._lastLines || !r._lastLines.size) return null;
  const running = new Set((Array.isArray(r.active) ? r.active : []).map((a) => a && a.executionId).filter(Boolean));
  const out = new Map();
  for (const [nodeId, v] of r._lastLines) if (v.executionId == null || running.has(v.executionId)) out.set(nodeId, v.text);
  return out;
}

export function isTerminalStatus(status) {
  return TERMINAL_SET.has(String(status || '').toLowerCase());
}

export function isLive(r) {
  return !r._finished && !isTerminalStatus(r.status) &&
    (r.status === 'starting' || r.status === 'running' || r.status === 'pausing' || r.pendingQuestion != null);
}

export function isPipelineRun(r) {
  return r.kind === 'run' || r.kind === 'workspace-run' || r.kind == null;
}

export function isPaused(r) {
  return r.status === 'paused';
}

export function isGraphRun(r) { return isGraphManifest(r && r.stepper); }

const PILL_FAMILIES = new Set(['violet', 'blue', 'peach', 'green', 'red', 'amber']);
const DOT_FAMILIES = new Set(['peach', 'blue', 'violet', 'amber']);

export function histCountsLine(st) {
  const d = decorFromState(st, { live: false, now: 0 });
  const e = d.executions, l = d.loopDeliveries;
  return `${e} execution${e === 1 ? '' : 's'} · ${l} loop deliver${l === 1 ? 'y' : 'ies'}`;
}

export function gateWireCopy(r, wireId) {
  if (!isGraphRun(r) || !wireId) return '';
  const g = r.stepper.graph || {};
  const w = (g.wires || []).find((x) => x && x.id === wireId);
  if (!w) return '';
  const lbl = (id) => { const n = (g.nodes || []).find((x) => x && x.id === id); return (n && (n.label || n.id)) || id; };
  return ` on ${lbl(w.from.node)} → ${lbl(w.to.node)} (${wireId})`;
}

function sameModelId(a, b) {
  const k = (id) => String(id ?? '').trim().toLowerCase().replace(/^[a-z0-9._-]+\//, '').replace(/\[1m\]$/, '').replace(/-\d{8}$/, '').replace(/\./g, '-');
  return k(a) === k(b);
}

// Why: isTerminalStatus is also true for an interrupted run, which can resume: do not use it here.
export const RD_TERMINAL = ENDED;

export function createStepModel({ deps }) {
  const { state, buildGraphNodeRows, runSlotDefaults, modelById, scriptIndex, panelPortsFn } = deps;

  function buildNodeConfigRows(workflow, registry, runConfig, opts = {}) {
    if (workflow && workflow.version === 2) return buildGraphNodeRows(workflow, registry, runConfig, opts);
    return ntBuildNodeConfigRows(workflow, registry, runConfig, { models: state.models, engine: state.engine, slotDefaults: runSlotDefaults(), ...opts });
  }

  function emptyStepRole(row) {
    const engine = state.engine || 'claude';
    const role = roleOf(`steps.${row.key || ''}`, { name: row.label || '' });
    const eff = state.runDefaults?.effectiveRoles?.[engine]?.[role];
    if (!eff || !role) return null;
    const m = eff.model ? modelById(eff.model) : null;
    return { kind: eff.source, role: ROLE_LABELS[role], label: m ? m.label : (eff.model || ''), tool: engine === 'codex' ? 'Codex' : engineLabel(engine) };
  }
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
    if (row.engine) parts.push(`on ${engineLabel(row.engine)}`);
    if (row.fanOut) parts.push('fan-out');
    if (row.subagentModel) {
      parts.push(`subs: ${subagentAliasLabel(row.subagentModel)}`);
    }
    if (row.askQuestions) parts.push('questions');
    const e = row.model ? null : emptyStepRole(row);
    const dflt = !e ? 'default' : e.kind === 'worca-default' || e.kind === 'role' ? `default: ${e.label}` : `default: ${e.tool} decides`;
    if (!parts.length) return dflt;
    if (!row.model) parts.unshift(dflt);
    return parts.join(' · ');
  }

  function buildFeedbackRows(workflow, registry, runConfig, scripts) {
    const scriptReg = scriptIndex(scripts);
    return ntBuildFeedbackRows(workflow, registry, runConfig, scriptReg, panelPortsFn(registry || {}, scriptReg));
  }

  function activeNodes(r) {
    if (!isGraphRun(r)) return [];
    const byId = new Map(r.stepper.graph.nodes.filter(Boolean).map((n) => [n.id, n]));
    return runDecorFor(r).activeNodes.map((a) => {
      const n = byId.get(a.nodeId);
      return { ...a, model: (n && n.model) || '', effort: (n && n.effort) || '' };
    });
  }
  function activeCopy(r) {
    const list = activeNodes(r);
    if (list.length >= 2) return { family: 'peach', text: `${list.length} agents running` };
    if (list.length === 1) return { family: PILL_FAMILIES.has(list[0].color) ? list[0].color : 'peach', text: list[0].label };
    return { family: 'peach', text: 'Running' };
  }

  function graphModelLabel(id) { return id ? (modelById(id)?.label || id) : null; }

  function runDecorFor(r, mode = 'monitor') {
    const seq = r._decorSeq || 0;
    if (!r._decorCache || r._decorCache.seq !== seq) {
      const decor = decorFromState(r, { live: isLive(r), now: Date.now(), subsOf: (id) => subAgentsForNode(r, id), lastLines: liveLinesOf(r), modelLabel: graphModelLabel });
      r._progressMemo ||= { fraction: 0, stage: 0 };
      r._decorCache = { seq, views: new Map(), decor: { ...decor, stageProgress: runProgress(r, r._progressMemo) } };
    }
    const cache = r._decorCache;
    let bag = cache.views.get(mode);
    if (!bag) { bag = { ...cache.decor, run: r, runId: r.runId, mode }; cache.views.set(mode, bag); }
    return bag;
  }

  function progressText(r) {
    if (!isGraphRun(r)) return '';
    return runDecorFor(r).stageProgress.text;
  }

  function runDotClass(r) {
    if (r.status === 'starting' || r.status === 'pausing' || r.resumePending) return 'grey-pulse';
    if (r.status === 'paused') return 'paused';
    if (r._finished || isTerminalStatus(r.status)) return r.status === 'done' ? 'green' : 'red';
    if (isGraphRun(r)) { const f = activeCopy(r).family; return DOT_FAMILIES.has(f) ? f : 'grey-pulse'; }
    return 'peach';
  }

  function statusPill(r) {
    if (r.status === 'pausing') return { family: 'amber', text: 'Pausing…' };
    if (r.resumePending) return { family: 'amber', text: 'Resuming…' };
    if (r.status === 'paused') {
      if (r.pauseReason === 'cost_pipeline') return { family: 'amber', text: 'Paused · cost limit' };
      if (r.pauseReason === 'cost_total') return { family: 'amber', text: 'Paused · total budget' };
      if (r.pauseReason === 'cost_pipeline_policy') return { family: 'amber', text: 'Paused · team cap' };
      if (r.pauseReason === 'cost_total_policy') return { family: 'amber', text: 'Paused · team total' };
      if (r.pauseReason === 'night_guardrail') return { family: 'amber', text: 'Paused · Away mode limit' };
      if (r.pauseReason === 'drain') return { family: 'amber', text: 'Paused · restart' };
      if (r.pauseReason === 'time_limit') return { family: 'amber', text: 'Paused · time limit' };
      if (r.pauseReason === 'model_confirm') return { family: 'amber', text: 'Paused · confirm model' };
      if (r.pauseReason === 'error') return { family: 'amber', text: 'Paused · error' };
      if (r.pauseReason === 'recoverable') return { family: 'amber', text: 'Paused · recoverable' };
      if (r.pauseReason === 'usage_limit') return { family: 'amber', text: r.limitEngine ? `Paused · ${engineLabel(r.limitEngine)} usage limit` : 'Paused · usage limit' };
      return { family: 'amber', text: 'Paused' };
    }
    if (r.status === 'interrupted') return { family: 'amber', text: 'Interrupted' };
    if (r.status === 'done') {
      const note = outcomeNote(r);
      return note ? { family: 'amber', text: `Done · ${note.text}` } : { family: 'green', text: 'Done' };
    }
    if (r.status === 'stopped') return { family: 'red', text: 'Stopped' };
    if (r.status === 'error') return { family: 'red', text: 'Error' };
    if (r.pendingQuestion != null) return { family: 'amber', text: r.pendingQuestion.kind === 'workflow' ? 'Paused · your decision' : 'Paused · awaiting answers' };
    if (r.status === 'starting') return { family: 'peach', text: 'Starting' };
    if (isGraphRun(r)) return activeCopy(r);
    return { family: 'peach', text: 'Running' };
  }

  function runStatusMeta(r) {
    const { text: word } = statusPill(r);
    if (r.status === 'paused' || r.status === 'pausing' || r.status === 'interrupted') {
      return { family: 'amber', word, glyph: 'pause' };
    }
    if (r.status === 'done') return { family: 'green', word, glyph: 'check' };
    if (r.status === 'stopped') return { family: 'red', word, glyph: 'square' };
    if (r.status === 'error') return { family: 'red', word, glyph: 'bang' };
    if (r.pendingQuestion != null) return { family: 'amber', word, glyph: 'ask' };
    return { family: 'blue', word, glyph: 'spin' };
  }

  function stepModelByNode(stepper, runEngine = 'claude', steps = null) {
    const out = {};
    if (!isGraphManifest(stepper)) return out;
    const used = modelUsedByNode(steps);
    const tool = engineLabel(runEngine || 'claude');
    for (const n of stepper.graph.nodes) {
      if (!n || n.kind !== 'agent' || !n.id) continue;
      if (typeof n.model !== 'string' || !n.model) {
        if (used[n.id]) out[n.id] = { model: used[n.id], effort: '', observed: true, tool };
        else if (Object.hasOwn(n, 'modelSource')) out[n.id] = { model: '', effort: '', decides: true, tool };
        continue;
      }
      const onEngine = typeof n.engine === 'string' && n.engine ? n.engine : runEngine;
      const entry = modelById(n.model);
      if (entry && !runsOn(entry, onEngine)) continue;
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

  function stepModelPillHtml(sel) {
    if (sel && sel.decides) return `<span class="sub-model-pill">${escapeHtml(`Default · ${sel.tool || 'Claude Code'} decides`)}</span>`;
    if (!sel || !sel.model) return '';
    const m = modelById(sel.model);
    const text = (m ? m.label : sel.model) + (sel.effort ? ` · ${sel.effort}` : '') + (sel.engine ? ` · on ${engineLabel(sel.engine)}` : '') + (m && m.bridged ? ' · bridged' : '') + (sel.perRun ? ' · this run' : '')
      + (sel.observed ? ` · ${sel.tool || 'Claude Code'}'s pick` : '') + (sel.worcaDefault ? ' · Worca default' : '');
    const ran = sel.ranOn ? (modelById(sel.ranOn)?.label || sel.ranOn) : '';
    const title = ran ? `Asked for ${m ? m.label : sel.model}, ran on ${ran}` : sel.perRun ? 'Picked for this run only' : '';
    return `<span class="sub-model-pill"${title ? ` title="${escapeHtml(title)}"` : ''}>${escapeHtml(text)}</span>`;
  }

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
