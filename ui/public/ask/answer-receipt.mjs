import { askKindOf } from './registry.mjs';

export const AGREEMENT_RECEIPT = 'Requirements agreed';

const NAMED = new Map();
const NAMED_MAX = 200;

export function receiptText(pq, payload) {
  if (!pq) return null;
  const d = (payload || {}).decision;
  const kind = askKindOf(pq);
  if (kind === 'gate') return d === 'another' ? 'Another cycle started' : 'Accepted as is';
  if (kind === 'recovery') return d === 'retry' ? 'Retried' : d === 'abort' ? 'Aborted' : 'Paused';
  if (kind === 'plan' && pq.plan && pq.plan.attached) {
    return d === 'approve' ? AGREEMENT_RECEIPT : d === 'stop' ? 'Stopped at the requirements' : null;
  }
  return null;
}

const keyOf = (runId, id) => `${runId || ''}|${id}`;

export function noteAnswer(runId, pq, payload, { words } = {}) {
  if (!pq || !pq.id) return;
  const text = words?.(pq, payload) ?? receiptText(pq, payload);
  if (!text) return;
  const key = keyOf(runId, pq.id);
  NAMED.delete(key);
  NAMED.set(key, { text, answers: Array.isArray(payload && payload.answers) ? payload.answers : [] });
  if (NAMED.size > NAMED_MAX) NAMED.delete(NAMED.keys().next().value);
}
export const forgetAnswer = (runId, id) => { NAMED.delete(keyOf(runId, id)); };
export const namedAnswer = (runId, id) => (id ? NAMED.get(keyOf(runId, id)) || null : null);
