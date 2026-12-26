import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { readRegularText } from './folder-copy.mjs';
import { pathInside } from './fs-scope.mjs';
import { scheduleStageDir } from './scheduler.mjs';
import { sequenceFilesDir, sequenceOfTicket } from './run-sequences.mjs';
import { RUN_PLAN_MAX_BYTES, RunPlanError, normalizeRunPlan, planRefOf, readRunPlan, stageRunPlan } from './run-plan.mjs';
import { RUN_PLAN_ERRORS as E, parsePlanRef, planCopyName, planTitle, workflowPlanRefusal } from '../shared/plan-input.mjs';

export const PLAN_FOLDER_TAKEN = 'An attached file named "plan" is in the way of the plan\'s copy. Rename the file and start again.';

const nothing = async () => ({});
const noop = async () => {};

function refusalOf(err) {
  if (err instanceof RunPlanError) return { refusal: err.message };
  throw err;
}

function sourceRefusal(source) {
  if (source === undefined || source === null) return null;
  return source && typeof source === 'object' && source.type === 'plugin' ? E.tracker : E.withSource;
}

function stageRootsOf(ticket) {
  if (!ticket || typeof ticket.id !== 'string' || !ticket.id) return [];
  const seq = sequenceOfTicket(ticket.id);
  return [scheduleStageDir(ticket.id), ...(seq ? [sequenceFilesDir(seq.id, seq.position)] : [])];
}

// Why: A stored path outside its stage folders could hand the run any file the server can read.
async function readTicketCopy(stored, ticket) {
  const planPath = stored && typeof stored.planPath === 'string' ? stored.planPath : null;
  const ref = parsePlanRef(stored && stored.planRef);
  if (!planPath || !ref || basename(planPath) !== planCopyName(ref.sha256) || !stageRootsOf(ticket).some((root) => pathInside(root, planPath, { strict: true }))) return null;
  try {
    return { ref, planPath, text: await readRegularText(planPath, { maxBytes: RUN_PLAN_MAX_BYTES }) };
  } catch {
    return null;
  }
}

export async function planAtStart(body, { internal = null, stored = {}, sched = null, runId, target, workflow }) {
  const n = normalizeRunPlan(body ? body.plan : null);
  if (!n.ok) return { refusal: n.error };
  if (!n.plan) return { plan: null };
  const bad = sourceRefusal(body.source) || (sched && sched.repeat ? E.repeat : null) || workflowPlanRefusal(workflow);
  if (bad) return { refusal: bad };
  if (target && target.noProject && !('text' in n.plan)) return { refusal: E.noProject };

  if (internal) {
    const copy = await readTicketCopy(stored, internal.ticket);
    if (!copy) return { refusal: E.copyGone };
    return { plan: { ref: copy.ref, title: planTitle(copy.text, copy.ref.name), read: null, extras: [copy.planPath], stage: nothing, drop: noop } };
  }

  let read;
  try {
    read = await readRunPlan(n.plan, target || {});
  } catch (err) {
    return refusalOf(err);
  }
  const plan = { ref: planRefOf(read), title: planTitle(read.text, read.name), read };
  if (sched) return { plan: { ...plan, extras: [], stage: nothing, drop: noop } };

  const dir = join(tmpdir(), `orchestrator-extras-${runId}`, 'plan');
  const copyName = planCopyName(read.sha256);
  const names = read.files.map((f) => f.name).filter((name) => name !== copyName);
  return { plan: { ...plan,
    // Why: The copy goes last: an uploaded file of its name would else replace the plan the run builds.
    extras: [...names.map((name) => join(dir, name)), join(dir, copyName)],
    stage: async () => {
      try {
        await stageRunPlan(read, dir);
        return {};
      } catch (err) {
        if (err && (err.code === 'EEXIST' || err.code === 'ENOTDIR')) return { refusal: PLAN_FOLDER_TAKEN };
        return refusalOf(err);
      }
    },
    drop: () => rm(dir, { recursive: true, force: true }).catch(() => {}),
  } };
}

export async function stagePlanForTicket(request, read, dir) {
  const { planPath, filePaths } = await stageRunPlan(read, dir);
  const internal = request.internal && typeof request.internal === 'object' ? request.internal : {};
  const own = Array.isArray(internal.extrasPaths) ? internal.extrasPaths : [];
  return { ...request, internal: { ...internal, extrasPaths: [...own, ...filePaths], planPath, planRef: planRefOf(read) } };
}

export async function planForTicket(request, dir, { projectDir, projectKey, workspaceId = null }) {
  if (!request || request.plan === undefined || request.plan === null) return { ok: true, request };
  const n = normalizeRunPlan(request.plan);
  if (!n.ok) return { ok: false, error: n.error };
  const bad = sourceRefusal(request.source);
  if (bad) return { ok: false, error: bad };
  try {
    const read = await readRunPlan(n.plan, { projectDir, projectKey, workspaceId });
    return { ok: true, request: await stagePlanForTicket(request, read, dir) };
  } catch (err) {
    if (err instanceof RunPlanError) return { ok: false, error: err.message };
    throw err;
  }
}
