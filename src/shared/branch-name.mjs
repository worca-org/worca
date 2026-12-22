// src/shared/branch-name.mjs — what a git branch name may be, for the server and the browser: the check on a name that
// is there, and the two helpers that make one from text. Pure.

/** The longest name Worca makes. */
export const MAX_BRANCH_LEN = 80;

/** A branch name we are willing to sync (git ref rules, conservative alphabet, not a bare SHA). */
export function isSafeBranchName(s) {
  if (typeof s !== 'string' || !s || s.length > 255) return false;
  if (!/^[A-Za-z0-9._/-]+$/.test(s) || /^[0-9a-f]{40}$/i.test(s)) return false;
  if (s.startsWith('-') || s.startsWith('/') || s.endsWith('/') || s.endsWith('.') || s.endsWith('.lock')) return false;
  if (s.includes('..') || s.includes('//')) return false;
  return s.split('/').every((c) => c && !c.startsWith('.') && !c.endsWith('.lock'));
}

/**
 * Reduce arbitrary text to a git-safe branch name fragment.
 */
export function sanitizeBranchName(raw) {
  const s = String(raw ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9/_-]+/g, '-')
    .replace(/-{2,}/g, '-')
    .replace(/\/{2,}/g, '/')
    .replace(/^[-/_.]+|[-/_.]+$/g, '');
  return s.slice(0, MAX_BRANCH_LEN).replace(/[-/_.]+$/, '');
}

/**
 * Join a distinguishing suffix (series stamp, run id, collision id) onto a branch name. The base is cut to
 * make room, the suffix never, so two names that differ only by suffix stay distinct under MAX_BRANCH_LEN.
 */
export function branchWithSuffix(base, suffix) {
  const s = sanitizeBranchName(suffix);
  const b = sanitizeBranchName(base);
  if (!s) return b;
  if (!b) return s;
  const head = b.slice(0, Math.max(MAX_BRANCH_LEN - s.length - 1, 0)).replace(/[-/_]+$/, '');
  return head ? `${head}-${s}` : s;
}
