import { LENS } from '../ci/tryout/format.mjs';

export const browserIssues = (tryout, earlier) => (tryout?.status !== 'done' ? [] : tryout.problems)
  .filter((p) => p.kind === 'new' && !(earlier ?? []).some((e) => e.id === p.earlier))
  .map(({ severity, title, detail, location, consequence, next }) => ({ severity, lens: LENS, title, detail, location, consequence, next, evidence: 'Seen in the browser twice on this pull request, and not on the version before it.' }));

export function judgeInBrowser(points, tryout) {
  const seen = new Map((tryout?.status === 'done' ? tryout.earlier : []).map((e) => [e.id, e]));
  for (const p of tryout?.status === 'done' ? tryout.problems : []) if (p.earlier && p.kind === 'new') seen.set(p.earlier, { works: false, saw: p.consequence });
  return points.map((p) => (p.lens === LENS && seen.has(p.id) ? { ...p, status: seen.get(p.id).works ? 'fixed' : 'open', why: seen.get(p.id).saw } : p));
}
