import { DEFAULT_PROFILE, isValidProfileId, listProfileIds } from '../../../src/core/plugin-config.mjs';
import { PluginOpError, callSource } from '../../../src/core/plugin-shim.mjs';
import { readPluginsLock } from '../../../src/core/plugins-lock.mjs';
import { clearBinding, listBindingsForScope, resolveProfile, setBinding } from '../../../src/core/source-bindings.mjs';
import { listTaskSources } from '../../../src/core/sources.mjs';
import { projectKey } from '../../../src/core/store.mjs';
import { filterProjects, projectFilter } from '../../../src/core/ticket-updates.mjs';
import { readWorkspace } from '../../../src/core/workspaces.mjs';
import path from 'node:path';
import { badRequest, sendError } from '../http.mjs';

export function register(app, ctx) {
function bindingScope(q = {}) {
  const workspaceId = typeof q.workspaceId === 'string' && q.workspaceId.trim() ? q.workspaceId.trim() : '';
  if (workspaceId) return { scopeType: 'workspace', scopeKey: workspaceId };
  const key = typeof q.projectKey === 'string' && q.projectKey.trim() ? q.projectKey.trim() : '';
  if (key) return { scopeType: 'project', scopeKey: key };
  const dir = typeof q.projectDir === 'string' && q.projectDir.trim() ? q.projectDir.trim() : '';
  if (dir) return { scopeType: 'project', scopeKey: projectKey(path.resolve(dir)) };
  return null;
}

app.get('/api/source-bindings', async (req, res) => {
  const scope = bindingScope(req.query);
  if (!scope) return badRequest(res, 'projectDir, projectKey or workspaceId is required');
  const plugin = typeof req.query.plugin === 'string' ? req.query.plugin.trim() : '';
  const sourceId = typeof req.query.sourceId === 'string' ? req.query.sourceId.trim() : '';
  if (!plugin || !sourceId) return res.json({ ...scope, bindings: listBindingsForScope(scope.scopeType, scope.scopeKey) });
  let memberKeys;
  if (scope.scopeType === 'workspace') {
    const ws = await readWorkspace(scope.scopeKey);
    memberKeys = ws ? ws.projectKeys : [];
  }
  res.json({
    ...scope,
    ...resolveProfile({ ...scope, plugin, sourceId, memberKeys, available: listProfileIds(plugin) }),
  });
});

app.put('/api/source-bindings', (req, res) => {
  const body = req.body || {};
  const scope = bindingScope(body);
  if (!scope) return badRequest(res, 'projectDir, projectKey or workspaceId is required');
  const plugin = typeof body.plugin === 'string' ? body.plugin.trim() : '';
  const sourceId = typeof body.sourceId === 'string' ? body.sourceId.trim() : '';
  if (!plugin || !sourceId) return badRequest(res, 'plugin and sourceId are required');
  const ref = { ...scope, plugin, sourceId };
  if (body.profile === null || body.profile === '') {
    clearBinding(ref);
    return res.json({ ok: true, ...scope, profile: null });
  }
  if (!isValidProfileId(body.profile)) return badRequest(res, 'invalid profile id');
  if (!listProfileIds(plugin).includes(body.profile)) {
    return badRequest(res, `plugin "${plugin}" has no profile "${body.profile}"`);
  }
  res.json({ ok: true, ...scope, profile: setBinding(ref, body.profile) });
});

app.get('/api/sources', (req, res) => {
  res.json({ sources: listTaskSources() });
});

app.post('/api/sources/call', async (req, res) => {
  const body = req.body || {};
  for (const k of ['plugin', 'sourceId', 'op']) {
    if (!(typeof body[k] === 'string' && body[k].trim())) return badRequest(res, `${k} is required`);
  }
  const { plugin, sourceId, op } = body;
  const args = body.args && typeof body.args === 'object' && !Array.isArray(body.args) ? body.args : {};
  if (!ctx.PLUGIN_NAME_RE.test(plugin) || !readPluginsLock()[plugin]) {
    return res.status(404).json({ error: 'plugin not found' });
  }
  const manifest = ctx.readInstalledManifest(plugin);
  const source = manifest && (manifest.taskSources || []).find((s) => s.id === sourceId);
  if (!source) return res.status(404).json({ error: 'task source not found' });
  const allowed = new Set(['listTasks', 'getTask', 'validateConfig']);
  for (const input of source.inputs || []) {
    if (input && typeof input.optionsFrom === 'string' && input.optionsFrom) allowed.add(input.optionsFrom);
  }
  if (!allowed.has(op)) return badRequest(res, `op "${op}" is not allowed for this source`);
  const profile = typeof body.profile === 'string' && body.profile ? body.profile : null;
  if (profile && !isValidProfileId(profile)) return badRequest(res, 'invalid profile id');
  if (source.multiProfile && !profile) return badRequest(res, 'profile is required for this task source');
  if (source.multiProfile && !listProfileIds(plugin).includes(profile)) {
    return badRequest(res, `plugin "${plugin}" has no profile "${profile}"`);
  }
  if (!source.multiProfile && profile) {
    return badRequest(res, `task source "${sourceId}" does not use profiles, so omit profile`);
  }
  try {
    let result = await callSource({ plugin, sourceId, op, args, profile });
    if (op === 'listProjects') result = filterProjects(result, projectFilter(plugin, sourceId, profile || DEFAULT_PROFILE));
    res.json({ ok: true, result });
  } catch (err) {
    if (err instanceof PluginOpError) {
      return res.json({ ok: false, error: { kind: err.kind, message: err.message } });
    }
    sendError(res, err);
  }
});
}
