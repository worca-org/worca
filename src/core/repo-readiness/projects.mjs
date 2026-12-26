import { listProjects } from '../projects.mjs';
import { resolveRunEngine } from '../settings-cascade.mjs';
import { readinessIgnore } from '../settings.mjs';
import { projectKey } from '../store.mjs';
import { INTERACTIVE_TIMEOUT_MS } from '../git-sync.mjs';
import { engineLabel } from '../../shared/engine-switch.mjs';
import { cache, getCachedOrEvaluate, readinessSummary, usageInputs } from './cache.mjs';
import { readinessEnabled } from './evaluate.mjs';
import { effectiveWorkMode } from '../project-kind.mjs';
import { gitState } from '../git-available.mjs';

const runEngineOf = (p) => resolveRunEngine({ projectDir: p.path, projectKey: p.key }).engine || 'claude';

export async function getReadiness(p, { refresh = false } = {}) {
  try {
    const folder = effectiveWorkMode(p.vcs, (await gitState()).available) === 'folder';
    return await getCachedOrEvaluate({
      dir: p.path, projectKey: p.key, timeoutMs: INTERACTIVE_TIMEOUT_MS, force: refresh, folder,
      ignore: readinessIgnore({ projectDir: p.path, projectKey: p.key }),
      usage: () => usageInputs({ projectKey: p.key, projectDir: p.path, runEngine: runEngineOf(p) }),
    });
  } catch (err) {
    console.error(`[worca-ui] readiness ${p.key}: ${err && err.message ? err.message : err}`);
    return null;
  }
}

// Why: The server awaits none of these functions: a rejection from listProjects would end it.
export async function reevaluateReadiness(key) {
  if (!key || !readinessEnabled() || !readinessSummary(key)) return;
  try {
    const p = (await listProjects()).find((x) => x.key === key);
    if (p && p.exists) await getReadiness(p);
  } catch {}
}

// Why: Nobody awaits this and the server handles no rejection: a throw from here would end the server.
export async function reevaluateAllReadiness() {
  if (!readinessEnabled()) return;
  try { for (const p of await listProjects()) await reevaluateReadiness(p.key); } catch {}
}

export function evaluateAddedProject(dir) {
  if (!readinessEnabled()) return Promise.resolve();
  return (async () => {
    try {
      const key = projectKey(dir);
      const p = (await listProjects()).find((x) => x.key === key || x.path === dir);
      if (!p || !p.exists) return;
      const report = await getReadiness(p);
      if (!report) return;
      cache.emit('changed', { projectKey: p.key });
      const notReady = Object.entries(report.engines || {}).find(([, e]) => e.used && e.level === 'not-ready');
      if (notReady) cache.emit('added', { projectKey: p.key, name: p.name, engine: engineLabel(notReady[0]) });
    } catch {}
  })();
}

export function watchReadiness({ projectSyncEvents, policyEvents, emitChanged, broadcast }) {
  cache.on('changed', (e) => emitChanged('readiness-changed', e && e.projectKey ? e.projectKey : null));
  cache.on('added', (e) => broadcast({ type: 'readiness-added', ...e }));
  projectSyncEvents.on('changed', (e) => { void reevaluateReadiness(e && e.projectKey); });
  policyEvents.on('changed', () => { void reevaluateAllReadiness(); });
}

export function readinessAfterSettingsPatch(project, patch) {
  const keys = Object.keys(patch || {});
  if (!readinessEnabled() || !project?.key || !keys.some((id) => id.startsWith('readiness.') || id === 'run.engine')) return;
  void getReadiness(project, { refresh: Object.hasOwn(patch, 'readiness.ignore') });
}
