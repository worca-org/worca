import { brokerEnabled, brokerInfo } from '../../../src/core/broker-client.mjs';
import { gitAvailable } from '../../../src/core/git-available.mjs';
import { listPublishTargets } from '../../../src/core/marketplace-publish.mjs';
import { addMarketplace, checkMarketplaceAdd, listMarketplaces, marketplaceNeedsGit, marketplacesOrNull, presentMarketplace, readMarketplaces, redactUserinfo, refreshAllMarketplaces, removeMarketplace, setMarketplaceBranch, syncMarketplace } from '../../../src/core/marketplaces.mjs';
import { mcpFootprint, skillFootprint } from '../../../src/core/mcp/plugin-lifecycle.mjs';
import { readMcpStore } from '../../../src/core/mcp/store.mjs';
import { retestServers } from '../../../src/core/mcp/test.mjs';
import { syncPluginSlots } from '../../../src/core/plugin-broker-slots.mjs';
import { DEFAULT_PROFILE, createProfile, deleteProfile, isValidProfileId, listProfiles, redactedConfig, writePluginConfig } from '../../../src/core/plugin-config.mjs';
import { validatePluginDir } from '../../../src/core/plugin-manifest.mjs';
import { listPluginModels, modelSecretsSchema } from '../../../src/core/plugin-models.mjs';
import { fetchCandidate } from '../../../src/core/plugin-repo.mjs';
import { scanPluginStorage, cleanPluginStorage } from '../../../src/core/plugin-storage.mjs';
import { COMMIT_SHA_RE, doctorPlugin, installPlugin, installedInventory, linkPlugin, listInstalledPlugins, listOrphanPluginData, pluginReferences, purgePluginData, pythonNoticeFor, setPluginEnabled, uninstallPlugin, updatePlugin } from '../../../src/core/plugin-store.mjs';
import { pluginsLockToChange, readPluginsLock } from '../../../src/core/plugins-lock.mjs';
import { clearBindingsForProfile } from '../../../src/core/source-bindings.mjs';
import { registerTicketUpdatesRoutes } from '../../../src/core/ticket-updates-routes.mjs';
import { githubWebUrl } from '../../../src/shared/plugin-access.mjs';
import { randomBytes } from 'node:crypto';
import { errText } from '../../../src/shared/error-text.mjs';
import { badRequest, sendMapped } from '../http.mjs';

export function register(app, ctx) {
function emitPluginsChanged(action) { ctx.emitChanged('plugins-changed', action); }

function reloadChatWorkers(name) {
  ctx.channelHost.reloadPlugin(name).catch((err) => {
    console.error(`[worca-ui] chat worker reload failed for ${name}: ${err && err.message ? err.message : err}`);
  });
  syncPluginSlots().catch((err) => {
    console.error(`[worca-ui] plugin credential slots not registered: ${err && err.message ? err.message : err}`);
  });
}
function requirePlugin(req, res) {
  const name = req.params.name;
  try {
    if (ctx.PLUGIN_NAME_RE.test(name) && Object.hasOwn(pluginsLockToChange(), name)) return name;
    res.status(404).json({ error: 'plugin not found' });
  } catch (err) { sendPluginError(res, err); }
  return null;
}
function requireMarketplace(req, res) {
  const id = req.params.id;
  try {
    if (ctx.MARKETPLACE_ID_RE.test(id) && Object.hasOwn(readMarketplaces({ toChange: true }).marketplaces, id)) return id;
    res.status(404).json({ error: 'marketplace not found' });
  } catch (err) { sendPluginError(res, err); }
  return null;
}

function pluginErrorStatus(code) {
  if (code === 'NOT_FOUND') return 404;
  if (code === 'BAD_REQUEST') return 400;
  if (code === 'REFERENCED') return 409;
  if (code === 'EXISTS') return 409;
  if (code === 'GIT_MISSING') return 409;
  if (code === 'STALE_PREVIEW') return 409;
  if (code === 'JSON_UNREADABLE') return 409;
  if (code === 'PLUGINS_BUSY' || code === 'IN_USE' || code === 'STATE_UNREADABLE') return 409;
  if (typeof code === 'string' && code.startsWith('GITHUB_')) return 502;
  return 500;
}
function sendPluginError(res, err) {
  if (res.headersSent) return;
  const message = errText(err);
  if (err?.name === 'SettingsVaultError') return sendMapped(res, err, err.code === 'VAULT_REF_REFUSED' ? 400 : 503, { code: err.code });
  if (err && (err.name === 'ReferencedError' || err.code === 'REFERENCED')) {
    return res.status(409).json({ error: message, references: err.references || [] });
  }
  if (err?.code === 'STALE_PREVIEW') return res.status(409).json({ error: message, code: 'STALE_PREVIEW', candidateSha: err.candidateSha ?? null });
  if (err?.code === 'EXISTS') return res.status(409).json({ error: message, code: 'EXISTS', ...(err.existing ? { existing: err.existing } : {}) });
  if (typeof err?.syscall === 'string') return res.status(500).json({ error: `the plugin data could not be read or saved (${err.code || 'error'})` });
  const code = err?.code;
  sendMapped(res, err, pluginErrorStatus(code), code === 'GIT_MISSING' || code === 'PLUGINS_BUSY' || code === 'IN_USE' || code === 'STATE_UNREADABLE' ? { code } : {});
}

async function pluginApiRows(rows, mkts) {
  const anyPython = rows.some((p) => Number((p.scriptRuntimes || {}).python) > 0);
  const notice = anyPython ? await pythonNoticeFor([{ runtime: 'python' }]) : null;
  const mcp = await readMcpStore();
  return rows.map((p) => ({
    ...p,
    marketplaceName: p.marketplace && mkts[p.marketplace] ? presentMarketplace(mkts[p.marketplace]).name : null,
    pythonMissing: !!(notice && Number((p.scriptRuntimes || {}).python) > 0),
    mcpSets: mcpFootprint(mcp, (id) => id.startsWith(`plugin:${p.name}/`)).sets,
    skillSets: skillFootprint(mcp, (id) => id.startsWith(`skill:plugin:${p.name}/`)).sets,
  }));
}

app.get('/api/plugins', async (req, res) => {
  try {
    const mkts = readMarketplaces().marketplaces;
    res.json({
      plugins: await pluginApiRows(listInstalledPlugins({ marketplaces: mkts, registry: marketplacesOrNull() }), mkts),
      orphans: listOrphanPluginData(),
    });
  } catch (err) {
    sendPluginError(res, err);
  }
});

app.get('/api/plugins/:name', async (req, res) => {
  const name = requirePlugin(req, res);
  if (!name) return;
  try {
    const mkts = readMarketplaces().marketplaces;
    const [plugin] = await pluginApiRows(listInstalledPlugins({ marketplaces: mkts, registry: marketplacesOrNull() }).filter((p) => p.name === name), mkts);
    if (!plugin) return res.status(404).json({ error: 'plugin not found' });
    const e = readPluginsLock()[name] || {};
    res.json({
      plugin, inventory: installedInventory(name), repo: e.repo ?? null, subdir: e.subdir ?? '', sha: e.pinnedSha ?? null,
      installedAt: e.installedAt ?? null, updatedAt: e.updatedAt ?? null, webUrl: githubWebUrl(e.repo, e.pinnedSha, e.subdir ?? ''),
    });
  } catch (err) { sendPluginError(res, err); }
});

app.get('/api/plugins/:name/references', (req, res) => {
  const name = requirePlugin(req, res);
  if (!name) return;
  try { res.json({ references: pluginReferences(name) }); } catch (err) { sendPluginError(res, err); }
});

function withInstalled(list) {
  const lock = readPluginsLock();
  return (list || []).map((m) => ({
    ...m, ...(marketplaceNeedsGit(m.url) ? { needsGit: true, lastError: null } : {}), plugins: (m.plugins || []).map((p) => ({ ...p, installed: !!lock[p.name] })),
  }));
}

app.get('/api/marketplaces', (req, res) => {
  try {
    res.json({ marketplaces: withInstalled(listMarketplaces()) });
  } catch (err) { sendPluginError(res, err); }
});

app.get('/api/marketplaces/publish-targets', (_req, res) => {
  if (!gitAvailable()) return res.json({ targets: [], skipped: listMarketplaces().map((m) => ({ id: m.id, name: m.name || m.id, reason: 'needs git' })) });
  res.json(listPublishTargets());
});

async function linkPluginDir(dir) {
  const abs = ctx.resolveProjectDir(dir);
  if (!abs) throw Object.assign(new Error('dir is required'), { code: 'BAD_REQUEST' });
  const v = validatePluginDir(abs);
  if (!v.ok || !v.manifest) {
    const lines = v.problems.filter((p) => p.level === 'error').map((p) => p.message);
    throw Object.assign(new Error(`cannot link ${abs}: ${lines.join('; ') || 'not a valid plugin folder'}`), { code: 'BAD_REQUEST' });
  }
  let out;
  try { out = await linkPlugin(v.manifest.name, abs); }
  catch (err) { throw Object.assign(err instanceof Error ? err : new Error(String(err)), { code: err?.code || 'BAD_REQUEST' }); }
  reloadChatWorkers(v.manifest.name);
  emitPluginsChanged('link');
  return out;
}

app.post('/api/plugins/link', async (req, res) => {
  try {
    res.json(await linkPluginDir(req.body && typeof req.body.dir === 'string' ? req.body.dir : ''));
  } catch (err) { sendPluginError(res, err); }
});
const MARKET_JOB_KEYS = ['id', 'url', 'state', 'phase', 'resolvedUrl', 'sha', 'done', 'total', 'plugin', 'error', 'code', 'existing', 'marketplace', 'startedAt', 'endedAt'];
const publicMarketJob = (j) => Object.fromEntries(MARKET_JOB_KEYS.map((k) => [k, j[k] ?? null]));
const jobUrlText = (s) => { const r = redactUserinfo(s); return r.length > 2000 ? `${r.slice(0, 1999)}…` : r; };
function startMarketplaceAddJob(url, plan, branch = null) {
  for (const rec of ctx.MARKET_JOBS.values()) {
    if (rec.marketId === plan.id && rec.job.state === 'running') {
      if ((rec.branch ?? null) !== branch) throw Object.assign(new Error('this marketplace is already being added on another branch'), { code: 'EXISTS' });
      return publicMarketJob(rec.job);
    }
  }
  const job = { id: `mkt_${randomBytes(4).toString('hex')}`, url: jobUrlText(url), state: 'running', phase: 'resolving',
    resolvedUrl: jobUrlText(plan.url), sha: null, done: 0, total: null, plugin: null, error: null, code: null,
    existing: null, marketplace: null, startedAt: new Date().toISOString(), endedAt: null };
  ctx.MARKET_JOBS.set(job.id, { job, marketId: plan.id, branch });
  const send = () => ctx.broadcast({ type: 'marketplace-add-changed', job: publicMarketJob(job) });
  const onProgress = (p) => {
    job.phase = p.phase;
    if (p.resolvedUrl !== undefined) job.resolvedUrl = jobUrlText(p.resolvedUrl);
    for (const k of ['sha', 'done', 'total', 'plugin']) if (p[k] !== undefined) job[k] = p[k];
    send();
  };
  const created = publicMarketJob(job);
  send();
  setImmediate(async () => {
    try {
      const entry = await addMarketplace(url, { onProgress, ...(branch ? { branch } : {}) });
      Object.assign(job, { state: 'done', phase: 'saved', marketplace: withInstalled([entry])[0] });
      emitPluginsChanged('marketplace-add');
    } catch (err) {
      Object.assign(job, { state: 'error', ...ctx.marketJobFailure(err) });
    }
    job.endedAt = new Date().toISOString();
    send();
  });
  return created;
}

app.post('/api/marketplaces', async (req, res) => {
  const url = req.body && typeof req.body.url === 'string' ? req.body.url.trim() : '';
  if (!url) return badRequest(res, 'url is required');
  if (req.body.branch !== undefined && req.body.branch !== null && typeof req.body.branch !== 'string') return badRequest(res, 'branch must be a string');
  const branch = typeof req.body.branch === 'string' && req.body.branch.trim() ? req.body.branch.trim() : null;
  try {
    if (req.body.progress === true) {
      ctx.pruneMarketJobs();
      const job = startMarketplaceAddJob(url, checkMarketplaceAdd(url, { branch }), branch);
      return res.status(202).json({ jobId: job.id, job });
    }
    const entry = await addMarketplace(url, branch ? { branch } : {}); emitPluginsChanged('marketplace-add'); res.json({ ok: true, marketplace: withInstalled([entry])[0] });
  } catch (err) {
    if (err && err.code === 'PLUGIN_FOLDER') {
      try {
        const plugin = await linkPluginDir(err.dir);
        return res.json({ ok: true, linked: true, plugin, ...(branch ? { notice: 'That address is a plugin folder, not a marketplace, so the branch was not used.' } : {}) });
      }
      catch (e) { return sendPluginError(res, e); }
    }
    sendPluginError(res, err);
  }
});

app.get('/api/marketplaces/jobs/:id', (req, res) => {
  ctx.pruneMarketJobs();
  const rec = ctx.MARKET_JOBS.get(String(req.params.id));
  if (!rec) return res.status(404).json({ error: 'marketplace add job not found' });
  res.json({ job: publicMarketJob(rec.job) });
});

app.post('/api/marketplaces/refresh', async (req, res) => {
  try {
    const marketplaces = withInstalled(await refreshAllMarketplaces()); emitPluginsChanged('marketplace-refresh'); res.json({ ok: true, marketplaces });
  } catch (err) { sendPluginError(res, err); }
});

app.post('/api/marketplaces/:id/refresh', async (req, res) => {
  const id = requireMarketplace(req, res);
  if (!id) return;
  try {
    const marketplace = withInstalled([await syncMarketplace(id)])[0]; emitPluginsChanged('marketplace-refresh'); res.json({ ok: true, marketplace });
  } catch (err) { sendPluginError(res, err); }
});

app.post('/api/marketplaces/:id/branch', async (req, res) => {
  const id = requireMarketplace(req, res);
  if (!id) return;
  const b = req.body && typeof req.body === 'object' ? req.body : {};
  if (!Object.hasOwn(b, 'branch') || (b.branch !== null && typeof b.branch !== 'string')) return badRequest(res, 'branch must be a string or null');
  try {
    const marketplace = withInstalled([await setMarketplaceBranch(id, b.branch)])[0];
    emitPluginsChanged('marketplace-refresh');
    res.json({ ok: true, marketplace });
  } catch (err) { sendPluginError(res, err); }
});

app.delete('/api/marketplaces/:id', (req, res) => {
  const id = requireMarketplace(req, res);
  if (!id) return;
  try {
    const out = removeMarketplace(id); emitPluginsChanged('marketplace-remove'); res.json(out);
  } catch (err) { sendPluginError(res, err); }
});

app.post('/api/plugins/install', async (req, res) => {
  const body = req.body || {};
  for (const k of ['repoUrl', 'name', 'sha']) {
    if (!(typeof body[k] === 'string' && body[k].trim())) return badRequest(res, `${k} is required`);
  }
  if (!COMMIT_SHA_RE.test(body.sha.trim())) return badRequest(res, 'sha must be a full commit id');
  const subdir = typeof body.subdir === 'string' ? body.subdir : '';
  if (subdir && !/^(?!-)[A-Za-z0-9._-]+(\/(?!-)[A-Za-z0-9._-]+)*$/.test(subdir)) {
    return badRequest(res, 'invalid subdir');
  }
  const marketplace = typeof body.marketplace === 'string' && ctx.MARKETPLACE_ID_RE.test(body.marketplace)
    ? body.marketplace : undefined;
  try {
    const out = await installPlugin({
      repoUrl: body.repoUrl.trim(), subdir, name: body.name.trim(), sha: body.sha.trim(), marketplace,
    });
    reloadChatWorkers(body.name.trim());
    emitPluginsChanged('install');
    res.json(out);
  } catch (err) {
    sendPluginError(res, err);
  }
});

app.post('/api/plugins/:name/update', async (req, res) => {
  const name = requirePlugin(req, res);
  if (!name) return;
  const body = req.body || {};
  if (body.confirm === true && !(typeof body.candidateSha === 'string' && COMMIT_SHA_RE.test(body.candidateSha.trim()))) {
    return badRequest(res, 'candidateSha must be a commit sha');
  }
  try {
    if (body.confirm !== true) return res.json({ preview: await fetchCandidate(name) });
    const updated = await updatePlugin(name, { expectSha: body.candidateSha.trim() });
    reloadChatWorkers(name);
    void retestServers((s) => s.startsWith(`plugin:${name}/`));
    emitPluginsChanged('update');
    res.json(updated);
  } catch (err) {
    sendPluginError(res, err);
  }
});

app.post('/api/plugins/:name/enable', (req, res) => {
  const name = requirePlugin(req, res);
  if (!name) return;
  if (!req.body || typeof req.body.enabled !== 'boolean') {
    return badRequest(res, 'enabled must be a boolean');
  }
  try {
    setPluginEnabled(name, req.body.enabled);
    reloadChatWorkers(name);
    emitPluginsChanged('enable');
    res.json({ ok: true, enabled: req.body.enabled });
  } catch (err) {
    sendPluginError(res, err);
  }
});

app.delete('/api/plugins/:name', async (req, res) => {
  const name = requirePlugin(req, res);
  if (!name) return;
  const purge = ctx.isTruthy(req.query.purge) || !!(req.body && req.body.purge === true);
  try {
    await uninstallPlugin(name, { purge });
    reloadChatWorkers(name);
    emitPluginsChanged('remove');
    res.json({ ok: true, purged: purge });
  } catch (err) {
    sendPluginError(res, err);
  }
});

app.delete('/api/plugins/:name/data', async (req, res) => {
  const name = req.params.name;
  if (!ctx.PLUGIN_NAME_RE.test(name)) return res.status(404).json({ error: 'plugin not found' });
  try {
    const out = await purgePluginData(name);
    emitPluginsChanged('purge');
    res.json(out);
  } catch (err) {
    if (err && err.code === 'INSTALLED') return res.status(409).json({ error: err.message });
    if (err && /nothing to purge/.test(err.message || '')) return res.status(404).json({ error: err.message });
    sendPluginError(res, err);
  }
});

app.post('/api/plugins/storage', async (req, res) => {
  try { res.json(await scanPluginStorage()); } catch (err) { sendPluginError(res, err); }
});

app.post('/api/plugins/storage/clean', async (req, res) => {
  const b = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};
  const wantLeftovers = Array.isArray(b.items) && b.items.some((i) => i?.kind === 'leftover');
  if (b.leftovers === true) return res.status(400).json({ error: 'leftovers are deleted by id: send items [{ kind: "leftover", id }] for the plugins that were confirmed' });
  if (!(b.caches === true || b.versions === true || (Array.isArray(b.items) && b.items.length))) {
    return res.status(400).json({ error: 'nothing selected to clean' });
  }
  if (wantLeftovers && b.confirm !== true) return res.status(400).json({ error: 'deleting leftovers needs confirm: true; they cannot be recovered' });
  try {
    const out = await cleanPluginStorage({
      caches: b.caches === true, versions: b.versions === true,
      ...(Array.isArray(b.items) ? { items: b.items } : (b.items === undefined ? {} : { items: 'bad' })),
    });
    if (out.deleted.length) emitPluginsChanged('storage');
    res.json(out);
  } catch (err) { sendPluginError(res, err); }
});

app.post('/api/plugins/:name/doctor', async (req, res) => {
  const name = requirePlugin(req, res);
  if (!name) return;
  try {
    res.json(await doctorPlugin(name));
  } catch (err) {
    sendPluginError(res, err);
  }
});

app.get('/api/plugins/:name/config', async (req, res) => {
  const name = requirePlugin(req, res);
  if (!name) return;
  const manifest = ctx.readInstalledManifest(name);
  if (!manifest) return res.status(409).json({ error: 'plugin manifest unreadable. Run doctor' });
  const wanted = typeof req.query.profile === 'string' && req.query.profile ? req.query.profile : null;
  if (wanted && !isValidProfileId(wanted)) return badRequest(res, 'invalid profile id');
  try {
    const profiles = listProfiles(name);
    const sources = (manifest.taskSources || []).map((s) => {
      if (s.multiProfile && wanted && !profiles.some((p) => p.id === wanted)) {
        throw Object.assign(new Error(`plugin "${name}" has no profile "${wanted}"`), { code: 'BAD_REQUEST' });
      }
      const profile = s.multiProfile ? (wanted || profiles[0]?.id || null) : null;
      return {
        id: s.id,
        schema: s.configSchema,
        multiProfile: s.multiProfile === true,
        profile,
        profiles: s.multiProfile ? profiles : [],
        values: s.multiProfile && !profile ? {} : redactedConfig(name, s.configSchema, profile),
      };
    });
    const channels = (manifest.chatChannels || []).map((c) => ({
      id: c.id,
      displayName: c.displayName,
      platform: c.platform,
      schema: c.configSchema,
      values: redactedConfig(name, c.configSchema),
    }));
    const msSchema = modelSecretsSchema(name);
    let broker = null;
    if (msSchema.length && brokerEnabled()) {
      let keyPage = null;
      try { keyPage = (await brokerInfo()).publicUrl || null; } catch {}
      broker = { keyPage };
    }
    res.json({
      sources,
      channels,
      ...(msSchema.length ? { models: { schema: msSchema, values: redactedConfig(name, msSchema), ...(broker ? { broker } : {}) } } : {}),
    });
  } catch (err) {
    sendPluginError(res, err);
  }
});

app.post('/api/plugins/:name/profiles', (req, res) => {
  const name = requirePlugin(req, res);
  if (!name) return;
  const body = req.body || {};
  const manifest = ctx.readInstalledManifest(name);
  if (!manifest) return res.status(409).json({ error: 'plugin manifest unreadable. Run doctor' });
  const source = (manifest.taskSources || []).find((s) => s.id === body.sourceId);
  if (!source) return badRequest(res, 'sourceId does not match a task source of this plugin');
  if (!source.multiProfile) return badRequest(res, `task source "${source.id}" does not support profiles`);
  if (!isValidProfileId(body.id)) {
    return badRequest(res, 'profile id must be lowercase letters, digits and dashes');
  }
  if (body.id === DEFAULT_PROFILE) {
    return badRequest(res, `profile id "${DEFAULT_PROFILE}" is reserved. Pick another name`);
  }
  try {
    const profile = createProfile(name, body.id, body.label);
    emitPluginsChanged('config');
    res.json({ ok: true, profile });
  } catch (err) {
    sendPluginError(res, err);
  }
});

app.delete('/api/plugins/:name/profiles/:id', async (req, res) => {
  try {
    const name = requirePlugin(req, res);
    if (!name) return;
    const manifest = ctx.readInstalledManifest(name);
    if (!manifest) return res.status(409).json({ error: 'plugin manifest unreadable. Run doctor' });
    const sourceId = typeof req.query.sourceId === 'string' ? req.query.sourceId : '';
    const sources = manifest.taskSources || [];
    const source = sources.find((s) => s.id === sourceId) || (sources.length === 1 ? sources[0] : null);
    if (!source) return badRequest(res, 'sourceId does not match a task source of this plugin');
    if (!source.multiProfile) return badRequest(res, `task source "${source.id}" does not support profiles`);
    if (!isValidProfileId(req.params.id)) return badRequest(res, 'invalid profile id');
    if (req.params.id === DEFAULT_PROFILE) {
      return badRequest(res, `profile id "${DEFAULT_PROFILE}" is reserved, so it cannot be deleted`);
    }
    if (!listProfiles(name).some((p) => p.id === req.params.id)) {
      return badRequest(res, `plugin "${name}" has no profile "${req.params.id}"`);
    }
    await deleteProfile(name, req.params.id);
    const unbound = clearBindingsForProfile(name, req.params.id);
    emitPluginsChanged('config');
    res.json({ ok: true, unbound });
  } catch (err) {
    sendPluginError(res, err);
  }
});

app.put('/api/plugins/:name/config', async (req, res) => {
  try {
    const name = requirePlugin(req, res);
    if (!name) return;
    const body = req.body || {};
    if (!body.values || typeof body.values !== 'object' || Array.isArray(body.values)) {
      return badRequest(res, 'values must be an object');
    }
    const manifest = ctx.readInstalledManifest(name);
    if (!manifest) return res.status(409).json({ error: 'plugin manifest unreadable. Run doctor' });
    if (body.target === 'modelSecrets') {
      const schema = modelSecretsSchema(name);
      if (!schema.length) return badRequest(res, 'plugin declares no modelSecrets');
      if (brokerEnabled() && Object.values(body.values || {}).some((v) => v !== null && v !== '')) {
        return res.status(409).json({ error: 'the credential broker is on: each person adds this key on the key page' });
      }
      try {
        await writePluginConfig(name, schema, body.values);
        emitPluginsChanged('config');
        return res.json({ ok: true });
      } catch (err) {
        return sendPluginError(res, err);
      }
    }
    let schema;
    let source = null;
    let profile = null;
    if (typeof body.channelId === 'string' && body.channelId) {
      const channel = (manifest.chatChannels || []).find((c) => c.id === body.channelId);
      if (!channel) return badRequest(res, 'channelId does not match a chat channel of this plugin');
      schema = channel.configSchema;
    } else {
      const sources = manifest.taskSources || [];
      const sourceId = typeof body.sourceId === 'string' && body.sourceId
        ? body.sourceId
        : (sources.length === 1 ? sources[0].id : '');
      source = sources.find((s) => s.id === sourceId);
      if (!source) return badRequest(res, 'sourceId does not match a task source of this plugin');
      profile = typeof body.profile === 'string' && body.profile ? body.profile : null;
      if (profile && !isValidProfileId(profile)) return badRequest(res, 'invalid profile id');
      if (source.multiProfile && !profile) return badRequest(res, 'profile is required for this task source');
      if (source.multiProfile && !listProfiles(name).some((p) => p.id === profile)) {
        return badRequest(res, `plugin "${name}" has no profile "${profile}". Create it first`);
      }
      schema = source.configSchema;
    }
    await writePluginConfig(name, schema, body.values, profile);
    reloadChatWorkers(name);
    emitPluginsChanged('config');
    res.json({ ok: true });
  } catch (err) {
    sendPluginError(res, err);
  }
});

registerTicketUpdatesRoutes(app, { requirePlugin, readManifest: ctx.readInstalledManifest, onChanged: () => emitPluginsChanged('config') });

app.get('/api/plugins/:name/model-env', (req, res) => {
  const name = requirePlugin(req, res);
  if (!name) return;
  const id = typeof req.query.id === 'string' ? req.query.id.trim() : '';
  const model = listPluginModels().find((m) => m.plugin === name && m.id.toLowerCase() === id.toLowerCase());
  if (!model) return badRequest(res, `plugin "${name}" provides no model ${JSON.stringify(id)}`);
  const env = {};
  const secretKeys = [];
  for (const [k, v] of Object.entries(model.env ?? {})) {
    if (typeof v === 'string') env[k] = v;
    else secretKeys.push(k);
  }
  res.json({
    id: model.id, label: model.label, efforts: model.efforts, env, secretKeys,
    ...(model.cost ? { cost: model.cost } : {}),
    ...(model.engine ? { engine: model.engine } : {}),
    ...(model.upstream ? { upstream: model.upstream } : {}),
  });
});
}
