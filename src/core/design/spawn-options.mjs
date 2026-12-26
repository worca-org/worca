// Why: Use the imports inside functions only: engines.mjs and build.mjs import this file back.

import { join } from 'node:path';
import { ASK_DENY_RULES } from '../ask/deny-rules.mjs';
import { mockEnabled } from '../claude-runner.mjs';
import { resolveModelEnv, claudeAuthForRoles } from '../config.mjs';
import { defaultGuardrailSetId, readGuardrailSet } from '../guardrail-store.mjs';
import { designModelsSetting } from '../settings.mjs';
import { guardrailsToPermissionRules } from '../guardrails.mjs';
import { resolveJobModel } from '../model-roles.mjs';
import { jobRow } from '../../shared/model-jobs.mjs';
import { designEngineRow } from './engines.mjs';
import { builderWriteDirs, designRoot, designWorkDir, leadWriteDirs, sectionDir } from './paths.mjs';
import { builderSystemPrompt, leadSystemPrompt } from './prompts.mjs';

export const DESIGN_TOOLS = Object.freeze(['Read', 'Write', 'Edit', 'Bash', 'Glob', 'Grep', 'WebSearch', 'WebFetch']);
// Why: With no cost limit set only this stops an agent in a loop; normal work must never reach it.
export const DESIGN_MAX_TURNS = Object.freeze({ 'lead:plan': 150, 'builder:first': 60, 'lead:integrate': 120, 'lead:change': 100, 'builder:change': 50 });

function mockRole(role, stage) {
  if (role === 'builder') return 'design-builder';
  return stage === 'integrate' ? 'design-integrate' : 'design-lead';
}

export function designSpawnOptions(ctx) {
  const { role, stage, engine = 'claude', kind, agentId, buildId, designId, sectionId, projectDir, prompt, model, effort,
    resumeSessionId, maxBudgetUsd, denyRules, signal, onEvent, mock } = ctx;
  const row = ctx.row ?? designEngineRow(engine);
  if (row.gate === 'refused') throw new Error(`design: engine ${engine} does not run Design`);
  const maxTurns = DESIGN_MAX_TURNS[`${role}:${stage}`];
  if (!maxTurns) throw new Error(`design: no agent runs as ${role}:${stage}`);
  const builder = role === 'builder';
  const hooked = row.confine === 'hook';
  const work = designWorkDir(designId);
  const cwd = builder ? sectionDir(designId, sectionId) : work;
  const system = builder
    ? builderSystemPrompt({ kind, readRoot: hooked ? undefined : join(cwd, '.ctx') })
    : leadSystemPrompt({ kind, pictures: Boolean(ctx.pictures), sound: ctx.sound === true });
  const tools = [...DESIGN_TOOLS];
  const excluded = ctx.bridgedInfo?.excludeTools;
  return {
    engine,
    cwd,
    prompt,
    systemPrompt: mockEnabled({ mock }) ? `MOCK_ROLE: ${mockRole(role, stage)}\n${system}` : system,
    model,
    effort,
    modelEnv: resolveModelEnv(model, { tag: agentId }),
    permissionMode: 'acceptEdits',
    ...(hooked ? { tools: [...tools] } : {}),
    allowedTools: [...tools],
    ...(Array.isArray(excluded) && excluded.length ? { disallowedTools: [...excluded] } : {}),
    strictMcpConfig: true,
    settingSources: ['project'],
    disableSlashCommands: true,
    // Why: Claude Code matches these globs with / only: with \ on Windows a planted CLAUDE.md would load.
    extraSettings: { autoMemoryEnabled: false, claudeMdExcludes: [`${designRoot().replaceAll('\\', '/')}/**`] },
    maxTurns,
    ...(hooked ? {
      includePartialMessages: true,
      maxBudgetUsd: maxBudgetUsd ?? null,
      writeGuard: { allowedDirs: builder ? builderWriteDirs(designId, sectionId) : leadWriteDirs(designId) },
    } : { noGit: true }),
    permissionRules: { deny: [...new Set(denyRules || [])] },
    envScrub: true,
    envAllowlist: [],
    ...(hooked ? { addDirs: projectDir ? [work, projectDir] : [work] } : {}),
    asAgent: true,
    spawnKind: 'phase',
    runId: buildId,
    ...(resumeSessionId ? { resumeSessionId } : {}),
    signal,
    onEvent,
    ...(mock ? { mock: true } : {}),
  };
}

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const pickOf = (v) => (isObj(v) && typeof v.model === 'string' && v.model.trim()
  ? { model: v.model.trim(), effort: typeof v.effort === 'string' && v.effort ? v.effort : null } : null);

const DESIGN_SOURCE = Object.freeze({ explicit: 'design', slot: 'setting', role: 'role', 'worca-default': 'role' });
export function designModelPick(role, { engine = 'claude', design = null, settings = designModelsSetting } = {}) {
  const lead = role === 'lead';
  const key = lead ? 'lead' : 'builder';
  let stored = null;
  try { stored = pickOf(settings()?.[engine]?.[key]); } catch { stored = null; }
  const job = lead ? 'designLead' : 'designBuilder';
  const p = resolveJobModel(job, { engine, explicit: pickOf(design?.models?.[key]), own: stored ?? null });
  return { model: p.model ?? null, effort: p.effort ?? jobRow(job).effort, source: DESIGN_SOURCE[p.source] || 'default', ...(p.refusal ? { refusal: p.refusal } : {}) };
}

export async function warmDesignAuth(engine = 'claude') {
  if (engine === 'claude') { try { await claudeAuthForRoles(); } catch {} }
}
export function designRoleRefusalNow({ engine = 'claude', design = null } = {}) {
  for (const role of ['lead', 'builder']) {
    const r = designModelPick(role, { engine, design }).refusal;
    if (r) return r;
  }
  return null;
}
export async function designRoleRefusal({ engine = 'claude', design = null } = {}) {
  // Why: Skipped, a signed-out Claude Code counts as unknown and a design starts that nothing can run.
  await warmDesignAuth(engine);
  return designRoleRefusalNow({ engine, design });
}

export function resolveDesignModel(role, { engine = 'claude', design = null } = {}) {
  const { model, effort } = designModelPick(role, { engine, design });
  return { model, effort };
}

export async function designDenyRules({ projectDir } = {}) {
  const rules = ASK_DENY_RULES.filter((r) => r.startsWith('Read('));
  if (projectDir) {
    const set = await readGuardrailSet(defaultGuardrailSetId());
    rules.push(...(guardrailsToPermissionRules(set?.settings)?.deny ?? []));
  }
  return [...new Set(rules)];
}
