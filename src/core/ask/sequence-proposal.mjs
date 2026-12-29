import { validateProposal as realValidateProposal, confirmError } from './proposal.mjs';
import { readPlanIndex as realReadPlanIndex, membersFromIndex, openPlansOf } from '../plan-index.mjs';
import { readRunTemplate as realReadWorkflow, assertRunnableWorkflow as realAssertRunnableWorkflow } from '../workflows.mjs';
import { workflowStepNames } from '../../shared/run-card-words.mjs';
import { workflowPlanRefusal } from '../../shared/plan-input.mjs';
import { parseTaskSize, taskSize, taskSizeWords } from '../../shared/task-size.mjs';
import { SEQUENCE_LIMITS } from '../run-sequences.mjs';
import { sequenceWorkflowRefusal } from '../run-sequence-prepare.mjs';
import { catalogPlanning } from './catalog.mjs';
import { proseHead } from './redact.mjs';

export const SEQUENCE_CARD_TYPE = 'run-sequence';

export const SEQUENCE_PROPOSAL_ERRORS = Object.freeze({
  source: 'Give one of plansFirst, fromRun or plans.',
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
  plansFirstShape: 'plansFirst must be an object.',
  plansFirstKey: (key) => `plansFirst: unknown field "${key}"`,
  plansFirstWorkflow: 'plansFirst needs the workflowId of the workflow that plans.',
  plansFirstBrief: 'plansFirst needs a brief.',
  plansFirstBuild: 'plansFirst needs workflowId, the workflow that builds each plan.',
  plansFirstNodes: 'nodes cannot be given with plansFirst.',
  plansFirstStacked: 'Plans first opens one pull request at the end.',
  plansFirstSize: 'plansFirst needs size.',
  leavesNoPlans: (name) => `The workflow "${name}" leaves no plan index (plans.json), so nothing can be built from it.`,
  smallTask: (verdict, words) => `This counts as a ${verdict} task (${words}): one run is enough. Use propose_run. Pass size.person "plan" only if the person asked for a plan first.`,
});

const PLANS_FIRST_KEYS = new Set(['workflowId', 'brief']);

const PR_MODES = Object.freeze(['one', 'stacked']);
const SHARED_KEYS = Object.freeze(['projectKey', 'sourceBranch', 'guardrailsId', 'engine', 'execEnv', 'nodes', 'tags', 'note']);
const NAMED_VALUE = Object.freeze([['guardrails', 'guardrailsId'], ['engine', 'engine'], ['execEnv', 'execEnv'], ['models', 'nodes'], ['tags', 'tags']]);

const isObject = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const given = (v) => v !== undefined && v !== null && v !== '';
const clipTitle = (s) => {
  const t = typeof s === 'string' ? s.replace(/\s+/g, ' ').trim() : '';
  return t.length > SEQUENCE_LIMITS.title ? `${proseHead(t, SEQUENCE_LIMITS.title - 1).trimEnd()}…` : t;
};

export function openPlansWarning(open) {
  if (!Array.isArray(open) || !open.length) return null;
  if (open.length === 1) return `1 plan still has open points: ${open[0].title}.`;
  return `${open.length} plans still have open points: ${open.map((p) => p.title).join(', ')}.`;
}

export function createRunSequenceValidator({
  validateProposal = realValidateProposal,
  readPlanIndex = realReadPlanIndex,
  readWorkflow = realReadWorkflow,
  assertRunnableWorkflow = realAssertRunnableWorkflow,
  planning = null,
} = {}) {
  async function validateRunSequence(input, opts = {}) {
    const raw = isObject(input) ? input : {};
    const badConfirm = confirmError(raw);
    if (badConfirm) return fail(badConfirm);
    let size = null;
    if (raw.size !== undefined && raw.size !== null) {
      const parsed = parseTaskSize(raw.size);
      if (!parsed.ok) return fail(parsed.error);
      size = parsed.size;
    }
    const fromRun = typeof raw.fromRun === 'string' && raw.fromRun.trim() ? raw.fromRun.trim() : '';
    const hasPlans = raw.plans !== undefined && raw.plans !== null;
    const plansFirst = raw.plansFirst !== undefined && raw.plansFirst !== null;
    if ([Boolean(fromRun), hasPlans, plansFirst].filter(Boolean).length !== 1 || (hasPlans && !Array.isArray(raw.plans))) {
      return fail(SEQUENCE_PROPOSAL_ERRORS.source);
    }
    if (given(raw.when) || given(raw.every) || given(raw.after)) return fail(SEQUENCE_PROPOSAL_ERRORS.schedule);
    const pr = isObject(raw.pr) ? raw.pr : {};
    if (given(pr.mode) && !PR_MODES.includes(pr.mode)) return fail(SEQUENCE_PROPOSAL_ERRORS.prMode);
    if (given(raw.workspaceId) || raw.noProject === true) return fail(SEQUENCE_PROPOSAL_ERRORS.target);
    if (raw.title !== undefined && raw.title !== null && typeof raw.title !== 'string') return fail(SEQUENCE_PROPOSAL_ERRORS.sequenceTitle);
    if (plansFirst) return validatePlansFirst(raw, { pr, size }, opts);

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

    const refused = refusedWorkflow(members.map((m) => m.workflowId || raw.workflowId));
    if (refused) return fail(refused);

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
      return { position: i + 1, title: clipTitle(m.title) || clipTitle(c.title) || `Run ${i + 1}`, ...(given(m.plan) ? { plan: c.plan } : { brief: c.brief }), dependsOn,
        ...(given(m.workflowId) ? { workflowId: m.workflowId } : {}) };
    });
    return { ok: true, card };
  }

  async function validatePlansFirst(raw, { pr, size }, opts) {
    const pf = raw.plansFirst;
    if (!isObject(pf)) return fail(SEQUENCE_PROPOSAL_ERRORS.plansFirstShape);
    for (const key of Object.keys(pf)) if (!PLANS_FIRST_KEYS.has(key)) return fail(SEQUENCE_PROPOSAL_ERRORS.plansFirstKey(key));
    if (typeof pf.workflowId !== 'string' || !pf.workflowId.trim()) return fail(SEQUENCE_PROPOSAL_ERRORS.plansFirstWorkflow);
    if (typeof pf.brief !== 'string' || !pf.brief.trim()) return fail(SEQUENCE_PROPOSAL_ERRORS.plansFirstBrief);
    if (typeof raw.workflowId !== 'string' || !raw.workflowId.trim()) return fail(SEQUENCE_PROPOSAL_ERRORS.plansFirstBuild);
    const refused = refusedWorkflow([pf.workflowId, raw.workflowId]);
    if (refused) return fail(refused);
    if (given(raw.nodes)) return fail(SEQUENCE_PROPOSAL_ERRORS.plansFirstNodes);
    if (pr.mode === 'stacked') return fail(SEQUENCE_PROPOSAL_ERRORS.plansFirstStacked);
    if (!size) return fail(SEQUENCE_PROPOSAL_ERRORS.plansFirstSize);

    const shared = {};
    for (const key of SHARED_KEYS) if (key !== 'nodes' && raw[key] !== undefined) shared[key] = raw[key];
    if (given(pr.open)) shared.pr = { open: pr.open };
    const seqTitle = clipTitle(raw.title);
    const inp = { ...shared, ...(seqTitle ? { title: `Plan: ${seqTitle}` } : {}), brief: pf.brief, workflowId: pf.workflowId.trim() };
    let r;
    try { r = await validateProposal(inp, opts); } catch (err) { r = { ok: false, errors: [String((err && err.message) || err)] }; }
    if (!r || !r.ok) return { ok: false, errors: (r && Array.isArray(r.errors) && r.errors.length ? r.errors : ['invalid proposal']).map((e) => `plansFirst: ${e}`) };
    const first = r.card;
    if (first.target !== 'project' || first.workMode === 'folder' || !first.projectDir) return fail(SEQUENCE_PROPOSAL_ERRORS.target);

    let build;
    try { build = await assertRunnableWorkflow(raw.workflowId.trim()); }
    catch (err) { return fail(err && err.message ? err.message : `The workflow "${raw.workflowId.trim()}" no longer exists. Pick another one.`); }
    const planningTpl = await Promise.resolve().then(() => readWorkflow(first.workflowId)).catch(() => null);
    if (planning) {
      let leaves = false;
      try { leaves = planning.leaves(planningTpl) === true; } catch { leaves = false; }
      if (!leaves) {
        const name = (planningTpl && typeof planningTpl.name === 'string' && planningTpl.name) || first.workflowName || first.workflowId;
        return fail(SEQUENCE_PROPOSAL_ERRORS.leavesNoPlans(name));
      }
    }
    const noPlan = workflowPlanRefusal(build);
    if (noPlan) return fail(noPlan);
    const verdict = taskSize(size);
    if (planning && verdict !== 'large' && size.person !== 'plan') return fail(SEQUENCE_PROPOSAL_ERRORS.smallTask(verdict, taskSizeWords(size)));

    const named = Array.isArray(first.named) ? first.named.slice() : [];
    const memberTitle = clipTitle(inp.title) || clipTitle(first.title) || 'Run 1';
    const card = {
      type: SEQUENCE_CARD_TYPE, title: seqTitle || clipTitle(first.title) || memberTitle,
      projectKey: first.projectKey, projectName: first.projectName, projectDir: first.projectDir,
      workflowId: build.id, workflowName: build.name, steps: workflowStepNames(build),
      sourceBranch: first.sourceBranch || null,
      pr: { open: (first.pr && first.pr.open) || null, mode: 'one' },
      named,
      ...(first.note ? { note: first.note } : {}),
      ...(first.warning ? { warning: first.warning } : {}),
      plansFirst: { workflowId: first.workflowId, workflowName: first.workflowName, steps: workflowStepNames(planningTpl) },
    };
    for (const [name, key] of NAMED_VALUE) if (named.includes(name) && first[key] !== undefined && first[key] !== null) card[key] = first[key];
    card.members = [{ position: 1, title: memberTitle, brief: first.brief, dependsOn: [], workflowId: first.workflowId }];
    return { ok: true, card };
  }
  return { validateRunSequence };
}

function refusedWorkflow(ids) {
  for (const id of ids) {
    const text = typeof id === 'string' ? sequenceWorkflowRefusal(id.trim()) : null;
    if (text) return text;
  }
  return null;
}

function fail(error) { return { ok: false, errors: [error] }; }

export const { validateRunSequence } = createRunSequenceValidator({ planning: catalogPlanning() });
