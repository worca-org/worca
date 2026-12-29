import process from 'node:process';
import { randomBytes } from 'node:crypto';
import { readPrState } from '../../src/core/runs/run-record.mjs';
import { findPipelineRowById } from '../../src/core/runs/run-rows.mjs';
import { readRunResultsForRow } from '../../src/core/runs/run-state.mjs';
import { listProjects } from '../../src/core/projects.mjs';
import {
  nightModeSettings, setNightModeToggle, awayPerPerson, nightModeToggleFor, nightModeHereSinceFor, setPersonNightModeToggle,
} from '../../src/core/settings.mjs';
import { resolveNightConfig } from '../../src/core/night/config.mjs';
import { getThread as askGetThread } from '../../src/core/ask/store.mjs';
import { PROJECT_KEY_RE as TM_PROJECT_KEY_RE } from '../../src/core/metrics/read.mjs';
import { currentBillTo, currentOwner } from '../../src/core/billing.mjs';
import { agentIdentity } from '../../src/core/agent-user.mjs';
import { terminalTargets } from '../../src/core/terminal/context.mjs';
import { TabToolError } from '../../src/core/tab-tools.mjs';
import { createAskToolServer } from '../../src/core/ask/mcp-stdio.mjs';
import { webMcpEnv as askWebMcpEnv } from '../../src/core/ask/spawn.mjs';
import { lockedChatEngine } from '../../src/core/model-env.mjs';
import { engineRefusalFor } from '../../src/shared/engine-switch.mjs';
import { createAwaySwitch } from '../../src/core/ask/away-deps.mjs';
import { createChatActionHost } from '../../src/core/ask/action-deps.mjs';
import { askActorFor } from '../../src/core/ask/receipt.mjs';
import { describeAwayMode } from '../../src/shared/away-mode/describe.mjs';
import { createSettingsRegistry, createWriteQueue } from '../../src/core/ask/settings-registry.mjs';
import { defaultSettingsRegistryDeps } from '../../src/core/ask/chat-action-deps.mjs';
import { chatScopeOf, targetInScope, scopeRefusalText, noProjectRunText } from '../../src/core/ask/scope.mjs';
import { currentBranch } from '../../src/core/worktree.mjs';
import { readWorkspace } from '../../src/core/workspaces.mjs';
import { defaultRunChangesDeps } from '../../src/core/ask/run-changes-deps.mjs';
import { projectKey, isNoProjectKey } from '../../src/core/store.mjs';
import { PROXY_AGENT_TEXT } from '../../src/core/proxy-host.mjs';
import { validateProxyChange, validateProxyFlagOn } from '../../src/core/ask/proxy-deps.mjs';
import { sendMapped } from '../routes/http.mjs';

export function createAskTools(ctx) {
async function askCommandTarget(threadId, { runId = null, member = null, projectKey = null } = {}) {
  const notFound = (msg) => Object.assign(new Error(msg), { code: 'NOT_FOUND' });
  if (runId) {
    const row = findPipelineRowById(runId);
    if (!row || row.archived_at) throw notFound('run not found');
    if (isNoProjectKey(row.project_key)) throw new Error(noProjectRunText(row.id));
    const t = terminalTargets(row, { isLive: ctx.isLiveRun });
    const m = member ? t.members.find((x) => x.projectKey === member) : (t.members.length === 1 ? t.members[0] : null);
    if (!m) throw new Error(member ? 'that project is not part of this run' : 'this run has several projects: pass member');
    if (!m.cwd) {
      throw new Error(m.state === 'needs-checkout'
        ? 'this finished run has no checkout yet: ask the user to open a terminal on it (or check it out in Actions), then try again'
        : (m.reason || 'this run has no folder'));
    }
    return { cwd: m.cwd, scope: 'run', label: `${row.title || row.id} · ${m.projectName}`, runId: row.id, member: m.projectKey,
      projectKey: m.projectKey, projectName: m.projectName, branch: m.branch, workspace: t.workspace, runLive: t.live,
      warning: m.warning || null, actionSnaps: ctx.activeActionSnaps(row.id) };
  }
  const scope = chatScopeOf(askGetThread(threadId)?.context);
  if (projectKey) {
    const members = scope && scope.workspaceId ? [...((await readWorkspace(scope.workspaceId))?.projectKeys || [])] : [];
    if (!targetInScope(scope, { projectKey }, members)) throw new Error(scopeRefusalText(scope, { projectKey }));
  }
  const key = projectKey || (scope && scope.projectKey) || null;
  if (!key) throw new Error(scope ? "name a runId, or the projectKey of a member of this chat's workspace" : scopeRefusalText(null));
  if (!TM_PROJECT_KEY_RE.test(key)) throw new Error(`no project ${key}`);
  const p = (await listProjects()).find((x) => x.key === key);
  if (!p) throw notFound(`no project ${key}`);
  const branch = await currentBranch(p.path);
  return { cwd: p.path, scope: 'project', label: branch ? `${p.name} · ${branch}` : p.name, projectKey: p.key, branch, warning: null };
}

const askCommandBridges = new Map();

function askCommandBridge({ threadId }) {
  if (!ctx.askCommandsEnabled()) return null;
  const token = randomBytes(24).toString('base64url');
  askCommandBridges.set(token, threadId);
  const port = ctx.server.address()?.port || ctx.PORT;
  return { url: `http://127.0.0.1:${port}/api/ask/commands`, token, dispose: () => askCommandBridges.delete(token) };
}
const askTabBridges = new Map();
function askTabBridge({ threadId }) {
  const design = ctx.askDesignHandoff(threadId), tabs = ctx.toolPanelOn(); if (!ctx.askTabsEnabled() || (!tabs && !design)) return null;
  const token = randomBytes(24).toString('base64url');
  askTabBridges.set(token, threadId);
  const port = ctx.server.address()?.port || ctx.PORT;
  return { url: `http://127.0.0.1:${port}/api/ask/tabs`, token, ...(tabs ? { tabs: true } : {}), ...(design ? { design: true } : {}), dispose: () => { askTabBridges.delete(token); ctx.tabTools.endTurn(token); } };
}
const tabFailure = (res, e) => sendMapped(res, e, e instanceof TabToolError || e?.name === 'CaptureError' ? 409 : 500, { code: e?.code || null });

const askAwaySwitch = createAwaySwitch({ liveRun: ctx.liveRunEntry, runs: ctx.runs, emitChanged: ctx.emitChanged });
const askAwaySwitchFor = (person) => (awayPerPerson() && person && person !== 'local')
  ? createAwaySwitch({
    liveRun: ctx.liveRunEntry, runs: ctx.runs, emitChanged: ctx.emitChanged,
    setToggle: async (v, o) => { if (!(await setPersonNightModeToggle(person, v, o))) await setNightModeToggle(v, o); },
    readToggle: () => nightModeToggleFor(person), readHereSince: () => nightModeHereSinceFor(person),
  })
  : askAwaySwitch;

const askSettingsQueue = createWriteQueue();
const askChatSettings = createSettingsRegistry({
  ...defaultSettingsRegistryDeps(),
  serial: askSettingsQueue,
  applyUser: (body) => ctx.applySettingsPatch(body),
  applyProject: (project, patch) => ctx.applyProjectSettingsPatch(project, patch),
});
const askChatActions = createChatActionHost({
  settings: askChatSettings,
  liveRun: (id) => ctx.liveRunEntry(id),
  findRow: (id) => findPipelineRowById(id),
  pauseRun: async (runId, by) => ctx.pauseRun(runId, by),
  resumeRun: async (pipelineId, opts) => {
    try { return await ctx.resumeRun(pipelineId, opts); } catch (err) {
      if (err && err.body && err.body.code === 'engine-refused') err.body = { ...err.body, error: engineRefusalFor(err.body.error, 'ui') };
      throw err;
    }
  },
  stopRun: (runId, by) => ctx.stopRun(runId, by),
  stopPausedPipeline: (pipelineId, by) => ctx.stopPausedPipeline(pipelineId, by),
  postDirection: (pipelineId, text, source) => ctx.postDirection(pipelineId, text, source),
  scheduleVerb: (verb, id, body, o) => ctx.scheduleVerb(verb, id, body, o),
  getSchedule: (id) => { const f = ctx.findScheduleItem(id); return f && f.kind === 'recurring' ? f.item : null; },
  awaySwitchFor: (person) => askAwaySwitchFor(person),
  awayStatusFor: (person) => askAwayStatusFor(person),
  prState: (id) => readPrState(id),
  prCardFacts: (row) => askPrCardFacts(row),
  serial: askSettingsQueue,
});

function askChatTurnDeps(turnReader) {
  return {
    awaySwitch: (req) => askChatActions.awaySwitch(req, { actor: turnReader || 'local', person: turnReader }),
    chatAction: (req, o = {}) => (req && req.kind === 'changes'
      ? ctx.askChangesAction(req, o.threadId || null)
      : askChatActions.apply(req, { actor: askActorFor(turnReader) })),
  };
}

function askAwayStatusFor(person) {
  const toggle = nightModeToggleFor(person);
  if (toggle !== 'auto') return toggle;
  const hereSince = nightModeHereSinceFor(person);
  if (hereSince == null) return 'auto';
  const { config } = resolveNightConfig({ user: nightModeSettings() || {} });
  return describeAwayMode({ config, toggle: 'auto', hereSince, now: Date.now() }).status === 'here-now' ? 'here' : 'auto';
}

async function askPrCardFacts(row) {
  const isWs = row.target === 'workspace';
  const parse = (v) => { try { const o = JSON.parse(v || 'null'); return o && typeof o === 'object' ? o : null; } catch { return null; } };
  const branch = isWs
    ? Object.values((parse(row.workspace_meta) || {}).branches || {}).find((b) => b && b.feature) || {}
    : parse(row.branch) || {};
  let summary = null;
  try {
    const res = await readRunResultsForRow(row);
    summary = res && res.summary && typeof res.summary === 'object' ? res.summary : null;
    const folder = isWs ? new Set(((parse(row.workspace_meta) || {}).projects || []).filter((p) => p && p.workMode === 'folder').map((p) => p.projectKey)) : null;
    const parts = summary && isWs && res.perProject && typeof res.perProject === 'object' ? Object.entries(res.perProject) : [];
    const shipped = parts.filter(([k, v]) => !folder.has(k) && !v?.carriedOver);
    if (shipped.length < parts.length) {
      summary = { filesNew: 0, filesChanged: 0, linesAdded: 0, linesRemoved: 0 };
      for (const [, v] of shipped) for (const f of Object.keys(summary)) summary[f] += Number(v?.summary?.[f]) || 0;
    }
  } catch { summary = null; }
  return {
    pipelineId: row.id,
    projectKey: isWs ? `workspaces/${row.workspace_key}` : row.project_key,
    ...(isWs && row.workspace_key ? { workspaceId: row.workspace_key } : {}),
    title: row.title || row.id,
    branch: branch.feature || null,
    ...(!isWs && branch.source ? { base: branch.source } : {}),
    ...(summary ? { filesChanged: (Number(summary.filesNew) || 0) + (Number(summary.filesChanged) || 0),
      additions: Number(summary.linesAdded) || 0, deletions: Number(summary.linesRemoved) || 0 } : {}),
  };
}

const askRelays = new Map();

function askAgentRelay({ threadId, reader, web = null, engine = 'claude', model = null, skillRoot = null, designRoots = null, widgets = false, turnOrigin = null, answered = false }) {
  const token = randomBytes(24).toString('base64url');
  const life = new AbortController();
  const entry = { out: [], billTo: currentBillTo(), owner: currentOwner() };
  const env = { ...process.env, WORCA_ASK_WIDGETS: widgets ? '1' : '', WORCA_ASK_TURN: '', WORCA_ASK_ANSWERED: '', ...askWebMcpEnv(web), ...(lockedChatEngine(engine) ? { WORCA_ASK_ENGINE: engine, ...(typeof model === 'string' && model ? { WORCA_ASK_MODEL: model } : {}), ...(skillRoot ? { WORCA_ASK_SKILL_ROOT: skillRoot } : {}), ...(designRoots ? { WORCA_ASK_DESIGN_ROOTS: JSON.stringify(designRoots) } : {}) } : {}) };
  entry.rpc = createAskToolServer({
    threadId, reader, signal: life.signal, env, turnOrigin, answered, write: (s) => { entry.out.push(s); },
    extraDeps: {
      readLiveDiff: async (row) => {
        const live = ctx.liveRunEntry(row && row.id);
        if (!live || !live.orch || typeof live.orch.liveDiff !== 'function') return null;
        const out = await ctx.liveDiffOf(live).catch(() => null);
        return out && typeof out.patch === 'string' ? out.patch : null;
      },
      readLiveNight: (id) => {
        const live = ctx.liveRunEntry(id);
        if (!live || !live.orch) return null;
        const dir = live.projectDir || null;
        return { status: live.orch.state?.status ?? live.status ?? null, night: live.orch.state?.night || null, waiting: live.orch.pendingQuestion != null,
          projectDir: dir, projectKey: dir ? projectKey(dir) : null };
      },
      ...defaultRunChangesDeps({ threadId }),
      proxy: relayProxyDeps(),
    },
  });
  askRelays.set(token, entry);
  const port = ctx.server.address()?.port || ctx.PORT;
  return { url: `http://127.0.0.1:${port}/api/ask/relay`, token, dispose: () => { life.abort(); askRelays.delete(token); } };
}

const askProxyBridges = new Map();
function askProxyBridge({ threadId }) {
  if (agentIdentity()) return null;
  const token = randomBytes(24).toString('base64url');
  askProxyBridges.set(token, threadId);
  const port = ctx.server.address()?.port || ctx.PORT;
  return { url: `http://127.0.0.1:${port}/api/ask/proxy`, token, dispose: () => askProxyBridges.delete(token) };
}

const relayProxyDeps = () => ({
  status: async () => ctx.proxyHost.chatStatus(),
  test: null,
  testOff: PROXY_AGENT_TEXT, liveRun: (id) => ctx.liveRunEntry(id),
  validateChange: validateProxyChange,
  validateFlagOn: validateProxyFlagOn,
});

const askJobs = new Map();

return {
  askCommandTarget, askCommandBridges, askCommandBridge, askTabBridges, askTabBridge, tabFailure, askChatSettings, askChatActions, askChatTurnDeps,
  askRelays, askAgentRelay, askProxyBridges, askProxyBridge, askJobs,
};
}
