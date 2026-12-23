// ui/server/ask-tools.mjs — what a chat turn's tools reach in this process: the relay of an agent user's MCP child, the
// bridges to the terminal, the tabs and the network proxy, the settings a chat may change, and its Away switch.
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
/** The folder an Ask command runs in: a run member's terminal target, or
 *  a project's folder only inside the chat scope (P4): the named member of its workspace, else the chat's project.
 *  The person routes' logic without their `res`; no folder ever comes from the model. */
async function askCommandTarget(threadId, { runId = null, member = null, projectKey = null } = {}) {
  const notFound = (msg) => Object.assign(new Error(msg), { code: 'NOT_FOUND' });
  if (runId) {
    const row = findPipelineRowById(runId);
    if (!row || row.archived_at) throw notFound('run not found');
    if (isNoProjectKey(row.project_key)) throw new Error(noProjectRunText(row.id));   // SEAMS S35: no folder to give a shell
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

// The command bridge (classic mode only: relay mode is agent isolation, where agent mode is off).
const askCommandBridges = new Map();   // token -> threadId (one per turn, dropped when the turn ends)

function askCommandBridge({ threadId }) {
  if (!ctx.askCommandsEnabled()) return null;                    // hosted rule + agent isolation: no commands
  const token = randomBytes(24).toString('base64url');
  askCommandBridges.set(token, threadId);
  const port = ctx.server.address()?.port || ctx.PORT;
  return { url: `http://127.0.0.1:${port}/api/ask/commands`, token, dispose: () => askCommandBridges.delete(token) };
}
const askTabBridges = new Map();   // token -> threadId (one per turn, dropped when the turn ends)
function askTabBridge({ threadId }) {
  const design = ctx.askDesignHandoff(threadId), tabs = ctx.toolPanelOn(); if (!ctx.askTabsEnabled() || (!tabs && !design)) return null;
  const token = randomBytes(24).toString('base64url');
  askTabBridges.set(token, threadId);
  const port = ctx.server.address()?.port || ctx.PORT;
  return { url: `http://127.0.0.1:${port}/api/ask/tabs`, token, ...(tabs ? { tabs: true } : {}), ...(design ? { design: true } : {}), dispose: () => { askTabBridges.delete(token); ctx.tabTools.endTurn(token); } };
}
const tabFailure = (res, e) => sendMapped(res, e, e instanceof TabToolError || e?.name === 'CaptureError' ? 409 : 500, { code: e?.code || null });

// ── Ask Worca tool relay (agent users, agent-pool.mjs) ───────────────────────────────
// When agents run under their own users, a chat's claude runs as the person's agent user,
// which cannot read worca's database. Its MCP child then only relays each JSON-RPC line
// here; the worca tools run in this process (createAskToolServer), in the chat owner's
// billing context. One token per turn, loopback callers only, dropped when the turn ends.
// set_away_now / set_run_away_mode: the parent's half, over the settings and THIS process's live runs.
const askAwaySwitch = createAwaySwitch({ liveRun: ctx.liveRunEntry, runs: ctx.runs, emitChanged: ctx.emitChanged });
// B4: Ask's "I'm away" sets the asking person's own switch when per-person Away mode is on.
const askAwaySwitchFor = (person) => (awayPerPerson() && person && person !== 'local')
  ? createAwaySwitch({
    liveRun: ctx.liveRunEntry, runs: ctx.runs, emitChanged: ctx.emitChanged,
    setToggle: async (v, o) => { if (!(await setPersonNightModeToggle(person, v, o))) await setNightModeToggle(v, o); },
    readToggle: () => nightModeToggleFor(person), readHereSince: () => nightModeHereSinceFor(person),
  })
  : askAwaySwitch;

// worca Chat P2 (U1, U4, R6–R10): the settings the chat may change, and the parent's half of its act-then-undo
// tools — the same in-process functions the HTTP routes call (applySettingsPatch, applyProjectSettingsPatch,
// pauseRun, resumeRun, stopRun, stopPausedPipeline, postDirection, scheduleVerb, the Away switch). Never a loopback.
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
  // POST /api/resume's wording for an engine refusal (the run's own text names a CLI flag).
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

/** One turn's chat-action deps (startAskTurn): set_away_now / set_run_away_mode — the parent applies what the MCP child
 *  validated and hands back a revertible receipt when the status changed, on the asking person's own switch — and
 *  change_setting, pause_run, resume_run, propose_stop_run, send_direction, propose_pull_request plus the receipts of
 *  pause_schedule / resume_schedule, recorded as "<person> via worca chat". Named so a test pins the actor and person. */
function askChatTurnDeps(turnReader) {
  return {
    awaySwitch: (req) => askChatActions.awaySwitch(req, { actor: turnReader || 'local', person: turnReader }),
    // propose_changes needs the thread (what it follows); every other kind is the chat action host's.
    chatAction: (req, o = {}) => (req && req.kind === 'changes'
      ? ctx.askChangesAction(req, o.threadId || null)
      : askChatActions.apply(req, { actor: askActorFor(turnReader) })),
  };
}

/** The Away status a receipt shows for this person: the stored switch, or 'here' while an "I'm back" still counts.
 *  'here' is an input, not a stored status: "I'm back" = auto with hereSince set (settings.mjs setNightModeToggle), and
 *  hereSince stays stored after its away stretch ends — it counts only inside the stretch it was said in (describe.mjs
 *  'here-now'), so a stale one reads as 'auto'. */
function askAwayStatusFor(person) {
  const toggle = nightModeToggleFor(person);
  if (toggle !== 'auto') return toggle;
  const hereSince = nightModeHereSinceFor(person);
  if (hereSince == null) return 'auto';
  const { config } = resolveNightConfig({ user: nightModeSettings() || {} });
  return describeAwayMode({ config, toggle: 'auto', hereSince, now: Date.now() }).status === 'here-now' ? 'here' : 'auto';
}

/** The pull-request card's facts (CONTRACT §4) for a finished run's row: the branches, and the results summary's
 *  file and line counts when the run saved one (the numbers the Ship it dialog shows). path.join: Windows-safe. */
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
    // Only what is on a branch ships in a pull request. A Folder member's changes wait for Apply (P5), and the numbers kept
    // for a project whose checkout was lost (`carriedOver`) are of work no branch has.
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

const askRelays = new Map();   // token -> { rpc, out, billTo, owner }

function askAgentRelay({ threadId, reader, web = null, engine = 'claude', model = null, skillRoot = null, designRoots = null, widgets = false, turnOrigin = null }) {
  const token = randomBytes(24).toString('base64url');
  const life = new AbortController();
  const entry = { out: [], billTo: currentBillTo(), owner: currentOwner() };
  // The tools run here, so this turn's web access rides a private env copy (never process.env itself);
  // the search key is read from worca's own environment, where it was set.
  // A locked-down turn's set skills (#635) and a Design chat's design (L8.10): more read roots for this relay (turn) only.
  // The widget tools (plan 01 C8): this turn's switch; its origin is the argument, never the server's env.
  const env = { ...process.env, WORCA_ASK_WIDGETS: widgets ? '1' : '', WORCA_ASK_TURN: '', ...askWebMcpEnv(web), ...(lockedChatEngine(engine) ? { WORCA_ASK_ENGINE: engine, ...(typeof model === 'string' && model ? { WORCA_ASK_MODEL: model } : {}), ...(skillRoot ? { WORCA_ASK_SKILL_ROOT: skillRoot } : {}), ...(designRoots ? { WORCA_ASK_DESIGN_ROOTS: JSON.stringify(designRoots) } : {}) } : {}) };
  entry.rpc = createAskToolServer({
    threadId, reader, signal: life.signal, env, turnOrigin, write: (s) => { entry.out.push(s); },
    // The tools run in THIS process, which holds the live runs: get_run_diff can read a run
    // still in flight (its worktree against the pre-run checkpoint) before any patch is saved.
    extraDeps: {
      readLiveDiff: async (row) => {
        const live = ctx.liveRunEntry(row && row.id);
        if (!live || !live.orch || typeof live.orch.liveDiff !== 'function') return null;
        const out = await ctx.liveDiffOf(live).catch(() => null);
        return out && typeof out.patch === 'string' ? out.patch : null;
      },
      // Away mode on a live run (get_away_mode): its switch, mark and open question live only here.
      readLiveNight: (id) => {
        const live = ctx.liveRunEntry(id);
        if (!live || !live.orch) return null;
        const dir = live.projectDir || null;
        return { status: live.orch.state?.status ?? live.status ?? null, night: live.orch.state?.night || null, waiting: live.orch.pendingQuestion != null,
          projectDir: dir, projectKey: dir ? projectKey(dir) : null };
      },
      // Ask for changes on a plain run (plan 08, D18): propose_changes, when the thread follows a run.
      ...defaultRunChangesDeps({ threadId }),
      // Corporate proxy: read in-process; Test is refused under agent isolation (relayProxyDeps).
      proxy: relayProxyDeps(),
    },
  });
  askRelays.set(token, entry);
  const port = ctx.server.address()?.port || ctx.PORT;
  return { url: `http://127.0.0.1:${port}/api/ask/relay`, token, dispose: () => { life.abort(); askRelays.delete(token); } };
}

// The chat's proxy bridge (src/core/ask/proxy-deps.mjs): classic mode only — relay mode is agent isolation, which
// passes in-process deps (askAgentRelay) and refuses Test. One token per turn, dropped when the turn ends.
const askProxyBridges = new Map();   // token -> threadId
function askProxyBridge({ threadId }) {
  if (agentIdentity()) return null;
  const token = randomBytes(24).toString('base64url');
  askProxyBridges.set(token, threadId);
  const port = ctx.server.address()?.port || ctx.PORT;
  return { url: `http://127.0.0.1:${port}/api/ask/proxy`, token, dispose: () => askProxyBridges.delete(token) };
}

/** Relay mode (agent isolation): the proxy tools run here; reading is allowed (GET /api/proxy/status is not agent-refused), Test is not. */
const relayProxyDeps = () => ({
  status: async () => ctx.proxyHost.chatStatus(),
  test: null,
  testOff: PROXY_AGENT_TEXT, liveRun: (id) => ctx.liveRunEntry(id),   // get_run's sandbox state (security-deps.mjs runExecEnvOf)
  validateChange: validateProxyChange,
  validateFlagOn: validateProxyFlagOn,
});

// ---------------------------------------------------------------------------
// Ask Worca (ask-worca-design.md §8). askJobs is SEPARATE from the runs Map —
// the client's Running badge counts runs entries, and a thread id is the
// subscription key (§8.3). No store/home access at import time (the chatCtx
// rule): the Maps are bare and every store call lives inside a handler or
// bootMaintenance.
// ---------------------------------------------------------------------------
const askJobs = new Map();      // threadId -> {turn, messageId, userMessageId, events, seq, status, startedAt, graceTimer}

return {
  askCommandTarget, askCommandBridges, askCommandBridge, askTabBridges, askTabBridge, tabFailure, askChatSettings, askChatActions, askChatTurnDeps,
  askRelays, askAgentRelay, askProxyBridges, askProxyBridge, askJobs,
};
}
