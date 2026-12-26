import { readdirSync } from 'node:fs';
import { getDb, tx } from './db.mjs';
import { createTicket } from './scheduler.mjs';
import { membersFromIndex, openPlansOf, readPlanIndex as readIndex } from './plan-index.mjs';
import {
  SEQUENCE_LIMITS, parseGrow, removeSequenceFiles, sequenceFacts, sequenceFilesDir, sequenceOwner, sequenceViewOf,
} from './run-sequences.mjs';
import { firedWorkflowRefusal, leavesNoPlansRefusal, memberRequest } from './run-sequence-prepare.mjs';
import { SEQUENCE_REFUSALS, requestOf } from './run-sequence-verbs.mjs';
import { workflowPlanRefusal } from '../shared/plan-input.mjs';
import { DEFAULT_WORKFLOW_ID } from '../shared/workflow-capabilities.mjs';
import { proseHead } from './ask/redact.mjs';

export const GROW_MAX = 19;
const BUSY = 'This run sequence is busy. Try again in a moment.';
const iso = (ms) => new Date(ms).toISOString();
const unknown = (id) => `No run sequence ${id}.`;
const growing = new Set();

function depsOf(deps) {
  const d = deps && typeof deps === 'object' ? deps : {};
  return {
    readPlanIndex: typeof d.readPlanIndex === 'function' ? d.readPlanIndex : readIndex,
    readWorkflow: typeof d.readWorkflow === 'function' ? d.readWorkflow : async (id) => (await import('./workflows.mjs')).readRunTemplate(id),
    runnableRefusal: typeof d.runnableRefusal === 'function' ? d.runnableRefusal : null,
    leavesPlans: typeof d.leavesPlans === 'function' ? d.leavesPlans : null,
    planForTicket: typeof d.planForTicket === 'function' ? d.planForTicket : undefined,
    changed: typeof d.changed === 'function' ? d.changed : () => {},
    tick: typeof d.tick === 'function' ? d.tick : async () => {},
  };
}

// Why: Without this check a late failure would overwrite a sequence that was grown or canceled meanwhile.
function settleGrow(id, raw, grow, now) {
  return getDb().prepare('UPDATE run_sequences SET grow = ?, updated_at = ? WHERE id = ? AND canceled_at IS NULL AND grow = ?')
    .run(JSON.stringify(grow), iso(now), id, raw).changes > 0;
}

function stopped(g, state, reason, extra, now) {
  const out = { ...g, state, reason, ...extra, at: iso(now) };
  for (const key of ['text', 'plans', 'open']) if (extra[key] === undefined) delete out[key];
  return out;
}

function emptyBuildFolders(id) {
  let names = [];
  try { names = readdirSync(sequenceFilesDir(id)); } catch { return; }
  const positions = names.filter((n) => /^\d+$/.test(n)).map(Number).filter((p) => p >= 2);
  if (positions.length) removeSequenceFiles(id, positions);
}

async function runnableTemplate(workflowId, d) {
  const tpl = typeof workflowId === 'string' && workflowId ? await d.readWorkflow(workflowId) : null;
  if (!tpl) return { error: `The workflow "${workflowId ?? ''}" no longer exists. Pick another one.` };
  const why = firedWorkflowRefusal(workflowId) || (d.runnableRefusal ? await d.runnableRefusal(workflowId) : null);
  if (why) return { error: why.code === 'NOT_FOUND' ? why.error : `The workflow "${workflowId}" cannot run in a run sequence: ${why.error || why}.` };
  return { tpl };
}

async function buildWorkflowRefusal(workflowId, d) {
  const r = await runnableTemplate(workflowId, d);
  return r.error || workflowPlanRefusal(r.tpl) || null;
}

export async function growWorkflowRefusal(workflowId, deps) {
  return buildWorkflowRefusal(workflowId, depsOf(deps));
}

export async function planningWorkflowRefusal(workflowId, deps) {
  const d = depsOf(deps);
  if (!d.leavesPlans) return null;
  const id = typeof workflowId === 'string' && workflowId.trim() ? workflowId.trim() : DEFAULT_WORKFLOW_ID;
  const r = await runnableTemplate(id, d);
  if (r.error) return r.error;
  return (await d.leavesPlans(r.tpl)) ? null : leavesNoPlansRefusal(r.tpl, id);
}

async function growLocked(id, { force, now, isLive, d }) {
  const f = sequenceFacts(id, { isLive, now });
  if (!f) return { outcome: 'none', error: unknown(id) };
  if (f.seq.canceled_at) return { outcome: 'none', error: SEQUENCE_REFUSALS.canceled };
  const raw = f.seq.grow;
  const g = f.grow;
  const due = g && (force ? g.state === 'held' && g.reason === 'open-plans' : g.state === 'pending');
  if (!due) return { outcome: 'none', error: SEQUENCE_REFUSALS.notOpenPlans };
  const first = f.members.find((m) => m.position === 1);
  if (!first || first.state !== 'done' || !first.run || f.members.length !== 1) return { outcome: 'none', error: SEQUENCE_REFUSALS.notOpenPlans };
  const fail = (state, reason, extra = {}) => (settleGrow(id, raw, stopped(g, state, reason, extra, now), now)
    ? { outcome: state } : { outcome: 'lost', error: BUSY });

  let staged = [];
  try {
    const index = await d.readPlanIndex(first.run);
    if (!index || !index.ok) return fail('failed', 'no-plans', { text: (index && index.error) || `Run ${first.run} left no plan index (plans.json).` });
    const n = index.plans.length;
    if (n > GROW_MAX) {
      return fail('failed', 'too-many', { text: `It wrote ${n} plans; a run sequence builds at most ${GROW_MAX} after its planning run.` });
    }
    const open = openPlansOf(index);
    if (open.length && !force) return fail('held', 'open-plans', { plans: n, open });

    const refused = await buildWorkflowRefusal(g.workflowId, d);
    if (refused) return fail('failed', 'refused', { text: refused });
    emptyBuildFolders(id);
    const owner = sequenceOwner(id) || {};
    const projectDir = owner.projectDir || f.seq.project_dir;
    const stored = requestOf(id, 1).internal || {};
    const actorSource = owner.createdBy && stored.startedBy === owner.createdBy ? stored.startedBySource || null : null;
    const built = [];
    for (const [i, m] of membersFromIndex(index).entries()) {
      const k = i + 2;
      const title = proseHead(m.title.trim(), SEQUENCE_LIMITS.title);
      staged.push(k);
      const r = await memberRequest({ id, k, n: i + 1, title, workflowId: g.workflowId, member: m, common: g.shared || {},
        overlay: g.overlay || null, projectDir, projectKey: f.seq.project_key, actor: owner.createdBy || null, actorSource,
        sourceBranch: k === 2 ? f.seq.source_branch : null, syncBeforeStart: k === 2 ? g.syncBeforeStart : null },
      d.planForTicket ? { planForTicket: d.planForTicket } : {});
      if (!r.ok) {
        removeSequenceFiles(id, staged);
        staged = [];
        return fail('failed', 'refused', { text: r.error });
      }
      built.push({ k, title, request: r.request, dependsOn: m.dependsOn.map((p) => p + 1) });
    }

    const result = tx(() => {
      const db = getDb();
      const now2 = db.prepare('SELECT canceled_at, grow FROM run_sequences WHERE id = ?').get(id);
      if (!now2 || now2.canceled_at) return 'canceled';
      if (now2.grow !== raw) return 'lost';
      const ticket1 = db.prepare('SELECT ticket_id FROM run_sequence_members WHERE sequence_id = ? AND position = 1').get(id);
      if (!ticket1 || ticket1.ticket_id !== first.ticketId) return 'lost';
      const insert = db.prepare(`INSERT INTO run_sequence_members (sequence_id, position, title, depends_on, request, ticket_id)
        VALUES (?, ?, ?, ?, ?, ?)`);
      let before = null;
      for (const b of built) {
        const t = createTicket({ title: b.title, projectDir, request: b.request, createdBy: owner.createdBy || null, now,
          ...(b.k === 2 ? { runAtMs: now } : { after: { kind: 'ticket', id: before }, afterPolicy: 'hold', sourceFromPrevious: true }) });
        insert.run(id, b.k, b.title, JSON.stringify(b.dependsOn), JSON.stringify(b.request), t.id);
        before = t.id;
      }
      const done = { ...g, state: 'done', plans: built.length, at: iso(now) };
      for (const key of ['reason', 'text', 'open']) delete done[key];
      db.prepare('UPDATE run_sequences SET grow = ?, updated_at = ? WHERE id = ?').run(JSON.stringify(done), iso(now), id);
      return 'grown';
    });
    if (result === 'canceled') {
      removeSequenceFiles(id, staged);
      return { outcome: 'none', error: SEQUENCE_REFUSALS.canceled };
    }
    if (result === 'lost') return { outcome: 'lost', error: BUSY };
  } catch (err) {
    if (staged.length) removeSequenceFiles(id, staged);
    return fail('failed', 'refused', { text: err && err.message ? err.message : String(err) });
  }

  try {
    d.changed('run-groups-changed', 'grown');
    d.changed('schedules-changed', 'created');
    await d.tick();
  } catch (err) {
    console.error(`[worca] run sequence ${id}: the tick after its growth failed: ${err && err.message ? err.message : err}`);
  }
  return { outcome: 'grown' };
}

async function growOne(id, opts) {
  if (growing.has(id)) return { outcome: 'busy', error: BUSY };
  growing.add(id);
  try {
    return await growLocked(id, opts);
  } catch (err) {
    console.error(`[worca] run sequence ${id}: growing it failed: ${err && err.message ? err.message : err}`);
    return { outcome: 'none', error: err && err.message ? err.message : String(err) };
  } finally { growing.delete(id); }
}

export async function growSequences({ now = Date.now(), isLive = () => false, deps } = {}) {
  const out = { grown: 0, held: 0, failed: 0 };
  let ids = [];
  try {
    ids = getDb().prepare("SELECT id, grow FROM run_sequences WHERE canceled_at IS NULL AND ended_at IS NULL AND grow IS NOT NULL ORDER BY created_at, id")
      .all().filter((r) => (parseGrow(r.grow) || {}).state === 'pending').map((r) => r.id);
  } catch (err) {
    console.error(`[worca] run sequences: reading what to grow failed: ${err && err.message ? err.message : err}`);
    return out;
  }
  const d = depsOf(deps);
  for (const id of ids) {
    const r = await growOne(id, { force: false, now, isLive, d });
    if (r.outcome in out) out[r.outcome] += 1;
  }
  return out;
}

export async function growSequence(id, { force = false, now = Date.now(), isLive = () => false, deps } = {}) {
  const r = await growOne(String(id), { force: !!force, now, isLive, d: depsOf(deps) });
  if (r.outcome === 'grown' || r.outcome === 'held' || r.outcome === 'failed') {
    const f = sequenceFacts(String(id), { isLive, now });
    return f ? { ok: true, view: sequenceViewOf(f) } : { ok: false, error: unknown(id) };
  }
  return { ok: false, error: r.error || BUSY };
}
