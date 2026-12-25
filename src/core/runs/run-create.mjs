// src/core/runs/run-create.mjs — where a project's plans, reviews and runs live, and how a new run gets its folder and row.
//
// All paths returned are absolute and rooted in the EXTERNAL store at
// <worcaHome>/store/<projectKey>/ (see store.mjs) — NOT inside the project
// working tree. This keeps history machine-wide and out of git. Pipelines are
// self-describing: each run dir holds the prompt + any extra files; the audit
// timeline and machine state live in the DB (pipeline_events + the pipelines row),
// which is the authoritative store (no more pipeline.md / state.json on disk).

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

/**
 * Current date as "DD-MM-YY" using the runtime system clock.
 * @returns {string}
 */
export function today() {
  const d = new Date();
  const dd = String(d.getDate()).padStart(2, '0');
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const yy = String(d.getFullYear() % 100).padStart(2, '0');
  return `${dd}-${mm}-${yy}`;
}

/**
 * Absolute artifact directory paths in the external store for `projectDir`,
 * i.e. <worcaHome>/store/<projectKey(projectDir)>/{plans,reviews,pipelines}.
 * Every reader/writer (plans, reviews, pipeline history) routes through here, so
 * redirecting this one function moves all three out of the working tree at once.
 * When `workspaceKey` is given, the root is the workspace store namespace
 * (<worcaHome>/store/workspaces/<workspaceKey>) instead of the per-project key
 * dir. Single-project callers (no second arg) are byte-identical.
 * @param {string} projectDir
 * @param {string} [workspaceKey] when set, routes to the workspace store
 * @returns {{root:string, plans:string, reviews:string, pipelines:string}}
 */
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

/**
 * Read or create the per-project meta (now a store_meta row, was meta.json).
 * Returns the meta object either way. Never throws: a failed write still returns
 * the computed meta so callers (createPipeline) get a project name without
 * re-reading. `firstSeenAt` is preserved across re-runs because an existing row
 * short-circuits. `_root` is retained for signature stability (now unused).
 */
async function ensureMeta(projectDir, _root, { projectKey, plain = false } = {}) {
  void _root;
  const key = projectKey ?? projectKeyOf(projectDir);
  if (isNoProjectKey(key)) {                           // P3: never canonicalProjectRoot (no git) for the reserved key
    const have = readStoreMeta(key);
    if (have) return have;
    const meta = { key, path: join(worcaHome(), 'runs'), name: NO_PROJECT_NAME, firstSeenAt: new Date().toISOString() };
    try { writeStoreMeta(key, 'project', meta); } catch { /* never block a run */ }
    return meta;
  }
  const existing = readStoreMeta(key);
  if (existing) return existing;                       // firstSeenAt preserved
  // P1 (v8): a non-git run's folder is its own root — never an enclosing repo's (a parent git-inited after registration)
  const canonical = plain ? (() => { const d = resolve(projectDir); try { return realpathSync(d); } catch { return d; } })() : canonicalProjectRoot(projectDir);
  // Workflow tests 3a (D52): Worca's copy of a project is never written as the project's meta. The first write wins
  // (firstSeenAt), so a project that never ran would otherwise keep the copy as its path for good.
  if (!plain && testCopyKeyOf(canonical)) return { key, path: canonical, name: basename(canonical), firstSeenAt: new Date().toISOString() };
  let name = basename(canonical) || 'project';
  try {
    const projects = await listProjects();
    const own = realOnDisk(canonical);
    const hit = projects.find((pr) => pr.key === key) ?? projects.find((pr) => realOnDisk(pr.path) === own);
    if (hit) name = hit.name;
  } catch { /* registry optional */ }
  const meta = { key, path: canonical, name, firstSeenAt: new Date().toISOString() };
  try { writeStoreMeta(key, 'project', meta); } catch { /* never block a run */ }
  return meta;
}

/**
 * Workspace variant of ensureMeta. Persists the §5.2 workspace meta shape
 * ({key,id,name,projectKeys,projectPaths,firstSeenAt}) to a store_meta row —
 * distinct from the project shape. Name resolution prefers the registry
 * (readWorkspace(workspaceId).name) and falls back to the primary canonical root
 * basename. Never throws, never blocks a run. `projectKeys`/`projectPaths` are
 * index-aligned and sorted by projectKey ascending.
 */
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
    } catch { /* registry optional */ }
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
  try { writeStoreMeta(workspaceKey, 'workspace', meta); } catch { /* never block a run */ }
  return meta;
}

/**
 * Ensure the artifact directories (plans/reviews/pipelines) + meta.json exist.
 * When `workspaceKey` is set, routes to the workspace store and writes the
 * workspace meta shape; `opts` carries {workspaceId, workspaceName, projects}.
 * Single-project callers (no second arg) are byte-identical.
 */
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

/**
 * Path for a plan markdown file.
 * version 1 => <DD-MM-YY-baseName>.md ; version N>1 => <...>-vN.md
 *
 * The date prefix is stamped at call time by default. Long-running pipelines
 * that cross midnight would otherwise give v1 one date and v2/v3 the next day's
 * date, breaking the shared-base linkage. The orchestrator therefore captures
 * the prefix once at run start and passes it as `datePrefix` so every -vN
 * version shares the v1 prefix.
 * @param {string} projectDir
 * @param {string} baseName already-slugified base (date is prefixed here)
 * @param {number} [version=1]
 * @param {string} [datePrefix] fixed DD-MM-YY prefix (defaults to today())
 * @param {string} [workspaceKey] when set, routes to the workspace store
 * @returns {string}
 */
export function planPath(projectDir, baseName, version = 1, datePrefix, workspaceKey, { projectKey } = {}) {
  const { plans } = artifactPaths(projectDir, workspaceKey, { projectKey });
  const v = Number(version) > 1 ? `-v${Number(version)}` : '';
  const date = datePrefix || today();
  return join(plans, `${date}-${baseName}${v}.md`);
}

/**
 * Path for an implementation review markdown file.
 * @param {string} projectDir
 * @param {string} baseName
 * @param {string} [datePrefix] fixed DD-MM-YY prefix (defaults to today())
 * @param {string} [kind='impl-review']
 * @param {string} [workspaceKey] when set, routes to the workspace store
 * @returns {string}
 */
export function reviewPath(projectDir, baseName, datePrefix, kind = 'impl-review', workspaceKey, { projectKey } = {}) {
  const { reviews } = artifactPaths(projectDir, workspaceKey, { projectKey });
  const date = datePrefix || today();
  return join(reviews, `${date}-${baseName}-${kind}.md`);
}

/** Short random id (8 hex chars) used to make pipeline dirs unique. */
function shortId() {
  return randomBytes(4).toString('hex');
}

/** P3-D2: a fresh pipeline id (8 hex) no row holds yet, minted by the server before the harness exists. */
export function newPipelineId() {
  for (;;) { const id = shortId(); if (!findPipelineRowById(id)) return id; }
}

/**
 * Freeze a workspace description into a run: take a VERBATIM snapshot of the text so
 * later registry edits never retroactively alter a started run. No length cap — a scan's
 * description is held to its line budget by the render card (scanDescriptionBudget); a hand edit
 * has no cap. Non-strings become ''.
 * @param {string} text
 * @returns {string}
 */
function freezeDescription(text) {
  return typeof text === 'string' ? text : '';
}

/**
 * Resolve a possibly-relative path against a base directory.
 */
function resolveAgainst(base, p) {
  return isAbsolute(p) ? p : resolve(base, p);
}

/**
 * The ONE typed error every prompt-file reader throws. Carried by `code` so the
 * CLI can fail() on it and ui/server.mjs can answer 400 instead of letting it
 * surface as an anonymous mid-run error event.
 * @param {string} absPath  the resolved path the caller named
 * @param {unknown} cause
 */
export function promptFileError(absPath, cause) {
  const err = new Error(`cannot read prompt file ${absPath}: ${cause?.message || cause}`);
  err.code = 'PROMPT_FILE_UNREADABLE';
  err.promptFile = absPath;
  err.cause = cause;
  return err;
}

/**
 * Read a NAMED prompt file, resolved against `projectDir` exactly as createPipeline
 * does. Never degrades: a file the caller named but we cannot read is an ERROR, not
 * an empty prompt. The old bare `catch { promptText = '' }` ran a whole pipeline on
 * an empty task and exited 0 — in real mode spending tokens and cutting a worktree
 * + feature branch for nothing. The empty-string fallback is only meaningful when
 * NO file was named.
 * @param {string} projectDir
 * @param {string} promptFile  absolute, or relative to projectDir
 * @returns {Promise<string>}
 * @throws {Error & {code:'PROMPT_FILE_UNREADABLE'}}
 */
export async function readPromptFile(projectDir, promptFile) {
  const abs = resolveAgainst(projectDir, promptFile);
  try {
    return await readRegularText(abs, { follow: true });
  } catch (cause) {
    throw promptFileError(abs, cause);
  }
}

/**
 * Create a new pipeline directory and seed it with the prompt, extras and an audit
 * header (pipeline.md). The structured run state is INSERTed as a pipelines row
 * (Task 3.3/3.5) — there is no state.json. The prompt (and workspace-description /
 * extras) markdown is indexed in the artifacts table.
 *
 * When `opts.workspaceKey` is set the pipeline is written to the WORKSPACE store
 * (store/workspaces/<key>/), the pipelines row carries the §5.2 workspace superset
 * (collapsed into workspace_meta)
 * (target:'workspace', workspaceId/Key/Name, frozen workspaceDescription, sorted
 * projectKeys, projects[], empty checkpointRefs/branches), and a frozen
 * workspace-description.md snapshot is written into the pipeline dir. The frozen
 * description is frozen verbatim (cap-on-freeze snapshot, no length cap; the editable registry
 * copy is untouched). `projectDir` is the PRIMARY member (projects[0] after sort).
 * Absent the workspace opts the single-project path is byte-identical.
 *
 * @param {string} projectDir   single-project dir, or the workspace primary dir
 * @param {object} opts
 * @param {string} [opts.prompt]      inline prompt text
 * @param {string} [opts.promptFile]  path to a markdown file to use as the prompt
 * @param {string} [opts.promptText]  precomputed prompt body (sources.mjs seam);
 *                                    used when inline `prompt` is absent/empty
 * @param {string} [opts.sourceType]  'prompt' | 'markdown' | 'plugin' (defaults derived)
 * @param {object} [opts.sourceMeta]  { plugin, sourceId, taskId, url, title } | null
 * @param {string} [opts.guardrailsId] the run's selected guardrail set id (per-run)
 * @param {string|null} [opts.runSetup] JSON of the run's setup (pipelines.run_setup, v62); never on the state object
 * @param {object|null} [opts.prAuto] the run's PR-when-done decision (pipelines.pr_auto, v86); same rule as runSetup
 * @param {string|null} [opts.rerunOf] the id of the run this one was copied from (pipelines.rerun_of); same rule as runSetup
 * @param {object|null} [opts.planRef] the plan the run was given (pipelines.plan_ref, plan 03 C4: PlanRef); its copy, the
 *   extra named planCopyName(planRef.sha256), is indexed as kind `plan` in place of `extra`
 * @param {string[]} [opts.extras]    paths to extra files copied into dir/extras
 * @param {string} [opts.title]       human title (defaults to derived text)
 * @param {string} [opts.workspaceKey]   opt-in: route to the workspace store
 * @param {string} [opts.workspaceId]    == workspaceKey
 * @param {string} [opts.workspaceName]
 * @param {string} [opts.workspaceDescription]  frozen verbatim (no cap)
 * @param {Array<{projectKey,projectDir,projectName}>} [opts.projects]  sorted members
 * @returns {Promise<{id:string, dir:string, promptText:string, planRef:object|null}>}
 */
export async function createPipeline(projectDir, opts = {}) {
  const {
    prompt, promptFile, extras = [], title, isTest = false,
    promptText: precomputedPromptText = null, sourceType = null, sourceMeta = null,
    guardrailsId = null, startedBy = null, startedBySource = null, prWatchRunId = null, tags = [], labels = [], runSetup = null, prAuto = null, rerunOf = null, planRef = null,
    workspaceKey = null, workspaceId = null, workspaceName = null,
    workspaceDescription = '', projects = null,
  } = opts;
  if (opts.id != null) {   // P3-D2: a caller-minted id — both checks run before any dir or row exists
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

  // Resolve the prompt text. Precedence: inline `prompt` (legacy callers) >
  // precomputed `promptText` (the sources.mjs seam) > `promptFile` read (direct
  // CLI/test callers that pass only a path — kept so pre-seam callers behave
  // byte-identically; the seam passes both promptText AND promptFile so the
  // verbatim copy below is unchanged).
  let promptText = typeof prompt === 'string' ? prompt : '';
  if (!promptText && typeof precomputedPromptText === 'string') promptText = precomputedPromptText;
  // A NAMED prompt file must be readable, and it is checked BEFORE anything is
  // created (no dir, no row). It is checked even when an inline prompt or a
  // precomputed body already won the text, because the file is still copied
  // verbatim into prompt.md below — the old bare catch there silently substituted
  // the inline text for the file the caller named.
  if (promptFile) {
    const fileText = await readPromptFile(projectDir, promptFile);
    if (!promptText) promptText = fileText;
  }

  const resolvedTitle =
    (title && String(title).trim()) ||
    firstMeaningfulLine(promptText) ||
    'orchestration';

  const id = opts.id ?? shortId();
  const slug = slugify(resolvedTitle).slice(0, 48) || 'pipeline';
  const dirName = `${today()}-${slug}-${id}`;
  const dir = join(paths.pipelines, dirName);
  await mkdir(dir, { recursive: true });
  claimRunDir(dir);   // G19: verdicts and outputs writable by this run's owner's agent only

  // Seed the prompt. If a markdown file was provided, copy it verbatim;
  // otherwise persist the inline text. Either way prompt.md is the source.
  const promptDest = join(dir, 'prompt.md');
  if (promptFile) {
    try {
      await writeFileAtomic(promptDest, await readRegularBytes(resolveAgainst(projectDir, promptFile), { follow: true }));
    } catch (cause) {
      // The read above already proved this path readable, so a failure here is a
      // TOCTOU (the file vanished) or a destination problem — either way the run
      // must not proceed on a substituted prompt.
      throw promptFileError(resolveAgainst(projectDir, promptFile), cause);
    }
  } else {
    await writeFileAtomic(promptDest, promptText);
  }

  // Copy optional extra files. Each successfully-copied extra is indexed in the
  // artifacts table (dir-relative "extras/<name>") AFTER writeState INSERTs the
  // pipelines row (FK) — collect them here, record below.
  const copiedExtras = [];
  const extrasFailed = [];
  if (Array.isArray(extras) && extras.length) {
    const extrasDir = join(dir, 'extras');
    await mkdir(extrasDir, { recursive: true });
    // Under agent isolation the agent must read what is attached: the copy keeps the source's group and mode (a staged
    // 0660 copy in worca's group), so the folder and each file are handed over explicitly, never left to setgid
    // inheritance. The folder first, so the agent cannot write into it while worca fills it; the files once, through
    // the folder fd (an agent can swap `extras/` for a link between a per-file path claim and its target).
    const share = () => {
      try {
        for (const f of claimRunExtras(extrasDir)) console.warn(`[artifacts] extras/${f.name} not shared with the agent: ${shareFailureReason(f.error)}`);
      } catch (err) { console.warn(`[artifacts] extras folder not shared with the agent: ${shareFailureReason(err)}`); }
    };
    share();
    // Names: the plan's files (beside its copy, as stageRunPlan writes them) keep theirs; every other extra gets a name
    // of its own, so two sources with one name each reach extras/ and none replaces another.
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
        // Never fail pipeline creation on a bad path; the caller tells the user which file did not arrive.
        extrasFailed.push({ path: src, code: String((err && (err.code || err.message)) || 'unknown') });
      }
    }
    if (copiedExtras.length) share();
  }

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
    prompt: promptText, // persisted to the pipelines.prompt column (was prompt.md only)
    artifacts: [],
    // Task-source provenance (spec §10). Derivation covers direct legacy callers;
    // the orchestrator passes sourceType explicitly through the sources.mjs seam.
    sourceType: sourceType || (sourceMeta ? 'plugin' : (promptFile ? 'markdown' : 'prompt')),
    sourceMeta: sourceMeta || null,
    // The run's selected guardrail set id (per-run model; 'permissive' for
    // unguarded runs). Creation-immutable, like sourceType: written on INSERT,
    // never touched by updates. NULL = legacy/pre-entity or non-orchestrator row.
    guardrailsId: guardrailsId || null,
    // Who started the run (identity.mjs): creation-immutable like guardrailsId. NULL = unknown.
    startedBy: startedBy || null,
    // The identity source that named startedBy (access|header|operator|local); NULL = unknown. Creation-immutable too.
    startedBySource: startedBySource || null,
  };

  // Workspace runs carry the §5.2 superset, discriminated by target:'workspace'.
  // The description is FROZEN here verbatim (no cap) so later registry edits never
  // retroactively alter a started run; branches/checkpointRefs start empty and are
  // populated by the orchestrator at worktree/checkpoint setup.
  if (workspaceKey) {
    const members = (Array.isArray(projects) ? projects.slice() : []).sort(
      (a, b) => {
        const ka = a?.projectKey ?? '';
        const kb = b?.projectKey ?? '';
        return ka < kb ? -1 : ka > kb ? 1 : 0;
      },
    );
    const frozenDescription = freezeDescription(workspaceDescription);
    state.target = 'workspace';
    state.workspaceId = workspaceId || workspaceKey;
    state.workspaceKey = workspaceKey;
    state.workspaceName = workspaceName || (paths.meta && paths.meta.name) || '';
    state.workspaceDescription = frozenDescription;
    state.projectKeys = members.map((m) => m.projectKey);
    state.projects = members.map((m) => ({
      projectKey: m.projectKey,
      projectDir: resolve(m.projectDir),
      projectName: m.projectName ?? basename(resolve(m.projectDir)),
    }));
    state.checkpointRefs = {};
    state.branches = {};
    await writeFileAtomic(join(dir, 'workspace-description.md'), frozenDescription);
  }

  // Persist the run state by INSERTing the pipelines row (writeState, Task 3.3) —
  // no more state.json on disk. writeState also seeds the dir->id cache
  // (rememberDir) so appendAudit resolves this run without any call-site change
  // (A4). recordArtifact runs AFTER the row exists (FK -> pipelines).
  await writeState(dir, state, { prWatchRunId, runSetup, prAuto, isTest, rerunOf, planRef, extrasNames: [...new Set(copiedExtras.map((rel) => basename(rel)))] });
  // Run tags (#718): written once, after the row exists (FK) and after writeState's tx has
  // committed (tx cannot nest). writeState updates never touch them.
  insertRunTags(id, tags);
  insertRunLabels(id, labels);   // s2: an inherited run's labels, written once like its tags
  recordArtifact(id, 'prompt', 'prompt.md');
  if (workspaceKey) recordArtifact(id, 'workspace-description', 'workspace-description.md');
  // Plan 03 (C4): the plan's copy is one of the run's attached files, indexed once, as `plan`.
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
