import { existsSync } from 'node:fs';
import { basename } from 'node:path';
import { listProjects as realListProjects } from '../projects.mjs';
import { readWorkspace as realReadWorkspace, isGitRepo as realIsGitRepo, memberWorkMode as realMemberWorkMode, WORKSPACE_KEY_RE } from '../workspaces.mjs';
import { readWorkflow as realReadWorkflow, assertRunnableWorkflow as realAssertRunnableWorkflow } from '../workflows.mjs';
import { readGuardrailSet as realReadGuardrailSet } from '../guardrail-store.mjs';
import { checkRunPrBody } from '../pr-auto.mjs';
import { DEFAULT_WORKFLOW_ID, capabilitiesOf } from '../graph/builtin-workflows.mjs';
import { goneWorkflowText } from '../../shared/workflow-capabilities.mjs';
import { HINDSIGHT_NAME, HINDSIGHT_WORKFLOW_ID, SCAN_DEFAULT, SCAN_FIRST, SCAN_WORDS, isScanSize, scanTask } from '../../shared/hindsight.mjs';
import { readMark } from '../memory/hindsight.mjs';
import { sanitizeBranchName, isValidSourceRef } from '../worktree.mjs';
import { deriveBranchName } from '../naming.mjs';
import { flagEnabled } from '../flags.mjs';
import { sanitizeTitle, capTitleWords } from '../title.mjs';
import { ASK_LIMITS } from './limits.mjs';
import { resolveScheduleSpec } from './schedule-spec.mjs';
import { branchNeeds, fixedSources, fixedSourceRefusal, targetsForBody } from '../chat-source-branch-gate.mjs';
import { proposalSourceRequired, proposalSourceRequiredMembers, proposalFixedMissing, proposalFixedMissingMembers } from '../../shared/chat-source-branch.mjs';
import { validateRunSource, checkTask } from './source-spec.mjs';
import { listTaskSources as realListTaskSources } from '../sources.mjs';
import { afterRefOf as realAfterRefOf } from '../scheduler.mjs';
import { resolveProfile as realResolveProfile } from '../source-bindings.mjs';
import { listProfileIds as realListProfileIds } from '../plugin-config.mjs';
import { resolveSourceRef as resolveGitSourceRef } from '../git-sync.mjs';
import { effectiveSyncSettings } from '../project-sync.mjs';
import { gitAvailable } from '../git-available.mjs';
import { ENGINE_NAMES, MODEL_ENGINE_NAMES, engineLabel } from '../../shared/engine-switch.mjs';
import { runsOn } from '../../shared/connections.mjs';
import { normaliseTags } from '../../shared/run-tags.mjs';
import { listModels as realListModels, modelCostConfig, modelHasBaseUrlRouting } from '../config.mjs';
import { resolveRunEngine } from '../settings-cascade.mjs';
import { execEnvNames, isExecEnvName, getExecBackend } from '../exec-env/index.mjs';
import { remoteRefusesDefault } from '../../shared/exec-env.mjs';
import { defaultExecEnvReady } from './security-deps.mjs';
import { cachedPolicyFor } from '../policy/cache.mjs';
import { fieldsForRun, deviationsFor } from '../policy/effective.mjs';
import { autoModelsFor } from '../auto/runnable.mjs';
import { probeClaudeAuth } from '../preflight.mjs';
import { parseOverlayNodes, checkRunOverlay } from '../run-overlay.mjs';
import { modelFacts, factsLine } from '../model-tiers.mjs';
import { listPriceFor } from '../list-prices.mjs';

const OPUS_LIST_OUTPUT = (listPriceFor('claude-opus-5-5') || {}).output || 20;
import { NO_PROJECT_ERRORS } from '../../shared/no-project.mjs';
import { presetProposalInput, PRESET_PROPOSAL_ERRORS } from './proposal-preset.mjs';
import { proposalWarning } from './proposal-warning.mjs';
import { readPreset as readPresetRow } from '../run-presets-store.mjs';
import { normalizeRunPlan, readRunPlan } from '../run-plan.mjs';
import { findPipelineRowById } from '../runs/run-rows.mjs';
import { RUN_PLAN_CARD_TEXT_MAX, RUN_PLAN_ERRORS, planFirstSentence, planTitle, workflowPlanRefusal } from '../../shared/plan-input.mjs';
import { TASK_SIZE_LIMITS, numberedSections, parseTaskSize, taskSize, taskSizeWords } from '../../shared/task-size.mjs';
import { catalogPlanning } from './catalog.mjs';
import { proseHead } from './redact.mjs';

export const CARD_FALLBACK_GUARDRAILS = 'normal';
export const GUARDRAILS_CARD_ENGINE_CODE = 'GUARDRAILS_CARD_ENGINE';

export function permissiveCardNote({ askLink, cardStart, picked, resolved }) {
  if (resolved !== 'permissive' || (!askLink && !cardStart)) return null;
  if (askLink && !cardStart && picked) return null;
  const from = picked ? 'the run it changes is on Permissive' : 'the install default is Permissive';
  return `Guardrails: Normal, not Permissive: ${from}, and a run started from a Chat card uses Permissive only when it is picked on the card`;
}

export function cardGuardrails({ askLink, cardStart, guardrailsId, fallback }) {
  const picked = typeof guardrailsId === 'string' && guardrailsId.trim() ? guardrailsId.trim() : null;
  const resolved = picked || fallback();
  const guardrailsNote = permissiveCardNote({ askLink, cardStart, picked, resolved });
  return { guardrailsId: guardrailsNote ? CARD_FALLBACK_GUARDRAILS : resolved, guardrailsNote };
}

export function cardEngineRefusal(guardrailsNote, runEngine) {
  if (!guardrailsNote || !runEngine.engine || runEngine.allowUnguardedEngine === true) return null;
  return { code: GUARDRAILS_CARD_ENGINE_CODE,
    error: `this run would start on the Normal guardrail set, which ${runEngine.engine} cannot enforce — start it from New run and pick a guardrail set` };
}

export function confirmError(input) {
  const c = input && typeof input === 'object' ? input.confirm : undefined;
  if (c === undefined || c === null || c === '') return null;
  if (typeof c !== 'string' || /[\r\n]/.test(c)) return PROPOSAL_ERRORS.confirm;
  const t = c.trim();
  return t && t.length <= 120 ? null : PROPOSAL_ERRORS.confirm;
}

function execEnvLabelOf(name) { try { return getExecBackend(name).label; } catch { return name; } }

export const PROPOSAL_ERRORS = Object.freeze({
  bothTargets: 'provide workspaceId OR projectKey, not both',
  confirm: 'confirm is one line of at most 120 characters.',
  largeTask: (words) => `This counts as a large task (${words}). Plan it first: call propose_run_sequence with plansFirst. Pass size.person "run" only if the person said to just run it.`,
  fewParts: (sections, parts) => `The brief has ${sections} numbered sections and size.parts says ${parts}. Count every section that could ship on its own as a part; write the steps of one result as a list under one heading.`,
  noTarget: 'workspaceId or projectKey is required',
  tooManyTargets: NO_PROJECT_ERRORS.proposalTarget,
  noProjectType: 'noProject must be true',
  noProjectSchedule: NO_PROJECT_ERRORS.schedule,
  unknownProject: (key) => `unknown projectKey "${key}"`,
  projectPathMissing: (path) => `project path is missing: ${path}`,
  workspaceNotFound: 'workspace not found',
  memberPathMissing: 'workspace member path is missing',
  memberNotGit: (dir) => `workspace member is not a git repository: ${dir}`,
  unknownWorkflow: (id) => `The workflow "${id}" no longer exists. Pick another one.`,
  scanRunsOnly: `scanRuns is only for ${HINDSIGHT_WORKFLOW_ID} (${HINDSIGHT_NAME}): omit it for another workflow`,
  guardrailsType: 'guardrailsId must be a string',
  unknownEngine: (e) => `unknown engine "${e}" — one of ${ENGINE_NAMES.join(', ')}, or omit it for the user's default`,
  unknownGuardrails: (id) => `unknown guardrailsId "${id}"`,
  unknownExecEnv: (v) => `unknown execEnv "${v}" — one of ${execEnvNames().join(', ')}, or omit it for the default`,
  execEnvRefused: (name, why) => `execEnv "${name}": ${execEnvLabelOf(name)} cannot take ${why} — omit execEnv or give "local"`,
  execEnvNotReady: (name, why) => `execEnv "${name}": ${execEnvLabelOf(name)} cannot start this run now: ${why.join(' ')} Offer execEnv "local", another engine or model, or ask the user to fix it first`,
  permissive: 'guardrailsId "permissive" is not allowed for proposed runs — use "normal" or a stricter set',
  briefRequired: 'brief is required',
  briefAndSource: 'give brief OR source, not both — with a task source the run reads the task itself; put what you learned in the note',
  scanWorkflow: 'the Workspace scan starts from Workspaces (Create workspace, or a workspace\'s Re-scan) — never from a card',
  briefTooLong: `brief exceeds ${ASK_LIMITS.briefMaxChars} characters`,
  badSource: (v) => `unknown or invalid sourceBranch: ${v}`,
  byKeyUnknown: (k) => `sourceBranchByKey has an unknown project key: ${k}`,
  byKeyFolder: (k) => `sourceBranchByKey: ${k} is a Folder project and has no branches`,
  byKeyProjectOnly: 'sourceBranchByKey is only valid for a workspace',
  missingSource: (v, remote) => `sourceBranch "${v}" exists neither locally nor on ${remote}`,
  sourceRequired: proposalSourceRequired,
  sourceRequiredMembers: proposalSourceRequiredMembers,
  fixedMissing: proposalFixedMissing,
  fixedMissingMembers: proposalFixedMissingMembers,
  nodesAuto: 'nodes needs a saved workflow — Auto (wf_auto) picks its agents and their models when the run starts',
  nodesEngine: (engine) => `nodes: the ${engineLabel(engine)} engine runs its own models — omit nodes for a run on it`,
  nodeNoModel: (id) => `node ${JSON.stringify(String(id).slice(0, 64))}: a pick needs a model`,
  signedOutPick: (id, model) => `node ${JSON.stringify(String(id).slice(0, 64))}: ${model} needs the Claude Code sign-in, which this install lacks — pick a model routed through an endpoint or provider`,
  premiumPick: (role, f) => `The ${role}'s model ${f.id}${f.label && f.label !== f.id ? ` (${f.label})` : ''} is a premium model (~${Math.round((f.price.output / OPUS_LIST_OUTPUT) * 10) / 10}× Opus 5.5 list price): keep it only if the user asked for it.`,
  signedOutPlain: 'Claude Code is not signed in on this install: unless this project\'s own agent settings already name models routed through an endpoint or provider, a run of this card on Claude Code fails at its first agent. Say so, then propose again with nodes naming such a model for every agent node (rule 18) and tell the user the new card replaces this one.',
});

const PROPOSAL_NODE_KEYS = Object.freeze(['model', 'effort', 'subagentModel', 'reason']);
const AUTH_STATES = new Set(['signed-in', 'signed-out', 'unknown']);

export async function proposalClaudeAuth({ listModels = realListModels, routed = modelHasBaseUrlRouting, probe = probeClaudeAuth, env = process.env } = {}) {
  try {
    const all = await listModels('');
    if (!(Array.isArray(all) ? all : []).some((m) => m && typeof m.id === 'string' && runsOn(m, 'claude') && routed(m.id))) return 'unknown';
    const r = await probe({ bin: env.WORCA_CLAUDE_BIN || env.ORCH_CLAUDE_BIN || 'claude' });
    return r && AUTH_STATES.has(r.state) ? r.state : 'unknown';
  } catch { return 'unknown'; }
}

const CARD_HEX_RE = /^card_([0-9a-f]{8})$/;
const REF_BAD_CHARS = /[\x00-\x20\x7f~^:?*[\\]/;

export function isSyntacticRef(s) {
  if (typeof s !== 'string' || !s || s.length > 255) return false;
  if (s.startsWith('-')) return false;
  if (REF_BAD_CHARS.test(s)) return false;
  if (s.includes('..') || s.includes('@{') || s.includes('//')) return false;
  if (s.endsWith('/') || s.endsWith('.') || s.endsWith('.lock')) return false;
  return s.split('/').every((c) => c !== '' && !c.startsWith('.') && !c.endsWith('.lock'));
}

export function pickCardAttachments(ids, rows) {
  if (!Array.isArray(ids) || !Array.isArray(rows)) return [];
  const byId = new Map(rows.filter((r) => r && typeof r.id === 'string').map((r) => [r.id, r]));
  const seen = new Set();
  const out = [];
  for (const id of ids) {
    if (typeof id !== 'string' || seen.has(id)) continue;
    const r = byId.get(id);
    if (!r) continue;
    seen.add(id);
    out.push({ id: r.id, name: String(r.name ?? ''), bytes: Number.isFinite(r.bytes) ? r.bytes : 0, kind: r.kind ?? 'text' });
  }
  return out;
}

const NOTE_BREAK_RE = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g;
function cleanNote(v, max = ASK_LIMITS.proposalNoteMaxChars) {
  if (typeof v !== 'string') return null;
  const s = v.replace(NOTE_BREAK_RE, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
  return s || null;
}

function safeIds(plugin) { try { return realListProfileIds(plugin); } catch { return []; } }

const given = (v) => v !== undefined && v !== null && v !== '';

const isFirstScan = (projectKey) => { try { return !readMark(projectKey)?.last; } catch { return false; } };

const NOT_FOR_A_SCAN = Object.freeze(['source', 'plan', 'attachmentIds', 'pr', 'sourceBranch', 'sourceBranchByKey', 'featureBranch', 'sameAsSource', 'sourceFromPrevious']);

function scanInput(inp, projectName) {
  const kept = Object.entries(inp).filter(([field]) => !NOT_FOR_A_SCAN.includes(field));
  return { ...Object.fromEntries(kept), brief: scanTask(projectName), title: HINDSIGHT_NAME };
}

export function createProposalValidator({
  listProjects = realListProjects,
  readWorkspace = realReadWorkspace,
  readWorkflow = realReadWorkflow,
  assertRunnableWorkflow = realAssertRunnableWorkflow,
  readGuardrailSet = realReadGuardrailSet,
  isGitRepo = realIsGitRepo,
  memberWorkMode = realMemberWorkMode,
  gitOn = gitAvailable,
  pathExists = existsSync,
  listTaskSources = () => realListTaskSources().map((s) => (s.type === 'plugin' && s.multiProfile ? { ...s, profiles: safeIds(s.plugin) } : s)),
  resolveProfile = realResolveProfile,
  afterRef = realAfterRefOf,
  resolveSourceRef = null,
  remoteName = () => 'origin',
  listModels = realListModels,
  resolveEngine = ({ projectDir = null, workspace = false } = {}) => { try { return resolveRunEngine({ projectDir, workspace }).engine; } catch { return 'claude'; } },
  routed = modelHasBaseUrlRouting,
  claudeAuth = async () => {
    const handed = process.env.WORCA_ASK_CLAUDE_AUTH;
    return AUTH_STATES.has(handed) ? handed : proposalClaudeAuth({ listModels, routed });
  },
  policyFields = ({ projectDir = null, policyProject = null } = {}) => {
    try { const p = cachedPolicyFor(projectDir || policyProject); return p ? fieldsForRun(p.doc, { workspaceRun: !projectDir }) : {}; } catch { return {}; }
  },
  costOf = modelCostConfig,
  readPreset = null,
  sourceBranchNeeds = null,
  fixedSourceProblems = null,
  execEnvReady = null,
  readPlan = readRunPlan,
  runTitleOf = (id) => { try { return findPipelineRowById(id)?.title ?? null; } catch { return null; } },
  planning = null,
  firstScan = isFirstScan,
} = {}) {
  async function plansFirstFits(wf) {
    try { return !planning.leaves(wf) && (await planning.possible()) === true; } catch { return false; }
  }
  async function checkNodes(nodes, { wf, target, engine, policyHome, auth = null }) {
    const runEngine = engine || resolveEngine(target.target === 'workspace' ? { workspace: true } : { projectDir: target.projectDir });
    if (!MODEL_ENGINE_NAMES.includes(runEngine)) return { nodes: {}, errors: [PROPOSAL_ERRORS.nodesEngine(runEngine)], warnings: [], picks: [] };
    let all = [];
    try { all = await listModels(target.projectDir || ''); } catch { all = []; }
    let usable = null;
    if (runEngine === 'claude') {
      const claudeModels = all.filter((m) => m && runsOn(m, 'claude')).map(({ needsSignIn: _ready, ...m }) => m);
      const runnable = autoModelsFor(claudeModels, { auth: AUTH_STATES.has(auth) ? auth : await claudeAuth(), routed });
      if (runnable.requireModel) usable = new Set(runnable.models.map((m) => String(m.id).toLowerCase()));
    }
    const checked = checkRunOverlay(nodes, { workflow: wf, models: all, engine: runEngine, requireModel: !!usable });
    const errors = [...checked.errors];
    const known = new Set(all.filter((m) => m && typeof m.id === 'string' && runsOn(m, 'claude')).map((m) => m.id.toLowerCase()));
    for (const [id, t] of Object.entries(checked.nodes)) {
      if (!t.model && t.effort === undefined) errors.push(PROPOSAL_ERRORS.nodeNoModel(id));
      else if (usable && t.model && known.has(t.model.toLowerCase()) && !usable.has(t.model.toLowerCase())) errors.push(PROPOSAL_ERRORS.signedOutPick(id, t.model));
    }
    const facts = new Map(modelFacts(all.filter((m) => m && typeof m === 'object').map(({ needsSignIn: _ready, ...m }) => m), { costOf })
      .map((f) => [f.id.toLowerCase(), f]));
    const out = {};
    for (const [id, t] of Object.entries(checked.nodes)) {
      const reason = cleanNote(nodes[id] && nodes[id].reason, ASK_LIMITS.proposalReasonMaxChars);
      const f = t.model ? facts.get(t.model.toLowerCase()) : null;
      out[id] = { ...t, ...(reason ? { reason } : {}), ...(f ? { facts: factsLine(f) } : {}) };
    }
    const keyOf = new Map((Array.isArray(wf.nodes) ? wf.nodes : []).filter((n) => n && n.kind === 'agent').map((n) => [n.id, n.key]));
    let warnings = [];
    const offPolicy = new Set();
    try {
      const stepModels = Object.entries(out).filter(([, t]) => t.model).map(([id, t]) => ({ role: keyOf.get(id) || id, model: t.model }));
      const flagged = deviationsFor(policyFields({ projectDir: target.projectDir, policyProject: policyHome }) || {}, { stepModels })
        .filter((d) => d && typeof d.code === 'string' && d.code.startsWith('model:'));
      warnings = flagged.map((d) => String(d.text));
      for (const d of flagged) offPolicy.add(d.code.slice('model:'.length).toLowerCase());
    } catch { warnings = []; }
    for (const [id, t] of Object.entries(out)) {
      const f = t.model ? facts.get(t.model.toLowerCase()) : null;
      if (!f || f.tier !== 'premium') continue;
      const w = PROPOSAL_ERRORS.premiumPick(keyOf.get(id) || id, f);
      if (!warnings.includes(w)) warnings.push(w);
    }
    const picks = Object.entries(out).filter(([, t]) => t.model).map(([id, t]) => {
      const f = facts.get(t.model.toLowerCase());
      return { role: keyOf.get(id) || id, label: (f && f.label) || t.model, premium: !!f && f.tier === 'premium', offPolicy: offPolicy.has(t.model.toLowerCase()) };
    });
    return { nodes: out, errors, warnings, picks };
  }
  async function validateProposal(input, { cardId = null, attachments = [], timeZone = null, nowMs = Date.now(), scheduleDefaults = {}, lookupTask = null, claudeAuth: authAnswer = null, owner = null } = {}) {
    let inp = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
    let cardPreset = null;
    if (given(inp.presetId)) {
      if (!readPreset) return { ok: false, errors: [PRESET_PROPOSAL_ERRORS.off] };
      if (typeof inp.presetId !== 'string') return { ok: false, errors: [PRESET_PROPOSAL_ERRORS.type] };
      const preset = await readPreset(inp.presetId.trim(), { owner });
      if (!preset) return { ok: false, errors: [PRESET_PROPOSAL_ERRORS.unknown(inp.presetId)] };
      const merged = presetProposalInput(preset, inp);
      if (merged.errors.length) return { ok: false, errors: merged.errors };
      inp = merged.input;
      cardPreset = merged.cardPreset;
    }
    const errors = [];
    const fail = () => ({ ok: false, errors });
    const str = (v) => (typeof v === 'string' ? v.trim() : '');
    const badConfirm = confirmError(inp);
    if (badConfirm) errors.push(badConfirm);
    let size = null;
    if (inp.size !== undefined && inp.size !== null) {
      const parsed = parseTaskSize(inp.size);
      if (parsed.ok) size = parsed.size; else errors.push(parsed.error);
    }

    const projectKeyIn = str(inp.projectKey);
    const workspaceIdIn = str(inp.workspaceId);
    if (inp.noProject !== undefined && inp.noProject !== null && typeof inp.noProject !== 'boolean') { errors.push(PROPOSAL_ERRORS.noProjectType); return fail(); }
    const none = inp.noProject === true;
    if (none && (projectKeyIn || workspaceIdIn)) { errors.push(PROPOSAL_ERRORS.tooManyTargets); return fail(); }
    if (projectKeyIn && workspaceIdIn) { errors.push(PROPOSAL_ERRORS.bothTargets); return fail(); }
    if (!none && !projectKeyIn && !workspaceIdIn) { errors.push(PROPOSAL_ERRORS.noTarget); return fail(); }
    let target;
    let policyHome = null;
    if (none) {
      target = { target: 'none', projectKey: null, projectName: null, projectDir: null,
        workspaceId: null, workspaceName: null, members: null };
    } else if (projectKeyIn) {
      const p = (await listProjects()).find((x) => x.key === projectKeyIn);
      if (!p) { errors.push(PROPOSAL_ERRORS.unknownProject(projectKeyIn)); return fail(); }
      if (!pathExists(p.path)) { errors.push(PROPOSAL_ERRORS.projectPathMissing(p.path)); return fail(); }
      target = { target: 'project', projectKey: p.key, projectName: p.name, projectDir: p.path,
        workspaceId: null, workspaceName: null, members: null, ...(p.vcs === 'none' ? { workMode: 'folder' } : {}) };
    } else {
      if (!WORKSPACE_KEY_RE.test(workspaceIdIn)) { errors.push(PROPOSAL_ERRORS.workspaceNotFound); return fail(); }
      const ws = await readWorkspace(workspaceIdIn);
      if (!ws) { errors.push(PROPOSAL_ERRORS.workspaceNotFound); return fail(); }
      const members = [];
      const paths = Array.isArray(ws.projectPaths) ? ws.projectPaths : [];
      const keys = Array.isArray(ws.projectKeys) ? ws.projectKeys : [];
      for (let i = 0; i < paths.length; i++) {
        const dir = paths[i];
        if (!pathExists(dir)) { errors.push(PROPOSAL_ERRORS.memberPathMissing); return fail(); }
        const workMode = memberWorkMode(dir);
        if (workMode === 'git' && !isGitRepo(dir)) { errors.push(PROPOSAL_ERRORS.memberNotGit(dir)); return fail(); }
        members.push({ projectKey: keys[i], projectDir: dir, projectName: basename(dir), ...(workMode === 'folder' ? { workMode } : {}) });
      }
      members.sort((a, b) => (a.projectKey < b.projectKey ? -1 : a.projectKey > b.projectKey ? 1 : 0));
      policyHome = typeof ws.policyProject === 'string' && paths.includes(ws.policyProject) ? ws.policyProject : null;
      target = { target: 'workspace', projectKey: null, projectName: null, projectDir: null,
        workspaceId: ws.id, workspaceName: ws.name, members };
    }

    const workflowId = str(inp.workflowId) || DEFAULT_WORKFLOW_ID;
    const scans = capabilitiesOf(workflowId).scansRuns;
    if (scans && target.target !== 'project') { errors.push(SCAN_WORDS.NO_PROJECT); return fail(); }
    if (scans) inp = scanInput(inp, target.projectName);
    let wf = null;
    const goneText = goneWorkflowText(workflowId);
    try { if (goneText) errors.push(goneText); else wf = await assertRunnableWorkflow(workflowId); }
    catch (err) { errors.push(err && err.message ? err.message : PROPOSAL_ERRORS.unknownWorkflow(workflowId)); }
    if (wf && capabilitiesOf(wf.id).needsWorkspace) { errors.push(PROPOSAL_ERRORS.scanWorkflow); wf = null; }

    const scanRunsGiven = given(inp.scanRuns);
    if (scanRunsGiven && scans && !isScanSize(inp.scanRuns)) errors.push(SCAN_WORDS.BAD_SIZE);
    else if (scanRunsGiven && !scans && wf) errors.push(PROPOSAL_ERRORS.scanRunsOnly);

    let guardrailsId = 'normal';
    if (inp.guardrailsId !== undefined && inp.guardrailsId !== null && inp.guardrailsId !== '') {
      if (typeof inp.guardrailsId !== 'string') { errors.push(PROPOSAL_ERRORS.guardrailsType); guardrailsId = null; }
      else guardrailsId = inp.guardrailsId.trim() || 'normal';
    }

    let cardPr = null;
    if (inp.pr !== undefined && inp.pr !== null) {
      const checked = checkRunPrBody(inp.pr);
      if (!checked.ok) errors.push(checked.error);
      else if (checked.pr && target.target !== 'none') cardPr = checked.pr;
    }

    if (guardrailsId === 'permissive') errors.push(PROPOSAL_ERRORS.permissive);
    else if (guardrailsId && !(await readGuardrailSet(guardrailsId))) errors.push(PROPOSAL_ERRORS.unknownGuardrails(guardrailsId));

    let engine = null;
    if (inp.engine !== undefined && inp.engine !== null && inp.engine !== '') {
      const e = typeof inp.engine === 'string' ? inp.engine.trim().toLowerCase() : '';
      if (ENGINE_NAMES.includes(e)) engine = e; else errors.push(PROPOSAL_ERRORS.unknownEngine(String(inp.engine)));
    }

    let execEnv = null;
    if (inp.execEnv !== undefined && inp.execEnv !== null && inp.execEnv !== '') {
      const x = typeof inp.execEnv === 'string' ? inp.execEnv.trim().toLowerCase() : '';
      if (!isExecEnvName(x)) errors.push(PROPOSAL_ERRORS.unknownExecEnv(String(inp.execEnv)));
      else if (x !== 'local') {
        const workspace = target.target === 'workspace';
        const runEngine = engine || resolveEngine(workspace ? { workspace: true } : { projectDir: target.projectDir });
        const workMode = target.target === 'none' ? 'none' : target.workMode || 'git';
        const why = remoteRefusesDefault({ engine: runEngine, workspace, workMode }) ?? getExecBackend(x).refusesDefault?.({ engine: runEngine, workspace, workMode }) ?? null;
        if (why) errors.push(PROPOSAL_ERRORS.execEnvRefused(x, why));
        else {
          let notReady = [];
          if (typeof execEnvReady === 'function') {
            try { notReady = (await execEnvReady({ name: x, engine: runEngine, isWorkspace: workspace, workMode })) || []; } catch { notReady = []; }
          }
          if (notReady.length) errors.push(PROPOSAL_ERRORS.execEnvNotReady(x, notReady)); else execEnv = x;
        }
      } else execEnv = x;
    }

    let cardNodes = null;
    let cardWarnings = [];
    let cardPicks = [];
    if (inp.nodes !== undefined && inp.nodes !== null) {
      const parsed = parseOverlayNodes(inp.nodes, { what: 'nodes', keys: PROPOSAL_NODE_KEYS });
      if (parsed.error) errors.push(...parsed.errors);
      else if (parsed.nodes && wf) {
        if (wf.auto === true || capabilitiesOf(wf.id).decidesTopology) errors.push(PROPOSAL_ERRORS.nodesAuto);
        else {
          const r = await checkNodes(parsed.nodes, { wf, target, engine, policyHome, auth: authAnswer });
          errors.push(...r.errors);
          cardNodes = r.nodes;
          cardWarnings = r.warnings;
          cardPicks = r.picks;
        }
      }
    }

    const src = validateRunSource(inp.source, { target, listTaskSources, resolveProfile });
    if (!src.ok) errors.push(...src.errors);
    let runSource = src.ok ? src.source : null;
    let sourceWarning = null;
    if (runSource && !errors.length) {
      const chk = await checkTask(runSource, lookupTask);
      if (!chk.ok) errors.push(chk.error);
      else {
        if (chk.task) runSource = { ...runSource, ...(chk.task.title ? { title: chk.task.title } : {}), ...(chk.task.url ? { url: chk.task.url } : {}) };
        if (chk.warning) sourceWarning = chk.warning;
      }
    }

    const brief = String(inp.brief ?? '').trim();
    if (runSource || (inp.source !== undefined && inp.source !== null)) {
      if (brief) errors.push(PROPOSAL_ERRORS.briefAndSource);
    } else if (!brief && (inp.plan === undefined || inp.plan === null)) errors.push(PROPOSAL_ERRORS.briefRequired);
    else if (brief.length > ASK_LIMITS.briefMaxChars) errors.push(PROPOSAL_ERRORS.briefTooLong);
    const sections = Math.min(numberedSections(brief), TASK_SIZE_LIMITS.parts);
    if (size && size.person !== 'run' && sections >= 2 && size.parts < sections) errors.push(PROPOSAL_ERRORS.fewParts(sections, size.parts));

    let sourceBranch = null;
    const sourceIn = none || inp.sourceBranch === undefined || inp.sourceBranch === null ? '' : String(inp.sourceBranch).trim();
    if (sourceIn) {
      if (isSyntacticRef(sourceIn)) sourceBranch = sourceIn;
      else errors.push(PROPOSAL_ERRORS.badSource(sourceIn));
    }
    let sourceBranchByKey = null;
    if (inp.sourceBranchByKey !== undefined && inp.sourceBranchByKey !== null) {
      const raw = inp.sourceBranchByKey;
      if (target.target !== 'workspace') errors.push(PROPOSAL_ERRORS.byKeyProjectOnly);
      else if (typeof raw === 'object' && !Array.isArray(raw)) {
        const memberKeys = new Set(target.members.map((m) => m.projectKey));
        const folderKeys = new Set(target.members.filter((m) => m.workMode === 'folder').map((m) => m.projectKey));
        const out = {};
        for (const [k, v] of Object.entries(raw)) {
          if (!memberKeys.has(k)) { errors.push(PROPOSAL_ERRORS.byKeyUnknown(k)); continue; }
          const val = typeof v === 'string' ? v.trim() : '';
          if (!val) continue;
          if (folderKeys.has(k)) { if (gitOn()) errors.push(PROPOSAL_ERRORS.byKeyFolder(k)); continue; }
          if (!isSyntacticRef(val)) { errors.push(PROPOSAL_ERRORS.badSource(val)); continue; }
          out[k] = val;
        }
        sourceBranchByKey = Object.keys(out).length ? out : null;
      }
    }

    let cardPlan = null;
    let planRead = null;
    if (inp.plan !== undefined && inp.plan !== null) {
      const n = normalizeRunPlan(inp.plan);
      if (!n.ok) errors.push(n.error);
      else {
        if ('text' in n.plan && n.plan.text.trim().length > RUN_PLAN_CARD_TEXT_MAX) errors.push(RUN_PLAN_ERRORS.cardText);
        if (inp.source !== undefined && inp.source !== null) errors.push(RUN_PLAN_ERRORS.tracker);
        if (str(inp.every)) errors.push(RUN_PLAN_ERRORS.repeat);
        const refusal = wf ? workflowPlanRefusal(wf) : null;
        if (refusal) errors.push(refusal);
      }
      if (n.ok && !errors.length) {
        try {
          planRead = await readPlan(n.plan, { projectDir: target.projectDir, projectKey: target.projectKey, workspaceId: target.workspaceId });
        } catch (err) { errors.push(err && err.message ? err.message : RUN_PLAN_ERRORS.shape); }
      }
      if (planRead) {
        const r = planRead;
        const runTitle = r.from === 'run' ? runTitleOf(r.run) : null;
        cardPlan = { from: r.from, name: r.name,
          ...(r.from === 'run' ? { run: r.run, ...(typeof runTitle === 'string' && runTitle ? { runTitle } : {}) } : {}),
          ...(r.from !== 'text' ? { path: r.path } : {}),
          files: (Array.isArray(r.files) ? r.files : []).map((f) => f.name),
          ...(r.from === 'text' ? { first: planFirstSentence(r.text), text: r.text } : {}) };
      }
    }

    const written = sanitizeTitle(typeof inp.title === 'string' ? inp.title : '')
      || sanitizeTitle(proseHead(brief.split(/\r?\n/)[0], 80));
    const title = capTitleWords(written)
      || (runSource ? sanitizeTitle(runSource.title || `${runSource.taskId}`) : '')
      || (planRead ? sanitizeTitle(planTitle(planRead.text, planRead.name)) : '')
      || 'Proposed run';
    const noBranch = none || scans;
    let featureBranch = noBranch ? null : typeof inp.featureBranch === 'string' ? sanitizeBranchName(inp.featureBranch) : '';
    let featureBranchDerived = false;
    if (!noBranch && !featureBranch) {
      const m = typeof cardId === 'string' ? CARD_HEX_RE.exec(cardId) : null;
      featureBranch = deriveBranchName({
        prompt: brief || title, title: written || title, pipelineId: m ? m[1] : '',
        ticket: runSource?.taskId || '', projectDir: target.projectDir || undefined,
      });
      featureBranchDerived = flagEnabled('smartRunNaming');
    }
    if (inp.sameAsSource !== undefined && inp.sameAsSource !== null && typeof inp.sameAsSource !== 'boolean') errors.push('sameAsSource must be true or false');
    const sameAsSource = !none && inp.sameAsSource === true;
    if (!sameAsSource && featureBranch && sourceBranch && featureBranch === sourceBranch) {
      errors.push(`featureBranch and sourceBranch are both "${sourceBranch}": to commit onto it, set sameAsSource: true (and drop featureBranch); otherwise name another feature branch`);
    }

    const scheduleAsked = ['when', 'every', 'after'].some((k) => str(inp[k])) || inp.sourceFromPrevious === true;
    const spec = none && scheduleAsked
      ? { ok: false, errors: [PROPOSAL_ERRORS.noProjectSchedule] }
      : resolveScheduleSpec({ ...inp, projectKey: target.projectKey || '', workspaceId: target.workspaceId || '' }, { nowMs, timeZone, defaults: scheduleDefaults, afterRef });
    if (!spec.ok) errors.push(...spec.errors);
    if (spec.ok && spec.schedule && spec.schedule.kind === 'after' && spec.schedule.sourceFromPrevious && (sourceBranch || (sourceBranchByKey && Object.keys(sourceBranchByKey).length))) {
      errors.push('sourceFromPrevious and sourceBranch / sourceBranchByKey cannot both be given');
    }

    const fromPrevious = spec.ok && spec.schedule && spec.schedule.kind === 'after' && spec.schedule.sourceFromPrevious;
    if (typeof sourceBranchNeeds === 'function' && !noBranch && !fromPrevious) {
      let needs = [];
      try { needs = (await sourceBranchNeeds(target, { sourceBranch, sourceBranchByKey })) || []; } catch { needs = []; }
      if (needs.length) {
        errors.push(target.target === 'project' ? PROPOSAL_ERRORS.sourceRequired(target.projectName)
          : PROPOSAL_ERRORS.sourceRequiredMembers(needs.map((n) => n.name)));
      }
    }

    if (typeof fixedSourceProblems === 'function' && !noBranch && !fromPrevious) {
      let problems = [];
      try { problems = (await fixedSourceProblems(target, { sourceBranch, sourceBranchByKey })) || []; } catch { problems = []; }
      errors.push(...problems);
    }

    let sourceRef = null;
    if (!errors.length && sourceBranch && target.target === 'project' && typeof resolveSourceRef === 'function') {
      let r = null;
      try { r = await resolveSourceRef(target.projectDir, sourceBranch, { projectKey: target.projectKey }); } catch { r = null; }
      if (r && r.ok && (r.remoteOnly || r.behind > 0 || r.stale)) {
        sourceRef = { ref: r.ref, remoteOnly: !!r.remoteOnly, behind: r.behind || 0, ...(r.stale ? { stale: true } : {}) };
      } else if (r && !r.ok && r.kind === 'missing') {
        errors.push(PROPOSAL_ERRORS.missingSource(sourceBranch, remoteName(target.projectKey)));
      } else if (r && !r.ok && r.kind === 'stale') {
        sourceRef = { ref: sourceBranch, remoteOnly: false, behind: 0, stale: true };
      }
    }

    const tagCheck = normaliseTags(inp.tags, { strict: true });
    for (const e of tagCheck.errors) errors.push(`tags: ${e}`);

    if (planning && size && size.person !== 'run' && taskSize(size) === 'large' && wf && !scans
      && target.target === 'project' && target.workMode !== 'folder' && !given(inp.plan) && !scheduleAsked && !spec.schedule
      && await plansFirstFits(wf)) errors.push(PROPOSAL_ERRORS.largeTask(taskSizeWords(size)));

    if (errors.length) return fail();
    const cardAttachments = pickCardAttachments(inp.attachmentIds, attachments);
    const named = [
      engine && 'engine', execEnv && 'execEnv', typeof inp.guardrailsId === 'string' && inp.guardrailsId.trim() && 'guardrails',
      cardNodes && Object.keys(cardNodes).length && 'models', cardPr && cardPr.open && 'pr', cardAttachments.length && 'attachments',
      tagCheck.tags.length && 'tags', cardPreset && 'preset', scanRunsGiven && inp.scanRunsNamed === true && 'scanRuns',
    ].filter(Boolean);
    const warning = proposalWarning(cardPicks);
    const handed = AUTH_STATES.has(authAnswer) ? authAnswer : process.env.WORCA_ASK_CLAUDE_AUTH;
    const usualScanRuns = () => (spec.schedule?.kind !== 'repeat' && firstScan(target.projectKey) ? SCAN_FIRST : SCAN_DEFAULT);
    const { decidesTopology } = capabilitiesOf(wf.id);
    const plainSavedRun = handed === 'signed-out' && !cardNodes && wf.auto !== true && !decidesTopology;
    const signedOutNote = plainSavedRun
      && (engine || resolveEngine(target.target === 'workspace' ? { workspace: true } : { projectDir: target.projectDir })) === 'claude';
    return {
      ok: true,
      ...(signedOutNote ? { notes: [PROPOSAL_ERRORS.signedOutPlain] } : {}),
      card: { ...target, workflowId: wf.id, workflowName: wf.name, guardrailsId, brief, title, sourceBranch, featureBranch, sourceBranchByKey,
        ...(scans ? { scanRuns: scanRunsGiven ? inp.scanRuns : usualScanRuns() } : {}),
        ...(featureBranchDerived ? { featureBranchDerived: true } : {}),
        note: cleanNote(inp.note), attachments: cardAttachments,
        ...(spec.schedule ? { schedule: spec.schedule } : {}),
        ...(tagCheck.tags.length ? { tags: tagCheck.tags } : {}),
        ...(runSource ? { source: runSource } : {}),
        ...(cardPlan ? { plan: cardPlan } : {}),
        ...(sourceWarning ? { sourceWarning } : {}),
        ...(engine ? { engine } : {}),
        ...(cardPr ? { pr: cardPr } : {}),
        ...(execEnv ? { execEnv } : {}),
        ...(sourceRef ? { sourceRef } : {}),
        ...(cardNodes && Object.keys(cardNodes).length ? { nodes: cardNodes } : {}),
        ...(cardWarnings.length ? { warnings: cardWarnings } : {}),
        ...(sameAsSource ? { sameAsSource: true } : {}),
        ...(cardPreset ? { preset: cardPreset } : {}),
        ...(named.length ? { named } : {}),
        ...(warning ? { warning } : {}) },
    };
  }
  return { validateProposal };
}

export const validateProposal = createProposalValidator({
  resolveSourceRef: (dir, name, { projectKey } = {}) =>
    resolveGitSourceRef(dir, name, { remote: effectiveSyncSettings(projectKey).remote }),
  remoteName: (projectKey) => effectiveSyncSettings(projectKey).remote,
  readPreset: async (id, opts) => readPresetRow(id, opts),
  sourceBranchNeeds: async (target, branches) => (branches.sourceBranch ? [] : branchNeeds(
    await targetsForBody(target.target === 'workspace' ? { workspaceId: target.workspaceId } : { projectDir: target.projectDir }), branches)
    .filter((n) => n.mode === 'require')),
  fixedSourceProblems: async (target, branches) => {
    if (branches.sourceBranch) return [];
    const entries = fixedSources(
      await targetsForBody(target.target === 'workspace' ? { workspaceId: target.workspaceId } : { projectDir: target.projectDir }), branches);
    const refusal = await fixedSourceRefusal(entries, {
      resolveRef: async (e) => {
        if (await isValidSourceRef(e.path, `refs/heads/${e.branch}`)) return { ok: true };
        const r = await resolveGitSourceRef(e.path, e.branch, { remote: effectiveSyncSettings(e.key).remote });
        return r && r.ok && !r.remoteOnly ? { ok: false } : r;
      } });
    if (!refusal) return [];
    const missing = entries.filter((e) => refusal.members.includes(e.key));
    return [target.target === 'project' ? PROPOSAL_ERRORS.fixedMissing(target.projectName, missing[0]?.branch)
      : PROPOSAL_ERRORS.fixedMissingMembers(missing)];
  },
  execEnvReady: defaultExecEnvReady(),
  planning: catalogPlanning(),
}).validateProposal;
