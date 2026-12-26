import { autoAnswerPayload, autoChoice } from '../run-text.mjs';
import { PLAN_ASK_KIND } from '../../shared/ask-kinds.mjs';

export const TRY_ANSWERED_BY = 'workflow-test';

export function normQuestion(s) {
  return String(s ?? '').normalize('NFKC').toLowerCase().replace(/[\p{P}\p{S}]+/gu, ' ').replace(/\s+/g, ' ').trim();
}

export function findAnswer(question, answers) {
  const want = normQuestion(question);
  if (!want) return null;
  const hit = (Array.isArray(answers) ? answers : []).find((a) => a && normQuestion(a.question) === want);
  return hit ? hit.answer : null;
}

const quote = (s) => `"${String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, 200)}"`;

const ASKED_TEXT_MAX = 2000;
const askedText = (s) => { const t = String(s ?? '').trim(); return t.length > ASKED_TEXT_MAX ? `${t.slice(0, ASKED_TEXT_MAX)}…` : t; };
const asked = (question, answer, how) => ({ question: askedText(question), answer: answer == null ? null : askedText(answer), how });
const formValuesText = (values) => Object.entries(values && typeof values === 'object' ? values : {})
  .map(([k, v]) => `${k}: ${typeof v === 'string' ? v : JSON.stringify(v)}`).join(', ');

export function planAnswer(q, { answers = [], otherwise = 'pick' } = {}) {
  const kind = q && q.kind;
  if (kind === 'questions' || kind === 'clarify') {
    const out = [];
    const help = [];
    const list = [];
    for (const item of Array.isArray(q.questions) ? q.questions : []) {
      const canned = findAnswer(item.question, answers);
      let choice = null;
      const unusable = canned != null;
      if (canned != null) {
        const opt = (Array.isArray(item.options) ? item.options : []).find((o) => typeof o === 'string' && normQuestion(o) === normQuestion(canned));
        choice = opt ?? (item.allowFreeText !== false ? canned : null);
      }
      if (choice == null) {
        if (otherwise === 'fail') {
          help.push({ question: String(item.question || '') });
          list.push(asked(item.question, null, unusable ? 'unusable' : 'none'));
          const why = unusable ? "this example's answer could not be used for it" : 'this example has no answer for it';
          return { kind: 'fail', reason: `Worca asked ${quote(item.question)}, and ${why}.`, help, asked: list };
        }
        choice = autoChoice(item);
        list.push(asked(item.question, choice, unusable ? 'unusable' : 'picked'));
      } else list.push(asked(item.question, canned, 'example'));
      out.push({ id: item.id, choice });
    }
    return { kind: 'answer', payload: { answers: out }, help, asked: list };
  }
  if (kind === 'gate') return { kind: 'answer', payload: { decision: 'continue' }, help: [], asked: [] };
  if (kind === 'recovery') {
    const first = q.recovery && q.recovery.message ? String(q.recovery.message).split('\n')[0].slice(0, 200) : '';
    return { kind: 'fail', reason: `The try hit a problem it could not get past${first ? `: ${first}` : '.'}`, help: [{ question: 'How to go on after a problem' }],
      asked: [] };
  }
  if (kind === PLAN_ASK_KIND) return { kind: 'fail', reason: 'Worca asked a person to approve a plan.', help: [{ question: 'Approve the plan' }], asked: [] };
  if (kind === 'form') {
    const title = String(q.title || 'Fill in a form');
    if (otherwise === 'fail') {
      const help = [{ question: title }];
      return { kind: 'fail', reason: `Worca asked to fill in ${quote(q.title || 'a form')}, and this example has no answers for forms.`, help,
        asked: [asked(title, null, 'none')] };
    }
    const payload = autoAnswerPayload(q);
    return { kind: 'answer', payload, help: [], asked: [asked(title, formValuesText(payload.values), 'picked')] };
  }
  return { kind: 'answer', payload: autoAnswerPayload(q), help: [], asked: [] };
}

const WORCA = Object.freeze({ worca: true });

export function attachAnswerer(orch, example, { answer, onHelp = () => {}, onFail = () => {}, onLoopLimit = () => {}, onAsked = () => {}, defer = setImmediate } = {}) {
  const handler = (q) => {
    let plan;
    try { plan = planAnswer(q, example || {}); } catch (err) { onFail(`Worca could not answer a question: ${err && err.message ? err.message : err}`, WORCA); return; }
    if (q && q.kind === 'gate') {
      const n = Number(q.deliveryNo);
      try { onLoopLimit({ nodeId: q.nodeId ?? null, rounds: Number.isFinite(n) && n > 1 ? n - 1 : 0 }); } catch {}
    }
    for (const a of plan.asked || []) { try { onAsked(a); } catch {} }
    for (const h of plan.help) onHelp({ kind: q.kind, question: h.question });
    if (plan.kind === 'fail') { onFail(plan.reason); return; }
    defer(() => {
      let ok = false;
      try { ok = answer(q.id, plan.payload) !== false; } catch (err) { onFail(`Worca's answer was refused: ${err && err.message ? err.message : err}`, WORCA); return; }
      if (!ok) onFail("Worca's answer was not taken: the run no longer waited for it.", WORCA);
    });
  };
  orch.on('question', handler);
  return () => orch.off('question', handler);
}
