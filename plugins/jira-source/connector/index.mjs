// plugins/jira-source/connector/index.mjs
// Jira task source: JQL search → issue summaries, issue + comments as markdown (renderedFields), a wiki-markup
// comment + an optional named transition on reportResult. Ids are issue keys ("PROJ-123"): the profile that names
// the site is pinned on the run by the host. REST v2 throughout, so Cloud and Data Center share one code path;
// only search pagination differs (Cloud: /search/jql + nextPageToken, Data Center: /search + startAt). Which one a
// site is comes from its own /serverInfo, remembered per profile; the hostname is only the fallback.
// A6 (plans/requirements-a6-design.md §5): the optional export ops. A tool-neutral ticket (Markdown description, normalised
// labels) becomes a v2 issue in wiki markup; a create stores Worca's marker as the issue property `worca.export`; after a
// create or update the description is read back once for the fingerprint Worca compares (D9). A refused field and a ticket
// that is gone are results, not errors (D11). deps.fetch injected by tests.
// Ticket updates (plans/ticket-updates-design.md §7): Worca decides what happens to a ticket when a run finishes and passes it
// as reportResult's `move`; this plugin maps Jira onto Worca's four categories (D1), lists a project's statuses, says what its
// old transitionOnComplete setting means (legacyMove, D4), and without a `move` behaves exactly as before.
// A6.1 (plans/requirements-a61-design.md §5): the optional import ops read a ticket — its rendered description as Markdown, a
// criteria field, the visible comments by display name only, the attachments' metadata — and download one attachment into the
// path the host names.
// Import and export links v2 (plans/…-v2.md §3.1): linkKey, an open-only search, the extra fields of a ticket (importTicket's
// `fields`), attachmentAccess and exportFields; none of them names a Jira field, the site's own editmeta and create metadata decide.
import { createHash } from 'node:crypto';
import { isAbsolute } from 'node:path';
import { jiraDownload, jiraFetch, jiraProbe } from './jira-api.mjs';
import { htmlToMarkdown, markdownToWiki, plainWiki, wikiLink } from './markup.mjs';

const PAGE = 50;
const FIELDS = ['summary', 'status', 'labels', 'updated'];
const DETAIL_FIELDS = [...FIELDS, 'issuetype', 'project', 'priority', 'description', 'comment'];
const KEY_RE = /^[A-Z][A-Z0-9_]*-\d+$/i;
const enc = encodeURIComponent;
// Write-back is opt-in: only an explicit "yes" pinned on the run writes to the tracker.
const yes = (v) => String(v ?? '').trim().toLowerCase() === 'yes';

function requireKey(id) {
  const key = String(id || '').trim();
  if (!KEY_RE.test(key)) throw Object.assign(new Error(`bad Jira task id "${id}" (expected an issue key like PROJ-123)`), { kind: 'plugin' });
  return key.toUpperCase();
}

/** An issue key pasted into the search box, bare or inside a browse/selectedIssue URL; else null. */
export function pastedKey(search) {
  const s = String(search || '').trim();
  if (KEY_RE.test(s)) return s.toUpperCase();
  const m = /(?:\/browse\/|[?&]selectedIssue=)([A-Z][A-Z0-9_]*-\d+)\b/i.exec(s);
  return m ? m[1].toUpperCase() : null;
}

/** A JQL string literal. */
export const jqlString = (s) => `"${String(s).replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
/** The user's filter scoped to the selected project, plus the search text; the filter's own ORDER BY wins. `openOnly` (the import's
 *  list with no words) leaves out the tickets whose status category is Done. */
export function buildJql({ project, jql, search, openOnly } = {}) {
  let filter = String(jql || '').trim();
  let order = 'ORDER BY updated DESC';
  const m = /\bORDER\s+BY\b[\s\S]*$/i.exec(filter);
  if (m) { order = m[0].trim(); filter = filter.slice(0, m.index).trim(); }
  const where = [];
  if (project && String(project).trim()) where.push(`project = ${jqlString(String(project).trim())}`);
  if (filter) where.push(`(${filter})`);
  if (openOnly && !(search && String(search).trim())) where.push('statusCategory != Done');
  if (search && String(search).trim()) where.push(`text ~ ${jqlString(String(search).trim())}`);
  return `${where.join(' AND ')} ${order}`.trim();
}

/** The fallback guess when the site does not say: Atlassian's own domains are Cloud, the rest Data Center. */
export const isCloud = (base) => /\.(atlassian\.net|jira\.com)$/i.test((() => { try { return new URL(base).hostname; } catch { return ''; } })());

/** D9: the fingerprint of a description as Jira stores it: what reads back is wiki markup Cloud re-renders from ADF, so line
 *  endings, trailing spaces and outer blank lines never count. Worca compares these opaque strings only. */
export function fingerprintOf(text) {
  return createHash('sha256').update(normalised(text)).digest('hex');
}
function normalised(text) {
  return String(text ?? '').replace(/\r\n?/g, '\n').split('\n').map((l) => l.replace(/[ \t]+$/, '')).join('\n').trim();
}
/** The ids a fingerprint covers (plan §3.1): none, or only the description, is the legacy single-field fingerprint; otherwise the
 *  ids in sorted order. An id is a Jira field id, never a path or a list separator. */
function targetIds(ids) {
  const list = [...new Set(Array.isArray(ids) ? ids.map(String) : [])].sort();
  if (list.some((id) => !/^[A-Za-z0-9_]+$/.test(id))) throw Object.assign(new Error('a field id is not valid'), { kind: 'plugin' });
  const legacy = !list.length || (list.length === 1 && list[0] === 'description');
  return { legacy, read: legacy ? ['description'] : list };
}
/** The fingerprint of the values Jira holds now (never of the text Worca sent): the description's own sha256 for a legacy
 *  link, else sha256 over `id\n<normalised value>\n` per id in sorted order. */
function fingerprintFields(target, fields) {
  if (target.legacy) return fingerprintOf(fields.description);
  const value = (v) => (typeof v === 'string' ? normalised(v) : v === null || v === undefined ? '' : JSON.stringify(v));
  return createHash('sha256').update(target.read.map((id) => `${id}\n${value(fields[id])}\n`).join('')).digest('hex');
}
const PROPERTY = 'worca.export';
/** D10: once Jira has made the issue, each further request (the marker property, the read-back) gets this long, so a
 *  hung one cannot run the op into the host's 60 s limit, which would read as "nothing made" and make a second ticket. */
export const AFTER_KEY_TIMEOUT_MS = 15_000;

/** D1: a done status whose name means a negative ending is cancelled (case-insensitive; ' or ’). */
export const CANCELLED_NAME = /^(?:won['’]?t (?:do|fix)|rejected|duplicate|cancell?ed|declined|invalid|obsolete|abandoned|not planned)$/i;
/** Inner runs of whitespace (NBSP too) collapse to one space and the ends are trimmed before the test. */
const squash = (name) => String(name ?? '').replace(/\s+/g, ' ').trim();
export const isCancelledName = (name) => CANCELLED_NAME.test(squash(name));
/** I1: a transition's own name can cancel a ticket even when it leads to a neutral status ("Won't Do" into Closed, "Close as
 *  Duplicate"): the cancelling words anywhere in the name, as whole words, whitespace and NBSP collapsed. */
const CANCELLED_TRANSITION = /\b(?:won['’]?t|wont|duplicate|reject(?:ed)?|cancell?(?:ed)?|declin(?:e|ed)|invalid|obsolete|abandon(?:ed)?|not planned|cannot reproduce)\b/i;
export const isCancelledTransition = (name) => isCancelledName(name) || CANCELLED_TRANSITION.test(squash(name));
/** A transition named like a done verb ("Done", "Close Issue", "Resolve"). */
const DONE_VERB = /^(?:done|close|closed|resolve|resolved|complete|completed|finish)\b/i;
const doneVerb = (name) => DONE_VERB.test(squash(name));
/** D1: Jira's statusCategory onto Worca's four: new → todo, indeterminate → in_progress, done → done (cancelled-named:
 *  cancelled); a status without a category is to do. */
export function categoryOf(status) {
  const key = status?.statusCategory?.key;
  if (key === 'done') return isCancelledName(status?.name) ? 'cancelled' : 'done';
  if (key === 'indeterminate') return 'in_progress';
  return 'todo';
}

// A6.1 (plans/requirements-a61-design.md §4, §5): the optional import ops. They only read; REST v2 as the rest.
const IMPORT_SEARCH_FIELDS = ['summary', 'status', 'issuetype', 'updated'];
const IMPORT_PAGE = 20;
const IMPORT_COMMENTS = 50;
const emailish = (s) => /^[^@\s]+@[^@\s]+$/.test(String(s || ''));
/** D8: an app or automation author: Cloud's accountType when the author has one (a deactivated Cloud person stays a person),
 *  else Data Center's inactive user without an email-shaped name. */
const authorKind = (a) => (a && (a.accountType ? a.accountType === 'app' : (a.active === false && !emailish(a.name))) ? 'app' : 'person');
/** A criteria field's text as items: one per list item (nested ones too: `- `, `  - `, wiki `**`, `##`), else one per line. */
const listItems = (md) => String(md || '').split('\n').map((l) => l.replace(/^\s*(?:[-*+#]+|\d+[.)])\s+/, '').trim()).filter(Boolean);
/** Jira Cloud refuses a search with no clause before ORDER BY ("Unbounded JQL queries are not allowed here"): such a search (the
 *  import's "All projects, recently updated", a task list with no project and no filter) asks for the tickets updated within this
 *  window. */
const CLOUD_RECENT = 'updated >= -365d';
/** D6: what the import's preview already shows, never offered as an extra field. */
const SHOWN_FIELDS = new Set(['summary', 'description', 'comment', 'attachment', 'issuetype', 'priority', 'status', 'project']);
const FIELDS_MAX = 30;
/** A field's text leaves the connector at this length at most; the host redacts it, then cuts it at its own 4,000 (a secret that
 *  straddles a cut must still be seen whole). */
const FIELD_TEXT_MAX = 20_000;
/** A field's value as text a person can read: strings and numbers as they are, an object by its displayName, value or name (never a
 *  person's account id, email or key), a list of those joined with ", "; anything else is nothing. */
function plainValue(v) {
  if (typeof v === 'string') return plainWiki(v);
  if (typeof v === 'number' && Number.isFinite(v)) return String(v);
  if (Array.isArray(v)) return v.map(plainValue).filter(Boolean).join(', ');
  if (v && typeof v === 'object') {
    for (const k of ['displayName', 'value', 'name']) if (typeof v[k] === 'string' && v[k].trim()) return v[k].trim();
  }
  return '';
}
/** D14: attachments checked for readability, 5 at a time, probing only the first 30. */
const ACCESS_PROBED = 30;
const ACCESS_CONCURRENCY = 5;
const ACCESS_META_TIMEOUT_MS = 5000;
const DOWNLOAD_MAX_BYTES = 25 * 1024 * 1024;
/** A Jira create/edit field's kind for the export form: a text target (a line or a text), else null. */
function textKind(id, f) {
  if (id === 'summary') return null;
  if (id === 'description' || id === 'environment') return 'text';
  const custom = String(f?.schema?.custom || '');
  if (f?.schema?.type !== 'string') return null;
  return /:textfield$/.test(custom) ? 'line' : /:textarea$/.test(custom) ? 'text' : null;
}
/** A required create field's kind and its allowed values and default, for the export form. */
function requiredKind(f) {
  const t = f.schema?.type;
  const allowed = Array.isArray(f.allowedValues) && f.allowedValues.length ? f.allowedValues : null;
  const val = (a) => String(a?.id ?? a?.value ?? a?.name ?? '');
  const out = { kind: allowed ? 'list' : t === 'string' ? 'text' : t === 'number' ? 'number' : t === 'date' || t === 'datetime' ? 'date' : 'other' };
  if (allowed) {
    if (t === 'array') out.multi = true;
    out.allowed = allowed.map((a) => ({ value: val(a), label: String(a?.name ?? a?.value ?? a?.id ?? '') }));
  }
  if (f.hasDefaultValue && f.defaultValue !== undefined && f.defaultValue !== null) {
    const d = f.defaultValue;
    if (allowed) {
      // a list's default is the id of the choice (or each choice) it names
      const one = (a) => (typeof a === 'string' ? a : val(a));
      out.default = Array.isArray(d) ? d.map(one) : typeof d === 'object' ? val(d) : d;
    } else {
      // anything else: a text or a number, or an object by its name (never a person's account id or email); a shape with none is no default
      const plain = Array.isArray(d) ? d.map(plainDefault).filter((x) => typeof x === 'string') : plainDefault(d);
      if (plain !== undefined && !(Array.isArray(plain) && !plain.length)) out.default = plain;
    }
  }
  return out;
}
/** A default as the form can show it: a text or a number, an object by its displayName, value or name; else nothing. */
function plainDefault(d) {
  if (typeof d === 'string') return d;
  if (typeof d === 'number' && Number.isFinite(d)) return d;
  if (d && typeof d === 'object' && !Array.isArray(d)) for (const k of ['displayName', 'value', 'name']) if (typeof d[k] === 'string' && d[k].trim()) return d[k].trim();
  return undefined;
}
/** Every other field a screen has, for the export form's refused fields: its kind and allowed values (the first FIELD_ALLOWED_MAX), never a default. */
const FIELD_ALLOWED_MAX = 100;
const OWN_FIELDS = new Set(['project', 'issuetype', 'summary', 'description', 'labels']);
function fieldInfo(id, f) {
  const { default: _own, ...k } = requiredKind(f);
  const cut = Array.isArray(k.allowed) && k.allowed.length > FIELD_ALLOWED_MAX;
  return { id, name: String(f.name || id), ...k, ...(cut ? { allowed: k.allowed.slice(0, FIELD_ALLOWED_MAX), allowedCut: true } : {}) };
}

export default function createTaskSource(ctx, deps = {}) {
  const base = String(ctx.config?.baseUrl || '').trim().replace(/\/+$/, '');
  const jira = { fetch: deps.fetch || globalThis.fetch, base, email: String(ctx.config?.email || '').trim(), token: ctx.config?.token || '' };
  const log = (level, msg) => { try { ctx.log?.(level, msg); } catch { /* logging never fails an op */ } };
  const afterKey = Number(deps.afterKeyTimeoutMs) > 0 ? Number(deps.afterKeyTimeoutMs) : AFTER_KEY_TIMEOUT_MS;

  const summary = (i) => {
    const f = i.fields || {};
    return {
      id: i.key,
      title: f.summary || i.key,
      url: `${base}/browse/${i.key}`,
      state: f.status?.statusCategory?.key === 'done' ? 'closed' : 'open',
      labels: Array.isArray(f.labels) ? f.labels : [],
      updatedAt: f.updated || null,
    };
  };
  // 'cloud' | 'datacenter' from the site's serverInfo: anonymously first (works unless anonymous access is off),
  // then with the token; null when neither answers. Keyed by URL so a profile pointed elsewhere asks again.
  const DEPLOYMENT_KEY = `deployment:${base}`;
  async function probeDeployment() {
    for (const anonymous of [true, false]) {
      try {
        const info = await jiraFetch(jira, '/rest/api/2/serverInfo', { anonymous });
        if (info?.deploymentType) return /^cloud$/i.test(info.deploymentType) ? 'cloud' : 'datacenter';
      } catch { /* try the next way, then fall back */ }
    }
    return null;
  }
  let known = null;
  async function deployment() {
    if (known) return known;
    const cached = await ctx.state.get(DEPLOYMENT_KEY);
    if (cached === 'cloud' || cached === 'datacenter') return (known = cached);
    const probed = await probeDeployment();
    if (probed) { await ctx.state.set(DEPLOYMENT_KEY, probed); return (known = probed); }
    return (known = isCloud(base) ? 'cloud' : 'datacenter');   // not remembered: the next op asks the site again
  }

  const issue = (key, fields = FIELDS, expand = '') =>
    jiraFetch(jira, `/rest/api/2/issue/${enc(key)}?fields=${fields.join(',')}${expand ? `&expand=${expand}` : ''}`);
  // Every project: Data Center lists them at once, Cloud pages (up to 2,000, as listProjects always did).
  async function projectList() {
    if ((await deployment()) !== 'cloud') {
      const all = await jiraFetch(jira, '/rest/api/2/project');
      return (Array.isArray(all) ? all : []).map((p) => ({ key: p.key, name: p.name }));
    }
    const out = [];
    for (let startAt = 0, page = 0; page < 20; page++) {
      const j = await jiraFetch(jira, `/rest/api/2/project/search?orderBy=name&maxResults=100&startAt=${startAt}`);
      const values = j?.values || [];
      out.push(...values.map((p) => ({ key: p.key, name: p.name })));
      if (j?.isLast !== false || !values.length) break;
      startAt += values.length;
    }
    return out;
  }
  // listTasks and searchTickets: one search. A pasted key or link is that one issue (none when `missing(e)` says so), else the JQL
  // through Cloud's /search/jql (nextPageToken) or Data Center's /search (startAt). On Cloud a JQL with no clause before ORDER BY
  // gets CLOUD_RECENT, and a filter keeps its own ORDER BY.
  async function searchIssues({ project, filter = '', search, cursor, fields, max, missing, openOnly = false }) {
    const key = pastedKey(search);
    if (key) {
      try { return { issues: [await issue(key, fields)] }; }
      catch (e) { if (await missing(e)) return { issues: [] }; throw e; }
    }
    const cloud = (await deployment()) === 'cloud';
    let jql = buildJql({ project, jql: filter, search, openOnly });
    // no clause of its own before ORDER BY (the open-only clause is one, but not a bound): Cloud wants the recent window
    if (cloud && /^ORDER\s+BY\b/i.test(buildJql({ project, jql: filter, search }))) jql = buildJql({ project, jql: `${CLOUD_RECENT} ${String(filter || '').trim()}`, search, openOnly });
    const q = `jql=${enc(jql)}&fields=${fields.join(',')}&maxResults=${max}`;
    if (cloud) {
      const j = await jiraFetch(jira, `/rest/api/2/search/jql?${q}${cursor ? `&nextPageToken=${enc(cursor)}` : ''}`);
      return { issues: j?.issues || [], ...(j?.nextPageToken && j?.isLast !== true ? { cursor: j.nextPageToken } : {}) };
    }
    const start = Number(cursor) || 0;
    const j = await jiraFetch(jira, `/rest/api/2/search?${q}&startAt=${start}`);
    const issues = j?.issues || [];
    const next = start + issues.length;
    return { issues, ...(issues.length && next < (j?.total ?? 0) ? { cursor: String(next) } : {}) };
  }
  // Create metadata (D16): Cloud and Data Center 8.4+, paged; Cloud names the list issueTypes / fields, Data Center values.
  async function createmeta(path, key) {
    const out = [];
    for (let startAt = 0, page = 0; page < 20; page++) {
      const j = await jiraFetch(jira, `${path}?startAt=${startAt}&maxResults=100`);
      const list = Array.isArray(j?.[key]) ? j[key] : Array.isArray(j?.values) ? j.values : [];
      out.push(...list);
      const total = Number(j?.total);
      if (!list.length || j?.isLast === true || (Number.isFinite(total) ? startAt + list.length >= total : list.length < 100)) break;
      startAt += list.length;
    }
    return out;
  }
  const createFields = (project, issueType) => createmeta(`/rest/api/2/issue/createmeta/${enc(project)}/issuetypes/${enc(issueType)}`, 'fields');
  const fieldId = (f) => f.fieldId || f.key || f.id;
  const browse = (key) => `${base}/browse/${key}`;
  // The issue's own description, read back after a create or an update (and for a ticket findTicket matched), with the
  // after-key timeout: a failure or a hang answers text and fingerprint null (the host then skips the edited check once);
  // it never throws, or the host would think nothing was made (D10)
  async function readBack(key, target = targetIds()) {
    try {
      const got = await jiraFetch(jira, `/rest/api/2/issue/${enc(key)}?fields=${target.read.join(',')}`, { timeoutMs: afterKey });
      // jiraFetch answers null for a 200 whose body stalled or does not parse: that read says nothing, and the fingerprint
      // of nothing would make the next Update warn "edited in Jira". An empty description (fields present) is real.
      if (!got || typeof got.fields !== 'object' || got.fields === null) throw new Error('the answer had no fields');
      const text = got.fields.description;
      return { text: text ?? '', fingerprint: fingerprintFields(target, got.fields) };
    } catch (e) { log('warn', `${key}: could not read the description back: ${e?.message || e}`); return { text: null, fingerprint: null }; }
  }
  const readFingerprint = async (key, target) => (await readBack(key, target)).fingerprint;
  // serverInfo's [major, minor] (Data Center 8.4 added create metadata per project, D16); null when the site does not say
  async function serverVersion() {
    for (const anonymous of [true, false]) {
      try {
        const info = await jiraFetch(jira, '/rest/api/2/serverInfo', { anonymous });
        const v = Array.isArray(info?.versionNumbers) ? info.versionNumbers.map(Number)
          : /^\d+\.\d+/.test(String(info?.version || '')) ? String(info.version).split('.').map((n) => parseInt(n, 10)) : [];
        if (Number.isFinite(v[0]) && Number.isFinite(v[1])) return v;
      } catch { /* try the next way */ }
    }
    return null;
  }
  // D11: jira-api's message names the HTTP status and the REST path, which the host would show. An export op's `plugin`
  // failure that is not a refusal or gone says Jira's own words only; auth, network and rate-limit pass unchanged.
  function plainFailure(e) {
    if (!e || e.kind !== 'plugin') return e;
    const said = (e.body?.errorMessages || []).map((m) => String(m).trim()).filter(Boolean).join('; ');
    return Object.assign(new Error(`Jira refused the request: ${said || 'no reason given'}`), { kind: 'plugin', status: e.status });
  }
  const exportOp = (fn) => async (args = {}) => { try { return await fn(args); } catch (e) { throw plainFailure(e); } };
  // Ticket updates (S3): listStatuses through exportOp, so a 403 or 404 carries Jira's own words to the host's reach sentence
  const listStatusesOp = exportOp(async ({ project }) => statusesOf(project));
  // A value as Jira takes it, by the kind of the field (plan §3.1): wiki for text, plain for a line and a date, {id} for a list
  // ([{id}] when the field takes several), a number, anything else as typed.
  function formatValue(kind, v, multi = false) {
    if (kind === 'text') return markdownToWiki(String(v ?? ''));
    if (kind === 'line' || kind === 'date') return String(v ?? '');
    if (kind === 'number') return Number(v);
    if (kind === 'list') {
      const ids = (Array.isArray(v) ? v : [v]).map((x) => ({ id: String(x) }));
      return multi || Array.isArray(v) ? ids : ids[0];
    }
    return v;
  }
  // The field definitions a write can name: an update's own editmeta first, then the create metadata of its project and type
  // (each read once, only when a value or a refusal needs it); a definition nobody can read is undefined.
  function fieldLookup(key, project, issueType) {
    let edit = null;
    let created = null;
    const read = async (load) => { try { return new Map(await load()); } catch { return new Map(); } };
    return async (id) => {
      if (key) {
        edit ||= read(async () => Object.entries((await jiraFetch(jira, `/rest/api/2/issue/${enc(key)}/editmeta`))?.fields || {}));
        const f = (await edit).get(id);
        if (f) return f;
      }
      created ||= read(async () => (issueType ? (await createFields(project, issueType)).map((x) => [fieldId(x), x]) : []));
      return (await created).get(id);
    };
  }
  // What a value in `extra` is, from its field's definition; a field nobody can read is taken for what the value looks like.
  function extraKind(id, f, v) {
    if (!f) return Array.isArray(v) ? 'list' : typeof v === 'number' ? 'number' : 'other';
    const k = requiredKind(f);
    return k.kind === 'text' ? (textKind(id, f) === 'text' ? 'text' : 'line') : k.kind;
  }
  // The ticket's fields (design §5; plan §3.1). `fields` gives each section its own field by kind; without it the description and
  // the criteria (labels arrive normalised, no spaces; the criteria field gets the items as a wiki list). `extra` comes last, so it
  // wins for its own field.
  async function ticketFields(t, find) {
    const f = { project: { key: t.project }, ...(t.issueType ? { issuetype: { id: String(t.issueType) } } : {}), summary: t.title, labels: Array.isArray(t.labels) ? t.labels : [] };
    if (Array.isArray(t.fields)) {
      for (const x of t.fields) f[x.id] = formatValue(x.kind, x.text);
    } else {
      f.description = markdownToWiki(t.description);
      if (t.criteria?.target === 'field' && t.criteria.field) f[t.criteria.field] = markdownToWiki((t.criteria.items || []).map((i) => `- ${i}`).join('\n'));
    }
    if (t.priority) f.priority = { id: String(t.priority) };
    for (const [id, v] of Object.entries(t.extra && typeof t.extra === 'object' ? t.extra : {})) {
      if (OWN_FIELDS.has(id) || (id === 'priority' && t.priority) || id in f) continue;   // what Worca fills itself, or the mapping does, is never replaced
      const def = await find(id);
      f[id] = formatValue(extraKind(id, def, v), v, !!def && requiredKind(def).multi === true);
    }
    return f;
  }
  // D11: a 400 naming fields is a result the product owner can act on: every field Jira names, each by the name of its definition
  // (its id when none can be read); `refused` is the first of them.
  async function refusal(e, project, find) {
    if (e?.status !== 400) return null;
    const errors = e.body?.errors && typeof e.body.errors === 'object' ? e.body.errors : {};
    const refusals = [];
    for (const [id, msg] of Object.entries(errors)) {
      const name = (await find(id))?.name || id;
      refusals.push({ id, name, message: /\brequired\b/i.test(String(msg)) ? `Jira needs a value for “${name}” in ${project}.` : `Jira refused “${name}”: ${String(msg)}` });
    }
    return refusals.length ? { refused: { field: refusals[0].name, message: refusals[0].message }, refusals } : null;
  }
  const refusesProperties = (e) => e?.status === 400 && ('properties' in (e.body?.errors || {})
    || (e.body?.errorMessages || []).some((m) => /propert/i.test(String(m))));
  const lastLine = (text) => String(text ?? '').replace(/\r\n?/g, '\n').split('\n').map((l) => l.trim()).filter(Boolean).at(-1) || '';
  // Ticket updates: a project key, never a path (S9): `..` would turn /project/../statuses into another REST endpoint
  function projectKeyOf(project) {
    const key = String(project ?? '').trim();
    if (!key) throw Object.assign(new Error('a project is required'), { kind: 'plugin' });
    if (key.length > 100 || /^\.+$/.test(key) || /[/\\?#]/.test(key)) {
      throw Object.assign(new Error('a project key cannot be a path'), { kind: 'plugin' });
    }
    return key;
  }
  // Every status of a project once by id, in Jira's order (one list per issue type), with its category (D1). Unwrapped: applyMove
  // (Task 10) reads jira-api's own failure kinds and status.
  async function statusesOf(project) {
    const key = projectKeyOf(project);
    const types = await jiraFetch(jira, `/rest/api/2/project/${enc(key)}/statuses`);
    const seen = new Set();
    const out = [];
    for (const t of Array.isArray(types) ? types : []) {
      for (const s of Array.isArray(t?.statuses) ? t.statuses : []) {
        const id = String(s?.id ?? '');
        if (!id || seen.has(id)) continue;
        seen.add(id);
        out.push({ value: id, label: String(s.name || id), category: categoryOf(s) });
      }
    }
    return out;
  }

  // ---- Ticket updates: one move (§7, D10) ----
  const PREFERRED = ['done', 'closed', 'resolved', 'complete', 'completed'];
  const RESOLUTIONS = ['done', 'fixed', 'complete', 'completed'];
  const lc = (s) => String(s ?? '').trim().toLowerCase();
  /** "A", "A and B", "A, B and C". */
  const andList = (names) => (names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`);
  /** Jira's own words for a refusal, without a trailing full stop; "Jira gave no reason" when it sends none (decided 2026-10-30). */
  const jiraSaid = (e) => ([...(e?.body?.errorMessages || []), ...Object.values(e?.body?.errors || {})]
    .map((m) => String(m).replace(/\s+/g, ' ').trim()).filter(Boolean).join('; ') || 'Jira gave no reason').replace(/\.+$/, '');
  /** Deviation 3 (decided 2026-10-30): a 4xx refusal of the transition, other than 401 (auth) and 429 (rate limit), is a line;
   *  a 5xx, network, timeout, 401 or 429 throws, so the write-back fails and Report result retries. */
  const refusedMove = (e) => !!e && e.kind === 'plugin' && e.status >= 400 && e.status < 500 && e.status !== 401 && e.status !== 429;
  /** Jira would not let Worca read the ticket's status or transitions (403, 404): a line; anything else throws. */
  const unreadable = (e) => !!e && e.kind === 'plugin' && (e.status === 403 || e.status === 404);
  /** What a transition still needs: its Resolution (undefined when not required; the first allowed value named Done, Fixed,
   *  Complete or Completed; null when none fits), and its other required fields without a default (Worca fills none). */
  function needs(t) {
    const fields = t?.fields && typeof t.fields === 'object' ? t.fields : {};
    const r = fields.resolution;
    const resolution = r && r.required === true ? (r.allowedValues || []).find((v) => RESOLUTIONS.includes(lc(v?.name))) || null : undefined;
    const other = Object.entries(fields).filter(([k, f]) => k !== 'resolution' && f && f.required === true && !f.hasDefaultValue).map(([k, f]) => f.name || k);
    return { resolution, other };
  }
  const nameOf = (t) => t?.to?.name || t?.name || '?';
  const needLine = (t, n) => (n.other.length ? `Not moved: the move to ${nameOf(t)} asks for fields Worca does not fill (${n.other.join(', ')}).`
    : `Not moved: the move to ${nameOf(t)} needs a Resolution, and none is named Done, Fixed or Complete.`);
  const transitionsOf = async (key) => ((await jiraFetch(jira, `/rest/api/2/issue/${enc(key)}/transitions?expand=transitions.fields`)) || {}).transitions || [];
  /** §7: one move, before the comment. Answers { note, moved, transitioned }. A 4xx refusal of the transition (Deviation 3) or
   *  of reading the ticket's status or transitions (403, 404) is a "Not moved" line; auth, network, rate limit, timeout and a
   *  5xx throw, so the write-back fails and Report result retries (a retry after a failed comment finds the ticket moved:
   *  "Already in …"). */
  async function applyMove(key, move) {
    const none = { note: '', moved: null, transitioned: false };
    if (!move || move.none === true) return none;
    if (move.category !== 'done' && typeof move.status !== 'string' && typeof move.status !== 'number') return none;   // an unrecognised shape moves nothing
    const notRead = (e) => ({ ...none, note: `Not moved: Jira did not let Worca read ${key}'s transitions (${jiraSaid(e)}).` });
    let fields;
    try { fields = (await issue(key, ['status', 'project']))?.fields || {}; } catch (e) { if (unreadable(e)) return notRead(e); throw e; }
    const readTransitions = async () => {
      try { return { list: await transitionsOf(key) }; } catch (e) { if (unreadable(e)) return { refused: notRead(e) }; throw e; }
    };
    const now = fields.status || {};
    const from = now.name || '?';
    const go = async (t, resolution) => {
      try {
        await jiraFetch(jira, `/rest/api/2/issue/${enc(key)}/transitions`, { method: 'POST',
          body: { transition: { id: t.id }, ...(resolution ? { fields: { resolution: { id: resolution.id } } } : {}) } });
      } catch (e) {
        if (refusedMove(e)) return { ...none, note: `Not moved: Jira refused the move to ${nameOf(t)}: ${jiraSaid(e)}.` };
        throw e;
      }
      return { note: resolution ? `Moved to ${nameOf(t)}, Resolution: ${resolution.name}.` : `Moved to ${nameOf(t)}.`,
        moved: { from, to: nameOf(t) }, transitioned: true };
    };
    if (move.category === 'done') {
      if (now.statusCategory?.key === 'done') return { ...none, note: `Already in ${from}.` };
      const read = await readTransitions();
      if (read.refused) return read.refused;
      const done = read.list.filter((t) => t?.to?.statusCategory?.key === 'done');
      const usable = done.filter((t) => !isCancelledName(t.to?.name) && !isCancelledTransition(t.name));
      if (!usable.length) {
        const names = [...new Set(done.map((t) => (isCancelledName(t.to?.name) ? t.to?.name : t.name || t.to?.name)).filter(Boolean))];
        // "only Won't Do leads", "only Won't Do and Duplicate lead" (decided 2026-10-30)
        return { ...none, note: names.length ? `Not moved: from "${from}" only ${andList(names)} ${names.length === 1 ? 'leads' : 'lead'} to a Done status.`
          : `Not moved: from "${from}" no transition leads to a Done status.` };
      }
      const rank = (t) => { const i = PREFERRED.indexOf(lc(t.to?.name)); return i < 0 ? PREFERRED.length : i; };
      const ordered = usable.map((t, i) => [t, i]).sort((a, b) => rank(a[0]) - rank(b[0]) || Number(!doneVerb(a[0].name)) - Number(!doneVerb(b[0].name)) || a[1] - b[1]).map(([t]) => t);
      for (const t of ordered) {
        const n = needs(t);
        if (!n.other.length && n.resolution !== null) return go(t, n.resolution);
      }
      return { ...none, note: needLine(ordered[0], needs(ordered[0])) };
    }
    const want = String(move.status ?? '').trim();
    const named = typeof move.name === 'string' && move.name.trim() ? move.name.trim() : null;
    if (String(now.id ?? '') === want || lc(from) === lc(want) || (named && lc(from) === lc(named))) return { ...none, note: `Already in ${from}.` };
    const read = await readTransitions();
    if (read.refused) return read.refused;
    const transitions = read.list;
    // By the status id; else, as legacy does (S2), a transition's name across all transitions first, then a target's name.
    // I1: a transition whose own name cancels ("Won't Do" into Closed) is not taken to a neutral-named status; of the rest,
    // one named like a done verb comes first.
    const viaTo = (match) => {
      const ok = transitions.filter(match).filter((x) => isCancelledName(x?.to?.name) || !isCancelledTransition(x?.name));
      return ok.find((x) => doneVerb(x?.name)) || ok[0];
    };
    const t = viaTo((x) => String(x?.to?.id ?? '') === want)
      || transitions.find((x) => lc(x?.name) === lc(want))
      || viaTo((x) => lc(x?.to?.name) === lc(want));
    if (!t) {
      const project = fields.project?.key;
      if (named && project) {
        let has = true;
        try { has = (await statusesOf(project)).some((s) => s.value === want); } catch { has = true; }   // unknown: the general line
        if (!has) return { ...none, note: `Not moved: ${project} has no status named ${named} any more.` };
      }
      const note = `Could not move to "${named || want}" from "${from}" (available: ${transitions.map((x) => x.name).join(', ') || 'none'}).`;
      log('warn', `${key}: ${note}`);
      return { ...none, note };
    }
    const n = needs(t);
    if (n.other.length || n.resolution === null) return { ...none, note: needLine(t, n) };
    return go(t, n.resolution);
  }

  const ticketOf = (i) => {
    const f = i.fields || {};
    return { key: i.key, title: f.summary || i.key, url: browse(i.key), type: f.issuetype?.name || null, status: f.status?.name || null, updatedAt: f.updated || null };
  };
  // A6.1 D16: Jira answers 404 for a ticket that does not exist and for one this connection may not see; a Data Center may answer 403
  const notVisible = async (e) => e.status === 404 || (e.status === 403 && (await deployment()) === 'datacenter');
  const targetsOf = (entries) => entries.map(([id, f]) => ({ id, name: String(f.name || id), kind: textKind(id, f) })).filter((t) => t.kind);
  const exportFieldsOp = exportOp(async ({ key, project, issueType }) => {
    if (key) {
      const k = requireKey(key);
      let meta;
      let now;
      try {
        meta = await jiraFetch(jira, `/rest/api/2/issue/${enc(k)}/editmeta`);
        now = (await issue(k, ['project', 'issuetype']))?.fields || {};
      } catch (e) { if (await notVisible(e)) return { gone: true }; throw e; }
      const entries = Object.entries(meta?.fields || {});
      return { targets: targetsOf(entries), fields: entries.filter(([id]) => !OWN_FIELDS.has(id)).map(([id, f]) => fieldInfo(id, f)),
        names: Object.fromEntries(entries.map(([id, f]) => [id, String(f.name || id)])),
        projectKey: now.project?.key || null, projectName: now.project?.name || null,
        issueType: now.issuetype?.id !== undefined ? String(now.issuetype.id) : null, issueTypeName: now.issuetype?.name || null };
    }
    const list = await createFields(projectKeyOf(project), String(issueType));
    const entries = list.map((f) => [fieldId(f), f]);
    const required = list.filter((f) => f.required === true && !['summary', 'issuetype', 'project'].includes(fieldId(f)))
      .map((f) => ({ id: fieldId(f), name: String(f.name || fieldId(f)), ...requiredKind(f) }));
    return { targets: targetsOf(entries), required, fields: entries.filter(([id]) => !OWN_FIELDS.has(id)).map(([id, f]) => fieldInfo(id, f)),
      names: Object.fromEntries(entries.map(([id, f]) => [id, String(f.name || id)])),
      projectUrl: `${base}/browse/${encodeURIComponent(String(project).trim())}` };
  });

  return {
    async validateConfig() {
      if (!base) return { ok: false, errors: [{ field: 'baseUrl', message: 'the Jira URL is required' }] };
      if (!/^https?:\/\//i.test(base)) return { ok: false, errors: [{ field: 'baseUrl', message: 'the Jira URL must start with https://' }] };
      if (!jira.token) return { ok: false, errors: [{ field: 'token', message: 'an API token is required' }] };
      // Always asked afresh here: Test connection is where a changed site or a wrong auth mode should surface.
      const probed = await probeDeployment();
      if (probed) await ctx.state.set(DEPLOYMENT_KEY, probed);
      const cloud = probed ? probed === 'cloud' : isCloud(base);
      if (cloud && !jira.email) return { ok: false, errors: [{ field: 'email', message: 'this is a Jira Cloud site: its API tokens need the account email' }] };
      // Only when the site itself said so: a hostname guess is not enough to refuse a setting.
      if (probed === 'datacenter' && jira.email) {
        return { ok: false, errors: [{ field: 'email', message: 'this is a Jira Data Center / Server site: leave the email blank and use a personal access token' }] };
      }
      try {
        const me = await jiraFetch(jira, '/rest/api/2/myself');
        return { ok: true, identity: me?.displayName || me?.emailAddress || me?.name || null };
      } catch (e) {
        if (e.kind === 'auth') return { ok: false, errors: [{ field: 'token', message: e.message }] };
        if (e.kind === 'network' || e.status === 404) return { ok: false, errors: [{ field: 'baseUrl', message: `no Jira answered at ${base}: ${e.message}` }] };
        throw e;
      }
    },
    async listProjects() {
      // `name` (Ticket updates, D5): the project's name alone, for the chips
      return (await projectList()).map((p) => ({ value: p.key, label: `${p.name} (${p.key})`, name: p.name }));
    },
    async listTasks({ inputs = {}, search, cursor } = {}) {
      const r = await searchIssues({ project: inputs.project, filter: inputs.jql, search, cursor, fields: FIELDS, max: PAGE, missing: (e) => e.status === 404 });
      return { tasks: r.issues.map(summary), ...(r.cursor ? { cursor: r.cursor } : {}) };
    },
    async getTask(id) {
      const key = requireKey(id);
      const i = await issue(key, DETAIL_FIELDS, 'renderedFields');
      const f = i.fields || {};
      const r = i.renderedFields || {};
      // Rendered HTML is the same on Cloud and Data Center; the raw field (ADF-free in v2: wiki markup) is the fallback.
      const description = r.description ? htmlToMarkdown(r.description) : String(f.description || '').trim();
      const renderedById = new Map((r.comment?.comments || []).map((c) => [c.id, c.body]));
      const comments = (f.comment?.comments || []).map((c) => {
        const body = renderedById.has(c.id) ? htmlToMarkdown(renderedById.get(c.id)) : String(c.body || '').trim();
        return `**${c.author?.displayName || 'someone'}** (${c.created || ''}):\n${body}`;
      });
      return {
        ...summary(i),
        body: [description, ...(comments.length ? [`## Comments\n\n${comments.join('\n\n')}`] : [])].filter(Boolean).join('\n\n'),
        meta: { key: i.key, project: f.project?.key || null, type: f.issuetype?.name || null, status: f.status?.name || null,
          priority: f.priority?.name || null },
      };
    },
    async reportResult(id, { status, summary: text, links = [], inputs = {}, move } = {}) {
      // A bad id throws: sources.mjs records a throw as a failed write-back, a return as ok:true.
      const key = requireKey(id);
      if (!yes(inputs?.writeBack)) return { skipped: true };
      if (move && typeof move === 'object') {
        // Ticket updates (§7, D11): Worca decided the move; Jira transitions first, then one comment: the run summary, its links,
        // then the outcome line last. Without a move (nothing saved in Worca) the old path below runs unchanged (D4).
        const out = await applyMove(key, move);
        const lines = links.map((l) => `* ${wikiLink(l.title, l.url)}`);
        const body = [markdownToWiki(text || `worca pipeline ${status}`), ...(lines.length ? ['', ...lines] : []),
          ...(out.note ? ['', markdownToWiki(out.note)] : [])].join('\n');
        await jiraFetch(jira, `/rest/api/2/issue/${enc(key)}/comment`, { method: 'POST', body: { body } });
        return { commented: true, transitioned: out.transitioned, moved: out.moved, note: out.note };
      }
      // The transition goes first so the one comment can say how it went: a bad transition name shows on the
      // ticket instead of in a log, and a retry after a failed comment finds the issue already moved.
      const target = String(ctx.config?.transitionOnComplete || '').trim();
      let note = '';
      let transitioned = false;
      if (status === 'completed' && target) {
        const same = (s) => String(s || '').trim().toLowerCase() === target.toLowerCase();
        const from = (await issue(key, ['status']))?.fields?.status?.name || '?';
        if (same(from)) note = `Already in ${from}.`;
        else {
          const { transitions = [] } = (await jiraFetch(jira, `/rest/api/2/issue/${enc(key)}/transitions`)) || {};
          const t = transitions.find((x) => same(x.name)) || transitions.find((x) => same(x.to?.name));
          if (t) {
            await jiraFetch(jira, `/rest/api/2/issue/${enc(key)}/transitions`, { method: 'POST', body: { transition: { id: t.id } } });
            transitioned = true;
            note = `Moved to ${t.to?.name || t.name}.`;
          } else {
            note = `Could not move to "${target}" from "${from}" (available: ${transitions.map((x) => x.name).join(', ') || 'none'}).`;
            log('warn', `${key}: ${note}`);
          }
        }
      }
      const md = [text || `worca pipeline ${status}`, ...(note ? ['', note] : [])].join('\n');
      const linkLines = links.map((l) => `* ${wikiLink(l.title, l.url)}`);
      const body = [markdownToWiki(md), ...(linkLines.length ? ['', ...linkLines] : [])].join('\n');
      await jiraFetch(jira, `/rest/api/2/issue/${enc(key)}/comment`, { method: 'POST', body: { body } });
      return { commented: true, transitioned };
    },
    capabilities({ inputs } = {}) { return { writeBack: yes(inputs?.writeBack), incrementalSync: false, export: true, import: true, ticketUpdates: true }; },
    // ---- Ticket updates (plans/ticket-updates-design.md §3, §7) ----
    async listStatuses({ project } = {}) {
      projectKeyOf(project);   // its own words pass unchanged: plainFailure would turn them into "no reason given"
      return listStatusesOp({ project });   // S3: a refusal says Jira's words, not the REST path
    },
    legacyMove() {
      const text = String(ctx.config?.transitionOnComplete || '').trim();
      return { field: 'transitionOnComplete', target: text ? { typed: text } : null };
    },
    // ---- A6: export (plans/requirements-a6-design.md §4, §5); each op through exportOp (Jira's words, never a status or path) ----
    exportOptions: exportOp(async ({ project, issueType } = {}) => {
      const projects = (await projectList()).map((p) => ({ value: p.key, label: `${p.key}: ${p.name}` }));
      const doneStatus = String(ctx.config?.transitionOnComplete || '').trim() || null;
      if (!project) return { projects, doneStatus };
      let types;
      try { types = await createmeta(`/rest/api/2/issue/createmeta/${enc(project)}/issuetypes`, 'issueTypes'); }
      catch (e) {
        // only a Data Center before 8.4 lacks this endpoint, as its serverInfo says; on Cloud, on a newer Data Center and when
        // the version is unknown, a 404 means the project is gone or not visible (D16) and goes the normal way
        if (e.status === 404 && (await deployment()) === 'datacenter') {
          const v = await serverVersion();
          if (v && (v[0] < 8 || (v[0] === 8 && v[1] < 4))) return { projects, issueTypes: [], tooOld: true, doneStatus };
        }
        throw e;
      }
      const issueTypes = types.filter((t) => !t.subtask).map((t) => ({ value: String(t.id), label: t.name }));
      if (!issueType) return { projects, issueTypes, doneStatus };
      const fields = await createFields(project, issueType);
      const prio = fields.find((f) => fieldId(f) === 'priority');
      return {
        projects, issueTypes, doneStatus,
        priorities: (prio?.allowedValues || []).map((p) => ({ value: String(p.id), label: p.name })),
        // a list needs lines: only multi-line text fields can hold the criteria (D16)
        criteriaFields: fields.filter((f) => /:textarea$/.test(String(f.schema?.custom || ''))).map((f) => ({ value: fieldId(f), label: f.name })),
      };
    }),
    createTicket: exportOp(async ({ ticket } = {}) => {
      const target = targetIds(Array.isArray(ticket.fields) ? ticket.fields.map((x) => x.id) : undefined);
      const find = fieldLookup(null, ticket.project, ticket.issueType);
      const fields = await ticketFields(ticket, find);
      const props = ticket.marker ? [{ key: PROPERTY, value: { marker: ticket.marker } }] : null;
      let made;
      let propertyLater = false;
      try {
        made = await jiraFetch(jira, '/rest/api/2/issue', { method: 'POST', body: { fields, ...(props ? { properties: props } : {}) } });
      } catch (e) {
        if (!(props && refusesProperties(e))) { const r = await refusal(e, ticket.project, find); if (r) return r; throw e; }
        // a site that will not take properties in the create body: create, then set the property
        try { made = await jiraFetch(jira, '/rest/api/2/issue', { method: 'POST', body: { fields } }); }
        catch (e2) { const r = await refusal(e2, ticket.project, find); if (r) return r; throw e2; }
        propertyLater = true;
      }
      // Jira has made the issue: from here nothing throws (D10). A throw would keep the host's pending marker, and since the
      // issue then lacks the property findTicket would not match it, so Try again would make a second ticket.
      if (propertyLater) {
        try { await jiraFetch(jira, `/rest/api/2/issue/${enc(made.key)}/properties/${PROPERTY}`, { method: 'PUT', body: { marker: ticket.marker },
          timeoutMs: afterKey }); }
        catch (e) { log('warn', `${made.key}: could not store Worca's marker: ${e?.message || e}`); }
      }
      return { key: made.key, url: browse(made.key), fingerprint: await readFingerprint(made.key, target) };
    }),
    updateTicket: exportOp(async ({ key, ticket } = {}) => {
      const k = requireKey(key);
      const target = targetIds(Array.isArray(ticket.fields) ? ticket.fields.map((x) => x.id) : undefined);
      const find = fieldLookup(k, ticket.project, ticket.issueType);
      // Many sites refuse issuetype in an edit (Data Center: a type change is a Move; Cloud: often not on the edit screen), so it
      // is sent only when it changes. The same read finds a ticket that is gone.
      let now;
      try { now = await issue(k, ['issuetype']); }
      catch (e) { if (e.status === 404) return { gone: true }; throw e; }
      const { project, labels, ...fields } = await ticketFields(ticket, find);
      if (fields.issuetype && String(now?.fields?.issuetype?.id ?? '') === fields.issuetype.id) delete fields.issuetype;
      try {
        await jiraFetch(jira, `/rest/api/2/issue/${enc(k)}`, { method: 'PUT',
          body: { fields, update: { labels: labels.map((add) => ({ add })) } } });   // labels are added, never removed (D7)
      } catch (e) {
        if (e.status === 404) return { gone: true };
        const r = await refusal(e, project.key, find);
        if (r) return r;
        throw e;
      }
      // the edit is made: a failed read-back answers fingerprint null, never a failure (D10)
      return { key: k, url: browse(k), fingerprint: await readFingerprint(k, target) };
    }),
    commentTicket: exportOp(async ({ key, body } = {}) => {
      const k = requireKey(key);
      try { await jiraFetch(jira, `/rest/api/2/issue/${enc(k)}/comment`, { method: 'POST', body: { body: markdownToWiki(body) } }); }
      catch (e) { if (e.status === 404) return { gone: true }; throw e; }
      return { ok: true };
    }),
    ticketState: exportOp(async ({ key, fields } = {}) => {
      const k = requireKey(key);
      const target = targetIds(fields);
      try { return { exists: true, url: browse(k), fingerprint: fingerprintFields(target, (await issue(k, target.read))?.fields || {}) }; }
      catch (e) { if (e.status === 404) return { exists: false }; throw e; }
    }),
    findTicket: exportOp(async ({ project, label, marker } = {}) => {
      const jql = buildJql({ project, jql: `labels = ${jqlString(label)} ORDER BY created DESC` });
      const q = `jql=${enc(jql)}&fields=description,labels&maxResults=10`;
      const j = (await deployment()) === 'cloud'
        ? await jiraFetch(jira, `/rest/api/2/search/jql?${q}`) : await jiraFetch(jira, `/rest/api/2/search?${q}&startAt=0`);
      for (const i of (j?.issues || []).slice(0, 10)) {
        let prop = null;
        try { prop = await jiraFetch(jira, `/rest/api/2/issue/${enc(i.key)}/properties/${PROPERTY}`); }
        catch (e) { if (e.status !== 404) throw e; }
        if (!prop || prop.value?.marker !== marker) continue;
        // the fingerprint of the issue itself, as createTicket and ticketState read it: a search may answer the description
        // otherwise (Cloud), and a mismatch would show a false "edited in Jira" on the next Update
        const back = await readBack(i.key);
        return { key: i.key, url: browse(i.key), fingerprint: back.fingerprint, lastLine: lastLine(back.text ?? i.fields?.description),
          marker: prop.value.marker,
          labels: Array.isArray(i.fields?.labels) ? i.fields.labels : [] };
      }
      return null;
    }),
    // ---- A6.1: import (plans/requirements-a61-design.md §4, §5); read-only, each op through exportOp ----
    importOptions: exportOp(async () => ({ projects: (await projectList()).map((p) => ({ value: p.key, label: `${p.key}: ${p.name}` })) })),
    // Import-and-export links (plans/…-v2.md §3.1): the key in a pasted URL when it is on this connection's own site; offline, never throws
    linkKey: exportOp(async ({ url } = {}) => {
      try {
        const site = new URL(base);
        const u = new URL(String(url || '').trim());
        const root = site.pathname.replace(/\/+$/, '');
        if (u.origin !== site.origin || !(u.pathname === root || u.pathname.startsWith(`${root}/`))) return null;
        const key = pastedKey(u.href);
        return key ? { key } : null;
      } catch { return null; }
    }),
    searchTickets: exportOp(async ({ project, search, cursor, openOnly } = {}) => {
      // never the user's saved filter: the import searches the whole project; a key or link finds the ticket in any status
      const r = await searchIssues({ project, search, cursor, fields: IMPORT_SEARCH_FIELDS, max: IMPORT_PAGE, missing: notVisible, openOnly: openOnly === true });
      return { tickets: r.issues.map(ticketOf), ...(r.cursor ? { cursor: r.cursor } : {}) };
    }),
    importTicket: exportOp(async ({ key, criteriaField } = {}) => {
      const k = requireKey(key);
      // criteria come only from the field the export setup named (D6): no field is picked by its name
      const criteriaId = /^(?:customfield_\d+|environment)$/.test(String(criteriaField || '')) ? String(criteriaField) : null;
      let i;
      try { i = await issue(k, ['*all'], 'renderedFields,names,editmeta'); }
      catch (e) { if (await notVisible(e)) return { gone: true }; throw e; }
      const f = i.fields || {};
      const r = i.renderedFields || {};
      // the rendered HTML (the same on Cloud and Data Center) as Markdown; the raw wiki text as plain text when a site renders
      // nothing, through plainWiki so a mention's account id never leaves the connector (D8, D15)
      const description = r.description ? htmlToMarkdown(r.description) : plainWiki(f.description);
      // the criteria field's items; its unrendered value goes through plainWiki like the description (D8, D15)
      let criteria = null;
      if (criteriaId) {
        const items = listItems(r[criteriaId] ? htmlToMarkdown(r[criteriaId]) : plainWiki(f[criteriaId]));
        if (items.length) criteria = { field: { id: criteriaId, name: (i.names && i.names[criteriaId]) || criteriaId }, items };
      }
      // D6: the other fields a person could bring in: in the issue's editmeta order (every field in names order when editmeta is
      // empty) with a readable text, never the ones the preview shows or the criteria field; at most 30, each text cut at 4,000
      const names = i.names && typeof i.names === 'object' ? i.names : {};
      const editable = Object.keys(i.editmeta?.fields || {});
      const offered = [];
      for (const id of editable.length ? editable : Object.keys(names)) {
        if (SHOWN_FIELDS.has(id) || id === criteriaId) continue;
        const text = typeof r[id] === 'string' && r[id].trim() ? htmlToMarkdown(r[id]) : plainValue(f[id]);
        if (!text.trim()) continue;
        const cut = text.length > FIELD_TEXT_MAX;
        offered.push({ id, name: String(names[id] || i.editmeta?.fields?.[id]?.name || id), text: cut ? text.slice(0, FIELD_TEXT_MAX) : text, cut });
      }
      let raw = Array.isArray(f.comment?.comments) ? f.comment.comments : [];
      const total = Number.isFinite(Number(f.comment?.total)) ? Number(f.comment.total) : raw.length;
      // only a comment Jira rendered: one without (null or absent) falls back to its wiki text below
      const rendered = new Map((r.comment?.comments || []).filter((c) => c && c.body).map((c) => [String(c.id), c.body]));
      if (total > raw.length) {
        const page = await jiraFetch(jira, `/rest/api/2/issue/${enc(k)}/comment?orderBy=-created&maxResults=${IMPORT_COMMENTS}&expand=renderedBody`);
        raw = [...(Array.isArray(page?.comments) ? page.comments : [])].reverse();   // the newest 50, oldest first
        for (const c of raw) if (c.renderedBody) rendered.set(String(c.id), c.renderedBody);
      }
      const visible = raw.filter((c) => !c.visibility);   // a comment restricted to a group or role is never offered (D8)
      const comments = visible.slice(-IMPORT_COMMENTS).map((c) => ({ id: String(c.id), author: c.author?.displayName || 'Someone', authorKind: authorKind(c.author),
        created: c.created || null, body: rendered.has(String(c.id)) ? htmlToMarkdown(rendered.get(String(c.id))) : plainWiki(c.body) }));
      return {
        key: i.key, url: browse(i.key), title: f.summary || i.key, description, criteria, comments, commentsTotal: total,
        restrictedComments: raw.length - visible.length,
        attachments: (Array.isArray(f.attachment) ? f.attachment : []).map((a) => ({ id: String(a.id), name: String(a.filename || ''), mime: a.mimeType || '',
          bytes: Number(a.size) || 0, created: a.created || null })),
        meta: { project: f.project?.key || null, projectName: f.project?.name || null,
          type: f.issuetype ? { id: String(f.issuetype.id), name: f.issuetype.name } : null, status: f.status?.name || null,
          priority: f.priority ? { id: String(f.priority.id), name: f.priority.name } : null },
        fingerprint: fingerprintOf(f.description),   // as ticketState computes it, so A6's edited check holds (D11)
        fields: offered.slice(0, FIELDS_MAX), fieldsMore: Math.max(0, offered.length - FIELDS_MAX),
        knownFields: Object.keys(names).length ? Object.keys(names) : null,   // an answer with no names says nothing about which fields exist
      };
    }),
    downloadAttachment: exportOp(async ({ key, id, maxBytes, dest } = {}) => {
      const k = requireKey(key);
      if (typeof dest !== 'string' || !isAbsolute(dest)) throw Object.assign(new Error('dest must be an absolute path the host made'), { kind: 'plugin' });
      const max = Number(maxBytes) > 0 ? Number(maxBytes) : 25 * 1024 * 1024;
      let meta;
      try { meta = await issue(k, ['attachment']); }
      catch (e) { if (e.status === 404) return { gone: true }; if (e.status === 403) return { gone: true, forbidden: true }; throw e; }
      const a = (meta?.fields?.attachment || []).find((x) => String(x.id) === String(id));
      if (!a) return { gone: true };   // the attachment must belong to this ticket
      if (Number(a.size) > max) return { tooLarge: true, bytes: Number(a.size) };   // checked before any download
      const r = await jiraDownload(jira, a.content, { dest, maxBytes: max, allowHttpRedirect: deps.allowHttpRedirect === true });
      if (r.gone || r.tooLarge) return r;
      return { name: String(a.filename || ''), mime: a.mimeType || '', bytes: r.bytes };   // never the body in the frame
    }),
    // D14: which of a ticket's attachments Jira would let the host read, so the preview can say so before the import. The metadata
    // answers forbidden, gone or too large; then one ranged GET (jiraProbe) on the first 30; only an explicit 401/403/404 marks.
    attachmentAccess: exportOp(async ({ key, ids } = {}) => {
      requireKey(key);
      const list = [...new Set((Array.isArray(ids) ? ids : []).map(String))].slice(0, ACCESS_PROBED);
      const access = {};
      const check = async (id, probe) => {
        let meta;
        try { meta = await jiraFetch(jira, `/rest/api/2/attachment/${enc(id)}`, { timeoutMs: ACCESS_META_TIMEOUT_MS }); }
        catch (e) {
          if (e.status === 403) return { ok: false, reason: 'forbidden' };
          if (e.status === 404) return { ok: false, reason: 'gone' };
          if (e.kind === 'auth' || e.kind === 'rate-limit') throw e;
          return { ok: true };
        }
        if (Number(meta?.size) > DOWNLOAD_MAX_BYTES) return { ok: false, reason: 'tooLarge' };
        if (!probe) return { ok: true };
        try {
          const status = await jiraProbe(jira, meta?.content, { allowHttpRedirect: deps.allowHttpRedirect === true });
          if (status === 401 || status === 403) return { ok: false, reason: 'forbidden' };
          if (status === 404) return { ok: false, reason: 'gone' };
        } catch { /* a probe that fails says nothing about the file */ }
        return { ok: true };
      };
      let at = 0;
      const worker = async () => {
        while (at < list.length) {
          const n = at++;
          access[list[n]] = await check(list[n], n < ACCESS_PROBED);
        }
      };
      await Promise.all(Array.from({ length: Math.min(ACCESS_CONCURRENCY, list.length) }, worker));
      return { access: Object.fromEntries(list.map((id) => [id, access[id]])) };
    }),
    // The fields an export can fill: the text ones of an issue's editmeta, or of a project and type's create metadata with the
    // required ones besides. Never a fixed list of ids (I1); REST v2 on both deployments (D15).
    exportFields: async (args = {}) => {
      const { key, project, issueType } = args || {};
      const byKey = key !== undefined && key !== null && key !== '';
      const byType = !!project || !!issueType;
      if (byKey === byType || (byType && !(project && issueType))) {
        throw Object.assign(new Error('give either a ticket key or a project and an issue type'), { kind: 'plugin' });
      }
      if (byType) projectKeyOf(project);   // its own words pass unchanged: plainFailure would turn them into "no reason given"
      return exportFieldsOp(args);
    },
  };
}
