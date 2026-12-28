export function runSettled({ runs, answerRun }) {
  const answered = new Set();
  return async function settled(runId, ms = 200000) {
    const t0 = Date.now();
    while (Date.now() - t0 < ms) {
      const e = runs.get(runId);
      if (e && e.settled) return e;
      const pq = e && e.pendingQuestion;
      if (pq && !answered.has(pq.id)) {
        answered.add(pq.id);
        const payload = (pq.kind === 'clarify' || pq.kind === 'questions')
          ? { answers: (pq.questions || []).map((q) => ({ id: q.id, choice: (q.options || []).find((o) => o && o.trim()) || 'auto' })) }
          : { decision: 'continue' };
        answerRun(runId, pq.id, payload);
      }
      await new Promise((r) => setTimeout(r, 50));
    }
    const e = runs.get(runId);
    throw new Error(`run ${runId} never settled: status=${e?.status} question=${e?.pendingQuestion?.id || null}`);
  };
}
