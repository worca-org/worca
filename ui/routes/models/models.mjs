import { beginCopilotLogin, copilotLogout, copilotModelsForImport, endpointModelsForImport, geminiModelsForImport, importCopilotModels, importEndpointModels, importGeminiModels, importOpencodeModels, opencodeModelsForImport, patchOpenRouter, patchProvider, patchSpeech, pollCopilotLogin, providersState } from '../../../src/core/bridge/provider-ops.mjs';
import { agyVariantGroups, mergeAgyVariants } from '../../../src/core/agy-merge.mjs';
import { providerReadiness, pluginBridgedUpstream } from '../../../src/core/bridge/registry.mjs';
import { COPILOT_BUILTIN_MODELS, EFFORTS, PREDEFINED_MODELS, builtinsHidden, codexBuiltinModels, costUnreliableModelIds, globalModelRefs, promoteCustomModel, removeGlobalModelAndRefs } from '../../../src/core/config.mjs';
import { CODEX_EFFORTS, COPILOT_EFFORTS, GEMINI_EFFORTS, GOOSE_EFFORTS, OPENCODE_EFFORTS, UPSTREAM_PROVIDERS, modelEnvRef } from '../../../src/core/model-env.mjs';
import { canTestModel, testModel } from '../../../src/core/model-test.mjs';
import { clearModelUses, modelUses } from '../../../src/core/model-uses.mjs';
import { listPluginModels, pluginModelSecretStatus } from '../../../src/core/plugin-models.mjs';
import { policyCatalogModels } from '../../../src/core/policy/cache.mjs';
import { addGlobalModel, hideBuiltinModels, listGlobalModels, maskStoredSecret, resolveProviderSecret, updateGlobalModel } from '../../../src/core/settings.mjs';
import { VAULT_MESSAGES, isVaultRef } from '../../../src/core/secrets/refs.mjs';
import { settingsSecretField, settingsVaultState } from '../../../src/core/secrets/settings-resolver.mjs';
import { isMaskedEcho } from '../../../src/shared/is.mjs';
import { badRequest } from '../http.mjs';

export function register(app, ctx) {
const envField = (k) => { try { return settingsSecretField('models', 'env', k); } catch { return null; } };
const maskEnvValue = (v, field) => (modelEnvRef(v) ? v : maskStoredSecret(v, field));
const bridgeFacts = (m, readiness, keyed = m.upstream) => {
  if (!m.upstream) return {};
  const p = m.upstream.provider;
  const key = `${p}\n${keyed.apiKey || ''}\n${m.upstream.baseUrl || ''}\n${settingsVaultState().generation}`;
  if (!readiness.has(key)) readiness.set(key, providerReadiness(keyed));
  const r = readiness.get(key);
  return { bridged: p, needsSignIn: !r.ok, ...(r.ok ? {} : { signInReason: r.reason, signInMessage: r.message }) };
};
const maskedGlobalModel = (m, readiness = new Map()) => ({
  ...m,
  ...(m.env ? { env: Object.fromEntries(Object.entries(m.env).map(([k, v]) => [k, maskEnvValue(v, envField(k))])) } : {}),
  ...(m.upstream ? { upstream: { ...m.upstream, ...(m.upstream.apiKey ? { apiKey: maskEnvValue(m.upstream.apiKey, 'models.upstream.apiKey') } : {}) } } : {}),
  ...bridgeFacts(m, readiness),
});
const maskedGlobalModels = () => {
  const flagged = costUnreliableModelIds();
  const readiness = new Map();
  return listGlobalModels().map((m) => ({
    ...maskedGlobalModel(m, readiness),
    ...(flagged.has(m.id.toLowerCase()) ? { costUnreliable: true } : {}),
  }));
};
const upstreamInput = (u, current) => {
  if (!u || typeof u !== 'object' || Array.isArray(u)) return u;
  if (isMaskedEcho(u.apiKey)) {
    const keep = current && current.upstream ? current.upstream.apiKey : undefined;
    const { apiKey, ...rest } = u;
    return keep ? { ...rest, apiKey: keep } : rest;
  }
  return u;
};
const copyInput = (b) => {
  const from = b.copyFrom;
  if (from === undefined || from === null || from === '') return { env: b.env, upstream: upstreamInput(b.upstream), copied: undefined };
  if (typeof from !== 'string') throw new Error('copyFrom must be a model id');
  const source = listGlobalModels().find((m) => m.id.toLowerCase() === from.toLowerCase());
  if (!source) throw new Error(`unknown model to copy from ${JSON.stringify(from)}`);
  const stored = (map, k) => (map && Object.hasOwn(map, k) && typeof map[k] === 'string' && map[k] ? map[k] : '');
  const copied = { env: [], apiKey: false };
  let env = b.env;
  if (env && typeof env === 'object' && !Array.isArray(env)) {
    env = Object.fromEntries(Object.entries(env).map(([k, v]) => {
      if (!isMaskedEcho(v)) return [k, v];
      const value = stored(source.env, k);
      if (!value) throw new Error(`${JSON.stringify(k)} has no value to copy`);
      copied.env.push(k);
      return [k, value];
    }));
  }
  let upstream = b.upstream;
  if (upstream && typeof upstream === 'object' && !Array.isArray(upstream) && isMaskedEcho(upstream.apiKey)) {
    const key = stored(source.upstream, 'apiKey');
    if (!key) throw new Error('"apiKey" has no value to copy');
    upstream = { ...upstream, apiKey: key };
    copied.apiKey = true;
  }
  return { env, upstream, copied };
};

const pluginModelsPayload = () => {
  const flagged = costUnreliableModelIds();
  const statusByPlugin = new Map();
  const readiness = new Map();
  return listPluginModels().map((m) => {
    if (!statusByPlugin.has(m.plugin)) statusByPlugin.set(m.plugin, pluginModelSecretStatus(m.plugin));
    const status = statusByPlugin.get(m.plugin);
    return {
      id: m.id, label: m.label, efforts: m.efforts, plugin: m.plugin,
      ...(m.engine ? { engine: m.engine } : {}),
      env: Object.fromEntries(Object.entries(m.env ?? {}).map(([k, v]) => [
        k, typeof v === 'string' ? maskEnvValue(v, null) : `(secret: ${v.secret})`,
      ])),
      secrets: status.filter((s) => m.secrets.includes(s.key)),
      ...(m.cost ? { cost: m.cost } : {}),
      ...(m.upstream ? { upstream: { ...m.upstream } } : {}),
      ...bridgeFacts(m, readiness, m.upstream && pluginBridgedUpstream(m)),
      ...(flagged.has(m.id.toLowerCase()) ? { costUnreliable: true } : {}),
    };
  });
};

const withTestable = (m) => ({ ...m, testable: canTestModel(m.id) });

app.get('/api/models', (req, res) => {
  const readiness = new Map();
  res.json({
    models: maskedGlobalModels().map(withTestable), plugin: pluginModelsPayload().map(withTestable),
    predefined: PREDEFINED_MODELS.map(withTestable), efforts: EFFORTS,
    codex: codexBuiltinModels().filter((m) => !m.cacheHidden).map(withTestable), codexEfforts: CODEX_EFFORTS,
    copilot: COPILOT_BUILTIN_MODELS.map(withTestable), copilotEfforts: COPILOT_EFFORTS,
    geminiEfforts: GEMINI_EFFORTS,
    gooseEfforts: GOOSE_EFFORTS,
    opencodeEfforts: OPENCODE_EFFORTS,
    hideBuiltinModels: hideBuiltinModels(),
    hiddenBuiltins: builtinsHidden({ projectDir: ctx.resolveProjectDir(req.query.projectDir) }),
    policy: policyCatalogModels().map((m) => withTestable(maskedGlobalModel(m, readiness))),
    providers: UPSTREAM_PROVIDERS,
    uses: modelUses(),
  });
});

app.post('/api/models', async (req, res) => {
  const b = req.body || {};
  try {
    const { env, upstream, copied } = copyInput(b);
    const model = await addGlobalModel({ id: b.id, label: b.label, efforts: b.efforts, env, cost: b.cost, upstream, engine: b.engine }, { copied });
    res.json({ model: maskedGlobalModel(model), models: maskedGlobalModels() });
  } catch (err) {
    return badRequest(res, err && err.message ? err.message : String(err));
  }
});

const providerError = (res, err) => {
  const msg = err && err.message ? err.message : String(err);
  if (err && (err.code === 'NOT_SIGNED_IN' || err.code === 'COPILOT_SIGN_IN_CHANGED')) return res.status(409).json({ error: msg, code: err.code });
  return badRequest(res, msg);
};

app.patch('/api/providers/speech', async (req, res) => {
  try {
    await patchSpeech(req.body || {});
    ctx.emitChanged('settings-changed');
    res.json(await providersState());
  } catch (err) {
    return providerError(res, err);
  }
});

app.patch('/api/providers/openrouter', async (req, res) => {
  try {
    await patchOpenRouter(req.body || {});
    ctx.emitChanged('settings-changed');
    res.json(await providersState());
  } catch (err) {
    return providerError(res, err);
  }
});

app.patch('/api/providers/:name', async (req, res) => {
  try {
    await patchProvider(req.params.name, req.body || {});
    ctx.emitChanged('settings-changed');
    res.json(await providersState());
  } catch (err) {
    return providerError(res, err);
  }
});

app.post('/api/providers/copilot/login', async (req, res) => {
  try {
    res.json(await beginCopilotLogin());
  } catch (err) {
    return providerError(res, err);
  }
});

// Why: A GET would skip the hosting gate's cross-origin and revocation checks, and a poll stores the GitHub token.
app.post('/api/providers/copilot/login/:deviceCode', async (req, res) => {
  try {
    const r = await pollCopilotLogin(String(req.params.deviceCode));
    if (r.ok) ctx.emitChanged('settings-changed');
    res.json(r);
  } catch (err) {
    return providerError(res, err);
  }
});

app.post('/api/providers/copilot/logout', async (req, res) => {
  try {
    await copilotLogout({ agreedSignOut: req.body?.agreedSignOut });
    ctx.emitChanged('settings-changed');
    res.json(await providersState());
  } catch (err) {
    return providerError(res, err);
  }
});

app.get('/api/providers/copilot/models', async (req, res) => {
  try {
    res.json({ models: await copilotModelsForImport() });
  } catch (err) {
    return providerError(res, err);
  }
});

app.get('/api/providers/openai/models', async (req, res) => {
  try {
    // Why: A key in the URL ends up in the logs of every proxy on the way.
    const apiKey = typeof req.get('x-worca-endpoint-key') === 'string' ? req.get('x-worca-endpoint-key') : '';
    res.json(await endpointModelsForImport({ baseUrl: typeof req.query.baseUrl === 'string' ? req.query.baseUrl : '', apiKey }));
  } catch (err) {
    return providerError(res, err);
  }
});

app.post('/api/providers/openai/import-models', async (req, res) => {
  const b = req.body || {};
  try {
    const result = await importEndpointModels(b.ids, { baseUrl: typeof b.baseUrl === 'string' ? b.baseUrl : '', apiKey: typeof b.apiKey === 'string' ? b.apiKey : '' });
    ctx.emitChanged('settings-changed');
    res.json({ ...result, models: maskedGlobalModels() });
  } catch (err) {
    return providerError(res, err);
  }
});

app.post('/api/providers/copilot/import-models', async (req, res) => {
  const b = req.body || {};
  if (b.provider && b.provider !== 'copilot') return badRequest(res, 'only the copilot provider supports import');
  try {
    const result = await importCopilotModels(b.ids);
    res.json({ ...result, models: maskedGlobalModels() });
  } catch (err) {
    return providerError(res, err);
  }
});

app.get('/api/providers/opencode/models', async (req, res) => {
  try {
    res.json({ models: await opencodeModelsForImport() });
  } catch (err) {
    return providerError(res, err);
  }
});

app.post('/api/providers/opencode/import-models', async (req, res) => {
  const b = req.body || {};
  try {
    const result = await importOpencodeModels(b.ids);
    ctx.emitChanged('settings-changed');
    res.json({ ...result, models: maskedGlobalModels() });
  } catch (err) {
    return providerError(res, err);
  }
});

app.get('/api/providers/gemini/models', async (req, res) => {
  try {
    res.json({ models: await geminiModelsForImport() });
  } catch (err) {
    return providerError(res, err);
  }
});

app.post('/api/providers/gemini/import-models', async (req, res) => {
  const b = req.body || {};
  try {
    const result = await importGeminiModels(b.ids);
    ctx.emitChanged('settings-changed');
    res.json({ ...result, models: maskedGlobalModels() });
  } catch (err) {
    return providerError(res, err);
  }
});

app.get('/api/models/agy-variants', (req, res) => {
  try {
    res.json({ groups: agyVariantGroups() });
  } catch (err) {
    return providerError(res, err);
  }
});

app.post('/api/models/agy-merge', async (req, res) => {
  const b = req.body || {};
  if (typeof b.base !== 'string' || !b.base.trim()) return badRequest(res, 'base is required');
  try {
    const result = await mergeAgyVariants(b.base);
    ctx.emitChanged('settings-changed');
    res.json({ ...result, models: maskedGlobalModels() });
  } catch (err) {
    return providerError(res, err);
  }
});

app.post('/api/models/promote', async (req, res) => {
  const b = req.body || {};
  const projectDir = ctx.resolveProjectDir(b.projectDir);
  if (!projectDir) return badRequest(res, 'projectDir is required');
  try {
    const config = await promoteCustomModel(projectDir, b.id);
    res.json({ config, models: maskedGlobalModels() });
  } catch (err) {
    return badRequest(res, err && err.message ? err.message : String(err));
  }
});

app.patch('/api/models/:id', async (req, res) => {
  const b = req.body || {};
  let env = b.env;
  if (env && typeof env === 'object' && !Array.isArray(env)) {
    env = Object.fromEntries(Object.entries(env).filter(([, v]) => !isMaskedEcho(v)));
  }
  try {
    const current = b.upstream ? listGlobalModels().find((m) => m.id.toLowerCase() === String(req.params.id).toLowerCase()) : null;
    const model = await updateGlobalModel(req.params.id, { label: b.label, efforts: b.efforts, env, cost: b.cost, upstream: upstreamInput(b.upstream, current) });
    res.json({ model: maskedGlobalModel(model), models: maskedGlobalModels() });
  } catch (err) {
    return badRequest(res, err && err.message ? err.message : String(err));
  }
});

app.get('/api/models/:id/refs', (req, res) => {
  const refs = globalModelRefs(req.params.id);
  const lc = String(req.params.id).trim().toLowerCase();
  const uses = refs.predefinedShadow ? {} : modelUses({ projects: false });
  res.json({ ...refs, jobs: Object.hasOwn(uses, lc) ? uses[lc] : [] });
});

const NOT_REVEALED = `The key was not revealed: ${VAULT_MESSAGES['store-locked']}`;
const revealed = (k, v) => (isVaultRef(v) ? resolveProviderSecret(v, process.env, envField(k)) : v);
app.get('/api/models/:id/env-value', (req, res) => {
  const entry = listGlobalModels().find((m) => m.id.toLowerCase() === String(req.params.id).toLowerCase());
  if (!entry) return badRequest(res, `unknown model id ${JSON.stringify(req.params.id)}`);
  const key = typeof req.query.key === 'string' ? req.query.key : '';
  if (!key) {
    const env = Object.fromEntries(Object.entries(entry.env || {}).map(([k, v]) => [k, revealed(k, v)]));
    if (Object.values(env).some((v) => v === '')) return badRequest(res, NOT_REVEALED);
    return res.json({ env });
  }
  if (!entry.env || !(key in entry.env)) return badRequest(res, `model has no env key ${JSON.stringify(key)}`);
  const value = revealed(key, entry.env[key]);
  if (value === '') return badRequest(res, NOT_REVEALED);
  res.json({ key, value });
});

app.delete('/api/models/:id', async (req, res) => {
  try {
    const result = await removeGlobalModelAndRefs(req.params.id);
    let cleared = 0;
    let warning = null;
    if (!result.predefinedShadow) {
      try {
        cleared = await clearModelUses(req.params.id);
      } catch (err) {
        warning = `Deleted, but the jobs that use it could not be cleared: ${err && err.message ? err.message : String(err)}`;
      }
    }
    const clearedJobs = cleared + (result.clearedMemoryDefrag ? 1 : 0);
    if (clearedJobs > 0) ctx.emitChanged('settings-changed');
    res.json({ ...result, clearedJobs, ...(warning ? { warning } : {}), models: maskedGlobalModels() });
  } catch (err) {
    return badRequest(res, err && err.message ? err.message : String(err));
  }
});
app.post('/api/models/:id/test', async (req, res) => {
  const id = String(req.params.id);
  const lc = id.toLowerCase();
  const global = listGlobalModels().find((m) => m.id.toLowerCase() === lc);
  const plugin = global ? null : listPluginModels().find((m) => m.id.toLowerCase() === lc);
  if (!canTestModel(id)) return res.status(404).json({ error: `unknown model id ${JSON.stringify(id)}` });
  if (plugin && plugin.secrets.length) {
    const unset = pluginModelSecretStatus(plugin.plugin)
      .filter((s) => plugin.secrets.includes(s.key) && !s.set).map((s) => s.key);
    if (unset.length) {
      return badRequest(res, `secret ${unset.join(', ')} is not set. Configure it in the plugin's settings`);
    }
  }
  if (ctx.modelTestsInFlight.has(lc)) return badRequest(res, 'test already running for this model');
  ctx.modelTestsInFlight.add(lc);
  try {
    res.json(await testModel(id));
  } finally {
    ctx.modelTestsInFlight.delete(lc);
  }
});
}
