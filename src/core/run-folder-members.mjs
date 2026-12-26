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

function folderNameStatus(files) {
  return files.map((f) => ({ path: f.path, status: f.change === 'added' ? 'A' : f.change === 'deleted' ? 'D' : 'M' }));
}

export async function folderCopyIntact(host) {
  if (host.isWorkspace) {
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

export async function setupNoProjectRoot(host) {
  host.runRootMode = 'detached';
  host.state.runRootMode = 'detached';
  host.runRoot = join(worcaHome(), 'runs', host.pipeline.id);
  const work = join(host.runRoot, WORK_DIR_NAME);
  await mkdir(host.runRoot, { recursive: true });
  // Why: Claim it while it is empty: only what is made in it afterwards gets the group the run's agent can write with.
  claimRunDir(host.runRoot);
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

export async function setupFolderRunRoot(host, { replay = false } = {}) {
  host._setupStage('Copying the folder');
  const warns = [];
  host.state.branches = host.state.branches || {};
  if (runRootMode() === 'legacy') host._log('worktree', 'info', 'folder run: the copy lives in the run root (run-root mode legacy ignored)');
  host.runRootMode = 'detached';
  host.state.runRootMode = 'detached';
  host.runRoot = join(worcaHome(), 'runs', host.pipeline.id);
  await mkdir(host.runRoot, { recursive: true });
  claimRunDir(host.runRoot);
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
  host.runCwd = host.isWorkspace ? host.runRoot : copyDir;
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

export function refreshFolderChanges(host, key, files) {
  if (host._isWorkspaceScan()) return Promise.resolve(null);
  const run = async () => {
    try {
      const copyDir = host.workDirs.get(key) || null;
      const manifest = await readFolderManifest(files.manifest);
      const realDir = host._folderRealDir(key);
      if (!manifest || !copyDir || !realDir || !existsSync(copyDir)) return null;
      const copyRoot = await folderCopyRoot(copyDir, { pipelineId: host.pipeline.id, key });
      if (!copyRoot) throw new Error(`the copy is not the run's own folder: ${copyDir}`);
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
  // Why: Scans take turns: of two at once, the older one could write its list of changes last.
  const p = (host._folderTail || Promise.resolve()).then(run, run);
  host._folderTail = p.catch(() => {});
  return p;
}

export async function finalizeFolderMember(host, key, files, { stage = false } = {}) {
  if (host._isWorkspaceScan()) return null;
  void stage;
  const r = await host._refreshFolderChanges(key, files);
  if (!r) return null;
  const settled = ENDED_SET.has(host.state.status);
  const state = !settled || r.files.length ? 'pending' : 'discarded';
  if (state !== 'pending') await host._settleFolderState(key, files, state);
  return r;
}

export async function settleFolderState(host, key, files, state) {
  const rec = host._folderRecord(key) || {};
  host._setFolderRecord(key, { changes: { ...(rec.changes || {}), state } });
  const cur = await readChangesFile(files.changes);
  if (cur) await writeChangesJson(files, { ...cur, state });
}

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

export async function warnUnlistedCopies(host) {
  if (host._isWorkspaceScan()) return;
  for (const { projectKey: key } of host.members) {
    const rec = host._memberWorkMode(key) === 'folder' ? host._folderRecord(key) : null;
    if (rec?.copyDir && !rec.changes && existsSync(rec.copyDir)) await host._recordRunWarning(`changes could not be listed; the copy is kept at ${rec.copyDir}`);
  }
}

export async function teardownFolderMember(host, key) {
  const files = host._folderFilesFor(key);
  const rec = host._folderRecord(key) || {};
  const copyDir = rec.copyDir || host.workDirs.get(key) || null;
  const pipelineDir = host.pipeline?.dir || null;
  let unopened = null;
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
  // Why: mayBeThere, not existsSync: on a disk error the copy and the run's changes in it would be removed.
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
