// src/core/exec-env/sweep.mjs
// Orphan sandboxes, per backend: tagged with this worca instance's tag but owned by no resumable run.
// Paused/interrupted runs keep theirs (they expire on their own provider timeout, or reconnect).
import { getDb } from '../db.mjs';
import { worcaHome } from '../projects.mjs';
import { mockEnabled } from '../claude-runner.mjs';
import { instanceTag } from './policy.mjs';
import { e2bClient } from './backends/e2b.mjs';
import { getExecBackend, listExecBackends } from './registry.mjs';
import { ENDED_SET } from '../../shared/run-status.mjs';

export async function sweepOrphans({ client, instance, keepRun, dryRun = false, all = false }) {
  const killed = []; const kept = [];
  for (const item of await client.list({ worca: '1', worcaInstance: instance })) {
    const runId = item.tags?.worcaRunId || null;
    if (!all && runId && keepRun(runId)) { kept.push({ sandboxId: item.id, runId }); continue; }
    if (!dryRun) await client.remove(item.id).catch(() => false);
    killed.push({ sandboxId: item.id, runId });
  }
  return { killed, kept };
}
/** e2b compat (test/exec-env-sweep.test.mjs). */
export const sweepOrphanSandboxes = ({ sdk, conn, ...rest }) => sweepOrphans({ client: e2bClient(sdk, conn), ...rest });
export const countRunningSandboxes = (sdk, conn) => e2bClient(sdk, conn).countRunning();

// Why: Paused and interrupted runs count as alive: their sandbox can hold work that is not home yet.
export function keepRunFromDb(runId) {
  const row = getDb().prepare('SELECT status FROM pipelines WHERE id = ?').get(runId);
  return !!row && !ENDED_SET.has(row.status);
}

/** bootMaintenance (every backend) + `worca e2b sweep`. A no-op when the backend is not configured (never in mock). */
export async function sweepBackend(backend, { dryRun = false, all = false, env = process.env, timeoutMs = 30_000 } = {}) {
  if (mockEnabled() || !backend.configured(env)) return { skipped: true, killed: [], kept: [] };
  const work = (async () => sweepOrphans({ client: await backend.open({ env }), instance: instanceTag(worcaHome()), keepRun: keepRunFromDb, dryRun, all }))();
  return Promise.race([work, new Promise((_, rej) => setTimeout(() => rej(new Error(`${backend.name} sweep timed out`)), timeoutMs).unref?.())]);
}
export const sweepConfiguredSandboxes = (o) => sweepBackend(getExecBackend('e2b'), o);

// Why: Catch per backend: one that cannot be reached would end boot maintenance, and no run resumes.
export async function sweepAllBackends() {
  const out = {};
  await Promise.all(listExecBackends().map(async (backend) => {
    try {
      const r = out[backend.name] = await sweepBackend(backend);
      if (r.killed?.length) console.log(`[worca-ui] ${backend.name}: removed ${r.killed.length} orphan sandbox(es)`);
    } catch (err) {
      console.error(`[worca-ui] ${backend.name} sweep failed: ${err?.message || err}`);
    }
  }));
  return out;
}
