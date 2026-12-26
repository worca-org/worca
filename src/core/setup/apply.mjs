import {
  settingsToChange, writeSettingsKeys, assertCostLimitInputs, assertModelRolesInput, assertAskModelsInput, assertTestSettingsAccess,
  nextUsdCap, nextCostLimitResetPeriod, nextUiLevel, nextAutoGeneratePrDescription, nextSmartNaming, nextRunEngine,
  nextModelRoles, nextAskModels, nextNetworkProxy, nextProviders,
  nextSyncSettings, nextNetworkWait, assertHideBuiltinModelsInput, DEFAULT_HIDE_BUILTIN_MODELS, assertExecEnvInput, sealSecrets,
} from '../settings.mjs';
import { listFlags, planFlags, allFlags, flagEvents } from '../flags.mjs';
import { copilotBlockHost } from '../ghe-host.mjs';
import { settingsErrorReply, userLine, INTERNAL_KEY } from '../settings-errors.mjs';
import { assertProxyLoginInput, savedLoginRefusal, saveProxyLogin, ProxyLoginError } from '../proxy-credentials.mjs';
import { brokerRefusal, testProviderConnection, importCopilotModels, importEndpointModels, endpointModelsForImport, pendingImportIds } from '../bridge/provider-ops.mjs';
import { testModel } from '../model-test.mjs';
import { ROLE_LABELS, MODEL_ROLES } from '../../shared/model-roles.mjs';
import { roleDefaultFor } from '../role-defaults.mjs';
import { ENGINES } from '../../shared/engine-switch.mjs';
import { PROVIDER_LABELS } from '../../shared/connections.mjs';
import { isMaskedEcho } from '../../shared/is.mjs';
import { SAVED_TEXT, SAVED_OFF_TEXT, PORT_PENDING_TEXT } from '../../shared/network-proxy-text.mjs';

export const SETUP_GROUPS = Object.freeze({
  network: Object.freeze(['networkProxy', 'login']),
  access: Object.freeze(['copilot', 'openai', 'anthropic', 'vault']),
  models: Object.freeze(['modelRoles', 'askModels', 'testRoles']),
  work: Object.freeze(['uiLevel', 'pipelineCostLimitUsd', 'totalCostLimitUsd', 'costLimitResetPeriod', 'autoGeneratePrDescription', 'smartNaming', 'runEngine',
    'hideBuiltinModels', 'sync', 'networkWait', 'execEnv']),
  flags: Object.freeze(['smartRunNaming']),
});
const PROVIDER_FIELDS = Object.freeze({
  copilot: ['accountType', 'enterpriseHost', 'signIn', 'importModels'],
  openai: ['baseUrl', 'apiKey', 'importModels'],
  anthropic: ['baseUrl', 'apiKey'],
});
const PROVIDER_FIELD_LABELS = Object.freeze({ baseUrl: 'Base URL', apiKey: 'API key', accountType: 'Account type', enterpriseHost: 'GHE.com host', importModels: 'Import models' });
export const LOGIN_LABELS = Object.freeze({ domain: 'Domain', user: 'User name', password: 'Password' });
const WORK_NEXT = Object.freeze({
  uiLevel: (_cur, v) => nextUiLevel(v),
  pipelineCostLimitUsd: (_cur, v) => nextUsdCap('pipelineCostLimitUsd', v),
  totalCostLimitUsd: (_cur, v) => nextUsdCap('totalCostLimitUsd', v),
  costLimitResetPeriod: (_cur, v) => nextCostLimitResetPeriod(v),
  autoGeneratePrDescription: (_cur, v) => nextAutoGeneratePrDescription(v),
  smartNaming: (cur, v) => nextSmartNaming(cur, v),
  runEngine: (_cur, v) => nextRunEngine(v),
  hideBuiltinModels: (_cur, v) => { assertHideBuiltinModelsInput(v); return v === DEFAULT_HIDE_BUILTIN_MODELS ? undefined : v; },
  sync: (cur, v) => nextSyncSettings(cur, v),
  networkWait: (cur, v) => nextNetworkWait(cur, v),
  execEnv: (_cur, v) => assertExecEnvInput(v) ?? undefined,
});
const COST_KEYS = ['pipelineCostLimitUsd', 'totalCostLimitUsd', 'costLimitResetPeriod'];
const MAX_IMPORT_IDS = 200;

export class SetupFieldError extends Error {
  constructor(field, message, code) { super(message); this.field = field; if (code) this.code = code; }
}

export class SetupConflictError extends Error {
  constructor(keys) { super('Settings changed while Worca was applying the setup. Review them and apply again.'); this.keys = keys; this.code = 'SETTINGS_CHANGED'; }
}

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const own = (o, k) => isObj(o) && Object.prototype.hasOwnProperty.call(o, k);
const sentence = (s) => userLine(s);

export function sameValue(a, b) {
  if (a === b) return true;
  if (Array.isArray(a) || Array.isArray(b)) return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((x, i) => sameValue(x, b[i]));
  if (!isObj(a) || !isObj(b)) return false;
  const ka = Object.keys(a).filter((k) => a[k] !== undefined), kb = Object.keys(b).filter((k) => b[k] !== undefined);
  return ka.length === kb.length && ka.every((k) => own(b, k) && sameValue(a[k], b[k]));
}

function settingsFieldError(group, key, err) {
  const { error, field } = settingsErrorReply(err, key);
  return new SetupFieldError(`${group}.${field || key}`, error);
}
async function check(group, key, fn) {
  try { return await fn(); } catch (err) { throw err instanceof SetupFieldError ? err : settingsFieldError(group, key, err); }
}
function providerFieldError(name, err) {
  if (/^accountType ghe-com needs enterpriseHost\b/.test(String(err && err.message))) {
    return new SetupFieldError(`access.${name}.enterpriseHost`, `“${PROVIDER_LABELS[name]} · ${PROVIDER_FIELD_LABELS.enterpriseHost}” is needed for a GHE.com tenant, like acme.ghe.com.`);
  }
  const m = /^(\w+)\s+(.*)$/.exec(String(err && err.message || err));
  const key = m && PROVIDER_FIELD_LABELS[m[1]] ? m[1] : null;
  return new SetupFieldError(`access.${name}${key ? `.${key}` : ''}`,
    key ? sentence(`“${PROVIDER_LABELS[name]} · ${PROVIDER_FIELD_LABELS[key]}” ${m[2]}`)
      : userLine(`${PROVIDER_LABELS[name]}: ${err && err.message ? err.message : err}`, PROVIDER_LABELS[name]));
}
function assertSignInStays(before, after) {
  const from = copilotBlockHost(before);
  if (!before?.githubToken || from === copilotBlockHost(after)) return;
  throw new SetupFieldError('access.copilot', `GitHub Copilot is signed in on ${from || 'your GHE.com tenant'}, and Apply never signs you out. To use another GitHub host, press Sign in with GitHub on Models.`, 'COPILOT_HOST_MOVE');
}
function importIds(name, v) {
  if (!Array.isArray(v) || !v.length || v.length > MAX_IMPORT_IDS || !v.every((x) => typeof x === 'string' && x.trim() && x.length <= 200)) {
    throw new SetupFieldError(`access.${name}.importModels`, `“${PROVIDER_LABELS[name]} · Import models” must list 1 to ${MAX_IMPORT_IDS} model ids.`);
  }
  return v.map((x) => x.trim());
}

async function sealProviderKey(name, patch, current) {
  const stored = isObj(current.providers) && isObj(current.providers[name]) ? current.providers[name] : {};
  const keys = Object.keys(patch).filter((k) => typeof patch[k] === 'string');
  const items = keys.map((k) => ({ value: patch[k], current: stored[k], field: k === 'apiKey' ? `providers.${name}.apiKey` : null, vaulted: k === 'apiKey', allowRef: false }));
  let values;
  let recheck;
  try { ({ values, recheck } = await sealSecrets(items)); } catch (err) {
    if (err?.name === 'SettingsVaultError') throw new SetupFieldError(`access.${name}.apiKey`, err.message);
    throw err;
  }
  keys.forEach((k, i) => { patch[k] = values[i]; });
  return { name, recheck };
}

export async function planSetupApply(body, deps = {}) {
  const d = { readSettings: settingsToChange, listFlags, brokerRefusal, checkProxy: null, checkModelRoles: async (p) => p, checkAskModels: async (p) => p,
    endpointModels: (o) => endpointModelsForImport(o),
    fixedPortNow: () => null, ...deps };
  if (!isObj(body)) throw new SetupFieldError(null, 'Send the setup as one JSON object.');
  for (const k of Object.keys(body)) if (!own(SETUP_GROUPS, k) && k !== 'fromStep') throw new SetupFieldError(k, `Worca has no setup group “${k}”.`);
  for (const [g, keys] of Object.entries(SETUP_GROUPS)) {
    if (!own(body, g)) continue;
    if (!isObj(body[g])) throw new SetupFieldError(g, `The “${g}” group must be an object.`);
    for (const k of Object.keys(body[g])) if (!keys.includes(k)) throw new SetupFieldError(`${g}.${k}`, `Worca has no setup field “${g}.${k}”.`);
  }
  const current = d.readSettings();
  const rechecks = [];
  const next = {};
  const refused = [];
  const steps = [];

  const work = body.work || {};
  const costs = COST_KEYS.filter((k) => own(work, k));
  if (costs.length) {
    try { assertCostLimitInputs(Object.fromEntries(costs.map((k) => [k, work[k]]))); }
    catch (err) { throw settingsFieldError('work', costs.find((k) => String(err.message).startsWith(k)) || costs[0], err); }
  }
  for (const [k, fn] of Object.entries(WORK_NEXT)) if (own(work, k)) next[k] = await check('work', k, () => fn(current[k], work[k]));
  if (own(work, 'hideBuiltinModels')) next.hideBuiltinModelsChosen = true;

  const models = body.models || {};
  const roleInput = own(models, 'modelRoles') ? await check('models', 'modelRoles', () => assertModelRolesInput(models.modelRoles)) : null;
  const askInput = own(models, 'askModels') ? await check('models', 'askModels', () => assertAskModelsInput(models.askModels)) : null;
  if (own(models, 'testRoles') && typeof models.testRoles !== 'boolean') throw new SetupFieldError('models.testRoles', '“Models · Test the roles” must be true or false.');

  const network = body.network || {};
  let networkProxy = isObj(current.networkProxy) ? current.networkProxy : undefined;
  if (own(network, 'networkProxy')) {
    if (typeof d.checkProxy !== 'function') throw new Error('setup apply: the proxy gate (checkProxy) is required for network.networkProxy');
    networkProxy = await check('network', 'networkProxy', () => nextNetworkProxy(current.networkProxy, network.networkProxy));
    if (!sameValue(networkProxy, current.networkProxy)) {
      // Why: Without the login, a pass earned with the saved account would let a login nobody tested through.
      const { refused: gate } = await check('network', 'networkProxy', () => d.checkProxy(network.networkProxy, own(network, 'login') ? network.login : undefined));
      if (gate) throw new SetupFieldError('network.networkProxy', gate.body.error, gate.body.code);
    }
    next.networkProxy = networkProxy;
  }
  let login = null;
  if (own(network, 'login')) {
    const l = isObj(network.login) ? network.login : {};
    const refusal = savedLoginRefusal(own(network, 'networkProxy') ? networkProxy?.auth : current.networkProxy?.auth);
    if (refusal) throw new SetupFieldError('network.login', refusal, 'BASIC_NO_SAVED_LOGIN');
    try { login = { ...assertProxyLoginInput(l), password: l.password }; }
    catch (err) {
      if (!(err instanceof ProxyLoginError)) throw err;
      throw new SetupFieldError(`network.login.${err.field}`, sentence(`“${LOGIN_LABELS[err.field] || 'Proxy login'}”: ${err.message}`));
    }
  }

  const access = body.access || {};
  let providers = current.providers;
  const imports = {};
  let signIn = false;
  let signInRefused = false;
  let openaiKey;
  let vaultMove = false;
  if (own(access, 'vault')) {
    if (access.vault !== 'move' && access.vault !== 'keep') throw new SetupFieldError('access.vault', '“Secret vault” must be move or keep.');
    vaultMove = access.vault === 'move';
  }
  for (const name of Object.keys(access)) {
    if (name === 'vault') continue;
    const a = access[name];
    if (!isObj(a)) throw new SetupFieldError(`access.${name}`, `“${PROVIDER_LABELS[name]}” must be an object.`);
    for (const k of Object.keys(a)) if (!PROVIDER_FIELDS[name].includes(k)) throw new SetupFieldError(`access.${name}.${k}`, `Worca has no setup field “access.${name}.${k}”.`);
    const patch = {};
    if (own(a, 'baseUrl')) patch.baseUrl = a.baseUrl;
    if (own(a, 'accountType')) patch.accountType = a.accountType;
    if (own(a, 'enterpriseHost')) patch.enterpriseHost = a.enterpriseHost;
    if (own(a, 'apiKey') && !isMaskedEcho(a.apiKey)) {
      const err = typeof a.apiKey === 'string' && a.apiKey.trim() ? d.brokerRefusal('store a provider key') : null;
      if (err) refused.push({ id: `provider-key.${name}`, label: `${PROVIDER_LABELS[name]} · API key`, state: 'refused', line: err.message });
      else patch.apiKey = typeof a.apiKey === 'string' && !a.apiKey.trim() ? '' : a.apiKey;
    }
    if (name === 'openai' && own(patch, 'apiKey')) openaiKey = patch.apiKey;
    if (name === 'copilot') {
      if (own(a, 'signIn') && typeof a.signIn !== 'boolean') throw new SetupFieldError('access.copilot.signIn', '“GitHub Copilot · Sign in” must be true or false.');
      if (a.signIn === true) {
        const err = d.brokerRefusal('sign in to GitHub Copilot');
        if (err) { refused.push({ id: 'copilot-signin', label: 'GitHub Copilot sign-in', state: 'refused', line: err.message }); signInRefused = true; }
        else signIn = true;
      }
    }
    if (own(a, 'importModels')) imports[name] = importIds(name, a.importModels);
    if (Object.keys(patch).length) {
      assertTestSettingsAccess();
      let planned;
      try { planned = nextProviders(providers, name, patch); } catch (err) { throw providerFieldError(name, err); }
      if (name === 'copilot') assertSignInStays(providers?.copilot, planned?.copilot);
      rechecks.push(await sealProviderKey(name, patch, current));
      try { providers = nextProviders(providers, name, patch); } catch (err) { throw providerFieldError(name, err); }
    }
  }
  if (providers !== current.providers) next.providers = providers;

  let rolePatch = null;
  let pending = [];
  if (roleInput || askInput) {
    const openaiBase = providers?.openai?.baseUrl || undefined;
    const p = await pendingImportIds({
      copilot: imports.copilot && !signInRefused ? imports.copilot : null,
      openai: imports.openai ? { ids: imports.openai, baseUrl: openaiBase, apiKey: openaiKey, providerBaseUrl: openaiBase } : null,
    }, { endpointModels: d.endpointModels });
    pending = p.pending;
    const explain = (err) => {
      if (p.unreachable && /unknown model/.test(String(err && err.message))) {
        const why = INTERNAL_KEY.test(p.unreachable) ? '' : `: ${p.unreachable}`;
        err.message = `${String(err.message).replace(/\.$/, '')}. Worca could not reach the OpenAI-compatible endpoint to list the models this setup imports${why}`;
      }
      return err;
    };
    if (roleInput) {
      rolePatch = await check('models', 'modelRoles', async () => {
        try { return await d.checkModelRoles(roleInput, { pending }); } catch (err) { throw explain(err); }
      });
      next.modelRoles = nextModelRoles(current.modelRoles, rolePatch);
    }
    if (askInput) {
      const askPatch = await check('models', 'askModels', async () => {
        try { return await d.checkAskModels(askInput, { pending }); } catch (err) { throw explain(err); }
      });
      next.askModels = nextAskModels(current.askModels, askPatch);
    }
  }

  const fromStep = body.fromStep ?? null;
  if (fromStep !== null && (typeof fromStep !== 'string' || fromStep.length > 100)) throw new SetupFieldError('fromStep', 'The step to retry must be a step name from this setup.');
  const written = Object.keys(next).filter((k) => !sameValue(next[k], current[k]));
  const values = Object.fromEntries(written.map((k) => [k, next[k]]));
  const before = Object.fromEntries(written.map((k) => [k, current[k]]));

  let flags = null;
  if (own(body, 'flags') && own(body.flags, 'smartRunNaming')) {
    const v = body.flags.smartRunNaming;
    if (typeof v !== 'boolean') throw new SetupFieldError('flags.smartRunNaming', '“Smart run names” must be true or false.');
    const row = d.listFlags().find((f) => f.key === 'smartRunNaming');
    if (row && row.on !== v) {
      if (row.locked) throw new SetupFieldError('flags.smartRunNaming', 'Smart run names is locked by WORCA_FLAGS.', 'FLAG_LOCKED');
      flags = { smartRunNaming: v };
      values.flags = planFlags(flags);
      if (!Object.keys(values.flags).length) values.flags = undefined;
      written.push('flags');
      before.flags = current.flags;
    }
  }
  if (own(network, 'networkProxy') && (written.includes('networkProxy') || fromStep === 'proxy-swap')) {
    steps.push({ id: 'proxy-swap', label: 'Network proxy', networkProxy: networkProxy ?? {}, beforeFixed: d.fixedPortNow() });
  }
  if (login) steps.push({ id: 'proxy-login', label: 'Proxy login', login });
  if (signIn) steps.push({ id: 'copilot-signin', label: 'GitHub Copilot sign-in' });
  if (vaultMove) steps.push({ id: 'vault-move', label: 'Secret vault' });
  if (imports.copilot) steps.push({ id: 'copilot-import', label: 'Import Copilot models', ids: imports.copilot,
    ...(signInRefused ? { skip: 'Not run: GitHub Copilot sign-in is on the key page.' } : {}) });
  if (imports.openai) steps.push({ id: 'openai-import', label: 'Import OpenAI-compatible models', ids: imports.openai,
    baseUrl: (providers?.openai?.baseUrl) || undefined });
  if (models.testRoles === true) {
    const saved = isObj(current.modelRoles) ? current.modelRoles : {};
    const patch = isObj(rolePatch) ? rolePatch : {};
    const importedBy = new Map(pending.map((p) => [p.id.toLowerCase(), p.from]));
    const runOn = typeof current.runEngine === 'string' && current.runEngine ? current.runEngine : 'claude';
    for (const engine of new Set([runOn, ...Object.keys(saved), ...Object.keys(patch)])) for (const role of MODEL_ROLES) {
      const set = isObj(patch[engine]) && Object.hasOwn(patch[engine], role) ? patch[engine][role] : saved[engine]?.[role];
      const pair = set?.model || set?.cliDecides ? set : roleDefaultFor(engine, role, { claudeAuth: current.claudeAuth });
      if (!pair || !pair.model || pair.cliDecides) continue;
      const from = importedBy.get(pair.model.toLowerCase());
      steps.push({ id: `role-test.${engine}.${role}`, label: `${ROLE_LABELS[role] || role} · ${ENGINES[engine]?.label || engine}`,
        model: pair.model, ...(from ? { importedBy: from } : {}) });
    }
  }
  if (fromStep !== null && !steps.some((s) => s.id === fromStep)) throw new SetupFieldError('fromStep', 'That step is not part of this setup, so there is nothing to retry there.');
  return { values, written, before, steps, refused, fromStep, rechecks, flags };
}

export async function commitSetupPlan(plan, deps = {}) {
  if (!plan.written.length) return [];
  const fresh = (deps.readSettings || settingsToChange)();
  const moved = plan.written.filter((k) => !sameValue(fresh[k], plan.before[k]));
  if (moved.length) throw new SetupConflictError(moved);
  for (const { name, recheck } of plan.rechecks || []) {
    try { recheck(fresh); } catch (err) {
      if (err?.name === 'SettingsVaultError') throw new SetupFieldError(`access.${name}.apiKey`, err.message);
      throw err;
    }
  }
  const keys = Object.keys(plan.values).length ? await (deps.writeSettingsKeys || writeSettingsKeys)(plan.values) : [];
  if (plan.flags) (deps.emitFlags || (() => flagEvents.emit('changed', allFlags())))();
  return keys;
}

const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
const importedLine = (r, from) => {
  const n = r.created.length + r.updated.length;
  return n ? `Imported ${plural(n, 'model')} from ${from}.` : 'Those models were already imported.';
};
const importedIds = (r) => [...(r?.created || []), ...(r?.updated || [])];
const DEFAULT_RUN_DEPS = {
  applyProxy: async () => { throw new Error('the proxy cannot be applied outside the Worca server'); },
  reloadLogin: () => {},
  saveLogin: async (l) => saveProxyLogin(l),
  verifyCopilot: () => testProviderConnection('copilot'),
  importCopilot: (ids) => importCopilotModels(ids),
  importEndpoint: (ids, o) => importEndpointModels(ids, o),
  testModel: (id) => testModel(id),
  moveIntoVault: async () => moveIntoVault(),
};

export async function moveIntoVault({ env = process.env } = {}) {
  const { secretVaultEnabled, migrateSecretsIfEnabled } = await import('../secrets/flag.mjs');
  if (!secretVaultEnabled()) {
    const { vaultUnavailableHere } = await import('../secrets/place.mjs');
    return { ok: false, line: vaultUnavailableHere(env) ? 'The secret vault is not available here. Nothing was moved.'
      : 'The secret vault is off. Turn it on in Settings › General › Secret vault. Nothing was moved.' };
  }
  const { checkOsStore } = await import('../secrets/status.mjs');
  const check = await checkOsStore({ env });
  if (!check.ok) return { ok: false, line: `${check.label} did not pass its write and read check. Nothing was moved.` };
  const { detectDeployment } = await import('../deployment.mjs');
  const { isRemoteMode, readRemoteAccessConfig } = await import('../remote-access.mjs');
  const deployment = detectDeployment(env, { remoteMode: isRemoteMode(readRemoteAccessConfig(env)) });
  const r = await migrateSecretsIfEnabled({ reason: 'setup', deployment, env });
  if (r.reason === 'deployment') {
    const { KEPT_IN_FILES_TEXT } = await import('../../shared/secret-vault-view.mjs');
    return { ok: false, line: `Nothing was moved. ${KEPT_IN_FILES_TEXT}` };
  }
  if (r.state !== 'done') return { ok: false, line: 'The keys were not moved. They keep working from their files. Try again from Settings › General.' };
  const n = Object.values(r.moved || {}).reduce((a, b) => a + b, 0);
  return { ok: true, line: n ? `Moved ${n} saved ${n === 1 ? 'secret' : 'secrets'} into the vault (${check.label}).` : 'Nothing was left to move.' };
}
const RUNNERS = {
  'vault-move': async (_s, d) => d.moveIntoVault(),
  'proxy-swap': async (s, d) => {
    const r = await d.applyProxy(s.networkProxy, s.beforeFixed);
    if (r.upstreamError) return { ok: false, line: sentence(r.upstreamError) };
    const port = (r.pending || []).includes('fixedPort') ? PORT_PENDING_TEXT : '';
    return { ok: true, line: (s.networkProxy?.enabled ? SAVED_TEXT : SAVED_OFF_TEXT) + port };
  },
  'proxy-login': async (s, d) => {
    const view = await d.saveLogin(s.login);
    d.reloadLogin();
    return { ok: true, line: `Logged in as ${view.label}.` };
  },
  'copilot-signin': async (_s, d) => {
    const r = await d.verifyCopilot();
    if (r.ok) return { ok: true, line: 'Signed in to GitHub Copilot.' };
    const why = String(r.message || 'GitHub did not accept the sign-in').replace(/\.$/, '');
    return { ok: false, line: sentence(`GitHub Copilot sign-in failed: ${why}${/sign in again/i.test(why) ? '' : '. Sign in again, then retry'}`) };
  },
  'copilot-import': async (s, d) => {
    const r = await d.importCopilot(s.ids);
    return { ok: true, line: importedLine(r, 'GitHub Copilot'), imported: importedIds(r) };
  },
  'openai-import': async (s, d) => {
    const r = await d.importEndpoint(s.ids, { baseUrl: s.baseUrl });
    // Why: A base URL can hold user:password, and this line is sent to every open tab.
    return { ok: true, line: importedLine(r, String(r.baseUrl || s.baseUrl).replace(/(\/\/)[^/\s:@]+(?::[^/\s@]*)?@/, '$1')), imported: importedIds(r) };
  },
  'role-test': async (s, d) => {
    const r = await d.testModel(s.model);
    return r.ok ? { ok: true, line: `${s.model} answered.` } : { ok: false, line: [sentence(r.message), r.hint].filter(Boolean).join(' ') };
  },
};
const runnerOf = (id) => RUNNERS[id.startsWith('role-test.') ? 'role-test' : id];
const failLine = (step, err) => {
  const msg = String(err && err.message ? err.message : err).replace(/\.$/, '');
  const text = step.id === 'proxy-login' ? `Could not log in: ${msg}` : step.id.endsWith('-import') ? `Could not import models: ${msg}` : msg;
  return userLine(text, step.label);
};

export async function runSetupSteps(plan, { deps = {}, onResult = () => {} } = {}) {
  const d = { ...DEFAULT_RUN_DEPS, ...deps };
  const results = [];
  const emit = (r) => { results.push(r); onResult(r); };
  for (const r of plan.refused) emit(r);
  const start = plan.fromStep ? plan.steps.findIndex((s) => s.id === plan.fromStep) : 0;
  const imported = new Map();
  let failed = null;
  let notImported = null;
  const indexOf = (id) => plan.steps.findIndex((s) => s.id === id);
  for (const [i, step] of plan.steps.entries()) {
    const base = { id: step.id, label: step.label };
    if (i < start) { emit({ ...base, state: 'skipped', line: 'Done before; not run again.' }); continue; }
    if (step.importedBy && (failed?.id === step.importedBy
      || (imported.has(step.importedBy) && !imported.get(step.importedBy).has(String(step.model).toLowerCase())))) {
      notImported ||= step.importedBy;
      emit({ ...base, state: 'skipped', line: `Not run: ${step.model} was not imported.` });
      continue;
    }
    if (failed) { emit({ ...base, state: 'skipped', line: `Not run: ${failed.label} failed first.` }); continue; }
    if (step.skip) { emit({ ...base, state: 'skipped', line: step.skip }); continue; }
    let r;
    try { r = await runnerOf(step.id)(step, d); } catch (err) { r = { ok: false, line: failLine(step, err) }; }
    if (r.ok) {
      if (Array.isArray(r.imported)) imported.set(step.id, new Set(r.imported.map((x) => String(x).toLowerCase())));
      emit({ ...base, state: 'ok', line: r.line });
    } else { failed = step; emit({ ...base, state: 'failed', line: r.line, retry: step.id }); }
  }
  const candidates = [failed?.id, notImported].filter(Boolean);
  const retry = candidates.length ? candidates.reduce((a, b) => (indexOf(b) < indexOf(a) ? b : a)) : null;
  return { ok: !failed && !notImported, retry, results };
}
