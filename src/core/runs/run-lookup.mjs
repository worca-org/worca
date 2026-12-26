// src/core/runs/run-lookup.mjs — one run read by its id or store key: its detail and progress, and the lookups the boot sweeps need.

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

/**
 * Aggregate live run progress from the existing readers. Free-text fields
 * (titles, review summaries, question/answer text) are redacted by the caller,
 * not here — this is a pure data assembler. Returns null for an unknown run.
 * @param {string} pipelineId
 * @returns {Promise<null | {runId:string, phase:string|null, status:string|null, phases:Array, tasks:Array, clarify:object, reviews:Array, stepQuestions:Array}>}
 */
export async function readRunProgress(pipelineId) {
  const row = findPipelineRowById(pipelineId);
  if (!row) return null;
  // Read against the RESOLVED id — `pipelineId` may be a run-dir basename/suffix
  // (findPipelineRowById's DIR_ID_RE) that no downstream table keys on.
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

/** The detail `state` of ONE pipeline by id alone — any store key, archived included (the Ask Worca progress
 *  card's hydration read). The keyed History routes keep their full payload; this is the bare rowToState. */
export function readPipelineStateById(id) {
  const row = findPipelineRowById(id);
  return row ? rowToState(row) : null;
}

/**
 * The DB-backed lookups `sweepRunRoots` (worktree.mjs) needs, in ONE place shared by
 * both callers — the server's boot sweep and the `worca doctor` subcommand.
 *
 * The sweep helper itself is deliberately DB-FREE (worktree.mjs is a leaf that must
 * not depend on the DB layer; git-info.mjs documents the same layering rule), so
 * every pipelines-row read is injected from here:
 *   statusOf(id)       -> the row status, 'archived' for an archived run, or null when
 *                         the row is VERIFIABLY gone. THROWS when the lookup itself fails.
 *   membersOf(id)      -> [{ projectKey, projectDir, worktreeDir, checkout, settled }]
 *                         (`checkout`: a person checked it out; `settled`: the run
 *                         has committed its work in it) from the SAME
 *                         JSON columns pipeline-delete.mjs consumes today
 *                         (workspace: state.branches x state.projects; single: the
 *                         state.branch scalar x the store_meta path). Used only when
 *                         `run.json` is missing. THROWS when the lookup fails.
 *   pipelineDirOf(id)  -> the durable artifact dir, for rescue-before-remove.
 *   retainOf(id)       -> a derived retained-work record, or null once no recorded
 *                         checkout is still present. THROWS when the lookup fails.
 *
 * THREE STATES, NEVER TWO. A DB *failure* must never masquerade as "no pipelines
 * row", because the row-less disposition is RECLAIM: if an unopenable sqlite file
 * (corrupt DB, ABI mismatch after a Node upgrade, bad permissions) collapsed to
 * null, the very next boot would force-remove the worktrees and rm -rf the run roots
 * of every `paused`/`interrupted` run — with the rescue triple skipped too, since
 * that only runs when a row exists. That is exactly the §8.12 catastrophe the
 * keep-set exists to prevent, reintroduced on the error path. So these callbacks
 * deliberately DO NOT catch: the throw reaches sweepRunRoots, which skips that run
 * root untouched and logs loudly.
 * @returns {{statusOf:Function, membersOf:Function, pipelineDirOf:Function,retainOf:Function}}
 */
export function runRootSweepLookups() {
  // No try/catch by design (see above): only a successful query that matched nothing
  // returns null. Any DB-level failure propagates to the caller.
  //
  // An ARCHIVED row answers for itself. Archive reclaims the FS; if a run root
  // survived that pass (dirty tree, index.lock, a server that stopped half way), a kept
  // `paused` status would put it in RUN_ROOT_KEEP forever, for the row can never be
  // resumed. Read as row-less, a root whose run.json went first would be renamed out of
  // every later Delete's reach. Nothing of it is rescued, and only work that Archive could
  // not see is retained (cameBackFor).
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
      // Unlike the two above, this one may degrade: it is consulted only AFTER the
      // disposition is decided, and it only names where the rescue copies go. A
      // readdir failure costs the durable copies, never a removal decision.
      try { return await runDirForRow(row); } catch { return null; }
    },
    // P3: a no-project run's unharvested work/ (a crash before its teardown) moves into its pipeline dir and is indexed
    // as `work` artifacts before the sweep reclaims the root. A missing pipeline dir keeps the root (ok:false).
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

/**
 * The DB-backed lookups `sweepLegacyWorktrees` / `sweepLegacyWorktreesAll`
 * (worktree.mjs) need, in ONE place shared by both callers — the server's boot
 * maintenance and the `worca doctor` subcommand. The exact mirror of
 * `runRootSweepLookups` above, for the OTHER sweep (§6 Phase 7 / §8.12).
 *
 * ONE snapshot query, not a per-candidate lookup, because the legacy sweep needs two
 * things off the same three columns: the status of every candidate id (each legacy
 * worktree dir is named by its pipelineId, `worktree.mjs`), and the set of worktree
 * paths ANY row still claims — the "still referenced" skip that protects a run whose
 * path was recorded under a different id shape.
 *
 * THREE STATES, NEVER TWO — and the snapshot is what makes that trivially true here:
 * either the read succeeds, in which case an id that is missing from it is
 * VERIFIABLY row-less, or the read throws out of this factory and the caller sweeps
 * nothing at all. A DB failure can therefore never masquerade as "no pipelines row".
 * (For the legacy sweep row-less means quarantine-log, so the blast radius is smaller
 * than sweepRunRoots' reclaim — but "the DB is broken, so every worktree of every
 * registered project is unclassifiable" is a report, not a disposition.)
 *
 * Referenced paths are read from the same JSON columns pipeline-delete.mjs consumes:
 * a single-project run records `branch.worktreeDir`; a workspace run records one
 * `workspace_meta.branches[<projectKey>].worktreeDir` per member.
 * @returns {{statusOf:Function, referencedPaths:Set<string>}}
 */
export function legacySweepLookups() {
  // No try/catch by design (see above): a DB-level failure propagates to the caller.
  // archived_at IS NULL: an archived row must stop both claiming its worktree path via
  // referencedPaths and reporting a KEEP status, or a path archive failed to remove is
  // pinned forever.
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

/**
 * Read a single pipeline by id, returning its reconstructed state and audit
 * markdown (both rebuilt from the DB). Returns null when no pipeline with that id
 * exists (so callers can map a not-found to a 404 rather than a 500). Resolves the
 * project store key from projectDir and delegates to readPipelineByKey.
 * @param {string} projectDir
 * @param {string} id
 * @returns {Promise<{state:object|null, auditMarkdown:string}|null>}
 */
export async function readPipeline(projectDir, id) {
  const key = projectKey(projectDir);
  const hit = await readPipelineByKey(key, id);
  if (hit) return hit;
  const row = findPipelineRowById(id);
  if (row && workModeOfRow(row) !== 'git' && row.project_key !== key) return readPipelineByKey(row.project_key, id);
  return null;
}

/**
 * Read a pipeline directly from a store key (project-agnostic), reconstructing
 * { state, auditMarkdown } from the DB. Matches by pipeline short-id or by run-dir
 * basename (the old readers matched both). Returns null when the key or id is
 * unknown (so the API maps it to a 404). Accepts a workspace composite key
 * "workspaces/<workspaceKey>".
 */
export async function readPipelineByKey(key, id) {
  const row = lookupPipelineRow(key, id);
  if (!row) return null;
  // Layer-1 results + (if generated) the Layer-2 overview, read from the run dir.
  // File-name literals inlined (not imported from results.mjs) to avoid a load-order
  // cycle: results.mjs imports recordArtifact/resolvePipelineId from the run store.
  const dir = await runDirForRow(row);
  const state = rowToState(row);
  // A resume runs out of the run dir (its session + stepper state live there). Restore
  // clears a reclaimed run's resume_point (pipeline-delete.mjs), but a dir wiped by hand
  // keeps one — gate it on the dir actually existing (no dir, no resume; archive or not).
  if (state.resumable && !(dir && existsSync(dir))) state.resumable = false;
  // Nor without its project (workspace, member) onboarded on this machine: resumeRun refuses it, so the detail hides Resume.
  if (state.resumable && !runOnboarded(row)) state.resumable = false;
  const results = await readJsonFile(join(dir, 'results.json'));
  const overview = await readJsonFile(join(dir, 'overview.json'));
  return {
    state,
    auditMarkdown: buildAuditMarkdown(row),
    artifacts: await listArtifacts(row.id), // [{kind, relPath}] — drives the Live-logs dropdown (project + workspace)
    results,
    overview,
    teamMetrics: readRunLedger(row.id),
    // Team policy (design §10 / board 10): the home the run's policy came from and what the
    // developer did about it — the History meta line's "policy · 1 override" segment.
    policy: readPolicyState(row.id),
    memory: await readMemoryLedger(dir),
    // Skills registry §6 board 9: the set skills the run got — run.json's durable copy in the run dir
    // (detached runs, once torn down); null otherwise.
    skillMount: (await readJsonFile(join(dir, 'run.json')))?.skillMount ?? null,
    ...readPipelineExtras(row.id),
  };
}

/** A run's memory ledger (<runDir>/memory.json, agent-memory P1 amendment A2) as
 *  { mount, changes, totals }, or null when the run wrote none. The ONE reader: the History
 *  detail above serves it whole, ask/tool-deps.mjs' readRunMemory serves get_run the
 *  changes + totals (never the mount path). Read-only, null on any failure. */
export async function readMemoryLedger(dir) {
  const ledger = await readJsonFile(join(dir, 'memory.json'));
  if (!ledger || !Array.isArray(ledger.changes)) return null;
  return { mount: ledger.mount || null, changes: ledger.changes, totals: memoryTotals(ledger.changes), loaded: ledger.loaded || null };
}

/**
 * List pipelines for a workspace from its OWN store namespace
 * (store/workspaces/<workspaceKey>/pipelines), newest-first. `primaryDir` supplies
 * live branch facts (best-effort, primary repo only). Mirrors listPipelines.
 * @param {string} workspaceKey
 * @param {string} [primaryDir]
 * @param {object} [opts]
 */
export async function listWorkspacePipelines(workspaceKey, primaryDir = null, opts = {}) {
  return listPipelines(primaryDir, opts, workspaceKey);
}

/**
 * Read a single workspace pipeline by id, reconstructed from the DB. Resolves the
 * composite "workspaces/<workspaceKey>" store key and delegates to
 * readPipelineByKey (which filters on workspace_key), so there is no
 * path-traversal surface (the server validates the key against WORKSPACE_ID_RE).
 * Returns null when the workspace or id is unknown.
 */
export async function readWorkspacePipeline(workspaceKey, id) {
  return readPipelineByKey(`workspaces/${workspaceKey}`, id);
}
