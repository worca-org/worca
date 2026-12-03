// plugins/github-source/connector/index.mjs
// GitHub Issues task source (worca-cc plugin API v1). REST only, injected fetch,
// zero dependencies. Task ids round-trip opaquely as "owner/repo#123".
// Ticket updates (plans/ticket-updates-design.md §3, plans/ticket-updates-pr2-plan.md): a repository is a project ("owner/repo");
// Worca decides what happens to an issue when a run finishes and passes it as reportResult's `move`; this plugin maps an issue's
// state onto Worca's four categories (D1), says what its old closeOnComplete setting means (legacyMove, D4), and without a
// `move` behaves exactly as before. Projects (v2) status fields are not read (decision 2).
// Import (plans/02-12-26-requirements-import-github-issues-markdo.md §4.1): Requirements' New feature takes an issue as a ticket,
// keyed "owner/repo#N" (IMPORT_FORMAT, the id reportResult takes); one repository is searched; nothing is written to GitHub.
// Export (plan v5 §3.3): the write side. Live lists, a pre-check against them (no write on a refusal), create / update / comment
// with GitHub's refusals mapped to field ids, and a hidden marker in the body so a lost create can be found.

import { createHash } from 'node:crypto';
import { open, rm } from 'node:fs/promises';
import { ghFetch, ghFetchRaw, refusalsOf422, SETTABLE } from './github-api.mjs';
import { bodyFingerprint, lastLineOf, markerOf, withMarker } from './issue-body.mjs';
import { ghAuthToken } from './gh-cli.mjs';

const PER_PAGE = 30;

/** D1: GitHub Issues' statuses: open is to do, closed as completed done, closed as not planned cancelled; nothing is in
 *  progress. The values are the API's own (`state`, `state_reason`). */
export const STATUSES = Object.freeze([
  Object.freeze({ value: 'open', label: 'Open', category: 'todo' }),
  Object.freeze({ value: 'completed', label: 'Closed', category: 'done' }),
  Object.freeze({ value: 'not_planned', label: 'Closed as not planned', category: 'cancelled' }),
]);
const DUPLICATE = Object.freeze({ value: 'duplicate', label: 'Closed as duplicate', category: 'cancelled' });
/** An issue's status: reopened is open, a close without a reason (older issues) completed, a duplicate cancelled. */
export function statusOf(issue) {
  if (issue?.state !== 'closed') return STATUSES[0];
  if (issue.state_reason === 'not_planned') return STATUSES[2];
  if (issue.state_reason === 'duplicate') return DUPLICATE;
  return STATUSES[1];
}
/** A repository as Worca keys it (decision 1): owner/repo in GitHub's own characters (an owner of 1 to 39 letters, digits or
 *  inner hyphens; a repo of 1 to 100 letters, digits, ".", "_" or "-", never "." or ".."), so it is never another path. */
const REPO_KEY = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/(?!\.\.?$)[A-Za-z0-9._-]{1,100}$/;
function repoKeyOf(project) {
  const key = String(project ?? '').trim();
  if (!key) throw Object.assign(new Error('a project is required'), { kind: 'plugin' });
  if (!REPO_KEY.test(key)) throw Object.assign(new Error('a project is a repository: owner/repo'), { kind: 'plugin' });
  return key;
}

/** Import D2: the key Worca's import takes, built from REPO_KEY: an issue number of 1 to 10 digits after the repository. Kept
 *  as GitHub writes it (no upper case); one repository is searched at a time (oneProject). */
export const IMPORT_FORMAT = Object.freeze({
  keyPattern: '^[A-Za-z0-9][A-Za-z0-9-]{0,38}/(?!\\.\\.?#)[A-Za-z0-9._-]{1,100}#[1-9]\\d{0,9}$',
  keyExample: 'octo/shop#12',
  upperCase: false,
  oneProject: true,
});
const IMPORT_KEY = new RegExp(IMPORT_FORMAT.keyPattern);
/** Import: a search page, and the newest comments an import takes (the host keeps 50 too). */
const IMPORT_PAGE = 20;
const IMPORT_COMMENTS = 50;
/** GitHub's search API answers at most 1000 results. */
const SEARCH_MAX = 1000;
const CRITERIA_MAX = 30;

/** An issue's repository as GitHub names it (its case), from repository_url; else the one asked for. */
const repoOf = (issue, asked) => /\/repos\/([^/]+\/[^/]+)$/.exec(String(issue?.repository_url || ''))?.[1] || asked;
const notThere = (e) => e?.status === 404 || e?.status === 410;

// Import D4: the host's "Acceptance criteria" heading rule (src/core/requirements/ticket-import.mjs headingName, NAME_RE), mirrored
// because a plugin cannot import the host: a heading, a bold line or a line ending in ":" naming the criteria. A parity test pins them.
const NAME_RE = /^(?:acceptance\s+criteri(?:a|on)|ac)$/i;
function criteriaHeading(line) {
  const s = line.trim();
  const m = /^#{1,6}\s+(.+?)\s*#*$/.exec(s) || /^\*\*(.+?)\*\*\s*:?$/.exec(s) || /^__(.+?)__\s*:?$/.exec(s) || /^([^:]+):$/.exec(s);
  return !!m && NAME_RE.test(m[1].replace(/[:\s]+$/, '').trim());
}
const CHECKBOX_RE = /^\s*[-*+]\s+\[[ xX]\]\s+(.*)$/;
const FENCE_RE = /^\s*(```|~~~)/;
/**
 * Import D4: an issue body's criteria. With an "Acceptance criteria" heading, null: the host takes that section's items and removes
 * it from the description. Else the task-list checkboxes outside fenced code, as a field (the description stays whole), at most 30.
 * Else null.
 */
export function criteriaOf(markdown) {
  const lines = String(markdown ?? '').replace(/\r\n?/g, '\n').split('\n');
  if (lines.some(criteriaHeading)) return null;
  const items = [];
  let fence = null;
  for (const line of lines) {
    const f = FENCE_RE.exec(line);
    if (f) { if (!fence) fence = f[1]; else if (f[1] === fence) fence = null; continue; }
    if (fence) continue;
    const m = CHECKBOX_RE.exec(line);
    if (m && m[1].trim()) items.push(m[1].trim());
  }
  return items.length ? { field: { id: 'task-list', name: 'Task list' }, items: items.slice(0, CRITERIA_MAX) } : null;
}

// ---- Import: files (plan v5 D16) ----
// An issue's files are the links in the body_html of the issue and of its comments (asked for with the full+json media type): a
// private repository's are signed, short-lived URLs, so every access reads the issue again. Mirrors src/core/automation-images.mjs
// (IMAGE_HOSTS, imageUrlsFromHtml) because a plugin cannot import host code. Links to other hosts are never listed.
const FULL_JSON = Object.freeze({ accept: 'application/vnd.github.full+json' });
const ATTACHMENTS_MAX = 50;
const ONLY_MAX = 100;
const ONLY_CONCURRENCY = 5;
const MAX_REDIRECTS = 3;
const LISTED_HOSTS = Object.freeze(['private-user-images.githubusercontent.com', 'user-images.githubusercontent.com']);
const MIME_BY_EXT = Object.freeze({ png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp',
  svg: 'image/svg+xml', pdf: 'application/pdf', txt: 'text/plain', md: 'text/markdown', csv: 'text/csv', json: 'application/json',
  log: 'text/plain', zip: 'application/zip', mp4: 'video/mp4', mov: 'video/quicktime' });

/** An https URL with no credentials and no port, else null. */
function plainUrl(raw) {
  let u;
  try { u = new URL(raw); } catch { return null; }
  return u.protocol === 'https:' && !u.username && !u.password && !u.port ? u : null;
}
/** A file Worca lists: GitHub's upload hosts, github.com/user-attachments/{assets,files}/… and github.com/<o>/<r>/files/…. */
function isListedUrl(u) {
  const host = u.hostname.toLowerCase();
  if (LISTED_HOSTS.includes(host)) return true;
  return host === 'github.com' && (/^\/user-attachments\/(?:assets|files)\//.test(u.pathname) || /^\/[^/]+\/[^/]+\/files\//.test(u.pathname));
}
/** A redirect hop Worca follows: a listed host, or the one the signed copy is served from. */
const isHopUrl = (u) => isListedUrl(u) || u.hostname.toLowerCase() === 'objects.githubusercontent.com';

const decodeEntities = (v) => String(v).replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>');
/** The listed file URLs in one body_html, in order: `<img src>` and `<a href>`. */
function fileUrlsIn(html) {
  const out = [];
  for (const m of String(html || '').matchAll(/<(?:img\b[^>]*?\bsrc|a\b[^>]*?\bhref)\s*=\s*(?:"([^"]*)"|'([^']*)')/gi)) {
    const url = decodeEntities(m[1] ?? m[2] ?? '').trim();
    const u = plainUrl(url);
    if (u && isListedUrl(u)) out.push(url);
  }
  return out;
}
/** A URL segment as text; one with a malformed percent escape stays as written, so no file name can stop an import. */
function decoded(segment) {
  try { return decodeURIComponent(segment); } catch { return segment; }
}
/** The files of an issue and its comments: [{ id, name, mime, created, url }], each once. The id is "gh-" and the first 16 hex of
 *  the sha256 of the URL without its query, so a new signature is the same file; a name already taken becomes "name (2).ext". */
function listFiles(sources) {
  const seen = new Set();
  const names = new Set();
  const out = [];
  for (const { html, created } of sources) {
    for (const url of fileUrlsIn(html)) {
      const bare = url.replace(/[?#].*$/, '');
      if (seen.has(bare)) continue;
      seen.add(bare);
      const last = decoded(new URL(bare).pathname.split('/').filter(Boolean).at(-1) || 'file').replace(/[\u0000-\u001f/\\]/g, '_');
      const [, stem, ext = ''] = /^(.*?)(\.[^.]+)?$/.exec(last);
      let name = last;
      for (let n = 2; names.has(name); n++) name = `${stem} (${n})${ext}`;
      names.add(name);
      out.push({ id: `gh-${createHash('sha256').update(bare).digest('hex').slice(0, 16)}`, name,
        mime: MIME_BY_EXT[ext.slice(1).toLowerCase()] || 'application/octet-stream', created: created || null, url });
    }
  }
  return out;
}
/** Run `fn` over `items`, `limit` at a time; results keep the order of `items`. */
async function pooled(items, limit, fn) {
  const out = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) { const i = next++; out[i] = await fn(items[i]); }
  }));
  return out;
}
const cancelBody = async (res) => { try { await res?.body?.cancel?.(); } catch { /* already closed */ } };

/** Import: a link to an issue as Worca's key. Offline: { key } for an issue, { notIssue: true } for a pull request, else null. */
const ISSUE_LINK = /^https:\/\/(?:www\.)?github\.com\/([^/?#\s]+)\/([^/?#\s]+)\/(issues|pull)\/(\d+)(?:[/?#].*)?$/i;
function linkKeyOf(url) {
  const m = ISSUE_LINK.exec(typeof url === 'string' ? url.trim() : '');
  if (!m || !REPO_KEY.test(`${m[1]}/${m[2]}`)) return null;
  if (m[3].toLowerCase() === 'pull') return { notIssue: true };
  const key = `${m[1]}/${m[2]}#${m[4]}`;
  return IMPORT_KEY.test(key) ? { key } : null;
}

/** 'owner/repo#123' -> { repo: 'owner/repo', number: 123 } */
function parseId(id) {
  const m = /^([^\s#]+\/[^\s#]+)#(\d+)$/.exec(String(id || ''));
  if (!m) throw Object.assign(new Error(`bad GitHub task id "${id}" (expected owner/repo#123)`), { kind: 'plugin' });
  return { repo: m[1], number: Number(m[2]) };
}

/** configSchema `select` fields deliver strings; coerce yes/true -> boolean. */
function toBool(v) {
  return v === true || v === 'yes' || v === 'true';
}

/** `assignee:@me state:open label:x label:y` -> { assignee, state, labels[] }. */
export function parseFilter(filter) {
  const q = { state: 'open', labels: [], assignee: null };
  for (const tok of String(filter || '').trim().split(/\s+/)) {
    if (!tok) continue;
    const [k, ...rest] = tok.split(':');
    const v = rest.join(':');
    if (k === 'state' && ['open', 'closed', 'all'].includes(v)) q.state = v;
    else if (k === 'assignee' && v) q.assignee = v;
    else if (k === 'label' && v) q.labels.push(v);
    // Unknown tokens are ignored (forward-compatible micro-syntax).
  }
  return q;
}

/**
 * Search text that names one issue -> { repo, number }, else null. Accepts
 * `https://github.com/o/r/issues/123` (or /pull/123), `o/r#123`, and `#123` /
 * `123` against the selected repo.
 */
export function parseIssueRef(search, selectedRepo) {
  const s = String(search || '').trim();
  let m = /^(?:https?:\/\/)?(?:www\.)?github\.com\/([^\s/#?]+\/[^\s/#?]+)\/(?:issues|pull)\/(\d+)(?:[/?#]\S*)?$/i.exec(s);
  if (m) return { repo: m[1], number: Number(m[2]) };
  m = /^([^\s#/]+\/[^\s#/]+)#(\d+)$/.exec(s);
  if (m) return { repo: m[1], number: Number(m[2]) };
  m = /^#?(\d+)$/.exec(s);
  if (m && selectedRepo) return { repo: selectedRepo, number: Number(m[1]) };
  return null;
}

function toSummary(repo, it) {
  return {
    id: `${repo}#${it.number}`,
    title: it.title,
    url: it.html_url,
    state: it.state === 'closed' ? 'closed' : 'open',
    labels: (it.labels || []).map((l) => (typeof l === 'string' ? l : l.name)).filter(Boolean),
    updatedAt: it.updated_at,
  };
}

/** Import: an issue as a search row. */
function toTicket(repo, it) {
  return { key: `${repoOf(it, repo)}#${it.number}`, title: it.title, url: it.html_url, type: it.type?.name || 'Issue',
    status: statusOf(it).label, updatedAt: it.updated_at };
}

/** Import: a comment as the contract takes it — the login, never an avatar, an email or a URL. */
function toComment(c) {
  const login = c.user?.login || '';
  return { id: String(c.id), author: login || 'Someone', authorKind: c.user?.type === 'Bot' || /\[bot\]$/.test(login) ? 'app' : 'person',
    created: c.created_at, body: c.body || '' };
}

// ---- Export: the settable fields (plan v5 D8, D12) ----
/** Each list is read at most this many pages of 100; past that its field is allowedCut. */
const LIST_PAGES = 10;
const LIST_PER_PAGE = 100;
const FIELD = Object.freeze(Object.fromEntries(Object.values(SETTABLE).map((f) => [f.id, f])));
const FIELDS = Object.freeze(Object.keys(FIELD));
/** Worca's id -> GitHub's field name in a write body. */
const WRITE_KEY = Object.freeze(Object.fromEntries(Object.entries(SETTABLE).map(([k, f]) => [f.id, k])));
const MULTI = Object.freeze({ 'gh-labels': true, 'gh-assignees': true, 'gh-milestone': false, 'gh-type': false });
const GRANT = 'Issues: Read and write';
const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const asList = (v) => (Array.isArray(v) ? v.map(String) : v == null || v === '' ? [] : [String(v)]);
/** A value that empties the field: null (or '') for a single one, [] (or null) for a multi one. */
const isClear = (id, v) => (MULTI[id] ? v == null || (Array.isArray(v) && !v.length) : v == null || v === '');
/** GitHub reads labels, logins and type names without regard to case; a milestone is its number. */
const sameValue = (id, a, b) => (id === 'gh-milestone' ? a === b : a.toLowerCase() === b.toLowerCase());
const names = (list, pick) => (list || []).map(pick).filter(Boolean);
/** The permission a refused write needed, from the headers GitHub answered with. */
function permissionOf(e) {
  if (/issues=write/.test(e?.accepted || '')) return GRANT;
  return e?.scopes ? 'repo (or public_repo for a public repository)' : GRANT;
}
const deniedOf = (e) => ({ denied: { permission: permissionOf(e), message: e?.detail || '' } });
const refusedOf = (refusals) => ({ refused: { field: refusals[0].id, message: refusals[0].message }, refusals });
/** An issue's own values, as the picker holds them: { [id]: [{ value, label }] }. */
function currentOf(it) {
  const same = (v) => ({ value: v, label: v });
  return {
    'gh-labels': names(it.labels, (l) => (typeof l === 'string' ? l : l?.name)).map(same),
    'gh-assignees': names(it.assignees, (a) => a?.login).map((v) => ({ value: v, label: `@${v}` })),
    'gh-milestone': it.milestone ? [{ value: String(it.milestone.number), label: it.milestone.title || String(it.milestone.number) }] : [],
    'gh-type': it.type?.name ? [same(it.type.name)] : [],
  };
}
/** The write body's fields for the picked values. A clear becomes null / [] when `keepClears` (an update), else it is left out. */
function writeFields(values, keepClears) {
  const out = {};
  for (const [id, v] of Object.entries(values)) {
    if (isClear(id, v)) { if (keepClears) out[WRITE_KEY[id]] = MULTI[id] ? [] : null; } else if (id === 'gh-milestone') out.milestone = Number(v);
    else out[WRITE_KEY[id]] = MULTI[id] ? asList(v) : String(v);
  }
  return out;
}
/** s1: the ids of the values sent that the returned issue does not hold (GitHub drops what a token without push access sets). */
function notAppliedOf(it, values) {
  const now = currentOf(it);
  return FIELDS.filter((id) => {
    if (!(id in values)) return false;
    const held = now[id].map((x) => x.value);
    if (isClear(id, values[id])) return held.length > 0;
    return !asList(values[id]).every((v) => held.some((h) => sameValue(id, h, v)));
  });
}
/** The settable values in an `extra`, as given (a clear included). */
const pickValues = (extra) => Object.fromEntries(FIELDS.filter((id) => isObj(extra) && extra[id] !== undefined && Object.hasOwn(extra, id)).map((id) => [id, extra[id]]));
const descriptionOf = (ticket) => (Array.isArray(ticket?.fields) ? ticket.fields.find((f) => f?.id === 'description')?.text : undefined);

export default function createTaskSource(ctx, deps = {}) {
  const resolveToken = deps.ghAuthToken || ghAuthToken;
  // An explicit config token wins. With none, fall back to the gh CLI's
  // logged-in account (the `gh` CLI's identity on this machine).
  // Lazy AND memoized: building the source must not spawn anything, and one op
  // must not spawn gh once per request.
  let token = String(ctx.config?.token || '') || null;
  const gh = {
    fetch: deps.fetch || globalThis.fetch,
    timeoutMs: deps.timeoutMs,
    get token() { return token ?? (token = resolveToken()); },
  };
  const closeOnComplete = toBool(ctx.config?.closeOnComplete);

  /** @me resolution: login cached in state by validateConfig; lazily fetched otherwise. */
  async function login() {
    const cached = await ctx.state.get('login');
    if (cached) return cached;
    const { json } = await ghFetch(gh, '/user');
    await ctx.state.set('login', json.login);
    return json.login;
  }

  /** The token's repositories, the 100 most recently updated (as the Repository input has always listed them). */
  const repoList = async () => (await ghFetch(gh, '/user/repos?per_page=100&sort=updated')).json;

  /** Import: one issue, or null when GitHub has none by that number (404, 410) or it is a pull request. */
  async function issueOrNull(repo, number, headers) {
    try {
      const it = (await ghFetch(gh, `/repos/${repo}/issues/${number}`, { headers })).json;
      return it && !it.pull_request ? it : null;
    } catch (e) {
      if (notThere(e)) return null;
      throw e;
    }
  }

  /** Import: the newest 50 comments, oldest first: the last page and, when it is short, the one before it. */
  async function newestComments(repo, number, total, headers) {
    const path = `/repos/${repo}/issues/${number}/comments?per_page=${IMPORT_COMMENTS}`;
    if (!(total > IMPORT_COMMENTS)) return (await ghFetch(gh, path, { headers })).json || [];
    const last = Math.ceil(total / IMPORT_COMMENTS);
    const tail = (await ghFetch(gh, `${path}&page=${last}`, { headers })).json || [];
    const before = tail.length < IMPORT_COMMENTS && last > 1 ? (await ghFetch(gh, `${path}&page=${last - 1}`, { headers })).json || [] : [];
    return [...before, ...tail].slice(-IMPORT_COMMENTS);
  }

  /** Import: a key the ops take, else kind plugin. */
  function importKeyOf(key) {
    if (typeof key !== 'string' || !IMPORT_KEY.test(key)) {
      throw Object.assign(new Error(`bad GitHub issue key "${String(key ?? '').slice(0, 200)}" (expected owner/repo#12)`), { kind: 'plugin' });
    }
    return parseId(key);
  }
  /** Import: the issue and its newest comments, with body_html; { it: null } when there is no such issue. */
  async function readIssue(repo, number) {
    const it = await issueOrNull(repo, number, FULL_JSON);
    if (!it) return { it: null, comments: [], files: [] };
    const comments = await newestComments(repo, number, Number(it.comments) || 0, FULL_JSON);
    const files = listFiles([{ html: it.body_html, created: it.created_at }, ...comments.map((c) => ({ html: c.body_html, created: c.created_at }))]);
    return { it, comments, files };
  }
  /** Import: one asset request, redirects followed by hand: at most 3, each to a host Worca lists or objects.githubusercontent.com,
   *  https only, no credentials, no port. null when a hop is not allowed or there are too many. No token goes with it (ghFetchRaw). */
  async function fetchAsset(start, headers) {
    let url = start;
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      const u = plainUrl(url);
      if (!u || !isHopUrl(u)) return null;
      const res = await ghFetchRaw(gh, u.toString(), { headers });
      if (res.status < 300 || res.status >= 400) return res;
      const location = res.headers.get('location');
      await cancelBody(res);
      try { url = new URL(location, u).toString(); } catch { return null; }
    }
    return null;
  }

  /** The picker's repositories: the token's, or with `only` just those it can read, each in GitHub's own case. */
  async function projectOptions({ only } = {}) {
    if (!Array.isArray(only)) return { projects: (await repoList()).map((r) => ({ value: r.full_name, label: r.full_name })) };
    const slugs = [...new Set(only.map((v) => String(v ?? '').trim()).filter((v) => REPO_KEY.test(v)))].slice(0, ONLY_MAX);
    const found = await pooled(slugs, ONLY_CONCURRENCY, async (slug) => {
      try {
        return (await ghFetch(gh, `/repos/${slug}`)).json?.full_name || slug;
      } catch (e) {
        if (notThere(e) || (e?.kind === 'plugin' && (e.status === 403 || e.status === 451))) return null;
        throw e;
      }
    });
    return { projects: [...new Set(found.filter(Boolean))].map((full) => ({ value: full, label: full })) };
  }

  // ---- Export: live lists, the pre-check and the writes ----
  /** One list, at most 10 pages of 100: { rows, cut }. A full last page counts as cut (the next page may hold more). */
  async function pagedList(path) {
    const rows = [];
    for (let page = 1; page <= LIST_PAGES; page++) {
      const got = (await ghFetch(gh, `${path}${path.includes('?') ? '&' : '?'}per_page=${LIST_PER_PAGE}&page=${page}`)).json || [];
      rows.push(...got);
      if (got.length < LIST_PER_PAGE) return { rows, cut: false };
    }
    return { rows, cut: true };
  }
  /** The organisation's enabled issue types; none when the repository's owner has none (404, 403). Any other failure throws. */
  async function issueTypeNames(repo) {
    try {
      const list = (await ghFetch(gh, `/orgs/${repo.split('/')[0]}/issue-types`)).json;
      return (Array.isArray(list) ? list : []).filter((t) => t?.name && t.is_enabled !== false).map((t) => t.name);
    } catch (e) {
      if (e?.kind === 'plugin' && (e.status === 404 || e.status === 403)) return [];
      throw e;
    }
  }
  /** A settable field's fresh allowed values: { allowed: [{ value, label }], cut }. */
  async function readList(repo, id) {
    if (id === 'gh-type') return { allowed: (await issueTypeNames(repo)).map((v) => ({ value: v, label: v })), cut: false };
    const path = id === 'gh-labels' ? `/repos/${repo}/labels` : id === 'gh-assignees' ? `/repos/${repo}/assignees` : `/repos/${repo}/milestones?state=open`;
    const { rows, cut } = await pagedList(path);
    const allowed = id === 'gh-labels' ? rows.map((r) => ({ value: r.name, label: r.name }))
      : id === 'gh-assignees' ? rows.map((r) => ({ value: r.login, label: `@${r.login}` }))
        : rows.map((r) => ({ value: String(r.number), label: r.title || String(r.number) }));
    return { allowed, cut };
  }
  /** D14: each value about to be set against the fresh list and the issue's current values: the refusals (none when all are there).
   *  A clear is not checked, and neither is a list that was cut. */
  async function precheck(repo, values, current) {
    const ids = FIELDS.filter((id) => id in values && !isClear(id, values[id]));
    const lists = await Promise.all(ids.map((id) => readList(repo, id)));
    const refusals = [];
    ids.forEach((id, n) => {
      if (lists[n].cut) return;
      const known = [...lists[n].allowed, ...(current?.[id] || [])].map((a) => a.value);
      const missing = asList(values[id]).filter((v) => !known.some((k) => sameValue(id, k, v)));
      if (missing.length) {
        refusals.push({ id, name: FIELD[id].name,
          message: `${FIELD[id].name}: ${missing.map((v) => `"${v}"`).join(', ')} ${missing.length > 1 ? 'are' : 'is'} not available in this repository.` });
      }
    });
    return refusals;
  }
  /** One write: { json } | { notFound: true } | { answer } for the host ({ denied } | { tooLong } | { refused, refusals }).
   *  Anything else throws as ghFetch threw it (auth, network, rate-limit, a 5xx). */
  async function send(method, path, body) {
    try {
      return { json: (await ghFetch(gh, path, { method, body })).json };
    } catch (e) {
      if (e?.kind !== 'plugin') throw e;
      if (e.status === 404 || e.status === 410) return { notFound: true };
      if (e.status === 403) return { answer: deniedOf(e) };
      if (e.status === 422) {
        const { refusals, bodyTooLong } = refusalsOf422(e.errors, e.detail);
        return { answer: bodyTooLong ? { tooLong: true } : refusedOf(refusals) };
      }
      throw e;
    }
  }
  /** GitHub answers 404 to a write it does not allow on an issue the token can read: a denial then; else the issue is gone. */
  async function afterNotFound(repo, number) {
    return (await issueOrNull(repo, number)) ? { denied: { permission: GRANT, message: 'Not Found' } } : { gone: true };
  }
  /** The answer for a written issue: its canonical key, link and the fingerprint of the body GitHub holds, and what it dropped. */
  function writtenAs(it, repo, values) {
    const notApplied = notAppliedOf(it, values);
    return { key: `${repoOf(it, repo)}#${it.number}`, url: it.html_url, fingerprint: bodyFingerprint(it.body), ...(notApplied.length ? { notApplied } : {}) };
  }

  // ---- Ticket updates: one move, before the comment (D11) ----
  /** GitHub's own words for a refusal, without a trailing full stop; "GitHub gave no reason" when it sends none. */
  const githubSaid = (e) => (String(e?.detail || '').trim() || 'GitHub gave no reason').replace(/\.+$/, '');
  /** PR 1's rule for a refused move (its Deviation 3), in GitHub's terms: a 4xx other than 401 (auth) and 429, and not a
   *  secondary rate limit (a 403 that says so), is a line; a 5xx, network error, timeout, refused token or rate limit throws,
   *  so the write-back fails and can be retried. */
  const refusedMove = (e) => !!e && e.kind === 'plugin' && e.status >= 400 && e.status < 500 && e.status !== 429
    && !/rate limit/i.test(e.detail || '');
  /** Answers { note, moved }. Any Done status closes as completed an issue that is open; a closed one (as not planned too)
   *  stays as it is. A status move sets that status: open reopens, completed and not_planned close with that reason. Reading
   *  the issue throws (decision 9). */
  async function applyMove(repo, number, move) {
    const none = { note: '', moved: null };
    const want = move.category === 'done' ? 'completed' : (typeof move.status === 'string' ? move.status.trim() : '');
    if (move.none === true || !want) return none;
    const now = statusOf((await ghFetch(gh, `/repos/${repo}/issues/${number}`)).json);
    if (move.category === 'done' ? now.value !== 'open' : now.value === want) return { ...none, note: `Already in ${now.label}.` };
    const to = STATUSES.find((s) => s.value === want);
    if (!to) return { ...none, note: `Not moved: ${repo} has no status named ${move.name || want} any more.` };
    try {
      await ghFetch(gh, `/repos/${repo}/issues/${number}`, { method: 'PATCH',
        body: to.value === 'open' ? { state: 'open' } : { state: 'closed', state_reason: to.value } });
    } catch (e) {
      if (refusedMove(e)) return { ...none, note: `Not moved: GitHub refused the move to ${to.label}: ${githubSaid(e)}.` };
      throw e;
    }
    return { note: `Moved to ${to.label}.`, moved: { from: now.label, to: to.label } };
  }

  return {
    async validateConfig() {
      try {
        const { json } = await ghFetch(gh, '/user');
        await ctx.state.set('login', json.login);
        return { ok: true, identity: json.login };
      } catch (e) {
        if (e.kind === 'auth') return { ok: false, errors: [{ field: 'token', message: e.message }] };
        throw e; // network / rate-limit stay op errors -> protocol frame kinds
      }
    },

    /** The Repository input's options before Ticket updates; kept for any caller that still names it. */
    async listRepos() {
      return (await repoList()).map((r) => ({ value: r.full_name, label: r.full_name }));
    },

    /** inputs[].optionsFrom: "listProjects" (Ticket updates, D9: a repository is a project, so New run's list is filtered by
     *  the projects you work on); `name` is the repository's name alone, for the chips (D5). */
    async listProjects() {
      return (await repoList()).map((r) => ({ value: r.full_name, label: r.full_name, name: r.name }));
    },

    async listTasks({ inputs = {}, search, cursor } = {}) {
      const repo = String(inputs.repo || '');
      // A pasted URL / o/r#N / #N names one issue: fetch it directly, ignoring
      // the Filter, so closed, foreign-assigned or deep-paged issues are reachable.
      const ref = parseIssueRef(search, repo);
      if (ref) {
        let it;
        try {
          it = (await ghFetch(gh, `/repos/${ref.repo}/issues/${ref.number}`)).json;
        } catch (e) {
          if (e.status === 404 || e.status === 410) return { tasks: [] };
          throw e;
        }
        return { tasks: it.pull_request ? [] : [toSummary(ref.repo, it)] };
      }
      if (!repo) return { tasks: [] };
      const page = Math.max(1, Number(cursor) || 1);
      const f = parseFilter(inputs.filter);
      const params = new URLSearchParams({ state: f.state, per_page: String(PER_PAGE), page: String(page) });
      if (f.assignee) params.set('assignee', f.assignee === '@me' ? await login() : f.assignee);
      if (f.labels.length) params.set('labels', f.labels.join(','));
      const path = `/repos/${repo}/issues?${params}`;

      // ETag revalidation on the FIRST page only (the hot re-open path).
      const etagKey = `etag:${repo}`;
      const cacheKey = `cache:${repo}`;
      const reqHeaders = {};
      if (page === 1) {
        const etag = await ctx.state.get(etagKey);
        if (etag) reqHeaders['if-none-match'] = etag;
      }
      const res = await ghFetch(gh, path, { headers: reqHeaders });
      let items;
      if (res.status === 304) {
        items = JSON.parse((await ctx.state.get(cacheKey)) || '[]');
        ctx.log('info', `github: ${repo} unchanged (304), served ${items.length} cached issues`);
      } else {
        // GitHub's issues list INCLUDES pull requests — they carry a
        // `pull_request` key. Dropping them is the top REST-API gotcha.
        items = res.json.filter((it) => !it.pull_request);
        if (page === 1) {
          const etag = res.headers.get('etag');
          if (etag) await ctx.state.set(etagKey, etag);
          await ctx.state.set(cacheKey, JSON.stringify(items));
        }
      }
      let tasks = items.map((it) => toSummary(repo, it));
      const needle = String(search || '').trim().toLowerCase();
      if (needle) tasks = tasks.filter((t) => t.title.toLowerCase().includes(needle)); // client-side title match
      // Cursor = next page number while the RAW page was full (pre-PR-filter).
      return { tasks, ...(res.status !== 304 && res.json.length === PER_PAGE ? { cursor: String(page + 1) } : {}) };
    },

    async getTask(id) {
      const { repo, number } = parseId(id);
      const issue = (await ghFetch(gh, `/repos/${repo}/issues/${number}`)).json;
      const comments = (await ghFetch(gh, `/repos/${repo}/issues/${number}/comments?per_page=50`)).json; // first page
      let body = issue.body || '';
      if (comments.length) {
        body += '\n\n## Comments\n';
        for (const c of comments) {
          body += `\n**@${c.user?.login || 'unknown'}** (${c.created_at}):\n\n${c.body || ''}\n`;
        }
      }
      return {
        ...toSummary(repo, issue),
        body, // ALWAYS markdown (GitHub bodies already are)
        meta: {
          repo,
          // Ticket updates (D6): the issue's repository as listProjects names it (GitHub's case), whatever case the id was typed in
          project: /\/repos\/([^/]+\/[^/]+)$/.exec(String(issue.repository_url || ''))?.[1] || repo,
          number,
          labels: (issue.labels || []).map((l) => (typeof l === 'string' ? l : l.name)).filter(Boolean),
          assignee: issue.assignee?.login || null,
        },
      };
    },

    async reportResult(id, { status, summary, links = [], move } = {}) {
      const { repo, number } = parseId(id);
      let body = summary || `worca-cc run finished: ${status}`;
      if (links.length) {
        body += '\n\n';
        for (const l of links) body += `- [${l.title}](${l.url})\n`;
      }
      if (move && typeof move === 'object') {
        // Ticket updates (D11): Worca decided the move; the issue changes first, then one comment: the run summary, its links,
        // then the outcome line last. Without a move (nothing saved in Worca) the old path below runs unchanged (D4).
        const out = await applyMove(repo, number, move);
        await ghFetch(gh, `/repos/${repo}/issues/${number}/comments`, { method: 'POST',
          body: { body: out.note ? `${body.replace(/\s+$/, '')}\n\n${out.note}` : body } });
        return { commented: true, moved: out.moved, note: out.note };
      }
      await ghFetch(gh, `/repos/${repo}/issues/${number}/comments`, { method: 'POST', body: { body } });
      if (status === 'completed' && closeOnComplete) {
        await ghFetch(gh, `/repos/${repo}/issues/${number}`, {
          method: 'PATCH',
          body: { state: 'closed', state_reason: 'completed' },
        });
      }
    },

    capabilities() {
      return { writeBack: true, incrementalSync: false, ticketUpdates: true, import: true, export: true, importFormat: IMPORT_FORMAT,
        repoScoped: true, projectWord: 'repository', ticketWord: 'issue', shortName: 'GitHub',
        exportRules: { sectionTargets: ['comment', 'skip'], worcaLabel: false, priority: false, issueTypeOptional: true, editableTitle: true, maxText: 65536 } };
    },

    // ---- Import (§4.1): read only ----
    /** Import: a link names the key without a call. */
    linkKey({ url } = {}) {
      return linkKeyOf(url);
    },

    /** The picker's repositories (D6): the token's, as listProjects lists them. With `only` (the repositories Worca covers), each
     *  is read with GET /repos/{slug}: one the token cannot read is left out, and GitHub's own full_name is the value. */
    importOptions: (args) => projectOptions(args),

    /** D6: a pasted reference finds one issue in any repository; else a page of the chosen repository's issues (open ones with openOnly, else open and closed),
     *  newest first, never filtered by assignee, or the search API's matches for the words. The cursor is the next page while the raw page was full. */
    async searchTickets({ project, search, cursor, openOnly } = {}) {
      const selected = String(project ?? '').trim();
      const ref = parseIssueRef(search, selected);
      if (ref) {
        // the repository is spliced into the API path: only a well-formed owner/repo and issue number may be
        if (!REPO_KEY.test(ref.repo) || !IMPORT_KEY.test(`${ref.repo}#${ref.number}`)) return { tickets: [] };
        const it = await issueOrNull(ref.repo, ref.number);
        return { tickets: it ? [toTicket(ref.repo, it)] : [] };
      }
      if (!selected) return { tickets: [] };
      const repo = repoKeyOf(selected);
      const page = Math.max(1, Math.floor(Number(cursor)) || 1);
      const words = String(search ?? '').trim();
      if (!words) {
        const raw = (await ghFetch(gh, `/repos/${repo}/issues?state=${openOnly ? 'open' : 'all'}&sort=updated&direction=desc&per_page=${IMPORT_PAGE}&page=${page}`)).json || [];
        return { tickets: raw.filter((it) => !it.pull_request).map((it) => toTicket(repo, it)),
          ...(raw.length === IMPORT_PAGE ? { cursor: String(page + 1) } : {}) };
      }
      const q = new URLSearchParams({ q: `repo:${repo} is:issue ${words}`, sort: 'updated', order: 'desc', per_page: String(IMPORT_PAGE), page: String(page) });
      const r = (await ghFetch(gh, `/search/issues?${q}`)).json || {};
      const items = Array.isArray(r.items) ? r.items : [];
      const more = items.length === IMPORT_PAGE && page * IMPORT_PAGE < Math.min(Number(r.total_count) || 0, SEARCH_MAX);
      return { tickets: items.filter((it) => !it.pull_request).map((it) => toTicket(repo, it)), ...(more ? { cursor: String(page + 1) } : {}) };
    },

    /** §4.1: an issue as Worca's import takes it; { gone: true } when it is not there or is a pull request. Besides the issue's text
     *  and comments: its Fields (labels, assignees, milestone, type; only those with a value) and its files (D16), at most 50. */
    async importTicket({ key } = {}) {
      const { repo, number } = importKeyOf(key);
      const { it, comments: raw, files } = await readIssue(repo, number);
      if (!it) return { gone: true };
      const canonical = repoOf(it, repo);
      const id = `${canonical}#${number}`;
      const comments = raw.map(toComment);
      const body = it.body || '';
      const names = (list, pick) => (list || []).map(pick).filter(Boolean).join(', ');
      const fields = [
        { id: 'labels', name: 'Labels', text: names(it.labels, (l) => (typeof l === 'string' ? l : l?.name)) },
        { id: 'assignees', name: 'Assignees', text: names(it.assignees, (a) => (a?.login ? `@${a.login}` : '')) },
        { id: 'milestone', name: 'Milestone', text: it.milestone?.title || '' },
        { id: 'type', name: 'Issue type', text: it.type?.name || '' },
      ].filter((f) => f.text);
      return {
        key: id, url: it.html_url, title: it.title || id, description: body, criteria: criteriaOf(body),
        comments, commentsTotal: Number(it.comments) || comments.length, restrictedComments: 0,
        fields, fieldsMore: 0, knownFields: ['labels', 'assignees', 'milestone', 'type'],
        attachments: files.slice(0, ATTACHMENTS_MAX).map(({ id: fid, name, mime, created }) => ({ id: fid, name, mime, bytes: null, created })),
        ...(files.length > ATTACHMENTS_MAX ? { attachmentsMore: files.length - ATTACHMENTS_MAX } : {}),
        meta: { project: canonical, projectName: canonical, type: it.type ? { id: String(it.type.id), name: it.type.name } : null,
          status: statusOf(it).label, priority: null },
        fingerprint: bodyFingerprint(it.body),
      };
    },

    /** D16: can each file be read now? A ranged GET of one byte on a fresh link. { access: { [id]: { ok: true, bytes? } | { ok: false,
     *  reason: 'forbidden' | 'gone' | 'tooLarge' } } }; tooLarge only when the caller names a maxBytes. */
    async attachmentAccess({ key, ids, maxBytes } = {}) {
      const { repo, number } = importKeyOf(key);
      const wanted = [...new Set((Array.isArray(ids) ? ids : []).map(String))];
      const { files } = await readIssue(repo, number);
      const probe = async (id) => {
        const file = files.find((f) => f.id === id);
        const res = file && await fetchAsset(file.url, { accept: '*/*', range: 'bytes=0-0' });
        if (!res) return { ok: false, reason: 'gone' };
        await cancelBody(res);
        if (res.status === 401 || res.status === 403) return { ok: false, reason: 'forbidden' };
        if (res.status !== 200 && res.status !== 206) return { ok: false, reason: 'gone' };
        const total = /\/(\d+)$/.exec(res.headers.get('content-range') || '')?.[1] ?? (res.status === 200 ? res.headers.get('content-length') : null);
        const bytes = total === null || total === undefined || total === '' ? undefined : Number(total);
        if (Number.isFinite(bytes) && Number.isFinite(maxBytes) && bytes > maxBytes) return { ok: false, reason: 'tooLarge', bytes };
        return Number.isFinite(bytes) ? { ok: true, bytes } : { ok: true };
      };
      const results = await pooled(wanted, ONLY_CONCURRENCY, probe);
      return { access: Object.fromEntries(wanted.map((id, i) => [id, results[i]])) };
    },

    /** D16: one file to `dest`, from a fresh link (the issue is read again). { name, mime, bytes } | { gone: true, forbidden?: true } |
     *  { tooLarge: true, bytes }. The stream stops at maxBytes and a partial file is removed. */
    async downloadAttachment({ key, id, maxBytes, dest } = {}) {
      const { repo, number } = importKeyOf(key);
      if (typeof dest !== 'string' || !dest || !(maxBytes > 0)) throw Object.assign(new Error('downloadAttachment needs dest and maxBytes'), { kind: 'plugin' });
      const file = (await readIssue(repo, number)).files.find((f) => f.id === id);
      const res = file && await fetchAsset(file.url, { accept: '*/*' });
      if (!res) return { gone: true };
      if (res.status === 401 || res.status === 403) { await cancelBody(res); return { gone: true, forbidden: true }; }
      if (res.status === 404 || res.status === 410) { await cancelBody(res); return { gone: true }; }
      if (!res.ok) { await cancelBody(res); throw Object.assign(new Error(`GitHub unreachable: the file host answered ${res.status}`), { kind: 'network' }); }
      const declared = Number(res.headers.get('content-length'));
      if (Number.isFinite(declared) && declared > maxBytes) { await cancelBody(res); return { tooLarge: true, bytes: declared }; }
      const handle = await open(dest, 'wx', 0o600);
      let bytes = 0;
      let tooLarge = false;
      try {
        const reader = res.body.getReader();
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          bytes += value.length;
          if (bytes > maxBytes) { tooLarge = true; await reader.cancel().catch(() => {}); break; }
          await handle.write(value);
        }
      } catch (e) {
        await handle.close().catch(() => {});
        await rm(dest, { force: true });
        throw Object.assign(new Error(`GitHub unreachable: ${e?.message || e}`), { kind: 'network' });
      }
      await handle.close();
      if (tooLarge) { await rm(dest, { force: true }); return { tooLarge: true, bytes }; }
      const type = (res.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
      return { name: file.name, mime: type && !/octet-stream$/.test(type) ? type : file.mime, bytes };
    },

    // ---- Export (plan v5 §3.3) ----
    /** The export picker: the repositories as import lists them and, with a `project`, the issue types its organisation enables. */
    async exportOptions({ project, only } = {}) {
      const { projects } = await projectOptions({ only });
      const types = project ? await issueTypeNames(repoKeyOf(project)) : [];
      return { projects, issueTypes: types.map((v) => ({ value: v, label: v })), priorities: [], doneStatus: null };
    },

    /** What an export to this issue (`key`) or to a new one in `project` can set, from lists read now. Any list failing throws. */
    async exportFields({ key, project, issueType } = {}) {
      let repo;
      let it = null;
      if (key) {
        const asked = importKeyOf(key);
        it = await issueOrNull(asked.repo, asked.number);
        if (!it) return { gone: true };
        repo = repoOf(it, asked.repo);
      } else repo = repoKeyOf(project);
      // the type is the create target of a new issue; an existing one offers it when its organisation has types
      const types = it ? await issueTypeNames(repo) : [];
      const ids = FIELDS.filter((id) => id !== 'gh-type' || types.length > 0);
      const now = it ? currentOf(it) : null;
      const lists = await Promise.all(ids.map((id) => (id === 'gh-type' ? { allowed: types.map((v) => ({ value: v, label: v })), cut: false } : readList(repo, id))));
      const settable = ids.map((id, n) => {
        const { allowed, cut } = lists[n];
        const held = now?.[id] || [];
        return { id, name: FIELD[id].name, kind: 'list', ...(MULTI[id] ? { multi: true } : {}),
          allowed: [...allowed, ...held.filter((h) => !allowed.some((a) => a.value === h.value))],
          ...(now ? { current: MULTI[id] ? held.map((h) => h.value) : held[0]?.value ?? '' } : {}), ...(cut ? { allowedCut: true } : {}) };
      });
      const type = it ? it.type?.name || '' : String(issueType ?? '');
      return { targets: [], required: [], fields: [], names: {}, settable, projectUrl: `https://github.com/${repo}`, projectKey: repo,
        issueType: type, issueTypeName: type, ...(it ? { key: `${repo}#${it.number}` } : {}) };
    },

    /** A new issue: the description with its hidden marker (so a lost create can be found) and the picked values, nothing from
     *  `ticket.labels` or `ticket.priority`. D14: a value outside the fresh lists is a refusal and nothing is posted. */
    async createTicket({ ticket } = {}) {
      const t = isObj(ticket) ? ticket : {};
      const repo = repoKeyOf(t.project);
      const values = pickValues(t.extra);
      const type = String(t.issueType ?? '').trim();
      if (type) values['gh-type'] = type;
      const refusals = await precheck(repo, values, null);
      if (refusals.length) return refusedOf(refusals);
      const text = descriptionOf(t) ?? '';
      const out = await send('POST', `/repos/${repo}/issues`, { title: t.title, body: t.marker ? withMarker(text, t.marker) : text, ...writeFields(values, false) });
      if (out.answer) return out.answer;
      if (out.notFound) throw Object.assign(new Error(`GitHub has no repository ${repo} that this token can write to`), { kind: 'plugin' });
      return writtenAs(out.json, repo, values);
    },

    /** The description (no marker) and the picked values, clears included; never the title, state, labels or type of the ticket. */
    async updateTicket({ key, ticket } = {}) {
      const { repo, number } = importKeyOf(key);
      const t = isObj(ticket) ? ticket : {};
      const values = pickValues(t.extra);
      if (FIELDS.some((id) => id in values && !isClear(id, values[id]))) {
        const it = await issueOrNull(repo, number);
        if (!it) return { gone: true };
        const refusals = await precheck(repoOf(it, repo), values, currentOf(it));
        if (refusals.length) return refusedOf(refusals);
      }
      const text = descriptionOf(t);
      const out = await send('PATCH', `/repos/${repo}/issues/${number}`, { ...(text !== undefined ? { body: text } : {}), ...writeFields(values, true) });
      if (out.answer) return out.answer;
      if (out.notFound) return afterNotFound(repo, number);
      return writtenAs(out.json, repo, values);
    },

    async commentTicket({ key, body } = {}) {
      const { repo, number } = importKeyOf(key);
      const out = await send('POST', `/repos/${repo}/issues/${number}/comments`, { body: String(body ?? '') });
      // a comment has no fields to refuse: a 422 that is not about the body is a failure, never a posted comment
      if (out.answer?.refused) throw Object.assign(new Error(`GitHub refused the comment: ${out.answer.refused.message}`), { kind: 'plugin' });
      if (out.answer) return out.answer;
      if (out.notFound) return afterNotFound(repo, number);
      return { ok: true };
    },

    async ticketState({ key } = {}) {
      const { repo, number } = importKeyOf(key);
      const it = await issueOrNull(repo, number);
      return it ? { exists: true, url: it.html_url, fingerprint: bodyFingerprint(it.body) } : { exists: false };
    },

    /** A lost create: the newest of the repository's 30 latest issues that carries `marker`. `label` is not used (no label is fixed). */
    async findTicket({ project, marker } = {}) {
      const repo = repoKeyOf(project);
      const list = (await ghFetch(gh, `/repos/${repo}/issues?state=all&sort=created&direction=desc&per_page=30`)).json || [];
      const it = marker ? list.find((i) => !i.pull_request && markerOf(i.body) === marker) : null;
      if (!it) return null;
      return { key: `${repoOf(it, repo)}#${it.number}`, url: it.html_url, fingerprint: bodyFingerprint(it.body), lastLine: lastLineOf(it.body), marker,
        labels: names(it.labels, (l) => (typeof l === 'string' ? l : l?.name)) };
    },

    // ---- Ticket updates (plans/ticket-updates-design.md §3) ----
    /** GitHub Issues has the same three statuses in every repository: nothing is asked. */
    async listStatuses({ project } = {}) {
      repoKeyOf(project);
      return STATUSES.map((s) => ({ ...s }));
    },
    legacyMove() {
      return { field: 'closeOnComplete', target: closeOnComplete ? { category: 'done' } : null };
    },
  };
}
