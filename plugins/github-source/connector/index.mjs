// plugins/github-source/connector/index.mjs
// GitHub Issues task source (worca-cc plugin API v1). REST only, injected fetch,
// zero dependencies. Task ids round-trip opaquely as "owner/repo#123".
// Ticket updates (plans/ticket-updates-design.md §3, plans/ticket-updates-pr2-plan.md): a repository is a project ("owner/repo");
// Worca decides what happens to an issue when a run finishes and passes it as reportResult's `move`; this plugin maps an issue's
// state onto Worca's four categories (D1), says what its old closeOnComplete setting means (legacyMove, D4), and without a
// `move` behaves exactly as before. Projects (v2) status fields are not read (decision 2).

import { createHash } from 'node:crypto';
import { isAbsolute } from 'node:path';
import { ghFetch } from './github-api.mjs';
import { ghAuthToken } from './gh-cli.mjs';
import { findAttachments, probeAttachments, nameFor } from './github-attachments.mjs';
import { downloadTo } from './github-download.mjs';

const PER_PAGE = 30;
/** Requirements import: repositories named in one search query (GitHub's Search API takes several repo: qualifiers); more are
 *  searched in turn. Lower it if GitHub refuses ten. */
export const REPO_CHUNK = 10;
const IMPORT_PAGE = 20;
/** The search call count of one request when the first chunks hold no match. */
const SEARCH_CALLS = 3;
/** The newest comments an import keeps (Requirements shows 50). */
const IMPORT_COMMENTS = 50;
/** Search text beyond this is not read by GitHub (the free-text part of a query is 256 characters). */
const SEARCH_WORDS_MAX = 256;
/** listProjects({ all }): 100 per page, at most this many pages (1,000 repositories). */
const REPO_PAGES = 10;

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

/** The fingerprint of an issue body: as Jira's, line endings, trailing spaces and outer blank lines never count. */
export function fingerprintOf(text) {
  const norm = String(text ?? '').replace(/\r\n?/g, '\n').split('\n').map((l) => l.replace(/[ \t]+$/, '')).join('\n').trim();
  return createHash('sha256').update(norm).digest('hex');
}

/** The repository an issue lives in, as GitHub names it (GitHub's case), from its repository_url. */
const repoOf = (issue, fallback) => /\/repos\/([^/]+\/[^/]+)$/.exec(String(issue?.repository_url || ''))?.[1] || fallback;
const lower = (v) => String(v).toLowerCase();
/** The covered repositories the host passed, as a lower-cased Set (none passed = nothing covered). */
const coveredSet = (projects) => new Set((Array.isArray(projects) ? projects : []).filter((p) => typeof p === 'string').map(lower));

/** A ticket row of the import's search: the key is the repository as GitHub names it plus the number. */
const importSummary = (repo, it) => ({ key: `${repo}#${it.number}`, title: it.title, url: it.html_url, type: null, status: statusOf(it).label, updatedAt: it.updated_at });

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

export default function createTaskSource(ctx, deps = {}) {
  const resolveToken = deps.ghAuthToken || ghAuthToken;
  // An explicit config token wins. With none, fall back to the gh CLI's
  // logged-in account (the `gh` CLI's identity on this machine).
  // Lazy AND memoized: building the source must not spawn anything, and one op
  // must not spawn gh once per request.
  let token = String(ctx.config?.token || '') || null;
  const gh = {
    fetch: deps.fetch || globalThis.fetch,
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

  /** An issue and its newest comments for an import: { issue, comments (oldest first, at most 50), total } or { gone: true }. */
  async function readIssue(repo, number) {
    let issue;
    try { issue = (await ghFetch(gh, `/repos/${repo}/issues/${number}`)).json; } catch (e) {
      if (e.status === 404 || e.status === 410) return { gone: true };
      throw e;
    }
    const total = Math.max(0, Number(issue.comments) || 0);
    let comments = [];
    if (total) {
      // the last page, and the one before it when that held fewer than 50: the newest 50, oldest first
      const last = Math.ceil(total / 100);
      const page = async (p) => (await ghFetch(gh, `/repos/${repo}/issues/${number}/comments?per_page=100&page=${p}`)).json;
      comments = await page(last);
      if (comments.length < IMPORT_COMMENTS && last > 1) comments = [...(await page(last - 1)), ...comments];
      comments = comments.slice(-IMPORT_COMMENTS);
    }
    return { issue, comments, total };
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
    async listProjects({ all } = {}) {
      const asOption = (r) => ({ value: r.full_name, label: r.full_name, name: r.name });
      if (all !== true) return (await repoList()).map(asOption);
      // every page until a short one (the connection's settings choose among all of them), at most REPO_PAGES
      const out = [];
      for (let page = 1; page <= REPO_PAGES; page += 1) {
        const json = (await ghFetch(gh, `/user/repos?per_page=100&sort=updated&page=${page}`)).json;
        out.push(...json);
        if (json.length < 100) break;
      }
      return out.map(asOption);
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
      return { writeBack: true, incrementalSync: false, ticketUpdates: true, import: true, ticketRef: 'github-issue' };
    },

    // ---- Requirements import (plans/requirements-a61-design.md §4): read-only. `projects` is the covered repositories the host
    // passes (owner/repo); absent or empty means nothing is covered. The host enforces coverage too. ----
    async importOptions({ projects } = {}) {
      return { projects: [...(Array.isArray(projects) ? projects : [])].filter((p) => typeof p === 'string').map((p) => ({ value: p, label: p })) };
    },

    async searchTickets({ projects, project, search, cursor } = {}) {
      const cov = coveredSet(projects);
      const scope = typeof project === 'string' && project.trim() ? project.trim() : '';
      // a pasted id or link names one issue: read it directly, any state; a pull request or an uncovered repository is refused
      const ref = parseIssueRef(search, scope);
      if (ref) {
        if (!REPO_KEY.test(ref.repo) || !cov.has(lower(ref.repo))) return { tickets: [], refused: 'not_covered' };
        let it;
        try { it = (await ghFetch(gh, `/repos/${ref.repo}/issues/${ref.number}`)).json; } catch (e) {
          if (e.status === 404 || e.status === 410) return { tickets: [] };
          throw e;
        }
        if (it.pull_request) return { tickets: [], refused: 'pull_request' };
        const repo = repoOf(it, ref.repo);
        if (!cov.has(lower(repo))) return { tickets: [], refused: 'not_covered' };
        return { tickets: [importSummary(repo, it)] };
      }
      if (scope && !cov.has(lower(scope))) return { tickets: [], refused: 'not_covered' };
      const repos = scope ? [scope] : [...(Array.isArray(projects) ? projects : [])].filter((p) => typeof p === 'string' && REPO_KEY.test(p));
      if (!repos.length) return { tickets: [] };
      const chunks = [];
      for (let i = 0; i < repos.length; i += REPO_CHUNK) chunks.push(repos.slice(i, i + REPO_CHUNK));
      const words = String(search || '').trim().slice(0, SEARCH_WORDS_MAX);
      const m = /^(\d+):(\d+)$/.exec(String(cursor || ''));
      let at = m ? { chunk: Number(m[1]), page: Math.max(1, Number(m[2])) } : { chunk: 0, page: 1 };
      if (at.page * IMPORT_PAGE > 1000) return { tickets: [] };   // GitHub reads the first 1,000 results only
      const tickets = [];
      let next = null;
      for (let calls = 0; calls < SEARCH_CALLS && at.chunk < chunks.length; calls += 1) {
        const q = [words, 'is:issue', 'is:open', ...chunks[at.chunk].map((r) => `repo:${r}`), ...(words ? ['in:title,body'] : [])].filter(Boolean).join(' ');
        const params = new URLSearchParams({ q, sort: 'updated', order: 'desc', per_page: String(IMPORT_PAGE), page: String(at.page) });
        const res = (await ghFetch(gh, `/search/issues?${params}`)).json;
        const items = Array.isArray(res?.items) ? res.items : [];
        for (const it of items) {
          const repo = repoOf(it, '');
          if (it.pull_request || it.state !== 'open' || !repo || !cov.has(lower(repo))) continue;   // a pull request, a closed issue (a qualifier typed in the words), or a repository that is not covered (a qualifier typed in the words)
          tickets.push(importSummary(repo, it));
        }
        // the next page of this chunk while it was full (GitHub reads the first 1,000 results only), else the next chunk
        at = items.length >= IMPORT_PAGE && at.page * IMPORT_PAGE < 1000 ? { chunk: at.chunk, page: at.page + 1 } : { chunk: at.chunk + 1, page: 1 };
        next = at.chunk < chunks.length ? at : null;
        if (tickets.length || !next) break;
      }
      return { tickets, ...(next ? { cursor: `${next.chunk}:${next.page}` } : {}) };
    },

    async importTicket({ key, projects } = {}) {
      const { repo, number } = parseId(key);
      const cov = coveredSet(projects);
      if (!cov.has(lower(repo))) return { refused: 'not_covered' };
      const read = await readIssue(repo, number);
      if (read.gone) return { gone: true };
      const { issue, comments: raw, total } = read;
      if (issue.pull_request) return { refused: 'pull_request' };
      const home = repoOf(issue, repo);
      const comments = raw.map((c) => ({ id: String(c.id), author: c.user?.login ?? 'unknown', authorKind: c.user?.type === 'Bot' ? 'app' : 'person',
        created: c.created_at || null, body: c.body ?? '' }));
      const found = findAttachments({ body: issue.body, comments: raw.map((c) => ({ body: c.body, created: c.created_at })), created: issue.created_at || null });
      const attachments = (await probeAttachments(found, { fetch: gh.fetch })).map((a) => ({ id: a.id, name: a.name, mime: a.mime, bytes: a.bytes, created: a.created,
        ...(a.unreachable ? { unreachable: true } : {}) }));
      return { key: `${home}#${number}`, url: issue.html_url || null, title: issue.title || `${home}#${number}`, description: issue.body || '', criteria: null,
        comments, commentsTotal: total, restrictedComments: 0, attachments,
        meta: { project: home, projectName: home, type: issue.type?.name ? { id: String(issue.type.id ?? issue.type.name), name: issue.type.name } : null,
          status: statusOf(issue).label, priority: null },
        fingerprint: fingerprintOf(issue.body) };
    },

    async downloadAttachment({ key, id, maxBytes, dest, projects } = {}) {
      const { repo, number } = parseId(key);
      if (typeof dest !== 'string' || !isAbsolute(dest)) throw Object.assign(new Error('dest must be an absolute path the host made'), { kind: 'plugin' });
      // coverage first, before any request: no list, an empty one or one without this repository is "may not see it"
      if (!coveredSet(projects).has(lower(repo))) return { gone: true, forbidden: true };
      const max = Number(maxBytes) > 0 ? Number(maxBytes) : 25 * 1024 * 1024;
      const read = await readIssue(repo, number);
      if (read.gone || read.issue.pull_request) return { gone: true };
      const item = findAttachments({ body: read.issue.body, comments: read.comments.map((c) => ({ body: c.body, created: c.created_at })) })
        .find((a) => a.id === String(id));
      if (!item) return { gone: true };
      const r = await downloadTo({ url: item.url, dest, maxBytes: max, fetch: gh.fetch });
      if (r.gone || r.tooLarge) return r;
      return { name: nameFor(item, r.mime), mime: r.mime || '', bytes: r.bytes };   // never the body in the frame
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
