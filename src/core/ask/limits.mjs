import { askMaxTurns as readAskMaxTurns, askMaxBudgetUsd as readAskMaxBudgetUsd, readSettings } from '../settings.mjs';
import { cachedPolicyForKey } from '../policy/cache.mjs';
import { fieldsForRun } from '../policy/effective.mjs';
import { resolveSetting } from '../settings-cascade.mjs';
import { TEXT_EXTENSIONS, BINARY_EXTENSIONS } from './attachment-kind.mjs';

export const ASK_LIMITS = Object.freeze({
  turnsPerThread: 1,
  turnsGlobal: 3,
  turnTimeoutMs: 30 * 60 * 1000,
  jobGraceMs: 30_000,
  emptyThreadSweepMs: 24 * 60 * 60 * 1000,
  attachment: Object.freeze({
    maxFiles: 8,
    maxBytesPerFile: 100 * 1024 * 1024,
    maxBytesPerBinaryFile: 100 * 1024 * 1024,
    maxBytesPerMessage: 100 * 1024 * 1024,
    extensions: TEXT_EXTENSIONS,
    binaryExtensions: BINARY_EXTENSIONS,
  }),
  showFiles: Object.freeze({
    maxFiles: 12,
    cardBytes: 100 * 1024 * 1024,
    threadBytes: 500 * 1024 * 1024,
    textBytes: 1024 * 1024,
  }),
  tabs: Object.freeze({
    opensPerTurn: 3,
    headerTabs: 6,
    textDefaultChars: 20_000,
    textMaxChars: 30_000,
  }),
  contextHeaderMaxChars: 1024,
  inlineAttachmentsMaxBytes: 24 * 1024,
  restoredMaxChars: 30_000,
  handoffMaxChars: 400_000,
  handoffContextShare: 0.5,
  blockIoMaxChars: 2048,
  agentLogMaxLines: 50,
  listRunsDefaultLimit: 20,
  listRunsMaxLimit: 100,
  runsScanLimit: 200,
  diffDefaultBytes: 60_000,
  diffMaxBytes: 200_000,
  // Why: Claude Code moves a larger tool result into a file that the chat may not read.
  webPageDefaultChars: 20_000,
  webPageMaxChars: 30_000,
  gitOutputMaxBytes: 200_000,
  gitCaptureMaxBytes: 8_000_000,
  worktreesPerThread: 5,
  worktreesGlobal: 15,
  worktreeCapIdleMs: 60 * 60_000,
  attachmentReadDefaultBytes: 32_000,
  attachmentReadMaxBytes: 200_000,
  artifactsListMaxLimit: 200,
  branchListMaxRows: 200,
  branchListMaxBytes: 60_000,
  branchListWorkspaceMs: 15_000,
  artifactReadDefaultBytes: 60_000,
  artifactReadMaxBytes: 200_000,
  // Why: Claude Code moves a far longer tool result into a file the chat may not read.
  runLogDefaultBytes: 20_000,
  runLogMaxBytes: 30_000,
  runLogTailMax: 500,
  timelineMaxSteps: 200,
  progressDirectionsMax: 20,
  directionTextMaxChars: 500,
  directionFieldMaxChars: 200,
  timelineMaxBytes: 30_000,
  scriptListMaxRows: 200,
  scriptSourceDefaultBytes: 60_000,
  scriptSourceMaxBytes: 200_000,
  scriptLogMaxLines: 200,
  scriptLogMaxBytes: 16 * 1024,
  scriptOutputMaxBytes: 16 * 1024,
  scriptTestDefaultTimeoutSec: 120,
  scriptTestMaxTimeoutSec: 600,
  scriptVerdictMaxIssues: 50,
  scriptResultFieldMaxChars: 2000,
  briefMaxChars: 32_000,
  metricsRunsDefaultLimit: 20,
  metricsRunsMaxLimit: 100,
  metricsBreakdownMaxRows: 20,
  workflowTaskMaxChars: 32_000,
  workflowNoteMaxChars: 200,
  proposalNoteMaxChars: 200,
  proposalReasonMaxChars: 200,
  catalogModelsMax: 48,
  commentBodyMaxChars: 4000,
  commandsPerThread: 3,
  commandMaxMs: 30 * 60_000,
  // Why: fetch gives up after 300 s without an answer, so a longer wait would end in an error.
  commandWaitMaxSec: 240,
  commandWaitDefaultSec: 60,
  commandOutputPageChars: 8000,
  commandMaxChars: 4000,
  commandSummaryMaxChars: 120,
  commandSessionIdleMs: 10 * 60_000,
  commandCardTailChars: 4000,
  titleMaxChars: 120,
  headerRuns: 5,
  headerCards: 5,
  headerAttachments: 5,
  deltaBatchMs: 50,
  deltaBatchChars: 256,
  defaultEffort: 'high',
});

export function askLimits({ readMaxTurns = readAskMaxTurns, readMaxBudgetUsd = readAskMaxBudgetUsd, projectKey = null, readStored = readSettings } = {}) {
  if (projectKey && readMaxTurns === readAskMaxTurns && readMaxBudgetUsd === readAskMaxBudgetUsd && readStored === readSettings) {
    return { maxTurns: resolveSetting('askMaxTurns', { projectKey }).value, maxBudgetUsd: resolveSetting('askMaxBudgetUsd', { projectKey }).value };
  }
  const out = { maxTurns: readMaxTurns(), maxBudgetUsd: readMaxBudgetUsd() };
  if (projectKey) {
    const p = cachedPolicyForKey(projectKey);
    if (p) {
      const f = fieldsForRun(p.doc);
      const stored = readStored() || {};
      const t = f['ask.maxTurns'];
      if (t && t.kind === 'default' && stored.askMaxTurns === undefined) out.maxTurns = t.value;
      const b = f['ask.maxBudgetUsd'];
      if (b && b.kind === 'default' && stored.askMaxBudgetUsd === undefined) out.maxBudgetUsd = b.value;
    }
  }
  return out;
}
