import { PORT_TYPES, MAX_PORTS_PER_SIDE, PORT_ID_RE } from './constants.mjs';
import { normalizeAskBlock } from '../forms/form-def.mjs';
import { isIconImageUrl } from './agent-icon.mjs';
import { MODEL_ROLES, isModelRole } from '../model-roles.mjs';

const AGENT_KEY_RE = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/;
const RESERVED_PORT_ID = 'await';
const DOMAIN_RE = /^[a-z][a-z0-9-]{0,31}$/;
const COLORS = new Set(['green', 'peach', 'red', 'blue', 'violet', 'amber']);
const RUNNER_TYPES = new Set(['producer', 'verifier', 'clarifier']);
const WRITES = new Set(['outputs']);
export const PROGRESS_STAGES = Object.freeze(['plan', 'build', 'review']);
const PROGRESS_STAGE_SET = new Set(PROGRESS_STAGES);
const INPUT_AS = new Set(['file', 'answers', 'fix-review', 'worktree']);
const AS_REQUIRES_TYPE = { answers: 'json', 'fix-review': 'md', worktree: 'void' };
const OUTPUT_WHEN = new Set(['always', 'blocking', 'clean']);
const OUTPUT_STORES = new Set(['run', 'project']);
const WORKSPACE_STRATEGIES = new Set(['explore', 'task', 'review']);
const FILENAME_TOKENS = new Set(['cycle', 'vsuffix', 'base']);
export const DEFAULT_ORDER = 999;
const TYPES = [...PORT_TYPES].filter((t) => t !== 'any');

export function indexByKey(list) {
  const out = {};
  for (const m of Array.isArray(list) ? list : []) {
    if (m && typeof m === 'object' && typeof m.key === 'string' && m.key) out[m.key] = m;
  }
  return out;
}

export function derivePortSummary(meta) {
  const ids = (ports) => {
    const list = Array.isArray(ports) ? ports.filter(Boolean) : [];
    const nonVoid = list.filter((p) => p.type !== 'void');
    return (nonVoid.length ? nonVoid : list).map((p) => p.id);
  };
  const reads = ids(meta?.inputs);
  const writes = ids(meta?.outputs);
  if (!writes.length) return reads.length ? `Reads ${reads.join(', ')}.` : '';
  if (!reads.length) return `Produces ${writes.join(', ')}.`;
  return `Reads ${reads.join(', ')}; produces ${writes.join(', ')}.`;
}

export function validateMetaV2(raw, opts = {}) {
  return { errors: normalizeAgentMeta(raw, { ...opts, warn: () => {} }).errors };
}

export function readHumanEffort(raw, warn = () => {}) {
  if (raw === undefined) return null;
  const ok = (v) => v === undefined || (typeof v === 'number' && Number.isFinite(v) && v >= 0);
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || !ok(raw.factor) || !ok(raw.hours)
      || (raw.factor === undefined && raw.hours === undefined)) {
    warn(`humanEffort must be { factor?: number >= 0, hours?: number >= 0 }; ignored: ${JSON.stringify(raw)}`);
    return null;
  }
  const out = {};
  if (raw.factor !== undefined) out.factor = raw.factor;
  if (raw.hours !== undefined) out.hours = raw.hours;
  return out;
}

export function modelRoleProblem(raw) {
  return raw?.modelRole === undefined || isModelRole(raw.modelRole) ? '' : `modelRole must be one of ${MODEL_ROLES.join(', ')}; ignored`;
}

export function normalizeAgentMeta(raw, opts = {}) {
  const errors = [];
  const err = (msg) => errors.push(msg);
  const warn = typeof opts.warn === 'function' ? opts.warn : () => {};
  if (!raw || typeof raw !== 'object') return { errors: ['meta must be an object'], meta: null };

  const key = typeof raw.key === 'string' ? raw.key.trim() : '';
  if (!key) err('key is required');
  else if (!AGENT_KEY_RE.test(key)) err(`key "${key}" is not a valid agent key`);
  if (raw.metaVersion !== 2) err('sidecar requires metaVersion 2');
  if (raw.requiresAssets !== undefined && !Array.isArray(raw.requiresAssets)) err('requiresAssets must be an array of strings');
  for (const a of Array.isArray(raw.requiresAssets) ? raw.requiresAssets : []) {
    if (typeof a !== 'string' || !/^[A-Za-z0-9._-]+$/.test(a) || a === '.' || a === '..') {
      err(`requiresAssets entry "${a}" must match [A-Za-z0-9._-]+ (it is used as a path segment)`);
    }
  }
  if (!RUNNER_TYPES.has(raw.runnerType)) err(`runnerType must be one of ${[...RUNNER_TYPES].join(', ')}`);
  const runnerType = RUNNER_TYPES.has(raw.runnerType) ? raw.runnerType : 'producer';

  const order = raw.order === undefined ? DEFAULT_ORDER : Number(raw.order);
  if (!Number.isFinite(order)) err('order must be a number');

  const agentFile = typeof raw.agentFile === 'string' && raw.agentFile.trim() ? raw.agentFile.trim() : null;
  if (agentFile && (/[\\/]/.test(agentFile) || agentFile.includes('..'))) {
    err(`agentFile "${agentFile}" must be a plain basename`);
  }

  const verdict = readVerdict(raw.verdict, err);
  if (runnerType === 'verifier' && !verdict) err('runnerType "verifier" requires verdict: { filename }');

  const inputs = readInputs(raw.inputs, err, warn);
  const outputs = readOutputs(raw.outputs, !!verdict, err);
  if (runnerType === 'clarifier' && !outputs.some((p) => p.type === 'json')) {
    err('runnerType "clarifier" requires at least one json output port');
  }
  const typeByTemplate = new Map();
  for (const p of outputs) {
    if (!p.filename) continue;
    const prev = typeByTemplate.get(p.filename);
    if (prev === undefined) typeByTemplate.set(p.filename, p.type);
    else if (prev !== p.type) err(`outputs: filename template "${p.filename}" is shared by ports of different types`);
  }

  const scope = raw.scope === 'workspace-only' ? 'workspace-only' : 'project';
  if (raw.writes !== undefined) {
    if (!WRITES.has(raw.writes)) err(`writes must be one of ${[...WRITES].join(', ')}`);
    else {
      if (raw.sideEffect !== undefined) err('writes "outputs" cannot go with sideEffect');
      if (!outputs.length && !verdict) err('writes "outputs" needs an output port or a verdict to write');
      for (const p of Array.isArray(raw.outputs) ? raw.outputs : []) {
        if (p && typeof p === 'object' && p.extraFiles !== undefined) err(`writes "outputs" cannot go with extraFiles (outputs.${p.id})`);
      }
    }
  }
  if (raw.progressStage !== undefined && !PROGRESS_STAGE_SET.has(raw.progressStage)) {
    err(`progressStage must be one of ${PROGRESS_STAGES.join(', ')}`);
  }
  if (raw.writesProject !== undefined && typeof raw.writesProject !== 'boolean') err('writesProject must be true or false');
  if (raw.workspaceStrategy !== undefined && !WORKSPACE_STRATEGIES.has(raw.workspaceStrategy)) {
    err(`workspaceStrategy must be one of ${[...WORKSPACE_STRATEGIES].join(', ')}`);
  }
  let workspaceVariantOf = null;
  if (raw.workspaceVariantOf !== undefined) {
    const target = typeof raw.workspaceVariantOf === 'string' ? raw.workspaceVariantOf.trim() : '';
    if (!AGENT_KEY_RE.test(target)) err('workspaceVariantOf must be an agent key');
    else if (target === key) err('workspaceVariantOf must not reference the agent itself');
    else if (scope !== 'workspace-only') err('workspaceVariantOf requires scope "workspace-only"');
    else workspaceVariantOf = target;
  }
  const roleProblem = modelRoleProblem(raw);
  if (roleProblem) warn(`[agent-registry] ${key || '<unkeyed>'}: ${roleProblem}`);
  let mockRole = null;
  if (raw.mockRole !== undefined) {
    const role = typeof raw.mockRole === 'string' ? raw.mockRole.trim() : '';
    const vocab = opts.mockWriterRoles instanceof Set ? opts.mockWriterRoles : null;
    if (!vocab || vocab.has(role)) mockRole = role || null;
    else warn(`[agent-registry] ${key || '<unkeyed>'}.mockRole: unknown mock role "${role}"; ignored (the generic mock chain applies)`);
  }

  const askBlock = raw.ask === undefined ? null : normalizeAskBlock(raw.ask);
  const onDropForm = typeof opts.onDropForm === 'function' ? opts.onDropForm : null;
  for (const d of askBlock?.dropped || []) {
    const message = `BAD_ASK_FORM: ${key || '<unkeyed>'}/${d.id}: ${d.reason}`;
    if (onDropForm) onDropForm({ formId: d.id, reason: d.reason, message });
    warn(`[agent-registry] ${message}`);
  }

  const asksQuestions = !!raw.asksQuestions;
  const meta = {
    metaVersion: 2,
    key,
    displayName: typeof raw.displayName === 'string' && raw.displayName.trim() ? raw.displayName.trim() : key,
    description: typeof raw.description === 'string' ? raw.description : '',
    color: COLORS.has(raw.color) ? raw.color : 'amber',
    icon: typeof raw.icon === 'string' ? raw.icon : '',
    agentFile,
    runnerType,
    scope,
    domain: typeof raw.domain === 'string' && DOMAIN_RE.test(raw.domain) ? raw.domain : 'general',
    fanOut: !!raw.fanOut,
    asksQuestions,
    questionsLocked: asksQuestions && !!raw.questionsLocked,
    questionsDefault: asksQuestions && !!raw.questionsDefault,
    order: Number.isFinite(order) ? order : DEFAULT_ORDER,
    promptHints: typeof raw.promptHints === 'string' ? raw.promptHints : '',
    requiresSkills: Array.isArray(raw.requiresSkills)
      ? raw.requiresSkills.filter((s) => typeof s === 'string' && s.trim()).map((s) => s.trim())
      : [],
    requiresAssets: Array.isArray(raw.requiresAssets)
      ? raw.requiresAssets.filter((s) => typeof s === 'string' && s.trim()).map((s) => s.trim())
      : [],
    inputs,
    outputs,
    portSummary: '',
  };
  meta.portSummary = derivePortSummary(meta);
  if (verdict) meta.verdict = verdict;
  if (askBlock && Object.keys(askBlock.forms).length) meta.ask = { forms: askBlock.forms };
  if (raw.sideEffect === 'code') meta.sideEffect = 'code';
  if (WRITES.has(raw.writes) && raw.sideEffect === undefined && (outputs.length || verdict)) meta.writes = raw.writes;
  if (PROGRESS_STAGE_SET.has(raw.progressStage)) meta.progressStage = raw.progressStage;
  const humanEffort = readHumanEffort(raw.humanEffort, (m) => warn(`[agent-meta] "${key || '<unkeyed>'}": ${m}`));
  if (humanEffort) meta.humanEffort = humanEffort;
  if (raw.iconImage !== undefined) {
    if (isIconImageUrl(raw.iconImage)) meta.iconImage = raw.iconImage;
    else warn(`[agent-meta] "${key || '<unkeyed>'}": iconImage must be a png or svg base64 data URL within the size cap; ignored`);
  }
  if (isModelRole(raw.modelRole)) meta.modelRole = raw.modelRole;
  if (mockRole) meta.mockRole = mockRole;
  if (raw.wantsRequest) meta.wantsRequest = true;
  if (raw.needsRepo === true) meta.needsRepo = true;
  if (raw.workspaceFanOut) meta.workspaceFanOut = true;
  if (WORKSPACE_STRATEGIES.has(raw.workspaceStrategy)) meta.workspaceStrategy = raw.workspaceStrategy;
  if (workspaceVariantOf) meta.workspaceVariantOf = workspaceVariantOf;
  if (raw.placeable !== undefined && !raw.placeable) meta.placeable = false;
  if (raw.writesProject === false) meta.writesProject = false;
  return { errors, meta };
}

export function readVerdict(raw, err) {
  if (raw === undefined) return null;
  const filename = raw && typeof raw === 'object' && typeof raw.filename === 'string' ? raw.filename.trim() : '';
  if (!filename) { err('verdict must be an object with a filename'); return null; }
  if (/[\\/]/.test(filename) || filename.includes('..')) {
    err(`verdict filename "${filename}" must be a plain basename`);
    return null;
  }
  return { filename };
}

function readPortHead(raw, side, seen, err) {
  if (!raw || typeof raw !== 'object') { err(`${side}: each port must be an object`); return null; }
  const id = typeof raw.id === 'string' ? raw.id.trim() : '';
  if (id === RESERVED_PORT_ID) {
    err(`${side}: port id "${RESERVED_PORT_ID}" is reserved; the engine synthesizes the await gate port on every agent node`);
    return null;
  }
  if (!PORT_ID_RE.test(id)) { err(`${side}: bad port id "${id}"`); return null; }
  if (seen.has(id)) { err(`${side}: duplicate port id "${id}"`); return null; }
  seen.add(id);
  if (!TYPES.includes(raw.type)) { err(`${side}.${id}: type must be one of ${TYPES.join(', ')}`); return null; }
  const port = { id, type: raw.type };
  if (typeof raw.label === 'string' && raw.label.trim()) port.label = raw.label.trim();
  if (typeof raw.description === 'string' && raw.description.trim()) port.description = raw.description.trim();
  if (raw.type === 'void' && (raw.filename !== undefined || raw.store !== undefined)) {
    err(`${side}.${id}: void ports carry no filename or store`);
  }
  return port;
}

export function readInputs(raw, err, warn, opts = {}) {
  if (!Array.isArray(raw)) { err('inputs must be an array'); return []; }
  if (raw.length > MAX_PORTS_PER_SIDE) err(`inputs: at most ${MAX_PORTS_PER_SIDE} ports per side (got ${raw.length})`);
  const seen = new Set();
  const out = [];
  for (const p of raw) {
    const port = readPortHead(p, 'inputs', seen, err);
    if (!port) continue;
    const loop = !!p.loop;
    let required = p.required === undefined ? true : !!p.required;
    if (loop && required) {
      warn(`[agent-registry] inputs.${port.id}: loop:true forces required:false (a loop receiver is never a barrier)`);
      required = false;
    }
    port.required = required;
    if (loop) port.loop = true;
    if (opts.noPromptFields) {
      for (const field of ['as', 'directive', 'expands']) {
        if (p[field] !== undefined) err(`inputs.${port.id}: ${field} is a prompt-side field; a script input does not take it`);
      }
      out.push(port);
      continue;
    }
    if (p.expands) {
      if (port.type !== 'json') err(`inputs.${port.id}: expands is only legal on json inputs`);
      else port.expands = true;
    }
    if (p.as !== undefined) {
      const need = Object.hasOwn(AS_REQUIRES_TYPE, p.as) ? AS_REQUIRES_TYPE[p.as] : null;
      if (!INPUT_AS.has(p.as)) err(`inputs.${port.id}: as must be one of ${[...INPUT_AS].join(', ')}`);
      else if (need ? port.type !== need : port.type === 'void') {
        err(`inputs.${port.id}: as "${p.as}" requires a ${need || 'non-void'} port (got ${port.type})`);
      } else port.as = p.as;
    } else if (port.type !== 'void') port.as = 'file';
    if (typeof p.directive === 'string' && p.directive.trim()) port.directive = p.directive;
    out.push(port);
  }
  return out;
}

const EXTRA_GLOB_RE = /^(?=[^/]*[A-Za-z0-9_-])[A-Za-z0-9_.-]+\/[A-Za-z0-9_.*-]+$/;
const EXTRA_KIND_RE = /^[a-z][a-z0-9-]{0,31}$/;

function readExtraFiles(p, portId, err) {
  if (p.extraFiles === undefined) return undefined;
  if (p.type === 'void') { err(`outputs.${portId}: void ports carry no extraFiles`); return undefined; }
  if (!Array.isArray(p.extraFiles) || p.extraFiles.length > 8) { err(`outputs.${portId}: extraFiles must be an array of at most 8 entries`); return undefined; }
  const out = [];
  for (const e of p.extraFiles) {
    const kind = typeof e?.kind === 'string' ? e.kind.trim() : '';
    const glob = typeof e?.glob === 'string' ? e.glob.trim() : '';
    if (!EXTRA_KIND_RE.test(kind)) { err(`outputs.${portId}: extraFiles kind "${kind}" is not a valid artifact kind`); continue; }
    if (!EXTRA_GLOB_RE.test(glob) || glob.includes('..')) { err(`outputs.${portId}: extraFiles glob "${glob}" must be "<dir>/<name-or-*pattern>" under the pipeline dir`); continue; }
    out.push({ kind, glob });
  }
  return out;
}

export function readOutputs(raw, hasVerdict, err, opts = {}) {
  if (!Array.isArray(raw)) { err('outputs must be an array'); return []; }
  if (raw.length === 0 && !opts.allowEmptyOutputs) err('at least one output port is required');
  if (raw.length > MAX_PORTS_PER_SIDE) err(`outputs: at most ${MAX_PORTS_PER_SIDE} ports per side (got ${raw.length})`);
  const seen = new Set();
  const out = [];
  for (const p of raw) {
    const port = readPortHead(p, 'outputs', seen, err);
    if (!port) continue;
    const when = p.when === undefined ? 'always' : p.when;
    if (!OUTPUT_WHEN.has(when)) err(`outputs.${port.id}: when must be one of ${[...OUTPUT_WHEN].join(', ')}`);
    else {
      if (when !== 'always' && !hasVerdict) {
        err(`outputs.${port.id}: when "${when}" requires the ${opts.who || 'agent'} to declare verdict: { filename }`);
      }
      port.when = when;
    }
    if (port.type !== 'void') {
      const filename = typeof p.filename === 'string' ? p.filename.trim() : '';
      const tokens = [...filename.matchAll(/\{([^}]*)\}/g)].map((m) => m[1]).filter((t) => !FILENAME_TOKENS.has(t));
      if (!filename) err(`outputs.${port.id}: ${port.type} outputs require a filename template`);
      else if (/[\\/]/.test(filename) || filename.includes('..')) {
        err(`outputs.${port.id}: filename "${filename}" must be a plain basename`);
      } else if (tokens.length) {
        err(`outputs.${port.id}: filename "${filename}" uses unknown token(s) ${tokens.map((t) => `{${t}}`).join(', ')}`);
      } else port.filename = filename;
      const store = p.store === undefined ? 'run' : p.store;
      if (!OUTPUT_STORES.has(store)) err(`outputs.${port.id}: store must be one of ${[...OUTPUT_STORES].join(', ')}`);
      else port.store = store;
      port.artifactKind = typeof p.artifactKind === 'string' && p.artifactKind.trim() ? p.artifactKind.trim() : port.id;
    }
    const extraFiles = readExtraFiles(p, port.id, err);
    if (extraFiles) port.extraFiles = extraFiles;
    out.push(port);
  }
  return out;
}
