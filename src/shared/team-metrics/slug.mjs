const VS_SLUG_RE = /^([a-z0-9][a-z0-9-]*)\.visualstudio\.com\/(.+)$/;
export function canonicalMetricsSlug(slug) {
  if (typeof slug !== 'string') return slug;
  const short = /^dev\.azure\.com\/([^/]+)\/([^/]+)$/.exec(slug);
  if (short) return `dev.azure.com/${short[1]}/${short[2]}/${short[2]}`;
  const vs = VS_SLUG_RE.exec(slug);
  if (!vs) return slug;
  let segs = vs[2].split('/').filter(Boolean);
  if (segs.length > 1 && segs[0] === 'defaultcollection') segs = segs.slice(1);
  if (segs.length === 1) segs = [segs[0], segs[0]];
  return segs.length === 2 ? `dev.azure.com/${vs[1]}/${segs[0]}/${segs[1]}` : slug;
}

export function sameMetricsSlug(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || !a || !b) return false;
  return canonicalMetricsSlug(a.toLowerCase()) === canonicalMetricsSlug(b.toLowerCase());
}
