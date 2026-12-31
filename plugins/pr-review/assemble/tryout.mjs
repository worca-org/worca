import { LENS } from '../ci/tryout/format.mjs';
import { cleanText } from './merge.mjs';
import { withFreshText } from './recheck.mjs';
import { plainTitle } from './voice.mjs';

const problemsOf = (tryout, earlier) => (tryout?.status !== 'done' ? [] : tryout.problems).filter((p) => p.kind === 'new' && !(earlier ?? []).some((e) => e.id === p.earlier));

export const browserIssues = (tryout, earlier) => problemsOf(tryout, earlier)
  .map(({ severity, title, detail, location, consequence, next }) => ({ severity, lens: LENS, title, detail, location, consequence, next, evidence: 'Seen in the browser twice on this pull request, and not on the version before it.' }));

const flat = (t) => cleanText(String(t).replace(/\s+/g, ' ')).trim();

export const withProof = (issues, tryout) => issues.map((i) => {
  const seen = i.lens === LENS && problemsOf(tryout).find((p) => flat(p.title) === plainTitle(i));
  return seen ? { ...i, seen } : i;
});

export function judgeInBrowser(points, tryout) {
  const seen = new Map((tryout?.status === 'done' ? tryout.earlier : []).map((e) => [e.id, e]));
  for (const p of tryout?.status === 'done' ? tryout.problems : []) if (p.earlier && p.kind === 'new') seen.set(p.earlier, { works: false, saw: p.consequence });
  return points.map((p) => {
    if (p.lens !== LENS || p.status === 'withdrawn' || !seen.has(p.id)) return p;
    const { works, saw } = seen.get(p.id);
    if (works) return { ...p, status: 'fixed', why: saw };
    return { ...withFreshText(p, saw), ...(p.status === 'partly' ? {} : { status: 'open', why: saw }) };
  });
}
