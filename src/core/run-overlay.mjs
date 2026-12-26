import { checkShapeModels } from './auto/classify.mjs';
import { runsOn, harnessesLabel, pickEffortsOn } from '../shared/connections.mjs';
import { engineLabel, MODEL_ENGINE_NAMES } from '../shared/engine-switch.mjs';
import { subagentModelIssue } from './model-env.mjs';
import { roleReviewOf, ROLE_KEY_RE } from '../shared/graph/role-review-step.mjs';
import { cleanPick } from '../shared/graph/role-slots.mjs';
import { capabilitiesOf } from '../shared/workflow-capabilities.mjs';

export const OVERLAY_KEYS = Object.freeze(['model', 'effort', 'fanOut', 'askQuestions', 'subagentModel', 'engine']);
export const OVERLAY_MAX_NODES = 64;
export const OVERLAY_MAX_CYCLES = 100;
export const OVERLAY_MAX_ROLES = 12;

const idText = (id) => JSON.stringify(String(id).slice(0, 64));
const idPath = (id) => String(id).slice(0, 64);

export const OVERLAY_ERRORS = Object.freeze({
  shape: 'overlay must be an object: { nodes: { <nodeId>: { model, effort, … } } }',
  extra: (keys) => `overlay takes nodes and wires only (got ${keys.map(idText).join(', ')})`,
  nodes: (what) => `${what} must be an object keyed by node id`,
  tooMany: (what) => `${what} names more than ${OVERLAY_MAX_NODES} nodes`,
  entry: (what, id) => `${what}.${idPath(id)} must be an object`,
  key: (what, id, k) => `${what}.${idPath(id)}: unknown key ${idText(k)}`,
  keys: (what, id, keys) => `${what}.${idPath(id)} takes only ${keys.join(', ')}`,
  model: (id) => `node ${idText(id)}: model must be a catalog model id`,
  effort: (id) => `node ${idText(id)}: effort must be a string naming one of the model's efforts`,
  flag: (id, k) => `node ${idText(id)}: ${k} must be true or false`,
  subagent: (id, issue) => `node ${idText(id)}: ${issue}`,
  reason: (id) => `node ${idText(id)}: reason must be a string`,
  notAgent: (id, wfId) => `node ${idText(id)} is not an agent node of workflow ${wfId}`,
  foreign: (id, m, engine) => `node ${idText(id)}: ${m.id} runs on ${harnessesLabel(m)}, not on ${engineLabel(engine)}; pick a model this run's engine runs`,
  engineType: (id) => `node ${idText(id)}: engine must be a string naming a harness`,
  unknownEngine: (id, e) => `node ${idText(id)}: unknown harness ${JSON.stringify(String(e).slice(0, 32))}`,
  engineAlone: (id) => `node ${idText(id)}: engine needs a model beside it`,
  foreignPin: (id, m, engine) => `node ${idText(id)}: ${m.id} runs on ${harnessesLabel(m)}, not on ${engineLabel(engine)}; pick a model that harness runs`,
  roleEngine: (what, id, k, e) => `${what}.${idPath(id)}.roles.${idPath(k)}: unknown harness ${JSON.stringify(String(e).slice(0, 32))}`,
  auto: 'overlay needs a saved workflow; Auto picks its agents and their models when the run starts',
  scan: 'the workspace scan picks its own models; it takes no overlay',
  wires: 'overlay.wires must be an object keyed by wire id',
  wireEntry: (id) => `overlay.wires.${idPath(id)} must be an object`,
  wireKey: (id, k) => `overlay.wires.${idPath(id)}: unknown key ${idText(k)}`,
  cycles: (id) => `overlay.wires.${idPath(id)}: maxCycles must be a whole number from 1 to ${OVERLAY_MAX_CYCLES}`,
  notWire: (id, wfId) => `wire ${idText(id)} is not a wire of workflow ${wfId}`,
  roles: (what, id) => `${what}.${idPath(id)}.roles must be an object keyed by role`,
  tooManyRoles: (what, id) => `${what}.${idPath(id)}.roles names more than ${OVERLAY_MAX_ROLES} roles`,
  roleKey: (what, id, k) => `${what}.${idPath(id)}.roles: role key ${idText(k)} must be 1–24 lowercase letters`,
  roleEntry: (what, id, k) => `${what}.${idPath(id)}.roles.${idPath(k)} must be an object`,
  roleField: (what, id, k, f) => `${what}.${idPath(id)}.roles.${idPath(k)}: unknown key ${idText(f)}`,
  roleModel: (what, id, k) => `${what}.${idPath(id)}.roles.${idPath(k)}: model must be a string of at most 200 characters`,
  roleEffort: (what, id, k) => `${what}.${idPath(id)}.roles.${idPath(k)}: effort must be a string of at most 32 characters`,
  noRoleReview: (id) => `node ${idPath(id)} has no role review; roles are not allowed`,
  undeclaredRole: (id, k) => `node ${idPath(id)} declares no role '${idPath(k)}'`,
});

function fail(errors) { return { error: errors.join('; '), errors }; }

function parseRolePicks(raw, what, id, errors) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) { errors.push(OVERLAY_ERRORS.roles(what, id)); return null; }
  const keys = Object.keys(raw);
  if (keys.length > OVERLAY_MAX_ROLES) { errors.push(OVERLAY_ERRORS.tooManyRoles(what, id)); return null; }
  const out = new Map();
  for (const k of keys) {
    if (!ROLE_KEY_RE.test(k)) { errors.push(OVERLAY_ERRORS.roleKey(what, id, k)); continue; }
    const sel = raw[k];
    if (!sel || typeof sel !== 'object' || Array.isArray(sel)) { errors.push(OVERLAY_ERRORS.roleEntry(what, id, k)); continue; }
    const extra = Object.keys(sel).filter((f) => f !== 'model' && f !== 'effort' && f !== 'engine');
    if (extra.length) { errors.push(OVERLAY_ERRORS.roleField(what, id, k, extra[0])); continue; }
    if (sel.model !== undefined) {
      if (typeof sel.model !== 'string' || sel.model.length > 200) { errors.push(OVERLAY_ERRORS.roleModel(what, id, k)); continue; }
    }
    if (sel.effort !== undefined) {
      if (typeof sel.effort !== 'string' || sel.effort.length > 32) { errors.push(OVERLAY_ERRORS.roleEffort(what, id, k)); continue; }
    }
    if (sel.engine !== undefined && sel.engine !== '' && !MODEL_ENGINE_NAMES.includes(sel.engine)) { errors.push(OVERLAY_ERRORS.roleEngine(what, id, k, sel.engine)); continue; }
    const pick = cleanPick(sel);
    if (pick) out.set(k, pick);
  }
  return out.size ? Object.fromEntries(out) : null;
}

export function parseOverlayNodes(raw, { what = 'overlay.nodes', keys = OVERLAY_KEYS } = {}) {
  const allowRoles = keys === OVERLAY_KEYS;
  if (raw === undefined || raw === null) return { nodes: null };
  if (typeof raw !== 'object' || Array.isArray(raw)) return fail([OVERLAY_ERRORS.nodes(what)]);
  const ids = Object.keys(raw);
  if (ids.length > OVERLAY_MAX_NODES) return fail([OVERLAY_ERRORS.tooMany(what)]);
  const errors = [];
  const out = new Map();
  for (const id of ids) {
    const sel = raw[id];
    if (!sel || typeof sel !== 'object' || Array.isArray(sel)) { errors.push(OVERLAY_ERRORS.entry(what, id)); continue; }
    const entry = {};
    const ks = Object.keys(sel);
    // Why: A body can carry millions of keys: one error for each could fill the server's memory.
    if (ks.length > keys.length + (allowRoles ? 1 : 0)) { errors.push(OVERLAY_ERRORS.keys(what, id, keys)); continue; }
    for (const k of ks) {
      const v = sel[k];
      if (k === 'roles' && allowRoles) {
        const roles = parseRolePicks(v, what, id, errors);
        if (roles) entry.roles = roles;
      } else if (!keys.includes(k)) errors.push(OVERLAY_ERRORS.key(what, id, k));
      else if (k === 'model') {
        if (typeof v !== 'string' || !v.trim() || v.length > 200) errors.push(OVERLAY_ERRORS.model(id)); else entry.model = v.trim();
      } else if (k === 'effort') {
        if (typeof v !== 'string' || v.length > 32) errors.push(OVERLAY_ERRORS.effort(id)); else if (v.trim()) entry.effort = v.trim();
      } else if (k === 'fanOut' || k === 'askQuestions') {
        if (typeof v !== 'boolean') errors.push(OVERLAY_ERRORS.flag(id, k)); else entry[k] = v;
      } else if (k === 'subagentModel') {
        if (typeof v !== 'string') errors.push(OVERLAY_ERRORS.subagent(id, 'subagentModel must be a string'));
        else if (subagentModelIssue(v)) errors.push(OVERLAY_ERRORS.subagent(id, subagentModelIssue(v.length > 64 ? `${v.slice(0, 64)}…` : v)));
        else if (v) entry.subagentModel = v;
      } else if (k === 'engine') {
        if (typeof v !== 'string') errors.push(OVERLAY_ERRORS.engineType(id));
        else if (v && !MODEL_ENGINE_NAMES.includes(v)) errors.push(OVERLAY_ERRORS.unknownEngine(id, v));
        else if (v) entry.engine = v;
      } else if (k === 'reason') {
        if (typeof v !== 'string') errors.push(OVERLAY_ERRORS.reason(id)); else entry.reason = v;
      }
    }
    out.set(id, entry);
  }
  if (errors.length) return fail(errors);
  return { nodes: out.size ? Object.fromEntries(out) : null };
}

export function parseOverlayWires(raw) {
  if (raw === undefined || raw === null) return { wires: null };
  if (typeof raw !== 'object' || Array.isArray(raw)) return fail([OVERLAY_ERRORS.wires]);
  const ids = Object.keys(raw);
  if (ids.length > OVERLAY_MAX_NODES) return fail([OVERLAY_ERRORS.tooMany('overlay.wires')]);
  const errors = [];
  const out = new Map();
  for (const id of ids) {
    const e = raw[id];
    if (!e || typeof e !== 'object' || Array.isArray(e)) { errors.push(OVERLAY_ERRORS.wireEntry(id)); continue; }
    const extra = Object.keys(e).filter((k) => k !== 'maxCycles');
    if (extra.length) { errors.push(OVERLAY_ERRORS.wireKey(id, extra[0])); continue; }
    if (!Number.isInteger(e.maxCycles) || e.maxCycles < 1 || e.maxCycles > OVERLAY_MAX_CYCLES) { errors.push(OVERLAY_ERRORS.cycles(id)); continue; }
    out.set(id, { maxCycles: e.maxCycles });
  }
  if (errors.length) return fail(errors);
  return { wires: out.size ? Object.fromEntries(out) : null };
}

export function parseRunOverlay(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { error: OVERLAY_ERRORS.shape };
  const extra = Object.keys(raw).filter((k) => k !== 'nodes' && k !== 'wires');
  if (extra.length) return { error: OVERLAY_ERRORS.extra(extra) };
  const n = parseOverlayNodes(raw.nodes, { what: 'overlay.nodes' });
  if (n.error) return { error: n.error };
  const w = parseOverlayWires(raw.wires);
  if (w.error) return { error: w.error };
  const overlay = { ...(n.nodes ? { nodes: n.nodes } : {}), ...(w.wires ? { wires: w.wires } : {}) };
  return { overlay: Object.keys(overlay).length ? overlay : null };
}

export function overlayWorkflowRefusal(workflow, { scan = false } = {}) {
  if (!workflow || workflow.auto === true || capabilitiesOf(workflow.id).decidesTopology) return OVERLAY_ERRORS.auto;
  if (scan) return OVERLAY_ERRORS.scan;
  return null;
}

export function overlayStepModels(manifest) {
  const picks = manifest && manifest.runOverlay && typeof manifest.runOverlay.nodes === 'object' ? manifest.runOverlay.nodes : null;
  const cells = manifest && manifest.graph && Array.isArray(manifest.graph.nodes) ? manifest.graph.nodes : [];
  if (!picks) return [];
  const out = [];
  for (const n of cells) {
    if (!n || n.kind !== 'agent' || typeof n.id !== 'string' || !Object.hasOwn(picks, n.id)) continue;
    const pick = picks[n.id] && typeof picks[n.id].model === 'string' ? picks[n.id].model : '';
    if (pick && typeof n.model === 'string' && n.model.toLowerCase() === pick.toLowerCase()) out.push({ role: n.key || n.id, model: n.model });
    const spec = n.roles && typeof n.roles === 'object' ? roleReviewOf(n.config) : null;
    for (const role of spec ? spec.roles : []) {
      const r = Object.hasOwn(n.roles, role.key) ? n.roles[role.key] : null;
      if (r && r.source === 'run' && typeof r.model === 'string' && r.model) out.push({ role: `${n.key || n.id} · ${role.label}`, model: r.model });
    }
  }
  return out;
}

export function checkRunOverlay(nodes, { workflow = null, models = [], engine = 'claude', requireModel = false, wires = null } = {}) {
  const errors = [];
  const wfId = workflow && typeof workflow.id === 'string' ? workflow.id : '(unknown)';
  const agents = new Map((Array.isArray(workflow?.nodes) ? workflow.nodes : [])
    .filter((n) => n && n.kind === 'agent' && typeof n.id === 'string').map((n) => [n.id, n]));
  const agentIds = new Set(agents.keys());
  const out = new Map();
  const stages = [];
  const rolePicks = [];
  for (const [id, sel] of Object.entries(nodes && typeof nodes === 'object' ? nodes : {})) {
    if (!agentIds.has(id)) { errors.push(OVERLAY_ERRORS.notAgent(id, wfId)); continue; }
    const { reason: _reason, roles, ...tunables } = sel && typeof sel === 'object' ? sel : {};
    if (roles !== undefined) {
      const spec = roleReviewOf(agents.get(id).config);
      if (!spec) { errors.push(OVERLAY_ERRORS.noRoleReview(id)); continue; }
      const declared = new Set(spec.roles.map((r) => r.key));
      const bad = Object.keys(roles || {}).filter((k) => !declared.has(k));
      if (bad.length) { for (const k of bad) errors.push(OVERLAY_ERRORS.undeclaredRole(id, k)); continue; }
      for (const [k, pick] of Object.entries(roles || {})) rolePicks.push({ id, key: k, tunables: { ...pick } });
    }
    if (tunables.model !== undefined && typeof tunables.model !== 'string') { errors.push(OVERLAY_ERRORS.model(id)); continue; }
    if (tunables.effort !== undefined && typeof tunables.effort !== 'string') { errors.push(OVERLAY_ERRORS.effort(id)); continue; }
    if (tunables.effort === '') delete tunables.effort;
    if (tunables.engine !== undefined && tunables.model === undefined) { errors.push(OVERLAY_ERRORS.engineAlone(id)); continue; }
    out.set(id, tunables);
    stages.push({ id, tunables });
  }
  if (requireModel) for (const id of agentIds) if (!out.has(id)) stages.push({ id, tunables: {} });
  const catalog = Array.isArray(models) ? models.filter((m) => m && typeof m.id === 'string') : [];
  const byHarness = (list) => {
    const groups = new Map([['', []]]);
    for (const st of list) {
      const h = st.tunables.engine || '';
      if (!groups.has(h)) groups.set(h, []);
      groups.get(h).push(st);
    }
    return groups;
  };
  const shapeIssues = (list, opts = {}) => {
    for (const [h, group] of byHarness(list)) {
      if (h && !group.length) continue;
      const cat = h ? catalog.map((m) => ({ ...m, efforts: pickEffortsOn(m, h) })) : catalog;
      for (const issue of checkShapeModels({ stages: group }, cat, h ? {} : opts)) errors.push(issue.message.replace(/^stage /, 'node '));
    }
  };
  shapeIssues(stages, { requireModel });
  const roleStages = rolePicks.map((p) => ({ id: `${p.id}.roles.${p.key}`, tunables: p.tunables }));
  shapeIssues(roleStages);
  const byId = new Map(catalog.map((m) => [m.id.toLowerCase(), m]));
  const run = engine || 'claude';
  const runsHere = (id, m, t) => {
    if (!m) return;
    if (t.engine) { if (!runsOn(m, t.engine)) errors.push(OVERLAY_ERRORS.foreignPin(id, m, t.engine)); }
    else if (!runsOn(m, run)) errors.push(OVERLAY_ERRORS.foreign(id, m, run));
  };
  for (const [id, t] of out) {
    if (t.model === undefined) continue;
    runsHere(id, byId.get(t.model.toLowerCase()), t);
    if (t.effort === undefined) t.effort = '';
  }
  for (const p of rolePicks) {
    const m = p.tunables.model === undefined ? null : byId.get(p.tunables.model.toLowerCase());
    runsHere(`${p.id}.roles.${p.key}`, m, p.tunables);
    if (!out.has(p.id)) out.set(p.id, {});
    const t = out.get(p.id);
    t.roles = { ...(t.roles || {}), [p.key]: p.tunables };
  }
  const wireIds = new Set((Array.isArray(workflow?.wires) ? workflow.wires : []).map((w) => w && w.id).filter(Boolean));
  const outWires = {};
  for (const [id, w] of Object.entries(wires && typeof wires === 'object' ? wires : {})) {
    if (!wireIds.has(id)) { errors.push(OVERLAY_ERRORS.notWire(id, wfId)); continue; }
    outWires[id] = { maxCycles: w.maxCycles };
  }
  return { nodes: Object.fromEntries(out), wires: outWires, errors };
}
