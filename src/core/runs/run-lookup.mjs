import { join } from 'node:path';
import { existsSync } from 'node:fs';
import { projectKey } from '../store.mjs';
import { workModeOfRow } from '../project-kind.mjs';
import { harvestWork, WORK_ARTIFACT_KIND } from '../no-project-work.mjs';
import { updateRunManifest } from '../run-manifest.mjs';
import { runOnboarded } from '../project-registry.mjs';
import { getDb } from '../db.mjs';
import { readRunLedger } from '../metrics/ledger.mjs';
import { readPolicyState } from '../policy/state.mjs';
import { memoryTotals } from '../memory-sync.mjs';
import { j, lookupPipelineRow, findPipelineRowById, readJsonFile, runDirForRow } from './run-rows.mjs';
import { listPhases, listTasks } from './run-parts.mjs';
import { retainedWorkFor, folderApplyRetainFor, checkoutRecordsFor, cameBackFor, rowToState } from './run-state.mjs';
import { isPersons } from './freed-branches.mjs';
import { recordArtifact, listArtifacts } from './artifact-index.mjs';
import { readPipelineExtras, buildAuditMarkdown } from './run-record.mjs';
import { listPipelines } from './run-history.mjs';

export async function readRunProgress(pipelineId) {
  const row = findPipelineRowById(pipelineId);
  if (!row) return null;
  const id = row.id;
  const extras = readPipelineExtras(id);
  return {
    runId: row.id,
    phase: row.phase ?? null,
    status: row.status ?? null,
    phases: listPhases(id),
    tasks: listTasks(id),
    clarify: extras.clarify,
    reviews: extras.reviews,
    stepQuestions: extras.stepQuestions,
  };
}

export function readPipelineStateById(id) {
  const row = findPipelineRowById(id);
  return row ? rowToState(row) : null;
}

export function runRootSweepLookups() {
  // Why: A lookup that fails must throw: read as 'no such run' or 'nothing kept',
  // it lets the sweep delete work that was never saved.
  const anyRow = (id) => getDb().prepare('SELECT * FROM pipelines WHERE id = ?').get(id) || null;
  const rowById = (id) => { const row = anyRow(id); return row?.archived_at ? null : row; };
  return {
    statusOf: (id) => { const row = anyRow(id); return row?.archived_at ? 'archived' : (row?.status ?? null); },
    retainOf: (id) => {
      const row = anyRow(id);
      if (row?.archived_at) return cameBackFor(row);
      return row ? (retainedWorkFor(row) || checkoutRecordsFor(row) || folderApplyRetainFor(row)) : null;
    },
    membersOf: async (id) => {
      const row = anyRow(id);
      if (!row) return null;
      // Why: Do not catch this: read as a run with no members, the sweep would delete checkouts with work in them.
      const state = rowToState(row);
      if (!state) return null;
      if (state.target === 'workspace') {
        const branches = state.branches && typeof state.branches === 'object' ? state.branches : {};
        const dirByKey = new Map((Array.isArray(state.projects) ? state.projects : [])
          .map((p) => [p.projectKey, p.projectDir]));
        return Object.entries(branches)
          .map(([pk, br]) => ({ projectKey: pk, projectDir: dirByKey.get(pk) || null, worktreeDir: br?.worktreeDir || null, checkout: isPersons(br), settled: br?.workSettled === true }))
          .filter((m) => m.projectDir && m.worktreeDir);
      }
      const projectDir = state.projectDir || null;
      const worktreeDir = state.branch?.worktreeDir || null;
      if (!projectDir || !worktreeDir) return [];
      return [{ projectKey: row.project_key || null, projectDir, worktreeDir, checkout: isPersons(state.branch), settled: state.branch.workSettled === true }];
    },
    pipelineDirOf: async (id) => {
      const row = rowById(id);
      if (!row) return null;
      try { return await runDirForRow(row); } catch { return null; }
    },
    harvestWorkOf: async (id, runRoot, pipelineDir) => {
      if (!pipelineDir) return { ok: false, moved: false, files: [], bytes: 0, unindexed: 0, error: 'no pipeline dir' };
      const h = await harvestWork({ workDir: join(runRoot, 'work'), pipelineDir });
      if (!h.ok) return h;
      for (const rel of h.files) recordArtifact(id, WORK_ARTIFACT_KIND, rel);
      await updateRunManifest(runRoot, { workHarvested: { files: h.files.length, bytes: h.bytes, unindexed: h.unindexed, at: new Date().toISOString() } });
      return h;
    },
  };
}

export function legacySweepLookups() {
  const rows = getDb()
    .prepare('SELECT id, status, branch, workspace_meta FROM pipelines WHERE archived_at IS NULL').all();
  const status = new Map();
  const referencedPaths = new Set();
  for (const row of rows) {
    status.set(row.id, row.status ?? null);
    const branch = j(row.branch, null);
    if (branch?.worktreeDir) referencedPaths.add(branch.worktreeDir);
    for (const br of Object.values(j(row.workspace_meta, null)?.branches || {})) {
      if (br?.worktreeDir) referencedPaths.add(br.worktreeDir);
    }
  }
  return { statusOf: (id) => (status.has(id) ? status.get(id) : null), referencedPaths };
}

export async function readPipeline(projectDir, id) {
  const key = projectKey(projectDir);
  const hit = await readPipelineByKey(key, id);
  if (hit) return hit;
  const row = findPipelineRowById(id);
  if (row && workModeOfRow(row) !== 'git' && row.project_key !== key) return readPipelineByKey(row.project_key, id);
  return null;
}

export async function readPipelineByKey(key, id) {
  const row = lookupPipelineRow(key, id);
  if (!row) return null;
  const dir = await runDirForRow(row);
  const state = rowToState(row);
  if (state.resumable && !(dir && existsSync(dir))) state.resumable = false;
  if (state.resumable && !runOnboarded(row)) state.resumable = false;
  const results = await readJsonFile(join(dir, 'results.json'));
  const overview = await readJsonFile(join(dir, 'overview.json'));
  return {
    state,
    auditMarkdown: buildAuditMarkdown(row),
    artifacts: await listArtifacts(row.id),
    results,
    overview,
    teamMetrics: readRunLedger(row.id),
    policy: readPolicyState(row.id),
    memory: await readMemoryLedger(dir),
    skillMount: (await readJsonFile(join(dir, 'run.json')))?.skillMount ?? null,
    ...readPipelineExtras(row.id),
  };
}

export async function readMemoryLedger(dir) {
  const ledger = await readJsonFile(join(dir, 'memory.json'));
  if (!ledger || !Array.isArray(ledger.changes)) return null;
  return { mount: ledger.mount || null, changes: ledger.changes, totals: memoryTotals(ledger.changes), loaded: ledger.loaded || null };
}

export async function listWorkspacePipelines(workspaceKey, primaryDir = null, opts = {}) {
  return listPipelines(primaryDir, opts, workspaceKey);
}

export async function readWorkspacePipeline(workspaceKey, id) {
  return readPipelineByKey(`workspaces/${workspaceKey}`, id);
}
