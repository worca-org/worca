export function memberPrsOf(x) {
  if (x && Array.isArray(x.memberPrs)) return x.memberPrs;
  const ms = x && Array.isArray(x.members) ? x.members : [];
  return ms.map((m) => m && m.pr).filter((p) => p && typeof p === 'object');
}

const normPrUrl = (u) => String(u || '').trim().toLowerCase().replace(/[?#].*$/, '').replace(/\/+$/, '');
export function prUrlsOf(x) {
  if (!x || typeof x !== 'object') return [];
  const own = x.pr && typeof x.pr === 'object' && x.pr.url ? [x.pr.url] : [];
  return [...new Set((own.length ? own : memberPrsOf(x).map((p) => p && p.url)).filter(Boolean).map(normPrUrl))];
}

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
