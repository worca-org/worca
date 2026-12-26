import { judgeModelOfExample } from './judge-models.mjs';
import { trustOf } from '../../shared/workflow-tests/criteria.mjs';
import * as cs from './criteria-store.mjs';
import { mainResult, readTryPatch } from './result.mjs';
import { CHANGES_HEADING } from './judge-prompt.mjs';
import * as store from './store.mjs';
import { compareModel } from '../../shared/workflow-tests/compare.mjs';
import { byCriterionModel, checkingCounts, trustReportModel } from '../../shared/workflow-tests/criteria-report.mjs';
import { prepare } from '../db.mjs';
import { ratesFor } from '../helper-call/cost.mjs';
import { estimateCost } from '../config.mjs';
import { criterionResult, withCriteria, unreliableOnly, notCheckedEverywhere, finishedTry } from '../../shared/workflow-tests/criteria-verdicts.mjs';

export function trustFor(workflowId, fp, model, memo = null) {
  const k = `${fp}|${model}`;
  if (memo && memo.has(k)) return memo.get(k);
  const t = trustOf({ roundDone: cs.roundDone(workflowId, fp, model), answers: cs.answersFor(workflowId, fp, model) });
  if (memo) memo.set(k, t);
  return t;
}

const OWN_TEST_ERRORS = Object.freeze(['cap', 'limit', 'stopped']);
export function withCriteriaFor(workflowId, tries, { withAnswers = false, by = null, runId = null } = {}) {
  if (!tries.length) return tries;
  const examples = new Map();
  const exOf = (id) => { if (!examples.has(id)) examples.set(id, store.readExample(workflowId, id)); return examples.get(id); };
  const js = new Map(cs.tryJudgements(tries.map((t) => t.id)).map((j) => [`${j.tryId}|${j.fp}|${j.model}`, j]));
  const memo = new Map();
  return withCriteria(tries, (t) => {
    const ex = exOf(t.exampleId);
    const model = judgeModelOfExample(ex);
    if (!ex || !model || !ex.criteria.length) return null;
    return ex.criteria.map((c) => {
      const fp = cs.criterionFp(c.text);
      const row = js.get(`${t.id}|${fp}|${model}`) || null;
      const j = row && OWN_TEST_ERRORS.includes(row.error) && (runId == null || row.testRunId !== Number(runId)) ? null : row;
      return criterionResult(c, j, trustFor(workflowId, fp, model, memo), { finished: finishedTry(t),
        ...(withAnswers && j ? { answer: cs.answerOf(j.id, by) } : {}) });
    });
  });
}

export function reasonOfCriterion(tryIds) {
  const asked = new Set(cs.tryJudgements(tryIds).map((j) => j.fp));
  return (label) => (asked.has(cs.criterionFp(label)) ? 'unchecked' : 'new');
}
export function notCheckedOf(input) {
  const reasonOf = reasonOfCriterion(input.tries.map((t) => t.id));
  return notCheckedEverywhere(input.tries, input.examples).flatMap((n) => ['new', 'unchecked']
    .map((reason) => ({ ...n, reason, criteria: n.criteria.filter((l) => reasonOf(l) === reason) })).filter((e) => e.criteria.length));
}

export function compareNotes(input) {
  const notChecked = notCheckedOf(input);
  if (!input.a) return { unreliableOnly: [], notChecked };
  const shadow = compareModel({ ...input, tries: input.tries.map((t) => (t.shadowStatus ? { ...t, status: t.shadowStatus } : t)) });
  return { unreliableOnly: unreliableOnly(compareModel(input), shadow), notChecked };
}

export function trustOfExample(ex, memo = new Map()) {
  const model = judgeModelOfExample(ex);
  const out = {};
  for (const c of ex.criteria || []) out[c.id] = model ? trustFor(ex.workflowId, cs.criterionFp(c.text), model, memo) : null;
  return out;
}
export function checkingOf(workflowId, exampleIds = null) {
  const memo = new Map();
  const exs = store.listExamples(workflowId).filter((e) => !exampleIds || exampleIds.includes(e.id));
  return checkingCounts(exs.flatMap((e) => [...Object.values(trustOfExample(e, memo)), ...(e.checks || []).filter((k) => k.said).map(() => ({ state: 'exact' }))]));
}
export function byCriterionOf(workflowId, run) {
  const memo = new Map();
  const examples = run.exampleIds.map((id) => store.readExample(workflowId, id)).filter(Boolean)
    .map((e) => ({ id: e.id, name: e.name, criteria: e.criteria, checks: e.checks, trust: trustOfExample(e, memo) }));
  const tries = withCriteriaFor(workflowId, store.triesOfRun(run.id), { runId: run.id });
  const m = byCriterionModel({ examples, hasA: run.a != null, tries });
  const reasonOf = reasonOfCriterion(tries.map((t) => t.id));
  const rows = m.rows.map((r) => (r.uneven ? { ...r, reason: r.exact ? 'unchecked' : reasonOf(r.label) } : r));
  return { ...m, rows, counts: checkingOf(workflowId, run.exampleIds), checkUsd: checkUsdOf(workflowId, run) };
}

export function needsCriteriaJudging(example, t) {
  const model = judgeModelOfExample(example);
  if (!model || !finishedTry(t)) return 0;
  return (example.criteria || []).filter((c) => cs.needsJudging(t.id, cs.criterionFp(c.text), model)).length;
}
const priceMemo = () => { const m = new Map(); return (model) => { if (!m.has(model)) m.set(model, judgeCallUsd(model)); return m.get(model); }; };
export function missingChecksUsd(pairs, price = priceMemo()) {
  let usd = 0;
  for (const { ex, t } of pairs) {
    if (!ex || !t || t.mock) continue;
    const n = needsCriteriaJudging(ex, t);
    if (!n) continue;
    const one = price(judgeModelOfExample(ex));
    if (one === null) return null;
    usd += n * one;
  }
  return usd;
}
export function checkUsdOf(workflowId, run) {
  const examples = new Map();
  const pairs = [];
  for (const t of store.triesOfRun(run.id)) {
    if (t.status !== 'passed' && t.status !== 'failed') continue;
    if (!examples.has(t.exampleId)) examples.set(t.exampleId, store.readExample(workflowId, t.exampleId));
    pairs.push({ ex: examples.get(t.exampleId), t });
  }
  return missingChecksUsd(pairs);
}
export function sideCheckPlan(items, tries, { mock = false } = {}) {
  if (mock) return { fresh: 0, withReuse: 0 };
  const price = priceMemo();
  let fresh = 0;
  let withReuse = 0;
  for (const { ex, kept } of items) {
    const n = judgeModelOfExample(ex) ? (ex.criteria || []).length : 0;
    if (!n) continue;
    const one = price(judgeModelOfExample(ex));
    const newTries = Math.max(0, tries - kept.length);
    fresh = one === null || fresh === null ? null : fresh + tries * n * one;
    if (newTries) withReuse = one === null || withReuse === null ? null : withReuse + newTries * n * one;
  }
  const missing = missingChecksUsd(items.flatMap(({ ex, kept }) => kept.map((t) => ({ ex, t }))), price);
  return { fresh, withReuse: withReuse === null || missing === null ? null : withReuse + missing };
}

const median = (xs) => { const s = [...xs].sort((a, b) => a - b); if (!s.length) return null; const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const PAIRS_ASKED = true;
export function judgeCallUsd(model, { rates = (m) => ratesFor('claude', m), estimate = estimateCost } = {}) {
  const rows = prepare(`SELECT amount_usd AS u, cost_kind AS k FROM wf_test_judge_ledger WHERE purpose = 'try' AND model = ? ORDER BY id DESC LIMIT 20`).all(model);
  if (rows.some((r) => r.k === 'unknown')) return null;
  const own = rows.map((r) => Number(r.u));
  if (own.length) return median(own);
  const priced = model ? rates(model) : null;
  return priced ? estimate({ input_tokens: 6000, output_tokens: 250 }, priced) : null;
}
export function pairUsd(model) {
  const rows = prepare(`SELECT amount_usd AS u, cost_kind AS k FROM wf_test_judge_ledger WHERE purpose = 'pair' AND model = ? ORDER BY id DESC LIMIT 20`).all(model);
  if (rows.some((r) => r.k === 'unknown')) return null;
  if (rows.length) return 2 * median(rows.map((r) => Number(r.u)));
  const one = judgeCallUsd(model);
  return one === null ? null : 2 * one;
}
export function criteriaPlanOf(workflowId, exampleIds = [], { hasA = false, mock = false } = {}) {
  const exs = store.listExamples(workflowId).filter((e) => (!exampleIds.length || exampleIds.includes(e.id)) && judgeModelOfExample(e) && (e.criteria.length || cs.readLiked(e.id)));
  if (!exs.length) return null;
  if (mock || !PAIRS_ASKED || !hasA) return { pairsUsd: 0 };
  const memo = new Map();
  const prices = exs.map((e) => { if (!memo.has(judgeModelOfExample(e))) memo.set(judgeModelOfExample(e), pairUsd(judgeModelOfExample(e))); return memo.get(judgeModelOfExample(e)); });
  return { pairsUsd: prices.some((u) => u === null) ? null : prices.reduce((sum, u) => sum + u, 0) };
}

const utf8Clip = (text, max) => {
  const b = Buffer.from(text);
  if (b.length <= max) return b;
  let end = max;
  while (end > 0 && (b[end] & 0xc0) === 0x80) end -= 1;
  return b.subarray(0, end);
};
export async function likedFromPipeline(example, pipelineId, { readMain = mainResult, readPatch = readTryPatch, at = null } = {}) {
  const m = await readMain(pipelineId);
  if (typeof m.text !== 'string' || !m.text.trim()) throw store.testError('this run left no result to keep', 'BAD_REQUEST');
  if (!example.project) { cs.putLiked(example.id, { kind: 'text', name: m.name || 'result.md', data: utf8Clip(m.text, cs.LIKED_MAX), fromPipeline: pipelineId }); return; }
  const p = await readPatch(pipelineId, cs.LIKED_MAX);
  const files = p && p.patch ? (p.patch.match(/^diff --git /gm) || []).length : 0;
  const date = new Date(at || Date.now());
  const on = Number.isNaN(date.getTime()) ? '' : ` on ${date.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })}`;
  const text = p && p.patch ? `${m.text}\n\n${CHANGES_HEADING}\n${p.patch}` : m.text;
  cs.putLiked(example.id, { kind: 'changes', name: `Changes from the run${on} · ${files} ${files === 1 ? 'file' : 'files'}`,
    data: utf8Clip(text, cs.LIKED_MAX), fromPipeline: pipelineId });
}

export function pairOf(tA, tB, { by = null } = {}) {
  if (!tA || !tB) return null;
  const j = cs.pairJudgement(tA.id, tB.id);
  if (!j || !j.winner) return null;
  return { judgementId: j.id, winner: j.winner, reason: j.reason, question: j.variant && j.variant.question === 'liked' ? 'liked' : 'better', answer: cs.answerOf(j.id, by) };
}

export function trustReportOf(workflowId, { checker }) {
  const memo = new Map();
  const examples = store.listExamples(workflowId);
  const live = new Set();
  const liveEx = new Set();
  const criteria = examples.flatMap((e) => {
    const t = trustOfExample(e, memo);
    const model = judgeModelOfExample(e);
    if (model) liveEx.add(`${e.id}|${model}`);
    return e.criteria.map((c) => {
      const key = model ? `${cs.criterionFp(c.text)}|${model}` : null;
      if (key) live.add(key);
      return { exampleId: e.id, exampleName: e.name, criterionId: c.id, text: c.text, trust: t[c.id], trustKey: key };
    });
  });
  const rounds = cs.latestRounds(workflowId).filter((r) => live.has(`${r.fp}|${r.model}`)).map((r) => {
    const v = checker.view(r, { anyone: true });
    return { criterionText: v.criterion, cards: v.cards, same: v.auto.same, padding: v.auto.padding, at: r.finishedAt, cost: v.costUsd };
  });
  const pairs = cs.pairJudgements(workflowId, liveEx).map((j) => ({ winner: j.winner, swapped: j.variant ? j.variant.swapped : null }));
  const lastAt = rounds.map((r) => r.at).filter(Boolean).sort().at(-1) || null;
  const exactChecks = examples.reduce((s, e) => s + (e.checks || []).filter((k) => k.said).length, 0);
  return trustReportModel({ criteria, rounds, pairs, proofs: cs.tryProofCounts(workflowId, live), lastAt, costUsd: rounds.reduce((s, r) => s + r.cost, 0), exactChecks });
}
