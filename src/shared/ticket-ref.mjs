// src/shared/ticket-ref.mjs
// The one grammar for a ticket id Requirements takes: a Jira key (SHOP-124) or a GitHub issue (owner/repo#12), typed or pasted as a
// web link. Pure, so the server (import.mjs) and the browser (requirements-view.mjs) read ids the same way. The GitHub connector
// keeps its own parser (a plugin is self-contained); test/ticket-ref.test.mjs pins the two to one fixture table.

/** The kinds of id a connector can say it takes (capabilities().ticketRef). */
export const REF_KINDS = Object.freeze(['jira-key', 'github-issue']);
export const DEFAULT_REF = 'jira-key';
/** The longest key kept: a GitHub owner (39) + repository (100) + number, with room. */
export const KEY_MAX = 200;

/** The id kind a connector's capabilities() answer names; a missing or unknown value is a Jira key (older plugins). */
export const refOfCaps = (caps) => (caps && REF_KINDS.includes(caps.ticketRef) ? caps.ticketRef : DEFAULT_REF);

const JIRA_KEY = /^[A-Z][A-Z0-9_]*-\d+$/i;
const JIRA_LINK = /(?:\/browse\/|[?&]selectedIssue=)([A-Z][A-Z0-9_]*-\d+)\b/i;
const OWNER = '[A-Za-z0-9][A-Za-z0-9-]{0,38}';
const REPO = '[A-Za-z0-9._-]{1,100}';
const GH_REF = new RegExp(`^(${OWNER})/(${REPO})#(\\d{1,9})$`);
const GH_LINK = new RegExp(`^(?:https?://)?(?:www\\.)?github\\.com/(${OWNER})/(${REPO})/(?:issues|pull)/(\\d{1,9})(?:[/?#].*)?$`, 'i');

const github = (m, form) => {
  if (m[2] === '.' || m[2] === '..') return null;
  const number = Number(m[3]);
  return { ref: 'github-issue', key: `${m[1]}/${m[2]}#${number}`, repo: `${m[1]}/${m[2]}`, number, form };
};

/** What a pasted or typed text names, or null (free words, junk). Never throws.
 *  `form`: 'ref' (owner/repo#N), 'link' (a web link of either tracker) or 'key' (a bare Jira-shaped token). */
export function parseTicketRef(text) {
  const s = typeof text === 'string' ? text.trim() : '';
  if (!s) return null;
  let m = GH_REF.exec(s);
  if (m) return github(m, 'ref');
  m = GH_LINK.exec(s);
  if (m) return github(m, 'link');
  if (JIRA_KEY.test(s)) return { ref: 'jira-key', key: s.toUpperCase(), form: 'key' };
  m = JIRA_LINK.exec(s);
  return m ? { ref: 'jira-key', key: m[1].toUpperCase(), form: 'link' } : null;
}

/** Is `key` already a canonical id of this kind (no links, no stray case change for GitHub)? */
export function isTicketKey(ref, key) {
  if (typeof key !== 'string') return false;
  if (ref === 'github-issue') { const p = parseTicketRef(key); return !!p && p.ref === 'github-issue' && p.form === 'ref' && p.key === key; }
  return JIRA_KEY.test(key);
}

/** The canonical key for a value of this kind, or null. Jira: trimmed and upper-cased. GitHub: `owner/repo#N` in the case it was
 *  written (a web link becomes that form). */
export function normaliseKey(ref, value) {
  const s = typeof value === 'string' ? value.trim() : '';
  if (ref === 'github-issue') { const p = parseTicketRef(s); return p && p.ref === 'github-issue' ? p.key : null; }
  return JIRA_KEY.test(s) ? s.toUpperCase() : null;
}

/** The tracker project a key belongs to: 'SHOP' for SHOP-124, 'owner/repo' for owner/repo#12. */
export function projectOfKey(ref, key) {
  const k = String(key || '');
  if (ref === 'github-issue') { const p = parseTicketRef(k); return p && p.ref === 'github-issue' ? p.repo : ''; }
  return k.split('-')[0];
}

/** A key as a file-name stem: path, hash and reserved characters become '-' ('owner/repo#12' → 'owner-repo-12'). Jira keys are unchanged. */
export const keyFileStem = (key) => String(key ?? '').replace(/[/\\#:*?"<>|\u0000-\u001f\u007f]/g, '-');
