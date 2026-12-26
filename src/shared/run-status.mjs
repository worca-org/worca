export const LIVE = Object.freeze(['created', 'starting', 'running', 'pausing']);
export const LIVE_SET = Object.freeze(new Set(LIVE));

export const ENDED = Object.freeze(['done', 'error', 'stopped']);
export const ENDED_SET = Object.freeze(new Set(ENDED));

export const TERMINAL = Object.freeze([...ENDED, 'aborted', 'failed', 'complete', 'completed', 'interrupted']);
export const TERMINAL_SET = Object.freeze(new Set(TERMINAL));

export const PARKED = Object.freeze(['paused', 'interrupted']);
export const PARKED_SET = Object.freeze(new Set(PARKED));

// Why: Not escaped: a value from outside must be bound in the query, never passed to this.
export const sqlStatuses = (list) => list.map((s) => `'${s}'`).join(', ');

export const openQuestion = (run) => (run && !ENDED_SET.has(String(run.status || '').toLowerCase()) && run.pendingQuestion) || null;

export function endedByRow(tabStatus, savedStatus) {
  const saved = String(savedStatus || '').toLowerCase();
  return PARKED_SET.has(String(tabStatus || '').toLowerCase()) && ENDED_SET.has(saved) ? saved : '';
}
