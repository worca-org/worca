const OWNER = '[^/?#\\s@]+';
const REPO = '[^/?#\\s]+';
const PR_RE = new RegExp(`^https://github\\.com/(${OWNER})/(${REPO})/pull/([1-9]\\d*)$`);
const LENIENT_PR_RE = new RegExp(`^https?://(?:www\\.)?github\\.com/(${OWNER})/(${REPO})/pull/(\\d+)(?:[/?#].*)?$`, 'i');

export function parseGithubPrUrl(value, { lenient = false } = {}) {
  if (typeof value !== 'string') return null;
  const m = lenient ? LENIENT_PR_RE.exec(value.trim()) : PR_RE.exec(value);
  if (!m) return null;
  const [, owner, repo, raw] = m;
  const number = Number(raw);
  if (!Number.isSafeInteger(number) || number < 1) return null;
  return { owner, repo, number, url: `https://github.com/${owner}/${repo}/pull/${number}` };
}
