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

export const answer = (status, body) => ({ status, body });
export const bad = (message) => answer(400, { error: message });

export function runEngineOpts(body, scope = {}) {
  if (body.allowUnguardedEngine !== undefined && typeof body.allowUnguardedEngine !== 'boolean') {
    return { error: 'allowUnguardedEngine must be true or false' };
  }
  if (body.engine != null && body.engine !== '' && typeof body.engine !== 'string') return { error: 'engine must be a string' };
  let engine;
  try { engine = selectRunEngine(resolveRunEngine({ explicit: typeof body.engine === 'string' ? body.engine : null, ...scope }).engine); } catch (err) { return { error: err.message }; }
  return { opts: { ...(engine === 'claude' ? {} : { engine }), ...(body.allowUnguardedEngine === true ? { allowUnguardedEngine: true } : {}) } };
}

export function buildWorkspaceMembers(projects, branch, sourceByKey = {}) {
  const byKey = sourceByKey && typeof sourceByKey === 'object' ? sourceByKey : {};
  return projects.map((p) => {
    const override = byKey[p.projectKey];
    const source = typeof override === 'string' && override.trim() ? override.trim() : branch.source;
    return { ...p, branch: { source, feature: branch.feature } };
  });
}

export function firstInjectionSource(sourceByKey = {}) {
  if (!sourceByKey || typeof sourceByKey !== 'object') return null;
  for (const v of Object.values(sourceByKey)) {
    if (typeof v === 'string' && v.trim().startsWith('-')) return v.trim();
  }
  return null;
}

export function normalizeRunSource(raw, { automation = false } = {}) {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, error: 'source must be an object' };
  const type = raw.type;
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
        profile: typeof raw.profile === 'string' && raw.profile ? raw.profile : undefined,
      },
    };
  }
  return { ok: false, error: `unknown source.type "${type}"` };
}

export async function promptFileProblem(source, projectDir) {
  if (!source || source.type !== 'markdown' || !source.promptFile) return null;
  try {
    await readPromptFile(projectDir, source.promptFile);
    return null;
  } catch (err) {
    return errText(err);
  }
}

export function fallbackRunTitle(effectivePrompt, source) {
  if (effectivePrompt) return proseHead(effectivePrompt, 80);
  if (source && source.type === 'plugin') return sourcePlaceholderTitle(source);
  const text = (source && (source.prompt || source.promptText || source.promptFile)) || 'task';
  return proseHead(text, 80);
}

export async function continuedRound(body, projectDir) {
  const firstLine = () => (typeof body.prompt === 'string' ? body.prompt : '').split('\n').map((l) => l.trim()).find(Boolean) || '';
  const text = (typeof body.title === 'string' && body.title.trim()) || firstLine();
  const head = body.sameAsSource === true ? body.sourceBranch : body.featureBranch;
  if (typeof head !== 'string' || !isConflictFixText(text)) return null;
  const baseBranch = (await defaultBranchRef(projectDir))?.branch;
  return continuedRoundOf({ projectKey: projectKey(projectDir), head: head.trim(), baseBranch, text });
}

export function storedDefaultTags(rawDir) {
  if (typeof rawDir !== 'string' || !rawDir) return [];
  try { const dir = normalizeProjectPath(rawDir); return dir ? readProjectDefaultTags(projectKey(dir)) : []; } catch { return []; }
}

export async function tagRefusal(body, { projectDir = null, workspaceId = null, startedBy = null, after = null, exempt = false }) {
  if (exempt) return null;
  const { error, tags } = await checkStartTags({ projectDir, workspaceId, tags: body.tags, after, person: startedBy });
  if (error) return answer(422, { error, fields: { tags: error } });
  if (tags) body.tags = tags;
  return null;
}

export async function teamTotalGate(target, { pastTeamCap, reason, by, discover }) {
  const { blocked, status, error, code, policy, needsPolicyAck, caps, ack } = await checkTeamTotal(target, { pastTeamCap, reason, by, discover });
  return { refusal: blocked ? answer(status, { error, code, policy, needsPolicyAck }) : null, caps, ack };
}

export async function folderSizeProblem(dir) {
  return checkFolderSize(dir, { name: getProjectByPath(dir)?.name });
}

export const nestedInRepoRefusal = (dir, enc, prefix = '') =>
  answer(400, { error: `${prefix}${nestedInRepoMessage(dir, enc)}`, code: 'NESTED_IN_REPO', repoRoot: enc.repoRoot, partOf: enc.partOf ?? null });

const presetEngineMessage = (presetRow, runEngine, msg) => (presetRow ? `Preset "${presetRow.name}" cannot start: ${/^engine /.test(msg) ? '' : `Engine ${runEngine.engine || 'claude'}: `}${msg}` : msg);

export async function earlyStartRefusal(orch, runEngine, presetRow) {
  const refusal = await orch.engineStartRefusal();
  if (refusal) return { error: presetEngineMessage(presetRow, runEngine, engineRefusalFor(refusal.error, 'ui')), code: 'engine-refused', overridable: refusal.overridable, engines: refusal.engines };
  const execRefusal = orch.execEnvStartRefusal();
  return execRefusal ? { error: execRefusal, code: 'exec-env-refused' } : null;
}
