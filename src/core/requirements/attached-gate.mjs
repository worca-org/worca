const asList = (attached) => (Array.isArray(attached) ? attached : []);

const problem = (message) => ({ path: 'agreedSeqs', code: 'invalid', message });

const needsAgreement = (item) => item.ready !== true && item.agreed !== true;

export function pendingAgreement(attached) {
  return asList(attached).filter(needsAgreement);
}

export function applyAgreement(attached, seqs) {
  const agreed = new Set(Array.isArray(seqs) ? seqs : []);
  return asList(attached).map((item) => (agreed.has(item.seq) ? { ...item, agreed: true } : item));
}

export function validateAgreement(attached, answer) {
  const decision = answer && answer.decision;
  if (decision === 'stop') return { ok: true, errors: [] };
  if (decision !== 'approve') return { ok: false, errors: [problem(`unsupported decision: ${String(decision)}`)] };
  const agreed = new Set(Array.isArray(answer.agreedSeqs) ? answer.agreedSeqs : []);
  const missing = pendingAgreement(attached).map((item) => item.seq).filter((seq) => !agreed.has(seq));
  if (missing.length === 0) return { ok: true, errors: [] };
  return { ok: false, errors: [problem(`agreedSeqs is missing pending seq(s): ${missing.join(', ')}`)] };
}
