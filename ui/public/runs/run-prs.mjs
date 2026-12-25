// ui/public/runs/run-prs.mjs — a run's pull requests: the ones it has, and one item for several rows with the same open one.

/** A workspace run's member PRs (#784): a run's `memberPrs`, else a History row's members[].pr (the history-pr
 *  batch fills them through history/history-cache.mjs applyWsMemberPrs). Objects only; [] for any other run. */
export function memberPrsOf(x) {
  if (x && Array.isArray(x.memberPrs)) return x.memberPrs;
  const ms = x && Array.isArray(x.members) ? x.members : [];
  return ms.map((m) => m && m.pr).filter((p) => p && typeof p === 'object');
}

const normPrUrl = (u) => String(u || '').trim().toLowerCase().replace(/[?#].*$/, '').replace(/\/+$/, '');
/** A run's PR urls, normalized: its own PR's, else each workspace member PR's (D8). */
export function prUrlsOf(x) {
  if (!x || typeof x !== 'object') return [];
  const own = x.pr && typeof x.pr === 'object' && x.pr.url ? [x.pr.url] : [];
  return [...new Set((own.length ? own : memberPrsOf(x).map((p) => p && p.url)).filter(Boolean).map(normPrUrl))];
}

/** D8: one open PR raises one Needs-you item. Among `rows` that need you ONLY through their PR (`prOnly`), the newest
 *  (`at`) per normalized PR url (`urls`) counts; a row stays while any of its urls is still unclaimed. → { kept,
 *  dropped: Set }, `kept` in the input order. */
export function dedupeByPr(rows, { prOnly = () => true, urls = prUrlsOf, at = () => 0 } = {}) {
  const ms = (r) => { const t = at(r); return Number.isFinite(t) ? t : 0; };
  const cands = rows.filter((r) => prOnly(r) && urls(r).length).sort((a, b) => ms(b) - ms(a));
  const claimed = new Set();
  const dropped = new Set();
  for (const r of cands) {
    const us = urls(r);
    if (us.every((u) => claimed.has(u))) dropped.add(r);
    else for (const u of us) claimed.add(u);
  }
  return { kept: rows.filter((r) => !dropped.has(r)), dropped };
}
