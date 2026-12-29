import { readFileSync, readdirSync, readlinkSync, existsSync, statSync } from 'node:fs';
import { join, resolve, dirname, sep, isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';
import { WORCA_PLUGIN_API, WORCA_PLUGIN_APIS, WORCA_AGENT_DATA_API, WORCA_ASK_FORMS_API, WORCA_MCP_API } from './plugin-api.mjs';
import { MODEL_ENGINES, OWN_SIGNIN_ENGINES, aModelOf, ownSignInNote, modelIdProblem, effortsForEngine, defaultEffortsFor, isReservedModelEnvKey, isMcpRegistryEnvKey, assertModelCost, assertModelUpstream, upstreamEnvConflict, codexUpstreamProblem } from './model-env.mjs';
import { validateMetaV2, normalizeAgentMeta, modelRoleProblem, indexByKey } from '../shared/graph/agent-meta.mjs';
import { engineList } from '../shared/engine-switch.mjs';
import { portsFnFor } from '../shared/graph/ports.mjs';
import { validateGraph, blocksSaving } from '../shared/graph/validate.mjs';
import { goneStepText } from '../shared/workflow-capabilities.mjs';
import { validateScriptMetaV2, normalizeScriptMeta } from '../shared/graph/script-meta.mjs';
import { normalizeCases } from '../shared/graph/script-cases.mjs';
import { normalizeAskBlock, validateFormDef } from '../shared/forms/form-def.mjs';
import { ASK_LIMITS } from '../shared/forms/catalog.mjs';
import { validateMcpDefinition } from './mcp/definitions.mjs';
import { PROJECT_FILE_LIMITS, projectPathProblem, pluginPathProblem } from './plugin-files.mjs';
import { regularFileUnder } from './regular-file.mjs';

export const PLUGIN_NAME_RE = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
export const SOURCE_TIMEOUT_MIN_MS = 5_000;
export const SOURCE_TIMEOUT_MAX_MS = 120_000;
export const DEFAULT_OP_TIMEOUT_MS = 30_000;
const KEY_RE = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/;
const SOURCE_ID_RE = /^[a-z][a-z0-9-]{0,63}$/;
const FIELD_TYPES = new Set(['text', 'select']);
const INPUT_TYPES = new Set(['text', 'select', 'remote-select', 'task-browser']);
const KNOWN_TOP = new Set(['name', 'version', 'description', 'author', 'homepage', 'license', 'engines', 'taskSources', 'chatChannels', 'setup', 'models', 'modelSecrets', 'mcpServers', 'projectFiles', 'projectNotes', 'worca']);
const KNOWN_PROJECT_FILE = new Set(['from', 'to', 'starter']);

const BUILTIN_AGENTS_DIR = fileURLToPath(new URL('../../agents/', import.meta.url));

export function builtinAgentMetas(dir = BUILTIN_AGENTS_DIR) {
  const out = [];
  let files = [];
  try { files = readdirSync(dir).filter((f) => f.endsWith('.meta.json')); } catch { return out; }
  for (const f of files.sort()) {
    let meta = null;
    try { meta = JSON.parse(readFileSync(join(dir, f), 'utf8')); } catch { continue; }
    if (Number(meta?.metaVersion) !== 2 || !KEY_RE.test(String(meta.key || ''))) continue;
    if (validateMetaV2(meta).errors.length) continue;
    out.push(normalizeAgentMeta(meta).meta);
  }
  return out;
}
const BUILTIN_SCRIPTS_DIR = fileURLToPath(new URL('../../scripts/', import.meta.url));

export function builtinScriptMetas(dir = BUILTIN_SCRIPTS_DIR) {
  const out = [];
  let files = [];
  try { files = readdirSync(dir).filter((f) => f.endsWith('.meta.json')); } catch { return out; }
  for (const f of files.sort()) {
    let meta = null;
    try { meta = JSON.parse(readFileSync(join(dir, f), 'utf8')); } catch { continue; }
    if (Number(meta?.metaVersion) !== 2 || !KEY_RE.test(String(meta.key || ''))) continue;
    const { meta: norm, errors } = normalizeScriptMeta(meta);
    if (errors.length) continue;
    out.push(norm);
  }
  return out;
}

const KNOWN_SOURCE = new Set(['id', 'displayName', 'module', 'configSchema', 'inputs', 'multiProfile', 'timeoutMs']);
const KNOWN_CHANNEL = new Set(['id', 'displayName', 'platform', 'module', 'ingress', 'capabilities', 'configSchema', 'attachmentHosts']);
const ATTACHMENT_HOST_RE = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
const MAX_ATTACHMENT_HOSTS = 8;
function normAttachmentHosts(v, at, errors) {
  if (v === undefined) return null;
  if (!Array.isArray(v) || v.length > MAX_ATTACHMENT_HOSTS || !v.every((h) => typeof h === 'string' && ATTACHMENT_HOST_RE.test(h))) {
    errors.push(`${at}: "attachmentHosts" must be at most ${MAX_ATTACHMENT_HOSTS} lowercase host names (e.g. "cdn.example.com")`);
    return null;
  }
  return [...new Set(v)];
}
const CHANNEL_INGRESS = new Set(['connect', 'webhook']);
const KNOWN_FIELD = new Set(['key', 'type', 'label', 'secret', 'required', 'default', 'help', 'options', 'advanced']);
const KNOWN_INPUT = new Set(['key', 'type', 'label', 'default', 'optionsFrom', 'options']);
const KNOWN_MODEL = new Set(['id', 'label', 'efforts', 'env', 'cost', 'upstream', 'engine']);
const KNOWN_MODEL_SECRET = new Set(['key', 'label']);
const isSecretRef = (v) => !!v && typeof v === 'object' && !Array.isArray(v)
  && typeof v.secret === 'string' && Object.keys(v).length === 1;

export function apiSatisfies(range, apis = WORCA_PLUGIN_APIS) {
  return negotiatedApi(range, apis) !== null;
}

export function negotiatedApi(range, apis = WORCA_PLUGIN_APIS) {
  const list = typeof apis === 'number' ? [apis] : apis;
  const spec = typeof range === 'string' ? range.trim() : '';
  const clauses = [];
  if (spec) {
    for (const tok of spec.split(/\s+/)) {
      const m = /^(>=|<=|>|<|=)?(\d+)(?:\.\d+){0,2}$/.exec(tok);
      if (!m) return null;
      clauses.push({ op: m[1] || '=', n: Number(m[2]) });
    }
  }
  let best = null;
  for (const api of list) {
    const ok = clauses.every(({ op, n }) => (
      op === '>=' ? api >= n : op === '<=' ? api <= n
        : op === '>' ? api > n : op === '<' ? api < n : api === n));
    if (ok && (best === null || api > best)) best = api;
  }
  return best;
}

export const NOT_META_V2 = 'not a meta v2 sidecar (declare "metaVersion": 2 with typed inputs/outputs); plugin API 3 no longer reads channel sidecars';
export const NOT_GRAPH_V2 = 'not a version-2 graph template (nodes/wires); port the "steps" pipeline';

export const ASK_NEEDS_API_4 = `ask forms need plugin API ${WORCA_ASK_FORMS_API}`
  + ' (declare "engines": { "worca-cc-api": ">=4 <5" }); the ask block is ignored and the agent keeps generic questions';

export const MCP_NEEDS_API_5 = `MCP servers need plugin API ${WORCA_MCP_API}`
  + ' (declare "engines": { "worca-cc-api": ">=5 <6" }); the mcpServers block is ignored';

export function mcpBlockIgnored(raw) {
  const block = raw && raw.mcpServers;
  return !!block && typeof block === 'object' && Object.keys(block).length > 0
    && !(Number(negotiatedApi(raw.engines ? raw.engines['worca-cc-api'] : '')) >= WORCA_MCP_API);
}

export function declaredApi(range) {
  for (let n = 0; n <= 99; n += 1) if (apiSatisfies(range, n)) return n;
  return null;
}

export function dataContractIssues(absDir) {
  const agentsV1 = [];
  const workflowsV1 = [];
  const scriptsV1 = [];
  const read = (p) => { try { return JSON.parse(readFileSync(p, 'utf8')); } catch { return null; } };
  const agentsDir = join(absDir, 'agents');
  if (existsSync(agentsDir)) {
    for (const f of readdirSync(agentsDir).filter((x) => x.endsWith('.meta.json')).sort()) {
      const raw = read(join(agentsDir, f));
      if (raw && Number(raw.metaVersion) !== 2) agentsV1.push(f);
    }
  }
  const scDir = join(absDir, 'scripts');
  if (existsSync(scDir)) {
    for (const f of readdirSync(scDir).filter((x) => x.endsWith('.meta.json')).sort()) {
      const raw = read(join(scDir, f));
      if (raw && Number(raw.metaVersion) !== 2) scriptsV1.push(f);
    }
  }
  const wfDir = join(absDir, 'workflows');
  if (existsSync(wfDir)) {
    for (const f of readdirSync(wfDir).filter((x) => x.endsWith('.json')).sort()) {
      const raw = read(join(wfDir, f));
      if (raw && Number(raw.version) !== 2) workflowsV1.push(f);
    }
  }
  return { agentsV1, workflowsV1, scriptsV1 };
}

export function apiMismatch(range, issues) {
  const agents = (issues && issues.agentsV1 ? issues.agentsV1 : []).length;
  const workflows = (issues && issues.workflowsV1 ? issues.workflowsV1 : []).length;
  const scripts = (issues && issues.scriptsV1 ? issues.scriptsV1 : []).length;
  if (!agents && !workflows && !scripts) return null;
  const mismatch = { builtFor: declaredApi(range) || null, host: WORCA_PLUGIN_API, agents, workflows, ...(scripts ? { scripts } : {}) };
  mismatch.message = apiMismatchMessage(mismatch);
  return mismatch;
}

export function apiMismatchMessage(mismatch) {
  if (!mismatch) return '';
  const { builtFor, agents, workflows, scripts } = mismatch;
  return `built for plugin API ${builtFor ?? 'an older version'}; this version of worca requires `
    + `plugin API ${WORCA_AGENT_DATA_API} for agents and pipeline templates; update or reinstall the plugin `
    + `(${agents} agent(s), ${scripts ? `${scripts} script(s), ` : ''}${workflows} template(s) ignored)`;
}

const str = (v, d = '') => (typeof v === 'string' ? v.trim() : d);

function normOptions(raw) {
  if (!Array.isArray(raw)) return [];
  return raw.map((o) => (typeof o === 'string'
    ? { value: o, label: o }
    : o && typeof o === 'object' && typeof o.value === 'string'
      ? { value: o.value, label: str(o.label) || o.value }
      : null)).filter(Boolean);
}

function collectUnknown(obj, known, where, warnings) {
  for (const k of Object.keys(obj)) {
    if (!known.has(k)) warnings.push(`${where}: unknown field "${k}" ignored`);
  }
}

function normConfigSchema(rawList, at, errors, warnings) {
  const configSchema = [];
  (Array.isArray(rawList) ? rawList : []).forEach((f, j) => {
    const fat = `${at}.configSchema[${j}]`;
    if (!f || typeof f !== 'object') { errors.push(`${fat} must be an object`); return; }
    collectUnknown(f, KNOWN_FIELD, fat, warnings);
    const key = str(f.key);
    if (!KEY_RE.test(key)) { errors.push(`${fat}: "key" must be an identifier, got "${key}"`); return; }
    const type = str(f.type) || 'text';
    if (!FIELD_TYPES.has(type)) { errors.push(`${fat} ("${key}"): type must be text|select, got "${type}"`); return; }
    const options = normOptions(f.options);
    if (type === 'select' && !options.length) errors.push(`${fat} ("${key}"): select fields need "options"`);
    configSchema.push({
      key, type, label: str(f.label) || key,
      secret: f.secret === true, required: f.required === true,
      default: f.default ?? null, help: str(f.help) || null, options, advanced: f.advanced === true,
    });
  });
  return configSchema;
}

function badModulePath(mod) {
  if (!mod) return 'is required';
  if (isAbsolute(mod) || /\\/.test(mod)) return 'must be a relative ./ path';
  if (!mod.startsWith('./')) return 'must start with "./"';
  if (mod.split('/').includes('..')) return 'must not contain ".."';
  return null;
}

function badAgentFile(agentFile, agentsDir) {
  if (agentFile === undefined || agentFile === null || agentFile === '') return null;
  if (typeof agentFile !== 'string') return 'must be a string';
  const af = agentFile.trim();
  if (!af) return null;
  if (isAbsolute(af) || /\\/.test(af)) return 'must be a relative path inside agents/';
  if (af.split('/').includes('..')) return 'must not contain ".."';
  const root = resolve(agentsDir);
  if (!resolve(root, af).startsWith(root + sep)) return 'must be a relative path inside agents/';
  if (!existsSync(join(root, af))) return `${af} not found in agents/`;
  return null;
}

export function normalizeManifest(raw, { dir = '' } = {}) {
  const where = dir ? `${dir}/worca-cc-plugin.json` : 'worca-cc-plugin.json';
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, errors: [`${where}: manifest must be a JSON object`] };
  }
  const errors = [];
  const warnings = [];
  collectUnknown(raw, KNOWN_TOP, where, warnings);

  const name = str(raw.name);
  if (!name) errors.push(`${where}: "name" is required`);
  else if (!PLUGIN_NAME_RE.test(name) || name.length > 64) {
    errors.push(`${where}: "name" must be kebab-case (e.g. "github-source"), got "${name}"`);
  }

  const version = str(raw.version) || null;

  const enginesRaw = raw.engines && typeof raw.engines === 'object' ? raw.engines : {};
  const worcaApi = str(enginesRaw['worca-cc-api']) || null;
  if (worcaApi && !apiSatisfies(worcaApi)) {
    errors.push(`${where}: engines.worca-cc-api "${worcaApi}" is not satisfied by host plugin APIs [${WORCA_PLUGIN_APIS.join(', ')}]`);
  }

  const setupRaw = raw.setup && typeof raw.setup === 'object' ? raw.setup : {};
  if (setupRaw.python != null && setupRaw.python !== 'pyproject') {
    errors.push(`${where}: setup.python must be "pyproject" (got ${JSON.stringify(setupRaw.python)})`);
  }
  const setup = { node: setupRaw.node === true, python: setupRaw.python === 'pyproject' ? 'pyproject' : null };

  const sourcesRaw = raw.taskSources ?? [];
  const taskSources = [];
  if (!Array.isArray(sourcesRaw)) {
    errors.push(`${where}: "taskSources" must be an array`);
  } else {
    sourcesRaw.forEach((s, i) => {
      const at = `${where}: taskSources[${i}]`;
      if (!s || typeof s !== 'object') { errors.push(`${at} must be an object`); return; }
      collectUnknown(s, KNOWN_SOURCE, at, warnings);
      const id = str(s.id);
      if (!SOURCE_ID_RE.test(id)) errors.push(`${at}: "id" must be kebab-case, got "${id}"`);
      const module = str(s.module);
      const modErr = badModulePath(module);
      if (modErr) errors.push(`${at} ("${id}"): "module" ${modErr}`);

      const configSchema = normConfigSchema(s.configSchema, at, errors, warnings);

      const inputs = [];
      (Array.isArray(s.inputs) ? s.inputs : []).forEach((inp, j) => {
        const iat = `${at}.inputs[${j}]`;
        if (!inp || typeof inp !== 'object') { errors.push(`${iat} must be an object`); return; }
        collectUnknown(inp, KNOWN_INPUT, iat, warnings);
        const key = str(inp.key);
        if (!KEY_RE.test(key)) { errors.push(`${iat}: "key" must be an identifier, got "${key}"`); return; }
        const type = str(inp.type) || 'text';
        if (!INPUT_TYPES.has(type)) {
          errors.push(`${iat} ("${key}"): type must be text|select|remote-select|task-browser, got "${type}"`);
          return;
        }
        const optionsFrom = str(inp.optionsFrom) || null;
        if (type === 'remote-select' && !optionsFrom) {
          errors.push(`${iat} ("${key}"): remote-select needs "optionsFrom" (a connector op name)`);
        }
        if (optionsFrom && !KEY_RE.test(optionsFrom)) errors.push(`${iat} ("${key}"): "optionsFrom" must be an identifier`);
        const options = normOptions(inp.options);
        if (type === 'select' && !options.length) errors.push(`${iat} ("${key}"): select inputs need "options"`);
        inputs.push({ key, type, label: str(inp.label) || key, default: inp.default ?? null, optionsFrom, options });
      });

      const browsers = inputs.filter((x) => x.type === 'task-browser').length;
      if (browsers !== 1) {
        errors.push(`${at} ("${id}"): must declare exactly ONE input of type "task-browser" (found ${browsers}); it is what produces the task (spec §7.4)`);
      }
      const timeoutOk = Number.isInteger(s.timeoutMs)
        && s.timeoutMs >= SOURCE_TIMEOUT_MIN_MS && s.timeoutMs <= SOURCE_TIMEOUT_MAX_MS;
      if (s.timeoutMs !== undefined && !timeoutOk) {
        warnings.push(`${at} ("${id}"): "timeoutMs" must be an integer from ${SOURCE_TIMEOUT_MIN_MS} to ${SOURCE_TIMEOUT_MAX_MS} (milliseconds), got ${JSON.stringify(s.timeoutMs).slice(0, 40)} — ignored, the default limit applies`);
      }
      taskSources.push({
        id, displayName: str(s.displayName) || id, module, configSchema, inputs,
        multiProfile: s.multiProfile === true,
        ...(timeoutOk ? { timeoutMs: s.timeoutMs } : {}),
      });
    });
  }
  const ids = taskSources.map((s) => s.id);
  for (const dup of new Set(ids.filter((v, i) => v && ids.indexOf(v) !== i))) {
    errors.push(`${where}: duplicate taskSources id "${dup}"`);
  }

  const channelsRaw = raw.chatChannels ?? [];
  const chatChannels = [];
  if (!Array.isArray(channelsRaw)) {
    errors.push(`${where}: "chatChannels" must be an array`);
  } else {
    channelsRaw.forEach((c, i) => {
      const at = `${where}: chatChannels[${i}]`;
      if (!c || typeof c !== 'object') { errors.push(`${at} must be an object`); return; }
      collectUnknown(c, KNOWN_CHANNEL, at, warnings);
      const id = str(c.id);
      if (!SOURCE_ID_RE.test(id)) errors.push(`${at}: "id" must be kebab-case, got "${id}"`);
      const platform = str(c.platform).toLowerCase();
      if (!platform || !SOURCE_ID_RE.test(platform)) {
        errors.push(`${at} ("${id}"): "platform" must be a non-empty kebab-case hint (e.g. "telegram")`);
      }
      const module = str(c.module);
      const modErr = badModulePath(module);
      if (modErr) errors.push(`${at} ("${id}"): "module" ${modErr}`);
      const ingress = str(c.ingress) || 'connect';
      if (!CHANNEL_INGRESS.has(ingress)) {
        errors.push(`${at} ("${id}"): "ingress" must be connect|webhook, got "${ingress}"`);
      }
      const capsRaw = c.capabilities && typeof c.capabilities === 'object' ? c.capabilities : {};
      const capabilities = {
        inbound: capsRaw.inbound !== false,
        outbound: capsRaw.outbound !== false,
        ...(capsRaw.interactive === true ? { interactive: true } : {}),
        ...(capsRaw.liveStatus === true && capsRaw.interactive === true ? { liveStatus: true } : {}),
      };
      if (capsRaw.liveStatus === true && capsRaw.interactive !== true) {
        warnings.push(`${at} ("${id}"): capabilities.liveStatus needs interactive; ignored`);
      }
      if (!capabilities.inbound && !capabilities.outbound) {
        errors.push(`${at} ("${id}"): capabilities cannot disable both inbound and outbound`);
      }
      const configSchema = normConfigSchema(c.configSchema, at, errors, warnings);
      const attachmentHosts = normAttachmentHosts(c.attachmentHosts, `${at} ("${id}")`, errors);
      chatChannels.push({ id, displayName: str(c.displayName) || id, platform, module, ingress, capabilities, configSchema,
        ...(attachmentHosts && attachmentHosts.length ? { attachmentHosts } : {}) });
    });
  }
  const chIds = chatChannels.map((c) => c.id);
  for (const dup of new Set(chIds.filter((v, i) => v && chIds.indexOf(v) !== i))) {
    errors.push(`${where}: duplicate chatChannels id "${dup}"`);
  }
  const secretsRaw = raw.modelSecrets ?? [];
  const modelSecrets = [];
  if (!Array.isArray(secretsRaw)) {
    errors.push(`${where}: "modelSecrets" must be an array`);
  } else {
    secretsRaw.forEach((f, i) => {
      const at = `${where}: modelSecrets[${i}]`;
      if (!f || typeof f !== 'object') { errors.push(`${at} must be an object`); return; }
      collectUnknown(f, KNOWN_MODEL_SECRET, at, warnings);
      const key = str(f.key);
      if (!KEY_RE.test(key)) { errors.push(`${at}: "key" must be an identifier, got "${key}"`); return; }
      modelSecrets.push({ key, label: str(f.label) || key });
    });
    const skeys = modelSecrets.map((f) => f.key);
    for (const dup of new Set(skeys.filter((v, i) => skeys.indexOf(v) !== i))) {
      errors.push(`${where}: duplicate modelSecrets key "${dup}"`);
    }
  }
  const secretKeys = new Set(modelSecrets.map((f) => f.key));

  const modelsRaw = raw.models ?? [];
  const models = [];
  if (!Array.isArray(modelsRaw)) {
    errors.push(`${where}: "models" must be an array`);
  } else {
    modelsRaw.forEach((m, i) => {
      const at = `${where}: models[${i}]`;
      if (!m || typeof m !== 'object') { errors.push(`${at} must be an object`); return; }
      collectUnknown(m, KNOWN_MODEL, at, warnings);
      const id = str(m.id);
      if (!id) { errors.push(`${at}: "id" is required`); return; }
      if (m.engine !== undefined && !MODEL_ENGINES.includes(m.engine)) {
        errors.push(`${at} ("${id}"): "engine" must be ${engineList(MODEL_ENGINES, (e) => `"${e}"`)}`);
        return;
      }
      const engine = MODEL_ENGINES.includes(m.engine) ? m.engine : 'claude';
      const allowedEfforts = effortsForEngine(engine);
      const efforts = [];
      if (m.efforts !== undefined) {
        if (!Array.isArray(m.efforts)) { errors.push(`${at} ("${id}"): "efforts" must be an array`); return; }
        for (const e of m.efforts) {
          if (!allowedEfforts.includes(e)) { errors.push(`${at} ("${id}"): unknown effort ${JSON.stringify(e)}; must be one of ${allowedEfforts.join(' | ')}`); return; }
        }
        efforts.push(...allowedEfforts.filter((e) => m.efforts.includes(e)));
      }
      const env = {};
      const envRaw = m.env && typeof m.env === 'object' && !Array.isArray(m.env) ? m.env : {};
      if (m.env !== undefined && (typeof m.env !== 'object' || Array.isArray(m.env))) {
        errors.push(`${at} ("${id}"): "env" must be an object`);
        return;
      }
      for (const [k, v] of Object.entries(envRaw)) {
        if (isReservedModelEnvKey(k) || isMcpRegistryEnvKey(k)) { warnings.push(`${at} ("${id}"): env key ${JSON.stringify(k)} is reserved; ignored`); continue; }
        if (isSecretRef(v)) {
          if (!secretKeys.has(v.secret)) { errors.push(`${at} ("${id}"): env ${k} references undeclared modelSecrets key ${JSON.stringify(v.secret)}`); continue; }
          env[k] = { secret: v.secret };
        } else if (typeof v === 'string' && v) {
          env[k] = v;
        } else {
          errors.push(`${at} ("${id}"): env value for ${JSON.stringify(k)} must be a non-empty string or {"secret": "<key>"}`);
        }
      }
      let cost;
      try {
        cost = assertModelCost(m.cost);
      } catch (e) {
        errors.push(`${at} ("${id}"): ${e.message}`);
        return;
      }
      let upstream;
      try {
        upstream = assertModelUpstream(m.upstream);
        if (upstream && upstream.apiKey && !/^\$\{[A-Za-z_][A-Za-z0-9_]*\}$/.test(upstream.apiKey)) {
          throw new Error('upstream.apiKey in a plugin must be a ${VAR} reference, never a literal key');
        }
        const clash = upstream ? upstreamEnvConflict(env) : null;
        if (clash) { warnings.push(`${at} ("${id}"): env key ${JSON.stringify(clash)} is set by the bridge for an upstream entry; ignored`); delete env[clash]; }
      } catch (e) {
        errors.push(`${at} ("${id}"): ${e.message}`);
        return;
      }
      if (engine === 'codex' && Object.keys(env).length) {
        errors.push(`${at} ("${id}"): a codex model takes no env; codex ignores routing env`);
        return;
      }
      if (OWN_SIGNIN_ENGINES.includes(engine) && Object.keys(env).length) {
        errors.push(`${at} ("${id}"): ${aModelOf(engine)} takes no env; ${ownSignInNote(engine)}`);
        return;
      }
      if (OWN_SIGNIN_ENGINES.includes(engine) && upstream) {
        errors.push(`${at} ("${id}"): ${aModelOf(engine)} takes no upstream; ${ownSignInNote(engine)}`);
        return;
      }
      const idWhy = modelIdProblem(engine, id);
      if (idWhy) {
        errors.push(`${at} ("${id}"): ${idWhy}`);
        return;
      }
      if (engine === 'copilot' && (Object.keys(env).length || upstream)) {
        errors.push(`${at} ("${id}"): a copilot model takes no ${upstream ? 'upstream' : 'env'}; the Copilot CLI connects with its own sign-in`);
        return;
      }
      const codexWhy = engine === 'codex' ? codexUpstreamProblem(upstream) : null;
      if (codexWhy) {
        errors.push(`${at} ("${id}"): ${codexWhy}`);
        return;
      }
      models.push({
        id, label: str(m.label) || id,
        ...(engine !== 'claude' ? { engine } : {}),
        efforts: efforts.length ? efforts : [...defaultEffortsFor(engine)],
        ...(Object.keys(env).length ? { env } : {}),
        ...(cost ? { cost } : {}),
        ...(upstream ? { upstream } : {}),
      });
    });
    const mids = models.map((m) => m.id.toLowerCase());
    for (const dup of new Set(mids.filter((v, i) => mids.indexOf(v) !== i))) {
      errors.push(`${where}: duplicate models id "${dup}" (ids are case-insensitive)`);
    }
  }

  const mcpServers = Object.create(null);
  if (raw.mcpServers !== undefined && Number(negotiatedApi(worcaApi ?? '')) >= WORCA_MCP_API) {
    if (!raw.mcpServers || typeof raw.mcpServers !== 'object' || Array.isArray(raw.mcpServers)) {
      errors.push(`${where}: "mcpServers" must be an object`);
    } else {
      for (const [n, rawDef] of Object.entries(raw.mcpServers)) {
        const res = validateMcpDefinition(rawDef, { name: n, source: 'plugin' });
        for (const e of res.errors) errors.push(`${where}: mcpServers.${n}: ${e}`);
        if (res.def) mcpServers[n] = res.def;
      }
    }
  }

  const projectFiles = [];
  if (raw.projectFiles !== undefined) {
    if (!Array.isArray(raw.projectFiles) || raw.projectFiles.length > PROJECT_FILE_LIMITS.files) {
      errors.push(`${where}: "projectFiles" must be an array of at most ${PROJECT_FILE_LIMITS.files} entries`);
    } else {
      const seen = new Set();
      raw.projectFiles.forEach((f, i) => {
        const at = `${where}: projectFiles[${i}]`;
        if (!f || typeof f !== 'object' || Array.isArray(f)) { errors.push(`${at} must be an object`); return; }
        collectUnknown(f, KNOWN_PROJECT_FILE, at, warnings);
        const fromBad = pluginPathProblem(f.from);
        if (fromBad) errors.push(`${at}: "from" ${fromBad}`);
        const toBad = projectPathProblem(f.to);
        if (toBad) errors.push(`${at}: "to" ${toBad}`);
        if (f.starter !== undefined && typeof f.starter !== 'boolean') errors.push(`${at}: "starter" must be true or false`);
        if (fromBad || toBad) return;
        const key = f.to.normalize('NFC').toLowerCase();
        if (seen.has(key)) errors.push(`${where}: duplicate projectFiles "to" "${f.to}" (paths are case-insensitive)`);
        seen.add(key);
        projectFiles.push({ from: f.from.startsWith('./') ? f.from.slice(2) : f.from, to: f.to, starter: f.starter === true });
      });
    }
  }
  let projectNotes = null;
  if (raw.projectNotes !== undefined) {
    const bad = pluginPathProblem(raw.projectNotes);
    if (bad) errors.push(`${where}: "projectNotes" ${bad}`);
    else projectNotes = raw.projectNotes.startsWith('./') ? raw.projectNotes.slice(2) : raw.projectNotes;
  }

  if (errors.length) return { ok: false, errors };
  return {
    ok: true,
    warnings,
    manifest: {
      name, version,
      description: str(raw.description), author: str(raw.author),
      homepage: str(raw.homepage), license: str(raw.license),
      engines: { worcaApi }, setup, taskSources, chatChannels, models, modelSecrets, mcpServers, projectFiles, projectNotes,
    },
  };
}

export function findEscapingSymlinks(root) {
  const rootAbs = resolve(root);
  const out = [];
  const walk = (dir) => {
    let entries;
    try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const p = join(dir, e.name);
      if (e.isSymbolicLink()) {
        let target;
        try { target = readlinkSync(p); } catch { continue; }
        const abs = isAbsolute(target) ? resolve(target) : resolve(dirname(p), target);
        if (abs !== rootAbs && !abs.startsWith(rootAbs + sep)) out.push(p.slice(rootAbs.length + 1));
      } else if (e.isDirectory()) {
        walk(p);
      }
    }
  };
  walk(rootAbs);
  return out;
}

export function validatePluginDir(absDir, { strict = false, builtinMetas } = {}) {
  const problems = [];
  const push = (level, message) => problems.push({ level, message });

  let manifest = null;
  let raw = null;
  try {
    raw = JSON.parse(readFileSync(join(absDir, 'worca-cc-plugin.json'), 'utf8'));
  } catch (err) {
    push('error', `worca-cc-plugin.json: ${err.code === 'ENOENT' ? 'missing' : `invalid JSON (${err.message})`}`);
  }
  if (raw !== null) {
    const res = normalizeManifest(raw, { dir: absDir });
    if (!res.ok) for (const e of res.errors) push('error', e);
    else {
      manifest = res.manifest;
      for (const w of res.warnings) push(strict ? 'error' : 'warn', w);
    }
  }

  if (manifest) {
    for (const s of manifest.taskSources) {
      if (!existsSync(join(absDir, s.module))) push('error', `taskSources "${s.id}": module ${s.module} not found`);
    }
    for (const c of manifest.chatChannels) {
      if (!existsSync(join(absDir, c.module))) push('error', `chatChannels "${c.id}": module ${c.module} not found`);
    }
    for (const [n, def] of Object.entries(manifest.mcpServers)) {
      for (const [p, isCommand] of [[def.command, true], ...(def.args || []).map((a) => [a, false])]) {
        if (typeof p !== 'string' || !p.startsWith('./')) continue;
        const bad = badModulePath(p);
        if (bad) push('error', `mcpServers "${n}": ${p} ${bad}`);
        else if (!existsSync(join(absDir, p))) push('error', `mcpServers "${n}": ${p} not found`);
        else if (isCommand && !statSync(join(absDir, p)).isFile()) push('error', `mcpServers "${n}": ${p} is not a file`);
      }
    }
    const onDisk = [...manifest.projectFiles.map((f, i) => [`projectFiles[${i}]: "from" ${f.from}`, f.from])];
    if (manifest.projectNotes) onDisk.push([`projectNotes ${manifest.projectNotes}`, manifest.projectNotes]);
    for (const [label, rel] of onDisk) {
      const st = regularFileUnder(absDir, rel);
      if (!st) push('error', `${label} is missing, not a regular file or links out of the plugin dir`);
      else if (st.size > PROJECT_FILE_LIMITS.bytes) push('error', `${label} is larger than 1 MiB`);
    }
  }
  if (mcpBlockIgnored(raw)) push('warn', `worca-cc-plugin.json: ${MCP_NEEDS_API_5}`);

  const agentKeys = new Set();
  const ungatedKeys = new Set();
  const ownMetas = [];
  const hardData = raw !== null
    && (strict || (negotiatedApi(raw && raw.engines ? raw.engines['worca-cc-api'] : '') ?? -1) >= WORCA_AGENT_DATA_API);
  const dataLevel = hardData ? 'error' : 'warn';
  const agentsDir = join(absDir, 'agents');
  if (existsSync(agentsDir)) {
    const files = readdirSync(agentsDir);
    for (const f of files.filter((x) => x.endsWith('.meta.json'))) {
      const stem = f.slice(0, -'.meta.json'.length);
      let meta = null;
      try { meta = JSON.parse(readFileSync(join(agentsDir, f), 'utf8')); }
      catch { push('error', `agents/${f}: invalid JSON`); continue; }
      const key = typeof meta?.key === 'string' ? meta.key : '';
      if (!KEY_RE.test(key)) { push('error', `agents/${f}: "${key}" must be a valid agent key (letters/digits/_-)`); continue; }
      if (key !== stem) push('error', `agents/${f}: key "${key}" must match the filename stem "${stem}"`);
      if (!files.includes(`${stem}.md`)) push('error', `agents/${f}: missing sibling ${stem}.md`);
      const afErr = badAgentFile(meta.agentFile, agentsDir);
      if (afErr) { push('error', `agents/${f}: "agentFile" ${afErr}`); ungatedKeys.add(key); continue; }
      if (Number(meta.metaVersion) !== 2) { push(dataLevel, `agents/${f}: ${NOT_META_V2}`); ungatedKeys.add(key); continue; }
      const { errors } = validateMetaV2(meta);
      for (const e of errors) push('error', `agents/${f}: ${e}`);
      if (errors.length) { ungatedKeys.add(key); continue; }
      if (modelRoleProblem(meta)) push('warn', `agents/${f}: ${modelRoleProblem(meta)}`);
      agentKeys.add(key);
      ownMetas.push(normalizeAgentMeta(meta).meta);

      if (meta.ask !== undefined && meta.ask !== null) {
        const askLevel = strict ? 'error' : 'warn';
        const blockDrops = normalizeAskBlock(meta.ask).dropped.filter((d) => d.id === '*');
        let declaredForms = 0;
        if (blockDrops.length) {
          for (const d of blockDrops) push(askLevel, `agents/${f}: ask: ${d.reason}`);
        } else {
          const declared = meta.ask.forms && typeof meta.ask.forms === 'object' ? meta.ask.forms : {};
          const ids = Object.keys(declared);
          declaredForms = ids.length;
          if (ids.length > ASK_LIMITS.formsPerAgent) {
            push(askLevel, `agents/${f}: ask.forms: at most ${ASK_LIMITS.formsPerAgent} forms per agent`);
          }
          for (const id of ids) {
            for (const e of validateFormDef(declared[id], { id }).errors) {
              push(askLevel, `agents/${f}: ask.forms."${id}"${e.path ? ` ${e.path}` : ''}: ${e.message}`);
            }
          }
        }
        if (declaredForms && !(Number(negotiatedApi(raw && raw.engines ? raw.engines['worca-cc-api'] : '')) >= WORCA_ASK_FORMS_API)) {
          push('warn', `agents/${f}: ${ASK_NEEDS_API_4}`);
        }
      }
    }
    for (const f of files.filter((x) => x.endsWith('.md'))) {
      const stem = f.slice(0, -3);
      if (!files.includes(`${stem}.meta.json`)) {
        push('warn', `agents/${f}: no ${stem}.meta.json sidecar; the registry will ignore it`);
      }
    }
  }

  const scriptKeys = new Set();
  const ungatedScriptKeys = new Set();
  const ownScriptMetas = [];
  const scriptsDir = join(absDir, 'scripts');
  if (existsSync(scriptsDir)) {
    const files = readdirSync(scriptsDir);
    for (const f of files.filter((x) => x.endsWith('.meta.json'))) {
      const stem = f.slice(0, -'.meta.json'.length);
      let meta = null;
      try { meta = JSON.parse(readFileSync(join(scriptsDir, f), 'utf8')); }
      catch { push('error', `scripts/${f}: invalid JSON`); continue; }
      const key = typeof meta?.key === 'string' ? meta.key : '';
      if (!KEY_RE.test(key)) { push('error', `scripts/${f}: "${key}" must be a valid script key (letters/digits/_-)`); continue; }
      if (key !== stem) push('error', `scripts/${f}: key "${key}" must match the filename stem "${stem}"`);
      if (Number(meta.metaVersion) !== 2) { push(dataLevel, `scripts/${f}: ${NOT_META_V2}`); ungatedScriptKeys.add(key); continue; }
      const { errors } = validateScriptMetaV2(meta);
      for (const e of errors) push('error', `scripts/${f}: ${e}`);
      if (errors.length) { ungatedScriptKeys.add(key); continue; }
      const norm = normalizeScriptMeta(meta).meta;
      const entries = typeof norm.file === 'string' ? [norm.file] : norm.file ? Object.values(norm.file) : [];
      let fileOk = true;
      for (const rel of entries) {
        if (isAbsolute(rel) || /[\\/]/.test(rel) || rel.includes('..') || !resolve(scriptsDir, rel).startsWith(resolve(scriptsDir) + sep)) {
          push('error', `scripts/${f}: file must be a plain basename inside scripts/ (got "${rel}")`); fileOk = false; continue;
        }
        if (!existsSync(join(scriptsDir, rel))) { push('error', `scripts/${f}: file "${rel}" not found in scripts/`); fileOk = false; }
      }
      if (!fileOk) { ungatedScriptKeys.add(key); continue; }
      scriptKeys.add(key);
      ownScriptMetas.push(norm);
      const casesFile = join(scriptsDir, `${key}.tests.json`);
      if (existsSync(casesFile)) {
        let rawCases = null;
        try { rawCases = JSON.parse(readFileSync(casesFile, 'utf8')); }
        catch { push('error', `scripts/${key}.tests.json: invalid JSON`); continue; }
        for (const e of normalizeCases(rawCases, norm, { shipped: true }).errors) {
          push('error', `scripts/${key}.tests.json: ${e}`);
        }
      }
    }
    for (const f of files.filter((x) => x.endsWith('.tests.json'))) {
      const stem = f.slice(0, -'.tests.json'.length);
      if (!files.includes(`${stem}.meta.json`)) push('error', `scripts/${f}: no ${stem}.meta.json beside it`);
    }
  }

  const skillsDir = join(absDir, 'skills');
  if (existsSync(skillsDir)) {
    for (const d of readdirSync(skillsDir, { withFileTypes: true })) {
      if (d.isDirectory() && !existsSync(join(skillsDir, d.name, 'SKILL.md'))) {
        push('error', `skills/${d.name}: missing SKILL.md`);
      }
    }
  }

  const wfDir = join(absDir, 'workflows');
  if (existsSync(wfDir)) {
    const hostMetas = Array.isArray(builtinMetas) ? builtinMetas : builtinAgentMetas();
    const hostKeys = new Set(hostMetas.map((m) => m.key));
    const hostScriptMetas = builtinScriptMetas();
    const hostScriptKeys = new Set(hostScriptMetas.map((m) => m.key));
    const portsFn = portsFnFor(indexByKey([...hostMetas, ...ownMetas]), indexByKey([...hostScriptMetas, ...ownScriptMetas]));
    for (const f of readdirSync(wfDir).filter((x) => x.endsWith('.json'))) {
      let tpl = null;
      try { tpl = JSON.parse(readFileSync(join(wfDir, f), 'utf8')); }
      catch { push('error', `workflows/${f}: invalid JSON`); continue; }
      if (Number(tpl?.version) !== 2) { push(dataLevel, `workflows/${f}: ${NOT_GRAPH_V2}`); continue; }
      const nodes = Array.isArray(tpl.nodes) ? tpl.nodes : [];
      const agentRefs = nodes.filter((n) => n && n.kind === 'agent').map((n) => n.key).filter(Boolean);
      const scriptRefs = nodes.filter((n) => n && n.kind === 'script').map((n) => n.key).filter(Boolean);
      let unresolved = false;
      for (const k of new Set(agentRefs)) {
        if (agentKeys.has(k) || hostKeys.has(k) || goneStepText(k)) continue;
        if (ungatedKeys.has(k)) {
          push(dataLevel, `workflows/${f}: references agent key "${k}" whose sidecar is not a valid meta v2 sidecar`);
        } else {
          push('error', `workflows/${f}: references agent key "${k}" which is neither a built-in nor shipped by this plugin`);
        }
        unresolved = true;
      }
      for (const k of new Set(scriptRefs)) {
        if (scriptKeys.has(k) || hostScriptKeys.has(k)) continue;
        if (ungatedScriptKeys.has(k)) push(dataLevel, `workflows/${f}: references script key "${k}" whose sidecar is not a valid meta v2 sidecar`);
        else push('error', `workflows/${f}: references script key "${k}" which is neither a built-in nor shipped by this plugin`);
        unresolved = true;
      }
      if (unresolved) continue;
      const { errors, warnings } = validateGraph(
        { ...tpl, nodes, wires: Array.isArray(tpl.wires) ? tpl.wires : [] }, portsFn,
      );
      for (const e of errors) push(blocksSaving(e) ? 'error' : 'warn', `workflows/${f}: ${e.code}: ${e.message}`);
      for (const w of warnings) push('warn', `workflows/${f}: ${w.code}: ${w.message}`);
    }
  }

  for (const rel of findEscapingSymlinks(absDir)) push('error', `symlink escapes the plugin dir: ${rel}`);

  return { ok: manifest !== null && !problems.some((p) => p.level === 'error'), manifest, problems };
}
