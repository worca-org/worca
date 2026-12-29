import { basename } from 'node:path';
import { planForTicket as stagePlan } from './run-plan-start.mjs';
import { newSequenceId, removeSequenceFiles, sequenceFilesDir, SEQUENCE_LIMITS } from './run-sequences.mjs';
import { workflowPlanRefusal as planRefusalOf } from '../shared/plan-input.mjs';
import { capabilitiesOf } from './graph/builtin-workflows.mjs';
import { goneWorkflowText } from '../shared/workflow-capabilities.mjs';
import { HINDSIGHT_NAME } from '../shared/hindsight.mjs';
import { proseHead } from './ask/redact.mjs';

const PR_OPEN = ['none', 'draft', 'ready'];
const PR_MODE = ['one', 'stacked'];
const SHARED_KEYS = ['guardrailsId', 'engine', 'execEnv', 'tags', 'labels', 'nightMode', 'mock'];

const fmt = (n) => Number(n).toLocaleString('en-US');
const trimmed = (v) => (typeof v === 'string' ? v.trim() : '');
const titleOk = (v) => { const t = trimmed(v); return t.length >= 1 && t.length <= SEQUENCE_LIMITS.title; };
const given = (v) => v !== undefined && v !== null;
const hasBrief = (m) => given(m.prompt) && !(typeof m.prompt === 'string' && !m.prompt.trim());
const dependsOf = (m) => (!given(m.dependsOn) ? [] : Array.isArray(m.dependsOn) ? [...m.dependsOn] : [m.dependsOn]);

const PLANS_FIRST_KEYS = new Set(['workflowId', 'prompt', 'title']);

function plansFirstRefusal(input) {
  if (given(input.members)) return 'Give members or plansFirst, not both.';
  const pf = input.plansFirst;
  if (!pf || typeof pf !== 'object' || Array.isArray(pf)) return 'plansFirst must be an object.';
  for (const key of Object.keys(pf)) if (!PLANS_FIRST_KEYS.has(key)) return `plansFirst: unknown field "${key}"`;
  if (typeof pf.workflowId !== 'string' || !pf.workflowId) return 'plansFirst needs the workflowId of the workflow that plans.';
  if (typeof pf.prompt !== 'string' || !pf.prompt.trim()) return 'plansFirst needs a prompt.';
  if (pf.prompt.length > SEQUENCE_LIMITS.brief) {
    return `The planning run's brief is too long (${fmt(pf.prompt.length)} characters; the limit is ${fmt(SEQUENCE_LIMITS.brief)}).`;
  }
  if (given(pf.title) && !titleOk(pf.title)) return `plansFirst.title must be 1 to ${SEQUENCE_LIMITS.title} characters.`;
  return null;
}

function shapeRefusal(input) {
  if (!titleOk(input.title)) return `A run sequence needs a title of 1 to ${SEQUENCE_LIMITS.title} characters.`;
  if (given(input.plansFirst)) return plansFirstRefusal(input);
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

const cannotRun = (workflowId, why) => `The workflow "${workflowId}" cannot run in a run sequence: ${why}.`;

export function sequenceWorkflowRefusal(workflowId) {
  if (capabilitiesOf(workflowId).needsWorkspace) return cannotRun(workflowId, 'the workspace scan starts from the Workspaces view');
  if (capabilitiesOf(workflowId).scansRuns) return cannotRun(workflowId, `${HINDSIGHT_NAME} scans finished runs and builds nothing`);
  return goneWorkflowText(workflowId);
}

const WHOLE_SENTENCES = new Set(['NOT_FOUND', 'GONE', 'GONE_STEP']);

export async function sequenceTemplate(workflowId, { readWorkflow, runnableRefusal }) {
  const refused = sequenceWorkflowRefusal(workflowId);
  if (refused) return { error: refused };
  const tpl = typeof workflowId === 'string' && workflowId ? await readWorkflow(workflowId) : null;
  if (!tpl) return { error: `The workflow "${workflowId ?? ''}" no longer exists. Pick another one.` };
  const why = typeof runnableRefusal === 'function' ? await runnableRefusal(workflowId) : null;
  if (!why) return { tpl };
  return { error: WHOLE_SENTENCES.has(why.code) ? why.error : cannotRun(workflowId, why.error || why) };
}

export function leavesNoPlansRefusal(template, workflowId) {
  const name = template && typeof template.name === 'string' && template.name ? template.name : workflowId;
  return `The workflow "${name}" leaves no plan index (plans.json), so nothing can be built from it.`;
}

export async function memberRequest({ id, k, n = k, title, workflowId, member, common = {}, overlay = null, projectDir, projectKey, actor = null,
  actorSource = null, sourceBranch = null, syncBeforeStart = null }, { planForTicket = stagePlan } = {}) {
  const m = member && typeof member === 'object' ? member : {};
  const request = { projectDir, title, workflowId, ...common,
    ...(given(overlay) ? { overlay } : {}),
    ...(given(m.plan) ? { plan: m.plan } : { prompt: m.prompt }),
    internal: actor ? { startedBy: actor, ...(actorSource ? { startedBySource: actorSource } : {}) } : {} };
  if (sourceBranch) request.sourceBranch = sourceBranch;
  if (sourceBranch && typeof syncBeforeStart === 'boolean') request.syncBeforeStart = syncBeforeStart;
  if (!given(m.plan)) return { ok: true, request };
  const r = await planForTicket(request, sequenceFilesDir(id, k), { projectDir, projectKey, workspaceId: null });
  return r.ok ? { ok: true, request: r.request } : { ok: false, error: `Run ${n}: ${r.error}` };
}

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

  const pf = given(inp.plansFirst) ? inp.plansFirst : null;
  const members = pf
    ? [{ k: 1, m: { title: given(pf.title) ? pf.title : proseHead(`Plan: ${trimmed(inp.title)}`, SEQUENCE_LIMITS.title), prompt: pf.prompt },
      workflowId: pf.workflowId }]
    : inp.members.map((m, i) => ({ k: i + 1, m, workflowId: given(m.workflowId) ? m.workflowId : inp.workflowId }));
  const workflowIds = [...members.map((x) => x.workflowId), ...(pf ? [inp.workflowId] : [])];
  const templates = new Map();
  for (const workflowId of workflowIds) {
    if (templates.has(workflowId)) continue;
    const { tpl, error } = await sequenceTemplate(workflowId, deps);
    if (error) return fail(error);
    templates.set(workflowId, tpl);
  }
  for (const { k, m, workflowId } of members) {
    if (!given(m.plan)) continue;
    const why = workflowPlanRefusal(templates.get(workflowId));
    if (why) return fail(`Run ${k}: ${why}`);
  }
  if (pf) {
    const why = workflowPlanRefusal(templates.get(inp.workflowId));
    if (why) return fail(why);
    const planning = templates.get(pf.workflowId);
    if (typeof deps.leavesPlans === 'function' && !(await deps.leavesPlans(planning))) return fail(leavesNoPlansRefusal(planning, pf.workflowId));
  }
  const pr = inp.pr && typeof inp.pr === 'object' ? inp.pr : {};
  if (given(pr.open) && !PR_OPEN.includes(pr.open)) return fail(`pr.open must be one of ${PR_OPEN.join(' | ')}`);
  if (given(pr.mode) && !PR_MODE.includes(pr.mode)) return fail(`pr.mode must be one of ${PR_MODE.join(' | ')}`);
  if (pf && pr.mode === 'stacked') return fail('Plans first opens one pull request at the end.');

  const sourceBranch = given(inp.sourceBranch) ? inp.sourceBranch : await deps.currentBranch(projectDir);
  if (!sourceBranch) return fail(`${basename(projectDir)} has no branch checked out. Name the branch to start from.`);
  const prOpen = given(pr.open) ? pr.open : await deps.scopePrOpen(projectDir);
  let shared = inp.shared && typeof inp.shared === 'object' && !Array.isArray(inp.shared) ? inp.shared : {};
  const actor = typeof inp.actor === 'string' && inp.actor ? inp.actor : null;
  const actorSource = typeof inp.actorSource === 'string' && inp.actorSource ? inp.actorSource : null;
  if (typeof deps.checkShared === 'function') {
    const askLink = inp.askThreadId && inp.askCardId ? { threadId: inp.askThreadId, cardId: inp.askCardId } : null;
    const workflows = [...templates.keys()].map((id) => ({ id, overlay: id === inp.workflowId }));
    const c = await deps.checkShared({ shared, projectDir, workflow: templates.get(inp.workflowId), workflows, askLink, actor });
    if (!c || c.error) {
      const error = c && c.error ? c.error : 'The run settings could not be checked.';
      return { ok: false, error, ...(c && c.status ? { status: c.status } : {}), ...(c && c.code ? { code: c.code } : {}),
        ...(c && c.fields ? { fields: c.fields } : {}) };
    }
    shared = c.shared;
  }
  const common = Object.fromEntries(SHARED_KEYS.filter((key) => given(shared[key])).map((key) => [key, shared[key]]));

  const sync = typeof inp.syncBeforeStart === 'boolean' ? inp.syncBeforeStart : null;
  const id = newSequenceId();
  const prepared = [];
  try {
    for (const { k, m, workflowId } of members) {
      const title = trimmed(m.title);
      const r = await memberRequest({ id, k, title, workflowId, member: m, common, projectDir, projectKey, actor, actorSource,
        overlay: given(shared.overlay) && workflowId === inp.workflowId ? shared.overlay : null, sourceBranch: k === 1 ? sourceBranch : null,
        syncBeforeStart: k === 1 ? sync : null },
      { planForTicket });
      if (!r.ok) {
        removeSequenceFiles(id);
        return fail(r.error);
      }
      prepared.push({ title, request: r.request, dependsOn: dependsOf(m) });
    }
  } catch (err) {
    removeSequenceFiles(id);
    throw err;
  }
  return { ok: true, prepared: {
    id, title: trimmed(inp.title), projectKey, projectDir, sourceBranch, pr: { open: prOpen, mode: given(pr.mode) ? pr.mode : 'one' },
    members: prepared, askThreadId: inp.askThreadId || null, askCardId: inp.askCardId || null, actor,
    ...(pf ? { grow: { v: 1, workflowId: inp.workflowId, shared: common, ...(given(shared.overlay) ? { overlay: shared.overlay } : {}),
      ...(sync !== null ? { syncBeforeStart: sync } : {}), state: 'pending' } } : {}),
  } };
}
