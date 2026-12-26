import { existsSync, realpathSync } from 'node:fs';
import { mkdir, readdir, unlink } from 'node:fs/promises';
import { dirname, basename, join, relative, resolve, sep } from 'node:path';
import { getDb, tx } from './db.mjs';
import { asGitWrites, pathInside, realOnDisk } from './fs-scope.mjs';
import { worcaHome } from './projects.mjs';
import { checkoutNameIn, commitOf, createWorktree, removeWorktree, snapshotWorktreePatch, withUncommittedWork } from './worktree.mjs';
import { branchHolder, forgetGoneWorktrees, holderText, holdsWorktree, removingWorktreesIn, worktreePathForBranch } from './worktree-registry.mjs';
import { gitBusyError, onIndexCopy, staleGitLockNote } from './git-lock.mjs';
import { createKeyedQueue } from './keyed-queue.mjs';
import { readRunManifest, writeRunManifest, updateRunManifest, releaseRunRoot, RETAIN_REASONS, liveRetainMembers } from './run-manifest.mjs';
import { findPipelineRowById, runDirForRow, projectDirOfRow as projectDirOfSavedRow } from './runs/run-rows.mjs';
import { branchRecordsOf, retainedWorkFor, checkoutRecordsFor, folderApplyRetainFor } from './runs/run-state.mjs';
import { isPersons } from './runs/freed-branches.mjs';
import { retainedWorkPatchName } from './results.mjs';
import { copyRegularFile } from './regular-file.mjs';
import { openFolder } from './real-folder.mjs';
import { readPrState, appendAuditById } from './runs/run-record.mjs';
import { isNoProjectKey, NO_PROJECT_NAME } from '../shared/no-project.mjs';
import { branchExists, branchPushedTo, restoreBranchFromRemote, prLifecycleState } from './git-info.mjs';
import { actionsSettings } from './settings.mjs';
import { busyRunIdsFromPidFile, actionsPidFile } from './actions/registry.mjs';
import { terminalPidFile } from './terminal/paths.mjs';
import { gitAvailable } from './git-available.mjs';
import { fastForwardTo } from './git-sync.mjs';
import { TRY_STAYS_IN_COPY_TEXT } from '../shared/workflow-tests/project-text.mjs';
import { ENDED_SET } from '../shared/run-status.mjs';
import { branchWent } from '../shared/run-bulk.mjs';

const runLocks = createKeyedQueue();
export const withRunLock = (id, fn) => {
  let row = null;
  try { row = findPipelineRowById(id); } catch {}
  return runLocks.run(row?.id ?? id, fn);
};
const cerr = (msg, code, extra = {}) => Object.assign(new Error(msg), { code, ...extra });
const parse = (t) => { if (t && typeof t === 'object') return t; try { return JSON.parse(t); } catch { return null; } };
export const canon = (p) => { try { return realpathSync(p); } catch { return resolve(p); } };
const compared = (p) => asGitWrites(realOnDisk(p));
const samePlace = (a, b) => compared(a) === compared(b);

export const busyRunIds = (extra = []) => new Set([
  ...busyRunIdsFromPidFile(actionsPidFile(worcaHome())), ...busyRunIdsFromPidFile(terminalPidFile(worcaHome())), ...extra]);

const projectDirOfRow = (row) => projectDirOfSavedRow(row);

export const isTestRow = (row) => !!(row && row.is_test);
export function assertNotTestRow(row) {
  if (isTestRow(row)) throw cerr(TRY_STAYS_IN_COPY_TEXT, 'TEST_TRY');
}

const branchOf = (br) => (br && ((br.sameAsSource === true && br.mergeBack?.merged === true) || br.branchDeleted) ? { ...br, feature: null } : br);

export function membersOfRow(row) {
  const wm = parse(row.workspace_meta);
  if (row.target === 'workspace' && wm?.branches) {
    const projects = Array.isArray(wm.projects) ? wm.projects : [];
    return projects.map((p) => ({ projectKey: p.projectKey, projectName: p.projectName, projectDir: p.projectDir, br: branchOf(wm.branches[p.projectKey] || null) }));
  }
  const dir = isNoProjectKey(row.project_key) ? null : projectDirOfRow(row);
  const projectName = isNoProjectKey(row.project_key) ? NO_PROJECT_NAME : dir ? basename(dir) : null;
  return [{ projectKey: row.project_key, projectName, projectDir: dir, br: branchOf(parse(row.branch)) }];
}

export function checkoutPathFor(row, member) {
  if (member.br?.worktreeDir) return resolve(member.br.worktreeDir);
  const mode = member.br?.runRootMode || parse(row.workspace_meta)?.runRootMode || 'legacy';
  return mode === 'detached'
    ? join(worcaHome(), 'runs', row.id, 'repos', checkoutNameIn(member.projectKey, member.projectDir))
    : join(member.projectDir, '.worca-cc', 'worktrees', row.id);
}

function assertEligible(row, isLive) {
  if (!row || row.archived_at) throw cerr('pipeline not found', 'NOT_FOUND');
  assertNotTestRow(row);
  if (isLive(row.id) || !ENDED_SET.has(row.status)) throw cerr('Check out is available once the run has finished.', 'NOT_FINISHED');
  if (retainedWorkFor(row)) throw cerr('This run kept uncommitted work in its worktree. Recover or discard it first.', 'RETAINED');
}

export function checkoutRun(opts) {
  return withRunLock(opts.id, () => checkoutRunUnderLock(opts));
}

export async function checkoutRunUnderLock({ id, members = null, by = null, policy = 'on-demand', isLive = () => false, isFinishing = () => false, useExisting = false }) {
    const row = findPipelineRowById(id);
    assertEligible(row, isLive);
    const all = membersOfRow(row);
    const want = all.filter((m) => !members || members.includes(m.projectKey));
    if (!want.length) throw cerr('no such member in this run', 'BAD_REQUEST');
    if (isFinishing(row.id)) throw cerr('The run is still finishing: its worktree is being cleaned up. Try again in a moment.', 'NOT_FINISHED');
    const out = []; const warnings = []; const kept = [];
    for (const m of want) {
      const feature = m.br?.feature;
      if (!feature || !m.projectDir) { out.push({ projectKey: m.projectKey, state: 'no-branch' }); continue; }
      const target = checkoutPathFor(row, m);
      await forgetGoneWorktrees(m.projectDir, { dir: target, branch: feature });
      const holder = await worktreePathForBranch(m.projectDir, feature);
      if (holder && existsSync(target) && samePlace(holder, target)) {
        kept.push({ m, target: canon(target), feature }); continue;
      }
      const linked = m.br?.checkout?.external && m.br.checkout.dir && holder && samePlace(m.br.checkout.dir, holder);
      if (holder && holdsWorktree(holder) && (useExisting || linked)) { kept.push({ m, target: canon(holder), feature, external: true }); continue; }
      if (holder) {
        const there = holdsWorktree(holder);
        throw cerr(`Can't check out: ${feature} is already checked out in ${holderText(holder)}.${there ? ' Use that folder, or switch it to another branch and check out again.' : ''}`,
          there ? 'BRANCH_CHECKED_OUT' : 'BRANCH_OUT_OF_REACH', { holder, projectKey: m.projectKey });
      }
      if (existsSync(target)) throw cerr(`${target} already exists and is not this run's checkout. Move or delete it, then try again.`, 'TARGET_EXISTS');
      const there = await branchExists(m.projectDir, feature, { must: true })
        .catch((err) => { throw cerr(`The branch ${feature} could not be checked: ${err.message}. Try again.`, err.code); });
      const restored = !there;
      if (restored) {
        const pushed = await branchPushedTo(m.projectDir, feature);
        if (!pushed && m.br.sameAsSource === true) { out.push({ projectKey: m.projectKey, state: 'no-branch' }); continue; }
        if (!pushed || !(await restoreBranchFromRemote(m.projectDir, feature, pushed.remote))) {
          throw cerr(`The branch ${feature} no longer exists locally or on a remote.`, 'BRANCH_MISSING');
        }
      }
      const made = await createWorktree({ projectDir: m.projectDir, pipelineId: row.id,
        sourceBranch: m.br.source && m.br.source !== feature ? m.br.source : 'HEAD',
        featureBranch: feature, baseDir: dirname(target), checkoutName: basename(target) }).catch(async (err) => {
        const at = await branchHolder(m.projectDir, feature).catch(() => null);
        if (!at || samePlace(at, target)) throw gitBusyError(err.message) || err;
        throw cerr(`Can't check out: a rebase or a bisect of ${feature} is not finished in ${holderText(at)}.`, 'BRANCH_OUT_OF_REACH', { holder: at, projectKey: m.projectKey });
      });
      const dir = made.worktreeDir;
      if (process.platform === 'win32' && dir.length > 120) {
        warnings.push(`The checkout path is ${dir.length} characters long; node_modules inside it may pass Windows' 260-character limit. Enable long paths or move the Worca home.`);
      }
      kept.push({ m, target: dir, feature, restored, fresh: true });
    }
    if (kept.length) {
      const dirOf = Object.fromEntries(kept.map((k) => [k.m.projectKey, k.target]));
      const own = kept.filter((k) => !k.external);
      const ownBranch = [];
      for (const k of own) if (k.restored || await isWhereArchiveSawIt(k)) ownBranch.push(k.m.projectKey);
      stampCheckout(row, dirOf, { at: new Date().toISOString(), by, policy, fresh: kept.filter((k) => k.fresh).map((k) => k.m.projectKey),
        external: kept.filter((k) => k.external).map((k) => k.m.projectKey), ownBranch });
      if (own.some((k) => pathInside(compared(join(worcaHome(), 'runs', row.id)), compared(k.target)))) await writeCheckoutManifest(row, own, policy);
      if (own.length) appendAuditById(row.id, `Checked out ${own.map((k) => `\`${k.feature}\``).join(', ')} (${policy}).`, { actor: by });
      for (const k of kept.filter((x) => x.external)) appendAuditById(row.id, `Linked ${k.target} as the checkout of \`${k.feature}\` (the branch was already checked out there).`, { actor: by });
    }
    for (const k of kept) out.push({ projectKey: k.m.projectKey, worktreeDir: k.target, branch: k.feature, state: 'checked-out', ...(k.external ? { external: true } : {}) });
    return { members: out, warnings };
}

async function isWhereArchiveSawIt({ m, feature }) {
  const seen = m.br.archiveBranch;
  return !!seen && !branchWent(m.br) && await commitOf(m.projectDir, `refs/heads/${feature}`) === seen.tip;
}

export function updateBranchRecords(rowId, keys, mutate) {
  if (!keys.length) return;
  tx(() => {
    const fresh = getDb().prepare('SELECT target, branch, workspace_meta FROM pipelines WHERE id = ?').get(rowId);
    if (!fresh) return;
    if (fresh.target === 'workspace') {
      const wm = parse(fresh.workspace_meta);
      if (!wm?.branches) return;
      for (const k of keys) if (wm.branches[k]) mutate(wm.branches[k], k);
      getDb().prepare('UPDATE pipelines SET workspace_meta = ? WHERE id = ?').run(JSON.stringify(wm), rowId);
    } else {
      const br = parse(fresh.branch);
      if (!br) return;
      mutate(br, keys[0]);
      getDb().prepare('UPDATE pipelines SET branch = ? WHERE id = ?').run(JSON.stringify(br), rowId);
    }
  });
}

function stampCheckout(row, dirOf, { at, by, policy, fresh = [], external = [], ownBranch = [] }) {
  updateBranchRecords(row.id, Object.keys(dirOf), (br, k) => {
    if (external.includes(k)) {
      const prev = br.checkout?.external && br.checkout.dir === dirOf[k] ? br.checkout : {};
      br.checkout = { at: prev.at || at, by: prev.by || by, policy: 'external', external: true, dir: dirOf[k], setup: prev.setup || { status: 'skipped' } };
      return;
    }
    const prev = fresh.includes(k) ? {} : (br.checkout || {});
    br.checkout = { at: prev.at || at, by: prev.by || by, policy: prev.policy && prev.policy !== 'on-demand' ? prev.policy : policy,
      setup: prev.setup || { status: 'pending' } };
    br.worktreeDir = dirOf[k];
    if (ownBranch.includes(k)) delete br.archiveBranch;
    br.worktreeRemoved = false;
    delete br.workSettled;
  });
}

export function setSetupState(runId, projectKey, setup) {
  updateBranchRecords(runId, [projectKey], (br) => { if (br.checkout) br.checkout.setup = setup; });
}

export function markInterruptedSetups() {
  let n = 0;
  for (const { row, rec } of checkedOutRows()) {
    const stale = rec.members.filter((m) => m.setup?.status === 'running').map((m) => m.projectKey);
    if (!stale.length) continue;
    updateBranchRecords(row.id, stale, (br) => { if (br.checkout?.setup) br.checkout.setup = { ...br.checkout.setup, status: 'interrupted' }; });
    n += stale.length;
  }
  return n;
}

async function writeCheckoutManifest(row, kept, policy) {
  const runRoot = join(worcaHome(), 'runs', row.id);
  await mkdir(runRoot, { recursive: true });
  const cur = await readRunManifest(runRoot, { strict: true });
  const now = new Date().toISOString();
  const entries = kept.map((k) => ({ projectKey: k.m.projectKey, projectName: k.m.projectName, projectDir: k.m.projectDir, worktreeDir: k.target }));
  const retainMembers = kept.map((k) => ({ projectKey: k.m.projectKey, worktreeDir: k.target, branch: k.feature, policy, at: now }));
  const merge = (a = [], b) => [...a.filter((x) => !b.some((y) => y.projectKey === x.projectKey)), ...b];
  // Why: updateRunManifest replaces `retain` whole: a checkout left out here can be deleted with its edits.
  if (!cur) {
    await writeRunManifest(runRoot, { pipelineId: row.id, runRootMode: 'detached', isWorkspace: row.target === 'workspace',
      members: entries, retain: { reason: RETAIN_REASONS.CHECKOUT, at: now, members: retainMembers } });
  } else {
    await updateRunManifest(runRoot, { members: merge(cur.members, entries),
      retain: { reason: cur.retain?.reason || RETAIN_REASONS.CHECKOUT, at: cur.retain?.at || now, members: merge(cur.retain?.members, retainMembers) } });
  }
}

export function uncommittedCheckoutsOf(row, { untold = null } = {}) {
  const own = (row && !row.archived_at && !row.is_test ? branchRecordsOf(row) : []).map(([, br]) => br).filter((br) => br?.worktreeDir && !isPersons(br));
  const dirsOf = (records) => new Set(records.map((br) => br.worktreeDir));
  return withUncommittedWork(dirsOf(own), { settled: dirsOf(own.filter((br) => br.workSettled === true)), untold });
}

export const cannotTellText = (where) => `git cannot tell whether all changes in ${where} are committed`;

export async function patchDirFor(id) {
  const dir = join(worcaHome(), 'actions', 'patches', id);
  await mkdir(dir, { recursive: true });
  return dir;
}

const SAVED_PATCH_RE = /^(checkout-discard-.+|retained-work.*|e2b-unapplied-.+)\.patch$/;
// Why: A patch that cannot be copied must throw: the caller deletes the run
// folder next, maybe with the only copy of that work.
export async function keepSavedPatches(row, runDir) {
  const store = join(worcaHome(), 'store');
  const from = runDir ? await openFolder(store, relative(store, runDir).split(sep)) : null;
  if (!from) return null;
  try {
    const applied = branchRecordsOf(row).filter(([, br]) => br?.retainedApplied).map(([k]) => retainedWorkPatchName(row.target === 'workspace' ? k : null));
    const names = (await readdir(from.at())).filter((n) => SAVED_PATCH_RE.test(n) && !applied.includes(n));
    if (!names.length) return null;
    const dir = await patchDirFor(row.id);
    for (const n of names) await copyRegularFile(from.at(n), join(dir, n));
    return dir;
  } finally { await from.close(); }
}

export function discardCheckout({ id, members = null, force = false, stopServices = async () => {}, by = null }) {
  return withRunLock(id, async () => {
    const row = findPipelineRowById(id);
    if (!row) throw cerr('pipeline not found', 'NOT_FOUND');
    const recs = (checkoutRecordsFor(row)?.members || []).filter((m) => !members || members.includes(m.projectKey));
    const own = recs.filter((r) => !r.external);
    const unlinked = recs.filter((r) => r.external).map((r) => r.projectKey);
    const patches = []; const removed = []; let failure = null;
    const patchDir = recs.length ? await patchDirFor(row.id) : null;
    const savedText = () => (patches.length ? ` Saved patches: ${patches.join(', ')}` : '');
    const save = async (rec) => {
      const out = join(patchDir, `checkout-discard-${rec.projectKey}-${Date.now()}.patch`);
      const snap = await onIndexCopy(rec.worktreeDir, `${out}.index`,
        (gitEnv) => snapshotWorktreePatch(rec.worktreeDir, out, { gitEnv }));
      for (const lock of snap.clearedLocks || []) appendAuditById(row.id, `${rec.projectKey}: ${staleGitLockNote(lock)}`, { actor: by });
      const unsaved = snap.ok ? snap.leftOut : snap.message || snap.step;
      if (!unsaved || force) return { file: snap.file ?? null };
      if (snap.file) await unlink(snap.file).catch(() => {});
      const where = unsaved.includes(rec.worktreeDir) ? '' : ` in ${rec.worktreeDir}`;
      return { refused: cerr(`Could not save uncommitted changes${where} (${unsaved}). Discard anyway to lose them.${savedText()}`, 'SNAPSHOT_FAILED') };
    };
    // Why: Stop first: what a service writes after its checkout was saved is lost with the folder.
    for (const rec of recs) await stopServices(rec.projectKey, row.id);
    for (const rec of own.length > 1 && !force ? own : []) {
      const { file, refused } = await save(rec);
      if (refused) throw refused;
      if (file) await unlink(file).catch(() => {});
    }
    for (const rec of own) {
      const { file, refused } = await save(rec);
      if (refused) { failure = refused; break; }
      if (file) patches.push(file);
      const m = membersOfRow(row).find((x) => x.projectKey === rec.projectKey);
      const rm = await removeWorktree({ projectDir: m.projectDir, worktreeDir: rec.worktreeDir, branch: null, force: true });
      if (!rm.ok && existsSync(rec.worktreeDir)) {
        const why = rm.steps.filter((s) => !s.ok).map((s) => `${s.step}: ${String(s.stderr || '').trim()}`).join('; ');
        failure = cerr(`Could not remove the checkout at ${rec.worktreeDir} (${why}).${savedText()}`, 'REMOVE_FAILED');
        break;
      }
      removed.push(rec.projectKey);
    }
    if (unlinked.length) {
      updateBranchRecords(row.id, unlinked, (br) => { if (br.checkout?.external) delete br.checkout; });
      appendAuditById(row.id, `Unlinked the folder used as the checkout (${unlinked.join(', ')}); it was left as it was.`, { actor: by });
    }
    if (removed.length) {
      updateBranchRecords(row.id, removed, (br) => { delete br.checkout; br.worktreeRemoved = true; br.branchKept = true; });
      const runRoot = join(worcaHome(), 'runs', row.id);
      const cur = existsSync(runRoot) ? await readRunManifest(runRoot, { strict: true }).catch(() => undefined) : undefined;
      if (cur !== undefined) {
        // Why: A Folder project counts by its copyDir, it has no worktreeDir: miss it
        // and the run folder goes with work nobody applied.
        const left = liveRetainMembers({ members: (cur?.retain?.members || []).filter((x) => !removed.includes(x.projectKey)) });
        const copies = folderApplyRetainFor(findPipelineRowById(row.id));
        if (left.length) await updateRunManifest(runRoot, { retain: { ...cur.retain, members: left } });
        else if (copies) await updateRunManifest(runRoot, { retain: copies });
        else if (!(await uncommittedCheckoutsOf(findPipelineRowById(row.id))).length) {
          const pipelineDir = await runDirForRow(row);
          const { ok, reason, warnings } = await removingWorktreesIn(runRoot, membersOfRow(row).map((m) => m.projectDir), () => releaseRunRoot(runRoot, { worcaHome: worcaHome(), pipelineId: row.id, pipelineDir }));
          for (const said of [...warnings, ...(ok ? [] : [reason])]) appendAuditById(row.id, said, { actor: by });
        }
      }
      appendAuditById(row.id, `Discarded the checkout${patches.length ? ` (uncommitted changes saved as ${patches.join(', ')})` : ''}.`, { actor: by });
    } else if (patches.length) appendAuditById(row.id, `Could not remove the checkout; its uncommitted changes are saved as ${patches.join(', ')}.`, { actor: by });
    if (failure) throw failure;
    return { removed, patches, unlinked };
  });
}

export async function keepAfterRun({ pipelineId, log = () => {} }) {
  const { keep, maxCheckouts } = actionsSettings();
  if (keep === 'never') return null;
  const row = findPipelineRowById(pipelineId);
  if (!row || row.status !== 'done' || isTestRow(row) || retainedWorkFor(row)) return null;
  const r = await checkoutRun({ id: pipelineId, by: 'keep-policy', policy: keep });
  log(`checkout kept by policy (${keep})`);
  if (maxCheckouts) await enforceCheckoutCap({ max: maxCheckouts, busy: busyRunIds([pipelineId]) });
  return r;
}

function checkedOutRows() {
  const rows = getDb().prepare(
    `SELECT * FROM pipelines WHERE archived_at IS NULL AND (branch LIKE '%"checkout"%' OR workspace_meta LIKE '%"checkout"%')`).all();
  return rows.map((row) => ({ row, rec: checkoutRecordsFor(row) })).filter((x) => x.rec);
}

function ownedCheckoutsAt({ projectDir, branch, holder }) {
  const matches = [];
  for (const { row, rec } of checkedOutRows()) {
    for (const member of membersOfRow(row)) {
      const held = rec.members.find((x) => x.projectKey === member.projectKey);
      if (!held || held.external === true || held.branch !== branch) continue;
      if (!member.projectDir || !samePlace(member.projectDir, projectDir)) continue;
      if (!samePlace(held.worktreeDir, holder)) continue;
      matches.push({ row, rec: held });
    }
  }
  return matches;
}

export async function forgetDeletedCheckouts({ projectDir, branch }) {
  if (!projectDir || !branch) return;
  try {
    const gone = [];
    const rows = getDb().prepare(`SELECT * FROM pipelines WHERE archived_at IS NULL
      AND (branch LIKE '%"worktreeDir"%' OR workspace_meta LIKE '%"worktreeDir"%')`).all();
    for (const row of rows.filter((r) => ENDED_SET.has(r.status))) {
      for (const { projectDir: dir, br } of membersOfRow(row)) {
        if (br?.worktreeDir && !existsSync(br.worktreeDir) && dir && samePlace(dir, projectDir)) gone.push(br.worktreeDir);
      }
    }
    await forgetGoneWorktrees(projectDir, { branch, among: gone });
  } catch {}
}

export async function fastForwardSource({ projectDir, base, to, message = null, busy = null }) {
  await forgetDeletedCheckouts({ projectDir, branch: base });
  const r = await fastForwardTo(projectDir, { base, to, message });
  if (r.ok || r.kind !== 'in-use' || !Array.isArray(r.paths) || r.paths.length !== 1) return r;
  const holder = r.paths[0];
  const owned = ownedCheckoutsAt({ projectDir, branch: base, holder });
  if (owned.length !== 1) return r;
  const id = owned[0].row.id;
  if ((busy || busyRunIds()).has(id)) {
    return { ...r, holder: id, error: `${base} is checked out in the local copy of run ${id}, which has a running action or an open terminal` };
  }
  return withRunLock(id, async () => {
    // Why: A Discard that held the lock first took the folder away: without this second look the merge back fails.
    if (ownedCheckoutsAt({ projectDir, branch: base, holder }).length !== 1) return fastForwardTo(projectDir, { base, to, message });
    const inCopy = await fastForwardTo(holder, { base, to, message });
    return { ...inCopy, holder: id, ...(inCopy.ok || (Array.isArray(inCopy.paths) && inCopy.paths.length) ? {} : { paths: [holder] }) };
  }).catch((e) => ({ ok: false, kind: 'failed', error: (e && e.message) || String(e), holder: id, paths: [holder] }));
}

export async function freeBranchCheckout({ projectDir, branch, busy = new Set(), stopServices = async () => {}, by = 'pr-watch' }) {
  if (!projectDir || !branch) throw cerr('projectDir and branch are required', 'BAD_REQUEST');
  if (branch === 'main' || branch === 'master') throw cerr('The default branch cannot be released.', 'MAIN_BRANCH');
  await forgetDeletedCheckouts({ projectDir, branch });
  const holder = await worktreePathForBranch(projectDir, branch);
  if (!holder) return { released: false };
  const matches = ownedCheckoutsAt({ projectDir, branch, holder });
  if (matches.length !== 1) throw cerr('The branch checkout is not uniquely owned by Worca.', matches.length ? 'AMBIGUOUS_HOLDER' : 'FOREIGN_HOLDER');
  const { row, rec } = matches[0];
  if (busy.has(row.id)) throw cerr('The branch checkout is in use by a live or finishing run.', 'BUSY');
  await discardCheckout({ id: row.id, members: [rec.projectKey], force: false, stopServices, by });
  return { released: true, runId: row.id, projectKey: rec.projectKey };
}

// Why: Never call this inside withRunLock: discardCheckout waits for the same lock, for ever.
export async function releaseCheckoutForArchive({ id, stopServices = async () => {}, by = null }) {
  const row = findPipelineRowById(id);
  if (!row || row.archived_at || isTestRow(row) || retainedWorkFor(row) || !ENDED_SET.has(String(row.status || '').toLowerCase())) return { released: [] };
  const recs = checkoutRecordsFor(row)?.members || [];
  if (!recs.length) return { released: [] };
  const untold = new Set();
  const [dirty] = await withUncommittedWork(recs.filter((rec) => !rec.external).map((rec) => rec.worktreeDir), { untold });
  if (untold.has(dirty)) throw cerr(`cannot archive: ${cannotTellText(`the checkout at ${dirty}`)}; look there, then discard the checkout first`, 'RETAINED_WORKTREE');
  if (dirty) throw cerr(`cannot archive: the checkout at ${dirty} has uncommitted changes; commit or discard them first`, 'RETAINED_WORKTREE');
  const out = await discardCheckout({ id, force: false, stopServices, by });
  // Why: An edit can land between the check and the discard: without this
  // stop Archive goes on over work the person just made.
  if (out.patches.length) throw cerr(`cannot archive: uncommitted changes were found and saved as ${out.patches.join(', ')}; archive again to go on`, 'RETAINED_WORKTREE');
  return { released: [...out.removed, ...out.unlinked] };
}

export function listCheckouts() {
  return checkedOutRows()
    .filter(({ rec }) => rec.members.some((m) => !m.external))
    .map(({ row, rec }) => ({ runId: row.id, at: rec.members.map((m) => m.at || '').sort()[0] || '', policy: rec.members[0].policy }))
    .sort((a, b) => a.at.localeCompare(b.at));
}

export async function enforceCheckoutCap({ max, busy = busyRunIds(), stopServices = async () => {} }) {
  if (!gitAvailable()) return { evicted: [] };
  const all = listCheckouts();
  const evicted = [];
  let over = all.length - max;
  for (const c of all) {
    if (over <= 0) break;
    if (busy.has(c.runId)) continue;
    await discardCheckout({ id: c.runId, stopServices, by: 'checkout cap' })
      .then(() => { evicted.push(c.runId); over--; }).catch(() => {});
  }
  return { evicted };
}

export async function releaseKeptCheckouts({ busy = busyRunIds(), stopServices = async () => {}, prState = prLifecycleState } = {}) {
  if (!gitAvailable()) return { released: [] };
  const released = [];
  for (const c of listCheckouts().filter((x) => x.policy === 'until-pr' && !busy.has(x.runId))) {
    const pr = readPrState(c.runId);
    if (!pr?.url) continue;
    const row = findPipelineRowById(c.runId);
    const projectDir = membersOfRow(row).find((m) => m.projectDir)?.projectDir;
    if (!projectDir) continue;
    const state = await prState({ projectDir, prUrl: pr.url });
    if (state === 'MERGED' || state === 'CLOSED') {
      await discardCheckout({ id: c.runId, stopServices, by: `keep policy (PR ${state.toLowerCase()})` })
        .then(() => { released.push(c.runId); }).catch(() => {});
    }
  }
  return { released };
}
