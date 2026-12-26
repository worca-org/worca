export const MAX_BRANCH_LEN = 80;

export function isSafeBranchName(s) {
  if (typeof s !== 'string' || !s || s.length > 255) return false;
  if (!/^[A-Za-z0-9._/-]+$/.test(s) || /^[0-9a-f]{40}$/i.test(s)) return false;
  if (s.startsWith('-') || s.startsWith('/') || s.endsWith('/') || s.endsWith('.') || s.endsWith('.lock')) return false;
  if (s.includes('..') || s.includes('//')) return false;
  return s.split('/').every((c) => c && !c.startsWith('.') && !c.endsWith('.lock'));
}

export function sanitizeBranchName(raw) {
  const s = String(raw ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9/_-]+/g, '-')
    .replace(/-{2,}/g, '-')
    .replace(/\/{2,}/g, '/')
    .replace(/^[-/_.]+|[-/_.]+$/g, '');
  return s.slice(0, MAX_BRANCH_LEN).replace(/[-/_.]+$/, '');
}

export function branchWithSuffix(base, suffix) {
  const s = sanitizeBranchName(suffix);
  const b = sanitizeBranchName(base);
  if (!s) return b;
  if (!b) return s;
  const head = b.slice(0, Math.max(MAX_BRANCH_LEN - s.length - 1, 0)).replace(/[-/_]+$/, '');
  return head ? `${head}-${s}` : s;
}
