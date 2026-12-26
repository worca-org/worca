import { modelRolesSetting } from './settings.mjs';
import { MODEL_ENGINES } from './model-env.mjs';
import { effortOn } from '../shared/connections.mjs';
import { MODEL_ROLES, ROLE_LABELS, SLOT_ROLES, roleOf, roleOfJob, jobSlot, isCliDecides } from '../shared/model-roles.mjs';
import { jobRow, jobRole } from '../shared/model-jobs.mjs';
import { engineLabel } from '../shared/engine-switch.mjs';
import { roleDefaultFor, ROLE_DEFAULT_HARNESSES } from './role-defaults.mjs';
import { jobSlotPair, slotCatalogChecked } from './settings-cascade.mjs';

export { MODEL_ROLES, ROLE_LABELS, SLOT_ROLES, roleOf, roleOfJob, jobSlot };

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);

let roleOwnerReader = null;
export function setRoleModelOwnerReader(fn) { roleOwnerReader = typeof fn === 'function' ? fn : null; }
let roleCatalogReader = null;
export function setRoleCatalogReader(fn) { roleCatalogReader = typeof fn === 'function' ? fn : null; }
let authReader = null;
export function setRoleAuthReader(fn) { authReader = typeof fn === 'function' ? fn : null; }
const readAuth = () => { try { return authReader?.() ?? 'unknown'; } catch { return 'unknown'; } };
export const roleAuthState = () => readAuth();

export function resolveRoleModel(engine, role, { roles = modelRolesSetting(), owners = roleOwnerReader } = {}) {
  if (!MODEL_ENGINES.includes(engine) || !MODEL_ROLES.includes(role)) return null;
  const forEngine = isObj(roles) ? roles[engine] : null;
  const pick = isObj(forEngine) ? forEngine[role] : null;
  const model = isObj(pick) && typeof pick.model === 'string' ? pick.model.trim() : '';
  if (!model) return null;
  if (owners) {
    let harnesses = null;
    try { harnesses = owners(model); } catch { harnesses = null; }
    if (!Array.isArray(harnesses) || !harnesses.includes(engine)) return null;
  }
  const effort = typeof pick.effort === 'string' && pick.effort ? (effortOn(pick.effort, engine) || undefined) : undefined;
  return { model, effort, role, source: 'role' };
}

export function resolveRolePick(engine, role, { roles = modelRolesSetting(), owners = roleOwnerReader, claudeAuth, floor = true } = {}) {
  if (!MODEL_ENGINES.includes(engine) || !MODEL_ROLES.includes(role)) return null;
  const forEngine = isObj(roles) ? roles[engine] : null;
  if (isCliDecides(isObj(forEngine) ? forEngine[role] : null)) return { kind: 'cli-decides', role, source: 'cli-decides' };
  const hit = resolveRoleModel(engine, role, { roles, owners });
  if (hit) return { kind: 'role', ...hit };
  if (!floor) return null;
  const dflt = roleDefaultFor(engine, role, { claudeAuth: claudeAuth ?? readAuth() });
  if (!dflt) return null;
  if (owners) {
    let harnesses = null;
    try { harnesses = owners(dflt.model); } catch { harnesses = null; }
    if (!Array.isArray(harnesses) || !harnesses.includes(engine)) return null;
  }
  return { kind: 'worca-default', ...dflt };
}

export function stepRolePick(engine, { key, name = '' } = {}, deps = {}) {
  return resolveRolePick(engine, roleOf(`steps.${key}`, { name }), deps);
}

let labelReader = null;
export function setRoleModelLabelReader(fn) { labelReader = typeof fn === 'function' ? fn : null; }
const labelOfModel = (id) => { try { return labelReader?.(id) || String(id ?? ''); } catch { return String(id ?? ''); } };

export const ROLE_UNSET_CODE = 'model-role-unset';
export class JobModelRefusal extends Error {
  constructor({ message, job = null, role = null, engine = null } = {}) {
    super(message);
    this.name = 'JobModelRefusal';
    this.code = ROLE_UNSET_CODE;
    this.status = 409;
    this.job = job;
    this.role = role;
    this.engine = engine;
  }
}
export function roleUnsetMessage({ job, role, engine = 'claude', reason = 'no-default-here', model = null } = {}) {
  const roleText = ROLE_LABELS[role] || role || 'model';
  const jobText = jobRow(job)?.label || job || 'This job';
  const tool = engineLabel(engine);
  const dfltId = model || roleDefaultFor(engine, role, { claudeAuth: 'signed-in' })?.model || null;
  const dflt = dfltId ? `Worca's default (${labelOfModel(dfltId)})` : "Worca's default";
  if (reason === 'not-ready') {
    return `${dfltId ? labelOfModel(dfltId) : jobText} (${roleText}) needs a sign-in, and no other ready model can do this. Sign in or set the ${roleText} role in Models › Jobs.`;
  }
  const why = reason === 'signed-out' ? `${tool} isn't signed in and ${dflt} needs it` : `${dflt} isn't in your model list`;
  return `Set the ${roleText} role in Models › Jobs: ${jobText} has no model, because ${why}. Or choose “Let ${tool} decide”.`;
}

const trimmed = (v) => (typeof v === 'string' ? v.trim() : '');
export function resolveJobModel(jobId, {
  engine = 'claude', scope = null, explicit = null, own, runModel = null, floor = null,
  roles = modelRolesSetting(), claudeAuth = readAuth(), owners = roleOwnerReader, inCatalog = roleCatalogReader,
} = {}) {
  const row = jobRow(jobId);
  if (!row) throw new TypeError(`unknown model job "${jobId}"`);
  const role = jobRole(engine, jobId);
  const dflt = row.effort;
  const eff = (e) => (typeof e === 'string' && e ? effortOn(e, engine) || undefined : undefined);
  const runs = (id) => {
    let h = null;
    try { h = owners ? owners(id) : null; } catch { h = null; }
    return !Array.isArray(h) || h.includes(engine);
  };
  let stale = null;
  const out = (model, effort, source, refusal = null) => ({ job: jobId, engine, role, model, effort, source, stale, refusal });
  const pick = trimmed(explicit?.model);
  if (pick) return out(pick, eff(explicit.effort) ?? dflt, 'explicit');
  const slotRead = own === undefined;
  const slot = slotRead ? (row.slot ? jobSlotPair(engine, row.slot, scope) : null) : own;
  let ownEff = row.borrowed ? undefined : eff(slot?.effort);
  const slotModel = trimmed(slot?.model);
  if (slotModel) {
    const carried = (id) => { try { return !inCatalog || !!inCatalog(id, engine); } catch { return true; } };
    // Why: A Chat pick the catalog lost goes on to its reader, else the chat runs on another model unasked.
    const ok = slotRead
      ? (row.slot === 'ask' || slotCatalogChecked(row.slot) || carried(slotModel))
      : runs(slotModel);
    if (ok) return out(slotModel, ownEff ?? dflt, 'slot');
    stale = slotModel; ownEff = undefined;
  }
  if (role === null) return out(null, ownEff ?? dflt, 'none');
  const hit = resolveRolePick(engine, role, { roles, owners, claudeAuth, floor: false });
  if (hit?.kind === 'cli-decides') return out(null, ownEff, 'cli-decides');
  if (hit?.kind === 'role') return out(hit.model, ownEff ?? hit.effort ?? dflt, 'role');
  const run = trimmed(runModel);
  if (run && runs(run)) return out(run, ownEff ?? dflt, 'run-model');
  const d = resolveRolePick(engine, role, { roles: {}, owners, claudeAuth, floor: true });
  if (d?.kind === 'worca-default') return out(d.model, ownEff ?? dflt, 'worca-default');
  if (ROLE_DEFAULT_HARNESSES.includes(engine)) {
    const reason = engine === 'claude' && claudeAuth === 'signed-out' ? 'signed-out' : 'no-default-here';
    const message = roleUnsetMessage({ job: jobId, role, engine, reason });
    return out(null, ownEff ?? dflt, 'none', { code: ROLE_UNSET_CODE, job: jobId, role, engine, message });
  }
  if (trimmed(floor)) return out(trimmed(floor), ownEff ?? dflt, 'engine-floor');
  return out(null, ownEff ?? dflt, 'tool-decides');
}

const lazyProjectRolesFor = async (engine, projectDir) => (await import('./config.mjs')).projectRolesFor(engine, projectDir);
const lazyClaudeAuthForRoles = async () => (await import('./config.mjs')).claudeAuthForRoles();
const lazyStoreDir = async (key) => {
  try { return (await import('./runs/run-rows.mjs')).readStoreMeta(key)?.path || null; } catch { return null; }
};

export async function modelForJob(jobId, ctx = {}) {
  const { scope = null, teamRoles, probeAuth, roles: given, claudeAuth: auth, ...rest } = ctx;
  const engine = rest.engine || 'claude';
  let roles = given;
  if (roles === undefined) {
    let projectDir = scope?.projectDir || null;
    if (!projectDir && scope?.projectKey && !scope?.workspace) projectDir = await lazyStoreDir(scope.projectKey);
    if (projectDir && !scope?.workspace) {
      try { roles = (await (teamRoles ?? lazyProjectRolesFor)(engine, projectDir))?.roles; } catch { roles = undefined; }
    }
    if (roles === undefined) roles = modelRolesSetting();
  }
  const claudeAuth = auth ?? readAuth();
  const run = (a) => resolveJobModel(jobId, { ...rest, engine, scope, roles, claudeAuth: a });
  const pick = run(claudeAuth);
  if (engine === 'claude' && claudeAuth === 'unknown' && (pick.source === 'worca-default' || pick.refusal)) {
    let probed = 'unknown';
    try { probed = (await (probeAuth ?? lazyClaudeAuthForRoles)()) || 'unknown'; } catch { probed = 'unknown'; }
    if (probed !== 'unknown') return run(probed);
  }
  return pick;
}

export async function requireJobModel(jobId, ctx = {}) {
  const pick = await modelForJob(jobId, ctx);
  if (pick.refusal) throw new JobModelRefusal(pick.refusal);
  return pick;
}

export function jobScanModels(stored, defaults, pick) {
  if (stored) return stored;
  return { ...defaults, scanModel: pick?.model ?? null, scanEffort: pick?.effort ?? defaults.scanEffort };
}

export function scanFallbackPicks(engine, deps = {}) {
  if (!engine || engine === 'claude') return [];
  const seams = {};
  for (const k of ['roles', 'claudeAuth', 'owners', 'inCatalog']) if (deps[k] !== undefined) seams[k] = deps[k];
  const r = resolveJobModel('workspaceScan', { engine, scope: { workspace: true }, ...seams });
  const source = { slot: 'engine-setting', role: 'role', 'worca-default': 'engine-default', 'cli-decides': 'role' }[r.source];
  if (!source) return [];
  if (!r.model && r.source !== 'cli-decides') return [];
  return [[source, { engine, scanModel: r.model || null, scanEffort: r.effort || null, agentModel: null, agentEffort: null }]];
}

export const NO_SOURCE_LINE = 'None of your sources offer it.';

export function upstreamKey(id) {
  return String(id ?? '').trim().toLowerCase()
    .replace(/^[a-z0-9._-]+\//, '')
    .replace(/\[1m\]$/, '')
    .replace(/-\d{8}$/, '')
    .replace(/\./g, '-');
}

const SOURCE_RANK = Object.freeze({ copilot: 1, openai: 2, anthropic: 2 });
const runsOnEngine = (r, engine) => (Array.isArray(r.harnesses) ? r.harnesses.includes(engine) : (r.engine || 'claude') === engine);
const ownRow = (r) => !r.custom || r.custom === 'global';

export function mapUpstreamModel(upstream, engine, { catalog = [], claudeAuth = 'unknown' } = {}) {
  const want = upstreamKey(upstream);
  let best = null;
  for (const r of Array.isArray(catalog) ? catalog : []) {
    if (!r || typeof r.id !== 'string' || !want || !ownRow(r) || !runsOnEngine(r, engine)) continue;
    let rank = -1; let source = null;
    if (r.bridged) {
      if (!r.needsSignIn && upstreamKey(r.upstreamModel) === want) { rank = SOURCE_RANK[r.bridged] ?? 3; source = r.bridged; }
    } else if (!r.custom && upstreamKey(r.id) === want) {
      const state = engine === 'claude' ? claudeAuth : 'signed-in';
      rank = state === 'signed-in' ? 0 : state === 'unknown' ? 4 : -1; source = 'signin';
    }
    if (rank >= 0 && (!best || rank < best.rank)) best = { id: r.id, source, rank };
  }
  return best ? { id: best.id, source: best.source } : { id: null, line: NO_SOURCE_LINE };
}

export function shareUpstream(id, catalog = []) {
  const rows = Array.isArray(catalog) ? catalog : [];
  const row = rows.find((r) => r?.id === id);
  if (!row) return null;
  const raw = row.upstreamModel || id;
  const builtin = rows.find((r) => r && !r.bridged && !r.custom && upstreamKey(r.id) === upstreamKey(raw));
  return builtin ? builtin.id : null;
}

export function projectRoles(engine, { user = {}, team = null, catalog = [], claudeAuth = 'unknown' } = {}) {
  const mine = isObj(user?.[engine]) ? user[engine] : {};
  const theirs = isObj(team?.value?.[engine]) ? team.value[engine] : {};
  const out = { ...mine }; const unmapped = [];
  for (const role of MODEL_ROLES) {
    const pick = theirs[role];
    if (!isObj(pick) || typeof pick.model !== 'string') continue;
    const mineSet = isObj(mine[role]) && (isCliDecides(mine[role]) || (typeof mine[role].model === 'string' && !!mine[role].model.trim()));
    if (team.kind !== 'soft' && mineSet) continue;
    const hit = mapUpstreamModel(pick.model, engine, { catalog, claudeAuth });
    if (!hit.id) { unmapped.push({ role, upstream: pick.model, line: hit.line }); continue; }
    out[role] = { model: hit.id, ...(pick.effort ? { effort: pick.effort } : {}) };
  }
  return { roles: { ...(isObj(user) ? user : {}), [engine]: out }, unmapped };
}
