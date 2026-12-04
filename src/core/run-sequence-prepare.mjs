// src/core/run-sequence-prepare.mjs — the checks a run sequence passes at creation, and the staging of its plans
// (plan 04 C3, README S16). The structure, each plan read and staged (S13), the order against `dependsOn`, and
// workflowPlanRefusal where a member has a plan. The shared run settings are checked here, before anything is written
// (deps.checkShared: the static checks POST /api/run makes), because a fired member's ticket skips some of them
// (the overlay and strict tags) and a bad one would fail every member and every Retry. Nothing here knows which
// workflow wrote a plan.
import { basename } from 'node:path';
import { planForTicket as stagePlan } from './run-plan-start.mjs';
import { newSequenceId, removeSequenceFiles, sequenceFilesDir, SEQUENCE_LIMITS } from './run-sequences.mjs';
import { workflowPlanRefusal as planRefusalOf } from '../shared/plan-input.mjs';
import { resolveShapeRequest } from './shape/run.mjs';
import { isWorkspaceScanWorkflow } from './graph/builtin-workflows.mjs';
import { validateMemoryScope } from './memory-sync.mjs';

const PR_OPEN = ['none', 'draft', 'ready'];
const PR_MODE = ['one', 'stacked'];
/** The run settings every member shares; `overlay` only on the members that run the shared workflow. */
const SHARED_KEYS = ['guardrailsId', 'engine', 'execEnv', 'tags', 'labels', 'nightMode', 'mock'];

const fmt = (n) => Number(n).toLocaleString('en-US');
const trimmed = (v) => (typeof v === 'string' ? v.trim() : '');
const titleOk = (v) => { const t = trimmed(v); return t.length >= 1 && t.length <= SEQUENCE_LIMITS.title; };
const given = (v) => v !== undefined && v !== null;
/** A brief counts only as text that is not blank: POST /api/run refuses a blank prompt on every start (a non-string
 *  still counts, so the brief check below names it). */
const hasBrief = (m) => given(m.prompt) && !(typeof m.prompt === 'string' && !m.prompt.trim());
const dependsOf = (m) => (!given(m.dependsOn) ? [] : Array.isArray(m.dependsOn) ? [...m.dependsOn] : [m.dependsOn]);

/** The first structural refusal of the input, or null. */
function shapeRefusal(input) {
  if (!titleOk(input.title)) return `A run sequence needs a title of 1 to ${SEQUENCE_LIMITS.title} characters.`;
  const members = Array.isArray(input.members) ? input.members : [];
  if (members.length < SEQUENCE_LIMITS.min || members.length > SEQUENCE_LIMITS.max) {
    return `A run sequence has ${SEQUENCE_LIMITS.min} to ${SEQUENCE_LIMITS.max} runs; this one has ${members.length}.`;
  }
  const rows = members.map((m, i) => ({ k: i + 1, m: m && typeof m === 'object' ? m : {} }));
  for (const { k, m } of rows) if (!titleOk(m.title)) return `Run ${k} needs a title of 1 to ${SEQUENCE_LIMITS.title} characters.`;
  for (const { k, m } of rows) if (given(m.plan) === hasBrief(m)) return `Run ${k} needs a plan or a brief, not both.`;
  for (const { k, m } of rows) {
    if (hasBrief(m) && (typeof m.prompt !== 'string' || m.prompt.length > SEQUENCE_LIMITS.brief)) {
      return `Run ${k}'s brief is too long (${fmt(String(m.prompt).length)} characters; the limit is ${fmt(SEQUENCE_LIMITS.brief)}).`;
    }
  }
  for (const { k, m } of rows) {
    const bad = dependsOf(m).find((j) => !Number.isInteger(j) || j < 1 || j >= k);
    if (bad !== undefined) return `Run ${k} builds on run ${bad}, which does not come before it. List the runs in build order.`;
  }
  return null;
}

/**
 * What startRunHandler refuses about a workflow on every fired member's ticket (no `shape`, no scan target, no
 * `memoryScope`), or null: the Verifier's workflow runs only as a feature's Verifier, the workspace scans start only
 * from the Workspaces view, and Memory defragment needs a memory scope a sequence never carries.
 */
export function firedWorkflowRefusal(workflowId) {
  const shape = resolveShapeRequest({ workflowId }, { internal: true });
  if (!shape.ok) return shape.error;
  if (isWorkspaceScanWorkflow(workflowId)) return 'the workspace scan starts from the Workspaces view';
  return validateMemoryScope({ workflowId, memoryScope: null });
}

/**
 * Check a sequence, mint its id and stage its plans (CC3). `deps` = { projectDirOf(key), workModeOf(projectDir),
 * currentBranch(projectDir), branchExists(projectDir, ref), readWorkflow(id), scopePrOpen(projectDir), workflowPlanRefusal,
 * planForTicket, checkShared?, runnableRefusal? }; workflowPlanRefusal and planForTicket default to plan 03's.
 * runnableRefusal(id) answers why the start would refuse a workflow (archived, a disabled plugin's, an invalid graph), or
 * null. checkShared({ shared, projectDir, workflow, workflows, askLink, actor }) answers { shared } (the checked settings
 * every member carries) or { error, status?, code?, fields? }; without it the settings are copied as sent. The first refusal answers (the route answers it 400, or its
 * status). On any refusal after the first staging the sequence's folder is removed.
 * @returns {Promise<{ ok: true, prepared: object } | { ok: false, error: string, status?: number, code?: string }>}
 *   prepared is createRunSequence's input
 */
export async function prepareRunSequence(input, deps) {
  const inp = input && typeof input === 'object' ? input : {};
  const { workflowPlanRefusal = planRefusalOf, planForTicket = stagePlan } = deps;
  const fail = (error) => ({ ok: false, error });
  const shape = shapeRefusal(inp);
  if (shape) return fail(shape);

  const projectKey = typeof inp.projectKey === 'string' ? inp.projectKey : null;
  const projectDir = projectKey ? await deps.projectDirOf(projectKey) : null;
  if (!projectDir || (await deps.workModeOf(projectDir)) !== 'git') return fail('A run sequence needs one Git project.');
  if (given(inp.sourceBranch) && !(typeof inp.sourceBranch === 'string' && inp.sourceBranch && await deps.branchExists(projectDir, inp.sourceBranch))) {
    return fail(`The branch ${inp.sourceBranch} does not exist in ${basename(projectDir)}.`);
  }

  const members = inp.members.map((m, i) => ({ k: i + 1, m, workflowId: given(m.workflowId) ? m.workflowId : inp.workflowId }));
  const templates = new Map();
  for (const { workflowId } of members) {
    if (templates.has(workflowId)) continue;
    const tpl = typeof workflowId === 'string' && workflowId ? await deps.readWorkflow(workflowId) : null;
    if (!tpl) return fail(`The workflow "${workflowId ?? ''}" no longer exists. Pick another one.`);
    const why = firedWorkflowRefusal(workflowId) || (typeof deps.runnableRefusal === 'function' ? await deps.runnableRefusal(workflowId) : null);
    if (why) return fail(`The workflow "${workflowId}" cannot run in a run sequence: ${why}.`);
    templates.set(workflowId, tpl);
  }
  for (const { k, m, workflowId } of members) {
    if (!given(m.plan)) continue;
    const why = workflowPlanRefusal(templates.get(workflowId));
    if (why) return fail(`Run ${k}: ${why}`);
  }
  const pr = inp.pr && typeof inp.pr === 'object' ? inp.pr : {};
  if (given(pr.open) && !PR_OPEN.includes(pr.open)) return fail(`pr.open must be one of ${PR_OPEN.join(' | ')}`);
  if (given(pr.mode) && !PR_MODE.includes(pr.mode)) return fail(`pr.mode must be one of ${PR_MODE.join(' | ')}`);

  const sourceBranch = given(inp.sourceBranch) ? inp.sourceBranch : await deps.currentBranch(projectDir);
  // A detached HEAD names no branch: nothing to build on, and run_sequences.source_branch is NOT NULL.
  if (!sourceBranch) return fail(`${basename(projectDir)} has no branch checked out. Name the branch to start from.`);
  const prOpen = given(pr.open) ? pr.open : await deps.scopePrOpen(projectDir);
  let shared = inp.shared && typeof inp.shared === 'object' && !Array.isArray(inp.shared) ? inp.shared : {};
  const actor = typeof inp.actor === 'string' && inp.actor ? inp.actor : null;
  if (typeof deps.checkShared === 'function') {
    const askLink = inp.askThreadId && inp.askCardId ? { threadId: inp.askThreadId, cardId: inp.askCardId } : null;
    // Every workflow a member runs, so the start gates (engine, exec env) are asked once per workflow; the shared
    // overlay rides only the members on the sequence's own workflow.
    const workflows = [...templates].map(([id, template]) => ({ id, template, overlay: id === inp.workflowId }));
    const c = await deps.checkShared({ shared, projectDir, workflow: templates.get(inp.workflowId), workflows, askLink, actor });
    if (!c || c.error) {
      const error = c && c.error ? c.error : 'The run settings could not be checked.';
      return { ok: false, error, ...(c && c.status ? { status: c.status } : {}), ...(c && c.code ? { code: c.code } : {}),
        ...(c && c.fields ? { fields: c.fields } : {}) };
    }
    shared = c.shared;
  }
  const common = Object.fromEntries(SHARED_KEYS.filter((key) => given(shared[key])).map((key) => [key, shared[key]]));

  const id = newSequenceId();
  const prepared = [];
  try {
    for (const { k, m, workflowId } of members) {
      const title = trimmed(m.title);
      const request = { projectDir, title, workflowId, ...common,
        ...(given(shared.overlay) && workflowId === inp.workflowId ? { overlay: shared.overlay } : {}),
        ...(given(m.plan) ? { plan: m.plan } : { prompt: m.prompt }),
        internal: actor ? { startedBy: actor } : {} };
      if (k === 1) request.sourceBranch = sourceBranch;
      let staged = request;
      if (given(m.plan)) {
        const r = await planForTicket(request, sequenceFilesDir(id, k), { projectDir, projectKey, workspaceId: null });
        if (!r.ok) {
          removeSequenceFiles(id);
          return fail(`Run ${k}: ${r.error}`);
        }
        staged = r.request;
      }
      prepared.push({ title, request: staged, dependsOn: dependsOf(m) });
    }
  } catch (err) {
    removeSequenceFiles(id);
    throw err;
  }
  return { ok: true, prepared: {
    id, title: trimmed(inp.title), projectKey, projectDir, sourceBranch, pr: { open: prOpen, mode: given(pr.mode) ? pr.mode : 'one' },
    members: prepared, askThreadId: inp.askThreadId || null, askCardId: inp.askCardId || null, actor,
  } };
}
