import { h } from './dom.mjs';

const TONES = Object.freeze(['green', 'done', 'peach', 'running', 'red', 'error', 'stopped', 'waiting', 'amber', 'paused', 'violet', 'grey', 'slate', 'blue']);

export const BADGE_OPTIONS = Object.freeze({ tone: TONES });

export const BADGE_CLASSES = Object.freeze(new Set(['badge', 'flag-chip', 'issue-sev', 'kind-chip', 'chip', 'beta-badge', 'is-strong', ...TONES]));

export function makeBadge(doc, { label, tone, strong = false, title, hook } = {}) {
  if (label == null) throw new RangeError('badge: needs a label');
  if (tone != null && !TONES.includes(tone)) throw new RangeError(`badge: unknown tone "${tone}" (${TONES.join(', ')})`);
  const extra = (Array.isArray(hook) ? hook : String(hook ?? '').split(/\s+/)).filter(Boolean);
  for (const c of extra) if (BADGE_CLASSES.has(c)) throw new RangeError(`badge: hook "${c}" is a library class; use an option instead`);
  const b = h(doc, 'span', ['badge', tone, strong && 'is-strong', ...extra].filter(Boolean).join(' '), label);
  if (title) b.title = title;
  return b;
}
