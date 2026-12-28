import { NOT_CHECKED } from './criteria-text.mjs';

export const RETRY_ERRORS = Object.freeze(['limit', 'cap', 'failed', 'stopped', 'pending']);

export const finishedTry = (t) => !!(t && t.verdict && t.verdict.facts && t.verdict.facts.status === 'done' && !t.verdict.worcaProblem);

export function pairTriesOf(tries, exampleId) {
  const first = (side) => tries.filter((t) => t.exampleId === exampleId && t.side === side && (t.status === 'passed' || t.status === 'failed') && finishedTry(t))
    .sort((x, y) => x.tryNo - y.tryNo)[0] || null;
  return { A: first('a'), B: first('b') };
}

export function criterionResult(c, j, trust, { finished = true, answer } = {}) {
  const base = { id: c.id, label: c.text, trust };
  if (!finished) return { ...base, met: null, value: NOT_CHECKED['not-finished'], decides: false };
  if (!j) return { ...base, met: null, value: NOT_CHECKED.pending, decides: false, pending: true };
  if (j.error || j.met === null) {
    return { ...base, met: null, value: NOT_CHECKED[j.error] || NOT_CHECKED.failed, decides: false, judgementId: j.id,
      ...(RETRY_ERRORS.includes(j.error) ? { pending: true } : {}) };
  }
  return { ...base, met: j.met, value: j.met ? 'Met' : 'Not met', reason: j.reason, proof: j.proof, proofFound: j.proofFound,
    judgementId: j.id, decides: !!(trust && trust.decides), shadowDecides: true, ...(answer !== undefined ? { answer } : {}) };
}

export function combinedStatus(status, criteria, { all = false } = {}) {
  if (status !== 'passed') return status;
  return (criteria || []).some((c) => c.met === false && (all ? c.shadowDecides : c.decides)) ? 'failed' : 'passed';
}

const FINISHED = new Set(['passed', 'failed']);

export function withCriteria(tries, resultsOf) {
  const found = tries.map((t) => { const c = t.verdict ? resultsOf(t) : null; return c && c.length ? c : null; });
  const counted = new Map();
  tries.forEach((t, i) => {
    if (!found[i] || !FINISHED.has(t.status) || !finishedTry(t)) return;
    if (!counted.has(t.exampleId)) counted.set(t.exampleId, new Map());
    const m = counted.get(t.exampleId);
    for (const c of found[i]) m.set(c.id, (m.has(c.id) ? m.get(c.id) : true) && c.met !== null);
  });
  return tries.map((t, i) => {
    if (!found[i]) return t;
    const m = counted.get(t.exampleId);
    const criteria = found[i].map((c) => (m && m.get(c.id) === false && c.met !== null ? { ...c, decides: false, shadowDecides: false, uneven: true } : c));
    return { ...t, checksStatus: t.status, status: combinedStatus(t.status, criteria), shadowStatus: combinedStatus(t.status, criteria, { all: true }),
      verdict: { ...t.verdict, criteria } };
  });
}

export function notCheckedEverywhere(tries, examples) {
  const out = [];
  for (const ex of examples) {
    const labels = new Set();
    const seen = new Map();
    for (const t of tries) {
      if (t.exampleId !== ex.id) continue;
      const finished = (t.status === 'passed' || t.status === 'failed') && finishedTry(t);
      for (const c of (t.verdict && t.verdict.criteria) || []) {
        if (c.uneven) labels.add(c.label);
        if (finished) seen.set(c.id, [c.label, (seen.has(c.id) && seen.get(c.id)[1]) || c.met !== null]);
      }
    }
    for (const [label, counted] of seen.values()) if (!counted) labels.add(label);
    if (labels.size) out.push({ id: ex.id, name: ex.name, criteria: [...labels] });
  }
  return out;
}

export function unreliableOnly(real, shadow) {
  const byId = new Map(shadow.examples.map((r) => [r.id, r]));
  return real.examples.filter((r) => { const s = byId.get(r.id); return r.result === 'same' && s && s.result && s.result !== 'same'; })
    .map((r) => ({ id: r.id, name: r.name }));
}
