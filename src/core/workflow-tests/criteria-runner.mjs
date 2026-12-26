import { judgeModelOfExample } from './judge-models.mjs';
import { recordTestJudgeCost } from '../cost-budget.mjs';
import { mainResult, readTryPatch } from './result.mjs';
import { exampleSourcesText } from './sources-text.mjs';
import { judgeCriterion, judgePair, JUDGE_DEFAULTS } from './judge.mjs';
import { SUBJECT_MAX, CHANGES_HEADING } from './judge-prompt.mjs';
import { finishedTry, pairTriesOf } from '../../shared/workflow-tests/criteria-verdicts.mjs';
import * as store from './store.mjs';
import * as cs from './criteria-store.mjs';
import { tx } from '../db.mjs';
import { claudeAuthForRoles } from '../config.mjs';

export async function subjectOfTry(t, { readMain = mainResult, readPatch = readTryPatch } = {}) {
  const m = t && t.pipelineId ? await readMain(t.pipelineId) : { text: null };
  let text = typeof m.text === 'string' ? m.text : '';
  if (t && (t.startCommit || t.changes)) {
    const p = await readPatch(t.pipelineId, SUBJECT_MAX);
    if (p && p.patch) text = `${text}\n\n${CHANGES_HEADING}\n${p.patch}`;
  }
  return text;
}

export function createCriteriaJudge(deps = {}) {
  const d = { judgeCriterion, judgePair, subjectOf: (t) => subjectOfTry(t), contextOf: (ex) => exampleSourcesText(ex), book: recordTestJudgeCost,
    budget: () => JUDGE_DEFAULTS.budget(), ...deps };
  const blockedNow = () => { try { const b = d.budget(); return !!(b && b.blocked); } catch { return false; } };
  const cutCode = (said, halted, stopped, overCap) => {
    if (said.error !== 'failed' || !halted()) return said;
    const why = stopped();
    const code = overCap() || why === 'cap' ? 'cap' : why === 'person' ? 'stopped' : null;
    return code ? { ...said, error: code } : said;
  };

  const missingOf = (example, t) => {
    const model = judgeModelOfExample(example);
    if (!model || !finishedTry(t)) return [];
    return ((example && example.criteria) || []).filter((c) => cs.needsJudging(t.id, cs.criterionFp(c.text), model));
  };
  async function judgeTry(example, t, { testRunId = null, mock = false, stopped = () => false, overCap = () => false, signal = null } = {}) {
    const halted = () => stopped() || !!(signal && signal.aborted);
    const model = judgeModelOfExample(example);
    const todo = missingOf(example, t);
    if (!todo.length) return [];
    const subject = await d.subjectOf(t);
    const context = d.contextOf(example);
    const out = [];
    for (const c of todo) {
      if (halted() || overCap()) break;
      const fp = cs.criterionFp(c.text);
      const book = (usd, costKind) => {
        try {
          return d.book({ workflowId: example.workflowId, exampleId: example.id, testRunId, purpose: 'try', model, amountUsd: usd, costKind });
        } catch (e) {
          // Why: Rethrown: swallowed here, the test would go on paying with this spend missing from its cap.
          console.error(`[workflow-tests] spend not recorded: USD ${usd} (${costKind}), model ${model}, workflow ${example.workflowId}, example ${example.id}, test run ${testRunId}: ${e && e.message ? e.message : e}`);
          throw e;
        }
      };
      let capped = false;
      const budget = () => { if (overCap()) { capped = true; return { blocked: true }; } return d.budget(); };
      const said = await d.judgeCriterion({ criterion: c.text, subject, context, model, mock: mock || !!t.mock, signal, book }, { budget });
      const j = said.error === 'limit' && capped ? { ...said, error: 'cap' } : cutCode(said, halted, stopped, overCap);
      out.push(cs.insertJudgement({ workflowId: example.workflowId, exampleId: example.id, criterionId: c.id, fp, model, purpose: 'try', tryId: t.id, testRunId, j }));
      if (j.error === 'limit' || j.error === 'cap') break;
    }
    return out;
  }

  async function judgeMissing(run, { stopped = () => false, overCap = () => false, onProgress = null, signal = null } = {}) {
    const halted = () => stopped() || !!(signal && signal.aborted);
    try { await claudeAuthForRoles(); } catch {}
    const examples = new Map();
    const exampleOf = (id) => { if (!examples.has(id)) examples.set(id, store.readExample(run.workflowId, id)); return examples.get(id); };
    const todo = store.triesOfRun(run.id).filter((t) => (t.status === 'passed' || t.status === 'failed') && missingOf(exampleOf(t.exampleId), t).length);
    const say = (done) => { if (onProgress) onProgress(done === null ? null : { done, of: todo.length }); };
    say(0);
    for (const [i, t] of todo.entries()) {
      if (halted() || overCap()) return;
      await judgeTry(exampleOf(t.exampleId), t, { testRunId: run.id, mock: !!t.mock, stopped, overCap, signal });
      if (!halted()) say(i + 1);
    }
    say(null);
    await judgePairs(run, { stopped: halted, overCap, signal });
  }

  function leaveUnchecked(run, { error = null, overCap = () => false, stopReason = null } = {}) {
    const tries = store.triesOfRun(run.id).filter((t) => (t.status === 'passed' || t.status === 'failed') && finishedTry(t));
    const had = new Set(cs.tryJudgements(tries.map((t) => t.id)).map((j) => `${j.tryId}|${j.fp}|${j.model}`));
    const examples = new Map();
    const rows = [];
    for (const t of tries) {
      if (!examples.has(t.exampleId)) examples.set(t.exampleId, store.readExample(run.workflowId, t.exampleId));
      const ex = examples.get(t.exampleId);
      const model = judgeModelOfExample(ex);
      if (!model) continue;
      for (const c of ex.criteria || []) {
        const fp = cs.criterionFp(c.text);
        if (!had.has(`${t.id}|${fp}|${model}`)) rows.push({ workflowId: run.workflowId, exampleId: ex.id, criterionId: c.id, fp, model, purpose: 'try', tryId: t.id, testRunId: run.id });
      }
    }
    if (!rows.length) return;
    const code = error || (overCap() ? 'cap' : blockedNow() ? 'limit' : stopReason === 'person' ? 'pending' : 'failed');
    tx(() => { for (const r of rows) cs.insertJudgement({ ...r, j: { met: null, error: code } }); });
  }

  async function judgePairs(run, { stopped = () => false, overCap = () => false, signal = null } = {}) {
    if (run.a == null) return;
    const tries = store.triesOfRun(run.id);
    for (const id of run.exampleIds) {
      if (stopped() || (signal && signal.aborted) || overCap()) return;
      const ex = store.readExample(run.workflowId, id);
      const liked = ex ? cs.readLiked(ex.id) : null;
      if (!ex || !judgeModelOfExample(ex) || (!ex.criteria.length && !liked)) continue;
      const { A, B } = pairTriesOf(tries, id);
      if (!A || !B) continue;
      const fp = cs.pairFp(liked ? cs.likedSha(ex.id) : null);
      const had = cs.pairJudgement(A.id, B.id);
      if (had && had.fp === fp && !cs.RETRY_ERRORS.includes(had.error)) continue;
      const book = (usd, costKind) => {
        try {
          return d.book({ workflowId: run.workflowId, exampleId: id, testRunId: run.id, purpose: 'pair', model: judgeModelOfExample(ex), amountUsd: usd, costKind });
        } catch (e) {
          console.error(`[workflow-tests] spend not recorded: USD ${usd} (${costKind}), model ${judgeModelOfExample(ex)}, workflow ${run.workflowId}, example ${id}, test run ${run.id}: ${e && e.message ? e.message : e}`);
          throw e;
        }
      };
      let capped = false;
      const budget = () => { if (overCap()) { capped = true; return { blocked: true }; } return d.budget(); };
      const first = had && had.fp === fp && had.model === judgeModelOfExample(ex) && had.variant && had.variant.first ? had.variant.first : null;
      const said = await d.judgePair({ a: await d.subjectOf(A), b: await d.subjectOf(B), liked: liked ? liked.text : null, context: d.contextOf(ex),
        model: judgeModelOfExample(ex), mock: !!(A.mock || B.mock), signal, book, ...(first ? { first } : {}) }, { budget });
      const j = said.error === 'limit' && capped ? { ...said, error: 'cap' } : cutCode(said, () => stopped() || !!(signal && signal.aborted), stopped, overCap);
      cs.insertJudgement({ workflowId: run.workflowId, exampleId: id, fp, model: judgeModelOfExample(ex), purpose: 'pair', tryId: A.id, otherTryId: B.id, testRunId: run.id,
        variant: { question: liked ? 'liked' : 'better', swapped: j.swapped, ...(j.first ? { first: j.first } : {}) }, j });
      if (j.error === 'limit' || j.error === 'cap') return;
    }
  }
  return { judgeTry, judgeMissing, judgePairs, leaveUnchecked };
}
