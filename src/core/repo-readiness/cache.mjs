import { EventEmitter } from 'node:events';
import { quickFingerprint } from './facts.mjs';
import { evaluateReadiness as realEvaluate } from './evaluate.mjs';
import { buildReport, summaryOf } from './report.mjs';
import { usedEngines, HISTORY_DAYS } from './used.mjs';
import { runEngineCounts } from '../runs/run-history.mjs';
import { readinessTools } from '../settings.mjs';
import { INTERACTIVE_TIMEOUT_MS } from '../git-sync.mjs';

export const cache = new EventEmitter();

let evaluate = realEvaluate;
export function _setEvaluateForTest(fn) { evaluate = fn || realEvaluate; }

const entries = new Map();
const inflight = new Map();

async function cacheKey(dir, ignore, timeoutMs, folder) {
  return `${await quickFingerprint(dir, { timeoutMs, folder })}\n${dir}\n${folder ? 'folder' : 'git'}\n${[...ignore].sort().join(',')}`;
}

const DEFAULT_USAGE = () => ({ runEngine: 'claude', history: {}, settings: {} });

export function usageInputs({ projectKey, projectDir, runEngine, now = Date.now() }) {
  const since = new Date(now - HISTORY_DAYS * 86_400_000).toISOString();
  let settings = {};
  try { settings = readinessTools({ projectDir, projectKey }); } catch { settings = {}; }
  return { runEngine, history: runEngineCounts(projectKey, since), settings };
}

const signature = (r) => JSON.stringify([
  summaryOf(r),
  Object.entries(r.engines).map(([n, e]) => [n, e.level, [...(e.failing || [])].sort()]).sort(),
]);

function finish(projectKey, base, evaluatedAt, usage, previous) {
  const u = (usage || DEFAULT_USAGE)();
  const report = {
    ...buildReport(base, usedEngines({ engines: Object.keys(base.engines || {}), files: base.files || {}, ...u })),
    checkedAt: new Date(evaluatedAt).toISOString(),
  };
  const entry = entries.get(projectKey);
  if (entry && entry.base === base) entry.report = report;
  if (previous && signature(previous) !== signature(report)) cache.emit('changed', { projectKey });
  return report;
}

export async function getCachedOrEvaluate({
  dir,
  projectKey,
  ignore = [],
  usage,
  timeoutMs = INTERACTIVE_TIMEOUT_MS,
  force = false,
  folder = false,
} = {}) {
  const previous = entries.get(projectKey)?.report ?? null;
  let pending = inflight.get(projectKey);
  if (!pending) {
    const fingerprint = await cacheKey(dir, ignore, timeoutMs, folder);
    pending = inflight.get(projectKey);
    const hit = entries.get(projectKey);
    if (!pending && hit && !force && hit.fingerprint === fingerprint) {
      return finish(projectKey, hit.base, hit.evaluatedAt, usage, previous);
    }
    if (!pending) {
      pending = evaluate({ dir, projectKey, ignore, timeoutMs, folder })
        .then((base) => {
          const evaluatedAt = Date.now();
          if (base.partial) entries.delete(projectKey);
          else entries.set(projectKey, { fingerprint, base, evaluatedAt, report: entries.get(projectKey)?.report ?? null });
          return { base, evaluatedAt };
        })
        .finally(() => { inflight.delete(projectKey); });
      inflight.set(projectKey, pending);
    }
  }
  const { base, evaluatedAt } = await pending;
  return finish(projectKey, base, evaluatedAt, usage, previous);
}

export function readinessSummary(projectKey) {
  const report = entries.get(projectKey)?.report;
  return report ? summaryOf(report) : null;
}
