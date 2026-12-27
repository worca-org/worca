import { EventEmitter } from 'node:events';
import { join, dirname, resolve as pathResolve } from 'node:path';
import { mkdir, writeFile, unlink, rm, readdir, lstat } from 'node:fs/promises';
import { constants as fsConstants } from 'node:fs';

import { runClaude } from '../claude-runner.mjs';
import { CLAUDE_SIGNED_OUT_CODE } from '../preflight.mjs';
import { failedBecauseSignedOut } from '../claude-auth.mjs';
import { resolveModelEnv, resolveModelCost, estimateCost, isPriceableUsage, liveCostRates as defaultLiveCostRates } from '../config.mjs';
import { worcaHome, listProjects, displayPath } from '../projects.mjs';
import { gitAvailable } from '../git-available.mjs';
import { generateTitle } from '../title.mjs';
import { cleanText } from '../../shared/graph/assemble.mjs';
import { MCP_TOOL_NAME_400_RE, MCP_TOOL_NAME_TOO_LONG } from '../../shared/mcp-tool-name.mjs';
import { createRedactor } from '../redact.mjs';
import { removeFolderTree } from '../real-folder.mjs';
import { redactAskText } from './redact.mjs';
import { createTurnReducer, sessionCostDelta, sessionCostSeen } from './events.mjs';
import { buildAskSpawnOptions, buildMcpConfig, ASK_MCP_SERVER_PATH } from './spawn.mjs';
import { refreshAskMemoryMount } from './memory-deps.mjs';
import { createUsageTally, noteOfReadMemory, recordMemoryUsage } from '../memory-usage.mjs';
import { materializeSkillMount } from '../skills-registry/mount.mjs';
import { SIDELOAD_REFUSAL_RE as SIDELOAD_REFUSED_RE } from '../skills-registry/host.mjs';
import { renderSkillsSection, renderCodexSkillsSection, codexSkillNames, codexMemoryLine } from './prompt.mjs';
import { validateProposal, proposalClaudeAuth } from './proposal.mjs';
import { createProposalChecker, replacesRefused, PROPOSAL_TOOLS } from './proposal-check.mjs';
import { validateRunSequence } from './sequence-proposal.mjs';
import { validateQuestion } from './question-card.mjs';
import { validateMetricsChange } from './metrics-deps.mjs';
import { validateAwayChange } from './away-deps.mjs';
import { validatePolicyChange } from './policy-deps.mjs';
import { validateModelChange } from './model-deps.mjs';
import { validateCloneProposal } from './clone-deps.mjs';
import { validateProjectProposal } from './project-deps.mjs';
import { validateWorkspaceChange } from './workspace-deps.mjs';
import { validateActionsChange } from './actions-deps.mjs';
import { validateMcpChange } from './mcp-deps.mjs';
import { scrub } from './mcp-proposal.mjs';
import { PROPOSAL_KINDS } from './proposal-kinds.mjs';
import { PROPOSAL_PINS } from './tool-deps.mjs';
import { validateProxyChange, validateProxyFlagOn } from './proxy-deps.mjs';
import { validateEnvProposal } from './env-proposal.mjs';
import { scriptApprovalCard } from './script-approval.mjs';
import { defaultScriptDeps } from './script-deps.mjs';
import { claimFileForAgent } from '../agent-user.mjs';
import { agentIdentityFor } from '../agent-pool.mjs';
import { currentOwner } from '../billing.mjs';
import { createWebValidator } from './web-proposal.mjs';
import { validateScheduleChange } from './schedule-deps.mjs';
import { lookupTask } from './source-deps.mjs';
import { readWorkspace } from '../workspaces.mjs';
import { scopeRefusalText, targetInScope, validateScopeSwitch, scopeCardKeys } from './scope.mjs';
import { effectiveTimeZone } from './schedule-spec.mjs';
import { scheduleDefaults, chatPrefs } from '../settings.mjs';
import { ASK_ENGINES } from '../model-env.mjs';
import { engineLabel } from '../../shared/engine-switch.mjs';
import { chatLine } from '../../shared/cli-finding.mjs';
import { cliChecksApply, checkAddress, checkCli, withCommandNames } from '../cli-check.mjs';
import { remoteModeOf } from '../remote-access.mjs';
import { shellCheckApplies, testShellFile, shellFinding, shellTestEnv } from '../shell-file-check.mjs';
import { ENDED_SET } from '../../shared/run-status.mjs';
import { revalidateWorkflowProposal } from './workflow-deps.mjs';
import { SURFACES, onSurfaceResult } from './surfaces.mjs';
import { scriptNodesForThread } from './composer-deps.mjs';
import { askLimits, ASK_LIMITS } from './limits.mjs';
import { chatDescriptor, chatEngineGate } from '../engines/chat.mjs';
import { VANISHED_RE } from '../engines/session-errors.mjs';
import { chatModelRates } from './chat-price.mjs';
import { RUN_EVENT_NOT_APPLIED, RUN_EVENT_PARENT_REFUSED, capTurnLimits } from './run-events.mjs';
import { resolveJobModel } from '../model-roles.mjs';
import { mentionedRefs } from './contexts.mjs';
import { toolReadsOutside, runReaderIds } from '../../shared/chat-run-start.mjs';
import { runFromOutside } from './outside-runs.mjs';
import {
  newAskId, finishMessage, setMessageBlocks, getMessage, addThreadTotals, addThreadContexts, getThread, updateThread, setThreadTitle, listAttachments, getAttachment, listMessages, ASK_ID_RE, claimThreadDir,
  findCard, updateCardBlock, markReadOutside,
} from './store.mjs';
import { budgetStatus, recordAskCostDelta } from '../cost-budget.mjs';
import { generateSuggestion, suggestionModel, claimSuggestion, releaseSuggestion, cancelSuggestion, SUGGESTION_TIMEOUT_MS } from './suggest.mjs';
import { setPendingCardComments, clearPendingCardComments } from '../diff-comments.mjs';
import { recordClaudeLimit } from '../usage-limits.mjs';

export function createAskTurn(opts) { return new AskTurn(opts); }

export function openTurnBridges(d, { threadId, agentMode, relayArgs }) {
  const opened = [];
  const open = (opener, args = {}) => {
    const bridge = opener ? opener({ threadId, ...args }) : null;
    if (bridge) opened.push(bridge);
    return bridge;
  };
  const disposeAll = () => { for (const bridge of opened.splice(0)) { try { bridge.dispose(); } catch {} } };
  try {
    const relay = open(d.agentRelay, relayArgs);
    if (relay) return { relay, commands: null, proxyBridge: null, tabsBridge: null, disposeAll };
    return { relay, commands: open(agentMode ? d.commandBridge : null), proxyBridge: open(d.proxyBridge), tabsBridge: open(d.tabsBridge), disposeAll };
  } catch (err) {
    disposeAll();
    throw err;
  }
}

const turnMcpSpec = (turn, more) => ({
  threadId: turn.threadId, reader: turn.reader, web: turn.web, engine: turn.engine, model: turn.model, widgets: turn.widgets, turnOrigin: turn.turnOrigin,
  extraServers: turn.mcp ? turn.mcp.servers : null,
  relay: turn.relay, commands: turn.commands, proxy: turn.proxyBridge, tabs: turn.tabsBridge,
  ...more,
});

const SUB_ACTION_WORDS = Object.freeze({ change_setting: 'change a setting', pause_run: 'pause a run', resume_run: 'resume a run',
  propose_stop_run: 'stop a run', send_direction: 'send a direction to a run', propose_pull_request: 'create a PR',
  propose_changes: 'propose changes' });

const childAccepted = (text, isError) => {
  if (isError) return false;
  try { return JSON.parse(text)?.ok === true; } catch { return false; }
};
const ENVIRONMENT_KIND = PROPOSAL_KINDS.find((kind) => kind.type === 'environment');

const ERROR_DETAIL_MAX = 2000;
export const CODEX_NOT_READY_CODE = chatDescriptor('codex').notReady.code;
export const CODEX_SETUP_DOCS_URL = chatDescriptor('codex').notReady.docsUrl;
export const CODEX_MCP_NOTE = 'Your MCP servers are available in Claude chats';
export const CODEX_SHELL_TRIPPED_MESSAGE = chatDescriptor('codex').shellTrippedMessage;
export const codexToolTrippedMessage = (what, engine = 'codex') => `${engineLabel(engine)} used ${what}, which a chat must not have; worca stopped the turn.`;
export const COPILOT_NOT_READY_CODE = chatDescriptor('copilot').notReady.code;
export const COPILOT_SETUP_DOCS_URL = chatDescriptor('copilot').notReady.docsUrl;
const ENGINE_DEP_RE = /^[a-z]+(?:Preflight|AskSupport|Lockdown|ModelPriced|SelfTest)$/;
const engineDeps = (deps) => Object.fromEntries(Object.entries(deps).filter(([k, v]) => ENGINE_DEP_RE.test(k) && typeof v === 'function'));
const askSlotOf = (engine) => resolveJobModel('chat', { engine });

const MCP_UNAVAILABLE = Object.freeze({
  failed: 'failed', 'needs-auth': 'needs-auth',
  disabled: 'disabled by your Claude Code settings', absent: 'blocked by managed MCP policy',
});

const SKILLS_REFUSED_NOTICE = 'skills from sets not loaded (Claude Code refuses --plugin-dir here)';
const SKILLS_MOUNT_FAILED_NOTICE = 'skills from sets not loaded (they could not be copied for this turn)';
const URL_TOKEN_RE = /[a-z][\w+.-]*:\/\/\S+/gi;
const PATH_TOKEN_RE = /(?:[A-Za-z]:)?(?:[\\/][\w.@~-]+)*[\\/]([\w.@-]+)/g;
const MESSAGE_FOLDER_RE = /^askm_[0-9a-f]{8}$/;

export function humanErrorText(errorClass) {
  switch (errorClass) {
    case 'model': return "This model isn't available in your environment. Claude Code couldn't use it. Try another model, or add your custom model under Models › Catalogue (Expert mode).";
    case 'auth': return 'Authentication failed; check the credentials behind this model.';
    case 'usage_limit': return 'A usage limit was reached; wait for it to reset.';
    case 'rate_limit': return 'The endpoint is rate-limiting; try again shortly.';
    case 'quota': return 'A quota/billing problem was reported; check the account behind this model.';
    case 'network': return 'The endpoint was unreachable; check your connection and retry.';
    case 'cli': return "The CLI can't run.";
    default: return null;
  }
}

class AskTurn extends EventEmitter {
  constructor({
    threadId, assistantMessageId, userMessageId,
    prompt, systemPrompt, restoredPrompt = '',
    model, effort, resumeSessionId = null,
    firstTurn = false, firstText = '', deterministicTitle = null,
    mock = null, attachmentNames = {},
    pinnedScope = undefined,
    memoryProject = null,
    timeZone = null,
    reader = null,
    web = null,
    mcp = null,
    engine = 'claude', images = [], mcpCodexNote = false, imageNote = null,
    skills = null,
    agentMode = true,
    composer = null,
    design = false,
    designRoots = null,
    suggest = false,
    widgets = false,
    turnOrigin = null,
    limitsCap = null,
    deps = {},
  } = {}) {
    super();
    if (engine && !ASK_ENGINES.includes(engine)) throw new Error(`Chat on ${engineLabel(engine)} is unavailable`);
    this.threadId = threadId;
    this.engine = ASK_ENGINES.includes(engine) ? engine : 'claude';
    this.lockedDown = this.engine !== 'claude';
    this.chat = this.lockedDown ? chatDescriptor(this.engine) : null;
    this.images = Array.isArray(images) ? images.filter((p) => typeof p === 'string' && p) : [];
    this.mcpCodexNote = this.lockedDown && mcpCodexNote === true;
    this.imageNote = typeof imageNote === 'string' && imageNote ? imageNote : null;
    this._cap = null;
    this._toolCalls = 0;
    this._spentUsd = 0;
    this.skills = skills && (this.lockedDown || !skills.blocked) && Array.isArray(skills.plugins) && skills.plugins.length ? skills : null;
    this.skillMount = null;
    this.skillNames = [];
    this._promptWithoutSkills = null;
    this._skillBase = null;
    this._skillsNotices = [];
    this.mcp = mcp && Array.isArray(mcp.copies) && mcp.copies.length ? mcp : null;
    this._mcpNoted = new Set();
    this._worktreeMutated = false;
    this._mcpRedact = this.mcp && this.mcp.secretValues.length
      ? ((r) => (s) => r.text(redactAskText(s)))(createRedactor(this.mcp.secretValues))
      : null;
    this.reader = typeof reader === 'string' && reader ? reader : null;
    this.web = web && web.enabled === true ? web : null;
    this.agentMode = agentMode !== false;
    this.composer = composer && typeof composer === 'object' ? { sessionId: composer.sessionId || null, docToken: composer.docToken || null } : null;
    this.suggest = suggest === true;
    this.design = design === true;
    this.designRoots = designRoots && typeof designRoots === 'object' && !Array.isArray(designRoots) ? designRoots : null;
    this.surfaceLocked = SURFACES.some((s) => s.locks && !!this[s.id]);
    this.widgets = widgets === true;
    this.turnOrigin = typeof turnOrigin === 'string' && turnOrigin ? turnOrigin : null;
    this.limitsCap = limitsCap && typeof limitsCap === 'object' ? limitsCap : null;
    this.suggestionPromise = Promise.resolve();
    this._replyText = '';
    this.commands = null;
    this.proxyBridge = null;
    this.tabsBridge = null;
    this.assistantMessageId = assistantMessageId;
    this.userMessageId = userMessageId;
    this.prompt = prompt;
    this.systemPrompt = systemPrompt;
    this.restoredPrompt = restoredPrompt;
    this.model = model;
    this.effort = effort;
    this.resumeSessionId = resumeSessionId || null;
    this.firstTurn = !!firstTurn;
    this.firstText = firstText;
    this.deterministicTitle = deterministicTitle ?? null;
    this.mock = mock || null;
    this.attachmentNames = attachmentNames || {};
    this.pinnedScope = pinnedScope && typeof pinnedScope === 'object' ? pinnedScope : null;
    this.scopeGated = pinnedScope !== undefined;
    this.timeZone = effectiveTimeZone(timeZone);
    this.memoryProject = memoryProject && typeof memoryProject === 'object' ? memoryProject : null;
    this.memoryDir = null;
    this._memoryReads = createUsageTally();
    this._wfCards = new Map();
    this._tracked = new Set();
    this.extraCostUsd = 0;
    this.deps = {
      runClaudeImpl: deps.runClaudeImpl ?? runClaude,
      failedBecauseSignedOut: deps.failedBecauseSignedOut ?? failedBecauseSignedOut,
      ...engineDeps(deps),
      askSlot: deps.askSlot ?? askSlotOf,
      memoryMount: deps.memoryMount ?? refreshAskMemoryMount,
      materializeSkillMount: deps.materializeSkillMount ?? materializeSkillMount,
      removeSkillMount: deps.removeSkillMount ?? ((base) => removeFolderTree(join((deps.worcaHome ?? worcaHome)(), 'ask'), base)),
      store: {
        finishMessage, setMessageBlocks, getMessage, addThreadTotals, addThreadContexts, getThread, updateThread, setThreadTitle, listAttachments, getAttachment,
        findCard, updateCardBlock,
        ...(deps.store || {}),
      },
      claudeAuthState: deps.claudeAuthState ?? proposalClaudeAuth,
      validateProposal: deps.validateProposal ?? validateProposal,
      validateRunSequence: deps.validateRunSequence ?? validateRunSequence,
      startVerdict: deps.startVerdict ?? null,
      autoStart: deps.autoStart ?? null,
      markReadOutside: deps.markReadOutside ?? markReadOutside,
      runFromOutside: deps.runFromOutside ?? runFromOutside,
      workspaceMemberKeys: deps.workspaceMemberKeys ?? (async (id) => [...((await readWorkspace(id))?.projectKeys || [])]),
      revalidateWorkflow: deps.revalidateWorkflow ?? revalidateWorkflowProposal,
      validateMetricsChange: deps.validateMetricsChange ?? validateMetricsChange,
      validateAwayChange: deps.validateAwayChange ?? validateAwayChange,
      validateProxyChange: deps.validateProxyChange ?? validateProxyChange,
      validateEnvProposal: deps.validateEnvProposal ?? validateEnvProposal,
      validateProxyFlagOn: deps.validateProxyFlagOn ?? validateProxyFlagOn,
      validatePolicyChange: deps.validatePolicyChange ?? validatePolicyChange,
      validateScheduleChange: deps.validateScheduleChange ?? validateScheduleChange,
      validateModelChange: deps.validateModelChange ?? validateModelChange,
      validateCloneProposal: deps.validateCloneProposal ?? validateCloneProposal,
      validateProjectProposal: deps.validateProjectProposal ?? validateProjectProposal,
      validateWorkspaceChange: deps.validateWorkspaceChange ?? validateWorkspaceChange,
      validateActionsChange: deps.validateActionsChange ?? validateActionsChange,
      validateMcpChange: deps.validateMcpChange ?? validateMcpChange,
      claimAgentFile: deps.claimAgentFile ?? ((file) => claimFileForAgent(file, agentIdentityFor(currentOwner()))),
      claimThreadDir: deps.claimThreadDir ?? ((threadId) => claimThreadDir(threadId)),
      readScript: deps.readScript ?? ((key) => defaultScriptDeps({ threadId: this.threadId }).scripts.read(key)),
      validateWebProposal: deps.validateWebProposal ?? ((input) => createWebValidator({
        allowed: () => (this.web ? this.web.allowedDomains : []), teamCap: () => (this.web ? this.web.teamCap ?? null : null) })(input)),
      validateScopeSwitch: deps.validateScopeSwitch ?? (async (input, { scope, threadId }) => validateScopeSwitch(input, { scope, projects: (await listProjects()).map((p) => ({ ...p, displayPath: displayPath(p.path) })), asked: scopeCardKeys(listMessages(threadId)) })),
      scheduleDefaults: deps.scheduleDefaults ?? scheduleDefaults,
      lookupTask: deps.lookupTask === undefined ? lookupTask : deps.lookupTask,
      trackRun: deps.trackRun ?? null,
      awaySwitch: deps.awaySwitch ?? null,
      chatAction: deps.chatAction ?? null,
      designAction: deps.designAction ?? null,
      resolveMentions: deps.resolveMentions ?? null,
      generateTitle: deps.generateTitle ?? generateTitle,
      generateSuggestion: deps.generateSuggestion ?? generateSuggestion,
      summariseCommand: deps.summariseCommand ?? null,
      suggestionModel: deps.suggestionModel ?? suggestionModel,
      suggestionsEnabled: deps.suggestionsEnabled ?? (() => chatPrefs().suggestions !== false),
      budgetStatus: deps.budgetStatus ?? budgetStatus,
      claimSuggestion: deps.claimSuggestion ?? claimSuggestion,
      releaseSuggestion: deps.releaseSuggestion ?? releaseSuggestion,
      cancelSuggestion: deps.cancelSuggestion ?? cancelSuggestion,
      askLimits: deps.askLimits ?? askLimits,
      limits: deps.limits ?? ASK_LIMITS,
      resolveModelEnv: deps.resolveModelEnv ?? resolveModelEnv,
      resolveModelCost: deps.resolveModelCost ?? resolveModelCost,
      chatModelRates: deps.chatModelRates ?? chatModelRates,
      worcaHome: deps.worcaHome ?? worcaHome,
      buildMcpConfig: deps.buildMcpConfig ?? buildMcpConfig,
      gitAvailable: deps.gitAvailable ?? gitAvailable,
      agentRelay: deps.agentRelay ?? null,
      commandBridge: deps.commandBridge ?? null,
      proxyBridge: deps.proxyBridge ?? null,
      tabsBridge: deps.tabsBridge ?? null,
      serverPath: deps.serverPath ?? ASK_MCP_SERVER_PATH,
      newAskId: deps.newAskId ?? newAskId,
      scriptNodesForThread: deps.scriptNodesForThread ?? scriptNodesForThread,
      setPendingCardComments: deps.setPendingCardComments ?? setPendingCardComments,
      clearPendingCardComments: deps.clearPendingCardComments ?? clearPendingCardComments,
      recordAskCost: deps.recordAskCost ?? recordAskCostDelta,
      now: deps.now ?? Date.now,
      setTimeout: deps.setTimeout ?? ((fn, ms) => { const t = setTimeout(fn, ms); t.unref?.(); return t; }),
      clearTimeout: deps.clearTimeout ?? ((t) => clearTimeout(t)),
      fs: deps.fs ?? { mkdir, writeFile, unlink },
      onFrame: deps.onFrame ?? (() => {}),
      onOutOfTurn: deps.onOutOfTurn ?? (() => {}),
      shellFileTest: deps.shellFileTest ?? null,
      checkAddress: deps.checkAddress ?? null,
      cliCheck: deps.cliCheck ?? null,
      onCommentMutation: deps.onCommentMutation ?? (() => {}),
      onWorktreeMutation: deps.onWorktreeMutation ?? (() => {}),
      mcpJoinNotice: deps.mcpJoinNotice ?? null,
      mcpJoinNoticeMs: deps.mcpJoinNoticeMs ?? 5000,
      onMemoryMutation: deps.onMemoryMutation ?? (() => {}),
      recordMemoryUsage: deps.recordMemoryUsage ?? recordMemoryUsage,
      onScriptMutation: deps.onScriptMutation ?? (() => {}),
      onWidgetMutation: deps.onWidgetMutation ?? (() => {}),
      onScheduleMutation: deps.onScheduleMutation ?? (() => {}),
      liveCostRates: deps.liveCostRates ?? defaultLiveCostRates,
    };
    this.abort = new AbortController();
    this.status = 'created';
    this.timedOut = false;
    this.stopping = false;
    this.reducer = null;
    this.sessionId = this.resumeSessionId;
    this.scratchDir = null;
    this.titlePromise = Promise.resolve();
    this._titleKicked = false;
    this._completed = false;
    this._sealed = false;
    this._readOutside = false;
    this._startTries = 0;
  }

  stop() {
    if (ENDED_SET.has(this.status)) return;
    this.stopping = true;
    try { this.abort.abort(); } catch {}
  }

  _frame(frame) {
    try { this.deps.onFrame(frame); } catch {}
  }

  _emit(event, payload) {
    if (event === 'error' && this.listenerCount('error') === 0) return;
    try { this.emit(event, payload); } catch {}
  }

  _persistBlocks() {
    if (this._completed) return;
    try { this.deps.store.setMessageBlocks(this.assistantMessageId, this.reducer.snapshot().blocks); }
    catch {}
  }

  async _onProposal(input, childOk = null, tool = 'propose_run') {
    const d = this.deps;
    const name = PROPOSAL_TOOLS.includes(tool) ? tool : 'propose_run';
    const cardId = d.newAskId('card');
    const raw = input && typeof input === 'object' ? input : {};
    const checker = createProposalChecker({
      validate: { propose_run: d.validateProposal, propose_run_sequence: d.validateRunSequence }, workspaceMemberKeys: d.workspaceMemberKeys,
      listAttachments: d.store.listAttachments, scheduleDefaults: d.scheduleDefaults, lookupTask: d.lookupTask, now: d.now,
      getThread: d.store.getThread, findCard: d.store.findCard,
    });
    let r;
    try {
      r = await checker.checkThreadProposal({ threadId: this.threadId, tool: name, input: raw, cardId, viewer: this.reader || null,
        turn: { scope: this.pinnedScope, gated: this.scopeGated, timeZone: this.timeZone, claudeAuth: this.claudeAuth } });
    } catch (err) {
      r = { ok: false, errors: [String(err?.message || err)] };
    }
    if (this._sealed) return;
    let startNow = false;
    if (r && r.ok) {
      let start = {};
      if (childOk === true && typeof d.startVerdict === 'function' && typeof d.autoStart === 'function'
        && !this._completed && !this.abort.signal.aborted) {
        let v = null;
        try { v = d.startVerdict({ card: r.card, input: raw, readOutside: this._readOutside, tries: this._startTries }); } catch { v = null; }
        if (v && v.start === 'now') { startNow = true; this._startTries += 1; start = { starting: true }; }
        else if (v && v.start === 'card' && typeof v.why === 'string' && v.why) start = { held: { code: v.code, why: v.why } };
      }
      this.reducer.addBlock({ kind: 'card', id: cardId, state: 'proposed', card: r.card, ...start });
      try { d.setPendingCardComments(cardId, input?.commentIds); }
      catch {}
      if (typeof raw.replaces === 'string') this._supersede(raw.replaces, cardId);
    } else if (r && (r.outOfScope || replacesRefused(r))) {
      if (childOk !== false) this.reducer.addBlock({ kind: 'notice', text: `Proposal rejected: ${r.errors.join('; ')}` });
    } else {
      const errors = (r && Array.isArray(r.errors) && r.errors.length) ? r.errors : ['invalid proposal'];
      this.reducer.addBlock({ kind: 'notice', text: `Proposal rejected: ${errors.join('; ')}` });
    }
    this._persistBlocks();
    if (startNow) {
      Promise.resolve()
        .then(() => d.autoStart({ threadId: this.threadId, cardId, tool: name, card: r.card, signal: this.abort.signal }))
        .catch(() => {});
    }
  }

  _onToolSeen(name, input) {
    if (this._readOutside) return;
    if (!toolReadsOutside(name, input) && !this._runReadsOutside(name, input)) return;
    this._readOutside = true;
    try { this.deps.markReadOutside(this.threadId); } catch {}
  }

  _runReadsOutside(name, input) {
    for (const id of runReaderIds(name, input)) {
      try { if (this.deps.runFromOutside(id) === true) return true; } catch { return true; }
    }
    return false;
  }

  _supersede(oldId, newId) {
    const d = this.deps;
    let found = null;
    try { found = d.store.findCard(this.threadId, oldId); } catch { found = null; }
    const state = found && found.block ? found.block.state : null;
    if (state !== 'proposed' && state !== 'dismissed') return;
    const patch = { state: 'superseded', supersededBy: newId };
    let block = null;
    try { block = d.store.updateCardBlock(this.threadId, oldId, patch); } catch { block = null; }
    if (!block) return;
    if (!this.reducer.updateBlock(oldId, patch)) {
      let again = null;
      try { again = d.store.findCard(this.threadId, oldId); } catch { again = null; }
      if (again) { try { d.onOutOfTurn({ type: 'ask-message', message: again.message }); } catch {} }
    }
    try { d.clearPendingCardComments(oldId); } catch {}
  }

  _onRunCommand(text, isError) {
    if (isError) return;
    let r = null;
    try { r = JSON.parse(text); } catch { return; }
    if (!r || r.ok !== true || typeof r.blockId !== 'string') return;
    const card = { type: 'command', blockId: r.blockId, sessionId: r.sessionId, seq: r.seq, command: String(r.command || '').slice(0, 4000),
      folder: r.folder || null, cwd: r.cwd || null, warning: r.warning || null,
      summary: typeof r.summary === 'string' && r.summary ? r.summary.slice(0, ASK_LIMITS.commandSummaryMaxChars) : null };
    const block = this.reducer.addBlock({ kind: 'card', id: this.deps.newAskId('card'), state: 'command', textAt: this.reducer.textLength(), card });
    if (!block) return;
    this._persistBlocks();
    if (!card.summary && typeof this.deps.summariseCommand === 'function') {
      try { this.deps.summariseCommand({ cardId: block.id, blockId: card.blockId, command: card.command }); } catch {}
    }
  }

  _onShowFiles(text, isError) {
    if (isError) return;
    let r = null;
    try { r = JSON.parse(text); } catch { return; }
    if (!r || r.ok !== true || !Array.isArray(r.items)) return;
    const dim = (n) => (Number.isInteger(n) && n > 0 && n <= 100_000 ? n : null);
    const items = [];
    for (const it of r.items.slice(0, ASK_LIMITS.showFiles.maxFiles)) {
      const att = it && typeof it.attId === 'string' ? this.deps.store.getAttachment(this.threadId, it.attId) : null;
      if (!att) continue;
      const w = dim(it.width); const h = dim(it.height);
      items.push({ attId: att.id, name: att.name, kind: typeof it.kind === 'string' && /^[a-z][a-z0-9-]{0,31}$/.test(it.kind) ? it.kind : 'file',
        mime: att.mime || null, bytes: att.bytes, ...(w && h ? { width: w, height: h } : {}),
        ...(att.hasSource ? { source: true } : {}) });
    }
    if (!items.length) return;
    const caption = typeof r.caption === 'string' ? r.caption.slice(0, 300) : '';
    const skipped = (Array.isArray(r.refused) ? r.refused : []).slice(0, 10)
      .map((x) => ({ name: String(x?.source || '').split(/[\\/]/).pop().slice(0, 120), reason: String(x?.reason || '').slice(0, 200) }))
      .filter((x) => x.name || x.reason);
    const title = caption || (items.length === 1 ? items[0].name : `${items.length} files`);
    const card = { type: 'files', title, items, ...(caption ? { caption } : {}), ...(skipped.length ? { skipped } : {}) };
    const block = this.reducer.addBlock({ kind: 'card', id: this.deps.newAskId('card'), state: 'shown', textAt: this.reducer.textLength(), card });
    if (block) this._persistBlocks();
  }

  async _onTrackRun(input, isError) {
    if (isError) return;
    const d = this.deps;
    if (typeof d.trackRun !== 'function') return;
    const raw = input && typeof input === 'object' ? input : {};
    let r = null;
    try { r = await d.trackRun(raw, { threadId: this.threadId, pin: this.pinnedScope }); }
    catch (err) { r = { ok: false, error: err?.message || String(err) }; }
    if (!r || !r.ok || !r.card || !r.card.pipelineId) {
      this.reducer.addBlock({ kind: 'notice', text: `Could not track the run: ${(r && r.error) || 'unknown error'}` });
      this._persistBlocks();
      return;
    }
    if (this._tracked.has(r.card.pipelineId)) return;
    this._tracked.add(r.card.pipelineId);
    const block = this.reducer.addBlock({ kind: 'card', id: d.newAskId('card'), state: 'tracked', card: r.card });
    if (!block) return;
    this._persistBlocks();
  }

  async _onAwaySwitch(text, isError) {
    if (isError || typeof this.deps.awaySwitch !== 'function') return;
    let req = null;
    try { req = JSON.parse(text)?.requested || null; } catch { req = null; }
    if (!req || (req.kind !== 'global' && req.kind !== 'run')) return;
    let r;
    try { r = await this.deps.awaySwitch(req); }
    catch (err) { r = { ok: false, error: err?.message || String(err) }; }
    const line = String(r?.line ?? '').trim();
    this.reducer.addBlock({ kind: 'notice', text: r?.ok ? `Done: ${/[.!?)]$/.test(line) ? line : `${line}.`}` : `Could not change Away mode${req.kind === 'run' ? ' on this run' : ''}: ${r?.error || 'unknown error'}` });
    if (r?.ok && r.receipt && typeof r.receipt === 'object') this.reducer.addBlock({ kind: 'card', id: this.deps.newAskId('card'), state: 'applied', card: r.receipt });
    this._persistBlocks();
  }

  async _onChatAction(name, text, isError, sub = false) {
    if (isError) return;
    let out = null;
    try { out = JSON.parse(text); } catch { out = null; }
    if (!out || out.ok !== true) return;
    if (this.turnOrigin === 'run-event' && RUN_EVENT_PARENT_REFUSED.includes(name)) {
      const notice = this.reducer.addBlock({ kind: 'notice', text: RUN_EVENT_NOT_APPLIED });
      if (notice) this._persistBlocks();
      return;
    }
    const scheduleVerb = name === 'pause_schedule' || name === 'resume_schedule';
    if (sub && !scheduleVerb) {
      const notice = this.reducer.addBlock({ kind: 'notice', text: `Not applied: a sub-agent asked to ${SUB_ACTION_WORDS[name] || 'act'}; ask again in this chat` });
      if (notice) this._persistBlocks();
      return;
    }
    if (typeof this.deps.chatAction !== 'function') return;
    let req = null;
    if (scheduleVerb) {
      if (out.schedule && typeof out.schedule === 'object') req = { kind: name === 'pause_schedule' ? 'schedule-pause' : 'schedule-resume', schedule: out.schedule };
    } else if (out.requested && typeof out.requested === 'object') req = out.requested;
    if (!req) return;
    let r;
    try { r = await this.deps.chatAction(req, { threadId: this.threadId }); }
    catch (err) { r = { ok: false, notice: `Could not do that: ${err?.message || err}` }; }
    const block = r && r.ok && r.block && r.block.card
      ? this.reducer.addBlock({ kind: 'card', id: this.deps.newAskId('card'), state: r.block.state || 'applied', card: r.block.card })
      : this.reducer.addBlock({ kind: 'notice', text: (r && r.notice) || 'Could not do that: unknown error' });
    if (block) this._persistBlocks();
  }

  async _onCardProposal(kind, { name = kind.tools[0], input, text, isError }) {
    if (kind.type === 'project' && input && input.kind === 'sandbox') kind = ENVIRONMENT_KIND;
    if (kind.type !== 'script-approval' && !childAccepted(text, isError)) return;
    if (kind.type === 'web' && !this.web) return;
    try {
      const r = await this._checkCard(kind, name, input && typeof input === 'object' ? input : {});
      if (r && r.ok) this.reducer.addBlock({ kind: 'card', id: this.deps.newAskId('card'), state: 'proposed', card: r.card });
      else {
        const errors = (r && Array.isArray(r.errors) && r.errors.length) ? r.errors : ['invalid proposal'];
        this.reducer.addBlock({ kind: 'notice', text: `${kind.label}${errors.join('; ')}` });
      }
    } catch (err) {
      const why = err?.message || err;
      this.reducer.addBlock({ kind: 'notice', text: `${kind.label}${kind.type === 'mcp' ? scrub(why) : why}` });
    }
    this._persistBlocks();
  }

  async _checkCard(kind, name, input) {
    const d = this.deps;
    const scope = this.pinnedScope;
    if (kind.type === 'script-approval') return this._scriptCard(name, input);
    const validate = d[kind.validateKey];
    if (kind.type === 'schedule') return validate(input, { timeZone: this.timeZone });
    if (kind.type === 'mcp') return validate(input, { pin: scope });
    if (kind.type === 'environment') {
      const key = (typeof input.projectKey === 'string' && input.projectKey.trim()) || (scope && scope.projectKey) || '';
      if (this.scopeGated && key) {
        let members = [];
        if (scope && scope.workspaceId) { try { members = await d.workspaceMemberKeys(scope.workspaceId); } catch { members = []; } }
        if (!targetInScope(scope, { projectKey: key }, members)) return { ok: false, errors: [scopeRefusalText(scope, { projectKey: key })] };
      }
      return validate(name, { ...input, ...(key ? { projectKey: key } : {}) });
    }
    const pin = PROPOSAL_PINS[kind.type];
    return validate(pin ? pin(input, scope) : input);
  }

  async _scriptCard(name, input) {
    const key = typeof input.key === 'string' ? input.key.trim() : '';
    let saved;
    if (key && (name === 'save_script' || (name === 'test_script' && !input.draft))) {
      try { saved = await this.deps.readScript(key); } catch { saved = undefined; }
    }
    const r = scriptApprovalCard(name, input, { pin: this.pinnedScope, saved });
    return r.ok ? r : { ok: false, errors: [r.error] };
  }

  async _onScopeSwitch(input, text, isError) {
    if (!childAccepted(text, isError)) return;
    const d = this.deps;
    let r = null;
    try { r = await d.validateScopeSwitch(input && typeof input === 'object' ? input : {}, { scope: this.pinnedScope, threadId: this.threadId }); } catch { r = null; }
    if (!r || !r.ok) return;
    const live = scopeCardKeys([this.reducer.snapshot()]);
    if ((r.card.candidates || []).some((c) => live.includes(c.projectKey))) return;
    this.reducer.addBlock({ kind: 'card', id: d.newAskId('card'), state: 'proposed', card: r.card });
    this._persistBlocks();
  }

  async _onQuestion(input, text, isError) {
    if (!childAccepted(text, isError)) return;
    const r = validateQuestion(input && typeof input === 'object' ? input : {});
    if (!r.ok) return;
    const snap = this.reducer.snapshot();
    if ((snap.blocks || []).some((b) => b && b.kind === 'card' && b.card && b.card.type === 'question' && b.state === 'proposed')) return;
    this.reducer.addBlock({ kind: 'card', id: this.deps.newAskId('card'), state: 'proposed', card: r.card });
    this._persistBlocks();
  }

  _onWorkflowStart(toolUseId, input) {
    const d = this.deps;
    const cardId = d.newAskId('card');
    this._wfCards.set(toolUseId, cardId);
    const raw = input && typeof input === 'object' ? input : {};
    const pin = this.pinnedScope;
    const inKey = typeof raw.projectKey === 'string' ? raw.projectKey.trim() : '';
    const inWs = typeof raw.workspaceId === 'string' ? raw.workspaceId.trim() : '';
    const projectKey = inKey || (!inWs && pin && pin.projectKey) || null;
    const workspaceId = projectKey ? null : (inWs || (pin && pin.workspaceId) || null);
    const mode = typeof raw.task === 'string' && raw.task.trim() ? 'task' : 'shape';
    this.reducer.addBlock({ kind: 'card', id: cardId, state: 'building', card: {
      type: 'workflow', mode, projectKey, projectName: null, workspaceId, workspaceName: null,
      ...(mode === 'task' ? { task: String(raw.task).slice(0, 2000) } : { shape: raw.shape && typeof raw.shape === 'object' && JSON.stringify(raw.shape).length <= 8000 ? raw.shape : null }),
      name: cleanText(raw.name, 60), note: cleanText(raw.note, d.limits.workflowNoteMaxChars ?? 200), thenRun: raw.thenRun === true,
      trace: { step: 1, startedAt: new Date(d.now()).toISOString() },
    } });
    this._persistBlocks();
  }

  _onSurfaceResult(call) {
    return onSurfaceResult({
      threadId: this.threadId, deps: this.deps, composer: this.composer, pinnedScope: this.pinnedScope,
      addBlock: (block) => { const added = this.reducer.addBlock(block); if (added) this._persistBlocks(); return added; },
      ended: () => this._completed,
    }, call);
  }

  async _onWorkflowResult(toolUseId, text, isError) {
    const d = this.deps;
    const cardId = this._wfCards.get(toolUseId);
    if (!cardId) return;
    this._wfCards.delete(toolUseId);
    const fail = (reason) => this.reducer.updateBlock(cardId, { state: 'failed', error: cleanText(redactAskText(reason), 300) || 'proposal failed' });
    let out = null;
    if (!isError) { try { out = JSON.parse(text); } catch { out = null; } }
    if (out && Number(out.costUsd) > 0) this.extraCostUsd += Number(out.costUsd);
    if (isError || !out || out.ok !== true || !out.shape || typeof out.shape !== 'object') {
      const reason = isError ? String(text ?? '').replace(/^error:\s*/, '') : (out && typeof out.error === 'string' && out.error) || 'the tool returned no shape';
      if (!fail(reason)) return;
      this._persistBlocks();
      return;
    }
    try {
      const workspaceId = typeof out.workspaceId === 'string' && out.workspaceId ? out.workspaceId : null;
      const r = await d.revalidateWorkflow({ shape: out.shape, projectKey: out.projectKey, ...(workspaceId ? { workspaceId } : {}), warnings: Array.isArray(out.warnings) ? out.warnings : [], costUsd: Number(out.costUsd) || 0, fingerprint: typeof out.fingerprint === 'string' ? out.fingerprint : '', engine: this.engine });
      const workspaceName = workspaceId ? (cleanText(out.workspaceName, 120) || cleanText(r.workspace && r.workspace.name, 120) || null) : null;
      const projectName = workspaceId ? null : (cleanText(out.projectName, 120) || cleanText(r.project && r.project.name, 120) || null);
      const flipped = this.reducer.updateBlock(cardId, { state: 'proposed', card: {
        type: 'workflow', mode: out.mode === 'shape' ? 'shape' : 'task', projectKey: !workspaceId && typeof out.projectKey === 'string' ? out.projectKey : null,
        projectName, workspaceId, workspaceName, note: cleanText(out.note, 200), thenRun: out.thenRun === true,
        shape: r.shape, summary: cleanText(r.summary, 2000),
        ...r.proposal,
      } });
      if (!flipped) return;
    } catch (err) {
      if (!fail(err && err.message ? err.message : String(err))) return;
    }
    this._persistBlocks();
  }

  _costBaseline() {
    if (this._sessionCostBaseline === undefined) {
      try { this._sessionCostBaseline = this.deps.store.getThread?.(this.threadId)?.totals?.sessionCost ?? null; }
      catch { this._sessionCostBaseline = null; }
    }
    return this._sessionCostBaseline;
  }

  // Why: claude counts cost and budget over the whole session, so a resumed chat would stop too early.
  _spawnLimits(limitsNow, isRetry) {
    const cap = limitsNow.maxBudgetUsd;
    const base = this._costBaseline();
    if (this.lockedDown || isRetry || cap == null || !this.resumeSessionId || base?.sessionId !== this.resumeSessionId) return limitsNow;
    if (typeof base.usd !== 'number' || !Number.isFinite(base.usd) || base.usd <= 0) return limitsNow;
    return { ...limitsNow, maxBudgetUsd: Math.round((cap + base.usd) * 1e6) / 1e6 };
  }

  _makeReducer() {
    this._wfCards.clear();
    this._tracked.clear();
    this._mcpNoted.clear();
    const d = this.deps;
    let liveRates = null;
    try { liveRates = (this.lockedDown ? this._ratesFor() : d.liveCostRates(this.model)) ?? null; } catch { liveRates = null; }
    this._watchSeen = sessionCostSeen(this._costBaseline());
    this.reducer = createTurnReducer({
      onFrame: (f) => this._frame(f),
      onLimit: (evt) => recordClaudeLimit(evt),
      now: d.now,
      setTimeout: d.setTimeout,
      clearTimeout: d.clearTimeout,
      attachmentNames: this.attachmentNames,
      ...(this.lockedDown ? { emitWholeMessages: true } : {}),
      ...(this._mcpRedact ? { redact: this._mcpRedact } : {}),
      resolveCost: (cliCostUsd, usage) => d.resolveModelCost(this.model, cliCostUsd, usage),
      costBaseline: this._costBaseline(),
      limits: d.limits,
      onProposal: this.surfaceLocked ? null : ({ input, childOk, tool }) => this._onProposal(input, childOk, tool),
      onToolSeen: ({ name, input }) => this._onToolSeen(name, input),
      onWorkflowStart: this.surfaceLocked ? null : ({ toolUseId, input }) => this._onWorkflowStart(toolUseId, input),
      onWorkflowResult: ({ toolUseId, text, isError }) => this._onWorkflowResult(toolUseId, text, isError),
      onComposerResult: (call) => this._onSurfaceResult(call),
      onTrackRun: this.surfaceLocked ? null : ({ input, isError }) => this._onTrackRun(input, isError),
      onRunCommand: ({ text, isError }) => this._onRunCommand(text, isError),
      onShowFiles: ({ text, isError }) => this._onShowFiles(text, isError),
      onAwaySwitch: this.surfaceLocked ? null : ({ text, isError }) => this._onAwaySwitch(text, isError),
      onChatAction: this.surfaceLocked ? null : ({ name, text, isError, sub }) => this._onChatAction(name, text, isError, sub === true),
      ...Object.fromEntries(PROPOSAL_KINDS.map((kind) => [kind.hook, (call) => this._onCardProposal(kind, call)])),
      onScopeSwitch: this.surfaceLocked ? null : ({ input, text, isError }) => this._onScopeSwitch(input, text, isError),
      onQuestion: this.surfaceLocked ? null : ({ input, text, isError }) => this._onQuestion(input, text, isError),
      onDesignAction: this.design ? (call) => this._onSurfaceResult(call) : null,
      onScheduleMutation: (e) => { try { this.deps.onScheduleMutation(e); } catch {} },
      onCommentMutation: (e) => { try { this.deps.onCommentMutation(e); } catch {} },
      onWorktreeMutation: (e) => { this._worktreeMutated = true; try { this.deps.onWorktreeMutation(e); } catch {} },
      onMemoryMutation: (e) => { try { this.deps.onMemoryMutation(e); } catch {} },
      onMemoryRead: (r) => { this._memoryReads.add(noteOfReadMemory(r), 'read'); },
      onScriptMutation: (e) => { try { this.deps.onScriptMutation(e); } catch {} },
      onWidgetMutation: (e) => { try { this.deps.onWidgetMutation(e); } catch {} },
      estimateLiveCost: liveRates ? (usage) => estimateCost(usage, liveRates) : null,
    });
    return this.reducer;
  }

  async _settle() {
    const aborted = new Promise((res) => {
      if (this.abort.signal.aborted) return res();
      this.abort.signal.addEventListener('abort', () => res(), { once: true });
    });
    await Promise.race([this.reducer.settle(), aborted]);
  }

  async _mountSkills() {
    const d = this.deps;
    try {
      if (!ASK_ID_RE.test(String(this.threadId)) || !ASK_ID_RE.test(String(this.assistantMessageId))) throw new Error('not a store id');
      const threadDir = join(d.worcaHome(), 'ask', this.threadId);
      const parent = join(threadDir, 'skills');
      for (const p of [threadDir, parent]) {
        const st = await lstat(p).catch((err) => { if (err?.code === 'ENOENT') return null; throw err; });
        if (st && !st.isDirectory()) throw new Error(`${p} is not a real folder`);
      }
      this._skillBase = join(parent, this.assistantMessageId);
      for (const e of await readdir(parent).catch(() => [])) {
        if (e !== this.assistantMessageId && MESSAGE_FOLDER_RE.test(e)) await removeFolderTree(join(d.worcaHome(), 'ask'), join(parent, e)).catch(() => {});
      }
      if (this.abort.signal.aborted) { this.skills = null; return; }
      const mount = await d.materializeSkillMount({ result: this.skills, base: this._skillBase });
      const failed = new Set((Array.isArray(mount?.failed) ? mount.failed : []).map((f) => `${f.pluginName}:${f.name}`));
      const written = new Set((Array.isArray(mount?.plugins) ? mount.plugins : []).map((p) => p.pluginName));
      const kept = this.skills.mounted.filter((m) => written.has(m.pluginName) && !failed.has(m.qualifiedName));
      if (!kept.length || !Array.isArray(mount.pluginDirs)) throw new Error('no skill was written');
      this.skillMount = mount;
      const codexNames = this.lockedDown ? codexSkillNames(this.skills.mounted) : null;
      const nameOf = (m) => (codexNames ? codexNames.get(m.qualifiedName) : m.qualifiedName);
      this.skillNames = kept.map(nameOf);
      const lost = this.skills.mounted.filter((m) => !kept.includes(m)).map(nameOf);
      if (lost.length) {
        console.warn(`[worca-ask] thread ${this.threadId}: ${lost.join(', ')} not copied (${(mount.failed || []).map((f) => f.error).join('; ')})`);
        this._skillsNotices.push(`skills from sets not loaded: ${lost.join(', ')} (they could not be copied for this turn)`);
        this.reducer.addBlock({ kind: 'notice', text: this._skillsNotices.at(-1) });
        this._persistBlocks();
      }
      this._promptWithoutSkills = this.systemPrompt;
      this.systemPrompt = `${this.systemPrompt}\n\n${codexNames
        ? renderCodexSkillsSection({ skills: kept.map((m) => ({ name: nameOf(m), description: m.description, path: join(this._skillBase, m.pluginName, 'skills', m.name, 'SKILL.md') })) })
        : renderSkillsSection({ skills: kept.map((m) => ({ qualifiedName: m.qualifiedName, setName: m.setName })) })}`;
    } catch (err) {
      this.skills = null;
      this.skillMount = null;
      this._skillsNotices.push(SKILLS_MOUNT_FAILED_NOTICE);
      console.warn(`[worca-ask] thread ${this.threadId}: skills mount failed (${err?.message || err}); this turn runs without skills from sets`);
      this.reducer.addBlock({ kind: 'notice', text: SKILLS_MOUNT_FAILED_NOTICE });
      this._persistBlocks();
    }
  }

  _noteMcpInit(list) {
    const status = new Map((Array.isArray(list) ? list : []).filter((x) => x && typeof x.name === 'string').map((x) => [x.name, x.status]));
    for (const c of this.mcp.copies) {
      const s = status.has(c.name) ? status.get(c.name) : 'absent';
      const why = typeof s === 'string' && Object.hasOwn(MCP_UNAVAILABLE, s) ? MCP_UNAVAILABLE[s] : null;
      if (!why || this._mcpNoted.has(c.name)) continue;
      this._mcpNoted.add(c.name);
      this.reducer.addBlock({ kind: 'notice', text: `${c.name} unavailable (${why})` });
    }
    this._persistBlocks();
  }

  _lateShellNotice() {
    const d = this.deps;
    const id = this.assistantMessageId;
    Promise.resolve()
      .then(() => (d.shellFileTest ?? testShellFile)({ env: shellTestEnv() }))
      .then((result) => {
        const finding = shellFinding(result);
        if (!finding) return;
        const stored = d.store.getMessage(id);
        if (!stored) return;
        const text = chatLine(finding);
        const message = d.store.setMessageBlocks(id, [...(Array.isArray(stored.blocks) ? stored.blocks : []), { kind: 'notice', text, finding }]);
        if (message) d.onOutOfTurn({ type: 'ask-message', message });
      })
      .catch(() => {});
  }

  async _mcpClosingNotices(kind, message) {
    if (this.mcp && kind === 'error') {
      const text = [message, this.reducer.snapshot().cliErrorText].filter((t) => typeof t === 'string').map((t) => t.slice(0, 4096)).join(' ');
      if (MCP_TOOL_NAME_400_RE.test(text)) {
        const untested = this.mcp.copies.filter((c) => c.untested);
        const sets = [...new Set((untested.length ? untested : this.mcp.copies).map((c) => c.setName))].sort();
        const names = untested.length ? ` (${untested.map((c) => c.name).sort().join(', ')})` : '';
        this.reducer.addBlock({ kind: 'notice', text: `${MCP_TOOL_NAME_TOO_LONG}. Test the servers in ${sets.join(', ')}${names}` });
      }
    }
    if (!this._worktreeMutated || typeof this.deps.mcpJoinNotice !== 'function') return;
    let text = null;
    let timer = null;
    const bound = new Promise((res) => { timer = setTimeout(() => res(null), this.deps.mcpJoinNoticeMs); });
    try { text = await Promise.race([this.deps.mcpJoinNotice(), bound]); } catch { text = null; } finally { clearTimeout(timer); }
    if (text) this.reducer.addBlock({ kind: 'notice', text, mcp: true });
  }

  async _complete({ kind, status, reason = null, message = null, errorClass = undefined, code = undefined, notInstalled = null, cliFinding = null, shellCheck = false, signedOut: signedOutKnown = undefined }) {
    if (this._completed) return { status: this.status };
    this._completed = true;
    const d = this.deps;
    await this._settle();
    await this._mcpClosingNotices(kind, message);
    message = withCommandNames(message);
    notInstalled = withCommandNames(notInstalled);
    const clean = (t) => (this._mcpRedact || redactAskText)(String(t));
    for (const b of this.reducer.snapshot().blocks) {
      if (b && b.kind === 'card' && b.state === 'building') this.reducer.updateBlock(b.id, { state: 'failed', error: 'the reply ended before the proposal was ready' });
    }
    if (kind === 'error' && errorClass) {
      const cli = withCommandNames(this.reducer.snapshot().cliErrorText);
      const extra = cli && message && !String(message).includes(cli) ? cli : null;
      const joined = [message, extra].filter((s) => s && String(s).trim()).join('\n');
      const unlinked = cliFinding?.reason === 'address' ? joined.replace(URL_TOKEN_RE, 'ANTHROPIC_BASE_URL') : joined;
      const detail = cliFinding ? unlinked.replace(PATH_TOKEN_RE, (_m, name) => name) : joined;
      const setup = cliFinding ? (cliFinding.state === 'missing' || cliFinding.state === 'signin') : !!notInstalled;
      this.reducer.addBlock({
        kind: 'notice',
        text: cliFinding ? chatLine(cliFinding) : notInstalled || humanErrorText(errorClass),
        ...(setup && (cliFinding || notInstalled) ? { claudeSetup: true, setupEngine: cliFinding?.engine || this.engine } : {}),
        errorClass,
        detail: detail ? clean(detail).slice(-ERROR_DETAIL_MAX) : null,
      });
    }
    this._sealed = true;
    const summary = this.reducer.finish();
    this._replyText = typeof summary.text === 'string' ? summary.text : '';
    const finalStatus = kind === 'error' ? 'error' : status;
    const extra = Math.round((Number(this.extraCostUsd) || 0) * 1e6) / 1e6;
    const costUsd = summary.costUsd == null ? (extra > 0 ? extra : null) : Math.round((summary.costUsd + extra) * 1e6) / 1e6;
    try {
      d.store.finishMessage(this.assistantMessageId, {
        text: summary.text, blocks: summary.blocks, status: finalStatus, reason,
        usage: summary.usage, costUsd, durationMs: summary.durationMs,
      });
    } catch {}
    let threadTotals = null;
    try {
      threadTotals = d.store.addThreadTotals(this.threadId, {
        costUsd, usage: summary.usage, agents: summary.agents, sessionCost: summary.sessionCost,
      });
    } catch {}
    try {
      d.recordAskCost({
        threadId: this.threadId, messageId: this.assistantMessageId,
        amountUsd: costUsd,
        tokens: ['input', 'output', 'cacheRead', 'cacheCreation']
          .reduce((a, k) => a + (Number(summary.usage?.[k]) || 0), 0),
        model: this.model, tsMs: d.now(),
      });
    } catch {}
    const contexts = await this._mentionedContexts(summary);
    this.status = finalStatus;
    if (summary.reducerErrors) {
      console.warn(`[worca-ask] turn ${this.assistantMessageId}: ${summary.reducerErrors} reducer error(s) absorbed`);
    }
    if (kind === 'error') {
      const signedOut = typeof signedOutKnown === 'boolean' ? signedOutKnown
        : this.engine === 'claude' ? await d.failedBecauseSignedOut({ message, model: this.model }).catch(() => false) : false;
      this._frame({
        type: 'ask-error', message: message ? clean(message) : 'unknown error', blocks: summary.blocks,
        ...(errorClass !== undefined ? { errorClass } : {}),
        ...(code ? { code } : signedOut ? { code: CLAUDE_SIGNED_OUT_CODE } : {}),
      });
      this._emit('error', { message: message ? clean(message) : 'unknown error' });
      if (shellCheck && !errorClass && !cliFinding && !notInstalled && !signedOut && code !== CLAUDE_SIGNED_OUT_CODE && !this.timedOut
        && this.engine === 'claude' && !this.mock && (d.shellFileTest || (this.relay ? shellCheckApplies() : cliChecksApply({ remoteMode: remoteModeOf() })))) this._lateShellNotice();
    } else {
      this._frame({
        type: 'ask-done', text: summary.text, blocks: summary.blocks, usage: summary.usage,
        costUsd, durationMs: summary.durationMs, model: this.model, status: finalStatus,
        ...(reason ? { reason } : {}), threadTotals, ...(contexts ? { contexts } : {}),
      });
      this._emit('done', { status: finalStatus, reason });
    }
    return { status: finalStatus };
  }

  async _mentionedContexts(summary) {
    const d = this.deps;
    if (typeof d.resolveMentions !== 'function') return null;
    try {
      const refs = mentionedRefs(summary);
      const entries = refs.length ? await d.resolveMentions(refs) : [];
      return d.store.addThreadContexts(this.threadId, entries) || null;
    } catch (e) {
      console.warn(`[worca-ask] turn ${this.assistantMessageId}: mentioned contexts not recorded: ${e && e.message ? e.message : e}`);
      return null;
    }
  }

  _limitNotice(reason, limitsNow) {
    const text = reason === 'max_budget'
      ? `Stopped: reached the $${limitsNow.maxBudgetUsd} per-turn cap (Settings → Chat)`
      : `Stopped: reached the ${limitsNow.maxTurns}-turn limit (Settings → Chat)`;
    this.reducer.addBlock({ kind: 'notice', text });
    this._persistBlocks();
  }

  _watch(e, limitsNow) {
    if (this._cap || !e || typeof e !== 'object') return;
    if (e.type === 'subagent' && e.event === 'spawn') { this._trip('tool', 'a sub-agent'); return; }
    if (e.type === 'tool' && Array.isArray(e.calls)) {
      if (e.calls.some((c) => c && c.name === 'Bash')) { this._trip('shell'); return; }
      const meta = this.chat ? this.chat.metaTools : [];
      const servers = ['worca', ...(this.mcp ? this.mcp.copies.map((c) => c.name) : [])];
      const foreign = e.calls.find((c) => c && !servers.some((s) => String(c.name || '').startsWith(`mcp__${s}__`)) && !meta.includes(String(c.name || '')));
      if (foreign) { this._trip('tool', String(foreign.name || 'an unknown tool')); return; }
      if ((e.parentId ?? null) !== null) return;
      this._toolCalls += e.calls.length;
      if (Number.isInteger(limitsNow.maxTurns) && this._toolCalls > limitsNow.maxTurns) this._trip('max_turns');
      return;
    }
    if (e.type === 'result' && Number.isFinite(e.costUsd)) {
      this._spentUsd += sessionCostDelta(this._watchSeen, e);
      this._lastUsage = e.usage ?? null;
      if (!e.isError && limitsNow.maxBudgetUsd != null && this._spentUsd > limitsNow.maxBudgetUsd) this._trip('max_budget');
    }
  }

  _ratesFor(model = this.model) {
    if (model !== this.model) return this.deps.chatModelRates(this.chat, model);
    if (this._rates === undefined) this._rates = this.deps.chatModelRates(this.chat, this.model);
    return this._rates;
  }

  _priced(e) {
    if (!e || e.type !== 'result' || Number.isFinite(e.costUsd) || !isPriceableUsage(e.usage)) return e;
    const rates = this._ratesFor();
    if (!rates) return e;
    const costUsd = Math.round(estimateCost(e.usage, rates) * 1e6) / 1e6;
    return Number.isFinite(costUsd) ? { ...e, costUsd } : e;
  }

  _trip(kind, what = null) {
    this._cap = kind;
    this._capWhat = what;
    if (kind === 'max_turns' || kind === 'max_budget') {
      this.reducer.push({ type: 'result', subtype: kind === 'max_turns' ? 'error_max_turns' : 'error_max_budget_usd', isError: false, text: '',
        ...(this._lastUsage ? { usage: this._lastUsage } : {}), ...(this._spentUsd > 0 ? { costUsd: this._spentUsd } : {}) });
    }
    try { this.abort.abort(); } catch {}
  }

  _trippedMessage() {
    if (this._cap === 'shell') return this.chat ? this.chat.shellTrippedMessage : CODEX_SHELL_TRIPPED_MESSAGE;
    if (this._cap === 'tool') return codexToolTrippedMessage(this._capWhat, this.engine);
    return null;
  }

  async _engineGate(limitsNow) {
    const d = this.deps;
    const c = this.chat;
    const own = (k) => d[`${this.engine}${k}`];
    const r = await chatEngineGate(c, {
      model: this.model,
      capped: limitsNow.maxBudgetUsd != null,
      modelPriced: (m) => !!this._ratesFor(m),
      mock: !!this.mock,
      relay: !!this.relay,
      seams: { lockdown: own('Lockdown'), modelPriced: own('ModelPriced'), askSupport: own('AskSupport'), selfTest: own('SelfTest'), preflight: own('Preflight') },
    });
    if (!r) return null;
    if (r.notReady) this.reducer.addBlock({ kind: 'notice', text: `${c.notReady.prefix}: ${withCommandNames(r.message)}`, href: c.notReady.docsUrl, hrefLabel: c.notReady.setupLabel, [c.notReady.flag]: true });
    return this._complete({ kind: 'error', message: r.message, ...(r.code ? { code: r.code } : {}) });
  }

  async run() {
    if (this.status !== 'created') return { status: this.status };
    this.status = 'running';
    const d = this.deps;
    try { d.cancelSuggestion(this.threadId); } catch {}
    this._makeReducer();
    if (this.mcpCodexNote) this.reducer.addBlock({ kind: 'notice', text: CODEX_MCP_NOTE, mcpCodex: true });
    if (this.imageNote) this.reducer.addBlock({ kind: 'notice', text: this.imageNote });
    this._frame({
      type: 'ask-start', userMessageId: this.userMessageId,
      model: this.model, effort: this.effort, startedAt: new Date(d.now()).toISOString(),
    });
    let timer = null;
    let mcpConfigPath = null;
    let bridges = null;
    let out;
    const authAsk = this.surfaceLocked ? null : Promise.resolve().then(() => d.claudeAuthState()).catch(() => 'unknown');
    try {
      const scratchDir = join(d.worcaHome(), 'tmp', 'ask');
      this.scratchDir = scratchDir;
      await d.fs.mkdir(scratchDir, { recursive: true });
      d.claimThreadDir(this.threadId);
      if (!this.lockedDown) this._kickoffTitle();
      try { this.memoryDir = await d.memoryMount({ projectKey: this.memoryProject?.key ?? null, projectName: this.memoryProject?.name ?? null }); }
      catch (err) {
        this.memoryDir = null;
        console.warn(`[worca-ask] thread ${this.threadId}: memory mount failed (${err?.message || err}); this turn carries no memory`);
      }
      if (this.skills && !this.abort.signal.aborted) await this._mountSkills();
      const homeBase = process.env.WORCA_HOME?.trim()
        ? pathResolve(process.env.WORCA_HOME)
        : dirname(d.worcaHome());
      mcpConfigPath = join(scratchDir, `mcp-${this.assistantMessageId}.json`);
      const skillRoot = this.lockedDown && this.skills && this.skillMount ? this._skillBase : null;
      const designRoots = this.lockedDown ? this.designRoots : null;
      bridges = openTurnBridges(d, { threadId: this.threadId, agentMode: this.agentMode,
        relayArgs: { reader: this.reader || null, web: this.web, widgets: this.widgets, turnOrigin: this.turnOrigin, ...(this.lockedDown ? { model: this.model } : {}), ...(skillRoot ? { skillRoot } : {}), ...(designRoots ? { designRoots } : {}) } });
      ({ relay: this.relay, commands: this.commands, proxyBridge: this.proxyBridge, tabsBridge: this.tabsBridge } = bridges);
      this.claudeAuth = authAsk ? await authAsk : null;
      const claudeAuth = this.relay ? null : this.claudeAuth;
      await d.fs.writeFile(
        mcpConfigPath,
        JSON.stringify(d.buildMcpConfig(turnMcpSpec(this, { homeBase, serverPath: d.serverPath, git: d.gitAvailable(), claudeAuth, skillRoot, designRoots })), null, 2),
        { encoding: 'utf8', mode: this.relay ? 0o640 : 0o600, flag: fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_EXCL | fsConstants.O_NOFOLLOW },
      );
      if (this.relay) d.claimAgentFile(mcpConfigPath);
      timer = d.setTimeout(() => { this.timedOut = true; try { this.abort.abort(); } catch {} }, d.limits.turnTimeoutMs);
      const limitsAsked = d.askLimits({ projectKey: this.pinnedScope?.projectKey || null });
      const limitsNow = this.limitsCap ? capTurnLimits(limitsAsked, this.limitsCap, { priced: !this.lockedDown || !!this._ratesFor(this.model) }) : limitsAsked;
      if (this.lockedDown) {
        out = await this._engineGate(limitsNow);
        if (out || !this.chat.titles) this._titleOffline = true;
        if (!out) this._kickoffTitle();
      }
      out = out || await this._attempts(limitsNow, mcpConfigPath, scratchDir);
    } catch (err) {
      out = await this._complete({ kind: 'error', message: err?.message || String(err) });
    } finally {
      if (timer != null) d.clearTimeout(timer);
      if (mcpConfigPath) await d.fs.unlink(mcpConfigPath).catch(() => {});
      if (this._skillBase) { try { await d.removeSkillMount(this._skillBase); } catch {} }
      if (bridges) bridges.disposeAll();
      this.relay = this.commands = this.proxyBridge = this.tabsBridge = null;
      if (this._memoryReads.size) {
        try { await d.recordMemoryUsage(this._memoryReads.events()); }
        catch (err) { console.warn(`[worca-ask] thread ${this.threadId}: memory usage not recorded (${err?.message || err})`); }
      }
    }
    this._kickoffTitle();
    this._kickoffSuggestion();
    return out;
  }

  async _attempts(limitsNow, mcpConfigPath, scratchDir) {
    const d = this.deps;
    for (let attempt = 1; attempt <= 2; attempt += 1) {
      const isRetry = attempt === 2;
      if (isRetry) {
        this._makeReducer();
        if (this.imageNote) this.reducer.addBlock({ kind: 'notice', text: this.imageNote });
        for (const text of this._skillsNotices) this.reducer.addBlock({ kind: 'notice', text });
        this.reducer.addBlock({ kind: 'notice', text: 'Context restored from history' });
        this._persistBlocks();
        this._toolCalls = 0;
        this._spentUsd = 0;
        this._lastUsage = null;
      }
      const said = [];
      const options = buildAskSpawnOptions({
        thread: { id: this.threadId, sessionId: isRetry ? null : this.resumeSessionId },
        turn: {
          prompt: isRetry ? this.restoredPrompt : this.prompt,
          systemPrompt: this.lockedDown ? this.systemPrompt + codexMemoryLine(this.memoryDir) : this.systemPrompt,
          model: this.model,
          effort: this.effort,
          modelEnv: this.engine === 'claude' ? d.resolveModelEnv(this.model) : undefined,
          ...(this.images.length ? { images: this.images } : {}),
          mock: this.mock,
          signal: this.abort.signal,
          onEvent: (e) => {
            if (e && e.type === 'log' && typeof e.text === 'string' && said.length < 20) said.push(e.text.slice(0, 500));
            if (e && e.type === 'session' && !e.init && typeof e.sessionId === 'string' && e.sessionId) {
              this.sessionId = e.sessionId;
              try { d.store.updateThread(this.threadId, { sessionId: e.sessionId }); } catch {}
            }
            if (this.lockedDown) e = this._priced(e);
            this.reducer.push(e);
            if (this.lockedDown) this._watch(e, limitsNow);
            if (this.mcp && e && e.type === 'session' && e.init && Array.isArray(e.mcpServers)) {
              try { this._noteMcpInit(e.mcpServers); } catch {}
            }
          },
        },
        limits: this._spawnLimits(limitsNow, isRetry),
        mcpConfigPath,
        scratchDir,
        memoryDir: this.memoryDir,
        web: this.web,
        relayed: !!this.relay,
        registry: this.mcp,
        ...(this.lockedDown ? { engine: this.engine } : {}),
        commands: this.commands,
        proxy: this.proxyBridge,
        tabs: this.tabsBridge,
        git: d.gitAvailable(),
        ...(this.surfaceLocked ? { composer: true } : {}),
        skills: this.skills && this.skillMount ? { pluginDirs: this.skillMount.pluginDirs, names: this.skillNames } : null,
      });
      if (this.relay) options.asAgent = true;
      try {
        await d.runClaudeImpl(options);
        await this._settle();
        if (this._trippedMessage()) return await this._complete({ kind: 'error', message: this._trippedMessage() });
        const s = this.reducer.snapshot();
        if (/max_turns|max_budget/.test(s.resultSubtype ?? '')) this._limitNotice(s.reason, limitsNow);
        if (this.engine === 'claude' && !s.sawInit && !s.sawAssistant && !s.sawResult && !s.reason && this._cliChecks()) {
          const noAnswer = await this._startTest();
          if (this.abort.signal.aborted && !this.timedOut) return await this._complete({ kind: 'done', status: 'stopped', reason: 'user' });
          if (noAnswer) return await this._complete({ kind: 'error', message: null, errorClass: 'cli', cliFinding: noAnswer, signedOut: false });
        }
        return await this._complete({ kind: 'done', status: s.reason ? 'stopped' : 'done', reason: s.reason ?? null });
      } catch (err) {
        const s = this.reducer.snapshot();
        if (err?.name === 'AbortError' && this._cap) {
          if (this._trippedMessage()) return await this._complete({ kind: 'error', message: this._trippedMessage() });
          this._limitNotice(this._cap, limitsNow);
          return await this._complete({ kind: 'done', status: 'stopped', reason: this._cap });
        }
        if (err?.name === 'AbortError') {
          if (this.timedOut) {
            return await this._complete({ kind: 'error', message: 'timed out after 30 min' });
          }
          return await this._complete({ kind: 'done', status: 'stopped', reason: 'user' });
        }
        if (/max_turns|max_budget/.test(s.resultSubtype ?? '')) {
          this._limitNotice(s.reason, limitsNow);
          return await this._complete({ kind: 'done', status: 'stopped', reason: s.reason });
        }
        if (!isRetry && options.pluginDirs && !s.sawInit && SIDELOAD_REFUSED_RE.test([err?.message || '', ...(s.errors || []), ...said].join('\n'))) {
          this.skills = null;
          if (this._promptWithoutSkills !== null) this.systemPrompt = this._promptWithoutSkills;
          this._skillsNotices = [SKILLS_REFUSED_NOTICE];
          this._makeReducer();
          if (this.imageNote) this.reducer.addBlock({ kind: 'notice', text: this.imageNote });
          for (const text of this._skillsNotices) this.reducer.addBlock({ kind: 'notice', text });
          this._persistBlocks();
          attempt -= 1;
          continue;
        }
        if (!isRetry && this.resumeSessionId
          && (!s.sawInit || s.errors.some((m) => VANISHED_RE.test(m))
            || (this.chat && this.chat.resumeNotFound(err)))) {
          continue;
        }
        if (isRetry) {
          try { d.store.updateThread(this.threadId, { sessionId: null }); } catch {}
        }
        const cli = err?.errorClass === 'cli' && err.cliFinding ? err.cliFinding : null;
        const addr = !cli && err?.errorClass === 'network' && this.engine === 'claude' && !this.mock && (d.checkAddress || cliChecksApply())
          ? await (d.checkAddress ?? checkAddress)(this.model) : null;
        const notInstalled = (err && typeof err.notInstalled === 'string' && err.notInstalled) || null;
        let signedOut;
        let found = null;
        if (!cli && !addr && !err?.errorClass && !notInstalled && !this.timedOut && this._cliChecks()) {
          signedOut = this.engine === 'claude' ? await d.failedBecauseSignedOut({ message: err?.message || String(err), model: this.model }).catch(() => false) : false;
          if (!signedOut) found = await this._startTest();
          if (this.abort.signal.aborted && !this.timedOut) return await this._complete({ kind: 'done', status: 'stopped', reason: 'user' });
        }
        return await this._complete({
          kind: 'error',
          message: err?.message || String(err),
          errorClass: found ? 'cli' : (err?.errorClass ?? undefined),
          notInstalled,
          cliFinding: cli ?? addr ?? found,
          shellCheck: true,
          signedOut,
        });
      }
    }
    return { status: this.status };
  }

  _cliChecks() {
    return !this.mock && (!!this.deps.cliCheck || (this.relay ? shellCheckApplies() : cliChecksApply({ remoteMode: remoteModeOf() })));
  }

  _startTest() {
    return (this.deps.cliCheck ?? checkCli)(this.engine, { force: true }).catch(() => null);
  }

  _kickoffTitle() {
    if (!this.firstTurn || this._titleKicked) return;
    this._titleKicked = true;
    const d = this.deps;
    const aux = this._auxCwd();
    this.titlePromise = Promise.resolve()
      .then(() => (this._titleOffline ? '' : d.generateTitle(this.firstText, {
        cwd: aux.cwd,
        tools: [], strictMcpConfig: true, settingSources: ['project'],
        disableSlashCommands: true, envScrub: true, envAllowlist: [],
        permissionMode: 'dontAsk',
        runModel: this.model,
        ...(this.lockedDown ? { engine: this.engine, askLockdown: true, model: d.askSlot(this.engine)?.model || this.model } : {}),
        onError: ({ model, error }) => console.warn(
          `[worca-ask] thread ${this.threadId}: title generation failed (${model ? `model ${model}` : 'the CLI default model'}): ${error?.message || error}; keeping the fallback title`),
      })))
      .then((generated) => {
        const title = generated || this.deterministicTitle;
        if (!title) return;
        let applied = false;
        try { applied = d.store.setThreadTitle(this.threadId, title, { onlyIf: null }); }
        catch {}
        if (applied) {
          try { d.onOutOfTurn({ type: 'ask-title', title }); } catch {}
        }
      })
      .catch(() => {})
      .finally(aux.done);
  }

  _auxCwd() {
    const d = this.deps;
    const base = this.scratchDir || join(d.worcaHome(), 'tmp', 'ask');
    if (!this.chat || !this.chat.ownFolder) return { cwd: base, done: () => {} };
    const cwd = join(base, this.engine, `aux-${this.threadId}-${Math.random().toString(36).slice(2, 10)}`);
    return { cwd, done: () => rm(cwd, { recursive: true, force: true }).catch(() => {}) };
  }

  _kickoffSuggestion() {
    if (!this.suggest || this.status !== 'done' || this.mock || this.surfaceLocked) return;
    const d = this.deps;
    let model = null;
    try {
      if (!d.suggestionsEnabled() || d.budgetStatus().blocked) return;
      model = d.suggestionModel(this.engine, { chatModel: this.model });
    } catch { return; }
    if (!model) return;
    const ctl = d.claimSuggestion(this.threadId);
    const signal = AbortSignal.any([ctl.signal, AbortSignal.timeout(SUGGESTION_TIMEOUT_MS)]);
    const aux = this._auxCwd();
    this.suggestionPromise = Promise.resolve()
      .then(() => d.generateSuggestion({ userText: this.firstText, replyText: this._replyText }, {
        cwd: aux.cwd,
        model,
        ...(this.lockedDown ? { engine: this.engine, askLockdown: true, rates: this._ratesFor(model) } : {}),
        tools: [], strictMcpConfig: true, settingSources: ['project'],
        disableSlashCommands: true, envScrub: true, envAllowlist: [],
        permissionMode: 'dontAsk',
        signal,
        onCost: ({ costUsd, usage, model: m }) => {
          try {
            d.recordAskCost({
              threadId: this.threadId, messageId: this.assistantMessageId, amountUsd: costUsd,
              tokens: ['input_tokens', 'output_tokens', 'cache_read_input_tokens', 'cache_creation_input_tokens']
                .reduce((a, k) => a + (Number(usage?.[k]) || 0), 0),
              model: m || model, tsMs: d.now(),
            });
          } catch {}
        },
        onError: (err) => console.warn(`[worca-ask] thread ${this.threadId}: suggestion failed (model ${model}): ${err?.message || err}; the default placeholder stays`),
      }))
      .then((text) => {
        if (!text || ctl.signal.aborted) return;
        try { d.onOutOfTurn({ type: 'ask-suggestion', messageId: this.assistantMessageId, text }); } catch {}
      })
      .catch(() => {})
      .finally(() => { try { d.releaseSuggestion(this.threadId, ctl); } catch {} aux.done(); });
  }
}
