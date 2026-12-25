import { mkdir } from 'node:fs/promises';
import { join, basename, dirname, resolve, isAbsolute } from 'node:path';
import { randomBytes } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { projectKey as projectKeyOf, projectStorePath, canonicalProjectRoot, workspaceStorePath, isNoProjectKey, testCopyKeyOf } from '../store.mjs';
import { NO_PROJECT_NAME } from '../../shared/no-project.mjs';
import { writeFileAtomic } from '../fs-atomic.mjs';
import { copyRegularFile, readRegularBytes, readRegularText } from '../regular-file.mjs';
import { worcaHome } from '../home.mjs';
import { realOnDisk } from '../fs-scope.mjs';
import { listProjects } from '../project-registry.mjs';
import { claimRunDir, claimRunExtras, shareFailureReason } from '../agent-pool.mjs';
import { insertRunTags } from '../run-tags-store.mjs';
import { insertRunLabels } from '../run-labels-store.mjs';
import { planCopyName } from '../../shared/plan-input.mjs';
import { uniqueExtrasNames } from '../../shared/extras-names.mjs';
import { slugify } from '../../shared/slug.mjs';
import { proseHead } from '../ask/redact.mjs';
import { readStoreMeta, writeStoreMeta, findPipelineRowById } from './run-rows.mjs';
import { recordArtifact } from './artifact-index.mjs';
import { writeState } from './run-record.mjs';

export function today() {
  const d = new Date();
  const dd = String(d.getDate()).padStart(2, '0');
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const yy = String(d.getFullYear() % 100).padStart(2, '0');
  return `${dd}-${mm}-${yy}`;
}

export function artifactPaths(projectDir, workspaceKey, { projectKey } = {}) {
  const root = workspaceKey
    ? workspaceStorePath(workspaceKey)
    : projectStorePath(projectKey ?? projectKeyOf(projectDir));
  return {
    root,
    plans: join(root, 'plans'),
    reviews: join(root, 'reviews'),
    pipelines: join(root, 'pipelines'),
  };
}

async function ensureMeta(projectDir, _root, { projectKey, plain = false } = {}) {
  void _root;
  const key = projectKey ?? projectKeyOf(projectDir);
  if (isNoProjectKey(key)) {
    const have = readStoreMeta(key);
    if (have) return have;
    const meta = { key, path: join(worcaHome(), 'runs'), name: NO_PROJECT_NAME, firstSeenAt: new Date().toISOString() };
    try { writeStoreMeta(key, 'project', meta); } catch {}
    return meta;
  }
  const existing = readStoreMeta(key);
  if (existing) return existing;
  const canonical = plain ? (() => { const d = resolve(projectDir); try { return realpathSync(d); } catch { return d; } })() : canonicalProjectRoot(projectDir);
  // Why: The first write stays for good: Worca's test copy would be recorded as the project's folder.
  if (!plain && testCopyKeyOf(canonical)) return { key, path: canonical, name: basename(canonical), firstSeenAt: new Date().toISOString() };
  let name = basename(canonical) || 'project';
  try {
    const projects = await listProjects();
    const own = realOnDisk(canonical);
    const hit = projects.find((pr) => pr.key === key) ?? projects.find((pr) => realOnDisk(pr.path) === own);
    if (hit) name = hit.name;
  } catch {}
  const meta = { key, path: canonical, name, firstSeenAt: new Date().toISOString() };
  try { writeStoreMeta(key, 'project', meta); } catch {}
  return meta;
}

async function ensureWorkspaceMeta(primaryProjectDir, workspaceKey, opts = {}) {
  const existing = readStoreMeta(workspaceKey);
  if (existing) return existing;

  const members = Array.isArray(opts.projects) ? opts.projects.slice() : [];
  members.sort((a, b) => {
    const ka = a?.projectKey ?? '';
    const kb = b?.projectKey ?? '';
    return ka < kb ? -1 : ka > kb ? 1 : 0;
  });
  let name = typeof opts.workspaceName === 'string' && opts.workspaceName ? opts.workspaceName : '';
  if (!name) {
    try {
      const { readWorkspace } = await import('../workspaces.mjs');
      const ws = await readWorkspace(opts.workspaceId || workspaceKey);
      if (ws && ws.name) name = ws.name;
    } catch {}
  }
  if (!name) name = basename(canonicalProjectRoot(primaryProjectDir)) || 'workspace';

  const meta = {
    key: workspaceKey,
    id: opts.workspaceId || workspaceKey,
    name,
    projectKeys: members.map((m) => m.projectKey),
    projectPaths: members.map((m) => resolve(m.projectDir)),
    firstSeenAt: new Date().toISOString(),
  };
  try { writeStoreMeta(workspaceKey, 'workspace', meta); } catch {}
  return meta;
}

export async function ensureArtifactDirs(projectDir, workspaceKey, opts = {}) {
  const p = artifactPaths(projectDir, workspaceKey, { projectKey: opts.projectKey });
  await mkdir(p.plans, { recursive: true });
  await mkdir(p.reviews, { recursive: true });
  await mkdir(p.pipelines, { recursive: true });
  const meta = workspaceKey
    ? await ensureWorkspaceMeta(projectDir, workspaceKey, opts)
    : await ensureMeta(projectDir, p.root, { projectKey: opts.projectKey, plain: !!opts.workMode && opts.workMode !== 'git' });
  return { ...p, meta };
}

export function planPath(projectDir, baseName, version = 1, datePrefix, workspaceKey, { projectKey } = {}) {
  const { plans } = artifactPaths(projectDir, workspaceKey, { projectKey });
  const v = Number(version) > 1 ? `-v${Number(version)}` : '';
  const date = datePrefix || today();
  return join(plans, `${date}-${baseName}${v}.md`);
}

export function reviewPath(projectDir, baseName, datePrefix, kind = 'impl-review', workspaceKey, { projectKey } = {}) {
  const { reviews } = artifactPaths(projectDir, workspaceKey, { projectKey });
  const date = datePrefix || today();
  return join(reviews, `${date}-${baseName}-${kind}.md`);
}

function shortId() {
  return randomBytes(4).toString('hex');
}

export function newPipelineId() {
  for (;;) { const id = shortId(); if (!findPipelineRowById(id)) return id; }
}

function freezeDescription(text) {
  return typeof text === 'string' ? text : '';
}

function resolveAgainst(base, p) {
  return isAbsolute(p) ? p : resolve(base, p);
}

export function promptFileError(absPath, cause) {
  const err = new Error(`cannot read prompt file ${absPath}: ${cause?.message || cause}`);
  err.code = 'PROMPT_FILE_UNREADABLE';
  err.promptFile = absPath;
  err.cause = cause;
  return err;
}

export async function readPromptFile(projectDir, promptFile) {
  const abs = resolveAgainst(projectDir, promptFile);
  try {
    return await readRegularText(abs, { follow: true });
  } catch (cause) {
    throw promptFileError(abs, cause);
  }
}

async function resolvePromptText(projectDir, { prompt, precomputed, promptFile }) {
  const fileText = promptFile ? await readPromptFile(projectDir, promptFile) : '';
  if (typeof prompt === 'string' && prompt) return prompt;
  if (typeof precomputed === 'string' && precomputed) return precomputed;
  return fileText;
}

async function copyRunExtras(dir, projectDir, extras, planRef) {
  const copiedExtras = [];
  const extrasFailed = [];
  if (!Array.isArray(extras) || !extras.length) return { copiedExtras, extrasFailed };
  const extrasDir = join(dir, 'extras');
  await mkdir(extrasDir, { recursive: true });
  const share = () => {
    try {
      for (const f of claimRunExtras(extrasDir)) console.warn(`[artifacts] extras/${f.name} not shared with the agent: ${shareFailureReason(f.error)}`);
    } catch (err) { console.warn(`[artifacts] extras folder not shared with the agent: ${shareFailureReason(err)}`); }
  };
  share();
  const sources = extras.filter(Boolean).map((ex) => resolveAgainst(projectDir, ex));
  const copySrc = planRef ? sources.findLast((src) => basename(src) === planCopyName(planRef.sha256)) : null;
  const isPlanFile = (src) => !!copySrc && dirname(src) === dirname(copySrc);
  const otherNames = uniqueExtrasNames(sources.filter((src) => !isPlanFile(src)).map((src) => basename(src)),
    sources.filter(isPlanFile).map((src) => basename(src)));
  let nextOther = 0;
  for (const src of sources) {
    const name = isPlanFile(src) ? basename(src) : otherNames[nextOther++];
    try {
      await copyRegularFile(src, join(extrasDir, name), { follow: true, keepMode: true, exclusive: true });
      copiedExtras.push(join('extras', name));
    } catch (err) {
      extrasFailed.push({ path: src, code: String((err && (err.code || err.message)) || 'unknown') });
    }
  }
  if (copiedExtras.length) share();
  return { copiedExtras, extrasFailed };
}

function workspaceState({ workspaceKey, workspaceId, workspaceName, workspaceDescription, projects }) {
  const members = (Array.isArray(projects) ? projects.slice() : []).sort(
    (a, b) => {
      const ka = a?.projectKey ?? '';
      const kb = b?.projectKey ?? '';
      return ka < kb ? -1 : ka > kb ? 1 : 0;
    },
  );
  return {
    target: 'workspace',
    workspaceId: workspaceId || workspaceKey,
    workspaceKey,
    workspaceName,
    workspaceDescription,
    projectKeys: members.map((m) => m.projectKey),
    projects: members.map((m) => ({
      projectKey: m.projectKey,
      projectDir: resolve(m.projectDir),
      projectName: m.projectName ?? basename(resolve(m.projectDir)),
    })),
    checkpointRefs: {},
    branches: {},
  };
}

export async function createPipeline(projectDir, opts = {}) {
  const {
    prompt, promptFile, extras = [], title, isTest = false,
    promptText: precomputed = null, sourceType = null, sourceMeta = null,
    guardrailsId = null, startedBy = null, startedBySource = null, prWatchRunId = null, tags = [], labels = [], runSetup = null, prAuto = null, rerunOf = null, planRef = null,
    workspaceKey = null, workspaceId = null, workspaceName = null,
    workspaceDescription = '', projects = null,
  } = opts;
  if (opts.id != null) {
    if (!/^[0-9a-f]{8}$/.test(String(opts.id))) throw new Error('createPipeline: id must be 8 hex characters');
    if (findPipelineRowById(opts.id)) throw new Error(`createPipeline: pipeline id ${opts.id} is already taken`);
  }
  const paths = await ensureArtifactDirs(projectDir, workspaceKey || undefined, {
    workspaceId: workspaceId || workspaceKey,
    workspaceName,
    projects,
    projectKey: opts.projectKey,
    workMode: opts.workMode,
  });
  const key = opts.projectKey ?? projectKeyOf(projectDir);
  const projectName = (paths.meta && paths.meta.name) || basename(resolve(projectDir));

  const promptText = await resolvePromptText(projectDir, { prompt, precomputed, promptFile });

  const resolvedTitle =
    (title && String(title).trim()) ||
    firstMeaningfulLine(promptText) ||
    'orchestration';

  const id = opts.id ?? shortId();
  const slug = slugify(resolvedTitle).slice(0, 48) || 'pipeline';
  const dirName = `${today()}-${slug}-${id}`;
  const dir = join(paths.pipelines, dirName);
  await mkdir(dir, { recursive: true });
  // Why: Before anything is written: without it other people's agents could write this run's verdicts.
  claimRunDir(dir);

  const promptDest = join(dir, 'prompt.md');
  if (promptFile) {
    try {
      await writeFileAtomic(promptDest, await readRegularBytes(resolveAgainst(projectDir, promptFile), { follow: true }));
    } catch (cause) {
      throw promptFileError(resolveAgainst(projectDir, promptFile), cause);
    }
  } else {
    await writeFileAtomic(promptDest, promptText);
  }

  const { copiedExtras, extrasFailed } = await copyRunExtras(dir, projectDir, extras, planRef);

  const startedAt = new Date().toISOString();
  const state = {
    id,
    title: resolvedTitle,
    projectDir: resolve(projectDir),
    projectKey: key,
    projectName,
    status: 'created',
    phase: 'created',
    cycle: 0,
    startedAt,
    updatedAt: startedAt,
    prompt: promptText,
    artifacts: [],
    sourceType: sourceType || (sourceMeta ? 'plugin' : (promptFile ? 'markdown' : 'prompt')),
    sourceMeta: sourceMeta || null,
    guardrailsId: guardrailsId || null,
    startedBy: startedBy || null,
    startedBySource: startedBySource || null,
  };

  if (workspaceKey) {
    const frozenDescription = freezeDescription(workspaceDescription);
    Object.assign(state, workspaceState({ workspaceKey, workspaceId, workspaceDescription: frozenDescription, projects,
      workspaceName: workspaceName || (paths.meta && paths.meta.name) || '' }));
    await writeFileAtomic(join(dir, 'workspace-description.md'), frozenDescription);
  }

  // Why: The row must be there first: recordArtifact hides the database error, and the files are never listed.
  await writeState(dir, state, { prWatchRunId, runSetup, prAuto, isTest, rerunOf, planRef, extrasNames: [...new Set(copiedExtras.map((rel) => basename(rel)))] });
  insertRunTags(id, tags);
  insertRunLabels(id, labels);
  recordArtifact(id, 'prompt', 'prompt.md');
  if (workspaceKey) recordArtifact(id, 'workspace-description', 'workspace-description.md');
  const planCopy = planRef ? join('extras', planCopyName(planRef.sha256)) : null;
  for (const rel of copiedExtras) recordArtifact(id, rel === planCopy ? 'plan' : 'extra', rel);

  return { id, dir, promptText, planRef: planRef || null, extrasFailed };
}

function firstMeaningfulLine(text) {
  if (!text) return '';
  for (const line of String(text).split(/\r?\n/)) {
    const t = line.replace(/^#+\s*/, '').trim();
    if (t) return proseHead(t, 80);
  }
  return '';
}
