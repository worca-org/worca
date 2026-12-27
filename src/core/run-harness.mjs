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
import { readPluginsLock, pluginCurrentDir } from './plugins-lock.mjs';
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
import { effectiveNightConfig } from './night/effective.mjs';
import { PLAN_ASK_KIND } from '../shared/ask-kinds.mjs';
import { NIGHT_ACTOR, NIGHT_TOGGLES } from './night/config.mjs';
import { acquireRunSlot } from './run-slots.mjs';
import { probeTargetForModel, probeReachable, hostOf } from './upstream-probe.mjs';
import { waitForNetwork, NETWORK_ACTOR } from './network-wait.mjs';
import { MCP_TOOL_NAME_400_RE, MCP_TOOL_NAME_TOO_LONG } from '../shared/mcp-tool-name.mjs';
import { usageLimitSwitches, engineList, engineReportsCost, engineLabel } from '../shared/engine-switch.mjs';
import { noticeLine, findingText, findingNote, shellNote, shellNoteOf } from '../shared/cli-finding.mjs';
import { testShellFile, shellFinding, shellTestEnv } from './shell-file-check.mjs';
import { cliTarget, addressFinding, checkCli, cliChecksApply, withCommandNames } from './cli-check.mjs';
import { splitTurnCost, splitCarried, reconcileTurn, usageTokens } from './session-cost.mjs';
import { sessionHostEvent, sessionAuditLine } from './session-trace.mjs';
import { effortOn, connectionLabel } from '../shared/connections.mjs';
import { readyEnginesCached } from './engines/ready-cache.mjs';
import { ENGLISH_GIT, gitAvailable, gitMissingResult, wholeAnswer } from './git-available.mjs';
import { abortedGit, guardedGitEnv } from './git-guard.mjs';
import { stripHostCredentials } from './host-credentials.mjs';

const REPO_ROOT = fileURLToPath(new URL('../../', import.meta.url));
const hhmm = (ms) => new Date(ms).toTimeString().slice(0, 5);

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
        } catch {}
      }
    }
  } catch {}
  return null;
}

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

const PERSIST_FAILURE_PAUSE = 3;

function runningPoint(rp) {
  if (!rp || typeof rp !== 'object') return null;
  const { pauseReason, pauseDetail, lastAction, limitEngine, limitResetAt, pausedBy, modelConfirm, limitModel, limitScope, ...kept } = rp;
  return kept;
}

const validResolves = (r) => (r && typeof r === 'object' && typeof r.runId === 'string' && r.runId
  ? { runId: r.runId, member: typeof r.member === 'string' && r.member ? r.member : null } : null);

const validMergeIn = (m) => {
  const ref = m && typeof m === 'object' ? m.ref : null;
  if (typeof ref !== 'string' || ref.length < 1 || ref.length > 200) return null;
  if (!/^[A-Za-z0-9._\/-]+$/.test(ref) || ref.startsWith('-') || ref.includes('..')) return null;
  return { ref };
};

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

export function roundUsd(n) {
  return Math.round((Number(n) || 0) * 1e4) / 1e4;
}

const SESSION_PERSIST_KINDS = new Set(['open', 'degrade', 'member_bound', 'turn_end', 'rotate', 'restart', 'pause', 'close']);

function attachedList(raw) {
  return Array.isArray(raw) ? raw.filter((item) => item && typeof item === 'object').map((item) => ({ ...item })) : [];
}

function apiUsage(u) {
  if (!u || typeof u !== 'object') return null;
  const t = usageTokens(u);
  return { ...u, input_tokens: t.in, output_tokens: t.out, cache_read_input_tokens: t.cr, cache_creation_input_tokens: t.cw };
}

export function sumStepCosts(steps) {
  let sum = 0;
  for (const s of Array.isArray(steps) ? steps : []) {
    if (Number.isFinite(s?.costUsd)) sum += s.costUsd;
  }
  return roundUsd(sum);
}

export function sumStepActive(steps) {
  let sum = 0;
  for (const s of Array.isArray(steps) ? steps : []) {
    if (Number.isFinite(s?.activeMs)) sum += s.activeMs;
  }
  return sum;
}

export function resumedElapsedMs({ elapsedMs, elapsedSince, anchor, now, stepSum }) {
  if (!(elapsedMs > 0) && elapsedSince == null) return stepSum;
  const tail = elapsedSince != null && Number.isFinite(anchor) ? Math.max(0, Math.min(anchor, now) - elapsedSince) : 0;
  return (elapsedMs || 0) + tail;
}

export { isAbort };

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
  return full.startsWith(b + sep) ? full.slice(b.length + 1) : full;
}

export function jsonClone(v) {
  return v == null ? null : JSON.parse(JSON.stringify(v));
}

const SUBAGENT_LABEL_MAX = 40;

function subAgentCostModel(inputModel, parentModel) {
  const own = typeof inputModel === 'string' && inputModel.trim() ? inputModel.trim() : null;
  try { if (own && modelCostConfig(own)) return own; } catch {}
  return parentModel ?? null;
}

const BASH_DESC_MAX = 120;

function describeToolUses(calls, projectDir) {
  return calls.filter((c) => typeof c.name === 'string').map((c) => {
    const target = toolTarget(c.name, c.input, projectDir);
    const text = target ? `${c.name} ${target}` : c.name;
    const d = c.name === 'Bash' && typeof c.input?.description === 'string' ? clip(c.input.description, BASH_DESC_MAX) : '';
    const out = d ? { text, desc: d } : { text };
    return typeof c.toolUseId === 'string' ? { ...out, toolUseId: c.toolUseId } : out;
  });
}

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

export const SKILLS_MAX = 64;

const OVERFLOW_RE = /^overflow:(\d+)$/;

function mcpServerLabel(name) {
  const parts = String(name).split('__');
  let server = (parts[1] || '').trim();
  if (!server) return '';
  server = server.replace(/^plugin_/, '');
  const words = server.split('_').filter(Boolean);
  const collapsed = words.filter((w, i) => w !== words[i - 1]);
  return collapsed.join('_') || server;
}

export function skillLabel(name, input) {
  if (typeof name !== 'string') return '';
  if (name === 'Skill') {
    const raw = input && typeof input === 'object'
      ? (input.skill ?? input.name ?? input.command ?? input.skill_name) : '';
    const slug = typeof raw === 'string' ? raw.trim() : '';
    return slug ? `skill:${slug}` : '';
  }
  if (name.startsWith('mcp__')) {
    const server = mcpServerLabel(name);
    if (!server) return '';
    const tool = name.split('__').slice(2).join('__');
    return tool ? `mcp:${server}:${tool}` : `mcp:${server}`;
  }
  return '';
}

function extractSkillLabels(calls) {
  const out = [];
  const seen = new Set();
  for (const c of calls) {
    const label = skillLabel(c.name, c.input);
    if (label && !seen.has(label)) { seen.add(label); out.push(label); }
  }
  return out;
}

function graphifyCalls(cmd) {
  const words = [...cmd.trim().matchAll(/(\s*)(\S+)/g)].map((m) => ({ text: m[2], line: m[1].includes('\n') }));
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

export function mergeSkills(existing, incoming) {
  const inc = Array.isArray(incoming) ? incoming : [];
  if (!inc.length) return null;
  const base = Array.isArray(existing) ? existing : [];

  const real = [];
  let wasOverflow = 0;
  for (const x of base) {
    const m = OVERFLOW_RE.exec(String(x));
    if (m) { wasOverflow = Math.max(wasOverflow, Number(m[1])); continue; }
    real.push(x);
  }
  let floor = wasOverflow;

  const seen = new Set(real);
  const rejected = new Set();
  const out = real.slice();
  for (const x of inc) {
    const m = OVERFLOW_RE.exec(String(x));
    if (m) { floor = Math.max(floor, Number(m[1])); continue; }
    if (seen.has(x) || rejected.has(x)) continue;
    if (out.length >= SKILLS_MAX) { rejected.add(x); continue; }
    seen.add(x); out.push(x);
  }

  const realAfter = out.length;
  const overflow = floor + rejected.size;
  if (overflow > 0) out.push(`overflow:${overflow}`);

  return (realAfter > real.length || overflow > wasOverflow) ? out : null;
}

export const PAUSE_DETAIL_MAX = 400;

export function errorDetail(err, max = PAUSE_DETAIL_MAX) {
  const message = err == null ? '' : (err.message ?? String(err));
  return clipMiddle(message, max) || 'unknown error';
}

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

export function normalizeClarifyAnswer(payload, questions) {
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

const HARNESS_GIT_TIMEOUT_MS = 120_000;

const MCP_NAME_400_RE = MCP_TOOL_NAME_400_RE;
const MCP_NAME_WARNING = MCP_TOOL_NAME_TOO_LONG;
const FOLDER_COPY_WARNING_RE = /^(left \d+ (unreadable item\(s\)|symbolic link\(s\)) out of the copy|some paths in the copy are longer than 260 characters)/;

function mcpStatusWarning(name, status, setName) {
  const set = setName ? ` (set ${setName})` : '';
  if (status === 'failed' || status === 'needs-auth') return `${name}: failed to connect (token, URL or command); run Test ${setName ? `in Connectors › ${setName}` : 'on the Connectors page'}`;
  if (status === 'disabled') return `${name}: disabled by your Claude Code settings${set}`;
  if (status === 'absent') return `${name}: blocked by managed MCP policy${set}`;
  return null;
}

const PAUSED_STATE_SKIP = new Set([
  'id', 'status', 'updatedAt', 'resumePoint', 'pauseReason', 'pauseDetail', 'lastAction', 'modelConfirm', 'limitModel', 'limitScope',
  'projectDir', 'projectKey', 'resumable', 'scheduledFor', 'scheduleId', 'active', 'gate', 'changes', 'reviewStop',
]);

const CHECKOUT_GONE = 'CHECKOUT_GONE';

const answerKey = (role, attr) => attr?.executionId ?? role;
const sameText = (a, b) => String(a).replace(/\s+/g, ' ').trim() === String(b).replace(/\s+/g, ' ').trim();

export class RunHarness extends EventEmitter {
  constructor(opts) {
    super();
    this.opts = opts || {};
    this._noProject = this.opts.resume?.row ? isNoProjectKey(this.opts.resume.row.project_key) : this.opts.workMode === 'none';
    if (this._noProject) {
      const pid = this.opts.pipelineId || this.opts.resume?.row?.id || '';
      if (!pid) throw new Error('a run without a project needs its pipeline id');
      if (this.opts.workspace) throw new Error('a run without a project cannot be a workspace run');
      if (this.opts.projectDir && !(isNoProjectWorkDir(this.opts.projectDir) && basename(dirname(resolve(this.opts.projectDir))) === pid)) throw new Error('a run without a project works only in its own work folder');
      this.opts = { ...this.opts, projectDir: noProjectWorkDir(pid), workMode: 'none', projectKey: NO_PROJECT_KEY };
    } else if (!this.opts.resume && !this.opts.workspace && isNoProjectWorkDir(this.opts.projectDir || process.cwd())) {
      throw new Error(NO_PROJECT_ERRORS.register);
    }

    this.workspace = this.opts.workspace || null;
    this.isWorkspace = !!this.workspace;
    this.workspaceKey = this.workspace?.key || null;
    this.members = Array.isArray(this.workspace?.projects)
      ? this.workspace.projects
          .map(({ workMode, ...m }) => ({ ...m, ...(workMode === 'folder' ? { workMode: 'folder' } : {}) }))
          .sort((a, b) => (a.projectKey < b.projectKey ? -1 : a.projectKey > b.projectKey ? 1 : 0))
      : (() => {
          const dir = resolve(this.opts.projectDir || process.cwd());
          return [{ projectKey: this.opts.projectKey ?? (this.opts.resume?.row && workModeOfRow(this.opts.resume.row) !== 'git' ? this.opts.resume.row.project_key : undefined) ?? projectKey(dir), projectName: basename(dir), projectDir: dir }];
        })();
    if (this._noProject) this.members[0].projectName = NO_PROJECT_NAME;
    this.memberByKey = new Map(this.members.map((m) => [m.projectKey, m]));
    this.workMode = this.opts.resume?.row ? workModeOfRow(this.opts.resume.row)
      : this.isWorkspace ? (this.members.some((m) => m.workMode !== 'folder') ? 'git' : 'folder')
      : normalizeWorkMode(this.opts.workMode);
    if (this._noProject) this.workMode = 'none';
    this.workDirs = new Map();
    this.checkpointRefs = {};
    this.branchInfos = new Map();
    this.toolInstructions = new Map();
    this.workspaceDescription = '';
    this.workspaceOverrides = null;

    this.projectDir = this.isWorkspace
      ? resolve(this.members[0].projectDir)
      : resolve(this.opts.projectDir || process.cwd());
    const savedClaude = this.opts.resume?.resumePoint?.claude;
    const savedEngine = typeof savedClaude?.engine === 'string' && savedClaude.engine ? savedClaude.engine : 'claude';
    this.claude = {
      bin: this.opts.claude?.bin,
      permissionMode: this.opts.claude?.permissionMode || 'acceptEdits',
      model: this.opts.claude?.model,
      effort: this.opts.claude?.effort,
      mock: !!this.opts.claude?.mock,
      engine: selectRunEngine(this.opts.claude?.engine || savedEngine),
    };
    const savedExec = this.opts.resume?.resumePoint?.execEnv;
    this.execEnvKind = selectExecEnv(this.opts.execEnv || savedExec?.kind || 'local');
    this._savedExecEnv = savedExec || null;
    this._execEnvDefault = this.opts.execEnvDefault === true;
    this.execEnv = null;
    this._execEnvRelease = null;
    this._modelForAll = this.opts.claude?.modelForAll === true
      || (savedClaude?.modelForAll === true && !this.opts.claude?.model && this.claude.engine === savedEngine);
    this._allowUnguardedEngine = !!this.opts.claude?.allowUnguardedEngine
      || (savedClaude?.allowUnguardedEngine === true && this.claude.engine === savedEngine);
    const pinnedElsewhere = manifestEngines(this.opts.resume?.resumePoint?.manifest).some((e) => e !== this.claude.engine);
    this._resumeEngineSwitch = this.opts.resume && (this.claude.engine !== savedEngine || (!!this.opts.claude?.engine && pinnedElsewhere))
      ? { from: savedEngine, to: this.claude.engine, pins: pinnedElsewhere }
      : null;
    this._staleResumeModel = null;
    this._staleResumeOwner = null;
    if (savedClaude && !this.claude.model && typeof savedClaude.model === 'string' && savedClaude.model) {
      const saved = savedClaude.model;
      const engine = this.claude.engine;
      const runs = modelRunsOn(saved, engine);
      const owner = runs === false ? engineOfModel(saved) : runs ? engine : null;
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
    if (this.opts.resume?.resumePoint?.mock === true) this.claude.mock = true;
    if (this.claude.permissionMode === 'dontAsk'
      && (this.claude.mock || isMockEnv())) {
      throw new Error('permissionMode "dontAsk" is reserved for the Chat runner in mock mode; a mock pipeline role spawned with it would take the ask mock and write no artifact');
    }
    this.agentsDir = this.opts.agentsDir || DEFAULT_AGENTS_DIR;
    this.auto = !!this.opts.auto;
    this.humanInLoop = !this.auto && this.opts.humanInLoop !== false;
    this.stepModels = null;
    this.guardrails = null;
    this.guardrailPermissionRules = null;
    this.guardrailHonorByKey = null;
    this.workflowId = this.opts.workflowId || DEFAULT_WORKFLOW_ID;
    if (capabilitiesOf(this.workflowId).needsWorkspace && !this.isWorkspace) {
      throw new Error('a Workspace scan workflow runs over a workspace only; start it from Workspaces › Create workspace');
    }
    this.guardrailsId = this.opts.guardrailsId || defaultGuardrailSetId();
    this._guardrailsNote = typeof this.opts.guardrailsNote === 'string' && this.opts.guardrailsNote ? this.opts.guardrailsNote : null;
    this.mcpOptOut = Array.isArray(this.opts.mcpOptOut) ? this.opts.mcpOptOut : [];
    this._initRunners(this.opts);

    this.workDir = this.projectDir;
    this.branchOpts = {
      source: (this.opts.branch && this.opts.branch.source) || null,
      feature: (this.opts.branch && this.opts.branch.feature) || null,
      resolves: validResolves(this.opts.branch && this.opts.branch.resolves),
      roundOf: validRoundOf(this.opts.branch && this.opts.branch.roundOf),
      mergeIn: validMergeIn(this.opts.branch && this.opts.branch.mergeIn),
      suggested: !!(this.opts.branch && this.opts.branch.suggested === true),
      legacy: !!(this.opts.branch && this.opts.branch.legacy === true),
    };
    if (this.opts.branch && this.opts.branch.sameAsSource === true) {
      this.branchOpts = { ...this.branchOpts, feature: null, sameAsSource: true };
    }
    this.syncOpts = runSyncOptions(this.opts.sync);
    this._syncStageOpen = false;
    this._syncStageFailed = false;
    this._syncing = 0;
    this._stageBeforeSync = null;
    this._createdSources = new Map();
    this.branchInfo = null;

    this.runRoot = null;
    this.runCwd = null;
    this.runRootMode = null;
    this.injectedPaths = {};
    this.runContext = null;
    this.mcpConfigPath = null;
    this.mcpServerGrants = [];
    this.mcpConfigServers = [];
    this.mcpLayer = null;
    this.skillLayer = null;

    this.abort = new AbortController();
    this._answeredBy = new Map();
    this.pauseRequested = false;
    this.pauseAbort = new AbortController();
    this._signalPause = null;
    this.pauseClass = null;
    this._net = null;
    this._netWaiters = 0;
    this._netProbe = this.opts.networkProbe || null;
    this._netClock = this.opts.networkClock || { now: () => Date.now(), sleep: sleepAbortable };
    this._confirmedModels = [];
    this._autoLimitResumes = 0;
    this._metricsIv = { questions: 0, pauses: 0, resumes: 0, pausedMs: 0, pausedAt: null, lastPauseReason: null, lastPauseDetail: null };
    this._metricsRecorded = false;
    this._setupDone = false;
    this._rehydrated = true;
    this._modeRecorded = false;
    this._pauseGate = null;
    this._resumeNodeSessions = null;
    this.resumeOpts = this.opts.resume || null;
    this.memoryScope = this.opts.memoryScope || this.resumeOpts?.resumePoint?.memoryScope || null;
    this.memoryOff = !this.memoryScope && !!(this.opts.noMemory || this.resumeOpts?.resumePoint?.noMemory);
    this.attachedRequirements = attachedList(this.opts.attachedRequirements ?? this.resumeOpts?.resumePoint?.attachedRequirements);
    {
      const wf = this.resumeOpts?.resumePoint?.workflowId || this.workflowId;
      const reason = validateMemoryScope({ workflowId: wf, memoryScope: this.memoryScope, isWorkspace: this.isWorkspace });
      if (reason) throw new Error(reason);
    }
    this.pendingQuestion = null;
    this._asksWaiting = 0;
    this._recovery = null;
    this._askTail = null;
    this._recoverySeq = 0;
    this.agentPrompts = null;
    this.memory = null;
    this.memoryBlock = '';
    this.memoryChanges = [];
    this._memoryWarned = new Set();
    this._memoryTail = null;
    this._memoryWrites = new Map();
    this._toolCallText = new Map();
    this._memoryUsage = new Map();
    this._pendingAudits = [];
    this.toolInstruction = '';
    const _gt = Number(this.opts.graphBuildTimeoutMs ?? process.env.WORCA_GRAPH_TIMEOUT_MS);
    this.graphBuildTimeoutMs = Number.isFinite(_gt) && _gt > 0 ? _gt : 600000;
    this._graphBuild = null;
    this._runSlot = null;
    this.checkpointRef = null;
    this.registry = null;
    this.extrasFiles = [];
    this.pipeline = null;
    this.logWriter = createRunLogWriter();
    this.telemetry = null;
    this.baseName = null;
    this.planDatePrefix = null;

    this._subAgentLabels = new Map();
    this._subAgentFallbackSeq = 0;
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
      stepper: null,
      setupStage: null,
      tools: null,
      checkpointRef: null,
      pipelineDir: null,
      totalCostUsd: 0,
      totalActiveMs: 0,
      elapsedMs: 0,
      elapsedSince: null,
      branch: this.workMode !== 'git' ? { workMode: this.workMode, runRootMode: 'detached' } : this._earlyBranch(),
      branches: {},
      checkpointRefs: {},
      memoryMount: null,
      memory: null,
      memoryRules: null,
      pauseReason: null,
      pauseDetail: null,
      limitEngine: null,
      limitResetAt: null,
      modelConfirm: null,
      limitModel: null,
      limitScope: null,
      subAgents: [],
      directions: null,
    };
    if (this.workMode !== 'git') this.state.workMode = this.workMode;
    if (this.opts.projectKey) this.state.projectKey = this.opts.projectKey;
    if (this._noProject) this.state.projectName = NO_PROJECT_NAME;

    const savedNight = this.resumeOpts?.resumePoint?.night || null;
    this._night = {
      optIn: savedNight?.optIn === true || this.opts.nightMode === true,
      override: this.opts.workflowTest === true ? 'off' : NIGHT_TOGGLES.includes(savedNight?.override) ? savedNight.override : 'auto',
      q: null, timer: null, openedAt: null, deciding: false,
      since: Number.isFinite(savedNight?.since) ? savedNight.since : null,
      decisions: new Map(),
      count: 0, flagged: 0,
      answers: 0, checks: 0,
      owner: typeof savedNight?.owner === 'string' ? savedNight.owner : null,
    };
    this._nightClock = this.opts.nightClock || { now: () => Date.now(), setTimeout: (fn, ms) => setTimeout(fn, ms), clearTimeout: (id) => clearTimeout(id) };
    this.state.night = this._nightSnapshot();
    this.state.networkWait = null;
  }

  getState() {
    return JSON.parse(JSON.stringify(this.state));
  }

  answer(id, payload, by = null) {
    const pq = this.pendingQuestion;
    const settle = (value) => {
      if (typeof by === 'string' && by) this._answeredBy.set(id, by);
      if (this._night && by !== NIGHT_ACTOR && by !== NETWORK_ACTOR) this._night.since = null;
      this._auditDecision(pq, value, typeof by === 'string' && by ? by : null);
    };
    if (!pq || pq.id !== id) {
      this._log('orchestrator', 'warn', `answer() ignored: no pending question with id ${id}`);
      return false;
    }
    if (pq.validate) {
      const out = pq.validate(payload, { by });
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

  stop(by = null) {
    if (ENDED_SET.has(this.state.status)) return;
    this._recordAction('stop', by);
    this._setStatus('stopped');
    try {
      this.abort.abort();
    } catch {}
    if (this.pendingQuestion) {
      const pq = this.pendingQuestion;
      this.pendingQuestion = null;
      pq.reject(abortError('stopped'));
    }
  }

  pause(by = null) {
    if (this.state.status !== 'running') return false;
    this._recordAction('pause', by);
    this.pauseRequested = true;
    this._setStatus('pausing');
    try {
      this.pauseAbort.abort();
    } catch {}
    if (this.pendingQuestion) {
      const pq = this.pendingQuestion;
      this.pendingQuestion = null;
      pq.reject(pauseErr());
    }
    return true;
  }

  pauseForDrain() {
    if (this.state.status !== 'running') return false;
    const la = this.state.lastAction;
    this._drainResumeAs = la && la.kind === 'resume' && typeof la.by === 'string' && la.by ? la.by : null;
    this._setPauseReason(REASON.DRAIN, 'Paused while worca was stopping');
    this._log('orchestrator', 'info', 'worca is stopping, pausing the run; resume continues from here');
    if (this.pipeline?.dir) appendAudit(this.pipeline.dir, 'Pipeline **paused**: worca was stopping.');
    return this.pause();
  }

  pauseForSignal(signal) {
    if (this.state.status === 'idle') { this._signalPause = signal; return true; }
    if (this.state.status !== 'running') return false;
    this._setPauseReason(REASON.TERMINATED, `the process received ${signal}`);
    this._log('orchestrator', 'info', `${signal} received, pausing the run; worca resume continues from here`);
    if (this.pipeline?.dir) appendAudit(this.pipeline.dir, `Pipeline **paused**: worca received ${signal}.`);
    return this.pause();
  }

  _recordAction(kind, by) {
    if (typeof by !== 'string' || !by) return;
    this.state.lastAction = { kind, by, at: new Date().toISOString() };
  }

  async _auditAction(kind, text) {
    const la = this.state.lastAction;
    const actor = la && la.kind === kind && typeof la.by === 'string' ? la.by : null;
    await appendAudit(this.pipeline.dir, `${text}${byActor(actor)}.`, { actor });
  }

  answeredBy(id) {
    return this._answeredBy.get(id) ?? null;
  }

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

  _pauseFor(reason, err, { nc = null, ctx = null, label = null, detail = null, cls = null, modelConfirm = null } = {}) {
    const where = label || nc?.key || ctx?.nodeId || 'orchestrator';
    const meta = ctx ? { nodeId: ctx.nodeId, executionId: ctx.executionId, cycle: ctx.ordinal } : {};
    const line = firstLine(err?.message || (err == null ? '' : String(err))) || 'unknown error';
    const hint = reason !== REASON.RECOVERABLE ? ''
      : cls === 'rate_limit' ? rateLimitHint(err) : brokerHint(err, cls);
    const freeDaily = reason === REASON.USAGE_LIMIT ? freeDailyHint(err, cachedFreeDailyCounts(currentBillTo())) : '';
    const text = detail ?? (reason === REASON.ERROR ? errorDetail(err)
      : reason === REASON.RECOVERABLE ? `${cls || 'recoverable'}: ${line}${hint ? `: ${hint}` : ''}` : (freeDaily || line));
    const named = err?.message ? { message: withCommandNames(err.message) } : typeof err === 'string' ? { message: withCommandNames(err) } : err;
    const shownLine = firstLine(named?.message || (named == null ? '' : String(named))) || 'unknown error';
    const shown = detail != null ? withCommandNames(detail) : (reason === REASON.ERROR ? errorDetail(named)
      : reason === REASON.RECOVERABLE ? `${cls || 'recoverable'}: ${shownLine}${hint ? `: ${hint}` : ''}` : (freeDaily || shownLine));
    if (cls === 'cli' && err?.message) this._log(where, 'warn', `cli error: ${clipMiddle(err.message, 500)}`, meta);
    if (reason === REASON.ERROR) {
      this._log(where, 'error', `${ctx ? 'execution' : 'run'} failed: ${clipMiddle(err?.message || err, 500)}`,
        { ...meta, ...(err?.stream ? { stream: err.stream } : {}) });
    }
    if (this.pauseRequested || this.state.status === 'stopped' || this.abort.signal.aborted) return false;
    const conn = reason === REASON.USAGE_LIMIT && ctx && !freeDaily ? this._limitConnection(nc, ctx?.role ?? null) : null;
    const limitEngine = conn?.kind === 'signin' ? this._stepEngine(nc, ctx?.role ?? null) : null;
    const limitText = conn && conn.kind !== 'signin' && !detail ? `${connectionLabel({ connection: conn })} limit: ${shown}` : shown;
    const auditLimitText = conn && conn.kind !== 'signin' && !detail ? `${connectionLabel({ connection: conn })} limit: ${text}` : text;
    const resetMs = reason === REASON.USAGE_LIMIT ? limitResetAt(err) : null;
    const recorded = this._setPauseReason(reason, limitText, limitEngine,
      resetMs != null ? new Date(resetMs).toISOString() : null);
    if (recorded && reason === REASON.RECOVERABLE && cls) this.pauseClass = cls;
    if (recorded) this._notePauseModel(reason, err, { ctx, modelConfirm });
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
      audit = `Pipeline **paused**: session/usage limit on ${where}: ${auditLimitText}. Resume after the reset${others.length ? `, or continue now on ${engineList(others)}` : ''}, or resume with another model.`;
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

  _confirmModelOnResume(rp) {
    const prev = Array.isArray(rp?.confirmedModels) ? rp.confirmedModels.filter((m) => typeof m === 'string' && m) : [];
    const confirm = typeof this.opts.confirmModel === 'string' && this.opts.confirmModel.trim() ? this.opts.confirmModel.trim() : null;
    this._confirmedModels = [...new Set([...prev, ...(confirm ? [confirm] : [])])];
    if (!confirm) return;
    const by = this.opts.resumedBy || null;
    this._recordAction('confirm-model', by);
    let label = confirm;
    try { label = modelLabelOf(confirm, { projectDir: this.projectDir }) || confirm; } catch { label = confirm; }
    if (this.pipeline?.id) appendAuditById(this.pipeline.id, `Pipeline **resumed**: continued on ${label} (premium)${byActor(by)}.`, { actor: by });
  }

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

  _premiumGate(nc, ctx) {
    if (nc?.kind !== 'agent') return;
    const model = ctx?.claudeOpts?.model;
    const source = ctx?.claudeOpts?.source || nc.modelSource;
    const v = preStepVerdict({ model, source, step: nc.meta?.displayName || nc.key || nc.nodeId, confirmed: this._confirmedModels,
      premium: (id) => isPremiumModel(id, { costOf: (m) => modelCostConfig(m) }) });
    if (!v.pause) return;
    const stepKey = ctx.attr?.stepKey ?? ctx.executionId ?? null;
    this._pauseFor(REASON.MODEL_CONFIRM, null, { nc, ctx, detail: v.detail,
      modelConfirm: { nodeId: nc.nodeId, stepKey, model: v.model, requested: model, at: 'pre' } });
    throw pauseErr();
  }

  run() {
    return withBillTo(this.opts.startedBy || currentBillTo(), async () => {
      try { return await this._run(); } finally { await this._startedReport; }
    });
  }

  async _run() {
    try {
      this.state.startedAt = new Date().toISOString();
      this._setStatus('running');

      const registry = loadAgentRegistry(this.agentsDir);
      this.registry = registry;
      let topology = await this._resolveTopology(registry);
      if (!topology?.manifest || !topology.agentKeys || !topology.workflow?.id) throw new Error('engine hook contract: _resolveTopology must return { manifest, agentKeys, workflow:{id,name} }');
      this._preflightAgentKeys(topology.agentKeys);
      this.state.stepper = topology.manifest;
      this._execEnvDefaultFallback();
      this._noteRunEngines();
      this._emit('state', this.getState());

      this.state.setupStage = 'Checking the setup';
      this._bookend('preflight', 'start');
      await this._ensureOpencodeDefaultModel();
      const [agentPrompts, tools, stepModels] = await Promise.all([
        this._loadAgentPrompts(),
        detectTools(this.projectDir),
        resolveStepModels(this.projectDir, this.claude.model, this.claude.engine || 'claude'),
      ]);
      this.agentPrompts = agentPrompts;
      this.toolInstruction = tools.instruction || '';
      this.state.tools = tools;
      this.stepModels = stepModels;
      await this._brokerPreflight(topology.manifest, stepModels);
      await this._resolveGuardrails();
      if (this._guardrailsNote) {
        this._log('orchestrator', 'warn', this._guardrailsNote);
        this._pendingAudits.push(`${this._guardrailsNote}.`);
      }
      await this._resolvePolicy();
      this._noteLocalTagDimensions();
      this._engineProjectRules = await this._engineChecks((m) => this.guardrailHonorByKey?.get(m.projectKey) !== false, { guardrails: this.guardrails });
      await this._engineMcpGate();
      this._pendingAudits.push(...this._engineGate());
      { const r = this.execEnvStartRefusal(); if (r) throw markTerminal(new Error(r)); }
      if (this.opts.execEnvFallback) this._log('exec-env', 'warn', this.opts.execEnvFallback);
      this._pendingAudits.push(...await this._sessionGate());
      this._log(
        'preflight',
        'info',
        tools.tool
          ? `Detected tool: ${tools.tool}${tools.kind ? ` (${tools.kind})` : ''}`
          : 'No knowledge-graph tooling detected',
      );

      const source = this.opts.source
        || (typeof this.opts.prompt === 'string' && this.opts.prompt
          ? { type: 'prompt', prompt: this.opts.prompt }
          : this.opts.promptFile
            ? { type: 'markdown', promptFile: this.opts.promptFile }
            : { type: 'prompt', prompt: '' });
      const input = await resolveTaskInput(source, { projectDir: this.projectDir });
      const att = await this._copyTaskAttachments(source, input);
      const ticketTitle = source.type === 'plugin' && !this.opts.titleLocked
        && (!this.opts.title || this.opts.title === sourcePlaceholderTitle(source))
        ? ticketRunTitle(input.sourceMeta) : null;
      if (ticketTitle) {
        this.opts.title = ticketTitle;
        this.opts.titleLocked = true;
        this.state.title = ticketTitle;
      }
      const reportTo = source.type !== 'plugin' && this.opts.reportTo && typeof this.opts.reportTo === 'object' ? this.opts.reportTo : null;
      const reportMeta = reportTo ? { plugin: reportTo.plugin, sourceId: reportTo.sourceId, taskId: reportTo.taskId, profile: reportTo.profile || null,
        inputs: reportTo.inputs && typeof reportTo.inputs === 'object' ? reportTo.inputs : null, url: reportTo.url ?? null, title: reportTo.title ?? null,
        ...(typeof reportTo.project === 'string' && reportTo.project ? { project: reportTo.project } : {}) } : null;
      try {
        this.pipeline = await createPipeline(this.projectDir, {
          promptText: att.promptText,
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
          planRef: this.opts.planRef ?? null,
          ...(this.opts.workflowTest === true ? { isTest: true } : {}),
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
        att.cleanup();
      }
      this.state.id = this.pipeline.id;
      this.state.pipelineDir = this.pipeline.dir;
      if (ticketTitle) this._emit('title', { title: ticketTitle, provisional: false, pipelineId: this.pipeline.id });
      this.logWriter.bind(this.pipeline.dir);
      this._bindTelemetry(this.pipeline.dir);
      recordArtifact(this.pipeline.id, RUN_LOG_KIND, RUN_LOG_FILE);
      this._logExtrasFailed(this.pipeline.extrasFailed);
      this.state.prompt = this.pipeline.promptText;
      this.state.guardrailsId = this.guardrailsId;
      this.state.startedBy = this.opts.startedBy || null;
      this.state.startedBySource = this.opts.startedBySource || null;
      if (typeof this.opts.rerunOf === 'string') this.state.rerunOf = resolveRerunOf(this.opts.rerunOf);
      if (this.pipeline.planRef) this.state.planRef = planRefState(this.pipeline.planRef);
      if (this.isWorkspace) {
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
          ...(m.workMode === 'folder' ? { workMode: 'folder' } : {}),
        }));
        this.state.checkpointRefs = {};
        this.state.branches = {};
        await this._freezeStoredMap();
      }
      if (!this.state.title) this.state.title = basename(this.pipeline.dir);
      this.state.titleProvisional = !this.opts.titleLocked;
      this.baseName = this._deriveBaseName(this.pipeline.promptText, this.state.title);
      this.planDatePrefix = today();
      this.state.baseName = this.baseName;
      this.state.datePrefix = this.planDatePrefix;
      await this._persist();
      this._startHeartbeat();
      this._artifact('pipeline', this.pipeline.dir);
      await appendAudit(this.pipeline.dir, `Pipeline created (id ${this.pipeline.id}).`);
      if (tools.tool) {
        await appendAudit(
          this.pipeline.dir,
          `Preflight: using **${tools.tool}**${tools.kind ? ` (${tools.kind})` : ''}.`,
        );
      }
      for (const line of this._pendingAudits.splice(0)) await appendAudit(this.pipeline.dir, line);

      await this._takeRunSlot();
      this._startedReport = this._reportToSource('started');

      if (this.isWorkspace) await this._ensureGitCheckpointAll();
      else await this._ensureGitCheckpoint();
      this._checkAbort();

      if (this.workMode === 'git') this._setupStage(WORKTREE_STAGE);
      await this._setupRunRoot();
      if (!this.resumeOpts) this._kickoffTitleGeneration();
      this._checkAbort();
      if (this.opts.trySetup && this.workMode === 'git' && !this.isWorkspace) await this._runTrySetup();
      if (this._testConnectors() === 'pretend' && this.workMode === 'git' && !this.isWorkspace) await this._pluginsOffInCheckout();

      const decided = await this._decideTopology();
      if (decided) topology = decided;
      if (decided) this._noteRunEngines();
      if (decided) for (const line of await this._sessionGate()) await appendAudit(this.pipeline.dir, line);
      this._checkAbort();

      this._setupStage('Building the knowledge graph');
      if (this.isWorkspace) await this._buildWorktreeGraphAll();
      else await this._buildWorktreeGraph();
      this._checkAbort();

      this._setupStage('Preparing the agents');
      const resolvedSkills = await this._gateSkillsAndAssets(topology.agentKeys);

      if (this.runRootMode === 'detached') {
        await this._assembleContext(resolvedSkills);
      } else {
        await this._resolveSkillsLegacy();
        await this._recordCapabilities();
      }
      this._checkAbort();
      await this._mountMemory();
      await this._registerEngineConfig();
      await this._startExecEnv();
      this._checkAbort();
      this._setupDone = true;
      this._endPreflight();

      await this._persist();
      this._emit('state', this.getState());
      await appendAudit(this.pipeline.dir, `Workflow: **${topology.workflow.name}** (${topology.workflow.id}).`);
      const dispatched = await this._engineRun({ resume: null });
      this._checkAbort();
      if (dispatched === 'paused') return await this._completePaused();
      if (dispatched === 'stopped') return await this._settleStopped();
      await this._finalizeWorkspaceScan();
      this._checkAbort();

      return await this._finishDone();
    } catch (err) {
      return await this._endOnError(err, { launch: true });
    } finally {
      const ended = this.state.status !== 'paused' && this.state.status !== 'pausing';
      await this._closeOut({ teardown: ended, execEnv: ended ? 'finish' : null, keepPolicy: ended });
    }
  }

  resume() {
    const who = currentBillTo();
    const starter = this.resumeOpts?.row?.started_by ?? this.opts.startedBy ?? null;
    if (this._night && awayPerPerson() && awayPersonKey(who)) this._night.owner = who;
    return withBillTo(who && who !== 'local' ? who : (starter || who), () => this._resume(), { owner: starter || who });
  }

  async _resume() {
    this._pausedHandoff = false; this._handedOff = false; this._pauseToken = null;
    const saved = this.resumeOpts;
    if (!saved?.row || !saved?.resumePoint) throw new Error('resume(): no saved pipeline provided');
    const { row, resumePoint: rp, steps } = saved;
    if (row.status !== 'paused' && row.status !== 'interrupted') {
      throw new Error(`resume(): pipeline is "${row.status}", not resumable`);
    }
    if (row.archived_at) throw new Error('resume(): pipeline is archived');
    const rehydrated = await this._engineRehydrate(rp);
    if (!rehydrated || typeof rehydrated.audit !== 'string' || !Array.isArray(rehydrated.memberWorktrees)) throw new Error('engine hook contract: _engineRehydrate must return { checkpointRef, memberWorktrees:[], audit }');
    const engineGateNodes = await this._engineResumeGate(rp);
    { const r = this.execEnvStartRefusal(); if (r) throw markTerminal(new Error(r)); }
    let resumeManifest = await readRunManifest(join(worcaHome(), 'runs', row.id), { strict: true });
    if (!claimForResume(row.id)) {
      const left = findPipelineRowById(row.id);
      const now = left?.archived_at ? 'archived' : left?.status ?? 'gone';
      throw Object.assign(new Error(`resume(): pipeline is "${now}", not resumable`), { code: 'RESUME_CLAIM_LOST', rowStatus: now });
    }
    this._setupDone = rp.setupIncomplete !== true;
    this._rehydrated = false;
    let attached = false;
    let mounted = false;
    try {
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
      const iv = rp.interventions && typeof rp.interventions === 'object' ? rp.interventions : {};
      const anchor = Date.parse(row.status === 'interrupted' ? (row.heartbeat_at || row.updated_at) : (iv.pausedAt || row.updated_at));
      const now = Date.now();
      const parkedMs = Number.isFinite(anchor) ? Math.max(0, now - anchor) : 0;
      this.state.steps = (steps || []).map((s) => {
        if (s.runningSince == null || !Number.isFinite(anchor)) return { ...s, runningSince: null };
        return { ...s, activeMs: (s.activeMs || 0) + Math.max(0, Math.min(anchor, now) - s.runningSince), runningSince: null };
      });
      this.state.totalActiveMs = sumStepActive(this.state.steps);
      this.state.elapsedMs = resumedElapsedMs({ elapsedMs: row.elapsed_ms, elapsedSince: row.elapsed_since, anchor, now, stepSum: this.state.totalActiveMs });
      this.state.elapsedSince = null;
      this.state.totalCostUsd = sumStepCosts(this.state.steps);
      if (saved.state?.sessionHosts && typeof saved.state.sessionHosts === 'object') this.state.sessionHosts = saved.state.sessionHosts;
      const savedFacts = saved.state?.progressFacts;
      if (savedFacts && typeof savedFacts === 'object') {
        this.state.progressFacts = { ...savedFacts, tasks: { ...(savedFacts.tasks || {}) }, reviews: { ...(savedFacts.reviews || {}) } };
      }
      if (Array.isArray(saved.state?.execEnvReview)) this.state.execEnvReview = saved.state.execEnvReview.map((x) => ({ ...x }));
      if (row.rerun_of) this.state.rerunOf = resolveRerunOf(row.rerun_of);
      const planRef = parsePlanRef(row.plan_ref);
      if (planRef) this.state.planRef = planRefState(planRef);
      this.baseName = row.base_name;
      this.planDatePrefix = row.date_prefix;
      this.pipeline = { id: row.id, dir: rp.pipelineDir, promptText: row.prompt || '', planRef };
      this.state.pipelineDir = rp.pipelineDir;
      this._startHeartbeat();
      this._nightSyncCounts();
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
      this._metricsIv = {
        questions: iv.questions | 0, pauses: iv.pauses | 0, resumes: (iv.resumes | 0) + 1,
        pausedMs: (Number.isFinite(iv.pausedMs) ? iv.pausedMs : 0) + parkedMs, pausedAt: null,
        lastPauseReason: iv.lastPauseReason ?? null, lastPauseDetail: iv.lastPauseDetail ?? null,
      };
      this._clearPauseReason();
      this._confirmModelOnResume(rp);
      this._net = rp.network && typeof rp.network.since === 'string'
        ? { since: rp.network.since, origin: rp.network.origin ?? null, ...(typeof rp.network.label === 'string' ? { label: rp.network.label } : {}), reachable: null, waiting: false } : null;
      const prevAuto = Number.isSafeInteger(rp.autoLimitResumes) ? rp.autoLimitResumes : 0;
      this._autoLimitResumes = this.opts.autoLimitResume ? prevAuto + 1 : 0;
      this.state.lastAction = null;
      this._recordAction('resume', this.opts.resumedBy || null);
      this.guardrailsId = rp.guardrailsId || 'permissive';
      this.state.guardrailsId = this.guardrailsId;
      this.mcpOptOut = Array.isArray(rp.mcpOptOut) ? rp.mcpOptOut : [];
      await this._resolveGuardrails();
      await this._resolvePolicy();
      this._noteLocalTagDimensions();
      for (const line of this._engineGate(engineGateNodes)) await appendAudit(this.pipeline.dir, line);
      this.toolInstruction = typeof rp.toolInstruction === 'string' ? rp.toolInstruction : (this.state.tools?.instruction || '');

      try {
        resumeManifest = await this._reattachCheckouts(row, rehydrated, { manifest: resumeManifest });
      } catch (err) {
        if (err?.code === CHECKOUT_GONE) attached = true;
        throw err;
      }
      attached = true;
      await this._freezeStoredMap();

      this.registry = loadAgentRegistry(this.agentsDir);
      this.agentPrompts = await this._loadAgentPrompts();

      if (this._resumeEngineSwitch?.pins) {
        if (rp.manifest) rp.manifest = manifestWithoutEngines(rp.manifest);
        if (this.state.stepper) this.state.stepper = manifestWithoutEngines(this.state.stepper);
      }
      this._checkAbort();
      this.state.resumePoint = runningPoint(rp);
      this._setStatus('running');
      await this._persist();
      this._startHeartbeat();
      await this._auditAction('resume', String(rehydrated.audit || '').replace(/\.\s*$/, ''));
      if (this.opts.resumeCause === 'network') this._log('orchestrator', 'info', 'network back; resumed');
      this._emit('state', this.getState());
      this._rehydrated = true;
      this._metricsIv.lastPauseReason = null;
      this._metricsIv.lastPauseDetail = null;
      if (this._signalPause) this.pauseForSignal(this._signalPause);

      await this._takeRunSlot();
      if (rp.setupIncomplete === true) {
        this.state.setupStage = 'Checking the setup';
        this._bookend('preflight', 'start');
      }
      await this._decideTopology({ resume: rp });
      this._checkAbort();

      let replayedSkills = null;
      if (rp.setupIncomplete === true) {
        this.state.titleProvisional = rp.titleProvisional === true;
        replayedSkills = await this._replaySetup();
        if (this.runRootMode === 'detached') resumeManifest = await readRunManifest(this.runRoot, { strict: true });
      }
      if (rp.setupIncomplete !== true) {
        if (this.isWorkspace) { if ([...this.toolInstructions.values()].some((v) => !v)) await this._buildWorktreeGraphAll(); }
        else if (!this.toolInstruction) await this._buildWorktreeGraph();
      }
      this._setupDone = true;
      this._endPreflight();

      if (this.runRootMode === 'detached') {
        await this._assembleContext(replayedSkills ?? (resumeManifest?.skillResolutions ?? new Map()));
        if (!resumeManifest && !replayedSkills) {
          await this._recordRunWarning(
            'run.json was missing or unparseable, so the bundle/plugin skills this run mounted ' +
            'could not be restored to the skill mount; real-dir and root skills were re-mounted ' +
            'normally. An agent that declares `requiresSkills` may not find its skill.',
          );
        }
      } else {
        await this._resolveSkillsLegacy({ resume: true });
        await this._recordCapabilities();
      }

      mounted = true;
      await this._mountMemory({ resume: true });
      await this._registerEngineConfig();
      await this._resumeExecEnv();

      const dispatched = await this._engineRun({ resume: rp, rehydrated });
      this._checkAbort();
      if (dispatched === 'paused') return await this._completePaused();
      if (dispatched === 'stopped') return await this._settleStopped();
      await this._finalizeWorkspaceScan();
      this._checkAbort();

      return await this._finishDone();
    } catch (err) {
      return await this._endOnError(err, { fallbackPoint: rp, leftMounts: attached && !mounted });
    } finally {
      const ended = this.state.status !== 'paused' && this.state.status !== 'pausing';
      await this._closeOut({ teardown: ended && attached, execEnv: ended ? 'finish' : null, keepPolicy: ended });
    }
  }

  async _finishDone() {
    this._setStatus('done');
    this.state.resumePoint = null;
    this._bookend('done', 'done');
    await this._finalizeDirections();
    await this._persist();
    await appendAudit(this.pipeline.dir, `Pipeline finished with status **done**.`);
    await this._buildResults();
    await this._stampDefrag();
    await this._reportToSource();
    await this._recordRunMetrics('done');
    this._emit('done', { status: 'done', pipelineDir: this.pipeline.dir });
    return { status: 'done', pipelineDir: this.pipeline.dir };
  }

  async _endOnError(err, { fallbackPoint = null, launch = false, leftMounts = false } = {}) {
    if ((isPause(err) || this.state.status === 'pausing') && this.state.status !== 'stopped') {
      if (!isPause(err) && !isAbort(err)) {
        this._log('orchestrator', 'error', `failed while pausing: ${clipMiddle(err?.message || err, 500)}`, err?.stream ? ERR_STREAM : null);
      }
      if (this.pipeline) {
        if (!this.state.resumePoint) this.state.resumePoint = fallbackPoint ?? this._enginePrePausePoint();
        return await this._completePaused();
      }
      if (launch) {
        this._setStatus('stopped');
        await this._finalizeDirections();
        this._emit('done', { status: 'stopped', pipelineDir: null });
        return { status: 'stopped', pipelineDir: null };
      }
    }
    if (leftMounts) await this._registerLeftMounts();
    if (isAbort(err) || this.state.status === 'stopped') return await this._settleStopped();
    if (this.pipeline) {
      try {
        const paused = await this._pauseForFailure(err, fallbackPoint);
        if (paused) return paused;
      } catch (err2) {
        this._log('orchestrator', 'error', `pause bookkeeping failed: ${err2?.message || err2}; ending the run as a launch error`);
        this.state.resumePoint = null;
      }
    } else if (launch) this._launchVerdict(err);
    if (this.state.status === 'stopped') return await this._settleStopped();
    this._setStatus('error');
    await this._finalizeDirections();
    const message = err?.message || String(err);
    this._emit('error', { message, ...(launch && err?.clash ? { clash: err.clash } : {}) });
    if (this.pipeline) {
      await this._persist();
      await appendAudit(this.pipeline.dir, `Pipeline **error**: ${message}`);
      await this._buildResults({ stage: true });
      await this._reportToSource();
    }
    await this._recordRunMetrics('error', err);
    this._emit('done', {
      status: 'error',
      pipelineDir: this.pipeline?.dir || null,
    });
    return { status: 'error', pipelineDir: this.pipeline?.dir || null, error: message };
  }

  async _closeOut({ teardown, execEnv = null, keepPolicy }) {
    this._stopHeartbeat();
    this._runSlot?.release(); this._runSlot = null;
    await this._stopGraphBuild();
    if (execEnv === 'finish') await this._finishExecEnv();
    else if (execEnv === 'drop') await this._dropSavedSandbox();
    if (teardown) await this._teardownRunRoot().catch((e) => this._log('worktree', 'warn', `teardown: ${firstLine(e?.message || e)}`));
    else if (execEnv) {
      await this._closeMcp();
      await runFolders.warnUnlistedCopies(this).catch(() => {});
    }
    if (keepPolicy) await this._keepCheckoutByPolicy().catch((e) => this._log('worktree', 'warn', `keep policy: ${e?.message || e}`));
    if (teardown) await this._checkBaseAfterRun().catch((e) => this._log('git', 'warn', `base check: ${e?.message || e}`));
    await this._closeTelemetry();
    await this.logWriter.close().catch(() => {});
  }

  _restoreRecordedShape(row) {
    const meta = parseJsonOr(row.workspace_meta, null);
    const recordedRaw = this.isWorkspace ? meta?.runRootMode : this.state.branch?.runRootMode;
    this._modeRecorded = !!recordedRaw;
    const recordedMode = recordedRaw || 'legacy';
    this.runRootMode = recordedMode === 'detached' || this.workMode === 'none' ? 'detached' : 'legacy';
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

  async _reattachCheckouts(row, rehydrated, { strict = true, manifest = null } = {}) {
    await this._loadTryExcludes();
    const meta = this._restoreRecordedShape(row);
    let resumeManifest = null;
    let refusal = null;
    const gone = (what, left) => {
      if (!strict) this._log('worktree', 'warn', `${what}; ${left}`);
      else refusal ??= Object.assign(new Error(`${what}; cannot resume`), { code: CHECKOUT_GONE });
    };
    const attached = () => { if (refusal) throw refusal; return resumeManifest; };
    if (this.runRootMode === 'detached') {
      resumeManifest = manifest ?? await readRunManifest(this.runRoot, { strict: true });
      if (resumeManifest?.injectedPaths) this.injectedPaths = injectedRecordsOf(resumeManifest);
    }

    if (this.workMode === 'folder' && !this.isWorkspace) {
      const key = this.members[0]?.projectKey;
      let copy = this.state.branch?.copyDir || null;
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
      let work = join(this.runRoot, WORK_DIR_NAME);
      if (!existsSync(work)) {
        if (!strict || this._setupDone) gone(`work folder missing: ${work}`, 'nothing to keep');
        work = null;
      }
      if (work && !(await ownWorkDir(work))) {
        gone(`work folder is not the run's own: ${work}`, 'nothing to keep');
        work = null;
      }
      if (work) { this.workDirs.set(NO_PROJECT_KEY, work); this.workDir = work; }
      this.checkpointRef = null;
      this.runCwd = work;
      return attached();
    }

    let wt = this.state.branch?.worktreeDir;
    if (wt && !mayBeThere(wt)) {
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
    this.runCwd = (this.runRootMode === 'detached' && this.isWorkspace)
      ? this.runRoot
      : (wt || null);

    if (this.isWorkspace && meta) {
      this.workspaceOverrides = await this._scanOverrides();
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
          this.branchInfos.set(p.projectKey, {
            worktreeDir: p.worktreeDir,
            branch: meta.branches?.[p.projectKey]?.feature,
            sourceBranch: meta.branches?.[p.projectKey]?.source,
            reusedExisting: true,
          });
        }
      }
    }
    await this._reconcileDiffBases();
    await runTeardown.checkBranchTips(this, row);
    return attached();
  }

  async _reconcileDiffBases() {
    const short = (s) => (s ? String(s).slice(0, 10) : 'none');
    try {
      let changed = false;
      for (const [key, dir] of this.workDirs.entries()) {
        const rec = this.state.branches?.[key];
        if (rec?.mergeIn || rec?.startHead) continue;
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
      if (!changed) return;
      this._mirrorPrimaryCheckpoint();
    } catch (err) {
      this._log('worktree', 'warn', `diff base check on resume failed: ${err?.message || err}`);
    }
  }

  stopPaused(by = null) {
    const who = currentBillTo();
    const starter = this.resumeOpts?.row?.started_by ?? this.opts.startedBy ?? null;
    return withBillTo(who && who !== 'local' ? who : (starter || who), () => this._stopPaused(by), { owner: starter || who });
  }

  async _stopPaused(by) {
    const saved = this.resumeOpts;
    if (!saved?.row || !saved?.resumePoint) throw new Error('stopPaused(): no saved pipeline provided');
    const { row, resumePoint: rp } = saved;
    if (!claimPausedForStop(row.id)) {
      throw Object.assign(new Error(`pipeline ${row.id} is no longer paused`), { code: 'NOT_PAUSED' });
    }
    let reattached = false;
    try {
      try {
        this._rehydratePausedState({ ...saved, state: readPipelineForResume(row.id)?.state || saved.state });
        this._recordAction('stop', by);
        this._restoreRecordedShape(row);
        const rehydrated = await this._engineRehydrate(rp);
        await this._reattachCheckouts(row, rehydrated, { strict: false });
        reattached = true;
        await this._engineCreditParked(rp, this._parkedKeys);
        await this._reattachMemoryForStop();
        try { await this._registerEngineConfig(); }
        catch (err) { this._log('orchestrator', 'warn', `stop: the engine's checkout config was not registered for removal (${err.message})`); }
      } catch (err) {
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

  _rehydratePausedState({ row, resumePoint: rp, state: snap }) {
    for (const [k, v] of Object.entries(snap || {})) if (!PAUSED_STATE_SKIP.has(k) && v !== undefined) this.state[k] = v;
    this._parkedKeys = new Set((this.state.steps || []).filter((s) => s.status === 'paused').map((s) => s.key));
    this.state.steps = (this.state.steps || []).map((s) => (s.status === 'paused' ? { ...s, status: 'stopped' } : s));
    this.state.totalCostUsd = sumStepCosts(this.state.steps);
    this.state.id = row.id;
    this.state.status = row.status;
    this.state.lastAction = null;
    this._clearPauseReason();
    this.baseName = row.base_name;
    this.planDatePrefix = row.date_prefix;
    this.workflowId = rp.workflowId || this.workflowId;
    this.pipeline = { id: row.id, dir: rp.pipelineDir, promptText: row.prompt || '', planRef: parsePlanRef(row.plan_ref) };
    this.state.pipelineDir = rp.pipelineDir;
    this._nightSyncCounts();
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

  async _registerLeftMounts() {
    const warn = (what) => (e) => this._log('orchestrator', 'warn', `resume: the ${what} was not registered for removal (${e?.message || e})`);
    if (!this.memory) await this._reattachMemoryForStop().catch(warn('memory copy'));
    await this._registerEngineConfig().catch(warn("engine's checkout config"));
  }

  async _reattachMemoryForStop() {
    if (!this.pipeline?.dir) return;
    const cwd = this.runCwd || null;
    const dirs = mountDirs({ members: this.members, isWorkspace: this.isWorkspace, memoryScope: this.memoryScope });
    const ledger = await this._checkedMemoryLedger({ cwd, mount: memoryWorkPath(this.pipeline.dir), dirs });
    if (!ledger) return;
    const scope = (this.runRoot && cwd === this.runRoot) ? 'runRoot'
      : ([...this.workDirs.entries()].find(([, d]) => d === cwd)?.[0] ?? null);
    if (scope) await this._registerMemoryMount(scope);
    this.memoryChanges = ledger.changes;
    this.state.memory = this.memorySummary();
    this.memory = { root: memoryRoot(), mount: ledger.mount, rules: null, dirs: ledger.dirs, baseline: ledger.baseline };
  }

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

  async _runTrySetup() { return tryProfileOf(this).setupStage(); }
  async _loadTryExcludes() { return tryProfileOf(this).excludes(); }
  async _untrackedDirs(cwd) { return tryProfileOf(this).untrackedDirs(cwd); }
  async _pluginsOffInCheckout() { return tryProfileOf(this).pluginsOff(); }

  _memberWorkMode(key) {
    if (!this.isWorkspace) return this.workMode;
    return this.memberByKey.get(key)?.workMode === 'folder' ? 'folder' : 'git';
  }
  _folderFilesFor(key) { return this.isWorkspace ? folderMemberFiles(this.pipeline.dir, key) : folderFiles(this.pipeline.dir); }
  _folderRecord(key) { return this.isWorkspace ? (this.state.branches?.[key] ?? null) : this.state.branch; }
  _folderRealDir(key) {
    const m = this.members.find((x) => x.projectKey === key);
    return this._folderRecord(key)?.realDir || (m?.projectDir ? resolve(m.projectDir) : null);
  }
  _mountLinks(key) { return this._folderRecord(key)?.mountLinks ?? null; }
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
  _leadsElsewhere(key, e, dir = this.workDirs?.get(key)) {
    const at = dir ? gitPathOf(dir, e.path) : e.path;
    if (!at || at === e.path) return false;
    if (!this._mountedAt) for (const k of Object.keys(this.injectedPaths ?? {})) this._noteMounts(k, { later: true });
    const was = this._mountedAt.get(`${key}\0${e.path}`);
    return !was || (was.at !== at && (!was.id || was.id !== entryId(join(dir, at))));
  }
  async _openCheckout(dir) {
    if (this.runRootMode !== 'detached') return openCheckout(dir);
    const id = this.pipeline?.id;
    const parts = resolve(dir).split(sep);
    const below = parts.slice(parts.lastIndexOf(id) + 1);
    if (!id || !parts.includes(id) || !(below.length === 0 || (below.length === 1 && below[0] === WORK_DIR_NAME) || (below.length === 2 && below[0] === 'repos'))) return null;
    return openFolder(join(worcaHome(), 'runs'), [id, ...below]);
  }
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
  async _removeMounts(key, dir) {
    if (!mayBeThere(dir)) return true;
    let why = "is not the run's own folder";
    const checkout = await this._openCheckout(dir).catch((err) => { why = `cannot be opened (${err.code})`; });
    if (!checkout) { await this._recordRunWarning(`the checkout at ${dir} ${why}; nothing was removed from it`); return false; }
    const failed = [];
    const refused = await removeInjectedPaths(checkout, this._injectedFor(key, dir), { links: this._mountLinks(key), failed }).finally(() => checkout.close());
    const left = refused.filter((p) => p !== MEMORY_RULES_REL || this.opts.resume || this._rulesIn === key);
    if (failed.length) await this._recordRunWarning(`${failed.map((f) => `\`${f.path}\` (${f.reason})`).join(', ')} could not be removed from the checkout at the end of the run.`);
    if (left.length) await this._recordRunWarning(`${left.map((p) => `\`${p}\``).join(', ')} left alone at the end of the run: the way there leaves the checkout through a link worca does not use (only one the project's own folder has too, to a place outside that folder).`);
    return !failed.length;
  }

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
  _primaryMirror(rec) {
    const { workMode, ...rest } = rec || {};
    return this.workMode === 'git' ? rest : { ...(rec || {}) };
  }
  _setFolderRecord(key, patch) {
    if (this.isWorkspace) {
      const branches = this.state.branches || {};
      this.state.branches = { ...branches, [key]: { ...(branches[key] || {}), ...patch } };
      if (key === this.members[0]?.projectKey) this.state.branch = this._primaryMirror(this.state.branches[key]);
      return;
    }
    this.state.branch = { ...(this.state.branch || {}), ...patch };
    this.state.branches = { ...(this.state.branches || {}), [key]: this.state.branch };
  }

  async _resolvePolicy() {
    this.policyRun = null;
    this._policyPersisted = false;
    this._policyWarned = new Set();
    if (this.workMode === 'none') return;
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
    try { installed = installedPluginsMap(); } catch {}
    let metricsRecord = null;
    try { const tm = readTeamMetricsPrefs(projectKey(this.projectDir)); metricsRecord = tm ? tm.record !== false : null; } catch {}
    const stepModels = Object.entries(this.stepModels || {}).map(([role, sel]) => ({ role, model: sel?.model }));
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
    if (this.isWorkspace && cap) {
      for (const m of this.members || []) {
        try {
          const mr = await resolveProjectPolicy(m.projectDir, { discover: false });
          if (!mr.ok || mr.home === r.home) continue;
          const mc = fieldsForRun(mr.doc)['cost.pipelineLimitUsd'];
          if (mc && mc.value < cap.value) this._log('policy', 'info', `member ${mr.from} carries a tighter pipeline cap ($${Number(mc.value).toFixed(2)}, ${mr.home}); the workspace policy applies to this run`);
        } catch {}
      }
    }
  }

  _policyTags() {
    if (this.resumeOpts && this.pipeline?.id) { try { return readRunTags(this.pipeline.id); } catch { return []; } }
    return Array.isArray(this.opts.tags) ? this.opts.tags : [];
  }

  _noteLocalTagDimensions() {
    if (this.policyRun?.fields?.['runs.tagDimensions']) return;
    let dims = [];
    try { dims = userTagDimensions(); } catch { return; }
    for (const d of missingRequired(dims, this._policyTags())) {
      this._log('policy', 'warn', `${d.label} (${d.key}) is a required tag in your Settings and was not set. The run proceeds.`);
    }
  }

  _persistPolicyState(patch = {}) {
    if (!this.pipeline?.id || !this.policyRun) return;
    const base = this._policyPersisted ? {} : { home: this.policyRun.home, sha: this.policyRun.sha, deviations: this.policyRun.deviations, unattended: this.policyRun.unattended };
    this._policyPersisted = true;
    try { writePolicyState(this.pipeline.id, { ...base, ...patch }); } catch (err) { this._log('policy', 'warn', `could not record policy state: ${err?.message || err}`); }
  }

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

  async _earlyHarnesses() {
    return { engines: [this.claude.engine || 'claude'], steps: {}, signInBlocked: null };
  }

  async _mcpLayerToJudge(layer) { return tryProfileOf(this).layerToJudge(layer); }

  async _engineGateNodes(_rp) {
    return [];
  }

  _spawnPermissionRules(engine = this.claude.engine || 'claude') {
    const rules = engine === 'claude'
      ? this.guardrailPermissionRules
      : mergePermissionRules(this.guardrailPermissionRules, this._engineProjectRules);
    return rules || undefined;
  }

  _limitConnection(nc, role = null) {
    const engine = this._stepEngine(nc, role);
    let model = null;
    try { model = nc ? (role ? this._rolePair(nc, role) : this._nodeModelPair(nc)).model : this._engineModel(this.claude.model); } catch { model = null; }
    return (model && modelConnection(model, { projectDir: this.projectDir })) || { kind: 'signin', engine };
  }

  _nodeModelPair(nc) { return this._onModelEfforts(this._stepEngine(nc), this._nodeModelPairOf(nc)); }

  _onModelEfforts(engine, pair) {
    if (engine !== 'codex' || !pair?.effort) return pair;
    return { ...pair, effort: codexEffortFor(pair.model, pair.effort, { cliDefault: pair.cliDefault === true }) || undefined };
  }

  _nodeModelPairOf(nc) {
    const engine = this._stepEngine(nc);
    if (this._modelForAll) {
      const all = this._engineModel(this.claude.model);
      if (all) return { model: all, effort: this.claude.effort ? (effortOn(this.claude.effort, this.claude.engine || 'claude') || undefined) : undefined, source: 'run' };
    }
    if (nc?.modelSource === 'worca-default' && this._sessionHostModelOf(nc.nodeId)) return { model: undefined, effort: nc.effort };
    const own = this._engineModel(nc?.model, engine);
    if (own) return { model: own, effort: nc.effort ? (effortOn(nc.effort, engine) || undefined) : nc.effort };
    const run = this._engineModel(this.claude.model, engine);
    const effort = nc?.model ? undefined : nc?.effort;
    if (run || this._modelForAll || !nc) return { model: run, effort };
    if (nc.modelSource === 'cli-decides') return engine === 'codex' ? { model: undefined, effort, cliDefault: true } : { model: undefined, effort };
    if (nc.modelSource !== null && ROLE_DEFAULT_HARNESSES.includes(engine) && !this._sessionHostModelOf(nc.nodeId)) {
      const role = roleOf(`steps.${nc.authoredKey || nc.key || ''}`, { name: nc.meta?.displayName || '' });
      const dflt = roleDefaultFor(engine, role, { claudeAuth: roleAuthState() });
      const model = dflt ? this._engineModel(dflt.model, engine) : undefined;
      if (model) return { model, effort, source: 'worca-default' };
    }
    return { model: undefined, effort };
  }

  _sessionHostModelOf(nodeId) {
    if (!nodeId || this._sessionsDisabled || !this._sessionSpecs?.length) return null;
    const spec = this._sessionSpecs.find((s) => s.members?.includes(nodeId));
    if (!spec?.settings?.hostModel) return null;
    const mode = this._sessionDecisions?.get(spec.sid)?.mode;
    return mode === 'separate' ? null : spec.settings.hostModel;
  }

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

  async _jobModel(job, { withRunModel = false, own, claudeAuth, explicit = null } = {}) {
    const dir = this._settingsScope();
    const scope = dir ? { projectDir: dir, ...(this.pipeline?.projectKey ? { projectKey: this.pipeline.projectKey } : {}) } : { workspace: true };
    return modelForJob(job, {
      engine: this._helperEngine(), scope, ...(own !== undefined ? { own } : {}), ...(explicit ? { explicit } : {}),
      ...(claudeAuth ? { claudeAuth, probeAuth: async () => claudeAuth } : {}),
      runModel: withRunModel ? this._helperRunModel() : null,
    });
  }

  _helperRunModel() {
    const runEngine = this.claude.engine || 'claude';
    const engine = this._helperEngine();
    if (engine !== runEngine) return null;
    return (engine === 'copilot' ? this._engineModel(this.claude.model || undefined)
      : modelForEngine(this.claude.model || null, engine, { projectDir: this.projectDir })) || null;
  }

  _helperEngine() { return helperEngineFor(this.claude.engine || 'claude'); }
  _helperSpawn() {
    const engine = this._helperEngine();
    return { engine, ...(engine === (this.claude.engine || 'claude') && this.claude.bin ? { bin: this.claude.bin } : {}) };
  }

  _claudeCallModel() {
    return modelForEngine(this.claude.model || null, 'claude', { projectDir: this.projectDir }) || null;
  }

  _cliTextOpts(finding) {
    return { label: engineLabel(finding.engine), command: cliTarget(finding.engine).command, surface: 'notice' };
  }

  _stepEngine(nc, role = null) {
    const dflt = this.claude.engine || 'claude';
    if (!nc || this._resumeEngineSwitch || this._modelForAll) return dflt;
    const pick = role && nc.roles && typeof nc.roles === 'object' ? nc.roles[role] : null;
    if (pick && typeof pick.engine === 'string' && pick.engine && pick.model && this._engineModel(pick.model, pick.engine)) return pick.engine;
    return typeof nc.engine === 'string' && nc.engine ? nc.engine : dflt;
  }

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
      set = await readGuardrailSet('permissive');
    }
    const honor = set.settings.honorProjectSettings !== false;
    this.guardrailHonorByKey = new Map(this.members.map((m) => [m.projectKey, honor]));
    this.guardrails = unionGuardrails([set.settings]);
    this.guardrailPermissionRules = guardrailsToPermissionRules(this.guardrails);
  }

  async _assembleContext(resolvedSkills) {
    const prior = this.runRoot ? await readRunManifest(this.runRoot) : null;
    const alreadyReported = new Set(prior?.warnings ?? []);
    let reg = null;
    const standIn = tryProfileOf(this).mcpStandIn();
    const harnessPlan = this._harnessPlan();
    const skillPlan = harnessPlan.engines.some((e) => e !== 'claude') ? await this._planSkills() : null;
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
        branch: this.branchInfos.get(m.projectKey)?.branch || null,
        checkpointRef: this.checkpointRefs?.[m.projectKey] || null,
        workMode: this._memberWorkMode(m.projectKey),
        mountLinks: this._mountLinks(m.projectKey),
        ...(shippedFiles.has(m.projectKey) ? { shippedFiles: shippedFiles.get(m.projectKey) } : {}),
      })),
      projectsRoot: getProjectsRoot(), projectsRootIsDefault: projectsRootSource() === 'default',
      isWorkspace: this.isWorkspace,
      requiredSkillResolutions: resolvedSkills,
      graphInstructions: this.toolInstructions,
      homeDir: homedir(),
      honorByKey: this.guardrailHonorByKey,
      agentIsolated: !!agentIdentity(),
      settingsScope: this._settingsScope(),
      engine: this.claude.engine || 'claude',
      engines: harnessPlan.engines,
      setSkills: this._setSkillSources(skillPlan),
      registry: async (taken) => (reg = await this._resolveMcp(taken)),
      ...(standIn ? { mcpStandIn: standIn.swap, copyMount: true } : {}),
      ...(this._tryGitEnv() ? { gitEnv: this._tryGitEnv() } : {}),
    });
    this.runContext = rc;
    if (rc?.projectPermissions) {
      this.guardrailPermissionRules = mergePermissionRules(this.guardrailPermissionRules, rc.projectPermissions);
    }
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
    if (reg && this.policyRun) {
      const found = mcpDeviations(this.policyRun.fields, reg.result, (s) => skipReasonText(s, reg.catalog));
      for (const d of found) {
        this.policyRun.deviations.push(d.code);
        this._log('policy', 'warn', `off-policy: ${d.text}`);
      }
      if (found.length) this._persistPolicyState({ deviations: [...this.policyRun.deviations] });
    }
    const lost = Object.entries(prior?.mcpStatus || {})
      .map(([name, status]) => mcpStatusWarning(name, status, this.mcpLayer?.copies.find((c) => c.name === name)?.setName))
      .filter(Boolean);
    const named = (prior?.warnings || []).filter((w) => w.startsWith(`${MCP_NAME_WARNING}; `));
    if (named.length) this._mcpNameWarned = true;
    lost.push(...named);
    lost.push(...(prior?.warnings || []).filter((w) => FOLDER_COPY_WARNING_RE.test(w)));
    if (lost.length) await updateRunManifest(this.runRoot, { warnings: [...rc.warnings, ...lost] });
    await updateRunManifest(this.runRoot, {
      guardrails: {
        envScrub: !!this.guardrails?.envScrub,
        denyCount: this.guardrailPermissionRules?.deny?.length || 0,
        protectedCount: this.guardrails?.protectedPaths?.length || 0,
        guardrailsId: this.guardrailsId,
      },
    });
    this.injectedPaths = rc.injectedPaths;
    for (const key of Object.keys(this.injectedPaths ?? {})) this._noteMounts(key);
    this.mcpConfigPath = rc.mcpConfigPath;
    this.mcpConfigServers = rc.mcpConfigServers || [];
    this.mcpServerGrants = MCP_GRANT_MODE === 'server'
      ? rc.mcpServerNames.map((s) => `mcp__${s}`)
      : [];
    for (const w of rc.warnings) {
      if (alreadyReported.has(w)) continue;
      this._log('context', 'warn', w);
    }
    for (const w of this._engineMcpWarnings(rc)) if (!alreadyReported.has(w)) await this._recordRunWarning(w);
    await this._recordCapabilities();
    await this._resolveSkills({ reported: alreadyReported, plan: skillPlan, mountedAs: rc.skillMountDir ? rc.setSkillNames : null });
    await tryProfileOf(this).skillHooksOff(rc);
    await appendAudit(this.pipeline.dir, renderContextAudit(rc, this.skillLayer));
    return rc;
  }

  _isTestTry() { return tryProfileOf(this).isTry(); }
  _testConnectors() { return tryProfileOf(this).connectors(); }
  _tryGuard() { return tryProfileOf(this).guard(); }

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

  _registryTarget() {
    const m = this.members[0];
    return this.isWorkspace
      ? { teamKey: `ws:${this.workspace.id}`, target: { kind: 'workspace', id: this.workspace.id, name: this.workspace.name, members: this.members.map((x) => ({ key: x.projectKey, name: x.projectName })), rank: 0 } }
      : { teamKey: m.projectKey, target: { kind: 'project', key: m.projectKey, name: m.projectName, rank: 0 } };
  }

  _skillRegistry(opts) { return resolveSkillRegistry(opts); }

  _skillDeviations(fields, result, describe) { return skillDeviations(fields, result, describe); }

  _skillHostFacts() {
    try { return skillHostFacts(); } catch { return { installedPluginNames: [], sideloadDisabled: false }; }
  }

  _claudeBin() { return ((this.claude?.engine || 'claude') === 'claude' && this.claude?.bin) || CLAUDE_DEFAULT_BIN; }

  _claudeCaps() { return (this._capsProbe ||= probeClaudeCapabilities(this._claudeBin())); }

  async _pluginDirSupported() {
    if (this.claude.mock) return true;
    return (await this._claudeCaps()).pluginDir === true;
  }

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
    if (this.policyRun) {
      try {
        const found = this._skillDeviations(this.policyRun.fields, result, (s) => skillSkipReasonText(s));
        for (const d of found) {
          this.policyRun.deviations.push(d.code);
          this._log('policy', 'warn', `off-policy: ${d.text}`);
        }
        if (found.length) this._persistPolicyState({ deviations: [...this.policyRun.deviations] });
      } catch (err) {
        this._log('policy', 'warn', `skill deviations not checked: ${firstLine(err)}`);
      }
    }
    const mounted = Array.isArray(result?.mounted) ? result.mounted : [];
    const skipped = Array.isArray(result?.skipped) ? result.skipped : [];
    if (!mounted.length && !skipped.length) return { none: true, warning: null };
    const blocked = !mounted.length || !this._harnessPlan().engines.includes('claude') ? null
      : this._skillHostFacts().sideloadDisabled ? 'sideload-disabled'
      : (await this._pluginDirSupported()) ? null : 'cli-no-plugin-dir';
    let mount = { base: null, pluginDirs: [], plugins: [], failed: [] };
    try {
      if (mounted.length && !blocked) {
        mount = await materializeSkillMount({ result, base });
        if (!mount.pluginDirs.length) throw new Error(mount.failed?.[0]?.error || 'no skill could be copied');
      } else await removeFolderTree(join(worcaHome(), 'store'), base);
    } catch (err) {
      return { none: true, warning: `skills from sets not loaded: could not prepare ${base}: ${firstLine(err)}` };
    }
    return { result, mounted, skipped, blocked, mount };
  }

  _setSkillSources(plan) {
    if (!this._harnessPlan().engines.some((e) => e !== 'claude') || !plan || plan.none || plan.blocked) return [];
    return (plan.mount.plugins || []).flatMap((p) => p.skills.map((name) => {
      const m = plan.mounted.find((x) => x.pluginName === p.pluginName && x.name === name);
      return { key: `${p.pluginName}:${name}`, name, source: join(p.dir, 'skills', name), prefix: `${m?.setSlug || p.pluginName}-`, origin: `set ${m?.setName ?? p.pluginName}` };
    }));
  }

  async _resolveSkills({ reported = new Set(), plan = null, mountedAs = null } = {}) {
    this.skillLayer = null;
    plan ??= await this._planSkills();
    if (plan.none && plan.quiet) return null;
    const base = join(this.pipeline.dir, 'skills');
    if (plan.none) {
      const warning = plan.warning;
      await removeFolderTree(join(worcaHome(), 'store'), base).catch(() => {});
      delete this.state.skillMount;
      if (warning && !reported.has(warning)) this._log('skills', 'warn', warning);
      await appendRunManifestWarnings(this.runRoot, warning ? [warning] : [], { skillMount: undefined });
      return null;
    }
    const { result, mounted, skipped, mount } = plan;
    const engine = this.claude.engine || 'claude';
    const U = this._harnessPlan().engines;
    const onEngine = U.some((e) => e !== 'claude');
    const onClaude = U.includes('claude');
    const blocked = plan.blocked || (onEngine && mounted.length && !mountedAs ? 'engine-no-skill-mount' : null);
    const firstLine = (err) => String(err?.message || err).split('\n')[0];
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
    const lines = blocked ? [`skills from sets not loaded: ${skillLayerText(blocked, engine)}`] : [];
    for (const p of plugins) {
      if (blocked || !onClaude || !p.renamedPlugin) continue;
      const slug = mounted.find((m) => m.setId === p.setId)?.setSlug || 'general';
      lines.push(`set ${p.setName} loads as \`${p.pluginName}:\` here; a Claude Code plugin named ${slug} is installed`);
    }
    for (const s of skipped) if (SKILL_PROBLEM_REASONS.includes(s.reason)) lines.push(skillSkipMessage(s));
    for (const s of notCopied) lines.push(`${s.qualifiedName} in ${s.setName} not loaded: ${s.why}`);
    if (agentNames) {
      const hooked = kept.filter((m) => this._skillDeclaresHooks(join(mount.base, m.pluginName, 'skills', m.name)))
        .map((m) => mountedAs[`${m.pluginName}:${m.name}`]);
      if (hooked.length) lines.push(skillHooksIgnoredText(engine, hooked));
    }
    for (const w of lines) if (!reported.has(w)) this._log('skills', 'warn', w);
    await appendRunManifestWarnings(this.runRoot, lines, { skillMount: record });
    return this.skillLayer;
  }

  _skillDeclaresHooks(dir) {
    try { return !!skillMdFields(readRegularTextSync(join(dir, 'SKILL.md')))?.hooks; } catch { return false; }
  }

  onSkillSideloadRefused() {
    if (!this.skillLayer || this.skillLayer.blocked) return;
    this.skillLayer = { ...this.skillLayer, pluginDirs: [], blocked: 'sideload-disabled' };
    const record = this.state.skillMount
      ? { ...this.state.skillMount, layer: { blocked: 'sideload-disabled', text: skillLayerText('sideload-disabled') } } : null;
    if (record) this.state.skillMount = record;
    const line = "skills from sets not loaded: this machine's Claude Code refuses --plugin-dir";
    this._log('skills', 'warn', line);
    if (this.pipeline?.dir) appendAudit(this.pipeline.dir, "Set skills dropped: this machine's Claude Code refuses --plugin-dir; later agents run without them.");
    this._emit('state', this.getState());
    this._queueManifestWrite(() => appendRunManifestWarnings(this.runRoot, [line], record ? { skillMount: record } : {}));
  }

  async _resolveSkillsLegacy({ resume = false } = {}) {
    const reported = new Set();
    if (resume) {
      const log = await readRegularText(join(this.pipeline.dir, RUN_LOG_FILE)).catch(() => '');
      for (const l of log.split('\n')) {
        try { const e = JSON.parse(l); if (e?.source === 'skills' && e.level === 'warn') reported.add(e.text); } catch {}
      }
    }
    const layer = await this._resolveSkills({ reported });
    if (layer) await appendAudit(this.pipeline.dir, `Skills: ${renderSkillAudit(layer)}.`);
  }

  _mcpModels() {
    const models = manifestModels(this.state.stepper);
    for (const s of Object.values(this.stepModels || {})) if (typeof s?.model === 'string' && s.model.trim()) models.add(s.model.trim());
    if (this.claude.model) models.add(this.claude.model);
    return models;
  }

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

  async _recordCapabilities() {
    if (this.claude.mock) {
      this._subagentPromptFile = false;
      if (!this.runRoot) return;
      await updateRunManifest(this.runRoot, {
        capabilities: { mcpGrants: MCP_GRANT_MODE, mcpConfig: null, version: null, probed: false },
      });
      return;
    }
    if (!this._harnessPlan().engines.includes('claude')) {
      this._subagentPromptFile = false;
      if (!this.runRoot) return;
      await updateRunManifest(this.runRoot, {
        capabilities: { mcpGrants: MCP_GRANT_MODE, mcpConfig: null, version: null, probed: false, engine: this.claude.engine },
      });
      return;
    }
    const caps = await this._claudeCaps();
    this._subagentPromptFile = caps.subagentPromptFile === true;
    if (!this.runRoot) return;
    if (this.opts.workflowTest === true) this._tryGuardStructured = tryProfileOf(this).readsStructuredDeny(caps.version);
    this._thinkingDisplay = caps.thinkingDisplay === true ? 'summarized' : null;
    if (caps.version === null) {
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

  _buildWorktreeGraph() { return codeGraph.buildWorktreeGraph(this); }
  _buildSandboxGraph() { return codeGraph.buildSandboxGraph(this); }
  _skipCodeGraph() { return codeGraph.skipCodeGraph(this); }
  _buildWorktreeGraphAll() { return codeGraph.buildWorktreeGraphAll(this); }
  _startGraphBuild(builds) { return codeGraph.startGraphBuild(this, builds); }
  _stopGraphBuild() { return codeGraph.stopGraphBuild(this); }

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

  _isWorkspaceScan() {
    return this.isWorkspace && capabilitiesOf(this.workflowId).readOnlyBranches;
  }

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

  async _finalizeWorkspaceScan() {
    if (!this._isWorkspaceScan() || !this.pipeline) return;
    const res = await finalizeWorkspaceScan({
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

  async _brokerPreflight(manifest, stepModels) {
    if (!brokerEnabled() || mockEnabled({ mock: this.claude.mock })) return;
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
    if (!models.size) models.add(roleDefaultFor('claude', 'everyday').model);
    try { await syncPluginSlots(); } catch {}
    let status;
    try { status = (await personSlots(person === 'local' || !person ? (process.env.WORCA_BROKER_SYSTEM_BILL_TO || 'local') : person)).slots || []; } catch { return; }
    const r = missingCredentials([...models], modelSlot, status);
    if (r.missing.length || r.errors.length) {
      throw Object.assign(new Error(`Preflight failed: ${describeMissing(r, info.publicUrl)}`), { errorClass: 'auth' });
    }
  }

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

  _pipelineCaps() {
    const teamFields = this.policyRun?.fields || {};
    const spentHere = Math.max(this.state.totalCostUsd || 0, sumStepCosts(this.state.steps));
    const teamPipe = teamFields['cost.pipelineLimitUsd'] || null;
    const pipe = effectiveCap({ local: pipelineCostLimitUsd(this._settingsScope()), team: teamPipe });
    const ownCap = pipe.binding === 'team' ? null : pipe.cap;
    return { spentHere, ownCap, teamPipe };
  }

  _remainingPipelineBudgetUsd({ models = [] } = {}) {
    if (!this.pipeline?.id) return null;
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

  _checkCostLimits() {
    if (!this.pipeline?.id) return;
    this._persistPolicyState();
    const teamFields = this.policyRun?.fields || {};
    const home = this.policyRun?.home || null;
    const { spentHere, ownCap, teamPipe } = this._pipelineCaps();
    if (ownCap != null && spentHere >= ownCap && !readCostCapOverride(this.pipeline.id)) {
      this._capReached(REASON.COST_PIPELINE,
        `pipeline cost limit reached (${overCapText(spentHere, ownCap)})`);
    }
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

  _effectiveResetPeriod() {
    const stored = readRawSettings().costLimitResetPeriod;
    if (stored === 'weekly' || stored === 'monthly') return stored;
    const team = this.policyRun?.fields?.['cost.resetPeriod'];
    return team && (team.value === 'weekly' || team.value === 'monthly') ? team.value : costLimitResetPeriod();
  }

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
        this._emit('night-decision', { id: q.id, kind: q.kind, record: rec });
      }
      return;
    }
    this._capReached(reason, detail);
  }

  _teamCapContinues(team) {
    const breach = team?.onBreach || 'pause';
    const nightOverride = !this.auto && breach !== 'warn' && this._nightActiveNow()
      && effectiveNightConfig(this.projectDir).config.allowCostCapOverride === true;
    return { continues: breach === 'warn' || this.auto || nightOverride, breach, nightOverride };
  }

  _capReached(code, detail) {
    const verdict = resolveFailure({ site: 'budget', cls: code, auto: this.auto });
    if (verdict.outcome === 'pause') {
      this._pauseFor(verdict.reason, null, { detail });
      throw pauseErr();
    }
    throw markTerminal(new Error(detail));
  }

  async _recover({ node, cls, err, attempt, model = null }) {
    const verdict = resolveFailure({ site: 'node', cls, auto: this.auto, attempt });
    const net = cls === 'network' ? await this._networkCheck(model) : null;
    const waitNow = !!(net && !net.reachable);
    if (!waitNow && verdict.outcome !== 'retry' && verdict.outcome !== 'prompt') return verdict;
    this._log(node.key, 'warn', `recoverable ${cls} error: ${err.message}`, err?.stream ? ERR_STREAM : null);
    await appendAudit(this.pipeline.dir, `Recoverable **${cls}** error on ${node.key}: ${firstLine(err.message)}`);

    if (waitNow && this.auto) {
      const out = await this._networkWait(node.key, net);
      if (out === 'back') {
        this._log(node.key, 'info', `network back; retrying ${node.key}`);
        await appendAudit(this.pipeline.dir, `Network back: ${net.host} answers again; retrying ${node.key}${byActor(NETWORK_ACTOR)}.`, { actor: NETWORK_ACTOR });
        return { outcome: 'retry', reset: true };
      }
      if (out === 'aborted') return { outcome: 'retry' };
      if (out === 'timeout') {
        this._log(node.key, 'warn', `network still down after ${untilText(net.maxWaitMs)}; pausing (the max wait is reached)`);
        if (net.finding) err.cliFinding = net.finding;
        return resolveFailure({ site: 'node', cls, auto: true, attempt: Number.MAX_SAFE_INTEGER });
      }
    }
    if (waitNow && !this.auto) return this._networkPrompt({ node, cls, err, attempt, verdict, net });

    if (verdict.outcome === 'retry') {
      const delayMs = recoveryDelayMs({ cls, attempt, err });
      this._log(node.key, 'warn', `${cls}: retrying in ${Math.round(delayMs / 100) / 10}s (retry ${attempt}/${RECOVERY_MAX_AUTO_ATTEMPTS})`);
      await this._backoff(attempt, this.pauseAbort.signal, { cls, err, delayMs });
      return verdict;
    }
    if (verdict.outcome !== 'prompt') return verdict;
    return this._promptRecovery({ cls, err, attempt, verdict });
  }

  async _promptRecovery({ cls, err, attempt, verdict, network = null }) {
    this._recovery ||= new Map();
    if (!this._recovery.has(cls)) {
      const finding = cls === 'cli' || cls === 'network' ? err?.cliFinding || null : null;
      const noRetry = !!finding && findingText(finding).restart;
      const message = finding ? noticeLine(finding, this._cliTextOpts(finding)) : firstLine(err.message);
      const options = noRetry ? verdict.options.filter((o) => o.id !== 'retry') : verdict.options;
      const p = this._enqueueRecoveryPrompt(cls, message, options, attempt, network, finding)
        .finally(() => { if (this._recovery) this._recovery.delete(cls); });
      this._recovery.set(cls, p);
    }
    let answer = await this._recovery.get(cls);
    if (answer === 'retry' && cls === 'cli' && err?.cliFinding && findingText(err.cliFinding).restart) answer = 'giveup';
    return resolveFailure({ site: 'node', cls, auto: this.auto, attempt, answer });
  }

  _networkPrompt({ node, cls, err, attempt, verdict, net }) {
    const until = Date.parse(this._net.since) + net.maxWaitMs;
    if (net.finding) err.cliFinding = net.finding;
    this._log(node.key, 'warn', `waiting for network… ${net.host} is unreachable; worca retries by itself when it answers (until ${hhmm(until)}), or pick Retry / Pause`);
    return this._promptRecovery({ cls, err, attempt, verdict,
      network: { nodeKey: node.key, origin: net.origin, host: net.host, since: this._net.since, until: new Date(until).toISOString(), maxWaitMs: net.maxWaitMs } });
  }

  _enqueueRecoveryPrompt(cls, message, options, attempt = 1, network = null, finding = null) {
    const run = () => {
      const id = `recovery-${cls}-${this._recoveryNonce()}`;
      const asked = this._ask({
        id, kind: 'recovery',
        recovery: { cls, message, options, attempt, ...(finding ? { finding } : {}), ...(network ? { network: { host: network.host, since: network.since, until: network.until } } : {}) },
      });
      const disarm = network ? this._armNetworkAnswer(id, network) : null;
      return asked.finally(() => disarm?.()).then((ans) => answerFromDecision(ans && ans.decision));
    };
    return this._enqueueAsk(run);
  }

  _runSignal(extra = null) {
    return AbortSignal.any([this.abort.signal, this.pauseAbort.signal, ...(extra ? [extra] : [])]);
  }

  async _networkCheck(model) {
    const cfg = effectiveNetworkWait();
    if (!cfg.enabled) return null;
    if (this.claude.mock && !this._netProbe) return null;
    const target = probeTargetForModel(model);
    if (!target) return null;
    const label = target.via === 'ambient' ? (target.file ? `${target.variable} in ${target.file}` : target.variable) : hostOf(target.origin);
    this._net ||= { since: new Date(this._netClock.now()).toISOString(), origin: target.origin, label, reachable: null, waiting: false };
    let reachable;
    try { reachable = await this._probeOnce(target.origin, this._runSignal()); }
    catch { return null; }
    this._net.origin = target.origin;
    this._net.label = label;
    this._net.reachable = reachable;
    return { origin: target.origin, host: label, reachable, maxWaitMs: cfg.maxWaitMs, finding: reachable ? null : addressFinding(target) };
  }

  _probeOnce(origin, signal) {
    return this._netProbe ? this._netProbe(origin, { signal }) : probeReachable(origin, { signal });
  }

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
      this._log(nodeKey, 'warn', `network wait failed (${e?.message || e}); falling back to the usual retries`);
      out = 'disabled';
    } finally {
      this._publishNetworkWait(nodeKey, until, -1);
    }
    if (this._net) this._net.reachable = out === 'back' ? true : out === 'timeout' ? false : this._net.reachable;
    return out;
  }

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
      if (this.pendingQuestion?.id !== id || !effectiveNetworkWait().enabled) return;
      if (this._net) this._net.reachable = true;
      this._log(network.nodeKey, 'info', `network back: ${network.host} answers again; retrying for you`);
      if (this.answer(id, { decision: 'retry' }, NETWORK_ACTOR)) this._emit('recovery-auto', { id, kind: 'recovery', decision: 'retry' });
    })()
      .catch((e) => this._log('orchestrator', 'warn', `network watch on the recovery prompt failed: ${e?.message || e}`))
      .finally(() => this._publishNetworkWait(network.nodeKey, until, -1));
    return () => ctrl.abort();
  }

  _publishNetworkWait(nodeKey, until, delta) {
    this._netWaiters = Math.max(0, this._netWaiters + delta);
    const waiting = this._netWaiters > 0 && !!this._net;
    if (this._net) this._net.waiting = waiting;
    this.state.networkWait = waiting
      ? { node: nodeKey, host: this._net.label ?? hostOf(this._net.origin), since: this._net.since, until: new Date(until).toISOString() }
      : null;
    if (this.state.resumePoint) this.state.resumePoint = { ...this.state.resumePoint, network: this._net ? { ...this._net } : undefined };
    this._emit('state', this.getState());
    this._persist();
  }

  _networkSettled() {
    if (this._net && this._netWaiters === 0) this._net = null;
  }

  _enqueueAsk(run) {
    const prev = this._askTail || Promise.resolve();
    const next = prev.then(run, run);
    this._askTail = next.catch(() => {});
    return next;
  }

  _backoff(attempt, signal, { cls = null, err = null, delayMs } = {}) {
    return sleepAbortable(delayMs ?? recoveryDelayMs({ cls, attempt, err }), signal);
  }

  _recoveryNonce() {
    return ++this._recoverySeq;
  }

  async _scanOverrides() {
    if (!this._isWorkspaceScan()) return null;
    const ov = (await readWorkspaceMap(this.workspace.id || this.workspaceKey))?.overrides ?? null;
    return ov && { ...ov, manual: ov.manual.map((m) => ({ ...m, display: redactSecrets(m.display).slice(0, 300), detail: redactSecrets(m.detail).slice(0, 200) })) };
  }

  _workspaceChannel() {
    return {
      kind: 'metadata',
      workspaceDescription: this.workspaceDescription,
      overrides: this.workspaceOverrides ?? null,
      workspaceId: this.workspace?.id || this.workspaceKey || null,
      workspaceName: this.workspace?.name || null,
      projects: this.members.map((m) => ({
        projectKey: m.projectKey,
        projectName: m.projectName,
        projectDir: m.projectDir ? resolve(m.projectDir) : null,
        worktreeDir: this.workDirs.get(m.projectKey),
        checkpointRef: this.checkpointRefs[m.projectKey],
        graphInstruction: this.toolInstructions.get(m.projectKey) || '',
        ...(m.workMode === 'folder'
          ? { workMode: 'folder', ...(this._isWorkspaceScan?.() ? {} : { changesPatch: folderMemberFiles(this.pipeline.dir, m.projectKey).patch }) } : {}),
      })),
    };
  }

  _reposCtx() {
    return this.members.map((m) => ({
      projectKey: m.projectKey,
      projectName: m.projectName,
      dir: this.workDirs.get(m.projectKey) || null,
      relDir: this.runRootMode === 'detached' ? `repos/${basename(this.workDirs.get(m.projectKey) || m.projectKey)}` : null,
      checkpointRef: this.checkpointRefs[m.projectKey] || null,
      graphInstruction: this.toolInstructions.get(m.projectKey) || '',
      ...(this.isWorkspace && this._memberWorkMode(m.projectKey) === 'folder'
        ? { workMode: 'folder', ...(this._isWorkspaceScan() ? {} : { changesPatch: this._folderFilesFor(m.projectKey).patch }) } : {}),
    }));
  }

  async _ask({ id, kind, questions, issues, recovery, agent, nodeId, wireId, executionId, deliveryNo, holdNo, workflow, plan,
    askId, form, version, title, surface, data, layout, answerSchema, fileRefs, files, autoValues, validate, origin }) {
    this._checkAbort();
    this._checkPause();

    const frozen = this._runningStepKeys();
    if (frozen.length) {
      for (const key of frozen) this._clockPause(key);
      this.state.totalActiveMs = sumStepActive(this.state.steps);
      this._emit('state', this.getState());
      this._persist();
    }

    this._emit('question', {
      id, kind, questions, issues, recovery, agent, nodeId,
      ...(wireId != null ? { wireId } : {}),
      ...(executionId != null ? { executionId } : {}),
      ...(deliveryNo != null ? { deliveryNo } : {}),
      ...(holdNo != null ? { holdNo } : {}),
      ...(workflow !== undefined ? { workflow } : {}),
      ...(plan !== undefined ? { plan } : {}),
      ...(kind === 'form'
        ? { askId, form, version, title, surface: surface || 'any', data, layout, answerSchema,
            fileRefs: fileRefs || [], files: files || [] }
        : {}),
    });
    this._metricsIv.questions += 1;

    let parked = false;
    let execWaiting = null;
    try {
      if (this.auto && kind !== PLAN_ASK_KIND && !this._nightOwnsAuto({ kind, origin })) {
        if (kind === 'recovery') {
          return { decision: 'pause' };
        }
        if (kind === 'workflow') {
          this._log('orchestrator', 'info', `auto-accepting workflow proposal ${id}`);
          return { decision: 'accept' };
        }
        if (kind === 'form') {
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
        this.pendingQuestion = { id, kind, resolve: resolveP, reject: rejectP, validate: typeof validate === 'function' ? validate : null,
          ...(plan && plan.attached ? { plan: { attached: true } } : {}) };
        parked = true;
        this._asksWaiting += 1;
        this._runClockPause();
        this._emit('state', this.getState());
        this._persist();
        const nq = { id, kind, questions, issues, recovery, wireId, executionId, deliveryNo, holdNo, workflow, plan, form, version, answerSchema, autoValues, nodeId, agent, origin };
        if (kind !== PLAN_ASK_KIND || !this.auto) {
          try { this._nightArm(nq); } catch (err) { this._nightFailed(nq, `Away mode could not get ready for ${kind} ${id}: ${err?.message || err}`); }
        }
        execWaiting = this.execEnv;
        execWaiting?.setWaiting(true, this._execEnvMaxWaitMs());
      });
    } finally {
      execWaiting?.setWaiting(false);
      this._nightDisarm();
      this._nightCancel(id);
      this._nightPublish();
      const stillRunning = ['stopped', 'error', 'pausing', 'paused'].includes(this.state.status)
        ? []
        : frozen.filter((key) => this.state.steps.find((s) => s.key === key)?.status === 'start');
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

  _storeRoot() {
    return this.isWorkspace
      ? workspaceStorePath(this.workspaceKey)
      : projectStorePath(this.workMode !== 'git' ? this.members[0].projectKey : projectKey(this.projectDir));
  }

  _commitSummary() {
    if (!this._commitSummaryP) {
      let storeRoot = null;
      try { storeRoot = this._storeRoot(); } catch {}
      this._commitSummaryP = readCommitSummary({ pipelineId: this.pipeline?.id || null, pipelineDir: this.pipeline?.dir || null, storeRoot });
    }
    return this._commitSummaryP;
  }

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
      extras: got.copied.length ? [...mine, ...got.copied.map((c) => c.path)] : this.opts.extras,
      cleanup: got.cleanup,
    };
  }

  async _collectExtras() {
    try {
      const dir = join(this.pipeline.dir, 'extras');
      try {
        for (const f of claimRunExtras(dir)) this._log('orchestrator', 'warn', `extras/${f.name} not shared with the agent: ${shareFailureReason(f.error)}`);
      } catch {}
      const names = (await readdir(dir)).sort();
      return names.map((name) => ({ name, path: join(dir, name) }));
    } catch {
      return [];
    }
  }

  async liveDiff({ maxUntracked = 50 } = {}) {
    await this._refreshMergeBases();
    const members = [];
    const patches = [];
    let untrackedCapped = false;
    for (const [key, dir] of this.workDirs.entries()) {
      const base = this.checkpointRefs[key];
      if (!base) continue;
      const ex = this._excludePathspecs(key);
      const gitOpts = this._tryGitEnv() ? { env: this._tryGitEnv() } : {};
      const [ns, num, patch, untracked] = await Promise.all([
        diffNameStatus(dir, base, undefined, ex, gitOpts),
        diffNumstat(dir, base, undefined, ex, gitOpts),
        diffPatch(dir, base, undefined, ex, gitOpts),
        untrackedFiles(dir, ex, gitOpts),
      ]);
      const listed = new Set(ns.map((r) => r.path));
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

  async _buildResults({ stage = false, syncMemory = true } = {}) {
    if (!this.pipeline) return;
    if (this.execEnv && !this.execEnv.fatalError()) {
      await this.execEnv.syncBack().catch((err) => this._execLog('error', `final sync failed: ${err?.message || err}`));
    }
    try {
      if (this.memory && syncMemory) {
        const before = this.memoryChanges.length;
        await this._syncMemory(null, { nodeId: 'final', executionId: null, label: 'the run end' }).catch(() => {});
        this._memoryFrame(before);
      }
      if (this.workMode === 'folder') return await this._buildFolderResults({ stage });
      if (this.workMode === 'none') return;
      if (stage) await this._stageWorkingTree({ ignoreAbort: true });
      await this._refreshMergeBases();
      const reviews = readPipelineExtras(this.pipeline.id).reviews || [];
      const members = [];
      const patches = [];
      const folderMembers = this.isWorkspace ? await this._folderMemberResults({ stage, reviews }) : [];
      for (const x of folderMembers) members.push({ projectKey: x.projectKey, results: x.results });
      for (const [key, dir] of this.workDirs.entries()) {
        if (this._memberWorkMode(key) !== 'git') continue;
        const base = this.checkpointRefs[key];
        if (!base) continue;
        const ex = this._excludePathspecs(key);
        const gitOpts = this._tryGitEnv() ? { env: this._tryGitEnv() } : {};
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
      const noPatch = patches.every((p) => !p.patch);
      const listed = patches.some((p) => p.listed) || folderMembers.some((x) => x.listed);
      if (noPatch && patches.some((p) => p.listed)) this._log('results', 'warn', 'diff patch is empty although name-status lists changes; git diff failed; results.json is persisted without a patch');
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
        if (!noPatch && measured) await persistDiffPatch(this.pipeline.dir, joinMemberPatches(patches));
      }
      await this._persist();
    } catch (err) {
      this._log('results', 'warn', `results build failed: ${err.message}`);
    }
  }

  async _savedPartsOfLost() {
    const lost = this.isWorkspace ? this.members.map((m) => m.projectKey).filter((k) => !this.workDirs.has(k)) : [];
    const parts = await savedMemberParts(this.pipeline.dir, lost);
    if (parts.length) this._log('results', 'info', `kept the saved results of ${parts.map((x) => x.projectKey).join(', ')}: nothing is left there to measure`);
    return parts;
  }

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
        await appendAudit(this.pipeline.dir, reportedAuditLine(outcome, event));
      }
    } catch (err) {
      this._log('writeback', 'warn', event === 'started'
        ? `task-source start comment failed: ${err?.message || err}`
        : `task-source write-back failed: ${err?.message || err}`);
    }
  }

  async _settleStopped() {
    this._setStatus('stopped');
    await this._finalizeDirections();
    this.state.resumePoint = null;
    if (this.pipeline) {
      await this._persist();
      const rs = this.state.reviewStop;
      if (rs) await appendAudit(this.pipeline.dir, `Pipeline **stopped** by the reviewer (${rs.nodeId}): ${reviewReasonSentence(rs.reason)}`);
      else await this._auditAction('stop', 'Pipeline **stopped**').catch(() => {});
      await this._buildResults({ stage: true });
      await this._reportToSource();
    }
    await this._recordRunMetrics('stopped');
    this._emit('done', { status: 'stopped', pipelineDir: this.pipeline?.dir || null });
    return { status: 'stopped', pipelineDir: this.pipeline?.dir || null };
  }

  async _recordRunMetrics(status, error = null) {
    if (this._metricsRecorded) return null;
    this._metricsRecorded = true;
    try {
      return await recordRunMetrics(this, { status, error });
    } catch (err) {
      try { this._log('metrics', 'warn', `team metrics: ${err?.message || err}`); } catch {}
      return null;
    }
  }

  async _stageWorkingTree({ ignoreAbort = false, refreshFolders = true } = {}) {
    for (const [key, dir] of this.workDirs.entries()) {
      const mode = this._memberWorkMode(key);
      if (mode === 'folder') { if (refreshFolders) await this._refreshFolderChanges(key, this._folderFilesFor(key)); continue; }
      if (mode !== 'git') continue;
      const ex = await this._addableExcludes(this._excludePathspecs(key), { cwd: dir, ignoreAbort });
      const args = ex.length ? ['add', '-A', '-N', '--', '.', ...ex] : ['add', '-A', '-N'];
      const res = await this._gitIndexWrite(args, { cwd: dir, ignoreAbort });
      if (!res.ok && res.stderr && res.stderr.trim()) {
        this._log('git', 'warn', `git add -A -N (${dir}): ${res.stderr.trim()}`, ERR_STREAM);
      }
      const ec = await this._engineConfigState(dir, { ignoreAbort });
      if (ec.forced.length) await this._gitIndexWrite(['add', '-N', '-f', '--', ...ec.forced], { cwd: dir, ignoreAbort });
      if (ec.owned.length) await this._gitIndexWrite(['rm', '--cached', '-q', '--ignore-unmatch', '--', ...ec.owned], { cwd: dir, ignoreAbort });
    }
  }

  _excludePathspecs(projectKey) {
    const root = this.workDirs?.get(projectKey);
    const entries = this.injectedPaths?.[projectKey] ?? [];
    const setup = Array.isArray(this._trySetupPaths) ? this._trySetupPaths.map((p) => `:(exclude,literal)${p}`) : [];
    const plugins = Array.isArray(this._tryPluginPaths) ? this._tryPluginPaths.map((p) => `:(exclude,literal)${p}`) : [];
    if ((!Array.isArray(entries) || !entries.length) && !setup.length && !plugins.length) return [];
    return [...(Array.isArray(entries) ? entries : [])
      .filter((e) => e && e.path && e.kind !== 'claudeMdSection' && e.kind !== 'engineConfig' && !this._leadsElsewhere(projectKey, e))
      .map((e) => (root ? gitPathOf(root, e.path) : e.path)).filter(Boolean).map((p) => `:(exclude)${p}`), ...setup, ...plugins];
  }

  async _changedProjectFiles(cwd, { excludePathspecs = [], unstagePaths = [] } = {}) {
    const gitOpts = { cwd, ignoreAbort: true };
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
      if ('RC'.includes(e[0]) || 'RC'.includes(e[1])) i++;
    }
    return paths;
  }

  async _addableExcludes(ex, gitOpts) {
    const paths = ex.map((s) => s.replace(/^:\(exclude\)/, ''));
    const keep = new Set(await withoutIgnored(paths, (args) => this._git(args, gitOpts)));
    return ex.filter((_, i) => keep.has(paths[i]));
  }

  async _gitIndexWrite(args, opts) {
    const res = await this._git(args, opts);
    if (res.ok || (this.abort.signal.aborted && !opts?.ignoreAbort)) return res;
    const cleared = await clearStaleGitLocks(opts?.cwd || this.projectDir);
    if (!cleared.length) return res;
    for (const lock of cleared) await this._recordRunWarning(staleGitLockNote(lock));
    return this._git(args, opts);
  }

  _tryGitEnv() { return tryProfileOf(this).gitEnv(); }

  async _git(args, { cwd, ignoreAbort = false, timeoutMs = HARNESS_GIT_TIMEOUT_MS, hooks = false, env: extraEnv = null } = {}) {
    if (!gitAvailable()) return gitMissingResult();
    const stopped = () => !ignoreAbort && this.abort.signal.aborted;
    if (stopped()) return abortedGit();
    const tryEnv = this._tryGitEnv();
    const base = tryEnv || process.env;
    let env;
    try {
      env = await guardedGitEnv(cwd || this.projectDir, hooks ? { hooks, env: stripHostCredentials(base) } : (tryEnv ? { env: tryEnv } : {}));
    } catch (err) { return { ok: false, code: -1, stdout: '', stderr: err.message }; }
    env = { ...env, ...(hooks ? {} : ENGLISH_GIT), ...extraEnv };
    if (stopped()) return abortedGit();
    return new Promise((resolveP) => {
      let child;
      try {
        child = spawn('git', tryEnv ? tryProfileOf(this).gitArgs(args) : args, {
          cwd: cwd || this.projectDir,
          env,
          stdio: ['ignore', 'pipe', 'pipe'],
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
          try { child.kill('SIGKILL'); } catch {}
          try { child.stdout?.destroy(); child.stderr?.destroy(); } catch {}
          done({ ok: false, code: -1, stdout, stderr: stderr ? `git timed out: ${stderr}` : 'git timed out' });
        }, timeoutMs)
        : null;
      child.stdout?.on('data', (d) => (stdout += d.toString()));
      child.stderr?.on('data', (d) => (stderr += d.toString()));
      child.on('error', (err) => done({ ok: false, code: -1, stdout, stderr: stderr || err.message }));
      child.on('close', (code) => done(wholeAnswer({ ok: code === 0, code: code ?? -1, stdout, stderr })));
    });
  }

  async _loadAgentPrompts() {
    const prompts = {};
    const registry = this.registry || loadAgentRegistry(this.agentsDir);
    for (const meta of Object.values(registry)) {
      if (!meta.agentPath) { prompts[meta.key] = ''; continue; }
      try {
        prompts[meta.key] = await readFile(meta.agentPath, 'utf8');
      } catch {
        prompts[meta.key] = '';
        this._log('orchestrator', 'warn', `Agent prompt missing: ${rel(this.projectDir, meta.agentPath)}`);
      }
    }
    return prompts;
  }

  _lastAnsweredBy() {
    const all = [...this._answeredBy.values()];
    return all.length ? all[all.length - 1] : null;
  }

  async _writeClarifyAnswers(questions, answers) {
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
    this._emit('state', this.getState());
    this._persist();
  }

  _recordStep(phase, cycle, status, nodeId = null) {
    const key = cycle ? `${phase}#${cycle}` : phase;
    const now = new Date().toISOString();
    let step = this.state.steps.find((s) => s.key === key);
    if (!step) {
      step = { key, phase, cycle, status, startedAt: now, updatedAt: now, activeMs: 0, runningSince: null };
      if (nodeId) step.nodeId = nodeId;
      this.state.steps.push(step);
    } else {
      step.status = status;
      step.updatedAt = now;
      if (nodeId && !step.nodeId) step.nodeId = nodeId;
    }
    if (status === 'start') {
      this._clockPauseAll();
      this._clockResume(key);
    } else {
      this._clockPause(key);
    }
    this.state.totalActiveMs = sumStepActive(this.state.steps);
  }

  _clockResume(key) {
    const step = this.state.steps.find((s) => s.key === key);
    if (step && step.runningSince == null) step.runningSince = Date.now();
  }

  _clockPause(key) {
    const step = this.state.steps.find((s) => s.key === key);
    if (!step || step.runningSince == null) return;
    step.activeMs = (step.activeMs || 0) + Math.max(0, Date.now() - step.runningSince);
    step.runningSince = null;
  }

  _clockPauseAll() {
    for (const s of this.state.steps) {
      if (s.runningSince != null) this._clockPause(s.key);
    }
  }

  _runningStepKeys() {
    return this.state.steps.filter((s) => s.runningSince != null).map((s) => s.key);
  }

  liveActiveMs() {
    const now = Date.now();
    let sum = 0;
    for (const s of this.state.steps) {
      sum += (s.activeMs || 0) + (s.runningSince != null ? Math.max(0, now - s.runningSince) : 0);
    }
    return sum;
  }

  _runClockResume() {
    if (this.state.elapsedSince == null) this.state.elapsedSince = Date.now();
  }

  _runClockPause() {
    if (this.state.elapsedSince == null) return;
    this.state.elapsedMs += Math.max(0, Date.now() - this.state.elapsedSince);
    this.state.elapsedSince = null;
  }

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

  async direct(text, source = 'ui') {
    if (!this.pipeline?.dir) throw new Error('direct(): the run has no pipeline dir yet');
    if (DIRECTIONS_CLOSED.has(String(this.state?.status || ''))) {
      const e = new Error('run is finished; a direction would never be read');
      e.code = 'RUN_FINISHED';
      throw e;
    }
    const rec = await appendDirection(this.pipeline.dir, { text, source });
    recordArtifact(this.pipeline.id, DIRECTIONS_KIND, DIRECTIONS_FILE);
    this._log('directions', 'info', `direction:posted ${rec.id} (${rec.source}): ${rec.text}`);
    if (this.logWriter?.isClosed?.()) {
      await appendAudit(this.pipeline.dir, `Direction **${rec.id}** posted (${rec.source}): ${rec.text}`);
    }
    return rec;
  }

  async _finalizeDirections() {
    try {
      this.state.directions = await this._directionsSummary();
      const pending = this.state.directions?.pending || [];
      if (pending.length) {
        await appendAudit(this.pipeline.dir, `Pipeline finished with **${pending.length}** direction(s) never applied: `
          + pending.map((d) => `${d.id} "${d.text}"`).join('; ') + '.');
      }
    } catch {}
  }

  async _directionsSummary() {
    const parsed = await readDirections(this.pipeline.dir);
    const pending = pendingDirections(parsed);
    return { posted: parsed.directions.length, applied: parsed.directions.length - pending.length, pending: pending.map((d) => ({ id: d.id, text: d.text })) };
  }

  _logExtrasFailed(failed) {
    for (const f of failed || []) this._log('orchestrator', 'warn', `Could not copy the attached file "${f.path}" (${f.code}); the run starts without it.`);
  }

  _log(source, level, text, attr = null) {
    const evt = { source, level, text, ts: new Date().toISOString() };
    if (attr) {
      if (attr.nodeId != null) evt.nodeId = attr.nodeId;
      if (attr.executionId != null) evt.executionId = attr.executionId;
      if (attr.stepIndex != null) evt.stepIndex = attr.stepIndex;
      if (attr.cycle != null) evt.cycle = attr.cycle;
      if (attr.sub) evt.sub = true;
      if (attr.stream) evt.stream = attr.stream;
      if (typeof attr.session === 'string' && attr.session) evt.session = attr.session;
      if (typeof attr.desc === 'string' && attr.desc) evt.desc = attr.desc;
      if (typeof attr.kind === 'string' && attr.kind) evt.kind = attr.kind;
    }
    this._emit('log', evt);
    this.logWriter.push(evt);
  }

  _artifact(kind, path, attr = null) {
    const evt = { kind, path };
    if (attr) {
      if (attr.nodeId != null) evt.nodeId = attr.nodeId;
      if (attr.executionId != null) evt.executionId = attr.executionId;
      if (attr.port != null) evt.port = attr.port;
      if (attr.cycle != null) evt.cycle = attr.cycle;
    }
    this._emit('artifact', evt);
    if (isBrowsableKind(kind) && path && this.logWriter) {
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
    if (!this.pipeline || !path || kind === 'pipeline' || kind === 'clarify' || kind === 'questions') return;
    let relPath = null;
    const pdir = this.pipeline.dir;
    if (path.startsWith(pdir + sep)) {
      relPath = relative(pdir, path);
    } else {
      const root = this.isWorkspace
        ? workspaceStorePath(this.workspaceKey)
        : projectStorePath(this.workMode !== 'git' ? this.members[0].projectKey : projectKey(this.projectDir));
      if (path.startsWith(root + sep)) relPath = relative(root, path);
    }
    if (relPath) {
      // Why: On Windows relPath has backslashes, but a run's delete looks for `plans/` and would leave the files.
      recordArtifact(this.pipeline.id, kind, relPath.split(sep).join('/'), {
        stepKey: attr?.executionId ?? null,
        nodeId: attr?.nodeId ?? null,
        cycle: attr?.cycle ?? null,
      });
    }
  }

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
      case 'limit': recordClaudeLimit(e); return;
      case 'relayCost': this._onRelayCostEvent(e, attr); return;
      default: return;
    }
  }

  _sourceFor(role, parentId, attr) {
    if (parentId == null) return { source: role, logAttr: attr };
    let label = this._subAgentLabels.get(parentId);
    if (!label) {
      label = `sub-agent-${++this._subAgentFallbackSeq}`;
      this._subAgentLabels.set(parentId, label);
    }
    return { source: `${role} ▸ ${label}`, logAttr: { ...attr, sub: true } };
  }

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

  _onSessionEvent(role, e, attr) {
    const key = attr?.stepKey;
    const step = key ? this.state.steps.find((s) => s.key === key) : null;
    const initPaused = this.modelConfirm?.at === 'init' && this.modelConfirm.stepKey === key;
    if (!e.init && !initPaused && typeof e.sessionId === 'string' && step && step.sessionId !== e.sessionId) {
      step.sessionId = e.sessionId;
      this._persist();
    }
    if (!e.init) return;
    this._log(role, 'debug', `[init] model=${e.model || '?'}`, attr);
    if (typeof e.modelNote === 'string' && e.modelNote) {
      this._log(role, 'info', e.modelNote, attr);
      if (this.pipeline?.dir) appendAudit(this.pipeline.dir, e.modelNote);
    }
    if (step && e.model && step.modelUsed !== e.model) {
      step.modelUsed = e.model;
      this._persist();
    }
    if (Array.isArray(e.mcpServers) && this.mcpLayer?.copies.length) this._recordMcpInit(e.mcpServers);
    if (Array.isArray(e.mcpServers) && this.opts.workflowTest !== true) tryProfileOf(this).noteSeenServers(e.mcpServers);
  }

  _onUsageEvent(e, attr) {
    if (e.phase !== 'message' || (e.parentId ?? null) !== null || !e.usage || !attr?.stepKey) return;
    this._noteOpenTurn(attr.stepKey, attr.model, { id: e.messageId ?? undefined, usage: e.usage, model: e.model });
  }

  _onStderrEvent(role, e, attr) {
    const text = (e.text || '').trim();
    if (tryProfileOf(this).carried(role, text, attr)) return;
    if (text) this._log(role, 'warn', text, { ...attr, stream: 'err' });
  }

  _onResultEvent(role, e, attr) {
    if (e.sessionBooked) {
      this._logResultText(role, e, attr);
      return;
    }
    const rawCost = this._sessionCostDelta(e, attr?.stepKey);
    const costCfg = attr?.model ? modelCostConfig(attr.model) : null;
    const upstreamCost = attr?.executionId ? bridgeCostFor(attr.executionId) : null;
    const cliCost = costCfg ? resolveModelCost(attr.model, rawCost, e.usage, costCfg) : rawCost;
    const cost = upstreamCost
      ? upstreamCost.costUsd
      : e.relay ? this._relayedCost(e.relay, cliCost, attr) : cliCost;
    this._openTurns?.delete(attr?.stepKey);
    this._recordBridgeCalls(attr?.stepKey, attr?.executionId);
    if (upstreamCost) forgetBridgeTag(attr.executionId);
    if (Number.isFinite(cost)) this._recordCost(cost, attr?.stepKey);
    else if (!this.claude.mock && (costCfg?.perMtok || getEngine(attr?.engine || this.claude.engine || 'claude').capabilities.cost !== false)) {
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
      } catch {}
    }
    this._logResultText(role, e, attr);
    if (e.isError && !this._mcpNameWarned && this.mcpLayer?.copies.length) {
      const errText = [e.text, ...(Array.isArray(e.errors) ? e.errors : [])].filter((t) => typeof t === 'string').map((t) => t.slice(0, 4096)).join(' ');
      const untested = this.mcpLayer.copies.filter((c) => c.untested);
      if (untested.length && MCP_NAME_400_RE.test(errText)) {
        this._mcpNameWarned = true;
        const sets = [...new Set(untested.map((c) => c.setName))].join(', ');
        this._queueManifestWrite(() => this._recordRunWarning(`${MCP_NAME_WARNING}; Test the servers in ${sets} (${untested.map((c) => c.name).join(', ')})`));
      }
    }
  }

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

  _saveSessionSnapshot(sid, snap) {
    const rp = this.state.resumePoint;
    if (!rp || typeof rp !== 'object' || !rp.sessionHosts || typeof rp.sessionHosts !== 'object') return;
    this.state.resumePoint = { ...rp, sessionHosts: { ...rp.sessionHosts, [sid]: snap } };
  }

  seedSessionBaseline(sessionId, usd, { sid = null, afterTurn = null } = {}) {
    if (!Number.isFinite(usd)) return undefined;
    let seed = usd;
    // Why: A crash can leave a row's cost newer than the trace; without this its last turn is booked twice.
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

  _onSubAgentEvent(e, attr) {
    if (e.event === 'spawn') {
      if (!this._subAgentLabels.has(e.toolUseId)) {
        const desc = clip(e.label, SUBAGENT_LABEL_MAX);
        if (desc) this._subAgentLabels.set(e.toolUseId, desc);
      }
      if (attr) this._recordSubAgentSpawn(e, attr);
      return;
    }
    if (e.event === 'ack') { this._recordSubAgentAck(e); return; }
    this._recordSubAgentClose(e);
  }

  _onTextEvent(role, e, attr) {
    if (e.delta) return;
    const { source, logAttr } = this._sourceFor(role, e.parentId, attr);
    const text = (e.text || '').trim();
    if (!text) return;
    this._log(source, 'info', text, logAttr);
    if (e.parentId == null && e.from !== 'user') {
      const key = answerKey(role, attr);
      const said = (this._answerTexts ||= new Map()).get(key) || [];
      this._answerTexts.set(key, [...said, text]);
    }
  }

  _logResultText(role, e, attr) {
    const key = answerKey(role, attr);
    const said = this._answerTexts?.get(key) || [];
    this._answerTexts?.delete(key);
    const text = (e.text || '').trim();
    if (!text) return;
    const same = (a) => sameText(a, text);
    if (said.length && (same(said.at(-1)) || same(said.join('\n')))) return;
    this._log(role, 'info', text, attr);
  }

  _onToolEvent(role, e, attr) {
    this._trackMemoryCalls(e.calls, attr);
    this._recordSkills(e.calls, e.parentId, attr);
    this._recordGraphify(e.calls, e.parentId, attr);
    const { source, logAttr } = this._sourceFor(role, e.parentId, attr);
    for (const { text, desc, toolUseId } of describeToolUses(e.calls, this.projectDir)) {
      if (toolUseId) this._toolCallText.set(`${attr?.executionId ?? ''}\u0000${toolUseId}`, text);
      this._log(source, 'debug', `→ ${text}`, desc ? { ...(logAttr || {}), desc } : logAttr);
    }
  }

  _onRetryEvent(role, e, attr) {
    const { source, logAttr } = this._sourceFor(role, e.parentId, attr);
    this._log(source, 'warn', describeApiRetry(e), logAttr);
  }

  _onToolResultEvent(role, e, attr) {
    this._trackMemoryResults(e.results, attr);
    const { source, logAttr } = this._sourceFor(role, e.parentId, attr);
    for (const line of describeToolResults(e.results, this._toolCallText, attr?.executionId ?? '')) {
      this._log(source, 'debug', `← ${line}`, logAttr);
    }
  }

  _queueManifestWrite(fn) {
    if (this._manifestWritesClosed) return this._manifestWrites || Promise.resolve();
    this._manifestWrites = (this._manifestWrites || Promise.resolve()).then(fn).catch(() => {});
    return this._manifestWrites;
  }

  _recordMcpInit(servers) {
    const status = new Map(servers.map((s) => [s?.name, s?.status]));
    const copies = this.mcpLayer.copies;
    this._queueManifestWrite(async () => {
      const m = (await readRunManifest(this.runRoot)) || {};
      const cur = m.mcpStatus || {};
      const next = { ...cur };
      const warned = new Set(m.warnings || []);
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

  _recordSubAgentSpawn(e, attr) {
    if (!e.toolUseId || this.state.subAgents.some((s) => s.id === e.toolUseId)) return;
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
      ...(typeof e.memberOf === 'string' && e.memberOf ? { memberOf: e.memberOf } : {}),
      model: subAgentCostModel(e.model, attr.model),
      runModel: (typeof e.model === 'string' && e.model.trim())
        ? e.model.trim()
        : (attr.model ?? null),
    };
    this.state.subAgents.push(rec);
    this._upsertSubAgent(rec);
    this._subAgentTransition('spawn', rec);
  }

  _recordSubAgentAck(e) {
    const rec = this.state.subAgents.find((s) => s.id === e.toolUseId);
    if (!rec || rec.status !== 'running') return;
    if (rec.runModel == null && e.resolvedModel) {
      rec.runModel = e.resolvedModel;
      this._upsertSubAgent(rec);
      this._subAgentTransition('update', rec);
    }
  }

  _recordSubAgentClose(e) {
    const rec = this.state.subAgents.find((s) => s.id === e.toolUseId);
    if (!rec || rec.status !== 'running') return;
    if (e.durationMs != null) rec.durationMs = e.durationMs;
    if (e.tokens != null) rec.tokens = e.tokens;
    if (rec.runModel == null && e.resolvedModel) rec.runModel = e.resolvedModel;
    rec.status = e.event === 'error' ? 'error' : 'finished';
    rec.finishedAt = new Date().toISOString();
    this._upsertSubAgent(rec);
    this._subAgentTransition('finish', rec);
  }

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
      this._persist();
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
      this._persist();
    } else {
      const rec = this.state.subAgents.find((s) => s.id === subId);
      if (!rec) return;
      rec.graphifyCount = (rec.graphifyCount ?? 0) + n;
      this._upsertSubAgent(rec);
      this._subAgentTransition('update', rec);
    }
  }

  _upsertSubAgent(rec) {
    if (!this.pipeline) return;
    try { upsertSubAgent(this.pipeline.id, rec); } catch {}
  }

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
      ...(rec.runModel != null ? { runModel: rec.runModel } : {}),
      ts: new Date().toISOString(),
    });
  }

  _recordSubAgentTelemetry(raw) {
    if (raw?.subtype !== 'hook_response' || raw.hook_event !== 'PostToolUse') return;
    const out = typeof raw.stdout === 'string' && raw.stdout.trim() ? raw.stdout : raw.output;
    let payload;
    try { payload = JSON.parse(out); } catch { return; }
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
      const resolved = rec.model ? resolveModelCost(rec.model, Number(cost), tr.usage) : Number(cost);
      if (Number.isFinite(resolved)) rec.costUsd = resolved;
    }
    this._upsertSubAgent(rec);
    this._subAgentTransition('update', rec);
  }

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
    if (calls.free) step.bridgeFreeCalls = (step.bridgeFreeCalls || 0) + calls.free;
    this.state.updatedAt = new Date().toISOString();
    this._emit('state', this.getState());
    this._persist();
  }

  _recordCost(costUsd, stepKey = null, { aux = null } = {}) {
    if (!Number.isFinite(costUsd) || costUsd < 0) return;
    const key = stepKey
      || (this.state.cycle ? `${this.state.phase}#${this.state.cycle}` : this.state.phase);
    if (this._rowHandedOff()) {
      if (costUsd > 0 && this.pipeline?.id) {
        try { recordCostDelta({ pipelineId: this.pipeline.id, stepKey: key, amountUsd: costUsd }); } catch {}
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
      this._costNoRowLogged = true;
      this._log('orchestrator', 'warn', `cost for "${key}" has no step row yet; it is in the spend ledger but not in this run's total`);
    }
    this.state.totalCostUsd = sumStepCosts(this.state.steps);
    if (costUsd > 0 && this.pipeline?.id) {
      try { recordCostDelta({ pipelineId: this.pipeline.id, stepKey: step?.key ?? key, amountUsd: costUsd }); }
      catch (err) { this._log('orchestrator', 'warn', `cost ledger write failed: ${err?.message || err}`); }
    }
    this.state.updatedAt = new Date().toISOString();
    this._emit('state', this.getState());
    this._persist();
  }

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

  _onSessionRecord(sid, rec, summary) {
    if (typeof sid !== 'string' || !rec || typeof rec !== 'object') return;
    (this.state.sessionHosts ||= {})[sid] = summary;
    const ev = sessionHostEvent(rec, summary);
    if (ev) this._emit('sessionHost', ev);
    const line = sessionAuditLine(rec, summary);
    if (line && rec.kind === 'reconcile') {
      const seen = (this._sessionMismatchAudited ||= new Set());
      if (!seen.has(sid)) { seen.add(sid); this._sessionAudit(line); }
    } else if (line) this._sessionAudit(line);
    if (SESSION_PERSIST_KINDS.has(rec.kind)) this._persist();
    if (this.telemetry && summary?.mode !== 'shared') this._hostTelemetry(sid, rec);
  }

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

  _onSessionQueue(executionId, queued) {
    const step = this.state.steps.find((s) => s.key === executionId);
    if (!step) return;
    if (queued) step.queued = true;
    else delete step.queued;
    this._emit('state', this.getState());
  }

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
      bridgeUsd: (executionId) => bridgeCostFor(executionId)?.costUsd ?? null,
      saveSnapshot: (sid, snap) => this._saveSessionSnapshot(sid, snap),
      onQueue: (executionId, queued) => this._onSessionQueue(executionId, queued),
      log: (level, text, attr) => this._log('session', level, text, attr),
    };
  }

  _bookSessionTurn(b) {
    const engineCost = engineReportsCost(b.engine || this.claude.engine);
    const booking = (over) => ({ deltaUsd: null, memberUsd: null, hostOverheadUsd: null, costSource: 'none', hostPriced: false, overridden: false,
      carried: null, reconcile: { ok: true, checks: [] }, ...over });
    if (Number.isFinite(b.cutEstimateUsd)) {
      this._openTurns?.delete(b.stepKey);
      if (!(b.cutEngine ? engineReportsCost(b.cutEngine) : engineCost)) return booking({});
      this._recordCost(b.cutEstimateUsd, b.stepKey);
      return booking({ memberUsd: b.cutEstimateUsd, costSource: 'estimate' });
    }
    const delta = Object.hasOwn(b, 'turnUsd') ? (Number.isFinite(b.turnUsd) ? b.turnUsd : NaN)
      : this._sessionCostDelta({ costUsd: b.cumulativeUsd, cumulativeCost: true, sessionId: b.hostSessionId }, b.stepKey);
    const bridge = bridgeCostFor(b.stepKey);
    const bridgeUsd = bridge && Number.isFinite(bridge.costUsd) ? bridge.costUsd : NaN;
    if (Number.isFinite(bridgeUsd)) { this._recordBridgeCalls(b.stepKey, b.stepKey); forgetBridgeTag(b.stepKey); }
    let deltaUsd = delta;
    let carried = null;
    let overridden = false;
    if (b.carried && Number.isFinite(delta)) {
      const shares = [];
      for (const p of Array.isArray(b.carried.parts) && b.carried.parts.length ? b.carried.parts : [b.carried]) {
        const listUsd = Number.isFinite(p.cutListUsd) ? p.cutListUsd : p.cutUsd;
        const { carriedUsd, restUsd } = splitCarried({ deltaUsd, cutUsd: listUsd });
        deltaUsd = restUsd;
        const usd = listUsd > 0 && Number.isFinite(p.cutUsd) ? carriedUsd * (p.cutUsd / listUsd) : carriedUsd;
        if (carriedUsd > 0) this._recordCost(usd, p.executionId);
        shares.push({ turnId: p.turnId ?? null, executionId: p.executionId ?? null, usd, overridden: usd !== carriedUsd });
      }
      carried = { usd: shares.reduce((a, s) => a + s.usd, 0), parts: shares };
    }
    const shared = b.shared === true;
    const host = shared ? { usage: null, model: null } : { usage: b.hostUsage, model: b.hostModel };
    const split = splitTurnCost({ deltaUsd, bridgeUsd, hostUsage: host.usage, hostModel: host.model, memberUsage: shared ? null : b.memberUsage, memberModel: b.memberModel,
      investigators: b.investigators, hookUsd: b.hookUsd, engineCost, ratesFor: listCostRates });
    let { memberUsd, hostOverheadUsd } = split;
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
    if (shared && !Number.isFinite(memberUsd)) hostOverheadUsd = NaN;
    if (Number.isFinite(memberUsd)) this._recordCost(memberUsd, b.stepKey);
    if (Number.isFinite(hostOverheadUsd) && !shared) this._recordCost(hostOverheadUsd, b.stepKey, { aux: 'session' });
    this._openTurns?.delete(b.stepKey);
    const reconcile = reconcileTurn({ memberUsd: split.memberUsd, hookUsd: b.hookUsd, estimateUsd: split.estimateUsd, costSource: split.costSource });
    return booking({ deltaUsd: Number.isFinite(delta) ? delta : null, memberUsd: Number.isFinite(memberUsd) ? memberUsd : null,
      hostOverheadUsd: Number.isFinite(hostOverheadUsd) ? hostOverheadUsd : null, costSource: split.costSource, hostPriced: split.hostPriced,
      overridden, carried, reconcile });
  }

  _recordAuxStopped(stepKey, kind, floorUsd) {
    if (this._rowHandedOff()) return;
    const step = this._costStep(stepKey);
    if (!step) return;
    const b = ((step.auxCosts ||= {})[kind] ||= { usd: 0, calls: 0 });
    b.stopped = (b.stopped || 0) + 1;
    if (Number.isFinite(floorUsd) && floorUsd >= 0) b.floorUsd = (b.floorUsd || 0) + floorUsd;
    this.state.updatedAt = new Date().toISOString();
    this._emit('state', this.getState());
    this._persist();
  }

  _noteOpenTurn(stepKey, model, message) {
    const open = (this._openTurns ||= new Map());
    let t = open.get(stepKey);
    if (!t) open.set(stepKey, (t = { model: model || null, msgModel: null, perMsg: new Map() }));
    t.perMsg.set(message.id ?? `n${t.perMsg.size}`, message.usage);
    if (typeof message.model === 'string' && message.model) t.msgModel = message.model;
  }

  _closeOpenTurns(stepKey) {
    this._answerTexts?.delete(stepKey);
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
    try { const rates = liveCostRates(t.model || t.msgModel); floor = rates ? estimateCost(u, rates) : null; } catch { floor = null; }
    const b = (step.stoppedTurns ||= { turns: 0, tokens: 0, floorUsd: null });
    b.turns += t.perMsg.size;
    b.tokens += u.input_tokens + u.output_tokens;
    if (Number.isFinite(floor)) b.floorUsd = (b.floorUsd || 0) + floor;
  }

  _emit(event, payload) {
    if (event === 'state' && this.telemetry) this.telemetry.stateEmitted(payload);
    try { this.emit(event, payload); } catch {}
  }

  async _titleGenOpts() {
    const fromEnv = this._helperEngine() === 'claude' && typeof process.env.WORCA_TITLE_MODEL === 'string' ? process.env.WORCA_TITLE_MODEL.trim() : '';
    const pick = await this._jobModel('title', { withRunModel: true, ...(fromEnv ? { explicit: { model: fromEnv } } : {}) });
    return {
      cwd: this.runCwd ?? this.projectDir,
      signal: this.abort.signal,
      mock: this.claude.mock,
      ...this._helperSpawn(),
      pick,
      ...(this._helperEngine() !== 'claude' && pick.model ? { model: pick.model, ...(pick.effort ? { effort: pick.effort } : {}) } : {}),
      run: this.opts.titleRunClaude,
      bridgeTag: `run-title:${this.pipeline?.id || 'run'}`,
      onCost: (c) => this._bookTitleCost(c),
      onError: ({ model, error }) => this._log('orchestrator', 'warn',
        `title generation failed (${model ? `model ${model}` : 'the CLI default model'}): ${clipMiddle(error?.message || error, 300)}; keeping the provisional title`),
      envScrub: this.guardrails?.envScrub || undefined,
      envAllowlist: this.guardrails?.envScrub ? this.guardrails.envAllowlist : undefined,
    };
  }

  _bookTitleCost({ costUsd, usage, model }) {
    const now = new Date().toISOString();
    const rec = { id: `run-title-${randomUUID().slice(0, 8)}`, label: 'Run title', status: 'finished', startedAt: now, finishedAt: now,
      costUsd, tokens: (Number(usage?.input_tokens) || 0) + (Number(usage?.output_tokens) || 0),
      subagentType: 'run-title', uiPhase: 'preflight', nodeId: 'preflight', stepKey: 'x:preflight:1', runModel: model || null };
    const handedOff = this._rowHandedOff();
    if (!handedOff) this.state.subAgents.push(rec);
    this._upsertSubAgent(rec);
    if (!handedOff) {
      this._subAgentTransition('spawn', rec);
      this._subAgentTransition('finish', rec);
    }
    this._recordCost(costUsd, 'x:preflight:1', { aux: 'title' });
  }

  _kickoffTitleGeneration() {
    const prompt = this.pipeline?.promptText || this.opts.prompt || '';
    const id = this.pipeline?.id;
    if (this.opts.titleLocked) { this.state.titleProvisional = false; this._titlePromise = Promise.resolve(); return; }
    if (!prompt || !id) { this._titlePromise = Promise.resolve(); return; }
    this._titlePromise = Promise.resolve()
      .then(async () => generateTitle(prompt, await this._titleGenOpts()))
      .then((real) => {
        const flat = (s) => String(s || '').replace(/\s+/g, ' ').trim();
        const started = flat(this.state.title);
        const short = capTitleWords(started);
        const next = real || (short !== started && flat(prompt).startsWith(started) ? short : '');
        if (!next || next === this.state.title) return;
        if (this.abort.signal.aborted) return;
        this.state.title = next;
        if (real) this.state.titleProvisional = false;
        this.state.updatedAt = new Date().toISOString();
        updatePipelineTitle(id, next);
        this._emit('title', { title: next, provisional: !real, pipelineId: id });
      })
      .catch(() => {});
  }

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
      await t.close().catch(() => {});
    }
  }

  async _persist() {
    const rpNow = this.state.resumePoint;
    if (rpNow && typeof rpNow === 'object' && this._metricsIv) rpNow.interventions = { ...this._metricsIv };
    if (!this.pipeline) return false;
    if (this._rowHandedOff()) return false;
    try {
      const st = this._pauseToken && rpNow && typeof rpNow === 'object'
        ? { ...this.state, resumePoint: { ...rpNow, pausedBy: this._pauseToken } } : this.state;
      await this._timedWrite(this.pipeline.dir, st);
      this._persistFailures = 0;
      return true;
    } catch (err) {
      this._persistFailures = (this._persistFailures || 0) + 1;
      try {
        if (this._persistFailures === 1) this._log('orchestrator', 'warn', `could not save the run state: ${firstLine(err?.message || err)}`);
        if (this._persistFailures === PERSIST_FAILURE_PAUSE && this.state.status === 'running') {
          this._pauseFor(REASON.ERROR, err, { detail: `the run could not save its state ${PERSIST_FAILURE_PAUSE} times in a row (${firstLine(err?.message || err)}); free disk space or fix the database, then resume` });
        }
      } catch {}
      return false;
    }
  }

  _persistWrite(dir, st) { return writeState(dir, st); }

  async _timedWrite(dir, st) {
    const t0 = performance.now();
    await this._persistWrite(dir, st);
    this.telemetry?.persisted(performance.now() - t0, st.steps?.length || 0);
  }

  startShellCheck() {
    const run = Promise.resolve()
      .then(() => (this.opts.shellFileTest ?? testShellFile)({ env: shellTestEnv() }))
      .then((result) => this._noteShellFinding(shellFinding(result)))
      .catch((e) => this._log('orchestrator', 'debug', `shell file check failed: ${e?.code || 'error'}`));
    (this._shellChecks ||= []).push(run);
    return run;
  }

  backgroundChecks() {
    return Promise.allSettled(this._shellChecks || []);
  }

  _noteShellFinding(finding) {
    if (!finding || this.state.pauseReason !== 'error' || shellNoteOf(this.state.pauseDetail)) return false;
    if (this._pausedNodeKind === 'script') return false;
    if (this.state.status === 'stopped' || this._rowHandedOff()) return false;
    const next = (detail) => `${detail ?? ''}\n${shellNote(finding)}`;
    this.state.pauseDetail = next(this.state.pauseDetail);
    if (this.state.resumePoint) this.state.resumePoint = { ...this.state.resumePoint, pauseDetail: next(this.state.resumePoint.pauseDetail) };
    this._emit('state', this.getState());
    this._persist();
    return true;
  }

  _rowHandedOff() {
    if (!this._pausedHandoff || !this.pipeline?.id) return false;
    if (this._handedOff) return true;
    let row = null;
    try { row = pipelineRowStamp(this.pipeline.id); } catch { return false; }
    this._handedOff = !row || row.status !== 'paused' || row.pausedBy !== this._pauseToken;
    return this._handedOff;
  }

  _startHeartbeat() {
    if (!this.pipeline?.id) return;
    claimPipelineOwnership(this.pipeline.id);
    if (this._heartbeatTimer) return;
    this._heartbeatTimer = setInterval(() => {
      try { touchHeartbeat(this.pipeline.id); } catch {}
    }, HEARTBEAT_INTERVAL_MS);
    this._heartbeatTimer.unref?.();
    if (!this._controlTimer) {
      try {
        const stale = discardPendingPipelineCommands(this.pipeline.id);
        if (stale) this._log('orchestrator', 'info', `control: discarded ${stale} stale command(s) from before this run was (re)started`);
      } catch {}
      this._controlTimer = setInterval(() => {
        try { this._checkControlSlot(); } catch {}
      }, controlCheckIntervalMs());
      this._controlTimer.unref?.();
    }
  }

  _stopHeartbeat() {
    if (this._heartbeatTimer) { clearInterval(this._heartbeatTimer); this._heartbeatTimer = null; }
    if (this._controlTimer) { clearInterval(this._controlTimer); this._controlTimer = null; }
    if (this.pipeline?.id) clearPipelineOwnership(this.pipeline.id);
  }

  _checkControlSlot() {
    if (!this.pipeline?.id) return;
    if (this._rehydrated === false) return;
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

  async _completePaused() {
    this._manifestWritesClosed = true;
    await this._manifestWrites;
    await runTeardown.noteBranchTips(this);
    if (this.state.status === 'stopped') return await this._settleStopped();
    const rp = this.state.resumePoint;
    this._metricsIv.pauses += 1;
    this._metricsIv.pausedAt = new Date().toISOString();
    this._metricsIv.lastPauseReason = this.pauseReason || null;
    this._metricsIv.lastPauseDetail = this.pauseDetail == null ? null : redactAskText(this.pauseDetail).slice(0, 400);
    if (rp && typeof rp === 'object') {
      if (this._setupDone) { delete rp.setupIncomplete; delete rp.titleProvisional; }
      else {
        rp.setupIncomplete = true;
        rp.titleProvisional = this.state.titleProvisional === true;
      }
      rp.interventions = { ...this._metricsIv };
      if (this.state.lastAction && this.state.lastAction.kind === 'pause') rp.lastAction = { ...this.state.lastAction };
      else delete rp.lastAction;
      if (this.pauseReason === REASON.DRAIN && this._drainResumeAs) rp.resumeAs = this._drainResumeAs;
      else delete rp.resumeAs;
      if (this.pauseReason === REASON.USAGE_LIMIT && this.limitResetAt) rp.limitResetAt = this.limitResetAt;
      else delete rp.limitResetAt;
      if (this.pauseReason === REASON.USAGE_LIMIT && this._autoLimitResumes > 0) rp.autoLimitResumes = this._autoLimitResumes;
      else delete rp.autoLimitResumes;
      if (this.pauseReason === REASON.MODEL_CONFIRM && this.modelConfirm) rp.modelConfirm = { ...this.modelConfirm };
      else delete rp.modelConfirm;
      if (this.pauseReason === REASON.USAGE_LIMIT && this.limitModel) rp.limitModel = this.limitModel;
      else delete rp.limitModel;
      if (this.pauseReason === REASON.USAGE_LIMIT && this.limitScope) rp.limitScope = this.limitScope;
      else delete rp.limitScope;
      if (this._confirmedModels.length) rp.confirmedModels = [...this._confirmedModels];
      else delete rp.confirmedModels;
      this._pauseToken ||= randomUUID();
    }
    this._setStatus('paused');
    const stopped = () => this.state.status === 'stopped' && !this._rowHandedOff();
    await this._parkExecEnv();
    const consequences = pauseConsequences(this.pauseReason);
    if (consequences.stagesResults && this.memory) {
      const before = this.memoryChanges.length;
      await this._syncMemory(null, { nodeId: 'final', executionId: null, label: 'the run end' }).catch(() => {});
      this._memoryFrame(before);
    }
    if (stopped()) return await this._settleStopped();
    const persisted = await this._persist();
    if (stopped()) return await this._settleStopped();
    if (persisted && this._pauseToken) this._pausedHandoff = true;
    if (!this.pauseReason) await this._auditAction('pause', 'Pipeline **paused**').catch(() => {});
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

  _engineLastPoint() { return null; }

  async _engineCreditParked(_rp, _keys) {}

  _engineAgentKeys() { return new Set(); }

  async _cliFindingFor(err, engine) {
    if (classifyError(err) != null || this.execEnv) return null;
    if (!this.opts.cliCheck && (this.claude.mock || !cliChecksApply())) return null;
    const finding = await (this.opts.cliCheck ?? checkCli)(engine, { force: true }).catch(() => null);
    if (!finding) return null;
    err.cliFinding = finding;
    err.errorClass = 'cli';
    return finding;
  }

  async _pauseForFailure(err, fallbackPoint = null) {
    const site = !this._rehydrated ? 'resume' : this._setupDone ? 'shell' : 'setup';
    const verdict = isTerminal(err) ? { outcome: 'error' }
      : resolveFailure({ site, cls: classifyError(err), auto: this.auto });
    if (verdict.outcome !== 'pause') { markTerminal(err); return null; }
    if (err?.cliFinding && classifyError(err) === 'cli') this._pauseFor(verdict.reason, err, { cls: 'cli', detail: findingNote(err.cliFinding) });
    else this._pauseFor(verdict.reason, err);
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

  _launchVerdict(err) {
    const verdict = resolveFailure({ site: 'launch', cls: classifyError(err), auto: this.auto });
    if (verdict.outcome !== 'error') {
      this._log('orchestrator', 'warn', `failure policy asks to ${verdict.outcome} a launch failure, but no pipeline row exists to resume into; ending the run as an error`);
    }
    markTerminal(err);
  }

  async _replaySetup() {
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
    this._checkAbort();
    const missing = this.members.some((m) => !this.workDirs.get(m.projectKey));
    if (missing) {
      if (this.workMode === 'git') this._setupStage(WORKTREE_STAGE);
      await this._setupRunRoot({ replay: true });
    }
    if (this.state.titleProvisional) this._kickoffTitleGeneration();
    this._checkAbort();
    this._setupStage('Building the knowledge graph');
    if (this.isWorkspace) await this._buildWorktreeGraphAll(); else await this._buildWorktreeGraph();
    this._checkAbort();
    this._setupStage('Preparing the agents');
    const resolvedSkills = await this._gateSkillsAndAssets(this._engineAgentKeys());
    await appendAudit(this.pipeline.dir, 'Setup replayed on resume (the paused run never finished it).');
    return resolvedSkills;
  }

  async _gateSkillsAndAssets(agentKeys) {
    const keys = [...(agentKeys || [])];
    const requiredSkills = collectRequiredSkills(this.registry, keys);
    let resolvedSkills = new Map();
    if (requiredSkills.length) {
      const skillCtx = { repoRoot: REPO_ROOT, projectDir: this.projectDir, pluginDirs: pluginSkillDirs() };
      resolvedSkills = validateSkills(requiredSkills, skillCtx);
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

  async _resolveTopology(_registry) { throw new Error('engine hook not implemented: _resolveTopology'); }

  async _decideTopology(_o = {}) { return null; }

  async _engineRun(_args) { throw new Error('engine hook not implemented: _engineRun'); }

  _enginePrePausePoint() { throw new Error('engine hook not implemented: _enginePrePausePoint'); }

  _engineRehydrate(_rp) { throw new Error('engine hook not implemented: _engineRehydrate'); }

  _bookend(name, status) {
    const executionId = `x:${name}:1`;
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

  _closeSyncStage() {
    if (!this._syncStageOpen) return;
    this._syncStageOpen = false;
    const pre = this.state.steps.find((s) => s.key === 'x:preflight:1');
    if (pre && pre.status === 'start') this._clockResume('x:preflight:1');
    this._bookend('sync', this._syncStageFailed ? 'error' : 'done');
  }

  _diffBaseRecord(key) {
    const st = this.state;
    return this.isWorkspace ? (st?.branches?.[key] || null) : (st?.branch || st?.branches?.[key] || null);
  }

  _setAutoMergeRecord(key, auto) {
    const recs = new Set([this.state?.branches?.[key], this.isWorkspace ? null : this.state?.branch].filter(Boolean));
    for (const rec of recs) {
      if (auto) rec.autoMerge = auto;
      else if ('autoMerge' in rec) delete rec.autoMerge;
    }
  }

  _baseRefNames(key, rec) { return mergeBases.baseRefNames(this, key, rec); }
  _baseRefsNow(key, dir, rec) { return mergeBases.baseRefsNow(this, key, dir, rec); }
  _baseTips(key, dir, rec) { return mergeBases.baseTips(this, key, dir, rec); }
  _autoMergeOf(dir, key, ours, theirs) { return mergeBases.autoMergeOf(this, dir, key, ours, theirs); }
  _diffBasePlan(key, dir, rec, opts) { return mergeBases.diffBasePlan(this, key, dir, rec, opts); }
  _refreshMergeBases() { return mergeBases.refreshMergeBases(this); }
  _refreshMergeBasesNow(todo) { return mergeBases.refreshMergeBasesNow(this, todo); }
  _dropMergeBaseRef(key) { return mergeBases.dropMergeBaseRef(this, key); }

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

  _endPreflight() {
    this.state.setupStage = null;
    const row = this.state.steps.find((s) => s.key === 'x:preflight:1');
    if (row && row.status === 'start') this._bookend('preflight', 'done');
  }

  _initRunners(_opts) {}
}

export const _testing = { SKILLS_MAX, skillLabel, mergeSkills };
