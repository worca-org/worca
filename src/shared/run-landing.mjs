export const isMerged = (pr) => !!pr && String(pr.state || '').toUpperCase() === 'MERGED';
export const roundHead = (b) => (b ? (b.sameAsSource ? b.source : b.feature) || null : null);
const prRef = (pr) => (pr && pr.url ? { number: pr.number ?? null, url: pr.url } : null);

export function round({ origin, label, rounds = 1, pr, before = false }) {
  const head = roundHead(origin && origin.branch);
  if (!head) return null;
  const n = (Number(rounds) || 1) + 1;
  const where = before ? 'same branch, before Ship' : pr ? 'same branch, same PR' : 'same branch';
  return { kind: 'round', title: `Changes to ${label} · ${where}`, start: `Start round ${n}`,
    target: { roundOf: origin.pipelineId, round: n, sourceBranch: head, pr: prRef(pr) } };
}

export function runLanding(run) {
  if (!run || run.finished === false || !roundHead(run.branch)) return null;
  if (isMerged(run.pr) || (run.branch.branchDeleted && !run.branch.sameAsSource)) {
    const base = run.branch.source || 'the base';
    return { kind: 'follow-up', title: `Follow-up to ${run.title} · from ${base}, own PR`, start: 'Start follow-up',
      target: { featureId: null, sourceBranch: run.branch.source || null, index: null } };
  }
  return round({ origin: run, label: run.label || run.title, rounds: run.rounds, pr: run.pr });
}

export function changesCardVerb(body) {
  const v = body && body.verb;
  return v === 'start' || v === 'not-now' ? { ok: true, verb: v } : { ok: false, error: 'verb must be start or not-now' };
}
