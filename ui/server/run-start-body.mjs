// ui/server/run-start-body.mjs — what a run request says, read before anything is created: its engine fields, its task
// source, its title and tags, the source branch of each member, and the answers a start refuses it with.
import { readPromptFile } from '../../src/core/runs/run-create.mjs';
import { proseHead } from '../../src/core/ask/redact.mjs';
import { readProjectDefaultTags } from '../../src/core/config.mjs';
import { selectRunEngine } from '../../src/core/engines/index.mjs';
import { checkFolderSize } from '../../src/core/folder-copy.mjs';
import { isValidProfileId } from '../../src/core/plugin-config.mjs';
import { getProjectByPath, nestedInRepoMessage, normalizeProjectPath } from '../../src/core/projects.mjs';
import { continuedRoundOf, isConflictFixText } from '../../src/core/run-rounds.mjs';
import { checkStartTags, checkTeamTotal } from '../../src/core/run-start-checks.mjs';
import { resolveRunEngine } from '../../src/core/settings-cascade.mjs';
import { sourcePlaceholderTitle } from '../../src/core/sources.mjs';
import { projectKey } from '../../src/core/store.mjs';
import { defaultBranchRef } from '../../src/core/worktree.mjs';
import { engineRefusalFor } from '../../src/shared/engine-switch.mjs';
import { errText } from '../../src/shared/error-text.mjs';

/** What a run start answers: the HTTP status and the JSON body. */
export const answer = (status, body) => ({ status, body });
/** A bad request: 400 with the sentence a person reads. */
export const bad = (message) => answer(400, { error: message });

/**
 * The run body's engine fields (harness bridge §10.4): `engine` names the harness for the
 * pipeline's agent nodes (the CLI's --engine), `allowUnguardedEngine` is the consent that
 * lifts the gate's rule refusals (--allow-unguarded-engine). `engine` is passed on only for a non-Claude engine; the
 * consent rides whenever the body sends it (a Claude run's step can be pinned to a harness that needs it).
 * @returns {{ error: string } | { opts: { engine?: string, allowUnguardedEngine?: true } }}
 */
export function runEngineOpts(body, scope = {}) {
  if (body.allowUnguardedEngine !== undefined && typeof body.allowUnguardedEngine !== 'boolean') {
    return { error: 'allowUnguardedEngine must be true or false' };
  }
  if (body.engine != null && body.engine !== '' && typeof body.engine !== 'string') return { error: 'engine must be a string' };
  let engine;
  try { engine = selectRunEngine(resolveRunEngine({ explicit: typeof body.engine === 'string' ? body.engine : null, ...scope }).engine); } catch (err) { return { error: err.message }; }
  return { opts: { ...(engine === 'claude' ? {} : { engine }), ...(body.allowUnguardedEngine === true ? { allowUnguardedEngine: true } : {}) } };
}

// ── Per-project source branches (workspace runs) ──────────────────────────────
// A workspace run may carry a { [projectKey]: sourceBranch } override map. Each
// member's source is its override (when non-blank) else the shared run default;
// the feature branch is always shared (the orchestrator suffixes it per project).
export function buildWorkspaceMembers(projects, branch, sourceByKey = {}) {
  const byKey = sourceByKey && typeof sourceByKey === 'object' ? sourceByKey : {};
  return projects.map((p) => {
    const override = byKey[p.projectKey];
    const source = typeof override === 'string' && override.trim() ? override.trim() : branch.source;
    return { ...p, branch: { source, feature: branch.feature } };
  });
}

// Mirror the shared-source option-injection guard (D2) for every override entry.
// Returns the first leading-dash value found, or null when all entries are safe.
export function firstInjectionSource(sourceByKey = {}) {
  if (!sourceByKey || typeof sourceByKey !== 'object') return null;
  for (const v of Object.values(sourceByKey)) {
    if (typeof v === 'string' && v.trim().startsWith('-')) return v.trim();
  }
  return null;
}

// ── /api/run task-source dispatch (plugins §7.3) ────────────────────────────
// SHAPE-checks body.source only. Resolution (fetching the task, building the
// prompt text, stamping source_type/source_ref) happens inside the orchestrator
// via resolveTaskInput (src/core/sources.mjs) so the task is fetched exactly
// once — the server must never resolve it too.
// Returns null when absent, else { ok:true, source } | { ok:false, error }.
export function normalizeRunSource(raw, { automation = false } = {}) {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, error: 'source must be an object' };
  const type = raw.type;
  // A Git event automation's issue or PR (#711). In-process only (invokeStartRun's `automation`), never from HTTP:
  // a hand-built body must not claim an issue it was not started from.
  if ((type === 'github' || type === 'azure') && automation) {
    const host = type === 'azure' ? /^https:\/\/dev\.azure\.com\// : /^https:\/\/github\.com\//;
    if (!(typeof raw.prompt === 'string' && raw.prompt.trim()) || !(typeof raw.url === 'string' && host.test(raw.url))) {
      return { ok: false, error: `source.prompt and a ${type === 'azure' ? 'dev.azure.com' : 'github.com'} source.url are required for type "${type}"` };
    }
    return { ok: true, source: { type, kind: raw.kind === 'pr' ? 'pr' : 'issue', repo: String(raw.repo || ''),
      number: Number.isSafeInteger(raw.number) ? raw.number : null, url: raw.url, title: String(raw.title || '').slice(0, 300), prompt: raw.prompt } };
  }
  if (type === 'prompt') {
    if (!(typeof raw.prompt === 'string' && raw.prompt.trim())) {
      return { ok: false, error: 'source.prompt is required for type "prompt"' };
    }
    return { ok: true, source: { type: 'prompt', prompt: raw.prompt } };
  }
  if (type === 'markdown') {
    const promptText = typeof raw.promptText === 'string' && raw.promptText.trim() ? raw.promptText : undefined;
    const promptFile = typeof raw.promptFile === 'string' && raw.promptFile.trim() ? raw.promptFile : undefined;
    if (!promptText && !promptFile) {
      return { ok: false, error: 'source.promptText or source.promptFile is required for type "markdown"' };
    }
    return { ok: true, source: { type: 'markdown', promptText, promptFile } };
  }
  if (type === 'plugin') {
    for (const k of ['plugin', 'sourceId', 'taskId']) {
      if (!(typeof raw[k] === 'string' && raw[k].trim())) {
        return { ok: false, error: `source.${k} is required for type "plugin"` };
      }
    }
    if (raw.profile !== undefined && !isValidProfileId(raw.profile)) {
      return { ok: false, error: 'source.profile is not a valid profile id' };
    }
    return {
      ok: true,
      source: {
        type: 'plugin',
        plugin: raw.plugin.trim(),
        sourceId: raw.sourceId.trim(),
        taskId: raw.taskId.trim(),
        inputs: raw.inputs && typeof raw.inputs === 'object' && !Array.isArray(raw.inputs) ? raw.inputs : undefined,
        // Which configuration of the source the task came from. Absent is legal
        // (single-profile sources); an id that is not path-safe is not.
        profile: typeof raw.profile === 'string' && raw.profile ? raw.profile : undefined,
      },
    };
  }
  return { ok: false, error: `unknown source.type "${type}"` };
}

/**
 * A markdown source that NAMES a promptFile must name one we can read. Resolution
 * happens inside the orchestrator, which this route launches fire-and-forget AFTER
 * it has already answered — so without this submit-time check a bad path surfaces
 * as an anonymous mid-run error event on a pipeline the client was told started.
 * Resolved against the same base the orchestrator uses (the project, or a
 * workspace's primary member).
 * @returns {Promise<string|null>} the error message, or null when there is nothing wrong
 */
export async function promptFileProblem(source, projectDir) {
  if (!source || source.type !== 'markdown' || !source.promptFile) return null;
  try {
    await readPromptFile(projectDir, source.promptFile);
    return null;
  } catch (err) {
    return errText(err);
  }
}

// Fallback run title when the client sends none. The legacy path is unchanged
// (first 80 chars of the prompt — effectivePrompt is guaranteed set there); a
// plugin source starts as "<plugin>: <taskId>" until the orchestrator resolves
// the task and settles the real title via the title event.
export function fallbackRunTitle(effectivePrompt, source) {
  if (effectivePrompt) return proseHead(effectivePrompt, 80);
  if (source && source.type === 'plugin') return sourcePlaceholderTitle(source);
  const text = (source && (source.prompt || source.promptText || source.promptFile)) || 'task';
  return proseHead(text, 80);
}

/**
 * The round a start by hand or from the chat continues: a conflict fix on an earlier run's head branch is that run's next
 * round (by: 'resolve'). Only the start's headline asks for one (its title, else the prompt's first line): a spec that
 * mentions merge conflicts further down is new work. The number is held from here, so a start that is refused gives it
 * back (releaseRound).
 * @returns {Promise<{pipelineId: string, round: number, request: string, by: 'resolve'}|null>}
 */
export async function continuedRound(body, projectDir) {
  const firstLine = () => (typeof body.prompt === 'string' ? body.prompt : '').split('\n').map((l) => l.trim()).find(Boolean) || '';
  const text = (typeof body.title === 'string' && body.title.trim()) || firstLine();
  const head = body.sameAsSource === true ? body.sourceBranch : body.featureBranch;
  if (typeof head !== 'string' || !isConflictFixText(text)) return null;
  // The project's default branch is shared: a run on it continues nobody.
  const baseBranch = (await defaultBranchRef(projectDir))?.branch;
  return continuedRoundOf({ projectKey: projectKey(projectDir), head: head.trim(), baseBranch, text });
}

// A project's stored default tags, for the key:value write rule's grandfathering; [] for a workspace or an unknown dir.
export function storedDefaultTags(rawDir) {
  if (typeof rawDir !== 'string' || !rawDir) return [];
  try { const dir = normalizeProjectPath(rawDir); return dir ? readProjectDefaultTags(projectKey(dir)) : []; } catch { return []; }
}

/**
 * Enforced run tags: pre-fill, then refuse a missing mandatory tag or an off-list value with 422
 * { error, fields: { tags } }. On pass, body.tags holds the filled list (so a schedule stores it), except for a
 * Run after that names no tags, which keeps inheriting.
 * @returns {Promise<{status: number, body: object}|null>} the refusal, or null to go on
 */
export async function tagRefusal(body, { projectDir = null, workspaceId = null, startedBy = null, after = null, exempt = false }) {
  if (exempt) return null;
  const { error, tags } = await checkStartTags({ projectDir, workspaceId, tags: body.tags, after, person: startedBy });
  if (error) return answer(422, { error, fields: { tags: error } });
  if (tags) body.tags = tags;
  return null;
}

/**
 * The team's total cap (soft: `pastTeamCap` acknowledges it once per window per home) for a start or a resume.
 * Leave `discover` out to look for a policy nobody has read yet.
 * @returns {Promise<{refusal: {status: number, body: object}|null, caps: object, ack?: object}>}
 */
export async function teamTotalGate(target, { pastTeamCap, reason, by, discover }) {
  const { blocked, status, error, code, policy, needsPolicyAck, caps, ack } = await checkTeamTotal(target, { pastTeamCap, reason, by, discover });
  return { refusal: blocked ? answer(status, { error, code, policy, needsPolicyAck }) : null, caps, ack };
}

/** The 413 body for a Folder project or member over the copy limits (or worca's own data folder), else null.
 *  The name is the registered name, else the basename. */
export async function folderSizeProblem(dir) {
  return checkFolderSize(dir, { name: getProjectByPath(dir)?.name });
}

/** #693: 400 NESTED_IN_REPO for a git-mode run in a folder inside a repository it is not the top of. */
export const nestedInRepoRefusal = (dir, enc, prefix = '') =>
  answer(400, { error: `${prefix}${nestedInRepoMessage(dir, enc)}`, code: 'NESTED_IN_REPO', repoRoot: enc.repoRoot, partOf: enc.partOf ?? null });

/** An engine refusal's message on a preset start names the preset (#712), with no second lead on `engine x (…): …`. */
const presetEngineMessage = (presetRow, runEngine, msg) => (presetRow ? `Preset "${presetRow.name}" cannot start: ${/^engine /.test(msg) ? '' : `Engine ${runEngine.engine || 'claude'}: `}${msg}` : msg);

/** The early refusals of a run that is built and not started (engine gate on every harness, then the exec-env preflight):
 *  the 409 body, or null. A schedule asks them of a probe. */
export async function earlyStartRefusal(orch, runEngine, presetRow) {
  const refusal = await orch.engineStartRefusal();
  if (refusal) return { error: presetEngineMessage(presetRow, runEngine, engineRefusalFor(refusal.error, 'ui')), code: 'engine-refused', overridable: refusal.overridable, engines: refusal.engines };
  const execRefusal = orch.execEnvStartRefusal();
  return execRefusal ? { error: execRefusal, code: 'exec-env-refused' } : null;
}
