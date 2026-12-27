import { resolve, join, dirname, basename } from 'node:path';
import { existsSync } from 'node:fs';
import { realpath, lstat } from 'node:fs/promises';
import { appendAudit } from './runs/run-record.mjs';
import { recordArtifact } from './runs/artifact-index.mjs';
import { staleGitLockNote } from './git-lock.mjs';
import { writeFileAtomic } from './fs-atomic.mjs';
import { inRealFolder, mayBeThere } from './real-folder.mjs';
import { openCheckout } from './mount-folder.mjs';
import { readRegularText } from './regular-file.mjs';
import { retainedWorkPatchName, runOnlyPatchName } from './results.mjs';
import { WORK_DIR_NAME, NO_PROJECT_KEY } from '../shared/no-project.mjs';
import { harvestWork, WORK_ARTIFACT_KIND } from './no-project-work.mjs';
import { worcaHome } from './projects.mjs';
import {
  stripClaudeMdFence, removeRunMcpConfig, RETAIN_REASONS, rescueModifiedMounts, removeInjectedPaths,
  updateRunManifest, removeRunScratch, scanStrayEntries, copyRunManifestTo, rmGuarded, appendRunManifestWarnings,
} from './run-manifest.mjs';
import { writesProjectOf, nothingChangedOf, notWrittenText } from '../shared/graph/writes-project.mjs';
import { hiddenChangesText } from './run-only-files.mjs';
import { removeWorktree, savePatch, snapshotWorktreePatch, deleteBranchIfAt, splitRunOnlyFiles, stagedMarkedChanges } from './worktree.mjs';
import { branchTip, removingWorktreesIn } from './worktree-registry.mjs';
import { leftByARun } from './runs/branch-keep.mjs';
import { tryProfileOf } from './workflow-tests/try-profile.mjs';
import { createRedactor } from './redact.mjs';
import { readStagedChanges, buildRunCommitMessage } from './commit-message.mjs';
import { errStreamAttr, ERR_STREAM } from './run-text.mjs';
import { ENDED_SET } from '../shared/run-status.mjs';
import { unseenIn } from './git-available.mjs';
import { forceStage } from './engines/project-files.mjs';

function memberBranchNote(branch, { readOnly, dropped, merged = false }) {
  if (merged) return `deleted branch \`${branch}\`; merged back into its source`;
  if (readOnly) return `deleted branch \`${branch}\``;
  if (dropped) return `deleted branch \`${branch}\`; no changes`;
  return `kept branch \`${branch}\``;
}

export async function teardownWorktree(host) {
  const info = host.branchInfo;
  if (!info || !info.worktreeDir) return;
  host.branchInfo = null;
  await host._teardownMember(host.members[0]?.projectKey ?? null, info, host.state.branch, { detached: false, label: null });
  host.workDir = host.projectDir;
  await host._persist();
}

const tipOf = (host, key, info, opts) => branchTip(resolve(host.memberByKey.get(key)?.projectDir || host.projectDir), info.branch, opts);
const startOf = (rec) => rec.startHead || rec.baseSha;

const noteLeftAt = (rec, at) => { if (at && startOf(rec) && at !== startOf(rec)) rec.tipSha = at; };

export async function noteBranchTips(host) {
  await Promise.all([...host.branchInfos].map(async ([key, info]) => {
    const rec = host._diffBaseRecord(key);
    const at = rec && info.branch ? await tipOf(host, key, info, { timeout: 5000 }) : null;
    if (!at) return;
    rec.pausedTip = at;
    if (rec.baseSha && !rec.movedOutside) noteLeftAt(rec, at);
  }));
}

export async function checkBranchTips(host, row) {
  await Promise.all([...host.branchInfos].map(async ([key, info]) => {
    const rec = host._diffBaseRecord(key);
    if (!rec || !info.branch) return;
    const { pausedTip } = rec;
    delete rec.pausedTip;
    const at = await tipOf(host, key, info);
    if ((at && at === (pausedTip || rec.tipSha || startOf(rec))) || rec.movedOutside === 'yes') return;
    rec.movedOutside = pausedTip && !leftByARun(row, { key }, info.branch, at) ? 'yes' : 'maybe';
  }));
}

const recordOf = (host, label, given) => given ?? (host.isWorkspace && label != null ? host.state.branches[label] : host.state.branch);

export async function teardownMember(host, key, info, branchRecord, { detached, label, readOnly = false, unopened = null }) {
  const wt = info.worktreeDir;
  // Why: Before the commit: what Worca wrote into CLAUDE.md would end up on the person's branch.
  if (detached) await host._stripClaudeMdSections(key, wt);
  const ec = await host._engineConfigState(wt, { ignoreAbort: true });
  const diffBase = host.checkpointRefs?.[key] ?? null;
  const commit = await host._commitWork(info, branchRecord,
    { excludePathspecs: host._excludePathspecs(key), forcePaths: ec.forced, unsure: ec.unsure, unstagePaths: ec.owned, unopened,
      runOnlyPatch: runOnlyPatchName(host.isWorkspace ? key : null), diffBase, member: host.isWorkspace ? key : null });
  if (branchRecord && commit.ok && !commit.unseen) branchRecord.workSettled = true;
  if (key) await host._dropMergeBaseRef(key);
  const retained = await host._recordCommitFailure(commit, { key: label, info, branchRecord, mounts: host.injectedPaths?.[key], diffBase });
  if (key && !unopened && await host._removeMounts(key, wt) && retained) delete recordOf(host, label, branchRecord).commitFailed.mountsLeft;
  const merged = await host._mergeBack(key, info, branchRecord, { retained });
  if (!merged && !readOnly && branchRecord && info.branch) noteLeftAt(branchRecord, await tipOf(host, key, info));
  const end = { retained, kept: false, merged, dropped: false, commit };
  if (retained) {
    await host._snapshotRetained(info, label);
    return end;
  }
  if (detached && tryProfileOf(host).keepCheckout) {
    if (branchRecord) branchRecord.worktreeKept = true;
    return { ...end, kept: true };
  }
  const dropBranch = readOnly || merged;
  const res = await removeWorktree({
    projectDir: resolve(host.memberByKey.get(key)?.projectDir || host.projectDir),
    worktreeDir: wt,
    branch: dropBranch ? info.branch : null,
    force: true,
    ...(host._tryGitEnv() ? { gitEnv: host._tryGitEnv() } : {}),
  });
  const who = label === null ? '' : `${label} `;
  for (const s of res.steps.filter((x) => !x.ok)) {
    host._log('worktree', 'warn', `teardown ${who}${s.step} failed: ${s.stderr || 'unknown error'}`, errStreamAttr(s.stderr));
  }
  const dropped = !dropBranch && await host._dropUnchangedMemberBranch(key, info, branchRecord);
  if (host.pipeline) {
    await appendAudit(host.pipeline.dir, label === null
      ? `Worktree removed at \`${wt}\` (${dropped ? `deleted branch \`${info.branch}\`; no changes` : `${merged ? 'deleted' : 'kept'} branch \`${info.branch}\``}).`
      : `Worktree \`${label}\` removed at \`${wt}\` (${memberBranchNote(info.branch, { readOnly, dropped, merged })}).`);
  }
  if (branchRecord) {
    branchRecord.worktreeRemoved = true;
    branchRecord.branchKept = !dropBranch && !dropped;
  }
  return { ...end, dropped };
}

export async function stripClaudeMdSections(host, key, wt) {
  for (const e of host.injectedPaths?.[key] ?? []) {
    if (e?.kind !== 'claudeMdSection' || !e.path) continue;
    try {
      // Why: An agent may have made this file a link: Worca must not write where it leads outside the checkout.
      const [root, file] = await Promise.all([realpath(wt), realpath(join(wt, e.path))]);
      await inRealFolder(root, dirname(file), async (d) => {
        const at = d.at(basename(file));
        const before = await readRegularText(at);
        const after = stripClaudeMdFence(before, host.pipeline?.id);
        if (after !== before) await writeFileAtomic(at, after, { mode: (await lstat(at)).mode & 0o777 });
      }, { create: false });
    } catch {}
  }
}

export async function teardownWorktreeAll(host) {
  if (host.branchInfos.size === 0) return;
  const entries = [...host.branchInfos.entries()];
  host.branchInfos = new Map();
  let anyRetained = false;
  for (const [projectKey_, info] of entries) {
    if (!info || !info.worktreeDir) continue;
    const branchRecord = (host.state.branches && host.state.branches[projectKey_]) || null;
    const { retained } = await host._teardownMember(projectKey_, info, branchRecord,
      { detached: false, label: projectKey_, readOnly: host._isWorkspaceScan() });
    if (retained) anyRetained = true;
    host.workDirs.delete(projectKey_);
  }
  if (!anyRetained) host._mirrorPrimaryBranchTeardown();
  host.branchInfo = null;
  host.workDir = host.projectDir;
  await host._persist();
}

export async function mergeBack(host, key, info, branchRecord, { retained = false } = {}) {
  if (!branchRecord || branchRecord.sameAsSource !== true || host._isWorkspaceScan() || host._isTestTry()) return false;
  const source = branchRecord.source;
  const at = new Date().toISOString();
  const notMerged = async (kind, reason, paths = null, holder = null) => {
    branchRecord.mergeBack = { merged: false, kind, reason, at, ...(Array.isArray(paths) && paths.length ? { paths } : {}),
      ...(holder ? { holder } : {}) };
    host._log('worktree', 'warn', `${key}: not merged back into ${source} (${kind}): ${reason}`);
    if (host.pipeline) {
      await appendAudit(host.pipeline.dir, `Not merged back into \`${source}\` (\`${key}\`): ${reason}. The work stays on \`${info.branch}\`.`);
    }
    return false;
  };
  try {
    if (retained) return await notMerged('commit-failed', 'the run\'s last changes could not be committed');
    const dir = resolve(host.memberByKey.get(key)?.projectDir || host.projectDir);
    const tip = await host._git(['rev-parse', '--verify', '--quiet', `refs/heads/${info.branch}^{commit}`], { cwd: dir, ignoreAbort: true });
    const to = tip.ok ? tip.stdout.trim() : '';
    if (host.state.status !== 'done') {
      const ahead = to ? await host._git(['rev-list', '--count', `refs/heads/${source}..${to}`], { cwd: dir, ignoreAbort: true }) : null;
      if (ahead && ahead.ok && ahead.stdout.trim() === '0') {
        branchRecord.mergeBack = { merged: true, sha: to, commits: 0, at };
        host._log('worktree', 'info', `${key}: nothing to merge back into ${source} (the run ended ${host.state.status || 'early'} with no commits)`);
        if (host.pipeline) {
          await appendAudit(host.pipeline.dir, `Nothing to merge back into \`${source}\` (\`${key}\`): the run made no commits.`);
        }
        return true;
      }
      return await notMerged('not-done', `the run ended ${host.state.status || 'early'}`);
    }
    if (!to) return await notMerged('failed', `could not read ${info.branch}`);
    const { fastForwardSource } = await import('./checkout.mjs');
    const r = await fastForwardSource({ projectDir: dir, base: source, to, message: `worca: fast-forward ${source} to run ${host.pipeline?.id || ''}` });
    if (!r.ok) return await notMerged(r.kind, r.error, r.paths, r.holder);
    branchRecord.mergeBack = { merged: true, sha: r.to, commits: r.commits, at, ...(r.holder ? { holder: r.holder } : {}) };
    const where = r.holder ? ` in the local copy of run ${r.holder}` : '';
    host._log('worktree', 'info', `${key}: merged back into ${source}${where} (${r.commits} commit(s), now ${r.to.slice(0, 10)})`);
    if (host.pipeline) {
      await appendAudit(host.pipeline.dir, `Merged back: \`${source}\` fast-forwarded to \`${r.to.slice(0, 10)}\`${where} (${r.commits} commit(s), \`${key}\`).`);
    }
    return true;
  } catch (err) {
    return notMerged('failed', (err && err.message) || String(err));
  }
}

export async function closeMcp(host) {
  host._manifestWritesClosed = true;
  await host._manifestWrites;
  if (host.runRoot) await removeRunMcpConfig(host.runRoot).catch(() => {});
}

export async function teardownRunRoot(host) {
  await host._closeMcp();
  if (host.runRootMode !== 'detached') {
    if (host.isWorkspace) await host._teardownWorktreeAll();
    else await host._teardownWorktree();
    if (noteNothingChanged(host)) await host._persist();
    return;
  }
  await removingWorktreesIn(host.runRoot, host.members.map((m) => m.projectDir), () => teardownDetached(host));
}

async function teardownDetached(host) {
  const pipelineDir = host.pipeline?.dir || null;
  const entries = [...host.branchInfos.entries()];
  host.branchInfos = new Map();
  const retainedMembers = [];
  const at = new Date().toISOString();
  let keptForChecks = false;
  for (const m of host.members) {
    if (host._memberWorkMode(m.projectKey) !== 'folder') continue;
    const t = await host._teardownFolderMember(m.projectKey);
    if (t.pending) retainedMembers.push({ projectKey: m.projectKey, copyDir: t.copyDir, reason: RETAIN_REASONS.FOLDER_APPLY, at });
  }
  for (const [key, info] of entries) {
    if (!info || !info.worktreeDir) continue;
    const wt = info.worktreeDir;
    const unopened = await host._rescueMounts(key, wt);
    const branchRecord = host.isWorkspace
      ? ((host.state.branches && host.state.branches[key]) || null)
      : host.state.branch;
    const { retained, kept, commit } = await host._teardownMember(key, info, branchRecord,
      { detached: true, label: key, readOnly: host._isWorkspaceScan(), unopened });
    if (kept) { keptForChecks = true; continue; }
    if (retained) {
      retainedMembers.push({
        projectKey: key,
        worktreeDir: wt,
        branch: info.branch,
        step: commit.step,
        message: commit.message,
        at: branchRecord?.commitFailed?.at || new Date().toISOString(),
      });
    }
    host.workDirs.delete(key);
  }
  const commitRetained = retainedMembers.some((r) => (r.reason ?? RETAIN_REASONS.COMMIT_FAILED) === RETAIN_REASONS.COMMIT_FAILED);
  if (!commitRetained && !keptForChecks && host.workMode === 'git' && host._memberWorkMode(host.members[0]?.projectKey) === 'git') host._mirrorPrimaryBranchTeardown();
  host.branchInfo = null;
  host.workDir = host.projectDir;

  if (host.runRoot && host.workMode === 'none') {
    const work = join(host.runRoot, WORK_DIR_NAME);
    let unopened = null; const unsaved = [];
    const own = await host._openCheckout(work).catch((err) => { unopened = err.message; });
    if (own) try {
      const rescued = await rescueModifiedMounts({
        baseDir: own, entries: host.injectedPaths?.[NO_PROJECT_KEY] ?? [], pipelineDir, scope: NO_PROJECT_KEY, pipelineId: host.pipeline?.id, unsaved,
      });
      for (const w of rescued) await host._recordRunWarning(w);
      if (unsaved.length) unopened = `what an agent changed in ${unsaved.join(', ')} could not be saved`;
      else await removeInjectedPaths(own, host._injectedFor(NO_PROJECT_KEY, work));
    } finally { await own.close(); }
    const h = unopened ? { ok: false, error: unopened } : await harvestWork({ workDir: work, pipelineDir });
    if (h.ok) {
      if (own && host.state.branch) host.state.branch.workSettled = true;
      for (const f of h.files) host._artifact(WORK_ARTIFACT_KIND, join(pipelineDir, ...f.split('/')));
      if (h.files.length) await appendAudit(pipelineDir, `Kept ${h.files.length} file${h.files.length === 1 ? '' : 's'} from work/ as artifacts.`);
      await updateRunManifest(host.runRoot, { workHarvested: { files: h.files.length, bytes: h.bytes, unindexed: h.unindexed, at } });
    } else {
      retainedMembers.push({ projectKey: NO_PROJECT_KEY, copyDir: work, workMode: 'none', reason: RETAIN_REASONS.WORK_COPY_FAILED, at });
      host._log('worktree', 'warn', `work/ could not be copied (${h.error}); the run root is kept at ${host.runRoot}.`);
    }
    host.workDirs.delete(NO_PROJECT_KEY);
  }
  if (host.runRoot) {
    const unsaved = [];
    const rootRescued = await rescueModifiedMounts({
      baseDir: host.runRoot, entries: host.injectedPaths?.runRoot ?? [], pipelineDir,
      scope: 'runRoot', pipelineId: host.pipeline?.id, links: false, unsaved,
    });
    for (const w of rootRescued) await host._recordRunWarning(w);
    await removeRunScratch(host.runRoot);
    const strays = await scanStrayEntries({ runRoot: host.runRoot, pipelineDir, unsaved });
    for (const w of strays) await host._recordRunWarning(w);
    await updateRunManifest(host.runRoot, {
      retain: retainedMembers.length ? { reason: retainedMembers.some((r) => (r.reason ?? RETAIN_REASONS.COMMIT_FAILED) === RETAIN_REASONS.COMMIT_FAILED) ? RETAIN_REASONS.COMMIT_FAILED : retainedMembers[0].reason, at: retainedMembers[0].at, members: retainedMembers } : null,
    });
    await copyRunManifestTo(host.runRoot, pipelineDir);
    if (retainedMembers.length && retainedMembers.some((r) => (r.reason ?? RETAIN_REASONS.COMMIT_FAILED) === RETAIN_REASONS.COMMIT_FAILED)) {
      host._log('worktree', 'warn',
        `Run root retained at ${host.runRoot} because ${retainedMembers.length} worktree commit(s) failed.`);
    } else if (retainedMembers.length && retainedMembers.every((r) => r.reason === RETAIN_REASONS.WORK_COPY_FAILED)) {} else if (retainedMembers.length) {
      host._log('worktree', 'info',
        `Run root retained at ${host.runRoot} until ${retainedMembers.length} Folder project(s) are applied or discarded.`);
    } else if (keptForChecks) {
      host._log('worktree', 'info', `Run root kept at ${host.runRoot} until the test's checks have run.`);
    } else if (unsaved.length) {
      host._log('worktree', 'warn', `Run root kept at ${host.runRoot} until the next start of Worca: ${unsaved.join(', ')} could not be copied out of it.`);
    } else {
      const removal = await rmGuarded(host.runRoot, {
        worcaHome: worcaHome(), pipelineId: host.pipeline?.id,
      });
      if (removal.removed) {
        host._log('worktree', 'info', `Run root removed at ${host.runRoot}.`);
      } else {
        host._log('worktree', 'warn', `run root NOT removed: ${removal.reason}`);
      }
    }
  }
  noteNothingChanged(host);
  await host._persist();
}

function noteNothingChanged(host) {
  if (host.state.status !== 'done') return false;
  const records = host.isWorkspace ? Object.values(host.state.branches || {}) : [host.state.branch];
  if (!nothingChangedOf({ manifest: host.state.stepper, workMode: host.workMode, scan: host._isWorkspaceScan(), records })) return false;
  host.state.nothingChanged = true;
  return true;
}

export async function recordRunWarning(host, text, attr = null) {
  if (host.mcpLayer?.redact.length) text = createRedactor(host.mcpLayer.redact).text(text);
  host._log('worktree', 'warn', text, attr);
  await appendRunManifestWarnings(host.runRoot, [text]);
}

export async function snapshotRetained(host, info, key = null) {
  const pipelineDir = host.pipeline?.dir;
  if (!pipelineDir || !info?.worktreeDir) return;
  const name = retainedWorkPatchName(host.isWorkspace ? key : null);
  // Why: Only under the guard: an agent may have set the programs that git runs in a try's copy.
  const tryEnv = host._tryGitEnv();
  const snap = await snapshotWorktreePatch(info.worktreeDir, join(pipelineDir, name), tryEnv ? { gitEnv: tryEnv } : {});
  for (const lock of snap.clearedLocks || []) await host._recordRunWarning(staleGitLockNote(lock));
  const unsaved = snap.ok ? snap.leftOut : `git ${snap.step}: ${snap.message}`;
  if (snap.file) {
    recordArtifact(host.pipeline.id, 'retained-work-patch', name);
    host._log('git', 'info', `Retained-work recovery patch saved: ${name}`);
  } else if (!unsaved) host._log('git', 'info', 'Retained-work snapshot skipped: nothing uncommitted to save.');
  if (unsaved) {
    host._log('git', 'warn', `retained-work patch not ${snap.file ? 'whole' : 'saved'} (${unsaved}); the worktree is the only copy`,
      snap.fromStderr || snap.leftOut ? ERR_STREAM : null);
  }
}

export async function recordCommitFailure(host, result, { key = null, info, branchRecord, mounts = null, diffBase = null } = {}) {
  if (result?.ok !== false) return false;
  const message = result.message || `git ${result.step || 'commit'} failed`;
  const notWritten = result.code === RETAIN_REASONS.NOT_WRITTEN;
  const record = {
    code: result.code || RETAIN_REASONS.COMMIT_FAILED,
    step: result.step,
    message,
    at: new Date().toISOString(),
    ...(mounts?.length ? { mountsLeft: mounts } : {}),
    ...(diffBase ? { diffBase } : {}),
  };
  let target = branchRecord;
  if (!target) {
    target = { feature: info?.branch || null, worktreeDir: info?.worktreeDir || null };
    if (host.isWorkspace && key != null) {
      host.state.branches[key] = target;
    } else {
      host.state.branch = target;
    }
    await host._recordRunWarning(
      `${key ? `${key}: ` : ''}commit failed at git ${result.step} (${message}) with no branch record; ` +
      `synthesized one for the retained worktree at ${info?.worktreeDir || '(unknown)'}`,
      result.fromStderr ? ERR_STREAM : null,
    );
  }
  target.commitFailed = record;
  target.worktreeRemoved = false;
  target.branchKept = true;
  const prefix = key ? `${key}: ` : '';
  host._log('git', 'warn', notWritten
    ? `${prefix}${message}; keeping the checkout at ${info?.worktreeDir}`
    : `${prefix}commit failed at git ${result.step} (${message}); KEEPING the worktree at ${info?.worktreeDir}`,
    result.fromStderr ? ERR_STREAM : null);
  if (host.pipeline) {
    await appendAudit(host.pipeline.dir, notWritten ? message
      : `Commit FAILED for \`${info?.branch || '(unknown)'}\` at git ${result.step}: ${message}. ` +
      `Worktree RETAINED at \`${info?.worktreeDir || '(unknown)'}\`.`);
  }
  try {
    await host._timedWrite(host.pipeline?.dir ?? null, host.state);
  } catch (e) {
    host._log('git', 'error',
      `retention stamp could not be persisted (${e?.message || e}); ` +
      'the run.json retain record is the only durable copy');
  }
  return true;
}

export async function keepCheckoutByPolicy(host) {
  if (host._isTestTry()) return;
  if (host.workMode !== 'git') return;
  if (host._isWorkspaceScan() || host.state.status !== 'done' || !host.state.id) return;
  const { keepAfterRun } = await import('./checkout.mjs');
  const kept = await keepAfterRun({ pipelineId: host.state.id, log: (m) => host._log('worktree', 'info', m) });
  if (!kept) return;
  await host._mirrorBranchRecords();
}

export async function mirrorBranchRecords(host) {
  const { findPipelineRowById } = await import('./runs/run-rows.mjs');
  const row = findPipelineRowById(host.state.id);
  const parse = (t) => { try { return typeof t === 'string' ? JSON.parse(t) : t; } catch { return null; } };
  if (row?.target === 'workspace') {
    const branches = parse(row.workspace_meta)?.branches || {};
    for (const [k, v] of Object.entries(branches)) if (host.state.branches?.[k]) host.state.branches[k] = v;
  } else if (row?.branch) {
    const br = parse(row.branch);
    if (br) host.state.branch = br;
  }
}

export async function checkBaseAfterRun(host) {
  if (host._isTestTry()) return;
  if (host.workMode !== 'git') return;
  if (host._isWorkspaceScan() || !host.state.id || !ENDED_SET.has(host.state.status)) return;
  const { afterRunBaseCheck } = await import('./base-conflicts.mjs');
  await afterRunBaseCheck(host.state.id, { log: (m) => host._log('git', 'info', m) });
  await host._mirrorBranchRecords();
}

export async function dropUnchangedMemberBranch(host, key, info, branchRecord) {
  if (host._isWorkspaceScan()) return false;
  const sha = branchRecord?.baseSha;
  if (!sha || !info?.branch) return false;
  const projectDir = resolve(host.memberByKey.get(key)?.projectDir || host.projectDir);
  let res;
  try {
    res = await deleteBranchIfAt({ projectDir, branch: info.branch, sha });
  } catch (e) {
    res = { deleted: false, reason: e?.message || String(e) };
  }
  if (!res.deleted) {
    if (res.reason !== 'moved') {
      host._log('worktree', 'info', `${key}: kept branch ${info.branch} (${res.reason}${res.stderr ? `: ${res.stderr}` : ''})`);
    }
    return false;
  }
  branchRecord.branchDeleted = { reason: 'unchanged', at: new Date().toISOString() };
  host._log('worktree', 'info', `${key}: no changes; deleted branch ${info.branch}`);
  return true;
}

export function mirrorPrimaryBranchTeardown(host) {
  if (!host.state.branch) return;
  host.state.branch.worktreeRemoved = true;
  const primary = host.isWorkspace ? host.state.branches?.[host.members[0]?.projectKey] : null;
  host.state.branch.branchKept = primary && typeof primary.branchKept === 'boolean'
    ? primary.branchKept
    : !host._isWorkspaceScan() && host.state.branch.mergeBack?.merged !== true
      && !host.state.branch.branchDeleted;
  if (primary?.branchDeleted) host.state.branch.branchDeleted = primary.branchDeleted;
}

async function takeOutRunOnlyFiles(host, git, name, { paths, add, onIndex, untrack }) {
  const nothing = await git(['hash-object', '-t', 'tree', '--stdin']);
  const saved = await savePatch(onIndex, ['--cached', nothing.stdout.trim(), '--', ...paths], join(host.pipeline.dir, name));
  const out = await untrack();
  if (add.ok && saved.ok) {
    if (saved.file) {
      recordArtifact(host.pipeline.id, 'run-only-patch', name);
      host._log('git', 'info', `The run's temporary files are not in the commit; a copy is in ${name}`);
    }
    await git(['clean', '-f', '-d', '-q', '--', ...paths]);
  } else {
    await host._recordRunWarning(`the run's temporary files are not in the commit, and no copy of them was saved: ${add.ok ? saved.message : add.stderr.trim()}`);
  }
  return out;
}

async function setRunOnlyFilesAside(host, gitOpts, { name, startCommit, diffBase, member }) {
  if (!host.pipeline) return { ok: true, files: new Set() };
  const git = (args) => host._gitIndexWrite(args, gitOpts);
  const aside = await splitRunOnlyFiles(gitOpts.cwd, git, { startCommit, diffBase, gitEnv: host._tryGitEnv(),
    takeOut: (marked) => takeOutRunOnlyFiles(host, git, name, marked) });
  if (aside.hidden?.length) await host._recordRunWarning(`${member ? `${member}: ` : ''}${hiddenChangesText(aside.hidden)}`);
  return aside;
}

export async function commitWork(host, info, branchRecord = host.state.branch, { excludePathspecs = [], forcePaths = [], unsure = null, unstagePaths = [], unopened = null, runOnlyPatch = runOnlyPatchName(), diffBase = null, member = null } = {}) {
  const cwd = info?.worktreeDir;
  if (!cwd) return { ok: true, committed: false, sha: null };
  if (host._isWorkspaceScan()) {
    host._log('git', 'info', 'Read-only workspace scan: nothing is committed.');
    return { ok: true, committed: false, sha: null };
  }
  let own; let why = unopened;
  if (!why) try { own = await openCheckout(cwd); await own?.close(); } catch (err) { why = err.message; }
  if (why) {
    host._log('git', 'warn', `commit skipped: ${why}`);
    return { ok: false, step: 'status', message: why, fromStderr: false };
  }
  if (!own && existsSync(cwd)) {
    await host._recordRunWarning(`nothing was committed: the checkout at ${cwd} is not the run's own folder`);
    return { ok: true, committed: false, sha: null, unseen: true };
  }
  const gitOpts = { cwd, ignoreAbort: true };
  const notStaged = (r) => {
    const message = r.stderr.trim() || `exit ${r.code}`;
    host._log('git', 'warn', `commit skipped: git add failed: ${message}`, errStreamAttr(r.stderr));
    return { ok: false, step: 'add', message, fromStderr: !!r.stderr.trim() };
  };
  const aside = await setRunOnlyFilesAside(host, gitOpts, { name: runOnlyPatch, startCommit: branchRecord ? startOf(branchRecord) : null, diffBase, member });
  // Why: A repository can set that git hides new files: the run would read as clean, and they would be deleted.
  const status = await host._git(['status', '--porcelain', '--untracked-files=normal'], gitOpts);
  if (!status.ok) {
    if (!mayBeThere(cwd)) {
      host._log('git', 'warn', `commit skipped: worktree missing at ${cwd}`);
      return { ok: true, committed: false, sha: null, unseen: true };
    }
    const message = status.stderr.trim() || `exit ${status.code}`;
    host._log('git', 'warn', `commit skipped: git status failed: ${message}`, errStreamAttr(status.stderr));
    return { ok: false, step: 'status', message, fromStderr: !!status.stderr.trim() };
  }
  if (!aside.ok) return notStaged(aside);
  if (!writesProjectOf(host.state.stepper)) {
    const plain = await host._changedProjectFiles(cwd, { excludePathspecs, unstagePaths });
    const marked = await stagedMarkedChanges(cwd, aside.files, 'HEAD', { gitEnv: host._tryGitEnv() });
    if (plain === null || !marked.ok) return { ok: false, step: 'status', message: 'git status failed', fromStderr: false };
    const changed = [...plain, ...marked.names];
    if (!changed.length) {
      host._log('git', 'info', 'Nothing to commit: this run\'s steps do not change the project.');
      return { ok: true, committed: false, sha: null, ...unseenIn(status) };
    }
    return { ok: false, step: 'not-written', code: RETAIN_REASONS.NOT_WRITTEN, message: notWrittenText(changed), files: changed, fromStderr: false };
  }
  if (!status.stdout.trim() && !forcePaths.length && !unsure) {
    host._log('git', 'info', 'No changes to commit (working tree clean).');
    return { ok: true, committed: false, sha: null, ...unseenIn(status) };
  }
  const unstage = (paths) => host._gitIndexWrite(['rm', '-r', '-f', '--cached', '-q', '--ignore-unmatch', '--', ...paths], gitOpts);
  const mounted = excludePathspecs.filter((s) => s.startsWith(':(exclude)')).map((s) => s.slice(':(exclude)'.length));
  if (mounted.length) {
    const out = await unstage(mounted);
    if (!out.ok) return notStaged(out);
  }
  const addEx = await host._addableExcludes(excludePathspecs, gitOpts);
  const add = addEx.length
    ? await host._gitIndexWrite(['add', '-A', '--', '.', ...addEx], gitOpts)
    : await host._gitIndexWrite(['add', '-A'], gitOpts);
  if (!add.ok) return notStaged(add);
  const missed = unsure ?? await forceStage((args) => host._gitIndexWrite(args, gitOpts), forcePaths,
    (r) => host._log('git', 'warn', `git add -f: ${r.stderr.trim()}`, errStreamAttr(r.stderr)));
  if (missed) return notStaged(missed);
  if (unstagePaths.length) {
    const out = await unstage(unstagePaths);
    if (!out.ok) return notStaged(out);
  }
  if (excludePathspecs.length || forcePaths.length || unstagePaths.length) {
    const staged = await host._git(['diff', '--cached', '--quiet'], gitOpts);
    if (staged.ok) {
      host._log('git', 'info', 'No changes to commit (working tree clean).');
      return { ok: true, committed: false, sha: null, ...unseenIn(status, add) };
    }
  }
  const title = host.state.title || host.baseName || 'changes';
  const changes = await readStagedChanges((args) => host._git(args, gitOpts));
  const summary = host.pipeline ? await host._commitSummary() : '';
  const msg = buildRunCommitMessage({ title, runId: host.pipeline?.id || null, summary, changes });
  const hooks = !host._execBackend;
  if (!hooks) host._log('git', 'info', `committing without git hooks: this run's code came from the ${host._execBackend.label}`);
  let commit = await host._gitIndexWrite(['commit', '-m', msg], { ...gitOpts, hooks });
  if (!commit.ok) {
    commit = await host._git(
      ['-c', 'user.email=orchestrator@local', '-c', 'user.name=orchestrator', 'commit', '-m', msg],
      { ...gitOpts, hooks },
    );
  }
  if (!commit.ok && host.runRootMode === 'detached') {
    const hookErr = commit.stderr.trim() || `exit ${commit.code}`;
    host._log('git', 'warn', `commit failed with hooks enabled: ${hookErr}`, errStreamAttr(commit.stderr));
    const retry = await host._git(
      ['-c', 'core.hooksPath=', '-c', 'user.email=orchestrator@local', '-c', 'user.name=orchestrator',
       'commit', '-m', msg],
      gitOpts,
    );
    if (retry.ok) {
      host._log('git', 'warn', 'retried the commit with hooks BYPASSED (core.hooksPath=) so the agent work is not lost');
      await host._recordRunWarning(
        `commit hooks failed (${hookErr}); retried with hooks bypassed so the work was not lost.`,
      );
      commit = retry;
    }
  }
  if (!commit.ok) {
    const message = commit.stderr.trim() || `exit ${commit.code}`;
    host._log('git', 'warn', `commit failed: ${message}`, errStreamAttr(commit.stderr));
    return { ok: false, step: 'commit', message, fromStderr: !!commit.stderr.trim() };
  }
  const ref = await host._git(['rev-parse', 'HEAD'], gitOpts);
  const sha = ref.ok ? ref.stdout.trim() : null;
  if (branchRecord) branchRecord.commit = sha;
  if (sha && host.pipeline) {
    await appendAudit(
      host.pipeline.dir,
      `Committed agent work to \`${info.branch}\` at \`${sha.slice(0, 10)}\`.`,
    );
  }
  return { ok: true, committed: true, sha, ...unseenIn(status, add) };
}
