// ui/public/run-page/agent-groups.mjs — what the Agents tab of a run page knows about a run's agents: one group per
// execution of a main agent with its sub-agents, the group's name, status, skills and graphify count, and the pills and
// words of a row. The saved page and the live page draw from the same answers. Pure: no state, no DOM.
import { isGraphManifest } from '../graph/run-decor.mjs';
import { auxLabelForSubagent } from '../../../src/shared/cost/breakdown.mjs';
import { fmtUsd4 } from '../../../src/shared/format.mjs';
import { escapeHtml } from '../../../src/shared/html.mjs';

// Pick the manifest to render. A v2 run always carries one; a run with no
// manifest at all (pre-stepper history) renders NOTHING rather than the v1
// default seven, which died with the v1 engine.
const EMPTY_MANIFEST = { steps: [], feedbacks: [] };
export function manifestFor(stepper) {
  if (stepper && Array.isArray(stepper.steps) && stepper.steps.length) return stepper;
  return EMPTY_MANIFEST;
}

// nodeId -> display label for the tree step headers. Takes a raw stepper and
// normalizes via manifestFor ONCE (callers pass r.stepper / data.state.stepper,
// not a pre-normalized manifest — avoids a redundant double manifestFor). Falls
// back to the raw id for unknown nodes.
export function nodeLabelLookup(stepper) {
  // v2 (graph) manifests carry their labels on graph.nodes: read the graph, not
  // the v1 cells such a manifest also exposes.
  if (isGraphManifest(stepper)) {
    const g = {};
    for (const n of stepper.graph.nodes) { if (n && n.id) g[n.id] = n.label || n.id; }
    // The bookend cells (preflight/done) are NOT in graph.nodes, and a sub-agent group can be keyed by one
    // (Auto's classifier rows sit under `preflight`) — without this the head would read the raw id.
    for (const cell of Array.isArray(stepper.steps) ? stepper.steps : []) for (const n of cell.nodes || []) if (n && n.id && !g[n.id]) g[n.id] = n.label || n.id;
    return (id) => g[id] || id;
  }
  const m = manifestFor(stepper);
  const map = {};
  m.steps.forEach((cell) => cell.nodes.forEach((n) => { map[n.id] = n.label || n.id; }));
  return (id) => map[id] || id;
}

// Group key separator for (nodeId, cycle) dropdown groups. | never occurs
// in a nodeId (alphanumerics + underscore) or an integer, so split is unambiguous.
export const CYCLE_KEY_SEP = '|';

/** v2 execution ids are `x:<nodeId>:<ordinal>[:<taskId>]` (spec §5.3). v1 step
 *  keys (`plan#2`, `1:n_plan`) and v1 sub-agent stepKeys never start with `x:`,
 *  so the prefix is the ONE discriminator between the two engines' records. */
const EXEC_ID_RE = /^x:/;

/** The execution a record is attributed to: an explicit executionId, else a v2
 *  stepKey (the harness stamps stepKey = executionId on v2 rows — `subagent`,
 *  `stepskills` and `stepgraphify` payloads carry stepKey, never executionId),
 *  else null (a v1 record). */
export function execIdOf(rec) {
  if (rec && rec.executionId) return rec.executionId;
  const k = rec && rec.stepKey;
  return typeof k === 'string' && EXEC_ID_RE.test(k) ? k : null;
}

/** The ONE group key for a node's execution: `nodeId|executionId` on v2 rows,
 *  `nodeId|cycle` on v1 rows. `|` occurs in neither half, so split() is exact. */
export function execKey(nodeId, executionId, cycle) {
  return `${nodeId}${CYCLE_KEY_SEP}${executionId || (cycle ?? 0)}`;
}

// {`${nodeId}|${cycle}`: Array<sub>} — the sub-agents of each node, split per
// cycle so refine/review loops show one dropdown group per cycle (records carry
// `cycle`). Insertion order = encounter order (already (started_at,id)-sorted from
// the DB / push order live). Skips records with no nodeId.
export function subsByNodeCycleArrays(subAgents) {
  const out = {};
  for (const s of Array.isArray(subAgents) ? subAgents : []) {
    if (!s || s.nodeId == null) continue;
    const key = execKey(s.nodeId, execIdOf(s), s.cycle);
    (out[key] ||= []).push(s);
  }
  return out;
}

// Set of manifest node ids that are real agents (cell kind 'agents') — EXCLUDES the
// preflight/done bookends so they never appear as Agents-dropdown groups. Driven by
// the run's stepper (manifestFor answers an EMPTY manifest when absent).
export function agentNodeIdSet(stepper) {
  // v2: agent nodes only — flow nodes (task/or/end…) DO write ledger rows but
  // are never Agents-dropdown groups.
  if (isGraphManifest(stepper)) return new Set(stepper.graph.nodes.filter((n) => n && n.kind === 'agent').map((n) => n.id));
  const m = manifestFor(stepper);
  const set = new Set();
  m.steps.forEach((cell) => {
    if (cell && cell.kind === 'agents') (cell.nodes || []).forEach((n) => set.add(n.id));
  });
  return set;
}

// Ordered {`${nodeId}|${cycle}`: Array<sub>} for the Agents dropdown: ONE group per
// MAIN agent that RAN — derived from state.steps[] filtered to manifest 'agents' nodes,
// in step order — each carrying its sub-agent rows (subsByNodeCycleArrays) or [] when it
// spawned none. This is what makes the dropdown list every main agent (incl. graphify/
// skill-only ones), not just spawners. Any sub-agent group with no matching step row is
// appended last (defensive) so existing sub rows are never dropped.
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

// Main-agent step status -> group header status ('run' | 'done' | 'stop'). A step written by
// the orchestrator's _execStep carries 'start' | 'done' | 'error' | 'stopped' |
// 'paused'. Map 'done' -> done, the halts 'stopped'/'error' -> stop, and treat 'start' and the
// transient 'paused' as in-flight 'run'.
function stepGroupStatus(status) {
  if (status === 'done') return 'done';
  if (status === 'stopped' || status === 'error') return 'stop';
  return 'run'; // 'start' (running) and 'paused' both read as in-flight
}

// {`${nodeId}|${cycle}`: 'run'|'done'|'stop'} for MAIN-agent steps (filtered to 'agents'
// nodes). Used to colour a group header when that agent spawned NO sub-agents (an empty
// group has no rows for subGroupStatus to roll up).
export function stepStatusByKey(steps, stepper) {
  const agentIds = agentNodeIdSet(stepper);
  const out = {};
  for (const st of Array.isArray(steps) ? steps : []) {
    if (!st || st.nodeId == null || !agentIds.has(st.nodeId)) continue;
    out[execKey(st.nodeId, st.executionId, st.cycle)] = stepGroupStatus(st.status);
  }
  return out;
}

// {`${nodeId}|${cycle}`: string[]} of MAIN-agent skills, from state.steps[]. Keys
// by the SAME nodeId|cycle composite as subsByNodeCycleArrays (cycle ?? 0) so the
// Agents tab looks up a group's header skills by its group key. NOTE: this is
// NOT costByNode's keying — costByNode buckets by stepBucketKey (nodeId alone),
// which would NOT match the group key. Use the composite below.
export function stepSkillsFromSteps(steps) {
  const out = {};
  for (const st of Array.isArray(steps) ? steps : []) {
    if (!st || st.nodeId == null || !Array.isArray(st.skills) || !st.skills.length) continue;
    out[execKey(st.nodeId, st.executionId, st.cycle)] = st.skills;
  }
  return out;
}

// {`${nodeId}|${cycle}`: number} of MAIN-agent graphify-use counts, from state.steps[].
// Same composite keying as stepSkillsFromSteps, so the Agents tab looks up a group's
// header badge by its group key. Steps with no graphify use are omitted (no badge).
export function stepGraphifyFromSteps(steps) {
  const out = {};
  for (const st of Array.isArray(steps) ? steps : []) {
    if (!st || st.nodeId == null || !(st.graphifyCount > 0)) continue;
    out[execKey(st.nodeId, st.executionId, st.cycle)] = st.graphifyCount;
  }
  return out;
}

// Map<nodeId, Set<cycle>> — distinct cycles each node spawned sub-agents in.
// Drives whether a group header gets a "· cycle N" suffix. Record-driven: the
// suffix appears when a node actually has sub-agents across >1 cycle, independent
// of any manifest `cycles` flag.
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

// Composite-key (nodeId|cycle) -> display label. Resolves the node label by
// nodeId, then by uiPhase (id-agnostic fallback when the real stepper is absent),
// then the raw id. Appends "· cycle N" only when that node spans >1 cycle (so
// single-cycle steps like Plan render exactly as before).
// Map<nodeId, Set<cycle>> from composite `nodeId|cycle` keys (the rendered group set).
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
  // v2 groups are named from the ledger row the key's tail (an executionId)
  // points at: `<label> #<ordinal>`, plus ` · <title>` for a task slice. Rows
  // are matched by executionId ONLY (a v1 row's key is a phase name).
  const byExec = new Map((Array.isArray(steps) ? steps : []).filter((s) => s && s.executionId)
    .map((s) => [s.executionId, s]));
  const byId = nodeLabelLookup(stepper);              // nodeId -> label (raw id fallback)
  const m = manifestFor(stepper);
  const phaseToLabel = {};                            // uiPhase -> label
  m.steps.forEach((cell) => cell.nodes.forEach((n) => { if (n.uiPhase) phaseToLabel[n.uiPhase] = n.label || n.uiPhase; }));
  const idToPhase = {};                               // nodeId -> uiPhase (from records)
  for (const s of Array.isArray(subAgents) ? subAgents : []) {
    if (s && s.nodeId != null && s.uiPhase != null) idToPhase[s.nodeId] = s.uiPhase;
  }
  // Cycle-suffix multiplicity over the RENDERED group set when provided (so a node shown
  // across >1 cycle gets "· cycle N" even on cycles that spawned no sub-agents); falls
  // back to sub-agent-derived cycles for legacy 2-arg callers.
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

// One sub-agent's wall time. `durationMs` is authoritative when the orchestrator
// recorded it; everything else on a sub-agent row except id/status/skills may be
// null (listSubAgents in runs/run-parts.mjs), so fall back to the timestamp pair
// and give up rather than render a negative or NaN span.
export function subDuration(s) {
  if (s && s.durationMs != null && Number.isFinite(Number(s.durationMs))) return Number(s.durationMs);
  const a = s && s.startedAt ? Date.parse(s.startedAt) : NaN;
  const b = s && s.finishedAt ? Date.parse(s.finishedAt) : NaN;
  return Number.isFinite(a) && Number.isFinite(b) && b >= a ? b - a : null;
}

// Group rollup for a step's sub-agents: anyStop (stop|error) -> 'stop',
// else anyRun -> 'run', else 'done'. Drives the .subs-stat / .dot colour.
export function subGroupStatus(list) {
  const arr = Array.isArray(list) ? list : [];
  if (arr.some((s) => s && (s.status === 'stopped' || s.status === 'error'))) return 'stop';
  if (arr.some((s) => s && s.status === 'running')) return 'run';
  return 'done';
}

// Per-sub-agent row status -> the mono badge / .led class. running -> run (lit),
// stopped|error -> stop, else done.
export function subRowStatus(status) {
  if (status === 'running') return 'run';
  if (status === 'stopped' || status === 'error') return 'stop';
  return 'done';
}

export const SUBS_STAT_TEXT = { run: 'running', done: 'done', stop: 'stopped' };

// Flex-wrap pill row for kind-tagged labels; '' when empty. The .subs-skills
// container wraps (CSS) so pills reflow as the window shrinks. THREE label kinds
// (§7.4), all of them opaque strings from the orchestrator's capture:
//   skill:<slug>                 -> blue label pill
//   mcp:<server>:<tool>          -> green tool pill, "<server> · <tool>"
//   mcp:<server>                 -> green server pill (the legacy two-part shape)
//   overflow:<n>                 -> §7.1's muted "+N more" pill, ALWAYS last
// The sentinel's position is guaranteed by mergeSkills, so the renderer never
// re-sorts. The cap in its tooltip is DERIVED from the labels actually rendered
// (that count IS the cap when the sentinel is present), so it cannot drift out of
// sync with the orchestrator's SKILLS_MAX.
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
      if (!Number.isFinite(n) || n <= 0) return '';   // a malformed sentinel renders nothing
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
  if (!pills) return '';                              // no renderable pill -> no empty row
  return `<div class="subs-skills">${pills}</div>`;
}

// Single neutral pill showing a sub-agent's raw subagent_type (e.g. 'general-purpose',
// 'Explore', 'worca-cc-planner'); '' when absent so untyped rows render no pill.
export function agentTypePillHtml(type) {
  const t = type == null ? '' : String(type).trim();
  if (!t) return '';
  return `<span class="agent-type-pill">${escapeHtml(t)}</span>`;
}

// worca's own AI calls during a run, by stored subagent_type -> the type pill they wear. Stored labels
// and types are frozen (an old Away mode row says "Night decider (clarify)"), so the tab maps them here.
const WORCA_SUB_PILL = Object.freeze({ 'night-decider': 'Away mode', 'auto-classify': 'Auto workflow', 'run-title': 'Run title' });
export const isWorcaSub = (s) => !!s && Object.hasOwn(WORCA_SUB_PILL, String(s.subagentType));
const kindFromLabel = (label) => (/\(([^)]+)\)\s*$/.exec(String(label || '')) || [])[1] || null;
/** An Away mode review that ended before its result frame: it booked no cost (its lower bound is on
 *  the step and the answer, never on the row). */
const isCutReview = (s) => !!s && s.subagentType === 'night-decider' && s.costUsd == null;
/** A sub-agent row's label. Only the Away mode review is relabelled (its kind in parentheses survives);
 *  every other row, Auto workflow's "(round N)" included, keeps its own stored label. */
export function subRowLabel(s) {
  if (s && s.subagentType === 'night-decider') return auxLabelForSubagent('night-decider', kindFromLabel(s.label));
  return (s && s.label) || (s && s.id) || '';
}
/** The type pill: worca's own calls by name, every other row its raw subagent_type. */
export const subTypePillHtml = (s) => agentTypePillHtml(s && (isWorcaSub(s) ? WORCA_SUB_PILL[s.subagentType] : s.subagentType));
/** A stopped review's tokens beside its cost cell. Every other row keeps today's pills. */
export function subTokPillHtml(s) {
  if (!isCutReview(s) || !(Number(s.tokens) > 0)) return '';
  const n = Number(s.tokens);
  return `<span class="sub-model-pill sub-tok-pill">${n >= 1000 ? `${(n / 1000).toFixed(1)}k` : n} tok</span>`;
}
/** The cost cell: the row's cost; '—' for a stopped review (never a blank that reads as free); blank
 *  for every other cost-less row, as before. */
export function subCostCellHtml(s) {
  if (s && s.costUsd != null) return escapeHtml(fmtUsd4(s.costUsd));
  return isCutReview(s) ? '—' : '';
}
/** An Agents group's status. worca's own rows are not the step's sub-agents: a review the user's answer cut
 *  short is `stopped` by design and must never paint the step stopped (or done while it still runs). With
 *  no rows of its own the step's status decides, then `fallback` (History 'done', a live run 'run'). */
export function agentGroupStatus(list, stepStatus, fallback) {
  const own = list.filter((s) => !isWorcaSub(s));
  if (own.length) return subGroupStatus(own);
  return stepStatus || (list.length ? 'done' : fallback);
}

// The model a sub-agent actually ran on (sub_agents.run_model): the alias its Task
// call asked for, else the model it inherited from its parent node. '' for a
// pre-v25 row, which recorded nothing — an old run must not paint a guess.
export function subModelPillHtml(model) {
  const m = model == null ? '' : String(model).trim();
  if (!m) return '';
  return `<span class="sub-model-pill">${escapeHtml(m)}</span>`;
}

// Neutral count badge for how many times an agent / sub-agent invoked the graphify
// CLI; '' when the count is absent or 0 so only real users render a badge. The count
// is a number (not user text), so no escaping is needed.
export function graphifyCountPillHtml(n) {
  const c = Number(n);
  if (!Number.isFinite(c) || c <= 0) return '';
  return `<span class="graphify-pill">graphify ×${c}</span>`;
}
