// src/shared/github-remote.mjs
// github.com pull request identity, the sibling of azure-remote.mjs and bitbucket-remote.mjs, shared by the server
// (forge.mjs, git-info, metrics) and browser code: pure, no imports. GitHub Enterprise is not matched here: its host can
// be any name.

const OWNER = '[^/?#\\s@]+';
const REPO = '[^/?#\\s]+';
const PR_RE = new RegExp(`^https://github\\.com/(${OWNER})/(${REPO})/pull/([1-9]\\d*)$`);
const LENIENT_PR_RE = new RegExp(`^https?://(?:www\\.)?github\\.com/(${OWNER})/(${REPO})/pull/(\\d+)(?:[/?#].*)?$`, 'i');

/**
 * A github.com pull request URL → { owner, repo, number, url } (names as written, url canonical) | null.
 * Strict, the default, takes only the canonical URL. `lenient` also takes what a person pastes or a record holds: http,
 * www, any case, blanks around it, and a tail after the number (/files, ?…, #…). Neither takes a user or a port.
 */
export function parseGithubPrUrl(value, { lenient = false } = {}) {
  if (typeof value !== 'string') return null;
  const m = lenient ? LENIENT_PR_RE.exec(value.trim()) : PR_RE.exec(value);
  if (!m) return null;
  const [, owner, repo, raw] = m;
  const number = Number(raw);
  if (!Number.isSafeInteger(number) || number < 1) return null;
  return { owner, repo, number, url: `https://github.com/${owner}/${repo}/pull/${number}` };
}
