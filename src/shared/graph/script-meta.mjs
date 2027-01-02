import { PORT_ID_RE, PARAMS_PORT } from './constants.mjs';
import { readInputs, readOutputs, readVerdict, derivePortSummary, DEFAULT_ORDER } from './agent-meta.mjs';
import { isObj } from '../is.mjs';

export const SCRIPT_KEY_RE = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/;
export const RESERVED_SCRIPT_KEYS = Object.freeze(['new', 'bench', 'runtimes']);
const DOMAIN_RE = /^[a-z][a-z0-9-]{0,31}$/;
export const SCRIPT_COLORS = Object.freeze(['green', 'peach', 'red', 'blue', 'violet', 'amber',
  'teal', 'pink', 'indigo', 'lime', 'cocoa', 'slate']);
const COLORS = new Set(SCRIPT_COLORS);
const PLATFORM_KEYS = new Set(['default', 'win32', 'darwin', 'linux']);

export const SCRIPT_RUNTIMES = Object.freeze(['node', 'shell', 'python']);
export const CODE_LANGUAGES = Object.freeze(['js', 'python']);
export const pythonMissingSentence = (key) =>
  `script "${key}" needs python 3.8 or newer; none found on this machine (set WORCA_PYTHON)`;
export const PARAM_TYPES = Object.freeze(['string', 'number', 'boolean', 'enum', 'command', 'code']);
export const CONFIRM_PARAM_TYPES = Object.freeze(['command', 'code']);
export const MAX_PARAMS = 16;
export const DEFAULT_TIMEOUT_MS = 600000;
export const MIN_TIMEOUT_MS = 1000;
export const MAX_TIMEOUT_MS = 86400000;
export const DEFAULT_EXIT_CODES = Object.freeze({ clean: Object.freeze([0]), blocking: Object.freeze([1]) });

const plainBasename = (s) => typeof s === 'string' && s.trim() !== '' && !/[\\/]/.test(s) && !s.includes('..');
const nonEmpty = (s) => typeof s === 'string' && s.trim() !== '';

const MAX_BY = 80;
const MAX_BY_HAND = 4000;

export function resolvePlatformValue(value, platform) {
  if (typeof value === 'string') return value;
  if (!isObj(value)) return null;
  return value[platform] ?? value.default ?? null;
}

function readPlatformValue(raw, field, err, check, what) {
  if (raw === undefined || raw === null) return null;
  if (typeof raw === 'string') {
    if (!check(raw)) { err(`${field} ${what}`); return null; }
    return raw.trim();
  }
  if (!isObj(raw)) { err(`${field} must be a string or a per-platform map { default, win32?, darwin?, linux? }`); return null; }
  const out = {};
  let bad = false;
  for (const [k, v] of Object.entries(raw)) {
    if (!PLATFORM_KEYS.has(k)) { err(`${field}: unknown platform "${k}"; expected default, win32, darwin or linux`); bad = true; continue; }
    if (!check(v)) { err(`${field}.${k} ${what}`); bad = true; continue; }
    out[k] = v.trim();
  }
  if (out.default === undefined) { err(`${field}: a per-platform map needs a default entry`); bad = true; }
  return bad ? null : out;
}

export function paramValueError(param, value) {
  switch (param?.type) {
    case 'string': case 'command': case 'code':
      return typeof value === 'string' ? '' : `must be a string (got ${JSON.stringify(value)})`;
    case 'number':
      return typeof value === 'number' && Number.isFinite(value) ? '' : `must be a finite number (got ${JSON.stringify(value)})`;
    case 'boolean':
      return typeof value === 'boolean' ? '' : `must be true or false (got ${JSON.stringify(value)})`;
    case 'enum':
      return typeof value === 'string' && (param.options || []).includes(value)
        ? '' : `must be one of ${(param.options || []).join(', ')} (got ${JSON.stringify(value)})`;
    default:
      return `has an unknown param type ${JSON.stringify(param?.type)}`;
  }
}

export function readParams(raw, err) {
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) { err('params must be an array'); return []; }
  if (raw.length > MAX_PARAMS) err(`params: at most ${MAX_PARAMS} params (got ${raw.length})`);
  const seen = new Set();
  const out = [];
  for (const p of raw) {
    if (!isObj(p)) { err('params: each param must be an object'); continue; }
    const id = typeof p.id === 'string' ? p.id.trim() : '';
    if (!PORT_ID_RE.test(id)) { err(`params: bad param id "${id}"`); continue; }
    if (seen.has(id)) { err(`params: duplicate param id "${id}"`); continue; }
    seen.add(id);
    if (!PARAM_TYPES.includes(p.type)) { err(`params.${id}: type must be one of ${PARAM_TYPES.join(', ')}`); continue; }
    const param = { id, type: p.type, required: !!p.required };
    if (nonEmpty(p.label)) param.label = p.label.trim();
    if (nonEmpty(p.description)) param.description = p.description.trim();
    if (p.type === 'enum') {
      const options = Array.isArray(p.options) ? p.options.filter(nonEmpty) : [];
      if (!options.length) err(`params.${id}: enum params need a non-empty options list of strings`);
      param.options = options;
    }
    if (p.type === 'code') {
      if (!CODE_LANGUAGES.includes(p.language)) err(`params.${id}: code params need language ${CODE_LANGUAGES.map((l) => `"${l}"`).join(' or ')}`);
      param.language = CODE_LANGUAGES.includes(p.language) ? p.language : CODE_LANGUAGES[0];
    }
    if (p.default !== undefined) {
      const bad = paramValueError(param, p.default);
      if (bad) err(`params.${id}: default ${bad}`);
      else param.default = p.default;
    }
    out.push(param);
  }
  return out;
}

export function readExitCodes(raw, err) {
  if (raw === undefined) return null;
  if (!isObj(raw)) { err('exitCodes must be { clean: int[], blocking: int[] }'); return null; }
  const list = (side) => {
    const v = raw[side];
    if (!Array.isArray(v) || !v.every((n) => Number.isInteger(n) && n >= 0 && n <= 255)) {
      err(`exitCodes.${side} must be a list of integers 0..255`);
      return null;
    }
    return [...new Set(v)];
  };
  const clean = list('clean');
  const blocking = list('blocking');
  if (!clean || !blocking) return null;
  const both = clean.filter((n) => blocking.includes(n));
  if (both.length) { err(`exitCodes: ${both.join(', ')} listed as both clean and blocking`); return null; }
  return { clean, blocking };
}

export function mockErrors(mock, outputs) {
  if (!isObj(mock)) return ['mock must be an object { summary?, verdict?, outputs? }'];
  const errors = [];
  if (mock.summary !== undefined && typeof mock.summary !== 'string') errors.push('mock.summary must be a string');
  if (mock.verdict !== undefined && (!isObj(mock.verdict) || !Array.isArray(mock.verdict.issues))) errors.push('mock.verdict must be { issues: [...] }');
  if (mock.outputs !== undefined) {
    if (!isObj(mock.outputs)) errors.push('mock.outputs must be an object keyed by output port id');
    else {
      const byId = new Map((outputs || []).filter(Boolean).map((p) => [p.id, p]));
      for (const [id, spec] of Object.entries(mock.outputs)) {
        const port = byId.get(id);
        if (!port) errors.push(`mock.outputs.${id}: not a declared output port`);
        else if (port.type === 'void') errors.push(`mock.outputs.${id}: void ports carry no text`);
        else if (!isObj(spec) || typeof spec.text !== 'string') errors.push(`mock.outputs.${id}: must be { text: string }`);
      }
    }
  }
  return errors;
}

function sharedFilenameRule(outputs, err) {
  const typeByTemplate = new Map();
  for (const p of outputs) {
    if (!p.filename) continue;
    const prev = typeByTemplate.get(p.filename);
    if (prev === undefined) typeByTemplate.set(p.filename, p.type);
    else if (prev !== p.type) err(`outputs: filename template "${p.filename}" is shared by ports of different types`);
  }
}

export function readConfigPorts(raw, { hasVerdict = false } = {}) {
  if (!isObj(raw)) return { ports: null, errors: ['ports config must be an object { inputs: [...], outputs: [...] }'] };
  const errors = [];
  const err = (m) => errors.push(m);
  const inputs = readInputs(raw.inputs, err, () => {}, { noPromptFields: true });
  const outputs = readOutputs(raw.outputs, hasVerdict, err, { allowEmptyOutputs: true, who: 'script' });
  sharedFilenameRule(outputs, err);
  return { ports: errors.length ? null : { inputs, outputs }, errors };
}

export function validateScriptMetaV2(raw) {
  return { errors: normalizeScriptMeta(raw, { warn: () => {} }).errors };
}

export function normalizeScriptMeta(raw, opts = {}) {
  const errors = [];
  const err = (msg) => errors.push(msg);
  const warn = typeof opts.warn === 'function' ? opts.warn : () => {};
  if (!isObj(raw)) return { errors: ['meta must be an object'], meta: null };

  const key = typeof raw.key === 'string' ? raw.key.trim() : '';
  if (!key) err('key is required');
  else if (!SCRIPT_KEY_RE.test(key)) err(`key "${key}" is not a valid script key`);
  if (raw.metaVersion !== 2) err('sidecar requires metaVersion 2');
  const order = raw.order === undefined ? DEFAULT_ORDER : Number(raw.order);
  if (!Number.isFinite(order)) err('order must be a number');
  for (const [field, max] of [['createdBy', MAX_BY], ['updatedBy', MAX_BY], ['byHand', MAX_BY_HAND]]) {
    if (raw[field] === undefined || raw[field] === null) continue;
    if (typeof raw[field] !== 'string' || raw[field].trim().length > max) {
      err(`${field} must be a string of at most ${max} characters`);
    }
  }

  const runtime = SCRIPT_RUNTIMES.includes(raw.runtime) ? raw.runtime : null;
  if (!runtime) err(`runtime must be one of ${SCRIPT_RUNTIMES.join(', ')}`);

  const file = readPlatformValue(raw.file, 'file', err, plainBasename, 'must be a plain basename');
  if ((runtime === 'node' || runtime === 'python') && !file) err(`runtime "${runtime}" requires file: the program to run`);
  const command = readPlatformValue(raw.command, 'command', err, nonEmpty, 'must be a non-empty string');
  if (runtime && runtime !== 'shell' && command) err('command is only legal on the shell runtime');

  const params = readParams(raw.params, err);
  if (runtime === 'shell' && !file && !command && !params.some((p) => p.type === 'command')) {
    err('runtime "shell" needs a command, a file, or a command-typed param');
  }

  let timeoutMs = DEFAULT_TIMEOUT_MS;
  if (raw.timeoutMs !== undefined) {
    if (!Number.isInteger(raw.timeoutMs) || raw.timeoutMs < MIN_TIMEOUT_MS) err(`timeoutMs must be an integer >= ${MIN_TIMEOUT_MS}`);
    else if (raw.timeoutMs > MAX_TIMEOUT_MS) err(`timeoutMs must be at most ${MAX_TIMEOUT_MS} (24 h)`);
    else timeoutMs = raw.timeoutMs;
  }
  const exitCodes = readExitCodes(raw.exitCodes, err);
  if (exitCodes && runtime && runtime !== 'shell') err('exitCodes is only legal on the shell runtime');

  const verdict = readVerdict(raw.verdict, err);
  const configPorts = raw.ports === 'config';
  if (raw.ports !== undefined && !configPorts) err('ports must be the literal "config" (or absent, with inputs/outputs declared)');
  let inputs = null;
  let outputs = null;
  let defaultPorts = null;
  if (configPorts) {
    if (raw.inputs !== undefined || raw.outputs !== undefined) err('ports: "config" and inputs/outputs are mutually exclusive');
    const dp = readConfigPorts(raw.defaultPorts, { hasVerdict: !!verdict });
    for (const e of dp.errors) err(`defaultPorts: ${e}`);
    defaultPorts = dp.ports;
  } else {
    inputs = readInputs(raw.inputs, err, warn, { noPromptFields: true });
    outputs = readOutputs(raw.outputs, !!verdict, err, { allowEmptyOutputs: true, who: 'script' });
    sharedFilenameRule(outputs, err);
  }

  let mock = null;
  if (raw.mock !== undefined && raw.mock !== null) {
    const me = mockErrors(raw.mock, configPorts ? (defaultPorts?.outputs || []) : outputs);
    for (const e of me) err(e);
    if (!me.length) mock = raw.mock;
  }

  const meta = {
    metaVersion: 2,
    key,
    displayName: nonEmpty(raw.displayName) ? raw.displayName.trim() : key,
    description: typeof raw.description === 'string' ? raw.description : '',
    color: COLORS.has(raw.color) ? raw.color : 'amber',
    icon: typeof raw.icon === 'string' ? raw.icon : '',
    domain: typeof raw.domain === 'string' && DOMAIN_RE.test(raw.domain) ? raw.domain : 'general',
    order: Number.isFinite(order) ? order : DEFAULT_ORDER,
    runtime,
    file,
    command,
    timeoutMs,
    params,
    portSummary: '',
  };
  if (exitCodes) meta.exitCodes = exitCodes;
  if (raw.readiness === true) meta.readiness = true;
  if (configPorts) {
    meta.ports = 'config';
    meta.defaultPorts = defaultPorts || { inputs: [], outputs: [] };
  } else {
    meta.inputs = inputs;
    meta.outputs = outputs;
  }
  meta.portSummary = derivePortSummary(configPorts ? meta.defaultPorts : meta);
  if (verdict) meta.verdict = verdict;
  if (mock) meta.mock = mock;
  if (raw.placeable !== undefined && !raw.placeable) meta.placeable = false;
  if (nonEmpty(raw.byHand)) meta.byHand = raw.byHand.trim();
  if (nonEmpty(raw.createdBy)) meta.createdBy = raw.createdBy.trim();
  if (nonEmpty(raw.updatedBy)) meta.updatedBy = raw.updatedBy.trim();
  return { errors, meta };
}

export function effectiveScriptParams(meta, config) {
  const out = {};
  for (const p of Array.isArray(meta?.params) ? meta.params : []) if (p && p.default !== undefined) out[p.id] = p.default;
  const given = isObj(config?.params) ? config.params : {};
  for (const [id, v] of Object.entries(given)) if (v !== undefined) out[id] = v;
  return out;
}

export const WIRABLE_PARAM_TYPES = Object.freeze(PARAM_TYPES.filter((t) => !CONFIRM_PARAM_TYPES.includes(t)));
// Why: cmd.exe expands %VAR% before it parses, so a shell special
// character allowed here could run a command on Windows.
const SHELL_SAFE_RE = /^[A-Za-z0-9 _.,:@\/\\+=~-]*$/;

export function wirableParams(meta) {
  return (Array.isArray(meta?.params) ? meta.params : []).filter((p) => p && WIRABLE_PARAM_TYPES.includes(p.type));
}

export function hasParamsPort(meta, config) {
  if (!isObj(config) || config.paramsPort !== true || !wirableParams(meta).length) return false;
  const declared = meta?.ports === 'config'
    ? (readConfigPorts(config.ports, { hasVerdict: !!meta?.verdict }).ports?.inputs || [])
    : (Array.isArray(meta?.inputs) ? meta.inputs : []);
  return !declared.some((p) => p && p.id === PARAMS_PORT.id);
}

export function overlayWiredParams(meta, params, wired) {
  const base = isObj(params) ? { ...params } : {};
  if (!isObj(wired)) return { params: base, wired: [], errors: ['must be a JSON object'] };
  const byId = new Map((Array.isArray(meta?.params) ? meta.params : []).filter(Boolean).map((p) => [p.id, p]));
  const allowed = wirableParams(meta).map((p) => p.id);
  const out = { ...base };
  const set = [];
  const errors = [];
  for (const [id, value] of Object.entries(wired)) {
    const d = byId.get(id);
    if (!d) { errors.push(`unknown param '${id}'; a wire can set ${allowed.join(', ') || 'nothing'}`); continue; }
    if (!WIRABLE_PARAM_TYPES.includes(d.type)) { errors.push(`param '${id}' is a ${d.type} param; only the card itself may set it`); continue; }
    if (value === null) continue;
    const bad = paramValueError(d, value);
    if (bad) { errors.push(`param '${id}': ${bad}`); continue; }
    if (meta?.runtime === 'shell' && d.type === 'string' && !SHELL_SAFE_RE.test(value)) {
      errors.push(`param '${id}': a wired value for a shell script may only contain letters, digits, space and _ . , : @ / \\ + = ~ - (got ${JSON.stringify(value)})`);
      continue;
    }
    out[id] = value;
    set.push(id);
  }
  for (const d of byId.values()) if (d.required && out[d.id] === undefined) errors.push(`missing required param '${d.id}'`);
  return errors.length ? { params: base, wired: [], errors } : { params: out, wired: set, errors };
}

export function scriptNodeCtx(node, meta) {
  const cfg = isObj(node?.config) ? node.config : {};
  const m = isObj(meta) ? meta : {};
  return {
    nodeId: node?.id,
    kind: 'script',
    key: node?.key,
    authoredKey: node?.key,
    meta: m,
    runtime: m.runtime ?? null,
    file: m.scriptPath ?? null,
    command: m.commandResolved ?? null,
    params: effectiveScriptParams(m, cfg),
    paramsPort: hasParamsPort(m, cfg),
    timeoutMs: Number.isInteger(cfg.timeoutMs) ? cfg.timeoutMs : (m.timeoutMs ?? DEFAULT_TIMEOUT_MS),
    mock: isObj(cfg.mock) ? cfg.mock : (m.mock ?? null),
    config: { ...cfg },
    awaitAll: !!cfg.awaitAll,
    duplicateKey: false,
  };
}
