const trimSlashes = (s) => { let e = s.length; while (e > 0 && s[e - 1] === '/') e -= 1; return s.slice(0, e); };

export function resolveRelativeRemote(baseSlug, rel) {
  if (typeof baseSlug !== 'string' || typeof rel !== 'string') return null;
  const segs = baseSlug.split('/');
  const parts = trimSlashes(rel.trim().replace(/\.git$/i, '')).split('/');
  for (const p of parts) {
    if (p === '.' || p === '') continue;
    if (p === '..') { if (segs.length <= 1) return null; segs.pop(); continue; }
    segs.push(p);
  }
  return segs.length > 1 ? segs.join('/').toLowerCase() : null;
}
