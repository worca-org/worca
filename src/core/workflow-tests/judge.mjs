import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { helperCall as realHelperCall } from '../helper-call/index.mjs';
import { interviewCallOptions } from '../requirements/interview.mjs';
import { userClaudeSignIn } from '../claude-user-settings.mjs';
import { mockEnabled } from '../claude-runner.mjs';
import { budgetStatus } from '../cost-budget.mjs';
import { worcaHome } from '../projects.mjs';
import { judgeSystemPrompt, fenceTag, SUBJECT_MAX, CONTEXT_MAX, clipText, judgePrompt, parseJudgeReply, proofFound, mockJudgement,
  pairSystemPrompt, pairPrompt, parsePairReply } from './judge-prompt.mjs';
import { firstLine as firstErrLine } from '../../shared/error-text.mjs';

export const JUDGE_TIMEOUT_MS = 120_000;
// Why: This folder must stay empty: in any other, that folder's settings,
// hooks and CLAUDE.md would load into every check.
export function judgeScratch() {
  const d = join(worcaHome(), 'tmp', 'workflow-tests', 'judge');
  mkdirSync(d, { recursive: true });
  return d;
}
export const firstLine = (e) => firstErrLine(e, 300);
const STOPPED = Object.freeze({ error: 'failed', detail: 'stopped' });
const aborted = (signal) => !!(signal && signal.aborted);
const failedCost = (e, signal) => ({ usd: Number(e && e.costUsd) || 0, kind: (e && e.costKind) || (aborted(signal) ? 'unknown' : 'billed') });

export const JUDGE_DEFAULTS = Object.freeze({
  helperCall: (args) => realHelperCall(args),
  userSignIn: () => userClaudeSignIn(),
  mock: () => mockEnabled({}),
  budget: () => budgetStatus(),
  scratch: () => judgeScratch(),
  timeoutMs: JUDGE_TIMEOUT_MS,
});

export async function modelCall({ model, system, prompt, signal = null }, d = {}) {
  const x = { ...JUDGE_DEFAULTS, ...d };
  const cwd = x.scratch();
  const claudeOptions = interviewCallOptions('round', { cwd, prompt, model, systemPrompt: system, noSessionPersistence: true },
    { keepUserSettings: !!x.userSignIn() });
  const r = await x.helperCall({ engine: 'claude', model, cwd, prompt, timeoutMs: x.timeoutMs, signal, claudeOptions });
  return { text: r.text || '', costUsd: Number(r.costUsd) || 0, costKind: r.costKind || 'billed' };
}

export async function judgeCriterion({ criterion, subject, context = '', model, mock = false, signal = null, book = () => {} }, d = {}) {
  const x = { ...JUDGE_DEFAULTS, ...d };
  const t0 = Date.now();
  let cost = 0;
  const done = (r) => ({ met: null, reason: null, proof: null, proofFound: false, error: null, ...r, costUsd: Math.round(cost * 1e6) / 1e6, ms: Date.now() - t0 });
  if (typeof subject !== 'string' || !subject.trim()) return done({ error: 'no-result' });
  if (mock || x.mock()) {
    const m = mockJudgement(criterion, subject);
    return proofFound(m.proof, subject) ? done({ met: m.verdict === 'met', reason: m.reason, proof: m.proof, proofFound: true })
      : done({ reason: m.reason, proof: m.proof, error: 'no-proof' });
  }
  const s = clipText(subject, SUBJECT_MAX);
  const tag = fenceTag();
  const prompt = judgePrompt({ criterion, result: s.text, context: clipText(context, CONTEXT_MAX).text, cut: s.cut, tag });
  const system = judgeSystemPrompt(tag);
  let last = { error: 'unreadable' };
  for (let attempt = 0; attempt < 2; attempt += 1) {
    if (aborted(signal)) return done(STOPPED);
    const b = x.budget();
    if (b && b.blocked) return done({ error: 'limit' });
    let r;
    try {
      r = await modelCall({ model, system, prompt, signal }, x);
    } catch (e) {
      const f = failedCost(e, signal);
      cost += f.usd;
      if (f.usd > 0 || f.kind === 'unknown') book(f.usd, f.kind);
      return done({ error: 'failed', detail: firstLine(e) });
    }
    cost += r.costUsd;
    if (r.costUsd > 0 || r.costKind === 'unknown') book(r.costUsd, r.costKind);
    const p = parseJudgeReply(r.text);
    if (!p) { last = { error: 'unreadable' }; continue; }
    if (proofFound(p.proof, subject)) return done({ met: p.verdict === 'met', reason: p.reason, proof: p.proof, proofFound: true });
    last = { error: 'no-proof', reason: p.reason, proof: p.proof };
  }
  return done(last);
}

export async function judgePair({ a, b, liked = null, context = '', model, mock = false, signal = null, first = null, book = () => {} }, d = {}) {
  const x = { ...JUDGE_DEFAULTS, ...d };
  const t0 = Date.now();
  let cost = 0;
  const done = (r) => ({ winner: null, reason: null, swapped: null, error: null, ...r, costUsd: Math.round(cost * 1e6) / 1e6, ms: Date.now() - t0 });
  if (!String(a ?? '').trim() || !String(b ?? '').trim()) return done({ error: 'no-result' });
  if (mock || x.mock()) return done({ winner: 'tie', reason: 'Mock check: both results look alike.', swapped: 'tie' });
  const half = Math.floor(SUBJECT_MAX / 2);
  const A = clipText(a, half).text; const B = clipText(b, half).text;
  const L = liked ? clipText(liked, half).text : null; const C = clipText(context, CONTEXT_MAX).text;
  const ask = async (first, second) => {
    if (aborted(signal)) return { ...STOPPED };
    const bb = x.budget();
    if (bb && bb.blocked) return { error: 'limit' };
    const tag = fenceTag();
    let r;
    try {
      r = await modelCall({ model, system: pairSystemPrompt(tag), prompt: pairPrompt({ first, second, liked: L, context: C, tag }), signal }, x);
    } catch (e) {
      const f = failedCost(e, signal);
      cost += f.usd;
      if (f.usd > 0 || f.kind === 'unknown') book(f.usd, f.kind);
      return { error: 'failed', detail: firstLine(e) };
    }
    cost += r.costUsd;
    if (r.costUsd > 0 || r.costKind === 'unknown') book(r.costUsd, r.costKind);
    return parsePairReply(r.text) || { error: 'unreadable' };
  };
  const kept = first && ['first', 'second', 'same'].includes(first.winner) && typeof first.reason === 'string' ? { winner: first.winner, reason: first.reason } : null;
  const one = kept || await ask(A, B);
  if (one.error) return done(one);
  const two = await ask(B, A);
  if (two.error) return done({ ...two, first: { winner: one.winner, reason: one.reason } });
  const w1 = one.winner === 'first' ? 'a' : one.winner === 'second' ? 'b' : 'tie';
  const w2 = two.winner === 'first' ? 'b' : two.winner === 'second' ? 'a' : 'tie';
  const winner = w1 === w2 ? w1 : 'unsure';
  const sides = (text, firstSide) => text.replace(/\bresult\s*([12])\b/gi, (_m, n) => `result ${(n === '1') === (firstSide === 'A') ? 'A' : 'B'}`);
  const reason = winner === 'unsure' ? 'The checker did not pick the same result both times, so it cannot say which is better.' : sides(one.reason, 'A');
  return done({ winner, reason, swapped: w2 });
}
