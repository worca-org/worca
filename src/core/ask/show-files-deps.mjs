import { listProjects } from '../projects.mjs';
import { runDirForRow } from '../runs/run-rows.mjs';
import { resolveIndexedArtifactFileForRow } from '../runs/artifact-index.mjs';
import { terminalTargets } from '../terminal/context.mjs';
import { addAttachment, getAttachment, attachmentPath, listAttachments, threadFolder, getThread, attachmentSourcePath, attachmentSourceOrigin } from './store.mjs';
import { worktreesDir } from './worktrees.mjs';
import { redactAskText } from './redact.mjs';
import { ASK_LIMITS } from './limits.mjs';
import { showFiles, revealTargetOf } from './show-files.mjs';

const projectPath = async (key) => (await listProjects()).find((p) => p.key === key)?.path || null;

export function defaultShowFilesDeps({ threadId, platform = process.platform } = {}) {
  if (typeof threadId !== 'string' || !threadId) return {};
  const deps = {
    platform,
    limits: ASK_LIMITS.showFiles,
    redact: redactAskText,
    outDir: () => threadFolder(threadId, 'out'),
    worktreesDir: () => { try { return worktreesDir(threadId); } catch { return null; } },
    pinnedProjectDir: async () => {
      let c = null;
      try { c = getThread(threadId)?.context ?? null; } catch { return null; }
      return c && c.pinned === true && typeof c.projectKey === 'string' && c.projectKey ? projectPath(c.projectKey) : null;
    },
    projectDir: projectPath,
    runDirsOf: async (row) => [{ dir: await runDirForRow(row) },
      ...terminalTargets(row).members.map((m) => ({ dir: m.cwd, projectKey: m.projectKey }))].filter((d) => d.dir),
    artifactFileOf: async (row, rel) => {
      const hit = await resolveIndexedArtifactFileForRow(row, rel);
      return hit ? { file: hit.file, base: hit.base } : null;
    },
    listAttachments: () => listAttachments(threadId),
    getAttachment: (id) => getAttachment(threadId, id),
    attachmentPath: (id) => attachmentPath(threadId, id),
    addAttachment: (body) => addAttachment(threadId, null, body),
  };
  return { showFiles: { show: (req) => showFiles(req, deps) } };
}

export async function revealTargetFor(threadId, attId, { platform = process.platform } = {}) {
  const path = attachmentSourcePath(threadId, attId);
  if (!path) return null;
  return revealTargetOf({ path, origin: attachmentSourceOrigin(threadId, attId) }, { projectDir: projectPath, platform });
}
