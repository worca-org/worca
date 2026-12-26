import path from 'node:path';
import process from 'node:process';
import { lookupPipelineRow, findPipelineRowById } from '../../src/core/runs/run-rows.mjs';
import { listProjects } from '../../src/core/projects.mjs';
import { gitAvailable } from '../../src/core/git-available.mjs';
import { flagEnabled } from '../../src/core/flags.mjs';
import { getProjectsRoot } from '../../src/core/settings.mjs';
import { chatSourceBranchMode } from '../../src/core/settings-cascade.mjs';
import {
  getThread as askGetThread, listMessages as askListMessages, listAttachments as askListAttachments, listRunLinks as askListRunLinks,
} from '../../src/core/ask/store.mjs';
import { ASK_LIMITS } from '../../src/core/ask/limits.mjs';
import { contextEntries as askContextEntries } from '../../src/core/ask/contexts.mjs';
import { askWebAccess, WEB_OFF } from '../../src/core/ask/web-access.mjs';
import { planningPair } from '../../src/core/ask/catalog.mjs';
import {
  buildSystemPrompt as askBuildSystemPrompt, buildComposerSystemPrompt as askBuildComposerSystemPrompt, validateClientContext,
} from '../../src/core/ask/prompt.mjs';
import { askScriptPromptInput, scriptToolsEnabled } from '../../src/core/ask/script-deps.mjs';
import { composerHeaderCard } from '../../src/core/ask/composer-payload.mjs';
import { resolveProjectPolicy, resolveWorkspacePolicy } from '../../src/core/policy/sync.mjs';
import { deploymentFacts } from '../../src/core/deployment.mjs';
import { chatActionSummary } from '../../src/core/ask/receipt.mjs';
import { CARD_TYPES } from '../../src/shared/chat-card-types.mjs';
import { ENDED_SET } from '../../src/shared/run-status.mjs';
import { chatWebHosts } from '../../src/core/ask/web-proposal.mjs';
import { chatScopeOf } from '../../src/core/ask/scope.mjs';
import { readWorkspace } from '../../src/core/workspaces.mjs';
import { runLandingFacts, runThreadFacts } from '../../src/core/run-changes.mjs';
import { projectKey } from '../../src/core/store.mjs';
import { isValidTimeZone, formatInstant } from '../../src/shared/schedule/recurrence.mjs';
import { askSecurityFacts } from '../../src/core/ask/security-deps.mjs';

export function createAskContext(ctx) {
function askRunFromPipelineRow(row) {
  let branchObj = null;
  if (typeof row.branch === 'string') {
    try { branchObj = JSON.parse(row.branch); } catch { branchObj = null; }
  } else if (row.branch && typeof row.branch === 'object') {
    branchObj = row.branch;
  }
  const branch = branchObj && typeof branchObj.feature === 'string'
    ? branchObj.feature
    : (typeof branchObj === 'string' ? branchObj : null);
  return {
    id: row.id,
    title: row.title || '',
    status: row.status || '',
    startedAt: row.started_at || row.updated_at || '',
    branch,
  };
}

function askValidateScope(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, error: 'scope must be an object' };
  if (typeof raw.pinned !== 'boolean') return { ok: false, error: 'scope.pinned must be true or false' };
  if (!raw.pinned) return { ok: true, scope: { pinned: false } };
  const cv = validateClientContext({ projectKey: raw.projectKey, workspaceId: raw.workspaceId });
  if (!cv.ok) return { ok: false, error: cv.error.replace('context.', 'scope.') };
  const keys = ['projectKey', 'workspaceId'].filter((k) => cv.context[k]);
  if (keys.length !== 1) return { ok: false, error: 'scope needs exactly one of projectKey / workspaceId' };
  return { ok: true, scope: { pinned: true, [keys[0]]: cv.context[keys[0]] } };
}

function askWebAccessFor(threadId, pageCtx) {
  try {
    const pinned = chatScopeOf(pageCtx || {});
    return askWebAccess({ projectKey: pinned?.projectKey || null, chatHosts: chatWebHosts(askListMessages(threadId)) });
  } catch (err) {
    console.warn(`[worca-ask] web access resolve failed (${err?.message || err}); web stays off`);
    return WEB_OFF;
  }
}

async function askSystemPromptFor(catalog, { web = null, mcp = null, commands = false, engine = 'claude', chat = null, tabs = false, design = false, designChat = false, widgets = false } = {}) {
  const scripts = { ...(await askScriptPromptInput({ enabled: true })), edits: scriptToolsEnabled() };
  return askBuildSystemPrompt(catalog, { scripts, deployment: ctx.DEPLOYMENT, web, mcp, commands, tabs, design, designChat, git: gitAvailable(),
    ...(engine !== 'claude' ? { engine } : {}), ...(chat ? { chat } : {}), vault: true, ...(widgets ? { widgets: true } : {}) });
}

function askDesignHandoff(threadId) {
  if (!flagEnabled('design')) return false;
  try { const t = askGetThread(threadId); return !!t && !t.mode; } catch { return false; }
}

async function askComposerSystemPromptFor(catalog, { web = null, engine = 'claude' } = {}) {
  // Why: With scriptTools off draft_script still works: without this contract its scripts would fail.
  return askBuildComposerSystemPrompt(catalog, { scripts: await askScriptPromptInput({ enabled: true }), web, ...(engine !== 'claude' ? { engine } : {}) });
}

function askCardScheduleLine(b, tz = null) {
  if (b.state === 'scheduled' && b.scheduleId) return `repeats: ${b.sentence || ''} (${b.scheduleId})`;
  if (b.state === 'scheduled' && b.after) return `after ‘${b.after.title || b.after.id}’ (run ${b.runId})`;
  if (b.state === 'scheduled' && b.runId) {
    const ms = Date.parse(b.scheduledFor || '');
    const when = Number.isFinite(ms) ? formatInstant(ms, isValidTimeZone(tz) ? tz : Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC') : '?';
    return `scheduled for ${when} (run ${b.runId})`;
  }
  const s = b.card && b.card.schedule;
  if (b.state === 'proposed' && s) return s.kind === 'repeat' ? `proposes: ${s.sentence}` : s.kind === 'after' ? `proposes: ${s.text}` : `proposes: once at ${s.when}`;
  return '';
}

function askRunByPipelineId(pipelineId, key) {
  const row = (key ? lookupPipelineRow(key, pipelineId) : null) || findPipelineRowById(pipelineId);
  if (!row) return null;
  const home = row.workspace_key ? `workspaces/${row.workspace_key}` : (row.project_key || null);
  return { ...askRunFromPipelineRow(row), home };
}

function askLiveRun(runId) {
  const entry = ctx.runs.get(runId);
  if (!entry) return null;
  const home = !entry.pipelineId ? null
    : entry.workspaceId ? `workspaces/${entry.workspaceId}`
      : (entry.projectDir ? projectKey(entry.projectDir) : null);
  return {
    id: entry.pipelineId || runId.slice(0, 8), title: entry.title || '',
    status: entry.status || '', startedAt: entry.startedAt || '', branch: null, home,
  };
}

async function resolveAskMentions(refs) {
  let projects = null;
  const out = [];
  for (const ref of refs) {
    const header = {};
    try {
      if (ref.kind === 'project') {
        projects ??= await listProjects();
        const p = projects.find((x) => x.key === ref.id);
        if (p) header.project = { name: p.name, key: p.key };
      } else if (ref.kind === 'workspace') {
        const ws = await readWorkspace(ref.id);
        if (ws) header.workspace = { name: ws.name, id: ws.id };
      } else if (ref.kind === 'run') {
        header.run = askRunByPipelineId(ref.id, ref.workspaceId ? `workspaces/${ref.workspaceId}` : ref.projectKey);
      } else if (ref.kind === 'liveRun') {
        header.run = askLiveRun(ref.id);
      }
    } catch {}
    for (const e of askContextEntries({}, header)) out.push({ ...e, source: 'chat' });
  }
  return out;
}

// Why: A lookup that throws may only lose its own line: outside a catch it fails the whole chat turn.
async function resolveAskContext(threadId, pageCtx = {}, listedAttachments = [], currentMessageId = null, { signedIn = null } = {}) {
  const out = { now: new Date().toISOString() };
  try {
    const facts = deploymentFacts(process.env, { remoteMode: ctx.REMOTE_MODE, projectsRoot: getProjectsRoot() });
    if (facts) out.deployment = facts; out.security = await askSecurityFacts({ proxyStatus: () => ctx.proxyHost.status() }) || undefined;
  } catch {}
  if (typeof signedIn === 'string' && signedIn) out.signedIn = signedIn;
  const scope = chatScopeOf(pageCtx);
  if (scope) out.pinned = true; else out.noProject = true;
  if (pageCtx.timeZone) out.timeZone = pageCtx.timeZone;
  if (pageCtx.view) out.view = pageCtx.view;
  if (pageCtx.diffPath) out.diffPath = pageCtx.diffPath;
  if (pageCtx.runPage) out.runPage = pageCtx.runPage;
  try {
    if (scope?.projectKey) {
      const p = (await listProjects()).find((x) => x.key === scope.projectKey);
      if (p) out.project = { name: p.name, key: p.key, sourceBranch: chatSourceBranchMode({ projectKey: p.key }) };
    }
  } catch {}
  try {
    if (scope?.workspaceId) {
      const ws = await readWorkspace(scope.workspaceId);
      if (ws) {
        out.workspace = {
          name: ws.name, id: ws.id,
          members: (ws.projectPaths || []).map((p) => path.basename(p)).filter(Boolean), sourceBranches: (ws.projectKeys || []).map((key) => ({ key, ...chatSourceBranchMode({ projectKey: key }) })),
        };
      }
    }
  } catch {}
  try {
    if (pageCtx.pageProjectKey && pageCtx.pageProjectKey !== scope?.projectKey) {
      const p = (await listProjects()).find((x) => x.key === pageCtx.pageProjectKey);
      if (p) out.pageProject = { name: p.name, key: p.key };
    }
  } catch {}
  try {
    if (pageCtx.pageWorkspaceId && pageCtx.pageWorkspaceId !== scope?.workspaceId) {
      const ws = await readWorkspace(pageCtx.pageWorkspaceId);
      if (ws) out.pageWorkspace = { name: ws.name, id: ws.id };
    }
  } catch {}
  try {
    if (pageCtx.tmScope) {
      const [kind, tmId] = pageCtx.tmScope.split(':');
      let name = null;
      if (kind === 'project') name = (await listProjects()).find((x) => x.key === tmId)?.name ?? null;
      else if (kind === 'workspace') name = (await readWorkspace(tmId))?.name ?? null;
      if (name != null) {
        out.teamMetrics = { kind, id: tmId, name, range: pageCtx.tmRange || 'this-month', groupBy: pageCtx.tmGroupBy || null, filter: pageCtx.tmFilter || null };
      }
    }
  } catch {}
  try {
    if (pageCtx.tpScope) {
      const [kind, tpId] = pageCtx.tpScope.split(':');
      if (kind === 'project') {
        const p = (await listProjects()).find((x) => x.key === tpId);
        if (p) {
          const r = await resolveProjectPolicy(p.path, { discover: false }).catch(() => null);
          out.teamPolicy = { kind, id: tpId, name: p.name, home: r && r.ok ? r.home : null };
        }
      } else if (kind === 'workspace') {
        const ws = await readWorkspace(tpId);
        if (ws) {
          const r = await resolveWorkspacePolicy(ws, { discover: false }).catch(() => null);
          out.teamPolicy = { kind, id: tpId, name: ws.name, home: r && r.ok ? r.home : null };
        }
      }
    }
  } catch {}
  try {
    if (pageCtx.pipelineId) {
      const run = askRunByPipelineId(pageCtx.pipelineId, scope?.workspaceId ? `workspaces/${scope.workspaceId}` : out.project?.key);
      if (run) out.run = run;
    } else if (pageCtx.runId) {
      const run = askLiveRun(pageCtx.runId);
      if (run) out.run = run;
    }
  } catch {}
  try {
    const links = askListRunLinks(threadId).slice(0, ASK_LIMITS.headerRuns).map((l) => {
      const live = ctx.runs.get(l.runId);
      const saved = l.pipelineId ? findPipelineRowById(l.pipelineId) : null;
      const ended = saved && ENDED_SET.has(saved.status) ? saved.status : '';
      return {
        id: l.pipelineId || l.runId.slice(0, 8),
        title: (live && live.title) || '', status: ended || l.status || (live && live.status) || '',
        phase: l.phase || '',
      };
    });
    if (links.length) out.linkedRuns = links;
    try { const l = askListRunLinks(threadId)[0]; const s = l && l.pipelineId ? runThreadFacts(runLandingFacts(l.pipelineId, ctx.factDeps)?.run) : null; if (s) out.followed = s; }
    catch {}
    const cards = [];
    for (const m of askListMessages(threadId)) {
      if (!Array.isArray(m.blocks)) continue;
      for (const b of m.blocks) {
        if (!(b && b.kind === 'card')) continue;
        const wf = !!(b.card && b.card.type === 'workflow');
        if (wf && b.state === 'building') continue;
        const cc = composerHeaderCard(b);
        if (cc) { cards.push(cc); continue; }
        if (b.card && b.card.type === 'run-sequence') { cards.push({ id: b.id, type: 'run-sequence', state: b.state === 'proposed' && b.starting ? 'starting' : b.state, count: Array.isArray(b.card.members) ? b.card.members.length : 0, targetName: b.card.projectName || '', ...(b.card.plansFirst ? { plansFirst: true } : {}) }); continue; }
        if (b.card && (b.card.type === 'receipt' || b.card.type === 'run-stop' || b.card.type === 'pull-request' || b.card.type === 'ship'
          || b.card.type === 'changes' || b.card.type === 'route' || b.card.type === 'req-change' || b.card.type === 'sequence-stop')) {
          cards.push({ id: b.id, type: b.card.type, state: b.state, summary: chatActionSummary(b.card) });
          continue;
        }
        if (b.card && CARD_TYPES.has(b.card.type)) { cards.push({ id: b.id, type: b.card.type, state: b.state, summary: b.card.summary || '' }); continue; }
        cards.push(wf
          ? {
            id: b.id, type: 'workflow', state: b.state, name: (b.card && b.card.name) || '',
            workflowId: b.workflowId || null, targetName: (b.card && (b.card.projectName || b.card.workspaceName)) || '',
          }
          : {
            id: b.id, state: b.state === 'proposed' && b.starting ? 'starting' : b.state, workflowId: b.card && b.card.workflowId,
            targetName: (b.card && (b.card.projectName || b.card.workspaceName)) || '',
            ...(askCardScheduleLine(b, pageCtx.timeZone) ? { schedule: askCardScheduleLine(b, pageCtx.timeZone) } : {}),
            ...(b.card && b.card.source ? { task: `${b.card.source.plugin}/${b.card.source.sourceId} ${b.card.source.taskId}` } : {}),
          });
      }
    }
    if (cards.length) out.cards = cards.slice(-ASK_LIMITS.headerCards);
    const earlier = askListAttachments(threadId)
      .filter((a) => a.messageId != null && (!currentMessageId || a.messageId !== currentMessageId))
      .slice(-ASK_LIMITS.headerAttachments)
      .reverse()
      .map((a) => ({ id: a.id, name: a.name, bytes: a.bytes, kind: a.kind, mime: a.mime }));
    const atts = [...listedAttachments.map((a) => ({ id: a.id, name: a.name, bytes: a.bytes, kind: a.kind, mime: a.mime })), ...earlier];
    if (atts.length) out.attachments = atts.slice(0, ASK_LIMITS.headerAttachments);
  } catch {}
  return out;
}

function mockAskCard(pageCtx = {}, text = '', catalog = null) {
  const target = pageCtx.workspaceId
    ? { workspaceId: pageCtx.workspaceId }
    : { projectKey: pageCtx.projectKey || 'mock-project-00000000' };
  const pair = planningPair(catalog);
  return { ...target, workflowId: 'wf_default', brief: text.slice(0, 200) || 'Mock run',
    note: 'Mock proposal: a fixed shape so the offline card can be exercised.', ...(pair ? { planFirst: { planning: pair.planning.id, build: pair.build.id } } : {}) };
}

return {
  askRunFromPipelineRow, askValidateScope, askWebAccessFor, askSystemPromptFor, askDesignHandoff, askComposerSystemPromptFor, askLiveRun,
  resolveAskMentions, resolveAskContext, mockAskCard,
};
}
