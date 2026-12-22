import { join, dirname, relative, basename, isAbsolute, resolve as resolvePath } from 'node:path';
import { mkdirSync, existsSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';

import {
  runClaude, MOCK_WRITER_ROLES, MOCK_ROLE_CLARIFY, MOCK_ROLE_DECOMPOSER,
} from '../claude-runner.mjs';
import { writeFileAtomic, writeFileAtomicSync } from '../fs-atomic.mjs';
import { readRegularText, readRegularTextSync } from '../regular-file.mjs';
import { planPath, reviewPath } from '../runs/run-create.mjs';
import { writeStepQuestions, writeClarify, appendAuditById } from '../runs/run-record.mjs';
import { byActor } from '../identity.mjs';
import { readAskFile, safeParseJson } from '../protocol.mjs';
import { prepareFormWithRepair, formAnswerValidator, splitSecretAnswers } from '../ask-forms.mjs';
import {
  taskHeader, buildSystemPrompt, resolveAgentBody, mockMarkers, runOpts,
  fanOutDirective, ctxParentModel, ctxFanOut, ctxSubagentModel, ctxSubagentEffort, ctxEndpointRouted, workspaceFanOutDirective, workspaceDiffInstruction,
  renderAnswers, siblingsBlock, diffInstruction, READ_WRITE_TOOLS, IMPLEMENTER_TOOLS, MEMORY_TOOLS,
  askFormsBlock,
} from '../phases.mjs';
import { SUBAGENT_MODELS } from '../model-env.mjs';
import { withCommentRule } from '../comment-rule.mjs';
import { AWAIT_PORT } from '../../shared/graph/constants.mjs';
import { withRecheck } from '../../shared/graph/verdict.mjs';
import { roleChecklistOf, genericRoleBrief, roleTargetOf } from '../../shared/graph/role-review-step.mjs';
import { requirementConcernBlock } from '../../shared/review/plan-concern.mjs';
import { criterionIds } from '../../shared/review/coverage.mjs';
import { runScriptExecution } from './script-runner.mjs';
import { applyLockdown, lockdownFor } from './agent-lockdown.mjs';
import { worcaHome } from '../projects.mjs';
import { cleanText } from '../../shared/graph/assemble.mjs';
import { BUSY_PROBE_MS, treeBusy, watchSpawns } from '../agent-tree.mjs';
import { SIDELOAD_REFUSAL_RE as SIDELOAD_REFUSED_RE } from '../skills-registry/host.mjs';
import { initVerdict } from '../model-guard.mjs';
import { parseJsonOr } from '../json-file.mjs';
import { deliveryWatch } from '../directions.mjs';

const AWAIT_ID = AWAIT_PORT.id;

const CLARIFY_ASK_KIND = MOCK_ROLE_CLARIFY;

export const VERDICT_CONTRACT =
  'The review JSON shape is { "issues": [ { "severity", "title", "detail", "location" } ], ' +
  '"summary" }. Use severities critical|major|minor|suggestion; only critical/major block the ' +
  'pipeline.\n\n';

function resolveTemplate(port, { ordinal, runCtx, prefix }) {
  const tpl = String(port.filename);
  const store = port.store || 'run';
  let version = null;
  const nextVersion = () => {
    if (version === null) {
      version = typeof runCtx.planVersion === 'function' ? Number(runCtx.planVersion()) || 1 : 1;
    }
    return version;
  };
  const name = tpl
    .replace(/\{cycle\}/g, String(ordinal))
    .replace(/\{base\}/g, String(runCtx.baseName || ''))
    .replace(/\{vsuffix\}/g, () => (nextVersion() > 1 ? `-v${nextVersion()}` : ''));

  if (store !== 'project') return { path: join(runCtx.pipelineDir, prefix + name), store };

  if ((port.artifactKind || port.id) === 'plan') {
    const v = tpl.includes('{vsuffix}') ? nextVersion() : 1;
    return {
      path: planPath(runCtx.projectDir, prefix + String(runCtx.baseName || ''), v, runCtx.datePrefix, runCtx.workspaceKey, { projectKey: runCtx.storeKey }),
      store,
    };
  }
  const m = /^\{base\}-(.+)\.md$/.exec(tpl);
  const kind = m ? m[1] : (port.artifactKind || port.id);
  return {
    path: reviewPath(runCtx.projectDir, runCtx.baseName, runCtx.datePrefix, prefix + kind, runCtx.workspaceKey, { projectKey: runCtx.storeKey }),
    store,
  };
}

function dupPrefix(node, runCtx) {
  const dup = runCtx && runCtx.duplicateKey ? `${node.id}-` : '';
  const slice = runCtx && runCtx.slice ? `${runCtx.slice}-` : '';
  return dup + slice;
}

function combinePath(node, ordinal, runCtx) {
  return join(runCtx.pipelineDir, `combine-${node.id}-c${ordinal}.md`);
}

function tasksDirOf(runCtx) {
  return join(String(runCtx?.pipelineDir || ''), 'tasks');
}

export function allocateOutputs({ node, ports, executionId, ordinal = 1, runCtx = {} }) {
  const out = {};
  if (node?.kind === 'combine') {
    out.out = { path: combinePath(node, ordinal, runCtx), store: 'run' };
    return out;
  }
  const prefix = dupPrefix(node, runCtx);
  const byTemplate = new Map();
  for (const port of ports?.outputs || []) {
    if (!port || !port.filename) continue;
    const cacheKey = JSON.stringify([port.store || 'run', port.filename]);
    if (!byTemplate.has(cacheKey)) {
      byTemplate.set(cacheKey, resolveTemplate(port, { ordinal, runCtx, prefix }));
    }
    out[port.id] = byTemplate.get(cacheKey);
  }
  return out;
}

export function allocateVerdict({ node, ports, ordinal = 1, runCtx = {} }) {
  const filename = ports?.verdict?.filename;
  if (!filename) return null;
  const { path } = resolveTemplate(
    { id: 'verdict', filename, store: 'run' },
    { ordinal, runCtx, prefix: dupPrefix(node, runCtx) },
  );
  return { path };
}

function detachedWorkspace(ctx) {
  return !!(ctx?.runRoot) && (ctx?.workspace?.projects || []).length > 0;
}

export function changesInstruction(ctx) {
  if (ctx?.workMode === 'folder' && !(ctx?.workspace?.projects || []).length) {
    return `in \`${join(ctx.pipelineDir, 'changes.patch')}\`, a unified diff of everything the run changed — there is no git in this run`;
  }
  if (ctx?.workMode === 'none') return 'by reading the files in your cwd (there is no repository: every file there was made by this run)';
  const perMember = detachedWorkspace(ctx) ? workspaceDiffInstruction(ctx) : '';
  return perMember
    ? 'in EVERY member checkout — your cwd is the worca-cc run root, not a repository, so ' +
      'inspect each member on its own:\n\n' + perMember + '\n\n'
    : 'via `git diff` in your cwd';
}

const INPUT_RENDERERS = {
  file: (t) => t.path || null,
  answers: (t) => (t.path ? `${t.path} (the clarifying questions and the answers already given)` : null),
  'fix-review': (t) => (t.path
    ? `${t.path} (the review to address — fix EVERY critical and major issue)`
    : null),
  worktree: (t, ctx) => (detachedWorkspace(ctx) ? workspaceDiffInstruction(ctx) : diffInstruction(ctx)),
};

export function portIoBlock({ node, ports, bindings = {}, outputs = {}, verdict = null, ctx = {} }) {
  const inLines = [];
  for (const port of ports?.inputs || []) {
    if (!port || port.id === AWAIT_ID) continue;
    const token = bindings[port.id];
    if (!token) continue;
    const render = INPUT_RENDERERS[port.as || 'file'] || INPUT_RENDERERS.file;
    const target = render(token, ctx);
    if (!target) continue;
    inLines.push(`- **${port.id}** (${token.type || port.type}) -> ${target}`);
  }
  const outLines = [];
  const byPath = new Map();
  for (const port of ports?.outputs || []) {
    const path = outputs[port?.id]?.path;
    if (!path) continue;
    if (!byPath.has(path)) byPath.set(path, []);
    byPath.get(path).push(port.id);
  }
  for (const [path, ids] of byPath) {
    const also = ids.slice(1).map((id) => `**${id}**`).join(', ');
    outLines.push(`- Write **${ids[0]}**${also ? ` (also ${also})` : ''} to: ${path}`);
  }
  if (verdict?.path) {
    outLines.push(`- Write the **verdict** JSON (machine-readable) to: ${verdict.path}`);
  }
  return (
    '## Ports (this run)\n\n' +
    '### Inputs\n\n' +
    (inLines.length ? inLines.join('\n') : '- (none — work from the request above)') +
    '\n\n### Outputs\n\n' +
    (outLines.length ? outLines.join('\n') : '- (none — report your findings as your final message)') +
    '\n\n'
  );
}

export function selectMode({ ports, bindings = {}, freshPorts }) {
  const fresh = new Set(Array.isArray(freshPorts) ? freshPorts : Object.keys(bindings));
  for (const port of ports?.inputs || []) {
    if (!port || port.id === AWAIT_ID || !port.directive) continue;
    if (!fresh.has(port.id) || !bindings[port.id]) continue;
    return { mode: port.id, directives: [{ id: port.id, directive: String(port.directive), token: bindings[port.id] }] };
  }
  return { mode: null, directives: [] };
}

function modeBlock({ mode, directives }) {
  if (!directives.length) return '';
  return (
    `Mode: ${mode}\n\n` +
    directives
      .map((d) => d.directive.trim() + '\n\n' + (d.token?.path ? `${d.id}: ${d.token.path}\n\n` : ''))
      .join('')
  );
}

export function taskSourcedPorts(template, nodeId) {
  const kinds = new Map((template?.nodes || []).map((n) => [n.id, n.kind]));
  const out = new Set();
  for (const w of template?.wires || []) {
    if (w?.to?.node === nodeId && kinds.get(w?.from?.node) === 'task') out.add(w.to.port);
  }
  return out;
}

export function expandsOutputPort(template, portsFn, nodeId) {
  const byId = new Map((template?.nodes || []).map((n) => [n.id, n]));
  for (const w of template?.wires || []) {
    if (w?.from?.node !== nodeId) continue;
    const target = byId.get(w?.to?.node);
    if (!target) continue;
    const input = (portsFn(target)?.inputs || []).find((i) => i.id === w.to.port);
    if (input?.expands) return w.from.port;
  }
  return null;
}

export function normalizeDecomposition(raw) {
  const phases = [];
  for (const ph of Array.isArray(raw?.phases) ? raw.phases : []) {
    const ordinal = Number(ph?.ordinal);
    if (!Number.isFinite(ordinal)) continue;
    const tasks = (Array.isArray(ph?.tasks) ? ph.tasks : [])
      .filter((t) => t && t.id && t.file)
      .map((t) => ({ id: String(t.id), title: t.title == null ? null : String(t.title), file: String(t.file) }));
    if (!tasks.length) continue;
    phases.push({ ordinal, tasks });
  }
  phases.sort((a, b) => a.ordinal - b.ordinal);
  return { phases };
}

export const MAX_DECOMPOSITION_TASKS = 50;
const TASK_ID_RE = /^[A-Za-z0-9_-]{1,40}$/;

export function decompositionProblems(raw, pipelineDir) {
  const problems = [];
  const ids = new Set();
  const ordinals = new Set();
  let count = 0;
  const root = resolvePath(String(pipelineDir || '.'));
  for (const ph of Array.isArray(raw?.phases) ? raw.phases : []) {
    const tasks = (Array.isArray(ph?.tasks) ? ph.tasks : []).filter((t) => t && t.id && t.file);
    if (!tasks.length) continue;
    if (typeof ph.ordinal !== 'number' || !Number.isInteger(ph.ordinal) || ph.ordinal < 1) {
      problems.push(`phase ordinal ${JSON.stringify(ph.ordinal)} is not a positive integer`);
    } else if (ordinals.has(ph.ordinal)) problems.push(`duplicate ordinal ${ph.ordinal}`);
    else ordinals.add(ph.ordinal);
    for (const t of tasks) {
      count += 1;
      const id = String(t.id);
      if (!TASK_ID_RE.test(id)) problems.push(`task id ${JSON.stringify(id)} must match ${TASK_ID_RE}`);
      else if (ids.has(id)) problems.push(`duplicate task id "${id}"`);
      ids.add(id);
      const rel = relative(root, resolvePath(root, String(t.file)));
      if (!rel || rel.startsWith('..') || isAbsolute(rel)) problems.push(`task "${id}" file ${JSON.stringify(String(t.file))} is outside the pipeline directory`);
    }
  }
  if (count > MAX_DECOMPOSITION_TASKS) problems.push(`${count} tasks; at most ${MAX_DECOMPOSITION_TASKS} per decomposition`);
  return problems;
}

export async function readDecomposition(path) {
  if (!path) return { phases: [] };
  try {
    const raw = safeParseJson(await readRegularText(path));
    return Object.defineProperty(normalizeDecomposition(raw), 'raw', { value: raw, enumerable: false });
  } catch {
    return { phases: [] };
  }
}

export function resolveMockRole({ meta, expandsPort = null }) {
  const declared = meta?.mockRole;
  if (declared && MOCK_WRITER_ROLES.has(declared)) return declared;
  if (meta?.runnerType === 'clarifier') return MOCK_ROLE_CLARIFY;
  if (expandsPort) return MOCK_ROLE_DECOMPOSER;
  if (meta?.verdict) return 'generic-verifier';
  return 'generic-producer';
}

import { readVerdict, checkVerdict, clearAllocated, assertOutputsWritten, publishable } from './exec-io.mjs';
import { createScopeWatch, outsideWarning, scopeRecord, writeExecManifest } from './exec-manifest.mjs';
export { readVerdict, publishable };

function baseInstruction(runnerType, meta = null) {
  if (runnerType === 'verifier') {
    return 'You are a verifier. Inspect the inputs below exactly as your role instructions describe, ' +
      'then write a human-readable review markdown AND a machine-readable review JSON.';
  }
  if (runnerType === 'clarifier') {
    const clarify = 'Identify the decisions you cannot safely resolve from the task text or the real ' +
      'codebase — including things a downstream agent would otherwise silently assume. For ' +
      'each, produce one conceptual question with 2 to 4 options and a free-text fallback. Ask ' +
      'only what materially changes the plan (up to 8 questions); never pad, and never split one ' +
      'decision. For low-impact details, pick a sensible default rather than asking. If you have ' +
      'no material open questions, write { "questions": [] } to that same path.';
    const forms = askFormsBlock(meta?.ask?.forms);
    return forms ? `${clarify}\n\n${forms}` : clarify;
  }
  return 'You are a pipeline agent. Read every input below, do your job exactly as your role ' +
    'instructions describe, and write EVERY declared output to its exact path.';
}

function answersPortOf(ports) {
  return (ports?.outputs || []).find((p) => p?.type === 'json') || null;
}

function substituteHints(raw, ctx) {
  const hints = String(raw || '').trim();
  if (!hints) return '';
  return hints
    .replace(/\{pipelineDir\}/g, String(ctx.runCtx?.pipelineDir || ctx.pipelineDir || ''))
    .replace(/\{cycle\}/g, String(ctx.ordinal ?? ctx.cycle ?? 1))
    .replace(/\{diffInstruction\}/g, () => changesInstruction(ctx))
    .replace(/\{workflowSteps\}/g, () => workflowStepsText(ctx.workflowSteps, ctx.node?.id));
}

/** Generic script steps whose program lives in the node's settings, not in a definition file. */
const INLINE_SCRIPT_KEYS = new Set(['shell', 'js', 'py']);

/** The agent and script steps of a resolved graph, in template order, as plain data a prompt renders: id, kind, key,
 *  display name, description and the absolute path of the step's definition (the agent's .md, the script's program), so
 *  an agent can read what each step uses. `resolved` is the orchestrator's `this.resolved` (`nodeCtx`/`nodes` keyed
 *  by node id) or any `{ template, nodes }` of that shape. */
export function workflowStepsOf(resolved) {
  const cells = resolved?.nodeCtx || resolved?.nodes || {};
  return (resolved?.template?.nodes || [])
    .filter((n) => n && (n.kind === 'agent' || n.kind === 'script'))
    .map((n) => {
      const m = (Object.hasOwn(cells, n.id) && cells[n.id]?.meta) || {};
      return {
        id: n.id,
        kind: n.kind,
        key: n.key || '',
        name: m.displayName || n.key || n.id,
        description: typeof m.description === 'string' ? m.description : '',
        // Inline js/py/shell steps point at the shared runner, not the step's program (that is in the node's settings).
        source: n.kind === 'script' && INLINE_SCRIPT_KEYS.has(n.key) ? null : (m.agentPath || m.scriptPath || null),
      };
    });
}

/** `{workflowSteps}`: one line per step; `selfId` marks the step reading it. Names and descriptions can come from a
 *  plugin, so they are cleaned (one line, no control or escape characters) like Auto's cards. */
export function workflowStepsText(steps, selfId) {
  if (!Array.isArray(steps) || !steps.length) return '(the steps of this run\'s workflow are not available; work from the request alone)';
  return steps.map((s) => {
    const about = s.description ? `: ${cleanText(s.description, 300)}` : '';
    const src = s.source ? ` Definition: \`${s.source}\`.` : '';
    return `- \`${s.id}\` ${s.kind} \`${s.key}\` · ${cleanText(s.name, 80)}${s.id === selfId ? ' (this step)' : ''}${about}${src}`;
  }).join('\n');
}

const joinHints = (a, b) => [a, b].map((s) => String(s || '').trim()).filter(Boolean).join('\n\n');

function decompositionContractBlock(expandsPort, runCtx) {
  if (!expandsPort) return '';
  return (
    `Write each task file under: ${tasksDirOf(runCtx)}/ (name them p<phase>-t<n>-<kebab-title>.md)\n` +
    'The manifest shape is { "phases": [ { "ordinal", "tasks": [ { "id", "title", "file" } ] } ] }. ' +
    'Use id "p<ordinal>t<n>" and a pipeline-dir-relative "file" path.\n\n'
  );
}

function markersFor({ role, ordinal, runCtx, outputs, verdict, bindings, ports, expandsPort, priorCount, perspective, planText, requirementsText, roleSpec }) {
  const markers = { MOCK_ROLE: role, MOCK_CYCLE: ordinal, MOCK_BASE: runCtx.baseName };
  if (role === MOCK_ROLE_CLARIFY) {
    markers.MOCK_OUT = outputs[answersPortOf(ports)?.id]?.path;
    markers.MOCK_PRIOR = priorCount;
  } else if (role === MOCK_ROLE_DECOMPOSER) {
    markers.MOCK_OUT = outputs[expandsPort]?.path;
    markers.MOCK_TASKS_DIR = tasksDirOf(runCtx);
  } else {
    const paths = [...new Set(Object.values(outputs).map((o) => o?.path).filter(Boolean))];
    markers.MOCK_OUT = paths[0];
    if (role === 'generic-producer') markers.MOCK_OUTS = paths.slice(1).join('|');
  }
  if (verdict?.path) markers.MOCK_JSON = verdict.path;
  const primaryIn = (ports?.inputs || [])
    .filter((p) => p && p.id !== AWAIT_ID)
    .map((p) => bindings[p.id]?.path)
    .find(Boolean);
  if (primaryIn) markers.MOCK_IN = primaryIn;
  markers.MOCK_PERSPECTIVE = perspective || '';
  markers.MOCK_CHECKLIST = perspective ? (roleChecklistOf(roleSpec)?.items(perspective, planText || '', requirementsText || '') || []).join(',') : '';
  markers.MOCK_FINDINGS = bindings.findings?.path || '';
  return markers;
}

function roleBriefFor(ctx) {
  const spec = ctx.roleSpec;
  const provider = roleChecklistOf(spec);
  const concerns = ctx.bindings?.requirements && roleTargetOf(spec).requirementConcerns
    ? requirementConcernBlock(criterionIds(ctx.roleRequirementsText || '')) : '';
  if (provider) return provider.brief(ctx.role, ctx.rolePlanText || '', { houseBrief: ctx.houseBrief }) + concerns;
  return genericRoleBrief(spec.roles.find((r) => r.key === ctx.role) || { key: ctx.role, label: ctx.role }, spec.target) + concerns;
}

export function buildAgentPrompt(ctx) {
  const { node, bindings = {}, trigger = {}, ordinal = 1, runCtx = {} } = ctx;
  const ports = ctx.ports || {};
  const meta = ctx.meta || ports;
  const outputs = ctx.outputs || {};
  const verdict = ctx.verdict || null;
  const expandsPort = ctx.expandsPort ?? null;

  const fromTask = ctx.taskSourcedPorts instanceof Set
    ? ctx.taskSourcedPorts
    : taskSourcedPorts(ctx.template || {}, node?.id);
  const taskBound = Object.keys(bindings).some((id) => fromTask.has(id));
  const headerCtx = {
    ...ctx,
    isEntry: taskBound || meta.wantsRequest === true,
    inputs: {},
    extras: taskBound ? (ctx.extras || []) : [],
  };

  const relative = detachedWorkspace(ctx);
  const routed = ctxEndpointRouted(ctx);
  const hints = substituteHints(joinHints(meta.promptHints, node?.config?.promptHints), ctx);
  const title = meta.displayName || node?.key || node?.id || 'agent';
  const roleBrief = ctx.role ? roleBriefFor(ctx) : '';
  const siblings = ctx.slice && !ctx.role ? siblingsBlock(ctx.slice.siblings, { code: meta.sideEffect === 'code' }) : '';
  const answersBlock = (ports.inputs || []).some((p) => p?.as === 'answers')
    ? '## Clarifications already answered\n\n' + renderAnswers(ctx.priorAnswers || []) + '\n'
    : '';

  return (
    taskHeader(headerCtx, title) +
    '\n## What to do\n\n' +
    baseInstruction(meta.runnerType, meta) + '\n\n' +
    (hints ? hints + '\n\n' : '') +
    roleBrief +
    modeBlock(selectMode({ ports, bindings, freshPorts: trigger.freshPorts })) +
    fanOutDirective(ctxFanOut(ctx), { omitProjectAgents: relative, subagentModel: ctxSubagentModel(ctx), endpointRouted: routed, investigator: !!ctxSubagentEffort(ctx), engine: node?.engine, personalOff: ctx?.pluginsOff === true, parentModel: ctxParentModel(ctx) }) +
    workspaceFanOutDirective(meta.workspaceStrategy, ctx.workspace, { relative, endpointRouted: routed, serial: node?.noSubagents === true, code: meta.sideEffect === 'code' }) +
    (siblings ? siblings + '\n' : '') +
    portIoBlock({ node, ports, bindings, outputs, verdict, ctx }) +
    decompositionContractBlock(expandsPort, runCtx) +
    answersBlock +
    (verdict?.path ? VERDICT_CONTRACT : '') +
    mockMarkers(markersFor({
      role: ctx.mockRole || resolveMockRole({ meta, expandsPort }),
      ordinal, runCtx, outputs, verdict, bindings, ports,
      expandsPort,
      priorCount: (ctx.priorAnswers || []).length,
      perspective: ctx.role || null, planText: ctx.rolePlanText, requirementsText: ctx.roleRequirementsText, roleSpec: ctx.role ? ctx.roleSpec : null,
    }))
  );
}

async function readJsonMaybe(path) {
  try { return parseJsonOr(await readRegularText(path), null); } catch { return null; }
}

async function readPriorAnswers(ports, bindings = {}) {
  const port = (ports?.inputs || []).find((p) => p?.as === 'answers');
  const path = port ? bindings[port.id]?.path : null;
  if (!path) return [];
  const json = await readJsonMaybe(path);
  if (json && typeof json === 'object' && typeof json.form === 'string' && json.values && typeof json.values === 'object') {
    return Object.entries(json.values).map(([field, value]) => ({
      id: field,
      question: field,
      choice: typeof value === 'string' ? value : JSON.stringify(value),
    }));
  }
  return Array.isArray(json?.answers) ? json.answers : [];
}

export function toolsForMeta(meta) {
  // A locked-down agent (agent-lockdown.mjs): exactly its own set, never the side-effect default.
  const lock = lockdownFor(meta?.key);
  if (lock) return [...lock.tools];
  if (meta?.sideEffect === 'code') return IMPLEMENTER_TOOLS;
  if (meta?.sideEffect === 'memory') return MEMORY_TOOLS;
  return READ_WRITE_TOOLS;
}

async function prepare(ctx) {
  const { node, ordinal = 1, runCtx = {} } = ctx;
  const ports = ctx.ports || {};
  const meta = ctx.meta || ports;
  const outputs = ctx.outputs
    || allocateOutputs({ node, ports, executionId: ctx.executionId, ordinal, runCtx });
  const verdict = ctx.verdict !== undefined
    ? ctx.verdict
    : allocateVerdict({ node, ports, ordinal, runCtx });
  const expandsPort = ctx.expandsPort !== undefined
    ? ctx.expandsPort
    : (ctx.template && ctx.portsFn ? expandsOutputPort(ctx.template, ctx.portsFn, node.id) : null);
  const mockRole = ctx.role ? roleTargetOf(ctx.roleSpec).mockRole : resolveMockRole({ meta, expandsPort });
  const priorAnswers = Array.isArray(ctx.priorAnswers)
    ? ctx.priorAnswers
    : await readPriorAnswers(ports, ctx.bindings);

  const role = node?.key || node?.kind || 'agent';
  const body = resolveAgentBody(ctx, node?.key);
  if (!String(body || '').trim()) {
    console.warn(`[executor] node "${node?.id}": no agent .md body resolved, running with an empty system prompt`);
  }
  const systemPrompt = buildSystemPrompt(ctx.toolInstruction, withCommentRule(body, meta), role, ctx.workspace, ctx.memoryBlock);
  const full = { ...ctx, ports, meta, outputs, verdict, expandsPort, mockRole, priorAnswers };
  const prompt = buildAgentPrompt(full);
  const allowedTools = toolsForMeta(meta);
  const storedPin = ctxSubagentModel(ctx);
  const pinIgnoredWarning = ctxFanOut(ctx) && ctxEndpointRouted(ctx) && SUBAGENT_MODELS.includes(storedPin)
    ? `sub-agent model pin "${storedPin}" ignored: ${node?.key || node?.id || 'agent'} runs on an ` +
      `endpoint-routed model (${JSON.stringify(ctx.claudeOpts?.model ?? '')}), children run without an explicit model`
    : null;
  return { full, ports, meta, outputs, verdict, role, systemPrompt, prompt, allowedTools, pinIgnoredWarning };
}

export const _testing = { runClaude: null, treeBusy: null };

export function memberInfo(full) {
  const f = full || {};
  const ordinal = f.ordinal ?? 1;
  const name = f.meta?.displayName || f.node?.key || f.nodeId || 'Agent';
  return { nodeId: f.nodeId ?? f.node?.id ?? null, executionId: f.executionId, ordinal, label: `${name} · cycle ${ordinal}`,
    model: f.claudeOpts?.model || null, effort: f.claudeOpts?.effort || null, fanOut: ctxFanOut(f) };
}

async function spawnAgent(full, { role, prompt, systemPrompt, allowedTools }) {
  // A locked-down agent (agent-lockdown.mjs): the exact built-in set, its denies on every engine, the write and read
  // guards, no MCP server, plugin or extra dir. Every spawn (a run, a form repair, a clarifier) passes here.
  const opts = applyLockdown(runOpts(full, { role, prompt, systemPrompt, allowedTools }), full, { worcaHome: lockdownFor(full?.meta?.key) ? worcaHome() : null });
  let sessionId = null;
  let sawInit = false;
  const said = [];
  const limit = timeLimitGuard(nodeTimeLimits(full), opts.signal, full.node?.id);
  const envModel = opts.modelEnv?.ANTHROPIC_MODEL;
  const modelGuard = initModelGuard(full.claudeOpts?.modelGuard, limit.signal,
    typeof envModel === 'string' ? envModel.trim() || undefined : undefined);
  opts.signal = modelGuard ? modelGuard.signal : limit.signal;
  const scope = createScopeWatch(full);
  const startedAt = new Date().toISOString();
  let initModel = null;
  let outcome = 'ok';
  let failure = null;
  const inner = opts.onEvent;
  const directions = deliveryWatch(full.onDirectionsDelivered);
  opts.onEvent = (e) => {
    limit.touch();
    scope.observe(e);
    directions.see(e);
    if (e?.type === 'session' && e.model && !initModel) {
      initModel = String(e.model);
      const note = modelGuard ? modelGuard.check(initModel) : null;
      if (note) e = { ...e, modelNote: note };
    }
    if (e?.type === 'session' && e.sessionId) sessionId = String(e.sessionId);
    if (e?.type === 'session' || (e?.type === 'system' && e.raw?.subtype === 'init')) sawInit = true;
    if (e?.type === 'log' && typeof e.text === 'string' && said.length < 20) said.push(e.text.slice(0, 500));
    if (typeof inner === 'function') inner(e);
  };
  const run = full.sessionHost ? (o) => full.sessionHost.run(o, memberInfo(full)) : (_testing.runClaude || runClaude);
  try {
    const { text } = await watchSpawns(limit.watch, () => run(opts));
    if (modelGuard?.error) throw modelGuard.error;
    directions.answered();
    return { text, sessionId, scope: scope.result({ sessionId }) };
  } catch (err) {
    outcome = 'error'; failure = limit.error || modelGuard?.error || err;
    if (limit.error) throw limit.error;
    if (modelGuard?.error) throw modelGuard.error;
    if (!opts.pluginDirs?.length || sawInit || !SIDELOAD_REFUSED_RE.test([String(err?.message || err), ...said].join('\n'))) throw err;
    if (typeof full.onSkillSideloadRefused === 'function') full.onSkillSideloadRefused();
    try {
      const { text } = await watchSpawns(limit.watch, () => run({ ...opts, pluginDirs: undefined }));
      outcome = 'ok'; failure = null;
      directions.answered();
      return { text, sessionId, scope: scope.result({ sessionId }) };
    } catch (again) { failure = limit.error || again; throw failure; }
  } finally {
    limit.stop();
    const { notable: outside, expected: outsideExpected } = scope.result({ sessionId });
    if (outside.length && typeof inner === 'function') { try { inner({ type: 'scope', paths: outside }); } catch {} }
    await writeExecManifest(full, { opts, prompt, systemPrompt, sessionId, initModel, startedAt, outcome, error: failure, outside, outsideExpected });
  }
}

function initModelGuard(guard, outer, wire) {
  if (!guard || typeof guard !== 'object') return null;
  const ac = new AbortController();
  const g = { error: null, signal: outer ? AbortSignal.any([outer, ac.signal]) : ac.signal, done: false };
  g.check = (init) => {
    if (g.done || outer?.aborted) return null;
    g.done = true;
    const v = initVerdict({ requested: guard.requested, init, source: guard.source, step: guard.step || guard.nodeId || 'the step',
      confirmed: guard.confirmed, premium: guard.premium || (() => false), routed: guard.routed || (() => false), wire });
    if (!v.pause) return v.note || null;
    g.error = Object.assign(new Error(v.detail), {
      errorClass: 'model_confirm',
      modelConfirm: { nodeId: guard.nodeId ?? null, stepKey: guard.stepKey ?? null, model: init, requested: guard.requested ?? null, at: 'init' },
    });
    ac.abort(g.error);
    return null;
  };
  return g;
}

const minutesOf = (v) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : null);

export function nodeTimeLimits(ctx) {
  const cfg = ctx?.node?.config || {};
  const ms = (v) => { const m = minutesOf(v); return m == null ? null : Math.max(1, Math.round(m * 60000)); };
  return { wallMs: ms(cfg.timeLimitMinutes), idleMs: ms(cfg.idleLimitMinutes) };
}

const MAX_TIMER_MS = 2 ** 31 - 1;
const timerMs = (ms) => Math.min(ms, MAX_TIMER_MS);

const fmtMinutes = (ms) => (ms >= 60000 ? `${Math.round(ms / 60000)} min` : `${Math.max(1, Math.round(ms / 1000))} s`);

function timeLimitGuard({ wallMs, idleMs }, outer, nodeId) {
  const ac = new AbortController();
  const limited = wallMs != null || idleMs != null;
  const guard = { error: null, signal: outer && limited ? AbortSignal.any([outer, ac.signal]) : (outer || ac.signal) };
  const hit = (code, text) => {
    if (guard.error || outer?.aborted) return;
    guard.error = Object.assign(new Error(`${nodeId || 'agent'}: ${text}`),
      { code, errorClass: 'time_limit' });
    ac.abort(guard.error);
  };
  const where = 'set on this node in the workflow editor, where it can be raised or cleared';
  const wall = wallMs == null ? null
    : setTimeout(() => hit('NODE_TIME_LIMIT', `ran past its ${fmtMinutes(wallMs)} time limit (${where})`), timerMs(wallMs)).unref();
  let idle = null;
  let stopped = false;
  let pid = null;
  let armed = 0;
  let lastOutput = Date.now();
  const probeMs = idleMs == null ? null : Math.min(BUSY_PROBE_MS, Math.max(1000, Math.round(idleMs / 4)));
  const arm = () => {
    if (stopped || idleMs == null) return;
    armed++;
    if (idle) clearTimeout(idle);
    idle = setTimeout(() => void idleHit(), timerMs(idleMs)).unref();
  };
  const idleHit = async () => {
    const at = armed;
    if (pid != null) {
      let busy = false;
      try { busy = await (_testing.treeBusy || treeBusy)(pid, { signal: guard.signal, probeMs }); } catch {}
      if (stopped || at !== armed) return;
      if (busy) { arm(); return; }
    }
    hit('NODE_IDLE_LIMIT', `no output for ${fmtMinutes(Date.now() - lastOutput)} (idle limit ${fmtMinutes(idleMs)}, ${where})`);
  };
  guard.touch = () => { if (!stopped) lastOutput = Date.now(); arm(); };
  guard.watch = (p) => { pid = p; };
  guard.touch();
  guard.stop = () => { stopped = true; if (wall) clearTimeout(wall); if (idle) clearTimeout(idle); };
  return guard;
}

export async function runAgentExecution(ctx) {
  const { full, ports, meta, outputs, verdict, role, systemPrompt, prompt, allowedTools, pinIgnoredWarning } = await prepare(ctx);
  if (!ctx.resumeSessionId) await clearAllocated({ outputs, verdict, bindings: ctx.bindings });
  const { text, sessionId, scope = { notable: [], expected: [] } } = await spawnAgent(full, { role, prompt, systemPrompt, allowedTools });
  const review = verdict?.path ? withRecheck(await readVerdict(verdict.path), ctx.ordinal ?? 1) : null;
  const warnings = [];
  const scopeNotice = scopeRecord(ctx, scope);
  const asked = ctx.questionsFile ? (await readAskFile(ctx.questionsFile)).kind !== 'none' : false;
  if (!asked) {
    checkVerdict(ctx, verdict?.path, review, warnings);
    await assertOutputsWritten(ctx, ports, outputs, review);
  }
  if (pinIgnoredWarning) warnings.push(pinIgnoredWarning);
  return {
    summary: (text || '').trim() || `${meta.displayName || ctx.node?.key || 'Agent'} completed.`,
    outputs: publishable(ports, outputs),
    verdict: review,
    warnings,
    ...(scopeNotice ? { scope: scopeNotice, scopeLine: outsideWarning(ctx, scope.notable) } : {}),
    sessionId,
    prompt,
    systemPrompt,
  };
}

function normalizeAnswers(payload, questions) {
  if (payload && typeof payload === 'object' && typeof payload.form === 'string' && payload.values) return [];
  const arr = Array.isArray(payload?.answers) ? payload.answers : Array.isArray(payload) ? payload : [];
  const byId = new Map();
  for (const a of arr) if (a && a.id != null) byId.set(String(a.id), String(a.choice ?? ''));
  return (questions || []).map((q) => ({
    id: q.id,
    question: q.question || '',
    choice: byId.has(q.id) ? byId.get(q.id) : (q.options && q.options.find((o) => o && o.trim())) || '',
  }));
}

async function prepareClarifierForm({ full, meta, node, ordinal, answersPath, payload, warnings, spawn, sessionId: first = null }) {
  let sessionId = first || null;
  const who = meta.displayName || node.key;
  const gate = await prepareFormWithRepair({
    meta, payload, cwd: full.projectDir, pipelineDir: full.runCtx?.pipelineDir || full.pipelineDir,
    askId: `${CLARIFY_ASK_KIND}-${node.id}-${ordinal}`, file: answersPath,
    respawn: async (formRepair) => {
      const again = await spawnAgent({ ...full, resumeSessionId: sessionId || full.resumeSessionId, formRepair }, spawn);
      sessionId = again.sessionId ?? sessionId;
    },
    report: ({ kind, form, why }) => {
      warnings.push(kind === 'refused' ? `${who}: form "${form}" was refused: ${why}`
        : `${who}: form "${form}" downgraded to a free-text question after two refusals.`);
    },
  });
  return { ...gate, sessionId };
}

export async function runClarifierExecution(ctx) {
  const { node, ordinal = 1 } = ctx;
  const { full, ports, meta, outputs, role, systemPrompt, prompt, allowedTools, pinIgnoredWarning } = await prepare(ctx);
  const answersPort = answersPortOf(ports);
  const answersPath = outputs[answersPort?.id]?.path;
  if (!answersPath) throw new Error(`clarifier node "${node?.id}": no json output port to write the questions to`);

  let sessionId;
  if (!ctx.resumeSessionId) await clearAllocated({ outputs, bindings: ctx.bindings });
  ({ sessionId } = await spawnAgent(full, { role, prompt, systemPrompt, allowedTools }));

  const payload = await readAskFile(answersPath);
  const ask = typeof ctx.ask === 'function' ? ctx.ask : null;
  const warnings = pinIgnoredWarning ? [pinIgnoredWarning] : [];
  if (payload.malformed || (payload.kind === 'none' && existsSync(answersPath))) {
    warnings.push(`${node.id}: the clarifier wrote ${basename(answersPath)}, but no questions could be read from it, continuing without asking`);
  }
  let questions = payload.kind === 'questions' ? payload.questions : [];

  if (payload.kind === 'form') {
    const gate = await prepareClarifierForm({
      full, meta, node, ordinal, answersPath, payload, warnings,
      spawn: { role, systemPrompt, allowedTools, prompt },
      sessionId,
    });
    if (gate.ask) {
      const answered = await (ask
        ? ask({
          id: `${CLARIFY_ASK_KIND}-${node.id}-${ordinal}`,
          kind: 'form', origin: 'clarify', nodeId: node.id, agent: meta.displayName || node.key,
          askId: gate.ask.askId, form: gate.ask.form, version: gate.ask.version, title: gate.ask.title,
          surface: gate.ask.surface,
          data: gate.ask.data, layout: gate.ask.layout, answerSchema: gate.ask.answerSchema,
          fileRefs: gate.ask.fileRefs, files: gate.ask.files,
          autoValues: gate.autoValues, validate: formAnswerValidator(gate.ask),
        })
        : Promise.resolve({ form: gate.ask.form, version: gate.ask.version, values: gate.autoValues || {} }));
      const rawValues = (answered && typeof answered === 'object' && answered.values) || {};
      const { values, held } = splitSecretAnswers(rawValues, gate.secrets);
      if (ctx.runCtx?.secretEnv && Object.keys(held).length) Object.assign(ctx.runCtx.secretEnv, held);
      if (ctx.pipelineId) {
        await writeStepQuestions(ctx.pipelineId, ctx.executionId, ordinal, {
          agentKey: node?.key, nodeId: node?.id, questions: gate.ask,
        });
        await writeClarify(ctx.pipelineId, { questions: gate.ask });
        const formBy = clarifyAnswerer(ctx, `${CLARIFY_ASK_KIND}-${node.id}-${ordinal}`);
        const formNight = clarifyNightDecision(ctx, `${CLARIFY_ASK_KIND}-${node.id}-${ordinal}`);
        const answerRow = { kind: 'form', form: gate.ask.form, version: gate.ask.version, values, ...(formBy ? { answeredBy: formBy } : {}), ...(formNight ? { night: formNight } : {}) };
        auditClarify(ctx, meta, node, formBy);
        await writeStepQuestions(ctx.pipelineId, ctx.executionId, ordinal, {
          agentKey: node?.key, nodeId: node?.id, answers: answerRow,
        });
        await writeClarify(ctx.pipelineId, { answers: answerRow });
      }
      await mkdir(dirname(answersPath), { recursive: true }).catch(() => {});
      await writeFileAtomic(answersPath, JSON.stringify({ form: gate.ask.form, version: gate.ask.version, values }, null, 2) + '\n');
      return { outputs: publishable(ports, outputs), questions: [], answers: [],
        form: gate.ask.form, version: gate.ask.version, values,
        sessionId: gate.sessionId ?? sessionId, prompt, warnings };
    }
    questions = gate.questions;
    sessionId = gate.sessionId ?? sessionId;
  }

  const cap = Number(node?.config?.maxQuestions);
  if (Number.isInteger(cap) && cap >= 1 && questions.length > cap) {
    warnings.push(`${node.id}: Clarify asked ${questions.length} questions; keeping the first ${cap}`);
    questions = questions.slice(0, cap);
  }

  let answers = [];
  if (questions.length) {
    if (ctx.pipelineId) {
      await writeStepQuestions(ctx.pipelineId, ctx.executionId, ordinal, {
        agentKey: node?.key, nodeId: node?.id, questions: { questions },
      });
      await writeClarify(ctx.pipelineId, { questions: { questions } });
    }
    const answerPayload = await (ask || (async () => ({ answers: [] })))({
      id: `${CLARIFY_ASK_KIND}-${node.id}-${ordinal}`,
      kind: CLARIFY_ASK_KIND,
      nodeId: node.id,
      agent: meta.displayName || node.key,
      questions,
    });
    answers = normalizeAnswers(answerPayload, questions);
    if (ctx.pipelineId) {
      const by = clarifyAnswerer(ctx, `${CLARIFY_ASK_KIND}-${node.id}-${ordinal}`);
      const night = clarifyNightDecision(ctx, `${CLARIFY_ASK_KIND}-${node.id}-${ordinal}`);
      const row = { answers, ...(by ? { answeredBy: by } : {}), ...(night ? { night } : {}) };
      await writeStepQuestions(ctx.pipelineId, ctx.executionId, ordinal, {
        agentKey: node?.key, nodeId: node?.id, answers: row,
      });
      await writeClarify(ctx.pipelineId, { answers: row });
      auditClarify(ctx, meta, node, by);
    }
  }

  await mkdir(dirname(answersPath), { recursive: true }).catch(() => {});
  await writeFileAtomic(answersPath, JSON.stringify({ questions, answers }, null, 2) + '\n');
  return { outputs: publishable(ports, outputs), questions, answers, sessionId, prompt, warnings };
}

function clarifyNightDecision(ctx, id) {
  try { const d = typeof ctx.nightDecision === 'function' ? ctx.nightDecision(id) : null; return d && typeof d === 'object' ? d : null; } catch { return null; }
}

function clarifyAnswerer(ctx, id) {
  try { const by = typeof ctx.answeredBy === 'function' ? ctx.answeredBy(id) : null; return typeof by === 'string' && by ? by : null; }
  catch { return null; }
}

function auditClarify(ctx, meta, node, by) {
  if (!by || !ctx.pipelineId) return;
  appendAuditById(ctx.pipelineId, `${meta?.displayName || node?.key || 'Clarify'}: questions answered${byActor(by)}.`, { actor: by });
}

function writeOut(path, text) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileAtomicSync(path, text);
}

export function runTaskExecution({ node, taskArtifact, runCtx = {} }) {
  const given = taskArtifact?.path || null;
  let text = typeof taskArtifact?.text === 'string' ? taskArtifact.text : null;
  if (text === null && given) {
    try { text = readRegularTextSync(given); } catch { text = null; }
  }
  const missing = () => new Error(
    `task node "${node?.id}": no task artifact: the adapter must supply ctx.taskArtifact { path } or { text }`,
  );

  if (node?.config?.planStoreSeed !== true) {
    if (given) return { outputs: { task: { path: given } } };
    if (text === null) throw missing();
    const target = join(runCtx.pipelineDir, 'task.md');
    writeOut(target, text);
    return { outputs: { task: { path: target } } };
  }

  if (text === null) throw missing();
  const version = typeof runCtx.planVersion === 'function' ? Number(runCtx.planVersion()) || 1 : 1;
  const seeded = planPath(runCtx.projectDir, runCtx.baseName, version, runCtx.datePrefix, runCtx.workspaceKey, { projectKey: runCtx.storeKey });
  writeOut(seeded, text);
  return { outputs: { task: { path: seeded } } };
}

export function runAndExecution({ node }) {
  return { outputs: { out: {} } };
}

export function runOrExecution({ node, bindings = {} }) {
  const token = Object.values(bindings)[0];
  if (!token) return { outputs: { out: {} } };
  return { outputs: { out: { type: token.type, path: token.path ?? null, value: token.value ?? null } } };
}

export function runEndExecution({ node, bindings = {} }) {
  const token = Object.values(bindings)[0] || null;
  return {
    result: { type: token?.type ?? 'void', path: token?.path ?? null, value: token?.value ?? null },
  };
}

function comparePortIds(a, b) {
  const na = /^in(\d+)$/.exec(a);
  const nb = /^in(\d+)$/.exec(b);
  if (na && nb) return Number(na[1]) - Number(nb[1]);
  return a < b ? -1 : a > b ? 1 : 0;
}

export async function runCombineExecution({ node, bindings = {}, allocatedPath, names = {}, ordinal = 1, runCtx = {} }) {
  const path = allocatedPath || combinePath(node, ordinal, runCtx);
  const parts = [];
  for (const portId of Object.keys(bindings).sort(comparePortIds)) {
    const token = bindings[portId];
    if (!token) continue;
    const name = names[portId] || token.meta?.sourceName || portId;
    let body = typeof token.value === 'string' ? token.value : '';
    if (!body && token.path) {
      try { body = await readRegularText(token.path); } catch { body = ''; }
    }
    parts.push(`## From ${name}\n\n${body.trim()}\n`);
  }
  await mkdir(dirname(path), { recursive: true }).catch(() => {});
  await writeFileAtomic(path, parts.join('\n'));
  return { outputs: { out: { path } } };
}

function combineNames(template, nodeId) {
  const byId = new Map((template?.nodes || []).map((n) => [n.id, n]));
  const out = {};
  for (const w of template?.wires || []) {
    if (w?.to?.node !== nodeId) continue;
    const src = byId.get(w.from.node);
    out[w.to.port] = src?.label || src?.key || w.from.node;
  }
  return out;
}

export function runExecution(ctx, opts = {}) {
  const node = ctx?.node || {};
  switch (node.kind) {
    case 'task': return runTaskExecution(ctx);
    case 'and': return runAndExecution(ctx);
    case 'or': return runOrExecution(ctx);
    case 'end': return runEndExecution(ctx);
    case 'combine':
      return runCombineExecution({ ...ctx, names: ctx.names || combineNames(ctx.template, node.id) });
    case 'script': {
      const injectedScript = (opts.runners || ctx.runners || {}).script;
      return typeof injectedScript === 'function' ? injectedScript(ctx) : runScriptExecution(ctx);
    }
    case 'agent': break;
    default:
      throw new Error(`node "${node.id}": unknown kind "${node.kind}"`);
  }
  const runnerType = ctx.meta?.runnerType || 'producer';
  const injected = (opts.runners || ctx.runners || {})[runnerType];
  if (typeof injected === 'function') return injected(ctx);
  return runnerType === 'clarifier' ? runClarifierExecution(ctx) : runAgentExecution(ctx);
}
