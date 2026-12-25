// src/core/run-folder-members.mjs — a live run over folders that are not git checkouts: the copy each Folder member works
// in, the scan of what changed there, its results and what becomes of the copy at the end. A run with no project works in
// a plain folder of the run root, which is made here too.
//
// Each function is a method of the run harness (`host`), which keeps the state and one line per method; they call each
// other through it, so a method replaced on a harness is the one that runs.
import { join, resolve, sep, relative } from 'node:path';
import { existsSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { appendAudit, readPipelineExtras } from './runs/run-record.mjs';
import { recordArtifact } from './runs/artifact-index.mjs';
import { mayBeThere, removeFolderTree } from './real-folder.mjs';
import { gitPathOf } from './mount-folder.mjs';
import { assembleResults, persistResults, buildPerProject, rollupSummary } from './results.mjs';
import { WORK_DIR_NAME, NO_PROJECT_KEY } from '../shared/no-project.mjs';
import { worcaHome } from './projects.mjs';
import {
  folderCopyRoot, copyFolder, writeFolderManifest, sizeLabel, readFolderManifest, manifestHas, scanChanges,
  buildChangesPatch, writeChangesFiles, readChangesFile, writeChangesJson,
} from './folder-copy.mjs';
import { runRootMode } from './settings.mjs';
import { writeRunManifest } from './run-manifest.mjs';
import { mountLinksOf } from './run-git-setup.mjs';
import { claimRunDir } from './agent-pool.mjs';
import { ENDED_SET } from '../shared/run-status.mjs';

/** P1a's A/M/D mapping of a folder scan's files into git name-status rows (assembleResults input). */
function folderNameStatus(files) {
  return files.map((f) => ({ path: f.path, status: f.change === 'added' ? 'A' : f.change === 'deleted' ? 'D' : 'M' }));
}

/** A Folder run's cwd is still the run's own copy (folderCopyRoot): never a link the agent swapped in at its path. */
export async function folderCopyIntact(host) {
  if (host.isWorkspace) {
    // P5: a workspace works at the run root; each Folder member's copy must still be the run's own folder. The first
    // copy that is not is kept on `_badFolderCopy`, so the pause names it (the run root names no member).
    host._badFolderCopy = null;
    for (const m of host.members) {
      if (host._memberWorkMode(m.projectKey) !== 'folder') continue;
      const dir = host.workDirs.get(m.projectKey);
      if (dir && !(await folderCopyRoot(dir, { pipelineId: host.pipeline?.id, key: m.projectKey }))) { host._badFolderCopy = dir; return false; }
    }
    return true;
  }
  const key = host.members[0]?.projectKey;
  return !!(host.runCwd && key && (await folderCopyRoot(host.runCwd, { pipelineId: host.pipeline?.id, key })));
}

/** P3: the 'none' arm of _setupRunRoot — the run works in <runRoot>/work; no git, no copy. */
export async function setupNoProjectRoot(host) {
  host.runRootMode = 'detached';
  host.state.runRootMode = 'detached';
  host.runRoot = join(worcaHome(), 'runs', host.pipeline.id);
  const work = join(host.runRoot, WORK_DIR_NAME);
  await mkdir(host.runRoot, { recursive: true });
  claimRunDir(host.runRoot);                            // G19: this run's owner's agent only
  await mkdir(work, { recursive: true });
  host.workDirs.set(NO_PROJECT_KEY, work);
  host.workDir = work;
  host.runCwd = work;
  host.branchInfo = null;
  host.state.branch = { workMode: 'none', runRootMode: 'detached' };
  await writeRunManifest(host.runRoot, { pipelineId: host.pipeline.id, runRootMode: 'detached', isWorkspace: false, workMode: 'none', members: [] });
  await appendAudit(host.pipeline.dir, `Working folder: \`${work}\` (no project).`);
  await host._persist();
  host._emit('state', host.getState());
}

/** The folder arm of _setupRunRoot: copy each folder member into <runRoot>/repos/<key>. */
export async function setupFolderRunRoot(host, { replay = false } = {}) {
  host._setupStage('Copying the folder');
  const warns = [];
  host.state.branches = host.state.branches || {};
  if (runRootMode() === 'legacy') host._log('worktree', 'info', 'folder run: the copy lives in the run root (run-root mode legacy ignored)');
  host.runRootMode = 'detached';
  host.state.runRootMode = 'detached';
  host.runRoot = join(worcaHome(), 'runs', host.pipeline.id);
  await mkdir(host.runRoot, { recursive: true });
  claimRunDir(host.runRoot);                            // G19: this run's owner's agent only
  for (const m of host.members) {
    if (host._memberWorkMode(m.projectKey) !== 'folder') continue;
    const copyDir = join(host.runRoot, 'repos', m.projectKey);
    const record = await host._setupFolderMember(m, { copyDir, files: host._folderFilesFor(m.projectKey), replay, onWarn: (w) => warns.push(w) });
    host.workDirs.set(m.projectKey, copyDir);
    host._setFolderRecord(m.projectKey, record);
  }
  const primary = host.members[0];
  const copyDir = host.workDirs.get(primary.projectKey);
  host.workDir = copyDir;
  host.runCwd = host.isWorkspace ? host.runRoot : copyDir;   // P5: a workspace works at the neutral run root
  host.branchInfo = null;
  await writeRunManifest(host.runRoot, {
    pipelineId: host.pipeline.id,
    runRootMode: 'detached',
    workMode: 'folder',
    isWorkspace: host.isWorkspace,
    members: host.members.map((m) => ({ projectKey: m.projectKey, projectName: m.projectName, projectDir: resolve(m.projectDir), copyDir: host.workDirs.get(m.projectKey), workMode: 'folder' })),
  });
  for (const w of warns) await host._recordRunWarning(w);
  await host._persist();
  host._emit('state', host.getState());
}

/** Copy one folder member (or keep a replayed copy). A throw is a setup failure (pauses like createWorktree). */
export async function setupFolderMember(host, m, { copyDir, files, replay = false, onWarn = () => {} } = {}) {
  const realDir = resolve(m.projectDir);
  if (replay && existsSync(copyDir) && existsSync(files.manifest)) {
    host._log('orchestrator', 'info', `setup replay: ${m.projectKey} keeps its copy ${copyDir}`);
    const prev = host._folderRecord(m.projectKey) || {};
    return { workMode: 'folder', runRootMode: 'detached', copyDir, realDir, ...(prev.copied ? { copied: prev.copied } : {}), ...(prev.mountLinks ? { mountLinks: prev.mountLinks } : {}) };
  }
  await removeFolderTree(join(worcaHome(), 'runs'), copyDir);
  const { manifest, files: n, bytes } = await copyFolder(realDir, copyDir, { signal: host.abort.signal, onWarn });
  await writeFolderManifest(files, manifest);
  await appendAudit(host.pipeline.dir, `Folder copied: \`${realDir}\` → \`${copyDir}\` (${n} files, ${sizeLabel(bytes)}).`);
  return { workMode: 'folder', runRootMode: 'detached', copyDir, realDir, copied: { files: n, bytes }, ...await mountLinksOf(copyDir, realDir) };
}

/** Scan the copy, write changes.json + changes.patch, index them. Serialized; never throws. */
export function refreshFolderChanges(host, key, files) {
  if (host._isWorkspaceScan()) return Promise.resolve(null);   // P5 (S51): a read-only scan writes no Changes
  const run = async () => {
    try {
      const copyDir = host.workDirs.get(key) || null;            // only an attached copy (setup / _reattachCheckouts)
      const manifest = await readFolderManifest(files.manifest);
      // The real folder comes from the member record (DB-backed), never from the manifest's `root`: the pipeline dir is
      // agent-writable under hosted isolation, and later agents read changes.patch.
      const realDir = host._folderRealDir(key);
      if (!manifest || !copyDir || !realDir || !existsSync(copyDir)) return null;
      // The copy root from trusted parts (worca home + run id + key), never its own realpath: an agent that swapped its
      // cwd for a link would otherwise make the link's target the root, and its files would land in changes.patch.
      const copyRoot = await folderCopyRoot(copyDir, { pipelineId: host.pipeline.id, key });
      if (!copyRoot) throw new Error(`the copy is not the run's own folder: ${copyDir}`);
      // An absent engineConfig path counts as worca's (cursorOwns), so it is excluded only when the folder never shipped
      // it: an agent's delete of the folder's own .cursor file stays a change.
      const exclude = host._injectedFor(key, copyDir)
        .filter((e) => e?.kind !== 'engineConfig' || existsSync(join(copyDir, e.path)) || !manifestHas(manifest, String(e.path).split(sep).join('/')))
        .map((e) => String(gitPathOf(copyDir, e.path) ?? e.path).split(sep).join('/'));
      const scan = await scanChanges(copyDir, manifest, { realRoot: realDir, exclude, copyRoot });
      const { patch, numstat, truncated } = await buildChangesPatch({ realRoot: realDir, copyDir, manifest, files: scan.files, copyRoot });
      await writeChangesFiles(files, { version: 1, root: realDir, state: 'pending', files: scan.files, counts: scan.counts, patchTruncated: truncated, exclude }, patch);
      host._folderIndexed ??= new Set();
      if (!host._folderIndexed.has(files.changes)) {
        recordArtifact(host.pipeline.id, 'changes', relative(host.pipeline.dir, files.changes).split(sep).join('/'));
        recordArtifact(host.pipeline.id, 'changes-patch', relative(host.pipeline.dir, files.patch).split(sep).join('/'));
        host._folderIndexed.add(files.changes);
      }
      host._setFolderRecord(key, { changes: { state: 'pending', counts: scan.counts } });
      return { files: scan.files, counts: scan.counts, numstat };
    } catch (err) {
      host._log('worktree', 'warn', `changes scan failed: ${err?.message || err}`);
      return null;
    }
  };
  const p = (host._folderTail || Promise.resolve()).then(run, run);
  host._folderTail = p.catch(() => {});
  return p;
}

/** The refresh, then the settle rule (P1b S7): a settled run that changed nothing releases its copy. */
export async function finalizeFolderMember(host, key, files, { stage = false } = {}) {
  if (host._isWorkspaceScan()) return null;                    // P5 (S51): a read-only scan writes no Changes
  void stage;
  const r = await host._refreshFolderChanges(key, files);
  if (!r) return null;
  const settled = ENDED_SET.has(host.state.status);
  const state = !settled || r.files.length ? 'pending' : 'discarded';
  if (state !== 'pending') await host._settleFolderState(key, files, state);
  return r;
}

/** Write a settled state into the member record and changes.json. */
export async function settleFolderState(host, key, files, state) {
  const rec = host._folderRecord(key) || {};
  host._setFolderRecord(key, { changes: { ...(rec.changes || {}), state } });
  const cur = await readChangesFile(files.changes);
  if (cur) await writeChangesJson(files, { ...cur, state });
}

/** The folder arm of _buildResults (single project): results.json from the copy's changes. */
export async function buildFolderResults(host, { stage = false } = {}) {
  if (host.isWorkspace) return host._buildFolderWorkspaceResults({ stage });
  const key = host.members[0].projectKey;
  const files = host._folderFilesFor(key);
  const reviews = readPipelineExtras(host.pipeline.id).reviews || [];
  const r = await host._finalizeFolderMember(key, files, { stage });
  if (!r) return;
  if (r.files.length || !stage) {
    const results = assembleResults({ nameStatus: folderNameStatus(r.files), numstat: r.numstat, reviews });
    const memory = host.memorySummary();
    if (memory) results.memory = memory;
    await persistResults(host.pipeline.dir, results);
  }
  await host._persist();
}

/** P5: every Folder member's finalized changes as results entries ({ projectKey, results }), in member order. */
export async function folderMemberResults(host, { stage = false, reviews = [] } = {}) {
  const out = [];
  for (const m of host.members) {
    if (host._memberWorkMode(m.projectKey) !== 'folder') continue;
    const r = await host._finalizeFolderMember(m.projectKey, host._folderFilesFor(m.projectKey), { stage });
    if (!r) continue;
    out.push({ projectKey: m.projectKey, listed: r.files.length > 0, results: assembleResults({ nameStatus: folderNameStatus(r.files), numstat: r.numstat, reviews }) });
  }
  return out;
}

/** P5: the all-Folder workspace arm of _buildFolderResults — the workspace results shape (perProject + rollup). */
export async function buildFolderWorkspaceResults(host, { stage = false } = {}) {
  const reviews = readPipelineExtras(host.pipeline.id).reviews || [];
  const members = await host._folderMemberResults({ stage, reviews });
  const lost = await host._savedPartsOfLost();
  if (!members.length && !lost.length) return;
  if (members.some((x) => x.listed) || lost.length || !stage) {
    const perProject = buildPerProject([...members, ...lost]);
    const memory = host.memorySummary();
    const results = { summary: rollupSummary(perProject), perProject, ...(memory ? { memory } : {}) };
    await persistResults(host.pipeline.dir, results);
  }
  await host._persist();
}

/** An end that never got its copies back tears nothing down, and each copy stays (run-state.mjs folderApplyRetainFor).
 *  Nothing can list its changes any more, so the run says where it is. */
export async function warnUnlistedCopies(host) {
  if (host._isWorkspaceScan()) return;
  for (const { projectKey: key } of host.members) {
    const rec = host._memberWorkMode(key) === 'folder' ? host._folderRecord(key) : null;
    if (rec?.copyDir && !rec.changes && existsSync(rec.copyDir)) await host._recordRunWarning(`changes could not be listed; the copy is kept at ${rec.copyDir}`);
  }
}

/** The folder arm of _teardownRunRoot: rescue + remove worca's mounts, keep a pending copy. */
export async function teardownFolderMember(host, key) {
  const files = host._folderFilesFor(key);
  const rec = host._folderRecord(key) || {};
  const copyDir = rec.copyDir || host.workDirs.get(key) || null;
  const pipelineDir = host.pipeline?.dir || null;
  // Only the run's own folder counts as the copy: a link swapped in at its path (or above) is never rescued from,
  // cleaned, scanned or kept — the run ends as if the copy were gone.
  let unopened = null;                                        // why nobody could look at it: it is there, with the run's changes in it
  const own = !!copyDir && !!(await folderCopyRoot(copyDir, { pipelineId: host.pipeline?.id, key }).catch((err) => { unopened = err.message; }));
  const exists = own || !!unopened;
  if (!exists && copyDir && existsSync(copyDir)) await host._recordRunWarning(`the copy at ${copyDir} is not the run's own folder; its changes were not kept`);
  if (own) unopened = await host._rescueMounts(key, copyDir);
  if (unopened) await host._recordRunWarning(`worca's own files were left in the run's copy: ${unopened}`);
  else if (exists) {
    await host._removeMounts(key, copyDir);
    if (!host._folderRecord(key)?.changes) await host._finalizeFolderMember(key, files, { stage: true });
  }
  const now = host._folderRecord(key) || {};
  // Kept unless settled: a copy whose changes were never listed (every scan failed, or a teardown before the copy
  // was re-attached) stays under folder-apply; only discarded / applied, or no manifest (setup never finished), lets go.
  // P5 (S51): a read-only scan writes no Changes and keeps no copy — never pending, so the run root goes with rmGuarded.
  const pending = !host._isWorkspaceScan() && exists && mayBeThere(files.manifest) && now.changes?.state !== 'discarded' && now.changes?.state !== 'applied';
  if (pending && !now.changes) await host._recordRunWarning(`changes could not be listed; the copy is kept at ${copyDir}`);
  if (!exists && now.changes?.state === 'pending') await host._settleFolderState(key, files, 'discarded');
  if (pending && now.changes && pipelineDir) {
    const c = now.changes.counts || {};
    const n = (c.added | 0) + (c.modified | 0) + (c.deleted | 0);
    await appendAudit(pipelineDir, `${n} changed file(s) kept on the copy until Apply to folder or Discard.`);
  }
  host.workDirs.delete(key);
  return { pending, copyDir };
}
