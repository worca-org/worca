import { isGraphManifest } from '../graph/run-decor.mjs';
import { auxLabelForSubagent } from '../../../src/shared/cost/breakdown.mjs';
import { fmtUsd4 } from '../../../src/shared/format.mjs';
import { escapeHtml } from '../../../src/shared/html.mjs';

const EMPTY_MANIFEST = { steps: [], feedbacks: [] };
export function manifestFor(stepper) {
  if (stepper && Array.isArray(stepper.steps) && stepper.steps.length) return stepper;
  return EMPTY_MANIFEST;
}

export function nodeLabelLookup(stepper) {
  if (isGraphManifest(stepper)) {
    const g = {};
    for (const n of stepper.graph.nodes) { if (n && n.id) g[n.id] = n.label || n.id; }
    for (const cell of Array.isArray(stepper.steps) ? stepper.steps : []) for (const n of cell.nodes || []) if (n && n.id && !g[n.id]) g[n.id] = n.label || n.id;
    return (id) => g[id] || id;
  }
  const m = manifestFor(stepper);
  const map = {};
  m.steps.forEach((cell) => cell.nodes.forEach((n) => { map[n.id] = n.label || n.id; }));
  return (id) => map[id] || id;
}

export const CYCLE_KEY_SEP = '|';

const EXEC_ID_RE = /^x:/;

export function execIdOf(rec) {
  if (rec && rec.executionId) return rec.executionId;
  const k = rec && rec.stepKey;
  return typeof k === 'string' && EXEC_ID_RE.test(k) ? k : null;
}

export function execKey(nodeId, executionId, cycle) {
  return `${nodeId}${CYCLE_KEY_SEP}${executionId || (cycle ?? 0)}`;
}

export function subsByNodeCycleArrays(subAgents) {
  const out = {};
  for (const s of Array.isArray(subAgents) ? subAgents : []) {
    if (!s || s.nodeId == null) continue;
    const key = execKey(s.nodeId, execIdOf(s), s.cycle);
    (out[key] ||= []).push(s);
  }
  return out;
}

export function agentNodeIdSet(stepper) {
  if (isGraphManifest(stepper)) return new Set(stepper.graph.nodes.filter((n) => n && n.kind === 'agent').map((n) => n.id));
  const m = manifestFor(stepper);
  const set = new Set();
  m.steps.forEach((cell) => {
    if (cell && cell.kind === 'agents') (cell.nodes || []).forEach((n) => set.add(n.id));
  });
  return set;
}

export function subsGroupsForRender(subAgents, steps, stepper) {
  const subsByKey = subsByNodeCycleArrays(subAgents);
  const agentIds = agentNodeIdSet(stepper);
  const out = {};
  for (const st of Array.isArray(steps) ? steps : []) {
    if (!st || st.nodeId == null || !agentIds.has(st.nodeId)) continue;
    const key = execKey(st.nodeId, st.executionId, st.cycle);
    if (!(key in out)) out[key] = subsByKey[key] || [];
  }
  for (const key of Object.keys(subsByKey)) {
    if (!(key in out)) out[key] = subsByKey[key];
  }
  return out;
}

function stepGroupStatus(status) {
  if (status === 'done') return 'done';
  if (status === 'stopped' || status === 'error') return 'stop';
  return 'run';
}

export function stepStatusByKey(steps, stepper) {
  const agentIds = agentNodeIdSet(stepper);
  const out = {};
  for (const st of Array.isArray(steps) ? steps : []) {
    if (!st || st.nodeId == null || !agentIds.has(st.nodeId)) continue;
    out[execKey(st.nodeId, st.executionId, st.cycle)] = stepGroupStatus(st.status);
  }
  return out;
}

export function stepSkillsFromSteps(steps) {
  const out = {};
  for (const st of Array.isArray(steps) ? steps : []) {
    if (!st || st.nodeId == null || !Array.isArray(st.skills) || !st.skills.length) continue;
    out[execKey(st.nodeId, st.executionId, st.cycle)] = st.skills;
  }
  return out;
}

export function stepGraphifyFromSteps(steps) {
  const out = {};
  for (const st of Array.isArray(steps) ? steps : []) {
    if (!st || st.nodeId == null || !(st.graphifyCount > 0)) continue;
    out[execKey(st.nodeId, st.executionId, st.cycle)] = st.graphifyCount;
  }
  return out;
}

function cyclesPerNode(subAgents) {
  const m = new Map();
  for (const s of Array.isArray(subAgents) ? subAgents : []) {
    if (!s || s.nodeId == null) continue;
    let set = m.get(s.nodeId);
    if (!set) { set = new Set(); m.set(s.nodeId, set); }
    set.add(s.cycle ?? 0);
  }
  return m;
}

function cyclesFromKeys(keys) {
  const m = new Map();
  for (const key of Array.isArray(keys) ? keys : []) {
    const i = String(key).indexOf(CYCLE_KEY_SEP);
    const nodeId = i >= 0 ? String(key).slice(0, i) : String(key);
    const cycle = i >= 0 ? (Number(String(key).slice(i + 1)) || 0) : 0;
    let set = m.get(nodeId);
    if (!set) { set = new Set(); m.set(nodeId, set); }
    set.add(cycle);
  }
  return m;
}

export function cycleAwareLabel(stepper, subAgents, groupKeys, steps = []) {
  const byExec = new Map((Array.isArray(steps) ? steps : []).filter((s) => s && s.executionId)
    .map((s) => [s.executionId, s]));
  const byId = nodeLabelLookup(stepper);
  const m = manifestFor(stepper);
  const phaseToLabel = {};
  m.steps.forEach((cell) => cell.nodes.forEach((n) => { if (n.uiPhase) phaseToLabel[n.uiPhase] = n.label || n.uiPhase; }));
  const idToPhase = {};
  for (const s of Array.isArray(subAgents) ? subAgents : []) {
    if (s && s.nodeId != null && s.uiPhase != null) idToPhase[s.nodeId] = s.uiPhase;
  }
  const multi = Array.isArray(groupKeys) && groupKeys.length
    ? cyclesFromKeys(groupKeys)
    : cyclesPerNode(subAgents);
  return (key) => {
    const i = String(key).indexOf(CYCLE_KEY_SEP);
    const nodeId = i >= 0 ? String(key).slice(0, i) : String(key);
    const cycle = i >= 0 ? (Number(String(key).slice(i + 1)) || 0) : 0;
    const row = i >= 0 ? byExec.get(String(key).slice(i + 1)) : undefined;
    if (row) {
      const head = `${byId(nodeId)} #${row.ordinal ?? row.cycle ?? 1}`;
      return row.kind === 'task' ? `${head} · ${row.title || 'task'}` : head;
    }
    let label = byId(nodeId);
    if (label === nodeId && idToPhase[nodeId] && phaseToLabel[idToPhase[nodeId]]) {
      label = phaseToLabel[idToPhase[nodeId]];
    }
    const set = multi.get(nodeId);
    if (set && set.size > 1) label += ` · cycle ${cycle}`;
    return label;
  };
}

export function subDuration(s) {
  if (s && s.durationMs != null && Number.isFinite(Number(s.durationMs))) return Number(s.durationMs);
  const a = s && s.startedAt ? Date.parse(s.startedAt) : NaN;
  const b = s && s.finishedAt ? Date.parse(s.finishedAt) : NaN;
  return Number.isFinite(a) && Number.isFinite(b) && b >= a ? b - a : null;
}

export function subGroupStatus(list) {
  const arr = Array.isArray(list) ? list : [];
  if (arr.some((s) => s && (s.status === 'stopped' || s.status === 'error'))) return 'stop';
  if (arr.some((s) => s && s.status === 'running')) return 'run';
  return 'done';
}

export function subRowStatus(status) {
  if (status === 'running') return 'run';
  if (status === 'stopped' || status === 'error') return 'stop';
  return 'done';
}

export const SUBS_STAT_TEXT = { run: 'running', done: 'done', stop: 'stopped' };

export function skillPillsHtml(skills) {
  const arr = Array.isArray(skills) ? skills : [];
  if (!arr.length) return '';
  const shown = arr.filter((t) => !/^overflow:/.test(String(t))).length;
  const pills = arr.map((raw) => {
    const tag = String(raw);
    const i = tag.indexOf(':');
    const kind = i >= 0 ? tag.slice(0, i) : 'skill';
    const rest = i >= 0 ? tag.slice(i + 1) : tag;
    if (kind === 'overflow') {
      const n = Number(rest);
      if (!Number.isFinite(n) || n <= 0) return '';
      const title = `Pill cap reached (${shown} shown): ${n} more skill${n === 1 ? '' : 's'}/tools were used`;
      return `<span class="skill-pill is-overflow" title="${escapeHtml(title)}">+${n} more</span>`;
    }
    if (kind === 'mcp') {
      const j = rest.indexOf(':');
      const [server, tool] = j >= 0 ? [rest.slice(0, j), rest.slice(j + 1)] : [rest, ''];
      const cls = tool ? 'skill-pill is-mcp is-mcp-tool' : 'skill-pill is-mcp';
      const text = tool ? `${server} · ${tool}` : server;
      return `<span class="${cls}" title="${escapeHtml(rest)}">${escapeHtml(text)}</span>`;
    }
    return `<span class="skill-pill is-skill">${escapeHtml(rest)}</span>`;
  }).join('');
  if (!pills) return '';
  return `<div class="subs-skills">${pills}</div>`;
}

export function agentTypePillHtml(type) {
  const t = type == null ? '' : String(type).trim();
  if (!t) return '';
  return `<span class="agent-type-pill">${escapeHtml(t)}</span>`;
}

const WORCA_SUB_PILL = Object.freeze({ 'night-decider': 'Away mode', 'auto-classify': 'Auto workflow', 'run-title': 'Run title' });
export const isWorcaSub = (s) => !!s && Object.hasOwn(WORCA_SUB_PILL, String(s.subagentType));
const kindFromLabel = (label) => (/\(([^)]+)\)\s*$/.exec(String(label || '')) || [])[1] || null;
const isCutReview = (s) => !!s && s.subagentType === 'night-decider' && s.costUsd == null;
export function subRowLabel(s) {
  if (s && s.subagentType === 'night-decider') return auxLabelForSubagent('night-decider', kindFromLabel(s.label));
  return (s && s.label) || (s && s.id) || '';
}
export const subTypePillHtml = (s) => agentTypePillHtml(s && (isWorcaSub(s) ? WORCA_SUB_PILL[s.subagentType] : s.subagentType));
export function subTokPillHtml(s) {
  if (!isCutReview(s) || !(Number(s.tokens) > 0)) return '';
  const n = Number(s.tokens);
  return `<span class="sub-model-pill sub-tok-pill">${n >= 1000 ? `${(n / 1000).toFixed(1)}k` : n} tok</span>`;
}
export function subCostCellHtml(s) {
  if (s && s.costUsd != null) return escapeHtml(fmtUsd4(s.costUsd));
  return isCutReview(s) ? '—' : '';
}
export function agentGroupStatus(list, stepStatus, fallback) {
  const own = list.filter((s) => !isWorcaSub(s));
  if (own.length) return subGroupStatus(own);
  return stepStatus || (list.length ? 'done' : fallback);
}

export function subModelPillHtml(model) {
  const m = model == null ? '' : String(model).trim();
  if (!m) return '';
  return `<span class="sub-model-pill">${escapeHtml(m)}</span>`;
}

export function graphifyCountPillHtml(n) {
  const c = Number(n);
  if (!Number.isFinite(c) || c <= 0) return '';
  return `<span class="graphify-pill">graphify ×${c}</span>`;
}
