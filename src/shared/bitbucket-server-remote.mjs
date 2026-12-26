const SEG = '[A-Za-z0-9][A-Za-z0-9._-]*';
const PR_RE = new RegExp(`^https://([^/?#]+)/projects/(${SEG})/repos/(${SEG})/pull-requests/([1-9]\\d{0,9})(?:/(?:overview|diff|commits|activity))?/?(?:[?#].*)?$`, 'i');

export function bitbucketServerPrUrl({ host, key, slug }, id) {
  return `https://${host}/projects/${key}/repos/${slug}/pull-requests/${Number(id)}`;
}

export function parseBitbucketServerPrUrl(url) {
  const m = PR_RE.exec(String(url || '').trim());
  if (!m) return null;
  const [, host, key, slug, raw] = m;
  const number = Number(raw);
  if (!Number.isSafeInteger(number)) return null;
  return { host, key, slug, number, url: bitbucketServerPrUrl({ host, key, slug }, number) };
}
