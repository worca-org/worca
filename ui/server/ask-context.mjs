// ui/server/ask-context.mjs — what a chat turn is told: the page the person has open, the files and runs a message names, and
// the system prompt.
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
/** lookupPipelineRow/findPipelineRowById return the RAW `SELECT * FROM pipelines`
 *  row: snake_case columns, and `branch` is a JSON DOCUMENT
 *  ({source, feature, worktreeDir, …}), not a branch name. Reading
 *  row.startedAt/row.branch directly loses the date and pastes a JSON blob into
 *  the [worca context] line (dry-run-verified). */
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

/** #397 selector PATCH body: {pinned:false} | {pinned:true, projectKey|workspaceId}. */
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

/** One chat turn's web access: settings ⊕ the pinned project's team policy ⊕ the hosts this chat's web
 *  cards allowed "for this chat". Never throws: a failure reads as off. */
function askWebAccessFor(threadId, pageCtx) {
  try {
    const pinned = chatScopeOf(pageCtx || {});
    return askWebAccess({ projectKey: pinned?.projectKey || null, chatHosts: chatWebHosts(askListMessages(threadId)) });
  } catch (err) {
    console.warn(`[worca-ask] web access resolve failed (${err?.message || err}); web stays off`);
    return WEB_OFF;
  }
}

/** The system prompt of ONE Ask turn: the rules, the catalog, the scripts section — always: draft_script is an Ask tool
 *  whatever the "Create and run scripts" pref (W20) says, and that pref only adds the save_script / test_script line
 *  (`edits`) — with the runtimes this host actually has (the python probe, cached 60 s); plus the web section when `web`
 *  (askWebAccess() for this turn) is on, and the MCP servers section when the turn has registry copies (`mcp`,
 *  askMcpPromptInput()). Memory is mounted, not rendered. */
async function askSystemPromptFor(catalog, { web = null, mcp = null, commands = false, engine = 'claude', chat = null, tabs = false, design = false, designChat = false, widgets = false } = {}) {
  const scripts = { ...(await askScriptPromptInput({ enabled: true })), edits: scriptToolsEnabled() };
  return askBuildSystemPrompt(catalog, { scripts, deployment: ctx.DEPLOYMENT, web, mcp, commands, tabs, design, designChat, git: gitAvailable(),
    ...(engine !== 'claude' ? { engine } : {}), ...(chat ? { chat } : {}), vault: true, ...(widgets ? { widgets: true } : {}) });
}

/** start_design rides the tab bridge of a plain chat with the design flag on, a chat with designs too (it holds several,
 *  and a new one becomes its active design); never a Workflows chat's. The prompt (askSystemPromptFor) and the bridge
 *  (askTabBridge) both ask this. */
function askDesignHandoff(threadId) {
  if (!flagEnabled('design')) return false;
  try { const t = askGetThread(threadId); return !!t && !t.mode; } catch { return false; }
}

/** The Workflows chat's system prompt (D10): composer rules + catalog + scripts/web — no MCP, no commands, no hosting rule. */
async function askComposerSystemPromptFor(catalog, { web = null, engine = 'claude' } = {}) {
  // `enabled: true`: draft_script is ALWAYS a composer tool, so its program contract ("Scripts you can create") must
  // be in the prompt even when Ask's "Create and run scripts" setting is off (that setting gates test_script only).
  return askBuildComposerSystemPrompt(catalog, { scripts: await askScriptPromptInput({ enabled: true }), web, ...(engine !== 'claude' ? { engine } : {}) });
}

/** "scheduled Sat Sep 19, 02:00 (run 1a2b…)" / "repeats: Every weekday at 02:00 (sch_…)" / "proposes: …" — or ''. */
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

/** One run's header shape by pipeline id, scoped to a store key when known (any key otherwise), or null.
 *  `home` = the run's #history route prefix (context chips); never rendered into the header. */
function askRunByPipelineId(pipelineId, key) {
  const row = (key ? lookupPipelineRow(key, pipelineId) : null) || findPipelineRowById(pipelineId);
  if (!row) return null;
  const home = row.workspace_key ? `workspaces/${row.workspace_key}` : (row.project_key || null);
  return { ...askRunFromPipelineRow(row), home };
}

/** A live run's header shape from the runs Map (the app run id), or null. `home` (context chips) only
 *  once the pipeline id is known: the run-id prefix fallback is not the id a later turn resolves, so
 *  contextEntries skips a run without one. (The LIVE entry really is camelCase — no row mapping.) */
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

/** Conversation chips: resolve one finished turn's mentioned refs (contexts.mjs mentionedRefs) exactly like
 *  the page's — project and workspace names, a run's title and home, a live run through the runs Map —
 *  dropping any that do not resolve. Each entry is marked source 'chat'. Lookups are individually guarded. */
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
    } catch { /* an unresolved ref earns no chip */ }
    for (const e of askContextEntries({}, header)) out.push({ ...e, source: 'chat' });
  }
  return out;
}

/** Resolve the VALIDATED client context into the server-side shape
 *  buildContextHeader consumes (§6.5: server-resolved rows only — never
 *  client-supplied titles or paths). Every lookup is individually guarded:
 *  a vanished row degrades to an absent header line, never a 500. */
async function resolveAskContext(threadId, pageCtx = {}, listedAttachments = [], currentMessageId = null, { signedIn = null } = {}) {
  const out = { now: new Date().toISOString() };
  // Where worca runs (absent on a local install) and who the sign-in proxy verified for this request.
  try {
    const facts = deploymentFacts(process.env, { remoteMode: ctx.REMOTE_MODE, projectsRoot: getProjectsRoot() });
    if (facts) out.deployment = facts; out.security = await askSecurityFacts({ proxyStatus: () => ctx.proxyHost.status() }) || undefined;   // the security: line (setup, broker, agent users, network, proxy login, default sandbox)
  } catch { /* absent line */ }
  if (typeof signedIn === 'string' && signedIn) out.signedIn = signedIn;
  const scope = chatScopeOf(pageCtx);
  if (scope) out.pinned = true; else out.noProject = true;   // #397: the [pinned by the user] marker; P4: the [No project] line
  if (pageCtx.timeZone) out.timeZone = pageCtx.timeZone;   // validated IANA name; the header adds the user's clock
  if (pageCtx.view) out.view = pageCtx.view;
  if (pageCtx.diffPath) out.diffPath = pageCtx.diffPath;   // client-supplied, already length-checked by validateClientContext
  if (pageCtx.runPage) out.runPage = pageCtx.runPage;       // an enum (RUN_PAGE_PARTS), validated the same way
  try {
    // P4: the project line comes from the chat scope only (by key), never from a projectDir.
    if (scope?.projectKey) {
      const p = (await listProjects()).find((x) => x.key === scope.projectKey);
      if (p) out.project = { name: p.name, key: p.key, sourceBranch: chatSourceBranchMode({ projectKey: p.key }) };
    }
  } catch { /* absent line */ }
  try {
    if (scope?.workspaceId) {
      const ws = await readWorkspace(scope.workspaceId);
      if (ws) {
        // readWorkspace returns {id, name, projectPaths, projectKeys, …} — there
        // is NO per-member name object (the {projectName} shape is a local
        // /api/run construction in run-start-targets.mjs). Member display names are
        // the path basenames, same as that precedent.
        out.workspace = {
          name: ws.name, id: ws.id,
          members: (ws.projectPaths || []).map((p) => path.basename(p)).filter(Boolean), sourceBranches: (ws.projectKeys || []).map((key) => ({ key, ...chatSourceBranchMode({ projectKey: key }) })),
        };
      }
    }
  } catch { /* absent line */ }
  // Ask worca beside the page: the project / workspace PAGE on screen ("on screen: …" + a topic chip) when it is not
  // the scope. Names only, by key; never the scope, never a tool target.
  try {
    if (pageCtx.pageProjectKey && pageCtx.pageProjectKey !== scope?.projectKey) {
      const p = (await listProjects()).find((x) => x.key === pageCtx.pageProjectKey);
      if (p) out.pageProject = { name: p.name, key: p.key };
    }
  } catch { /* absent line */ }
  try {
    if (pageCtx.pageWorkspaceId && pageCtx.pageWorkspaceId !== scope?.workspaceId) {
      const ws = await readWorkspace(pageCtx.pageWorkspaceId);
      if (ws) out.pageWorkspace = { name: ws.name, id: ws.id };
    }
  } catch { /* absent line */ }
  // The Team metrics page's selection (validated slugs); only the scope NAME is resolved here.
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
  } catch { /* absent line */ }
  // The Team policy page's scope (validated slug): its name and, from the local cache only (no git), its home.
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
  } catch { /* absent line */ }
  try {
    if (pageCtx.pipelineId) {
      const run = askRunByPipelineId(pageCtx.pipelineId, scope?.workspaceId ? `workspaces/${scope.workspaceId}` : out.project?.key);
      if (run) out.run = run;
    } else if (pageCtx.runId) {
      const run = askLiveRun(pageCtx.runId);
      if (run) out.run = run;
    }
  } catch { /* absent line */ }
  try {
    const links = askListRunLinks(threadId).slice(0, ASK_LIMITS.headerRuns).map((l) => {
      const live = ctx.runs.get(l.runId);
      // An ended run outranks the link's stored word (#1659): a `worca stop` rewrites no link.
      const saved = l.pipelineId ? findPipelineRowById(l.pipelineId) : null;
      const ended = saved && ENDED_SET.has(saved.status) ? saved.status : '';
      return {
        id: l.pipelineId || l.runId.slice(0, 8),
        title: (live && live.title) || '', status: ended || l.status || (live && live.status) || '',
        phase: l.phase || '',
      };
    });
    if (links.length) out.linkedRuns = links;
    // Plan 08 (D4): the run this thread follows (its newest link), read-only, for propose_changes.
    try { const l = askListRunLinks(threadId)[0]; const s = l && l.pipelineId ? runThreadFacts(runLandingFacts(l.pipelineId, ctx.factDeps)?.run) : null; if (s) out.followed = s; }
    catch { /* absent line */ }
    const cards = [];
    for (const m of askListMessages(threadId)) {
      if (!Array.isArray(m.blocks)) continue;
      for (const b of m.blocks) {
        if (!(b && b.kind === 'card')) continue;
        // P3 (PD25): a workflow card names its workflow, its id once saved; a run card keeps its pre-P3 line.
        const wf = !!(b.card && b.card.type === 'workflow');
        if (wf && b.state === 'building') continue;   // transient (no name yet) — never worth a header line
        // Workflows chat (D13): a composer card names its type, state and name — never the run-card shape.
        const cc = composerHeaderCard(b);
        if (cc) { cards.push(cc); continue; }
        if (b.card && b.card.type === 'run-sequence') { cards.push({ id: b.id, type: 'run-sequence', state: b.state === 'proposed' && b.starting ? 'starting' : b.state, count: Array.isArray(b.card.members) ? b.card.members.length : 0, targetName: b.card.projectName || '', ...(b.card.plansFirst ? { plansFirst: true } : {}) }); continue; }   // 05-5 (C15); chat flow C16
        // worca Chat P2: a receipt, a stop warning or a pull-request offer in one line — the next turn sees a revert.
        if (b.card && (b.card.type === 'receipt' || b.card.type === 'run-stop' || b.card.type === 'pull-request' || b.card.type === 'ship'
          || b.card.type === 'changes' || b.card.type === 'route' || b.card.type === 'req-change' || b.card.type === 'sequence-stop')) {
          cards.push({ id: b.id, type: b.card.type, state: b.state, summary: chatActionSummary(b.card) });
          continue;
        }
        // Every other summary card (the one list the prompt reads too); a type missing here read as a run card.
        if (b.card && CARD_TYPES.has(b.card.type)) { cards.push({ id: b.id, type: b.card.type, state: b.state, summary: b.card.summary || '' }); continue; }
        cards.push(wf
          ? {
            id: b.id, type: 'workflow', state: b.state, name: (b.card && b.card.name) || '',
            workflowId: b.workflowId || null, targetName: (b.card && (b.card.projectName || b.card.workspaceName)) || '',
          }
          : {
            id: b.id, state: b.state === 'proposed' && b.starting ? 'starting' : b.state, workflowId: b.card && b.card.workflowId,
            targetName: (b.card && (b.card.projectName || b.card.workspaceName)) || '',
            // A scheduled (or schedule-proposing) run card says when, so the model never re-proposes it.
            ...(askCardScheduleLine(b, pageCtx.timeZone) ? { schedule: askCardScheduleLine(b, pageCtx.timeZone) } : {}),
            ...(b.card && b.card.source ? { task: `${b.card.source.plugin}/${b.card.source.sourceId} ${b.card.source.taskId}` } : {}),
          });
      }
    }
    if (cards.length) out.cards = cards.slice(-ASK_LIMITS.headerCards);
    // §6.5: the CURRENT message's non-inlined files, then EARLIER attachments
    // newest first — inlined current files must not be double-listed, so the
    // earlier set excludes the whole current message, not just `listed` ids.
    const earlier = askListAttachments(threadId)
      .filter((a) => a.messageId != null && (!currentMessageId || a.messageId !== currentMessageId))   // uploads only: a show_files copy never takes a header slot
      .slice(-ASK_LIMITS.headerAttachments)
      .reverse()
      .map((a) => ({ id: a.id, name: a.name, bytes: a.bytes, kind: a.kind, mime: a.mime }));
    const atts = [...listedAttachments.map((a) => ({ id: a.id, name: a.name, bytes: a.bytes, kind: a.kind, mime: a.mime })), ...earlier];
    if (atts.length) out.attachments = atts.slice(0, ASK_LIMITS.headerAttachments);
  } catch { /* absent lines */ }
  return out;
}

/** R-F: whenever mock mode is on, EVERY ask spawn carries markers. The card is
 *  the mock propose_run INPUT, derived from page context so a seeded project/
 *  workspace validates and an empty context exercises the rejection notice. Chat flow C16: `planFirst` carries the
 *  two workflow ids "plan first" needs, picked by the catalog's marks (planningPair); the mock strips it from the card. */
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
