import { createHash, randomBytes } from 'node:crypto';
import { lstat, stat, readlink, symlink, unlink, rmdir, mkdir, chmod, rename, rm, readdir, writeFile, realpath } from 'node:fs/promises';
import { join, dirname, basename, resolve, relative, sep } from 'node:path';
import { folderFiles } from './project-kind.mjs';
import { pathInside, realOrNullSync } from './fs-scope.mjs';
import { folderMemberFiles } from './folder-members.mjs';
import {
  readFolderManifest, scanChanges, buildChangesPatch, writeChangesFiles, writeChangesJson, readChangesFile, rewriteLinkTarget,
  safeRelPath, folderCopyRoot, openRegular, hashHandle, copyHandle, readlinkInside,
} from './folder-copy.mjs';
import { appendAuditById } from './runs/run-record.mjs';
import { recordArtifact } from './runs/artifact-index.mjs';
import { byActor } from './identity.mjs';
import { getDb, tx } from './db.mjs';
import { worcaHome } from './projects.mjs';
import { readRunManifest, updateRunManifest, copyRunManifestTo, releaseRunRoot } from './run-manifest.mjs';
import { errText } from '../shared/error-text.mjs';

const isWin = process.platform === 'win32';
const sha1Text = (t) => createHash('sha1').update(String(t)).digest('hex');

export class FolderApplyError extends Error {
  constructor(status, code, message, state) {
    super(message);
    this.name = 'FolderApplyError';
    this.status = status;
    this.code = code;
    if (state) this.state = state;
  }
}

const notFolder = () => new FolderApplyError(409, 'NOT_FOLDER_RUN', 'This run does not work on a copy.');
const noChanges = () => new FolderApplyError(404, 'NO_CHANGES', "The run's changes are gone.");
const settled = (state) => new FolderApplyError(409, 'CHANGES_SETTLED',
  state === 'applied' ? 'These changes were already applied to the folder.' : 'These changes were discarded.', state);

export function folderMemberTarget(state, memberKey, pipelineDir) {
  if (state?.target === 'workspace') return workspaceMemberTarget(state, memberKey, pipelineDir);
  const mode = state?.workMode ?? state?.branch?.workMode ?? 'git';
  if (!state || mode !== 'folder') throw notFolder();
  if (memberKey != null && memberKey !== '' && memberKey !== state.projectKey) {
    throw new FolderApplyError(400, 'BAD_MEMBER', "memberKey does not name this run's project");
  }
  const br = state.branch && typeof state.branch === 'object' ? state.branch : {};
  return {
    realDir: br.realDir || state.projectDir || null,
    copyDir: br.copyDir || null,
    files: folderFiles(pipelineDir),
    memberKey: state.projectKey ?? null,
    pipelineId: state.id ?? null,
  };
}

function workspaceMemberTarget(state, memberKey, pipelineDir) {
  const key = typeof memberKey === 'string' ? memberKey.trim() : '';
  if (!key) throw new FolderApplyError(400, 'BAD_MEMBER', 'memberKey is required for a workspace run');
  const project = (Array.isArray(state.projects) ? state.projects : []).find((p) => p && p.projectKey === key);
  if (!project) throw new FolderApplyError(400, 'BAD_MEMBER', `unknown workspace member: ${key.slice(0, 80)}`);
  if (project.workMode !== 'folder') throw notFolder();
  const rec = state.branches && typeof state.branches[key] === 'object' && state.branches[key] ? state.branches[key] : {};
  return {
    realDir: rec.realDir || project.projectDir || null,
    copyDir: rec.copyDir || null,
    files: folderMemberFiles(pipelineDir, key),
    memberKey: key,
    memberName: project.projectName || key,
    pipelineId: state.id ?? null,
  };
}

export async function readFolderChanges(target) {
  const c = await readChangesFile(target.files.changes);
  if (!c) return null;
  return {
    state: c.state || 'pending',
    files: Array.isArray(c.files) ? c.files : [],
    counts: c.counts || { added: 0, modified: 0, deleted: 0 },
    ...(c.appliedAt ? { appliedAt: c.appliedAt } : {}),
    ...(Array.isArray(c.skipped) ? { skipped: c.skipped } : {}),
    ...(c.patchTruncated ? { patchTruncated: true } : {}),
  };
}

export function writeChangesRecord(pipelineId, patch, { memberKey } = {}) {
  tx(() => writeChangesRecordInTx(pipelineId, patch, { memberKey }));
}

export function writeChangesRecordInTx(pipelineId, patch, { memberKey } = {}) {
  const obj = (v) => { try { const o = v ? JSON.parse(v) : null; return o && typeof o === 'object' && !Array.isArray(o) ? o : null; } catch { return null; } };
  const merged = (rec) => ({ ...rec, changes: { ...(rec.changes || {}), ...patch } });
  const row = getDb().prepare('SELECT target, branch, workspace_meta FROM pipelines WHERE id = ?').get(pipelineId);
  if (!row) return;
  const br = obj(row.branch);
  if (row.target === 'workspace') {
    const wm = obj(row.workspace_meta);
    const rec = memberKey && wm?.branches && typeof wm.branches[memberKey] === 'object' ? wm.branches[memberKey] : null;
    if (!rec) return;
    const next = { ...wm, branches: { ...wm.branches, [memberKey]: merged(rec) } };
    const primary = Array.isArray(wm.projects) ? wm.projects[0]?.projectKey : null;
    if (br && primary === memberKey) {
      getDb().prepare('UPDATE pipelines SET workspace_meta = ?, branch = ? WHERE id = ?').run(JSON.stringify(next), JSON.stringify(merged(br)), pipelineId);
    } else {
      getDb().prepare('UPDATE pipelines SET workspace_meta = ? WHERE id = ?').run(JSON.stringify(next), pipelineId);
    }
    return;
  }
  if (!br) return;
  getDb().prepare('UPDATE pipelines SET branch = ? WHERE id = ?').run(JSON.stringify(merged(br)), pipelineId);
}

const ABSENT = new Set(['ENOENT', 'ENOTDIR']);
async function lstatMaybe(p, opts) {
  try { return await lstat(p, opts); } catch (err) { if (ABSENT.has(err?.code)) return null; throw err; }
}
async function isDirectory(p) { try { return (await stat(p)).isDirectory(); } catch { return false; } }
const real = (t, p) => join(t.realDir, ...p.split('/'));
const inCopy = (t, p) => join(t.copyDir, ...p.split('/'));
async function realpathOr(p) { try { return await realpath(p); } catch { return resolve(p); } }
async function realRootOf(t) { try { return await realpath(t.realDir); } catch { return null; } }
async function copyRoots(t) { return [resolve(t.copyDir), await realpathOr(t.copyDir)]; }

function validPath(t, p) {
  if (!safeRelPath(p)) return false;
  return pathInside(t.realDir, real(t, p), { strict: true });
}

const realChanged = () => Object.assign(new Error('the file changed in the folder while it was read'), { code: 'FOLDER_CHANGED' });
async function entryFacts(abs, root) {
  const st = await lstatMaybe(abs);
  if (!st) return null;
  if (st.isSymbolicLink()) { const target = await readlink(abs); return { kind: 'link', sha1: sha1Text(target), target }; }
  if (st.isFile()) {
    const fh = await openRegular(abs, st, { root });
    if (!fh) throw realChanged();
    try { return { kind: 'file', sha1: (await hashHandle(fh)).hex, mode: st.mode & 0o777 }; } finally { await fh.close(); }
  }
  return { kind: 'other' };
}
const realFacts = async (t, p) => entryFacts(real(t, p), await realRootOf(t));
const manifestKind = (m) => (m?.link != null ? 'link' : 'file');

async function ancestorBlocked(t, p, deleteByInode = new Map()) {
  const segs = p.split('/');
  let d = t.realDir;
  for (let i = 0; i < segs.length - 1; i++) {
    d = join(d, segs[i]);
    const st = await lstatMaybe(d, { bigint: true });
    if (!st) return false;
    if (!st.isDirectory()) return !deleteByInode.has(`${st.dev}:${st.ino}`);
  }
  return false;
}
async function onlyDeletesUnder(abs, deleteByInode, deleteDirs) {
  const st = await lstat(abs, { bigint: true });
  if (!deleteDirs.has(`${st.dev}:${st.ino}`)) return false;
  for (const e of await readdir(abs, { withFileTypes: true })) {
    const a = join(abs, e.name);
    if (e.isDirectory()) { if (!(await onlyDeletesUnder(a, deleteByInode, deleteDirs))) return false; continue; }
    const s = await lstat(a, { bigint: true });
    if (!deleteByInode.has(`${s.dev}:${s.ino}`)) return false;
  }
  return true;
}

async function stillInsideReal(t, p) {
  try {
    return pathInside(await realpath(t.realDir), await realpath(dirname(real(t, p))));
  } catch { return false; }
}

async function insideCopy(t, p) {
  const root = await folderCopyRoot(t.copyDir, { pipelineId: t.pipelineId, key: t.memberKey });
  return root && pathInside(root, realOrNullSync(dirname(inCopy(t, p)))) ? root : null;
}
const outsideCopy = (p) => Object.assign(new Error(`refusing to read outside the run's copy: ${p}`), { code: 'COPY_OUTSIDE' });
const copyChanged = (p) => Object.assign(new Error(`the run's copy changed while it was read: ${p}`), { code: 'COPY_CHANGED' });

async function copyFacts(t, p) {
  const abs = inCopy(t, p);
  const root = await insideCopy(t, p);
  if (!root) throw outsideCopy(p);
  const st = await lstatMaybe(abs);
  if (!st) return null;
  if (st.isSymbolicLink()) {
    const target = rewriteLinkTarget(await readlinkInside(abs, root), await copyRoots(t), t.realDir);
    return { kind: 'link', sha1: sha1Text(target), target };
  }
  if (st.isFile()) {
    const fh = await openRegular(abs, st, { root });
    if (!fh) throw copyChanged(p);
    try { return { kind: 'file', sha1: (await hashHandle(fh)).hex, mode: st.mode & 0o777 }; } finally { await fh.close(); }
  }
  return { kind: 'other' };
}

function inPlace(want, have) {
  if (!want || !have || want.kind !== have.kind) return false;
  if (want.kind === 'link') return have.target === want.target;
  if (want.kind !== 'file' || want.sha1 !== have.sha1) return false;
  return isWin || want.mode === have.mode;
}
async function alreadyInPlace(t, p) {
  let want;
  try { want = await copyFacts(t, p); } catch { return false; }
  return inPlace(want, await realFacts(t, p));
}

async function matchesManifest(t, manifest, p) {
  const m = manifest.files?.[p];
  const have = await realFacts(t, p);
  if (!m || !have) return false;
  return have.kind === manifestKind(m) && have.sha1 === m.sha1 && (have.kind !== 'file' || m.mode == null || have.mode === m.mode);
}

async function skippedFor(t, manifest, lists) {
  const out = [];
  const skip = (path) => out.push({ path, reason: 'changed-in-folder' });
  for (const p of [...lists.add, ...lists.update, ...lists.delete]) {
    if (!validPath(t, p)) throw new FolderApplyError(400, 'BAD_PATH', `refusing a path outside the folder: ${p}`);
  }
  const skippedDeletes = new Set();
  for (const p of lists.delete) {
    try {
      if (await ancestorBlocked(t, p)) { skip(p); skippedDeletes.add(p); continue; }
      if (!(await lstatMaybe(real(t, p)))) continue;
      if (!(await matchesManifest(t, manifest, p))) { skip(p); skippedDeletes.add(p); }
    } catch { skip(p); skippedDeletes.add(p); }
  }
  const deletes = new Set(lists.delete.filter((d) => !skippedDeletes.has(d)));
  const deleteByInode = new Map();
  const deleteDirs = new Set(); const seenDirs = new Set();
  for (const d of deletes) {
    let ds = null; try { ds = await lstatMaybe(real(t, d), { bigint: true }); } catch { ds = null; }
    if (ds && !ds.isDirectory()) deleteByInode.set(`${ds.dev}:${ds.ino}`, d);
    const segs = d.split('/');
    for (let i = 1; i < segs.length; i++) {
      const rel = segs.slice(0, i).join('/');
      if (seenDirs.has(rel)) continue;
      seenDirs.add(rel);
      let as = null; try { as = await lstatMaybe(real(t, rel), { bigint: true }); } catch { as = null; }
      if (as && as.isDirectory()) deleteDirs.add(`${as.dev}:${as.ino}`);
    }
  }
  for (const p of lists.update) {
    try {
      if (await ancestorBlocked(t, p)) { skip(p); continue; }
      if (await matchesManifest(t, manifest, p)) continue;
      if (await alreadyInPlace(t, p)) continue;
      skip(p);
    } catch { skip(p); }
  }
  for (const p of lists.add) {
    try {
      if (await ancestorBlocked(t, p, deleteByInode)) { skip(p); continue; }
      const st = await lstatMaybe(real(t, p), { bigint: true });
      if (!st) continue;
      if (st.isDirectory() && (await onlyDeletesUnder(real(t, p), deleteByInode, deleteDirs))) continue;
      const sameAs = deleteByInode.get(`${st.dev}:${st.ino}`);
      if (sameAs !== undefined && sameAs !== p) continue;
      if (await alreadyInPlace(t, p)) continue;
      skip(p);
    } catch { skip(p); }
  }
  return out.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

async function guarded(t) {
  const changes = await readChangesFile(t.files.changes);
  if (!changes) throw noChanges();
  if (changes.state === 'applied' || changes.state === 'discarded') throw settled(changes.state);
  if (!t.realDir || !(await isDirectory(t.realDir))) throw new FolderApplyError(409, 'FOLDER_MISSING', `The folder is missing: ${t.realDir}`);
  const copyRoot = t.copyDir ? await folderCopyRoot(t.copyDir, { pipelineId: t.pipelineId, key: t.memberKey }) : null;
  const manifest = copyRoot ? await readFolderManifest(t.files.manifest) : null;
  if (!manifest) throw new FolderApplyError(409, 'COPY_MISSING', "The run's copy is gone.");
  return { changes, manifest, copyRoot };
}

const listsOf = (files) => ({
  add: files.filter((f) => f.change === 'added').map((f) => f.path),
  update: files.filter((f) => f.change === 'modified').map((f) => f.path),
  delete: files.filter((f) => f.change === 'deleted').map((f) => f.path),
});

export async function planFolderApply(target) {
  const { changes, manifest, copyRoot } = await guarded(target);
  const scan = await scanChanges(target.copyDir, manifest, { realRoot: target.realDir, exclude: changes.exclude ?? [], copyRoot });
  const lists = listsOf(scan.files);
  return { target: target.realDir, ...lists, skipped: await skippedFor(target, manifest, lists) };
}

async function withReadOnlyRetry(fn, abs) {
  try { return await fn(); } catch (err) {
    if (!isWin || !['EPERM', 'EACCES'].includes(err?.code)) throw err;
    await chmod(abs, 0o666);
    return fn();
  }
}

async function copyHasDirNamed(t, rel) {
  const segs = rel.split('/');
  try {
    const ents = await readdir(inCopy(t, segs.slice(0, -1).join('/')), { withFileTypes: true });
    return ents.some((e) => e.name === segs[segs.length - 1] && e.isDirectory());
  } catch { return false; }
}
async function pruneUp(t, p) {
  const segs = p.split('/').slice(0, -1);
  while (segs.length) {
    const rel = segs.join('/');
    const dir = real(t, rel);
    if (await copyHasDirNamed(t, rel)) return;
    let entries;
    try { entries = await readdir(dir); } catch { return; }
    if (entries.length) return;
    try { await rmdir(dir); } catch { return; }
    segs.pop();
  }
}

async function writeOne(t, manifest, p, kind, skipped, unreadable) {
  const dst = real(t, p);
  const src = inCopy(t, p);
  const failed = (err, copySide = false) => { skipped.push({ path: p, reason: 'failed', message: errText(err) }); if (copySide) unreadable.add(p); };
  const changed = () => skipped.push({ path: p, reason: 'changed-in-folder' });
  let cst; let want;
  try { cst = await lstat(src); want = await copyFacts(t, p); } catch (err) { failed(err, true); return; }
  let have;
  // Why: Look again now: on a disk that folds letter case, the new name was the old file until the delete above.
  try { have = await realFacts(t, p); } catch { changed(); return; }
  if (inPlace(want, have)) return;
  const stillOk = async () => {
    try {
      const same = kind === 'update' ? await matchesManifest(t, manifest, p) : !(await lstatMaybe(dst));
      return same && (await stillInsideReal(t, p)) && !!(await insideCopy(t, p));
    } catch { return false; }
  };
  try {
    if (await ancestorBlocked(t, p)) { changed(); return; }
    await mkdir(dirname(dst), { recursive: true });
    if (cst.isSymbolicLink()) {
      if (!(await stillOk())) { changed(); return; }
      if (await lstatMaybe(dst)) await withReadOnlyRetry(() => unlink(dst), dst);
      let isDirTarget = false;
      if (isWin) { try { isDirTarget = (await stat(resolve(dirname(dst), want.target))).isDirectory(); } catch {} }
      await symlink(want.target, dst, isWin ? (isDirTarget ? 'junction' : 'file') : undefined);
      return;
    }
    const stem = Buffer.byteLength(basename(dst)) > 200 ? '' : `${basename(dst)}.`;
    const tmp = join(dirname(dst), `.${stem}worca-${randomBytes(4).toString('hex')}.tmp`);
    let fh;
    try {
      const croot = await insideCopy(t, p);
      fh = croot ? await openRegular(src, cst, { root: croot }) : null;
      if (!fh) { changed(); return; }
      const { hex } = await copyHandle(fh, tmp, { mode: isWin ? null : cst.mode & 0o777 });
      if (hex !== want?.sha1) { changed(); return; }
      if (!(await stillOk())) { changed(); return; }
      await withReadOnlyRetry(() => rename(tmp, dst), dst);
    } finally {
      await fh?.close();
      await rm(tmp, { force: true });
    }
  } catch (err) {
    failed(err);
  }
}

async function realFoldersUnder(root, dir) {
  const rel = relative(root, dir);
  let d = root;
  for (const seg of rel ? rel.split(sep) : []) {
    d = join(d, seg);
    const st = await lstatMaybe(d);
    if (st?.isDirectory()) continue;
    if (st?.isSymbolicLink()) { try { await unlink(d); } catch (err) { if (!isWin) throw err; await rmdir(d); } }
    await mkdir(d);
  }
  if (!pathInside(await realpath(root), await realpath(dir))) throw new Error(`refusing to save outside the run's folder: ${dir}`);
}

async function saveSkipped(t, pipelineId, p) {
  const src = inCopy(t, p);
  const dst = join(t.files.skipped, ...p.split('/'));
  let st; let target = null; let fh = null;
  try {
    const root = await insideCopy(t, p);
    if (!root) return outsideCopy(p);
    st = await lstatMaybe(src);
    if (!st) return null;
    if (st.isSymbolicLink()) target = await readlinkInside(src, root);
    else if (!(fh = await openRegular(src, st, { root }))) return copyChanged(p);
  } catch (err) { return err; }
  try {
    await realFoldersUnder(t.files.base ?? t.files.dir, dirname(dst));
    await rm(dst, { recursive: true, force: true });
    if (st.isSymbolicLink()) {
      if (isWin) { await rm(`${dst}.link`, { force: true }); await writeFile(`${dst}.link`, target, { encoding: 'utf8', flag: 'wx' }); }
      else await symlink(target, dst);
    } else {
      await copyHandle(fh, dst, { mode: isWin ? null : st.mode & 0o777 });
    }
  } finally { await fh?.close(); }
  recordArtifact(pipelineId, 'folder-skipped', `skipped/${p}`);
  return null;
}

export async function applyFolderChanges(target, { pipelineId, by = null } = {}) {
  const t = target;
  const { changes, manifest, copyRoot } = await guarded(t);
  const scan = await scanChanges(t.copyDir, manifest, { realRoot: t.realDir, exclude: changes.exclude ?? [], copyRoot });
  const { patch, truncated } = await buildChangesPatch({ realRoot: t.realDir, copyDir: t.copyDir, manifest, files: scan.files, copyRoot });
  const base = { ...changes, files: scan.files, counts: scan.counts, patchTruncated: truncated };
  await writeChangesFiles(t.files, base, patch);
  writeChangesRecord(pipelineId, { state: 'pending', counts: scan.counts }, { memberKey: t.memberKey });
  const lists = listsOf(scan.files);
  const skipped = await skippedFor(t, manifest, lists);
  const isSkipped = (p) => skipped.some((s) => s.path === p);
  const unreadable = new Set();

  for (const p of lists.delete) {
    if (isSkipped(p)) continue;
    const abs = real(t, p);
    try {
      if (await lstatMaybe(abs)) {
        // Why: Checked again right before the delete: an edit the person made since the plan would be lost.
        if (!(await matchesManifest(t, manifest, p))) { skipped.push({ path: p, reason: 'changed-in-folder' }); continue; }
        try { await withReadOnlyRetry(() => unlink(abs), abs); } catch (err) { skipped.push({ path: p, reason: 'failed', message: errText(err) }); continue; }
      }
    } catch { skipped.push({ path: p, reason: 'changed-in-folder' }); continue; }
    await pruneUp(t, p);
  }
  for (const [p, kind] of [...lists.update.map((x) => [x, 'update']), ...lists.add.map((x) => [x, 'add'])].sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
    if (isSkipped(p)) continue;
    await writeOne(t, manifest, p, kind, skipped, unreadable);
  }
  skipped.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  const addOrUpdate = new Set([...lists.add, ...lists.update]);
  for (const s of skipped) {
    if (!addOrUpdate.has(s.path) || unreadable.has(s.path)) continue;
    const err = await saveSkipped(t, pipelineId, s.path);
    if (err) { s.reason = 'failed'; s.message = errText(err); }
  }

  const all = new Set([...lists.add, ...lists.update, ...lists.delete]);
  const applied = all.size - new Set(skipped.map((s) => s.path)).size;
  const appliedAt = new Date().toISOString();
  await writeChangesFiles(t.files, { ...base, state: 'applied', appliedAt, applied, skipped }, patch);
  writeChangesRecord(pipelineId, { state: 'applied', appliedAt, applied, skipped }, { memberKey: t.memberKey });
  appendAuditById(pipelineId, `Applied ${applied} file(s) to \`${t.realDir}\`${byActor(by)}.${skipped.length ? ` Skipped ${skipped.length}.` : ''}`, { actor: by });
  return { applied, skipped };
}

export async function discardFolderChanges(target, { pipelineId, by = null } = {}) {
  const changes = await readChangesFile(target.files.changes);
  if (!changes) throw noChanges();
  if (changes.state === 'applied' || changes.state === 'discarded') throw settled(changes.state);
  const discardedAt = new Date().toISOString();
  await writeChangesJson(target.files, { ...changes, state: 'discarded', discardedAt });
  writeChangesRecord(pipelineId, { state: 'discarded', discardedAt }, { memberKey: target.memberKey });
  appendAuditById(pipelineId, `Discarded the run's changes${byActor(by)}; \`${target.realDir}\` was not touched.`, { actor: by });
  return { ok: true };
}

export async function releaseFolderCopy(pipelineId, pipelineDir) {
  const runRoot = join(worcaHome(), 'runs', pipelineId);
  // Why: With run.json gone, both calls below would make a new one and copy it over the run's own ledger.
  if (await readRunManifest(runRoot)) {
    await updateRunManifest(runRoot, { retain: null });
    await copyRunManifestTo(runRoot, pipelineDir);
  }
  const r = await releaseRunRoot(runRoot, { worcaHome: worcaHome(), pipelineId, pipelineDir });
  return { removed: r.removed, warnings: r.ok ? [] : [r.reason] };
}
