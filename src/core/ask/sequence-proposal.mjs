// src/core/ask/sequence-proposal.mjs — validateRunSequence: several runs in a row as one proposal card (plan 05 C15,
// README S19). Each member is checked by validateProposal with the shared settings and its own plan or brief (and its
// own workflowId when it names one); a member's refusal reads `plans[<k>]: <error>`, k its position from 1 (the numbers
// `dependsOn` names). `fromRun` reads the run's plan index (plan-index.mjs, S14) and its members; the plans Sweep left
// open become the card's amber line (D17, WF23). It writes nothing: the parent's turn adds the card
// (proposal-check.mjs checkThreadProposal), and plan 04's card door (sequenceInputFromCard) reads it at Start.
import { validateProposal as realValidateProposal } from './proposal.mjs';
import { readPlanIndex as realReadPlanIndex, membersFromIndex, openPlansOf } from '../plan-index.mjs';
import { readWorkflow as realReadWorkflow } from '../workflows.mjs';
import { workflowStepNames } from '../../shared/run-card-words.mjs';
import { SEQUENCE_LIMITS } from '../run-sequences.mjs';

export const SEQUENCE_CARD_TYPE = 'run-sequence';

/** C15's refusals, word for word. */
export const SEQUENCE_PROPOSAL_ERRORS = Object.freeze({
  source: 'give fromRun (a run that left plans.json) or plans, not both',
  one: 'One plan is one run. Use propose_run with plan.',
  many: `A run sequence takes at most ${SEQUENCE_LIMITS.max} plans.`,
  both: (k) => `plans[${k}]: give plan or brief, not both`,
  neither: (k) => `plans[${k}]: a plan or a brief is required`,
  dependsOn: (k) => `plans[${k}]: dependsOn may name only earlier plans`,
  target: 'A run sequence needs one Git project.',
  schedule: 'A run sequence starts now: drop when, every and after.',
  prMode: 'pr.mode must be "one" or "stacked"',
  title: (k) => `plans[${k}]: title must be a string`,
  sequenceTitle: 'title must be a string',
});

const PR_MODES = Object.freeze(['one', 'stacked']);
/** The settings every member shares, handed to each member's check as it is. */
const SHARED_KEYS = Object.freeze(['projectKey', 'sourceBranch', 'guardrailsId', 'engine', 'execEnv', 'nodes', 'tags', 'note']);
/** A `named` entry → the card key that carries its value (only when named, S19). */
const NAMED_VALUE = Object.freeze([['guardrails', 'guardrailsId'], ['engine', 'engine'], ['execEnv', 'execEnv'], ['models', 'nodes'], ['tags', 'tags']]);

const isObject = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const given = (v) => v !== undefined && v !== null && v !== '';
/** One line, at most SEQUENCE_LIMITS.title characters (the door's rule, so a card it shows can always start), or ''
 *  for anything that is not a string: a title reaches chat apps and the runs list as one line (M9). */
const clipTitle = (s) => {
  const t = typeof s === 'string' ? s.replace(/\s+/g, ' ').trim() : '';
  return t.length > SEQUENCE_LIMITS.title ? `${t.slice(0, SEQUENCE_LIMITS.title - 1).trimEnd()}…` : t;
};

/** The open-plans line (C15 "Open plans"), or null. */
export function openPlansWarning(open) {
  if (!Array.isArray(open) || !open.length) return null;
  if (open.length === 1) return `1 plan still has open points: ${open[0].title}.`;
  return `${open.length} plans still have open points: ${open.map((p) => p.title).join(', ')}.`;
}

/**
 * @param {object} [deps]  each defaults to the real one; tests inject their own
 * @returns {{ validateRunSequence: (input:object, opts?:object) => Promise<{ok:true, card:object}|{ok:false, errors:string[]}> }}
 */
export function createRunSequenceValidator({
  validateProposal = realValidateProposal,
  readPlanIndex = realReadPlanIndex,
  readWorkflow = realReadWorkflow,
} = {}) {
  /** `opts` is what checkThreadProposal hands every validator (cardId, attachments, timeZone, …): each member gets it. */
  async function validateRunSequence(input, opts = {}) {
    const raw = isObject(input) ? input : {};
    const fromRun = typeof raw.fromRun === 'string' && raw.fromRun.trim() ? raw.fromRun.trim() : '';
    const hasPlans = raw.plans !== undefined && raw.plans !== null;
    if (Boolean(fromRun) === hasPlans || (hasPlans && !Array.isArray(raw.plans))) return fail(SEQUENCE_PROPOSAL_ERRORS.source);
    if (given(raw.when) || given(raw.every) || given(raw.after)) return fail(SEQUENCE_PROPOSAL_ERRORS.schedule);
    const pr = isObject(raw.pr) ? raw.pr : {};
    if (given(pr.mode) && !PR_MODES.includes(pr.mode)) return fail(SEQUENCE_PROPOSAL_ERRORS.prMode);
    // One Git project only (Q8): a workspace, No project (named, or a chat scope the checker filled in) never runs.
    if (given(raw.workspaceId) || raw.noProject === true) return fail(SEQUENCE_PROPOSAL_ERRORS.target);
    if (raw.title !== undefined && raw.title !== null && typeof raw.title !== 'string') return fail(SEQUENCE_PROPOSAL_ERRORS.sequenceTitle);

    let index = null;
    let members;
    if (fromRun) {
      index = await readPlanIndex(fromRun);
      if (!index || index.ok !== true) return fail(String((index && index.error) || `Run ${fromRun} left no plan index (plans.json).`));
      members = membersFromIndex(index);
    } else members = raw.plans;
    if (members.length < SEQUENCE_LIMITS.min) return fail(SEQUENCE_PROPOSAL_ERRORS.one);
    if (members.length > SEQUENCE_LIMITS.max) return fail(SEQUENCE_PROPOSAL_ERRORS.many);
    for (const [i, m] of members.entries()) {
      const k = i + 1;
      const mm = isObject(m) ? m : {};
      const hasPlan = given(mm.plan);
      const hasBrief = given(mm.brief);
      if (hasPlan && hasBrief) return fail(SEQUENCE_PROPOSAL_ERRORS.both(k));
      if (!hasPlan && !hasBrief) return fail(SEQUENCE_PROPOSAL_ERRORS.neither(k));
      if (mm.title !== undefined && mm.title !== null && typeof mm.title !== 'string') return fail(SEQUENCE_PROPOSAL_ERRORS.title(k));
      const deps = mm.dependsOn === undefined || mm.dependsOn === null ? [] : mm.dependsOn;
      if (!Array.isArray(deps) || deps.some((d) => !Number.isInteger(d) || d < 1 || d >= k)) return fail(SEQUENCE_PROPOSAL_ERRORS.dependsOn(k));
    }

    // Each member through the one run check, in order; the first refusal is the answer (a shared setting's refusal would
    // otherwise repeat once per member).
    const shared = {};
    for (const key of SHARED_KEYS) if (raw[key] !== undefined) shared[key] = raw[key];
    if (given(pr.open)) shared.pr = { open: pr.open };
    const cards = [];
    for (const [i, m] of members.entries()) {
      const k = i + 1;
      const inp = { ...shared, title: m.title, workflowId: m.workflowId || raw.workflowId,
        ...(given(m.plan) ? { plan: m.plan } : { brief: m.brief }) };
      if (!given(inp.workflowId)) delete inp.workflowId;
      let r;
      try { r = await validateProposal(inp, opts); } catch (err) { r = { ok: false, errors: [String((err && err.message) || err)] }; }
      if (!r || !r.ok) return { ok: false, errors: (r && Array.isArray(r.errors) && r.errors.length ? r.errors : ['invalid proposal']).map((e) => `plans[${k}]: ${e}`) };
      if (r.card.target !== 'project' || r.card.workMode === 'folder' || !r.card.projectDir) return fail(SEQUENCE_PROPOSAL_ERRORS.target);
      cards.push(r.card);
    }

    // The shared facts are member 1's (C15); the workflow is the one a member without its own was given.
    const first = cards[0];
    const wfCard = cards.find((_, i) => !given(members[i].workflowId)) || first;
    const tpl = await Promise.resolve().then(() => readWorkflow(wfCard.workflowId)).catch(() => null);
    const named = Array.isArray(first.named) ? first.named.slice() : [];
    const title = clipTitle(raw.title) || clipTitle(index && index.task)
      || clipTitle(`${clipTitle(members[0].title) || first.title} and ${members.length - 1} more`);
    const warning = (index && openPlansWarning(openPlansOf(index))) || first.warning || null;
    const card = {
      type: SEQUENCE_CARD_TYPE, title, projectKey: first.projectKey, projectName: first.projectName, projectDir: first.projectDir,
      workflowId: wfCard.workflowId, workflowName: wfCard.workflowName, steps: workflowStepNames(tpl),
      sourceBranch: first.sourceBranch || null,
      pr: { open: (first.pr && first.pr.open) || null, mode: given(pr.mode) ? pr.mode : 'one' },
      named,
      ...(first.note ? { note: first.note } : {}),
      ...(warning ? { warning } : {}),
      ...(fromRun ? { fromRun } : {}),
    };
    for (const [name, key] of NAMED_VALUE) if (named.includes(name) && first[key] !== undefined && first[key] !== null) card[key] = first[key];
    card.members = members.map((m, i) => {
      const c = cards[i];
      const dependsOn = Array.isArray(m.dependsOn) ? m.dependsOn.slice() : [];
      // The model's title as one line within the door's limit, else the member's checked title (never blank).
      return { position: i + 1, title: clipTitle(m.title) || clipTitle(c.title) || `Run ${i + 1}`, ...(given(m.plan) ? { plan: c.plan } : { brief: c.brief }), dependsOn,
        ...(given(m.workflowId) ? { workflowId: m.workflowId } : {}) };
    });
    return { ok: true, card };
  }
  return { validateRunSequence };
}

function fail(error) { return { ok: false, errors: [error] }; }

/** Bound to the real readers: the MCP child's family and the parent's checker use it. */
export const { validateRunSequence } = createRunSequenceValidator();
