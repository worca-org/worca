import { collectFacts } from './facts.mjs';
import { evaluateEngines, DECLARED_ENGINES } from './engines.mjs';
import { CATALOG_VERSION } from './checks.mjs';
import { toolFiles } from './used.mjs';
import { INTERACTIVE_TIMEOUT_MS } from '../git-sync.mjs';

export function readinessEnabled(env = process.env) {
  const v = env.WORCA_READINESS;
  return !(v === '0' || String(v ?? '').toLowerCase() === 'false');
}

function logError(projectKey, id, err) {
  console.error(`[worca-ui] readiness ${id}: ${projectKey ? `${projectKey}: ` : ''}${err?.message || err}`);
}

function unknownReport() {
  const engines = {};
  for (const name of DECLARED_ENGINES) engines[name] = { level: 'unknown', failing: [] };
  return { catalogVersion: CATALOG_VERSION, checks: [], repository: { level: 'unknown', failing: [] }, engines, files: {} };
}

export async function evaluateReadiness({ dir, projectKey, ignore = [], timeoutMs = INTERACTIVE_TIMEOUT_MS, folder = false, committed = null } = {}) {
  try {
    const facts = await collectFacts(dir, { timeoutMs, folder, committed });
    if (facts.error) logError(projectKey, 'facts', facts.error);
    const { checks, repository, engines } = evaluateEngines(facts, { ignore });
    return { catalogVersion: CATALOG_VERSION, checks, repository, engines, files: toolFiles(facts),
      ...(facts.timedOut || facts.error ? { partial: true } : {}) };
  } catch (e) {
    logError(projectKey, 'evaluate', e);
    return unknownReport();
  }
}
