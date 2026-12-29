import { listAutomationTemplates } from '../../../src/core/automation-templates.mjs';
import { AUTO_HANDLE, DEFAULT_GUARDRAILS, DEFAULT_LIMITS as AUTOMATION_DEFAULT_LIMITS, DEFAULT_WORKSPACE_LIMITS as AUTOMATION_WORKSPACE_LIMITS, autoHandleState, createRule as createAutomationRule, deleteRule as deleteAutomationRule, forgeOfRepo, getRule as getAutomationRule, limitsError as automationLimitsError, listEvents as listAutomationEvents, listRules as listAutomationRules, memberForEvent, normalizeFilter as normalizeAutomationFilter, normalizeLimits as normalizeAutomationLimits, setAutoHandle, updateRule as updateAutomationRule, validateRule as validateAutomationRule, workspaceOwnerKey, optionsError as automationOptionsError, replyWorkflowError, reviewRuleWorkflowId } from '../../../src/core/automations.mjs';
import { budgetActionError, budgetStatus } from '../../../src/core/automation-budget.mjs';
import { loadAgentRegistry } from '../../../src/core/agent-registry.mjs';
import { loadScriptRegistry } from '../../../src/core/script-registry.mjs';
import { reviewRuleGuardrails } from '../../../src/core/automation-reviews.mjs';
import { readGuardrailSet } from '../../../src/core/guardrail-store.mjs';
import { actorOf } from '../../../src/core/identity.mjs';
import { projectKey } from '../../../src/core/store.mjs';
import { assertRunnableWorkflow } from '../../../src/core/workflows.mjs';
import { WORKSPACE_KEY_RE, readWorkspace } from '../../../src/core/workspaces.mjs';
import { SCAN_WORDS } from '../../../src/shared/hindsight.mjs';
import { capabilitiesOf } from '../../../src/shared/workflow-capabilities.mjs';
import process from 'node:process';
import { badRequest } from '../http.mjs';

export function register(app, ctx) {
const NO_FORGE_REMOTE = 'this project has no GitHub or Azure DevOps remote: automations watch a repository on one of them';
const NO_MEMBER_REMOTE = 'no project in this workspace has a GitHub or Azure DevOps remote: automations watch repositories on them';
async function workflowRefusal({ workflowId, event }, scope) {
  if (scope === 'workspace' && event === 'issue.opened' && capabilitiesOf(workflowId).scansRuns) return SCAN_WORDS.NO_PROJECT;
  try { await assertRunnableWorkflow(workflowId); return null; } catch (err) { return err.message; }
}
async function automationOverrides(repo) {
  if (!repo) return [];
  const by = new Map();
  for (const r of listAutomationRules({ enabledOnly: true, scope: 'workspace' })) {
    const w = await ctx.automationWorkspaceMembers(r.workspaceId);
    if (!w || !memberForEvent(w.members, { kind: r.event === 'issue.opened' ? 'issue' : 'pr', repo })) continue;
    if (!by.has(r.workspaceId)) by.set(r.workspaceId, { workspaceId: r.workspaceId, name: w.name || r.workspaceId, events: [] });
    const o = by.get(r.workspaceId);
    if (!o.events.includes(r.event)) o.events.push(r.event);
  }
  return [...by.values()];
}

async function automationProject(req, res, dirIn) {
  const dir = ctx.resolveProjectDir(dirIn);
  const project = dir ? await ctx.registeredProjectForDir(dir) : null;
  if (!project) { badRequest(res, 'projectDir must be a registered project'); return null; }
  const repo = await ctx.projectAutomationRepo(project.path);
  return { scope: 'project', project, projectDir: project.path, projectKey: projectKey(project.path), repo };
}
async function automationScope(req, res, { projectDir, workspaceId }) {
  if (workspaceId === undefined || workspaceId === null || workspaceId === '') return automationProject(req, res, projectDir);
  if (projectDir) { badRequest(res, 'provide workspaceId OR projectDir, not both'); return null; }
  const ws = typeof workspaceId === 'string' && WORKSPACE_KEY_RE.test(workspaceId) ? await readWorkspace(workspaceId) : null;
  if (!ws) { badRequest(res, 'workspaceId must name a workspace'); return null; }
  const w = await ctx.automationWorkspaceMembers(ws.id, { fresh: true });
  return { scope: 'workspace', workspaceId: ws.id, name: ws.name, projectKey: workspaceOwnerKey(ws.id),
    projectDir: w.members[0]?.projectDir || '', members: w.members, hasRepo: w.members.some((m) => m.repo) };
}
app.get('/api/automations', async (req, res) => {
  let scope = null;
  if (req.query.projectDir || req.query.workspaceId) {
    scope = await automationScope(req, res, { projectDir: req.query.projectDir, workspaceId: req.query.workspaceId });
    if (!scope) return;
  }
  const key = scope ? scope.projectKey : null;
  const ws = scope?.scope === 'workspace';
  res.json({
    rules: listAutomationRules({ projectKey: key }).map((r) => { const budget = budgetStatus(r); return budget ? { ...r, budget } : r; }),
    events: listAutomationEvents({ projectKey: key, limit: Number(req.query.limit) || 50 }),
    queue: listAutomationEvents({ projectKey: key, status: 'queued', oldestFirst: true, limit: 200 }),
    ...(scope ? { scope: scope.scope, autoHandle: autoHandleState(key) } : {}),
    ...(scope && !ws ? { repo: scope.repo, forge: scope.repo ? forgeOfRepo(scope.repo) : null, overriddenBy: await automationOverrides(scope.repo) } : {}),
    ...(ws ? { workspaceId: scope.workspaceId, name: scope.name,
      repos: scope.members.map((m) => ({ name: m.name, projectKey: m.projectKey, repo: m.repo, forge: m.repo ? forgeOfRepo(m.repo) : null })) } : {}),
    switches: Object.entries(AUTO_HANDLE).map(([k, v]) => ({ key: k, label: v.label, help: v.help })),
    templates: listAutomationTemplates(),
    defaultLimits: ws ? AUTOMATION_WORKSPACE_LIMITS : AUTOMATION_DEFAULT_LIMITS,
    webhook: { configured: !!ctx.webhookSecret(), path: '/api/ingress/github' },
    azureWebhook: { configured: !!ctx.adoWebhookSecret(), path: '/api/ingress/azure' },
    polling: String(process.env.WORCA_AUTOMATIONS_POLL ?? '1') !== '0',
  });
});
async function replyRefusal(options, { checkGraph = true } = {}) {
  const registry = loadAgentRegistry(ctx.AGENTS_DIR);
  const scripts = loadScriptRegistry({ agentKeys: Object.keys(registry) });
  let wf;
  try { wf = await assertRunnableWorkflow(options.replyWorkflowId, { registry, scripts }); } catch (err) { return err.message; }
  return checkGraph ? replyWorkflowError(options, { workflow: wf, registry, scripts }) : null;
}
app.post('/api/automations/rules', async (req, res) => {
  const body = req.body || {};
  const scope = await automationScope(req, res, body);
  if (!scope) return;
  if (scope.scope === 'workspace' ? !scope.hasRepo : !scope.repo) return res.status(409).json({ error: scope.scope === 'workspace' ? NO_MEMBER_REMOTE : NO_FORGE_REMOTE });
  const v = validateAutomationRule(body, { scope: scope.scope });
  if (!v.ok) return badRequest(res, v.error);
  const refused = v.rule.workflowId ? await workflowRefusal(v.rule, scope.scope) : null;
  if (refused) return badRequest(res, refused);
  if (v.rule.options.replyWorkflowId) {
    const re = await replyRefusal(v.rule.options);
    if (re) return badRequest(res, re);
  }
  if (!(await readGuardrailSet(v.rule.guardrailsId))) return badRequest(res, `unknown guardrailsId "${v.rule.guardrailsId}"`);
  const rule = createAutomationRule({ ...v.rule, projectKey: scope.projectKey, projectDir: scope.projectDir, repo: scope.repo || null,
    workspaceId: scope.workspaceId || null, createdBy: actorOf(req) });
  ctx.broadcast({ type: 'automations-changed' }); ctx.kickAutomations();
  res.status(201).json({ rule });
});
app.patch('/api/automations/rules/:id', async (req, res) => {
  const cur = getAutomationRule(req.params.id);
  if (!cur) return res.status(404).json({ error: 'not found' });
  const b = req.body || {};
  const patch = {};
  if (b.enabled !== undefined) { if (typeof b.enabled !== 'boolean') return badRequest(res, 'enabled must be true or false'); patch.enabled = b.enabled; }
  if (b.filter !== undefined) patch.filter = normalizeAutomationFilter(b.filter);
  if (b.limits !== undefined && automationLimitsError(b.limits)) return badRequest(res, automationLimitsError(b.limits));
  if (b.limits !== undefined && budgetActionError(cur.action, b.limits)) return badRequest(res, budgetActionError(cur.action, b.limits));
  if (b.limits !== undefined) patch.limits = normalizeAutomationLimits(b.limits, cur.scope === 'workspace' ? AUTOMATION_WORKSPACE_LIMITS : AUTOMATION_DEFAULT_LIMITS);
  if (b.options !== undefined) {
    const oe = automationOptionsError(b.options && typeof b.options === 'object' ? { ...cur.options, ...b.options } : b.options, { event: cur.event, action: cur.action });
    if (oe) return badRequest(res, oe);
    const re = replyWorkflowError(b.options);
    if (re) return badRequest(res, re);
    if (b.options?.replyWorkflowId) {
      const re2 = b.options.replyWorkflowId === cur.options?.replyWorkflowId ? await replyRefusal(b.options, { checkGraph: false }) : await replyRefusal(b.options);
      if (re2) return badRequest(res, re2);
    }
    patch.options = b.options || {};
  }
  if (b.workflowId !== undefined) {
    const reviewNames = cur.action === 'review';
    if (cur.action !== 'run' && cur.action !== 'triage' && !reviewNames) return badRequest(res, 'only a "run", "triage" or "review" rule names its workflow');
    if (reviewNames && !reviewRuleWorkflowId(cur.action, b.workflowId)) patch.workflowId = null;
    else {
      const refused = await workflowRefusal({ workflowId: b.workflowId, event: cur.event }, cur.scope);
      if (refused) return badRequest(res, refused);
      patch.workflowId = b.workflowId;
    }
  }
  if (b.guardrailsId !== undefined) {
    if (typeof b.guardrailsId !== 'string' || !(await readGuardrailSet(b.guardrailsId))) return badRequest(res, 'unknown guardrailsId');
    patch.guardrailsId = b.guardrailsId;
  } else if ((patch.workflowId || patch.options?.replyWorkflowId) && cur.guardrailsId === DEFAULT_GUARDRAILS) {
    const set = reviewRuleGuardrails({ ...cur, workflowId: patch.workflowId ?? cur.workflowId, options: { ...cur.options, ...(patch.options || {}) } });
    if (set) patch.guardrailsId = set;
  }
  const rule = updateAutomationRule(cur.id, patch);
  ctx.broadcast({ type: 'automations-changed' });
  res.json({ rule });
});
app.delete('/api/automations/rules/:id', (req, res) => {
  if (!deleteAutomationRule(req.params.id)) return res.status(404).json({ error: 'not found' });
  ctx.broadcast({ type: 'automations-changed' });
  res.json({ ok: true });
});
app.put('/api/automations/auto-handle', async (req, res) => {
  const body = req.body || {};
  if (!Object.hasOwn(AUTO_HANDLE, body.key)) return badRequest(res, `key must be one of ${Object.keys(AUTO_HANDLE).join(', ')}`);
  if (typeof body.on !== 'boolean') return badRequest(res, 'on must be true or false');
  const scope = await automationScope(req, res, body);
  if (!scope) return;
  const ws = scope.scope === 'workspace';
  if (body.on && (ws ? !scope.hasRepo : !scope.repo)) return res.status(409).json({ error: ws ? NO_MEMBER_REMOTE : NO_FORGE_REMOTE });
  const autoHandle = setAutoHandle({ projectKey: scope.projectKey, projectDir: scope.projectDir, repo: scope.repo || null,
    workspaceId: scope.workspaceId || null, key: body.key, on: body.on, by: actorOf(req) });
  ctx.broadcast({ type: 'automations-changed' }); ctx.kickAutomations();
  res.json({ autoHandle });
});
app.post('/api/automations/events/:id/approve', async (req, res) => {
  const r = await ctx.automations.approve(req.params.id, { by: actorOf(req) });
  if (r.code === 'NOT_FOUND') return res.status(404).json({ error: 'not found' });
  if (!r.ok) return res.status(409).json({ error: { NOT_WAITING: 'this item is not waiting for approval', CLOSED: 'the issue is closed', READ_FAILED: 'GitHub could not be read; try again' }[r.code] || 'the fix did not start', event: r.event });
  res.json({ ok: true, event: r.event });
});
app.post('/api/automations/events/:id/start', async (req, res) => {
  const r = await ctx.automations.startNow(req.params.id, { by: actorOf(req) });
  if (r.code === 'NOT_FOUND') return res.status(404).json({ error: 'not found' });
  if (!r.ok) {
    return res.status(409).json({ error: { NOT_QUEUED: 'this item is not waiting', CLOSED: 'it was closed meanwhile', SUPERSEDED: 'the pull request moved on to a newer push',
      READ_FAILED: 'GitHub could not be read; try again' }[r.code] || 'the run did not start', event: r.event });
  }
  res.json({ ok: true, event: r.event });
});
app.post('/api/automations/events/:id/remove', (req, res) => {
  const r = ctx.automations.removeQueued(req.params.id, { by: actorOf(req) });
  if (r.code === 'NOT_FOUND') return res.status(404).json({ error: 'not found' });
  if (!r.ok) return res.status(409).json({ error: 'this item is not waiting', event: r.event });
  res.json({ ok: true, event: r.event });
});
app.post('/api/automations/poll', async (req, res) => {
  await ctx.automations.runner.run({ force: true });
  res.json({ ok: true });
});
}
