export const BITBUCKET_HOST = 'bitbucket.org';
const SEG = '[A-Za-z0-9][A-Za-z0-9._-]*';
const PR_RE = new RegExp(`^https://(?:www\\.)?bitbucket\\.org/(${SEG})/(${SEG})/pull-requests/([1-9]\\d{0,9})(?:/(?:overview|diff|commits|activity))?/?(?:[?#].*)?$`, 'i');
const ISSUE_RE = new RegExp(`^https://(?:www\\.)?bitbucket\\.org/(${SEG})/(${SEG})/issues/([1-9]\\d{0,9})(?:/[^/?#]*)?/?(?:[?#].*)?$`, 'i');

export function isBitbucketHost(host) {
  const h = String(host || '').toLowerCase();
  return h === BITBUCKET_HOST || h === 'altssh.bitbucket.org';
}

export function bitbucketPrUrl({ owner, repo }, id) {
  return `https://bitbucket.org/${owner}/${repo}/pull-requests/${Number(id)}`;
}

export function parseBitbucketPrUrl(url) {
  const m = PR_RE.exec(String(url || '').trim());
  if (!m) return null;
  const [, owner, repo, raw] = m;
  const number = Number(raw);
  if (!Number.isSafeInteger(number)) return null;
  return { host: BITBUCKET_HOST, owner, repo, number, url: bitbucketPrUrl({ owner, repo }, number) };
}

export function parseBitbucketIssueUrl(url) {
  const m = ISSUE_RE.exec(String(url || '').trim());
  if (!m) return null;
  const [, owner, repo, raw] = m;
  const number = Number(raw);
  if (!Number.isSafeInteger(number)) return null;
  return { host: BITBUCKET_HOST, owner, repo, number };
}
