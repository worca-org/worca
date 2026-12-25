// src/core/run-harness.mjs
// The engine-agnostic run harness: everything a pipeline run needs regardless of
// which engine sequences the work — construction, the run()/resume() shells,
// run root + worktrees, guardrails, run context, cost limits, recovery, user
// asks, git checkpoints, results, the step ledger + clocks, logs, artifacts,
// events, persistence and the heartbeat.
//
// Engines subclass it and implement six hooks (bottom of the class):
// _resolveTopology, _engineRun, _enginePrePausePoint, _engineRehydrate,
// _bookend (implemented here), _initRunners (no-op here). The graph engine is
// src/core/orchestrator.mjs (class GraphOrchestrator extends RunHarness).
//
// It is an EventEmitter. Consumers (CLI, UI) subscribe to events and drive
// interaction via answer()/stop().

import { EventEmitter } from 'node:events';
import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { join, basename, dirname, resolve, sep, relative } from 'node:path';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { readFile, readdir, stat } from 'node:fs/promises';

import { generateTitle, capTitleWords } from './title.mjs';
import { recordClaudeLimit } from './usage-limits.mjs';
import { createPipeline, today } from './runs/run-create.mjs';
import {
  updatePipelineTitle, appendAudit, appendAuditById, writeState, writeClarify, readPipelineExtras, pipelineRowStamp,
} from './runs/run-record.mjs';
import { slugify } from '../shared/slug.mjs';
import { ENDED_SET } from '../shared/run-status.mjs';
import { recordArtifact } from './runs/artifact-index.mjs';
import {
  claimPipelineOwnership, touchHeartbeat, clearPipelineOwnership, HEARTBEAT_INTERVAL_MS, claimPausedForStop,
  claimForResume, readPipelineForResume,
} from './runs/run-ownership.mjs';
import { upsertSubAgent } from './runs/run-parts.mjs';
import { findPipelineRowById } from './runs/run-rows.mjs';
import { resolveRerunOf, planRefState } from './runs/run-state.mjs';
import { diffNameStatus, diffNumstat, diffPatch, untrackedFiles, untrackedPatch } from './git-info.mjs';
import { clearStaleGitLocks, staleGitLockNote } from './git-lock.mjs';
import { writeFileAtomic } from './fs-atomic.mjs';
import { mayBeThere, openFolder, removeFolderTree } from './real-folder.mjs';
import { entryId, gitPathOf, injectedRecordsOf, openCheckout } from './mount-folder.mjs';
import { copyRegularFile, readRegularText, readRegularTextSync } from './regular-file.mjs';
import { claimPipelineCommand, discardPendingPipelineCommands, controlCheckIntervalMs } from './pipeline-commands.mjs';
import { assembleResults, persistResults, persistDiffPatch, buildPerProject, rollupSummary, joinMemberPatches, savedMemberParts } from './results.mjs';
import { pluginTextLine, reportedAuditLine, reportRunEvent, resolveTaskInput, retryWriteback, sourcePlaceholderTitle, ticketRunTitle } from './sources.mjs';
import { attachmentsNote, fetchTaskAttachments, taskAttachmentName } from './task-attachments.mjs';
import { projectKey, projectStorePath, workspaceStorePath, noProjectWorkDir, isNoProjectWorkDir } from './store.mjs';
import { NO_PROJECT_KEY, NO_PROJECT_NAME, NO_PROJECT_ERRORS, WORK_DIR_NAME, isNoProjectKey } from '../shared/no-project.mjs';
import { parsePlanRef } from '../shared/plan-input.mjs';
import { ownWorkDir } from './no-project-work.mjs';
import { appendDirection, readDirections, pendingDirections, DIRECTIONS_FILE, DIRECTIONS_KIND, DIRECTIONS_CLOSED } from './directions.mjs';
import { worcaHome } from './projects.mjs';
import { normalizeWorkMode, workModeOfRow, folderFiles } from './project-kind.mjs';
import { folderMemberFiles } from './folder-members.mjs';
import { readFolderManifest, folderCopyRoot } from './folder-copy.mjs';
import {
  getProjectsRoot, projectsRootSource, pipelineCostLimitUsd, totalCostLimitUsd, costLimitResetPeriod,
  readSettings as readRawSettings, userTagDimensions, runUserClaudeSettings, awayPerPerson, awayPersonKey,
  effectiveNetworkWait, runLimits,
} from './settings.mjs';
import { hasProjectSetting } from './settings-cascade.mjs';
import { roleOf, roleAuthState, modelForJob } from './model-roles.mjs';
import { roleDefaultFor, ROLE_DEFAULT_HARNESSES } from './role-defaults.mjs';
import { mountDirs, validateMemoryScope, memoryWorkPath, MEMORY_RULES_REL } from './memory-sync.mjs';
import { memoryRoot } from './memory-store.mjs';
import { readCostCapOverride, totalWindowSpendUsd, costWindowStart, recordCostDelta, overCapText } from './cost-budget.mjs';
import {
  readRunManifest, updateRunManifest, appendRunManifestWarnings, rescueModifiedMounts, removeInjectedPaths,
} from './run-manifest.mjs';
import { parseJsonOr } from './json-file.mjs';
import { manifestEngines, manifestWithoutEngines } from '../shared/graph/manifest.mjs';
import { assembleRunContext, renderContextAudit, renderSkillAudit, MCP_GRANT_MODE, skillsRelFor, tracksPath } from './run-context.mjs';
import { createRunLogWriter, RUN_LOG_FILE, RUN_LOG_KIND } from './run-log.mjs';
import { createTelemetryRecorder, TELEMETRY_FILE } from './telemetry/recorder.mjs';
import { dbPath } from './db.mjs';
import { detectTools, probeClaudeCapabilities, explainUnspawnableClaude } from './preflight.mjs';
import { modelLabelOf, resolveStepModels, observeModelCost, resolveModelCost, modelCostConfig, readTeamMetricsPrefs, modelHasBaseUrlRouting, catalogHasModel, engineOfModel, modelRunsOn, modelConnection, modelForEngine, liveCostRates, listCostRates, estimateCost } from './config.mjs';
import { getEngine, selectRunEngine } from './engines/index.mjs';
import { bridgeCallsFor, bridgeCostFor, forgetBridgeTag } from './bridge/telemetry.mjs';
import { readGuardrailSet, defaultGuardrailSetId } from './guardrail-store.mjs';
import { unionGuardrails, guardrailsToPermissionRules, mergePermissionRules } from './guardrails.mjs';
import { collectRequiredSkills, validateSkills, injectSkills, pluginSkillDirs, pluginAssetDirs } from './skills.mjs';
import { isBrowsableKind, BULK_ARTIFACT_THRESHOLD } from '../shared/artifact-kinds.mjs';
import { collectRequiredAssets, stageAssets } from './run-assets.mjs';
import { loadAgentRegistry, DEFAULT_AGENTS_DIR } from './agent-registry.mjs';
import { isAncestor, withoutIgnored } from './worktree.mjs';
import { flagEnabled } from './flags.mjs';
import { runSyncOptions } from './git-sync.mjs';
import { cleanOutcome } from './run-rounds.mjs';
import { SYNC_EXECUTION_ID } from '../shared/graph/constants.mjs';
import { readPluginsLock, pluginCurrentDir } from './plugins-lock.mjs'; // §9.4 disabled-plugin hint
import { classifyError, rateLimitHint, brokerHint, freeDailyHint, limitResetAt, limitScopeOf, untilText } from './recoverable-error.mjs';
import { isPremiumModel } from './model-tiers.mjs';
import { preStepVerdict } from './model-guard.mjs';
import { codexEffortFor } from './engines/codex.mjs';
import { helperEngineFor, isMockEnv } from './model-env.mjs';
import { isNormalized } from './engines/events.mjs';
import { createClaudeNormalizer } from './engines/claude-events.mjs';
import { cachedFreeDailyCounts } from './openrouter-free.mjs';
import { withBillTo, currentBillTo } from './billing.mjs';
import { claimRunExtras, shareFailureReason } from './agent-pool.mjs';
import { brokerEnabled, brokerInfo, personSlots } from './broker-client.mjs';
import { mockEnabled } from './claude-runner.mjs';
import { DEFAULT_BIN as CLAUDE_DEFAULT_BIN } from './engines/claude.mjs';
import { selectExecEnv } from './exec-env/index.mjs';
import { priceRelayUsage, relayUsageTotal } from './exec-env/relay-usage.mjs';
import { modelSlot, manifestModels, manifestNeedsModel, missingCredentials, describeMissing } from './broker-routing.mjs';
import { syncPluginSlots } from './plugin-broker-slots.mjs';
import { recoveryDelayMs, sleepAbortable } from './recovery-backoff.mjs';
import { abortError, isAbort } from './async-util.mjs';
import {
  resolveFailure, isTerminal, markTerminal, answerFromDecision,
  REASON, pauseConsequences, describePauseReason, RECOVERY_MAX_AUTO_ATTEMPTS,
} from './failure-policy.mjs';
import { recordRunMetrics } from './metrics/record.mjs';
// Team policy (team-policy design §6–§7): the document a run's cost gates fold in, its
// per-run state, and the off-policy findings the run log names at start.
import { resolveProjectPolicy, resolveWorkspacePolicy } from './policy/sync.mjs';
import { teamRunDiscover } from './git-free/team-repo.mjs';
import { fieldsForRun, effectiveCap, deviationsFor, mcpDeviations, skillDeviations } from './policy/effective.mjs';
import { overlayStepModels } from './run-overlay.mjs';
import { writePolicyState, hasPipelineOverride, readTotalAck } from './policy/state.mjs';
import { installedPluginsMap, WORCA_VERSION as POLICY_WORCA_VERSION } from './policy/local.mjs';
import { userClaudeSignIn } from './claude-user-settings.mjs';
import { readRunTags } from './run-tags-store.mjs';
import { missingRequired } from '../shared/tag-dimensions.mjs';
import { byActor } from './identity.mjs';
import { DEFAULT_WORKFLOW_ID, capabilitiesOf } from './graph/builtin-workflows.mjs';
import { agentIdentity } from './agent-user.mjs';
import { resolveRegistry, requiredOf, toolNameLimitFor, skipReasonText } from './mcp/registry.mjs';
import { loadCatalog } from './mcp/catalog.mjs';
import { tryProfileOf } from './workflow-tests/try-profile.mjs';
import { MCP_STARTUP_MS } from './mcp/timeouts.mjs';
import { keepListNames } from './mcp/keep-list.mjs';
import { expandMcpDenyRules } from './mcp/deny.mjs';
import { resolveSkillRegistry, requiredSkillsOf, SKILL_CAP } from './skills-registry/resolve.mjs';
import { materializeSkillMount } from './skills-registry/mount.mjs';
import { skillHostFacts } from './skills-registry/host.mjs';
import { SKILL_PROBLEM_REASONS, skillSkipMessage, skillSkipReasonText, skillLayerText, skillHooksIgnoredText } from './skills-registry/texts.mjs';
import { skillMdFields } from './skills-registry/inspect.mjs';
import { createRedactor } from './redact.mjs';
import { readCommitSummary } from './commit-message.mjs';
import { finalizeWorkspaceScan, WORKSPACE_GRAPH_FILE } from './workspace-scan-run.mjs';
import { readWorkspaceMap, resynthBlocker } from './workspaces.mjs';
import { STORED_MAP_FILE } from './workspace-map/join.mjs';
import { redactSecrets } from '../shared/workspace-map/redact.mjs';
import { proseHead, redactAskText } from './ask/redact.mjs';
// Night mode (src/core/night/*): a decider answers the open question while the user is away.
import { effectiveNightConfig } from './night/effective.mjs';
import { PLAN_ASK_KIND } from '../shared/ask-kinds.mjs';
import { NIGHT_ACTOR, NIGHT_TOGGLES } from './night/config.mjs';
import { acquireRunSlot } from './run-slots.mjs';
import { probeTargetForModel, probeReachable, hostOf } from './upstream-probe.mjs';
import { waitForNetwork, NETWORK_ACTOR } from './network-wait.mjs';
import { MCP_TOOL_NAME_400_RE, MCP_TOOL_NAME_TOO_LONG } from '../shared/mcp-tool-name.mjs';
import { usageLimitSwitches, engineList, engineReportsCost } from '../shared/engine-switch.mjs';
import { splitTurnCost, splitCarried, reconcileTurn, usageTokens } from './session-cost.mjs';
import { sessionHostEvent, sessionAuditLine } from './session-trace.mjs';
import { effortOn, connectionLabel } from '../shared/connections.mjs';
import { readyEnginesCached } from './engines/ready-cache.mjs';
import { ENGLISH_GIT, gitAvailable, gitMissingResult, wholeAnswer } from './git-available.mjs';
import { abortedGit, guardedGitEnv } from './git-guard.mjs';
import { stripHostCredentials } from './host-credentials.mjs';

// worca-cc repo root; holds skills/. fileURLToPath, never URL.pathname: the
// latter is `/C:/…` on Windows and %-encoded everywhere (see DEFAULT_AGENTS_DIR
// in agent-registry.mjs, which is the single source for the built-in agents dir).
const REPO_ROOT = fileURLToPath(new URL('../../', import.meta.url));
/** "14:05" in local time, for log and prompt text. */
const hhmm = (ms) => new Date(ms).toTimeString().slice(0, 5);

/** The disabled plugin that ships `<subdir>/<key>.meta.json`, or null. Shared by the
 *  agent preflight (`agents`) and the orchestrator's script preflight (`scripts`). */
export function findDisabledPluginFor(key, subdir = 'agents') {
  try {
    const lock = readPluginsLock();
    for (const name of Object.keys(lock).sort()) {
      if (!lock[name] || lock[name].enabled !== false) continue;
      const dir = join(pluginCurrentDir(name), subdir);
      let files;
      try { files = readdirSync(dir); } catch { continue; }
      for (const f of files) {
        if (!f.endsWith('.meta.json')) continue;
        try {
          if (JSON.parse(readFileSync(join(dir, f), 'utf8'))?.key === key) return name;
        } catch { /* malformed sidecar: skip */ }
      }
    }
  } catch { /* no home / unreadable lock */ }
  return null;
}

// The setup stage while a git run makes its worktree: defined in a leaf module the workflow-test runner reads, re-exported here.
import { WORKTREE_STAGE } from './setup-stages.mjs';
import { ERR_STREAM, errStreamAttr, firstLine, clip, clipMiddle, autoChoice, autoAnswerPayload } from './run-text.mjs';
import { reviewReasonSentence } from '../shared/reviewer-stop-words.mjs';
import { nightDeskOf } from './night/harness-night.mjs';
import * as harnessExec from './exec-env/harness-exec.mjs';
import * as engineGate from './run-engine-gate.mjs';
import * as runMemory from './run-memory.mjs';
import * as runFolders from './run-folder-members.mjs';
import * as codeGraph from './run-code-graph.mjs';
import * as mergeBases from './run-merge-bases.mjs';
import * as gitSetup from './run-git-setup.mjs';
import * as runTeardown from './run-teardown.mjs';
export { WORKTREE_STAGE, errStreamAttr, firstLine, clip, clipMiddle, autoChoice, autoAnswerPayload };

/** Consecutive failed state writes that pause a running run (3.6). */
const PERSIST_FAILURE_PAUSE = 3;

/** A consumed resume point as a RUNNING row keeps it (E5): the position, minus the pause's own fields. */
function runningPoint(rp) {
  if (!rp || typeof rp !== 'object') return null;
  // confirmedModels stays: a confirmation is run-scoped (#1450).
  const { pauseReason, pauseDetail, lastAction, limitEngine, limitResetAt, pausedBy, modelConfirm, limitModel, limitScope, ...kept } = rp;   // eslint-disable-line no-unused-vars
  return kept;
}

/** #620: the `branch.resolves` marker of a Resolve-in-a-pipeline run, or null. */
const validResolves = (r) => (r && typeof r === 'object' && typeof r.runId === 'string' && r.runId
  ? { runId: r.runId, member: typeof r.member === 'string' && r.member ? r.member : null } : null);

/** A conflict run's `branch.mergeIn` (the ref its brief tells the agent to merge), or null. Server-only (the run start's origin.mergeIn),
 *  never from HTTP. The ref reaches git argv, so it is a plain ref name: no leading '-', no '..'. */
const validMergeIn = (m) => {
  const ref = m && typeof m === 'object' ? m.ref : null;
  if (typeof ref !== 'string' || ref.length < 1 || ref.length > 200) return null;
  if (!/^[A-Za-z0-9._\/-]+$/.test(ref) || ref.startsWith('-') || ref.includes('..')) return null;
  return { ref };
};

/** Shaper s5 (D4, D21): the `branch.roundOf` marker of a round, or null. Server-only (the run start's origin.roundOf), never from HTTP.
 *  A Watch PR fix round also keeps `by: 'watch'`, its trigger `kinds` and its `outcome`, so a resume keeps them. */
const ROUND_KINDS = new Set(['checks', 'comments', 'changes', 'conflict', 'behind']);
const validRoundOf = (r) => {
  if (!(r && typeof r === 'object' && typeof r.pipelineId === 'string' && r.pipelineId && Number.isInteger(r.round) && r.round >= 2)) return null;
  const out = { pipelineId: r.pipelineId, round: r.round, request: typeof r.request === 'string' ? proseHead(r.request, 200) : '' };
  if (r.by === 'resolve') out.by = 'resolve';
  if (r.by === 'watch') { out.by = 'watch'; out.kinds = (Array.isArray(r.kinds) ? r.kinds : []).filter((k) => ROUND_KINDS.has(k)); }
  const o = cleanOutcome(r.outcome);
  if (o) out.outcome = o;
  return out;
};

/** Round a USD amount to 4 decimals (tenth-of-a-cent) to avoid float drift. */
export function roundUsd(n) {
  return Math.round((Number(n) || 0) * 1e4) / 1e4;
}

/** Session records a pause or a crash must find in the row (Task 43; C43: `member_bound` keeps an epoch's first host id). */
const SESSION_PERSIST_KINDS = new Set(['open', 'degrade', 'member_bound', 'turn_end', 'rotate', 'restart', 'pause', 'close']);

/** The attached-requirements option as a fresh list of plain copies: anything that is not a list of objects is none. */
function attachedList(raw) {
  return Array.isArray(raw) ? raw.filter((item) => item && typeof item === 'object').map((item) => ({ ...item })) : [];
}

/** A usage of either shape (API, the session demux's {in,out,cr,cw}, Ask's) with the API keys config.mjs resolveModelCost
 *  prices, `cache_creation` buckets kept (session groups, Task 42). */
function apiUsage(u) {
  if (!u || typeof u !== 'object') return null;
  const t = usageTokens(u);
  return { ...u, input_tokens: t.in, output_tokens: t.out, cache_read_input_tokens: t.cr, cache_creation_input_tokens: t.cw };
}

/**
 * Sum per-step costUsd into the pipeline total, rounded ONCE so the total is
 * exactly Σ steps (avoids the drift of independently rounding a separate running
 * total on every add). Absent/NaN step costs are ignored.
 * @param {Array<{costUsd?:number}>} steps
 * @returns {number}
 */
export function sumStepCosts(steps) {
  let sum = 0;
  for (const s of Array.isArray(steps) ? steps : []) {
    if (Number.isFinite(s?.costUsd)) sum += s.costUsd;
  }
  return roundUsd(sum);
}

/**
 * Sum per-step active processing time (ms) into the pipeline total. Only the
 * FINALIZED activeMs is summed here; a still-running step's tail is added live
 * by consumers (liveActiveMs / the UI). Absent/NaN values are ignored. No
 * rounding (durations are integer ms).
 * @param {Array<{activeMs?:number}>} steps
 * @returns {number}
 */
export function sumStepActive(steps) {
  let sum = 0;
  for (const s of Array.isArray(steps) ? steps : []) {
    if (Number.isFinite(s?.activeMs)) sum += s.activeMs;
  }
  return sum;
}

/**
 * The run clock a resumed run continues from. A row with no figure (a run saved before the
 * clock existed) continues from its summed step time, so its headline does not restart near 0.
 * Otherwise the folded figure plus the tail a crash never folded: work up to `anchor` (the last
 * heartbeat, or the pause stamp), never past `now`; the rest of the gap was parked.
 * @param {{elapsedMs?:number, elapsedSince?:number|null, anchor:number, now:number, stepSum:number}} p
 * @returns {number}
 */
export function resumedElapsedMs({ elapsedMs, elapsedSince, anchor, now, stepSum }) {
  if (!(elapsedMs > 0) && elapsedSince == null) return stepSum;
  const tail = elapsedSince != null && Number.isFinite(anchor) ? Math.max(0, Math.min(anchor, now) - elapsedSince) : 0;
  return (elapsedMs || 0) + tail;
}

export { isAbort };

/** Pause sentinel: thrown to unwind _dispatch when pause() was requested. */
export function pauseErr() {
  const e = new Error('paused');
  e.name = 'PauseError';
  return e;
}

export function isPause(err) {
  return !!err && err.name === 'PauseError';
}

export function rel(base, p) {
  if (!p) return '';
  const b = resolve(base);
  const full = resolve(p);
  // Native separator: resolve() yields backslashes on Windows, where a '/'
  // comparison never matched and every tool-call log line carried the full path.
  return full.startsWith(b + sep) ? full.slice(b.length + 1) : full;
}

// ── shared pure helpers (agent-event/telemetry block) ─────────────────────────

/** JSON round-trip clone; drops functions/undefined. Bus channels and resolved
 *  plan nodes are plain data, so this is lossless for them. */
export function jsonClone(v) {
  return v == null ? null : JSON.parse(JSON.stringify(v));
}

/**
 * Describe the tool calls in a stream-json `assistant` event as readable
 * one-liners (e.g. `Read src/app.js`, `Bash npm test`). Returns [] for events
 * with no tool_use blocks — tool_result echoes, the system init event — so the
 * caller drops them instead of logging a contentless envelope type.
 */
// Max chars for the sub-agent label inside the "[role ▸ label]" tag. Deliberately
// shorter than toolTarget's 60-char Task clip: that 60 governs the parent's own
// "→ Task <desc>" debug line, which has a whole row to itself; this 40 governs the
// label embedded inside "[role ▸ label]", which shares a single flex row (web) and
// sits inline in the terminal, so it must stay compact. The two clips are
// independent on purpose — a long description may render at ≤60 on the parent line
// and ≤40 inside the child tag.
const SUBAGENT_LABEL_MAX = 40;

/**
 * Which model id prices a sub-agent. The child runs inside the parent node's CLI
 * invocation — same endpoint, same price — so the parent's dispatched model is the
 * default. A Task input MAY name its own model; that only changes the price when
 * the named model carries an explicit cost override of its own (a bare alias like
 * 'haiku' resolves to nothing and must not drop the parent's override).
 * @param {unknown} inputModel  the Task/Agent tool_use input's `model`, if any
 * @param {string|undefined} parentModel  the parent node's dispatched model
 * @returns {string|null}
 */
function subAgentCostModel(inputModel, parentModel) {
  const own = typeof inputModel === 'string' && inputModel.trim() ? inputModel.trim() : null;
  try { if (own && modelCostConfig(own)) return own; } catch { /* catalog read is best-effort */ }
  return parentModel ?? null;
}

// Max chars for a Bash call's own `description` (#911 slice 3, flag commandSummaries): the run log's
// Summaries mode shows it in place of the command. One line in the Logs pane; the command keeps its 80.
const BASH_DESC_MAX = 120;

/** One `→ Tool target` line per call of a normalized `tool` event, plus the Bash call's own
 *  description as `desc` when the agent gave one (Claude Code does; Codex and Cursor never do). */
function describeToolUses(calls, projectDir) {
  return calls.filter((c) => typeof c.name === 'string').map((c) => {
    const target = toolTarget(c.name, c.input, projectDir);
    const text = target ? `${c.name} ${target}` : c.name;
    const d = c.name === 'Bash' && typeof c.input?.description === 'string' ? clip(c.input.description, BASH_DESC_MAX) : '';
    const out = d ? { text, desc: d } : { text };
    return typeof c.toolUseId === 'string' ? { ...out, toolUseId: c.toolUseId } : out;
  });
}

/**
 * Describe the results of a normalized `toolResult` event as short outcome one-liners that name the
 * call they answer: `<call text> ok` / `<call text> failed`, where `<call text>` is exactly what
 * describeToolUses logged on the `→` line, looked up by tool_use id in `calls` (Map<`scope\0id`, text>, consumed
 * as it is used; `scope` is the execution id, since Codex ids repeat across concurrent executions). Claude ids all start with the same prefix, so the id itself cannot tell calls apart.
 * A result whose call was never seen reads `tool ok` / `tool failed`, then the id's last 6 chars when it has one. The
 * `← ` arrow prefix is added by the caller.
 */
function describeToolResults(results, calls, scope = '') {
  return results.map((r) => {
    const id = typeof r.toolUseId === 'string' ? r.toolUseId : '';
    const key = `${scope}\u0000${id}`;
    const known = id ? calls.get(key) : undefined;
    if (known !== undefined) calls.delete(key);
    const outcome = r.isError ? 'failed' : 'ok';
    if (known !== undefined) return `${known} ${outcome}`;
    return id ? `tool ${outcome} ${id.slice(-6)}` : `tool ${outcome}`;
  });
}

/**
 * Describe a normalized `retry` event: the CLI retried a failed API call on its own
 * (for Claude, the `system`/`api_retry` frame, its ONLY report of it: no text, nothing
 * on stderr). `reason` is the CLI's category ('overloaded', 'rate_limit', …, or
 * 'unknown'); the error message itself is not carried. A status-less 'unknown' is a
 * request that never got an HTTP response — a timeout or a dropped connection.
 */
function describeApiRetry(e) {
  const secs = (ms) => `${(Number(ms) / 1000).toFixed(1)}s`;
  const category = typeof e.reason === 'string' && e.reason ? e.reason : 'unknown';
  let reason = e.httpStatus != null
    ? `${category} (HTTP ${e.httpStatus})`
    : category === 'unknown' ? 'no HTTP response (timeout or connection error)' : category;
  if (Number.isFinite(e.waitedMs)) reason += ` after ${secs(e.waitedMs)}`;
  const of = Number.isFinite(e.maxRetries) ? `/${e.maxRetries}` : '';
  const wait = Number.isFinite(e.delayMs) ? ` in ${secs(e.delayMs)}` : '';
  return `API call failed: ${reason}; retry ${e.attempt ?? '?'}${of}${wait}`;
}


/** A short, human-readable target for a tool call (file, command, pattern…). */
function toolTarget(name, input, projectDir) {
  if (!input || typeof input !== 'object') return '';
  switch (name) {
    case 'Read':
    case 'Write':
    case 'Edit':
    case 'MultiEdit':
    case 'NotebookEdit':
      return rel(projectDir, input.file_path || input.path || input.notebook_path || '');
    case 'Bash':
      return clip(input.command, 80);
    case 'Grep':
      return input.pattern
        ? `"${input.pattern}"${input.path ? ' ' + rel(projectDir, input.path) : ''}`
        : '';
    case 'Glob':
      return input.pattern || '';
    case 'Task':
    case 'Agent':
      return clip(input.description || input.prompt, 60);
    case 'WebFetch':
    case 'WebSearch':
      return clip(input.url || input.query, 60);
    default:
      return '';
  }
}

// ── Skill / MCP-tool capture (for the Sub-agents dropdown pills) ──────────────
// Pills surface ONLY named skills (the Skill tool) and MCP server tools
// (mcp__<server>__<tool>). Core file/bash/search/web tools and the sub-agent
// spawn tools (Task/Agent) are NOT skills. Labels are kind-tagged strings —
// "skill:<name>" / "mcp:<server>:<tool>" (or "mcp:<server>" when a name carries
// no tool token) — so the set dedups cleanly and the UI styles the kinds without
// a second field. Capped per agent, and the cap is SURFACED (see mergeSkills).
//
// §7.1: 64, raised from 24 because per-tool granularity multiplies distinct
// labels (one MCP server can contribute a dozen tools to one agent).
export const SKILLS_MAX = 64;

/** The overflow SENTINEL that makes the cap visible instead of silent: an
 *  `overflow:<n>` entry rides inside the same V6 `skills` array (zero schema
 *  change; to storage it is one more opaque string) and the UI renders it as a
 *  muted `+N more` pill. Because it rides the array it re-enters mergeSkills as
 *  part of `existing` on every later merge, so the merge is sentinel-aware. */
const OVERFLOW_RE = /^overflow:(\d+)$/;

/** Display server token for an MCP tool name `mcp__<server>__<tool>`: strip a
 *  leading `plugin_`, then collapse consecutive duplicate words. */
function mcpServerLabel(name) {
  const parts = String(name).split('__');
  let server = (parts[1] || '').trim();
  if (!server) return '';
  server = server.replace(/^plugin_/, '');
  const words = server.split('_').filter(Boolean);
  const collapsed = words.filter((w, i) => w !== words[i - 1]); // playwright_playwright -> playwright
  return collapsed.join('_') || server;
}

/** Kind-tagged pill label for ONE tool_use block, or '' if it is not a skill /
 *  MCP tool. The Skill slug key is read defensively (the one stream-json detail
 *  not pinned by a fixture). */
export function skillLabel(name, input) {
  if (typeof name !== 'string') return '';
  if (name === 'Skill') {
    const raw = input && typeof input === 'object'
      ? (input.skill ?? input.name ?? input.command ?? input.skill_name) : '';
    const slug = typeof raw === 'string' ? raw.trim() : '';
    return slug ? `skill:${slug}` : '';
  }
  if (name.startsWith('mcp__')) {
    // §7.1: keep the TOOL token — `mcp__<server>__<tool>` -> `mcp:<server>:<tool>`.
    // A tool token may itself contain `__`, so rejoin everything past the server
    // (`mcp__srv__deep__nested` -> tool `deep__nested`). §5.5's `__`-normalization
    // is what keeps the server segment unambiguous for every merged server.
    const server = mcpServerLabel(name);
    if (!server) return '';
    const tool = name.split('__').slice(2).join('__');
    return tool ? `mcp:${server}:${tool}` : `mcp:${server}`;  // legacy shape when no tool token
  }
  return ''; // Read/Write/Edit/Bash/Grep/Glob/Task/Agent/WebFetch/WebSearch/… excluded
}

/** All kind-tagged skill labels in ONE `tool` event's calls (deduped within the
 *  turn, order-preserving). */
function extractSkillLabels(calls) {
  const out = [];
  const seen = new Set();
  for (const c of calls) {
    const label = skillLabel(c.name, c.input);
    if (label && !seen.has(label)) { seen.add(label); out.push(label); }
  }
  return out;
}

// ── graphify CLI-invocation counter ──────────────────────────────────────────
// Counts how many times a Bash command INVOKES the `graphify` CLI, as opposed to
// merely mentioning the word (reading graphify-out/, grepping for "graphify", rm
// graphify-out). Match `graphify` only at a COMMAND position: string start, after a
// shell separator (; | & && || newline or subshell `(`), or after leading VAR=val
// env assignments — optionally path-prefixed (~/.local/bin/graphify) — and followed
// by whitespace or end-of-string, so `graphify-out` (next char `-`) never matches.
// Known gaps (rare; documented, not counted): `npx graphify`, `python -m graphify`,
// `sh -c "graphify …"` — graphify there is an argument, not the command word.
function graphifyCalls(cmd) {
  // Word by word, not one pattern: its nested repeats read a long command again from every separator.
  const words = [...cmd.trim().matchAll(/(\s*)(\S+)/g)].map((m) => ({ text: m[2], line: m[1].includes('\n') }));
  // ends[i]: the `graphify` a command starting at word i runs, past its VAR=val words; -1 when it runs another program.
  const ends = new Array(words.length + 1).fill(-1);
  for (let i = words.length - 1; i >= 0; i -= 1) {
    if (/^\w+=\S/.test(words[i].text)) ends[i] = ends[i + 1];
    if (ends[i] < 0 && /^(?:[^;&|()]*\/)?graphify$/.test(words[i].text)) ends[i] = i;
  }
  let n = 0; let command = true;
  for (let i = 0; i < words.length; i += 1) {
    const { text, line } = words[i];
    let end = command || line ? ends[i] : -1;
    if (end < 0 && /[;&|(]\w+=\S/.test(text)) end = ends[i + 1];
    if (end < 0 && /[;&|(](?:[^;&|()]*\/)?graphify$/.test(text)) end = i;
    if (end >= 0) { n += 1; i = end; }
    command = end < 0 && /[;&|(]$/.test(text);
  }
  return n;
}

/** How many graphify CLI invocations the Bash calls of ONE `tool` event
 *  contain (0 when none). Pure + module-scoped. */
function countGraphifyBashCalls(calls) {
  let n = 0;
  for (const c of calls) {
    if (c.name !== 'Bash') continue;
    const cmd = c.input?.command;
    if (typeof cmd !== 'string') continue;
    n += graphifyCalls(cmd);
  }
  return n;
}

/**
 * Union `incoming` into `existing` (order-preserving, deduped, capped) with the
 * §7.1 overflow-sentinel semantics, so the cap is a SURFACED truncation and not a
 * silent gap. Returns the NEW array when it grew, else null (caller skips
 * persist/emit — unchanged contract).
 *
 * 1. STRIP every `overflow:<n>` from `existing`, remembering the largest `n` as a
 *    monotonic floor. Sentinels arriving in `incoming` (a snapshot-rebuild merge
 *    of two persisted arrays) are likewise never labels: skipped in the union,
 *    their `n` folded into the same floor.
 * 2. UNION real labels, capping at SKILLS_MAX counting REAL labels only — the
 *    sentinel never consumes a cap slot. Count the DISTINCT incoming labels the
 *    cap rejected this merge.
 * 3. overflow = floor + rejected; when > 0 append EXACTLY ONE sentinel, LAST.
 * 4. "Grew" = more real labels than before, OR a larger overflow count.
 */
export function mergeSkills(existing, incoming) {
  const inc = Array.isArray(incoming) ? incoming : [];
  if (!inc.length) return null;
  const base = Array.isArray(existing) ? existing : [];

  // (1) Strip `existing`'s sentinels; its largest n is the floor to carry forward.
  const real = [];
  let wasOverflow = 0;                       // what `existing` itself recorded (the growth baseline)
  for (const x of base) {
    const m = OVERFLOW_RE.exec(String(x));
    if (m) { wasOverflow = Math.max(wasOverflow, Number(m[1])); continue; }
    real.push(x);
  }
  let floor = wasOverflow;

  // (2) Union real labels; the cap counts real labels only.
  const seen = new Set(real);
  const rejected = new Set();
  const out = real.slice();
  for (const x of inc) {
    const m = OVERFLOW_RE.exec(String(x));
    if (m) { floor = Math.max(floor, Number(m[1])); continue; }   // a sentinel, never a label
    if (seen.has(x) || rejected.has(x)) continue;                 // dedup, incl. repeated rejects
    if (out.length >= SKILLS_MAX) { rejected.add(x); continue; }
    seen.add(x); out.push(x);
  }

  // (3) Exactly one sentinel, always last.
  const realAfter = out.length;
  const overflow = floor + rejected.size;
  if (overflow > 0) out.push(`overflow:${overflow}`);

  // (4) Growth is either a new real label or a risen overflow count.
  return (realAfter > real.length || overflow > wasOverflow) ? out : null;
}

/** Longest pause detail we persist/broadcast (the run log keeps the full text). */
export const PAUSE_DETAIL_MAX = 400;

/** The human detail a converted failure pauses with: the WHOLE message, whitespace-
 *  collapsed and middle-clipped — the runner frames failures as "claude exited with
 *  code N: <cause>" with the cause at the END, so a head-only clip would drop it.
 *  Never empty: every consumer prints it verbatim. */
export function errorDetail(err, max = PAUSE_DETAIL_MAX) {
  const message = err == null ? '' : (err.message ?? String(err));
  return clipMiddle(message, max) || 'unknown error';
}

/** A snapshot row the scheduler marked 'error' is TERMINAL to reattach() — the node
 *  would never re-fire and a resumed run would quiesce to a false done. Under the
 *  errors-pause policy such a row can only come from a failure that bypassed the
 *  adapter's conversion. failExecution's fail-fast abort also settles every
 *  in-flight sibling as 'skipped' (TERMINAL too), so when an error row is present the
 *  skipped rows are its collateral and are re-armed with it; a snapshot WITHOUT an
 *  error row is returned by identity (its skipped rows are legitimate). */
export function scrubErrorRows(snapshot) {
  if (!snapshot || !Array.isArray(snapshot.execs)) return snapshot ?? null;
  if (!snapshot.execs.some((e) => e && e.status === 'error')) return snapshot;
  const execs = snapshot.execs.map((e) => {
    if (!e || (e.status !== 'error' && e.status !== 'skipped')) return e;
    const { error: _dropped, ...rest } = e;
    return { ...rest, status: 'paused' };
  });
  return { ...snapshot, execs };
}

/**
 * Normalize an answer payload from answer()/auto into [{id, choice}].
 * Accepts { answers:[{id,choice}] } or a bare array. Fills any missing
 * questions with their first option so downstream never sees gaps.
 */
export function normalizeClarifyAnswer(payload, questions) {
  // A form answer is `{form, version, values}` and is NEVER flattened here: the
  // "fill with the first option" fallback below is legacy-kind only (spec §5).
  if (payload && typeof payload === 'object' && typeof payload.form === 'string' && payload.values) return [];
  const arr = Array.isArray(payload?.answers)
    ? payload.answers
    : Array.isArray(payload)
      ? payload
      : [];
  const byId = new Map();
  for (const a of arr) {
    if (a && a.id != null) byId.set(String(a.id), String(a.choice ?? ''));
  }
  return (questions || []).map((q) => ({
    id: q.id,
    choice: byId.has(q.id)
      ? byId.get(q.id)
      : (q.options && q.options.find((o) => o && o.trim())) || '',
  }));
}

// Upper bound for one RunHarness._git call. Matches worktree.mjs's slow-git
// budget (SLOW_GIT_TIMEOUT_MS): `diff --cached` on a large agent change is the
// slowest command issued here, and it legitimately takes seconds, never minutes.
const HARNESS_GIT_TIMEOUT_MS = 120_000;

// MCP registry §10: a result error the first-party API gives a tool name over the limit, and the
// run warning it maps to (put back after a resume re-assembly, like the mcpStatus lines). Bounded
// quantifiers and clipped text: it runs in the server process on every error result's text. One
// definition with Ask's muted line (ask/turn.mjs): src/shared/mcp-tool-name.mjs.
const MCP_NAME_400_RE = MCP_TOOL_NAME_400_RE;
const MCP_NAME_WARNING = MCP_TOOL_NAME_TOO_LONG;
// P1: the folder copy's own run warnings, re-added after _assembleContext rewrites run.json.warnings.
const FOLDER_COPY_WARNING_RE = /^(left \d+ (unreadable item\(s\)|symbolic link\(s\)) out of the copy|some paths in the copy are longer than 260 characters)/;

/** §10: the run warning for a registry copy's `system/init` status; null when it is not a problem. */
function mcpStatusWarning(name, status, setName) {
  const set = setName ? ` (set ${setName})` : '';
  if (status === 'failed' || status === 'needs-auth') return `${name}: failed to connect (token, URL or command); run Test ${setName ? `in Connectors › ${setName}` : 'on the Connectors page'}`;
  if (status === 'disabled') return `${name}: disabled by your Claude Code settings${set}`;
  if (status === 'absent') return `${name}: blocked by managed MCP policy${set}`;
  return null;
}

/** What stopPaused() must NOT take from a paused row's saved state (readPipelineForResume().state).
 *  Everything else goes back onto this.state, so every column writeState's upsert rewrites
 *  survives the stop — a denylist on purpose: an allowlist would silently reset a column added
 *  later (a $0 total, an empty step ledger). Skipped: the status and pause bookkeeping the stop
 *  replaces, the identity the constructor owns, and read-side extras that are not run state. */
const PAUSED_STATE_SKIP = new Set([
  'id', 'status', 'updatedAt', 'resumePoint', 'pauseReason', 'pauseDetail', 'lastAction', 'modelConfirm', 'limitModel', 'limitScope',
  'projectDir', 'projectKey', 'resumable', 'scheduledFor', 'scheduleId', 'active', 'gate', 'changes', 'reviewStop',
]);

/** The code of a resume's refusal when a checkout it needs is gone (_reattachCheckouts). */
const CHECKOUT_GONE = 'CHECKOUT_GONE';

/** Whose answer a text or result belongs to: the step execution, or the role on the legacy path that has no attr. */
const answerKey = (role, attr) => attr?.executionId ?? role;
/** The same text but for whitespace (a harness joins its messages with '\n' or a blank line). */
const sameText = (a, b) => String(a).replace(/\s+/g, ' ').trim() === String(b).replace(/\s+/g, ' ').trim();

export class RunHarness extends EventEmitter {
  constructor(opts) {
    super();
    this.opts = opts || {};
    // P3: a run without a project works only in its own <worcaHome>/runs/<id>/work — never process.cwd().
    this._noProject = this.opts.resume?.row ? isNoProjectKey(this.opts.resume.row.project_key) : this.opts.workMode === 'none';   // a resume: the row decides, never the caller
    if (this._noProject) {
      const pid = this.opts.pipelineId || this.opts.resume?.row?.id || '';
      if (!pid) throw new Error('a run without a project needs its pipeline id');
      if (this.opts.workspace) throw new Error('a run without a project cannot be a workspace run');
      if (this.opts.projectDir && !(isNoProjectWorkDir(this.opts.projectDir) && basename(dirname(resolve(this.opts.projectDir))) === pid)) throw new Error('a run without a project works only in its own work folder');
      this.opts = { ...this.opts, projectDir: noProjectWorkDir(pid), workMode: 'none', projectKey: NO_PROJECT_KEY };
    } else if (!this.opts.resume && !this.opts.workspace && isNoProjectWorkDir(this.opts.projectDir || process.cwd())) {
      // P3-D11 backstop for every caller (CLI --project, the cwd, a script): a run's work folder is never a git or
      // folder project — it would take the reserved key and `git init` inside another run's work/.
      throw new Error(NO_PROJECT_ERRORS.register);
    }

    // ── Workspace mode (opt-in; absent => single-project, every path unchanged) ──
    // A workspace run targets 2+ member projects (sorted by projectKey). The scalar
    // projectDir/workDir below point at the PRIMARY (members[0]) so every existing
    // call site that reads them keeps working; per-project data lives in the maps.
    this.workspace = this.opts.workspace || null;
    this.isWorkspace = !!this.workspace;
    this.workspaceKey = this.workspace?.key || null;
    // Single-project runs synthesize a ONE-element member array so every
    // downstream map (workDirs / branchInfos / checkpointRefs / state.branches) has
    // exactly one shape in both modes. projectKey is worktree-location-independent
    // and falls back to the resolved path for a non-git dir (store.mjs), so it is
    // the same value the first _persist already derives — no new identity. The
    // synthesized projectName is pinned to basename(resolve(projectDir)) so it can
    // never leak `undefined` into a branch slug.
    this.members = Array.isArray(this.workspace?.projects)
      ? this.workspace.projects
          .map(({ workMode, ...m }) => ({ ...m, ...(workMode === 'folder' ? { workMode: 'folder' } : {}) }))   // P5: absent = git
          .sort((a, b) => (a.projectKey < b.projectKey ? -1 : a.projectKey > b.projectKey ? 1 : 0))
      : (() => {
          const dir = resolve(this.opts.projectDir || process.cwd());
          return [{ projectKey: this.opts.projectKey ?? (this.opts.resume?.row && workModeOfRow(this.opts.resume.row) !== 'git' ? this.opts.resume.row.project_key : undefined) ?? projectKey(dir), projectName: basename(dir), projectDir: dir }];
        })();
    if (this._noProject) this.members[0].projectName = NO_PROJECT_NAME;
    this.memberByKey = new Map(this.members.map((m) => [m.projectKey, m]));
    // P1 (CONTRACT §2): 'git' (a worktree) | 'folder' (a copy, then Apply) | 'none' (P3). A resume or a stop reads the
    // RECORDED mode (state.branch / workspace_meta) — never its caller's; a fresh start takes opts.workMode (decided by
    // the server / CLI); absent → 'git', so every existing caller is unchanged. P5 widens the workspace arm.
    // P5: a fresh workspace is 'folder' only when every member is a Folder member (else a git run with Folder members).
    this.workMode = this.opts.resume?.row ? workModeOfRow(this.opts.resume.row)
      : this.isWorkspace ? (this.members.some((m) => m.workMode !== 'folder') ? 'git' : 'folder')
      : normalizeWorkMode(this.opts.workMode);
    if (this._noProject) this.workMode = 'none';
    this.workDirs = new Map();         // projectKey -> worktree checkout dir
    this.checkpointRefs = {};          // projectKey -> pre-run commit
    this.branchInfos = new Map();      // projectKey -> createWorktree() result
    this.toolInstructions = new Map(); // projectKey -> per-project graph instruction
    this.workspaceDescription = '';    // frozen at run start (after createPipeline)
    this.workspaceOverrides = null;    // wsmap M15: a re-scan's stored overrides, read at run start / resume

    // primaryCwd: the lowest-projectKey member in workspace mode, else the scalar
    // projectDir. resolve() keeps the single-project behavior byte-identical.
    this.projectDir = this.isWorkspace
      ? resolve(this.members[0].projectDir)
      : resolve(this.opts.projectDir || process.cwd());
    // A resumed run keeps the engine it was started on and the consent to run it unguarded,
    // like its model below: both ride the resume point's `claude` blob, which
    // _buildResumePoint writes only when they differ from the default (a missing engine is
    // Claude). An engine the resume names itself wins; the saved consent then applies only
    // if it is the engine the consent was given for.
    const savedClaude = this.opts.resume?.resumePoint?.claude;
    const savedEngine = typeof savedClaude?.engine === 'string' && savedClaude.engine ? savedClaude.engine : 'claude';
    this.claude = {
      bin: this.opts.claude?.bin,
      permissionMode: this.opts.claude?.permissionMode || 'acceptEdits',
      model: this.opts.claude?.model,
      effort: this.opts.claude?.effort,
      mock: !!this.opts.claude?.mock,
      // The harness that runs this pipeline's agent nodes (engines/index.mjs).
      // Validated here: an unknown name, or the mock (only --mock reaches it), fails
      // before anything is created.
      engine: selectRunEngine(this.opts.claude?.engine || savedEngine),
    };
    // Where the run's agent and script steps execute (src/core/exec-env/). Kept off this.claude, which
    // is spread into spawn options. A resume takes the kind from its point.
    const savedExec = this.opts.resume?.resumePoint?.execEnv;
    this.execEnvKind = selectExecEnv(this.opts.execEnv || savedExec?.kind || 'local');
    this._savedExecEnv = savedExec || null;
    // The remote environment came from a saved default, not this start's own pick (runExecEnvOpts, the CLI): a run
    // whose steps use more than one harness then runs locally instead of being refused (_execEnvDefaultFallback).
    this._execEnvDefault = this.opts.execEnvDefault === true;
    this.execEnv = null;              // the live RemoteExecEnv (remote runs only)
    this._execEnvRelease = null;
    // Resume with another model: every remaining step runs on this.claude.model (a usage limit spent on the provider
    // the run's steps were on). Rides the resume point while the model does. Kept off this.claude (spawn options).
    this._modelForAll = this.opts.claude?.modelForAll === true
      || (savedClaude?.modelForAll === true && !this.opts.claude?.model && this.claude.engine === savedEngine);
    // Kept off this.claude, which is spread into spawn options.
    this._allowUnguardedEngine = !!this.opts.claude?.allowUnguardedEngine
      || (savedClaude?.allowUnguardedEngine === true && this.claude.engine === savedEngine);
    // A switch: a resume naming another engine than the saved one, or naming one while the frozen manifest pins a step
    // to another harness (continuing on the run's own default harness moves the pinned steps too). `pins`: whether it
    // held one. Every step then runs on the resume's harness (_stepEngine).
    const pinnedElsewhere = manifestEngines(this.opts.resume?.resumePoint?.manifest).some((e) => e !== this.claude.engine);
    this._resumeEngineSwitch = this.opts.resume && (this.claude.engine !== savedEngine || (!!this.opts.claude?.engine && pinnedElsewhere))
      ? { from: savedEngine, to: this.claude.engine, pins: pinnedElsewhere }
      : null;
    // A resumed run keeps the model it was started with (`worca --model`, the UI's
    // start pair): the resume sites pass none, so it rides the resume point — which
    // _buildResumePoint rewrites at every pause from this.claude — like memoryScope
    // below. A resume that names its own model wins. A model is kept only for the
    // engine that owns it (cascading-settings-design.md §4.2): a Claude id never
    // reaches codex and a codex catalog id never reaches Claude. On Claude it must
    // still be a Claude catalog entry (one that left the catalog is dropped, the run
    // falls back to the default, as before). An id no catalog knows is kept while the
    // run stays on the non-Claude engine it was saved on: that engine checks its own
    // ids, as it did at run start. resume() says what was dropped once the log is bound.
    this._staleResumeModel = null;
    this._staleResumeOwner = null;
    if (savedClaude && !this.claude.model && typeof savedClaude.model === 'string' && savedClaude.model) {
      const saved = savedClaude.model;
      const engine = this.claude.engine;
      // A switch keeps a model the target harness reaches too (an endpoint model on Claude Code and Codex).
      const runs = modelRunsOn(saved, engine);
      const owner = runs === false ? engineOfModel(saved) : runs ? engine : null;
      // Copilot keeps a catalog model it runs, and an id of its own naming (_engineModel) while the run stays on it.
      const keep = engine === 'copilot'
        ? (!!this._engineModel(saved) && (runs === true || savedEngine === 'copilot'))
        : runs === true
          ? (engine !== 'claude' || catalogHasModel(saved, { engine: 'claude' }))
          : (runs === null && engine !== 'claude' && engine === savedEngine);
      if (keep) {
        this.claude.model = saved;
        if (!this.claude.effort && typeof savedClaude.effort === 'string' && savedClaude.effort) this.claude.effort = savedClaude.effort;
      } else {
        this._staleResumeModel = saved;
        this._staleResumeOwner = owner && owner !== engine ? owner : null;
      }
    }
    // A mock run stays mock across every resume (a restart's auto-resume, Resume, Away lifting):
    // the flag rides the resume point, and a resume can only add it, never drop it.
    if (this.opts.resume?.resumePoint?.mock === true) this.claude.mock = true;
    // The mock runner routes EVERY dontAsk spawn to the Ask Worca mock (claude-runner.mjs
    // runMock, rule R-F), so a mock pipeline role under dontAsk writes no artifact and
    // the run dies at its first artifact read with no hint why. Fail at construction
    // instead (review of PR #376). WORCA_MOCK counts: the runner honours the env too.
    if (this.claude.permissionMode === 'dontAsk'
      && (this.claude.mock || isMockEnv())) {
      throw new Error('permissionMode "dontAsk" is reserved for the Chat runner in mock mode; a mock pipeline role spawned with it would take the ask mock and write no artifact');
    }
    this.agentsDir = this.opts.agentsDir || DEFAULT_AGENTS_DIR;
    this.auto = !!this.opts.auto;
    // Auto workflow (spec D3/D15): the human-in-the-loop switch. `--yes` (auto
    // mode) implies it is off. It changes nothing on a saved workflow — only an
    // Auto run reads it (proposal question, clarifier stage, agent questions).
    this.humanInLoop = !this.auto && this.opts.humanInLoop !== false;
    this.stepModels = null; // { planner:{model,effort}, refiner:{...}, ... } | null until run()
    // Guardrails: resolved by _resolveGuardrails() from run() AND resume(); null
    // until then, so dispatcher tests that bypass run() get claudeOpts without
    // the fields (legacy parity).
    this.guardrails = null;
    this.guardrailPermissionRules = null;
    this.guardrailHonorByKey = null;
    // Which saved workflow topology to run (default reproduces today's pipeline) and
    // the runner registry the dispatcher consults (overridable for tests).
    this.workflowId = this.opts.workflowId || DEFAULT_WORKFLOW_ID;
    // The Workspace scan reads, compares and saves a WORKSPACE: refuse it on any other target
    // (the CLI's --workflow, an Ask card) before a pipeline exists.
    if (capabilitiesOf(this.workflowId).needsWorkspace && !this.isWorkspace) {
      throw new Error('a Workspace scan workflow runs over a workspace only; start it from Workspaces › Create workspace');
    }
    // Which guardrail set governs this run (guardrails are selected PER RUN;
    // there is no per-project guardrails dimension). Callers that never pass the
    // option (the CLI, API bodies without one) get the install's default: Normal
    // on a fresh install, Permissive (the empty policy) on one from before v81.
    this.guardrailsId = this.opts.guardrailsId || defaultGuardrailSetId();
    // POST /api/run's note when a Chat-card start was moved off a Permissive it did not pick: a run line + audit at start.
    this._guardrailsNote = typeof this.opts.guardrailsNote === 'string' && this.opts.guardrailsNote ? this.opts.guardrailsNote : null;
    // MCP registry (design §6.2, D16): the run's per-membership opt-out ('<setId>|<serverId>'),
    // validated by POST /api/run; rides the resume point, restored beside guardrailsId.
    this.mcpOptOut = Array.isArray(this.opts.mcpOptOut) ? this.opts.mcpOptOut : [];
    // Engine hook: the engine's runner registry (see GraphOrchestrator._initRunners).
    this._initRunners(this.opts);

    // Worktree isolation: workDir is the per-pipeline checkout. Until
    // _setupRunRoot() runs, it mirrors projectDir so the existing tests/paths
    // (dispatcher tests that bypass run()) behave identically.
    this.workDir = this.projectDir;
    this.branchOpts = {
      source: (this.opts.branch && this.opts.branch.source) || null,
      feature: (this.opts.branch && this.opts.branch.feature) || null,
      // #620: a "Resolve in a pipeline" run names the run it resolves (server-only, never from HTTP).
      resolves: validResolves(this.opts.branch && this.opts.branch.resolves),
      // Shaper s5 (D4): a round of an earlier run (Ask for changes, a Watch PR fix run). Server-only, never from HTTP.
      roundOf: validRoundOf(this.opts.branch && this.opts.branch.roundOf),
      // A conflict run (Watch PR, Resolve in a pipeline): the ref it merges. Its diff base moves to git's own merge.
      mergeIn: validMergeIn(this.opts.branch && this.opts.branch.mergeIn),
      // Smart run naming (flag smartRunNaming): `suggested` = the name came from the form's suggestion, so it is made
      // unique like a derived one; `legacy` = the model was unavailable, so today's exact name applies. Server-set only.
      suggested: !!(this.opts.branch && this.opts.branch.suggested === true),
      legacy: !!(this.opts.branch && this.opts.branch.legacy === true),
    };
    // Run on the source branch (branch.sameAsSource, explicit — never inferred from feature === source):
    // the run still works on a hidden, auto-named branch (a typed feature name is ignored) and
    // fast-forwards `source` onto it at teardown (_mergeBack).
    if (this.opts.branch && this.opts.branch.sameAsSource === true) {
      this.branchOpts = { ...this.branchOpts, feature: null, sameAsSource: true };
    }
    // Sync before run (#527): absent → disabled, so the CLI, resume and every existing caller
    // keep today's behaviour; the UI server passes per-member options on a fresh start.
    this.syncOpts = runSyncOptions(this.opts.sync);
    this._syncStageOpen = false;
    this._syncStageFailed = false;
    this._syncing = 0;                  // members whose sync is in flight (setupStage restore)
    this._stageBeforeSync = null;
    this._createdSources = new Map();   // projectKey -> sha of a local source created from the remote
    this.branchInfo = null;
    // ── Run root (§5.2). All three are assigned in _setupRunRoot() (or rehydrated
    // by resume() from the RECORDED mode, never the live flag). Under `legacy`
    // runRoot stays null and runCwd is the worktree, so every legacy path is
    // byte-identical to today. workDir keeps its name but is now only "the single
    // project's worktree, or the primary's, for back-compat readers".
    this.runRoot = null;
    this.runCwd = null;
    this.runRootMode = null;
    // §8.8 exclusion set: { <projectKey>|'runRoot': [{ path, source, kind }] }.
    // Permanently {} under legacy; on a detached run Phase 3 fills it from
    // assembleRunContext and rehydrates it from run.json on resume.
    this.injectedPaths = {};
    // §5.4-§5.6 generated context. All three stay null/[] under legacy, which is
    // what keeps every legacy spawn argv byte-identical (§10 rollback contract).
    this.runContext = null;
    this.mcpConfigPath = null;      // <runRoot>/mcp.json -> --mcp-config
    this.mcpServerGrants = [];      // `mcp__<server>` per merged server (V1 branch (a))
    this.mcpConfigServers = [];     // the server names mcp.json holds (strictMcpFor)
    // MCP registry layer (design §6.1): { env, redact, disallowed, allowlist, copies } for every
    // dispatch, or null. Holds secret values: never written to run.json, events, journals or the
    // resume point.
    this.mcpLayer = null;
    // Skills registry layer (design §4.3): { base, pluginDirs, plugins, mounted, skipped, blocked }
    // for every dispatch, or null when the run's target brings no set skill (_resolveSkills).
    this.skillLayer = null;

    this.abort = new AbortController();
    this._answeredBy = new Map();            // question id -> who answered it (identity.mjs actor)
    this.pauseRequested = false;
    this.pauseAbort = new AbortController(); // aborts ONLY node children on pause
    this._signalPause = null;                // a signal (SIGTERM) that came while a resume set up: pause once running
    this.pauseClass = null;                  // the class behind a 'recoverable' pause (resume point `pauseClass`)
    // The current network outage: { since, origin, reachable, waiting } or null. `since` is the
    // FIRST network failure; the max wait counts from it, across resumes (resume point `network`).
    this._net = null;
    this._netWaiters = 0;                    // nodes waiting right now (the banner stays while any waits)
    // Seams: a probe and a clock (tests). A mock run reaches no endpoint, so it never probes
    // unless a probe is injected.
    this._netProbe = this.opts.networkProbe || null;
    this._netClock = this.opts.networkClock || { now: () => Date.now(), sleep: sleepAbortable };
    this._confirmedModels = [];              // #1450: the premium models this run confirmed
    this._autoLimitResumes = 0;              // D7: automatic limit resumes in a row (reset by a manual resume or a finished step)
    // Team metrics (§4.4 interventions). Resume runs on a NEW instance, so the counters are
    // stamped into the persisted resume point at every pause and re-seeded in resume().
    // pausedMs: time the run spent parked (paused, or dead between a crash and its resume);
    // pausedAt: the pause stamp resume() measures from (null while running).
    this._metricsIv = { questions: 0, pauses: 0, resumes: 0, pausedMs: 0, pausedAt: null, lastPauseReason: null, lastPauseDetail: null };
    this._metricsRecorded = false;
    this._setupDone = false;                 // run()/resume() flip this right before _engineRun (setup replay)
    this._rehydrated = true;                 // resume() clears this until the paused run is rehydrated (the 'resume' site)
    this._modeRecorded = false;              // resume(): the row recorded a run-root mode (a setup-incomplete point may not)
    this._pauseGate = null;                  // gate context snapshot when paused at a gate
    this._resumeNodeSessions = null;         // nodeId -> sessionId map, set by resume() (Task 5)
    this.resumeOpts = this.opts.resume || null; // { row, resumePoint, steps } from readPipelineForResume
    // Agent memory (agent-memory-design.md §7.3): the defragment run option. A resumed run reads
    // it back from its resume point — the resume sites pass no run options (B10). The API and the
    // CLI validated already; this throw is the programming-error backstop (never a 400).
    this.memoryScope = this.opts.memoryScope || this.resumeOpts?.resumePoint?.memoryScope || null;
    // #943: a run started without memory (POST /api/run `noMemory`, `--no-memory`) mounts none, on every resume too.
    this.memoryOff = !this.memoryScope && !!(this.opts.noMemory || this.resumeOpts?.resumePoint?.noMemory);
    // Requirements features attached at start ([{seq,id,title,version,ready,criteriaCount,agreed}]): the agreement gate
    // asks before the first node. A resumed run reads the list back from its point, with the agreements already given.
    this.attachedRequirements = attachedList(this.opts.attachedRequirements ?? this.resumeOpts?.resumePoint?.attachedRequirements);
    {
      const wf = this.resumeOpts?.resumePoint?.workflowId || this.workflowId;
      const reason = validateMemoryScope({ workflowId: wf, memoryScope: this.memoryScope, isWorkspace: this.isWorkspace });
      if (reason) throw new Error(reason);
    }
    this.pendingQuestion = null; // { id, resolve, reject, kind }
    this._asksWaiting = 0;       // asks parked on a person right now; the run clock stands while it is > 0
    this._recovery = null;      // class -> in-flight Promise<'retry'|'pause'> (same-class dedupe)
    this._askTail = null;       // serializes _ask: ONE prompt open at a time (recovery + step questions)
    this._recoverySeq = 0;      // monotonic id source for recovery prompts (determinism-safe)
    this.agentPrompts = null;
    this.memory = null;          // { root, mount, rules, dirs, baseline } after _mountMemory — mount = the WRITABLE copy (<pipeline.dir>/memory), rules = the read-only copy (<runCwd>/.claude/rules/worca)
    this.memoryBlock = '';       // the ## Worca memory pointer block, rendered once per mount (files load natively — no per-spawn re-render)
    this.memoryChanges = [];     // Change[] — the durable ledger's `changes`
    this._memoryWarned = new Set();
    this._memoryTail = null;     // per-run sync chain: one syncBack at a time (F1)
    // Failed-write bookkeeping (memory-write-split design §4): executionId -> { calls: Map<toolUseId, key>,
    // last: Map<key.id, { ...key, ok, reason }> }. Filled by _trackMemoryCalls/_trackMemoryResults from every tool event,
    // drained by _takeFailedMemoryWrites at sync time.
    this._memoryWrites = new Map();
    // tool_use id -> the `→` line text of that call, so the `←` result line can name its call; consumed on the result.
    this._toolCallText = new Map();
    // Memory usage (memory-usage.mjs): Map<executionId, tally> of the note reads seen in tool events — a Set.add per
    // event, no I/O; merged into <worcaHome>/memory-usage at that execution's sync-back.
    this._memoryUsage = new Map();
    this._pendingAudits = [];    // audit lines an engine hook queued before the pipeline dir existed (_resolveTopology runs first); run() appends them right after "Pipeline created"
    this.toolInstruction = '';
    // Cap for the in-worktree graphify build (macOS has no timeout(1)). It runs in the background
    // (_buildWorktreeGraph), so the cap only bounds its CPU, never the run's start.
    // Resolution order: constructor option → WORCA_GRAPH_TIMEOUT_MS env → 10 min.
    const _gt = Number(this.opts.graphBuildTimeoutMs ?? process.env.WORCA_GRAPH_TIMEOUT_MS);
    this.graphBuildTimeoutMs = Number.isFinite(_gt) && _gt > 0 ? _gt : 600000;
    this._graphBuild = null;    // { abort: AbortController, done: Promise } while a background graph build runs
    this._runSlot = null;       // the run-queue slot (run-slots.mjs) this run holds, released in run()/resume()'s finally
    this.checkpointRef = null;
    this.registry = null; // ▲ v3: set in run(); used by _dispatch's D4 validation
    this.extrasFiles = []; // attached files copied into <pipeline>/extras (set in _dispatch)
    this.pipeline = null; // { id, dir, promptText }
    this.logWriter = createRunLogWriter(); // buffered NDJSON persistence of the `log` stream
    this.telemetry = null; // Run telemetry recorder (Labs), set by _bindTelemetry while the flag is on
    this.baseName = null;
    this.planDatePrefix = null; // DD-MM-YY captured once so -vN versions share it

    // Sub-agent live-log labels: parent_tool_use_id -> label shown after "▸".
    // Tool-use ids are unique per claude process, so entries never collide across
    // runs/cycles; bounded by the number of sub-agents in a pipeline, so no reset.
    this._subAgentLabels = new Map();
    // Monotonic ordinal for sub-agents whose Task description was never captured,
    // so their fallback tag (sub-agent-N) is an honest "Nth undescribed sub-agent",
    // independent of how many described sub-agents share the map.
    this._subAgentFallbackSeq = 0;
    // Legacy runner envelopes (tests, tools, a script node's result) are normalized on the way in, one
    // Claude normalizer per execution (it remembers that stream's Task/Agent ids),
    // dropped at the execution's terminal marker (orchestrator.mjs `_execStep`).
    this._legacyNormalizers = new Map();

    this.state = {
      id: this.opts.pipelineId || null,
      title: this.opts.title || null,
      projectDir: this.projectDir,
      runEngine: this.claude.engine,
      ...(this.execEnvKind !== 'local' ? { execEnv: this.execEnvKind } : {}),
      ...(this._projectPipelineCap() !== undefined ? { pipelineCapUsd: this._projectPipelineCap() } : {}),
      status: 'idle',
      phase: 'idle',
      cycle: 0,
      startedAt: null,
      updatedAt: null,
      steps: [],
      stepper: null, // UI stepper manifest, snapshotted at run start (Task 2)
      setupStage: null, // what the open preflight is doing (_setupStage); null outside it
      tools: null,
      checkpointRef: null,
      pipelineDir: null,
      totalCostUsd: 0,  // cumulative actual spend (sum of steps[].costUsd)
      totalActiveMs: 0, // cumulative active processing time (sum of steps[].activeMs)
      elapsedMs: 0,       // the run clock, folded: 1 s per real second while the run works, parallel work counted once
      elapsedSince: null, // epoch ms the run clock has been running since; null while parked (question, pause, ended)
      branch: this.workMode !== 'git' ? { workMode: this.workMode, runRootMode: 'detached' } : this._earlyBranch(),     // { source, feature, worktreeDir, reusedExisting } after _setupRunRoot
      // Per-member maps, initialized HERE (not lazily) so getState()'s snapshot
      // shape is stable across modes and targets. Without this a single-project
      // detached run throws TypeError on the first this.state.branches[key] = … .
      branches: {},
      checkpointRefs: {},
      memoryMount: null, // <pipeline.dir>/memory after _mountMemory — the WRITABLE copy agents edit (--add-dir on every spawn)
      memory: null,      // memorySummary() after every change of memoryChanges: a live run's Memory tab reads it from its state frames (C7)
      memoryRules: null, // <runCwd>/.claude/rules/worca — the read-only copy the CLI loads natively
      // Why the run paused. These seven live here only, so every state frame carries them; the class reads and writes
      // them as `this.pauseReason` and so on.
      pauseReason: null,   // 'cost_pipeline'|'cost_total'|'error'|<usage-limit line>|null
      pauseDetail: null,   // the human detail behind pauseReason ('error': the clipped message)
      limitEngine: null,   // 'usage_limit' only: the engine whose own limit it is (_pauseFor)
      limitResetAt: null,  // ISO: when the usage limit behind this pause resets
      modelConfirm: null,  // #1450: the model a 'model_confirm' pause waits on ({ nodeId, stepKey, model, requested, at })
      limitModel: null,    // the model a usage limit was spent on
      limitScope: null,    // that limit's scope: 'model' | 'connection'
      // Sub-agent lifecycle records (rides the existing `state` snapshot; mirrored to
      // the sub_agents table). Each: { id, label, nodeId, stepIndex, cycle, stepKey,
      // status, startedAt, finishedAt, durationMs?, tokens?, costUsd? };
      // status ∈ 'running'|'finished'|'error'|'stopped'.
      subAgents: [],
      directions: null,   // { posted, applied, pending: [{id,text}] } — set at done from directions.ndjson
    };
    if (this.workMode !== 'git') this.state.workMode = this.workMode;
    if (this.opts.projectKey) this.state.projectKey = this.opts.projectKey;
    if (this._noProject) this.state.projectName = NO_PROJECT_NAME;

    // Night mode (src/core/night/*): the run's own switches. `optIn` comes from the start
    // request (or the resume point); `override` is the run-view switch. Both live in the
    // resume point (`resumePoint.night`) because a UI resume passes only `resume: saved`.
    const savedNight = this.resumeOpts?.resumePoint?.night || null;
    this._night = {
      // A resume with --night opts in a run that was not; it never drops a saved opt-in.
      optIn: savedNight?.optIn === true || this.opts.nightMode === true,
      // Workflow tests (review M5): Away mode never answers a try's question; the example's answers do (D24).
      override: this.opts.workflowTest === true ? 'off' : NIGHT_TOGGLES.includes(savedNight?.override) ? savedNight.override : 'auto',
      q: null, timer: null, openedAt: null, deciding: false,
      since: Number.isFinite(savedNight?.since) ? savedNight.since : null,   // start of the unattended stretch (spend-cap anchor); a human answer ends it
      decisions: new Map(),                // question id -> decision record (for the answer writers)
      count: 0, flagged: 0,
      answers: 0, checks: 0,               // what the answers list shows: one per answered question
      // B4 (WORCA_AWAY_PER_PERSON): who last resumed the run, when that is not its starter. Saved in
      // the resume point so the owner survives a pause and a restart.
      owner: typeof savedNight?.owner === 'string' ? savedNight.owner : null,
    };
    this._nightClock = this.opts.nightClock || { now: () => Date.now(), setTimeout: (fn, ms) => setTimeout(fn, ms), clearTimeout: (id) => clearTimeout(id) };
    this.state.night = this._nightSnapshot();
    this.state.networkWait = null;           // the run page's "waiting for network…" banner (_publishNetworkWait)
  }

  /** @returns {object} a deep-ish snapshot of current state. */
  getState() {
    return JSON.parse(JSON.stringify(this.state));
  }

  /**
   * Resolve a pending question.
   * @param {string} id
   * @param {object} payload clarify: {answers:[{id,choice}]} ; gate: {decision}
   */
  answer(id, payload, by = null) {
    const pq = this.pendingQuestion;
    // Who answered (identity.mjs actor): kept per question id for the writers that store
    // the answer (answeredBy on the row) and audited for decisions below.
    const settle = (value) => {
      if (typeof by === 'string' && by) this._answeredBy.set(id, by);
      if (this._night && by !== NIGHT_ACTOR && by !== NETWORK_ACTOR) this._night.since = null;   // someone is back: the unattended stretch ends
      this._auditDecision(pq, value, typeof by === 'string' && by ? by : null);
    };
    if (!pq || pq.id !== id) {
      this._log('orchestrator', 'warn', `answer() ignored: no pending question with id ${id}`);
      return false;
    }
    if (pq.validate) {
      const out = pq.validate(payload, { by });
      // Two validator flavours, deliberately: the Auto proposal's returns the
      // CLEAN value or null (§5.4 — the question stays open, silently), while a
      // form's gate 3 returns a RESULT OBJECT carrying the field errors that
      // POST /api/answer owes the client as 422. Only the latter throws.
      if (out && typeof out === 'object' && typeof out.ok === 'boolean') {
        if (!out.ok) {
          this._log('orchestrator', 'warn', `answer() rejected: invalid answer for ${id}; the question stays open`);
          const err = new Error('invalid answer');
          err.code = 'INVALID_ANSWER';
          err.errors = Array.isArray(out.errors) ? out.errors : [];
          throw err;
        }
        this.pendingQuestion = null;
        settle(out.payload);
        pq.resolve(out.payload);
        return true;
      }
      if (out == null) {
        this._log('orchestrator', 'warn', `answer() ignored: malformed payload for ${id}; the question stays open`);
        return false;
      }
      this.pendingQuestion = null;
      settle(out);
      pq.resolve(out);
      return true;
    }
    this.pendingQuestion = null;
    settle(payload);
    pq.resolve(payload);
    return true;
  }

  /** Abort the run; marks state stopped and kills any child via the signal. `by` = who
   *  asked (identity.mjs actor), recorded as state.lastAction before the status event. */
  stop(by = null) {
    // An ended run is final (#1659): a late stop (a mailbox command, Ctrl+C) during its teardown changes nothing.
    if (ENDED_SET.has(this.state.status)) return;
    this._recordAction('stop', by);
    this._setStatus('stopped');
    // No inbox summary here: stop() only REQUESTS the abort. The run loop then
    // unwinds into the async stopped path below, which reports it.
    try {
      this.abort.abort();
    } catch {
      /* ignore */
    }
    // Unblock any awaiting question.
    if (this.pendingQuestion) {
      const pq = this.pendingQuestion;
      this.pendingQuestion = null;
      pq.reject(abortError('stopped'));
    }
  }

  /**
   * Gracefully pause the run: kill in-flight node children (SIGTERM via the
   * pause-only signal), unwind _dispatch, persist a resume point. The worktree is
   * kept. Returns false unless the run is currently 'running'.
   */
  pause(by = null) {
    if (this.state.status !== 'running') return false;
    this._recordAction('pause', by);
    this.pauseRequested = true;
    this._setStatus('pausing');
    try {
      this.pauseAbort.abort();
    } catch {
      /* ignore */
    }
    // Unblock any awaiting clarify/gate question with the pause sentinel.
    if (this.pendingQuestion) {
      const pq = this.pendingQuestion;
      this.pendingQuestion = null;
      pq.reject(pauseErr());
    }
    return true;
  }

  /**
   * Pause because the server is stopping (B2: SIGTERM, POST /api/drain): pause() with the
   * distinct reason 'drain', so the resume point says why and WORCA_AUTO_RESUME can pick the run
   * up on the next start. Who last started or resumed the run stays on state.lastAction. Returns
   * false unless the run is currently 'running' (a run already pausing keeps its own reason).
   */
  pauseForDrain() {
    if (this.state.status !== 'running') return false;
    const la = this.state.lastAction;
    this._drainResumeAs = la && la.kind === 'resume' && typeof la.by === 'string' && la.by ? la.by : null;
    this._setPauseReason(REASON.DRAIN, 'Paused while worca was stopping');
    this._log('orchestrator', 'info', 'worca is stopping, pausing the run; resume continues from here');
    if (this.pipeline?.dir) appendAudit(this.pipeline.dir, 'Pipeline **paused**: worca was stopping.');
    return this.pause();
  }

  /**
   * Pause because the CLI process got `signal` (SIGTERM from a supervisor: docker stop, a pod eviction, a CI
   * cancel): pause() with the reason 'terminated', so the resume point says why and the task source hears
   * needs-human (nothing resumes a CLI run by itself). A resume still setting up ('idle': it claims its row
   * long before it runs) is held the same way, as soon as it is running. Returns false for any other status.
   */
  pauseForSignal(signal) {
    if (this.state.status === 'idle') { this._signalPause = signal; return true; }
    if (this.state.status !== 'running') return false;
    this._setPauseReason(REASON.TERMINATED, `the process received ${signal}`);
    this._log('orchestrator', 'info', `${signal} received, pausing the run; worca resume continues from here`);
    if (this.pipeline?.dir) appendAudit(this.pipeline.dir, `Pipeline **paused**: worca received ${signal}.`);
    return this.pause();
  }

  /** Who stopped / paused / resumed the run (identity.mjs actor): { kind, by, at } on the
   *  state, so every `state` event, getState() and the resume point carry it. */
  _recordAction(kind, by) {
    if (typeof by !== 'string' || !by) return;
    this.state.lastAction = { kind, by, at: new Date().toISOString() };
  }

  /** The audit line of a human action (`kind` = stop | pause | resume): "<text> by <name>."
   *  when state.lastAction names who did it (actor stored always), "<text>." otherwise. */
  async _auditAction(kind, text) {
    const la = this.state.lastAction;
    const actor = la && la.kind === kind && typeof la.by === 'string' ? la.by : null;
    await appendAudit(this.pipeline.dir, `${text}${byActor(actor)}.`, { actor });
  }

  /** Who answered question `id` (identity.mjs actor), recorded by answer(). */
  answeredBy(id) {
    return this._answeredBy.get(id) ?? null;
  }

  /** Audit a human decision on a gate / recovery / workflow proposal (answer()). Question
   *  and form answers are audited where they are written (with " by <name>"). */
  _auditDecision(pq, value, by) {
    if (!this.pipeline || !pq) return;
    const d = value && typeof value === 'object' && typeof value.decision === 'string' ? value.decision : null;
    let line = null;
    if (pq.kind === 'workflow') line = `Workflow proposal **${d === 'decline' ? 'declined' : d || 'answered'}**`;
    else if (pq.kind === 'gate') line = `Gate **${d || 'answered'}**`;
    else if (pq.kind === 'recovery') line = `Recovery decision **${d || 'answered'}**`;
    else if (pq.kind === PLAN_ASK_KIND && pq.plan?.attached) line = `Attached requirements **${d === 'approve' ? 'agreed' : d || 'answered'}**`;
    if (!line) return;
    appendAudit(this.pipeline.dir, `${line}${byActor(by)}.`, { actor: by });
  }

  _checkPause() {
    if (this.pauseRequested) throw pauseErr();
  }

  // Why the run paused, kept once: on `state`, which every frame and getState() copy. `pauseClass` is a plain field of
  // the instance on purpose: it goes into the resume point only, never into a frame.
  get pauseReason() { return this.state.pauseReason; }
  set pauseReason(v) { this.state.pauseReason = v; }
  get pauseDetail() { return this.state.pauseDetail; }
  set pauseDetail(v) { this.state.pauseDetail = v; }
  get limitEngine() { return this.state.limitEngine; }
  set limitEngine(v) { this.state.limitEngine = v; }
  get limitResetAt() { return this.state.limitResetAt; }
  set limitResetAt(v) { this.state.limitResetAt = v; }
  get modelConfirm() { return this.state.modelConfirm; }
  set modelConfirm(v) { this.state.modelConfirm = v; }
  get limitModel() { return this.state.limitModel; }
  set limitModel(v) { this.state.limitModel = v; }
  get limitScope() { return this.state.limitScope; }
  set limitScope(v) { this.state.limitScope = v; }

  /**
   * Record WHY the run is pausing: a machine-readable reason (the cost codes, 'error',
   * or the usage-limit first line) plus an optional human detail. FIRST WRITER WINS —
   * a pause kills its siblings and their unwinds must not overwrite the cause (the
   * rule every _pauseFor site follows). It lives on state, so every
   * `state` event and getState() carry it. @returns {boolean} true when recorded
   */
  _setPauseReason(reason, detail = null, limitEngine = null, limitResetAt = null) {
    if (this.pauseReason) return false;
    this.pauseReason = String(reason);
    this.pauseDetail = detail == null || detail === '' ? null : String(detail);
    this.limitEngine = limitEngine || null;
    this.limitResetAt = limitResetAt || null;
    return true;
  }

  _clearPauseReason() {
    this.pauseReason = null;
    this.pauseDetail = null;
    this.pauseClass = null;
    this.limitEngine = null;
    this.limitResetAt = null;
    this.modelConfirm = null; this.limitModel = null; this.limitScope = null;
  }

  /**
   * Enact a 'pause' verdict (failure-policy.mjs) at ANY site — the one mechanism
   * behind every forced pause: the ONE log line, the reason + detail (first writer
   * wins), the audit line, then pause(). pause() sets pauseRequested BEFORE anything
   * reaches the scheduler, so onSnapshot stays frozen at the last clean point, the
   * failing row settles 'paused' (non-terminal) and reattach() re-invokes it on
   * resume. Returns false — recording nothing — when a pause is already unwinding
   * (the user's, or a sibling's: its reason stands) or a stop is in flight (never
   * re-labelled: pause() would be a no-op on 'stopped' and the scheduler must keep
   * seeing the stop). The caller throws pauseErr() itself where a throw is due.
   * @param {string} reason a REASON code
   * @param {Error|null} err the failure; null for a cap (`detail` carries the text)
   * @param {{nc?:object|null, ctx?:object|null, label?:string, detail?:string|null, cls?:string|null}} [o]
   *   nc/ctx: the execution (orchestrator sites); label: the log source otherwise;
   *   cls: the error class behind a RECOVERABLE pause (kept in the log, audit and detail)
   */
  _pauseFor(reason, err, { nc = null, ctx = null, label = null, detail = null, cls = null, modelConfirm = null } = {}) {
    const where = label || nc?.key || ctx?.nodeId || 'orchestrator';
    const meta = ctx ? { nodeId: ctx.nodeId, executionId: ctx.executionId, cycle: ctx.ordinal } : {};
    const line = firstLine(err?.message || (err == null ? '' : String(err))) || 'unknown error';
    // A shared-pool 429 (OpenRouter `:free`) names its real cause and fixes —
    // otherwise "rate limited" reads as worca's own max-concurrent setting.
    // A credential-broker refusal (a missing key, a spent cap) says where to fix it.
    const hint = reason !== REASON.RECOVERABLE ? ''
      : cls === 'rate_limit' ? rateLimitHint(err) : brokerHint(err, cls);
    // OpenRouter's spent daily free requests: say what ran out and when it comes back,
    // not the raw 429 line (freeDailyHint is '' for any other usage limit).
    const freeDaily = reason === REASON.USAGE_LIMIT ? freeDailyHint(err, cachedFreeDailyCounts(currentBillTo())) : '';
    const text = detail ?? (reason === REASON.ERROR ? errorDetail(err)
      : reason === REASON.RECOVERABLE ? `${cls || 'recoverable'}: ${line}${hint ? `: ${hint}` : ''}` : (freeDaily || line));
    if (reason === REASON.ERROR) {
      // The ONE error-level line, written BEFORE the pause sentinel the caller
      // throws next (a pause/abort is never logged as a failure).
      this._log(where, 'error', `${ctx ? 'execution' : 'run'} failed: ${clipMiddle(err?.message || err, 500)}`,
        { ...meta, ...(err?.stream ? { stream: err.stream } : {}) });
    }
    if (this.pauseRequested || this.state.status === 'stopped' || this.abort.signal.aborted) return false;
    // Whose limit this is follows from the step's connection (src/shared/connections.mjs). On the harness's own
    // sign-in it is the subscription's — another harness has its own allowance, so every pause surface offers to
    // continue there (engine-switch.mjs). On a provider or a custom endpoint it is that provider's (a spent
    // OpenRouter free allowance, a gateway's quota): another harness on the same provider would hit it too, so
    // none is offered; the pause names the provider, and a resume can pick another model.
    const conn = reason === REASON.USAGE_LIMIT && ctx && !freeDaily ? this._limitConnection(nc, ctx?.role ?? null) : null;
    const limitEngine = conn?.kind === 'signin' ? this._stepEngine(nc, ctx?.role ?? null) : null;
    const limitText = conn && conn.kind !== 'signin' && !detail ? `${connectionLabel({ connection: conn })} limit: ${text}` : text;
    // D3/D11: when the limit comes back, read from the RAW message (`text` may be the OpenRouter
    // hint or carry a connection label). Independent of limitEngine: a shell/setup-site limit has none.
    const resetMs = reason === REASON.USAGE_LIMIT ? limitResetAt(err) : null;
    const recorded = this._setPauseReason(reason, limitText, limitEngine,
      resetMs != null ? new Date(resetMs).toISOString() : null);
    if (recorded && reason === REASON.RECOVERABLE && cls) this.pauseClass = cls;
    if (recorded) this._notePauseModel(reason, err, { ctx, modelConfirm });
    // First writer wins: a sibling's unwind that lost the race logs nothing.
    if (recorded && reason === REASON.USAGE_LIMIT && resetMs == null) {
      this._log(where, 'info', 'usage-limit reset time not recognised', meta);
    }
    let audit;
    if (reason === REASON.ERROR) {
      audit = ctx
        ? `Pipeline **paused**: execution failed on ${where}: ${line}. Fix the cause, then resume.`
        : `Pipeline **paused**: ${line}. Fix the cause, then resume.`;
    } else if (reason === REASON.USAGE_LIMIT) {
      this._log(where, 'warn', `${describePauseReason(reason)}; pausing for manual resume: ${text}`, meta);
      const others = usageLimitSwitches({ reason, limitEngine }, readyEnginesCached());
      audit = `Pipeline **paused**: session/usage limit on ${where}: ${limitText}. Resume after the reset${others.length ? `, or continue now on ${engineList(others)}` : ''}, or resume with another model.`;
    } else if (reason === REASON.RECOVERABLE) {
      this._log(where, 'warn', `recoverable ${cls || 'error'} error; pausing for manual resume: ${line}${hint ? `: ${hint}` : ''}`,
        { ...meta, ...(err?.stream ? { stream: err.stream } : {}) });
      audit = `Pipeline **paused**: recoverable ${cls || 'error'} error on ${where}: ${line}.${hint ? ` ${hint[0].toUpperCase()}${hint.slice(1)}.` : ''} Resume to retry.`;
    } else {
      this._log(where, 'warn', `${text}; pausing for manual resume`, meta);
      audit = `Pipeline **paused**: ${text.replace(/^Paused:\s*/, '').replace(/\.$/, '')}.`;
    }
    if (this.pipeline?.dir) appendAudit(this.pipeline.dir, audit);
    this.pause();
    return true;
  }

  /** #1450: `_confirmedModels` from the resume point, plus this resume's `confirmModel` (POST /api/resume checked it
   *  against the pause, model-guard.mjs checkConfirmModel): recorded as the resume's action and audited. Set before
   *  reattach(), so the re-run step's gate passes. */
  _confirmModelOnResume(rp) {
    const prev = Array.isArray(rp?.confirmedModels) ? rp.confirmedModels.filter((m) => typeof m === 'string' && m) : [];
    const confirm = typeof this.opts.confirmModel === 'string' && this.opts.confirmModel.trim() ? this.opts.confirmModel.trim() : null;
    this._confirmedModels = [...new Set([...prev, ...(confirm ? [confirm] : [])])];
    if (!confirm) return;
    const by = this.opts.resumedBy || null;
    this._recordAction('confirm-model', by);
    let label = confirm;
    try { label = modelLabelOf(confirm, { projectDir: this.projectDir }) || confirm; } catch { label = confirm; }
    // By id: the dir → id cache is seeded only by the first persist, which comes later in _resume.
    if (this.pipeline?.id) appendAuditById(this.pipeline.id, `Pipeline **resumed**: continued on ${label} (premium)${byActor(by)}.`, { actor: by });
  }

  /** #1450: the model facts a pause carries — the model a 'model_confirm' pause waits on (an [init] pause also drops
   *  the step's session: the resume starts fresh; nothing was billed at init), and the model and scope of a usage
   *  limit (a "Fable limit" is the model's, not the connection's). */
  _notePauseModel(reason, err, { ctx = null, modelConfirm = null } = {}) {
    if (reason === REASON.MODEL_CONFIRM) {
      const mc = modelConfirm || err?.modelConfirm || null;
      this.modelConfirm = mc ? { nodeId: mc.nodeId ?? null, stepKey: mc.stepKey ?? null, model: mc.model, requested: mc.requested ?? null, at: mc.at === 'init' ? 'init' : 'pre' } : null;
      if (this.modelConfirm?.at === 'init') {
        const step = this.state.steps.find((s) => s.key === this.modelConfirm.stepKey);
        if (step) delete step.sessionId;
      }
    } else if (reason === REASON.USAGE_LIMIT) {
      const key = ctx?.attr?.stepKey ?? ctx?.executionId ?? null;
      const step = key ? this.state.steps.find((s) => s.key === key) : null;
      this.limitModel = step?.modelUsed || ctx?.claudeOpts?.model || null;
      this.limitScope = limitScopeOf(err?.message || this.pauseDetail);
    }
  }

  /** #1450, the pre-step premium gate (orchestrator _execute, after the cost gate): a step about to run on a premium
   *  model nobody chose — a Worca or factory default, an Auto pick — pauses BEFORE it spawns, until a person confirms
   *  the model (POST /api/resume confirmModel) or switches it. The _capReached pattern: pause, then throw. */
  _premiumGate(nc, ctx) {
    if (nc?.kind !== 'agent') return;
    const model = ctx?.claudeOpts?.model;
    // The spawn pair's own source (the backstop's Worca default, Model for all's run model) beats the manifest's.
    const source = ctx?.claudeOpts?.source || nc.modelSource;
    const v = preStepVerdict({ model, source, step: nc.meta?.displayName || nc.key || nc.nodeId, confirmed: this._confirmedModels,
      premium: (id) => isPremiumModel(id, { costOf: (m) => modelCostConfig(m) }) });
    if (!v.pause) return;
    const stepKey = ctx.attr?.stepKey ?? ctx.executionId ?? null;
    this._pauseFor(REASON.MODEL_CONFIRM, null, { nc, ctx, detail: v.detail,
      modelConfirm: { nodeId: nc.nodeId, stepKey, model: v.model, requested: model, at: 'pre' } });
    throw pauseErr();
  }

  /**
   * Execute the full pipeline. Resolves with { status, pipelineDir } on success
   * or stop; rejects only on unexpected internal errors (it emits 'error' too).
   *
   * Every spawn of the run is billed to the person who started it (billing.mjs,
   * credential broker): the whole loop runs inside that async context.
   */
  run() {
    // The started comment (#1456) is posted without blocking the work; run() never settles with it still in flight — a manual
    // or DRAIN pause skips _reportToSource, so nothing else would wait for it.
    return withBillTo(this.opts.startedBy || currentBillTo(), async () => {
      try { return await this._run(); } finally { await this._startedReport; }
    });
  }

  async _run() {
    try {
      this.state.startedAt = new Date().toISOString();
      this._setStatus('running');

      // Resolve the workflow topology + per-node run-config and snapshot the UI
      // stepper manifest BEFORE any blocking work (preflight/clarify). It depends
      // only on workflowId + run-config + registry — none of clarify's output — so
      // Running/History render the right nodes (and per-node model·effort) at once
      // instead of the legacy default until clarify ends. resolveWorkflow reads
      // projectDir (NOT the pipeline dir, which doesn't exist yet), so this is safe
      // here. pipelineDir is null in this first event; it is persisted + re-emitted
      // after createPipeline below.
      const registry = loadAgentRegistry(this.agentsDir);
      this.registry = registry; // ▲ v3: expose for run-start workflow validation (D4)
      // Engine hook: resolve the run topology. v1 = resolveWorkflow + workspace
      // fan-out forcing + the v1 stepper manifest; v2 = resolveGraph +
      // buildGraphManifest. It yields the manifest the UI renders, the agent-key
      // set the preflight and skills gates walk, and the workflow's id/name.
      let topology = await this._resolveTopology(registry);
      if (!topology?.manifest || !topology.agentKeys || !topology.workflow?.id) throw new Error('engine hook contract: _resolveTopology must return { manifest, agentKeys, workflow:{id,name} }');
      // §9.4: hard-fail BEFORE the stepper is STAMPED / createPipeline / worktree
      // (the manifest is built inside the hook, which tolerates unknown keys) —
      // a missing agent key must never reach dispatch as an empty-prompt node.
      this._preflightAgentKeys(topology.agentKeys);
      this.state.stepper = topology.manifest;
      // A saved remote default this run's harnesses cannot take steps aside before the engine checks and the first frame.
      this._execEnvDefaultFallback();
      this._noteRunEngines();
      this._emit('state', this.getState());

      // 1) Load agent prompts + preflight tool detection (parallel; both safe).
      //    The preflight bookend stays open (its clock running) through ALL of the
      //    setup below, up to the first node: it is the only ledger row that can
      //    run before then, and the run page's clock and status line read it.
      this.state.setupStage = 'Checking the setup';   // the bookend's own state emit carries it
      this._bookend('preflight', 'start');
      // A run on OpenCode without a model names worca's default OpenCode model before the step models and the
      // run-start check resolve, so every spawn names a model (see _ensureOpencodeDefaultModel).
      await this._ensureOpencodeDefaultModel();
      const [agentPrompts, tools, stepModels] = await Promise.all([
        this._loadAgentPrompts(),
        detectTools(this.projectDir),
        resolveStepModels(this.projectDir, this.claude.model, this.claude.engine || 'claude'), // never throws
      ]);
      this.agentPrompts = agentPrompts;
      this.toolInstruction = tools.instruction || '';
      this.state.tools = tools;
      this.stepModels = stepModels;
      // Credential broker: every model this run will spawn needs its person's key; refuse
      // NOW, naming what's missing, instead of pausing mid-run at the first node that needs it.
      await this._brokerPreflight(topology.manifest, stepModels);
      await this._resolveGuardrails();
      if (this._guardrailsNote) {
        this._log('orchestrator', 'warn', this._guardrailsNote);
        this._pendingAudits.push(`${this._guardrailsNote}.`);
      }
      await this._resolvePolicy();
      this._noteLocalTagDimensions();
      // The engine's own run-start check (binary, sign-in) and the project deny rules
      // it could not enforce, then the gate's refusals and audit lines.
      this._engineProjectRules = await this._engineChecks((m) => this.guardrailHonorByKey?.get(m.projectKey) !== false, { guardrails: this.guardrails });
      await this._engineMcpGate();
      this._pendingAudits.push(...this._engineGate());
      // The remote preflight: before any worktree exists, so a refusal is a launch error.
      { const r = this.execEnvStartRefusal(); if (r) throw markTerminal(new Error(r)); }
      // A saved remote default this run cannot take (resolveRunExecEnv's fallback, from the server or the CLI): it
      // runs locally, and its log says why (the reason names the backend).
      if (this.opts.execEnvFallback) this._log('exec-env', 'warn', this.opts.execEnvFallback);
      this._pendingAudits.push(...await this._sessionGate());
      this._log(
        'preflight',
        'info',
        tools.tool
          ? `Detected tool: ${tools.tool}${tools.kind ? ` (${tools.kind})` : ''}`
          : 'No knowledge-graph tooling detected',
      );

      // 2) Resolve the task input through the source seam (sources.mjs) and create
      // the pipeline directory + audit. Absent opts.source the legacy prompt/
      // promptFile opts are wrapped into the equivalent descriptor — same text
      // precedence as createPipeline's old inline resolution (non-empty inline
      // prompt wins, else file), so feature-off prompt.md bytes and row values are
      // identical. On a workspace run the pipeline is written to the WORKSPACE
      // store (artifactPaths routes by workspaceKey) — all owned by createPipeline.
      const source = this.opts.source
        || (typeof this.opts.prompt === 'string' && this.opts.prompt
          ? { type: 'prompt', prompt: this.opts.prompt }
          : this.opts.promptFile
            ? { type: 'markdown', promptFile: this.opts.promptFile }
            : { type: 'prompt', prompt: '' });
      const input = await resolveTaskInput(source, { projectDir: this.projectDir });
      // A task source's attachments go in with the run's extras: createPipeline is the only writer of prompt.md, the row and
      // extras/, so they are fetched before it. No abort check here: a stop meanwhile is settled below, with the row.
      const att = await this._copyTaskAttachments(source, input);
      // A tracker task titles its run "[TECH-104] <task title>": known now, it needs no AI title call (which a usage
      // limit would fail, leaving the "<plugin>: <id>" placeholder). A title someone gave the run is kept.
      const ticketTitle = source.type === 'plugin' && !this.opts.titleLocked
        && (!this.opts.title || this.opts.title === sourcePlaceholderTitle(source))
        ? ticketRunTitle(input.sourceMeta) : null;
      if (ticketTitle) {
        this.opts.title = ticketTitle;
        this.opts.titleLocked = true;
        this.state.title = ticketTitle;
      }
      // A6 D15 (Report back): a run started from an exported feature carries its ticket. Its task stays the spec; only the
      // row says plugin, with the same source_ref a run started from that ticket would have, so write-back reports to it.
      const reportTo = source.type !== 'plugin' && this.opts.reportTo && typeof this.opts.reportTo === 'object' ? this.opts.reportTo : null;
      const reportMeta = reportTo ? { plugin: reportTo.plugin, sourceId: reportTo.sourceId, taskId: reportTo.taskId, profile: reportTo.profile || null,
        inputs: reportTo.inputs && typeof reportTo.inputs === 'object' ? reportTo.inputs : null, url: reportTo.url ?? null, title: reportTo.title ?? null,
        // Ticket updates (D6): a Requirements start names the link's tracker project, so write-back picks that project's rule
        ...(typeof reportTo.project === 'string' && reportTo.project ? { project: reportTo.project } : {}) } : null;
      try {
        this.pipeline = await createPipeline(this.projectDir, {
          promptText: att.promptText,
          // ?? keeps the legacy both-set corner byte-identical: inline prompt wins the
          // text, but a passed promptFile is STILL copied verbatim into prompt.md.
          promptFile: input.promptFile ?? this.opts.promptFile,
          sourceType: reportMeta ? 'plugin' : source.type,
          sourceMeta: input.sourceMeta || reportMeta,
          extras: att.extras,
          title: this.opts.title,
          guardrailsId: this.guardrailsId,
          startedBy: this.opts.startedBy || null,
          startedBySource: this.opts.startedBySource || null,
          prWatchRunId: this.opts.prWatchRunId || null,
          tags: this.opts.tags || [],
          labels: this.opts.labels || [],
          runSetup: typeof this.opts.runSetup === 'string' ? this.opts.runSetup : null,
          prAuto: this.opts.prAuto ?? null,
          rerunOf: typeof this.opts.rerunOf === 'string' ? this.opts.rerunOf : null,
          planRef: this.opts.planRef ?? null,   // plan 03 C4: the plan the run was given (pipelines.plan_ref)
          ...(this.opts.workflowTest === true ? { isTest: true } : {}),   // D21/D22: a test try, marked once
          ...(this.workMode === 'none' ? { id: this.opts.pipelineId } : {}),
          ...(this.isWorkspace ? {} : { projectKey: this.members[0].projectKey, ...(this.workMode !== 'git' ? { workMode: this.workMode } : {}) }),
          ...(this.isWorkspace ? {
            workspaceKey: this.workspaceKey,
            workspaceId: this.workspace.id,
            workspaceName: this.workspace.name,
            workspaceDescription: this.workspace.description || '',
            projects: this.members.map((m) => ({
              projectKey: m.projectKey,
              projectDir: m.projectDir,
              projectName: m.projectName,
            })),
          } : {}),
        });
      } finally {
        att.cleanup();   // createPipeline made its own copies
      }
      this.state.id = this.pipeline.id;
      this.state.pipelineDir = this.pipeline.dir;
      // Replace the placeholder the client was shown at start with the task's title.
      if (ticketTitle) this._emit('title', { title: ticketTitle, provisional: false, pipelineId: this.pipeline.id });
      this.logWriter.bind(this.pipeline.dir);                  // start persisting (flushes buffered preflight lines)
      this._bindTelemetry(this.pipeline.dir);
      recordArtifact(this.pipeline.id, RUN_LOG_KIND, RUN_LOG_FILE); // index like prompt.md (sync; INSERT OR IGNORE)
      this._logExtrasFailed(this.pipeline.extrasFailed);
      // A11(b): carry the resolved prompt on the in-memory state too (createPipeline
      // already INSERTs prompt and the curated UPSERT excludes it, so persistence is
      // safe — this keeps the live state object self-consistent for any reader).
      this.state.prompt = this.pipeline.promptText;
      // Same reasoning for the run's guardrail selection: createPipeline INSERTed
      // guardrails_id and the curated UPSERT excludes it (creation-immutable), so
      // mirroring it onto the live state only keeps rowToState round-trips honest.
      this.state.guardrailsId = this.guardrailsId;
      // Who started it (identity.mjs): creation-immutable too, mirrored for the same reason.
      this.state.startedBy = this.opts.startedBy || null;
      this.state.startedBySource = this.opts.startedBySource || null;
      // Rerun: the source as rowToState shows it, so a live rerun's page links back without reading the saved run.
      // toPipelineRow keeps no such key: rerun_of was written by createPipeline above.
      if (typeof this.opts.rerunOf === 'string') this.state.rerunOf = resolveRerunOf(this.opts.rerunOf);
      // Plan 03 (C4): the plan the run was given, as rowToState shows it; plan_ref was written by createPipeline above.
      if (this.pipeline.planRef) this.state.planRef = planRefState(this.pipeline.planRef);
      // Workspace: mirror the §5.2 superset onto the live state and FREEZE the
      // description now (read from the pipeline's frozen state.json snapshot, never
      // re-read from workspaces.json), so later registry edits never alter this run.
      if (this.isWorkspace) {
        // Freeze from the on-disk snapshot createPipeline wrote (the capped,
        // point-in-time copy) — never re-read from workspaces.json mid-run.
        this.workspaceDescription = await readRegularText(
          join(this.pipeline.dir, 'workspace-description.md'),
        ).catch(() => this.workspace.description || '');
        this.workspaceOverrides = await this._scanOverrides();
        this.state.target = 'workspace';
        this.state.workspaceId = this.workspace.id;
        this.state.workspaceKey = this.workspaceKey;
        this.state.workspaceName = this.workspace.name;
        this.state.workspaceDescription = this.workspaceDescription;
        this.state.projectKeys = this.members.map((m) => m.projectKey);
        this.state.projects = this.members.map((m) => ({
          projectKey: m.projectKey,
          projectDir: resolve(m.projectDir),
          projectName: m.projectName,
          ...(m.workMode === 'folder' ? { workMode: 'folder' } : {}),   // P5: absent = git (the recorded mode, R5)
        }));
        this.state.checkpointRefs = {};
        this.state.branches = {};
        // wf_workspace_resynth: freeze the stored map now — AFTER the workspace fields above, so a terminal
        // refusal persists a row that still names its workspace (toPipelineRow writes workspace_meta only
        // when state.target === 'workspace', and the upsert overwrites it).
        await this._freezeStoredMap();
      }
      if (!this.state.title) this.state.title = basename(this.pipeline.dir);
      // The title set above (firstMeaningfulLine(prompt) or the dir basename) is
      // PROVISIONAL: shown instantly. Kick off the real LLM title without blocking
      // run start. Skip on a resumed run — it already carries the previously-generated
      // row.title (loaded by resume()). this.resumeOpts (= this.opts.resume) is the
      // resume signal; resume() never reaches this run() site anyway (belt-and-suspenders).
      // The kickoff itself fires AFTER _setupRunRoot() below, so generateTitle's cwd
      // can be this.runCwd (§2.1 row 3) — at this point runCwd is still null.
      this.state.titleProvisional = !this.opts.titleLocked;
      this.baseName = this._deriveBaseName(this.pipeline.promptText, this.state.title);
      // Capture the date prefix ONCE so every plan -vN and the review file share
      // the v1 date even if the run crosses midnight.
      this.planDatePrefix = today();
      // Persist the plan/review name linkage so a later delete can find the shared
      // markdown exactly (state.artifacts is not persisted; names are the only link).
      this.state.baseName = this.baseName;
      this.state.datePrefix = this.planDatePrefix;
      await this._persist();
      this._startHeartbeat(); // claim ownership + begin liveness heartbeat (crash detection)
      this._artifact('pipeline', this.pipeline.dir);
      await appendAudit(this.pipeline.dir, `Pipeline created (id ${this.pipeline.id}).`);
      if (tools.tool) {
        await appendAudit(
          this.pipeline.dir,
          `Preflight: using **${tools.tool}**${tools.kind ? ` (${tools.kind})` : ''}.`,
        );
      }
      for (const line of this._pendingAudits.splice(0)) await appendAudit(this.pipeline.dir, line);

      // 2b) The run queue (Settings › Runs › Machine load): wait for a free slot before any heavy work.
      await this._takeRunSlot();
      // The ticket's "started" comment (#1456): fresh runs only (a resume never gets here), not awaited so a slow tracker
      // never delays the work; every later report waits for it, so it stays the first comment.
      this._startedReport = this._reportToSource('started');

      // 3) Ensure a git repo + checkpoint commit (per member on a workspace run).
      if (this.isWorkspace) await this._ensureGitCheckpointAll();
      else await this._ensureGitCheckpoint();
      this._checkAbort();

      // 3b) Set up the run root + the per-pipeline worktree(s). All subsequent
      // claude spawns cwd into this.runCwd (the run root on a detached workspace
      // run, else the primary's worktree); per-member fan-out sub-agents work in
      // this.workDirs. Artifacts route via the workspace store.
      if (this.workMode === 'git') this._setupStage(WORKTREE_STAGE);
      await this._setupRunRoot();
      // The provisional title (firstMeaningfulLine(prompt) or the dir basename) is
      // shown instantly; kick off the real LLM title without blocking run start, now
      // that runCwd exists so no worca-cc process is started inside the user's live
      // checkout (§2.1 row 3). Skip on a resumed run — it already carries the
      // previously-generated row.title (loaded by resume()). this.resumeOpts (=
      // this.opts.resume) is the resume signal; resume() never reaches this run()
      // site anyway (belt-and-suspenders).
      if (!this.resumeOpts) this._kickoffTitleGeneration();
      this._checkAbort();
      // Workflow tests 3a (D55): a project try's "Before each try, run", in its checkout, before any step.
      if (this.opts.trySetup && this.workMode === 'git' && !this.isWorkspace) await this._runTrySetup();
      // Workflow tests 3b (D72): a Pretend project try runs without the project's own Claude Code hooks and plugins (after its
      // setup, which may write them; before any step).
      if (this._testConnectors() === 'pretend' && this.workMode === 'git' && !this.isWorkspace) await this._pluginsOffInCheckout();

      // 3b') Auto workflow (spec §5.3): the run row and the run root exist, so the
      // engine may now DECIDE the graph (classifier call, proposal question, reuse
      // or create) and re-stamp the manifest. Returns null for a saved workflow.
      // `topology` is consumed AFTER this point (collectRequiredSkills, the workflow
      // audit line), so the adopted graph is what they see.
      const decided = await this._decideTopology();
      if (decided) topology = decided;
      if (decided) this._noteRunEngines();
      // Session groups (C19): an Auto run adopts its graph only now, so its gate beside the engine gate saw the bootstrap
      // (no session): the adopted workflow's sessions are resolved here, still once (the pending audits are flushed above).
      if (decided) for (const line of await this._sessionGate()) await appendAudit(this.pipeline.dir, line);
      this._checkAbort();

      // 3c) Build the knowledge graph INSIDE each worktree so agents can query it.
      this._setupStage('Building the knowledge graph');
      if (this.isWorkspace) await this._buildWorktreeGraphAll();
      else await this._buildWorktreeGraph();
      this._checkAbort();

      this._setupStage('Preparing the agents');
      // 3d) Resolve + validate declared agent skills (hard gate, UNCHANGED in
      //     semantics), then assemble the run context for EVERY detached run —
      //     including the zero-declared-skills case, which is every shipped
      //     workflow today (`grep requiresSkills agents/` → zero hits).
      //     The declared assets are staged into the run folder in the same call.
      const resolvedSkills = await this._gateSkillsAndAssets(topology.agentKeys);   // an empty Map on the default workflow

      // 3e) Context assembly — UNCONDITIONAL on detached runs. Gated ONLY on the
      // recorded mode, NEVER on requiredSkills.length (nesting it back under that
      // guard would silently void R1(a)-(d) and R2 on every default pipeline while
      // leaving npm test and both mock smokes green), and NOT gated on mock either:
      // it is pure fs work whose outputs the smokes assert. Under detached,
      // bundle/plugin delivery happens inside assembleRunContext's mount (§5.6
      // entry class 3), so _gateSkillsAndAssets' legacy injectSkills branch is correctly skipped.
      // The assembly also emits §8.21's per-member "project sub-agents are not
      // discoverable at a run-root cwd" warning (run log + run.json.warnings) and the
      // matching roster note in the generated CLAUDE.md — derived there, from each
      // member's worktree, so resume's re-assembly reproduces all three carriers
      // instead of dropping them when it rewrites `warnings`.
      if (this.runRootMode === 'detached') {
        await this._assembleContext(resolvedSkills);
      } else {
        await this._resolveSkillsLegacy();     // skills registry §4.3: the mount needs only pipeline.dir
        // Legacy runs have no assembly, which is where detached mode records the run's capabilities. The
        // spawn capability (the file variant of the memory block) still has to be probed here.
        await this._recordCapabilities();
      }
      this._checkAbort();
      // 3f) Agent memory: mount the store twice — the read-only rules copy into
      // <runCwd>/.claude/rules/worca (the CLI loads it natively) and the writable copy into
      // <pipeline.dir>/memory (every spawn's --add-dir; the sync-back reads it) — and render the
      // pointer block every spawn carries, naming the writable copy. Pure fs work, both modes,
      // mock included. AFTER 3e: the assembly rewrites injectedPaths and the mount registers
      // itself into that map.
      await this._mountMemory();
      await this._registerEngineConfig();   // an engine's checkout config files (Cursor, Gemini CLI) join the §8.8 set (both modes)
      await this._startExecEnv();           // remote only: the run's sandbox, once the §8.8 set is complete
      this._checkAbort();
      // D7: every setup step above is done — a pause from here on has nothing to
      // replay, so _completePaused strips any `setupIncomplete` stamp instead.
      this._setupDone = true;
      this._endPreflight();

      // 4) (Clarify now runs as the first graph node — see _runClarifyNode.)

      // 5) Dispatch the resolved workflow (already snapshotted into state.stepper
      //    at run start). Persist now that this.pipeline exists, and re-emit the
      //    full state (with pipelineDir) for any client that connected mid-preflight.
      await this._persist();
      this._emit('state', this.getState());
      await appendAudit(this.pipeline.dir, `Workflow: **${topology.workflow.name}** (${topology.workflow.id}).`);
      const dispatched = await this._engineRun({ resume: null });
      this._checkAbort();
      if (dispatched === 'paused') return await this._completePaused();
      if (dispatched === 'stopped') return await this._settleStopped();
      await this._finalizeWorkspaceScan();   // Workspace scan workflows only (wf_workspace_scan, wf_workspace_resynth): create/update the workspace (D6)
      this._checkAbort();   // a stop during it is final: 'done' is never written over it (#1659)

      // 9) Done.
      return await this._finishDone();
    } catch (err) {
      return await this._endOnError(err, { launch: true });
    } finally {
      // NEVER torn down on a pause: the checkout (with any uncommitted agent work) and the run root are the things we
      // resume into (§8.13).
      const ended = this.state.status !== 'paused' && this.state.status !== 'pausing';
      await this._closeOut({ teardown: ended, execEnv: ended ? 'finish' : null, keepPolicy: ended });
    }
  }

  /**
   * Continue a paused pipeline from its persisted resume point. Mirrors run()'s
   * shell but skips createPipeline / checkpoint / worktree / graph setup — those
   * artifacts exist from the original run, unless the point is stamped
   * `setupIncomplete` (D7 replay), which re-runs whatever setup never finished.
   * Resolves like run().
   *
   * Billed to whoever resumed it (the request's person, billing.mjs); a resume with
   * no person behind it (a restart's auto-resume) stays with the run's starter.
   */
  resume() {
    const who = currentBillTo();
    const starter = this.resumeOpts?.row?.started_by ?? this.opts.startedBy ?? null;
    // B4: the person who resumed it owns it for Away mode from now on (only with per-person Away).
    if (this._night && awayPerPerson() && awayPersonKey(who)) this._night.owner = who;
    // Pays: whoever resumed. Runs as: the starter's agent user, whose HOME holds the sessions.
    return withBillTo(who && who !== 'local' ? who : (starter || who), () => this._resume(), { owner: starter || who });
  }

  async _resume() {
    this._pausedHandoff = false; this._handedOff = false; this._pauseToken = null;   // this harness owns its row again
    const saved = this.resumeOpts;
    if (!saved?.row || !saved?.resumePoint) throw new Error('resume(): no saved pipeline provided');
    const { row, resumePoint: rp, steps } = saved;
    if (row.status !== 'paused' && row.status !== 'interrupted') {
      throw new Error(`resume(): pipeline is "${row.status}", not resumable`);
    }
    // Defense in depth: an archived run's worktree/run root were reclaimed, so
    // resuming it would rebuild nothing and write into a reaped tree.
    if (row.archived_at) throw new Error('resume(): pipeline is archived');
    // Engine hook: rejects a resume point that is not this engine's, and yields
    // the engine-specific fields the shell below rehydrates from. It runs at dev's
    // version-gate position: before any state is rehydrated and OUTSIDE the try,
    // so a throw rejects resume() without touching the row. Awaited so an engine
    // may be async; v1's synchronous return is awaited unchanged.
    const rehydrated = await this._engineRehydrate(rp);
    if (!rehydrated || typeof rehydrated.audit !== 'string' || !Array.isArray(rehydrated.memberWorktrees)) throw new Error('engine hook contract: _engineRehydrate must return { checkpointRef, memberWorktrees:[], audit }');
    // Engine gate refusals (§10.3) reject resume() here too, outside the try: inside it
    // the 'resume' site below would end the paused run. The row stays paused, so the
    // user can resume again with the missing flag.
    const engineGateNodes = await this._engineResumeGate(rp);
    // The remote preflight, likewise before the claim: a refused resume keeps the row paused.
    { const r = this.execEnvStartRefusal(); if (r) throw markTerminal(new Error(r)); }
    // Likewise a run.json that cannot be read for now: it names what Worca mounted. Read once (re-assembly below).
    let resumeManifest = await readRunManifest(join(worcaHome(), 'runs', row.id), { strict: true });
    // The snapshot can be stale: a stop or an archive (claimPausedForStop, claimForArchive, in this process or another) may have
    // claimed the row since it was read. Take the row over ATOMICALLY, here: after the engine hooks,
    // so a rejected point or gate leaves the row alone, and before the rehydration awaits anything.
    if (!claimForResume(row.id)) {
      const left = findPipelineRowById(row.id);
      const now = left?.archived_at ? 'archived' : left?.status ?? 'gone';
      throw Object.assign(new Error(`resume(): pipeline is "${now}", not resumable`), { code: 'RESUME_CLAIM_LOST', rowStatus: now });
    }
    // D7: the point tells us whether run() ever finished its setup. Until the replay
    // below re-runs it, a pause here must re-stamp the flag (_completePaused reads it).
    this._setupDone = rp.setupIncomplete !== true;
    // The 'resume' site (failure-policy.mjs): until the paused run is rehydrated —
    // identity, worktrees, guardrails, prompts — a failure cannot be parked again
    // (the point on disk is all there is) and ends the run.
    this._rehydrated = false;
    // Set once every checkout still there is registered: only then does the teardown know each checkout it removes. A
    // run-root teardown on a half re-attached run would remove the run root with uncommitted work inside it.
    let attached = false;
    // Set once this resume takes over the memory copy the paused step left: an end before that must do it itself.
    let mounted = false;
    try {
      // ── rehydrate identity + state ──
      this.state.id = row.id;
      this.state.title = row.title;
      this.state.startedAt = row.started_at;
      this.state.prompt = row.prompt;
      this.state.startedBy = row.started_by ?? null;
      this.state.startedBySource = row.started_by_source ?? null;
      this.state.stepper = parseJsonOr(row.stepper, null);
      this.state.tools = parseJsonOr(row.tools, null);
      this.state.branch = parseJsonOr(row.branch, null);
      this._restoreRecordedShape(row);
      // Parked time (autonomy = active ÷ (wall − paused)). A paused row is measured from the
      // stamp _completePaused wrote into the point; an interrupted row from the last heartbeat
      // (the last time the dead process was seen alive — reconcileStaleRunning keeps it for
      // this). A point written before the stamp existed falls back to the row's updated_at.
      // The same anchor closes every step clock a crash left running: the tail up to the
      // anchor is real work that the crash never folded, the rest of the gap is parked.
      const iv = rp.interventions && typeof rp.interventions === 'object' ? rp.interventions : {};
      const anchor = Date.parse(row.status === 'interrupted' ? (row.heartbeat_at || row.updated_at) : (iv.pausedAt || row.updated_at));
      const now = Date.now();
      const parkedMs = Number.isFinite(anchor) ? Math.max(0, now - anchor) : 0;
      this.state.steps = (steps || []).map((s) => {
        if (s.runningSince == null || !Number.isFinite(anchor)) return { ...s, runningSince: null };
        return { ...s, activeMs: (s.activeMs || 0) + Math.max(0, Math.min(anchor, now) - s.runningSince), runningSince: null };
      });
      this.state.totalActiveMs = sumStepActive(this.state.steps);
      // The run clock continues from the saved figure (the same anchor credits a crashed tail);
      // it stays parked here, and the _setStatus('running') below starts it.
      this.state.elapsedMs = resumedElapsedMs({ elapsedMs: row.elapsed_ms, elapsedSince: row.elapsed_since, anchor, now, stepSum: this.state.totalActiveMs });
      this.state.elapsedSince = null;
      // The total is Σ steps (I2): rehydrate it with them, or the first persist of a resumed run writes
      // $0 and a resumed run that books nothing new finishes at $0 while its ledger keeps the spend.
      this.state.totalCostUsd = sumStepCosts(this.state.steps);
      // Session groups (Task 47): the session summaries the row holds (outcome.sessionHosts) stay the run's; a resumed
      // SessionHost then folds its trace on top, and a kill-switch resume keeps the history it does not extend.
      if (saved.state?.sessionHosts && typeof saved.state.sessionHosts === 'object') this.state.sessionHosts = saved.state.sessionHosts;
      // Run progress (D7): the facts the row holds (outcome.progressFacts) stay the run's: the fan-outs and review passes
      // done before the pause. Restored before the first persist below, which replaces the outcome whole. A copy, with
      // the objects the writers index into, so the run never writes into saved.state.
      const savedFacts = saved.state?.progressFacts;
      if (savedFacts && typeof savedFacts === 'object') {
        this.state.progressFacts = { ...savedFacts, tasks: { ...(savedFacts.tasks || {}) }, reviews: { ...(savedFacts.reviews || {}) } };
      }
      // The sandbox's files to review (outcome.execEnvReview) stay the run's too: the first persist replaces the outcome
      // whole. A copy, as above.
      if (Array.isArray(saved.state?.execEnvReview)) this.state.execEnvReview = saved.state.execEnvReview.map((x) => ({ ...x }));
      // Rerun: the link run() mirrors at start, so a resumed rerun's live page still links back.
      if (row.rerun_of) this.state.rerunOf = resolveRerunOf(row.rerun_of);
      // Plan 03 (C4): a resumed run keeps its plan, or _engineRun renders a task document without it.
      const planRef = parsePlanRef(row.plan_ref);
      if (planRef) this.state.planRef = planRefState(planRef);
      this.baseName = row.base_name;
      this.planDatePrefix = row.date_prefix;
      this.pipeline = { id: row.id, dir: rp.pipelineDir, promptText: row.prompt || '', planRef };
      this.state.pipelineDir = rp.pipelineDir;
      // Ownership starts at the claim (claimForResume above; nothing awaited since): beat from here,
      // so no liveness sweep reads the rehydrating row as dead, and drop the store commands aimed at
      // the run's earlier incarnation NOW. A command mailed from here on is meant for this run: the
      // control poller holds it until the run is rehydrated (_checkControlSlot), then executes it.
      this._startHeartbeat();
      this._nightSyncCounts();              // night counters continue from the DB, not from 0
      this.logWriter.bind(rp.pipelineDir);
      this._bindTelemetry(rp.pipelineDir);
      recordArtifact(row.id, RUN_LOG_KIND, RUN_LOG_FILE);
      if (this._staleResumeModel) {
        this._log('orchestrator', 'warn', this._staleResumeOwner
          ? `model ${JSON.stringify(this._staleResumeModel)} the run was started with is a ${this._staleResumeOwner} model; resuming on ${this.claude.engine}'s default model`
          : `model ${JSON.stringify(this._staleResumeModel)} the run was started with is no longer in the catalog; resuming on the default model`);
      }
      if (this._resumeEngineSwitch) {
        const { from, to, pins } = this._resumeEngineSwitch;
        this._log('orchestrator', 'warn', !pins
          ? `the run's saved engine is ${from}; resuming on ${to} as asked; a paused step starts a fresh session`
          : from === to
            ? `resuming every step on ${to} as asked, steps set to another harness included; a paused step starts a fresh session`
            : `the run's saved engine is ${from}; resuming every step on ${to} as asked, steps set to another harness included; a paused step starts a fresh session`);
      }
      this.stepModels = rp.stepModels || null;
      this.workflowId = rp.workflowId || this.workflowId;
      // Pauses are counted only in _completePaused, so a crash-resume of an `interrupted`
      // run adds a resume but no pause (§4.4 decision 6). The stamp is consumed here.
      this._metricsIv = {
        questions: iv.questions | 0, pauses: iv.pauses | 0, resumes: (iv.resumes | 0) + 1,
        pausedMs: (Number.isFinite(iv.pausedMs) ? iv.pausedMs : 0) + parkedMs, pausedAt: null,
        lastPauseReason: iv.lastPauseReason ?? null, lastPauseDetail: iv.lastPauseDetail ?? null,
      };
      // The saved point carries the pause that produced it; a resumed run is running.
      this._clearPauseReason();
      // #1450: the run's premium confirmations, plus the one this resume makes ("Continue on <model>").
      this._confirmModelOnResume(rp);
      // A network outage keeps its first-failure time across a resume: the max wait counts from it (D6).
      this._net = rp.network && typeof rp.network.since === 'string'
        ? { since: rp.network.since, origin: rp.network.origin ?? null, reachable: null, waiting: false } : null;
      // D7: only a resume the server made for a usage limit continues the streak.
      const prevAuto = Number.isSafeInteger(rp.autoLimitResumes) ? rp.autoLimitResumes : 0;
      this._autoLimitResumes = this.opts.autoLimitResume ? prevAuto + 1 : 0;
      this.state.lastAction = null;
      this._recordAction('resume', this.opts.resumedBy || null);
      // Rehydrate the run's selection BEFORE re-resolving so resume enforces the
      // LATEST saved set definition (missing set -> warn + Permissive, inside
      // _resolveGuardrails). Legacy resume points without the field were written
      // before the per-run picker, when every run was Permissive: they stay so,
      // whatever the install default is now. Keep state in sync for re-persist.
      this.guardrailsId = rp.guardrailsId || 'permissive';
      this.state.guardrailsId = this.guardrailsId;
      this.mcpOptOut = Array.isArray(rp.mcpOptOut) ? rp.mcpOptOut : [];
      await this._resolveGuardrails();
      await this._resolvePolicy();
      this._noteLocalTagDimensions();
      for (const line of this._engineGate(engineGateNodes)) await appendAudit(this.pipeline.dir, line);
      // Restore the EFFECTIVE instruction from the resume point — by dispatch time
      // run() has replaced the detect-time tools.instruction with the in-worktree
      // graph-build outcome (worktreeGraphInstruction() or ''). Falling back to
      // tools.instruction would tell resumed agents a graph exists that the original
      // run suppressed. (Fallback keeps old-shape resume points working.)
      this.toolInstruction = typeof rp.toolInstruction === 'string' ? rp.toolInstruction : (this.state.tools?.instruction || '');

      try {
        resumeManifest = await this._reattachCheckouts(row, rehydrated, { manifest: resumeManifest });
      } catch (err) {
        if (err?.code === CHECKOUT_GONE) attached = true;   // the run ends here, with the checkouts still there registered
        throw err;
      }
      attached = true;
      // wf_workspace_resynth paused BEFORE its start-time freeze (a user pause during setup keeps even a
      // terminal setup error as a pause — run()'s catch): freeze now, or end the run (terminal). A no-op
      // once stored-map.json exists, so an ordinary resume reuses the frozen copy.
      await this._freezeStoredMap();

      // ── prompts/registry (cheap, local) ──
      this.registry = loadAgentRegistry(this.agentsDir);
      this.agentPrompts = await this._loadAgentPrompts();

      // E5: keep the point on the row until the first new snapshot replaces it — a crash during the
      // first node after a resume must leave the run resumable. Only what described the PAUSE goes
      // (its reason, who paused, the paused harness's ownership token): the run is running again.
      // A resume that switched harness drops the steps' pins before this first write: a failure or a crash before the
      // graph engine adopts the manifest must not leave the old pins for a later plain resume to run again.
      if (this._resumeEngineSwitch?.pins) {
        if (rp.manifest) rp.manifest = manifestWithoutEngines(rp.manifest);
        if (this.state.stepper) this.state.stepper = manifestWithoutEngines(this.state.stepper);
      }
      this._checkAbort();   // a stop during the setup above is final: no 'running' follows it (#1493)
      this.state.resumePoint = runningPoint(rp);
      this._setStatus('running');
      await this._persist();
      this._startHeartbeat();
      await this._auditAction('resume', String(rehydrated.audit || '').replace(/\.\s*$/, ''));
      if (this.opts.resumeCause === 'network') this._log('orchestrator', 'info', 'network back; resumed');
      this._emit('state', this.getState());
      this._rehydrated = true;
      // The pause that parked this run is over; it must not colour a later failure
      // or stop (§4.4 decision 2).
      this._metricsIv.lastPauseReason = null;
      this._metricsIv.lastPauseDetail = null;
      if (this._signalPause) this.pauseForSignal(this._signalPause);

      // 3a') Auto workflow (spec §5.6): a run that paused BEFORE its graph was
      // decided re-enters the decision HERE — before the setup replay, so the
      // skills gate and the context assembly below see the ADOPTED agent keys, not
      // the bootstrap's empty set. null for a saved workflow and for an Auto run
      // that already adopted (rp.workflowId is then the real id).
      await this._takeRunSlot();   // the run queue, as in run(): a resume holds a slot too
      // A run that paused mid-setup resumes INSIDE its preflight: the bookend's clock
      // runs through the re-decision and the replay below (_endPreflight closes it).
      if (rp.setupIncomplete === true) {
        this.state.setupStage = 'Checking the setup';
        this._bookend('preflight', 'start');
      }
      await this._decideTopology({ resume: rp });
      this._checkAbort();

      // ── setup replay (D7): a converted setup failure paused this run before its
      //    checkout / graph / skills gate existed. Re-run exactly what run() never
      //    finished. Placed HERE: _setupRunRoot persists, and the row must already
      //    read 'running' (above), never the constructor's 'idle'.
      let replayedSkills = null;
      if (rp.setupIncomplete === true) {
        this.state.titleProvisional = rp.titleProvisional === true;
        replayedSkills = await this._replaySetup();
        // The replay (re)wrote the run manifest; the re-assembly below reads it.
        if (this.runRootMode === 'detached') resumeManifest = await readRunManifest(this.runRoot, { strict: true });
      }
      // A run paused while its graph was still building (the build stops with the run) gets it now:
      // reused when that build had finished, else rebuilt in the background. The replay above did it already.
      if (rp.setupIncomplete !== true) {
        if (this.isWorkspace) { if ([...this.toolInstructions.values()].some((v) => !v)) await this._buildWorktreeGraphAll(); }
        else if (!this.toolInstruction) await this._buildWorktreeGraph();
      }
      this._setupDone = true;
      this._endPreflight();

      // ── §5.2 detached resume: idempotent re-assembly (self-healing) ──
      // Only when the RECORDED mode is 'detached', and NEVER with a resolvedSkills
      // variable — that path does not exist here: resume never runs
      // collectRequiredSkills/validateSkills (it loads registry + channelDefs +
      // agentPrompts only, and a mid-run resume carries a frozen rp.plan). The
      // `name -> {source, path, requiredBy}` map persisted at first assembly is the
      // substitute. Assembly is a pure function of members + settings + graph
      // outcomes + that map, so a missing CLAUDE.md / mcp.json / skill mount
      // self-heals byte-identically. Workspace graph instructions were rehydrated
      // from the bus channel above; single-project runs leave the map empty exactly
      // as on a fresh run, and the generator tolerates a missing instruction per
      // member. A member real dir deleted while paused degrades per §8.20 — a
      // missing SOURCE never throws (a missing worktree still hard-fails, above).
      if (this.runRootMode === 'detached') {
        await this._assembleContext(replayedSkills ?? (resumeManifest?.skillResolutions ?? new Map()));
        // AFTER the assembly: it rewrites run.json.warnings wholesale, so recording
        // this first would drop it from the durable ledger.
        if (!resumeManifest && !replayedSkills) {
          await this._recordRunWarning(
            'run.json was missing or unparseable, so the bundle/plugin skills this run mounted ' +
            'could not be restored to the skill mount; real-dir and root skills were re-mounted ' +
            'normally. An agent that declares `requiresSkills` may not find its skill.',
          );
        }
      } else {
        // Skills registry §4.3: a legacy run has no assembly, so its set skills are re-resolved and
        // the mount rebuilt here (the detached re-assembly above does both inside _assembleContext).
        await this._resolveSkillsLegacy({ resume: true });
        // Same reason as a fresh legacy run: the spawn capability is probed even without an assembly.
        await this._recordCapabilities();
      }

      // Agent memory on resume (§5): capture what the interrupted execution wrote, then mount
      // again from the frozen set (an ordinary local run keeps its writable copy: I4).
      mounted = true;
      await this._mountMemory({ resume: true });
      await this._registerEngineConfig();
      await this._resumeExecEnv();   // remote only: reconnect to the parked sandbox (or create it)

      const dispatched = await this._engineRun({ resume: rp, rehydrated });
      this._checkAbort();
      if (dispatched === 'paused') return await this._completePaused();
      if (dispatched === 'stopped') return await this._settleStopped();
      await this._finalizeWorkspaceScan();   // Workspace scan workflows only (wf_workspace_scan, wf_workspace_resynth): create/update the workspace (D6)
      this._checkAbort();   // a stop during it is final: 'done' is never written over it (#1659)

      return await this._finishDone();
    } catch (err) {
      return await this._endOnError(err, { fallbackPoint: rp, leftMounts: attached && !mounted });
    } finally {
      const ended = this.state.status !== 'paused' && this.state.status !== 'pausing';
      await this._closeOut({ teardown: ended && attached, execEnv: ended ? 'finish' : null, keepPolicy: ended });
    }
  }

  /** The good end of a run, fresh or resumed. Callers write `return await`, or a failure in here skips their `catch`.
   *  @returns {Promise<{status:'done', pipelineDir:string}>} */
  async _finishDone() {
    this._setStatus('done');
    this.state.resumePoint = null; // finished rows are not resumable (clears the boundary trail)
    this._bookend('done', 'done');
    await this._finalizeDirections();
    await this._persist();
    await appendAudit(this.pipeline.dir, `Pipeline finished with status **done**.`);
    await this._buildResults();          // refs + worktree still live here
    await this._stampDefrag();           // AFTER the final sync inside _buildResults counted the defragmenter's writes
    await this._reportToSource();        // task-source write-back (never throws, spec §7.5)
    await this._recordRunMetrics('done');
    this._emit('done', { status: 'done', pipelineDir: this.pipeline.dir });
    return { status: 'done', pipelineDir: this.pipeline.dir };
  }

  /**
   * Every other end of run() and resume(), from their `catch`: a pause that unwound as a throw, a stop, a failure the
   * policy turns into a pause, else the error end. Callers write `return await`: their `finally` closes the run by the
   * status this leaves.
   * @param {any} err
   * @param {{fallbackPoint?:object|null, launch?:boolean}} [o]
   *   fallbackPoint: the point a resume consumed: a run paused again before its engine made a new one stays resumable;
   *     without one the engine decides what a pre-dispatch point looks like.
   *   launch: a fresh run, which can fail before its row exists.
   *   leftMounts: a resume that has not taken over what the paused step left in its checkout (_registerLeftMounts).
   */
  async _endOnError(err, { fallbackPoint = null, launch = false, leftMounts = false } = {}) {
    if ((isPause(err) || this.state.status === 'pausing') && this.state.status !== 'stopped') {
      // A plain error that landed while a user pause was unwinding (a setup step that
      // failed under the pause): the user's pause keeps the reason, the run log keeps
      // the failure. _completePaused stamps setupIncomplete when setup never finished.
      if (!isPause(err) && !isAbort(err)) {
        this._log('orchestrator', 'error', `failed while pausing: ${clipMiddle(err?.message || err, 500)}`, err?.stream ? ERR_STREAM : null);
      }
      if (this.pipeline) {
        if (!this.state.resumePoint) this.state.resumePoint = fallbackPoint ?? this._enginePrePausePoint();
        return await this._completePaused();
      }
      if (launch) {
        // No pipeline yet: nothing to resume; treat as stopped.
        this._setStatus('stopped');
        await this._finalizeDirections();   // report an unread inbox on every terminal outcome
        this._emit('done', { status: 'stopped', pipelineDir: null });
        return { status: 'stopped', pipelineDir: null };
      }
    }
    if (leftMounts) await this._registerLeftMounts();
    if (isAbort(err) || this.state.status === 'stopped') return await this._settleStopped();
    if (this.pipeline) {
      // The SETUP / SHELL site (failure-policy.mjs): a failure once the row exists.
      try {
        const paused = await this._pauseForFailure(err, fallbackPoint);
        if (paused) return paused;
      } catch (err2) {
        // Last resort: the pause bookkeeping itself failed. Fall through to the
        // error shape (persist/audit/results/write-back) rather than reject the run.
        // The caller's finally tears the checkout down on 'error' — never leave a
        // point that names it (the stop branch clears it too).
        this._log('orchestrator', 'error', `pause bookkeeping failed: ${err2?.message || err2}; ending the run as a launch error`);
        this.state.resumePoint = null;
      }
    }
    // No row yet (topology, preflight, tool detection): the LAUNCH site. Its only
    // enactable verdict is a terminal error — there is nothing to resume into.
    else if (launch) this._launchVerdict(err);
    // A stop that landed while the failure was being paused is final: 'error' is never written over it (#1659).
    if (this.state.status === 'stopped') return await this._settleStopped();
    this._setStatus('error');
    await this._finalizeDirections();   // report an unread inbox on every terminal outcome
    const message = err?.message || String(err);
    this._emit('error', { message, ...(launch && err?.clash ? { clash: err.clash } : {}) });   // a setup clash carries its clash (A3)
    if (this.pipeline) {
      await this._persist();
      await appendAudit(this.pipeline.dir, `Pipeline **error**: ${message}`);
      // The diff artifact must survive a non-done terminal path too: the work done
      // up to this point IS committed onto the kept feature branch by the teardown
      // in the caller's finally, so History has to be able to show it. Safe HERE and
      // only here — the checkpoint refs and the worktree are still live until that
      // teardown runs. Best-effort by construction (its own try/catch logs a warn
      // and never rethrows), and a no-op when the run stopped before any checkpoint
      // existed. The terminal `done` event is emitted AFTER it so the History row never
      // paints as "no diff captured" for the tick before the artifact lands.
      await this._buildResults({ stage: true });
      await this._reportToSource(); // eventForStatus('error') -> 'failed' (design PR12: no longer success-only)
    }
    await this._recordRunMetrics('error', err);
    this._emit('done', {
      status: 'error',
      pipelineDir: this.pipeline?.dir || null,
    });
    return { status: 'error', pipelineDir: this.pipeline?.dir || null, error: message };
  }

  /**
   * What run(), resume() and stopPaused() do last, whatever happened: one list, so no end can forget a step. Callers
   * work the arguments out inside their `finally`, where the status is the one the run ended with.
   * @param {object} o
   * @param {boolean} o.teardown  commit the work onto the kept branch and remove the run root and its checkouts: the
   *   branch is kept, except a workspace member's this run never changed and every branch of a read-only scan. The base
   *   check reads what the teardown committed, so it runs only with it. False on a pause, and on an end that never got
   *   its checkouts back: the next sweep (sweepRunRoots) removes the run root once no checkout in it holds uncommitted work
   *   and no Folder copy waits. A Folder copy whose changes were never listed stays until the run is archived.
   * @param {'finish'|'drop'|null} o.execEnv  the sandbox of a remote run. It does not follow `teardown`: 'finish' on every
   *   end that is no pause, 'drop' for a paused run that is stopped, or a sandbox keeps running.
   * @param {boolean} o.keepPolicy  apply the project's keep-the-checkout policy
   */
  async _closeOut({ teardown, execEnv = null, keepPolicy }) {
    this._stopHeartbeat(); // clear timer + NULL owner columns
    this._runSlot?.release(); this._runSlot = null;   // a paused run waits for a slot again on resume
    await this._stopGraphBuild();   // before teardown removes the checkout it writes into (a resume rebuilds or reuses it)
    if (execEnv === 'finish') await this._finishExecEnv();   // the last sync, then the sandbox goes (before the teardown commit)
    else if (execEnv === 'drop') await this._dropSavedSandbox();   // the parked one: its changes were synced at park time
    if (teardown) await this._teardownRunRoot().catch((e) => this._log('worktree', 'warn', `teardown: ${firstLine(e?.message || e)}`));
    else if (execEnv) {   // ended, but the run root stays: not with its secrets
      await this._closeMcp();
      await runFolders.warnUnlistedCopies(this).catch(() => {});
    }
    if (keepPolicy) await this._keepCheckoutByPolicy().catch((e) => this._log('worktree', 'warn', `keep policy: ${e?.message || e}`));
    if (teardown) await this._checkBaseAfterRun().catch((e) => this._log('git', 'warn', `base check: ${e?.message || e}`));   // #620
    await this._closeTelemetry();
    await this.logWriter.close().catch(() => {}); // flush + stop timer (last, to capture the teardown's log lines)
  }

  /**
   * What the saved row says about the shape of the run, back on this harness: its run-root mode and, for a workspace, the
   * fields the row keeps in workspace_meta. A resume does this first, before a step that can fail: the error end writes
   * the row from this state, and a field that is not back yet would be gone from the row. Safe to do twice.
   * @param {object} row the pipelines row
   * @returns {object|null} the parsed workspace_meta
   */
  _restoreRecordedShape(row) {
    // ── run-root mode: read the RECORDED value, never the live flag (§10) ──
    // Single-project rides state.branch.runRootMode (the pipelines.branch JSON
    // column); workspace rides workspace_meta.runRootMode (real only because of the
    // whitelist fold of runs/run-state.mjs). Absent ⇒ 'legacy', correct for every
    // pre-change row. A run can therefore never be resumed into a mode it was not
    // started in, no matter when the default flips or rolls back.
    const meta = parseJsonOr(row.workspace_meta, null);
    const recordedRaw = this.isWorkspace ? meta?.runRootMode : this.state.branch?.runRootMode;
    this._modeRecorded = !!recordedRaw;                       // a setup-incomplete point may carry none
    // (A setup paused in createWorktree now persists a pending member record in `branch`,
    // so its replay pins the first attempt's mode too — the more correct behaviour.)
    const recordedMode = recordedRaw || 'legacy';
    // A run without a project is always detached: its work/ folder lives in the run root.
    this.runRootMode = recordedMode === 'detached' || this.workMode === 'none' ? 'detached' : 'legacy';
    // Re-stamp BEFORE the first persist so a resumed workspace run re-persists the
    // pin rather than dropping it (toPipelineRow reads it off state every persist).
    this.state.runRootMode = this.runRootMode;
    if (this.runRootMode === 'detached') this.runRoot = join(worcaHome(), 'runs', row.id);
    if (this.isWorkspace && meta) {
      this.workspaceDescription = meta.workspaceDescription || '';
      this.checkpointRefs = meta.checkpointRefs || {};
      Object.assign(this.state, {
        target: 'workspace', workspaceId: meta.workspaceId, workspaceKey: this.workspaceKey,
        workspaceName: meta.workspaceName, workspaceDescription: this.workspaceDescription,
        projectKeys: meta.projectKeys || [], projects: meta.projects || [],
        checkpointRefs: this.checkpointRefs, branches: meta.branches || {},
      });
    }
    return meta;
  }

  /**
   * Re-attach a parked run's checkouts from its saved row — the run-root mode it RECORDED,
   * the single-project worktree and every workspace member's — so the teardown (and, on a
   * resume, the agents) read the same shapes a fresh run builds. Shared by resume() and
   * stopPaused(). `strict` (resume): a missing worktree throws (code CHECKOUT_GONE, the first
   * one names it) — the run cannot continue without it — but only once every checkout still there
   * is registered, so that the end of the run commits the work in them.
   * Not strict (a stop): it is logged and skipped — there is nothing to commit
   * from a checkout that is gone, and the stop must still land.
   * @param {object} row the pipelines row
   * @param {{checkpointRef:string|null, memberWorktrees:Array}} rehydrated _engineRehydrate's result
   * @param {{strict?:boolean, manifest?:object|null}} [opts] `manifest`: run.json, when the caller has read it
   * @returns {Promise<object|null>} the run manifest read on a detached run (resume re-assembles from it)
   */
  async _reattachCheckouts(row, rehydrated, { strict = true, manifest = null } = {}) {
    await this._loadTryExcludes();   // a test try's kept-out paths, before anything diffs or commits
    const meta = this._restoreRecordedShape(row);
    let resumeManifest = null;
    let refusal = null;
    const gone = (what, left) => {
      if (!strict) this._log('worktree', 'warn', `${what}; ${left}`);
      else refusal ??= Object.assign(new Error(`${what}; cannot resume`), { code: CHECKOUT_GONE });
    };
    const attached = () => { if (refusal) throw refusal; return resumeManifest; };
    if (this.runRootMode === 'detached') {
      // Rehydrate the §8.8 injected set from the manifest FIRST, so teardown still
      // excludes/rescues/cleans even if re-assembly is skipped or degrades; the
      // re-assembly result then overwrites it. Strict: without that set a commit would take in what Worca mounted.
      resumeManifest = manifest ?? await readRunManifest(this.runRoot, { strict: true });
      if (resumeManifest?.injectedPaths) this.injectedPaths = injectedRecordsOf(resumeManifest);
    }

    if (this.workMode === 'folder' && !this.isWorkspace) {   // P5: an all-Folder workspace takes the rehydration loop
      const key = this.members[0]?.projectKey;
      let copy = this.state.branch?.copyDir || null;
      // a copy that is not the run's own folder (a link the agent swapped in) is no copy: mounts and scans never follow it
      if (copy && !(await folderCopyRoot(copy, { pipelineId: row.id, key }))) {
        gone(`copy missing: ${copy}`, 'nothing to keep');
        copy = null;
      }
      if (copy && key) { this.workDirs.set(key, copy); this.workDir = copy; this._setFolderRecord(key, {}); }
      this.checkpointRef = null;
      this.runCwd = copy;
      return attached();
    }

    if (this.workMode === 'none') {
      // P3: a run without a project re-attaches its own work/ folder — always detached, no worktree, no checkpoint, no git.
      let work = join(this.runRoot, WORK_DIR_NAME);
      if (!existsSync(work)) {
        // A run paused before its setup made work/ (setupIncomplete: _setupDone is false) — the setup replay creates it.
        if (!strict || this._setupDone) gone(`work folder missing: ${work}`, 'nothing to keep');
        work = null;
      }
      if (work && !(await ownWorkDir(work))) {
        // P3-D19: work/ was the agents' cwd — one swapped for a link is never worked in, mounted into or harvested.
        gone(`work folder is not the run's own: ${work}`, 'nothing to keep');
        work = null;
      }
      if (work) { this.workDirs.set(NO_PROJECT_KEY, work); this.workDir = work; }
      this.checkpointRef = null;
      this.runCwd = work;
      return attached();
    }

    // ── worktree re-attach (single-project; workspace below) ──
    let wt = this.state.branch?.worktreeDir;
    if (wt && !mayBeThere(wt)) {
      // A workspace's `branch` mirrors a member, and the member loop below warns for it.
      if (strict || !this.isWorkspace) gone(`worktree missing: ${wt}`, 'nothing to commit or remove');
      wt = null;
    }
    if (wt) {
      this.workDir = wt;
      this.branchInfo = {
        worktreeDir: wt,
        branch: this.state.branch.feature,
        sourceBranch: this.state.branch.source,
        reusedExisting: true,
      };
      if (!this.isWorkspace) {
        // Unified shapes must hold on resume too: one workDirs entry + one
        // checkpointRefs entry, so _buildResults / _reposCtx / _teardownRunRoot
        // read the same shape they do on a fresh run.
        const onlyKey = this.members[0]?.projectKey;
        if (onlyKey) {
          this.workDirs.set(onlyKey, wt);
          this.branchInfos.set(onlyKey, this.branchInfo);
          this.checkpointRefs[onlyKey] = rehydrated.checkpointRef;
          this.state.branches = { ...(this.state.branches || {}), [onlyKey]: { ...this.state.branch } };
          this._mirrorPrimaryCheckpoint();
        }
      }
    }
    this.checkpointRef = rehydrated.checkpointRef;
    // §5.3: cwd for every spawn. Detached workspace runs start at the neutral run root; everything else at the recorded
    // worktree — identical to a legacy run that never paused.
    this.runCwd = (this.runRootMode === 'detached' && this.isWorkspace)
      ? this.runRoot
      : (wt || null);

    // ── workspace rehydration (no-op on single-project) ──
    if (this.isWorkspace && meta) {
      this.workspaceOverrides = await this._scanOverrides();
      // P5: a Folder member re-attaches its copy from its record (the recorded mode: members come from
      // workspace_meta.projects) — never branchInfos, never a diff base.
      for (const m of this.members) {
        if (this._memberWorkMode(m.projectKey) !== 'folder') continue;
        let copy = meta.branches?.[m.projectKey]?.copyDir || null;
        if (copy && !(await folderCopyRoot(copy, { pipelineId: row.id, key: m.projectKey }))) {
          gone(`copy missing: ${copy}`, 'nothing to keep');
          copy = null;
        }
        if (copy) this.workDirs.set(m.projectKey, copy);
      }
      for (const p of rehydrated.memberWorktrees) {
        if (p.projectKey && p.worktreeDir) {
          if (!mayBeThere(p.worktreeDir)) {
            gone(`worktree missing: ${p.worktreeDir}`, 'nothing to commit or remove');
            continue;
          }
          this.workDirs.set(p.projectKey, p.worktreeDir);
          this.toolInstructions.set(p.projectKey, p.graphInstruction || '');
          // Re-arm teardown: _teardownWorktreeAll returns immediately on an empty
          // branchInfos map, so without this a resumed workspace run reaching
          // done/stopped/error would leak every member worktree and never run
          // _commitWork (resumed work silently absent from the feature branches).
          // Shape mirrors createWorktree()'s result as registered by _setupRunRoot.
          this.branchInfos.set(p.projectKey, {
            worktreeDir: p.worktreeDir,
            branch: meta.branches?.[p.projectKey]?.feature,
            sourceBranch: meta.branches?.[p.projectKey]?.source,
            reusedExisting: true,
          });
        }
      }
    }
    // A run paused before the diff-base fix persisted the project checkout's HEAD as its base.
    // Correct it from the recorded worktree start before anything diffs, persists or renders it.
    await this._reconcileDiffBases();
    await runTeardown.checkBranchTips(this, row);
    return attached();
  }

  /**
   * Re-attached members only (`workDirs`): adopt the RECORDED start of each checkout as its diff
   * base — `diffBase` (a reused branch's fork point) or `baseSha` (a fresh start) — when it differs
   * from the persisted base and is in the checkout's history, with one audit line per change.
   * A pending (setup-incomplete) member is not attached; the setup replay sets its base. A record
   * with neither field keeps its base. A member with NO persisted base is left alone: its diff is
   * skipped today, and a legacy empty dir inside the project repo would let the ancestor check pass
   * against the user's own checkout. Shared by resume and stop-of-paused. Runs before `_rehydrated`
   * (the 'resume' failure site), so it NEVER throws.
   * A member whose record carries `startHead` (every checkout set up since base merges are measured) or `mergeIn` is
   * skipped: its base may be a synthetic auto-merge commit, never an ancestor of HEAD, and `_refreshMergeBases` (run by
   * the first diff reader) recomputes it from the record.
   */
  async _reconcileDiffBases() {
    const short = (s) => (s ? String(s).slice(0, 10) : 'none');
    try {
      let changed = false;
      for (const [key, dir] of this.workDirs.entries()) {
        const rec = this.state.branches?.[key];
        if (rec?.mergeIn || rec?.startHead) continue;     // D8: _refreshMergeBases owns a recorded start's base
        const want = rec && rec.worktreeDir ? (rec.diffBase || rec.baseSha || null) : null;
        const had = this.checkpointRefs[key] || null;
        if (!want || !had || want === had) continue;
        if (!(await isAncestor(dir, want, 'HEAD'))) {
          this._log('worktree', 'warn', `${key}: recorded start ${short(want)} is not in the checkout's history; keeping diff base ${short(had)}`);
          continue;
        }
        this.checkpointRefs[key] = want;
        changed = true;
        if (this.pipeline?.dir) {
          await appendAudit(this.pipeline.dir, `Diff base for \`${key}\` corrected to the worktree's start: \`${short(had)}\` → \`${short(want)}\`.`);
        }
      }
      if (!changed) return;                               // nothing corrected: state stays exactly as re-attached
      this._mirrorPrimaryCheckpoint();
    } catch (err) {
      this._log('worktree', 'warn', `diff base check on resume failed: ${err?.message || err}`);
    }
  }

  /**
   * Stop a PAUSED run for good — stop()'s twin for a run no process drives. A paused run's
   * loop has already unwound, so stop() would only flip the status in memory (no `done`,
   * no persist, no teardown). This claims the row (claimPausedForStop: paused -> stopped,
   * atomic), rehydrates what the stopped path and the teardown read, settles it through
   * _settleStopped and tears the checkout down as resume()'s finally does: the work so far
   * is committed onto the kept branch and the worktree is removed. Input: opts.resume, the
   * readPipelineForResume shape. `by` = who asked (identity.mjs actor).
   * @returns {Promise<{status:'stopped', pipelineDir:string|null}>}
   * @throws {Error} code 'NOT_PAUSED' when the row is no longer paused — nothing was touched
   */
  stopPaused(by = null) {
    const who = currentBillTo();
    const starter = this.resumeOpts?.row?.started_by ?? this.opts.startedBy ?? null;
    // resume()'s identities: billed to whoever asked, else the starter. A stop spawns no agent, so
    // the owner never picks an OS user here: the teardown's git runs as this process.
    return withBillTo(who && who !== 'local' ? who : (starter || who), () => this._stopPaused(by), { owner: starter || who });
  }

  async _stopPaused(by) {
    const saved = this.resumeOpts;
    if (!saved?.row || !saved?.resumePoint) throw new Error('stopPaused(): no saved pipeline provided');
    const { row, resumePoint: rp } = saved;
    // FIRST, before any await: the claim is what makes a racing resume or a second stop
    // lose, and stopPausedRun's beforeStop hook relies on nothing running in between.
    if (!claimPausedForStop(row.id)) {
      throw Object.assign(new Error(`pipeline ${row.id} is no longer paused`), { code: 'NOT_PAUSED' });
    }
    // Set once the checkouts are re-attached: only then does the teardown know every checkout it
    // removes. A run-root teardown on a half re-attached run would remove the run root with an
    // uncommitted worktree inside it.
    let reattached = false;
    try {
      try {
        // The snapshot was read before the awaits that led here (stopPausedRun): re-read the row now
        // that it is ours, so a booking that landed on it meanwhile (a title call outlives a pause) is
        // written back too. The claim dropped the resume point: the snapshot's stays.
        this._rehydratePausedState({ ...saved, state: readPipelineForResume(row.id)?.state || saved.state });
        this._recordAction('stop', by);
        // Before a step that can fail: the end takes the run folder's secrets away, and must know where that folder is.
        this._restoreRecordedShape(row);
        const rehydrated = await this._engineRehydrate(rp);
        await this._reattachCheckouts(row, rehydrated, { strict: false });
        reattached = true;
        // The parked executions end here: credit their pre-pause work while the checkouts are live.
        await this._engineCreditParked(rp, this._parkedKeys);
        await this._reattachMemoryForStop();
        // Not inside _reattachMemoryForStop: it returns early when memory never mounted. A stop never fails on it.
        try { await this._registerEngineConfig(); }
        catch (err) { this._log('orchestrator', 'warn', `stop: the engine's checkout config was not registered for removal (${err.message})`); }
      } catch (err) {
        // The stop stands — the row is already claimed. Settle with what is known (identity and
        // the pipeline dir at least), so the stopped path still persists, audits and emits done.
        // Only what failed is lost: e.g. a checkout that was not re-attached stays where it is
        // while it holds work (_closeOut).
        this.state.id = row.id;
        if (!this.pipeline) this.pipeline = { id: row.id, dir: rp.pipelineDir, promptText: row.prompt || '', planRef: parsePlanRef(row.plan_ref) };
        if (this.state.lastAction?.kind !== 'stop') this._recordAction('stop', by);
        this._log('orchestrator', 'warn', `stop: the run could not be fully restored (${err?.message || err}); settling it as stopped anyway`);
      }
      return await this._settleStopped();
    } finally {
      await this._closeOut({ teardown: reattached, execEnv: 'drop', keepPolicy: false });
    }
  }

  /** The saved row back into this harness, for a stop: identity, the pipeline dir and log,
   *  every field _persist() writes back (all but PAUSED_STATE_SKIP), and the pause bookkeeping
   *  the team metrics record (parked time up to now; why it parked stays on the record). */
  _rehydratePausedState({ row, resumePoint: rp, state: snap }) {
    for (const [k, v] of Object.entries(snap || {})) if (!PAUSED_STATE_SKIP.has(k) && v !== undefined) this.state[k] = v;
    // The execution the pause parked never runs again: it ends `stopped`, as a live stop leaves it,
    // and its pre-pause work is credited at this stop (_engineCreditParked, once re-attached).
    this._parkedKeys = new Set((this.state.steps || []).filter((s) => s.status === 'paused').map((s) => s.key));
    this.state.steps = (this.state.steps || []).map((s) => (s.status === 'paused' ? { ...s, status: 'stopped' } : s));
    // I2: the total is the sum of the step costs — rehydrated from them, exactly as resume() does.
    this.state.totalCostUsd = sumStepCosts(this.state.steps);
    this.state.id = row.id;
    this.state.status = row.status;            // 'paused' until _settleStopped flips it (no event here)
    this.state.lastAction = null;
    this._clearPauseReason();                  // a stopped run shows no pause banner
    this.baseName = row.base_name;
    this.planDatePrefix = row.date_prefix;
    this.workflowId = rp.workflowId || this.workflowId;
    this.pipeline = { id: row.id, dir: rp.pipelineDir, promptText: row.prompt || '', planRef: parsePlanRef(row.plan_ref) };
    this.state.pipelineDir = rp.pipelineDir;
    this._nightSyncCounts();                   // the Away mode counters the stopped frame reports
    this.logWriter.bind(rp.pipelineDir);
    this._bindTelemetry(rp.pipelineDir);
    recordArtifact(row.id, RUN_LOG_KIND, RUN_LOG_FILE);
    const iv = rp.interventions && typeof rp.interventions === 'object' ? rp.interventions : {};
    const pausedAt = Date.parse(iv.pausedAt || row.updated_at);
    this._metricsIv = {
      questions: iv.questions | 0, pauses: iv.pauses | 0, resumes: iv.resumes | 0,
      pausedMs: (Number.isFinite(iv.pausedMs) ? iv.pausedMs : 0) + (Number.isFinite(pausedAt) ? Math.max(0, Date.now() - pausedAt) : 0),
      pausedAt: null,
      lastPauseReason: iv.lastPauseReason ?? null, lastPauseDetail: iv.lastPauseDetail ?? null,
    };
  }

  /** A resume that ends before it mounted anything: the memory copy and the engine's config files are still where the
   *  paused step left them. Before the end is settled (it stages, the teardown commits) they join the paths a commit
   *  leaves out, and the notes in the copy are stored, as at a stop. Neither changes how the run ends. */
  async _registerLeftMounts() {
    const warn = (what) => (e) => this._log('orchestrator', 'warn', `resume: the ${what} was not registered for removal (${e?.message || e})`);
    if (!this.memory) await this._reattachMemoryForStop().catch(warn('memory copy'));
    await this._registerEngineConfig().catch(warn("engine's checkout config"));
  }

  /** The interrupted execution's memory writes, back to the store. A pause does not sync the
   *  execution it killed — resume()'s _mountMemory does, first thing. A stop never remounts:
   *  it adopts the ledger's mount as this run's memory instead, so _settleStopped's
   *  _buildResults runs the run-end sync (exactly as a live stop's does), the teardown excludes
   *  and removes the §8.8 entry, and the server's done hook pokes the open Memory views. */
  async _reattachMemoryForStop() {
    if (!this.pipeline?.dir) return;
    const cwd = this.runCwd || null;
    // C8: the checked ledger — its mount is the writable copy since the write split, or the in-checkout rules dir of a run
    // paused before it (a pause keeps the checkout); its dirs are the run's own, recomputed.
    const dirs = mountDirs({ members: this.members, isWorkspace: this.isWorkspace, memoryScope: this.memoryScope });
    const ledger = await this._checkedMemoryLedger({ cwd, mount: memoryWorkPath(this.pipeline.dir), dirs });
    if (!ledger) return;   // never mounted, or no usable ledger
    const scope = (this.runRoot && cwd === this.runRoot) ? 'runRoot'
      : ([...this.workDirs.entries()].find(([, d]) => d === cwd)?.[0] ?? null);
    if (scope) await this._registerMemoryMount(scope);
    this.memoryChanges = ledger.changes;
    this.state.memory = this.memorySummary();
    this.memory = { root: memoryRoot(), mount: ledger.mount, rules: null, dirs: ledger.dirs, baseline: ledger.baseline };
  }

  // ── The run root, the branches and the checkpoints (run-git-setup.mjs) ──
  _earlyBranch() { return gitSetup.earlyBranch(this); }
  _resolveSingleBranches(opts) { return gitSetup.resolveSingleBranches(this, opts); }
  _setupRunRoot(opts) { return gitSetup.setupRunRoot(this, opts); }
  _resolveMemberBranches(m, opts) { return gitSetup.resolveMemberBranches(this, m, opts); }
  _ensureGitCheckpointFor(dir) { return gitSetup.ensureGitCheckpointFor(this, dir); }
  _mirrorPrimaryCheckpoint() { return gitSetup.mirrorPrimaryCheckpoint(this); }
  _ensureGitCheckpoint(opts) { return gitSetup.ensureGitCheckpoint(this, opts); }
  _ensureGitCheckpointAll(opts) { return gitSetup.ensureGitCheckpointAll(this, opts); }
  _pendingStart(key) { return gitSetup.pendingStart(this, key); }
  _reusedBranchBase(m, source, featureRaw, pending, syncRecord) { return gitSetup.reuseBaseOfMember(this, m, source, featureRaw, pending, syncRecord); }
  _ensureLocalSource(m, name, opts) { return gitSetup.ensureLocalSource(this, m, name, opts); }
  _syncMemberBase(m, source, opts) { return gitSetup.syncMemberBase(this, m, source, opts); }

  // ── Workflow tests: a try's own steps (workflow-tests/try-profile.mjs) ──
  async _runTrySetup() { return tryProfileOf(this).setupStage(); }
  async _loadTryExcludes() { return tryProfileOf(this).excludes(); }
  async _untrackedDirs(cwd) { return tryProfileOf(this).untrackedDirs(cwd); }
  async _pluginsOffInCheckout() { return tryProfileOf(this).pluginsOff(); }

  // ── Folder runs (P1, CONTRACT §2), keyed by member (S23). Single project: the member record is state.branch. ──
  _memberWorkMode(key) {
    if (!this.isWorkspace) return this.workMode;
    return this.memberByKey.get(key)?.workMode === 'folder' ? 'folder' : 'git';   // P5: the recorded per-member mode
  }
  _folderFilesFor(key) { return this.isWorkspace ? folderMemberFiles(this.pipeline.dir, key) : folderFiles(this.pipeline.dir); }
  _folderRecord(key) { return this.isWorkspace ? (this.state.branches?.[key] ?? null) : this.state.branch; }
  /** The member's real folder: its record's realDir, else its projectDir. */
  _folderRealDir(key) {
    const m = this.members.find((x) => x.projectKey === key);
    return this._folderRecord(key)?.realDir || (m?.projectDir ? resolve(m.projectDir) : null);
  }
  /** The links the project itself had on the way to its mounts before any agent ran (mount-folder.mjs), from the run's
   *  branch record in the database; null: it had none, or the run started before Worca recorded them. */
  _mountLinks(key) { return this._folderRecord(key)?.mountLinks ?? null; }
  /** Notes where worca's mounts of the member `key` stand in its checkout, and which folder each one is (`only`: that path
   *  alone), for _leadsElsewhere. What git tracks behind a link is the project's, not a mount, and gets no note. `later`:
   *  agents have worked there since the mounts were made (a paused run that is stopped), so in a copy, which has no index
   *  to ask, nothing behind a link does. */
  _noteMounts(key, { only = null, later = false } = {}) {
    const dir = this.workDirs?.get(key);
    const notes = (this._mountedAt ??= new Map());
    for (const e of dir ? this.injectedPaths?.[key] ?? [] : []) {
      if (!e?.path || (only && e.path !== only)) continue;
      const at = gitPathOf(dir, e.path);
      const theirs = at !== e.path && (this._memberWorkMode(key) === 'git' ? !!at && tracksPath(dir, at, this._tryGitEnv()) : later);
      if (!at || theirs) notes.delete(`${key}\0${e.path}`);
      else notes.set(`${key}\0${e.path}`, { at, id: entryId(join(dir, at)) });
    }
  }
  /** Whether a link inside the checkout leads worca's mount `e` to something else than what worca put there: an agent linked
   *  one skills folder to the other, or moved the project's skills and linked both. Those are the project's files: they are
   *  committed like any other and never removed. A mount that moved along is still worca's. */
  _leadsElsewhere(key, e, dir = this.workDirs?.get(key)) {
    const at = dir ? gitPathOf(dir, e.path) : e.path;
    if (!at || at === e.path) return false;
    if (!this._mountedAt) for (const k of Object.keys(this.injectedPaths ?? {})) this._noteMounts(k, { later: true });
    const was = this._mountedAt.get(`${key}\0${e.path}`);
    return !was || (was.at !== at && (!was.id || was.id !== entryId(join(dir, at))));
  }
  /** The run's own checkout at `dir` (or its work/, or the run root), opened level by level from the folder above every
   *  run, which no agent can rename an entry of: what a caller does through it stays there, whatever an agent puts at its
   *  path meanwhile. null: `dir` is no such folder, or a link stands on the way; throws as openCheckout. Close it when done. */
  async _openCheckout(dir) {
    if (this.runRootMode !== 'detached') return openCheckout(dir);
    const id = this.pipeline?.id;
    const parts = resolve(dir).split(sep);
    const below = parts.slice(parts.lastIndexOf(id) + 1);
    if (!id || !parts.includes(id) || !(below.length === 0 || (below.length === 1 && below[0] === WORK_DIR_NAME) || (below.length === 2 && below[0] === 'repos'))) return null;
    return openFolder(join(worcaHome(), 'runs'), [id, ...below]);
  }
  /** Teardown: rescue what an agent changed in worca's mounts of the checkout `dir`. Why some of it could not be saved for now, else null. */
  async _rescueMounts(key, dir) {
    let unopened = null; const checkout = await this._openCheckout(dir).catch((err) => { unopened = err.message; });
    if (!checkout) return unopened;
    const unsaved = [];
    try {
      for (const w of await rescueModifiedMounts({
        baseDir: checkout, entries: (this.injectedPaths?.[key] ?? []).filter((e) => !e?.path || !this._leadsElsewhere(key, e, dir)), pipelineDir: this.pipeline?.dir || null, scope: key,
        pipelineId: this.pipeline?.id, links: this._mountLinks(key), unsaved,
      })) await this._recordRunWarning(w);
    } finally { await checkout.close(); }
    return unsaved.length ? `what an agent changed in ${unsaved.join(', ')} could not be saved` : null;
  }
  /** Teardown: remove worca's mounts from the checkout `dir`. What a link an agent planted hides stays, with a warning. false: some are left. */
  async _removeMounts(key, dir) {
    if (!mayBeThere(dir)) return true;
    let why = "is not the run's own folder";
    const checkout = await this._openCheckout(dir).catch((err) => { why = `cannot be opened (${err.code})`; });
    if (!checkout) { await this._recordRunWarning(`the checkout at ${dir} ${why}; nothing was removed from it`); return false; }
    const failed = [];
    const refused = await removeInjectedPaths(checkout, this._injectedFor(key, dir), { links: this._mountLinks(key), failed }).finally(() => checkout.close());
    // The rules copy is on record before it is made: one a link kept Worca from making is not there to be left.
    const left = refused.filter((p) => p !== MEMORY_RULES_REL || this.opts.resume || this._rulesIn === key);
    if (failed.length) await this._recordRunWarning(`${failed.map((f) => `\`${f.path}\` (${f.reason})`).join(', ')} could not be removed from the checkout at the end of the run.`);
    if (left.length) await this._recordRunWarning(`${left.map((p) => `\`${p}\``).join(', ')} left alone at the end of the run: the way there leaves the checkout through a link worca does not use (only one the project's own folder has too, to a place outside that folder).`);
    return !failed.length;
  }

  // The copies of Folder members, and the working folder of a run without a project (run-folder-members.mjs).
  _folderCopyIntact() { return runFolders.folderCopyIntact(this); }
  _setupNoProjectRoot() { return runFolders.setupNoProjectRoot(this); }
  _setupFolderRunRoot(opts) { return runFolders.setupFolderRunRoot(this, opts); }
  _setupFolderMember(m, opts) { return runFolders.setupFolderMember(this, m, opts); }
  _refreshFolderChanges(key, files) { return runFolders.refreshFolderChanges(this, key, files); }
  _finalizeFolderMember(key, files, opts) { return runFolders.finalizeFolderMember(this, key, files, opts); }
  _settleFolderState(key, files, state) { return runFolders.settleFolderState(this, key, files, state); }
  _buildFolderResults(opts) { return runFolders.buildFolderResults(this, opts); }
  _folderMemberResults(opts) { return runFolders.folderMemberResults(this, opts); }
  _buildFolderWorkspaceResults(opts) { return runFolders.buildFolderWorkspaceResults(this, opts); }
  _teardownFolderMember(key) { return runFolders.teardownFolderMember(this, key); }
  /** P5: the workspace scalar mirror of the primary's record. On a git run (any Git member) a Folder primary's mirror
   *  drops `workMode`: readers that fall back to `state.branch.workMode` (run-kind.mjs workModeOf) must read the RUN's
   *  mode, never the primary member's. An all-Folder workspace keeps it (state.workMode says folder too). */
  _primaryMirror(rec) {
    const { workMode, ...rest } = rec || {};
    return this.workMode === 'git' ? rest : { ...(rec || {}) };
  }
  _setFolderRecord(key, patch) {
    if (this.isWorkspace) {
      const branches = this.state.branches || {};
      this.state.branches = { ...branches, [key]: { ...(branches[key] || {}), ...patch } };
      if (key === this.members[0]?.projectKey) this.state.branch = this._primaryMirror(this.state.branches[key]);   // the scalar mirror
      return;
    }
    this.state.branch = { ...(this.state.branch || {}), ...patch };
    this.state.branches = { ...(this.state.branches || {}), [key]: this.state.branch };
  }

  /**
   * Resolve THE run's guardrails: the per-run selected set (this.guardrailsId,
   * default 'permissive') IS the policy — member project configs are NOT read
   * (per-project guardrails were removed; one set applies uniformly to every
   * member). Built-ins resolve from GUARDRAIL_PRESETS at read time; user sets
   * from the store at read time. Called from run() AND resume() — resume
   * re-reads the set by id, so a set edited while paused is enforced at its
   * LATEST definition. A missing/deleted set fails OPEN to the Permissive
   * (empty) policy with a loud warn — never an abort.
   */
  /**
   * Team policy (design §6, §9): the document that governs this run, folded for its kind
   * (workspaceRuns for a workspace target), plus the off-policy findings the run log names
   * once. Cache-first: only a project with no cache at all pays one bounded fetch. A missing,
   * unreadable or unsupported policy means local settings apply — loudly, never an abort.
   * Sets `this.policyRun` = { home, sha, fields, deviations, unattended } or null.
   */
  async _resolvePolicy() {
    this.policyRun = null;
    this._policyPersisted = false;
    this._policyWarned = new Set();
    if (this.workMode === 'none') return;   // P3-D4: no project, no team policy
    let r;
    try {
      r = this.isWorkspace
        ? await resolveWorkspacePolicy(this.workspace?.id, { discover: 'if-missing' })
        : await resolveProjectPolicy(this.projectDir, { discover: teamRunDiscover(this.workMode, this.projectDir) });
    } catch (err) {
      this._log('policy', 'warn', `team policy could not be read (${err?.message || err}); your local settings apply`);
      return;
    }
    if (!r.ok) {
      if (r.reason === 'delegate-invalid' || r.reason === 'home-stale' || r.reason === 'unsupported' || r.code === 'DOC_UNKNOWN') {
        this._log('policy', 'warn', `team policy not applied: ${r.detail || r.reason}; your local settings apply`);
      }
      return;
    }
    const fields = fieldsForRun(r.doc, { workspaceRun: this.isWorkspace });
    let installed = {};
    try { installed = installedPluginsMap(); } catch { /* no plugins root yet */ }
    let metricsRecord = null;
    try { const tm = readTeamMetricsPrefs(projectKey(this.projectDir)); metricsRecord = tm ? tm.record !== false : null; } catch { /* optional */ }
    const stepModels = Object.entries(this.stepModels || {}).map(([role, sel]) => ({ role, model: sel?.model }));
    // A per-run overlay's picks (the Ask run card) run on their nodes: an off-policy one is recorded like a role's
    // (the manifest is in state before this runs, and restored on resume; deviationsFor counts a model once).
    stepModels.push(...overlayStepModels(this.state && this.state.stepper));
    const deviations = deviationsFor(fields, {
      guardrailsId: this.guardrailsId, guardrailSet: this.guardrails ? { settings: this.guardrails } : null,
      stepModels, installed, worcaVersion: POLICY_WORCA_VERSION, metricsRecord,
      tags: this._policyTags(),
    });
    this.policyRun = { home: r.home, homeDir: r.homeDir, sha: r.sha, fields, deviations: deviations.map((d) => d.code), unattended: !!this.auto };
    for (const w of r.warnings || []) this._log('policy', 'warn', `team policy ${r.home}: ${w}`);
    const cap = fields['cost.pipelineLimitUsd'];
    const tot = fields['cost.totalLimitUsd'];
    const caps = [cap ? `pipeline cap $${Number(cap.value).toFixed(2)} (${cap.kind}${cap.kind === 'soft' ? `, ${cap.onBreach || 'pause'}` : ''})` : null,
      tot ? `total cap $${Number(tot.value).toFixed(2)} (${tot.kind})` : null].filter(Boolean).join(' · ');
    this._log('policy', 'info', `team policy ${r.home}${r.sha ? ` @ ${String(r.sha).slice(0, 7)}` : ''}${r.delegated ? ` (followed by ${r.from})` : ''}${this.isWorkspace && Object.keys(r.doc.workspaceRuns || {}).length ? ' · workspace-run values' : ''}${caps ? ` · ${caps}` : ''}`);
    for (const d of deviations) this._log('policy', d.level === 'warn' ? 'warn' : 'info', `off-policy: ${d.text}`);
    if (this.auto && ((cap?.kind === 'soft' && (cap.onBreach || 'pause') === 'pause') || (tot?.kind === 'soft' && (tot.onBreach || 'pause') === 'pause'))) {
      this._log('policy', 'info', 'unattended run: a team soft cap warns instead of pausing (nobody can click "continue past")');
    }
    // Workspace runs never union member policies (design §6): say so once when a member is tighter.
    if (this.isWorkspace && cap) {
      for (const m of this.members || []) {
        try {
          const mr = await resolveProjectPolicy(m.projectDir, { discover: false });
          if (!mr.ok || mr.home === r.home) continue;
          const mc = fieldsForRun(mr.doc)['cost.pipelineLimitUsd'];
          if (mc && mc.value < cap.value) this._log('policy', 'info', `member ${mr.from} carries a tighter pipeline cap ($${Number(mc.value).toFixed(2)}, ${mr.home}); the workspace policy applies to this run`);
        } catch { /* informational only */ }
      }
    }
  }

  /** The tags policy checks read (D5): a resumed harness gets no opts.tags, so read the stored ones. */
  _policyTags() {
    if (this.resumeOpts && this.pipeline?.id) { try { return readRunTags(this.pipeline.id); } catch { return []; } }
    return Array.isArray(this.opts.tags) ? this.opts.tags : [];
  }

  /** Settings tag dimensions (D8): the policy sets none for this run, so a missing required key is a run-log warning only. */
  _noteLocalTagDimensions() {
    if (this.policyRun?.fields?.['runs.tagDimensions']) return;          // deviationsFor recorded it
    let dims = [];
    try { dims = userTagDimensions(); } catch { return; }
    for (const d of missingRequired(dims, this._policyTags())) {
      this._log('policy', 'warn', `${d.label} (${d.key}) is a required tag in your Settings and was not set. The run proceeds.`);
    }
  }

  /** First persist of the run's policy state (needs the pipeline row); later writes merge. */
  _persistPolicyState(patch = {}) {
    if (!this.pipeline?.id || !this.policyRun) return;
    const base = this._policyPersisted ? {} : { home: this.policyRun.home, sha: this.policyRun.sha, deviations: this.policyRun.deviations, unattended: this.policyRun.unattended };
    this._policyPersisted = true;
    try { writePolicyState(this.pipeline.id, { ...base, ...patch }); } catch (err) { this._log('policy', 'warn', `could not record policy state: ${err?.message || err}`); }
  }

  // ── Engine gate (run-engine-gate.mjs): which harness each step uses, and what that harness may run ──
  _engineGate(nodes) { return engineGate.engineGate(this, nodes); }
  _engineGateOn(name, nodes, steps) { return engineGate.engineGateOn(this, name, nodes, steps); }
  _checkNodes() { return engineGate.checkNodes(this); }
  _harnessPlan(nodes) { return engineGate.harnessPlan(this, nodes); }
  _sessionGate() { return engineGate.sessionGate(this); }
  _engineRefusal(opts) { return engineGate.engineRefusalText(this, opts); }
  _engineUnenforced(rules, name) { return engineGate.engineUnenforced(this, rules, name); }
  _enginePartial(rules, name) { return engineGate.enginePartial(this, rules, name); }
  _engineRuleReach(name) { return engineGate.engineRuleReach(this, name); }
  _enginePartialKind(name) { return engineGate.enginePartialKind(this, name); }
  _engineGateModels(nodes, name) { return engineGate.engineGateModels(this, nodes, name); }
  _engineResumeGate(rp) { return engineGate.engineResumeGate(this, rp); }
  _engineSetRules(guardrailsId, opts) { return engineGate.engineSetRules(this, guardrailsId, opts); }
  engineStartRefusal() { return engineGate.engineStartRefusal(this); }
  engineResumeRefusal() { return engineGate.engineResumeRefusal(this); }
  _cachedTeam() { return engineGate.cachedTeam(this); }
  _engineEarlyRefusal(guardrailsId, gate) { return engineGate.engineEarlyRefusal(this, guardrailsId, gate); }
  _engineMcpGate(plan) { return engineGate.engineMcpGate(this, plan); }
  _engineAgyMcpRefusal() { return engineGate.engineAgyMcpRefusal(this); }
  _agyUserMcpWarning(P) { return engineGate.agyUserMcpWarning(this, P); }
  _engineMcpWarnings(rc) { return engineGate.engineMcpWarnings(this, rc); }
  _engineMcpRefusal(layer, name) { return engineGate.engineMcpRefusal(this, layer, name); }
  _codexNeedsSignIn() { return engineGate.codexNeedsSignIn(this); }
  _opencodeOnDefaultModel() { return engineGate.opencodeOnDefaultModel(this); }
  _ensureOpencodeDefaultModel() { return engineGate.ensureOpencodeDefaultModel(this); }
  _engineSpawnModels(engine, fallback) { return engineGate.engineSpawnModels(this, engine, fallback); }
  _engineChecks(honors, opts) { return engineGate.engineChecks(this, honors, opts); }
  _engineModel(model, engine) { return engineGate.engineModel(this, model, engine); }

  /** U before the run exists. Base: the default harness alone (GraphOrchestrator resolves the start body's graph).
   *  @returns {Promise<{engines:string[], steps:Record<string,string[]>, signInBlocked:object[]|null}>} */
  async _earlyHarnesses() {
    return { engines: [this.claude.engine || 'claude'], steps: {}, signInBlocked: null };
  }

  async _mcpLayerToJudge(layer) { return tryProfileOf(this).layerToJudge(layer); }

  /** Engine hook: the agent nodes a resume point will run, as `{nodeId, key, model, tools}`
   *  (the gate's view of a node ctx). The base has no graph: []. */
  async _engineGateNodes(_rp) {
    return [];
  }

  /** The permission rules a node's spawn carries. Claude Code reads each checkout's .claude/settings.json itself;
   *  another engine does not, so there the members' own deny rules (_engineChecks) join the guardrail set's — on a
   *  workspace run the run context has merged them already, on a single-project or legacy run nothing else does. */
  _spawnPermissionRules(engine = this.claude.engine || 'claude') {
    const rules = engine === 'claude'
      ? this.guardrailPermissionRules
      : mergePermissionRules(this.guardrailPermissionRules, this._engineProjectRules);
    return rules || undefined;
  }

  /** The connection of the model a node's step ran on (its own, else the run's; a step with neither is on the
   *  harness's own sign-in); for a role-review slice, the model that role ran on (_rolePair). Never throws. */
  _limitConnection(nc, role = null) {
    const engine = this._stepEngine(nc, role);
    let model = null;
    try { model = nc ? (role ? this._rolePair(nc, role) : this._nodeModelPair(nc)).model : this._engineModel(this.claude.model); } catch { model = null; }
    return (model && modelConnection(model, { projectDir: this.projectDir })) || { kind: 'signin', engine };
  }

  /** The pair a node's step spawns on: _nodeModelPairOf, its effort within the model's own efforts on Codex
   *  (_onModelEfforts), so the step's records name the effort that runs. */
  _nodeModelPair(nc) { return this._onModelEfforts(this._stepEngine(nc), this._nodeModelPairOf(nc)); }

  /** A pair on `engine` with its effort as the model takes it: on Codex, engines/codex.mjs codexEffortFor (the spawn
   *  applies the same rule, so this only makes the records true); other harnesses unchanged. */
  _onModelEfforts(engine, pair) {
    if (engine !== 'codex' || !pair?.effort) return pair;
    return { ...pair, effort: codexEffortFor(pair.model, pair.effort, { cliDefault: pair.cliDefault === true }) || undefined };
  }

  _nodeModelPairOf(nc) {
    const engine = this._stepEngine(nc);
    if (this._modelForAll) {
      const all = this._engineModel(this.claude.model);
      // #1450 D-f: the run's own model (a resume's "Switch model", `--model`) is a person's choice: `source: 'run'`.
      if (all) return { model: all, effort: this.claude.effort ? (effortOn(this.claude.effort, this.claude.engine || 'claude') || undefined) : undefined, source: 'run' };
    }
    // #1450: a Worca default is below every choice a person made, a session's explicit hostModel too (C26): a member
    // whose only model is the default stays bare, so the main agent's model reaches it.
    if (nc?.modelSource === 'worca-default' && this._sessionHostModelOf(nc.nodeId)) return { model: undefined, effort: nc.effort };
    const own = this._engineModel(nc?.model, engine);
    // A model on two harnesses keeps its own engine's efforts; this harness takes the nearest one (effortOn).
    if (own) return { model: own, effort: nc.effort ? (effortOn(nc.effort, engine) || undefined) : nc.effort };
    const run = this._engineModel(this.claude.model, engine);
    const effort = nc?.model ? undefined : nc?.effort;
    if (run || this._modelForAll || !nc) return { model: run, effort };
    // "Let Codex decide": the adapter names no model (it would otherwise name CODEX_DEFAULT_MODEL).
    if (nc.modelSource === 'cli-decides') return engine === 'codex' ? { model: undefined, effort, cliDefault: true } : { model: undefined, effort };
    // #1450 D-i, the spawn backstop: a node no one gave a model (a pre-change manifest has no modelSource) or whose pick
    // the engine dropped runs on Worca's default for its role, never silently on the CLI's own default. `null` is "the
    // tool decides" (resolveGraph found no default to give).
    if (nc.modelSource !== null && ROLE_DEFAULT_HARNESSES.includes(engine) && !this._sessionHostModelOf(nc.nodeId)) {
      const role = roleOf(`steps.${nc.authoredKey || nc.key || ''}`, { name: nc.meta?.displayName || '' });
      const dflt = roleDefaultFor(engine, role, { claudeAuth: roleAuthState() });
      const model = dflt ? this._engineModel(dflt.model, engine) : undefined;
      if (model) return { model, effort, source: 'worca-default' };
    }
    return { model: undefined, effort };
  }

  /** #1450: the explicit hostModel of the hosted session a node belongs to, else null. A session the run decided to
   *  run as separate sessions (or with sessions disabled) has no main agent, so its hostModel reaches no member. */
  _sessionHostModelOf(nodeId) {
    if (!nodeId || this._sessionsDisabled || !this._sessionSpecs?.length) return null;
    const spec = this._sessionSpecs.find((s) => s.members?.includes(nodeId));
    if (!spec?.settings?.hostModel) return null;
    const mode = this._sessionDecisions?.get(spec.sid)?.mode;
    return mode === 'separate' ? null : spec.settings.hostModel;
  }

  /** The pair a role-review slice runs on: "Model for all" wins; else the role's own pick (nc.roles, role-slots.mjs)
   *  through this engine as _nodeModelPair takes the node's; a role naming only an effort runs the node's model on it;
   *  else the node's pair. */
  _rolePair(nc, key) {
    if (this._modelForAll) return this._nodeModelPair(nc);
    const pick = nc?.roles?.[key];
    const engine = this._stepEngine(nc, key);
    const own = pick?.model ? this._engineModel(pick.model, engine) : undefined;
    if (own) return this._onModelEfforts(engine, { model: own, effort: pick.effort ? (effortOn(pick.effort, engine) || undefined) : undefined });
    const node = this._nodeModelPair(nc);
    if (!pick?.model && pick?.effort) return this._onModelEfforts(engine, { ...node, effort: effortOn(pick.effort, engine) || undefined });
    return node;
  }

  _settingsScope() { return this.isWorkspace ? null : this.projectDir; }

  /** #943 C3: the Claude Code setting sources this run's nodes spawn with, read once per run segment. ['project'] (the
   *  checkout's own .claude settings, rules and CLAUDE.md; no ~/.claude settings, hooks, plugins or skills), or null
   *  (every source) when Settings opts in (`runUserClaudeSettings`) or when the user settings file carries sign-in or
   *  network setup (apiKeyHelper, a proxy, Bedrock…), which project-only would leave out. */
  _claudeSettingSources() {
    if (this._settingSources !== undefined) return this._settingSources;
    if (runUserClaudeSettings(this._settingsScope())) {
      this._settingSources = null;
      this._log('orchestrator', 'info', 'agents load your own Claude Code setup (~/.claude settings, hooks, plugins, skills): Settings › Runs load my Claude Code setup is on');
    } else if (userClaudeSignIn()) {
      this._settingSources = null;
      this._log('orchestrator', 'warn', 'agents load your own Claude Code setup: ~/.claude/settings.json holds sign-in or network settings, which a project-only spawn would drop');
    } else this._settingSources = ['project'];
    return this._settingSources;
  }

  _projectPipelineCap() {
    const scope = this._settingsScope();
    return scope && hasProjectSetting('pipelineCostLimitUsd', scope) ? pipelineCostLimitUsd(scope) : undefined;
  }

  /** A helper job's model on this run (model-roles.mjs modelForJob, the job table's row `job`) on the helper engine:
   *  the job's slot (project > user), else its role (the project's team roles too), else, with `withRunModel`, the
   *  run's model when the helper runs on the run's engine, else Worca's role default, else a refusal. */
  async _jobModel(job, { withRunModel = false, own, claudeAuth, explicit = null } = {}) {
    const dir = this._settingsScope();
    const scope = dir ? { projectDir: dir, ...(this.pipeline?.projectKey ? { projectKey: this.pipeline.projectKey } : {}) } : { workspace: true };
    return modelForJob(job, {
      engine: this._helperEngine(), scope, ...(own !== undefined ? { own } : {}), ...(explicit ? { explicit } : {}),
      // A sign-in the caller already read (Auto's probe): no second probe.
      ...(claudeAuth ? { claudeAuth, probeAuth: async () => claudeAuth } : {}),
      runModel: withRunModel ? this._helperRunModel() : null,
    });
  }

  /** The run's model as a helper job's fallback: only when the helper runs on the run's engine and that engine owns it
   *  (a Cursor model means nothing to Claude). Copilot names it in its own form (_engineModel). */
  _helperRunModel() {
    const runEngine = this.claude.engine || 'claude';
    const engine = this._helperEngine();
    if (engine !== runEngine) return null;
    return (engine === 'copilot' ? this._engineModel(this.claude.model || undefined)
      : modelForEngine(this.claude.model || null, engine, { projectDir: this.projectDir })) || null;
  }

  /** The engine worca's helper jobs run on (model-env.mjs helperEngineFor): Claude on a Cursor run. */
  _helperEngine() { return helperEngineFor(this.claude.engine || 'claude'); }
  /** The helper spawn's engine, plus the run's `bin` only when the helper runs on the run engine: the bin belongs
   *  to the run engine, and a "Claude" helper handed cursor-agent's bin would launch cursor-agent. */
  _helperSpawn() {
    const engine = this._helperEngine();
    return { engine, ...(engine === (this.claude.engine || 'claude') && this.claude.bin ? { bin: this.claude.bin } : {}) };
  }

  /** The run's model for a call on Claude (the run title on a Claude run). Another engine's model means nothing to Claude,
   *  so it is dropped there and Claude runs its default. */
  _claudeCallModel() {
    return modelForEngine(this.claude.model || null, 'claude', { projectDir: this.projectDir }) || null;
  }

  /** The harness a step runs on: its role's pin while that model runs there (_engineModel), else its node's `engine`, else
   *  the default harness. After a resume that switched harness (`this._resumeEngineSwitch`) and under Model for all
   *  (`this._modelForAll`), every step is on the default. `nc` may be null: the default harness. */
  _stepEngine(nc, role = null) {
    const dflt = this.claude.engine || 'claude';
    if (!nc || this._resumeEngineSwitch || this._modelForAll) return dflt;
    const pick = role && nc.roles && typeof nc.roles === 'object' ? nc.roles[role] : null;
    if (pick && typeof pick.engine === 'string' && pick.engine && pick.model && this._engineModel(pick.model, pick.engine)) return pick.engine;
    return typeof nc.engine === 'string' && nc.engine ? nc.engine : dflt;
  }

  /** What a node's dispatch ctx carries for the step's harness: its name, whether it
   *  has a grantable sub-agent tool, and no fan-out when it has none. */
  _engineNodeOpts(nc, role = null) {
    const engine = this._stepEngine(nc, role);
    const subagents = getEngine(engine).capabilities.subagents !== false;
    return { engine, subagents, fanOut: !!nc?.fanOut && subagents };
  }

  async _resolveGuardrails() {
    let set = await readGuardrailSet(this.guardrailsId || 'permissive');
    if (!set) {
      this._log('guardrails', 'warn',
        `guardrail set "${this.guardrailsId}" not found; running with the Permissive (empty) policy`);
      set = await readGuardrailSet('permissive'); // virtual built-in: always resolves
    }
    // One UNIFORM honor value for every member: the run set's honorProjectSettings
    // gates the per-member repo-settings deny lift. The map SHAPE is unchanged
    // (run-context.mjs's honorByKey consumer is untouched); only its values are
    // uniform now — there is no per-member saved preference anymore.
    const honor = set.settings.honorProjectSettings !== false;
    this.guardrailHonorByKey = new Map(this.members.map((m) => [m.projectKey, honor]));
    // unionGuardrails over the ONE-element list keeps the tested normalization
    // path (fresh arrays, de-dupe, a non-scrubbing set's dormant allowlist
    // drops — enforcement gates allowlist on envScrub anyway): the run's set is
    // the whole union. Its envAllowlist is NOT stripped — it IS the policy;
    // there is no member policy to relax against.
    this.guardrails = unionGuardrails([set.settings]);
    this.guardrailPermissionRules = guardrailsToPermissionRules(this.guardrails);
  }

  /**
   * §5.2 step 7 / §6 Phase 3: assemble the run context at the run root and wire its
   * outputs into every consumer. Called from run() (after the skills gate, with the
   * HOISTED resolutions) and from resume() (with the resolutions persisted in
   * run.json, since resume never re-runs collectRequiredSkills/validateSkills).
   *
   * Detached-only: every caller is already gated on the RECORDED mode. It is
   * deliberately NOT gated on requiredSkills.length or on mock mode — assembly is
   * pure fs work whose outputs the mock smokes assert, and nesting it under the
   * skills gate would silently void R1(a)-(d) and R2 on every default pipeline.
   * @param {Map<string,object>|object} resolvedSkills possibly EMPTY (the default workflow)
   */
  async _assembleContext(resolvedSkills) {
    // Warnings this run root ALREADY reported (from the pre-pause segment of a
    // resumed run). Assembly is idempotent, so it re-derives the same lines every
    // time; re-logging them would double every context warning — including §8.21's —
    // in the run log at each resume. run.json is the cross-instance record, so it is
    // what "already reported" means (a resumed run is a NEW orchestrator object, so an
    // in-memory Set could not see the earlier segment). Read BEFORE the assembly,
    // which rewrites `warnings` wholesale.
    const prior = this.runRoot ? await readRunManifest(this.runRoot) : null;
    const alreadyReported = new Set(prior?.warnings ?? []);
    let reg = null;                                        // the MCP registry layer's { result, catalog }
    const standIn = tryProfileOf(this).mcpStandIn();       // a Pretend try's swap; null on every other run
    // Skills registry: another engine reads set skills from `.agents/skills`, so they are planned BEFORE the
    // assembly and mounted by it with every other skill (one owner: renames, records, orphan pruning, teardown).
    // On Claude they load through --plugin-dir and are planned after it, in _resolveSkills.
    const harnessPlan = this._harnessPlan();
    const skillPlan = harnessPlan.engines.some((e) => e !== 'claude') ? await this._planSkills() : null;
    // P1 (S31): a folder member's own skills come from its copy-time manifest — a copy has no index to ask.
    const shippedFiles = new Map();
    for (const m of this.members) {
      if (this._memberWorkMode(m.projectKey) !== 'folder') continue;
      shippedFiles.set(m.projectKey, Object.keys((await readFolderManifest(this._folderFilesFor(m.projectKey).manifest))?.files || {}));
    }
    const rc = await assembleRunContext({
      runRoot: this.runRoot,
      members: this.members.map((m) => ({
        ...m,
        worktreeDir: this.workDirs.get(m.projectKey),
        // §5.4 requires the roster to carry each member's branch + checkpoint ref;
        // the generator omits either cell when it is absent (e.g. a resume whose
        // branchInfos were rehydrated without one).
        branch: this.branchInfos.get(m.projectKey)?.branch || null,
        checkpointRef: this.checkpointRefs?.[m.projectKey] || null,
        workMode: this._memberWorkMode(m.projectKey),
        mountLinks: this._mountLinks(m.projectKey),
        ...(shippedFiles.has(m.projectKey) ? { shippedFiles: shippedFiles.get(m.projectKey) } : {}),
      })),
      projectsRoot: getProjectsRoot(), projectsRootIsDefault: projectsRootSource() === 'default',
      isWorkspace: this.isWorkspace,
      requiredSkillResolutions: resolvedSkills,           // possibly empty — a valid, common input
      graphInstructions: this.toolInstructions,
      homeDir: homedir(),
      honorByKey: this.guardrailHonorByKey,
      agentIsolated: !!agentIdentity(),
      settingsScope: this._settingsScope(),
      engine: this.claude.engine || 'claude',
      engines: harnessPlan.engines,
      setSkills: this._setSkillSources(skillPlan),
      registry: async (taken) => (reg = await this._resolveMcp(taken)),
      ...(standIn ? { mcpStandIn: standIn.swap, copyMount: true } : {}),   // skills are copies: their hooks are stripped below
      ...(this._tryGitEnv() ? { gitEnv: this._tryGitEnv() } : {}),
    });
    this.runContext = rc;
    if (rc?.projectPermissions) {
      this.guardrailPermissionRules = mergePermissionRules(this.guardrailPermissionRules, rc.projectPermissions);
    }
    // MCP registry (§6.4): a deny rule on a server reaches every copy of it in this run — BEFORE
    // the audit below, so denyCount includes the added rules. Resume re-runs it on the rebuilt rules.
    if (reg && this.guardrailPermissionRules?.deny?.length) {
      this.guardrailPermissionRules = {
        ...this.guardrailPermissionRules,
        deny: expandMcpDenyRules(this.guardrailPermissionRules.deny, { catalog: reg.catalog, copies: reg.result.copies }),
      };
    }
    this.mcpLayer = reg && {
      env: reg.result.env,
      redact: reg.result.secretValues,
      disallowed: reg.result.disallowedTools,
      // §5.5.1: a scrubbed spawn keeps the launcher's keep-list when a stdio copy runs.
      allowlist: Object.values(reg.result.servers).some((s) => typeof s.command === 'string') ? keepListNames() : [],
      copies: reg.result.copies,
      servers: reg.result.servers,
    };
    if (standIn && this.mcpLayer) this.mcpLayer = standIn.narrow(this.mcpLayer);
    {
      const plan = this._harnessPlan();
      for (const name of plan.engines) {
        const mcpWhy = this._engineMcpRefusal(this.mcpLayer, name);
        if (mcpWhy) throw engineGate.engineRefusal(name, mcpWhy, plan.steps[name]);
      }
    }
    // §11.4: MCP deviations need the resolution, so they land here, after _resolvePolicy (which
    // resets the list on resume). Persisted now, with the WHOLE list: when this is the run's first
    // _persistPolicyState (a saved workflow; an Auto run's classifier spawn persists earlier), the
    // patch replaces the policy's own codes, because writePolicyState unions only with what is stored.
    if (reg && this.policyRun) {
      const found = mcpDeviations(this.policyRun.fields, reg.result, (s) => skipReasonText(s, reg.catalog));
      for (const d of found) {
        this.policyRun.deviations.push(d.code);
        this._log('policy', 'warn', `off-policy: ${d.text}`);
      }
      if (found.length) this._persistPolicyState({ deviations: [...this.policyRun.deviations] });
    }
    // §10: the assembly rewrote run.json.warnings; a resumed run's recorded connection problems
    // (run.json.mcpStatus, which the assembly never rewrites) and its tool-name warning are put
    // back, and the resumed harness does not warn the tool name again.
    const lost = Object.entries(prior?.mcpStatus || {})
      .map(([name, status]) => mcpStatusWarning(name, status, this.mcpLayer?.copies.find((c) => c.name === name)?.setName))
      .filter(Boolean);
    const named = (prior?.warnings || []).filter((w) => w.startsWith(`${MCP_NAME_WARNING}; `));
    if (named.length) this._mcpNameWarned = true;
    lost.push(...named);
    lost.push(...(prior?.warnings || []).filter((w) => FOLDER_COPY_WARNING_RE.test(w)));
    if (lost.length) await updateRunManifest(this.runRoot, { warnings: [...rc.warnings, ...lost] });
    // Audit (spec bullet): the resolved effective policy, compact, into run.json.
    // Written HERE because runRoot exists only on detached runs and this is the
    // one site where this.guardrails and the FINAL (post-lift) rule set are both
    // in scope on run() AND resume(). updateRunManifest merges the patch
    // (run-manifest.mjs), and a resume re-writes the same values
    // idempotently. denyCount includes the lifted repo deny rules, whose exact
    // list Task 6 already persisted as run.json.projectPermissions. Legacy runs
    // have no run.json, so no audit record — run.json is a detached-run artifact.
    // guardrailsId names the selected set (id only — sets are mutable and resolve
    // by reference, so this is not a content snapshot).
    await updateRunManifest(this.runRoot, {
      guardrails: {
        envScrub: !!this.guardrails?.envScrub,
        denyCount: this.guardrailPermissionRules?.deny?.length || 0,
        protectedCount: this.guardrails?.protectedPaths?.length || 0,
        guardrailsId: this.guardrailsId,
      },
    });
    this.injectedPaths = rc.injectedPaths;                // feeds _excludePathspecs / teardown / rescue (§8.8)
    for (const key of Object.keys(this.injectedPaths ?? {})) this._noteMounts(key);
    this.mcpConfigPath = rc.mcpConfigPath;
    this.mcpConfigServers = rc.mcpConfigServers || [];
    // V1-gated (§4.1 outcome table). Branch (a) PASSED on this CLI (server wildcard),
    // so one grant per merged server; the 'per-tool' / 'none' branches would leave
    // this empty and rely on the frontmatter union alone.
    this.mcpServerGrants = MCP_GRANT_MODE === 'server'
      ? rc.mcpServerNames.map((s) => `mcp__${s}`)
      : [];
    // Durable per §5.2's ledger rules: the run log survives teardown, and the
    // warnings are already inside run.json (written by the assembly — which is also
    // what makes them survive a resume, since it rewrites the array from scratch).
    // Record-once semantics across a pause boundary: a line this run root already
    // reported is not repeated in the log.
    for (const w of rc.warnings) {
      if (alreadyReported.has(w)) continue;
      this._log('context', 'warn', w);
    }
    for (const w of this._engineMcpWarnings(rc)) if (!alreadyReported.has(w)) await this._recordRunWarning(w);
    await this._recordCapabilities();
    // Skills registry (§4.3): after the capability probe and after the assembly rewrote
    // run.json.warnings; before the audit line, which closes with the layer's clause.
    await this._resolveSkills({ reported: alreadyReported, plan: skillPlan, mountedAs: rc.skillMountDir ? rc.setSkillNames : null });
    await tryProfileOf(this).skillHooksOff(rc);
    await appendAudit(this.pipeline.dir, renderContextAudit(rc, this.skillLayer));
    return rc;
  }

  _isTestTry() { return tryProfileOf(this).isTry(); }
  _testConnectors() { return tryProfileOf(this).connectors(); }
  _tryGuard() { return tryProfileOf(this).guard(); }

  /**
   * The MCP registry layer for this run (design §6.1): the resolver over the run's target, its
   * Team set from the resolved policy, the opt-out and the tool-name limit of every model the run
   * may dispatch. Workspace scans and memory-defrag runs get none (designer default 3).
   * @param {string[]} taken  names the spawn already loads (run-context.mjs)
   * @param {{team?: object|null}} [o]  the Team set input when the policy is not resolved yet (the engine gate's
   *        early look reads it from the policy cache); omitted, it comes from this.policyRun
   * @returns {Promise<{result:object, catalog:object[]}|null>}
   */
  async _resolveMcp(taken, { team } = {}) {
    if (capabilitiesOf(this.workflowId).runsAlone) return null;
    const { target, teamKey } = this._registryTarget();
    const required = requiredOf(this.policyRun);
    const [result, catalog] = await Promise.all([
      resolveRegistry({
        surface: 'pipeline', targets: [target],
        teams: { [teamKey]: team !== undefined ? team : required.length ? { home: this.policyRun.home, required } : null },
        optOut: this.mcpOptOut, toolNameLimit: toolNameLimitFor([...this._mcpModels()]), copyCap: 24, taken,
        mcpTimeoutMs: MCP_STARTUP_MS.pipeline,
      }),
      loadCatalog(),
    ]);
    return { result, catalog };
  }

  /** The run's resolver target and its Team-set key (MCP §5.1, skills §4.3): the project, or the
   *  workspace with its member projects (each brings its own sets, F7). */
  _registryTarget() {
    const m = this.members[0];
    return this.isWorkspace
      ? { teamKey: `ws:${this.workspace.id}`, target: { kind: 'workspace', id: this.workspace.id, name: this.workspace.name, members: this.members.map((x) => ({ key: x.projectKey, name: x.projectName })), rank: 0 } }
      : { teamKey: m.projectKey, target: { kind: 'project', key: m.projectKey, name: m.projectName, rank: 0 } };
  }

  /** Skills registry: the resolver IO shell (test seam). */
  _skillRegistry(opts) { return resolveSkillRegistry(opts); }

  /** Skills registry: off-policy findings for required Team skills (test seam). */
  _skillDeviations(fields, result, describe) { return skillDeviations(fields, result, describe); }

  /** Skills registry §4.1: this host's facts (test seam); unreadable ⇒ nothing installed, sideloading allowed. */
  _skillHostFacts() {
    try { return skillHostFacts(); } catch { return { installedPluginNames: [], sideloadDisabled: false }; }
  }

  /** The claude binary this run's agent spawns use: the run's own, else claude-runner's default (WORCA_CLAUDE_BIN /
   *  ORCH_CLAUDE_BIN / `claude`). The capability probe asks this one, so what it learns (the try guard's structured
   *  deny, --mcp-config, --plugin-dir) is about the CLI that actually runs, never another `claude` on PATH. */
  _claudeBin() { return ((this.claude?.engine || 'claude') === 'claude' && this.claude?.bin) || CLAUDE_DEFAULT_BIN; }

  /** `claude --help` / `--version`, parsed once per run (§8.18 V5; skills §4.1 reads `pluginDir`). */
  _claudeCaps() { return (this._capsProbe ||= probeClaudeCapabilities(this._claudeBin())); }

  /** Skills registry §4.1: does this run's `claude` advertise --plugin-dir? A mock run spawns none: yes. Asked on
   *  Claude runs only: another engine mounts set skills in `.agents/skills` (_planSkills). */
  async _pluginDirSupported() {
    if (this.claude.mock) return true;
    return (await this._claudeCaps()).pluginDir === true;
  }

  /**
   * Skills registry (design §4.3), the first half of _resolveSkills: the set skills this run's target brings,
   * each set's copied as one generated plugin under `<pipeline.dir>/skills` (outside every checkout; survives a
   * pause; goes with the pipeline dir). Writes nothing but that folder, so another engine plans BEFORE the
   * assembly and hands the copies to it (_setSkillSources), and _resolveSkills records the plan after it.
   * Never throws: a fault is a plan with no layer and the line that says why.
   * @returns {Promise<{none:true, warning:string|null}|{result:object, mounted:object[], skipped:object[], blocked:string|null, mount:object}>}
   */
  async _planSkills() {
    if (!this.pipeline?.dir || capabilitiesOf(this.workflowId).runsAlone) return { none: true, warning: null, quiet: true };
    const base = join(this.pipeline.dir, 'skills');
    const firstLine = (err) => String(err?.message || err).split('\n')[0];
    let result;
    try {
      const { target, teamKey } = this._registryTarget();
      const required = requiredSkillsOf(this.policyRun);
      result = await this._skillRegistry({
        surface: 'pipeline', targets: [target],
        teams: { [teamKey]: required.length ? { home: this.policyRun.home, required } : null },
        optOut: this.mcpOptOut, skillCap: SKILL_CAP.pipeline,
      });
    } catch (err) {
      return { none: true, warning: `skills from sets not loaded: ${firstLine(err)}` };
    }
    // §2b-13 off-policy findings for required Team skills — after _resolvePolicy (it resets the list
    // on resume); the whole list is persisted, as the MCP deviations are.
    if (this.policyRun) {
      try {
        const found = this._skillDeviations(this.policyRun.fields, result, (s) => skillSkipReasonText(s));
        for (const d of found) {
          this.policyRun.deviations.push(d.code);
          this._log('policy', 'warn', `off-policy: ${d.text}`);
        }
        if (found.length) this._persistPolicyState({ deviations: [...this.policyRun.deviations] });
      } catch (err) {
        // A broken rule never stops the run (this method never throws): the layer still loads.
        this._log('policy', 'warn', `skill deviations not checked: ${firstLine(err)}`);
      }
    }
    const mounted = Array.isArray(result?.mounted) ? result.mounted : [];
    const skipped = Array.isArray(result?.skipped) ? result.skipped : [];
    if (!mounted.length && !skipped.length) return { none: true, warning: null };   // and a mount an earlier segment left is removed
    // §4.1 host gates, only when something would load on Claude: managed `disableSideloadFlags`, or a CLI
    // without --plugin-dir. Either skips the whole layer with one warning — never a dead spawn. Another engine
    // reads the copies from `.agents/skills`, never through --plugin-dir (this.claude.bin is its binary).
    const blocked = !mounted.length || !this._harnessPlan().engines.includes('claude') ? null
      : this._skillHostFacts().sideloadDisabled ? 'sideload-disabled'
      : (await this._pluginDirSupported()) ? null : 'cli-no-plugin-dir';
    let mount = { base: null, pluginDirs: [], plugins: [], failed: [] };
    try {
      if (mounted.length && !blocked) {
        mount = await materializeSkillMount({ result, base });
        // P3 leaves out a skill it could not copy (`failed`); nothing copied at all is a mount fault.
        if (!mount.pluginDirs.length) throw new Error(mount.failed?.[0]?.error || 'no skill could be copied');
      } else await removeFolderTree(join(worcaHome(), 'store'), base);
    } catch (err) {
      return { none: true, warning: `skills from sets not loaded: could not prepare ${base}: ${firstLine(err)}` };
    }
    return { result, mounted, skipped, blocked, mount };
  }

  /**
   * Another engine's set skills as assembleSkills candidates (run-context.mjs): each copied skill's folder under
   * `<pipeline.dir>/skills/<plugin>/skills/<name>`, renamed `<set slug>-<name>` on a clash in `.agents/skills`.
   * [] on Claude (set skills load through --plugin-dir there) and for a plan with nothing to mount.
   */
  _setSkillSources(plan) {
    if (!this._harnessPlan().engines.some((e) => e !== 'claude') || !plan || plan.none || plan.blocked) return [];
    return (plan.mount.plugins || []).flatMap((p) => p.skills.map((name) => {
      const m = plan.mounted.find((x) => x.pluginName === p.pluginName && x.name === name);
      return { key: `${p.pluginName}:${name}`, name, source: join(p.dir, 'skills', name), prefix: `${m?.setSlug || p.pluginName}-`, origin: `set ${m?.setName ?? p.pluginName}` };
    }));
  }

  /**
   * Skills registry (design §4.3): the set-skill layer of this run, recorded. On Claude each set's copy is spawned
   * with one `--plugin-dir` (_execCtx → runOpts); on another engine the assembly mounted the copies in
   * `.agents/skills`, and `mountedAs` maps each `<plugin>:<skill>` to the name it got there (null: the run has no
   * such mount, a legacy run or a member without a checkout). Re-run on every resume: the mount is rebuilt from the
   * live sets minus the stored opt-out, BEFORE the first spawn (the CLI silently ignores a missing --plugin-dir
   * path). Workspace scans and memory-defrag runs get none. Never throws: a fault leaves the run without set
   * skills and says so.
   * @param {{reported?: Set<string>, plan?: object|null, mountedAs?: Record<string,string>|null}} [o]
   *        warnings this run root already reported (a resumed run); the plan made before the assembly
   * @returns {Promise<object|null>} the layer, or null when the target brings no set skill
   */
  async _resolveSkills({ reported = new Set(), plan = null, mountedAs = null } = {}) {
    this.skillLayer = null;
    plan ??= await this._planSkills();
    if (plan.none && plan.quiet) return null;
    const base = join(this.pipeline.dir, 'skills');
    // No layer this segment: no mount and no record — not even one an earlier segment left in the state or in
    // run.json (History reads its durable copy). A fault's line is warned once and kept with the run's warnings.
    if (plan.none) {
      const warning = plan.warning;
      await removeFolderTree(join(worcaHome(), 'store'), base).catch(() => {});
      delete this.state.skillMount;
      if (warning && !reported.has(warning)) this._log('skills', 'warn', warning);
      // Best-effort: the run log has the line. A run that never had a layer writes nothing.
      await appendRunManifestWarnings(this.runRoot, warning ? [warning] : [], { skillMount: undefined });
      return null;
    }
    const { result, mounted, skipped, mount } = plan;
    const engine = this.claude.engine || 'claude';
    // A step on a non-Claude harness reads the copies from `.agents/skills`; a step on Claude Code through --plugin-dir.
    const U = this._harnessPlan().engines;
    const onEngine = U.some((e) => e !== 'claude');
    const onClaude = U.includes('claude');
    // Another engine with no `.agents/skills` mount for this run cannot see the copies at all.
    const blocked = plan.blocked || (onEngine && mounted.length && !mountedAs ? 'engine-no-skill-mount' : null);
    const firstLine = (err) => String(err?.message || err).split('\n')[0];
    // A skill P3 could not copy is not delivered: it leaves the layer and the plugin list and becomes a skipped
    // row (`mount-failed`, its error as the reason) — never told to agents, the run card or the audit as loaded.
    // On another engine so is a copy the assembly did not mount (a name the checkout tracks, a copy error).
    const setNameOf = (id) => (result.plugins || []).find((p) => p.setId === id)?.setName ?? id;
    const notCopied = (Array.isArray(mount.failed) ? mount.failed : []).map((f) => ({
      setId: f.setId, setName: setNameOf(f.setId), pluginName: f.pluginName, name: f.name ?? '?',
      skillId: mounted.find((m) => m.pluginName === f.pluginName && m.name === f.name)?.id ?? null,
      qualifiedName: `${f.pluginName}:${f.name ?? '?'}`, reason: 'mount-failed', why: firstLine(f.error),
    }));
    if (onEngine && !blocked) {
      for (const p of mount.plugins || []) {
        for (const name of p.skills) {
          if (Object.hasOwn(mountedAs, `${p.pluginName}:${name}`)) continue;
          const m = mounted.find((x) => x.pluginName === p.pluginName && x.name === name);
          notCopied.push({ setId: p.setId, setName: setNameOf(p.setId), pluginName: p.pluginName, name, skillId: m?.id ?? null,
            qualifiedName: `${p.pluginName}:${name}`, reason: 'mount-failed', why: 'not mounted in .agents/skills (see the run warnings)' });
        }
      }
    }
    const lost = new Set(notCopied.map((f) => f.qualifiedName));
    const kept = lost.size ? mounted.filter((m) => !lost.has(`${m.pluginName}:${m.name}`)) : mounted;
    const copied = new Map((mount.plugins || []).map((p) => [p.pluginName, p.skills.filter((s) => !lost.has(`${p.pluginName}:${s}`))]));
    const plugins = (result.plugins || []).filter((p) => blocked || copied.get(p.pluginName)?.length).map((p) => ({
      setId: p.setId, setName: p.setName, pluginName: p.pluginName, renamedPlugin: !!p.renamedPlugin, skills: [...(copied.get(p.pluginName) || p.skills)],
    }));
    const allSkipped = [...skipped, ...notCopied];
    // The names agents call on another engine: the folders in `.agents/skills`.
    const agentNames = onEngine && !blocked ? kept.map((m) => mountedAs[`${m.pluginName}:${m.name}`]) : null;
    this.skillLayer = {
      base: mount.base, pluginDirs: blocked || !onClaude ? [] : mount.pluginDirs, plugins, mounted: kept, skipped: allSkipped, blocked,
      ...(agentNames ? { rel: skillsRelFor(U.find((e) => e !== 'claude')), names: agentNames } : {}),
    };
    const record = {
      base: mount.base, plugins,
      skipped: allSkipped.map((s) => ({
        setId: s.setId, setName: s.setName, skillId: s.skillId, name: s.name,
        qualifiedName: s.qualifiedName ?? (s.pluginName ? `${s.pluginName}:${s.name}` : s.name), reason: s.reason, why: s.why ?? skillSkipReasonText(s),
      })),
      layer: { blocked, text: blocked ? skillLayerText(blocked, engine) : null },
      ...(agentNames ? { rel: this.skillLayer.rel, names: agentNames } : {}),
    };
    this.state.skillMount = record;
    // One run-log warning per renamed plugin and per problem skip (choices — off, opted out, never
    // consented — say nothing); a resumed run does not repeat what this run root already reported.
    const lines = blocked ? [`skills from sets not loaded: ${skillLayerText(blocked, engine)}`] : [];
    for (const p of plugins) {
      if (blocked || !onClaude || !p.renamedPlugin) continue;
      const slug = mounted.find((m) => m.setId === p.setId)?.setSlug || 'general';
      lines.push(`set ${p.setName} loads as \`${p.pluginName}:\` here; a Claude Code plugin named ${slug} is installed`);
    }
    for (const s of skipped) if (SKILL_PROBLEM_REASONS.includes(s.reason)) lines.push(skillSkipMessage(s));
    for (const s of notCopied) lines.push(`${s.qualifiedName} in ${s.setName} not loaded: ${s.why}`);
    // A skill's `hooks:` are Claude Code's: mounted on another engine, the skill loads and its hooks never run.
    if (agentNames) {
      const hooked = kept.filter((m) => this._skillDeclaresHooks(join(mount.base, m.pluginName, 'skills', m.name)))
        .map((m) => mountedAs[`${m.pluginName}:${m.name}`]);
      if (hooked.length) lines.push(skillHooksIgnoredText(engine, hooked));
    }
    for (const w of lines) if (!reported.has(w)) this._log('skills', 'warn', w);
    await appendRunManifestWarnings(this.runRoot, lines, { skillMount: record });   // best-effort: the run log has the lines
    return this.skillLayer;
  }

  /** Whether the SKILL.md in a copied set skill's folder declares `hooks:` (skills registry §2a U1); unreadable: no. */
  _skillDeclaresHooks(dir) {
    try { return !!skillMdFields(readRegularTextSync(join(dir, 'SKILL.md')))?.hooks; } catch { return false; }
  }

  /**
   * Skills registry safety net (design §4.1, §4.3), called by the executor: an agent's spawn was
   * refused for --plugin-dir (a managed `disableSideloadFlags` Worca could not read). Every later
   * spawn of this run goes without set skills — the executor dispatches the refused one again — and
   * the run says so once (fan-out siblings may be refused at the same moment).
   */
  onSkillSideloadRefused() {
    if (!this.skillLayer || this.skillLayer.blocked) return;
    this.skillLayer = { ...this.skillLayer, pluginDirs: [], blocked: 'sideload-disabled' };
    const record = this.state.skillMount
      ? { ...this.state.skillMount, layer: { blocked: 'sideload-disabled', text: skillLayerText('sideload-disabled') } } : null;
    if (record) this.state.skillMount = record;
    const line = "skills from sets not loaded: this machine's Claude Code refuses --plugin-dir";
    this._log('skills', 'warn', line);
    // The durable timeline too: the assembly's audit line said what the run would load.
    if (this.pipeline?.dir) appendAudit(this.pipeline.dir, "Set skills dropped: this machine's Claude Code refuses --plugin-dir; later agents run without them.");
    this._emit('state', this.getState());   // the run page's card turns blocked now, not at the next state frame
    // On the §10 chain: a pause and the teardown wait for run.json writes started during dispatch. Best-effort: the run log
    // has the line.
    this._mcpChain(() => appendRunManifestWarnings(this.runRoot, [line], record ? { skillMount: record } : {}));
  }

  /**
   * A legacy run (no run root, no assembly): the layer, and its own audit line. A resumed segment reads the
   * skills warnings the run already gave from its run log (a legacy run has no run.json), so none repeats.
   */
  async _resolveSkillsLegacy({ resume = false } = {}) {
    const reported = new Set();
    if (resume) {
      const log = await readRegularText(join(this.pipeline.dir, RUN_LOG_FILE)).catch(() => '');
      for (const l of log.split('\n')) {
        try { const e = JSON.parse(l); if (e?.source === 'skills' && e.level === 'warn') reported.add(e.text); } catch { /* a blank or torn line */ }
      }
    }
    const layer = await this._resolveSkills({ reported });
    if (layer) await appendAudit(this.pipeline.dir, `Skills: ${renderSkillAudit(layer)}.`);
  }

  /** §5.6: every model this run may dispatch — the manifest's, the step models' and the run's own. */
  _mcpModels() {
    const models = manifestModels(this.state.stepper);
    for (const s of Object.values(this.stepModels || {})) if (typeof s?.model === 'string' && s.model.trim()) models.add(s.model.trim());
    if (this.claude.model) models.add(this.claude.model);
    return models;
  }

  // ── Memory notes and Worca's own files in the checkout (run-memory.mjs) ──
  _memoryLedgerPath() { return runMemory.memoryLedgerPath(this); }
  _checkedMemoryLedger(opts) { return runMemory.checkedMemoryLedger(this, opts); }
  _mountMemory(opts) { return runMemory.mountRunMemory(this, opts); }
  _mountMemoryUnguarded(opts) { return runMemory.mountRunMemoryUnguarded(this, opts); }
  _inRulesFolder(cwd, scope, fn) { return runMemory.inRulesFolder(this, cwd, scope, fn); }
  _mountFrozenMemory(opts) { return runMemory.mountFrozenMemory(this, opts); }
  _resumeKeep(opts) { return runMemory.resumeKeep(this, opts); }
  _memoryStepRecord(role) { return runMemory.memoryStepRecord(this, role); }
  _memoryBlockFor(role, engine) { return runMemory.memoryBlockFor(this, role, engine); }
  _registerMemoryMount(scope) { return runMemory.registerMemoryMount(this, scope); }
  _registerEngineConfig() { return runMemory.registerEngineConfig(this); }
  _injectedFor(key, dir) { return runMemory.injectedFor(this, key, dir); }
  _engineConfigState(dir, opts) { return runMemory.engineConfigState(this, dir, opts); }
  _refreshMemoryBlock() { return runMemory.refreshMemoryBlock(this); }
  _renderMemoryBlock(engine) { return runMemory.renderBlock(this, engine); }
  _memoryReadWarn(p, err) { return runMemory.memoryReadWarn(this, p, err); }
  _memoryWarn(text) { return runMemory.memoryWarn(this, text); }
  _syncMemory(nc, ctx) { return runMemory.syncMemory(this, nc, ctx); }
  _refreshTeamMemory(dirs) { return runMemory.refreshTeamMemory(this, dirs); }
  _mountTeamDirs(rules, dirs, plans) { return runMemory.mountTeamDirs(this, rules, dirs, plans); }
  _queueTeamMemory(res, dirs) { return runMemory.queueTeamMemory(this, res, dirs); }
  _memorySource() { return runMemory.memorySource(this); }
  _memoryDirect() { return runMemory.memoryDirect(this); }
  _ordinaryLocalRun() { return runMemory.ordinaryLocalRun(this); }
  _proposeMemoryWith(opts) { return runMemory.proposeMemoryWith(this, opts); }
  _syncMemoryWith(o) { return runMemory.syncMemoryWith(this, o); }
  _memoryScoped(rules) { return runMemory.memoryScoped(this, rules); }
  _memoryLoadLogFor(executionId) { return runMemory.memoryLoadLogFor(this, executionId); }
  _recordMemoryUsage(opts) { return runMemory.recordUsageOfSync(this, opts); }
  _putBackRulesCopy() { return runMemory.putBackRulesCopy(this); }
  _recordFailedWrites(failed, now, dirs) { return runMemory.recordFailedWrites(this, failed, now, dirs); }
  _memoryWriteKey(p) { return runMemory.memoryWriteKey(this, p); }
  _trackMemoryCalls(calls, attr) { return runMemory.trackMemoryCalls(this, calls, attr); }
  _trackMemoryResults(results, attr) { return runMemory.trackMemoryResults(this, results, attr); }
  _takeFailedMemoryWrites(executionId) { return runMemory.takeFailedMemoryWrites(this, executionId); }
  _writeMemoryLedger(opts) { return runMemory.writeMemoryLedger(this, opts); }
  _defragBrief() { return runMemory.defragBrief(this); }
  _stampDefrag() { return runMemory.stampDefrag(this); }
  memorySummary() { return runMemory.memorySummary(this); }
  _memoryFrame(before) { return runMemory.memoryFrame(this, before); }

  /**
   * §8.18 / gate V5: parse `claude --help` ONCE per run and assert `--mcp-config`.
   * On absence, degrade gracefully — skip the flag, warn loudly naming the required
   * version — rather than failing the run: R1(a)/(c) still hold via the cwd and
   * ancestor mechanisms, but R1(b) is degraded and is REPORTED as degraded. V5
   * passed on the development machine; this stays shipped as version-drift
   * insurance for other machines.
   *
   * Mock runs never spawn `claude`, so the probe is skipped there (it would add a
   * subprocess to every test for an answer no mock run can act on) and recorded as
   * unprobed.
   */
  async _recordCapabilities() {
    // The sub-agent-prompt-file capability is a property of the SPAWN, not of the manifest: it gates
    // whether an oversized memory block is filed instead of riding the command line, so it must be
    // probed in every run-root mode. Legacy run-root mode has no run root to write (this.runRoot is
    // null), and before this it skipped the whole method — leaving a Windows legacy run carrying the
    // block inline, the exact population the argv bug hit. Assigned before the manifest-only writes.
    if (this.claude.mock) {
      this._subagentPromptFile = false;
      if (!this.runRoot) return;
      await updateRunManifest(this.runRoot, {
        capabilities: { mcpGrants: MCP_GRANT_MODE, mcpConfig: null, version: null, probed: false },
      });
      return;
    }
    // The probe asks the `claude` binary: a run none of whose steps is on Claude Code spawns no claude (and
    // this.claude.bin is another engine's binary), so its MCP config is never dropped on what claude says.
    if (!this._harnessPlan().engines.includes('claude')) {
      this._subagentPromptFile = false;
      if (!this.runRoot) return;
      await updateRunManifest(this.runRoot, {
        capabilities: { mcpGrants: MCP_GRANT_MODE, mcpConfig: null, version: null, probed: false, engine: this.claude.engine },
      });
      return;
    }
    const caps = await this._claudeCaps();
    // The file variant of a sub-agent system prompt: a large memory block rides a file only on a CLI that reads it.
    this._subagentPromptFile = caps.subagentPromptFile === true;
    if (!this.runRoot) return;     // legacy run-root mode: no manifest to write, but the spawn capability is set
    // Workflow tests 3a (D56): a try's hook answers with a structured deny only on a CLI known to read it.
    if (this.opts.workflowTest === true) this._tryGuardStructured = tryProfileOf(this).readsStructuredDeny(caps.version);
    // The run log's Thinking rows: a pipeline spawn asks for the reasoning's text, on a CLI that takes the flag.
    this._thinkingDisplay = caps.thinkingDisplay === true ? 'summarized' : null;
    if (caps.version === null) {
      // No `claude --version` at all. The first node fails loudly anyway; when the
      // cause is the Windows npm shim, record the actionable reason NOW so the
      // run's warnings carry it instead of only a spawn ENOENT at the first node.
      const hint = explainUnspawnableClaude(this._claudeBin());
      if (hint) await this._recordRunWarning(hint);
    }
    if (!caps.mcpConfig && this.mcpConfigPath) {
      await this._recordRunWarning(
        `this \`claude\` build does not advertise --mcp-config (version ${caps.version || 'unknown'}); ` +
        'worca-cc needs >= 2.1.220 to deliver project/root MCP servers. Skipping the flag. ' +
        "R1(b) is DEGRADED for this run: the merged servers in mcp.json are NOT available to any agent.",
      );
      this.mcpConfigPath = null;
      this.mcpServerGrants = [];
      this.mcpConfigServers = [];
      this.mcpLayer = null;
    }
    await updateRunManifest(this.runRoot, {
      capabilities: { mcpGrants: MCP_GRANT_MODE, ...caps, probed: true },
    });
  }

  // ── The code graph of the checkouts (run-code-graph.mjs) ──
  _buildWorktreeGraph() { return codeGraph.buildWorktreeGraph(this); }
  _buildSandboxGraph() { return codeGraph.buildSandboxGraph(this); }
  _skipCodeGraph() { return codeGraph.skipCodeGraph(this); }
  _buildWorktreeGraphAll() { return codeGraph.buildWorktreeGraphAll(this); }
  _startGraphBuild(builds) { return codeGraph.startGraphBuild(this, builds); }
  _stopGraphBuild() { return codeGraph.stopGraphBuild(this); }

  // ── The end of the run: commit, checkouts, run root (run-teardown.mjs) ──
  _teardownWorktree() { return runTeardown.teardownWorktree(this); }
  _teardownMember(key, info, branchRecord, opts) { return runTeardown.teardownMember(this, key, info, branchRecord, opts); }
  _stripClaudeMdSections(key, wt) { return runTeardown.stripClaudeMdSections(this, key, wt); }
  _teardownWorktreeAll() { return runTeardown.teardownWorktreeAll(this); }
  _mergeBack(key, info, branchRecord, opts) { return runTeardown.mergeBack(this, key, info, branchRecord, opts); }
  _closeMcp() { return runTeardown.closeMcp(this); }
  _teardownRunRoot() { return runTeardown.teardownRunRoot(this); }
  _recordRunWarning(text, attr) { return runTeardown.recordRunWarning(this, text, attr); }
  _snapshotRetained(info, key) { return runTeardown.snapshotRetained(this, info, key); }
  _recordCommitFailure(result, opts) { return runTeardown.recordCommitFailure(this, result, opts); }
  _keepCheckoutByPolicy() { return runTeardown.keepCheckoutByPolicy(this); }
  _mirrorBranchRecords() { return runTeardown.mirrorBranchRecords(this); }
  _checkBaseAfterRun() { return runTeardown.checkBaseAfterRun(this); }
  _dropUnchangedMemberBranch(key, info, branchRecord) { return runTeardown.dropUnchangedMemberBranch(this, key, info, branchRecord); }
  _mirrorPrimaryBranchTeardown() { return runTeardown.mirrorPrimaryBranchTeardown(this); }
  _commitWork(info, branchRecord, opts) { return runTeardown.commitWork(this, info, branchRecord, opts); }

  /** A Workspace scan run (wf_workspace_scan on a workspace target) is READ-ONLY: nothing is
   *  committed and every member's run branch is deleted at teardown. Read live, never cached:
   *  resume() restores this.workflowId from the resume point AFTER construction. */
  _isWorkspaceScan() {
    return this.isWorkspace && capabilitiesOf(this.workflowId).readOnlyBranches;
  }

  /** wf_workspace_resynth (a partial re-scan after a member removal): freeze the stored, already
   *  pruned map — and a copy of its merged graph, under the bare name finalize's adoptGraphFile
   *  adopts — into the run folder ONCE. The seed card reads it from there (a script child never
   *  opens the worca DB). Called at start (_run, after the overrides freeze) and at resume (_resume,
   *  after _reattachCheckouts): a run a user pause parked during setup, before its first freeze,
   *  freezes on resume. Once the frozen copy exists every later call is a no-op.
   *  No stored map, or one of another member set: TERMINAL, not a pause (setup failures pause by
   *  default) — a resume would read the same map and replay into the same pause, and a paused
   *  re-synthesis owns the workspace (workspace-map/start.mjs), which would refuse Re-scan. The
   *  server checks the same before launching (afterMembersChanged); this is the race-proof re-check. */
  async _freezeStoredMap() {
    if (!this.isWorkspace || !capabilitiesOf(this.workflowId).startsFromStoredMap || !this.pipeline?.dir) return;
    const dest = join(this.pipeline.dir, STORED_MAP_FILE);
    if (existsSync(dest)) return;
    const wsId = this.workspace.id || this.workspaceKey;
    const stored = await readWorkspaceMap(wsId);
    const why = resynthBlocker(stored && stored.map, this.members.map((m) => m.projectKey));
    if (why) throw markTerminal(new Error(`partial re-scan: ${why}; use Re-scan for a full one`));
    let map = stored.map;
    if (map.graph && map.graph.file) {
      const copied = await copyRegularFile(join(workspaceStorePath(wsId), WORKSPACE_GRAPH_FILE), join(this.pipeline.dir, WORKSPACE_GRAPH_FILE)).then(() => true, () => false);
      map = { ...map, graph: copied ? { ...map.graph, file: WORKSPACE_GRAPH_FILE } : { mode: 'none', file: null, nodes: 0, bridges: 0 } };
    }
    await writeFileAtomic(dest, JSON.stringify({ map }));
  }

  /** Workspace scan: save the scan's map + description as the workspace's (workspace-scan-run.mjs
   *  finalizeWorkspaceScan) — create it on a first scan, update it on a re-scan. The `done` path
   *  of run() and resume() only, BEFORE the status flips, so the run log carries the outcome. A
   *  failure is a warning on a done run (the outputs stay in the run folder), never an error. */
  async _finalizeWorkspaceScan() {
    if (!this._isWorkspaceScan() || !this.pipeline) return;
    const res = await finalizeWorkspaceScan({
      // The target's id (server: the future workspaceKey on a first scan, the EXISTING id on a
      // re-scan — never recomputed, a renamed workspace keeps its id). key === id for workspaces.
      workspaceId: this.workspace.id || this.workspaceKey,
      name: this.workspace.name,
      projectPaths: this.members.map((m) => resolve(m.projectDir)),
      pipelineDir: this.pipeline.dir,
      models: this.opts.scanModels ?? null,
    });
    this.state.workspaceScan = { ...res, at: new Date().toISOString() };
    if (res.outcome === 'failed') {
      this._log('orchestrator', 'warn', `Workspace not saved: ${res.error}`);
      await appendAudit(this.pipeline.dir, `Workspace **not saved**: ${res.error}`);
    } else {
      this._log('orchestrator', 'info', `Workspace ${res.outcome}: ${this.workspace.name} (${res.workspaceId})`);
      await appendAudit(this.pipeline.dir, `Workspace **${res.outcome}**: \`${res.workspaceId}\`.`);
    }
  }

  /**
   * Credential-broker preflight (docs/credential-broker.md): the models in the manifest
   * (plus the step defaults and the run's own model, which an empty node model falls back
   * to) mapped to broker slots, checked against the paying person's keys. Throws a
   * Preflight error naming every missing key; a broker it can't ask never blocks here
   * (the first spawn reports that instead).
   */
  async _brokerPreflight(manifest, stepModels) {
    if (!brokerEnabled() || mockEnabled({ mock: this.claude.mock })) return;
    // Script and flow cards only: nothing spawns a model, so no key is needed.
    if (!manifestNeedsModel(manifest)) return;
    let info;
    try { info = await brokerInfo(); } catch { return; }
    const person = info.mode === 'multi' ? currentBillTo() : 'local';
    if (info.mode === 'multi' && (!person || person === 'local') && !process.env.WORCA_BROKER_SYSTEM_BILL_TO) {
      throw Object.assign(new Error('Preflight failed: this run has no signed-in person to charge. Start it from the web UI, or set WORCA_BROKER_SYSTEM_BILL_TO.'), { errorClass: 'auth' });
    }
    const models = manifestModels(manifest);
    for (const m of Object.values(stepModels || {})) if (typeof m === 'string' && m.trim()) models.add(m.trim());
    if (this.claude?.model) models.add(this.claude.model);
    // Nothing named: a model-less Claude step runs on Worca's default (#1450), a Claude model the broker must serve.
    if (!models.size) models.add(roleDefaultFor('claude', 'everyday').model);
    try { await syncPluginSlots(); } catch { /* the spawn says why */ }
    let status;
    try { status = (await personSlots(person === 'local' || !person ? (process.env.WORCA_BROKER_SYSTEM_BILL_TO || 'local') : person)).slots || []; } catch { return; }
    const r = missingCredentials([...models], modelSlot, status);
    if (r.missing.length || r.errors.length) {
      throw Object.assign(new Error(`Preflight failed: ${describeMissing(r, info.publicUrl)}`), { errorClass: 'auth' });
    }
  }

  /**
   * §9.4 preflight gate: every workflow node key must resolve in the MERGED
   * registry (builtin+user+plugin) BEFORE any node executes. This deliberately
   * supersedes the silent empty-prompt degradation for ALL origins (it was a
   * bug, not a feature) — resolveWorkflow keeps `reg[key] || {}` for library
   * callers; runs are gated HERE, covering run() and resume(). The thrown plain
   * Error lands in the caller's catch => status 'error' + message; the
   * recoverable-error gate surfaces it cleanly.
   * @param {Iterable<string>} agentKeys the run's distinct agent keys, in launch order
   */
  _preflightAgentKeys(agentKeys) {
    const reg = this.registry || {};
    const missing = [];
    const seen = new Set();
    for (const key of agentKeys || []) {
      if (!key || seen.has(key) || Object.hasOwn(reg, key)) continue;
      seen.add(key);
      const plugin = findDisabledPluginFor(key);
      missing.push(plugin
        ? `agent "${key}" comes from disabled plugin "${plugin}"; enable it`
        : `agent "${key}" is not installed (removed plugin?)`);
    }
    if (missing.length) {
      throw new Error(
        `Preflight failed: ${missing.length} workflow agent key(s) do not resolve:\n` +
        missing.map((m) => `  - ${m}`).join('\n'),
      );
    }
  }

  /** The pipeline caps _checkCostLimits enforces, read the same way, so the gate and a session host's budget
   *  (_remainingPipelineBudgetUsd, C10) never disagree. Reads settings + DB fresh. */
  _pipelineCaps() {
    const teamFields = this.policyRun?.fields || {};
    // resume() rehydrates state.totalCostUsd from the step costs, so the two agree after a
    // resume; the larger is taken so an over-cap pipeline cannot run one free step if they differ.
    const spentHere = Math.max(this.state.totalCostUsd || 0, sumStepCosts(this.state.steps));
    // Team policy (design §7): the tighter of the developer's cap and a soft team cap applies;
    // a team default only starts the developer off. `binding` says whose number tripped.
    const teamPipe = teamFields['cost.pipelineLimitUsd'] || null;
    const pipe = effectiveCap({ local: pipelineCostLimitUsd(this._settingsScope()), team: teamPipe });
    // The developer's own cap (or a team DEFAULT, which is the same thing): the existing
    // pause + the existing per-pipeline override. A team-bound fold has no "own" cap here.
    const ownCap = pipe.binding === 'team' ? null : pipe.cap;
    return { spentHere, ownCap, teamPipe };
  }

  /** What a session host turn may still spend (C10): the tightest pipeline cap that would PAUSE this run, minus what it
   *  has spent; null when none meters it (no pipeline row yet, no cap, an override, a team soft cap this run only
   *  warns at, or a turn model priced apart from the CLI's meter — `--max-budget-usd` must never stop a turn an ungrouped
   *  step would finish). Total-window caps are not a per-turn budget: _checkCostLimits gates them before every spawn, as
   *  ungrouped. */
  _remainingPipelineBudgetUsd({ models = [] } = {}) {
    if (!this.pipeline?.id) return null;
    // The CLI meters --max-budget-usd at list price. A model with a cost override, or one routed through a base URL (a
    // bridge's upstream figure, a custom endpoint), is booked at other prices, so the flag could stop a turn the books say
    // may go on: no flag then, as for an ungrouped step (_checkCostLimits still gates every spawn, C37).
    if ((Array.isArray(models) ? models : []).some((m) => modelCostConfig(m) || modelHasBaseUrlRouting(m))) return null;
    const { spentHere, ownCap, teamPipe } = this._pipelineCaps();
    const caps = [];
    if (ownCap != null && !readCostCapOverride(this.pipeline.id)) caps.push(ownCap);
    if (teamPipe && teamPipe.kind === 'soft' && !hasPipelineOverride(this.pipeline.id) && !this._teamCapContinues(teamPipe).continues) {
      caps.push(Number(teamPipe.value));
    }
    const finite = caps.filter((c) => Number.isFinite(c));
    return finite.length ? Math.min(...finite) - spentHere : null;
  }

  /** Step-boundary budget gate. Reads settings + DB FRESH each boundary so a
   *  raised limit or a window reset takes effect at the next step (F9). */
  _checkCostLimits() {
    if (!this.pipeline?.id) return;                    // pre-createPipeline: nothing to meter
    this._persistPolicyState();                        // first boundary with a row: home/sha/deviations land
    const teamFields = this.policyRun?.fields || {};
    const home = this.policyRun?.home || null;
    const { spentHere, ownCap, teamPipe } = this._pipelineCaps();
    if (ownCap != null && spentHere >= ownCap && !readCostCapOverride(this.pipeline.id)) {
      this._capReached(REASON.COST_PIPELINE,
        `pipeline cost limit reached (${overCapText(spentHere, ownCap)})`);
    }
    // The team SOFT cap, whether or not it is the tighter number: the local override never
    // bypasses it — only the team override ("continue past team cap") does.
    if (teamPipe && teamPipe.kind === 'soft' && spentHere >= teamPipe.value && !hasPipelineOverride(this.pipeline.id)) {
      const detail = `team cost cap reached (${overCapText(spentHere, teamPipe.value)}, ${home})`;
      this._teamCapBreach('pipeline', teamPipe, detail, REASON.COST_PIPELINE_POLICY);
    }
    const period = this._effectiveResetPeriod();
    const tot = effectiveCap({ local: totalCostLimitUsd(), team: teamFields['cost.totalLimitUsd'] || null });
    if (tot.cap != null) {
      const windowStartMs = costWindowStart(new Date(), period).getTime();
      const spent = totalWindowSpendUsd(windowStartMs);
      if (spent >= tot.cap) {
        const w = period === 'weekly' ? 'week' : 'month';
        if (tot.binding === 'team') {
          const ack = readTotalAck(projectKey(this.policyRun.homeDir || this.projectDir), home, windowStartMs);
          if (ack) {
            // Acknowledged once for this window (design §7): the run proceeds and the record says so.
            if (!this._policyWarned.has('total-ack')) { this._policyWarned.add('total-ack'); this._persistPolicyState({ overrides: ['total'], ...(ack.reason ? { reason: ack.reason } : {}) }); }
          } else {
            const detail = `team total cap reached (${overCapText(spent, tot.cap)} this ${w}, ${home})`;
            this._teamCapBreach('total', tot.team, detail, REASON.COST_TOTAL_POLICY);
          }
        } else {
          this._capReached(REASON.COST_TOTAL,
            `total cost limit reached (${overCapText(spent, tot.cap)} this ${w})`);
        }
      }
    }
  }

  /** The reset period: the developer's when stored, else a team default, else monthly. */
  _effectiveResetPeriod() {
    const stored = readRawSettings().costLimitResetPeriod;
    if (stored === 'weekly' || stored === 'monthly') return stored;
    const team = this.policyRun?.fields?.['cost.resetPeriod'];
    return team && (team.value === 'weekly' || team.value === 'monthly') ? team.value : costLimitResetPeriod();
  }

  /**
   * A soft team cap was hit and nobody has continued past it. `onBreach: warn`, and any
   * unattended (--yes) run, log ONE line and go on with `exceeded` recorded; otherwise the
   * run pauses on the policy reason so the resume flow can offer "continue past".
   */
  _teamCapBreach(which, team, detail, reason) {
    const { continues, breach, nightOverride } = this._teamCapContinues(team);
    if (continues) {
      if (this._policyWarned.has(which)) return;
      this._policyWarned.add(which);
      const why = breach === 'warn' ? 'the policy says warn'
        : nightOverride ? 'Away mode may continue past the team\'s cost cap (allowCostCapOverride)'
          : 'unattended run, nobody can continue past a pause';
      this._log('policy', 'warn', `${detail}; continuing: ${why}`);
      this._persistPolicyState({ exceeded: [which] });
      if (nightOverride) {
        const q = { id: `cost-cap-${which}`, kind: 'cost-cap' };
        const rec = this._nightRecord(q, { choice: 'continue', strategy: 'rule', flagged: true, rationale: detail, reversible: false });
        this._emit('night-decision', { id: q.id, kind: q.kind, record: rec });   // no pending question has this id
      }
      return;
    }
    this._capReached(reason, detail);
  }

  /** Whether a reached team soft cap only warns (`onBreach: warn`, an unattended run, Away mode allowed past it) rather
   *  than pausing: _teamCapBreach's rule, shared with a session host's budget (_remainingPipelineBudgetUsd). */
  _teamCapContinues(team) {
    const breach = team?.onBreach || 'pause';
    // Night mode may continue past a TEAM soft cap when allowed (never a developer's own caps):
    // the unattended run then behaves like --yes here, and the override is a flagged decision.
    const nightOverride = !this.auto && breach !== 'warn' && this._nightActiveNow()
      && effectiveNightConfig(this.projectDir).config.allowCostCapOverride === true;
    return { continues: breach === 'warn' || this.auto || nightOverride, breach, nightOverride };
  }

  /** The BUDGET site (failure-policy.mjs): a cost cap was reached at a step
   *  boundary. Unlike the catch-block sites this throws itself — its caller is
   *  the boundary gate. The audit line is required: _completePaused suppresses
   *  its generic audit whenever pauseReason is set. */
  _capReached(code, detail) {
    const verdict = resolveFailure({ site: 'budget', cls: code, auto: this.auto });
    if (verdict.outcome === 'pause') {
      this._pauseFor(verdict.reason, null, { detail });
      throw pauseErr();
    }
    throw markTerminal(new Error(detail));
  }

  /**
   * Resolve the NODE-site verdict for a failed execution (failure-policy.mjs),
   * running the recovery round it calls for on the way: auto mode backs off before
   * a 'retry' (a pause fired DURING backoff still returns 'retry' — the caller
   * checks pauseRequested first and unwinds as THAT pause, so a user pause is never
   * followed by a wasted retry); interactive mode opens ONE shared prompt per error
   * class (same-class siblings await the same answer), serialized so only one
   * recovery prompt is open at a time (the gate holds a single pendingQuestion),
   * and re-resolves with the answer. The per-class dedupe map shares ONE answer
   * across siblings; a sibling that receives a pause verdict second finds
   * pauseRequested already set and unwinds as that same pause.
   * A network-class failure first probes the step's endpoint (network-wait.mjs): when it
   * does not answer, an auto run waits for it and then retries with a fresh budget, and
   * an interactive run opens the prompt at once and answers Retry itself when it answers.
   * @returns {Promise<{outcome:'retry'|'pause'|'error', reason?:string, reset?:boolean}>}
   */
  async _recover({ node, cls, err, attempt, model = null }) {
    const verdict = resolveFailure({ site: 'node', cls, auto: this.auto, attempt });
    // A network-class failure first asks whether the step's endpoint answers at all.
    // Reachable (or not probeable) → today's verdict, unchanged. Unreachable → wait for it.
    const net = cls === 'network' ? await this._networkCheck(model) : null;
    const waitNow = !!(net && !net.reachable);
    if (!waitNow && verdict.outcome !== 'retry' && verdict.outcome !== 'prompt') return verdict;   // no recovery round
    this._log(node.key, 'warn', `recoverable ${cls} error: ${err.message}`, err?.stream ? ERR_STREAM : null);
    await appendAudit(this.pipeline.dir, `Recoverable **${cls}** error on ${node.key}: ${firstLine(err.message)}`);

    if (waitNow && this.auto) {
      const out = await this._networkWait(node.key, net);
      if (out === 'back') {
        this._log(node.key, 'info', `network back; retrying ${node.key}`);
        await appendAudit(this.pipeline.dir, `Network back: ${net.host} answers again; retrying ${node.key}${byActor(NETWORK_ACTOR)}.`, { actor: NETWORK_ACTOR });
        return { outcome: 'retry', reset: true };                          // a fresh retry budget (D7)
      }
      if (out === 'aborted') return { outcome: 'retry' };                  // the caller unwinds as the pause / stop
      if (out === 'timeout') {
        this._log(node.key, 'warn', `network still down after ${untilText(net.maxWaitMs)}; pausing (the max wait is reached)`);
        return resolveFailure({ site: 'node', cls, auto: true, attempt: Number.MAX_SAFE_INTEGER });   // today's final verdict
      }
      // 'disabled': switched off mid-wait — today's path from here.
    }
    if (waitNow && !this.auto) return this._networkPrompt({ node, cls, err, attempt, verdict, net });

    if (verdict.outcome === 'retry') {
      const delayMs = recoveryDelayMs({ cls, attempt, err });
      this._log(node.key, 'warn', `${cls}: retrying in ${Math.round(delayMs / 100) / 10}s (retry ${attempt}/${RECOVERY_MAX_AUTO_ATTEMPTS})`);
      await this._backoff(attempt, this.pauseAbort.signal, { cls, err, delayMs });
      return verdict;
    }
    if (verdict.outcome !== 'prompt') return verdict;   // a spent auto budget whose network wait ended 'disabled'
    return this._promptRecovery({ cls, err, attempt, verdict });
  }

  /** Today's interactive round: ONE shared prompt per class, re-resolved with the answer. */
  async _promptRecovery({ cls, err, attempt, verdict, network = null }) {
    this._recovery ||= new Map();
    if (!this._recovery.has(cls)) {
      const p = this._enqueueRecoveryPrompt(cls, firstLine(err.message), verdict.options, attempt, network)
        .finally(() => { if (this._recovery) this._recovery.delete(cls); });
      this._recovery.set(cls, p);
    }
    const answer = await this._recovery.get(cls);
    return resolveFailure({ site: 'node', cls, auto: this.auto, attempt, answer });
  }

  /** Interactive + unreachable: the prompt opens now with the wait note; a probe loop answers Retry when it passes. */
  _networkPrompt({ node, cls, err, attempt, verdict, net }) {
    const until = Date.parse(this._net.since) + net.maxWaitMs;
    this._log(node.key, 'warn', `waiting for network… ${net.host} is unreachable; worca retries by itself when it answers (until ${hhmm(until)}), or pick Retry / Pause`);
    return this._promptRecovery({ cls, err, attempt, verdict,
      network: { nodeKey: node.key, origin: net.origin, host: net.host, since: this._net.since, until: new Date(until).toISOString(), maxWaitMs: net.maxWaitMs } });
  }

  /** Open a recovery prompt for one class, serialized behind any in-flight
   *  recovery prompt (the question gate has a single pendingQuestion slot, so
   *  distinct classes must queue — see the clarify answer). The prompt carries the
   *  row's options (what the give-up choice does); resolves the policy answer
   *  'retry' | 'giveup' (the legacy `{ decision: 'abort' }` wire value is a give-up).
   *  With `network` (the endpoint is down) the prompt carries the wait note and a
   *  probe loop answers Retry by itself once the endpoint answers. */
  _enqueueRecoveryPrompt(cls, message, options, attempt = 1, network = null) {
    const run = () => {
      const id = `recovery-${cls}-${this._recoveryNonce()}`;
      const asked = this._ask({
        id, kind: 'recovery',
        recovery: { cls, message, options, attempt, ...(network ? { network: { host: network.host, since: network.since, until: network.until } } : {}) },
      });
      // _ask installs pendingQuestion synchronously (no await before its Promise executor),
      // and the arm awaits a probe before it ever answers — no extra tick needed.
      const disarm = network ? this._armNetworkAnswer(id, network) : null;
      return asked.finally(() => disarm?.()).then((ans) => answerFromDecision(ans && ans.decision));
    };
    return this._enqueueAsk(run);
  }

  /** Stop and pause both end a network wait (a bare pauseAbort would leave a stop waiting). */
  _runSignal(extra = null) {
    return AbortSignal.any([this.abort.signal, this.pauseAbort.signal, ...(extra ? [extra] : [])]);
  }

  /**
   * Probe the step's endpoint once. null = do not wait (switched off, a mock run with no
   * injected probe, no probeable target, or a pause/stop landed mid-probe).
   * @returns {Promise<{origin:string, host:string, reachable:boolean, maxWaitMs:number}|null>}
   */
  async _networkCheck(model) {
    const cfg = effectiveNetworkWait();
    if (!cfg.enabled) return null;
    if (this.claude.mock && !this._netProbe) return null;
    const target = probeTargetForModel(model);
    if (!target) return null;
    this._net ||= { since: new Date(this._netClock.now()).toISOString(), origin: target.origin, reachable: null, waiting: false };
    let reachable;
    try { reachable = await this._probeOnce(target.origin, this._runSignal()); }
    catch { return null; }                                   // our own abort: a pause or stop is unwinding
    this._net.origin = target.origin;
    this._net.reachable = reachable;
    return { origin: target.origin, host: hostOf(target.origin), reachable, maxWaitMs: cfg.maxWaitMs };
  }

  _probeOnce(origin, signal) {
    return this._netProbe ? this._netProbe(origin, { signal }) : probeReachable(origin, { signal });
  }

  /** Auto: wait until the endpoint answers, the window closes, the user pauses/stops, or the feature is switched off. */
  async _networkWait(nodeKey, net) {
    const until = Date.parse(this._net.since) + net.maxWaitMs;
    this._log(nodeKey, 'warn', `waiting for network… ${net.host} is unreachable; worca checks again with backoff and retries by itself (until ${hhmm(until)})`);
    this._publishNetworkWait(nodeKey, until, +1);
    let out;
    try {
      out = await waitForNetwork({
        probe: (signal) => this._probeOnce(net.origin, signal), until,
        now: () => this._netClock.now(), sleep: (ms, s) => this._netClock.sleep(ms, s),
        signal: this._runSignal(), isEnabled: () => effectiveNetworkWait().enabled,
      });
    } catch (e) {
      // A --yes run must never hang: any failure of the wait falls back to today's retries.
      this._log(nodeKey, 'warn', `network wait failed (${e?.message || e}); falling back to the usual retries`);
      out = 'disabled';
    } finally {
      this._publishNetworkWait(nodeKey, until, -1);
    }
    if (this._net) this._net.reachable = out === 'back' ? true : out === 'timeout' ? false : this._net.reachable;
    return out;
  }

  /** Interactive: answer the open recovery prompt with Retry once the endpoint answers. Returns a disarm(). */
  _armNetworkAnswer(id, network) {
    const ctrl = new AbortController();
    const signal = this._runSignal(ctrl.signal);
    const until = Date.parse(network.until);
    this._publishNetworkWait(network.nodeKey, until, +1);
    (async () => {
      const out = await waitForNetwork({
        probe: (s) => this._probeOnce(network.origin, s), until,
        now: () => this._netClock.now(), sleep: (ms, s) => this._netClock.sleep(ms, s),
        signal, isEnabled: () => effectiveNetworkWait().enabled,
      });
      if (out === 'timeout') this._log(network.nodeKey, 'warn', `network still down after ${untilText(network.maxWaitMs)}; the recovery prompt waits for your answer`);
      if (out !== 'back' || signal.aborted) return;
      // Re-check after the await: the user may have answered, paused, or switched the feature off.
      if (this.pendingQuestion?.id !== id || !effectiveNetworkWait().enabled) return;
      if (this._net) this._net.reachable = true;
      this._log(network.nodeKey, 'info', `network back: ${network.host} answers again; retrying for you`);
      if (this.answer(id, { decision: 'retry' }, NETWORK_ACTOR)) this._emit('recovery-auto', { id, kind: 'recovery', decision: 'retry' });
    })()
      .catch((e) => this._log('orchestrator', 'warn', `network watch on the recovery prompt failed: ${e?.message || e}`))
      .finally(() => this._publishNetworkWait(network.nodeKey, until, -1));
    return () => ctrl.abort();
  }

  /**
   * The run page's "waiting for network…" banner (state.networkWait) and the crash stamp:
   * while any node waits, the resume point carries network.waiting=true so the server's
   * network watch can resume a run that died mid-wait (a restart). Persisted at each edge.
   */
  _publishNetworkWait(nodeKey, until, delta) {
    this._netWaiters = Math.max(0, this._netWaiters + delta);
    const waiting = this._netWaiters > 0 && !!this._net;
    if (this._net) this._net.waiting = waiting;
    this.state.networkWait = waiting
      ? { node: nodeKey, host: hostOf(this._net.origin), since: this._net.since, until: new Date(until).toISOString() }
      : null;
    // Never null the point here (a crash before the next completion would leave the row unresumable).
    if (this.state.resumePoint) this.state.resumePoint = { ...this.state.resumePoint, network: this._net ? { ...this._net } : undefined };
    this._emit('state', this.getState());
    this._persist();
  }

  /** An execution succeeded: the outage is over unless a sibling still waits (D6). */
  _networkSettled() {
    if (this._net && this._netWaiters === 0) this._net = null;
  }

  /** Serialize an _ask-producing thunk behind any in-flight prompt (the gate
   *  holds a single pendingQuestion slot; recovery AND step questions share
   *  this tail so parallel nodes can never clobber each other's prompt). */
  _enqueueAsk(run) {
    const prev = this._askTail || Promise.resolve();
    const next = prev.then(run, run);
    this._askTail = next.catch(() => {}); // tail must never reject the chain
    return next;
  }

  /** Abort-aware backoff (recovery-backoff.mjs: base·2^(attempt-1), longer for a
   *  rate limit, at least a retry-after hint, capped per wait), resolving early
   *  (and still 'retry') if the pause-only signal fires so a pause is not delayed. */
  _backoff(attempt, signal, { cls = null, err = null, delayMs } = {}) {
    return sleepAbortable(delayMs ?? recoveryDelayMs({ cls, attempt, err }), signal);
  }

  /** Monotonic id source for recovery prompts (no Date.now/random — replay-safe). */
  _recoveryNonce() {
    return ++this._recoverySeq;
  }

  /** wsmap M15: the overrides a Workspace scan's join and render cards apply (its stored change order,
   *  its synth brief and its run-folder description follow the edges a review left standing) — the
   *  stored overrides of the workspace finalize will write (the same id: `workspace.id`, else
   *  `workspaceKey`), read ONCE when the run starts and again when it resumes. null off a scan, and on a
   *  first scan (the workspace does not exist yet). A manual edge's display and detail are a person's text,
   *  stored as typed: this doc reaches every script card's envelope file (a run artifact), so it carries
   *  them redacted, as the description shows them (D21). The join and render cards read no manual text. */
  async _scanOverrides() {
    if (!this._isWorkspaceScan()) return null;
    const ov = (await readWorkspaceMap(this.workspace.id || this.workspaceKey))?.overrides ?? null;
    return ov && { ...ov, manual: ov.manual.map((m) => ({ ...m, display: redactSecrets(m.display).slice(0, 300), detail: redactSecrets(m.detail).slice(0, 200) })) };
  }

  /**
   * Build the read-only `workspace` metadata channel handle (the bus value for the
   * workspace channel): the frozen description + the member set with each member's
   * worktree dir, checkpoint ref, and per-project graph instruction. Seeded once by
   * _dispatch and never re-published (CONV-6). Members are in sorted-projectKey order.
   */
  _workspaceChannel() {
    return {
      kind: 'metadata',
      workspaceDescription: this.workspaceDescription,
      // wsmap M15: a re-scan's frozen overrides (null otherwise) — the envelope's ctx.workspace.overrides.
      overrides: this.workspaceOverrides ?? null,
      // wsmap P2: what the script envelope's ctx.workspace is built from (script-runner.mjs
      // workspaceEnvelope) — the target's id (a first scan's is the future workspaceKey) and name,
      // and each member's LIVE project dir beside its checkout.
      workspaceId: this.workspace?.id || this.workspaceKey || null,
      workspaceName: this.workspace?.name || null,
      projects: this.members.map((m) => ({
        projectKey: m.projectKey,
        projectName: m.projectName,
        projectDir: m.projectDir ? resolve(m.projectDir) : null,
        worktreeDir: this.workDirs.get(m.projectKey),
        checkpointRef: this.checkpointRefs[m.projectKey],
        graphInstruction: this.toolInstructions.get(m.projectKey) || '',
        // P5: the member record's own mode (fake-this callers carry members only); absent = git.
        // A read-only scan writes no Changes (S51): its agents are never pointed at a changes file.
        ...(m.workMode === 'folder'
          ? { workMode: 'folder', ...(this._isWorkspaceScan?.() ? {} : { changesPatch: folderMemberFiles(this.pipeline.dir, m.projectKey).patch }) } : {}),
      })),
    };
  }

  /**
   * The per-member roster every node ctx carries (§5.8). Absolute `dir` always;
   * `relDir` is a RENDER-ONLY token, emitted on detached runs only. `checkpointRef`
   * is populated in BOTH modes (the _ensureGitCheckpoint mirror). Single mode's
   * toolInstructions map is empty in both modes, so graphInstruction degrades to ''
   * — every renderer must tolerate that.
   */
  _reposCtx() {
    return this.members.map((m) => ({
      projectKey: m.projectKey,
      projectName: m.projectName,
      dir: this.workDirs.get(m.projectKey) || null,
      // render-only token: the dir on disk, a shortened projectKey when the key would overflow (#411)
      relDir: this.runRootMode === 'detached' ? `repos/${basename(this.workDirs.get(m.projectKey) || m.projectKey)}` : null,
      checkpointRef: this.checkpointRefs[m.projectKey] || null,
      graphInstruction: this.toolInstructions.get(m.projectKey) || '',
      // P5: no changes file on a read-only scan (S51) — it writes none.
      ...(this.isWorkspace && this._memberWorkMode(m.projectKey) === 'folder'
        ? { workMode: 'folder', ...(this._isWorkspaceScan() ? {} : { changesPatch: this._folderFilesFor(m.projectKey).patch }) } : {}),
    }));
  }

  /**
   * Emit a question and await its resolution. Honors auto-mode.
   * Freezes the active-time clock while blocked on the user (active-time-only).
   * @returns {Promise<any>} the answer payload
   */
  async _ask({ id, kind, questions, issues, recovery, agent, nodeId, wireId, executionId, deliveryNo, holdNo, workflow, plan,
    askId, form, version, title, surface, data, layout, answerSchema, fileRefs, files, autoValues, validate, origin }) {
    this._checkAbort();
    // No interactive prompt may OPEN on a pausing run. pause() rejects only the
    // prompt that is currently open; a queued ask (a parallel sibling's questions
    // or a recovery prompt behind the _askTail chain) would otherwise still fire
    // and emit a fresh 'question' on a pausing/paused run (stale gate in the UI,
    // readline prompt while the CLI exits). Unwind it as a pause instead — the
    // owning node marks 'paused', exactly like every other pause path.
    this._checkPause();

    // Freeze the active-time clock(s) while we wait on the user (active-time-only).
    // EVERY running row, not just the first one found: concurrent executions are
    // normal on both engines, and a single-row freeze left the asking execution
    // counting the user's think time as active.
    const frozen = this._runningStepKeys();
    if (frozen.length) {
      for (const key of frozen) this._clockPause(key);
      this.state.totalActiveMs = sumStepActive(this.state.steps);
      this._emit('state', this.getState()); // UI freezes the live timer
      this._persist();
    }

    this._emit('question', {
      id, kind, questions, issues, recovery, agent, nodeId,
      ...(wireId != null ? { wireId } : {}),           // v2 gates name their wire
      ...(executionId != null ? { executionId } : {}), // v2 asks name their execution
      // A gate's CYCLE and hold ordinal. The id is opaque (a re-hold suffixes
      // `-h<holdNo>`), so every consumer — the CLI header, the monitor, the audit
      // trail — reads these fields instead of parsing the id (MAJ-11).
      ...(deliveryNo != null ? { deliveryNo } : {}),
      ...(holdNo != null ? { holdNo } : {}),
      ...(workflow !== undefined ? { workflow } : {}),
      ...(plan !== undefined ? { plan } : {}),
      // The ask-form envelope (spec §4, ruling X1) rides the EXISTING 'question'
      // frame — no new transport, no new slot. `id` (already emitted above) is the
      // ANSWER token; `askId` is the route-safe file token and they are never
      // interchangeable. `validate` and `autoValues` are arguments only and must
      // never reach a socket.
      ...(kind === 'form'
        ? { askId, form, version, title, surface: surface || 'any', data, layout, answerSchema,
            fileRefs: fileRefs || [], files: files || [] }
        : {}),
    });
    this._metricsIv.questions += 1;

    let parked = false;   // this ask stopped the run clock (a person must answer); released in the finally
    let execWaiting = null;   // the remote env this ask parked (remote mode), paired in the finally
    try {
      // A night-eligible --yes run hands the ask to night mode: it is answered through the
      // same pendingQuestion + answer() path below (delay 0), so it is attributed and audited.
      // --yes never answers a plan ask, and hands none to Away mode: only a run without --yes arms one (planRule says which).
      if (this.auto && kind !== PLAN_ASK_KIND && !this._nightOwnsAuto({ kind, origin })) {
        if (kind === 'recovery') {
          // Auto mode handles recovery in _recover before ever calling _ask;
          // this is a defensive fallback so an auto run can never hang. Giving up
          // pauses the run (errors never end one), so 'pause' is the answer.
          return { decision: 'pause' };
        }
        if (kind === 'workflow') {
          // Auto workflow under --yes: the proposal is accepted as proposed (spec D3).
          this._log('orchestrator', 'info', `auto-accepting workflow proposal ${id}`);
          return { decision: 'accept' };
        }
        if (kind === 'form') {
          // D10: a form ask is auto-answered with the form's AUTO ANSWER, which
          // gate 1 proved passes gate 3 — so an unattended run neither hangs nor
          // produces an invalid answer. No pending question is installed.
          this._log('orchestrator', 'info', `auto-answering form ${id} (${form})`);
          return { form, version, values: autoValues && typeof autoValues === 'object' ? autoValues : {} };
        }
        if (kind === 'clarify' || kind === 'questions') {
          this._log('orchestrator', 'info', `auto-answering ${kind} ${id}`);
          return { answers: (questions || []).map((q) => ({ id: q.id, choice: autoChoice(q) })) };
        }
        this._log('orchestrator', 'info', `auto-answering gate ${id} -> continue`);
        return { decision: 'continue' };
      }
      return await new Promise((resolveP, rejectP) => {
        // An attached-requirements ask keeps its marker, so _auditDecision can word its answer.
        this.pendingQuestion = { id, kind, resolve: resolveP, reject: rejectP, validate: typeof validate === 'function' ? validate : null,
          ...(plan && plan.attached ? { plan: { attached: true } } : {}) };
        // A person must answer: the run clock stands until the last waiting ask is released.
        parked = true;
        this._asksWaiting += 1;
        this._runClockPause();
        this._emit('state', this.getState());
        this._persist();
        // A throw inside a Promise executor REJECTS the ask (and fails the node): night mode
        // must never break a question the user could still answer.
        const nq = { id, kind, questions, issues, recovery, wireId, executionId, deliveryNo, holdNo, workflow, plan, form, version, answerSchema, autoValues, nodeId, agent, origin };
        if (kind !== PLAN_ASK_KIND || !this.auto) {
          try { this._nightArm(nq); } catch (err) { this._nightFailed(nq, `Away mode could not get ready for ${kind} ${id}: ${err?.message || err}`); }
        }
        // remote: an idle sandbox parks while the ask waits. Counted, so the `false` below pairs with this
        // `true` on the same env (the --yes branch above never gets here).
        execWaiting = this.execEnv;
        execWaiting?.setWaiting(true, this._execEnvMaxWaitMs());
      });
    } finally {
      execWaiting?.setWaiting(false);
      this._nightDisarm();
      this._nightCancel(id);
      this._nightPublish();
      // Resume only the rows that are STILL running AND only while the run has not
      // gone terminal. stop() sets status before rejecting the pending promise, so
      // on a stop-while-blocked we must NOT resume (the terminal _setStatus already
      // folded every clock). Gates fire after a step's 'done', so `frozen` is
      // usually empty there and nothing resumes anyway.
      //
      // The `status === 'start'` guard is load-bearing: a row that reached its
      // terminal marker WHILE the prompt was open was already clock-paused by that
      // marker, and resuming it would set runningSince on a finished step that
      // nothing will ever pause again.
      const stillRunning = ['stopped', 'error', 'pausing', 'paused'].includes(this.state.status)
        ? []
        : frozen.filter((key) => this.state.steps.find((s) => s.key === key)?.status === 'start');
      // The run clock restarts with the LAST waiting ask, and only on a run that still runs
      // (a stop or pause already folded it); before the step clocks, so no step runs without it.
      let restarted = false;
      if (parked) {
        this._asksWaiting -= 1;
        if (this._asksWaiting === 0 && this.state.status === 'running') { this._runClockResume(); restarted = true; }
      }
      for (const key of stillRunning) this._clockResume(key);
      if (restarted || stillRunning.length) {
        this._emit('state', this.getState());
        this._persist();
      }
    }
  }

  // ── Away mode: the desk in night/harness-night.mjs answers the open question while the person is away ──
  _nightOwnsAuto(q) { return nightDeskOf(this).nightOwnsAuto(q); }
  _nightStateNow(config) { return nightDeskOf(this).nightStateNow(config); }
  _nightActiveNow() { return nightDeskOf(this).nightActiveNow(); }
  nightMayDecideNow(q) { return nightDeskOf(this).nightMayDecideNow(q); }
  _nightLeavesToPerson(q) { return nightDeskOf(this).nightLeavesToPerson(q); }
  _nightArm(q) { return nightDeskOf(this).nightArm(q); }
  _nightPublish() { return nightDeskOf(this).nightPublish(); }
  _nightFailed(q, why) { return nightDeskOf(this).nightFailed(q, why); }
  _nightDue(config) { return nightDeskOf(this).nightDue(config); }
  _nightSignal() { return nightDeskOf(this).nightSignal(); }
  _nightCancel(id) { return nightDeskOf(this).nightCancel(id); }
  _nightDisarm() { return nightDeskOf(this).nightDisarm(); }
  _nightFire(id) { return nightDeskOf(this).nightFire(id); }
  _nightCount() { return nightDeskOf(this).nightCount(); }
  _nightDecide(q, config) { return nightDeskOf(this).nightDecide(q, config); }
  _nightAutoFallback(q, why) { return nightDeskOf(this).nightAutoFallback(q, why); }
  _nightSpentUsd(config) { return nightDeskOf(this).nightSpentUsd(config); }
  _nightGuardrail(config) { return nightDeskOf(this).nightGuardrail(config); }
  _nightRecord(q, record) { return nightDeskOf(this).nightRecord(q, record); }
  nightDecision(id) { return nightDeskOf(this).nightDecision(id); }
  _nightSyncCounts() { return nightDeskOf(this).nightSyncCounts(); }
  _nightSnapshot() { return nightDeskOf(this).nightSnapshot(); }
  awayOwner() { return nightDeskOf(this).awayOwner(); }
  setNightOverride(mode, by) { return nightDeskOf(this).setNightOverride(mode, by); }
  nightConfigChanged() { return nightDeskOf(this).nightConfigChanged(); }
  _nightPlanPaths() { return nightDeskOf(this).nightPlanPaths(); }
  _nightAnalyze(questions, q, into) { return nightDeskOf(this).nightAnalyze(questions, q, into); }
  _nightReviewRecord(id, q, opts) { return nightDeskOf(this).nightReviewRecord(id, q, opts); }
  _nightDeciderPair(config) { return nightDeskOf(this).nightDeciderPair(config); }
  _nightBookAnalysis(id, q, startedAt, res, status, pair) { return nightDeskOf(this).nightBookAnalysis(id, q, startedAt, res, status, pair); }
  _nightStepKey(q) { return nightDeskOf(this).nightStepKey(q); }
  _nightAskExecution(q) { return nightDeskOf(this).nightAskExecution(q); }
  _nightBookStopped(id, q, startedAt, turnUsage, pair, turnModel) { return nightDeskOf(this).nightBookStopped(id, q, startedAt, turnUsage, pair, turnModel); }

  /** The store this run's artifact index is relative to (plans/, …). Throws when it cannot be resolved. */
  _storeRoot() {
    return this.isWorkspace
      ? workspaceStorePath(this.workspaceKey)
      : projectStorePath(this.workMode !== 'git' ? this.members[0].projectKey : projectKey(this.projectDir));
  }

  /** The run commit's summary (commit-message.mjs readCommitSummary), read once per harness: every member's
   *  teardown commit shares it. Never rejects. */
  _commitSummary() {
    if (!this._commitSummaryP) {
      let storeRoot = null;
      try { storeRoot = this._storeRoot(); } catch { /* no store: the plan is skipped */ }
      this._commitSummaryP = readCommitSummary({ pipelineId: this.pipeline?.id || null, pipelineDir: this.pipeline?.dir || null, storeRoot });
    }
    return this._commitSummaryP;
  }

  /**
   * The attachments of a plugin source's task (task-attachments.mjs), before the pipeline exists: the prompt text (with a
   * note naming the files left out) and the extras createPipeline gets, and `cleanup` for the staged copies once it has its
   * own. A run without any is given exactly what it was. Never fails the run.
   * @param {object} source  the run's source descriptor
   * @param {{promptText:string, attachments?:Array}} input  resolveTaskInput's answer
   * @returns {Promise<{promptText:string, extras:unknown, cleanup:()=>void}>}
   */
  async _copyTaskAttachments(source, input) {
    const asIs = { promptText: input.promptText, extras: this.opts.extras, cleanup: () => {} };
    const list = input.attachments;
    if (source.type !== 'plugin' || !list?.length) return asIs;
    const mine = Array.isArray(this.opts.extras) ? this.opts.extras : [];
    const withNote = (note) => (note ? `${input.promptText}\n\n${note}` : input.promptText);
    const prev = this.state.setupStage;
    this._setupStage("Copying the task's attachments");
    let got;
    try {
      got = await fetchTaskAttachments(source, list, { taken: mine.filter((p) => typeof p === 'string').map((p) => basename(p)) },
        { aborted: () => this.abort.signal.aborted || this.state.status === 'stopped' });
    } catch (err) {
      console.error('task attachments: copying failed:', err?.message || err);
      this._log('orchestrator', 'error', "Could not copy the task's attachments.");
      return { ...asIs, promptText: withNote(attachmentsNote(list.map((a) => ({ name: taskAttachmentName(a.name), reason: 'Worca could not store it' })))) };
    } finally {
      this._setupStage(prev);
    }
    const note = attachmentsNote(got.skipped);
    if (got.probe === 'failed') {
      this._log('attachments', 'warn',
        `Could not ask ${pluginTextLine(source.plugin)} whether to copy the task's attachments (${got.probeKind}); ${list.length} not copied.`);
    }
    if (got.optedIn) {
      this._log('attachments', 'info', `Copied ${got.copied.length} of ${list.length} attachment(s) of ${pluginTextLine(source.taskId)} into the run's files.`);
      if (note) this._log('attachments', 'warn', note);
    }
    return {
      promptText: withNote(note),
      extras: got.copied.length ? [...mine, ...got.copied.map((c) => c.path)] : this.opts.extras,   // a new list: opts are the caller's
      cleanup: got.cleanup,
    };
  }

  /** List the user's attached files copied into <pipeline>/extras/ (basename + abs
   *  path), sorted for deterministic seeded-file content. Empty when none were
   *  attached or the dir is absent. Under agent isolation they are handed to the
   *  run owner's agent first (best effort), which also repairs a run whose files
   *  createPipeline left unreadable. */
  async _collectExtras() {
    try {
      const dir = join(this.pipeline.dir, 'extras');
      try {
        for (const f of claimRunExtras(dir)) this._log('orchestrator', 'warn', `extras/${f.name} not shared with the agent: ${shareFailureReason(f.error)}`);
      } catch { /* no extras folder, or not one worca owns: the agent reports what it cannot read */ }
      const names = (await readdir(dir)).sort();
      return names.map((name) => ({ name, path: join(dir, name) }));
    } catch {
      return [];
    }
  }

  /**
   * The diff of a run IN FLIGHT: every member worktree against its checkpoint, plus the
   * files an agent created that nothing has staged yet. Read-only (no `add -N`, so it can
   * never race an agent's own git use), persists nothing, and uses the same exclusion set
   * as _buildResults. Resolves null before setup has created a worktree.
   * Shape: { results, patch, untrackedCapped } — `results` is the results.json shape
   * (per-project under `perProject` for a workspace run), `patch` a unified diff.
   * @param {{maxUntracked?:number}} [opts]
   */
  async liveDiff({ maxUntracked = 50 } = {}) {
    await this._refreshMergeBases();
    const members = [];
    const patches = [];
    let untrackedCapped = false;
    for (const [key, dir] of this.workDirs.entries()) {
      const base = this.checkpointRefs[key];
      if (!base) continue;
      const ex = this._excludePathspecs(key);
      const gitOpts = this._tryGitEnv() ? { env: this._tryGitEnv() } : {};   // final review I2: a try's diff runs no fsmonitor of the copy
      const [ns, num, patch, untracked] = await Promise.all([
        diffNameStatus(dir, base, undefined, ex, gitOpts),
        diffNumstat(dir, base, undefined, ex, gitOpts),
        diffPatch(dir, base, undefined, ex, gitOpts),
        untrackedFiles(dir, ex, gitOpts),
      ]);
      const listed = new Set(ns.map((r) => r.path));
      // An agent's own engine config file that only worca's info/exclude line hides is listed; worca's own never is.
      const ec = await this._engineConfigState(dir);
      const fresh = [...new Set([...untracked, ...ec.forced])].filter((p) => !listed.has(p) && !ec.owned.includes(p));
      if (fresh.length > maxUntracked) untrackedCapped = true;
      const extra = [];
      for (const p of fresh.slice(0, maxUntracked)) {
        const u = await untrackedPatch(dir, p, gitOpts);
        ns.push({ status: 'A', path: p });
        num.set(p, { added: u.added, removed: 0, binary: u.binary });
        if (u.patch) extra.push(u.patch);
      }
      members.push({ projectKey: key, results: assembleResults({ nameStatus: ns, numstat: num, reviews: [] }) });
      patches.push({ key, patch: [patch, ...extra].filter(Boolean).join('') });
    }
    if (!members.length) return null;
    if (members.length === 1 && !this.isWorkspace) {
      return { results: members[0].results, patch: patches[0].patch, untrackedCapped };
    }
    const perProject = buildPerProject(members);
    return {
      results: { summary: rollupSummary(perProject), perProject },
      patch: joinMemberPatches(patches.filter((p) => p.patch)),
      untrackedCapped,
    };
  }

  /**
   * Layer 1: build + persist the deterministic results view while the worktree(s)
   * and checkpoint refs are still live. Best-effort: never throws into run().
   */
  async _buildResults({ stage = false, syncMemory = true } = {}) {
    if (!this.pipeline) return;
    // remote: the final sync, so the diff, results.json and the memory sync see the last changes (every finished
    // spawn already synced; this catches a spawn the stop interrupted mid-sync).
    if (this.execEnv && !this.execEnv.fatalError()) {
      await this.execEnv.syncBack().catch((err) => this._execLog('error', `final sync failed: ${err?.message || err}`));
    }
    try {
      // stage: the non-done terminal paths never reached the review loop's staging
      // (:2204, :2311), so `git add -A -N` has not run and the `git diff <checkpoint>`
      // below cannot see a file the agent CREATED — the kept branch would carry it
      // while the persisted patch showed nothing. ignoreAbort for the same reason
      // _commitWork pins it (:1804): stop() has already tripped this.abort, and a
      // bound signal kills the staging before git can touch the index.
      // INSIDE the try: the stopped path calls _buildResults from run()'s catch, so
      // anything that escaped here would reject run() itself.
      // The final sync runs BEFORE the two early returns below (nothing measured or saved,
      // nothing changed on a stage path), so results.json.memory is absent on those paths;
      // the ledger (memory.json) is the durable carrier and History reads it.
      // `syncMemory: false` (an error pause): its sync ran before the row could be resumed (_completePaused); once it can,
      // only the resume sync or the stop's re-attach syncs the copy (I3: one sync of one copy at a time).
      if (this.memory && syncMemory) {
        const before = this.memoryChanges.length;
        await this._syncMemory(null, { nodeId: 'final', executionId: null, label: 'the run end' }).catch(() => {});
        this._memoryFrame(before);
      }
      if (this.workMode === 'folder') return await this._buildFolderResults({ stage });
      if (this.workMode === 'none') return;   // P3: no results.json — the files are the result
      if (stage) await this._stageWorkingTree({ ignoreAbort: true });
      await this._refreshMergeBases();                     // a conflict run measures from git's own merge (D7)
      const reviews = readPipelineExtras(this.pipeline.id).reviews || [];
      // Unified iteration over workDirs + checkpointRefs — the ref map is filled in
      // BOTH modes (the _ensureGitCheckpoint mirror), so a single-project run reads
      // the same shape. The single-project OUTPUT shape stays byte-identical (one
      // results.json, one un-prefixed patch) via the members.length === 1 special case.
      const members = [];
      const patches = [];
      // P5: a mixed workspace's Folder members — their own changes (members/<key>/changes.patch), no diff patch entry.
      const folderMembers = this.isWorkspace ? await this._folderMemberResults({ stage, reviews }) : [];
      for (const x of folderMembers) members.push({ projectKey: x.projectKey, results: x.results });
      for (const [key, dir] of this.workDirs.entries()) {
        if (this._memberWorkMode(key) !== 'git') continue;
        const base = this.checkpointRefs[key];
        if (!base) continue;
        // §8.8: the same exclusion set the commit uses, so results.json and
        // diff.patch agree with what _commitWork actually committed.
        const ex = this._excludePathspecs(key);
        const gitOpts = this._tryGitEnv() ? { env: this._tryGitEnv() } : {};   // final review I2
        const [ns, num, patch] = await Promise.all([
          diffNameStatus(dir, base, undefined, ex, { ...gitOpts, onFail: (said) => this._log('results', 'warn', `git could not list what changed in ${key}, so the results may show fewer changes than the run made: ${firstLine(said)}`) }),
          diffNumstat(dir, base, undefined, ex, gitOpts),
          diffPatch(dir, base, undefined, ex, gitOpts),
        ]);
        const results = assembleResults({ nameStatus: ns, numstat: num, reviews });
        members.push({ projectKey: key, results });
        patches.push({ key, patch, listed: ns.length > 0 });
      }
      const measured = members.length;
      const lost = await this._savedPartsOfLost();
      if (!measured && !lost.length) return;
      for (const x of lost) {
        members.push({ projectKey: x.projectKey, results: x.results });
        if (x.patch != null) patches.push({ key: x.projectKey, patch: x.patch, listed: false });
      }
      // Nothing changed under the checkpoint. Persisting here would index a 0-byte
      // diff-patch.patch plus an all-zero results.json, and every downstream
      // "does this run have a diff?" test is an EXISTENCE test, not an emptiness
      // one: /diff answers 200-empty instead of 404 (GET /api/history/:key/:id/diff tests
      // `text == null`), /recovery-patch serves an empty attachment, the
      // comments routes report patchAvailable:false and then 409 every create,
      // and History detail's Diff tab renders "(no files changed)"
      // (app.js tests `d.results`). Write nothing — absent IS the truth, and
      // it is the state the UI's empty state already describes.
      const noPatch = patches.every((p) => !p.patch);
      // An EMPTY patch while name-status lists changes is a failed `git diff`
      // spawn (diffPatch returns '' on error), not a clean tree — say so, and
      // still persist the results the other two diffs produced.
      const listed = patches.some((p) => p.listed) || folderMembers.some((x) => x.listed);
      if (noPatch && patches.some((p) => p.listed)) this._log('results', 'warn', 'diff patch is empty although name-status lists changes; git diff failed; results.json is persisted without a patch');
      // Stopped/error paths (`stage`) with nothing changed write nothing — absent IS
      // the truth (above). The DONE path always persists results.json: it carries
      // the review-derived keyThingsToCheck/blockingIssues that the task-source
      // write-back (sources.mjs) and History read, so a review-only / plan-only /
      // no-op run must not lose them (review of PR #376). The 0-byte
      // diff-patch.patch is still never written on any path.
      // A part that was lost is written back all the same: without its mark (results.mjs savedMemberParts) what is saved
      // still reads as work on a branch, and History offers a pull request for it.
      if (noPatch && stage && !listed && !lost.length) return;
      const memory = this.memorySummary();
      if (members.length === 1 && !this.isWorkspace) {
        if (memory) members[0].results.memory = memory;
        await persistResults(this.pipeline.dir, members[0].results);
        if (!noPatch) await persistDiffPatch(this.pipeline.dir, patches[0].patch);
      } else {
        const perProject = buildPerProject(members);
        const results = { summary: rollupSummary(perProject), perProject, ...(memory ? { memory } : {}) };
        await persistResults(this.pipeline.dir, results);
        if (!noPatch && measured) await persistDiffPatch(this.pipeline.dir, joinMemberPatches(patches));   // only lost parts: the saved file says it already
      }
      await this._persist();
    } catch (err) {
      this._log('results', 'warn', `results build failed: ${err.message}`);
    }
  }

  /** A project whose checkout or copy did not come back at the resume has nothing to measure: the last pause's part of it. */
  async _savedPartsOfLost() {
    const lost = this.isWorkspace ? this.members.map((m) => m.projectKey).filter((k) => !this.workDirs.has(k)) : [];
    const parts = await savedMemberParts(this.pipeline.dir, lost);
    if (parts.length) this._log('results', 'info', `kept the saved results of ${parts.map((x) => x.projectKey).join(', ')}: nothing is left there to measure`);
    return parts;
  }

  /**
   * Task-source write-back (spec §7.5): report the finished run to the plugin
   * source that produced it. Runs on EVERY terminal path and ALWAYS after
   * _buildResults() — done (eventForStatus -> 'completed'), stopped/launch-error
   * (-> 'failed'; chat-connectivity design PR12 closed the old success-only gap),
   * and error-pauses (-> 'needs-human', from _completePaused).
   * So the payload is the same SHAPE on all three: retryWriteback reads
   * results.json (sources.mjs `terminalBundle`), and a stopped/error run that persisted one now
   * carries the diffstat and "Key things to check" lines too. Only a run with
   * nothing to persist — no checkpoint, or an empty diff under it — falls back to
   * the thin status-only summary. NEVER throws and
   * never fails the run: a failure emits a warn `log` event and the results view
   * offers a manual retry via the same retryWriteback (Task 15 endpoint, Task 21
   * button). Prompt/markdown
   * runs skip inside retryWriteback before any work — feature-off runs pay
   * nothing here. Bounded by the shim's per-op timeout.
   *
   * `event` (#1456): 'started' posts the run's start comment (no "Report result" retry exists for it, so its warning offers
   * none). Every other report first waits for an in-flight start comment (it never rejects), so the start stays first.
   * @param {'started'} [event]  omitted: the terminal or pause result the row's status stands for
   */
  async _reportToSource(event = undefined) {
    if (!this.pipeline) return;
    if (event !== 'started') await this._startedReport;
    try {
      const outcome = event === undefined ? await retryWriteback(this.pipeline.id) : await reportRunEvent(this.pipeline.id, event);
      if (outcome?.ok === false) {
        this._log('writeback', 'warn', event === 'started'
          ? `task-source start comment failed: ${outcome.error}`
          : `task-source write-back failed: ${outcome.error}; use "Report result" in the results view to retry`);
      } else if (outcome?.ok && !outcome.skipped) {
        // Ticket updates (D11): the plugin's outcome line ends the audit line, quoted as data ("…: “Moved to Resolved.”")
        await appendAudit(this.pipeline.dir, reportedAuditLine(outcome, event));
      }
    } catch (err) {
      this._log('writeback', 'warn', event === 'started'
        ? `task-source start comment failed: ${err?.message || err}`
        : `task-source write-back failed: ${err?.message || err}`);
    }
  }

  /**
   * The stopped terminal path — ONE body for run(), resume() and stopPaused(): the row
   * reads stopped with no resume point, the audit says who, the work so far becomes the
   * diff artifact (the caller's finally then commits it onto the kept branch and removes
   * the checkout), the task source and team metrics hear about it, then `done`.
   * @returns {Promise<{status:'stopped', pipelineDir:string|null}>}
   */
  async _settleStopped() {
    this._setStatus('stopped');
    await this._finalizeDirections();   // report an unread inbox on every terminal outcome
    // Stopped runs are not resumable: never persist a resume point (e.g. one _dispatch
    // assigned before stop won the race) alongside a torn-down worktree.
    this.state.resumePoint = null;
    if (this.pipeline) {
      await this._persist();
      const rs = this.state.reviewStop;
      if (rs) await appendAudit(this.pipeline.dir, `Pipeline **stopped** by the reviewer (${rs.nodeId}): ${reviewReasonSentence(rs.reason)}`);
      else await this._auditAction('stop', 'Pipeline **stopped**').catch(() => {});
      // The diff artifact must survive a non-done terminal path too: the work done
      // up to this point IS committed onto the kept feature branch by the teardown
      // in the caller's finally, so History has to be able to show it. Safe HERE and
      // only here — the checkpoint refs and the worktree are still live until that
      // teardown runs. Best-effort by construction (its own try/catch logs a warn
      // and never rethrows), and a no-op when the run stopped before any checkpoint
      // existed. The terminal `done` event is emitted AFTER it so the History row never
      // paints as "no diff captured" for the tick before the artifact lands.
      await this._buildResults({ stage: true });
      await this._reportToSource(); // eventForStatus('stopped') -> 'failed' (design PR12: no longer success-only)
    }
    await this._recordRunMetrics('stopped');
    this._emit('done', { status: 'stopped', pipelineDir: this.pipeline?.dir || null });
    return { status: 'stopped', pipelineDir: this.pipeline?.dir || null };
  }

  /** Team metrics (team-metrics-design.md §4.5): one record per terminal run. Idempotent per
   *  instance and fail-soft — a metrics failure is a log line, never a run failure. */
  async _recordRunMetrics(status, error = null) {
    if (this._metricsRecorded) return null;
    this._metricsRecorded = true;
    try {
      return await recordRunMetrics(this, { status, error });
    } catch (err) {
      try { this._log('metrics', 'warn', `team metrics: ${err?.message || err}`); } catch { /* never */ }
      return null;
    }
  }

  /**
   * Stage every change in the working tree with intent-to-add so that newly
   * created (untracked) files show up in a plain `git diff` for the reviewer.
   * Uses `git add -A -N`: it records intent-to-add for new paths (making their
   * content visible to `git diff`) without actually creating a commit, so the
   * checkpoint commit remains the single diff base. Best-effort; never throws.
   * `ignoreAbort` is for the terminal-path callers only (_buildResults on stop /
   * error): every in-run caller must stay killable by stop().
   * @param {{ignoreAbort?:boolean}} [opts]
   */
  async _stageWorkingTree({ ignoreAbort = false, refreshFolders = true } = {}) {
    // Stage EVERY member worktree (keyed — the pathspec lookup needs the projectKey)
    // so each per-project reviewer's `git diff` sees that project's agent edits.
    // Single-project runs have exactly one entry (populated in both modes). The
    // isWorkspace branch is gone: workDirs is the single shape. An empty map means
    // setup never ran, in which case staging must be a NO-OP — the old single arm
    // fell back to this.workDir, which pre-setup is the user's LIVE checkout.
    for (const [key, dir] of this.workDirs.entries()) {
      const mode = this._memberWorkMode(key);
      if (mode === 'folder') { if (refreshFolders) await this._refreshFolderChanges(key, this._folderFilesFor(key)); continue; }
      if (mode !== 'git') continue;                       // P3 'none': nothing to stage
      // §8.8: the exclusion set is the memory mount in both modes (and the skill mount under
      // detached); an empty set (a refused mount) reproduces the bare argv.
      const ex = await this._addableExcludes(this._excludePathspecs(key), { cwd: dir, ignoreAbort });
      const args = ex.length ? ['add', '-A', '-N', '--', '.', ...ex] : ['add', '-A', '-N'];
      const res = await this._gitIndexWrite(args, { cwd: dir, ignoreAbort });
      if (!res.ok && res.stderr && res.stderr.trim()) {
        // warn, not debug: a failed staging hides the agent's new files from the reviewer's diff.
        this._log('git', 'warn', `git add -A -N (${dir}): ${res.stderr.trim()}`, ERR_STREAM);
      }
      // Engine config files (.cursor, .gemini): an agent's own file only worca's exclude line hides joins the diff; worca's stay out.
      const ec = await this._engineConfigState(dir, { ignoreAbort });
      if (ec.forced.length) await this._gitIndexWrite(['add', '-N', '-f', '--', ...ec.forced], { cwd: dir, ignoreAbort });
      if (ec.owned.length) await this._gitIndexWrite(['rm', '--cached', '-q', '--ignore-unmatch', '--', ...ec.owned], { cwd: dir, ignoreAbort });
    }
  }

  /**
   * §8.8: the ONE pathspec set that keeps worca-cc's injected paths out of the
   * commit, the reviewer's intent-to-add staging, and all three result diffs.
   * `kind:'claudeMdSection'` entries are deliberately EXCLUDED from the set — their
   * file is the user's tracked CLAUDE.md, and a blanket `:(exclude)CLAUDE.md` would
   * silently strip the agent's legitimate edits (teardown strips the fence instead).
   * Under legacy the set holds exactly the memory mount (`_registerMemoryMount`), so
   * `git add -A -- . :(exclude).claude/rules/worca` is the legacy argv since the
   * native-rules revision.
   * `kind:'engineConfig'` entries (Cursor's `.cursor/*.json`, Gemini CLI's `.gemini/settings.json`) are excluded too: git exits 1 on an exclude pathspec
   * that names a path an ignore rule already matches ("paths are ignored … use -f"), which would fail every commit.
   * worca's own info/exclude line keeps them out (engines/project-files.mjs writes one for every file it writes inside a
   * work tree), and the callers take them back out of the index (_engineConfigState `owned`).
   * A mount path is given as git names it, through a link inside the checkout; one that a link leads to the project's own
   * files is no mount any more and is never named: the commit takes what is named here out of the index (_leadsElsewhere).
   * @param {string} projectKey
   * @returns {string[]}
   */
  _excludePathspecs(projectKey) {
    const root = this.workDirs?.get(projectKey);
    const entries = this.injectedPaths?.[projectKey] ?? [];
    // Workflow tests 3a (D55): what "Before each try, run" made is not the try's work. Absent on every other run.
    // `literal`: a `*`, `?` or `[` in a path the setup made is that character, never a pattern.
    const setup = Array.isArray(this._trySetupPaths) ? this._trySetupPaths.map((p) => `:(exclude,literal)${p}`) : [];
    // Workflow tests 3b (D72): the project's Claude Code settings Worca switched off (tracked ones only). Absent elsewhere.
    const plugins = Array.isArray(this._tryPluginPaths) ? this._tryPluginPaths.map((p) => `:(exclude,literal)${p}`) : [];
    if ((!Array.isArray(entries) || !entries.length) && !setup.length && !plugins.length) return [];
    return [...(Array.isArray(entries) ? entries : [])
      .filter((e) => e && e.path && e.kind !== 'claudeMdSection' && e.kind !== 'engineConfig' && !this._leadsElsewhere(projectKey, e))
      .map((e) => (root ? gitPathOf(root, e.path) : e.path)).filter(Boolean).map((p) => `:(exclude)${p}`), ...setup, ...plugins];
  }

  /**
   * 07-3 C18.7: the project files a run left changed, as the end-of-run commit would see them — never the run's injected
   * set (`excludePathspecs`: the memory mount and the other mounts), Worca's own engine config (`unstagePaths`) or a
   * file git ignores (porcelain never lists it). A rename counts by its new path only. Stages nothing.
   * @returns {Promise<string[]|null>} null when git status fails
   */
  async _changedProjectFiles(cwd, { excludePathspecs = [], unstagePaths = [] } = {}) {
    const gitOpts = { cwd, ignoreAbort: true };   // Δ11: the checkout's own git options, as _commitWork's
    const addEx = await this._addableExcludes(excludePathspecs, gitOpts);
    const res = await this._git(['status', '--porcelain=v1', '-z', '--untracked-files=all', '--', '.', ...addEx,
      ...unstagePaths.map((p) => `:(exclude,literal)${p}`)], gitOpts);
    if (!res.ok) return null;
    const parts = res.stdout.split('\0');
    const paths = [];
    for (let i = 0; i < parts.length; i++) {
      const e = parts[i];
      if (e.length < 4) continue;
      paths.push(e.slice(3));
      if ('RC'.includes(e[0]) || 'RC'.includes(e[1])) i++;   // -z: the original path follows as its own entry (staged or not)
    }
    return paths;
  }

  /** `ex` (`:(exclude)path` pathspecs) minus the paths an ignore rule already covers, which `git add` refuses (withoutIgnored). */
  async _addableExcludes(ex, gitOpts) {
    const paths = ex.map((s) => s.replace(/^:\(exclude\)/, ''));
    const keep = new Set(await withoutIgnored(paths, (args) => this._git(args, gitOpts)));
    return ex.filter((_, i) => keep.has(paths[i]));
  }

  /**
   * `_git` for a command that writes the index (add / rm --cached / commit). When git refuses
   * because a lock exists (`index.lock`, or `HEAD.lock` / the branch ref lock a commit takes) and
   * the lock is stale — a leftover from a killed git, not a live one — remove every stale lock,
   * record one run warning per lock, and retry once. Without this one leftover lock fails every
   * later staging and then the teardown commit, retaining the whole run.
   */
  async _gitIndexWrite(args, opts) {
    const res = await this._git(args, opts);
    if (res.ok || (this.abort.signal.aborted && !opts?.ignoreAbort)) return res;
    const cleared = await clearStaleGitLocks(opts?.cwd || this.projectDir);
    if (!cleared.length) return res;
    for (const lock of cleared) await this._recordRunWarning(staleGitLockNote(lock));
    return this._git(args, opts);
  }

  _tryGitEnv() { return tryProfileOf(this).gitEnv(); }

  /**
   * Run a git command in the project dir. Never throws; returns
   * { ok, code, stdout, stderr }. Honors the abort signal. Bounded by
   * `timeoutMs` (default HARNESS_GIT_TIMEOUT_MS): the commands issued here are
   * local (init/add/status/rev-parse/commit/diff --cached), and a git that does
   * not come back in that time is stuck, not working — it is SIGKILLed and
   * reported as `{ ok: false, stderr: 'git timed out' }`, which every caller
   * already handles as a failed git step. Without this bound a wedged git on
   * the stop/teardown path (which deliberately ignores the abort signal) held
   * the whole process, and under `npm test` the runner, until the CI job's
   * 30-minute limit killed it.
   * Repository-local hooks and config commands never run (git-guard.mjs, security G2), except the
   * project's hooks for `hooks: true` (the end-of-run commit), with every host credential stripped.
   */
  async _git(args, { cwd, ignoreAbort = false, timeoutMs = HARNESS_GIT_TIMEOUT_MS, hooks = false, env: extraEnv = null } = {}) {
    if (!gitAvailable()) return gitMissingResult();
    const stopped = () => !ignoreAbort && this.abort.signal.aborted;
    if (stopped()) return abortedGit();   // before the guard too: it asks git for the config
    const tryEnv = this._tryGitEnv();   // final review I2: a try's git runs none of the copy's hooks, under the guard
    // Security G2 (dev): the repository's config commands never run; the guard lists config over the try's env when there
    // is one (its no-hooks settings stay in force even for `hooks: true`), else over process.env.
    const base = tryEnv || process.env;
    let env;
    try {
      env = await guardedGitEnv(cwd || this.projectDir, hooks ? { hooks, env: stripHostCredentials(base) } : (tryEnv ? { env: tryEnv } : {}));
    } catch (err) { return { ok: false, code: -1, stdout: '', stderr: err.message }; }
    env = { ...env, ...(hooks ? {} : ENGLISH_GIT), ...extraEnv };   // e.g. GIT_INDEX_FILE for a throwaway index (slice-worktree.mjs)
    if (stopped()) return abortedGit();
    return new Promise((resolveP) => {
      let child;
      try {
        child = spawn('git', tryEnv ? tryProfileOf(this).gitArgs(args) : args, {
          cwd: cwd || this.projectDir,
          env,
          stdio: ['ignore', 'pipe', 'pipe'],
          // ignoreAbort: teardown commits run AFTER the run is aborted (stop/error);
          // binding the aborted signal here would kill them instantly and leave the
          // kept branch empty. Cleanup git must outlive the abort.
          signal: ignoreAbort ? undefined : this.abort.signal,
        });
      } catch (err) {
        resolveP({ ok: false, code: -1, stdout: '', stderr: err.message });
        return;
      }
      let stdout = '';
      let stderr = '';
      let settled = false;
      const done = (val) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolveP(val);
      };
      const timer = timeoutMs > 0
        ? setTimeout(() => {
          try { child.kill('SIGKILL'); } catch { /* already gone */ }
          // A grandchild (hook, alias, pager) that inherited the pipes would keep
          // them — and this process's event loop — open after git itself is dead.
          try { child.stdout?.destroy(); child.stderr?.destroy(); } catch { /* best effort */ }
          done({ ok: false, code: -1, stdout, stderr: stderr ? `git timed out: ${stderr}` : 'git timed out' });
        }, timeoutMs)
        : null;
      child.stdout?.on('data', (d) => (stdout += d.toString()));
      child.stderr?.on('data', (d) => (stderr += d.toString()));
      child.on('error', (err) => done({ ok: false, code: -1, stdout, stderr: stderr || err.message }));
      child.on('close', (code) => done(wholeAnswer({ ok: code === 0, code: code ?? -1, stdout, stderr })));
    });
  }

  /** Bulk-load every registry agent's .md body keyed by agent key (fallback layer
   *  for runners whose ctx has no node, e.g. the clarify pre-step; dispatched nodes
   *  prefer node.agentPrompt via phases.resolveAgentBody). Registry-driven: built-in
   *  AND user agents load from their own layer via meta.agentPath. */
  async _loadAgentPrompts() {
    const prompts = {};
    const registry = this.registry || loadAgentRegistry(this.agentsDir);
    for (const meta of Object.values(registry)) {
      if (!meta.agentPath) { prompts[meta.key] = ''; continue; }
      try {
        prompts[meta.key] = await readFile(meta.agentPath, 'utf8');
      } catch {
        prompts[meta.key] = ''; // missing agent file => empty body (fails safe)
        this._log('orchestrator', 'warn', `Agent prompt missing: ${rel(this.projectDir, meta.agentPath)}`);
      }
    }
    return prompts;
  }

  /** The most recent answerer (single-prompt flows that do not know the question id). */
  _lastAnsweredBy() {
    const all = [...this._answeredBy.values()];
    return all.length ? all[all.length - 1] : null;
  }

  async _writeClarifyAnswers(questions, answers) {
    // M1: clarify answers live ONLY in the clarify DB row (the authoritative store).
    // The dead FS clarify-answers.json (never read back; the single-round loop passes
    // prior answers in-memory) is gone. Enrich each answer with its question text so
    // the row + History UI render the full Q&A without a join.
    const byId = new Map(questions.map((q) => [q.id, q]));
    const enriched = answers.map((a) => ({
      id: a.id,
      question: byId.get(a.id)?.question || '',
      choice: a.choice,
    }));
    const by = this._lastAnsweredBy();
    await writeClarify(this.pipeline.id, { answers: { answers: enriched, ...(by ? { answeredBy: by } : {}) } });
    return enriched;
  }

  _deriveBaseName(promptText, title) {
    const fromTitle = title && title !== basename(this.pipeline?.dir || '') ? title : '';
    const source = fromTitle || firstLine(promptText) || 'feature';
    const base = slugify(source).slice(0, 40) || 'feature';
    // P3: every run without a project shares one store, so its plan and review names carry its own id. So does a workflow
    // test try: tries of one example run at once under one fixed title (two versions, a long name cut before "try N").
    return (this.workMode === 'none' || this._isTestTry()) && this.pipeline?.id ? `${base.slice(0, 31)}-${this.pipeline.id}` : base;
  }

  _checkAbort() {
    if (this.abort.signal.aborted || this.state.status === 'stopped') {
      throw abortError('stopped');
    }
  }

  _phase(phase, cycle, status, nodeId = null) {
    this.state.phase = phase;
    this.state.cycle = cycle;
    this._recordStep(phase, cycle, status, nodeId);
    this.state.updatedAt = new Date().toISOString();
    // No `phase` event: the v1 event vocabulary died with the v1 engine. The
    // state.phase/state.cycle SCALARS stay — they are harness-local (state
    // initialises phase:'idle', _recordCost falls back to them, and
    // test/run-harness-hooks pins the contract).
    this._emit('state', this.getState());
    // Persist on phase boundaries so history/audit stay fresh.
    this._persist();
  }

  _recordStep(phase, cycle, status, nodeId = null) {
    const key = cycle ? `${phase}#${cycle}` : phase;
    const now = new Date().toISOString();
    let step = this.state.steps.find((s) => s.key === key);
    if (!step) {
      step = { key, phase, cycle, status, startedAt: now, updatedAt: now, activeMs: 0, runningSince: null };
      // Attribute this phase's figures to a stepper node (clarify -> the plan
      // node) so the UI buckets it onto that cell. Totals are derived as Σ steps,
      // so labelling a step changes attribution only — it adds no ms/cost.
      if (nodeId) step.nodeId = nodeId;
      this.state.steps.push(step);
    } else {
      step.status = status;
      step.updatedAt = now;
      // Idempotent: a later marker (e.g. 'done') passes no nodeId and must not
      // clear the tag set at 'start'; never clobber an existing tag.
      if (nodeId && !step.nodeId) step.nodeId = nodeId;
    }
    if (status === 'start') {
      this._clockPauseAll();   // close out any prior running step
      this._clockResume(key);  // start this phase's active clock
    } else {
      this._clockPause(key);   // 'done' (or any terminal marker): finalize
    }
    // Keep the derived total in lockstep with the per-step figures (mirrors cost).
    this.state.totalActiveMs = sumStepActive(this.state.steps);
  }

  /** Start (resume) the active-time clock for a step key, idempotently. */
  _clockResume(key) {
    const step = this.state.steps.find((s) => s.key === key);
    if (step && step.runningSince == null) step.runningSince = Date.now();
  }

  /** Pause a step's clock, folding the elapsed run into activeMs. No-op if idle. */
  _clockPause(key) {
    const step = this.state.steps.find((s) => s.key === key);
    if (!step || step.runningSince == null) return;
    step.activeMs = (step.activeMs || 0) + Math.max(0, Date.now() - step.runningSince);
    step.runningSince = null;
  }

  /** Pause every running step (defensive: only one runs at a time normally). */
  _clockPauseAll() {
    for (const s of this.state.steps) {
      if (s.runningSince != null) this._clockPause(s.key);
    }
  }

  /** Keys of every step whose clock is currently running. v1's sequential path has
   *  at most one; a parallel step group and every v2 run have one per in-flight
   *  execution. */
  _runningStepKeys() {
    return this.state.steps.filter((s) => s.runningSince != null).map((s) => s.key);
  }

  /** Live total = finalized activeMs (sumStepActive) + the running tail. Test/diagnostic. */
  liveActiveMs() {
    const now = Date.now();
    let sum = 0;
    for (const s of this.state.steps) {
      sum += (s.activeMs || 0) + (s.runningSince != null ? Math.max(0, now - s.runningSince) : 0);
    }
    return sum;
  }

  /** Start (resume) the run clock, idempotently. */
  _runClockResume() {
    if (this.state.elapsedSince == null) this.state.elapsedSince = Date.now();
  }

  /** Park the run clock, folding the stretch it ran into elapsedMs. No-op when parked. */
  _runClockPause() {
    if (this.state.elapsedSince == null) return;
    this.state.elapsedMs += Math.max(0, Date.now() - this.state.elapsedSince);
    this.state.elapsedSince = null;
  }

  /** Live elapsed = folded elapsedMs + the running tail. Test/diagnostic, twin of liveActiveMs. */
  liveElapsedMs() {
    const since = this.state.elapsedSince;
    return this.state.elapsedMs + (since != null ? Math.max(0, Date.now() - since) : 0);
  }

  _setStatus(status) {
    this.state.status = status;
    if (status === 'done' || status === 'stopped' || status === 'error' || status === 'paused') {
      this._clockPauseAll();
      this.state.totalActiveMs = sumStepActive(this.state.steps);
      this._runClockPause();
    } else if (status === 'running' && this._asksWaiting === 0) {
      this._runClockResume();
    }
    this.state.updatedAt = new Date().toISOString();
    this._emit('state', this.getState());
  }

  /** Public, non-blocking: append a user direction to the pipeline dir, index
   *  the inbox, and log `direction:posted`. Never touches pendingQuestion/_askTail —
   *  a question blocks the run and freezes clocks; a direction must not. */
  async direct(text, source = 'ui') {
    if (!this.pipeline?.dir) throw new Error('direct(): the run has no pipeline dir yet');
    // THE SETTLE WINDOW. postDirection gates on the DB row, but a terminal run
    // sets its in-memory status first and only persists after _finalizeDirections
    // has already run: for that whole window the row still reads `running`, the
    // route said 201, and the record landed in directions.ndjson where nothing
    // would ever read it — the done summary was computed before it arrived, so
    // `pending` came back empty and chat, CLI and the audit all reported nothing.
    // A write nobody reads and nobody is told about is worse than a refusal, and
    // the caller already knows how to render this error (RUN_FINISHED).
    if (DIRECTIONS_CLOSED.has(String(this.state?.status || ''))) {
      const e = new Error('run is finished; a direction would never be read');
      e.code = 'RUN_FINISHED';
      throw e;
    }
    const rec = await appendDirection(this.pipeline.dir, { text, source });
    recordArtifact(this.pipeline.id, DIRECTIONS_KIND, DIRECTIONS_FILE);
    this._log('directions', 'info', `direction:posted ${rec.id} (${rec.source}): ${rec.text}`);
    // On a PAUSED run the orchestrator's finally has already closed the log writer,
    // and push() is a documented no-op after close — so that line went nowhere and
    // History showed the direction being APPLIED after the resume with no record of
    // it ever having been posted. The audit is the ledger that still accepts one.
    // (The `_log` above is kept regardless: it also EMITS, which is what a watching
    // UI sees.)
    if (this.logWriter?.isClosed?.()) {
      await appendAudit(this.pipeline.dir, `Direction **${rec.id}** posted (${rec.source}): ${rec.text}`);
    }
    return rec;
  }

  /** The done-summary numbers, computed from the file (the file is the ledger). */
  /** Summarise the direction inbox at the END of a run, for every terminal
   *  outcome — not just `done`.
   *
   *  A direction is accepted for a PAUSED run because resume replays the inbox;
   *  if that run is then stopped, or errors, or is simply never resumed, nobody
   *  reads it. Computing this only on the done paths meant renderDone (chat),
   *  formatRunSummary (CLI) and the audit line all reported nothing, so the one
   *  user who needs telling — the one who posted the direction — was not told.
   *  Best-effort: a summary must never be what fails a finished run. */
  async _finalizeDirections() {
    try {
      this.state.directions = await this._directionsSummary();
      const pending = this.state.directions?.pending || [];
      if (pending.length) {
        await appendAudit(this.pipeline.dir, `Pipeline finished with **${pending.length}** direction(s) never applied: `
          + pending.map((d) => `${d.id} "${d.text}"`).join('; ') + '.');
      }
    } catch { /* never block a terminal transition on the inbox */ }
  }

  async _directionsSummary() {
    const parsed = await readDirections(this.pipeline.dir);
    const pending = pendingDirections(parsed);
    return { posted: parsed.directions.length, applied: parsed.directions.length - pending.length, pending: pending.map((d) => ({ id: d.id, text: d.text })) };
  }

  /** One warn line per attached file createPipeline could not copy: the run still starts, without it. */
  _logExtrasFailed(failed) {
    for (const f of failed || []) this._log('orchestrator', 'warn', `Could not copy the attached file "${f.path}" (${f.code}); the run starts without it.`);
  }

  _log(source, level, text, attr = null) {
    const evt = { source, level, text, ts: new Date().toISOString() };
    if (attr) {
      if (attr.nodeId != null) evt.nodeId = attr.nodeId;
      if (attr.executionId != null) evt.executionId = attr.executionId;   // v2 (§5.7 / §8 log filter)
      if (attr.stepIndex != null) evt.stepIndex = attr.stepIndex;
      if (attr.cycle != null) evt.cycle = attr.cycle;
      if (attr.sub) evt.sub = true;        // drives sub-agent web styling
      // Origin channel of the text: 'err' when it came from a subprocess's
      // stderr (agent CLI, git, graphify). Provenance, not severity — the level
      // says how bad it is, this says where it came from.
      if (attr.stream) evt.stream = attr.stream;
      // Session groups: the sid of a session's main-agent line (source 'session'), so the log can filter one session.
      if (typeof attr.session === 'string' && attr.session) evt.session = attr.session;
      // A Bash call's own description (#911 slice 3): the web log's Summaries mode shows it; `text` keeps the command.
      if (typeof attr.desc === 'string' && attr.desc) evt.desc = attr.desc;
      // The row's kind ('thinking': the model's reasoning); the web log renders it collapsed.
      if (typeof attr.kind === 'string' && attr.kind) evt.kind = attr.kind;
    }
    this._emit('log', evt);
    this.logWriter.push(evt); // persist the full stream (buffered; flushed on a timer)
  }

  /**
   * @param {string} kind
   * @param {string} path
   * @param {{nodeId?:string, executionId?:string, port?:string|null, cycle?:number|null}|null} [attr]
   *   v2 attribution (§5.7). Omitted keys are omitted from the event, so every
   *   2-arg v1 call emits the byte-identical `{kind, path}` payload it always did.
   */
  _artifact(kind, path, attr = null) {
    const evt = { kind, path };
    if (attr) {
      if (attr.nodeId != null) evt.nodeId = attr.nodeId;
      if (attr.executionId != null) evt.executionId = attr.executionId;
      if (attr.port != null) evt.port = attr.port;
      if (attr.cycle != null) evt.cycle = attr.cycle;
    }
    this._emit('artifact', evt);
    // PERSIST one log record too, so History — and any live run reloaded in the
    // browser — shows the same clickable artifact links the live view does.
    // Only `_log` pushes to the logWriter, so live-log.ndjson carried no artifact
    // records at all and those panes rebuilt from records with no path/kind.
    //
    // Capped per (kind, execution, node) burst on the SAME threshold the
    // Artifacts tab collapses on: a folder sweep indexes one file per slide, and
    // persisting 43 lines would put back into History exactly the flood the live
    // view suppresses. Kinds nobody can open are skipped — a link to the run DIR
    // or to the deleted questions scratch file only ever 404s.
    if (isBrowsableKind(kind) && path && this.logWriter) {
      // ONE slot keyed by the burst reset its count whenever the key changed, so
      // two executions sweeping folders CONCURRENTLY (a workspace fan-out of an
      // extraFiles-declaring agent; _indexExtraFiles awaits between files, so they
      // interleave) flipped the key on every event and nothing was ever suppressed.
      // A Map counts each burst on its own. Bounded by the run's distinct
      // (kind, execution, node) triples, which is what a burst IS.
      const burst = `${kind}\u0000${attr?.executionId ?? ''}\u0000${attr?.nodeId ?? ''}`;
      if (!this._artifactLogRuns) this._artifactLogRuns = new Map();
      const n = (this._artifactLogRuns.get(burst) || 0) + 1;
      this._artifactLogRuns.set(burst, n);
      if (n <= BULK_ARTIFACT_THRESHOLD) {
        this.logWriter.push({
          source: 'artifact', level: 'artifact', text: `${kind}: ${path}`,
          ts: new Date().toISOString(), path, kind,
          ...(attr?.nodeId != null ? { nodeId: attr.nodeId } : {}),
          ...(attr?.executionId != null ? { executionId: attr.executionId } : {}),
          ...(attr?.cycle != null ? { cycle: attr.cycle } : {}),
        });
      }
    }
    // ALSO index FS markdown/extra paths so pipeline-delete can unlink the EXACT
    // files later, per-step attribution rides along (best-effort; never blocks a
    // run). Every kind with a durable on-disk relPath is recorded. Skipped:
    // 'pipeline' (the run DIR itself, no single file), 'clarify' (the Q&A lives in
    // the clarify table, not in a file this row could resolve) and 'questions' (a
    // scratch file the orchestrator deletes once the round is answered — the Q&A
    // lives in the step_questions table, so an index row would only ever 404).
    // The WS event above still carries all three kinds for the live view. plan/
    // review markdown live under <store>/<key>/{plans,reviews} (store-root-
    // relative); prompt/checklist/webui live in the pipeline dir (dir-relative).
    if (!this.pipeline || !path || kind === 'pipeline' || kind === 'clarify' || kind === 'questions') return;
    let relPath = null;
    const pdir = this.pipeline.dir;
    if (path.startsWith(pdir + sep)) {
      relPath = relative(pdir, path);                 // dir-relative (checklist, webui)
    } else {
      const root = this.isWorkspace
        ? workspaceStorePath(this.workspaceKey)
        : projectStorePath(this.workMode !== 'git' ? this.members[0].projectKey : projectKey(this.projectDir));
      if (path.startsWith(root + sep)) relPath = relative(root, path); // store-rel (plan/review)
    }
    // Indexed with '/' on every OS: the row is a store-layout key, not a native
    // path (pipeline-delete re-roots 'plans/…' / 'reviews/…' under the store),
    // so a Windows-native 'reviews\\x.md' would silently miss that re-rooting.
    if (relPath) {
      recordArtifact(this.pipeline.id, kind, relPath.split(sep).join('/'), {
        stepKey: attr?.executionId ?? null,
        nodeId: attr?.nodeId ?? null,
        cycle: attr?.cycle ?? null,
      });
    }
  }

  /**
   * Translate one agent event into pipeline state and 'log' events. Real spawns
   * deliver the normalized vocabulary (src/core/engines/events.mjs); a legacy
   * runner envelope (tests, tools) goes through the Claude normalizer first.
   */
  _onAgentEvent(role, e, attr = null) {
    if (!e) return;
    if (!isNormalized(e)) {
      const key = attr?.executionId ?? '(no execution)';
      let normalize = this._legacyNormalizers.get(key);
      if (!normalize) { normalize = createClaudeNormalizer(); this._legacyNormalizers.set(key, normalize); }
      for (const n of normalize(e)) this._onAgentEvent(role, n, attr);
      return;
    }
    if (this.telemetry) this.telemetry.observe(e, attr);
    switch (e.type) {
      // Sub-agent telemetry (feature-detected, gated by WORCA_SUBAGENT_HOOKS). A
      // surfaced PostToolUse:Agent hook_response carries, as the hook's echoed stdout,
      // the parent tool_use_id + tool_response telemetry; enrich the matching record's
      // columns, keyed by tool_use_id (the canonical key — never agent_id). A hook has
      // no human text and no cost.
      case 'hook': this._recordSubAgentTelemetry(e.raw); return;
      case 'session': this._onSessionEvent(role, e, attr); return;
      case 'stderr': this._onStderrEvent(role, e, attr); return;
      case 'log': this._onTextEvent(role, { parentId: null, text: e.text }, attr); return;
      case 'result': this._onResultEvent(role, e, attr); return;
      case 'subagent': this._onSubAgentEvent(e, attr); return;
      case 'text': this._onTextEvent(role, e, attr); return;
      case 'thinking': this._onThinkingEvent(role, e, attr); return;
      case 'tool': this._onToolEvent(role, e, attr); return;
      case 'toolResult': this._onToolResultEvent(role, e, attr); return;
      case 'retry': this._onRetryEvent(role, e, attr); return;
      case 'usage': this._onUsageEvent(e, attr); return;
      case 'limit': recordClaudeLimit(e); return;   // the usage rings' reading: nothing rendered, nothing logged
      case 'relayCost': this._onRelayCostEvent(e, attr); return;
      default: return;
    }
  }

    // Sub-agent attribution. A child (Task/Agent) event carries parent_tool_use_id
    // = the id of the parent's Task tool_use block; main-agent events carry null/
    // absent. parent_tool_use_id is a TOP-LEVEL stream-json field; the message-
    // nested read is defensive. On a string `raw`, both reads yield undefined.
  _sourceFor(role, parentId, attr) {
    if (parentId == null) return { source: role, logAttr: attr };
    let label = this._subAgentLabels.get(parentId);
    if (!label) {
      label = `sub-agent-${++this._subAgentFallbackSeq}`;
      this._subAgentLabels.set(parentId, label); // stamp so the ordinal stays stable for this id
    }
    // Preserve the step attribution (nodeId/stepIndex/cycle) carried by attr so a
    // sub-agent line stays pinned to the right pipeline step/cycle in the UI; just
    // add `sub`. {...null} === {}, so attr === null (the clarify pre-step) is safe.
    return { source: `${role} ▸ ${label}`, logAttr: { ...attr, sub: true } };
  }

  // The model's own reasoning: one debug row per block, full text, redacted like any other
  // model-quoted text. Never an answer/result text, so it bypasses _onTextEvent.
  _onThinkingEvent(role, e, attr) {
    const { source, logAttr } = this._sourceFor(role, e.parentId, attr);
    const a = { ...(logAttr || {}), kind: 'thinking' };
    if (e.redacted) { this._log(source, 'debug', '[reasoning redacted]', a); return; }
    let text = (e.text || '').trim();
    if (!text) return;
    text = redactSecrets(text);
    if (this.mcpLayer?.redact.length) text = createRedactor(this.mcpLayer.redact).text(text);
    this._log(source, 'debug', text, a);
  }

  // Pause/Resume: stamp the claude session id on the step that spawned it, and
  // persist eagerly — a later pause (or even a crash) must find it in the DB.
  // The session's init also surfaces the model (parity with worca's
  // `[init] model=<model>`).
  _onSessionEvent(role, e, attr) {
    const key = attr?.stepKey;
    const step = key ? this.state.steps.find((s) => s.key === key) : null;
    // The runner reports the session id on its own `session` event; the init
    // event's copy is for Ask Worca, which reads raw captures that lack it.
    // #1450: a step the [init] guard stopped keeps no session — its resume starts fresh.
    const initPaused = this.modelConfirm?.at === 'init' && this.modelConfirm.stepKey === key;
    if (!e.init && !initPaused && typeof e.sessionId === 'string' && step && step.sessionId !== e.sessionId) {
      step.sessionId = e.sessionId;
      this._persist();
    }
    if (!e.init) return;
    this._log(role, 'debug', `[init] model=${e.model || '?'}`, attr);
    // #1450 D-g: "Let Claude Code decide" is consent — a premium pick is said, never paused on.
    if (typeof e.modelNote === 'string' && e.modelNote) {
      this._log(role, 'info', e.modelNote, attr);
      if (this.pipeline?.dir) appendAudit(this.pipeline.dir, e.modelNote);
    }
    // §4.7: stamp the session's ACTUAL model on the step (mirrors the
    // sessionId stamp above) so the UI can resolve the "default" caption to
    // a concrete name. Display-only; sub-agent events never carry init.
    if (step && e.model && step.modelUsed !== e.model) {
      step.modelUsed = e.model;
      this._persist();
    }
    // §10: an init without an `mcpServers` list says nothing about the copies (never "absent").
    if (Array.isArray(e.mcpServers) && this.mcpLayer?.copies.length) this._recordMcpInit(e.mcpServers);
    // N2: the claude.ai connectors this account loads, so the Test a version dialog can name them (a try loads none).
    if (Array.isArray(e.mcpServers) && this.opts.workflowTest !== true) tryProfileOf(this).noteSeenServers(e.mcpServers);
  }

  // I1: a turn the CLI never closes with a `result` (pause, stop, a crash, a retried attempt) was
  // still billed. Keep the latest usage per top-level message id (the CLI repeats it on every content
  // block) until the step's `result` books the real figure; _execStep closes what is left.
  _onUsageEvent(e, attr) {
    if (e.phase !== 'message' || (e.parentId ?? null) !== null || !e.usage || !attr?.stepKey) return;
    this._noteOpenTurn(attr.stepKey, attr.model, { id: e.messageId ?? undefined, usage: e.usage, model: e.model });
  }

  // Agent stderr (`stream:'err'`), one framed line per event. Handled HERE,
  // beside the other envelope guards, because a stderr event carries no `raw`:
  // routing it through the cost block and the five lifecycle reducers below
  // only to have each no-op is noise. It is always main-stream (stderr has no
  // parent_tool_use_id), so the source is the plain role and `sub` is never set.
  //
  // Level is `warn`, not `error`: what actually lands here is mostly 429/529
  // retry text and subprocess chatter. Genuine failures arrive as a `result`
  // event with is_error on STDOUT — see the non-zero-exit path in
  // claude-runner.mjs — and are logged at `error` by the node failure handler.
  _onStderrEvent(role, e, attr) {
    const text = (e.text || '').trim();
    if (tryProfileOf(this).carried(role, text, attr)) return;
    if (text) this._log(role, 'warn', text, { ...attr, stream: 'err' });
  }

  // Capture actual spend before anything returns early. The runner tags the
  // terminal stream-json `result` with costUsd (Claude's total_cost_usd; 0 in
  // mock), a session total that _sessionCostDelta turns into this result's share
  // before any override sees it. Fall back to raw.total_cost_usd defensively. e.raw may be a string
  // (non-JSON line) — `.type` on it is just undefined, so this never throws.
  // `e.costUsd != null` keeps a genuine 0 (which `!= null` is true for).
  // A per-model cost override (config.mjs) wins over the CLI's own figure — so a
  // CLI that prices an on-prem/proxied model by name can't inflate the ledger.
  // With no override this is `rawCost` unchanged (default behavior preserved).
  //
  // Gated on `isResult` — NOT merely on attr.model. Every stream frame reaches
  // here, and only the terminal `result` carries cost; on the others rawCost is
  // NaN and falls through untouched today. A {free} override answers 0 for any
  // input, so resolving unconditionally would turn each of those into a real $0
  // and fire _recordCost — a full writeState + 'state' broadcast — per FRAME
  // instead of once per node. Looked up ONCE and shared with observeModelCost
  // below: modelCostConfig re-reads settings.json on every call.
  // §4.6 cost-reliability observation: only terminal result events of REAL
  // runs, only for the dispatched model (attr.model — the legacy role path
  // carries no attr and is skipped), and only env-routed models inside
  // observeModelCost. One warning per model per run; the observation itself
  // is derived state and must never fail the run.
  _onResultEvent(role, e, attr) {
    // A session member's result (session-host.mjs): its SessionHost booked the turn through _bookSessionTurn already.
    if (e.sessionBooked) {
      this._logResultText(role, e, attr);
      return;
    }
    const rawCost = this._sessionCostDelta(e, attr?.stepKey);
    const costCfg = attr?.model ? modelCostConfig(attr.model) : null;
    // A bridged node whose upstream reported what its calls cost (OpenRouter's
    // usage.cost, booked per execution id) records that figure: the CLI prices an
    // id it does not know at $0, and a pinned price is only an estimate of it.
    // Read before _recordBridgeCalls forgets the tag.
    const upstreamCost = attr?.executionId ? bridgeCostFor(attr.executionId) : null;
    const cliCost = costCfg ? resolveModelCost(attr.model, rawCost, e.usage, costCfg) : rawCost;
    const cost = upstreamCost
      ? upstreamCost.costUsd
      : e.relay ? this._relayedCost(e.relay, cliCost, attr) : cliCost;
    this._openTurns?.delete(attr?.stepKey);        // the result prices every turn it closes
    this._recordBridgeCalls(attr?.stepKey, attr?.executionId);
    // Booked here, so never again at _closeOpenTurns' flush: _recordBridgeCalls keeps a tag under which
    // no call was counted, and the call and cost maps evict apart (bridge/telemetry.mjs MAX_TAGS).
    if (upstreamCost) forgetBridgeTag(attr.executionId);
    if (Number.isFinite(cost)) this._recordCost(cost, attr?.stepKey);
    // An engine that reports no cost (Copilot, Cursor) would warn on every step; the run start says it once (_engineGate).
    // A per-Mtok model still warns on any engine: the user priced it, and a result with no usage goes unaccounted.
    else if (!this.claude.mock && (costCfg?.perMtok || getEngine(attr?.engine || this.claude.engine || 'claude').capabilities.cost !== false)) {
      // A {perMtok} model prices from tokens alone, so a result with no usage is
      // unpriceable (NaN) — say so plainly rather than blaming a missing cost field.
      this._log('orchestrator', 'warn', costCfg?.perMtok
        ? `model "${attr.model}" is priced per-Mtok but the result carried no token usage; this step's spend is unaccounted`
        : 'result event carried no cost estimate (total_cost_usd absent)', attr);
    }
    if (!this.claude.mock && attr?.model) {
      try {
        const verdict = observeModelCost(attr.model, Number.isFinite(cost) ? cost : null, e.relay ? relayUsageTotal(e.relay) : e.usage, costCfg);
        if (verdict === 'flagged' && !(this._costUnreliableWarned ||= new Set()).has(attr.model)) {
          this._costUnreliableWarned.add(attr.model);
          this._log('orchestrator', 'warn',
            `model "${attr.model}" reported no cost despite token usage (custom endpoint); USD budget enforcement cannot see this spend`, attr);
        }
      } catch { /* derived state — never fail the run over it */ }
    }
    this._logResultText(role, e, attr);
    // §10: a first-party 400 on an over-long MCP tool name fails the whole turn; name the
    // registry copies whose tools were never checked (no current Test), once per run.
    if (e.isError && !this._mcpNameWarned && this.mcpLayer?.copies.length) {
      const errText = [e.text, ...(Array.isArray(e.errors) ? e.errors : [])].filter((t) => typeof t === 'string').map((t) => t.slice(0, 4096)).join(' ');
      const untested = this.mcpLayer.copies.filter((c) => c.untested);
      if (untested.length && MCP_NAME_400_RE.test(errText)) {
        this._mcpNameWarned = true;
        const sets = [...new Set(untested.map((c) => c.setName))].join(', ');
        this._mcpChain(() => this._recordRunWarning(`${MCP_NAME_WARNING}; Test the servers in ${sets} (${untested.map((c) => c.name).join(', ')})`));
      }
    }
  }

  /** The cost a REMOTE result books (security evaluation 2026-10-21, E4): the sandbox writes the CLI's result frames,
   *  so its figure is a claim, and `relay` is what worca's own relay measured upstream since the previous result. The
   *  measure is booked, and a sandbox figure far from it is named in the run log. A model worca has no price for is
   *  booked at the fallback rate (relay-usage.mjs priceRelayUsage, audit 2.8), never at the sandbox's figure. */
  _relayedCost(relay, cliCost, attr) {
    let measured;
    try { measured = priceRelayUsage(relay, attr?.model || null); } catch { return cliCost; }
    if (measured.unpriced.length) { this._warnUnpriced(relay.messages, measured.unpriced, attr); return measured.costUsd; }
    const gap = Number.isFinite(cliCost) ? Math.abs(cliCost - measured.costUsd) : 0;
    if (gap > Math.max(0.01, 0.25 * Math.max(cliCost, measured.costUsd))) {
      this._log('orchestrator', 'warn', `the sandbox reported $${cliCost.toFixed(4)} for this call, the model relay measured $${measured.costUsd.toFixed(4)}` +
        ` (${relay.messages} model ${relay.messages === 1 ? 'reply' : 'replies'}); worca books the relay's figure`, attr);
    }
    return measured.costUsd;
  }

  /** A remote spawn ended with model calls no result covered (stopped mid-turn, or its sandbox printed no result):
   *  the relay measured them, so they are booked like a result's, and the step's open turns are not counted apart. */
  _onRelayCostEvent(e, attr) {
    let measured;
    try { measured = priceRelayUsage(e, attr?.model || null); } catch { return; }
    if (attr?.stepKey) this._openTurns?.delete(attr.stepKey);
    if (measured.unpriced.length) this._warnUnpriced(e.messages, measured.unpriced, attr);
    if (measured.costUsd > 0) this._recordCost(measured.costUsd, attr?.stepKey);
  }

  _warnUnpriced(messages, models, attr) {
    this._log('orchestrator', 'warn', `model relay: ${messages} model ${messages === 1 ? 'reply' : 'replies'} include a model worca has no price for (${models.join(', ')}); booked at the highest list rate. Give the model a price to book it exactly`, attr);
  }

  /** What a result's CLI cost adds to the step. A `cumulativeCost` figure (Claude Code) is the
   *  session's running total: a re-woken process repeats the earlier turns, and `--resume` (a question
   *  round, a pause) restores the session's cost into its first result. So the step keeps the last
   *  figure per session id (`sessionCosts`, in exec_meta so a resumed run starts from it) and books
   *  the difference. A figure below the kept one means the CLI restored less (a process killed before
   *  it saved its cost): nothing is booked and it becomes the baseline. Any other cost is the
   *  result's own, as is a cumulative one with no session id or no step row.
   *  The baseline is run-level (`_sessionBaseline`): a host session shared by several rows (session groups) books each
   *  dollar once. With one row per session id (every ungrouped run) it is that row's own last figure, as before. */
  _sessionCostDelta(e, stepKey) {
    const cost = e.costUsd != null ? Number(e.costUsd) : NaN;
    if (!e.cumulativeCost || !e.sessionId || !Number.isFinite(cost)) return cost;
    const key = stepKey
      || (this.state.cycle ? `${this.state.phase}#${this.state.cycle}` : this.state.phase);
    const step = this.state.steps.find((s) => s.key === key);
    if (!step) return cost;
    const seen = this._sessionBaseline(e.sessionId);
    (step.sessionCosts ||= {})[e.sessionId] = cost;
    this._sessionBaselines.set(e.sessionId, cost);
    return Math.max(0, cost - seen);
  }

  /** The last cumulative figure this run saw for a session id (consult V3). First use: the max over the rows'
   *  persisted `sessionCosts` (a resumed run rebuilds it from exec_meta), unless `seedSessionBaseline` set it. After
   *  that: the last figure seen, even a lower one ("restored less" becomes the baseline). */
  _sessionBaseline(sessionId) {
    const map = (this._sessionBaselines ||= new Map());
    if (!map.has(sessionId)) {
      let max = 0;
      for (const s of this.state.steps) {
        const v = Number(s.sessionCosts?.[sessionId]);
        if (Number.isFinite(v) && v > max) max = v;
      }
      map.set(sessionId, max);
    }
    return map.get(sessionId);
  }

  /** Session groups (Task 47): put one session's live snapshot in the run's resume point, which the next persist writes with
   *  the rows a booking changed. Only a point that already carries `sessionHosts` (built while the hosts run) takes it. */
  _saveSessionSnapshot(sid, snap) {
    const rp = this.state.resumePoint;
    if (!rp || typeof rp !== 'object' || !rp.sessionHosts || typeof rp.sessionHosts !== 'object') return;
    this.state.resumePoint = { ...rp, sessionHosts: { ...rp.sessionHosts, [sid]: snap } };
  }

  /** The SessionHost restore's baseline (Task 47, through `port.seedBaseline`): the trace's last `turn_end.cumulativeUsd`
   *  of the current epoch (C28), so a "restored less" baseline is the same figure before and after a restart (critique
   *  M-1). A non-finite figure is ignored; a seeded id never falls back to the row max. One exception (run 5's crash
   *  seam): a turn's booking persists the rows before its `turn_end` lands (an async append), so a row of session `sid`
   *  whose own BOOKED turn (`step.session.costSource` set) on this host is newer than `afterTurn` (the trace's last
   *  turn_end) holds the newer figure, and the newest such row wins. @returns {number|undefined} the figure seeded */
  seedSessionBaseline(sessionId, usd, { sid = null, afterTurn = null } = {}) {
    if (!Number.isFinite(usd)) return undefined;
    let seed = usd;
    if (sid && Number.isInteger(afterTurn)) {
      let newest = afterTurn;
      for (const s of this.state.steps) {
        const ref = s.session;
        if (!ref || ref.sid !== sid || ref.hostSessionId !== sessionId || ref.costSource == null) continue;
        const n = Number(/:(\d+)$/.exec(String(ref.turnId))?.[1]);
        const v = Number(s.sessionCosts?.[sessionId]);
        if (Number.isInteger(n) && n > newest && Number.isFinite(v)) { newest = n; seed = v; }
      }
    }
    (this._sessionBaselines ||= new Map()).set(sessionId, seed);
    return seed;
  }

  /** Sub-agent lifecycle: a spawn learns its label (for the child lines' "▸"
   *  tag) and, with a node in scope, records it; an ack, a finish or an error
   *  moves the record. The clarify pre-step (attr === null) carries no node, so
   *  its sub-agents are logged but not lifecycle-tracked. */
  _onSubAgentEvent(e, attr) {
    if (e.event === 'spawn') {
      if (!this._subAgentLabels.has(e.toolUseId)) {
        const desc = clip(e.label, SUBAGENT_LABEL_MAX);
        if (desc) this._subAgentLabels.set(e.toolUseId, desc); // empty desc left unset → fallback assigns sub-agent-N
      }
      if (attr) this._recordSubAgentSpawn(e, attr);
      return;
    }
    if (e.event === 'ack') { this._recordSubAgentAck(e); return; }
    this._recordSubAgentClose(e);
  }

  // Human-readable assistant text (if any). NO early return: a single
  // assistant turn can carry BOTH a text block and tool_use blocks — fall
  // through so each tool call is logged too. A text-only turn has no
  // tool_use/tool_result blocks, so the loops below are empty and its output
  // is identical to the pre-change path.
  _onTextEvent(role, e, attr) {
    if (e.delta) return; // the pipeline never asks for partial messages
    const { source, logAttr } = this._sourceFor(role, e.parentId, attr);
    const text = (e.text || '').trim();
    if (!text) return;
    this._log(source, 'info', text, logAttr);
    // The turn's answer so far, for _logResultText: the main agent's own text only.
    if (e.parentId == null && e.from !== 'user') {
      const key = answerKey(role, attr);
      const said = (this._answerTexts ||= new Map()).get(key) || [];
      this._answerTexts.set(key, [...said, text]);
    }
  }

  // A result's text, unless it only repeats what _onTextEvent already logged for this turn: Claude Code's result is
  // its last message, Codex / Gemini / Goose / Copilot / Cursor join the messages with '\n', OpenCode with a blank
  // line. A result with text no message showed (an error, a harness that reports the answer only there) is logged.
  _logResultText(role, e, attr) {
    const key = answerKey(role, attr);
    const said = this._answerTexts?.get(key) || [];
    this._answerTexts?.delete(key);   // the turn is over: a resumed turn starts again
    const text = (e.text || '').trim();
    if (!text) return;
    const same = (a) => sameText(a, text);
    if (said.length && (same(said.at(-1)) || same(said.join('\n')))) return;
    this._log(role, 'info', text, attr);
  }

  // Agent memory (memory-write-split design §4): pair every Write/Edit aimed at a memory directory
  // with its tool_result, main stream and sub-agent frames alike (same cwd, same dirs), so a write
  // the CLI refused — or that failed for any other reason — is reported at sync time instead of
  // vanishing. Never throws; never mutates run state.
  _onToolEvent(role, e, attr) {
    this._trackMemoryCalls(e.calls, attr);
    // Named-skill / MCP-tool usage for the Sub-agents dropdown pills (main agent
    // -> its step; sub-agent -> its record), and graphify CLI invocations (Bash
    // only: the graphify skill runs the CLI itself, so counting the Skill tool too
    // would double-count).
    this._recordSkills(e.calls, e.parentId, attr);
    this._recordGraphify(e.calls, e.parentId, attr);
    const { source, logAttr } = this._sourceFor(role, e.parentId, attr);
    for (const { text, desc, toolUseId } of describeToolUses(e.calls, this.projectDir)) {
      if (toolUseId) this._toolCallText.set(`${attr?.executionId ?? ''}\u0000${toolUseId}`, text);
      this._log(source, 'debug', `→ ${text}`, desc ? { ...(logAttr || {}), desc } : logAttr);
    }
  }

  // The CLI's silent API retries: without this line a call that keeps timing out
  // leaves the run log dead for as long as the retries last.
  _onRetryEvent(role, e, attr) {
    const { source, logAttr } = this._sourceFor(role, e.parentId, attr);
    this._log(source, 'warn', describeApiRetry(e), logAttr);
  }

  // Tool-result outcomes. Log-only: sub-agent lifecycle arrives as `subagent` events.
  _onToolResultEvent(role, e, attr) {
    this._trackMemoryResults(e.results, attr);
    const { source, logAttr } = this._sourceFor(role, e.parentId, attr);
    for (const line of describeToolResults(e.results, this._toolCallText, attr?.executionId ?? '')) {
      this._log(source, 'debug', `← ${line}`, logAttr);
    }
  }

  /** §10: run.json.mcpStatus and its warnings go through ONE chain: each step reads the manifest, decides
   *  and writes, and fan-out nodes emit `system/init` concurrently. A pause and the
   *  teardown drain and close it (a later event must not write behind a resume or recreate the
   *  removed run root). */
  _mcpChain(fn) {
    if (this._mcpClosed) return this._mcpTail || Promise.resolve();
    this._mcpTail = (this._mcpTail || Promise.resolve()).then(fn).catch(() => {});
    return this._mcpTail;
  }

  /** §10: one warning per registry copy and problem status per run; `pending` is a debug line. */
  _recordMcpInit(servers) {
    const status = new Map(servers.map((s) => [s?.name, s?.status]));
    const copies = this.mcpLayer.copies;
    this._mcpChain(async () => {
      const m = (await readRunManifest(this.runRoot)) || {};
      const cur = m.mcpStatus || {};
      const next = { ...cur };
      const warned = new Set(m.warnings || []);   // once per copy and status per run, flapping included
      const lines = [];
      for (const c of copies) {
        const st = status.get(c.name) ?? 'absent';
        if (st === 'pending') { this._log('mcp', 'debug', `${c.name}: MCP server still starting (pending)`); continue; }
        next[c.name] = st;
        const w = mcpStatusWarning(c.name, st, c.setName);
        if (w && !warned.has(w)) { warned.add(w); lines.push(w); }
      }
      await updateRunManifest(this.runRoot, { mcpStatus: next });
      for (const w of lines) await this._recordRunWarning(w);
    });
  }

  /**
   * Lifecycle spawn reducer: for a NEW main-stream Task/Agent spawn, push a
   * `running` sub-agent record (attributed to the step via `attr`), mirror it to
   * the sub_agents table, and emit a `spawn` delta. Idempotent per tool_use id
   * (a re-seen id is skipped). `attr` is required (the caller only invokes this
   * when a node is in scope).
   */
  _recordSubAgentSpawn(e, attr) {
    if (!e.toolUseId || this.state.subAgents.some((s) => s.id === e.toolUseId)) return; // idempotent
    const label = this._subAgentLabels.get(e.toolUseId) || clip(e.label, SUBAGENT_LABEL_MAX);
    const rec = {
      id: e.toolUseId,
      label: label || null,
      nodeId: attr.nodeId ?? null,
      uiPhase: attr.uiPhase ?? null,
      stepIndex: attr.stepIndex ?? null,
      cycle: attr.cycle ?? null,
      stepKey: attr.stepKey ?? null,
      status: 'running',
      startedAt: new Date().toISOString(),
      finishedAt: null,
      subagentType: e.subagentType ?? null,
      // C8: a session member's own dispatch (session-host.mjs) — the step row and the trace hold its cost, never this record.
      ...(typeof e.memberOf === 'string' && e.memberOf ? { memberOf: e.memberOf } : {}),
      // In-memory only (no column): lets _recordSubAgentTelemetry price this
      // child. A sub-agent runs on the PARENT node's endpoint, so the parent's
      // model is the right price — UNLESS the Task input names a model that
      // itself carries an explicit override, which then governs the child.
      // A bare alias ('haiku') with no catalog entry is not one, so it keeps
      // the parent's rather than silently reverting to the CLI's figure.
      model: subAgentCostModel(e.model, attr.model),
      // PERSISTED (sub_agents.run_model): the model this child actually ran on —
      // the alias its Task call named (the sub-agent model directive asks for an
      // explicit one on every call), else the parent node's model, which is what
      // a child with no `model` inherits. KNOWN GAP: an agent definition's own
      // `model:` frontmatter outranks an omitted param and is invisible in the
      // stream, so such a child records the parent's model. Deliberately NOT
      // `model` above: that one is the PRICING model, which can differ for an
      // explicit alias carrying its own catalog cost entry.
      runModel: (typeof e.model === 'string' && e.model.trim())
        ? e.model.trim()
        : (attr.model ?? null),
    };
    this.state.subAgents.push(rec);
    this._upsertSubAgent(rec);
    this._subAgentTransition('spawn', rec);
  }

  /**
   * A background sub-agent's launch ack (the `subagent` event `ack`: its
   * tool_result frame carries a top-level `tool_use_result` with
   * {isAsync:true, status:'async_launched'}). NOT a finish: the record stays
   * `running` until _recordSubAgentClose sees the task_notification.
   */
  _recordSubAgentAck(e) {
    const rec = this.state.subAgents.find((s) => s.id === e.toolUseId);
    if (!rec || rec.status !== 'running') return; // unknown id or already terminal
    // Launch ack — still running in the background; task_notification (or
    // the execution backstop) closes it. resolvedModel closes a spawn-time
    // gap: an agent definition's `model:` frontmatter is invisible in the
    // Task input, so a record with no runModel learns it here. Never
    // overwrites a spawn-set alias (the UI pill renders the value verbatim).
    if (rec.runModel == null && e.resolvedModel) {
      rec.runModel = e.resolvedModel;
      this._upsertSubAgent(rec);
      this._subAgentTransition('update', rec);
    }
  }

  /**
   * Lifecycle finish reducer, fed by `subagent` finish/error events. Two sources
   * produce them:
   * - a foreground sub-agent's tool_result (with the frame's tool_use_result
   *   telemetry: totalDurationMs, totalTokens, resolvedModel);
   * - a background sub-agent's system/task_notification, the one stop marker
   *   keyed by tool_use_id (probed on claude 2.1.251, 2026-08-31). Its
   *   usage.{duration_ms,total_tokens} is OPTIONAL: without it durationMs stays
   *   null and the UI's timestamp fallback is real wall time. A resumable agent
   *   may notify more than once; anything but status==='completed' closes as
   *   'error'.
   * Sets status and finishedAt ONLY while the record is still 'running' (a
   * late/duplicate result must not flip a terminal record back or re-emit),
   * mirrors to the table and emits a `finish` delta. No cost figure exists in
   * either source; costUsd stays hook-gated.
   */
  _recordSubAgentClose(e) {
    const rec = this.state.subAgents.find((s) => s.id === e.toolUseId);
    if (!rec || rec.status !== 'running') return; // unknown id or already terminal
    // Foreground completion telemetry — the same durationMs/tokens fields the
    // gated PostToolUse hook fills; tool_use_result carries no cost. With
    // WORCA_SUBAGENT_HOOKS on, _recordSubAgentTelemetry may re-write these
    // after the finish (it does not gate on status): last writer wins, and
    // both sources quote the same CLI figures — deliberate, not a race to fix.
    if (e.durationMs != null) rec.durationMs = e.durationMs;
    if (e.tokens != null) rec.tokens = e.tokens;
    if (rec.runModel == null && e.resolvedModel) rec.runModel = e.resolvedModel;
    rec.status = e.event === 'error' ? 'error' : 'finished';
    rec.finishedAt = new Date().toISOString();
    this._upsertSubAgent(rec);
    this._subAgentTransition('finish', rec);
  }

  /**
   * Record skills / MCP-tools used in one agent event. Routes by parent_tool_use_id:
   * a MAIN-agent turn (subId == null) attributes to its pipeline step (by stepKey);
   * a sub-agent turn (subId != null) attributes to the spawned record (id === subId).
   * Grows a deduped, capped `skills` array and emits a delta + persists ONLY when the
   * set actually changed. No-op when there is nothing to attribute to (e.g. the
   * clarify pre-step has no step; a child event seen before its spawn).
   */
  _recordSkills(calls, subId, attr) {
    const labels = extractSkillLabels(calls);
    if (!labels.length) return;
    if (subId == null) {
      const key = attr?.stepKey;
      const step = key ? this.state.steps.find((s) => s.key === key) : null;
      if (!step) return;
      const merged = mergeSkills(step.skills, labels);
      if (!merged) return;
      step.skills = merged;
      this._emit('stepskills', {
        stepKey: step.key,
        nodeId: step.nodeId ?? null,
        cycle: step.cycle ?? null,
        skills: merged,
        ts: new Date().toISOString(),
      });
      this._persist(); // mirrors _recordCost: per-step skills survive a reload
    } else {
      const rec = this.state.subAgents.find((s) => s.id === subId);
      if (!rec) return;
      const merged = mergeSkills(rec.skills, labels);
      if (!merged) return;
      rec.skills = merged;
      this._upsertSubAgent(rec);
      this._subAgentTransition('update', rec);
    }
  }

  /**
   * Count graphify CLI invocations (Bash only) in one agent event and add them to
   * the running total. Routes exactly like _recordSkills: a MAIN-agent turn
   * (subId == null) accrues onto its pipeline step (by stepKey) and emits a
   * `stepgraphify` delta; a sub-agent turn accrues onto the spawned record and
   * emits a `subagent` update. No-op when the event invoked graphify zero times or
   * there is nothing to attribute to (clarify pre-step; child seen before spawn).
   */
  _recordGraphify(calls, subId, attr) {
    const n = countGraphifyBashCalls(calls);
    if (!n) return;
    if (subId == null) {
      const key = attr?.stepKey;
      const step = key ? this.state.steps.find((s) => s.key === key) : null;
      if (!step) return;
      step.graphifyCount = (step.graphifyCount ?? 0) + n;
      this._emit('stepgraphify', {
        stepKey: step.key,
        nodeId: step.nodeId ?? null,
        cycle: step.cycle ?? null,
        graphifyCount: step.graphifyCount,
        ts: new Date().toISOString(),
      });
      this._persist(); // mirrors _recordSkills: survives a reload
    } else {
      const rec = this.state.subAgents.find((s) => s.id === subId);
      if (!rec) return;
      rec.graphifyCount = (rec.graphifyCount ?? 0) + n;
      this._upsertSubAgent(rec);
      this._subAgentTransition('update', rec);
    }
  }

  /** Best-effort mirror of a sub-agent record to the sub_agents table. Guarded
   *  exactly like _persist/_artifact: no pipeline → in-memory only (unit ctx). */
  _upsertSubAgent(rec) {
    if (!this.pipeline) return;
    try { upsertSubAgent(this.pipeline.id, rec); } catch { /* best-effort */ }
  }

  /** Emit a hybrid `subagent` delta. The full `state` snapshot remains the
   *  reconcile/late-join source of truth (it carries subAgents). */
  _subAgentTransition(transition, rec) {
    this._emit('subagent', {
      transition,
      id: rec.id,
      label: rec.label ?? null,
      nodeId: rec.nodeId ?? null,
      uiPhase: rec.uiPhase ?? null,
      stepKey: rec.stepKey ?? null,
      stepIndex: rec.stepIndex ?? null,
      cycle: rec.cycle ?? null,
      status: rec.status,
      ...(rec.durationMs != null ? { durationMs: rec.durationMs } : {}),
      ...(rec.tokens != null ? { tokens: rec.tokens } : {}),
      ...(rec.costUsd != null ? { costUsd: rec.costUsd } : {}),
      ...(Array.isArray(rec.skills) ? { skills: rec.skills } : {}),
      ...(rec.subagentType != null ? { subagentType: rec.subagentType } : {}),
      ...(rec.graphifyCount != null ? { graphifyCount: rec.graphifyCount } : {}),
      // The model pill's live feed: without this the Running view paints no pill
      // until the next full state snapshot replaces r.subAgents.
      ...(rec.runModel != null ? { runModel: rec.runModel } : {}),
      ts: new Date().toISOString(),
    });
  }

  /**
   * Telemetry enrichment from a surfaced PostToolUse:Agent hook-event. The CLI's
   * hook line is `{type:'system', subtype:'hook_response', hook_name:
   * 'PostToolUse:Agent', hook_event:'PostToolUse', stdout, output, …}`; the
   * PostToolUse payload is NOT on that envelope, it is the hook command's echoed
   * stdout (buildHookSettings runs `cat`). Reads the payload's tool_use_id +
   * tool_response.{totalDurationMs,totalTokens,usage} and fills the matching
   * sub-agent record's durationMs/tokens/costUsd (only those present), mirrors to
   * the table, and emits an `update` delta. No-op for hook_started/hook_progress,
   * a non-PostToolUse hook, non-JSON output, an unknown id, or a background
   * launch ack (task_notification closes those). Strictly additive — the
   * baseline lifecycle needs none of this.
   */
  _recordSubAgentTelemetry(raw) {
    if (raw?.subtype !== 'hook_response' || raw.hook_event !== 'PostToolUse') return;
    const out = typeof raw.stdout === 'string' && raw.stdout.trim() ? raw.stdout : raw.output;
    let payload;
    try { payload = JSON.parse(out); } catch { return; } // a hook that printed non-JSON is not telemetry
    const id = payload?.tool_use_id ?? null;
    if (!id) return;
    const rec = this.state.subAgents.find((s) => s.id === id);
    if (!rec) return;
    const tr = payload.tool_response;
    if (!tr || typeof tr !== 'object' || tr.isAsync === true || tr.status === 'async_launched') return;
    if (Number.isFinite(Number(tr.totalDurationMs))) rec.durationMs = Number(tr.totalDurationMs);
    if (Number.isFinite(Number(tr.totalTokens))) rec.tokens = Number(tr.totalTokens);
    const cost = tr.usage?.cost_usd ?? tr.usage?.total_cost_usd ?? tr.cost_usd;
    if (Number.isFinite(Number(cost))) {
      // Apply the same per-model cost override as the node result path, so a
      // sub-agent of a free/priced model doesn't display the CLI's fabricated
      // figure. rec.model is set at spawn (see subAgentCostModel); absent (e.g.
      // after a resume, which rebuilds records from the table) → the CLI value
      // stands. A {perMtok} model with unpriceable usage yields NaN — leave the
      // row's cost UNSET rather than write a made-up figure into the display.
      const resolved = rec.model ? resolveModelCost(rec.model, Number(cost), tr.usage) : Number(cost);
      if (Number.isFinite(resolved)) rec.costUsd = resolved;
    }
    this._upsertSubAgent(rec);
    this._subAgentTransition('update', rec);
  }

  /**
   * Attribute a dollar cost to the step currently executing and roll it into
   * the pipeline total. The active step is identified by the live (phase,cycle)
   * — the SAME key _recordStep uses — because a `result` event always arrives
   * between that phase's 'start' and 'done' markers. Records the figure even when
   * it is 0 (so mock runs DISPLAY a truthful $0.00 rather than a blank); only
   * NaN/negative are ignored. Multiple results on one step accumulate. Emits a
   * 'state' snapshot so a live UI updates, and persists so history (state.json)
   * carries the figure.
   * @param {number} costUsd
   */
  /**
   * Model bridge (model-bridge-design.md §7.2/§8.6): the premium-request-
   * initiating calls a node made through the bridge, read off the bridge's
   * per-execution counter when the node's terminal `result` arrives and
   * stamped on the step (`bridgeCalls`; `bridgeContinued` the tool-loop
   * continuations). Nothing for a non-bridged node, so the step shape is
   * unchanged there. Persisted through exec_meta (runs/run-record.mjs).
   */
  _recordBridgeCalls(stepKey, executionId) {
    if (!executionId) return;
    const calls = bridgeCallsFor(executionId);
    if (!calls.initiated && !calls.continued) return;
    forgetBridgeTag(executionId);
    const key = stepKey
      || (this.state.cycle ? `${this.state.phase}#${this.state.cycle}` : this.state.phase);
    const step = this.state.steps.find((s) => s.key === key);
    if (!step) return;
    step.bridgeCalls = (step.bridgeCalls || 0) + calls.initiated;
    step.bridgeContinued = (step.bridgeContinued || 0) + calls.continued;
    // OpenRouter `:free` calls (continuations too): what the step spent of the day's allowance.
    if (calls.free) step.bridgeFreeCalls = (step.bridgeFreeCalls || 0) + calls.free;
    this.state.updatedAt = new Date().toISOString();
    this._emit('state', this.getState());
    this._persist();
  }

  /** Book `costUsd` on step `stepKey` (and the run total + spend ledger). `aux` names a worca-owned
   *  AI call (Away mode review, Auto workflow, run title): its share is ALSO tallied in
   *  step.auxCosts[aux] — at the SAME roundUsd grain as step.costUsd, so Σ aux never exceeds the
   *  step (I3) — so every surface can show it apart from, never instead of, the step cost.
   *  A key that names no step falls back to the preflight bookend (logged once): dropping it would
   *  leave the ledger above the run total. */
  _recordCost(costUsd, stepKey = null, { aux = null } = {}) {
    if (!Number.isFinite(costUsd) || costUsd < 0) return;
    const key = stepKey
      || (this.state.cycle ? `${this.state.phase}#${this.state.cycle}` : this.state.phase);
    if (this._rowHandedOff()) {
      // A paused harness whose row a resumed run now owns (a late run title): the call was billed,
      // so the ledger keeps it, but this stale state is never written over that run, broadcast as
      // its state, or logged into its run log. The resumed run's total never saw this call.
      if (costUsd > 0 && this.pipeline?.id) {
        try { recordCostDelta({ pipelineId: this.pipeline.id, stepKey: key, amountUsd: costUsd }); } catch { /* best-effort */ }
      }
      return;
    }
    const step = this._costStep(key);
    if (step) {
      step.costUsd = roundUsd((step.costUsd || 0) + costUsd);
      if (aux) {
        const b = ((step.auxCosts ||= {})[aux] ||= { usd: 0, calls: 0 });
        b.usd = roundUsd(b.usd + costUsd); b.calls += 1;
      }
    } else if (costUsd > 0 && !this._costNoRowLogged) {
      // No step rows at all (before the preflight bookend): the ledger below still sees it, the total cannot.
      this._costNoRowLogged = true;
      this._log('orchestrator', 'warn', `cost for "${key}" has no step row yet; it is in the spend ledger but not in this run's total`);
    }
    // Derive the pipeline total from the per-step figures so it ALWAYS equals
    // their sum. Keeping a separate running total and rounding it on every add
    // drifts from Σ steps (e.g. 0.00005 + 0.00015 gave total 0.0003 vs Σ 0.0002).
    this.state.totalCostUsd = sumStepCosts(this.state.steps);
    // Append-only spend ledger (windowed budget accounting). Best-effort:
    // accounting must never kill a run; ledger and state share the same DB,
    // so failures co-occur with the _persist catch below anyway.
    if (costUsd > 0 && this.pipeline?.id) {
      try { recordCostDelta({ pipelineId: this.pipeline.id, stepKey: step?.key ?? key, amountUsd: costUsd }); }
      catch (err) { this._log('orchestrator', 'warn', `cost ledger write failed: ${err?.message || err}`); }
    }
    this.state.updatedAt = new Date().toISOString();
    this._emit('state', this.getState());
    this._persist();
  }

  /** The step a cost books on: `key`, else the preflight bookend, else the first row (null when
   *  there are no rows yet). Logs the fallback once per harness. */
  _costStep(key) {
    const hit = this.state.steps.find((s) => s.key === key);
    if (hit) return hit;
    const fb = this.state.steps.find((s) => s.key === 'x:preflight:1') || this.state.steps[0] || null;
    if (fb && !this._costFallbackLogged) {
      this._costFallbackLogged = true;
      this._log('orchestrator', 'warn', `cost for "${key}" has no step row; booked on ${fb.key}`);
    }
    return fb;
  }

  /** One session record (session-host.mjs, through the port): mirror the summary into state (C6), announce it as a
   *  `sessionHost` event, audit it (a reconcile mismatch once per session), and persist where a pause or a crash must
   *  find it — `member_bound` included, so a pause in an epoch's FIRST turn keeps the host id (C43). */
  _onSessionRecord(sid, rec, summary) {
    if (typeof sid !== 'string' || !rec || typeof rec !== 'object') return;   // append() gives null when it could not write
    (this.state.sessionHosts ||= {})[sid] = summary;
    const ev = sessionHostEvent(rec, summary);
    if (ev) this._emit('sessionHost', ev);
    const line = sessionAuditLine(rec, summary);
    if (line && rec.kind === 'reconcile') {
      const seen = (this._sessionMismatchAudited ||= new Set());
      if (!seen.has(sid)) { seen.add(sid); this._sessionAudit(line); }
    } else if (line) this._sessionAudit(line);
    if (SESSION_PERSIST_KINDS.has(rec.kind)) this._persist();
    // One conversation has no main agent (Task 65): its turns are the steps' own, so they write no `host` record.
    if (this.telemetry && summary?.mode !== 'shared') this._hostTelemetry(sid, rec);
  }

  /** Labs run telemetry (Task 63): one `host` record per booked host turn. A turn's step comes from its `dispatch`, the
   *  main agent's tokens and time from its `turn_end`, its cost and the step's share from its first `cost` record (written
   *  after `turn_end`; a cut turn's comes later, carried by the next turn or booked as an estimate: `cut: true`). A turn
   *  whose `turn_end` this harness did not see (cut before a pause or a crash) writes none. `pause` and `close` both end
   *  the session's host in this harness (a resume builds a new one), so both forget its open turns. Only while the
   *  recorder exists: a run without the flag keeps no map. */
  _hostTelemetry(sid, rec) {
    const turns = (this._hostTurns ||= new Map());
    if (rec.kind === 'close' || rec.kind === 'pause') {
      for (const k of [...turns.keys()]) if (k.startsWith(`t:${sid}:`)) turns.delete(k);
      return;
    }
    const id = typeof rec.turnId === 'string' ? rec.turnId : null;
    if (!id) return;
    if (rec.kind === 'dispatch') turns.set(id, { step: rec.executionId ?? null });
    else if (rec.kind === 'turn_end' && turns.has(id)) Object.assign(turns.get(id), { usage: rec.hostUsage || {}, durationMs: rec.durationMs ?? null, ended: true });
    else if (rec.kind === 'cost' && turns.get(id)?.ended) {
      const t = turns.get(id);
      turns.delete(id);
      const known = (v) => typeof v === 'number' && Number.isFinite(v);
      const costUsd = known(rec.memberUsd) || known(rec.hostOverheadUsd)
        ? Math.round(((known(rec.memberUsd) ? rec.memberUsd : 0) + (known(rec.hostOverheadUsd) ? rec.hostOverheadUsd : 0)) * 1e9) / 1e9 : null;
      this.telemetry.host({ step: t.step, sid, turn: Number(id.split(':').pop()) || null, in: t.usage.in, cr: t.usage.cr, cw: t.usage.cw, out: t.usage.out,
        costUsd, memberUsd: known(rec.memberUsd) ? rec.memberUsd : null, durationMs: t.durationMs, cut: !!(rec.carriedBy || rec.cut) });
    }
  }

  _sessionAudit(line) {
    if (this.pipeline?.dir) appendAudit(this.pipeline.dir, line);
  }

  /** C7: the member row's reference into its session (a partial one at bind, the full one after booking). The member's own
   *  sub_agents record says `memberOf` and carries no price: the step row and the trace hold its cost (C8). */
  _stampSessionRow(stepKey, ref) {
    const step = this.state.steps.find((s) => s.key === stepKey);
    if (!step || !ref || typeof ref !== 'object') return;
    step.session = { sid: ref.sid ?? null, hostEpoch: ref.hostEpoch ?? null, hostSessionId: ref.hostSessionId ?? null, turnId: ref.turnId ?? null,
      dispatchId: ref.dispatchId ?? null, attempt: ref.attempt ?? null, memberAgentId: ref.memberAgentId ?? null,
      memberTranscriptId: ref.memberTranscriptId ?? null, costSource: ref.costSource ?? null };
    const sub = ref.memberAgentId ? this.state.subAgents.find((s) => s.id === ref.memberAgentId) : null;
    if (sub) {
      sub.memberOf = ref.sid ?? null;
      delete sub.costUsd;
      delete sub.tokens;
      this._upsertSubAgent(sub);
    }
    this._emit('state', this.getState());
    this._persist();
  }

  /** C39: a member waiting for its session's host says "queued" until it starts or is cancelled. */
  _onSessionQueue(executionId, queued) {
    const step = this.state.steps.find((s) => s.key === executionId);
    if (!step) return;
    if (queued) step.queued = true;
    else delete step.queued;
    this._emit('state', this.getState());
  }

  /** The harness side of a session's SessionHost (session groups, Task 39's port; session-host.mjs). */
  _sessionPort() {
    return {
      runId: this.pipeline?.id ?? null,
      pipelineDir: this.pipeline?.dir ?? null,
      engine: this.claude.engine || 'claude',
      mock: mockEnabled({ mock: this.claude.mock }),
      bookTurn: (b) => this._bookSessionTurn(b),
      onRecord: (sid, rec, summary) => this._onSessionRecord(sid, rec, summary),
      stampRow: (stepKey, ref) => this._stampSessionRow(stepKey, ref),
      remainingBudgetUsd: (q) => this._remainingPipelineBudgetUsd(q),
      checkCostLimits: () => this._checkCostLimits(),
      seedBaseline: (hostSessionId, usd, o) => this.seedSessionBaseline(hostSessionId, usd, o),
      // C34: what a bridged member's upstream reported for this execution so far (null: none), which a booking takes first.
      bridgeUsd: (executionId) => bridgeCostFor(executionId)?.costUsd ?? null,
      // Task 47: a booking's host snapshot joins the resume point the next persist writes with the rows (the trace lags both).
      saveSnapshot: (sid, snap) => this._saveSessionSnapshot(sid, snap),
      onQueue: (executionId, queued) => this._onSessionQueue(executionId, queued),
      log: (level, text, attr) => this._log('session', level, text, attr),
    };
  }

  /**
   * Book one session turn (spec §6.3; C9, C22, C24, C33, C34): every dollar it reports lands on exactly one row, once.
   * Order: a never-restored cut's estimate (and nothing else); else Δ from the run-level cumulative baseline (Task 34),
   * the bridge's upstream figure, the carried spend of a cut turn (to the CUT step's row), the split at the CLI's list
   * rates, each part's cost override, the bookings (the step's share, the main agent's overhead as aux `session` — even
   * at $0, so `calls` counts hand-offs), and the checks, which never change a booking. A `shared` turn (Task 65: one
   * conversation, no main agent) books no hand-off, its `memberUsage` is the result's own (it prices a cost override, as
   * `_onResultEvent` prices an ungrouped step's, and is no estimate to check Δ against), and an engine whose result is
   * the turn's own cost (no running total: Codex, OpenCode) hands over `turnUsd`, which is the turn's Δ as it is.
   * @returns {{ deltaUsd, memberUsd, hostOverheadUsd, costSource, hostPriced, overridden, carried: {usd, parts}|null, reconcile }}
   */
  _bookSessionTurn(b) {
    // A session off the run's harness books on its own (SessionHost stamps `engine` only then).
    const engineCost = engineReportsCost(b.engine || this.claude.engine);
    const booking = (over) => ({ deltaUsd: null, memberUsd: null, hostOverheadUsd: null, costSource: 'none', hostPriced: false, overridden: false,
      carried: null, reconcile: { ok: true, checks: [] }, ...over });
    if (Number.isFinite(b.cutEstimateUsd)) {                       // C9: a cut the harness will never restore
      this._openTurns?.delete(b.stepKey);
      // C24: an engine without cost books nothing, never $0 — judged on the engine the cut was spent on (an engine switch).
      if (!(b.cutEngine ? engineReportsCost(b.cutEngine) : engineCost)) return booking({});
      this._recordCost(b.cutEstimateUsd, b.stepKey);
      return booking({ memberUsd: b.cutEstimateUsd, costSource: 'estimate' });
    }
    const delta = Object.hasOwn(b, 'turnUsd') ? (Number.isFinite(b.turnUsd) ? b.turnUsd : NaN)
      : this._sessionCostDelta({ costUsd: b.cumulativeUsd, cumulativeCost: true, sessionId: b.hostSessionId }, b.stepKey);
    // C34 / critique M-15: the member's modelEnv is tagged with its executionId; booked here, never again at the flush.
    const bridge = bridgeCostFor(b.stepKey);
    const bridgeUsd = bridge && Number.isFinite(bridge.costUsd) ? bridge.costUsd : NaN;
    if (Number.isFinite(bridgeUsd)) { this._recordBridgeCalls(b.stepKey, b.stepKey); forgetBridgeTag(b.stepKey); }
    let deltaUsd = delta;
    let carried = null;
    let overridden = false;
    if (b.carried && Number.isFinite(delta)) {                      // no Δ, nothing to split: the cut stays pending (session-host.mjs)
      // C9: each cut turn, oldest first, takes back its spend at the CLI's LIST rates, as Δ itself is priced (correction 5);
      // its row then books that share at the cut's own rates: its estimate at the operator's rates (cutUsd) over its list
      // price (cutListUsd). A {free} cut books $0, and the current step never pays the cut member's list spend.
      const shares = [];
      for (const p of Array.isArray(b.carried.parts) && b.carried.parts.length ? b.carried.parts : [b.carried]) {
        const listUsd = Number.isFinite(p.cutListUsd) ? p.cutListUsd : p.cutUsd;
        const { carriedUsd, restUsd } = splitCarried({ deltaUsd, cutUsd: listUsd });
        deltaUsd = restUsd;
        const usd = listUsd > 0 && Number.isFinite(p.cutUsd) ? carriedUsd * (p.cutUsd / listUsd) : carriedUsd;
        // A share of $0 (a short Δ) books nothing: a blank row stays blank (C24). A {free} cut's share is a real $0.
        if (carriedUsd > 0) this._recordCost(usd, p.executionId);
        // The override is the CUT record's (C9: the record with an override says so), not this turn's.
        shares.push({ turnId: p.turnId ?? null, executionId: p.executionId ?? null, usd, overridden: usd !== carriedUsd });
      }
      carried = { usd: shares.reduce((a, s) => a + s.usd, 0), parts: shares };
    }
    // One conversation has no main agent (Task 65): no host share is split off, repriced, booked or counted.
    const shared = b.shared === true;
    const host = shared ? { usage: null, model: null } : { usage: b.hostUsage, model: b.hostModel };
    const split = splitTurnCost({ deltaUsd, bridgeUsd, hostUsage: host.usage, hostModel: host.model, memberUsage: shared ? null : b.memberUsage, memberModel: b.memberModel,
      investigators: b.investigators, hookUsd: b.hookUsd, engineCost, ratesFor: listCostRates });
    let { memberUsd, hostOverheadUsd } = split;
    // Each part at its own model's override (as _onResultEvent re-prices an ungrouped turn); an upstream bridge figure wins.
    if (split.costSource !== 'bridge' && split.costSource !== 'none') {
      const reprice = (model, usd, usage, warnWhat) => {
        const cfg = model ? modelCostConfig(model) : null;
        if (!cfg || !Number.isFinite(usd)) return usd;
        overridden = true;
        const v = resolveModelCost(model, usd, apiUsage(usage), cfg);
        if (!Number.isFinite(v)) this._log('orchestrator', 'warn', `model "${model}" is priced per-Mtok but the turn carried no token usage; ${warnWhat} is unaccounted`, { executionId: b.stepKey });
        return v;
      };
      memberUsd = reprice(b.memberModel, memberUsd, b.memberUsage, 'this step\'s share');
      hostOverheadUsd = reprice(host.model, hostOverheadUsd, host.usage, 'the session hand-off');
    }
    // One conversation's turn whose share nothing could price (an override with no usage) is unknown, not a $0 hand-off.
    if (shared && !Number.isFinite(memberUsd)) hostOverheadUsd = NaN;
    if (Number.isFinite(memberUsd)) this._recordCost(memberUsd, b.stepKey);
    if (Number.isFinite(hostOverheadUsd) && !shared) this._recordCost(hostOverheadUsd, b.stepKey, { aux: 'session' });
    this._openTurns?.delete(b.stepKey);                            // the booking prices every turn it closes (as a result does)
    const reconcile = reconcileTurn({ memberUsd: split.memberUsd, hookUsd: b.hookUsd, estimateUsd: split.estimateUsd, costSource: split.costSource });
    return booking({ deltaUsd: Number.isFinite(delta) ? delta : null, memberUsd: Number.isFinite(memberUsd) ? memberUsd : null,
      hostOverheadUsd: Number.isFinite(hostOverheadUsd) ? hostOverheadUsd : null, costSource: split.costSource, hostPriced: split.hostPriced,
      overridden, carried, reconcile });
  }

  /** A worca AI call that ended before a priced `result` frame: count it on its step and keep its
   *  LOWER BOUND apart — never costUsd, the total, the ledger or a cap (I4). `floorUsd` is the
   *  list-price floor of what it streamed (≥ 0; a {free} model gives 0), or null/undefined when the
   *  model has no list price (counted, not priced). */
  _recordAuxStopped(stepKey, kind, floorUsd) {
    if (this._rowHandedOff()) return;      // a lower bound is display-only: nothing to keep for a row this harness no longer owns
    const step = this._costStep(stepKey);
    if (!step) return;
    const b = ((step.auxCosts ||= {})[kind] ||= { usd: 0, calls: 0 });
    b.stopped = (b.stopped || 0) + 1;
    if (Number.isFinite(floorUsd) && floorUsd >= 0) b.floorUsd = (b.floorUsd || 0) + floorUsd;
    this.state.updatedAt = new Date().toISOString();
    this._emit('state', this.getState());
    this._persist();
  }

  /** Remember one streamed top-level assistant message of step `stepKey` until a `result` prices it. */
  _noteOpenTurn(stepKey, model, message) {
    const open = (this._openTurns ||= new Map());
    let t = open.get(stepKey);
    if (!t) open.set(stepKey, (t = { model: model || null, msgModel: null, perMsg: new Map() }));
    t.perMsg.set(message.id ?? `n${t.perMsg.size}`, message.usage);
    // The model the CLI's own message names: the floor's price when the node has no configured model
    // (the CLI's default). The last non-empty one wins.
    if (typeof message.model === 'string' && message.model) t.msgModel = message.model;
  }

  /** Step `stepKey` ended (paused, stopped, failed, retried) with turns no `result` priced.
   *  A BRIDGED node first: the requests its upstream already answered were priced by the upstream
   *  itself (OpenRouter's usage.cost, booked by the bridge under the execution id — the step key of
   *  a v2 row). That figure is real spend, never a floor: it is booked exactly as the result path
   *  books it (_onAgentEvent: the upstream wins over the CLI and over a pin), the request counters
   *  are folded, and the tag is forgotten so a --resume'd spawn starts from zero. Turns the upstream
   *  priced are NOT counted again below. Every other node: count the turns on the step with their
   *  tokens and a list-price LOWER BOUND apart (I4) — never costUsd, the total, the ledger or a cap.
   *  Input/cache tokens are exact at message start, output is a placeholder ≤ the final count.
   *  `step.stoppedTurns = { turns, tokens, floorUsd }`; floorUsd stays null while no closed turn had
   *  a list price ({free} → 0). The caller (_execStep) emits and persists; the bridged branch books
   *  through _recordCost, which persists itself. */
  _closeOpenTurns(stepKey) {
    this._answerTexts?.delete(stepKey);   // a turn no result closed: its answers never meet a result (stepKey is the execution id)
    const t = this._openTurns?.get(stepKey);
    this._openTurns?.delete(stepKey);
    const step = this.state.steps.find((s) => s.key === stepKey);
    if (!step) return;
    const up = bridgeCostFor(stepKey);
    this._recordBridgeCalls(stepKey, stepKey);
    forgetBridgeTag(stepKey);
    if (up && Number.isFinite(up.costUsd)) { this._recordCost(up.costUsd, stepKey); return; }
    if (!t || !t.perMsg.size) return;
    const u = { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 };
    for (const m of t.perMsg.values()) for (const k of Object.keys(u)) u[k] += Number(m?.[k]) || 0;
    let floor = null;
    // The node's configured model wins; with none (the CLI's default), the model its messages named.
    try { const rates = liveCostRates(t.model || t.msgModel); floor = rates ? estimateCost(u, rates) : null; } catch { floor = null; }
    const b = (step.stoppedTurns ||= { turns: 0, tokens: 0, floorUsd: null });
    b.turns += t.perMsg.size;
    b.tokens += u.input_tokens + u.output_tokens;
    if (Number.isFinite(floor)) b.floorUsd = (b.floorUsd || 0) + floor;
  }

  _emit(event, payload) {
    if (event === 'state' && this.telemetry) this.telemetry.stateEmitted(payload);
    try {
      this.emit(event, payload);
    } catch {
      /* never let a listener crash the state machine */
    }
  }

  /**
   * Options for the title-generation spawn. The title call is the one claude
   * process a RUN starts outside runOpts, so it must mirror the run's claude
   * policy (bin, mock, env scrub) rather than inherit runClaude's PATH/env
   * defaults — a run built with claude:{mock:true} spawned the developer's REAL
   * binary 157x per `npm test` until 2026-08-30. Exposed as a method so the
   * plumbing is unit-testable (ESM imports cannot be spied).
   */
  async _titleGenOpts() {
    // The title job (model-jobs.mjs `title`) resolved for this run on the helper engine: its slot, the Quick role (team
    // roles too), the run's model when the helper runs on the run's engine, Worca's Quick default; a refusal spawns
    // nothing (generateTitle reports it through onError: one warn line). On Claude a non-empty WORCA_TITLE_MODEL is the
    // explicit pick (title.mjs resolveTitleModel: the operator escape hatch, verbatim, no catalog check).
    const fromEnv = this._helperEngine() === 'claude' && typeof process.env.WORCA_TITLE_MODEL === 'string' ? process.env.WORCA_TITLE_MODEL.trim() : '';
    const pick = await this._jobModel('title', { withRunModel: true, ...(fromEnv ? { explicit: { model: fromEnv } } : {}) });
    return {
      // §2.1 row 3: fire-and-forget title generation was the one remaining worca-cc
      // process started inside the user's LIVE checkout. Once a run root exists
      // there is no reason for it. The kickoff site moved to just after
      // _setupRunRoot() so runCwd is populated here.
      cwd: this.runCwd ?? this.projectDir,
      signal: this.abort.signal,
      mock: this.claude.mock,
      // The title runs on the helper engine (helperEngineFor): Claude, Codex, or Claude for a Cursor run.
      ...this._helperSpawn(),
      pick,
      ...(this._helperEngine() !== 'claude' && pick.model ? { model: pick.model, ...(pick.effort ? { effort: pick.effort } : {}) } : {}),
      run: this.opts.titleRunClaude,            // test seam (like nightRunClaude); undefined → runClaude
      bridgeTag: `run-title:${this.pipeline?.id || 'run'}`,   // a bridged title model: its upstream cost comes back under this tag
      onCost: (c) => this._bookTitleCost(c),
      // A failed title used to vanish into a kept provisional title. Say so in
      // the run log — once per run, there is only ever one title call.
      onError: ({ model, error }) => this._log('orchestrator', 'warn',
        `title generation failed (${model ? `model ${model}` : 'the CLI default model'}): ${clipMiddle(error?.message || error, 300)}; keeping the provisional title`),
      // Same env policy as the pipeline nodes. Both undefined on an unconfigured
      // project ⇒ byte-identical spawn env (legacy parity).
      envScrub: this.guardrails?.envScrub || undefined,
      envAllowlist: this.guardrails?.envScrub ? this.guardrails.envAllowlist : undefined,
    };
  }

  /** The run-title call is worca's own AI spend during the run: a row + an aux 'title' share on preflight. */
  _bookTitleCost({ costUsd, usage, model }) {
    const now = new Date().toISOString();
    const rec = { id: `run-title-${randomUUID().slice(0, 8)}`, label: 'Run title', status: 'finished', startedAt: now, finishedAt: now,
      costUsd, tokens: (Number(usage?.input_tokens) || 0) + (Number(usage?.output_tokens) || 0),
      subagentType: 'run-title', uiPhase: 'preflight', nodeId: 'preflight', stepKey: 'x:preflight:1', runModel: model || null };
    // A title landing after a resumed run took the row over: its sub_agents row (keyed) and its ledger
    // line (_recordCost) are kept, but this harness no longer speaks for the run (no state, no frames).
    const handedOff = this._rowHandedOff();
    if (!handedOff) this.state.subAgents.push(rec);
    this._upsertSubAgent(rec);
    if (!handedOff) {
      this._subAgentTransition('spawn', rec);
      this._subAgentTransition('finish', rec);
    }
    this._recordCost(costUsd, 'x:preflight:1', { aux: 'title' });
  }

  /**
   * Fire-and-forget: generate a concise LLM title and, when ready, persist + broadcast it.
   * The promise is stored on this._titlePromise for test determinism but is NEVER awaited
   * by run() (must not delay the run). Aborts with the run via this.abort.signal.
   */
  _kickoffTitleGeneration() {
    const prompt = this.pipeline?.promptText || this.opts.prompt || '';
    const id = this.pipeline?.id;
    // Smart run naming: a given title (typed, or suggested on the form) is kept; only an empty one is generated.
    if (this.opts.titleLocked) { this.state.titleProvisional = false; this._titlePromise = Promise.resolve(); return; }
    if (!prompt || !id) { this._titlePromise = Promise.resolve(); return; }
    this._titlePromise = Promise.resolve()
      .then(async () => generateTitle(prompt, await this._titleGenOpts()))
      .then((real) => {
        // No title from the model: a started title that is only the prompt's opening words (fallbackRunTitle,
        // ui/server/run-start-body.mjs) is cut to five; one someone gave is kept. It stays provisional, so a resumed run asks again.
        const flat = (s) => String(s || '').replace(/\s+/g, ' ').trim();
        const started = flat(this.state.title);
        const short = capTitleWords(started);
        const next = real || (short !== started && flat(prompt).startsWith(started) ? short : '');
        if (!next || next === this.state.title) return;     // empty / unchanged → keep provisional
        if (this.abort.signal.aborted) return;
        this.state.title = next;
        if (real) this.state.titleProvisional = false;
        this.state.updatedAt = new Date().toISOString();
        updatePipelineTitle(id, next);                      // persist (dedicated UPDATE)
        // Carry pipelineId: the client run model has no pipeline id; History patch needs it.
        this._emit('title', { title: next, provisional: !real, pipelineId: id }); // live broadcast
      })
      .catch(() => { /* generateTitle already swallows; this is a final backstop */ });
  }

  /** Run telemetry (Labs): one recorder per harness, decided when the run dir is first bound. */
  _bindTelemetry(dir) {
    if (this.telemetry || !dir || !flagEnabled('runTelemetry')) return;
    this.telemetry = createTelemetryRecorder();
    this.telemetry.bind(dir);
  }

  async _closeTelemetry() {
    const t = this.telemetry;
    if (!t || t.isClosed()) return;
    try {
      const size = (p) => stat(p).then((x) => x.size, () => null);
      const dir = this.pipeline?.dir || this.state.pipelineDir;
      const [dbBytes, telemetryBytes, logBytes] = await Promise.all([
        size(dbPath()), dir ? size(join(dir, TELEMETRY_FILE)) : null, dir ? size(join(dir, RUN_LOG_FILE)) : null,
      ]);
      await t.close({ dbBytes, telemetryBytes, logBytes });
    } catch {
      await t.close().catch(() => {});   /* telemetry never fails a run */
    }
  }

  /**
   * Save the run state to its row. Never rejects: callers fire it without a `.catch`, so a failed write and a
   * failure while handling that write (the warn, the pause) both end here as `false`.
   * @returns {Promise<boolean>} whether the state reached the row.
   */
  async _persist() {
    const rpNow = this.state.resumePoint;
    if (rpNow && typeof rpNow === 'object' && this._metricsIv) rpNow.interventions = { ...this._metricsIv };
    if (!this.pipeline) return false;
    if (this._rowHandedOff()) return false;
    try {
      // A paused harness names itself in the saved point (`pausedBy`, written here only, never kept
      // in state): _rowHandedOff reads it back. A resumed run's new harness never writes this token.
      const st = this._pauseToken && rpNow && typeof rpNow === 'object'
        ? { ...this.state, resumePoint: { ...rpNow, pausedBy: this._pauseToken } } : this.state;
      await this._timedWrite(this.pipeline.dir, st);
      this._persistFailures = 0;
      return true;
    } catch (err) {
      // Best effort, but never silent (3.6): a full disk would freeze the run's saved position while the
      // run kept going, and a crash would then resume from far back. A few failures in a row pause it.
      this._persistFailures = (this._persistFailures || 0) + 1;
      try {
        if (this._persistFailures === 1) this._log('orchestrator', 'warn', `could not save the run state: ${firstLine(err?.message || err)}`);
        if (this._persistFailures === PERSIST_FAILURE_PAUSE && this.state.status === 'running') {
          this._pauseFor(REASON.ERROR, err, { detail: `the run could not save its state ${PERSIST_FAILURE_PAUSE} times in a row (${firstLine(err?.message || err)}); free disk space or fix the database, then resume` });
        }
      } catch { /* the warn or the pause failed too: still never reject into a caller that does not catch */ }
      return false;
    }
  }

  /** The one state write (a seam for the failure test). */
  _persistWrite(dir, st) { return writeState(dir, st); }

  /** The state write, its time in the run telemetry while that is on. A failed write throws and is not timed. */
  async _timedWrite(dir, st) {
    const t0 = performance.now();
    await this._persistWrite(dir, st);
    this.telemetry?.persisted(performance.now() - t0, st.steps?.length || 0);
  }

  /** True once a PAUSED harness no longer owns its pipeline row. A resume builds a NEW harness on
   *  the same row, and work started here can outlive the pause (the fire-and-forget run title gets
   *  only the stop signal). writeState replaces the row and every step row, so a late write from
   *  this harness would put its paused snapshot over the resumed run: a finished run read `paused`,
   *  with its later steps gone. Owned while the row is still `paused` with THIS pause's token in
   *  its resume point. A token only this harness writes, so its own late writes (a booking, the
   *  title's updatePipelineTitle, the Away mode switch) never read as a takeover; a resumed run
   *  (running, finished, or paused again under its own token) has taken the row over for good. */
  _rowHandedOff() {
    if (!this._pausedHandoff || !this.pipeline?.id) return false;
    if (this._handedOff) return true;
    let row = null;
    try { row = pipelineRowStamp(this.pipeline.id); } catch { return false; }
    this._handedOff = !row || row.status !== 'paused' || row.pausedBy !== this._pauseToken;
    return this._handedOff;
  }

  /**
   * Begin owning this run's row: stamp pid/host + start the heartbeat timer.
   * The CONTROL timer rides the same lifecycle (started with ownership, stopped
   * with it): while this process owns the run it polls the control mailbox for
   * `stop`/`pause` commands written by clients that do NOT hold this
   * orchestrator (#513 — the CLI, later chat/UI for foreign runs). Idempotent.
   */
  _startHeartbeat() {
    if (!this.pipeline?.id) return;
    claimPipelineOwnership(this.pipeline.id);
    if (this._heartbeatTimer) return;
    this._heartbeatTimer = setInterval(() => {
      try { touchHeartbeat(this.pipeline.id); } catch { /* best-effort */ }
    }, HEARTBEAT_INTERVAL_MS);
    this._heartbeatTimer.unref?.(); // never hold the process open
    if (!this._controlTimer) {
      // A command still pending at the moment this process takes ownership was
      // aimed at an earlier incarnation of the run (an unconfirmed `worca stop`
      // whose run was then paused or interrupted another way). Executing it now
      // would stop or pause the run the user just resumed — drop it instead.
      try {
        const stale = discardPendingPipelineCommands(this.pipeline.id);
        if (stale) this._log('orchestrator', 'info', `control: discarded ${stale} stale command(s) from before this run was (re)started`);
      } catch { /* best-effort */ }
      this._controlTimer = setInterval(() => {
        try { this._checkControlSlot(); } catch { /* best-effort: the next tick retries */ }
      }, controlCheckIntervalMs());
      this._controlTimer.unref?.();
    }
  }

  /** Stop heartbeating and drop ownership (terminal/paused). Safe to call repeatedly. */
  _stopHeartbeat() {
    if (this._heartbeatTimer) { clearInterval(this._heartbeatTimer); this._heartbeatTimer = null; }
    if (this._controlTimer) { clearInterval(this._controlTimer); this._controlTimer = null; }
    if (this.pipeline?.id) clearPipelineOwnership(this.pipeline.id);
  }

  /**
   * Claim and execute ONE command from the control mailbox. Claiming IS
   * consuming (the guarded UPDATE), so the row is gone whoever acts next; an
   * action whose moment has passed (a `pause` while the run is no longer
   * `running`) is therefore an honest no-op consumption — the issuing client
   * reads the run's status, not the command, for what actually happened. The
   * command's `by` (who issued it) rides into stop()/pause(), so
   * state.lastAction — and every audit that reads it — names the real actor.
   */
  _checkControlSlot() {
    if (!this.pipeline?.id) return;
    // A resume still rehydrating leaves the command pending: stop() and pause() act on a RUNNING
    // run, which this one is only once rehydrated. A later tick executes it.
    if (this._rehydrated === false) return;
    // Paused in memory: this harness is finishing its last write and owns nothing afterwards. A stop claimed
    // here would flip a settled pause to stopped under its resume point; it stays pending for the CLI, which
    // settles the paused row (`worca stop`).
    if (this.state?.status === 'paused') return;
    const cmd = claimPipelineCommand(this.pipeline.id);
    if (!cmd) return;
    const by = cmd.by || 'local';
    if (cmd.action === 'stop') {
      this._log('orchestrator', 'info', `control: stop requested by ${by} (via the run-control mailbox)`);
      this.stop(by);
      return;
    }
    if (cmd.action === 'pause') {
      // Workflow tests: a paused try is a failed try (runner.mjs pauseVerdict); `worca pause` refuses one, this is the backstop.
      if (this.opts?.workflowTest === true) {
        this._log('orchestrator', 'info', `control: pause requested by ${by} ignored: a test try cannot be paused (stop its test instead)`);
        return;
      }
      this._log('orchestrator', 'info', `control: pause requested by ${by} (via the run-control mailbox)`);
      this.pause(by);
      return;
    }
    this._log('orchestrator', 'warn', `control: unknown command action "${cmd.action}"; consumed, ignored`);
  }

  // ── Execution environment (exec-env/harness-exec.mjs): a remote run's sandbox, nothing at all on a local one ──
  get _execBackend() { return harnessExec.execBackend(this); }
  _execLog(level, msg) { return harnessExec.execLog(this, level, msg); }
  _noteRunEngines() { return harnessExec.noteRunEngines(this); }
  _execEnvElsewhere() { return harnessExec.execEnvElsewhere(this); }
  _execEnvDefaultFallback() { return harnessExec.execEnvDefaultFallback(this); }
  execEnvStartRefusal() { return harnessExec.execEnvStartRefusal(this); }
  _execEnvPreflight() { return harnessExec.execEnvPreflight(this); }
  _execEnvLimit(which) { return harnessExec.sandboxLimit(this, which); }
  _execEnvMaxWaitMs() { return harnessExec.execEnvMaxWaitMs(this); }
  _openExecClient() { return harnessExec.openExecClient(this); }
  _startExecEnv() { return harnessExec.startExecEnv(this); }
  _execEnvOpts(client, target) { return harnessExec.execEnvOpts(this, client, target); }
  _execEnvScratchDir() { return harnessExec.execEnvScratchDir(this); }
  _releaseExecEnvSlot() { return harnessExec.releaseExecEnvSlot(this); }
  _finishExecEnv() { return harnessExec.finishExecEnv(this); }
  _dropSavedSandbox() { return harnessExec.dropSavedSandbox(this); }
  _parkExecEnv() { return harnessExec.parkExecEnv(this); }
  _resumeExecEnv() { return harnessExec.resumeExecEnv(this); }
  _execEnvMaxWaitReached() { return harnessExec.execEnvMaxWaitReached(this); }

  /** Terminal bookkeeping for a pause: persist the resume point + paused status.
   *  An ERROR-pause additionally keeps what the retired error path produced — the
   *  diff artifact and the task-source write-back (eventForStatus('paused') ->
   *  'needs-human'; retryWriteback re-reads the ROW, so this runs AFTER the persist) — and syncs the failed
   *  execution's memory BEFORE the persist (an Archive of the paused row removes the writable copy).
   *  Safe here and only here: the checkout and the checkpoint refs are live, and the
   *  finally never tears a paused run down. Both helpers are no-ops with an empty
   *  workDirs (a setup-phase pause). */
  async _completePaused() {
    // §10: MCP run.json writes queued before the pause land first: the run log is still open, and
    // a resume reads run.json before its assembly rewrites it. The chain closes here too: an agent
    // still streaming after the pause must not write run.json behind a resume (a resume always
    // builds a new orchestrator, so this one never dispatches again).
    this._mcpClosed = true;
    await this._mcpTail;
    await runTeardown.noteBranchTips(this);   // not later: nothing slow between the word 'paused' and the row that says it
    // A stop is final (#1659): one that landed while the pause was unwinding is never written over with 'paused'.
    if (this.state.status === 'stopped') return await this._settleStopped();
    // D7: a pause that landed BEFORE run()'s setup finished (a converted setup failure, or a user pause racing one: run()'s
    // pause branch catches a plain error while 'pausing') must replay that setup on resume; a completed setup never leaves
    // a stale stamp behind (resume() re-arms the consumed point, which may carry one).
    const rp = this.state.resumePoint;
    // ABOVE the `if (rp …)` — a pause counts whether or not the engine produced a resume point.
    this._metricsIv.pauses += 1;
    this._metricsIv.pausedAt = new Date().toISOString();   // resume() measures the parked time from here
    this._metricsIv.lastPauseReason = this.pauseReason || null;
    // _setPauseReason always stores a string or null.
    this._metricsIv.lastPauseDetail = this.pauseDetail == null ? null : redactAskText(this.pauseDetail).slice(0, 400);
    if (rp && typeof rp === 'object') {
      if (this._setupDone) { delete rp.setupIncomplete; delete rp.titleProvisional; }
      else {
        rp.setupIncomplete = true;
        // Whether run() ever kicked the LLM title off (it does so right after the run
        // root exists): the replay reads this to finish the job, since the flag is
        // not a row column.
        rp.titleProvisional = this.state.titleProvisional === true;
      }
      rp.interventions = { ...this._metricsIv };
      // Who paused it survives a restart (rowToState reads it back).
      if (this.state.lastAction && this.state.lastAction.kind === 'pause') rp.lastAction = { ...this.state.lastAction };
      else delete rp.lastAction;
      // B3: a drained run is resumed on the next start as whoever last resumed it (else its
      // starter, pipelines.started_by), so the billing and attribution stay theirs.
      if (this.pauseReason === REASON.DRAIN && this._drainResumeAs) rp.resumeAs = this._drainResumeAs;
      else delete rp.resumeAs;
      // D3/D7: only a usage-limit pause carries a reset time and the automatic-resume streak (like
      // resumeAs for drain). Any other pause deletes both, so a point rebuilt from the consumed one
      // (_pauseForFailure's ...source, the re-arm at :1903) never keeps a stale value.
      if (this.pauseReason === REASON.USAGE_LIMIT && this.limitResetAt) rp.limitResetAt = this.limitResetAt;
      else delete rp.limitResetAt;
      if (this.pauseReason === REASON.USAGE_LIMIT && this._autoLimitResumes > 0) rp.autoLimitResumes = this._autoLimitResumes;
      else delete rp.autoLimitResumes;
      // #1450: the model a confirmation pause waits on, and a usage limit's model and scope, ride only their own pause;
      // the run's confirmations ride every point (run-scoped).
      if (this.pauseReason === REASON.MODEL_CONFIRM && this.modelConfirm) rp.modelConfirm = { ...this.modelConfirm };
      else delete rp.modelConfirm;
      if (this.pauseReason === REASON.USAGE_LIMIT && this.limitModel) rp.limitModel = this.limitModel;
      else delete rp.limitModel;
      if (this.pauseReason === REASON.USAGE_LIMIT && this.limitScope) rp.limitScope = this.limitScope;
      else delete rp.limitScope;
      if (this._confirmedModels.length) rp.confirmedModels = [...this._confirmedModels];
      else delete rp.confirmedModels;
      // The token this pause is written with (_persist stamps it into the saved point as `pausedBy`).
      this._pauseToken ||= randomUUID();
    }
    this._setStatus('paused');
    // A stop can land in any await below (the control mailbox timer runs until the run's finally), so this is checked
    // again before the pause is written and before it is announced. Not once another harness has taken the row over.
    const stopped = () => this.state.status === 'stopped' && !this._rowHandedOff();
    await this._parkExecEnv();   // remote: sync, then the sandbox waits (held) for a resume
    const consequences = pauseConsequences(this.pauseReason);
    // An error pause: the failed step's notes exist only in the writable copy (it threw before its own sync), and an
    // Archive of the paused row removes that copy. So they are synced HERE, before _persist makes the row resumable;
    // after it a resumed harness syncs the same copy (I3), so this run syncs nothing more.
    if (consequences.stagesResults && this.memory) {
      const before = this.memoryChanges.length;
      await this._syncMemory(null, { nodeId: 'final', executionId: null, label: 'the run end' }).catch(() => {});
      this._memoryFrame(before);
    }
    if (stopped()) return await this._settleStopped();
    const persisted = await this._persist();
    // Before the handoff is latched: the row just written may already say stopped, and a latched harness writes no more.
    if (stopped()) return await this._settleStopped();
    // From here a resume may build a new harness on this row: a late write from this one (the run
    // title outlives a pause) checks the row is still its own first (_rowHandedOff). Only once the
    // row carries this pause's token: a failed write left the row running, and a point-less pause
    // cannot be resumed by anyone else.
    if (persisted && this._pauseToken) this._pausedHandoff = true;
    // A plain manual pause has no reason; every reasoned pause audited at its site.
    if (!this.pauseReason) await this._auditAction('pause', 'Pipeline **paused**').catch(() => {});
    // A FORCED pause (pauseReason set: usage limit, cost cap, auto-mode
    // auth/quota, exhausted recoverable retries, an error) parks the run with
    // nobody attached, so the task source must hear it NOW — eventForStatus
    // ('paused') -> 'needs-human' — or the external task stays claimed "in
    // progress" until a human stumbles on it. A manual pause skips this: the
    // user is present and resuming shortly, and the resumed run's terminal path
    // reports the real outcome. An ERROR-pause additionally keeps the diff
    // artifact the retired error path produced. Never throws (spec §7.5).
    // No memory sync here: it ran before the row became resumable (above).
    if (consequences.stagesResults) await this._buildResults({ stage: true, syncMemory: false });
    if (consequences.reportsToSource && !stopped()) await this._reportToSource();
    if (stopped()) return await this._settleStopped();
    const payload = {
      status: 'paused',
      pipelineDir: this.pipeline.dir,
      reason: this.pauseReason || null,
      detail: this.pauseDetail || null,
      limitEngine: this.limitEngine || null,
      limitResetAt: this.limitResetAt || null,
      ...(this.modelConfirm ? { modelConfirm: { ...this.modelConfirm } } : {}),
      ...(this.limitScope ? { limitScope: this.limitScope, limitModel: this.limitModel || null } : {}),
    };
    this._emit('done', payload);
    return { ...payload };
  }

  /** Engine hook (optional): the LAST clean graph point the engine holds — the final
   *  all-terminal snapshot after a completed run, the last clean one mid-run. The
   *  failure fallback prefers it over the pre-dispatch point so a failure AFTER the
   *  engine finished never re-runs the graph (D14). Base engines: none. */
  _engineLastPoint() { return null; }

  /** Engine hook (optional, stopPaused): credit the executions a pause parked (`keys`, their ledger
   *  keys) at the stop that ends them for good, while the checkouts are still live. Base engines: none. */
  async _engineCreditParked(_rp, _keys) {}

  /** Engine hook (optional): the run's distinct agent keys from the frozen manifest —
   *  what the skills gate needs on a setup replay (D7). Base engines: none. */
  _engineAgentKeys() { return new Set(); }

  /**
   * The SETUP / SHELL / RESUME site (failure-policy.mjs): a failure the shell sees
   * once the pipeline row exists — before run()'s setup finished ('setup'), after it
   * ('shell'), or before resume() rehydrated the paused run ('resume', where the
   * only verdict that can be enacted is to end the run: the point on disk is
   * already the best the run can offer). A verdict already issued downstream (a terminal error from the node
   * or flow site) is enacted, never re-decided. Returns null when the verdict is a
   * terminal error — the caller then falls through to the error path — else records
   * the cause; kills anything still in flight (pause() is a no-op unless the run is
   * 'running', and the status write below is unconditional); picks the resume
   * point MOST-SPECIFIC FIRST — state.resumePoint (the engine's live point), the
   * engine's LAST clean point (the final all-terminal snapshot when the failure
   * came after the engine finished, D14), the consumed `fallbackPoint` (resume()'s
   * rp), else the engine's pre-dispatch point; scrubs any terminal error row (and
   * the fail-fast's skipped collateral) out of its snapshot; then completes as a
   * pause — _completePaused stamps/strips `setupIncomplete` from _setupDone (D7)
   * for EVERY pause path. Emits NO 'error' event: the `done` payload carries the
   * reason + detail, the run log the line.
   */
  async _pauseForFailure(err, fallbackPoint = null) {
    const site = !this._rehydrated ? 'resume' : this._setupDone ? 'shell' : 'setup';
    const verdict = isTerminal(err) ? { outcome: 'error' }
      : resolveFailure({ site, cls: classifyError(err), auto: this.auto });
    if (verdict.outcome !== 'pause') { markTerminal(err); return null; }
    this._pauseFor(verdict.reason, err);
    const source = this.state.resumePoint || this._engineLastPoint() || fallbackPoint || this._enginePrePausePoint();
    this.state.resumePoint = {
      ...source,
      snapshot: scrubErrorRows(source.snapshot ?? null),
      pauseReason: this.pauseReason,
      pauseDetail: this.pauseDetail,
      ...(this.limitEngine ? { limitEngine: this.limitEngine } : {}),
      pausedAt: new Date().toISOString(),
    };
    return await this._completePaused();
  }

  /** The LAUNCH site: no pipeline row yet, so a terminal error is the only verdict
   *  the shell can enact. Consulted for completeness — a row flipped to 'pause'
   *  cannot be honored here and says so in the run log. */
  _launchVerdict(err) {
    const verdict = resolveFailure({ site: 'launch', cls: classifyError(err), auto: this.auto });
    if (verdict.outcome !== 'error') {
      this._log('orchestrator', 'warn', `failure policy asks to ${verdict.outcome} a launch failure, but no pipeline row exists to resume into; ending the run as an error`);
    }
    markTerminal(err);
  }

  /**
   * resume() of a point whose run() never finished its setup (D7) — run()'s steps
   * 3..3e in order, abort-checked, each guarded so a step that DID complete is not
   * redone. Returns the resolved skill map for the detached assembly.
   * @returns {Promise<Map>} resolvedSkills
   */
  async _replaySetup() {
    // 3) checkpoint. P5: a workspace re-checkpoints only when its first GIT member lacks a ref (a Folder primary has
    // none, ever) — the primary's own ref on an all-git workspace, so all-git runs replay exactly as before.
    const firstGit = this.isWorkspace ? this.members.find((m) => this._memberWorkMode(m.projectKey) === 'git') : null;
    if (this.isWorkspace) {
      if (firstGit && !this.checkpointRefs[firstGit.projectKey]) await this._ensureGitCheckpointAll({ replay: true });
    } else if (!this.checkpointRef) {
      await this._ensureGitCheckpoint({ replay: true });
    } else {
      const onlyKey = this.members[0]?.projectKey;
      if (onlyKey && !this.checkpointRefs[onlyKey]) {
        this.checkpointRefs[onlyKey] = this.checkpointRef;
        this._mirrorPrimaryCheckpoint();
      }
    }
    // The preflight bookend stays open through the replay: resume() reopened it
    // before the replay and closes it (_endPreflight) once the replay returns.
    this._checkAbort();
    // 3b) run root + worktrees — keyed on the per-member map, NEVER on this.workDir
    //     (it defaults to projectDir and is never falsy).
    const missing = this.members.some((m) => !this.workDirs.get(m.projectKey));
    if (missing) {
      if (this.workMode === 'git') this._setupStage(WORKTREE_STAGE);
      await this._setupRunRoot({ replay: true });
    }
    // run() kicks the LLM title off once runCwd exists; a run that paused before
    // that point still carries its provisional title, so kick it off now. A run
    // that got past it already holds the generated row.title (loaded by resume()).
    if (this.state.titleProvisional) this._kickoffTitleGeneration();
    this._checkAbort();
    // 3c) graph build (fail-safe, idempotent)
    this._setupStage('Building the knowledge graph');
    if (this.isWorkspace) await this._buildWorktreeGraphAll(); else await this._buildWorktreeGraph();
    this._checkAbort();
    this._setupStage('Preparing the agents');
    // 3d) the skills gate, the legacy injection and the assets: run()'s own method, agent keys from the frozen manifest
    const resolvedSkills = await this._gateSkillsAndAssets(this._engineAgentKeys());
    await appendAudit(this.pipeline.dir, 'Setup replayed on resume (the paused run never finished it).');
    return resolvedSkills;
  }

  /**
   * run()'s step 3d, which the setup replay on resume runs too: one method, so the two cannot drift apart.
   * - Skills: resolve and validate every skill the agents declare (a missing one throws, the run pauses, and the replay
   *   gates again on resume). In legacy run-root mode, copy the bundled and plugin skills into each real isolated
   *   worktree, never the main projectDir (a copy must never pollute the user's working tree), in the folder the run's
   *   engine reads: Claude Code's `.claude/skills`, every other engine's `.agents/skills`.
   * - Assets: stage every declared asset into the RUN FOLDER. Unlike a skill, which must land on the engine's scan path
   *   inside a worktree, an asset is plain files the agent reads or copies, and the run folder is the one directory
   *   every agent reaches under both run-root modes (before this, the deck kit shipped inside worca while the builder
   *   prompt said "cp from the project checkout", and a run whose project was an unrelated repo only found the kit by
   *   globbing the filesystem). On a replay it is needed as much as the gate: an agent whose `requiresAssets` folder
   *   was never staged would have nothing to copy. stageAssets overwrites by design, so running it again is safe.
   * @param {Iterable<string>} agentKeys
   * @returns {Promise<Map>} the resolved skills, empty when no agent declares one
   */
  async _gateSkillsAndAssets(agentKeys) {
    const keys = [...(agentKeys || [])];   // read twice below, so a one-shot iterator is copied first
    const requiredSkills = collectRequiredSkills(this.registry, keys);
    let resolvedSkills = new Map();
    if (requiredSkills.length) {
      const skillCtx = { repoRoot: REPO_ROOT, projectDir: this.projectDir, pluginDirs: pluginSkillDirs() };
      resolvedSkills = validateSkills(requiredSkills, skillCtx);   // throws => caught => the run PAUSES
      if (this.runRootMode !== 'detached') {
        const candidates = this.isWorkspace ? [...this.workDirs.values()] : [this.workDir];
        const worktrees = candidates.filter((d) => d && d !== this.projectDir);
        const injected = await injectSkills(resolvedSkills, { targets: worktrees, rel: skillsRelFor(this.claude.engine) });
        if (injected.length) {
          await appendAudit(this.pipeline.dir, `Skills: injected ${injected.join(', ')} into ${worktrees.length} worktree(s).`);
        }
      }
    }
    this._checkAbort();
    const requiredAssets = collectRequiredAssets(this.registry, keys);
    if (requiredAssets.length) {
      const staged = await stageAssets(requiredAssets, { root: REPO_ROOT, target: this.pipeline.dir, pluginDirs: pluginAssetDirs() });
      await appendAudit(this.pipeline.dir, `Assets: staged ${staged.join(', ')} into the run folder.`);
    }
    this._checkAbort();
    return resolvedSkills;
  }

  // ── engine hooks ─────────────────────────────────────────────────────────────
  // The harness is engine-agnostic; everything an engine decides sits behind
  // these six seams. The base throws so a half-built engine fails loudly at the
  // seam instead of running a half-configured pipeline.

  /** Resolve the run's topology from the merged registry.
   *  @param {Record<string,object>} _registry loadAgentRegistry() output
   *  @returns {Promise<{manifest:object, agentKeys:Set<string>, workflow:{id:string,name:string}}>}
   *  All three fields are REQUIRED; the shell throws a named 'engine hook
   *  contract' error when one is missing. manifest -> state.stepper (the UI
   *  snapshot); agentKeys -> the §9.4 preflight gate + the skills gate;
   *  workflow -> the run's audit line. */
  async _resolveTopology(_registry) { throw new Error('engine hook not implemented: _resolveTopology'); }

  /** Decide the run's topology AFTER the run row + run root exist (the Auto
   *  workflow). run() calls it with no argument and REPLACES the bootstrap
   *  manifest with a non-null return (the same bag as _resolveTopology); resume()
   *  calls it with `{ resume: rp }` before the setup replay. null keeps what
   *  _resolveTopology produced (every saved workflow). */
  async _decideTopology(_o = {}) { return null; }

  /** Run the pipeline to completion or to a pause.
   *  @param {{resume?:object|null, rehydrated?:object|null}} _args resume point + _engineRehydrate's bag
   *  @returns {Promise<'done'|'paused'>} */
  async _engineRun(_args) { throw new Error('engine hook not implemented: _engineRun'); }

  /** The resume point recorded when a pause unwinds BEFORE the engine started
   *  (preflight/worktree). @returns {object} */
  _enginePrePausePoint() { throw new Error('engine hook not implemented: _enginePrePausePoint'); }

  /** Read the engine-specific parts of a resume point; throws when the point is
   *  not this engine's. Called at the position of dev's version gate: BEFORE the
   *  shell has rehydrated any state (state.*, pipeline, logWriter, stepModels,
   *  workflowId, guardrails are NOT restored yet) and OUTSIDE the shell's try —
   *  a throw here rejects resume() without touching the row. Keep it pure: read
   *  rp, decide whether the point is yours, return the bag. Engine restoration
   *  that needs state/registry/pipeline (manifest adoption, prompt hydration,
   *  the §9.4 re-preflight) belongs in _engineRun({resume, rehydrated}), which
   *  runs inside the try after everything is restored — exactly where v1 does
   *  its re-preflight. May be async: the shell awaits this call.
   *  @param {object} _rp
   *  @returns {{checkpointRef:string|null,
   *             memberWorktrees:Array<{projectKey:string, worktreeDir:string, graphInstruction:string}>,
   *             plan?:object|null, audit:string}} audit is REQUIRED — the shell
   *  writes it verbatim as the resume audit line. */
  _engineRehydrate(_rp) { throw new Error('engine hook not implemented: _engineRehydrate'); }

  /** Preflight/Done are ledger rows like any other execution: keyed
   *  `x:<name>:1`, agentKey null, excluded from progress and execution counts by
   *  the readers (ledgerRows of src/shared/run-steps.mjs). */
  _bookend(name, status) {
    const executionId = `x:${name}:1`;
    // _recordStep keys on `cycle ? phase#cycle : phase`, so pass cycle 0 to get
    // the executionId VERBATIM as the ledger key, then stamp the exec columns.
    // `executionId` is NOT optional: runs/run-record.mjs persists execution_id from it,
    // and without it a REHYDRATED run stops filtering the bookends.
    this._recordStep(executionId, 0, status, name);
    const row = this.state.steps.find((s) => s.key === executionId);
    if (row) {
      Object.assign(row, {
        executionId, nodeId: name, phase: null, cycle: 1, kind: 'cycle', ordinal: 1,
        agentKey: null, stepIndex: null, trigger: { wireIds: [], freshPorts: [] },
      });
    }
    this.state.updatedAt = new Date().toISOString();
    this._emit('exec', {
      nodeId: name, executionId, kind: 'cycle', ordinal: 1, status,
      agentKey: null, trigger: { wireIds: [], freshPorts: [] },
    });
    this._emit('state', this.getState());
    this._persist();
  }

  /** The Sync stage row (x:sync:1) opens lazily — an all-up-to-date run shows none (plan D6).
   *  It can only open once the fetch has answered, so charge the fetch to it: backdate the row
   *  to `startedAtMs` and take that time back off preflight, which _recordStep('start') just
   *  paused (it folds the elapsed time into preflight's activeMs). */
  _openSyncStage(startedAtMs) {
    if (this._syncStageOpen) return;
    this._syncStageOpen = true;
    this._bookend('sync', 'start');
    const row = this.state.steps.find((s) => s.key === SYNC_EXECUTION_ID);
    const pre = this.state.steps.find((s) => s.key === 'x:preflight:1');
    if (row && Number.isFinite(startedAtMs) && row.runningSince != null) {
      const spent = Math.max(0, row.runningSince - startedAtMs);
      row.startedAt = new Date(startedAtMs).toISOString();
      row.runningSince = startedAtMs;
      if (pre) pre.activeMs = Math.max(0, (pre.activeMs || 0) - spent);
      this.state.totalActiveMs = sumStepActive(this.state.steps);
    }
  }

  /** Close the Sync row and hand the active-time clock back to the still-open preflight —
   *  test/orchestrator-graph.test.mjs pins that preflight ticks through all of setup.
   *  Resume FIRST: _bookend emits `state` itself, and that emit must already show
   *  preflight running (_recordStep('done') pauses only the sync key). */
  _closeSyncStage() {
    if (!this._syncStageOpen) return;
    this._syncStageOpen = false;
    const pre = this.state.steps.find((s) => s.key === 'x:preflight:1');
    if (pre && pre.status === 'start') this._clockResume('x:preflight:1');
    this._bookend('sync', this._syncStageFailed ? 'error' : 'done');
  }

  /** The branch record a member's diff-base fields ride: `state.branch` on a single-project run (it is what
   *  persists), else the member's `state.branches[key]`. */
  _diffBaseRecord(key) {
    const st = this.state;
    return this.isWorkspace ? (st?.branches?.[key] || null) : (st?.branch || st?.branches?.[key] || null);
  }

  /** Set (or clear, `auto` null) `autoMerge` on the member's records IN PLACE: teardown holds these objects. */
  _setAutoMergeRecord(key, auto) {
    const recs = new Set([this.state?.branches?.[key], this.isWorkspace ? null : this.state?.branch].filter(Boolean));
    for (const rec of recs) {
      if (auto) rec.autoMerge = auto;
      else if ('autoMerge' in rec) delete rec.autoMerge;
    }
  }

  // ── The diff base after a merge of, or a rebase onto, a base branch (run-merge-bases.mjs) ──
  _baseRefNames(key, rec) { return mergeBases.baseRefNames(this, key, rec); }
  _baseRefsNow(key, dir, rec) { return mergeBases.baseRefsNow(this, key, dir, rec); }
  _baseTips(key, dir, rec) { return mergeBases.baseTips(this, key, dir, rec); }
  _autoMergeOf(dir, key, ours, theirs) { return mergeBases.autoMergeOf(this, dir, key, ours, theirs); }
  _diffBasePlan(key, dir, rec, opts) { return mergeBases.diffBasePlan(this, key, dir, rec, opts); }
  _refreshMergeBases() { return mergeBases.refreshMergeBases(this); }
  _refreshMergeBasesNow(todo) { return mergeBases.refreshMergeBasesNow(this, todo); }
  _dropMergeBaseRef(key) { return mergeBases.dropMergeBaseRef(this, key); }

  /** Name what the open preflight is doing (`state.setupStage`): the run page's
   *  status line reads it while no workflow step runs yet. */
  /**
   * Hold a run-queue slot (run-slots.mjs) for the rest of run()/resume(); their finally releases it.
   * While all runLimits.maxConcurrentRuns slots are taken the run waits, showing why on its setup line; a
   * stop or pause ends the wait. Mock runs (tests, smoke) never queue.
   */
  async _takeRunSlot() {
    if (this.claude.mock || this._runSlot) return;
    const max = runLimits().maxConcurrentRuns;
    const prev = this.state.setupStage;
    this._runSlot = await acquireRunSlot({
      id: this.pipeline.id, max, signal: this.abort.signal,
      check: () => { this._checkAbort(); this._checkPause(); },
      onWait: (inUse) => this._setupStage(`Waiting for a free run slot (${inUse} of ${max} in use)`),
    });
    if (this._runSlot.waited) {
      this._setupStage(prev);
      await appendAudit(this.pipeline.dir, `Waited for a free run slot (at most ${max} runs at once, Settings › Runs › Machine load).`);
    }
  }

  _setupStage(label) {
    if (this.state.setupStage === label) return;
    this.state.setupStage = label;
    this._emit('state', this.getState());
  }

  /** Close the preflight bookend once the setup is over (run(), and resume() after a
   *  setup replay). A no-op on a row that is not open, so a resume with nothing to
   *  replay never re-stamps a finished preflight. */
  _endPreflight() {
    this.state.setupStage = null;
    const row = this.state.steps.find((s) => s.key === 'x:preflight:1');
    if (row && row.status === 'start') this._bookend('preflight', 'done');
  }

  /** Constructor seam for an engine's runner registry: GraphOrchestrator keeps the runners a caller
   *  passes (`opts.runners`, the test seam); the base has none. Called once from the constructor. */
  _initRunners(_opts) { /* base: no runner registry */ }
}

/** TEST-ONLY: the skill-label helpers `test/skill-capture.test.mjs` pins. They
 *  are harness code, so they outlive the v1 engine that used to re-export them. */
export const _testing = { SKILLS_MAX, skillLabel, mergeSkills };
