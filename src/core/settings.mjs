import { CHAT_SOURCE_BRANCH_MODES, SOURCE_BRANCH_TEXT, isFixedBranchName } from '../shared/chat-source-branch.mjs';
import { RUN_START_MODES } from '../shared/chat-run-start.mjs';
import { mkdir } from 'node:fs/promises';
import { suggestModelHandle, runsOn, effortsOn } from '../shared/connections.mjs';
export { suggestModelHandle };
import { readFileSync, existsSync, statSync, chmodSync, readdirSync } from 'node:fs';
import { readJsonFileSync } from './json-file.mjs';
import { jsonFileProblem, readJsonToChange } from './json-store.mjs';
import { writeJsonAtomic } from './json-atomic.mjs';
import { join, resolve, dirname } from 'node:path';
import { availableParallelism } from 'node:os';
import { defaultRoot, settingsFile, getWorcaRoot, homeGuarded, refuseRealHomeWrite } from './home.mjs';
import {
  EFFORTS, effortsForEngine, defaultEffortsFor, MODEL_ENGINES, RUN_ENGINES, ASK_ENGINES, HELPER_ENGINES, OWN_SIGNIN_ENGINES, aModelOf, ownSignInNote, modelIdProblem, SUBAGENT_MODELS, isReservedModelEnvKey, assertModelCost, envFlag, envOptIn,
  OPENCODE_ZEN_RE, AGY_FIXED_EFFORT_RE,
  assertModelUpstream, upstreamEnvConflict, modelEnvRef, codexUpstreamProblem,
  UPSTREAM_PROVIDERS, COPILOT_ACCOUNT_TYPES, DEFAULT_PROVIDER_CONCURRENCY, MAX_PROVIDER_CONCURRENCY,
  isUpstreamBaseUrl, REASONING_EFFORT_LEVELS, OPENROUTER_SORTS, isReadableModelEnvKey, maskModelEnvValue,
} from './model-env.mjs';
import { isVaultRef } from './secrets/refs.mjs';
import { refsDropped, resolveSettingsSecretSync, settingsSecretField, settingsSecretRefs, settingsSecretSlots } from './secrets/settings-resolver.mjs';
import { MODEL_ROLES } from '../shared/model-roles.mjs';
import { GHE_COM_ACCOUNT_TYPE, normalizeGheHost, copilotBlockHost } from './ghe-host.mjs';
import { listPriceFor } from './list-prices.mjs';
import { isCodexBuiltinId } from './codex-catalog.mjs';
import { engineLabel, ENGINE_NAMES, pinsSubagentModel } from '../shared/engine-switch.mjs';
import { validateNightPatch, NIGHT_TOGGLES } from './night/config.mjs';
import { normalizeDomainList, normalizeDomainPattern, domainError, DOMAIN_LIST_MAX, RESERVED_KEY_VAR } from './web-allowlist.mjs';
import { normaliseDimensions } from '../shared/tag-dimensions.mjs';
import { REMOVED_FLAGS, wasFlag } from '../shared/flags/registry.mjs';
import { isGuideAreaId } from '../shared/how-it-works/areas.mjs';
import { isExecEnvName, execEnvNames } from './exec-env/index.mjs';
import { DEFAULT_E2B_MAX_SANDBOXES, DEFAULT_E2B_MAX_WAIT_MIN } from './exec-env/e2b-config.mjs';
import { DEFAULT_DOCKER_MAX_SANDBOXES, DEFAULT_DOCKER_MAX_WAIT_MIN, sandboxResources } from './exec-env/backends/docker.mjs';
import { normalizePins, storedPins } from '../shared/home-pins.mjs';
import { DEFAULT_PATTERN, DEFAULT_TYPES, TYPE_RE, patternProblem } from '../shared/naming/pattern.mjs';
import { IMAGE_SERVICES, IMAGE_SHAPES, originOf } from '../shared/image-services.mjs';
import { isObj } from '../shared/is.mjs';
export { IMAGE_SERVICES, IMAGE_SHAPES };
export { defaultRoot, settingsFile, getWorcaRoot, homeGuarded };

export function readSettings() {
  return readJsonFileSync(settingsFile(), {}, { accept: 'record' });
}

const HOLDS = { holds: (s) => (!Array.isArray(s.models ?? []) ? 'has "models" that are no list' : isObj(s.providers ?? {}) || 'has "providers" that are no object') };
// Why: A setter that starts from readSettings() loses every setting when that one read fails.
export const settingsToChange = () => readJsonToChange(settingsFile(), HOLDS);

export const settingsProblem = () => jsonFileProblem(settingsFile(), HOLDS);

export function warnSettingsProblem() {
  const problem = settingsProblem();
  if (problem) console.error(`[worca] ${problem}. Until then nothing is saved in it, and Worca goes by its defaults for what it cannot read`);
}

export const DEFAULT_RUN_ROOT_MODE = 'detached';

export function runRootMode() {
  const env = process.env.WORCA_RUN_ROOT;
  const cfg = readSettings().runRootMode;
  const raw = (env && env.trim()) || (typeof cfg === 'string' && cfg.trim()) || DEFAULT_RUN_ROOT_MODE;
  if (raw === 'detached' || raw === 'legacy') return raw;
  console.warn(`[worca] invalid run-root mode ${JSON.stringify(raw)}; using ${DEFAULT_RUN_ROOT_MODE}`);
  return DEFAULT_RUN_ROOT_MODE;
}

function expandTilde(p) {
  return p.startsWith('~') ? join(defaultRoot(), p.slice(1)) : p;
}

// Why: An await between a setter's read and this write lets two saves at the same moment drop each other's change.
async function persistSettings(settings, { beforeRename, release = true } = {}) {
  refuseRealHomeWrite(settingsFile());
  const before = settingsSecretRefs(settingsToChange());
  dropFlags(settings, REMOVED_FLAGS);
  writeJsonAtomic(settingsFile(), settings, { mode: 0o600, beforeRename });
  if (release && before.length) await releaseDroppedSettingsRefs(refsDropped(before, settingsSecretRefs(settings)));
}

async function releaseDroppedSettingsRefs(dropped) {
  if (!dropped.length) return;
  try {
    const { vaultInUse } = await import('./secrets/flag.mjs');
    if (!vaultInUse()) return;
    const { releaseStoreRefs, LOCKLESS_GRACE_MS } = await import('./secrets/store-vault.mjs');
    // Why: A tolerant read takes a damaged file for one without references, and keys still in use would be removed.
    const held = () => new Set(settingsSecretRefs(JSON.parse(readFileSync(settingsFile(), 'utf8'))).map((r) => r.ref));
    await releaseStoreRefs('settings', dropped, { stillReferenced: (ref) => held().has(ref), graceMs: LOCKLESS_GRACE_MS,
      scope: () => true });
  // Why: The write has already landed: an error here would report a saved setting as not saved.
  } catch {}
}

const SETTINGS_TMP_RE = /^settings\.json\.[0-9a-f]{8}\.tmp$/;

export function tightenSettingsFileMode({ platform = process.platform, chmod = chmodSync, stat = statSync } = {}) {
  if (platform === 'win32') return { changed: false, reason: 'windows' };
  if (homeGuarded()) return { changed: false, reason: 'missing' };
  const file = settingsFile();
  let changed = false;
  const tighten = (p) => { const st = stat(p); if (st.isFile() && st.mode & 0o077) { chmod(p, 0o600); changed = true; } };
  let missing = false;
  try {
    try { tighten(file); } catch (err) {
      if (err?.code !== 'ENOENT') throw err;
      missing = true;
    }
    const dir = dirname(file);
    let names = [];
    try { names = readdirSync(dir); } catch (err) { if (err?.code !== 'ENOENT') throw err; }
    for (const name of names) {
      if (!SETTINGS_TMP_RE.test(name)) continue;
      // Why: A save renames its copy away meanwhile: an error for it would leave the
      // other copies, which hold keys, readable by others.
      try { tighten(join(dir, name)); } catch (err) { if (err?.code !== 'ENOENT') throw err; }
    }
    if (missing) return { changed: false, reason: 'missing' };
  } catch (err) {
    const code = err?.code || 'error';
    console.warn(`[worca] could not make settings.json owner-only (${code}); run chmod 600 on it or fix its owner`);
    return { changed: false, reason: 'error', code };
  }
  return changed ? { changed: true } : { changed: false, reason: 'already' };
}

export async function writeSettingsKeys(values) {
  const settings = settingsToChange();
  for (const [k, v] of Object.entries(values)) { if (v === undefined) delete settings[k]; else settings[k] = v; }
  await persistSettings(settings);
  return Object.keys(values);
}

export async function setWorcaRoot(input) {
  const raw = typeof input === 'string' ? input.trim() : '';
  const base = raw ? resolve(expandTilde(raw)) : '';

  if (base) {
    if (existsSync(base) && !statSync(base).isDirectory()) {
      throw new Error('path is not a directory');
    }
  }
  (await rootGuard(base))(settingsToChange());

  if (base) {
    try {
      await mkdir(join(base, '.worca-cc'), { recursive: true });
    } catch (err) {
      throw new Error(`cannot use this folder as the Worca CC root: ${err.message}`);
    }
  }

  const assertKept = await rootGuard(base);
  // Why: Settings read before the awaits above miss a key vaulted meanwhile: the new root could not open it.
  const settings = settingsToChange();
  assertKept(settings);
  if (base) settings.root = base; else delete settings.root;
  await persistSettings(settings);
  return { root: settings.root || '', default: defaultRoot() };
}

const ROOT_REFUSALS = Object.freeze({
  held: 'saved keys are in the secret vault of the current folder. Stop Worca, run `worca secrets export` in a terminal, '
    + 'start Worca, change the folder, then turn the vault on again.',
  unknown: 'Worca cannot open the secret vault of the current folder to check whether saved keys are in it. Unlock the '
    + 'OS key store (`worca secrets status` says why), then try again.',
});

async function rootGuard(base) {
  if (!settingsSecretRefs(readSettings()).length) return () => {};
  const { rootChangeCheck } = await import('./secrets/settings-vault.mjs');
  const check = await rootChangeCheck(getWorcaRoot(), base);
  return (settings) => {
    let why;
    try { why = check.strands(settings); } finally { check.done(); }
    if (why) throw Object.assign(new Error(`The Worca root was not changed: ${ROOT_REFUSALS[why]}`), { code: 'VAULT_ROOT_KEYS' });
  };
}

export function getProjectsRoot() {
  const env = process.env.WORCA_PROJECTS_ROOT;
  if (env && env.trim()) return resolve(expandTilde(env.trim()));
  const r = readSettings().projectsRoot;
  return typeof r === 'string' && r.trim() ? resolve(expandTilde(r.trim())) : worcaProjectsFolder();
}

export function rawProjectsRoot() {
  const r = readSettings().projectsRoot;
  return typeof r === 'string' && r.trim() ? resolve(expandTilde(r.trim())) : '';
}

export function defaultProjectsRoot() {
  const env = process.env.WORCA_PROJECTS_ROOT;
  if (env && env.trim()) return resolve(expandTilde(env.trim()));
  return worcaProjectsFolder();
}

export function worcaProjectsFolder() {
  const env = process.env.WORCA_HOME;
  const base = env && env.trim() ? env : (getWorcaRoot() || defaultRoot());
  return join(resolve(base), '.worca-cc', 'projects');
}

export function projectsRootSource() {
  const env = process.env.WORCA_PROJECTS_ROOT;
  if (env && env.trim()) return 'env';
  const r = readSettings().projectsRoot;
  return typeof r === 'string' && r.trim() ? 'settings' : 'default';
}

export async function setProjectsRoot(input) {
  const raw = typeof input === 'string' ? input.trim() : '';
  const settings = settingsToChange();

  if (!raw) {
    delete settings.projectsRoot;
  } else {
    const base = resolve(expandTilde(raw));
    if (!existsSync(base)) throw new Error('path does not exist');
    if (!statSync(base).isDirectory()) throw new Error('path is not a directory');
    settings.projectsRoot = base;
  }

  await persistSettings(settings);
  return { projectsRoot: settings.projectsRoot || '', default: defaultProjectsRoot() };
}

export const DEFAULT_CONTEXT_MAX_BYTES_PER_FILE = 20480;
export const DEFAULT_CONTEXT_MAX_BYTES_TOTAL = 65536;
export const DEFAULT_SKILL_MOUNT = 'copy';

const SKILL_MOUNTS = ['copy', 'symlink'];

const isByteCap = (v) => typeof v === 'number' && Number.isSafeInteger(v) && v > 0;

function readByteCap(key, fallback) {
  const v = readSettings()[key];
  if (v === undefined) return fallback;
  if (isByteCap(v)) return v;
  console.warn(`[worca] invalid ${key} ${JSON.stringify(v)}; using ${fallback}`);
  return fallback;
}

export function contextMaxBytesPerFile(scope) {
  const p = projectOverride('contextMaxBytesPerFile', scope); if (p !== undefined) return p;
  return readByteCap('contextMaxBytesPerFile', DEFAULT_CONTEXT_MAX_BYTES_PER_FILE);
}

export function contextMaxBytesTotal(scope) {
  const p = projectOverride('contextMaxBytesTotal', scope); if (p !== undefined) return p;
  return readByteCap('contextMaxBytesTotal', DEFAULT_CONTEXT_MAX_BYTES_TOTAL);
}

export const DEFAULT_MEMORY_SOFT_BYTES_PER_FILE = 8192;
export const DEFAULT_MEMORY_HARD_BYTES_PER_FILE = 32768;
export const DEFAULT_MEMORY_MAX_FILES_PER_SCOPE = 50;
export const DEFAULT_MEMORY_HOOK_MAX_CHARS = 160;
export const DEFAULT_MEMORY_TEAM_MAX_FILES = 50;

export const DEFAULT_MEMORY_DEFRAG_WRITES = 10;
export const DEFAULT_MEMORY_DEFRAG_FILES = 30;
export const DEFAULT_MEMORY_DEFRAG_BYTES_PCT = 60;
export const DEFAULT_MEMORY_DEFRAG_ALWAYS_ON_BYTES = 16384;

function memoryBlock() {
  const block = readSettings().memory;
  return block && typeof block === 'object' && !Array.isArray(block) ? block : {};
}
function readMemoryCap(key, fallback) {
  const v = memoryBlock()[key];
  if (v === undefined) return fallback;
  if (isByteCap(v)) return v;
  console.warn(`[worca] invalid memory.${key} ${JSON.stringify(v)}; using ${fallback}`);
  return fallback;
}
let warnedDefragBlock = false;
function readDefragThreshold(key, fallback, { pct = false } = {}) {
  const d = memoryBlock().defrag;
  const isBlock = Boolean(d) && typeof d === 'object' && !Array.isArray(d);
  if (d !== undefined && !isBlock) {
    if (!warnedDefragBlock) {
      warnedDefragBlock = true;
      console.warn(`[worca] invalid memory.defrag ${JSON.stringify(d)}; using the defaults`);
    }
    return fallback;
  }
  const v = isBlock ? d[key] : undefined;
  if (v === undefined) return fallback;
  if (isByteCap(v) && (!pct || v <= 100)) return v;
  console.warn(`[worca] invalid memory.defrag.${key} ${JSON.stringify(v)}; using ${fallback}`);
  return fallback;
}

export function memoryCaps(scope) {
  return {
    softBytesPerFile: projectOverride('memory.softBytesPerFile', scope) ?? readMemoryCap('softBytesPerFile', DEFAULT_MEMORY_SOFT_BYTES_PER_FILE),
    hardBytesPerFile: projectOverride('memory.maxBytesPerFile', scope) ?? readMemoryCap('maxBytesPerFile', DEFAULT_MEMORY_HARD_BYTES_PER_FILE),
    maxFilesPerScope: projectOverride('memory.maxFilesPerScope', scope) ?? readMemoryCap('maxFilesPerScope', DEFAULT_MEMORY_MAX_FILES_PER_SCOPE),
    hookMaxChars: projectOverride('memory.hookMaxChars', scope) ?? readMemoryCap('hookMaxChars', DEFAULT_MEMORY_HOOK_MAX_CHARS),
    teamMaxFiles: projectOverride('memory.teamMaxFiles', scope) ?? readMemoryCap('teamMaxFiles', DEFAULT_MEMORY_TEAM_MAX_FILES),
    defrag: {
      writes: projectOverride('memory.defrag.writes', scope) ?? readDefragThreshold('writes', DEFAULT_MEMORY_DEFRAG_WRITES),
      files: projectOverride('memory.defrag.files', scope) ?? readDefragThreshold('files', DEFAULT_MEMORY_DEFRAG_FILES),
      bytesPct: projectOverride('memory.defrag.bytesPct', scope) ?? readDefragThreshold('bytesPct', DEFAULT_MEMORY_DEFRAG_BYTES_PCT, { pct: true }),
      alwaysOnBytes: projectOverride('memory.defrag.alwaysOnBytes', scope) ?? readDefragThreshold('alwaysOnBytes', DEFAULT_MEMORY_DEFRAG_ALWAYS_ON_BYTES),
    },
  };
}

export function teamMemoryEnabled(scope) { return teamMemoryLoad(scope) !== 'local'; }
export function teamMemoryLoad(scope) {
  const v = projectOverride('memory.team', scope);
  return v === true ? 'both' : v === TEAM_MEMORY_ONLY ? 'team' : 'local';
}
export const TEAM_MEMORY_ONLY = 'only';

const DEFRAG_MODEL_MAX_LEN = 200;
const UNSET_PAIR = Object.freeze({ model: null, effort: null });
const warnedDefragModel = new Set();
function warnDefragModelOnce(key, value, tail) {
  const id = `${key}:${JSON.stringify(value)}`;
  if (warnedDefragModel.has(id)) return;
  warnedDefragModel.add(id);
  console.warn(`[worca] invalid memory.defrag.${key} ${JSON.stringify(value)}; ${tail}`);
}

export function memoryDefragModel() {
  if (homeGuarded()) return { ...UNSET_PAIR };
  const d = memoryBlock().defrag;
  if (!d || typeof d !== 'object' || Array.isArray(d)) return { ...UNSET_PAIR };
  const m = d.model;
  if (m === undefined) return { ...UNSET_PAIR };
  if (typeof m !== 'string' || !m.trim() || m.length > DEFRAG_MODEL_MAX_LEN) {
    warnDefragModelOnce('model', m, 'defragment runs use the workflow default');
    return { ...UNSET_PAIR };
  }
  const e = d.effort;
  const effort = typeof e === 'string' && EFFORTS.includes(e) ? e : null;
  if (e !== undefined && effort === null) warnDefragModelOnce('effort', e, 'defragment runs use the model\'s default effort');
  return { model: m.trim(), effort };
}

export function assertMemoryDefragModelInput(input, models = null) {
  return assertModelPairInput('memoryDefrag', input, models);
}

function assertModelPairInput(key, input, models) {
  if (input === '' || input === null || input === undefined) return null;
  if (typeof input !== 'object' || Array.isArray(input)) throw new Error(`${key} must be { model, effort } or null`);
  const blank = (v) => v === null || v === undefined || (typeof v === 'string' && !v.trim());
  if (blank(input.model)) {
    if (!blank(input.effort)) throw new Error(`${key}.effort needs a model; an effort without a model means nothing`);
    return null;
  }
  if (typeof input.model !== 'string' || !input.model.trim() || input.model.length > DEFRAG_MODEL_MAX_LEN) {
    throw new Error(`${key}.model must be a catalog model id`);
  }
  const effortIn = typeof input.effort === 'string' ? input.effort.trim() : input.effort;
  if (!blank(effortIn) && !EFFORTS.includes(effortIn)) {
    throw new Error(`${key}.effort must be one of ${EFFORTS.join(' | ')}`);
  }
  let model = input.model.trim();
  const effort = blank(effortIn) ? null : effortIn;
  if (Array.isArray(models)) {
    const hit = models.find((m) => m && typeof m.id === 'string' && m.id.toLowerCase() === model.toLowerCase());
    if (!hit) throw new Error(`unknown model "${model}"; add it to the catalog first`);
    model = hit.id;
    if (effort && !(Array.isArray(hit.efforts) && hit.efforts.includes(effort))) {
      throw new Error(`${model} does not offer effort "${effort}"`);
    }
  }
  return { model, effort };
}

export async function setMemoryDefragModel(input, { models = null } = {}) {
  const pair = assertMemoryDefragModelInput(input, models);
  const settings = settingsToChange();
  const memory = isObj(settings.memory) ? { ...settings.memory } : {};
  const defrag = isObj(memory.defrag) ? { ...memory.defrag } : {};
  delete defrag.model;
  delete defrag.effort;
  if (pair) {
    defrag.model = pair.model;
    if (pair.effort) defrag.effort = pair.effort;
  }
  if (Object.keys(defrag).length) memory.defrag = defrag; else delete memory.defrag;
  if (Object.keys(memory).length) settings.memory = memory; else delete settings.memory;
  await persistSettings(settings);
  return { memoryDefrag: memoryDefragModel() };
}

const warnedWorkspaceScan = new Set();

export function workspaceScanModels() {
  if (homeGuarded()) return null;
  const s = readSettings();
  const raw = s && s.workspaces && typeof s.workspaces === 'object' && !Array.isArray(s.workspaces) ? s.workspaces.scan : undefined;
  if (raw === undefined) return null;
  try {
    return assertWorkspaceScanInput(raw);
  } catch (err) {
    const id = JSON.stringify(raw);
    if (!warnedWorkspaceScan.has(id)) {
      warnedWorkspaceScan.add(id);
      console.warn(`[worca] invalid workspaces.scan ${id}; ${err.message}; scans use the default models`);
    }
    return null;
  }
}

export function assertWorkspaceScanInput(input, models = null, { allowNullScan = false } = {}) {
  if (input === '' || input === null || input === undefined) return null;
  if (typeof input !== 'object' || Array.isArray(input)) {
    throw new Error('workspaceScan must be { engine?, scanModel, scanEffort, agentModel, agentEffort } or null');
  }
  const s = (v) => (typeof v === 'string' ? v.trim() : '');
  const engineRaw = input.engine === null || input.engine === undefined ? '' : input.engine;
  if (typeof engineRaw !== 'string' || (engineRaw.trim() && !ENGINE_NAMES.includes(engineRaw.trim())) || engineRaw.trim() === 'mock') {
    throw new Error(`workspaceScan.engine must be one of ${ENGINE_NAMES.join(' | ')}`);
  }
  const engine = engineRaw.trim();
  const E = engine || 'claude';
  let scanModel = s(input.scanModel);
  const scanEffort = s(input.scanEffort) || null;
  const agentModel = s(input.agentModel);
  const agentEffort = s(input.agentEffort);
  if (allowNullScan && (input.scanModel === null || input.scanModel === undefined)) scanModel = null;
  else if (!scanModel || scanModel.length > DEFRAG_MODEL_MAX_LEN) throw new Error('workspaceScan.scanModel must be a catalog model id');
  if (!Array.isArray(models) && scanEffort) {
    const list = effortsForEngine(E);
    if (!list.includes(scanEffort)) throw new Error(`workspaceScan.scanEffort must be one of ${list.join(' | ')}`);
  }
  let outAgentModel = null;
  let outAgentEffort = null;
  if (pinsSubagentModel(E)) {
    if (!SUBAGENT_MODELS.includes(agentModel)) throw new Error(`workspaceScan.agentModel must be one of ${SUBAGENT_MODELS.join(' | ')}`);
    if (!EFFORTS.includes(agentEffort)) throw new Error(`workspaceScan.agentEffort must be one of ${EFFORTS.join(' | ')}`);
    outAgentModel = agentModel; outAgentEffort = agentEffort;
  } else {
    if (agentModel && (!scanModel || agentModel.toLowerCase() !== scanModel.toLowerCase())) {
      throw new Error(`workspaceScan.agentModel: project agents on ${engineLabel(E)} run on the scan model; leave it empty`);
    }
    if (agentEffort) throw new Error(`workspaceScan.agentEffort: project agents on ${engineLabel(E)} run on the scan model; leave it empty`);
  }
  if (Array.isArray(models) && scanModel) {
    const hit = models.find((m) => m && typeof m.id === 'string' && m.id.toLowerCase() === scanModel.toLowerCase());
    if (!hit) throw new Error(`unknown model "${scanModel}"; add it to the catalog first`);
    scanModel = hit.id;
    if (!runsOn(hit, E)) throw new Error(`${scanModel} does not run on ${engineLabel(E)}; pick a model that engine runs`);
    const offered = E === 'claude' ? hit.efforts : effortsOn(hit, E);
    if (scanEffort && !(Array.isArray(offered) && offered.includes(scanEffort))) {
      throw new Error(`${scanModel} does not offer effort "${scanEffort}" on ${engineLabel(E)}`);
    }
  }
  const c = input.allowUnguardedEngine;
  if (c !== undefined && c !== null && typeof c !== 'boolean') throw new Error('workspaceScan.allowUnguardedEngine must be true or absent');
  const consent = c === true && E !== 'claude';
  return { scanModel, scanEffort, agentModel: outAgentModel, agentEffort: outAgentEffort, ...(engine ? { engine } : {}), ...(consent ? { allowUnguardedEngine: true } : {}) };
}

export async function setWorkspaceScanModels(input, { models = null } = {}) {
  const checked = assertWorkspaceScanInput(input, models);
  const { allowUnguardedEngine: _consent, ...pick } = checked || {};
  const settings = settingsToChange();
  const ws = isObj(settings.workspaces) ? { ...settings.workspaces } : {};
  if (checked) ws.scan = pick; else delete ws.scan;
  if (Object.keys(ws).length) settings.workspaces = ws; else delete settings.workspaces;
  await persistSettings(settings);
  return { workspaceScan: workspaceScanModels() };
}

export function runUserClaudeSettings(scope) {
  const p = projectOverride('runUserClaudeSettings', scope); if (typeof p === 'boolean') return p;
  return readSettings().runUserClaudeSettings === true;
}

export function skillMount(scope) {
  const p = projectOverride('skillMount', scope); if (p !== undefined) return p;
  const v = readSettings().skillMount;
  if (v === undefined) return DEFAULT_SKILL_MOUNT;
  if (SKILL_MOUNTS.includes(v)) return v;
  console.warn(`[worca] invalid skillMount ${JSON.stringify(v)}; using ${DEFAULT_SKILL_MOUNT}`);
  return DEFAULT_SKILL_MOUNT;
}

async function setByteCap(key, input, fallback) {
  const settings = settingsToChange();
  if (input === '' || input === null || input === undefined) {
    delete settings[key];
  } else if (isByteCap(input)) {
    settings[key] = input;
  } else {
    throw new Error(`${key} must be a positive integer number of bytes`);
  }
  await persistSettings(settings);
  return { [key]: readByteCap(key, fallback) };
}

export const setContextMaxBytesPerFile = (input) =>
  setByteCap('contextMaxBytesPerFile', input, DEFAULT_CONTEXT_MAX_BYTES_PER_FILE);

export const setContextMaxBytesTotal = (input) =>
  setByteCap('contextMaxBytesTotal', input, DEFAULT_CONTEXT_MAX_BYTES_TOTAL);

export async function setSkillMount(input) {
  const settings = settingsToChange();
  if (input === '' || input === null || input === undefined) {
    delete settings.skillMount;
  } else if (SKILL_MOUNTS.includes(input)) {
    settings.skillMount = input;
  } else {
    throw new Error(`skillMount must be one of ${SKILL_MOUNTS.join(' | ')}`);
  }
  await persistSettings(settings);
  return { skillMount: skillMount() };
}

export const COST_RESET_PERIODS = ['weekly', 'monthly'];
export const DEFAULT_COST_RESET_PERIOD = 'monthly';

const isUsdCap = (v) => typeof v === 'number' && Number.isFinite(v) && v > 0;

function readUsdCap(key) {
  const v = readSettings()[key];
  if (v === undefined) return null;
  if (isUsdCap(v)) return v;
  console.warn(`[worca] invalid ${key} ${JSON.stringify(v)}; treating as unset (no limit)`);
  return null;
}

export function pipelineCostLimitUsd(scope) { return projectOverride('pipelineCostLimitUsd', scope) ?? readUsdCap('pipelineCostLimitUsd'); }
export function totalCostLimitUsd() { return readUsdCap('totalCostLimitUsd'); }

export function humanEstimateOverrides() {
  const v = readSettings().humanEstimate;
  return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
}

export function costLimitResetPeriod() {
  const v = readSettings().costLimitResetPeriod;
  if (v === undefined) return DEFAULT_COST_RESET_PERIOD;
  if (COST_RESET_PERIODS.includes(v)) return v;
  console.warn(`[worca] invalid costLimitResetPeriod ${JSON.stringify(v)}; using ${DEFAULT_COST_RESET_PERIOD}`);
  return DEFAULT_COST_RESET_PERIOD;
}

const isClearInput = (v) => v === '' || v === null || v === undefined;

function assertUsdCapInput(key, input) {
  if (!isClearInput(input) && !isUsdCap(input)) {
    throw new Error(`${key} must be a positive number of USD`);
  }
}

function assertResetPeriodInput(input) {
  if (!isClearInput(input) && !COST_RESET_PERIODS.includes(input)) {
    throw new Error(`costLimitResetPeriod must be one of ${COST_RESET_PERIODS.join(' | ')}`);
  }
}

export function assertCostLimitInputs(inputs = {}) {
  const has = (k) => Object.prototype.hasOwnProperty.call(inputs, k);
  if (has('pipelineCostLimitUsd')) assertUsdCapInput('pipelineCostLimitUsd', inputs.pipelineCostLimitUsd);
  if (has('totalCostLimitUsd')) assertUsdCapInput('totalCostLimitUsd', inputs.totalCostLimitUsd);
  if (has('costLimitResetPeriod')) assertResetPeriodInput(inputs.costLimitResetPeriod);
}

export const DEFAULT_ASK_MAX_TURNS = 400;
export const DEFAULT_ASK_MAX_BUDGET_USD = null;

const isAskMaxTurns = (v) => Number.isSafeInteger(v) && v >= 1 && v <= 500;
const isAskMaxBudget = (v) => typeof v === 'number' && Number.isFinite(v) && v >= 0.1 && v <= 100;

export function askMaxTurns(scope) {
  const p = projectOverride('askMaxTurns', scope); if (p !== undefined) return p;
  const v = readSettings().askMaxTurns;
  if (v === undefined) return DEFAULT_ASK_MAX_TURNS;
  if (isAskMaxTurns(v)) return v;
  console.warn(`[worca] invalid askMaxTurns ${JSON.stringify(v)}; using the default (${DEFAULT_ASK_MAX_TURNS})`);
  return DEFAULT_ASK_MAX_TURNS;
}

export function askMaxBudgetUsd(scope) {
  const p = projectOverride('askMaxBudgetUsd', scope); if (p !== undefined) return p;
  const v = readSettings().askMaxBudgetUsd;
  if (v === undefined) return DEFAULT_ASK_MAX_BUDGET_USD;
  if (v === null) return null;
  if (isAskMaxBudget(v)) return v;
  console.warn(`[worca] invalid askMaxBudgetUsd ${JSON.stringify(v)}; using the default (${DEFAULT_ASK_MAX_BUDGET_USD ?? 'no cap'})`);
  return DEFAULT_ASK_MAX_BUDGET_USD;
}

function assertAskMaxTurnsInput(input) {
  if (!isClearInput(input) && !isAskMaxTurns(input)) {
    throw new Error('askMaxTurns must be an integer between 1 and 500');
  }
}
function assertAskMaxBudgetInput(input) {
  if (input === '' || input === undefined || input === null) return;
  if (!isAskMaxBudget(input)) {
    throw new Error('askMaxBudgetUsd must be null (no cap) or a number between 0.1 and 100');
  }
}

export function assertAskLimitInputs(inputs = {}) {
  const has = (k) => Object.prototype.hasOwnProperty.call(inputs, k);
  if (has('askMaxTurns')) assertAskMaxTurnsInput(inputs.askMaxTurns);
  if (has('askMaxBudgetUsd')) assertAskMaxBudgetInput(inputs.askMaxBudgetUsd);
}

export async function setAskMaxTurns(input) {
  assertAskMaxTurnsInput(input);
  const settings = settingsToChange();
  if (isClearInput(input)) delete settings.askMaxTurns;
  else settings.askMaxTurns = input;
  await persistSettings(settings);
  return { askMaxTurns: askMaxTurns() };
}

export async function setAskMaxBudgetUsd(input) {
  assertAskMaxBudgetInput(input);
  const settings = settingsToChange();
  if (input === '' || input === undefined) delete settings.askMaxBudgetUsd;
  else settings.askMaxBudgetUsd = input;
  await persistSettings(settings);
  return { askMaxBudgetUsd: askMaxBudgetUsd() };
}

const isBool = (v) => typeof v === 'boolean';

function normalizeAskWebSearch(s) {
  if (s === null || s === undefined || s === '') return null;
  if (!isObj(s)) throw new Error('askWeb.search must be an object or null');
  const url = typeof s.url === 'string' ? s.url.trim() : '';
  if (!url) return null;
  let u; try { u = new URL(url.replace('{query}', 'q').replace('{key}', 'k')); } catch { throw new Error('askWeb.search.url is not a valid URL'); }
  if (u.protocol !== 'https:') throw new Error('askWeb.search.url must be an https URL');
  if (u.username || u.password) throw new Error('askWeb.search.url must not carry credentials');
  if (!url.includes('{query}')) throw new Error('askWeb.search.url must contain {query}');
  if (url.length > 500) throw new Error('askWeb.search.url is longer than 500 characters');
  const key = typeof s.key === 'string' ? s.key.trim() : '';
  const keyVar = key ? modelEnvRef(key) : null;
  if (key && !keyVar) throw new Error('askWeb.search.key must be a ${VAR} reference; worca never stores a search API key in settings.json');
  if (keyVar && RESERVED_KEY_VAR.test(keyVar)) throw new Error(`askWeb.search.key: ${keyVar} is a reserved variable name`);
  const keyHeader = typeof s.keyHeader === 'string' ? s.keyHeader.trim() : '';
  if (keyHeader && !/^[A-Za-z0-9-]{1,64}$/.test(keyHeader)) throw new Error('askWeb.search.keyHeader must be an HTTP header name');
  const keyPrefix = typeof s.keyPrefix === 'string' ? s.keyPrefix : '';
  if (keyPrefix.length > 20 || /[\r\n]/.test(keyPrefix)) throw new Error('askWeb.search.keyPrefix must be at most 20 characters on one line');
  if ((keyHeader || url.includes('{key}')) && !keyVar) throw new Error('askWeb.search.key is required when a key header or {key} is used');
  return { url, key, keyVar, keyHeader, keyPrefix };
}

export function assertAskWebInput(input) {
  if (!isObj(input)) throw new Error('askWeb must be an object');
  if (typeof input.enabled !== 'boolean') throw new Error('askWeb.enabled must be true or false');
  if (input.anyHost !== undefined && typeof input.anyHost !== 'boolean') throw new Error('askWeb.anyHost must be true or false');
  if (!Array.isArray(input.allowedDomains)) throw new Error('askWeb.allowedDomains must be a list');
  if (input.allowedDomains.length > DOMAIN_LIST_MAX) throw new Error(`askWeb.allowedDomains holds at most ${DOMAIN_LIST_MAX} entries`);
  const { domains, invalid } = normalizeDomainList(input.allowedDomains);
  if (invalid.length) throw new Error(`askWeb.allowedDomains: ${domainError(invalid[0])}`);
  return { enabled: input.enabled, anyHost: input.anyHost === true, allowedDomains: domains, search: normalizeAskWebSearch(input.search) };
}

let askWebWarned = null;
export function askWeb(scope) {
  const p = projectOverride('askWeb', scope);
  const raw = p !== undefined ? p : readSettings().askWeb;
  const off = { enabled: false, anyHost: false, allowedDomains: [], search: null };
  if (raw === undefined || raw === null) return off;
  try { return assertAskWebInput(isObj(raw) ? { enabled: raw.enabled, anyHost: raw.anyHost ?? false, allowedDomains: raw.allowedDomains ?? [], search: raw.search ?? null } : raw); }
  catch (err) {
    if (err.message !== askWebWarned) { askWebWarned = err.message; console.warn(`[worca] invalid askWeb setting (${err.message}); web access stays off`); }
    return off;
  }
}

export function askWebStoreShape(next) {
  return {
    enabled: next.enabled,
    ...(next.anyHost ? { anyHost: true } : {}),
    allowedDomains: next.allowedDomains,
    ...(next.search ? { search: { url: next.search.url, key: next.search.key, keyHeader: next.search.keyHeader, keyPrefix: next.search.keyPrefix } } : {}),
  };
}

export async function setAskWeb(input) {
  const settings = settingsToChange();
  if (input === null) { delete settings.askWeb; await persistSettings(settings); return { askWeb: askWeb() }; }
  settings.askWeb = askWebStoreShape(assertAskWebInput(input));
  await persistSettings(settings);
  return { askWeb: askWeb() };
}

export const SMART_NAMING_DEFAULTS = Object.freeze({
  suggestTitle: true, suggestBranch: true,
  pattern: DEFAULT_PATTERN, types: Object.freeze([...DEFAULT_TYPES]), trigger: 'debounce', addRunId: false,
});

export function assertSmartNamingInput(input) {
  if (!isObj(input)) throw new Error('smart run naming must be an object');
  const out = {};
  for (const k of ['suggestTitle', 'suggestBranch', 'addRunId']) {
    if (k in input) { if (typeof input[k] !== 'boolean') throw new Error(`${k} must be true or false`); out[k] = input[k]; }
  }
  if ('pattern' in input) { const p = patternProblem(input.pattern); if (p) throw new Error(p); out.pattern = input.pattern.trim(); }
  if ('types' in input) {
    const t = input.types;
    if (!Array.isArray(t) || !t.length || t.length > 20 || t.some((x) => typeof x !== 'string' || !TYPE_RE.test(x))) {
      throw new Error('types must be 1 to 20 short lowercase words');
    }
    out.types = [...new Set(t)];
  }
  if ('trigger' in input) { if (!['debounce', 'manual'].includes(input.trigger)) throw new Error('trigger must be debounce or manual'); out.trigger = input.trigger; }
  return out;
}

export function smartNaming(scope) {
  const user = readSettings().smartNaming;
  const proj = projectOverride('smartNaming', scope);
  const pick = (o) => (isObj(o) ? o : {});
  const { model: _legacyModel, ...stored } = pick(user);
  const merged = { ...SMART_NAMING_DEFAULTS, ...stored };
  merged.types = [...merged.types];
  for (const k of ['pattern', 'types']) if (pick(proj)[k] !== undefined) merged[k] = k === 'types' ? [...proj[k]] : proj[k];
  return merged;
}

export function nextSmartNaming(current, input) {
  if (input === null) return undefined;
  const { model: _legacyModel, ...prev } = isObj(current) ? current : {};
  const next = { ...prev, ...assertSmartNamingInput(input) };
  for (const [k, def] of Object.entries(SMART_NAMING_DEFAULTS)) if (JSON.stringify(next[k]) === JSON.stringify(def)) delete next[k];
  return Object.keys(next).length ? next : undefined;
}

export async function setSmartNaming(input) {
  const settings = settingsToChange();
  const next = nextSmartNaming(settings.smartNaming, input);
  if (next !== undefined) settings.smartNaming = next; else delete settings.smartNaming;
  await persistSettings(settings);
  return { smartNaming: smartNaming() };
}

const nightModeWarned = new Set();

export function nightModeSettings() {
  const raw = readSettings().nightMode;
  if (!isObj(raw)) return {};
  const out = {};
  for (const [k, v] of Object.entries(raw)) {
    try { Object.assign(out, validateNightPatch({ [k]: v })); }
    catch {
      if (!nightModeWarned.has(k)) { nightModeWarned.add(k); console.warn(`[worca] ignoring invalid nightMode.${k} in settings.json`); }
    }
  }
  return out;
}

export async function setNightMode(patch) {
  const settings = settingsToChange();
  if (patch === null) { delete settings.nightMode; return persistSettings(settings); }
  const { __unset = [], ...rest } = patch || {};
  const clean = validateNightPatch(rest, { level: 'user' });
  const next = { ...(isObj(settings.nightMode) ? settings.nightMode : {}), ...clean };
  for (const k of Array.isArray(__unset) ? __unset : []) delete next[k];
  if (Object.keys(next).length) settings.nightMode = next; else delete settings.nightMode;
  return persistSettings(settings);
}

export function nightModeToggle() {
  const v = readSettings().nightModeToggle;
  return NIGHT_TOGGLES.includes(v) ? v : 'auto';
}

export function nightModeHereSince() {
  const t = Date.parse(readSettings().nightModeHereSince);
  return Number.isFinite(t) ? t : null;
}

const NIGHT_TOGGLE_INPUTS = [...NIGHT_TOGGLES, 'here'];

export function assertNightModeToggleInput(v) {
  if (!NIGHT_TOGGLE_INPUTS.includes(v)) throw Object.assign(new Error(`nightModeToggle must be one of ${NIGHT_TOGGLE_INPUTS.join(' | ')}`), { status: 400 });
  return v;
}

export async function setNightModeToggle(v, { now = Date.now() } = {}) {
  assertNightModeToggleInput(v);
  const settings = settingsToChange();
  if (v === 'auto' || v === 'here') delete settings.nightModeToggle; else settings.nightModeToggle = v;
  if (v === 'here') settings.nightModeHereSince = new Date(now).toISOString(); else delete settings.nightModeHereSince;
  return persistSettings(settings);
}

export function awayPerPerson(env = process.env) {
  return envOptIn('WORCA_AWAY_PER_PERSON', env);
}

export function awayPersonKey(person) {
  const k = typeof person === 'string' ? person.trim().toLowerCase() : '';
  return k && k !== 'local' && k.length <= 200 ? k : null;
}

export function awayPeopleFile() {
  return join(dirname(settingsFile()), 'away-people.json');
}

const readAwayPeople = () => readJsonFileSync(awayPeopleFile(), {}, { accept: 'record' });

export function personAwayStatus(person) {
  if (!awayPerPerson()) return null;
  const k = awayPersonKey(person);
  if (!k) return null;
  const r = readAwayPeople()[k];
  if (!isObj(r)) return null;
  const t = Date.parse(r.hereSince);
  return { toggle: NIGHT_TOGGLES.includes(r.toggle) ? r.toggle : 'auto', hereSince: Number.isFinite(t) ? t : null };
}

export function nightModeToggleFor(person) {
  return personAwayStatus(person)?.toggle ?? nightModeToggle();
}

export function nightModeHereSinceFor(person) {
  const own = personAwayStatus(person);
  return own ? own.hereSince : nightModeHereSince();
}

export async function setPersonNightModeToggle(person, v, { now = Date.now() } = {}) {
  assertNightModeToggleInput(v);
  const k = awayPersonKey(person);
  if (!awayPerPerson() || !k) return false;
  refuseRealHomeWrite(awayPeopleFile());
  const all = readJsonToChange(awayPeopleFile());
  all[k] = { toggle: v === 'here' ? 'auto' : v, ...(v === 'here' ? { hereSince: new Date(now).toISOString() } : {}) };
  writeJsonAtomic(awayPeopleFile(), all, { mode: 0o600 });
  return true;
}

export async function addAskWebHost(host) {
  const h = normalizeDomainPattern(host);
  if (!h || h.startsWith('*.')) throw new Error(`askWeb: "${host}" is not an exact host name`);
  const cur = askWeb();
  if (cur.allowedDomains.includes(h)) return { askWeb: cur };
  const s = cur.search;
  return setAskWeb({ enabled: cur.enabled, anyHost: cur.anyHost, allowedDomains: [...cur.allowedDomains, h],
    search: s ? { url: s.url, key: s.key, keyHeader: s.keyHeader, keyPrefix: s.keyPrefix } : null });
}

export function nextUsdCap(key, input) { assertUsdCapInput(key, input); return isClearInput(input) ? undefined : input; }

async function setUsdCap(key, input) {
  const v = nextUsdCap(key, input);
  const settings = settingsToChange();
  if (v === undefined) delete settings[key];
  else settings[key] = v;
  await persistSettings(settings);
  return { [key]: readUsdCap(key) };
}

export const setPipelineCostLimitUsd = (input) => setUsdCap('pipelineCostLimitUsd', input);

export const setTotalCostLimitUsd = (input) => setUsdCap('totalCostLimitUsd', input);

export const DEFAULT_HUMAN_RATE_USD = 35;

export function humanRateUsdPerHour(scope) { return projectOverride('humanRateUsdPerHour', scope) ?? readUsdCap('humanRateUsdPerHour'); }

export function assertHumanRateInput(input) { assertUsdCapInput('humanRateUsdPerHour', input); }

export const setHumanRateUsdPerHour = (input) => setUsdCap('humanRateUsdPerHour', input);

const CHAT_NOTIFY_EVENTS = ['done', 'error', 'question', 'paused', 'away', 'prWatch'];

export function chatPrefs() {
  const raw = readSettings().chat;
  const chat = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const notify = {};
  for (const ev of CHAT_NOTIFY_EVENTS) notify[ev] = chat.notify?.[ev] !== false;
  const channels = {};
  for (const [key, v] of Object.entries(chat.channels && typeof chat.channels === 'object' ? chat.channels : {})) {
    channels[key] = { enabled: v?.enabled !== false };
  }
  return { notify, channels, scriptTools: chat.scriptTools !== false, suggestions: chat.suggestions !== false,
    summariseCommands: chat.summariseCommands !== false, replyToRuns: chat.replyToRuns !== false,
    runStart: chat.runStart === 'ask' ? 'ask' : 'auto' };
}

export function assertChatSourceBranchInput(value, fixedName = undefined) {
  if (value !== null && !CHAT_SOURCE_BRANCH_MODES.includes(value)) throw new Error(SOURCE_BRANCH_TEXT.invalid);
  if (value === 'fixed') {
    if (fixedName === undefined || fixedName === null || fixedName === '') throw new Error(SOURCE_BRANCH_TEXT.fixedNeedsName);
    if (!isFixedBranchName(fixedName)) throw new Error(SOURCE_BRANCH_TEXT.fixedBadName);
  }
  return value;
}

export async function setChatPrefs(patch = {}) {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw new Error('chat prefs must be an object');
  for (const k of Object.keys(patch.notify || {})) {
    if (!CHAT_NOTIFY_EVENTS.includes(k)) throw new Error(`unknown chat notify event "${k}"`);
  }
  const hasScriptTools = Object.prototype.hasOwnProperty.call(patch, 'scriptTools');
  if (hasScriptTools && typeof patch.scriptTools !== 'boolean') throw new Error('chat scriptTools must be true or false');
  const hasSuggestions = Object.prototype.hasOwnProperty.call(patch, 'suggestions');
  if (hasSuggestions && typeof patch.suggestions !== 'boolean') throw new Error('chat suggestions must be true or false');
  const hasSummaries = Object.prototype.hasOwnProperty.call(patch, 'summariseCommands');
  if (hasSummaries && typeof patch.summariseCommands !== 'boolean') throw new Error('chat summariseCommands must be true or false');
  const hasReplyToRuns = Object.prototype.hasOwnProperty.call(patch, 'replyToRuns');
  if (hasReplyToRuns && typeof patch.replyToRuns !== 'boolean') throw new Error('chat replyToRuns must be true or false');
  const hasRunStart = Object.prototype.hasOwnProperty.call(patch, 'runStart');
  if (hasRunStart && !RUN_START_MODES.includes(patch.runStart)) throw new Error('chat runStart must be "auto" or "ask"');
  if (Object.prototype.hasOwnProperty.call(patch, 'sourceBranch') || Object.prototype.hasOwnProperty.call(patch, 'sourceBranchFixed')) throw new Error(SOURCE_BRANCH_TEXT.perProject);
  const settings = settingsToChange();
  const cur = settings.chat && typeof settings.chat === 'object' ? settings.chat : {};
  settings.chat = {
    ...cur,
    ...(patch.notify ? { notify: { ...cur.notify, ...Object.fromEntries(Object.entries(patch.notify).map(([k, v]) => [k, v !== false])) } } : {}),
    ...(patch.channels ? {
      channels: {
        ...cur.channels,
        ...Object.fromEntries(Object.entries(patch.channels).map(([k, v]) => [k, { enabled: v?.enabled !== false }])),
      },
    } : {}),
    ...(hasScriptTools ? { scriptTools: patch.scriptTools } : {}),
    ...(hasSuggestions ? { suggestions: patch.suggestions } : {}),
    ...(hasSummaries ? { summariseCommands: patch.summariseCommands } : {}),
    ...(hasReplyToRuns ? { replyToRuns: patch.replyToRuns } : {}),
    ...(hasRunStart ? { runStart: patch.runStart } : {}),
  };
  await persistSettings(settings);
  return chatPrefs();
}

export function nextCostLimitResetPeriod(input) { assertResetPeriodInput(input); return isClearInput(input) ? undefined : input; }

export async function setCostLimitResetPeriod(input) {
  const v = nextCostLimitResetPeriod(input);
  const settings = settingsToChange();
  if (v === undefined) delete settings.costLimitResetPeriod;
  else settings.costLimitResetPeriod = v;
  await persistSettings(settings);
  return { costLimitResetPeriod: costLimitResetPeriod() };
}

export const PYTHON_PATH_MAX_LEN = 500;

const isPythonPath = (v) => typeof v === 'string' && v.trim().length > 0 && v.length <= PYTHON_PATH_MAX_LEN;

export function pythonPath() {
  const v = readSettings().pythonPath;
  if (v === undefined) return null;
  if (isPythonPath(v)) return v.trim();
  console.warn(`[worca] invalid pythonPath ${JSON.stringify(v)}; probing the platform defaults`);
  return null;
}

export function assertPythonPathInput(input) {
  if (isClearInput(input)) return;
  if (!isPythonPath(input)) {
    throw new Error(`pythonPath must be a path of at most ${PYTHON_PATH_MAX_LEN} characters, or empty to probe the platform defaults`);
  }
}

export async function setPythonPath(input) {
  assertPythonPathInput(input);
  const settings = settingsToChange();
  if (isClearInput(input)) delete settings.pythonPath;
  else settings.pythonPath = input.trim();
  await persistSettings(settings);
  return { pythonPath: pythonPath() };
}

export const ACTIONS_KEEP = ['never', 'on-success', 'until-pr'];
export const PREVIEW_PORT_MODES = ['all', 'range'];
export const DEFAULT_ACTIONS_SETTINGS = Object.freeze({ keep: 'never', portLow: 4400, portHigh: 4499, editor: '', terminal: '', maxCheckouts: null, previewPorts: 'all' });
const isPort = (v) => Number.isSafeInteger(v) && v >= 1024 && v <= 65535;
const isCap = (v) => Number.isSafeInteger(v) && v >= 1 && v <= 100;

export function actionsSettings() {
  const a = readSettings().actions;
  const s = a && typeof a === 'object' ? a : {};
  const low = isPort(s.portLow) ? s.portLow : DEFAULT_ACTIONS_SETTINGS.portLow;
  const high = isPort(s.portHigh) && s.portHigh >= low ? s.portHigh : Math.max(low, DEFAULT_ACTIONS_SETTINGS.portHigh);
  return {
    keep: ACTIONS_KEEP.includes(s.keep) ? s.keep : 'never',
    portLow: low, portHigh: high,
    editor: typeof s.editor === 'string' ? s.editor.trim() : '',
    terminal: typeof s.terminal === 'string' ? s.terminal.trim() : '',
    maxCheckouts: isCap(s.maxCheckouts) ? s.maxCheckouts : null,
    previewPorts: PREVIEW_PORT_MODES.includes(s.previewPorts) ? s.previewPorts : DEFAULT_ACTIONS_SETTINGS.previewPorts,
  };
}

export function assertActionsInput(patch) {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw new Error('actions must be an object');
  const has = (k) => Object.hasOwn(patch, k);
  const clear = (v) => v === '' || v === null || v === undefined;
  if (has('keep') && !clear(patch.keep) && !ACTIONS_KEEP.includes(patch.keep)) throw new Error(`actions.keep must be one of ${ACTIONS_KEEP.join(' | ')}`);
  if (has('previewPorts') && !clear(patch.previewPorts) && !PREVIEW_PORT_MODES.includes(patch.previewPorts)) {
    throw new Error(`actions.previewPorts must be one of ${PREVIEW_PORT_MODES.join(' | ')}`);
  }
  for (const k of ['portLow', 'portHigh']) if (has(k) && !clear(patch[k]) && !isPort(patch[k])) throw new Error(`actions.${k} must be a whole number from 1024 to 65535`);
  const cur = actionsSettings();
  const low = has('portLow') && !clear(patch.portLow) ? patch.portLow : cur.portLow;
  const high = has('portHigh') && !clear(patch.portHigh) ? patch.portHigh : cur.portHigh;
  if (low > high) throw new Error('actions: the low port must not be above the high port');
  if (has('maxCheckouts') && !clear(patch.maxCheckouts) && !isCap(patch.maxCheckouts)) throw new Error('actions.maxCheckouts must be a whole number from 1 to 100');
  for (const k of ['editor', 'terminal']) if (has(k) && !clear(patch[k]) && (typeof patch[k] !== 'string' || patch[k].length > 2000)) throw new Error(`The ${k} command must be text of at most 2000 characters`);
}

export async function setActionsSettings(patch = {}) {
  assertActionsInput(patch);
  const settings = settingsToChange();
  const next = { ...(settings.actions && typeof settings.actions === 'object' ? settings.actions : {}) };
  for (const [k, v] of Object.entries(patch)) {
    if (!(k in DEFAULT_ACTIONS_SETTINGS)) continue;
    if (v === '' || v === null || v === undefined) delete next[k]; else next[k] = typeof v === 'string' ? v.trim() : v;
  }
  if (Object.keys(next).length) settings.actions = next; else delete settings.actions;
  await persistSettings(settings);
  return actionsSettings();
}

let projectLayerReader = null;
export function setProjectLayerReader(fn) { projectLayerReader = typeof fn === 'function' ? fn : null; }
function projectOverride(id, scope) {
  if (!scope || !projectLayerReader) return undefined;
  try { return projectLayerReader(id, scope); } catch { return undefined; }
}

export const UTILITY_JOBS = Object.freeze(['title', 'classifier', 'overview', 'prDescription', 'memoryDefrag', 'workspaceScan', 'secondOpinion']);
const MODEL_PAIR_MAX_LEN = 200;

function makeModelPair(key, warnTail) {
  const warned = new Set();
  const warnOnce = (value, tail) => {
    const id = JSON.stringify(value);
    if (warned.has(id)) return;
    warned.add(id);
    console.warn(`[worca] invalid ${key} ${id}; ${tail}`);
  };
  const read = () => {
    if (homeGuarded()) return { ...UNSET_PAIR };
    const v = readSettings()[key];
    if (v === undefined || v === null) return { ...UNSET_PAIR };
    const m = isObj(v) ? v.model : undefined;
    if (typeof m !== 'string' || !m.trim() || m.length > DEFRAG_MODEL_MAX_LEN) {
      warnOnce(v, warnTail.model);
      return { ...UNSET_PAIR };
    }
    const effort = typeof v.effort === 'string' && EFFORTS.includes(v.effort) ? v.effort : null;
    if (v.effort !== undefined && v.effort !== null && effort === null) warnOnce(v, warnTail.effort);
    return { model: m.trim(), effort };
  };
  const assert = (input, models = null) => assertModelPairInput(key, input, models);
  const write = async (input, { models = null } = {}) => {
    const pair = assert(input, models);
    await writeSettingsKeys({ [key]: pair === null ? undefined : pair.effort ? pair : { model: pair.model } });
    return { [key]: read() };
  };
  return { key, kind: 'modelPair', default: UNSET_PAIR, warnTail, read, assert, write };
}

function makeModelId(key) {
  const read = () => {
    const v = readSettings()[key];
    return typeof v === 'string' ? v.trim() : '';
  };
  const assert = (input, models = null) => {
    if (input === '' || input === null || input === undefined) return null;
    if (typeof input !== 'string' || !input.trim()) throw new Error(`${key} must be a catalog model id`);
    const id = input.trim();
    if (!Array.isArray(models)) return id;
    const hit = models.find((m) => m && typeof m.id === 'string' && m.id.toLowerCase() === id.toLowerCase());
    if (!hit) throw new Error(`unknown model "${id}"; add it to the catalog first`);
    return hit.id;
  };
  const write = async (input, { models = null } = {}) => {
    await writeSettingsKeys({ [key]: assert(input, models) ?? undefined });
    return { [key]: read() };
  };
  return { key, kind: 'modelId', default: '', warnTail: null, read, assert, write };
}

function makeBool(key, def) {
  const warnTail = `using the default (${def})`;
  const read = () => {
    const v = readSettings()[key];
    if (v === undefined) return def;
    if (isBool(v)) return v;
    console.warn(`[worca] invalid ${key} ${JSON.stringify(v)}; ${warnTail}`);
    return def;
  };
  const assert = (input) => { if (!isBool(input)) throw new Error(`${key} must be true or false`); };
  const next = (input) => { assert(input); return input === def ? undefined : input; };
  const write = async (input) => {
    await writeSettingsKeys({ [key]: next(input) });
    return { [key]: read() };
  };
  return { key, kind: 'bool', default: def, warnTail, read, assert, next, write };
}

function nextEngineMap(current, patch) {
  const all = isObj(current) ? { ...current } : {};
  for (const [engine, picks] of Object.entries(patch)) {
    const cur = isObj(all[engine]) ? { ...all[engine] } : {};
    for (const [name, pair] of Object.entries(picks)) { if (pair === null) delete cur[name]; else cur[name] = pair; }
    if (Object.keys(cur).length) all[engine] = cur; else delete all[engine];
  }
  return Object.keys(all).length ? all : undefined;
}

function makeEngineMap(key, assert, { answersWritten = false } = {}) {
  const read = () => {
    if (homeGuarded()) return {};
    const value = readSettings()[key];
    return isObj(value) ? value : {};
  };
  const write = async (input) => {
    const patch = assert(input);
    const settings = settingsToChange();
    const v = nextEngineMap(settings[key], patch);
    if (v === undefined) delete settings[key]; else settings[key] = v;
    await persistSettings(settings);
    return { [key]: answersWritten ? v ?? {} : read() };
  };
  return { key, kind: 'engineMap', default: {}, warnTail: null, read, assert, write };
}

export function runEngineSetting() {
  if (homeGuarded()) return undefined;
  const value = readSettings().runEngine;
  return value === null ? undefined : value;
}
const STEP_MODELS = makeEngineMap('stepModels', assertStepModelsInput);
export const stepModelsSetting = STEP_MODELS.read;
const UTILITY_MODELS = makeEngineMap('utilityModels', assertUtilityModelsInput);
export const utilityModelsSetting = UTILITY_MODELS.read;
export function askEngineSetting() {
  if (homeGuarded()) return undefined;
  const value = readSettings().askEngine;
  return ASK_ENGINES.includes(value) ? value : undefined;
}
export function askEngineUnavailableSetting() {
  if (homeGuarded()) return null;
  const value = readSettings().askEngine;
  return typeof value === 'string' && RUN_ENGINES.includes(value) && !ASK_ENGINES.includes(value) ? value : null;
}
export function askModelsSetting() {
  if (homeGuarded()) return {};
  const value = readSettings().askModels;
  return isObj(value) ? value : {};
}
export function requirementsInterviewSetting() {
  if (homeGuarded()) return undefined;
  const value = readSettings().requirementsInterview;
  return isObj(value) ? value : undefined;
}
export function assertRequirementsInterviewInput(input) {
  return normalizeModelPair('claude', input, 'requirementsInterview');
}
export async function setRequirementsInterview(input) {
  const value = assertRequirementsInterviewInput(input);
  const settings = settingsToChange();
  if (value === null) delete settings.requirementsInterview; else settings.requirementsInterview = value;
  await persistSettings(settings);
  return { requirementsInterview: requirementsInterviewSetting() ?? null };
}
export function assertAskEngineInput(input) {
  if (input === null || input === undefined || input === '') return null;
  if (!ASK_ENGINES.includes(input)) throw new Error(`askEngine must be one of ${ASK_ENGINES.join(' | ')}`);
  return input;
}
export async function setAskEngineSetting(input) {
  const value = assertAskEngineInput(input);
  const settings = settingsToChange();
  if (value === null) delete settings.askEngine; else settings.askEngine = value;
  await persistSettings(settings);
  return { askEngine: askEngineSetting() ?? null };
}
export function assertAskModelsInput(input) {
  if (!isObj(input)) throw new Error('askModels must be { <engine>: { model, effort } | null }');
  const out = {};
  for (const [engine, value] of Object.entries(input)) {
    if (!ASK_ENGINES.includes(engine)) throw new Error(`askModels: unknown engine "${engine}"`);
    out[engine] = normalizeModelPair(engine, value, `askModels.${engine}`);
  }
  return out;
}
export function nextAskModels(current, patch) {
  const all = isObj(current) ? { ...current } : {};
  for (const [engine, pair] of Object.entries(patch)) { if (pair === null) delete all[engine]; else all[engine] = pair; }
  return Object.keys(all).length ? all : undefined;
}
export async function setAskModels(input) {
  const patch = assertAskModelsInput(input);
  const settings = settingsToChange();
  const v = nextAskModels(settings.askModels, patch);
  if (v === undefined) delete settings.askModels; else settings.askModels = v;
  await persistSettings(settings);
  return { askModels: askModelsSetting() };
}
export const DESIGN_AGENT_ROLES = Object.freeze(['lead', 'builder']);
const DESIGN_MODELS = makeEngineMap('designModels', assertDesignModelsInput, { answersWritten: true });
export const designModelsSetting = DESIGN_MODELS.read;
export const nextDesignModels = nextEngineMap;
export const setDesignModels = DESIGN_MODELS.write;
export function normalizeDesignPick(engine, input, label = 'model') {
  const pair = normalizeModelPair(engine, input, label);
  if (pair && !pair.model) throw new Error(`${label}.model is required: pick a model, or clear the pick`);
  return pair;
}
export function assertDesignModelsInput(input) {
  if (!isObj(input)) throw new Error('designModels must be { <engine>: { lead|builder: { model, effort } | null } }');
  const out = {};
  for (const [engine, roles] of Object.entries(input)) {
    if (!MODEL_ENGINES.includes(engine)) throw new Error(`designModels: unknown engine "${engine}"`);
    if (!isObj(roles)) throw new Error(`designModels.${engine} must be an object of lead|builder → { model, effort } | null`);
    out[engine] = {};
    for (const [role, value] of Object.entries(roles)) {
      if (!DESIGN_AGENT_ROLES.includes(role)) throw new Error(`designModels.${engine}: unknown agent "${role}" (one of ${DESIGN_AGENT_ROLES.join(', ')})`);
      out[engine][role] = normalizeDesignPick(engine, value, `designModels.${engine}.${role}`);
    }
  }
  return out;
}
export function assertRunEngineInput(input) {
  if (input === null || input === undefined || input === '') return null;
  if (!RUN_ENGINES.includes(input)) throw new Error(`runEngine must be one of ${RUN_ENGINES.join(' | ')}`);
  return input;
}
export function nextRunEngine(input) { const v = assertRunEngineInput(input); return v === null ? undefined : v; }
export async function setRunEngineSetting(input) {
  const value = nextRunEngine(input);
  const settings = settingsToChange();
  if (value === undefined) delete settings.runEngine; else settings.runEngine = value;
  await persistSettings(settings);
  return { runEngine: runEngineSetting() ?? null };
}

export function execEnvSetting() {
  if (homeGuarded()) return undefined;
  const value = readSettings().execEnv;
  return value === null ? undefined : value;
}
export function assertExecEnvInput(input) {
  if (isClearInput(input)) return null;
  if (!isExecEnvName(input)) throw new Error(`execEnv must be one of ${execEnvNames().join(' | ')}`);
  return input;
}
export async function setExecEnvSetting(input) {
  const value = assertExecEnvInput(input);
  const settings = settingsToChange();
  if (value === null) delete settings.execEnv; else settings.execEnv = value;
  await persistSettings(settings);
  return { execEnv: execEnvSetting() ?? null };
}

const E2B_INTS = {
  e2bMaxSandboxes: { valid: (v) => Number.isSafeInteger(v) && v >= 1 && v <= 64, range: '1–64', def: DEFAULT_E2B_MAX_SANDBOXES },
  e2bMaxWaitMin: { valid: (v) => Number.isSafeInteger(v) && v >= 5 && v <= 1440, range: '5–1440', def: DEFAULT_E2B_MAX_WAIT_MIN },
  dockerMaxSandboxes: { valid: (v) => Number.isSafeInteger(v) && v >= 1 && v <= 64, range: '1–64', def: DEFAULT_DOCKER_MAX_SANDBOXES },
  dockerMaxWaitMin: { valid: (v) => Number.isSafeInteger(v) && v >= 5 && v <= 1440, range: '5–1440', def: DEFAULT_DOCKER_MAX_WAIT_MIN },
};
export function e2bIntSettingRaw(key) {
  if (homeGuarded()) return null;
  const v = readSettings()[key];
  return E2B_INTS[key].valid(v) ? v : null;
}
function e2bInt(key) {
  const { valid, def } = E2B_INTS[key];
  if (homeGuarded()) return def;
  const v = readSettings()[key];
  if (v === undefined || v === null) return def;
  if (!valid(v)) { console.warn(`[worca] settings: ignoring invalid ${key} ${JSON.stringify(v)}; using ${def}`); return def; }
  return v;
}
export const e2bMaxSandboxes = () => e2bInt('e2bMaxSandboxes');
export const e2bMaxWaitMin = () => e2bInt('e2bMaxWaitMin');
export function execEnvLimitSetting(key) { return Object.hasOwn(E2B_INTS, key) ? e2bInt(key) : undefined; }
export function execEnvLimit(backend, which) {
  const key = backend.limitSettings?.[which];
  const v = key ? execEnvLimitSetting(key) : undefined;
  return v ?? (which === 'maxConcurrent' ? backend.capabilities.defaultMaxConcurrent : backend.capabilities.defaultMaxWaitMin);
}
export function assertE2bIntInput(key, input) {
  if (isClearInput(input)) return null;
  if (!E2B_INTS[key].valid(input)) throw new Error(`${key} must be a whole number in ${E2B_INTS[key].range}`);
  return input;
}
export async function setE2bIntSetting(key, input) {
  const value = assertE2bIntInput(key, input);
  const settings = settingsToChange();
  if (value === null) delete settings[key]; else settings[key] = value;
  await persistSettings(settings);
  return { [key]: e2bIntSettingRaw(key) };
}
const DOCKER_SANDBOX_KEYS = ['memory', 'cpus', 'pids', 'runtime'];
const DOCKER_SANDBOX_LABELS = { memory: 'Memory per sandbox', cpus: 'CPUs per sandbox', pids: 'Processes per sandbox', runtime: 'Container runtime' };
export function dockerSandboxSettingRaw() {
  if (homeGuarded()) return null;
  const v = readSettings().dockerSandbox;
  if (!isObj(v)) return null;
  const out = Object.fromEntries(DOCKER_SANDBOX_KEYS.filter((k) => v[k] !== undefined && v[k] !== null && v[k] !== '').map((k) => [k, v[k]]));
  return Object.keys(out).length ? out : null;
}
export function assertDockerSandboxInput(input) {
  if (isClearInput(input)) return null;
  if (!isObj(input)) throw new Error('dockerSandbox must be { memory, cpus, pids, runtime }');
  const unknown = Object.keys(input).filter((k) => !DOCKER_SANDBOX_KEYS.includes(k));
  if (unknown.length) throw new Error(`dockerSandbox: unknown field ${unknown[0]} (known: ${DOCKER_SANDBOX_KEYS.join(', ')})`);
  const out = Object.fromEntries(DOCKER_SANDBOX_KEYS.filter((k) => !isClearInput(input[k])).map((k) => [k, input[k]]));
  const { warnings } = sandboxResources(out);
  const m = warnings.length ? /dockerSandbox\.(\w+): (.*?); using/.exec(warnings[0]) : null;
  if (m) throw new Error(`${DOCKER_SANDBOX_LABELS[m[1]] || m[1]} ${m[2]}`);
  return Object.keys(out).length ? out : null;
}
export async function setDockerSandboxSetting(input) {
  const value = assertDockerSandboxInput(input);
  const settings = settingsToChange();
  if (value === null) delete settings.dockerSandbox; else settings.dockerSandbox = value;
  await persistSettings(settings);
  return { dockerSandbox: dockerSandboxSettingRaw() };
}
export const EXEC_ENV_SETTING_KEYS = Object.freeze([...Object.keys(E2B_INTS), 'dockerSandbox']);
export function assertExecEnvSettingInput(key, input) {
  return key === 'dockerSandbox' ? assertDockerSandboxInput(input) : assertE2bIntInput(key, input);
}
const ROLE_KEY_RE = /^[A-Za-z0-9_-]{1,64}$/;
export function assertStepModelsInput(input) {
  if (!isObj(input)) throw new Error('stepModels must be { <engine>: { <role>: { model, effort } | null } }');
  const out = {};
  for (const [engine, roles] of Object.entries(input)) {
    if (!MODEL_ENGINES.includes(engine)) throw new Error(`stepModels: unknown engine "${engine}"`);
    if (!isObj(roles)) throw new Error(`stepModels.${engine} must be an object of role → { model, effort } | null`);
    out[engine] = {};
    for (const [role, value] of Object.entries(roles)) {
      if (!ROLE_KEY_RE.test(role)) throw new Error(`stepModels.${engine}: invalid role "${role}"`);
      out[engine][role] = normalizeModelPair(engine, value, `stepModels.${engine}.${role}`);
    }
  }
  return out;
}
export const setStepModels = STEP_MODELS.write;
const MODEL_ROLE_PICKS = makeEngineMap('modelRoles', assertModelRolesInput, { answersWritten: true });
export const modelRolesSetting = MODEL_ROLE_PICKS.read;
export const nextModelRoles = nextEngineMap;
export const setModelRoles = MODEL_ROLE_PICKS.write;
export function normalizeRolePair(input, label = 'role') {
  if (input === null || input === undefined || input === '') return null;
  if (!isObj(input)) throw new Error(`${label} must be { model, effort } or null`);
  if (input.cliDecides === true) {
    if (Object.keys(input).length !== 1) throw new Error(`${label}: cliDecides takes no model or effort`);
    return { cliDecides: true };
  }
  for (const key of Object.keys(input)) if (key !== 'model' && key !== 'effort') throw new Error(`${label}: unknown field "${key}"`);
  const model = typeof input.model === 'string' ? input.model.trim() : '';
  const effort = typeof input.effort === 'string' ? input.effort.trim() : '';
  if (!model) throw new Error(`${label}.model is required: a role names the model its jobs use`);
  if (model.length > MODEL_PAIR_MAX_LEN) throw new Error(`${label}.model is too long`);
  if (effort && !REASONING_EFFORT_LEVELS.includes(effort)) throw new Error(`${label}.effort must be one of ${REASONING_EFFORT_LEVELS.join(' | ')}`);
  return { model, ...(effort ? { effort } : {}) };
}
export function assertModelRolesInput(input) {
  if (!isObj(input)) throw new Error('modelRoles must be { <engine>: { deep|everyday|quick: { model, effort } | null } }');
  const out = {};
  for (const [engine, roles] of Object.entries(input)) {
    if (!MODEL_ENGINES.includes(engine)) throw new Error(`modelRoles: unknown engine "${engine}"`);
    if (!isObj(roles)) throw new Error(`modelRoles.${engine} must be an object of role → { model, effort } | null`);
    out[engine] = {};
    for (const [role, value] of Object.entries(roles)) {
      if (!MODEL_ROLES.includes(role)) throw new Error(`modelRoles.${engine}: unknown role "${role}" (one of ${MODEL_ROLES.join(', ')})`);
      out[engine][role] = normalizeRolePair(value, `modelRoles.${engine}.${role}`);
    }
  }
  return out;
}
export function assertUtilityModelsInput(input) {
  if (!isObj(input)) throw new Error('utilityModels must be { <engine>: { <job>: { model, effort } | null } }');
  const out = {};
  for (const [engine, jobs] of Object.entries(input)) {
    if (engine === 'claude') throw new Error("utilityModels.claude: Claude's helper models are the titleModel, autoWorkflowModel, prDescriptionModel and memoryDefrag settings");
    if (MODEL_ENGINES.includes(engine) && !HELPER_ENGINES.includes(engine)) throw new Error(`utilityModels.${engine}: ${engineLabel(engine)} runs no helper jobs; on a ${engineLabel(engine)} run they run on Claude (titleModel, autoWorkflowModel, prDescriptionModel)`);
    if (!MODEL_ENGINES.includes(engine)) throw new Error(`utilityModels: unknown engine "${engine}"`);
    if (!isObj(jobs)) throw new Error(`utilityModels.${engine} must be an object of job → { model, effort } | null`);
    out[engine] = {};
    for (const [job, value] of Object.entries(jobs)) {
      if (!UTILITY_JOBS.includes(job)) throw new Error(`utilityModels.${engine}: unknown job "${job}" (one of ${UTILITY_JOBS.join(', ')})`);
      out[engine][job] = normalizeModelPair(engine, value, `utilityModels.${engine}.${job}`);
    }
  }
  return out;
}
export const setUtilityModels = UTILITY_MODELS.write;
export function normalizeModelPair(engine, input, label = 'model') {
  if (input === null || input === undefined || input === '') return null;
  if (!isObj(input)) throw new Error(`${label} must be { model, effort } or null`);
  if (input.cliDecides === true) {
    if (Object.keys(input).length !== 1) throw new Error(`${label}: cliDecides takes no model or effort`);
    return { cliDecides: true };
  }
  for (const key of Object.keys(input)) if (key !== 'model' && key !== 'effort') throw new Error(`${label}: unknown field "${key}"`);
  const model = input.model == null ? '' : (typeof input.model === 'string' ? input.model.trim() : null);
  if (model === null || model.length > MODEL_PAIR_MAX_LEN) throw new Error(`${label}.model must be a model id`);
  const effort = input.effort == null ? '' : (typeof input.effort === 'string' ? input.effort.trim() : null);
  if (effort === null) throw new Error(`${label}.effort must be a string`);
  const efforts = effortsForEngine(engine);
  if (effort && !efforts.length) throw new Error(`${label}: ${engineLabel(engine)} takes no effort`);
  if (effort && !efforts.includes(effort)) throw new Error(`${label}.effort must be one of ${efforts.join(' | ')}`);
  if (!model && !effort) return null;
  return { ...(model ? { model } : {}), ...(effort ? { effort } : {}) };
}
export const SETTING_CHECKS = Object.freeze({
  usdCap: (value) => isUsdCap(value), byteCap: (value) => isByteCap(value),
  bool: (value) => typeof value === 'boolean',
  teamMemory: (value) => typeof value === 'boolean' || value === TEAM_MEMORY_ONLY,
  pct: (value) => isByteCap(value) && value <= 100,
  askMaxTurns: (value) => isAskMaxTurns(value), askMaxBudgetUsd: (value) => value === null || isAskMaxBudget(value),
  skillMount: (value) => SKILL_MOUNTS.includes(value), engine: (value) => MODEL_ENGINES.includes(value), runEngine: (value) => RUN_ENGINES.includes(value),
  stringArray: (value) => Array.isArray(value) && value.every((item) => typeof item === 'string'),
  toolMap: (value) => !!value && typeof value === 'object' && !Array.isArray(value)
    && Object.values(value).every((v) => v === 'used' || v === 'unused'),
  execEnv: (value) => isExecEnvName(value),
});
export function readinessIgnore(scope) {
  const value = projectOverride('readiness.ignore', scope);
  return Array.isArray(value) ? value : [];
}
export function readinessTools(scope) {
  const value = projectOverride('readiness.tools', scope);
  return SETTING_CHECKS.toolMap(value) ? value : {};
}

export const DEFAULT_HIDE_BUILTIN_MODELS = false;
const TITLE_MODEL_MAX_LEN = 200;

const isTitleModelId = (v) => typeof v === 'string' && v.trim().length > 0 && v.length <= TITLE_MODEL_MAX_LEN;

export function titleModel() {
  const v = readSettings().titleModel;
  if (v === undefined) return null;
  if (isTitleModelId(v)) return v.trim();
  console.warn(`[worca] invalid titleModel ${JSON.stringify(v)}; titles use the run's model`);
  return null;
}

export function assertTitleModelInput(input) {
  if (isClearInput(input)) return;
  if (!isTitleModelId(input)) throw new Error(`titleModel must be a model id of at most ${TITLE_MODEL_MAX_LEN} characters, or empty to use the run's model`);
}

export async function setTitleModel(input) {
  assertTitleModelInput(input);
  const settings = settingsToChange();
  if (isClearInput(input)) delete settings.titleModel;
  else settings.titleModel = input.trim();
  await persistSettings(settings);
  return { titleModel: titleModel() };
}

export function hideBuiltinModels() {
  const v = readSettings().hideBuiltinModels;
  if (v === undefined) return DEFAULT_HIDE_BUILTIN_MODELS;
  if (typeof v === 'boolean') return v;
  console.warn(`[worca] invalid hideBuiltinModels ${JSON.stringify(v)}; using the default (${DEFAULT_HIDE_BUILTIN_MODELS})`);
  return DEFAULT_HIDE_BUILTIN_MODELS;
}

export function assertHideBuiltinModelsInput(input) {
  if (typeof input !== 'boolean') throw new Error('hideBuiltinModels must be true or false');
}

export async function setHideBuiltinModels(input) {
  assertHideBuiltinModelsInput(input);
  const settings = settingsToChange();
  if (input === DEFAULT_HIDE_BUILTIN_MODELS) delete settings.hideBuiltinModels;
  else settings.hideBuiltinModels = input;
  settings.hideBuiltinModelsChosen = true;
  await persistSettings(settings);
  return { hideBuiltinModels: hideBuiltinModels() };
}

const HIDE_BUILTIN_ENGINE_NAMES = Object.freeze(['codex', 'copilot']);
const hideEnginesMap = (on) => Object.fromEntries(HIDE_BUILTIN_ENGINE_NAMES.filter((e) => on.has(e)).map((e) => [e, true]));
const storedHideEngines = (v) => (isObj(v) && Object.entries(v).every(([e, on]) => HIDE_BUILTIN_ENGINE_NAMES.includes(e) && on === true)
  ? hideEnginesMap(new Set(Object.keys(v))) : null);

export function hideBuiltinEngines() {
  const v = readSettings().hideBuiltinEngines;
  if (v === undefined) return {};
  const hidden = storedHideEngines(v);
  if (hidden) return hidden;
  console.warn(`[worca] invalid hideBuiltinEngines ${JSON.stringify(v)}; no harness hides its built-ins`);
  return {};
}

export function assertHideBuiltinEnginesInput(input) {
  if (!isObj(input)) throw new Error('hideBuiltinEngines must be an object');
  for (const [engine, on] of Object.entries(input)) {
    if (!HIDE_BUILTIN_ENGINE_NAMES.includes(engine)) throw new Error(`hideBuiltinEngines must name only ${HIDE_BUILTIN_ENGINE_NAMES.join(' or ')}, not ${JSON.stringify(engine)}`);
    if (typeof on !== 'boolean') throw new Error(`hideBuiltinEngines must set ${engine} to true or false`);
  }
}

export async function setHideBuiltinEngines(input) {
  assertHideBuiltinEnginesInput(input);
  const settings = settingsToChange();
  const on = new Set(Object.keys(storedHideEngines(settings.hideBuiltinEngines) || {}));
  for (const [engine, hide] of Object.entries(input)) { if (hide) on.add(engine); else on.delete(engine); }
  if (on.size) settings.hideBuiltinEngines = hideEnginesMap(on); else delete settings.hideBuiltinEngines;
  await persistSettings(settings);
  return { hideBuiltinEngines: hideBuiltinEngines() };
}

export const THEME_MODES = Object.freeze(['system', 'light', 'dark']);
export const DEFAULT_THEME = 'system';
const isThemeMode = (v) => THEME_MODES.includes(v);

export function theme() {
  const v = readSettings().theme;
  if (v === undefined) return DEFAULT_THEME;
  if (isThemeMode(v)) return v;
  console.warn(`[worca] invalid theme ${JSON.stringify(v)}; using the default (${DEFAULT_THEME})`);
  return DEFAULT_THEME;
}

export function assertThemeInput(input) {
  if (isClearInput(input)) return;
  if (!isThemeMode(input)) throw new Error('theme must be system, light or dark');
}

export async function setTheme(input) {
  assertThemeInput(input);
  const settings = settingsToChange();
  if (isClearInput(input) || input === DEFAULT_THEME) delete settings.theme;
  else settings.theme = input;
  await persistSettings(settings);
  return { theme: theme() };
}

export const SCREENSAVER_IDLE_MINUTES = Object.freeze([5, 10, 15, 20, 25, 30]);
export const DEFAULT_SCREENSAVER = Object.freeze({ enabled: false, idleMinutes: 5 });

export function screensaverSettings(settings = readSettings()) {
  const v = settings.screensaver;
  const out = { ...DEFAULT_SCREENSAVER };
  if (v === undefined) return out;
  if (!isObj(v)) {
    console.warn(`[worca] invalid screensaver ${JSON.stringify(v)}; using the defaults`);
    return out;
  }
  if ('enabled' in v) {
    if (isBool(v.enabled)) out.enabled = v.enabled;
    else console.warn(`[worca] invalid screensaver.enabled ${JSON.stringify(v.enabled)}; using the default (${DEFAULT_SCREENSAVER.enabled})`);
  }
  if ('idleMinutes' in v) {
    if (SCREENSAVER_IDLE_MINUTES.includes(v.idleMinutes)) out.idleMinutes = v.idleMinutes;
    else console.warn(`[worca] invalid screensaver.idleMinutes ${JSON.stringify(v.idleMinutes)}; using the default (${DEFAULT_SCREENSAVER.idleMinutes})`);
  }
  return out;
}

export function assertScreensaverInput(input) {
  if (isClearInput(input)) return;
  if (!isObj(input)) throw new Error('screensaver must be an object with enabled and the minutes');
  const unknown = Object.keys(input).find((k) => k !== 'enabled' && k !== 'idleMinutes');
  if (unknown !== undefined) throw new Error(`screensaver has an unknown field "${unknown}"`);
  if ('enabled' in input && !isBool(input.enabled)) throw new Error('screensaver.enabled must be true or false');
  if ('idleMinutes' in input && !SCREENSAVER_IDLE_MINUTES.includes(input.idleMinutes)) {
    throw new Error('screensaver.idleMinutes must be 5, 10, 15, 20, 25 or 30');
  }
}

export async function setScreensaver(input) {
  assertScreensaverInput(input);
  const settings = settingsToChange();
  if (isClearInput(input)) delete settings.screensaver;
  else {
    const next = { ...screensaverSettings(settings), ...input };
    const stored = {};
    for (const k of Object.keys(DEFAULT_SCREENSAVER)) if (next[k] !== DEFAULT_SCREENSAVER[k]) stored[k] = next[k];
    if (Object.keys(stored).length) settings.screensaver = stored;
    else delete settings.screensaver;
  }
  await persistSettings(settings);
  return { screensaver: screensaverSettings(settings) };
}

const AUTO_WORKFLOW_MODEL = makeModelId('autoWorkflowModel');
export const autoWorkflowModel = AUTO_WORKFLOW_MODEL.read;
export const assertAutoWorkflowModelInput = AUTO_WORKFLOW_MODEL.assert;
export const setAutoWorkflowModel = AUTO_WORKFLOW_MODEL.write;

const PR_DESCRIPTION_MODEL = makeModelId('prDescriptionModel');
export const prDescriptionModel = PR_DESCRIPTION_MODEL.read;
export const assertPrDescriptionModelInput = PR_DESCRIPTION_MODEL.assert;
export const setPrDescriptionModel = PR_DESCRIPTION_MODEL.write;

const AGENT_GEN_MODEL = makeModelPair('agentGenModel', {
  model: 'agent generation uses the CLI default', effort: 'agent generation uses the model\'s default effort' });
export const agentGenModel = AGENT_GEN_MODEL.read;
export const assertAgentGenModelInput = AGENT_GEN_MODEL.assert;
export const setAgentGenModel = AGENT_GEN_MODEL.write;

const NAMING_MODEL = makeModelPair('namingModel', {
  model: 'run naming uses the cheapest ready Claude model', effort: 'run naming uses the model\'s default effort' });
export const namingModel = NAMING_MODEL.read;
export const assertNamingModelInput = NAMING_MODEL.assert;
export const setNamingModel = NAMING_MODEL.write;

const COMMAND_SUMMARY_MODEL = makeModelPair('commandSummaryModel', {
  model: 'command summaries use the cheapest ready Claude model', effort: 'command summaries use the model\'s default effort' });
export const commandSummaryModel = COMMAND_SUMMARY_MODEL.read;
export const assertCommandSummaryModelInput = COMMAND_SUMMARY_MODEL.assert;
export const setCommandSummaryModel = COMMAND_SUMMARY_MODEL.write;

export function secondOpinionModelSetting() {
  if (homeGuarded()) return null;
  const v = readSettings().secondOpinionModel;
  const m = isObj(v) ? v.model : undefined;
  if (typeof m !== 'string' || !m.trim() || m.length > DEFRAG_MODEL_MAX_LEN) return null;
  return { model: m.trim(), effort: typeof v.effort === 'string' && EFFORTS.includes(v.effort) ? v.effort : null };
}

export function assertSecondOpinionModelInput(input, models = null) {
  return assertModelPairInput('secondOpinionModel', input, models);
}

export async function setSecondOpinionModel(input, { models = null } = {}) {
  const pair = assertSecondOpinionModelInput(input, models);
  const settings = settingsToChange();
  if (pair === null) delete settings.secondOpinionModel;
  else settings.secondOpinionModel = pair.effort ? pair : { model: pair.model };
  await persistSettings(settings);
  return { secondOpinionModel: secondOpinionModelSetting() };
}

export const DEFAULT_DEBUG_SPAWN_ENABLED = false;

const DEBUG_SPAWN = makeBool('debugSpawnEnabled', DEFAULT_DEBUG_SPAWN_ENABLED);
export const assertDebugSpawnInput = DEBUG_SPAWN.assert;
export const debugSpawnEnabled = DEBUG_SPAWN.read;
export const setDebugSpawnEnabled = DEBUG_SPAWN.write;

export function effectiveDebugSpawn() {
  const v = process.env.WORCA_DEBUG_SPAWN;
  if (v !== undefined && v !== '') return { enabled: envFlag('WORCA_DEBUG_SPAWN'), source: 'env' };
  return { enabled: debugSpawnEnabled(), source: 'settings' };
}

export const DEFAULT_KEEP_AWAKE = true;

export function assertKeepAwakeInput(input) {
  if (!isBool(input)) throw new Error('keepAwake must be true or false');
}

export function keepAwakeEnabled(settings = readSettings()) {
  const s = settings && typeof settings === 'object' ? settings : {};
  if (isBool(s.keepAwake)) return s.keepAwake;
  return !(s.flags && s.flags.keepAwake === false);
}

export async function setKeepAwake(input) {
  assertKeepAwakeInput(input);
  const settings = settingsToChange();
  if (input === DEFAULT_KEEP_AWAKE) delete settings.keepAwake;
  else settings.keepAwake = input;
  await persistSettings(settings);
  return { keepAwake: keepAwakeEnabled() };
}

export function migrateLegacyKeepAwakeFlag(settings) {
  const s = plainObject(settings) ?? {};
  const next = { ...s };
  if (!dropFlags(next, ['keepAwake'])) return { changed: false, settings: s };
  if (s.flags.keepAwake === false && !isBool(next.keepAwake)) next.keepAwake = false;
  return { changed: true, settings: next };
}

export async function migrateKeepAwakeFlag() {
  const r = migrateLegacyKeepAwakeFlag(readSettings());
  if (!r.changed) return false;
  // Why: An error here stops the start of the server in a home that cannot be written.
  try { await persistSettings(r.settings); return true; } catch { return false; }
}

const plainObject = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : null);

export function secretVaultSettingOn(settings = readSettings()) {
  const s = plainObject(settings) ?? {};
  const enabled = plainObject(s.secretVault)?.enabled;
  if (isBool(enabled)) return enabled;
  return !(s.flags && s.flags.secretVault === false);
}

function dropFlags(settings, keys) {
  const flags = plainObject(settings.flags);
  if (!flags || !keys.some((k) => Object.hasOwn(flags, k))) return false;
  const rest = Object.entries(flags).filter(([k]) => !keys.includes(k));
  if (rest.length) settings.flags = Object.fromEntries(rest); else delete settings.flags;
  return true;
}

export async function setSecretVaultEnabled(input) {
  if (!isBool(input)) throw new Error('secretVault.enabled must be true or false');
  const settings = settingsToChange();
  const { enabled: _enabled, ...rest } = plainObject(settings.secretVault) ?? {};
  const next = input ? rest : { ...rest, enabled: false };
  if (Object.keys(next).length) settings.secretVault = next; else delete settings.secretVault;
  dropFlags(settings, ['secretVault']);
  await persistSettings(settings);
  return { secretVaultEnabled: secretVaultSettingOn() };
}

export function migrateLegacySecretVaultFlag(settings) {
  const s = plainObject(settings) ?? {};
  const was = plainObject(s.flags)?.secretVault;
  const next = { ...s };
  if (!dropFlags(next, ['secretVault'])) return { changed: false, settings: s };
  const own = plainObject(next.secretVault) ?? {};
  if (was === false && !isBool(own.enabled)) next.secretVault = { ...own, enabled: false };
  return { changed: true, settings: next };
}

export async function migrateSecretVaultFlag() {
  const r = migrateLegacySecretVaultFlag(readSettings());
  if (!r.changed) return false;
  try { await persistSettings(r.settings); return true; } catch { return false; }
}

export const DEFAULT_CHAT_LINKS_IN_PANEL = true;
export function assertChatLinksInPanelInput(input) {
  if (!isBool(input)) throw new Error('chatLinksInPanel must be true or false');
}
export function chatLinksInPanel(settings = readSettings()) {
  const s = settings && typeof settings === 'object' ? settings : {};
  return isBool(s.chatLinksInPanel) ? s.chatLinksInPanel : DEFAULT_CHAT_LINKS_IN_PANEL;
}
export async function setChatLinksInPanel(input) {
  assertChatLinksInPanelInput(input);
  const settings = settingsToChange();
  if (input === DEFAULT_CHAT_LINKS_IN_PANEL) delete settings.chatLinksInPanel;
  else settings.chatLinksInPanel = input;
  await persistSettings(settings);
  return { chatLinksInPanel: chatLinksInPanel() };
}

export const DEFAULT_RESUME_AFTER_USAGE_LIMIT = false;

const RESUME_AFTER_USAGE_LIMIT = makeBool('resumeAfterUsageLimit', DEFAULT_RESUME_AFTER_USAGE_LIMIT);
export const assertResumeAfterUsageLimitInput = RESUME_AFTER_USAGE_LIMIT.assert;
export const resumeAfterUsageLimit = RESUME_AFTER_USAGE_LIMIT.read;
export const setResumeAfterUsageLimit = RESUME_AFTER_USAGE_LIMIT.write;

export const DEFAULT_AUTO_GENERATE_PR_DESCRIPTION = false;

const AUTO_GENERATE_PR_DESCRIPTION = makeBool('autoGeneratePrDescription', DEFAULT_AUTO_GENERATE_PR_DESCRIPTION);
export const assertAutoGeneratePrDescriptionInput = AUTO_GENERATE_PR_DESCRIPTION.assert;
export const autoGeneratePrDescription = AUTO_GENERATE_PR_DESCRIPTION.read;
export const nextAutoGeneratePrDescription = AUTO_GENERATE_PR_DESCRIPTION.next;
export const setAutoGeneratePrDescription = AUTO_GENERATE_PR_DESCRIPTION.write;

export const DEFAULT_UPDATE_CHECK = true;

const UPDATE_CHECK = makeBool('updateCheck', DEFAULT_UPDATE_CHECK);
export const assertUpdateCheckInput = UPDATE_CHECK.assert;
export const updateCheckEnabled = UPDATE_CHECK.read;
export const setUpdateCheck = UPDATE_CHECK.write;

const orderEfforts = (list, engine = 'claude') => effortsForEngine(engine).filter((e) => list.includes(e));
const CLAUDE_MODEL_ID_RE = /^(claude-|opus|sonnet|haiku|fable)/i;

function sanitizeGlobalModel(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const id = typeof raw.id === 'string' ? raw.id.trim() : '';
  if (!id) return null;
  const label = (typeof raw.label === 'string' && raw.label.trim()) || id;
  const engine = MODEL_ENGINES.includes(raw.engine) ? raw.engine : 'claude';
  const efforts = Array.isArray(raw.efforts) ? orderEfforts(raw.efforts, engine) : [];
  const env = {};
  const rawEnv = raw.env && typeof raw.env === 'object' && !Array.isArray(raw.env) ? raw.env : {};
  for (const [k, v] of Object.entries(rawEnv)) {
    const t = typeof v === 'string' ? v.trim() : '';
    if (isReservedModelEnvKey(k) || typeof v !== 'string' || !t) {
      console.warn(`[worca] models entry ${JSON.stringify(id)}: dropping env key ${JSON.stringify(k)} (reserved or not a non-empty string)`);
      continue;
    }
    env[k] = t;
  }
  const cost = sanitizeModelCost(raw.cost, id);
  let upstream = sanitizeModelUpstream(raw.upstream, id);
  if (engine === 'codex') {
    for (const k of Object.keys(env)) { console.warn(`[worca] models entry ${JSON.stringify(id)}: dropping env key ${JSON.stringify(k)}; a codex model takes no routing env`); delete env[k]; }
    const why = codexUpstreamProblem(upstream);
    if (why) { console.warn(`[worca] models entry ${JSON.stringify(id)}: dropping upstream; ${why}`); upstream = undefined; }
  }
  if (OWN_SIGNIN_ENGINES.includes(engine)) {
    for (const k of Object.keys(env)) { console.warn(`[worca] models entry ${JSON.stringify(id)}: dropping env key ${JSON.stringify(k)}; ${aModelOf(engine)} takes no routing env`); delete env[k]; }
    if (upstream) { console.warn(`[worca] models entry ${JSON.stringify(id)}: dropping upstream; ${ownSignInNote(engine)}`); upstream = undefined; }
  }
  if (engine === 'copilot') {
    for (const k of Object.keys(env)) { console.warn(`[worca] models entry ${JSON.stringify(id)}: dropping env key ${JSON.stringify(k)}; a copilot model takes no routing env`); delete env[k]; }
    if (upstream) { console.warn(`[worca] models entry ${JSON.stringify(id)}: dropping upstream; a copilot model runs through the Copilot CLI's own sign-in`); upstream = undefined; }
  }
  if (upstream) {
    const clash = upstreamEnvConflict(env);
    if (clash) {
      console.warn(`[worca] models entry ${JSON.stringify(id)}: dropping env key ${JSON.stringify(clash)}; the bridge sets it for an upstream entry`);
      for (const k of Object.keys(env)) if (upstreamEnvConflict({ [k]: env[k] })) delete env[k];
    }
  }
  // Why: OpenCode refuses an effort on its free Zen models: one offered here would fail every run.
  const zen = engine === 'opencode' && OPENCODE_ZEN_RE.test(id);
  const agyFixed = engine === 'gemini' && AGY_FIXED_EFFORT_RE.test(id);
  return {
    id,
    label,
    efforts: (zen || agyFixed) ? [] : (effortsForEngine(engine).length ? (efforts.length ? efforts : [...defaultEffortsFor(engine)]) : []),
    ...(engine !== 'claude' ? { engine } : {}),
    ...(Object.keys(env).length ? { env } : {}),
    ...(cost ? { cost } : {}),
    ...(upstream ? { upstream } : {}),
  };
}

function sanitizeModelUpstream(raw, id) {
  if (raw == null) return undefined;
  try {
    return assertModelUpstream(raw);
  } catch (e) {
    console.warn(`[worca] models entry ${JSON.stringify(id)}: dropping invalid upstream; ${e.message}`);
    return undefined;
  }
}

function sanitizeModelCost(raw, id) {
  if (raw == null) return undefined;
  try {
    return assertModelCost(raw);
  } catch (e) {
    console.warn(`[worca] models entry ${JSON.stringify(id)}: dropping invalid cost; ${e.message}`);
    return undefined;
  }
}

export function listGlobalModels() {
  if (homeGuarded()) return [];
  const raw = readSettings().models;
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) {
    console.warn(`[worca] invalid models in settings.json: ${raw === null ? 'null' : `a value of the type ${typeof raw}`}, not a list; treating as empty`);
    return [];
  }
  const out = [];
  const seen = new Set();
  for (const [i, entry] of raw.entries()) {
    const m = sanitizeGlobalModel(entry);
    if (!m) {
      console.warn(`[worca] invalid models entry ${i + 1} of ${raw.length} in settings.json: ${isObj(entry) ? 'its id is not a non-empty string' : 'it is not an object'}; ignored`);
      continue;
    }
    const key = m.id.toLowerCase();
    if (seen.has(key)) {
      console.warn(`[worca] duplicate models id ${JSON.stringify(m.id)}; keeping the first`);
      continue;
    }
    seen.add(key);
    out.push(m);
  }
  return out;
}

function assertModelId(id) {
  const v = typeof id === 'string' ? id.trim() : '';
  if (!v) throw new Error('model id must be a non-empty string');
  return v;
}

function assertEfforts(input, engine = 'claude') {
  const allowed = effortsForEngine(engine);
  if (isClearInput(input) || (Array.isArray(input) && input.length === 0)) return [];
  if (!Array.isArray(input)) throw new Error(`efforts must be an array drawn from ${allowed.join(' | ')}`);
  if (!allowed.length) throw new Error(`${engineLabel(engine)} takes no effort`);
  for (const e of input) {
    if (!allowed.includes(e)) throw new Error(`unknown effort ${JSON.stringify(e)}; must be one of ${allowed.join(' | ')}`);
  }
  return orderEfforts(input, engine);
}

function assertModelEngine(input) {
  if (isClearInput(input) || input === 'claude') return 'claude';
  if (MODEL_ENGINES.includes(input)) return input;
  throw new Error(`engine must be one of ${MODEL_ENGINES.join(' | ')}`);
}
function assertOwnSignInFields(engine, env, upstream) {
  if (!OWN_SIGNIN_ENGINES.includes(engine)) return;
  if (Object.keys(env || {}).length) throw new Error(`${aModelOf(engine)} takes no env`);
  if (upstream) throw new Error(`${aModelOf(engine)} takes no upstream; ${ownSignInNote(engine)}`);
}
function assertCopilotFields(engine, env, upstream) {
  if (engine !== 'copilot') return;
  if (Object.keys(env || {}).length) throw new Error('a copilot model takes no env');
  if (upstream) throw new Error('a copilot model takes no upstream; the Copilot CLI connects with its own sign-in');
}
function assertCodexFields(engine, env, upstream) {
  if (engine !== 'codex') return;
  if (Object.keys(env || {}).length) throw new Error('a codex model takes no env');
  const why = codexUpstreamProblem(upstream);
  if (why) throw new Error(why);
}
function handleHint(id, { upstream, env } = {}) {
  const suggestion = suggestModelHandle(id, upstream?.provider || (env && 'ANTHROPIC_BASE_URL' in env ? 'gw' : 'my'));
  const how = upstream ? `keep ${id} as its upstream model id` : `set ANTHROPIC_MODEL=${id} in its env`;
  return `give this entry its own id, such as "${suggestion}", and ${how}`;
}

function assertIdForEngine(id, engine, conn = {}) {
  if (engine === 'codex' && CLAUDE_MODEL_ID_RE.test(id)) throw new Error(`"${id}" is a Claude model id${conn.upstream ? `; ${handleHint(id, conn)}` : ''}`);
  if (engine === 'claude' && isCodexBuiltinId(id)) throw new Error(`"${id}" is the id of Codex's built-in ${id} (ChatGPT sign-in); ${handleHint(id, conn)}`);
  if ((OWN_SIGNIN_ENGINES.includes(engine) || engine === 'copilot') && (isCodexBuiltinId(id) || listPriceFor(id))) throw new Error(`"${id}" is a built-in model id${engine === 'copilot' ? `. Copilot's own models are copilot/<id>, such as "copilot/${id}"` : ''}`);
  if (engine !== 'copilot' && id.toLowerCase().startsWith('copilot/')) throw new Error(`"${id}" names a Copilot model; a copilot/ id is for the Copilot engine`);
  const why = modelIdProblem(engine, id);
  if (why) throw new Error(why);
}

function assertEnvPairs(env, { allowNull = false } = {}) {
  if (isClearInput(env)) return {};
  if (typeof env !== 'object' || Array.isArray(env)) throw new Error('env must be an object of string values');
  for (const [k, v] of Object.entries(env)) {
    if (isReservedModelEnvKey(k)) throw new Error(`env key ${JSON.stringify(k)} is reserved and cannot be set on a model`);
    if (allowNull && v === null) continue;
    if (typeof v !== 'string' || !v) throw new Error(`env value for ${JSON.stringify(k)} must be a non-empty string`);
  }
  return { ...env };
}

export function assertTestSettingsAccess() {
  if (homeGuarded()) {
    throw new Error(
      'global model catalog write under the node:test runner; sandbox HOME/USERPROFILE ' +
      'and set WORCA_TEST_ALLOW_HOME_FALLBACK=1 (tests must never touch the real ~/.worca-cc)'
    );
  }
}

function storedModelShape(id, label, efforts, env, cost, upstream, engine = 'claude') {
  return {
    id,
    ...(label && label !== id ? { label } : {}),
    ...(engine !== 'claude' ? { engine } : {}),
    ...(efforts.length && efforts.join() !== defaultEffortsFor(engine).join() ? { efforts } : {}),
    ...(Object.keys(env).length ? { env } : {}),
    ...(cost ? { cost } : {}),
    ...(upstream ? { upstream } : {}),
  };
}

function assertUpstreamEnvCompatible(env, upstream) {
  if (!upstream) return;
  const clash = upstreamEnvConflict(env);
  if (clash) {
    throw new Error(`env key ${JSON.stringify(clash)} cannot be set on a model with an upstream; the bridge sets it (remove it or drop the upstream)`);
  }
}

function findModelIndex(models, id) {
  const key = id.toLowerCase();
  return models.findIndex((e) => e && typeof e === 'object'
    && typeof e.id === 'string' && e.id.trim().toLowerCase() === key);
}

function rawModels(settings) {
  return Array.isArray(settings.models) ? settings.models : [];
}

export async function addGlobalModel({ id, label, efforts, env, cost, upstream, engine } = {}, { dryRun = false, copied } = {}) {
  assertTestSettingsAccess();
  const vid = assertModelId(id);
  if (!isClearInput(label) && typeof label !== 'string') throw new Error('label must be a string');
  const vengine = assertModelEngine(engine); assertIdForEngine(vid, vengine, { upstream, env });
  const vefforts = assertEfforts(efforts, vengine);
  const venv = assertEnvPairs(env);
  const vcost = assertModelCost(cost);
  const vupstream = assertModelUpstream(upstream);
  assertCodexFields(vengine, venv, vupstream);
  assertOwnSignInFields(vengine, venv, vupstream);
  assertCopilotFields(vengine, venv, vupstream);
  assertUpstreamEnvCompatible(venv, vupstream);
  const duplicate = (models) => { if (findModelIndex(models, vid) !== -1) throw new Error(`a model with id ${JSON.stringify(vid)} already exists`); };
  let sealed = { env: venv, upstream: vupstream };
  let recheck = NO_RECHECK;
  if (!dryRun) {
    const copiedEnv = new Set(copied?.env ?? []);
    ({ patch: sealed, recheck } = await sealPatch(sealed, (path) => modelLeaf(path, undefined, {
      env: (k) => copiedEnv.has(k), apiKey: !!copied?.apiKey,
    }), { before: () => duplicate(rawModels(settingsToChange())) }));
  }
  const settings = settingsToChange();
  recheck(settings);
  const models = rawModels(settings);
  duplicate(models);
  const vlabel = (typeof label === 'string' && label.trim()) || vid;
  if (dryRun) return sanitizeGlobalModel(storedModelShape(vid, vlabel, vefforts, venv, vcost, vupstream, vengine));
  settings.models = [...models, storedModelShape(vid, vlabel, vefforts, sealed.env, vcost, sealed.upstream, vengine)];
  await persistSettings(settings);
  return listGlobalModels().find((m) => m.id.toLowerCase() === vid.toLowerCase());
}

export async function updateGlobalModel(id, input = {}, { dryRun = false } = {}) {
  if (dryRun) return applyGlobalModelUpdate(id, input, { dryRun });
  assertTestSettingsAccess();
  const vid = assertModelId(id);
  const models = rawModels(settingsToChange());
  const stored = models[findModelIndex(models, vid)];
  const { patch, recheck } = await sealPatch({ env: input?.env, upstream: input?.upstream }, (path) => modelLeaf(path, stored), {
    before: () => applyGlobalModelUpdate(id, input, { dryRun: true }),
  });
  return applyGlobalModelUpdate(id, { ...input, env: patch.env, upstream: patch.upstream }, { recheck });
}

// Why: An await between the read and the write in here would lose a save made in between.
async function applyGlobalModelUpdate(id, { label, efforts, env, cost, upstream, engine } = {}, { dryRun = false, recheck = NO_RECHECK } = {}) {
  assertTestSettingsAccess();
  const vid = assertModelId(id);
  const settings = settingsToChange();
  recheck(settings);
  const models = rawModels(settings);
  const idx = findModelIndex(models, vid);
  if (idx === -1) throw new Error(`unknown model id ${JSON.stringify(vid)}`);
  const current = sanitizeGlobalModel(models[idx]);
  const curEngine = MODEL_ENGINES.includes(current.engine) ? current.engine : 'claude';
  if (engine !== undefined && assertModelEngine(engine) !== curEngine) throw new Error("a model's engine cannot change; delete it and add it again");

  let nextLabel = current.label;
  if (label !== undefined) {
    if (!isClearInput(label) && typeof label !== 'string') throw new Error('label must be a string');
    nextLabel = (typeof label === 'string' && label.trim()) || current.id;
  }
  const nextEfforts = efforts === undefined
    ? orderEfforts(current.efforts, curEngine)
    : assertEfforts(efforts, curEngine);
  let nextEnv = { ...(current.env || {}) };
  if (env === null) {
    nextEnv = {};
  } else if (env !== undefined) {
    const patch = assertEnvPairs(env, { allowNull: true });
    for (const [k, v] of Object.entries(patch)) {
      if (v === null) delete nextEnv[k];
      else nextEnv[k] = v;
    }
  }

  let nextCost = current.cost;
  if (cost !== undefined) nextCost = isClearInput(cost) ? undefined : assertModelCost(cost);

  let nextUpstream = current.upstream;
  if (upstream !== undefined) nextUpstream = isClearInput(upstream) ? undefined : assertModelUpstream(upstream);
  assertUpstreamEnvCompatible(nextEnv, nextUpstream);
  assertCodexFields(curEngine, nextEnv, nextUpstream);
  assertOwnSignInFields(curEngine, nextEnv, nextUpstream);
  assertCopilotFields(curEngine, nextEnv, nextUpstream);

  if (dryRun) return sanitizeGlobalModel(storedModelShape(current.id, nextLabel, nextEfforts, nextEnv, nextCost, nextUpstream, curEngine));
  settings.models = models.slice();
  settings.models[idx] = storedModelShape(current.id, nextLabel, nextEfforts, nextEnv, nextCost, nextUpstream, curEngine);
  await persistSettings(settings);
  return listGlobalModels().find((m) => m.id.toLowerCase() === vid.toLowerCase());
}

export async function removeGlobalModel(id) {
  assertTestSettingsAccess();
  const vid = assertModelId(id);
  const settings = settingsToChange();
  const models = rawModels(settings);
  const idx = findModelIndex(models, vid);
  if (idx === -1) throw new Error(`unknown model id ${JSON.stringify(vid)}`);
  settings.models = models.slice(0, idx).concat(models.slice(idx + 1));
  if (!settings.models.length) delete settings.models;
  await persistSettings(settings);
}

const PROVIDER_SECRET_KEYS = Object.freeze({ copilot: ['githubToken'], openai: ['apiKey'], anthropic: ['apiKey'] });
const PROVIDER_DEFAULT_BASE_URL = Object.freeze({ openai: 'https://api.openai.com/v1', anthropic: 'https://api.anthropic.com' });

function sanitizeProvider(name, raw) {
  const r = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const out = {};
  const warn = (k, why) => console.warn(`[worca] providers.${name}.${k}: ${why}; ignored`);
  for (const k of PROVIDER_SECRET_KEYS[name]) {
    if (r[k] === undefined) continue;
    if (typeof r[k] === 'string' && r[k].trim()) out[k] = r[k].trim();
    else warn(k, 'not a non-empty string');
  }
  if (name === 'copilot') {
    if (r.accountType !== undefined) {
      if (COPILOT_ACCOUNT_TYPES.includes(r.accountType)) out.accountType = r.accountType;
      else warn('accountType', `must be one of ${COPILOT_ACCOUNT_TYPES.join(' | ')}`);
    }
    if (r.enterpriseHost !== undefined) {
      const h = normalizeGheHost(r.enterpriseHost);
      if (out.accountType !== GHE_COM_ACCOUNT_TYPE) warn('enterpriseHost', `ignored unless accountType is ${GHE_COM_ACCOUNT_TYPE}`);
      else if (h) out.enterpriseHost = h;
      else warn('enterpriseHost', 'must be a GHE.com host like acme.ghe.com');
    }
    if (r.login !== undefined) {
      if (typeof r.login === 'string' && r.login.trim()) out.login = r.login.trim();
      else warn('login', 'not a non-empty string');
    }
  } else if (r.baseUrl !== undefined) {
    if (isUpstreamBaseUrl(r.baseUrl)) out.baseUrl = r.baseUrl.trim().replace(/\/+$/, '');
    else warn('baseUrl', 'not an http(s) URL');
  }
  if (r.maxConcurrent !== undefined) {
    const n = Number(r.maxConcurrent);
    if (Number.isInteger(n) && n >= 1 && n <= MAX_PROVIDER_CONCURRENCY) out.maxConcurrent = n;
    else warn('maxConcurrent', `must be an integer from 1 to ${MAX_PROVIDER_CONCURRENCY}`);
  }
  return out;
}

export function providerConfig(name) {
  if (!UPSTREAM_PROVIDERS.includes(name)) throw new Error(`unknown provider ${JSON.stringify(name)}`);
  if (homeGuarded()) return providerDefaults(name);
  const all = readSettings().providers;
  const raw = all && typeof all === 'object' && !Array.isArray(all) ? all[name] : undefined;
  return { ...providerDefaults(name), ...sanitizeProvider(name, raw) };
}

function providerDefaults(name) {
  const d = { maxConcurrent: DEFAULT_PROVIDER_CONCURRENCY[name] };
  if (name === 'copilot') d.accountType = 'individual';
  else d.baseUrl = PROVIDER_DEFAULT_BASE_URL[name];
  return d;
}

export function allProviders() {
  return Object.fromEntries(UPSTREAM_PROVIDERS.map((n) => [n, providerConfig(n)]));
}

export function providerSecretSet(name) {
  const cfg = providerConfig(name);
  return PROVIDER_SECRET_KEYS[name].some((k) => typeof cfg[k] === 'string' && cfg[k]);
}

export function resolveProviderSecret(value, sourceEnv = process.env, field = null) {
  if (typeof value !== 'string' || !value) return '';
  if (isVaultRef(value)) return field ? resolveSettingsSecretSync(value, field) : '';
  const ref = modelEnvRef(value);
  if (ref === null) return value;
  const v = sourceEnv ? sourceEnv[ref] : undefined;
  return typeof v === 'string' ? v.trim() : '';
}

export function maskStoredSecret(value, field) {
  if (!isVaultRef(value)) return maskModelEnvValue(value);
  const resolved = resolveSettingsSecretSync(value, field);
  return resolved ? maskModelEnvValue(resolved) : '••••••';
}

const NO_RECHECK = () => {};

export async function sealSecrets(items, { before } = {}) {
  const values = items.map((it) => it.value);
  if (!items.length) return { values, recheck: NO_RECHECK };
  const { secretVaultEnabled } = await import('./secrets/flag.mjs');
  if (!secretVaultEnabled()) return { values, recheck: NO_RECHECK };
  settingsToChange();
  if (before) await before();
  const m = await import('./secrets/settings-vault.mjs');
  const r = await m.sealSettingsSecrets(items);
  let recheck = NO_RECHECK;
  if (r.plainFallback) recheck = (settings) => m.assertNothingVaulted(settings, r.reason);
  else if (r.sealed) recheck = () => m.assertSealedHomeOwnsSettings(r.home);
  return { values: r.values, recheck };
}

export async function primeSettingsVaultIfEnabled({ settle = false, ...rest } = {}) {
  const { vaultFilePresent, watchForVault } = await import('./secrets/flag.mjs');
  if (!vaultFilePresent({ home: rest.home })) {
    watchForVault(rest);
    return null;
  }
  const m = await import('./secrets/settings-vault.mjs');
  const r = await (settle ? m.settleSettingsVaultPrime(rest) : m.primeSettingsVault(rest));
  if (r?.state === 'ready') await (await import('./secrets/store-vault.mjs')).settleDroppedOnPrime(rest);
  return r;
}

const valueAt = (o, path) => path.reduce((x, k) => (x && typeof x === 'object' ? x[k] : undefined), o);

export function settingsSecretLiterals(settings) {
  const out = [];
  for (const slot of settingsSecretSlots(settings)) {
    const v = slot.value;
    if (typeof v !== 'string' || !v || isVaultRef(v) || modelEnvRef(v) !== null) continue;
    if (slot.path[2] === 'env' && modelEnvField(slot.path[3]) === null) continue;
    out.push({ path: slot.path, field: slot.field, value: v, ...(slot.path[0] === 'models' ? { modelId: slot.modelId } : {}) });
  }
  return out;
}

export function swapSettingsSecretLiterals(swaps, { beforeWrite = () => {} } = {}) {
  const raw = settingsRawText();
  const settings = readSettings();
  const adopted = [];
  for (const sw of swaps) {
    const parent = valueAt(settings, sw.path.slice(0, -1));
    const key = sw.path[sw.path.length - 1];
    if (!parent || typeof parent !== 'object' || parent[key] !== sw.value) continue;
    if (sw.path[0] === 'models' && valueAt(settings, ['models', sw.path[1], 'id']) !== sw.modelId) continue;
    parent[key] = sw.ref;
    adopted.push(sw);
  }
  if (!adopted.length) return { adopted, write: Promise.resolve() };
  beforeWrite();
  const w = writeUnlessStale(settings, raw, { release: true });
  return w.stale ? { adopted: [], write: w.write } : { adopted, write: w.write };
}

const STALE_SETTINGS = Symbol('stale settings');

function settingsRawText() {
  try { return readFileSync(settingsFile(), 'utf8'); } catch { return null; }
}

function writeUnlessStale(settings, raw, { release }) {
  let stale = false;
  const beforeRename = () => { if (settingsRawText() !== raw) { stale = true; throw STALE_SETTINGS; } };
  const write = persistSettings(settings, { beforeRename, release }).catch((err) => { if (err !== STALE_SETTINGS) throw err; });
  return { stale, write };
}

export async function restoreSettingsSecretRefs(swaps, { beforeWrite = () => {} } = {}) {
  const raw = settingsRawText();
  const settings = readSettings();
  let restored = 0;
  for (const sw of swaps) {
    const parent = valueAt(settings, sw.path.slice(0, -1));
    const key = sw.path[sw.path.length - 1];
    // Why: A key saved since the export read this file would be overwritten by its old value.
    if (!parent || typeof parent !== 'object' || parent[key] !== sw.ref) continue;
    if (sw.path[0] === 'models' && valueAt(settings, ['models', sw.path[1], 'id']) !== sw.modelId) continue;
    parent[key] = sw.value;
    restored++;
  }
  if (!restored) return { restored: 0 };
  beforeWrite();
  const w = writeUnlessStale(settings, raw, { release: false });
  await w.write;
  return { restored: w.stale ? 0 : restored };
}

async function sealPatch(patch, describe, opts) {
  const items = [];
  const slots = [];
  const walk = (v, path) => {
    if (typeof v === 'string') {
      const d = describe(path);
      items.push({ value: v, current: d.current, field: d.field ?? null, vaulted: !!d.field, allowRef: !!d.allowRef });
      slots.push(path);
    } else if (v && typeof v === 'object') {
      for (const [k, x] of Object.entries(v)) walk(x, [...path, k]);
    }
  };
  walk(patch, []);
  const { values, recheck } = await sealSecrets(items, opts);
  if (values.every((v, i) => v === items[i].value)) return { patch, recheck };
  const out = structuredClone(patch);
  values.forEach((v, i) => {
    const path = slots[i];
    valueAt(out, path.slice(0, -1))[path[path.length - 1]] = v;
  });
  return { patch: out, recheck };
}

// Why: Only the server's own copy may bring a vault reference: taken from a client, it
// would send another model's key to the address in that patch.
function modelLeaf(path, stored, copied = {}) {
  const current = valueAt(stored, path);
  if (path[0] === 'env' && path.length === 2) return { field: modelEnvField(path[1]), current, allowRef: !!copied.env?.(path[1]) };
  if (path[0] === 'upstream' && path[1] === 'apiKey' && path.length === 2) {
    return { field: settingsSecretField('models', 'upstream', 'apiKey'), current, allowRef: !!copied.apiKey };
  }
  return { field: null, current };
}

function sealProviderBlock(name, patch) {
  const block = valueAt(readSettings(), ['providers', name]);
  return sealPatch(patch, ([k]) => ({
    field: k === 'apiKey' ? settingsSecretField('providers', name, k) : null, current: valueAt(block, [k]),
  }));
}

function modelEnvField(key) {
  if (isReadableModelEnvKey(key)) return null;
  try { return settingsSecretField('models', 'env', key); } catch { return null; }
}

export function assertProviderPatch(name, patch) {
  if (!UPSTREAM_PROVIDERS.includes(name)) throw new Error(`unknown provider ${JSON.stringify(name)}`);
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw new Error('provider patch must be an object');
  const allowed = new Set([...PROVIDER_SECRET_KEYS[name], 'maxConcurrent',
    ...(name === 'copilot' ? ['accountType', 'enterpriseHost', 'login'] : ['baseUrl'])]);
  for (const [k, v] of Object.entries(patch)) {
    if (!allowed.has(k)) throw new Error(`unknown provider field ${JSON.stringify(k)} for ${name}`);
    if (isClearInput(v)) continue;
    if (PROVIDER_SECRET_KEYS[name].includes(k) || k === 'login') {
      if (typeof v !== 'string' || !v.trim()) throw new Error(`${k} must be a non-empty string`);
    } else if (k === 'accountType') {
      if (!COPILOT_ACCOUNT_TYPES.includes(v)) throw new Error(`accountType must be one of ${COPILOT_ACCOUNT_TYPES.join(' | ')}`);
    } else if (k === 'enterpriseHost') {
      if (!normalizeGheHost(v)) throw new Error('enterpriseHost must be a GHE.com host like acme.ghe.com, with no path, port or credentials');
    } else if (k === 'baseUrl') {
      if (!isUpstreamBaseUrl(v)) throw new Error('baseUrl must be an http(s) URL with no query or fragment');
    } else if (k === 'maxConcurrent') {
      const n = Number(v);
      if (!Number.isInteger(n) || n < 1 || n > MAX_PROVIDER_CONCURRENCY) throw new Error(`maxConcurrent must be an integer from 1 to ${MAX_PROVIDER_CONCURRENCY}`);
    }
  }
}

function mergeProviderBlock(currentProviders, name, patch) {
  const cur = isObj(currentProviders) && isObj(currentProviders[name]) ? { ...currentProviders[name] } : {};
  const before = { ...cur };
  for (const [k, v] of Object.entries(patch)) {
    if (isClearInput(v)) delete cur[k];
    else if (k === 'maxConcurrent') cur[k] = Number(v);
    else if (k === 'baseUrl') cur[k] = v.trim().replace(/\/+$/, '');
    else if (k === 'enterpriseHost') cur[k] = normalizeGheHost(v);
    else cur[k] = typeof v === 'string' ? v.trim() : v;
  }
  if (name === 'copilot') reconcileCopilotBlock(before, cur, patch);
  return cur;
}

function reconcileCopilotBlock(before, after, patch) {
  const type = after.accountType ?? 'individual';
  const setsHost = Object.hasOwn(patch, 'enterpriseHost') && !isClearInput(patch.enterpriseHost);
  if (setsHost && type !== GHE_COM_ACCOUNT_TYPE) throw new Error(`enterpriseHost applies only to accountType ${GHE_COM_ACCOUNT_TYPE}`);
  if (type !== GHE_COM_ACCOUNT_TYPE) delete after.enterpriseHost;
  else if (!normalizeGheHost(after.enterpriseHost) && (Object.hasOwn(patch, 'accountType') || Object.hasOwn(patch, 'enterpriseHost'))) {
    throw new Error(`accountType ${GHE_COM_ACCOUNT_TYPE} needs enterpriseHost (your GHE.com tenant, like acme.ghe.com)`);
  }
  if (copilotBlockHost(before) !== copilotBlockHost(after) && !Object.hasOwn(patch, 'githubToken')) {
    delete after.githubToken;
    delete after.login;
  }
}

export function nextProviders(currentProviders, name, patch) {
  assertProviderPatch(name, patch);
  const all = isObj(currentProviders) ? { ...currentProviders } : {};
  const cur = mergeProviderBlock(currentProviders, name, patch);
  if (Object.keys(cur).length) all[name] = cur; else delete all[name];
  return Object.keys(all).length ? all : undefined;
}

function assertAgreedSignOut(providers, patch, agreed) {
  const raw = isObj(providers) && isObj(providers.copilot) ? providers.copilot : {};
  const seen = sanitizeProvider('copilot', raw);
  if (!resolveProviderSecret(seen.githubToken, process.env, 'providers.copilot.githubToken')) return;
  if (mergeProviderBlock(providers, 'copilot', patch).githubToken === raw.githubToken) return;
  if (agreed && agreed.host === copilotBlockHost(seen) && agreed.login === (seen.login || '')) return;
  throw Object.assign(new Error('GitHub Copilot is signed in with another account or host than the one you agreed to sign out. Nothing was changed.'), { code: 'COPILOT_SIGN_IN_CHANGED' });
}

export async function updateProvider(name, patch = {}, { dryRun = false, expectCopilotHost, agreedSignOut } = {}) {
  if (!UPSTREAM_PROVIDERS.includes(name)) throw new Error(`unknown provider ${JSON.stringify(name)}`);
  assertTestSettingsAccess();
  assertProviderPatch(name, patch);
  const commitCheck = (settings) => {
    if (name === 'copilot' && agreedSignOut !== undefined) assertAgreedSignOut(settings.providers, patch, agreedSignOut);
    if (expectCopilotHost === undefined) return;
    const stored = isObj(settings.providers) && isObj(settings.providers.copilot) ? settings.providers.copilot : {};
    if (copilotBlockHost(stored) !== (expectCopilotHost || 'github.com')) throw Object.assign(new Error('the Copilot GitHub host changed during the sign-in; start it again'), { code: 'HOST_CHANGED' });
  };
  let recheck = NO_RECHECK;
  if (!dryRun) {
    const block = valueAt(settingsToChange(), ['providers', name]);
    ({ patch, recheck } = await sealPatch(patch, ([k]) => ({
      field: PROVIDER_SECRET_KEYS[name].includes(k) ? settingsSecretField('providers', name, k) : null, current: valueAt(block, [k]),
    }), { before: () => commitCheck(settingsToChange()) }));
  }
  const settings = settingsToChange();
  recheck(settings);
  commitCheck(settings);
  if (dryRun) return { ...providerDefaults(name), ...sanitizeProvider(name, mergeProviderBlock(settings.providers, name, patch)) };
  const v = nextProviders(settings.providers, name, patch);
  if (v === undefined) delete settings.providers; else settings.providers = v;
  await persistSettings(settings);
  return providerConfig(name);
}

const SPEECH_DEFAULTS = Object.freeze({
  stt: Object.freeze({ engine: 'browser', baseUrl: 'http://127.0.0.1:8080/v1', model: 'whisper-1', language: 'auto', pause: 0.7 }),
  tts: Object.freeze({ engine: 'browser', baseUrl: '', model: 'tts-1', voice: 'af_heart', speed: 1 }),
});
const SPEECH_FIELDS = Object.freeze({
  stt: Object.freeze(['engine', 'baseUrl', 'apiKey', 'model', 'language', 'pause']),
  tts: Object.freeze(['engine', 'baseUrl', 'apiKey', 'model', 'voice', 'speed']),
});
const SPEECH_ENGINES = Object.freeze({ stt: Object.freeze(['browser', 'server']), tts: Object.freeze(['browser', 'server', 'off']) });
const SPEECH_LANG_RE = /^(auto|[a-z]{2,3})$/;
const SPEECH_ID_RE = /^[\w.:/@+-]{1,128}$/;
const speechObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);

function speechFieldError(k, v, kind) {
  if (k === 'engine') return typeof v === 'string' && SPEECH_ENGINES[kind].includes(v.trim().toLowerCase()) ? null : `engine must be ${SPEECH_ENGINES[kind].map((e) => `"${e}"`).join(' or ')}`;
  if (k === 'baseUrl') return isUpstreamBaseUrl(v) ? null : 'baseUrl must be an http(s) URL with no query or fragment';
  if (k === 'apiKey') return typeof v === 'string' && v.trim() ? null : 'apiKey must be a non-empty string';
  if (k === 'language') return typeof v === 'string' && SPEECH_LANG_RE.test(v.trim().toLowerCase()) ? null : 'language must be "auto" or an ISO 639 code such as "bg"';
  if (k === 'pause') { const n = Number(v); return (typeof v === 'number' || typeof v === 'string') && String(v).trim() !== '' && Number.isFinite(n) && n >= 0.3 && n <= 5 ? null : 'pause must be a number of seconds from 0.3 to 5'; }
  if (k === 'speed') { const n = Number(v); return (typeof v === 'number' || typeof v === 'string') && Number.isFinite(n) && n >= 0.25 && n <= 4 ? null : 'speed must be a number from 0.25 to 4'; }
  return typeof v === 'string' && SPEECH_ID_RE.test(v.trim()) ? null : `${k} must be an id (letters, digits and . _ - : / @ +)`;
}

function normSpeechField(k, v) {
  if (k === 'baseUrl') return v.trim().replace(/\/+$/, '');
  if (k === 'speed' || k === 'pause') return Number(v);
  if (k === 'language' || k === 'engine') return v.trim().toLowerCase();
  return v.trim();
}

function sanitizeSpeech(raw) {
  const r = speechObj(raw) ? raw : {};
  const out = { stt: {}, tts: {} };
  for (const kind of Object.keys(SPEECH_FIELDS)) {
    const side = speechObj(r[kind]) ? r[kind] : {};
    for (const k of SPEECH_FIELDS[kind]) {
      if (side[k] === undefined) continue;
      const why = speechFieldError(k, side[k], kind);
      if (why) console.warn(`[worca] providers.speech.${kind}.${k}: ${why}; ignored`);
      else out[kind][k] = normSpeechField(k, side[k]);
    }
  }
  return out;
}

export function speechConfig() {
  const d = { stt: { ...SPEECH_DEFAULTS.stt }, tts: { ...SPEECH_DEFAULTS.tts } };
  if (homeGuarded()) return d;
  const all = readSettings().providers;
  const s = sanitizeSpeech(speechObj(all) ? all.speech : undefined);
  return { stt: { ...d.stt, ...s.stt }, tts: { ...d.tts, ...s.tts } };
}

export async function updateSpeech(patch = {}) {
  assertTestSettingsAccess();
  if (!speechObj(patch)) throw new Error('speech patch must be an object');
  for (const [kind, side] of Object.entries(patch)) {
    if (!SPEECH_FIELDS[kind]) throw new Error(`unknown speech service ${JSON.stringify(kind)} (stt or tts)`);
    if (!speechObj(side)) throw new Error(`speech.${kind} must be an object`);
    for (const [k, v] of Object.entries(side)) {
      if (!SPEECH_FIELDS[kind].includes(k)) throw new Error(`unknown speech field ${JSON.stringify(k)} for ${kind}`);
      if (isClearInput(v)) continue;
      const why = speechFieldError(k, v, kind);
      if (why) throw new Error(`${kind}: ${why}`);
    }
  }
  const stored = valueAt(settingsToChange(), ['providers', 'speech']);
  let recheck;
  ({ patch, recheck } = await sealPatch(patch, ([kind, k]) => ({
    field: k === 'apiKey' ? settingsSecretField('providers', 'speech', kind, k) : null, current: valueAt(stored, [kind, k]),
  })));
  const settings = settingsToChange();
  recheck(settings);
  const all = speechObj(settings.providers) ? settings.providers : {};
  const cur = speechObj(all.speech) ? { ...all.speech } : {};
  for (const [kind, side] of Object.entries(patch)) {
    const s = speechObj(cur[kind]) ? { ...cur[kind] } : {};
    for (const [k, v] of Object.entries(side)) {
      if (isClearInput(v)) delete s[k]; else s[k] = normSpeechField(k, v);
    }
    if (Object.keys(s).length) cur[kind] = s; else delete cur[kind];
  }
  if (Object.keys(cur).length) all.speech = cur; else delete all.speech;
  if (Object.keys(all).length) settings.providers = all; else delete settings.providers;
  await persistSettings(settings);
  return speechConfig();
}

const IMAGES_FIELDS = Object.freeze(['service', 'baseUrl', 'model', 'apiKey', 'price']);
const IMAGES_PRICE_MISSING = 'Enter a price; 0 for a free server';
const IMAGES_QUIET = Object.freeze({ quiet: true });

function imagesFieldError(k, v) {
  if (k === 'service') return typeof v === 'string' && Object.hasOwn(IMAGE_SERVICES, v.trim().toLowerCase()) ? null : `unknown image service "${v}" (openai, xai, openrouter or other)`;
  if (k === 'baseUrl') return isUpstreamBaseUrl(v) ? null : 'baseUrl must be an http(s) URL with no query or fragment';
  if (k === 'apiKey') return typeof v === 'string' && v.trim() ? null : 'apiKey must be a non-empty string';
  if (k === 'price') {
    const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() ? Number(v) : NaN;
    return Number.isFinite(n) && n >= 0 ? null : IMAGES_PRICE_MISSING;
  }
  return typeof v === 'string' && SPEECH_ID_RE.test(v.trim()) ? null : `${k} must be an id (letters, digits and . _ - : / @ +)`;
}

function normImagesField(k, v) {
  if (k === 'baseUrl') return v.trim().replace(/\/+$/, '');
  if (k === 'price') return Number(v);
  if (k === 'service') return v.trim().toLowerCase();
  return v.trim();
}

function sanitizeImages(raw, { quiet = false } = {}) {
  const r = isObj(raw) ? raw : {};
  const out = {};
  for (const k of IMAGES_FIELDS) {
    if (r[k] === undefined) continue;
    const why = imagesFieldError(k, r[k]);
    if (!why) out[k] = normImagesField(k, r[k]);
    else if (!quiet) console.warn(`[worca] providers.images.${k}: ${why}; ignored`);
  }
  return out;
}

function effectiveImages(block, opts) {
  const s = sanitizeImages(block, opts);
  const service = s.service || 'openai';
  const preset = IMAGE_SERVICES[service];
  return { service, baseUrl: preset.baseUrl, model: preset.model, apiKey: '', price: null, ...s };
}

export function imagesConfig() {
  if (homeGuarded()) return effectiveImages(undefined);
  const all = readSettings().providers;
  return effectiveImages(isObj(all) ? all.images : undefined);
}

export async function updateImages(patch = {}) {
  assertTestSettingsAccess();
  if (!isObj(patch)) throw new Error('images patch must be an object');
  for (const [k, v] of Object.entries(patch)) {
    if (!IMAGES_FIELDS.includes(k)) throw new Error(`unknown images field ${JSON.stringify(k)}`);
    if (isClearInput(v)) continue;
    const why = imagesFieldError(k, v);
    if (why) throw new Error(why);
  }
  let recheck;
  ({ patch, recheck } = await sealProviderBlock('images', patch));
  const settings = settingsToChange();
  recheck(settings);
  const all = isObj(settings.providers) ? settings.providers : {};
  const stored = isObj(all.images) ? all.images : {};
  const next = { ...stored };
  for (const [k, v] of Object.entries(patch)) {
    if (isClearInput(v)) delete next[k]; else next[k] = normImagesField(k, v);
  }
  if (!Object.hasOwn(patch, 'apiKey')
    && originOf(effectiveImages(next, IMAGES_QUIET).baseUrl) !== originOf(effectiveImages(stored, IMAGES_QUIET).baseUrl)) delete next.apiKey;
  const kept = sanitizeImages(next, IMAGES_QUIET);
  if (Object.keys(kept).length && kept.price === undefined) throw new Error(IMAGES_PRICE_MISSING);
  if (Object.keys(kept).length) all.images = next; else delete all.images;
  if (Object.keys(all).length) settings.providers = all; else delete settings.providers;
  await persistSettings(settings);
  return imagesConfig();
}

const SOUND_FIELDS = Object.freeze(['apiKey']);
const SOUND_KEY_MAX = 512;
const SOUND_QUIET = Object.freeze({ quiet: true });

function soundFieldError(k, v) {
  if (typeof v !== 'string' || !v.trim()) return `${k} must be a non-empty string`;
  return v.trim().length > SOUND_KEY_MAX ? `${k} must be at most ${SOUND_KEY_MAX} characters` : null;
}

function sanitizeSound(raw, { quiet = false } = {}) {
  const r = isObj(raw) ? raw : {};
  const out = {};
  for (const k of SOUND_FIELDS) {
    if (r[k] === undefined) continue;
    const why = soundFieldError(k, r[k]);
    if (!why) out[k] = r[k].trim();
    else if (!quiet) console.warn(`[worca] providers.sound.${k}: ${why}; ignored`);
  }
  return out;
}

export function soundConfig() {
  if (homeGuarded()) return { apiKey: '' };
  const all = readSettings().providers;
  return { apiKey: '', ...sanitizeSound(isObj(all) ? all.sound : undefined) };
}

export async function updateSound(patch = {}) {
  assertTestSettingsAccess();
  if (!isObj(patch)) throw new Error('sound patch must be an object');
  for (const [k, v] of Object.entries(patch)) {
    if (!SOUND_FIELDS.includes(k)) throw new Error(`unknown sound field ${JSON.stringify(k)}`);
    if (isClearInput(v)) continue;
    const why = soundFieldError(k, v);
    if (why) throw new Error(why);
  }
  let recheck;
  ({ patch, recheck } = await sealProviderBlock('sound', patch));
  const settings = settingsToChange();
  recheck(settings);
  const all = isObj(settings.providers) ? settings.providers : {};
  const next = isObj(all.sound) ? { ...all.sound } : {};
  for (const [k, v] of Object.entries(patch)) {
    if (isClearInput(v)) delete next[k]; else next[k] = v.trim();
  }
  if (Object.keys(sanitizeSound(next, SOUND_QUIET)).length) all.sound = next; else delete all.sound;
  if (Object.keys(all).length) settings.providers = all; else delete settings.providers;
  await persistSettings(settings);
  return soundConfig();
}

const OPENROUTER_FIELDS = Object.freeze(['apiKey', 'maxConcurrent', 'order', 'sort', 'allowFallbacks']);
const OPENROUTER_DEFAULT_CONCURRENCY = 8;
const OPENROUTER_QUIET = Object.freeze({ quiet: true });
const openRouterDefaults = () => ({ apiKey: '', maxConcurrent: OPENROUTER_DEFAULT_CONCURRENCY, order: [], sort: '', allowFallbacks: true });

function openRouterOrder(v) {
  const list = typeof v === 'string' ? v.split(',') : v;
  if (!Array.isArray(list) || list.some((s) => typeof s !== 'string')) return null;
  return list.map((s) => s.trim()).filter(Boolean);
}

function openRouterFieldError(k, v) {
  if (k === 'apiKey') return typeof v === 'string' && v.trim() ? null : 'apiKey must be a non-empty string';
  if (k === 'maxConcurrent') {
    const n = Number(v);
    return Number.isInteger(n) && n >= 1 && n <= MAX_PROVIDER_CONCURRENCY ? null : `maxConcurrent must be an integer from 1 to ${MAX_PROVIDER_CONCURRENCY}`;
  }
  if (k === 'order') return openRouterOrder(v) ? null : 'order must be a list of provider names';
  if (k === 'sort') return v === '' || OPENROUTER_SORTS.includes(v) ? null : `sort must be one of ${OPENROUTER_SORTS.join(' | ')}, or empty`;
  return typeof v === 'boolean' ? null : 'allowFallbacks must be true or false';
}

function openRouterStoredValue(k, v) {
  if (k === 'apiKey') return v.trim();
  if (k === 'maxConcurrent') { const n = Number(v); return n === OPENROUTER_DEFAULT_CONCURRENCY ? undefined : n; }
  if (k === 'order') { const list = openRouterOrder(v); return list.length ? list : undefined; }
  if (k === 'sort') return v || undefined;
  return v === false ? false : undefined;
}

function sanitizeOpenRouter(raw, { quiet = false } = {}) {
  const r = isObj(raw) ? raw : {};
  const out = {};
  for (const k of OPENROUTER_FIELDS) {
    if (r[k] === undefined) continue;
    const why = openRouterFieldError(k, r[k]);
    if (why) { if (!quiet) console.warn(`[worca] providers.openrouter.${k}: ${why}; ignored`); continue; }
    const v = openRouterStoredValue(k, r[k]);
    if (v !== undefined) out[k] = v;
  }
  return out;
}

export function openRouterConfig() {
  if (homeGuarded()) return openRouterDefaults();
  const all = readSettings().providers;
  return { ...openRouterDefaults(), ...sanitizeOpenRouter(isObj(all) ? all.openrouter : undefined) };
}

export async function updateOpenRouter(patch = {}, { dryRun = false } = {}) {
  assertTestSettingsAccess();
  if (!isObj(patch)) throw new Error('openrouter patch must be an object');
  for (const [k, v] of Object.entries(patch)) {
    if (!OPENROUTER_FIELDS.includes(k)) throw new Error(`unknown provider field ${JSON.stringify(k)} for openrouter`);
    if (isClearInput(v)) continue;
    const why = openRouterFieldError(k, v);
    if (why) throw new Error(why);
  }
  let recheck = NO_RECHECK;
  if (!dryRun) ({ patch, recheck } = await sealProviderBlock('openrouter', patch));
  const settings = settingsToChange();
  recheck(settings);
  const all = isObj(settings.providers) ? settings.providers : {};
  const next = isObj(all.openrouter) ? { ...all.openrouter } : {};
  for (const [k, v] of Object.entries(patch)) {
    const stored = isClearInput(v) ? undefined : openRouterStoredValue(k, v);
    if (stored === undefined) delete next[k]; else next[k] = stored;
  }
  if (dryRun) return { ...openRouterDefaults(), ...sanitizeOpenRouter(next) };
  if (Object.keys(sanitizeOpenRouter(next, OPENROUTER_QUIET)).length) all.openrouter = next; else delete all.openrouter;
  if (Object.keys(all).length) settings.providers = all; else delete settings.providers;
  await persistSettings(settings);
  return openRouterConfig();
}

export async function clearCopilotSignIn({ agreedSignOut } = {}) {
  return updateProvider('copilot', { githubToken: null, login: null }, { agreedSignOut });
}

export const UI_LEVELS = Object.freeze(['simple', 'advanced', 'expert']);
const isUiLevel = (v) => UI_LEVELS.includes(v);

export function uiLevel() {
  const v = readSettings().uiLevel;
  if (v === undefined) return null;
  if (isUiLevel(v)) return v;
  console.warn(`[worca] invalid uiLevel ${JSON.stringify(v)}; using the default`);
  return null;
}

export function defaultUiLevel({ fresh } = {}) {
  return fresh ? 'simple' : 'expert';
}

export function assertUiLevelInput(input) {
  if (isClearInput(input)) return;
  if (!isUiLevel(input)) throw new Error('uiLevel must be simple, advanced or expert');
}

export function nextUiLevel(input) { assertUiLevelInput(input); return isClearInput(input) ? undefined : input; }

export async function setUiLevel(input) {
  const v = nextUiLevel(input);
  const settings = settingsToChange();
  if (v === undefined) delete settings.uiLevel;
  else settings.uiLevel = v;
  await persistSettings(settings);
  return { uiLevel: uiLevel() };
}

const warnedFlags = new Set();
function warnFlagOnce(path, value) {
  const id = `${path}:${JSON.stringify(value)}`;
  if (warnedFlags.has(id)) return;
  warnedFlags.add(id);
  console.warn(`[worca] ignoring settings.json ${path} = ${JSON.stringify(value)} (want true or false)`);
}

// Why: Without this guard a test reads the developer's own flags and passes or fails by them.
export function storedFlags({ toChange = false } = {}) {
  if (homeGuarded()) return {};
  const v = (toChange ? settingsToChange() : readSettings()).flags;
  if (v === undefined) return {};
  if (!isObj(v)) { warnFlagOnce('flags', v); return {}; }
  return Object.fromEntries(Object.entries(v).filter(([k, b]) => {
    if (toChange || typeof b === 'boolean') return true;
    if (!wasFlag(k)) warnFlagOnce(`flags.${k}`, b);
    return false;
  }));
}

export async function writeStoredFlags(map) {
  if (homeGuarded()) {
    throw new Error('feature-flag write under the node:test runner; sandbox HOME/USERPROFILE '
      + 'and set WORCA_TEST_ALLOW_HOME_FALLBACK=1 (tests must never touch the real ~/.worca-cc)');
  }
  const settings = settingsToChange();
  if (isObj(map) && Object.keys(map).length) settings.flags = { ...map };
  else delete settings.flags;
  await persistSettings(settings);
}

const ONBOARDING_FLAGS = Object.freeze(['hidden', 'welcomeSeen', 'workspaceGuideSeen', 'setupFinished', 'setupChecked', 'roleDefaultsNoticeSeen']);
const ONBOARDING_KEYS = Object.freeze([...ONBOARDING_FLAGS, 'guidesSeen', 'guidesReset']);
const SEEN_ONLY_KEYS = Object.freeze(['guidesSeen', 'workspaceGuideSeen']);

function storedGuidesSeen(raw) {
  if (!isObj(raw)) return {};
  return Object.fromEntries(Object.entries(raw).filter(([k, v]) => isGuideAreaId(k) && v === true));
}

const onboardingIn = ({ onboarding }) => {
  const obj = isObj(onboarding) ? onboarding : {};
  return {
    ...Object.fromEntries(ONBOARDING_FLAGS.map((k) => [k, obj[k] === true])),
    guidesSeen: storedGuidesSeen(obj.guidesSeen),
  };
};
export function onboardingPrefs() { return onboardingIn(readSettings()); }

export function assertOnboardingPrefsInput(patch) {
  if (!isObj(patch)) throw new Error('onboarding prefs must be an object');
  for (const [k, v] of Object.entries(patch)) {
    if (!ONBOARDING_KEYS.includes(k)) throw new Error(`unknown onboarding key ${JSON.stringify(k)}`);
    if (k === 'guidesSeen') {
      if (!isObj(v)) throw new Error('onboarding.guidesSeen must be an object');
      for (const [area, seen] of Object.entries(v)) {
        if (!isGuideAreaId(area)) throw new Error(`unknown how-it-works area ${JSON.stringify(area)}`);
        if (typeof seen !== 'boolean') throw new Error(`onboarding.guidesSeen.${area} must be true or false`);
      }
    } else if (typeof v !== 'boolean') {
      throw new Error(`onboarding.${k} must be true or false`);
    }
  }
}

export function isSeenOnlyPatch(patch) {
  if (!isObj(patch)) return false;
  const keys = Object.keys(patch);
  return keys.length > 0 && keys.every((k) => SEEN_ONLY_KEYS.includes(k));
}

export async function setOnboardingPrefs(patch = {}) {
  assertOnboardingPrefsInput(patch);
  const { onboarding, ...rest } = settingsToChange();
  const current = onboardingIn({ onboarding });
  const reset = patch.guidesReset === true;
  const base = reset ? { ...current, workspaceGuideSeen: false, guidesSeen: {} } : current;
  const flags = { ...base };
  for (const k of ONBOARDING_FLAGS) if (k in patch) flags[k] = patch[k];
  const guidesSeen = { ...base.guidesSeen };
  for (const [area, seen] of Object.entries(patch.guidesSeen || {})) {
    if (seen) guidesSeen[area] = true; else delete guidesSeen[area];
  }
  const { guidesSeen: _map, ...flagsOnly } = flags;
  const empty = ONBOARDING_FLAGS.every((k) => !flagsOnly[k]) && Object.keys(guidesSeen).length === 0;
  const next = Object.keys(guidesSeen).length ? { ...flagsOnly, guidesSeen } : flagsOnly;
  await persistSettings(empty ? rest : { ...rest, onboarding: next });
  return onboardingPrefs();
}

export const DEFAULT_SCHEDULE_GRACE_MIN = 360;
export const DEFAULT_SCHEDULE_IF_MISSED = 'run';
export const DEFAULT_SCHEDULE_MAX_FAILURES = 3;
export const SCHEDULE_IF_MISSED = ['run', 'skip'];

const isGraceMin = (v) => Number.isSafeInteger(v) && v >= 0 && v <= 10080;
const isMaxFailures = (v) => Number.isSafeInteger(v) && v >= 0 && v <= 100;

export function scheduleDefaults() {
  const s = readSettings();
  return {
    graceMin: isGraceMin(s.scheduleGraceMin) ? s.scheduleGraceMin : DEFAULT_SCHEDULE_GRACE_MIN,
    ifMissed: SCHEDULE_IF_MISSED.includes(s.scheduleIfMissed) ? s.scheduleIfMissed : DEFAULT_SCHEDULE_IF_MISSED,
    maxFailures: isMaxFailures(s.scheduleMaxFailures) ? s.scheduleMaxFailures : DEFAULT_SCHEDULE_MAX_FAILURES,
  };
}

export function assertScheduleDefaultsInput(patch = {}) {
  const has = (k) => Object.prototype.hasOwnProperty.call(patch, k);
  const clear = (v) => v === '' || v === null || v === undefined;
  if (has('graceMin') && !clear(patch.graceMin) && !isGraceMin(patch.graceMin)) throw new Error('scheduleGraceMin must be a whole number of minutes from 0 to 10080');
  if (has('ifMissed') && !clear(patch.ifMissed) && !SCHEDULE_IF_MISSED.includes(patch.ifMissed)) throw new Error(`scheduleIfMissed must be one of ${SCHEDULE_IF_MISSED.join(' | ')}`);
  if (has('maxFailures') && !clear(patch.maxFailures) && !isMaxFailures(patch.maxFailures)) throw new Error('scheduleMaxFailures must be a whole number from 0 to 100');
}

export async function setScheduleDefaults(patch = {}) {
  assertScheduleDefaultsInput(patch);
  const has = (k) => Object.prototype.hasOwnProperty.call(patch, k);
  const clear = (v) => v === '' || v === null || v === undefined;
  const settings = settingsToChange();
  const put = (key, v) => { if (clear(v)) delete settings[key]; else settings[key] = v; };
  if (has('graceMin')) put('scheduleGraceMin', patch.graceMin);
  if (has('ifMissed')) put('scheduleIfMissed', patch.ifMissed);
  if (has('maxFailures')) put('scheduleMaxFailures', patch.maxFailures);
  await persistSettings(settings);
  return scheduleDefaults();
}

export const pinsPersonKey = (person) => String(person ?? '').trim().toLowerCase();
function pinsMap(settings) {
  const m = settings.chatHomePins;
  return Object.assign(Object.create(null), m && typeof m === 'object' && !Array.isArray(m) ? m : {});
}

export function chatHomePinsFor(person) {
  if (homeGuarded()) return storedPins(undefined);
  return storedPins(pinsMap(readSettings())[pinsPersonKey(person)]);
}

export async function setChatHomePinsFor(person, list) {
  const { pins, errors } = normalizePins(list);
  if (errors.length) throw Object.assign(new Error(errors[0]), { code: 'BAD_HOME_PINS' });
  const settings = settingsToChange();
  const map = pinsMap(settings);
  map[pinsPersonKey(person)] = pins;
  settings.chatHomePins = map;
  await persistSettings(settings);
  return chatHomePinsFor(person);
}

export function userTagDimensions() {
  if (homeGuarded()) return [];
  return normaliseDimensions(readSettings().tagDimensions).dims;
}

export async function setUserTagDimensions(list) {
  const { dims, errors } = normaliseDimensions(list ?? []);
  if (errors.length) throw Object.assign(new Error(errors[0]), { code: 'BAD_TAG_DIMENSIONS' });
  const settings = settingsToChange();
  if (dims.length) settings.tagDimensions = dims; else delete settings.tagDimensions;
  await persistSettings(settings);
  return userTagDimensions();
}

export function userEnforceTags() {
  if (homeGuarded()) return false;
  return readSettings().enforceTags === true;
}

export async function setUserEnforceTags(v) {
  if (typeof v !== 'boolean') throw Object.assign(new Error('enforceTags must be true or false'), { code: 'BAD_ENFORCE_TAGS' });
  const settings = settingsToChange();
  if (v) settings.enforceTags = true; else delete settings.enforceTags;
  await persistSettings(settings);
  return userEnforceTags();
}

export const SYNC_ON_DIVERGED = Object.freeze(['ask', 'origin', 'fail']);
export const DEFAULT_SYNC_SETTINGS = Object.freeze({ beforeRun: true, remote: 'origin', refreshMinutes: 10, onDiverged: 'ask' });
const SYNC_REMOTE_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;

export function normalizeSyncSettings(v, base = DEFAULT_SYNC_SETTINGS) {
  const o = v && typeof v === 'object' && !Array.isArray(v) ? v : {};
  return {
    beforeRun: typeof o.beforeRun === 'boolean' ? o.beforeRun : base.beforeRun,
    remote: typeof o.remote === 'string' && SYNC_REMOTE_RE.test(o.remote) ? o.remote : base.remote,
    refreshMinutes: Number.isInteger(o.refreshMinutes) && o.refreshMinutes >= 0 && o.refreshMinutes <= 1440 ? o.refreshMinutes : base.refreshMinutes,
    onDiverged: SYNC_ON_DIVERGED.includes(o.onDiverged) ? o.onDiverged : base.onDiverged,
  };
}
export function syncDefaults() { return normalizeSyncSettings(readSettings().sync); }

export function assertSyncSettingsInput(patch) {
  if (patch === null || patch === '') return;
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw new Error('sync must be an object');
  for (const k of Object.keys(patch)) if (!Object.hasOwn(DEFAULT_SYNC_SETTINGS, k)) throw new Error(`unknown sync setting: ${k}`);
  const set = (k) => k in patch && patch[k] !== null;
  if (set('beforeRun') && typeof patch.beforeRun !== 'boolean') throw new Error('sync.beforeRun must be true or false');
  if (set('remote') && !(typeof patch.remote === 'string' && SYNC_REMOTE_RE.test(patch.remote))) throw new Error('sync.remote must be a remote NAME (e.g. origin), never a URL');
  if (set('refreshMinutes') && !(Number.isInteger(patch.refreshMinutes) && patch.refreshMinutes >= 0 && patch.refreshMinutes <= 1440)) throw new Error('sync.refreshMinutes must be an integer 0–1440 (0 = never)');
  if (set('onDiverged') && !SYNC_ON_DIVERGED.includes(patch.onDiverged)) throw new Error(`sync.onDiverged must be one of ${SYNC_ON_DIVERGED.join(' | ')}`);
}
export function nextSyncSettings(current, patch) {
  assertSyncSettingsInput(patch);
  if (patch === null || patch === '') return undefined;
  const prev = isObj(current) ? current : {};
  const next = {};
  for (const k of Object.keys(DEFAULT_SYNC_SETTINGS)) if (Object.hasOwn(prev, k)) next[k] = normalizeSyncSettings(prev)[k];
  for (const [k, v] of Object.entries(patch)) { if (v === null) delete next[k]; else next[k] = v; }
  return Object.keys(next).length ? next : undefined;
}
export async function setSyncDefaults(patch) {
  const settings = settingsToChange();
  const v = nextSyncSettings(settings.sync, patch);
  if (v === undefined) delete settings.sync; else settings.sync = v;
  await persistSettings(settings);
  return syncDefaults();
}

export const DEFAULT_NETWORK_WAIT = Object.freeze({ enabled: true, maxWaitMin: 240 });
const isNetworkMaxWaitMin = (v) => Number.isInteger(v) && v >= 1 && v <= 1440;

export function normalizeNetworkWait(v, base = DEFAULT_NETWORK_WAIT) {
  const o = v && typeof v === 'object' && !Array.isArray(v) ? v : {};
  return {
    enabled: typeof o.enabled === 'boolean' ? o.enabled : base.enabled,
    maxWaitMin: isNetworkMaxWaitMin(o.maxWaitMin) ? o.maxWaitMin : base.maxWaitMin,
  };
}
export function networkWaitSettings() { return normalizeNetworkWait(readSettings().networkWait); }

export function assertNetworkWaitInput(patch) {
  if (patch === null || patch === '') return;
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw new Error('networkWait must be an object');
  for (const k of Object.keys(patch)) if (!Object.hasOwn(DEFAULT_NETWORK_WAIT, k)) throw new Error(`unknown networkWait setting: ${k}`);
  const set = (k) => k in patch && patch[k] !== null;
  if (set('enabled') && typeof patch.enabled !== 'boolean') throw new Error('networkWait.enabled must be true or false');
  if (set('maxWaitMin') && !isNetworkMaxWaitMin(patch.maxWaitMin)) throw new Error('networkWait.maxWaitMin must be a whole number of minutes from 1 to 1440');
}

export function nextNetworkWait(current, patch) {
  assertNetworkWaitInput(patch);
  if (patch === null || patch === '') return undefined;
  const prev = isObj(current) ? current : {};
  const next = {};
  for (const k of Object.keys(DEFAULT_NETWORK_WAIT)) if (Object.hasOwn(prev, k)) next[k] = normalizeNetworkWait(prev)[k];
  for (const [k, v] of Object.entries(patch)) { if (v === null) delete next[k]; else next[k] = v; }
  return Object.keys(next).length ? next : undefined;
}
export async function setNetworkWait(patch) {
  const settings = settingsToChange();
  const v = nextNetworkWait(settings.networkWait, patch);
  if (v === undefined) delete settings.networkWait; else settings.networkWait = v;
  await persistSettings(settings);
  return networkWaitSettings();
}

export function effectiveNetworkWait(env = process.env) {
  const s = networkWaitSettings();
  const flag = env?.WORCA_NETWORK_WAIT;
  const enabled = flag !== undefined && flag !== '' ? !/^(0|false|off|no)$/i.test(String(flag).trim()) : s.enabled;
  const raw = env?.WORCA_NETWORK_WAIT_MAX_MS;
  const n = Number(raw);
  const maxWaitMs = raw != null && raw !== '' && Number.isFinite(n) && n >= 0 ? n : s.maxWaitMin * 60_000;
  return { enabled, maxWaitMs };
}

export const DEFAULT_RUN_LIMITS = Object.freeze({ maxConcurrentRuns: 3, testWorkers: null, keepRunsDays: null });
const RUN_LIMIT_RANGES = Object.freeze({ maxConcurrentRuns: [1, 20], testWorkers: [1, 64], keepRunsDays: [1, 3650] });
const inRunLimit = (k, v) => Number.isInteger(v) && v >= RUN_LIMIT_RANGES[k][0] && v <= RUN_LIMIT_RANGES[k][1];

export function runLimits() {
  const stored = readSettings().runLimits;
  const o = isObj(stored) ? stored : {};
  return Object.fromEntries(Object.keys(DEFAULT_RUN_LIMITS).map((k) => [k, inRunLimit(k, o[k]) ? o[k] : DEFAULT_RUN_LIMITS[k]]));
}

export function assertRunLimitsInput(patch) {
  if (patch === null || patch === '') return;
  if (!isObj(patch)) throw new Error('runLimits must be an object');
  for (const [k, v] of Object.entries(patch)) {
    if (!Object.hasOwn(DEFAULT_RUN_LIMITS, k)) throw new Error(`unknown runLimits setting: ${k}`);
    const [lo, hi] = RUN_LIMIT_RANGES[k];
    if (v !== null && !inRunLimit(k, v)) throw new Error(`runLimits.${k} must be a whole number from ${lo} to ${hi}`);
  }
}

export const autoTestWorkers = () => Math.max(1, Math.floor(availableParallelism() / 2));

export function testWorkerCap() {
  return runLimits().testWorkers ?? autoTestWorkers();
}

export async function setRunLimits(patch) {
  assertRunLimitsInput(patch);
  const settings = settingsToChange();
  const next = patch === null || patch === '' ? {} : { ...(isObj(settings.runLimits) ? settings.runLimits : {}) };
  if (isObj(patch)) for (const [k, v] of Object.entries(patch)) { if (v === null) delete next[k]; else next[k] = v; }
  if (Object.keys(next).length) settings.runLimits = next; else delete settings.runLimits;
  await persistSettings(settings);
  return runLimits();
}

export const NETWORK_PROXY_AUTH = Object.freeze(['auto', 'none', 'basic', 'ntlm', 'digest']);
const NETWORK_PROXY_TIMEOUTS = ['connectMs', 'authMs', 'idleMs'];
const isProxyMs = (v) => Number.isInteger(v) && v >= 500 && v <= 3_600_000;
const isFixedPort = (v) => Number.isInteger(v) && v >= 1024 && v <= 65535;

export function networkProxySettings() {
  const v = readSettings().networkProxy;
  return v && typeof v === 'object' && !Array.isArray(v) ? { ...v } : {};
}

export function networkProxyEnabled(settings = readSettings()) {
  const s = settings && typeof settings === 'object' ? settings : {};
  const np = s.networkProxy && typeof s.networkProxy === 'object' ? s.networkProxy : {};
  if (typeof np.enabled === 'boolean') return np.enabled;
  return !!(s.flags && s.flags.corporateProxy === true);
}

export function migrateLegacyProxyFlag(settings) {
  const s = plainObject(settings) ?? {};
  const next = { ...s };
  if (!dropFlags(next, ['corporateProxy'])) return { changed: false, settings: s };
  const np = next.networkProxy && typeof next.networkProxy === 'object' ? next.networkProxy : {};
  if (s.flags.corporateProxy === true && typeof np.enabled !== 'boolean') next.networkProxy = { ...np, enabled: true };
  return { changed: true, settings: next };
}

export async function migrateCorporateProxyFlag() {
  const r = migrateLegacyProxyFlag(readSettings());
  if (!r.changed) return false;
  // Why: An error here would stop the start of the server and of every CLI command in a home that cannot be written.
  try { await persistSettings(r.settings); return true; } catch { return false; }
}

export function watchSettingsFile(onChange, { intervalMs = 1000 } = {}) {
  const file = settingsFile();
  const sig = () => {
    try { const st = statSync(file); return `${st.ino}|${st.mtimeMs}|${st.ctimeMs}|${st.size}`; } catch (err) { return err && err.code ? err.code : 'error'; }
  };
  let last = sig();
  const timer = setInterval(() => {
    const cur = sig();
    if (cur === last) return;
    last = cur;
    try { onChange(); } catch {}
  }, intervalMs);
  timer.unref();
  return () => clearInterval(timer);
}

export function readSettingsStrict() {
  return readJsonFileSync(settingsFile(), null, { accept: 'record' });
}

function normalizeProxyUpstream(raw) {
  const s = String(raw).trim();
  let u;
  try { u = new URL(s.includes('://') ? s : `http://${s}`); } catch { throw new Error('networkProxy.upstream is not a valid host:port'); }
  if (u.protocol !== 'http:') throw new Error('networkProxy.upstream must be an http:// proxy');
  if (u.username || u.password) throw new Error('networkProxy.upstream must not carry a user name or password (a password never goes into settings.json; use Log in)');
  if (!u.hostname) throw new Error('networkProxy.upstream has no host');
  return `http://${u.host}`;
}

export function assertNetworkProxyInput(patch) {
  if (patch === null || patch === '') return;
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw new Error('networkProxy must be an object');
  for (const k of Object.keys(patch)) if (!['enabled', 'upstream', 'auth', 'noProxy', 'timeouts', 'fixedPort'].includes(k)) throw new Error(`unknown networkProxy setting: ${k}`);
  if (patch.enabled != null && typeof patch.enabled !== 'boolean') throw new Error('networkProxy.enabled must be true or false');
  if (patch.upstream != null && patch.upstream !== '') normalizeProxyUpstream(patch.upstream);
  if (patch.auth != null && !NETWORK_PROXY_AUTH.includes(patch.auth)) throw new Error(`networkProxy.auth must be one of ${NETWORK_PROXY_AUTH.join(', ')}`);
  if (patch.fixedPort != null && !isFixedPort(patch.fixedPort)) throw new Error('networkProxy.fixedPort must be a port from 1024 to 65535');
  if (patch.noProxy != null) {
    const ok = typeof patch.noProxy === 'string' ? patch.noProxy.length <= 4096
      : Array.isArray(patch.noProxy) && patch.noProxy.length <= 200 && patch.noProxy.every((e) => typeof e === 'string' && e.length <= 253);
    if (!ok) throw new Error('networkProxy.noProxy must be a comma-separated list of hosts');
  }
  if (patch.timeouts != null) {
    if (typeof patch.timeouts !== 'object' || Array.isArray(patch.timeouts)) throw new Error('networkProxy.timeouts must be an object');
    for (const [k, v] of Object.entries(patch.timeouts)) {
      if (!NETWORK_PROXY_TIMEOUTS.includes(k)) throw new Error(`unknown networkProxy timeout: ${k}`);
      if (v !== null && !isProxyMs(v)) throw new Error(`networkProxy.timeouts.${k} must be 500 to 3600000 ms`);
    }
  }
}

export function mergeNetworkProxy(current, patch) {
  if (patch === null || patch === '') return {};
  const next = { ...(current || {}) };
  for (const [k, v] of Object.entries(patch)) {
    if (v === null || v === '') delete next[k];
    else if (k === 'upstream') next.upstream = normalizeProxyUpstream(v);
    else if (k === 'timeouts') {
      const t = { ...(next.timeouts || {}) };
      for (const [tk, tv] of Object.entries(v)) { if (tv === null) delete t[tk]; else t[tk] = tv; }
      if (Object.keys(t).length) next.timeouts = t; else delete next.timeouts;
    } else next[k] = v;
  }
  return next;
}

export function previewNetworkProxy(patch) {
  return nextNetworkProxy(networkProxySettings(), patch) ?? {};
}

export function nextNetworkProxy(current, patch) {
  assertNetworkProxyInput(patch);
  const next = mergeNetworkProxy(isObj(current) ? current : {}, patch);
  return Object.keys(next).length ? next : undefined;
}

export async function setNetworkProxy(patch) {
  const settings = settingsToChange();
  const next = nextNetworkProxy(settings.networkProxy, patch);
  if (next !== undefined) settings.networkProxy = next; else delete settings.networkProxy;
  await persistSettings(settings);
  return networkProxySettings();
}

const own = (key, def, read, write) => ({ key, kind: 'own', default: def, warnTail: null, read, write });

export const USER_SETTINGS = Object.freeze([
  own('root', '', getWorcaRoot, setWorcaRoot),
  own('chat', { notify: Object.fromEntries(CHAT_NOTIFY_EVENTS.map((e) => [e, true])), channels: {}, scriptTools: true, suggestions: true,
    summariseCommands: true, replyToRuns: true, runStart: 'auto' }, chatPrefs, setChatPrefs),
  own('projectsRoot', '', rawProjectsRoot, setProjectsRoot),
  own('pipelineCostLimitUsd', null, pipelineCostLimitUsd, setPipelineCostLimitUsd),
  own('totalCostLimitUsd', null, totalCostLimitUsd, setTotalCostLimitUsd),
  own('costLimitResetPeriod', DEFAULT_COST_RESET_PERIOD, costLimitResetPeriod, setCostLimitResetPeriod),
  own('humanRateUsdPerHour', null, humanRateUsdPerHour, setHumanRateUsdPerHour),
  own('askMaxTurns', DEFAULT_ASK_MAX_TURNS, askMaxTurns, setAskMaxTurns),
  own('askMaxBudgetUsd', DEFAULT_ASK_MAX_BUDGET_USD, askMaxBudgetUsd, setAskMaxBudgetUsd),
  own('askWeb', { enabled: false, anyHost: false, allowedDomains: [], search: null }, askWeb, setAskWeb),
  own('smartNaming', SMART_NAMING_DEFAULTS, smartNaming, setSmartNaming),
  DEBUG_SPAWN,
  own('keepAwake', DEFAULT_KEEP_AWAKE, keepAwakeEnabled, setKeepAwake),
  own('chatLinksInPanel', DEFAULT_CHAT_LINKS_IN_PANEL, chatLinksInPanel, setChatLinksInPanel),
  RESUME_AFTER_USAGE_LIMIT,
  AUTO_GENERATE_PR_DESCRIPTION,
  UPDATE_CHECK,
  own('titleModel', null, titleModel, setTitleModel),
  own('hideBuiltinModels', DEFAULT_HIDE_BUILTIN_MODELS, hideBuiltinModels, setHideBuiltinModels),
  own('hideBuiltinEngines', {}, hideBuiltinEngines, setHideBuiltinEngines),
  own('theme', DEFAULT_THEME, theme, setTheme),
  own('screensaver', DEFAULT_SCREENSAVER, screensaverSettings, setScreensaver),
  own('uiLevel', null, uiLevel, setUiLevel),
  own('flags', {}, storedFlags, writeStoredFlags),
  AUTO_WORKFLOW_MODEL,
  PR_DESCRIPTION_MODEL,
  own('memoryDefrag', UNSET_PAIR, memoryDefragModel, setMemoryDefragModel),
  AGENT_GEN_MODEL,
  NAMING_MODEL,
  COMMAND_SUMMARY_MODEL,
  own('secondOpinionModel', null, secondOpinionModelSetting, setSecondOpinionModel),
  own('workspaceScan', null, workspaceScanModels, setWorkspaceScanModels),
  own('runEngine', undefined, runEngineSetting, setRunEngineSetting),
  own('execEnv', undefined, execEnvSetting, setExecEnvSetting),
  ...Object.keys(E2B_INTS).map((key) => own(key, null, () => e2bIntSettingRaw(key), (input) => setE2bIntSetting(key, input))),
  own('dockerSandbox', null, dockerSandboxSettingRaw, setDockerSandboxSetting),
  STEP_MODELS,
  DESIGN_MODELS,
  MODEL_ROLE_PICKS,
  UTILITY_MODELS,
  own('askEngine', undefined, askEngineSetting, setAskEngineSetting),
  own('askModels', {}, askModelsSetting, setAskModels),
  own('requirementsInterview', undefined, requirementsInterviewSetting, setRequirementsInterview),
  own('schedule', { graceMin: DEFAULT_SCHEDULE_GRACE_MIN, ifMissed: DEFAULT_SCHEDULE_IF_MISSED, maxFailures: DEFAULT_SCHEDULE_MAX_FAILURES },
    scheduleDefaults, setScheduleDefaults),
  own('nightMode', {}, nightModeSettings, setNightMode),
  own('nightModeToggle', 'auto', nightModeToggle, setNightModeToggle),
  own('sync', DEFAULT_SYNC_SETTINGS, syncDefaults, setSyncDefaults),
  own('networkWait', DEFAULT_NETWORK_WAIT, networkWaitSettings, setNetworkWait),
  own('runLimits', DEFAULT_RUN_LIMITS, runLimits, setRunLimits),
  own('tagDimensions', [], userTagDimensions, setUserTagDimensions),
  own('enforceTags', false, userEnforceTags, setUserEnforceTags),
  own('actions', DEFAULT_ACTIONS_SETTINGS, actionsSettings, setActionsSettings),
]);

export const SETTINGS_POST_KEYS = Object.freeze(USER_SETTINGS.map((row) => row.key));

export const RETIRED_SETTINGS_KEYS = Object.freeze(['guideModel']);
