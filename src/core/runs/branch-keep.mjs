// src/core/runs/branch-keep.mjs — why the branch of a run stays when the run is archived.
//
// Archive deletes the local branch that a run worked on. By then the name can be needed by another run, or by one that waits
// for its start, and it can be a person's: a checkout of theirs had it, or they made it again for new work.

import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { promisify } from 'node:util';
import { getDb } from '../db.mjs';
import { gitAnswered, gitAvailable } from '../git-available.mjs';
import { mayBeThere } from '../real-folder.mjs';
import { guardedGitEnvSync } from '../git-guard.mjs';
import { sameDir } from '../terminal/same-dir.mjs';
import { gitCommonDir, holderText } from '../worktree-registry.mjs';
import { liveFeature } from '../workspace-prs.mjs';
import { parseJsonOr } from '../json-file.mjs';
import { sanitizeBranchName } from '../../shared/branch-name.mjs';
import { ENDED_SET, LIVE_SET } from '../../shared/run-status.mjs';
import { branchRecordsOf } from './run-state.mjs';
import { freedBranchDir, isPersons } from './freed-branches.mjs';

const run = promisify(execFile);
const parseJson = (t) => (typeof t === 'object' ? t : parseJsonOr(t, null));

/** Run on the source branch (branch.sameAsSource): archive never deletes
 *  (a) a same-branch run's own source, whatever its record says (D1: its `feature` is its hidden branch), nor
 *  (b) a branch ANOTHER live (non-archived) same-branch run in the same project committed onto — a chain
 *      after a normal run, or a "Run branches" source pick: after its merge back that run's work lives ONLY there. */
export const keepsSource = (br, name) => !!br && br.sameAsSource === true && name === br.source;

/** Whether the project at `projectDir` is in the workspace now. */
const inWorkspace = (workspaceId, projectDir) => getDb().prepare('SELECT project_key AS path FROM workspace_projects WHERE workspace_id = ?').all(workspaceId)
  .some((m) => sameDir(m.path, projectDir));
/** Whether a workspace run that was told the name `told` can use `name` in one of its projects: there it has the project's name after it. */
const nameInWorkspace = (told, name) => !!told && (name === told || name.startsWith(`${told}-`));

/** The runs whose record can name the branch: [{ id, status, archived_at, target, project_key, … }].
 *  ponytail: a text prefilter + JS check per archive; index the branch names if archives ever get hot. */
function runsNaming(row, name) {
  const text = JSON.stringify(name).slice(1, -1);
  return getDb().prepare(`SELECT id, status, archived_at, target, project_key, workspace_key, branch, workspace_meta FROM pipelines
    WHERE coalesce(is_test, 0) = ? AND (instr(coalesce(branch, ''), ?) OR instr(coalesce(workspace_meta, ''), ?)
      OR (archived_at IS NULL AND instr(coalesce(branch, ''), '"plannedFeature"')))`)
    .all(row.is_test ? 1 : 0, text, text);   // a try's branches are in Worca's copy of the project
}

/** Why another run needs the branch `name` of `t`'s project, or null. One that has been archived needs none, but the
 *  checkout a person had of it may hold work of theirs. One that is not set up yet has no checkout, and says which
 *  branches it was told to use (`plannedFeature`, `start`). */
function neededByRun(row, t, name) {
  for (const r of runsNaming(row, name)) {
    if (r.id === row.id) continue;
    const live = !r.archived_at;
    const early = live && !ENDED_SET.has(r.status) ? parseJson(r.branch) : null;
    const starts = `run ${r.id} ${LIVE_SET.has(r.status) ? 'is starting on it' : 'was told to use it and is not set up yet'}`;
    const from = early?.start?.members?.[t.key]?.source || early?.start?.source;
    if (early && r.target === 'workspace' && (from === name || nameInWorkspace(early.plannedFeature, name))
      && (parseJson(r.workspace_meta)?.projects?.some((p) => p?.projectKey === t.key) || inWorkspace(r.workspace_key, t.projectDir))) return starts;
    for (const [k, b] of branchRecordsOf(r)) {
      if (k !== t.key) continue;
      if (live && keepsSource(b, name)) return `run ${r.id} committed onto it (run on the source branch)`;
      // Why: Not only for live runs: a person may have moved an archived run's
      // checkout, with commits only this branch has.
      if (liveFeature(b) === name && isPersons(b) && !existsSync(b.worktreeDir)) return `the checkout of run ${r.id} was ${holderText(b.worktreeDir)}`;
      if (live && liveFeature(b) === name && !b.archiveBranch?.gone) return `run ${r.id} works on it too`;
      if (early && b && !b.worktreeDir && [b.plannedFeature, b.source, b.start?.source].includes(name)) return starts;
    }
  }
  return null;
}

/** Why a run that waits for its start needs the branch `name` of `t`'s project, or null: a scheduled run, a schedule, a run
 *  sequence. It starts from the branch, or works on it. */
function neededByWaitingRun(row, t, name) {
  if (row.is_test) return null;
  const db = getDb();
  // Asked last, after the branch: these are the runs of every project, and the folder of another one can be on a disk that does not answer.
  const here = (w) => (w.workspace_id ? inWorkspace(w.workspace_id, t.projectDir) : w.project_key === t.key || sameDir(w.project_dir, t.projectDir));
  const uses = (w) => {
    const q = parseJson(w.request) || {};
    const told = typeof q.featureBranch === 'string' && q.featureBranch ? sanitizeBranchName(q.featureBranch) : null;
    return [q.sourceBranch, q.sourceBranchByKey?.[t.key]].includes(name) || (w.workspace_id ? nameInWorkspace(told, name) : told === name);
  };
  // `fired` and no run yet: its run has not saved its row.
  const tickets = db.prepare(`SELECT s.project_key, s.project_dir, s.workspace_id, s.request, s.source_from_previous,
      CASE s.after_kind WHEN 'pipeline' THEN s.after_id ELSE (SELECT COALESCE(p.pipeline_id, p.resume_pipeline_id) FROM scheduled_runs p WHERE p.id = s.after_id) END AS after_run
    FROM scheduled_runs s WHERE s.status IN ('scheduled', 'firing', 'missed') OR (s.status = 'fired' AND s.pipeline_id IS NULL)`).all();
  if (tickets.some((w) => (uses(w) || (w.source_from_previous && w.after_run === row.id)) && here(w))) return 'a scheduled run will use it';
  if (db.prepare("SELECT project_key, project_dir, workspace_id, request FROM schedules WHERE status != 'ended'").all().some((w) => uses(w) && here(w))) return 'a schedule starts its runs on it';
  const sequences = db.prepare(`SELECT s.project_key, s.project_dir, s.source_branch, m.request FROM run_sequences s
    LEFT JOIN run_sequence_members m ON m.sequence_id = s.id AND m.pipeline_id IS NULL AND m.skipped_at IS NULL
    WHERE s.ended_at IS NULL AND s.canceled_at IS NULL`).all();
  return sequences.some((w) => (w.source_branch === name || uses(w)) && here(w)) ? 'a run sequence that has not ended uses it' : null;
}

/** Whether a run, this one or another of the project, is known to have left the branch `name` at the commit `tip`. Where its
 *  last check of the base found the branch is no proof: that can be long after the run (base-conflicts.mjs). Nor is what a run
 *  left that went on from a person's commit (`movedOutside`, run-teardown.mjs): that commit is below it. */
export function leftByARun(row, t, name, tip) {
  const left = (b) => [b.baseSha, b.published?.sha, ...(b.movedOutside === 'yes' ? [] : [b.tipSha, b.commit, b.retainedApplied?.sha])];
  return !!tip && runsNaming(row, name).some((r) => branchRecordsOf(r).some(([k, b]) => k === t.key && b
    && ((b.feature === name && left(b).includes(tip)) || (b.source === name && b.movedOutside !== 'yes' && b.mergeBack?.sha === tip))));
}

/** The ids of the runs that paused with the branch `name` at the commit `tip`. */
export const pausedAt = (row, t, name, tip) => runsNaming(row, name)
  .filter((r) => branchRecordsOf(r).some(([k, b]) => k === t.key && b?.feature === name && b.pausedTip === tip)).map((r) => r.id);

/** True when `feature`'s tip, or `at` below it, is reachable only from `feature` itself: archiving would lose commits. */
export async function onlyOnThisBranch(repoDir, feature, at = `refs/heads/${feature}`) {
  if (!mayBeThere(repoDir) || !gitAvailable()) return false;   // no repo, no branch to lose
  const env = guardedGitEnvSync(repoDir);
  try {
    await run('git', ['rev-parse', '--verify', '--quiet', `refs/heads/${feature}`], { cwd: repoDir, env, timeout: 10_000 });
  } catch (err) { return !gitAnswered(err); }                     // git says it is gone; a git that gave no answer: keep it
  try {
    const { stdout } = await run('git', ['for-each-ref', '--contains', at, '--format=%(refname)', 'refs/heads', 'refs/remotes'],
      { cwd: repoDir, env, timeout: 30_000, maxBuffer: 8 * 1024 * 1024 });
    return !stdout.split('\n').some((r) => r && r !== `refs/heads/${feature}`);
  // Why: When git fails here, answer true: a false deletes the branch, maybe with commits that nothing else holds.
  } catch { return true; }                                        // cannot tell: keep it
}

/** Why the branch `name` of the run's member `t` ({ key, projectDir, br }) stays when the run is archived, or null. A checkout
 *  a person made may hold commits of theirs that are on this branch only, and its folder may just have been moved. */
export async function branchNeeded(row, t, name) {
  if (isPersons(t.br) && !existsSync(t.br.worktreeDir)) return `its checkout was ${holderText(t.br.worktreeDir)}`;
  const common = await gitCommonDir(t.projectDir);
  // Why: A person may have moved the checkout by hand: what they committed there can be on this branch only.
  const freed = common && freedBranchDir(common, name);
  if (freed) return `a checkout that had it was deleted or moved away by hand from ${freed}, and what was committed there may be nowhere else; delete it yourself when nothing needs it`;
  return neededByRun(row, t, name) || neededByWaitingRun(row, t, name);
}

/** Why the branch stays for what is on it, or null: `tip`, the commit it was at when the archive began, is on no other branch,
 *  and no run is known to have left it there with only its own work. A person may have made the branch again, or gone on with
 *  it; or the run did it, and nothing noted that. Where the guard refuses the repository's config nothing can be asked, and its
 *  refusal is the reason. */
export async function branchHoldsOthersWork(row, t, name, tip) {
  if (row.is_test || leftByARun(row, t, name, tip)) return null;
  const alone = await onlyOnThisBranch(t.projectDir, name, tip).catch((err) => err.message);
  if (!alone || typeof alone === 'string') return alone || null;
  return 'it has commits that are on no other branch, and Worca cannot tell whether a person made some of them; delete it yourself when nothing needs it';
}
