import { isNoProjectRun, workModeOf } from '../run-kind.mjs';
import { gitOn } from '../git-gate.mjs';

export function modelInput(s, status, lr, doc) {
  const base = s.run
    ? { ...s.run, status: s.status ? status : (s.run.status || ''), pendingQuestion: s.pendingQuestion ?? s.run.pendingQuestion ?? null,
      pr: s.pr || s.run.pr || null, watch: s.watch || s.run.watch || null, prUnknown: !!(s.prUnknown || s.run.prUnknown) }
    : { status, pendingQuestion: s.pendingQuestion || null, pr: s.pr || null, watch: s.watch || null, prUnknown: !!s.prUnknown };
  const mode = isNoProjectRun(s) ? 'none' : workModeOf(s);
  if (mode !== 'git') Object.assign(base, { workMode: mode, ...(s.changes ? { changes: s.changes } : {}) });
  if (!gitOn(doc)) base.gitChrome = false;
  if (!lr) return base;
  const rs = lr.m;
  const run = rs ? { ...(rs.run || {}), status: String(rs.status || ''), pendingQuestion: rs.pendingQuestion ?? null }
    : { status: lr.r.status === 'starting' ? 'starting' : 'running' };
  return { ...run, pr: base.pr, prUnknown: base.prUnknown, watch: base.watch, round: { n: lr.r.round, request: lr.r.request || '', by: lr.r.by || null } };
}
