import { clip } from './text.mjs';

export const RUN_QUESTION_TYPE = 'run-question';

export const ANSWERED_ELSEWHERE = 'Answered elsewhere';

export const CLOSED_WORDS = Object.freeze({
  paused: 'Not answered: the run was paused.', stopped: 'Not answered: the run was stopped.',
  error: 'Not answered: the run failed.', restart: 'Not answered: Worca restarted while the run waited.',
  other: 'Not answered.' });

export function runQuestionsAsCards() {
  return true;
}

export function runStepLabel(stepper, nodeId, agent = '') {
  const named = (n) => n && n.id === nodeId && typeof n.label === 'string' && n.label;
  if (stepper && nodeId) {
    const nodes = stepper.graph && Array.isArray(stepper.graph.nodes) ? stepper.graph.nodes : [];
    const fromGraph = nodes.find(named);
    if (fromGraph) return fromGraph.label;
    for (const step of Array.isArray(stepper.steps) ? stepper.steps : []) {
      const cell = step && Array.isArray(step.nodes) ? step.nodes.find(named) : null;
      if (cell) return cell.label;
    }
  }
  return typeof agent === 'string' ? agent : '';
}

export function runQuestionHeading(pq, step = '') {
  const q = pq || {};
  const who = typeof step === 'string' ? step : '';
  if (q.kind === 'workflow') return 'Review the workflow';
  if (q.kind === 'form') return q.title ? String(q.title) : (who ? `${who} needs your input` : 'Your input is needed');
  const n = Array.isArray(q.questions) ? q.questions.length : (Array.isArray(q.issues) ? q.issues.length : 1);
  if (!who) return n > 1 ? `${n} questions` : 'A question';
  return n > 1 ? `${n} questions from ${who}` : `A question from ${who}`;
}

const DECISION_WORDS = { approve: 'Approved', reject: 'Rejected', decline: 'Declined', revise: 'Changes asked',
  retry: 'Retry', skip: 'Skipped', stop: 'Stopped' };

export function youAnsweredText(pq, payload, step = '') {
  const q = pq || {};
  const p = payload && typeof payload === 'object' ? payload : {};
  const heading = runQuestionHeading(q, step);
  if (q.kind === 'questions' || q.kind === 'clarify') {
    const asked = Array.isArray(q.questions) ? q.questions : [];
    const parts = (Array.isArray(p.answers) ? p.answers : [])
      .filter((a) => a && typeof a.choice === 'string' && a.choice.trim())
      .map((a) => {
        const text = a.question || (asked.find((x) => x && x.id === a.id) || {}).question || '';
        return `${clip(text, 200)} ${clip(a.choice, 120)}`.trim();
      });
    return parts.length ? clip(parts.join(' · '), 400) : `${heading}: sent without answers`;
  }
  if (q.kind === 'form') return `${q.title ? String(q.title) : heading} · sent`;
  if (typeof p.decision === 'string') return `${heading} · ${DECISION_WORDS[p.decision] || p.decision}`;
  return `${heading} · answered`;
}

export function questionOutcome(reason, { mine = false } = {}) {
  if (reason === 'answered') return { state: 'answered', by: mine ? 'you' : 'elsewhere' };
  if (reason === 'night-mode' || reason === 'network-back') return { state: 'answered', by: 'elsewhere' };
  if (reason === 'paused' || reason === 'stopped' || reason === 'error') return { state: 'closed', reason };
  return { state: 'closed', reason: 'other' };
}
