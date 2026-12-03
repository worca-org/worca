// src/core/shape/run.mjs — shaped-run helpers: the POST /api/run `shape` field and the plan answer (spec D2, D9).
import { isAbsolute } from 'node:path';
import {
  SHAPE_WORKFLOW_ID, SHAPE_UX_WORKFLOW_ID, SHAPE_REQ_WORKFLOW_ID, SHAPE_UX_REQ_WORKFLOW_ID, SHAPE_REQ_WORKFLOW_IDS,
  SHAPE_SLICE_REQ_WORKFLOW_ID, SHAPE_UX_SLICE_REQ_WORKFLOW_ID, SHAPE_SLICE_REQ_WORKFLOW_IDS, SHAPE_VERIFY_WORKFLOW_ID,
} from '../graph/builtin-workflows.mjs';
import { shapeRequirementsEligible } from '../../shared/shape/requirements.mjs';
import { isAnswererLead, answererLeadKeys } from '../../shared/answerer.mjs';
import { normalizePerspectives, DEFAULT_PERSPECTIVES } from '../../shared/shape/perspectives.mjs';
import { normalizeOutline, normalizeEdits, applyOutlineEdits, sliceRequirementIds } from '../../shared/shape/slices.mjs';
import { normalizePicks } from '../../shared/review/findings.mjs';
import { validateDecisionPicks } from '../../shared/review/decisions.mjs';
import { splitRulesOptions, shaperSmallRunsOn, smallRunsOfFeature } from './small-runs.mjs';
import { answererProfileFor, guidePrefsFor } from '../settings.mjs';
import { listMessages, getThread } from '../ask/store.mjs';
import { storySourceOf, STORY_SWITCH_BLOCK } from '../../shared/shape/story.mjs';
import { splitApprovable, splitRefusedMessage } from './split-step.mjs';
import { PLAN_ASK_KIND } from '../../shared/ask-kinds.mjs';

export { PLAN_ASK_KIND };
export const PLAN_FEEDBACK_MAX = 8000;
const SHAPE_FIELDS = new Set(['perspectives', 'slices', 'size', 'lead']);
const SHAPE_INTERNAL_FIELDS = new Set(['slice', 'replaces', 'requirementsFirst', 'verify']);   // only a fired slice ticket / a re-plan run / a Changes follow-up / a Verifier ticket carries these
const SLICES_MODES = new Set(['auto', 'off']);
const SIZES = new Set(['small', 'medium', 'large']);

const DEV_STORED_SLICES_MAX = 12;   // dev's normalizeOutline never keeps more, so a larger ref was stored under small runs

/** A stored ref made under small runs: over dev's 12 slices, or carrying small runs' `confirmed` key. */
const storedSmallRuns = (raw) => raw.total > DEV_STORED_SLICES_MAX
  || (Array.isArray(raw.outline?.slices) && raw.outline.slices.length > DEV_STORED_SLICES_MAX)
  || Array.isArray(raw.outline?.confirmed);

/** shape.slice of a slice ticket (L3); null when malformed. A ref stored under small runs keeps its rules with the flag off. */
function normalizeSliceRef(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const o = normalizeOutline(raw.outline, { ...splitRulesOptions(), ...(storedSmallRuns(raw) ? { smallRuns: true } : {}) });
  const { feature, index, total } = raw;
  if (typeof feature !== 'string' || !feature || !o.ok || !Number.isInteger(index) || index < 1
    || total !== o.outline.slices.length || index > total) return null;
  return { feature, index, total, outline: o.outline };
}

const count = (v, min) => Number.isInteger(v) && v >= min;

/** Small runs C5 (D15): shape.verify of a Verifier ticket (src/core/shape/verifier.mjs startVerifyCheck); null when malformed. */
function normalizeVerifyRef(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const { featureId, round, fixCycles, extra = 0, owned, head, texts, shipped } = raw;
  if (typeof featureId !== 'string' || !featureId || !count(round, 1) || !count(fixCycles, 0) || !count(extra, 0)) return null;
  if (!Array.isArray(owned) || !owned.every((id) => typeof id === 'string' && id)) return null;
  if (!head || typeof head !== 'object' || typeof head.pipelineId !== 'string' || !head.pipelineId
    || !(head.index === null || count(head.index, 1))) return null;
  // Slice 8 (D11): the texts the gate offers for a change, and the gaps shipped earlier in the series. Kept only when given.
  if (texts !== undefined && (!texts || typeof texts !== 'object' || Array.isArray(texts)
    || !Object.values(texts).every((t) => typeof t === 'string'))) return null;
  if (shipped !== undefined && (!Array.isArray(shipped)
    || !shipped.every((g) => g && typeof g.id === 'string' && g.id && typeof g.reason === 'string'))) return null;
  return { featureId, round, fixCycles, extra, owned: [...owned], head: { index: head.index, pipelineId: head.pipelineId },
    ...(texts !== undefined ? { texts: { ...texts } } : {}),
    ...(shipped !== undefined ? { shipped: shipped.map(({ id, reason }) => ({ id, reason })) } : {}) };
}

export const isShapeWorkflowId = (id) => id === SHAPE_WORKFLOW_ID || id === SHAPE_UX_WORKFLOW_ID || SHAPE_REQ_WORKFLOW_IDS.includes(id)
  || SHAPE_SLICE_REQ_WORKFLOW_IDS.includes(id);

/**
 * The `shape` field and workflow of a run request. A shaped run always runs wf_shape — wf_shape_ux when UX is a
 * perspective — or, for a medium or large task that is not a slice
 * ticket, its requirements variant. A request that names a requirements id it cannot take is refused, never downgraded.
 * `shape.lead` is the person's lead perspective; it joins the perspectives when missing.
 * `internal` (a fired ticket) also admits the `slice` and `replaces` fields. `proposal` (a run card) stays on the plain
 * Shaper workflow: the requirements variant is chosen when the run starts.
 * @returns {{ok:true, shape:null|{perspectives:string[], slices?:string, size?:string, slice?:object, replaces?:string}, workflowId:string|null}|{ok:false, error:string}}
 */
export function resolveShapeRequest({ shape, workflowId }, { internal = false, proposal = false, smallRuns = false } = {}) {
  const named = typeof workflowId === 'string' && workflowId.trim() ? workflowId.trim() : null;
  const verifyRun = `${SHAPE_VERIFY_WORKFLOW_ID} runs only as a feature's Verifier`;
  if (shape === undefined && named === SHAPE_VERIFY_WORKFLOW_ID) return { ok: false, error: verifyRun };
  if (shape === undefined && !isShapeWorkflowId(named)) return { ok: true, shape: null, workflowId: named };
  if (shape !== undefined && (shape === null || typeof shape !== 'object' || Array.isArray(shape))) {
    return { ok: false, error: 'shape must be an object' };
  }
  const allowed = (k) => SHAPE_FIELDS.has(k) || (internal && SHAPE_INTERNAL_FIELDS.has(k));
  const extra = Object.keys(shape || {}).filter((k) => !allowed(k));
  if (extra.length) return { ok: false, error: `shape has unknown field(s): ${extra.join(', ')}` };
  // Small runs C5 (D15): the Verifier's run carries only `verify`, on its own workflow (never a Shaper workflow id).
  if (shape?.verify !== undefined || named === SHAPE_VERIFY_WORKFLOW_ID) {
    if (named !== SHAPE_VERIFY_WORKFLOW_ID || Object.keys(shape).length !== 1) return { ok: false, error: verifyRun };
    const verify = normalizeVerifyRef(shape.verify);
    return verify ? { ok: true, shape: { verify }, workflowId: SHAPE_VERIFY_WORKFLOW_ID } : { ok: false, error: 'shape.verify is malformed' };
  }
  if (named && !isShapeWorkflowId(named)) {
    return { ok: false, error: `a shaped run uses the Shaper workflow (${SHAPE_WORKFLOW_ID}), not "${named}"` };
  }
  if (shape?.lead !== undefined && !isAnswererLead(shape.lead, { smallRuns })) {
    return { ok: false, error: `shape.lead must be one of ${answererLeadKeys({ smallRuns }).join(', ')}` };
  }
  const askedP = shape?.perspectives ?? [...DEFAULT_PERSPECTIVES];
  const p = normalizePerspectives(shape?.lead && Array.isArray(askedP) ? [...askedP, shape.lead] : askedP, { smallRuns });
  if (!p.ok) return { ok: false, error: p.error };
  if (shape?.slices !== undefined && !SLICES_MODES.has(shape.slices)) return { ok: false, error: 'shape.slices must be "auto" or "off"' };
  if (shape?.size !== undefined && !SIZES.has(shape.size)) return { ok: false, error: 'shape.size must be small, medium or large' };
  let slice = null;
  if (shape?.slice !== undefined) {
    slice = normalizeSliceRef(shape.slice);
    if (!slice) return { ok: false, error: 'shape.slice is malformed' };
  }
  if (shape?.replaces !== undefined && (typeof shape.replaces !== 'string' || !shape.replaces)) {
    return { ok: false, error: 'shape.replaces must be a feature id' };
  }
  if (shape?.requirementsFirst !== undefined && shape.requirementsFirst !== true) {
    return { ok: false, error: 'shape.requirementsFirst must be true' };
  }
  const resolved = {
    perspectives: p.perspectives,
    ...(shape?.slices !== undefined ? { slices: shape.slices } : {}),
    ...(shape?.size !== undefined ? { size: shape.size } : {}),
    ...(shape?.lead !== undefined ? { lead: shape.lead } : {}),
    ...(slice ? { slice } : {}),
    ...(shape?.replaces !== undefined ? { replaces: shape.replaces } : {}),
    ...(shape?.requirementsFirst === true ? { requirementsFirst: true } : {}),
  };
  const ux = p.perspectives.includes('ux');
  if (SHAPE_REQ_WORKFLOW_IDS.includes(named)) {
    if (proposal) return { ok: false, error: `a card proposes the Shaper workflow (${SHAPE_WORKFLOW_ID}); the requirements stage is chosen at start` };
    if (resolved.slice && !resolved.requirementsFirst) return { ok: false, error: `a slice ticket runs the Shaper workflow (${SHAPE_WORKFLOW_ID})` };
    // A start (never a slice, refused above) marks its feature when the flag is on, so the flag alone is the gate here.
    if (!shapeRequirementsEligible(resolved)) return { ok: false, error: `the ${shaperSmallRunsOn() ? 'story criteria' : 'requirements'} stage needs a medium or large task` };
  }
  // A slice of a feature with agreed requirements runs the slice variant, chosen when its ticket fires.
  const sliceIds = resolved.slice ? sliceRequirementIds(resolved.slice) : [];
  // Small runs: a re-plan that carries agreed requirements is planned on it too (its brief is the requirements input).
  const replanReq = SHAPE_SLICE_REQ_WORKFLOW_IDS.includes(named) && !!resolved.replaces && !resolved.slice;
  if (SHAPE_SLICE_REQ_WORKFLOW_IDS.includes(named) && !sliceIds.length && !replanReq) {
    // A slice's feature is marked or not; a start without a slice is marked when the flag is on.
    const marked = resolved.slice?.feature ? smallRunsOfFeature(resolved.slice.feature) : true;
    return { ok: false, error: `${named} runs only as a slice of a feature with agreed ${marked && shaperSmallRunsOn() ? 'criteria' : 'requirements'}` };
  }
  const req = !proposal && shapeRequirementsEligible(resolved);
  // s3 (D13): a requirements-first Changes run updates the requirements before it plans, a slice included.
  const sliceReq = replanReq || (sliceIds.length > 0 && !resolved.requirementsFirst);
  return {
    ok: true,
    shape: resolved,
    workflowId: sliceReq ? (ux ? SHAPE_UX_SLICE_REQ_WORKFLOW_ID : SHAPE_SLICE_REQ_WORKFLOW_ID)
      : req ? (ux ? SHAPE_UX_REQ_WORKFLOW_ID : SHAPE_REQ_WORKFLOW_ID) : (ux ? SHAPE_UX_WORKFLOW_ID : SHAPE_WORKFLOW_ID),
  };
}

/**
 * POST /api/run's shape: resolveShapeRequest under the live `shaperSmallRuns` flag. Small runs B3 (owner): a shaped run
 * started without a lead (the API, the CLI, a re-plan) leads as `person`'s saved lead, else Product; nothing is asked.
 * Only a run with a Requirements step takes it; a small run or a slice ticket keeps its shape as fired. `deps` are test seams.
 */
export function resolveShapeStart({ shape, workflowId }, { internal = false, person = null, askLink = null, deps = {} } = {}) {
  const smallRuns = (deps.smallRunsOn || shaperSmallRunsOn)();
  const req = resolveShapeRequest({ shape, workflowId }, { internal, smallRuns });
  if (!req.ok || !smallRuns || !req.shape || req.shape.lead !== undefined || req.shape.slice || !shapeRequirementsEligible(req.shape)) {
    return withRefine(req, { smallRuns, internal, person, askLink, deps });
  }
  const lead = (deps.profileFor || answererProfileFor)(person, { smallRuns }).lead || 'product';
  return withRefine(resolveShapeRequest({ shape: { ...(shape || {}), lead }, workflowId }, { internal, smallRuns }),
    { smallRuns, internal, person, askLink, deps });
}

/** Refiner reads after Send (C1): `shape.refine = { text, role }`, the chat card's sent message, set only here and only
 *  for a non-internal chat-card start of a planning shape with the person's Refiner switch on, from a thread the starter
 *  owns (an ownerless or 'local' thread, or one `person` created): a start linked to another person's card reads nothing. */
function withRefine(req, { smallRuns, internal, person, askLink, deps }) {
  const s = req.ok ? req.shape : null;
  if (!s || !smallRuns || internal || !askLink?.threadId || !askLink?.cardId || s.slice || s.replaces || s.verify) return req;
  if (!(deps.guideOn || ((p) => guidePrefsFor(p).on))(person)) return req;
  let owner;
  try { owner = (deps.threadOf || getThread)(askLink.threadId)?.createdBy || null; } catch { return req; }
  if (owner && owner !== 'local' && owner !== person) return req;
  const source = storySourceOf((deps.messagesOf || listMessages)(askLink.threadId), askLink.cardId, { sentOn: true });
  // `reader` is the person checked here, the key a Skip or a switch-off of this read is matched against.
  return source ? { ...req, shape: { ...s, refine: { ...source, reader: person ?? null } } } : req;
}

/** The Refiner switch as the server holds it when a chat message is sent: true only with `shaperSmallRuns` on and
 *  `person`'s saved switch on. Never throws (an error counts as off). `deps` are test seams. */
export function refineSwitchAtSend(person, deps = {}) {
  try {
    return (deps.smallRunsOn || shaperSmallRunsOn)() === true
      && (deps.guideOn || ((p) => guidePrefsFor(p).on))(person) === true;
  } catch { return false; }
}

/** The blocks a sent user row carries for the switch: the stamp when it was on at Send, none for off or an event turn. */
export function storySwitchBlocks(on, synthetic) {
  return on === true && !synthetic ? [STORY_SWITCH_BLOCK] : [];
}

/** The `plan` ask's validator (RunHarness.answer → 422 on {ok:false}). `conflicts` are the asked round's conflicts:
 *  an optional `raw.conflicts` holds the person's picks for them, on any decision. `decisions` (a criteria hold) are
 *  the hold's decisions: `raw.decisions` picks are checked against them and every decision gets a pick. `error` (an ask
 *  whose files could not be read) admits `retry` and refuses approve. A failing `criteria` check refuses approve too. */
export function validatePlanAnswer(raw, { revisable = false, perspectives = null, conflicts = [], decisions = null, error = false, criteria = null, smallRuns = false } = {}) {
  const bad = (message) => ({ ok: false, errors: [{ path: 'decision', code: 'invalid', message }] });
  const d = raw && typeof raw === 'object' ? raw.decision : undefined;
  // Slice 12 (H9): a marked ask (smallRuns) with the live flag counts criteria.
  const w = smallRuns && shaperSmallRunsOn() ? { one: 'criterion', many: 'criteria' } : { one: 'requirement', many: 'requirements' };
  if (error && d === 'retry') return { ok: true, payload: { decision: 'retry' } };
  if (d !== 'approve' && d !== 'stop' && d !== 'revise') return bad('decision must be approve, revise or stop');
  if (error && d === 'approve') return bad('nothing to approve: try again or ask for changes');
  if (criteria && criteria.ok === false && d === 'approve') {
    const failing = (criteria.items || []).filter((i) => !i.pass);
    // Small runs B3 (D12): when every failing row is a missing example, say so.
    if (failing.length && failing.every((i) => i.code === 'no-example')) {
      return bad(`${failing.length === 1 ? `1 ${w.one} has` : `${failing.length} ${w.many} have`} no example yet: ask for changes`);
    }
    return bad(`the ${w.many} check has ${criteria.total - criteria.passed} to fix: ask for changes`);
  }
  const picks = raw.conflicts === undefined ? null : normalizePicks(raw.conflicts, conflicts);
  if (picks && !picks.ok) return { ok: false, errors: [{ path: 'conflicts', code: 'invalid', message: picks.error }] };
  const chosen = Array.isArray(decisions) && d !== 'stop' ? validateDecisionPicks(raw.decisions, decisions) : null;
  if (chosen && !chosen.ok) return { ok: false, errors: chosen.errors };
  const withPicks = (payload) => ({ ...payload, ...(picks ? { conflicts: picks.picks } : {}), ...(chosen ? { decisions: chosen.picks } : {}) });
  if (d === 'approve' || d === 'stop') return { ok: true, payload: withPicks({ decision: d }) };
  if (!revisable) return bad('this plan cannot be revised');
  const feedback = typeof raw.feedback === 'string' ? raw.feedback.trim() : '';
  if (!feedback) return { ok: false, errors: [{ path: 'feedback', code: 'required', message: 'revise needs feedback text' }] };
  if (feedback.length > PLAN_FEEDBACK_MAX) {
    return { ok: false, errors: [{ path: 'feedback', code: 'too-long', message: `feedback is over ${PLAN_FEEDBACK_MAX} characters` }] };
  }
  const source = raw.source === undefined ? 'person' : raw.source;
  // Small runs C4 (D11): 'requirement' is a requirement stop's Change it, whose change the server applied first.
  if (source !== 'person' && source !== 'check' && source !== 'requirement') {
    return { ok: false, errors: [{ path: 'source', code: 'invalid', message: 'source must be person, check or requirement' }] };
  }
  const payload = { decision: 'revise', feedback, ...(source !== 'person' ? { source } : {}) };
  if (raw.perspectives !== undefined) {
    const p = normalizePerspectives(raw.perspectives, { smallRuns });
    if (!p.ok) return { ok: false, errors: [{ path: 'perspectives', code: 'invalid', message: p.error }] };
    const had = Array.isArray(perspectives) ? perspectives : DEFAULT_PERSPECTIVES;
    if (had.includes('ux') !== p.perspectives.includes('ux')) {
      return { ok: false, errors: [{ path: 'perspectives', code: 'invalid',
        message: 'UX adds or drops the manual-test stages: start a new shaped run to change it' }] };
    }
    payload.perspectives = p.perspectives;
  }
  return { ok: true, payload: withPicks(payload) };
}

/** The outline ask's validator (L4). `outline` is the one asked about; edits are re-applied to it, never trusted.
 *  Small runs B4: `rules` are the run's split rules (`splitRules`). With `rules.smallRuns` the `confirm` edit is
 *  accepted, an approve is refused when a `waivable: false` row fails on the server's outline plus the edits (D12),
 *  `approveEach` is forced false (D15), and `openObjections: 'kept'` is taken only when `open` objections remain (D14). */
export function validateOutlineAnswer(raw, { outline, revisable = false, rules = {}, open = 0 } = {}) {
  const bad = (path, message) => ({ ok: false, errors: [{ path, code: 'invalid', message }] });
  const smallRuns = rules?.smallRuns === true;
  const d = raw && typeof raw === 'object' ? raw.decision : undefined;
  if (d === 'flat' || d === 'stop') return { ok: true, payload: { decision: d } };
  if (d === 'revise') {
    if (!revisable) return bad('decision', 'this outline cannot be revised again: plan slice 1, don\'t slice, or stop');
    const feedback = typeof raw.feedback === 'string' ? raw.feedback.trim() : '';
    if (!feedback) return { ok: false, errors: [{ path: 'feedback', code: 'required', message: 'revise needs feedback text' }] };
    if (feedback.length > PLAN_FEEDBACK_MAX) return { ok: false, errors: [{ path: 'feedback', code: 'too-long', message: `feedback is over ${PLAN_FEEDBACK_MAX} characters` }] };
    return { ok: true, payload: { decision: 'revise', feedback } };
  }
  if (d !== 'approve') return bad('decision', 'decision must be approve, flat, revise or stop');
  const e = normalizeEdits(raw.edits, { confirm: smallRuns });
  if (!e.ok) return bad('edits', e.error);
  const applied = applyOutlineEdits(outline, e.edits);
  if (!applied.ok) return bad('edits', applied.error);
  if (raw.approveEach !== undefined && typeof raw.approveEach !== 'boolean') return bad('approveEach', 'approveEach must be true or false');
  if (raw.openObjections !== undefined && (raw.openObjections !== 'kept' || !smallRuns || !(open > 0))) {
    return bad('openObjections', 'openObjections can only be "kept", and only while objections are open');
  }
  if (smallRuns) {
    const gate = splitApprovable(outline, e.edits, rules);
    if (!gate.ok) return { ok: false, errors: [{ path: 'decision', code: SPLIT_REFUSED_CODE, message: splitRefusedMessage(gate.failing) }] };
  }
  return { ok: true, payload: { decision: 'approve', ...(e.edits.length ? { edits: e.edits } : {}), approveEach: !smallRuns && raw.approveEach === true,
    ...(raw.openObjections === 'kept' ? { openObjections: 'kept' } : {}) } };
}

export const SPLIT_REFUSED_CODE = 'split-not-approvable';

export { splitRefusedMessage };

/** state.shaping of a shaped run; `saved` is the resume point's copy (a resumed run keeps its versions). */
export function initialShaping(shape, saved = null) {
  const s = saved && typeof saved === 'object' && !Array.isArray(saved) ? saved : {};
  const feature = shape?.slice ? { id: shape.slice.feature, index: shape.slice.index, total: shape.slice.total }
    : (s.feature && typeof s.feature === 'object' ? { ...s.feature } : null);
  const outline = s.outline && typeof s.outline === 'object' ? structuredClone(s.outline) : null;
  return {
    perspectives: Array.isArray(shape?.perspectives) ? [...shape.perspectives] : [...DEFAULT_PERSPECTIVES],
    rounds: Array.isArray(s.rounds) ? s.rounds.filter((r) => r && Number.isInteger(r.round)).map((r) => ({ ...r })) : [],
    approved: s.approved && typeof s.approved === 'object' ? { ...s.approved } : null,
    savedTo: typeof s.savedTo === 'string' ? s.savedTo : null,
    ...(feature ? { feature } : {}),
    ...(outline ? { outline } : {}),
  };
}

const isPlanPath = (f) => typeof f === 'string' && isAbsolute(f) && /\.md$/i.test(f);

/** The plan file a request means: round N's (versions), else the open plan ask's, else the approved one. Never a
 *  client path. */
export function planFileOf({ pendingQuestion = null, shaping = null } = {}, round = undefined) {
  if (round !== undefined && round !== null && round !== '') {
    const n = Number(round);
    if (!Number.isInteger(n)) return null;
    const row = Array.isArray(shaping?.rounds) ? shaping.rounds.find((r) => r.round === n) : null;
    return isPlanPath(row?.file) ? row.file : null;
  }
  if (pendingQuestion?.kind === PLAN_ASK_KIND && isPlanPath(pendingQuestion.plan?.file)) return pendingQuestion.plan.file;
  return isPlanPath(shaping?.approved?.file) ? shaping.approved.file : null;
}

export const SHAPING_FEEDBACK_PREVIEW = 300;

/** The file a `revise` hands the Planner on its `revise` loop port. */
export function renderPlanFeedback(feedback, planFile) {
  return '# Feedback on the plan\n\n' +
    `The person reviewing the plan${planFile ? ` at \`${planFile}\`` : ''} asked for these changes before ` +
    'anything is built. Treat each point as a major finding.\n\n' +
    `${String(feedback).trim()}\n`;
}
