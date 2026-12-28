import { access } from 'node:fs/promises';
import { join } from 'node:path';
import { listAllPipelines } from '../runs/run-history.mjs';
import { lookupPipelineRow, findPipelineRowById, readStoreMeta, runDirForRow } from '../runs/run-rows.mjs';
import { totalsFor } from '../runs/run-state.mjs';
import { readMemoryLedger, readRunProgress } from '../runs/run-lookup.mjs';
import { listRunArtifacts, resolveIndexedArtifactForRow } from '../runs/artifact-index.mjs';
import { listRunPrIndex, readPrState, readMemberPrStates } from '../runs/run-record.mjs';
import { parsePrRef, prRefMatches } from '../forge.mjs';
import { watchFixRuns, watchFixRunOf } from '../pr-watch.mjs';
import { DIFF_PATCH_FILE } from '../results.mjs';
import { readDirections, directionStates } from '../directions.mjs';
import { readRegularText } from '../regular-file.mjs';
import { GUARDRAIL_PRESETS } from '../guardrails.mjs';
import { buildCatalog } from './catalog.mjs';
import { validateProposal } from './proposal.mjs';
import { chatScopeOf, scopeCardKeys, validateScopeSwitch } from './scope.mjs';
import { validateQuestion } from './question-card.mjs';
import { conversationForThread } from '../chat/conversations.mjs';
import { readAttachmentText, readAttachmentRaw, getAttachment, attachmentPath, getThread, listAttachments, listMessages, findCard } from './store.mjs';
import { replacesError } from './proposal-check.mjs';
import { pauseDetailLine } from '../../shared/cli-finding.mjs';
import { redactAskText, redactAskLines } from './redact.mjs';
import { redactTagged } from './mark-tags.mjs';
import { htmlToText } from './html-text.mjs';
import { ASK_LIMITS } from './limits.mjs';
import { askProgress } from '../ask-projection.mjs';
import { getDb } from '../db.mjs';
import { listProjects, displayPath } from '../projects.mjs';
import { runStatusLine } from '../run-status.mjs';
import { readNightDecisions } from '../night/store.mjs';
import { listPresets } from '../run-presets-store.mjs';
import { defaultGuardrailSetId } from '../guardrail-store.mjs';
import { REMOTE_ENGINES } from '../../shared/exec-env.mjs';
import { execEnvNames } from '../exec-env/registry.mjs';
import { isSecretPath } from '../secret-paths.mjs';
import { chatPrefs } from '../settings.mjs';
import { runStartVerdict } from '../../shared/chat-run-start.mjs';
import { chatReadOutside } from './outside-runs.mjs';
import { pin as metricsPin } from './metrics-proposal.mjs';
import { pin as policyPin } from './policy-proposal.mjs';
import { pin as awayPin } from './away-proposal.mjs';
import { pin as workspacePin } from './workspace-proposal.mjs';
import { pin as actionsPin } from './actions-proposal.mjs';

export const PROPOSAL_PINS = Object.freeze({ metrics: metricsPin, policy: policyPin, away: awayPin, workspace: workspacePin, actions: actionsPin });

export function listPeople({ projectKey = null, workspaceKey = null } = {}) {
  const where = ['started_by IS NOT NULL', "started_by != ''", 'archived_at IS NULL', 'is_test IS NULL'];
  const args = [];
  if (workspaceKey) { where.push('workspace_key = ?'); args.push(workspaceKey); }
  else if (projectKey) { where.push('project_key = ?'); args.push(projectKey); }
  try {
    return getDb().prepare(`
      SELECT MIN(started_by) AS name, COUNT(*) AS runs, MAX(started_at) AS lastRunAt,
             COALESCE(SUM(total_cost_usd), 0) AS totalCostUsd
      FROM pipelines WHERE ${where.join(' AND ')}
      GROUP BY lower(started_by)
      ORDER BY runs DESC, lastRunAt DESC
      LIMIT 200
    `).all(...args);
  } catch { return []; }
}

export function readRunActions(row) {
  try {
    return getDb().prepare('SELECT ts, text, actor FROM pipeline_events WHERE pipeline_id = ? AND actor IS NOT NULL ORDER BY id LIMIT 50')
      .all(row.id)
      .map((r) => ({ at: r.ts, by: r.actor, what: redactAskText(r.text).replace(/\*\*/g, '').replace(/\s+/g, ' ').trim().slice(0, 300) }));
  } catch { return []; }
}

export async function readDiffPatch(row) {
  try {
    const dir = await runDirForRow(row);
    return await readRegularText(join(dir, DIFF_PATCH_FILE));
  } catch {
    return null;
  }
}

export async function hasDiffPatch(row) {
  try {
    const dir = await runDirForRow(row);
    await access(join(dir, DIFF_PATCH_FILE));
    return true;
  } catch {
    return false;
  }
}

export async function readRunMemory(row) {
  try {
    const ledger = await readMemoryLedger(await runDirForRow(row));
    if (!ledger || !ledger.changes.length) return null;
    return { changes: ledger.changes, totals: ledger.totals };
  } catch { return null; }
}

export async function readRunDirections(row) {
  try {
    return directionStates(await readDirections(await runDirForRow(row)));
  } catch { return []; }
}

export function defaultToolDeps({ threadId, viewer = null }) {
  let channelBound = false;
  if (threadId) { try { channelBound = !!conversationForThread(threadId); } catch { channelBound = true; } }
  return {
    viewer: typeof viewer === 'string' && viewer ? viewer : null,
    defaultGuardrailsId: defaultGuardrailSetId,
    listPresets: () => listPresets({ owner: typeof viewer === 'string' && viewer ? viewer : null }),
    listPeople,
    parsePrRef,
    prRefMatches,
    runPrIndex: () => ({ prs: listRunPrIndex(), fixes: watchFixRuns() }),
    readRunPrs: (row) => {
      const p = readPrState(row.id);
      return { pr: p ? { url: p.url, number: p.number, state: p.state } : null, members: readMemberPrStates(row.id), fixesPrUrl: watchFixRunOf(row.id) };
    },
    readRunActions,
    buildCatalog,
    listAllPipelines,
    lookupPipelineRow,
    findPipelineRowById,
    totalsFor,
    runStatusLine: (row) => runStatusLine(row.id),
    readStoreMeta,
    readDiffPatch,
    hasDiffPatch,
    readRunMemory,
    listRunArtifacts: (row, filter) => listRunArtifacts(row.id, filter),
    readRunArtifact: (row, rel) => resolveIndexedArtifactForRow(row, rel),
    readRunProgress: async (row) => {
      const p = await readRunProgress(row.id);
      return p ? { ...p, nightDecisions: readNightDecisions(row.id), directions: await readRunDirections(row) } : p;
    },
    askProgress,
    readAttachment: (id) => {
      const row = threadId ? getAttachment(threadId, id) : null;
      if (!row) return null;
      if (row.kind === 'text') {
        const a = readAttachmentText(threadId, id);
        return a ? { name: a.name, kind: 'text', mime: a.mime, text: a.text } : null;
      }
      const path = attachmentPath(threadId, id);
      return path ? { name: row.name, kind: row.kind, mime: row.mime, bytes: row.bytes, path } : null;
    },
    readAttachmentBody: (id) => (threadId ? readAttachmentRaw(threadId, id)?.buffer ?? null : null),
    htmlToText,
    validateProposal,
    listAttachments: () => {
      if (!threadId) return [];
      try { return listAttachments(threadId); } catch { return []; }
    },
    replacesCheck: (input) => {
      let found = null;
      if (threadId && input && typeof input.replaces === 'string') { try { found = findCard(threadId, input.replaces); } catch { found = null; } }
      return replacesError(input, found);
    },
    pinnedScope: () => {
      if (!threadId) return null;
      let c = null;
      try { c = getThread(threadId)?.context ?? null; } catch { return null; }
      return chatScopeOf(c);
    },
    pins: PROPOSAL_PINS,
    scopeSwitch: {
      async validate(input) {
        let thread = null;
        let messages = [];
        if (threadId) {
          try { thread = getThread(threadId); messages = listMessages(threadId); } catch { thread = null; messages = []; }
        }
        let projects = [];
        try { projects = (await listProjects()).map((p) => ({ ...p, displayPath: displayPath(p.path) })); } catch { projects = []; }
        return validateScopeSwitch(input, { scope: chatScopeOf(thread?.context ?? null), projects, asked: scopeCardKeys(messages) });
      },
    },
    channelBound,
    startVerdict: ({ card, input, origin } = {}) => {
      let readOutside = false;
      if (threadId) { try { readOutside = chatReadOutside(getThread(threadId), listMessages(threadId)); } catch { readOutside = true; } }
      return runStartVerdict({ mode: chatPrefs().runStart, origin, channel: channelBound, confirm: input?.confirm, card, readOutside, tries: 0, triesThisHour: 0 });
    },
    chatQuestions: (() => {
      if (!threadId) return null;
      let bound = null;
      try { bound = conversationForThread(threadId); } catch { bound = null; }
      return bound ? { validate: (input) => validateQuestion(input) } : null;
    })(),
    protectedPaths: [...GUARDRAIL_PRESETS.secure.protectedPaths],
    isSecretPath,
    redact: redactAskText,
    pauseDetailLine,
    redactLines: redactAskLines,
    redactTagged,
    limits: ASK_LIMITS,
    remoteEngines: REMOTE_ENGINES,
    execEnvNames: execEnvNames(),
  };
}
