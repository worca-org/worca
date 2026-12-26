import { access, constants, rm, mkdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { basename, dirname, join, isAbsolute, resolve } from 'node:path';

import { projectKey, projectStorePath } from './store.mjs';
import { listArtifacts, recordArtifact } from './runs/artifact-index.mjs';
import { readPipelineByKey } from './runs/run-lookup.mjs';
import { persistPrState, appendAuditById, readMemberPrStates, persistMemberPrState } from './runs/run-record.mjs';
import { retainedWorkFor, checkoutRecordsFor, branchRecordsOf, folderApplyRetainFor, cameBackFor, execEnvOfRow, outOfSight } from './runs/run-state.mjs';
import { branchHoldsOthersWork, branchNeeded, keepsSource } from './runs/branch-keep.mjs';
import { findPipelineRowById, findRunDir, projectDirOfRow } from './runs/run-rows.mjs';
import { claimForArchive, dropArchiveClaim } from './runs/run-ownership.mjs';
import { TRY_STAYS_IN_COPY_TEXT } from '../shared/workflow-tests/project-text.mjs';
import { LIVE_SET } from '../shared/run-status.mjs';
import { branchWent, deletedBranches } from '../shared/run-bulk.mjs';
import { unreadableFile } from '../shared/error-text.mjs';
import { workspaceMembers, liveFeature } from './workspace-prs.mjs';
import { worcaHome } from './projects.mjs';
import { realOnDisk } from './fs-scope.mjs';
import { mayBeThere, removeFolderTree } from './real-folder.mjs';
import { getDb, tx } from './db.mjs';
import { gitPathOf, injectedRecordsOf, isFolderName, openCheckout } from './mount-folder.mjs';
import { memberCheckoutDir, removeWorktree, snapshotWorktreePatch, commitStagedWork, commitOf, headHas, indexTracks, deleteBranchIfAt } from './worktree.mjs';
import { branchTip, holderText, removingWorktreesIn } from './worktree-registry.mjs';
import { canon, keepSavedPatches, membersOfRow, patchDirFor, uncommittedCheckoutsOf, updateBranchRecords, withRunLock, fastForwardSource } from './checkout.mjs';
import { MEMORY_RULES_REL } from './memory-sync.mjs';
import { staleGitLockNote } from './git-lock.mjs';
import {
  rmGuarded, readRunManifest, updateRunManifest, rescueModifiedMounts, scanStrayEntries, copyRunManifestTo, RETAIN_REASONS, RUN_MANIFEST_FILE,
} from './run-manifest.mjs';
import { anyPrHost, findPrForBranch } from './git-info.mjs';
import { retainedWorkPatchName } from './results.mjs';
import { buildRunCommitMessage, readCommitSummary } from './commit-message.mjs';
import { deleteCommentsForRun } from './diff-comments.mjs';
import { byActor } from './identity.mjs';
import { workModeOfRow } from './project-kind.mjs';
import { parseJsonOr } from './json-file.mjs';
import { writeChangesRecordInTx } from './folder-apply.mjs';

export async function refreshFinalPrs(row, state) {
  if (state?.target === 'workspace') {
    const members = workspaceMembers(state).filter((m) => m.projectDir && m.feature);
    if (members.length && (await anyPrHost())) {
      const known = readMemberPrStates(row.id);
      for (const m of members) {
        const pr = await findPrForBranch({ projectDir: m.projectDir, head: m.feature, prUrl: known[m.memberKey]?.url || null });
        if (pr) persistMemberPrState(row.id, m.memberKey, pr);
      }
      return;
    }
    if (members.length) return;
  }
  const branch = liveFeature(state?.branch);
  if (branch && state?.projectDir && await anyPrHost()) {
    const pr = await findPrForBranch({ projectDir: state.projectDir, head: branch, prUrl: row.pr_url || null });
    if (pr) persistPrState(row.id, pr);
  }
}

// Why: A kept checkout that was moved away must stay known to git, or it is broken once it is back.
const goneCheckoutOf = (br) => (br?.worktreeDir && !br.checkout && !br.commitFailed ? br.worktreeDir : null);
const ownBranchOf = (br) => { const name = liveFeature(br); return name && !keepsSource(br, name) && !branchWent(br) ? name : null; };
const waitsForCopy = (row) => branchRecordsOf(row).filter(([, br]) => br?.unseenAtArchive && br.copyDir && br.changes?.state === 'pending' && outOfSight(row, br)).map(([, br]) => br.copyDir);

function err(message, code) { return Object.assign(new Error(message), { code }); }

function lookupRow(storeKey, id) {
  const isWs = typeof storeKey === 'string' && storeKey.startsWith('workspaces/');
  const col = isWs ? 'workspace_key' : 'project_key';
  const val = isWs ? storeKey.slice('workspaces/'.length) : storeKey;
  let row = getDb().prepare(`SELECT * FROM pipelines WHERE ${col} = ? AND id = ?`).get(val, id);
  if (row) return row;
  const m = /-([0-9a-f]{8})$/i.exec(String(id));
  if (m) row = getDb().prepare(`SELECT * FROM pipelines WHERE ${col} = ? AND id = ?`).get(val, m[1].toLowerCase());
  return row || null;
}

function artifactAbsPath(relPath, pipelineDir, storeRootDir) {
  if (isAbsolute(relPath)) return relPath;
  const rel = relPath.replace(/\\/g, '/');
  if (rel.startsWith('plans/') || rel.startsWith('reviews/')) return join(storeRootDir, rel);
  return join(pipelineDir, rel);
}

async function retainedInManifest(row, manifest) {
  const out = [];
  const own = membersOfRow(row);
  const forms = (p) => [resolve(p), canon(p), realOnDisk(p)];
  const repos = forms(worcaHome()).map((home) => join(home, 'runs', row.id, 'repos'));
  for (const m of Array.isArray(manifest?.retain?.members) ? manifest.retain.members : []) {
    if (typeof m?.worktreeDir !== 'string' || !isAbsolute(m.worktreeDir)) continue;
    const dir = resolve(m.worktreeDir);
    const at = (p) => p && basename(p) === basename(dir) && forms(dirname(p)).includes(dirname(dir));
    if (!(repos.includes(dirname(dir)) && isFolderName(basename(dir))) && !own.some((o) => at(o.br?.worktreeDir) || at(o.projectDir && join(o.projectDir, '.worca-cc', 'worktrees', row.id)))) continue;
    if (!(await openCheckout(dir).then(async (folder) => { await folder?.close(); return !!folder; }, () => true))) continue;
    out.push({ projectKey: m.projectKey ?? null, worktreeDir: dir });
  }
  return out;
}

export async function archiveKeepsWork(row) {
  if (!row) return false;
  if (retainedWorkFor(row) || checkoutRecordsFor(row)) return true;
  const runRoot = join(worcaHome(), 'runs', row.id);
  if (!existsSync(runRoot)) return false;
  return (await retainedInManifest(row, await readRunManifest(runRoot, { strict: true }))).length > 0;
}

async function keptWorkText(cannot, members = []) {
  for (const { message, worktreeDir } of members) {
    const closed = unreadableFile(message, worktreeDir);
    const still = closed && await access(join(worktreeDir, closed.file), constants.R_OK).then(() => false, (e) => e.code === 'EACCES' || e.code === 'EPERM');
    if (still) return `${cannot} while retained uncommitted work exists, which cannot be applied or discarded yet: ${closed.text}`;
  }
  return `${cannot} while retained uncommitted work exists; recover it or discard the worktree first`;
}

// Why: Call it only inside withRunLock(id): a Check out, Apply or Restore during its slow looks would lose files.
export async function archivePipeline({ projectDir = null, key = null, workspaceKey = null, id, by = null, forGood = false } = {}) {
  if (!id || typeof id !== 'string') throw err('id is required', 'BAD_REQUEST');

  const storeKey = workspaceKey
    ? `workspaces/${workspaceKey}`
    : (key || (projectDir ? projectKey(projectDir) : null));
  if (!storeKey) throw err('projectKey, projectDir or workspaceKey is required', 'BAD_REQUEST');

  const row = lookupRow(storeKey, id);
  if (!row) return null;
  const cannot = forGood ? 'cannot delete' : 'cannot archive';
  if (LIVE_SET.has(String(row.status || '').toLowerCase())) {
    throw err('cannot delete a running pipeline', 'RUNNING');
  }
  const storeRootDir = projectStorePath(storeKey);
  const pipelinesDir = join(storeRootDir, 'pipelines');
  const runDir = await findRunDir(pipelinesDir, row.id);
  const runRoot = join(worcaHome(), 'runs', row.id);
  if (row.archived_at && (!runDir || (!forGood && waitsForCopy(row).length)) && !existsSync(runRoot) && !(await listArtifacts(row.id)).length) {
    return { ok: true, id: row.id, alreadyArchived: true, warnings: [] };
  }
  const back = cameBackFor(row);
  const trees = back?.members.map((m) => m.worktreeDir).filter(Boolean);
  if (trees?.length) throw err(`${cannot}: ${trees.join(', ')} came back after the run was archived, and may hold work that is nowhere else; ${back.wayOut}`, 'RETAINED_WORKTREE');
  const kept = retainedWorkFor(row);
  if (kept) throw err(await keptWorkText(cannot, kept.members), 'RETAINED_WORKTREE');
  if (checkoutRecordsFor(row)) throw err(`${cannot} while the run is checked out; discard the checkout first`, 'RETAINED_WORKTREE');
  const unreadable = (col) => {
    if (typeof col !== 'string' || !col.trim()) return false;
    try { const p = JSON.parse(col); return p === null || (typeof p !== 'object' && typeof p !== 'string'); }
    catch { return true; }
  };
  const metaUnreadable = row.target === 'workspace' ? unreadable(row.workspace_meta) : unreadable(row.branch);
  if (metaUnreadable && existsSync(runRoot)) {
    throw err(
      `${cannot}: retention metadata is unreadable, so retained uncommitted work inside ${runRoot} cannot be ruled out; inspect and remove that run root, then try again`,
      'RETAINED_WORKTREE',
    );
  }
  if (existsSync(runRoot)) {
    const guardManifest = await readRunManifest(runRoot, { strict: true });
    if ((await retainedInManifest(row, guardManifest)).length) {
      if (guardManifest.retain.reason === RETAIN_REASONS.CHECKOUT) {
        throw err(`${cannot} while the run is checked out; discard the checkout first`, 'RETAINED_WORKTREE');
      }
      throw err(await keptWorkText(cannot), 'RETAINED_WORKTREE');
    }
  }

  const { state } = (await readPipelineByKey(storeKey, row.id)) || { state: null };

  const report = {
    ok: true, id: row.id, archived: true, pipelineDir: runDir,
    planFiles: [], reviewFiles: [], branch: null, worktree: null, runRoot: null, warnings: [],
  };
  if (metaUnreadable) {
    report.warnings.push('retention metadata was unreadable; per-member branch/worktree cleanup was skipped');
  }

  try {
    if (!row.is_test && !row.archived_at) await refreshFinalPrs(row, state);
  } catch (e) {
    report.warnings.push(`pr refresh failed: ${e?.message || e}`);
  }

  const targets = reclaimTargets(row, state, projectDir).filter((t) => t.projectDir);
  const tips = new Map();
  for (const t of row.archived_at ? [] : targets) {
    const name = ownBranchOf(t.br);
    const tip = name && !t.br.archiveBranch ? await branchTip(t.projectDir, name) : null;
    if (tip) tips.set(t.key, tip);
  }

  const claim = row.archived_at ? null : claimForArchive(row.id);
  if (!claim && !row.archived_at) {
    if (findPipelineRowById(row.id)?.archived_at) return { ok: true, id: row.id, alreadyArchived: true, warnings: [] };
    throw err('cannot delete a running pipeline', 'RUNNING');
  }
  try {
    updateBranchRecords(row.id, [...tips.keys()], (br, k) => { br.archiveBranch = { tip: tips.get(k) }; });
    if (claim) {
      const unseen = new Set(branchRecordsOf(row).filter(([, br]) => outOfSight(row, br)).map(([k]) => k));
      const keys = branchRecordsOf(row).filter(([k, br]) => unseen.has(k) || br?.unseenAtArchive).map(([k]) => k);
      updateBranchRecords(row.id, keys, (br, k) => { if (unseen.has(k)) br.unseenAtArchive = true; else delete br.unseenAtArchive; });
    }
    for (const t of targets) if (tips.has(t.key)) t.br.archiveBranch = { tip: tips.get(t.key) };
    const waiting = forGood ? [] : waitsForCopy(findPipelineRowById(row.id));
    return await reclaimArchived({ row, state, report, targets, tips, runDir, runRoot, storeRootDir, pipelinesDir, waiting, by });
  } catch (e) {
    if (claim) {
      updateBranchRecords(row.id, [...tips.keys()], (br) => { if (!branchWent(br)) delete br.archiveBranch; });
      dropArchiveClaim(row.id, claim);
    }
    throw e;
  }
}

function reclaimTargets(row, state, projectDir) {
  if (state?.target === 'workspace') {
    const branches = state.branches && typeof state.branches === 'object' ? state.branches : {};
    const dirByKey = new Map((Array.isArray(state.projects) ? state.projects : []).map((p) => [p.projectKey, p.projectDir]));
    return Object.entries(branches).map(([key, br]) => ({ key, br, projectDir: dirByKey.get(key) || null, label: `${key}: ` }));
  }
  const dir = row.is_test ? projectDirOfRow(row) : (state?.projectDir || projectDir || null);
  return [{ key: row.project_key, br: state?.branch, projectDir: dir, label: '' }];
}

async function reclaimArchived({ row, state, report, targets, tips, runDir, runRoot, storeRootDir, pipelinesDir, waiting, by }) {
  const patches = await keepSavedPatches(row, runDir);
  if (patches) {
    report.warnings.push(`its saved patches are kept in ${patches}`);
    appendAuditById(row.id, `Kept the run's saved patches in \`${patches}\`.`, { actor: by });
  }
  const unapplied = new Set((folderApplyRetainFor(row)?.members || []).map((m) => m.projectKey));
  const arts = await listArtifacts(row.id);
  for (const a of arts) {
    const abs = artifactAbsPath(a.relPath, runDir || join(pipelinesDir, row.id), storeRootDir);
    if (!abs || (runDir && abs.startsWith(runDir))) continue;
    try {
      if (existsSync(abs)) { await rm(abs, { force: true }); }
      if (a.kind === 'plan') report.planFiles.push(abs);
      else if (a.kind === 'review') report.reviewFiles.push(abs);
    } catch {}
  }

  const warn = (t, res) => { for (const stp of res.steps.filter((x) => !x.ok)) report.warnings.push(`${t.label}${stp.step}: ${stp.stderr || 'failed'}`); };
  const branches = [];
  const before = report.warnings.length;
  await removingWorktreesIn(runRoot, targets.map((t) => t.projectDir), async () => {
    for (const t of targets) {
      const wt = t.br?.worktreeDir || null;
      const liveWt = wt && existsSync(wt) ? wt : null;
      // Why: A dropped name may be a newer run's or a person's branch by now: only liveFeature keeps Archive off it.
      const feature = liveFeature(t.br);
      const at = feature && existsSync(t.projectDir) ? tips.get(t.key) ?? await branchTip(t.projectDir, feature) : '';
      const branch = at === '' ? null : ownBranchOf(t.br);
      if (branch) branches.push({ t, branch });
      else if (at && t.br.archiveBranch?.gone) report.warnings.push(`${t.label}kept ${feature}: it was made again after an archive of this run had deleted it; delete it yourself when nothing needs it`);
      else if (at !== '' && t.br.archiveBranch?.deleting) report.warnings.push(`${t.label}left ${feature} alone: Worca had stopped while an archive was deleting it, and a person may have made it again since; if it is there, delete it yourself when nothing needs it`);
      if (liveWt || branch) warn(t, await removeWorktree({ projectDir: t.projectDir, worktreeDir: liveWt ?? goneCheckoutOf(t.br), force: true }));
      if (state?.target !== 'workspace') report.worktree = liveWt;
    }

    if (existsSync(runRoot)) {
      const res = await rmGuarded(runRoot, { worcaHome: worcaHome(), pipelineId: row.id });
      if (res.removed) report.runRoot = runRoot;
      else if (existsSync(runRoot)) report.warnings.push(`run-root: ${res.reason || 'removal refused'}`);
    }
  });
  for (const { t, branch } of branches) {
    const tip = t.br.archiveBranch?.tip;
    const keep = () => branchNeeded(row, t, branch);
    const byHand = 'delete it yourself when nothing needs it';
    const why = await keep() || (tip ? await branchHoldsOthersWork(row, t, branch, tip) : `it is not known what the branch was at when the archive began; ${byHand}`);
    const now = why ? await branchTip(t.projectDir, branch) : null;
    const mark = (is) => updateBranchRecords(row.id, [t.key], (br) => { br.archiveBranch = { tip, ...is }; });
    const keepOrNote = async () => {
      const needed = await keep();
      if (needed) return needed;
      mark({ deleting: true });
      appendAuditById(row.id, `${t.label}Deleting the local branch \`${branch}\`, which is at \`${tip}\`.`, { actor: by });
      return null;
    };
    const res = !why ? await deleteBranchIfAt({ projectDir: t.projectDir, branch, sha: tip, keep: keepOrNote }) : now === '' ? { reason: 'missing' }
      : tip || now ? { reason: 'needed', why } : { reason: 'no-answer', stderr: `git gave no answer about ${branch}; if it is there, ${byHand}` };
    if (res.deleted) {
      mark({ gone: true });
      if (state?.target !== 'workspace') report.branch = branch;
    } else if (res.reason === 'needed') report.warnings.push(`${t.label}kept ${branch}: ${res.why}`);
    else if (res.reason === 'moved' || res.reason === 'unknown-base') report.warnings.push(`${t.label}kept ${branch}: it has moved since the run was archived; ${byHand}`);
    else if (res.reason === 'checked-out') report.warnings.push(`${t.label}branch-delete: git keeps ${branch} for its checkout in ${holderText(res.holder)}`);
    else if (res.reason !== 'missing') report.warnings.push(`${t.label}branch-delete: ${res.stderr || 'failed'}`);
    if (res.reason === 'update-ref' && await branchTip(t.projectDir, branch)) mark({});
  }

  if (runDir && waiting.length) report.warnings.push(`kept the list of its changes: ${waiting.join(', ')} cannot be found now; if it comes back, restore the run to apply or discard them`);
  else if (runDir) {
    await removeFolderTree(join(worcaHome(), 'store'), runDir).catch((e) => {
      // Why: An agent can leave a link here: without ENOTDIR in this check, such a run could never be archived.
      if (e?.code !== 'ENOTDIR' && !e?.closed) throw e;
      report.warnings.push(`run folder: ${e.message}; what is left of it stays`);
    });
  }

  const folderDiscarded = [];
  const neverListed = [];
  const settle = (key, rec, dir, discard) => {
    if (rec?.unseenAtArchive && !unapplied.has(key)) return;
    if (rec?.changes?.state === 'pending') { discard(); folderDiscarded.push(dir); }
    else if (unapplied.has(key)) neverListed.push(dir);
  };
  tx(() => {
    if (row.target === 'workspace') {
      const wm = parseJson(getDb().prepare('SELECT workspace_meta FROM pipelines WHERE id = ?').get(row.id)?.workspace_meta);
      const discardedAt = new Date().toISOString();
      for (const p of Array.isArray(wm?.projects) ? wm.projects : []) {
        const rec = p?.workMode === 'folder' ? wm.branches?.[p.projectKey] : null;
        settle(p?.projectKey, rec, rec?.realDir || p?.projectDir || '', () => {
          writeChangesRecordInTx(row.id, { state: 'discarded', discardedAt }, { memberKey: p.projectKey });
        });
      }
    } else if (workModeOfRow(row) === 'folder') {
      const cur = parseJson(getDb().prepare('SELECT branch FROM pipelines WHERE id = ?').get(row.id)?.branch);
      settle(row.project_key, cur, cur?.realDir || state?.projectDir || '', () => {
        getDb().prepare('UPDATE pipelines SET branch = ? WHERE id = ?')
          .run(JSON.stringify({ ...cur, changes: { ...cur.changes, state: 'discarded', discardedAt: new Date().toISOString() } }), row.id);
      });
    }
    getDb().prepare('DELETE FROM artifacts WHERE pipeline_id = ?').run(row.id);
    deleteCommentsForRun(row.id);
  });
  const left = existsSync(runRoot);
  for (const dir of folderDiscarded) appendAuditById(row.id, `Discarded the run's changes (archived)${byActor(by)}; \`${dir}\` was not touched.${left ? ' Its copy could not all be deleted.' : ''}`, { actor: by });
  for (const dir of neverListed) appendAuditById(row.id, `${left ? 'Could not delete all of' : 'Deleted'} the run's copy with changes that were never listed (archived)${byActor(by)}; \`${dir}\` was not touched.`, { actor: by });
  for (const w of report.warnings.slice(before)) appendAuditById(row.id, `Left in place by the archive: ${w}.`, { actor: by });

  return report;
}

export async function restorePipeline({ projectDir = null, key = null, workspaceKey = null, id } = {}) {
  if (!id || typeof id !== 'string') throw err('id is required', 'BAD_REQUEST');

  const storeKey = workspaceKey
    ? `workspaces/${workspaceKey}`
    : (key || (projectDir ? projectKey(projectDir) : null));
  if (!storeKey) throw err('projectKey, projectDir or workspaceKey is required', 'BAD_REQUEST');

  const row = lookupRow(storeKey, id);
  if (!row) return null;
  if (LIVE_SET.has(String(row.status || '').toLowerCase())) {
    throw err('cannot restore a running pipeline', 'RUNNING');
  }
  if (row.deleted_at) throw err('pipeline was deleted', 'DELETED');
  if (!row.archived_at) {
    return { ok: true, id: row.id, alreadyActive: true, warnings: [] };
  }
  const wasPaused = String(row.status || '').toLowerCase() === 'paused';
  tx(() => {
    getDb().prepare(`UPDATE pipelines SET archived_at = NULL, resume_point = NULL${wasPaused ? ", status = 'interrupted'" : ''} WHERE id = ?`).run(row.id);
  });
  return { ok: true, id: row.id, restored: true, ...(wasPaused ? { wasPaused: true } : {}), warnings: [] };
}

function retainedTargets(state, retained, projectDir = null) {
  const projects = Array.isArray(state.projects) ? state.projects : [];
  const dirByKey = new Map(projects.map((p) => [p.projectKey, p.projectDir]));
  return retained.members.map((member) => ({
    ...member,
    projectDir: state.target === 'workspace'
      ? (dirByKey.get(member.projectKey) || null)
      : (state.projectDir || projectDir || null),
  }));
}

function rescueScope({ row, state, targets, runDir, unsaved }, scope, entries) {
  const runRoot = join(worcaHome(), 'runs', row.id);
  return rescueModifiedMounts({
    baseDir: scope === 'runRoot' ? runRoot : memberCheckoutDir(targets, scope, join(runRoot, 'repos')),
    entries, pipelineDir: runDir, scope, pipelineId: row.id, links: (state?.branches?.[scope] ?? state?.branch)?.mountLinks, unsaved,
  });
}

async function releaseRetainedTargets({ row, state, targets, runDir, report, stamp }) {
  const runRoot = join(worcaHome(), 'runs', row.id);
  const unsaved = [];
  if (existsSync(runRoot) && runDir) {
    // Why: Before the checkouts below go: a mounted file that an agent changed and git ignores is saved nowhere else.
    const manifest = await readRunManifest(runRoot, { strict: true }).catch((err) => {
      unsaved.push(RUN_MANIFEST_FILE);
      report.warnings.push(`what an agent changed in the files Worca mounted could not be looked for: ${err.message}`);
      return null;
    });
    for (const [scope, entries] of Object.entries(injectedRecordsOf(manifest))) {
      report.warnings.push(...await rescueScope({ row, state, targets, runDir, unsaved }, scope, entries));
    }
    report.warnings.push(...await scanStrayEntries({ runRoot, pipelineDir: runDir, unsaved }));
    await copyRunManifestTo(runRoot, runDir);
  }

  const clearedKeys = [];
  for (const target of targets) {
    const result = await removeWorktree({
      projectDir: target.projectDir, worktreeDir: target.worktreeDir, branch: target.dropBranch || null, force: true,
    });
    for (const step of result.steps.filter((s) => !s.ok)) {
      report.warnings.push(`${target.projectKey || 'project'}: ${step.step}: ${step.stderr || 'failed'}`);
    }
    if (!existsSync(target.worktreeDir)) {
      report.worktrees.push(target.worktreeDir);
      clearedKeys.push(target.projectKey ?? null);
    } else {
      report.remaining += 1;
      report.warnings.push(`${target.projectKey || 'project'}: worktree still exists at ${target.worktreeDir}`);
    }
  }

  if (clearedKeys.length) {
    const parse = (t) => { try { return JSON.parse(t); } catch { return undefined; } };
    tx(() => {
      const fresh = getDb().prepare('SELECT branch, workspace_meta FROM pipelines WHERE id = ?').get(row.id);
      if (state.target === 'workspace') {
        const wm = typeof fresh?.workspace_meta === 'string' ? parse(fresh.workspace_meta) : fresh?.workspace_meta;
        if (!wm || typeof wm !== 'object' || !wm.branches || typeof wm.branches !== 'object') {
          if (fresh?.workspace_meta != null) {
            report.warnings.push('retention stamp not cleared: workspace metadata is unreadable');
          }
          return;
        }
        let touched = false;
        for (const k of clearedKeys) { const br = wm.branches[k]; if (br) { stamp(br, k); touched = true; } }
        if (touched) {
          getDb().prepare('UPDATE pipelines SET workspace_meta = ? WHERE id = ?')
            .run(JSON.stringify(wm), row.id);
        }
      } else {
        const br = typeof fresh?.branch === 'string' ? parse(fresh.branch) : fresh?.branch;
        if (!br || typeof br !== 'object') {
          if (fresh?.branch != null) {
            report.warnings.push('retention stamp not cleared: branch metadata is unreadable');
          }
          return;
        }
        stamp(br, clearedKeys[0]);
        getDb().prepare('UPDATE pipelines SET branch = ? WHERE id = ?').run(JSON.stringify(br), row.id);
      }
    });
  }
  const pending = !!folderApplyRetainFor(row) || (await uncommittedCheckoutsOf(findPipelineRowById(row.id))).length > 0;
  // Why: Without runDir, or with something unsaved, the run root holds the only copy of what an agent changed in it.
  if (existsSync(runRoot) && report.remaining === 0 && runDir && !unsaved.length && !pending) {
    const removal = await removingWorktreesIn(runRoot, reclaimTargets(row, state).map((t) => t.projectDir),
      () => rmGuarded(runRoot, { worcaHome: worcaHome(), pipelineId: row.id }));
    if (removal.removed) report.runRoot = runRoot;
    else report.warnings.push(`run-root: ${removal.reason || 'removal refused'}`);
  } else if (existsSync(runRoot) && report.remaining === 0 && !pending) {
    report.warnings.push(runDir ? `run-root kept until the next start of Worca: ${unsaved.join(', ')} could not be copied out of it`
      : 'run-root kept: the pipeline directory to rescue it into is missing');
  }
}

export async function discardRetainedWorktrees({ projectDir = null, key = null, workspaceKey = null, id, by = null } = {}) {
  if (!id || typeof id !== 'string') throw err('id is required', 'BAD_REQUEST');
  const storeKey = workspaceKey
    ? `workspaces/${workspaceKey}`
    : (key || (projectDir ? projectKey(projectDir) : null));
  if (!storeKey) throw err('projectKey, projectDir or workspaceKey is required', 'BAD_REQUEST');

  const row = lookupRow(storeKey, id);
  if (!row) return null;
  if (row.is_test) throw err(TRY_STAYS_IN_COPY_TEXT, 'TEST_TRY');
  if (LIVE_SET.has(String(row.status || '').toLowerCase())) {
    throw err('cannot discard a running pipeline worktree', 'RUNNING');
  }
  const runRoot = join(worcaHome(), 'runs', row.id);
  let retained = retainedWorkFor(row);
  if (!retained && existsSync(runRoot)) {
    const manifest = await readRunManifest(runRoot, { strict: true });
    const live = await retainedInManifest(row, manifest);
    if (live.length) retained = { reason: manifest.retain.reason || 'unknown', members: live };
  }
  if (!retained) {
    return { ok: true, id: row.id, discarded: false, remaining: 0, worktrees: [], patches: [], runRoot: null, warnings: [] };
  }

  const { state } = (await readPipelineByKey(storeKey, row.id)) || { state: null };
  if (!state) throw err('pipeline state is unavailable', 'BAD_REQUEST');
  const storeRootDir = projectStorePath(storeKey);
  const runDir = await findRunDir(join(storeRootDir, 'pipelines'), row.id);

  const targets = retainedTargets(state, retained, projectDir);
  if (targets.some((t) => !t.projectDir)) {
    throw err('cannot discard retained work: a member repository could not be resolved', 'SNAPSHOT_FAILED');
  }

  // Why: Save all members before any removal: a failed save must leave every checkout in place.
  const patchDir = runDir || await patchDirFor(row.id);
  await mkdir(patchDir, { recursive: true });
  const patches = [];
  const lockNotes = [];
  for (const target of targets) {
    const name = retainedWorkPatchName(state.target === 'workspace' ? (target.projectKey || 'member') : null);
    const snap = await snapshotWorktreePatch(target.worktreeDir, join(patchDir, name));
    for (const lock of snap.clearedLocks || []) lockNotes.push(staleGitLockNote(lock));
    const unsaved = snap.ok ? snap.leftOut : `git ${snap.step} failed: ${snap.message}`;
    if (unsaved) throw err(`cannot save recovery patch for ${target.projectKey || target.worktreeDir}: ${unsaved}`, 'SNAPSHOT_FAILED');
    if (snap.file) {
      if (runDir) recordArtifact(row.id, 'retained-work-patch', name);
      patches.push(snap.file);
    }
  }

  const report = {
    ok: true, id: row.id, discarded: false, remaining: 0, worktrees: [], patches,
    runRoot: null, warnings: lockNotes,
  };
  await releaseRetainedTargets({ row, state, targets, runDir, report,
    stamp: (br) => { delete br.commitFailed; br.worktreeRemoved = true; br.branchKept = true; } });
  const dropped = [];
  for (const t of targets) {
    if (t.code !== RETAIN_REASONS.NOT_WRITTEN || !report.worktrees.includes(t.worktreeDir)) continue;
    const rec = state.target === 'workspace' ? state.branches?.[t.projectKey] : state.branch;
    const res = await deleteBranchIfAt({ projectDir: t.projectDir, branch: t.branch, sha: rec?.baseSha });
    if (res.deleted) dropped.push(t.projectKey ?? null);
  }
  if (dropped.length) {
    const at = new Date().toISOString();
    updateBranchRecords(row.id, dropped, (br) => { br.branchKept = false; br.branchDeleted = { reason: 'unchanged', at }; });
  }
  report.discarded = report.remaining === 0;
  appendAuditById(row.id,
    `Discarded ${report.worktrees.length} retained worktree(s)${byActor(by)} after saving recovery patch(es): ` +
    patches.map((p) => `\`${p}\``).join(', '), { actor: by });
  return report;
}

const parseJson = (t) => (typeof t === 'object' ? t : parseJsonOr(t, null));

async function finishMergeBack({ row, projectDir, br, branch }) {
  const at = new Date().toISOString();
  const notMerged = (kind, reason, paths = null, holder = null) => ({ merged: false, kind, reason, at,
    ...(Array.isArray(paths) && paths.length ? { paths } : {}), ...(holder ? { holder } : {}) });
  if (row.status !== 'done') return notMerged('not-done', `the run ended ${row.status || 'early'}`);
  try {
    const to = await commitOf(projectDir, `refs/heads/${branch}`);
    if (!to) return notMerged('failed', `could not read ${branch}`);
    const r = await fastForwardSource({ projectDir, base: br.source, to, message: `worca: fast-forward ${br.source} to run ${row.id}` });
    if (!r.ok) return notMerged(r.kind, r.error, r.paths, r.holder);
    return { merged: true, sha: r.to, commits: r.commits, at, ...(r.holder ? { holder: r.holder } : {}) };
  } catch (e) {
    return notMerged('failed', e?.message || String(e));
  }
}

export async function applyRetainedWork({ projectDir = null, key = null, workspaceKey = null, id, by = null } = {}) {
  if (!id || typeof id !== 'string') throw err('id is required', 'BAD_REQUEST');
  const storeKey = workspaceKey
    ? `workspaces/${workspaceKey}`
    : (key || (projectDir ? projectKey(projectDir) : null));
  if (!storeKey) throw err('projectKey, projectDir or workspaceKey is required', 'BAD_REQUEST');
  const found = lookupRow(storeKey, id);
  if (!found) return null;
  // Why: Without the run lock, a Discard or a Check out at the same time could
  // remove the worktree while its work is committed.
  const report = await withRunLock(found.id, () => applyRetainedUnderLock({ storeKey, id: found.id, projectDir, by }));
  if (report && report.applied.length) {
    const { afterRunBaseCheck } = await import('./base-conflicts.mjs');
    await afterRunBaseCheck(report.id).catch(() => {});
  }
  return report;
}

async function mountsLeftIn(t, mounts) {
  const left = [];
  for (const e of mounts) {
    const rel = e.kind === 'claudeMdSection' || e.kind === 'engineConfig' ? null : gitPathOf(t.worktreeDir, e.path);
    if (!rel || !mayBeThere(join(t.worktreeDir, rel))) continue;
    const has = await headHas(t.worktreeDir, rel);
    // Why: Taken as missing, a file that the branch has is left out, and the commit deletes it from the branch.
    if (has === null) throw new Error(`git cannot tell whether the branch has ${rel}`);
    if (!has) left.push(rel);
  }
  return left;
}

async function applyRetainedUnderLock({ storeKey, id, projectDir, by }) {
  // Why: Read again under the lock: a Discard or a resume may have changed the run while this waited for it.
  const row = lookupRow(storeKey, id);
  if (!row) return null;
  if (row.is_test) throw err(TRY_STAYS_IN_COPY_TEXT, 'TEST_TRY');
  if (LIVE_SET.has(String(row.status || '').toLowerCase())) {
    throw err('cannot apply the work of a running pipeline', 'RUNNING');
  }
  const report = { ok: true, id: row.id, applied: [], failed: [], remaining: 0, worktrees: [], runRoot: null, warnings: [] };
  const retained = retainedWorkFor(row);
  if (!retained) return report;
  const { state } = (await readPipelineByKey(storeKey, row.id)) || { state: null };
  if (!state) throw err('pipeline state is unavailable', 'BAD_REQUEST');
  const runDir = await findRunDir(join(projectStorePath(storeKey), 'pipelines'), row.id);
  const targets = retainedTargets(state, retained, projectDir);
  if (targets.some((t) => !t.projectDir)) {
    throw err('cannot apply retained work: a member repository could not be resolved', 'BAD_REQUEST');
  }
  const records = new Map(branchRecordsOf(row));
  const modeOf = (br) => br?.runRootMode || parseJson(row.workspace_meta)?.runRootMode || 'legacy';
  const summary = await readCommitSummary({ pipelineId: row.id, pipelineDir: runDir, storeRoot: projectStorePath(storeKey) });
  const title = row.title || row.base_name || 'changes';
  const message = (changes) => buildRunCommitMessage({ title, runId: row.id, summary, changes });
  const at = new Date().toISOString();
  const outcome = new Map();
  const saved = [];
  const released = [];
  for (const t of targets) {
    const br = records.get(t.projectKey) || {};
    const exclude = new Set((await indexTracks(t.worktreeDir, MEMORY_RULES_REL)) === false ? [MEMORY_RULES_REL] : []);
    const mounts = br.commitFailed?.mountsLeft;
    if (mounts) {
      try {
        for (const rel of await mountsLeftIn(t, mounts)) exclude.add(rel);
        const unsaved = [];
        const edited = await rescueScope({ row, state, targets, runDir, unsaved }, t.projectKey, mounts);
        saved.push(...edited);
        if (!runDir && edited.length) throw new Error('what an agent changed in the files Worca put there cannot be saved: the folder of the run is not found');
        if (unsaved.length) throw new Error(`what an agent changed in ${unsaved.join(', ')} could not be saved`);
      } catch (e) {
        report.failed.push({ projectKey: t.projectKey, branch: t.branch, step: 'status', message: e.message });
        continue;
      }
    }
    // Why: A sandbox run's work comes from an untrusted machine: a repo
    // hook run by this commit could run its code here.
    const remote = !!execEnvOfRow(row) && execEnvOfRow(row) !== 'local';
    const c = await commitStagedWork(t.worktreeDir, { message, exclude: [...exclude], bypassHooks: modeOf(br) === 'detached', hooksOff: remote, branch: t.branch });
    if (!c.ok) {
      report.failed.push({ projectKey: t.projectKey, branch: t.branch, step: c.step, message: c.message });
      continue;
    }
    const mergeBack = br.sameAsSource === true ? await finishMergeBack({ row, projectDir: t.projectDir, br, branch: t.branch }) : null;
    outcome.set(t.projectKey, { sha: c.sha, hooksBypassed: c.hooksBypassed, unseen: c.unseen, mergeBack });
    report.applied.push({ projectKey: t.projectKey, branch: t.branch, sha: c.sha, committed: c.committed,
      hooksBypassed: c.hooksBypassed, ...(mergeBack ? { mergeBack: { ...mergeBack, source: br.source || null } } : {}) });
    released.push({ ...t, dropBranch: mergeBack?.merged === true ? t.branch : null });
  }
  updateBranchRecords(row.id, [...outcome.keys()], (br, k) => {
    const o = outcome.get(k);
    delete br.commitFailed;
    if (!o.unseen) br.workSettled = true;
    if (o.sha) br.commit = o.sha;
    if (o.mergeBack) br.mergeBack = o.mergeBack;
    br.retainedApplied = { at, ...(o.sha ? { sha: o.sha } : {}), ...(o.hooksBypassed ? { hooksBypassed: true } : {}) };
  });
  updateBranchRecords(row.id, report.failed.map((f) => f.projectKey), (br, k) => {
    const f = report.failed.find((x) => x.projectKey === k) || report.failed[0];
    br.commitFailed = { ...(br.commitFailed || {}), code: br.commitFailed?.code || RETAIN_REASONS.COMMIT_FAILED,
      step: f.step, message: f.message, at };
  });
  report.remaining = report.failed.length;
  if (released.length) {
    await releaseRetainedTargets({ row, state, targets: released, runDir, report,
      stamp: (br, k) => { br.worktreeRemoved = true; br.branchKept = outcome.get(k)?.mergeBack?.merged !== true; } });
  }
  report.warnings.push(...saved.filter((w) => !report.warnings.includes(w)));
  const runRoot = join(worcaHome(), 'runs', row.id);
  if (released.length && existsSync(runRoot)) {
    const cur = await readRunManifest(runRoot);
    if (Array.isArray(cur?.retain?.members)) {
      const appliedDirs = new Set(released.map((t) => t.worktreeDir));
      const left = cur.retain.members.filter((m) => !appliedDirs.has(m?.worktreeDir));
      await updateRunManifest(runRoot, { retain: left.length ? { ...cur.retain, members: left } : null });
    }
  }
  for (const a of report.applied) {
    appendAuditById(row.id, `Applied the retained work${byActor(by)}: ${a.committed && a.sha ? `committed \`${a.sha.slice(0, 10)}\` on` : 'nothing new to commit on'} \`${a.branch}\``
      + `${a.hooksBypassed ? ' (commit hooks bypassed, as at the end of a detached run)' : ''}`
      + `${a.mergeBack ? (a.mergeBack.merged ? `; merged back into \`${a.mergeBack.source}\`` : `; not merged back into \`${a.mergeBack.source}\`: ${a.mergeBack.reason}`) : ''}.`, { actor: by });
  }
  for (const f of report.failed) {
    appendAuditById(row.id, `Apply to branch failed for \`${f.branch}\`${byActor(by)} at git ${f.step}: ${f.message}. The worktree stays.`, { actor: by });
  }
  return report;
}

export async function purgePipeline({ projectDir = null, key = null, workspaceKey = null, id, by = null } = {}) {
  const db = getDb();
  const row = db.prepare('SELECT deleted_at FROM pipelines WHERE id = ?').get(String(id));
  if (!row) throw Object.assign(new Error('pipeline not found'), { code: 'NOT_FOUND' });
  if (row.deleted_at) return { ok: true, id, alreadyDeleted: true, deleted: true, warnings: [] };
  const report = await archivePipeline({ projectDir, key, workspaceKey, id, by, forGood: true });
  if (!report) return null;
  delete report.alreadyArchived;
  const records = branchRecordsOf(findPipelineRowById(id)).map(([, br]) => br);
  for (const b of deletedBranches(records)) console.log(`[worca] run ${id} is deleted; its local branch ${b.name} was at ${b.tip}`);
  const ts = new Date().toISOString();
  tx(() => {
    db.prepare(`UPDATE pipelines SET title = 'deleted run', prompt = NULL,
      credit_key = COALESCE(credit_key, LOWER(started_by)), started_by = NULL, started_by_source = NULL,
      archived_at = COALESCE(archived_at, ?), deleted_at = ? WHERE id = ?`).run(ts, ts, String(id));
    db.prepare('DELETE FROM run_tags WHERE pipeline_id = ?').run(String(id));
    db.prepare('DELETE FROM run_labels WHERE pipeline_id = ?').run(String(id));
    db.prepare('DELETE FROM run_tag_events WHERE pipeline_id = ?').run(String(id));
    db.prepare('DELETE FROM run_group_members WHERE pipeline_id = ?').run(String(id));
  });
  return { ...report, deleted: true };
}

export { archivePipeline as deletePipeline };
