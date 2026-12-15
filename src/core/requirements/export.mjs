// src/core/requirements/export.mjs
// Export to a tracker (plans/requirements-a6-design.md): a feature's spec becomes a ticket in the team's tracker through the
// task-source contract's optional export ops (D3), never a tracker's own API. This module knows only "a source that can
// export"; each plugin maps the tool-neutral ticket (ticket.mjs) to its own format. Every call runs here, server-side,
// through callSource (D18): the browser never drives one, and no config value leaves the plugin.
import { randomBytes } from 'node:crypto';
import { callSource as shimCallSource } from '../plugin-shim.mjs';
import { DEFAULT_PROFILE } from '../plugin-config.mjs';
import { projectFilter, filterProjects, moveFor, describeMove } from '../ticket-updates.mjs';
import { actorLabel } from '../identity.mjs';
import { tx } from '../db.mjs';
import { RequirementsError } from './spec.mjs';
import {
  requireFeature, listTurns, listAttachments, usableBrief, appendTurn, getExportSetup, upsertExportSetup, setExportSetupDoneStatus, getExportLink,
  setPendingExport, saveExportLink, clearPendingExport, deleteExportLink, linkByTicket, latestMappingFor, getFeature, getJiraChoice,
} from './store.mjs';
import { mentions } from './attachments.mjs';
import { readiness } from './ready.mjs';
import { pendingRound } from './round.mjs';
import { isBusy } from './interview.mjs';
import { REASON_MAX } from './start.mjs';
import { reachReason, reachSentence } from '../source-reach.mjs';
import { isStarting, STARTING_MESSAGE, markExporting, unmarkExporting, isExporting, claimTicket, releaseTicket, ticketClaimedBy } from './starting.mjs';
import { trackersWith, defaultConnection, bindingsOf, sourceName, connectionLabel, sameConn, firstLine, heardMove, formatOf, rulesFor, _resetTrackerCaches } from './trackers.mjs';
import { buildTicket, specSections, composeFields, exportChanges, changeSummary, renderExportComment, renderUpdateComment, ticketHash, exportDate, exportTime,
  exportLabel, normalizeLabels } from './ticket.mjs';
import { resolveLink } from './ticket-link.mjs';
import { readExportFields, neededFields, validateExtra, fieldIndex, SUPPLIED } from './ticket-fields.mjs';
import { readChoice, rememberChoice, pruneChoice, pruneValues, choiceKeyFor, choiceProject } from './ticket-choices.mjs';
import { PROJECT_MAX, checkKey, projectOfKey, sameKey } from './ticket-key.mjs';
import { coveredRepos, isCovered, notCoveredError } from './covered-repos.mjs';

export { isExporting };
// D11's reach sentences live in src/core/source-reach.mjs (shared with Ticket updates); re-exported.
export { reachReason, reachSentence };

/** Every export op's time limit (D14): a create makes up to three tracker calls; exportOptions pages through projects. */
export const EXPORT_TIMEOUT_MS = 60_000;

/** The shim, or a test's stand-in (d.callSource). */
const callOf = (d) => (d && typeof d.callSource === 'function' ? d.callSource : shimCallSource);

// exportOptions' last doneStatus per connection (saveSetup stores it on the setup).
const lastDone = new Map();
/** The last failed create per feature, in memory: { marker, kind }. After a restart nothing is known (the search grace applies). */
const createFailures = new Map();
/** The field ids the tracker refused in a feature's last export, in memory: the person may fill them even when the fields read does
 *  not list them (a Jira validator can demand a field no screen read says). Cleared by a send that succeeds. */
const refusedIds = new Map();
/** Tests: forget every probe answer and failure (trackers.mjs), done status, failed create and refused field. */
export function _resetExportCaches() { _resetTrackerCaches(); lastDone.clear(); createFailures.clear(); refusedIds.clear(); }

/** D1, D3: the sources that can export. */
export const exportTrackers = (d = {}) => trackersWith('export', d);

// ---- the service: setup, preview, export, Forget the link, the feature's view ----

const MODES = Object.freeze(['create', 'update', 'comment']);
const ARCHIVED = 'this feature is archived; restore it first';
const WORKING = 'Worca is still working on this feature. Try again in a moment.';
export const ALREADY_EXPORTING = 'Worca is already exporting this feature.';
const STALE = 'The spec changed since the preview. Look at the preview again.';
/** How long a lost create's marker that the tracker's search does not find yet is kept (Jira Cloud's search lags a create
 *  by a few seconds): meanwhile an export answers BUSY instead of making a second ticket. */
export const PENDING_SEARCH_GRACE_MS = 120_000;
/** Failure kinds after which the tracker certainly made no ticket (it refused the request: the token, the rate limit, an op
 *  it does not have). After any other kind (a timeout, a protocol failure, a network failure that may have come after the
 *  request was sent, an error the tracker answered with) the outcome is unknown and the search grace applies. */
const CERTAIN_NO_TICKET = new Set(['auth', 'rate-limit', 'unimplemented']);
const text = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
/** A one-line field in the ticket (the Export anyway reason, a file name): its line breaks cannot make Markdown structure. */
const oneLine = (v) => String(v).replace(/\s+/g, ' ').trim();
const connOf = (x) => ({ plugin: x.plugin, sourceId: x.sourceId, profile: x.profile || null });
const connKey = (c) => `${c.plugin}/${c.sourceId}/${c.profile || ''}`;
const nowOf = (d) => (d && typeof d.now === 'function' ? d.now() : new Date());
const mintMarker = () => `rexp_${randomBytes(6).toString('hex')}`;
/** A ticket URL from the connector is a link only when it is http(s) (a javascript: or data: URL would be a live link). */
const webUrl = (u) => (typeof u === 'string' && /^\s*https?:\/\//i.test(u) ? u.trim() : null);
const options = (v) => (Array.isArray(v) ? v.filter((x) => x && x.value != null).map((x) => ({ value: String(x.value), label: String(x.label ?? x.value) })) : []);

/** One op through the connection, in EXPORT_TIMEOUT_MS; any failure is D11's sentence (TRACKER, 502). An op the connector
 *  no longer has (a cached "yes", then a downgrade) says so instead of "connector does not implement op …". */
async function trackerCall(d, name, conn, op, args) {
  try {
    return await callOf(d)({ plugin: conn.plugin, sourceId: conn.sourceId, profile: conn.profile || undefined, op, args, timeoutMs: EXPORT_TIMEOUT_MS });
  } catch (err) {
    const kind = (err && err.kind) || 'plugin';
    console.error(`requirements: export op ${op} via ${conn.plugin}/${conn.sourceId} failed (${kind}):`, firstLine(err));
    if (kind === 'unimplemented') throw new RequirementsError('TRACKER', `${name || 'The tracker'} cannot export any more.`, { kind: 'unimplemented' });
    throw new RequirementsError('TRACKER', reachSentence(name, { kind, message: err && err.message }), { kind });
  }
}
const goneError = (key, name) => new RequirementsError('CONFLICT', `${key} no longer exists in ${name}.`, { gone: true });
const editedError = (key, name) => new RequirementsError('CONFLICT', `${key} was edited in ${name} since your last export. Updating replaces its description.`,
  { edited: true });
/** A connector that answers a comment with { refused }: nothing was posted. */
const commentRefused = (name) => new RequirementsError('TRACKER', `${name} did not accept the comment.`);
/** Jira's refusal: its first sentence, and EVERY refused field with what the fields read know of it (kind, allowed values) so the person can fill each. */
function refusedError(seq, r, refusals, read) {
  const known = new Map([...((read && read.fields) || []), ...((read && read.settable) || []), ...((read && read.targets) || []), ...((read && read.required) || [])].map((x) => [x.id, x]));
  const list = Array.isArray(refusals) && refusals.length ? refusals : [{ id: (r && r.field) || null, name: (r && r.field) || null, message: (r && r.message) || '' }];
  const fields = list.map((x) => {
    const k = known.get(x.id);
    return { id: x.id, name: x.name, message: String(x.message || ''), ...(k && k.kind ? { kind: k.kind } : {}), ...(k && Array.isArray(k.allowed) ? { allowed: k.allowed } : {}),
      ...(k && k.multi === true ? { multi: true } : {}) };
  });
  refusedIds.set(seq, new Set(fields.map((x) => x.id).filter((id) => typeof id === 'string' && id)));
  return new RequirementsError('CONFLICT', String((r && r.message) || 'The tracker refused the ticket.'), { refused: true, field: (r && r.field) || null, fields });
}
const linkFixedError = () => new RequirementsError('CONFLICT', 'This feature already follows a ticket. Forget the link first to follow another.', { linkFixed: true });
const linkedToError = (key, other) => new RequirementsError('CONFLICT', `${key} is already followed by ${other.id}.`, { linkedTo: { id: other.id, title: other.title } });
const SETUP_FIRST = 'Set up the export first.';
/** The tracker's own name in a sentence: a short one a connector declares ("GitHub"), else the source's ("Jira"). */
const nameFor = (rules, name) => (rules && rules.shortName) || name;
/** D13: the connector said the token may not write. Never a config value: only the permission it names. */
function deniedError(name, rules, denied) {
  const permission = denied && typeof denied.permission === 'string' && denied.permission.trim() ? denied.permission.trim() : null;
  return new RequirementsError('FORBIDDEN', permission
    ? `${nameFor(rules, name)} refused the export: the token needs the “${permission}” permission.`
    : `${nameFor(rules, name)} refused the export: the token may not write there.`, { denied: true, permission });
}
const groups = (n) => n.toLocaleString('en-US');
/** D24: a text over the tracker's limit, as the sentence the person reads. `list` is a plan's tooLong entries. */
function tooLongError(name, rules, list) {
  const first = list[0];
  const limit = first.limit ? ` takes at most ${groups(first.limit)}` : ' does not take that many';
  const hint = first.id === '@comment' ? '' : ' Send fewer sections, or send some to a new comment.';
  return new RequirementsError('BAD_REQUEST', `The ${first.id === '@comment' ? 'comment' : 'description'} is ${groups(first.chars)} characters; ${nameFor(rules, name)}${limit}.${hint}`,
    { tooLong: list });
}
/** The connector says a text is too long that the host's own measure let through (the limit it knows is not Worca's): the same sentence,
 *  from what would have been sent. `id` is the text the connector refused: 'description' or '@comment'. */
function tooLongAnswer(plan, id) {
  const text = id === '@comment' ? plan.updateComment || plan.comment : plan.ticket.fields.find((x) => x.id === 'description').text;
  return [{ id, name: id === '@comment' ? 'Comment' : 'Description', chars: text.length, limit: plan.rules.maxText }];
}
const scopeOf = (x) => ({ type: x.scopeType, key: x.scopeKey });
/** I10: the repositories the scope covers, when the tracker is repository-scoped; null for one that is not (Jira covers all). */
async function coveredOf(scope, rules, d) {
  if (!rules || !rules.repoScoped) return null;
  return (await (typeof d.coveredRepos === 'function' ? d.coveredRepos : coveredRepos)(scopeOf(scope), d)).repos;
}
/** 400 notCovered for a repository the scope does not cover, on a repository-scoped tracker. */
async function assertCovered(scope, rules, repo, d) {
  const repos = await coveredOf(scope, rules, d);
  if (repos && !isCovered(repos, repo)) throw notCoveredError(repo, scopeOf(scope));
}
/** The key format of a listed tracker (formatOf's Jira default for a source that declares none). */
const DEFAULT_FORMAT = formatOf(null);
const formatOfSource = (t) => (t && t.importFormat && t.importFormat.re ? t.importFormat : DEFAULT_FORMAT);

/** D4: the names of the files the spec mentions: the feature's files, then its scope brief's documents, each name once. */
export function mentionedFiles(f) {
  const brief = usableBrief(f.scopeType, f.scopeKey);
  const rows = [...listAttachments('feature', f.seq), ...(brief ? listAttachments('brief', brief.id) : [])];
  const out = [];
  for (const r of rows) {
    if (!r || !r.name || out.some((n) => n.toLowerCase() === r.name.toLowerCase())) continue;
    if (mentions(f.spec, r.name).length) out.push(r.name);
  }
  return out;
}

/** The setup dialog's data (§6): no tracker call but the (cached) capability probe. */
export async function exportSetupView(scope, { memberKeys = [] } = {}, d = {}) {
  const trackers = await exportTrackers(d);
  return { setup: plainSetup(getExportSetup(scope.scopeType, scope.scopeKey)), trackers, defaultProfile: defaultConnection(scope, trackers, { memberKeys }) };
}

/** D1: the setup holds defaults only; a row's legacy `criteria` stays in the table (a seed, store.mjs) and never leaves the host. */
function plainSetup(setup) {
  if (!setup) return null;
  const { criteria: _legacy, ...rest } = setup;
  return rest;
}

/** The connection a request names, when it is one of a listed tracker's (else BAD_REQUEST); its tracker. */
async function trackerFor(body, d) {
  const conn = { plugin: text(body.plugin, 64), sourceId: text(body.sourceId, 64), profile: text(body.profile, 64) || null };
  const t = (await exportTrackers(d)).find((x) => x.plugin === conn.plugin && x.sourceId === conn.sourceId);
  if (!t || !t.profiles.some((p) => (p.id || null) === conn.profile)) throw new RequirementsError('BAD_REQUEST', 'Choose a connection from the list.');
  return { conn, t };
}

/** The setup's selects (D16), each loaded as the one before it changes. Caches doneStatus per connection and refreshes the
 *  setup's when it is the setup's own connection (D15). */
export async function exportOptions(scope, body = {}, d = {}) {
  const { conn, t } = await trackerFor(body, d);
  const project = text(body.project, PROJECT_MAX);
  const issueType = text(body.issueType, 100);
  if (issueType && !project) throw new RequirementsError('BAD_REQUEST', 'project is required');
  // a repository-scoped tracker lists only the repositories the scope covers (I10, D25: asked each time, never kept)
  const only = await coveredOf(scope, t.rules, d);
  if (only && project && !isCovered(only, project)) throw notCoveredError(project, scopeOf(scope));
  const r = (await trackerCall(d, t.name, conn, 'exportOptions', { ...(only ? { only } : {}), ...(project ? { project } : {}), ...(issueType ? { issueType } : {}) })) || {};
  const out = {
    projects: only ? options(r.projects).filter((x) => isCovered(only, x.value)) : options(r.projects),
    ...(project ? { issueTypes: options(r.issueTypes) } : {}),
    ...(project && issueType ? { priorities: options(r.priorities) } : {}),
    doneStatus: typeof r.doneStatus === 'string' && r.doneStatus.trim() ? r.doneStatus.trim() : null,
    ...(r.tooOld === true ? { tooOld: true } : {}),
  };
  lastDone.set(connKey(conn), out.doneStatus);
  const setup = getExportSetup(scope.scopeType, scope.scopeKey);
  // Ticket updates (D9): only the projects this connection works on; the setup's own project stays listed when it is this connection's
  const keep = !only && setup && sameConn(setup, conn) && setup.trackerProject ? [setup.trackerProject] : [];
  out.projects = filterProjects(out.projects, projectFilter(conn.plugin, conn.sourceId, conn.profile || DEFAULT_PROFILE), keep);
  if (setup && sameConn(setup, conn) && setup.doneStatus !== out.doneStatus) setExportSetupDoneStatus(scope.scopeType, scope.scopeKey, out.doneStatus);
  return out;
}

/** Save the setup (D2, D1): a listed connection, the tracker project and issue type with their names, labels (normalised, the
 *  fixed label is per export), an optional priority. Never a config value, and no criteria option: a client that still sends one is ignored. */
export async function saveSetup(scope, body = {}, { by = null } = {}, d = {}) {
  const { conn, t } = await trackerFor(body, d);
  const rules = t.rules;
  const project = text(body.project, PROJECT_MAX);
  const issueType = text(body.issueType, 100);
  if (!project) throw new RequirementsError('BAD_REQUEST', 'project is required');
  if (!issueType && !rules.issueTypeOptional) throw new RequirementsError('BAD_REQUEST', 'issueType is required');
  await assertCovered(scope, rules, project, d);
  const priority = rules.priority ? text(body.priority, 100) || null : null;
  const cur = getExportSetup(scope.scopeType, scope.scopeKey);
  const doneStatus = lastDone.has(connKey(conn)) ? lastDone.get(connKey(conn)) : (cur && sameConn(cur, conn) ? cur.doneStatus : null);
  return plainSetup(upsertExportSetup({ ...scope, ...conn, trackerProject: project, trackerProjectName: text(body.projectName, 200) || project, issueType,
    issueTypeName: text(body.issueTypeName, 200) || issueType, labels: rules.worcaLabel ? normalizeLabels(Array.isArray(body.labels) ? body.labels : ['worca']) : [],
    priority, priorityName: priority ? (text(body.priorityName, 200) || priority) : null, doneStatus }, { by }));
}

/** M1: no other feature follows this pasted ticket and none is about to: the stored links, then the tickets other exports hold. */
function checkNotFollowed(f, conn, key) {
  const other = linkByTicket({ ...conn, key });
  if (other && other.seq !== f.seq) throw linkedToError(key, other);
  const holder = ticketClaimedBy(conn, key);
  if (holder !== null && holder !== f.seq) throw linkedToError(key, getFeature(holder));
}

/** D10: the required-field kinds Worca shows an input for; an `other` field never blocks Send (I4). */
const SHOWN_KINDS = new Set(['list', 'text', 'number', 'date']);
const hasValue = (v) => !(v === undefined || v === null || v === '' || (Array.isArray(v) && !v.length));
const badRequest = (message, data) => new RequirementsError('BAD_REQUEST', message, data);

/** The fields of an issue or of a new one (readExportFields: it never throws, a failed read is `readFailed`), with what a key's read says of
 *  its own issue (projectKey, issueType): readExportFields drops them, so the connector's answer is seen as it passes. */
async function readFields(d, conn, target) {
  let raw = null;
  const read = await readExportFields({ ...d, callSource: async (o) => { raw = await callOf(d)(o); return raw; } }, conn, target);
  const own = (v) => (raw && typeof raw[v] === 'string' && raw[v].trim() ? raw[v].trim() : null);
  return { ...read, settable: read.settable || [], projectKey: (raw && raw.projectKey) || null, issueType: raw && raw.issueType != null ? String(raw.issueType) : null,
    projectName: own('projectName'), issueTypeName: own('issueTypeName') };
}

/** D12a: an emptied picker, sent as an explicit clear: null for a single field, [] for a multi field. */
const isClear = (v) => v === null || (Array.isArray(v) && v.length === 0);

/** What the person's own values send, as the preview lists it: a field's name (as the read knows it) and its value as text. */
function extraSends(extra, read) {
  const known = fieldIndex(read);
  return Object.entries(extra).map(([id, value]) => {
    const f = known.get(id);
    if (isClear(value)) return { id, name: (f && f.name) || read.names[id] || id, text: 'None', cleared: true };
    const labelOf = (x) => { const a = f && Array.isArray(f.allowed) ? f.allowed.find((y) => (y && typeof y === 'object' ? y.value : y) === x) : null; return a && typeof a === 'object' && a.label ? a.label : String(x); };
    return { id, name: (f && f.name) || read.names[id] || id, text: (Array.isArray(value) ? value : [value]).map(labelOf).join(', ') };
  });
}

/** The sections a mapping names, as { sectionKey: fieldId }: a key the spec has no section for is dropped, and so is Description (the default). */
function cleanMapping(v, sections) {
  if (v === undefined || v === null) return {};
  if (typeof v !== 'object' || Array.isArray(v)) throw badRequest('mapping must give a field id for each section');
  const keys = new Set(sections.map((s) => s.key));
  const out = {};
  for (const [key, id] of Object.entries(v)) {
    if (typeof id !== 'string') throw badRequest('mapping must give a field id for each section');
    if (keys.has(key) && id.trim() && id.trim() !== 'description') out[key] = id.trim();
  }
  return out;
}

/** The values the person gave for required or refused fields, as { fieldId: text | number | [text] }; an empty value is no value.
 *  Never a field Worca fills itself (its supplied ones, and the priority when one is chosen): a value there would replace what the
 *  preview shows, the footer a lost create is found by included. Nor a field a section is mapped to: the value would replace the section. */
function cleanExtra(v, priority = null, mapped = [], { clearable = new Set(), readFailed = false } = {}) {
  if (v === undefined || v === null) return {};
  if (typeof v !== 'object' || Array.isArray(v)) throw badRequest('extra must give a value for each field id');
  const out = {};
  for (const [id, x] of Object.entries(v)) {
    if (SUPPLIED.has(id) || (id === 'priority' && priority) || mapped.includes(id)) throw badRequest(`Worca fills “${id}” itself, so it cannot be given a value of its own.`, { filled: id });
    // D12a: an emptied picker of a field that has a value is a clear; a read that failed knows no field, so it drops every one (m2)
    if (isClear(x)) {
      if (readFailed) continue;
      if (clearable.has(id)) { out[id] = x; continue; }
      if (x === null) throw badRequest('extra must give each field a text, a number or a list of texts');
      continue;
    }
    const ok = typeof x === 'string' || (typeof x === 'number' && Number.isFinite(x)) || (Array.isArray(x) && x.every((y) => typeof y === 'string'));
    if (!ok) throw badRequest('extra must give each field a text, a number or a list of texts');
    if (hasValue(x)) out[id] = x;
  }
  return out;
}

/** I3: every `extra` id must be a field the fresh read has (its text targets, its required fields, its settable fields and the other fields of
 *  the screen) or one the tracker's last refusal named, and a list value one of its allowed values (a several-value list for a multi list
 *  only); otherwise the person's field set is stale (409). A clear skips the allowed values, but its shape must fit the field: null for a
 *  single field, [] for a multi one. `name` is the tracker's, for the sentence. */
function checkExtra(extra, read, refused = new Set(), clears = new Set(), name = 'Jira') {
  const byId = fieldIndex(read);
  const bad = [];
  for (const [id, value] of Object.entries(extra)) {
    const f = byId.get(id);
    if (clears.has(id)) { if (!f || (value === null) === (f.multi === true)) bad.push(id); continue; }
    if (!f && refused.has(id)) continue;
    if (Array.isArray(value) && !(f && f.kind === 'list' && f.multi === true)) { bad.push(id); continue; }
    for (const one of Array.isArray(value) ? value : [value]) {
      if (!validateExtra({ [id]: one }, read.required, read.targets, [...read.fields, ...read.settable]).ok) { bad.push(id); break; }
    }
  }
  if (bad.length) throw new RequirementsError('CONFLICT', `A field of the ticket changed in ${name}. Look at the preview again.`, { stale: true, fields: bad });
}

/** D12: a pasted link as the connection and key that own it. The server asks the connections itself (resolveLink): the client's key is never used. */
async function followLink(raw, d, scope) {
  if (typeof raw !== 'object' || Array.isArray(raw)) throw badRequest('link must be an object');
  const url = text(raw.url, 2000);
  if (!url) throw badRequest('link.url is required');
  const connection = raw.plugin || raw.sourceId ? (await trackerFor(raw, d)).conn : undefined;
  const r = await resolveLink({ url, purpose: 'export', connection, scope: scopeOf(scope) }, d);
  if (r.ambiguous) throw badRequest('Choose which connection that link belongs to.', { ambiguous: true, choices: r.choices });
  return r;
}

/** A create's connection, project and issue type: the body's, else the setup's (the setup's project and type only on the setup's own
 *  connection). "Set up the export first" only when neither gives them (D2). A tracker whose issue type is optional takes a type the body
 *  names, '' ("no type") included, even when the setup has one (M2). A repository-scoped tracker's project must be one the scope covers. */
async function createTarget(body, setup, d, scope) {
  let conn = setup ? connOf(setup) : null;
  if (body.connection !== undefined && body.connection !== null) {
    if (typeof body.connection !== 'object' || Array.isArray(body.connection)) throw badRequest('connection must be an object');
    conn = (await trackerFor(body.connection, d)).conn;
  }
  const rules = await rulesFor(conn, d);
  const own = !!setup && !!conn && sameConn(setup, conn) ? setup : null;
  const project = text(body.project, PROJECT_MAX) || (own ? own.trackerProject : '');
  const sameProject = !!own && (rules.repoScoped ? project.toLowerCase() === own.trackerProject.toLowerCase() : project === own.trackerProject);
  const issueType = rules.issueTypeOptional && 'issueType' in body ? text(body.issueType, 100) : text(body.issueType, 100) || (sameProject ? own.issueType : '');
  if (!conn || !project || (!issueType && !rules.issueTypeOptional)) throw new RequirementsError('CONFLICT', SETUP_FIRST);
  await assertCovered(scope, rules, project, d);
  return { conn, project, issueType, sameProject, setup: own, rules,
    projectName: text(body.projectName, 200) || (sameProject ? own.trackerProjectName : '') || project,
    issueTypeName: text(body.issueTypeName, 200) || (sameProject && issueType === own.issueType ? own.issueTypeName : '') || issueType };
}

/** A text over the tracker's limit as a plan lists it ({ id, name, chars, limit }), or null. */
const measure = (rules, id, name, text) => (rules.maxText && text && text.length > rules.maxText ? { id, name, chars: text.length, limit: rules.maxText } : null);

/** Everything a preview and an export share (D5–D8): the mode against the link, the target, readiness with a reason, the connection,
 *  the fields the tracker has (one read per request, kept in `memo`), and the ticket or comment with its hash. The only tracker calls are
 *  the link's resolution and the fields read. */
async function planExport(f, body = {}, { target = { ok: false }, now = new Date(), d = {}, memo = {} } = {}) {
  const mode = body.mode;
  if (mode === 'new') throw badRequest('mode "new" is gone: a feature keeps its first ticket');
  if (!MODES.includes(mode)) throw badRequest('mode must be create, update or comment');
  const row = getExportLink(f.seq);
  const stored = row && row.key ? row : null;
  const wantsLink = mode === 'update' && body.link !== undefined && body.link !== null;
  if (mode === 'create' && stored) throw new RequirementsError('CONFLICT', 'This feature has a ticket already. Export it again instead.');
  if (mode !== 'create' && !stored && !wantsLink) throw new RequirementsError('CONFLICT', 'This feature has no ticket yet.');
  const setup = getExportSetup(f.scopeType, f.scopeKey);
  const made = mode === 'create' ? await createTarget(body, setup, d, f) : null;
  const turns = listTurns(f.seq);
  const pending = f.status === 'your_turn' ? pendingRound(turns) : null;
  const r = readiness({ ...f, pending }, { turns, target, files: listAttachments('feature', f.seq) });
  const failing = r.checks.filter((c) => !c.ok).map((c) => c.key);
  const why = typeof body.reason === 'string' ? oneLine(body.reason) : '';
  if (failing.length) {
    if (!why) throw new RequirementsError('NOT_READY', 'This feature is not Ready. Give a reason to export it anyway.', { failing });
    if (why.length > REASON_MAX) throw new RequirementsError('BAD_REQUEST', `the reason must be at most ${REASON_MAX} characters`);
  }
  const reason = failing.length ? why : null;
  let link = stored;
  let followed = null;
  if (wantsLink) {
    // D12, A-6: the link is resolved again here, at the preview and at the send; a feature keeps its first link
    memo.followed ??= await followLink(body.link, d, f);
    if (stored) {
      if (!sameConn(stored, memo.followed.connection) || !sameKey(stored.key, memo.followed.key)) throw linkFixedError();
    } else {
      checkNotFollowed(f, memo.followed.connection, memo.followed.key);
      followed = memo.followed;
    }
  }
  // an existing link keeps its own connection (R-jira-12); a pasted link, the one that owns it; a create, the body's or the setup's
  const conn = made ? made.conn : followed ? connOf(followed.connection) : connOf(link);
  const name = sourceName(conn);
  const rules = made ? made.rules : await rulesFor(conn, d);
  // the title is the new issue's own, where the tracker lets it be edited (D10); an update never changes it
  const editableTitle = mode === 'create' && rules.editableTitle;
  if (body.title != null && !editableTitle) throw badRequest('title cannot be changed for this tracker');
  if (mode === 'comment') {
    // a ticket linked from another connection or project has no spec copy: a comment would list the whole spec as added
    if (!link.spec) throw new RequirementsError('CONFLICT', `Update ${link.key} once to give Worca a starting point for comments.`);
    const changes = exportChanges(link.spec, f.spec);
    if (!changes.length) throw new RequirementsError('CONFLICT', 'Nothing changed since the last export.');
    const comment = renderExportComment(f, changes, { since: exportDate(link.exportedAt, { year: false }), reason,
      after: sinceImport(link) ? 'import' : 'export' });
    const tooLong = [measure(rules, '@comment', 'Comment', comment)].filter(Boolean);
    // the hash covers the connection too: a setup moved to another site between preview and send is a stale preview
    return { mode, link, setup, conn, name, rules, reason, changes, comment, updateComment: null, ticket: null, sent: null, fields: null, sends: [], missing: [], tooLong,
      read: null, made, pasted: false, mapping: {}, extra: {}, previewHash: ticketHash({ mode, conn: connKey(conn), key: link.key, comment, tooLong }) };
  }
  if (mode === 'create' && body.mapping && typeof body.mapping === 'object' && Object.values(body.mapping).includes('@comment')) {
    throw badRequest('On a new issue every section goes to the description.');
  }
  memo.read ??= await readFields(d, conn, made ? { project: made.project, issueType: made.issueType } : { key: link ? link.key : followed.key });
  const read = memo.read;
  if (followed) {
    // no stored link and no fields last sent: the issue's own project and type are what the update keeps. Only the tracker saying the
    // issue is not there is "not found"; a read that failed any other way (I4) sends the whole spec in Description and leaves the type alone
    if (read.gone) throw new RequirementsError('CONFLICT', `${followed.key} was not found in ${name}, or this connection cannot see it.`, { gone: true });
    link = { ...conn, trackerProject: read.projectKey || projectOfKey(followed.key), key: followed.key, url: webUrl(followed.url), createdAt: null, exportedAt: null,
      spec: null, fields: null, fingerprint: null, origin: 'export', pasted: true };
  }
  const fromSetup = setup ? { projectName: setup.trackerProjectName, issueType: setup.issueType, issueTypeName: setup.issueTypeName, labels: setup.labels,
    priority: setup.priority, priorityName: setup.priorityName } : {};
  // A6.1 D11: an imported ticket keeps its own issue type and priority, so a Bug stays a Bug
  const setupRules = mode === 'update' && !followed && link.origin !== 'import' && setup && sameConn(setup, link) && setup.trackerProject === link.trackerProject;
  let base;
  if (made) {
    base = { project: made.project, projectName: made.projectName, issueType: made.issueType, issueTypeName: made.issueTypeName, labels: setup ? setup.labels : ['worca'],
      priority: made.sameProject ? made.setup.priority : null, priorityName: made.sameProject ? made.setup.priorityName : null };
  } else if (followed) {
    base = { project: link.trackerProject, projectName: read.projectName || link.trackerProject, issueType: read.issueType || '',
      issueTypeName: read.issueTypeName || read.issueType || 'Not changed', labels: setup ? setup.labels : ['worca'], priority: null, priorityName: null };
  } else {
    // update: the fields last sent (D7), except that a setup on the link's connection and tracker project gives the issue type and
    // the priority, so Change the export setup can fix a refused update; the preview may change issue type, labels, priority (D6)
    base = { ...fromSetup, ...(link.fields || {}), project: link.trackerProject,
      ...(setupRules ? { issueType: setup.issueType, issueTypeName: setup.issueTypeName, priority: setup.priority, priorityName: setup.priorityName } : {}) };
  }
  const issueType = made ? made.issueType : (text(body.issueType, 100) || base.issueType);
  const issueTypeName = made ? made.issueTypeName : text(body.issueType, 100) ? (text(body.issueTypeName, 200) || issueType) : (base.issueTypeName || issueType);
  // a tracker without priorities has none: a value in the body or the setup is ignored (m7)
  const priority = !rules.priority ? null : body.priority === undefined ? (base.priority || null) : (text(body.priority, 100) || null);
  const priorityName = !priority ? null : body.priority === undefined ? (base.priorityName || priority) : (text(body.priorityName, 200) || priority);
  const files = mentionedFiles(f).map(oneLine);
  const ownKey = mode === 'update' ? link.key : null;
  const exportedOn = exportDate(now.toISOString());
  const title = editableTitle ? text(body.title ?? f.title, 256) : f.title;
  const built = buildTicket(f, { project: base.project, issueType, labels: Array.isArray(body.labels) ? body.labels : (base.labels || []), priority,
    reason, exportedOn, mentionedFiles: files, ownKey, fixedLabel: rules.worcaLabel, title });
  // the sections go where the person mapped them; a read that failed (I4) gives no mapping and no check: the whole spec goes to Description
  const usable = !read.readFailed;
  const sections = specSections(f.spec, { mentionedFiles: files, ownKey });
  const pseudo = ['@comment', '@skip'].filter((id) => rules.sectionTargets.includes(id.slice(1)) && (mode !== 'create' || id === '@skip'));
  const mapping = usable ? cleanMapping(body.mapping, sections) : {};
  // a read that failed knows no field, so then only the fields the tracker's last refusal named are kept (a refused field the read does not
  // list can be filled all the same: R-jira-17); any other value is dropped
  const refused = refusedIds.get(f.seq) || new Set();
  // a field that has a value can be emptied on an issue that exists (D12a); a new issue has nothing to clear
  const clearable = usable && !made ? new Set(read.settable.filter((x) => hasValue(x.current)).map((x) => x.id)) : new Set();
  const asked = cleanExtra(body.extra, priority, Object.values(mapping), { clearable, readFailed: !usable });
  const clears = new Set(Object.entries(asked).filter(([, v]) => isClear(v)).map(([id]) => id));
  if (usable) checkExtra(asked, read, refused, clears, nameFor(rules, name));
  const extra = usable ? asked : Object.fromEntries(Object.entries(asked).filter(([id]) => refused.has(id)));
  const described = read.targets.find((t) => t.id === 'description');
  const composedAll = Object.keys(mapping).length
    ? composeFields({ sections, mapping, targets: read.targets, lead: reason ? `Exported before Ready: ${reason}`: null,
      footer: `From Worca ${f.id} · exported ${exportedOn}`, pseudo })
    : null;
  const composed = composedAll ? composedAll.fields
    : [{ id: 'description', name: (described && described.name) || 'Description', kind: 'text', text: built.description }];
  // D6: one new comment on an update, only for a tracker that offers it: the sections given to it, then what changed since the last export
  const updateComment = mode === 'update' && rules.sectionTargets.includes('comment')
    ? renderUpdateComment(f, { commentSections: composedAll ? composedAll.commentSections : null, changes: link.spec ? exportChanges(link.spec, f.spec) : [],
      since: exportDate(link.exportedAt, { year: false }), after: sinceImport(link) ? 'import' : 'export', reason })
    : null;
  const ticket = { ...built, fields: composed.map(({ id, kind, text: value }) => ({ id, kind, text: value })), ...(Object.keys(extra).length ? { extra } : {}) };
  const tooLong = [measure(rules, 'description', 'Description', composed.find((x) => x.id === 'description').text),
    measure(rules, '@comment', 'Comment', updateComment)].filter(Boolean);
  // Jira needs these (D10): the required fields neither Worca nor the mapping fills; an `other` kind is shown, never required to Send
  const missing = [...(editableTitle && !title ? ['title'] : []),
    ...(made && usable ? neededFields(read.required, mapping, priority ? ['priority'] : []).filter((x) => SHOWN_KINDS.has(x.kind) && !hasValue(extra[x.id])).map((x) => x.id) : [])];
  const fixed = rules.worcaLabel ? exportLabel(f) : null;
  const sent = { projectName: base.projectName || base.project, issueType, issueTypeName, labels: ticket.labels.filter((l) => l !== fixed), priority,
    priorityName, targets: composed.map((x) => x.id), mapping };
  const fields = {
    conn, connection: connectionLabel(conn), project: { value: base.project, label: sent.projectName }, issueType: { value: issueType, label: issueTypeName },
    labels: ticket.labels, fixedLabel: fixed, priority: priority ? { value: priority, label: priorityName } : null, summary: f.title, title: built.title,
  };
  return { mode, link, setup, conn, name, rules, reason, changes: link && !followed ? exportChanges(link.spec, f.spec) : [], comment: updateComment, updateComment, ticket, sent, fields,
    sends: [...composed.map(({ id, name: label, text: value }) => ({ id, name: label, text: value })), ...extraSends(extra, read),
      ...(updateComment ? [{ id: '@comment', name: 'New comment', text: updateComment }] : [])], missing, tooLong, read, made, pasted: !!followed, mapping, extra,
    previewHash: ticketHash({ mode, conn: connKey(conn), key: link ? link.key : null, ticket, updateComment, tooLong }) };
}

/** The plan an export sends: the preview's, which its hash names. The ticket's export date is the preview's, today's or,
 *  for a preview made before midnight and sent after it, yesterday's; anything else is a stale preview. */
async function sentPlan(f, body, { target, now, d }) {
  const memo = {};
  const plan = await planExport(f, body, { target, now, d, memo });
  const hash = typeof body.previewHash === 'string' ? body.previewHash : null;
  if (hash && hash === plan.previewHash) return plan;
  if (hash && plan.ticket) {
    const eve = new Date(now.getTime());
    eve.setDate(eve.getDate() - 1);
    const before = await planExport(f, body, { target, now: eve, d, memo });
    if (hash === before.previewHash) return before;
  }
  throw new RequirementsError('CONFLICT', STALE, { stale: true });
}

/** ticketState's arguments: the key, and the fields the last send wrote, so the edited check reads what was sent (a link with none reads the description). */
const stateArgs = (link) => ({ key: link.key, ...(link.fields && Array.isArray(link.fields.targets) ? { fields: link.fields.targets } : {}) });

/** A6.1 D11: an imported link that no export has touched since. */
const sinceImport = (l) => !!l && l.origin === 'import' && !!l.createdAt && l.exportedAt === l.createdAt;
const linkDates = (l) => ({ key: l.key, madeOn: exportDate(l.createdAt, { year: false }), lastOn: exportDate(l.exportedAt, { year: false }),
  origin: l.origin || 'export', importedOn: l.origin === 'import' ? exportDate(l.createdAt, { year: false }) : null, sinceImport: sinceImport(l) });

/** A History card line (board 28): an export turn as it is; A6.1's `import` turn as the action `imported`, with whether it made the
 *  link (`linked`) or which feature follows the ticket (`linkedTo`). 'local' (a single-user install) names nobody, as board 28. */
function historyEntry(t) {
  const p = t.payload;
  return { action: t.kind === 'import' ? 'imported' : p.action, tracker: p.tracker || null, key: p.key || null, url: webUrl(p.url), reason: p.reason || null,
    ...(t.kind === 'import' ? { linked: p.linked !== false, linkedTo: p.linkedTo || null } : {}), when: exportTime(p.at || t.at), by: actorLabel(t.by) || null };
}

/** POST …/export/preview (D6, D7, D9): the ticket or the comment exactly as it would be sent, its hash, what changed, what goes to
 *  each Jira field (`sends`), the required fields still without a value (`missing`), and for a ticket the tracker's answer on it
 *  (edited, gone). No lock. */
export async function previewExport(seq, body = {}, { target } = {}, d = {}) {
  const f = requireFeature(seq);
  if (f.status === 'archived') throw new RequirementsError('CONFLICT', ARCHIVED);
  const plan = await planExport(f, body, { target, now: nowOf(d), d });
  let state = { edited: false, gone: false };
  if (plan.mode === 'update' || plan.mode === 'comment') {
    const s = await trackerCall(d, plan.name, plan.conn, 'ticketState', stateArgs(plan.link));
    state = s && s.exists === false ? { edited: false, gone: true }
      : { gone: false, edited: !!(s && s.fingerprint && plan.link.fingerprint && s.fingerprint !== plan.link.fingerprint) };
  }
  return { mode: plan.mode, tracker: plan.name, rules: plan.rules, key: plan.link ? plan.link.key : null, ticket: plan.ticket, comment: plan.comment,
    previewHash: plan.previewHash, changes: changeSummary(plan.changes), fields: plan.fields, sends: plan.sends, missing: plan.missing, tooLong: plan.tooLong,
    link: plan.link && !plan.pasted ? linkDates(plan.link) : null, ...state };
}

/** I7: the mapping this export used, and the values it gave the settable fields (never a clear), remembered for its connection and project
 *  (and issue type for a new Jira ticket); written after the send succeeded, best-effort (rememberChoice never throws). A read that failed
 *  sent no mapping, so there is nothing to remember. Jira has no settable field, so its choice stays `{ map }`. */
function rememberMapping(f, plan, body, by, d) {
  if (body.remember !== true || !plan.read || plan.read.readFailed) return;
  const kind = plan.made ? 'new' : 'existing';
  const key = choiceKeyFor(kind, { scope: { scopeType: f.scopeType, scopeKey: f.scopeKey }, conn: plan.conn,
    project: plan.made ? plan.made.project : plan.link.trackerProject, issueType: plan.made ? plan.made.issueType : undefined }, plan.rules);
  const settableIds = new Set(plan.read.settable.map((x) => x.id));
  const values = Object.fromEntries(Object.entries(plan.extra).filter(([id, v]) => settableIds.has(id) && !isClear(v)));
  rememberChoice(kind, key, { map: plan.mapping, ...(Object.keys(values).length ? { values } : {}) }, by, typeof d.putJiraChoice === 'function' ? d.putJiraChoice : undefined);
}

/**
 * POST …/export (D6, D7, D9–D14). One export per feature at a time, taken before the first await; refused while a round or
 * look runs, while a start is in flight, and on an archived feature. The ticket or comment is rebuilt, its fields read again
 * and any pasted link resolved again (I3); it must match the preview's hash, and a required field with no value is a 400 before
 * anything is sent. A pending marker from an earlier create is looked for first: a ticket with the label, the marker and this
 * feature's footer is linked (an `export` turn `linked`) and the export goes on as an update of it. A create records its
 * marker before the call; any thrown failure keeps it (a lost answer), a refusal clears it. Nothing else is written on a
 * failure; a success writes the link and the turn in one transaction.
 */
export async function runExport(seq, body = {}, { by = null, target } = {}, d = {}) {
  const f = requireFeature(seq);
  if (f.status === 'archived') throw new RequirementsError('CONFLICT', ARCHIVED);
  if (isExporting(f.seq)) throw new RequirementsError('BUSY', ALREADY_EXPORTING);
  if (isBusy(f.seq)) throw new RequirementsError('BUSY', WORKING);
  if (isStarting(f.seq)) throw new RequirementsError('BUSY', STARTING_MESSAGE);
  markExporting(f.seq);
  let held = null;
  try {
    const now = nowOf(d);
    const plan = await sentPlan(f, body, { target, now, d });
    if (plan.pasted) {
      // M1: from the last check of the link to the stored one, the ticket is this feature's alone: another export or an import of it is refused
      checkNotFollowed(f, plan.conn, plan.link.key);
      claimTicket(plan.conn, plan.link.key, f.seq);
      held = { conn: plan.conn, key: plan.link.key };
    }
    if (plan.missing.length) {
      const names = plan.missing.map((id) => `“${id === 'title' ? 'Title' : (plan.read.required.find((x) => x.id === id) || {}).name || id}”`).join(', ');
      throw new RequirementsError('BAD_REQUEST', `${nameFor(plan.rules, plan.name)} needs a value for ${names}.`, { missing: plan.missing });
    }
    // D24, I1: a text over the tracker's limit is refused whole, before any write and before a lost create is linked
    if (plan.tooLong.length) throw tooLongError(plan.name, plan.rules, plan.tooLong);
    const label = exportLabel(f);
    const at = now.toISOString();
    const turn = (action, key, url, more = {}) => appendTurn(f.seq, { kind: 'export',
      payload: { action, tracker: plan.name, key, url: url || null, at, ...(plan.reason ? { reason: plan.reason } : {}), ...more } }, { by });
    /** The settable ids the connector says it did not apply (s1), as { id, name } for the person. */
    const unapplied = (r) => {
      const ids = r && Array.isArray(r.notApplied) ? r.notApplied.filter((id) => typeof id === 'string') : [];
      const known = plan.read ? fieldIndex(plan.read) : new Map();
      return ids.map((id) => ({ id, name: (known.get(id) || {}).name || (plan.read && plan.read.names[id]) || id }));
    };
    let link = plan.link;
    let mode = plan.mode;
    let found = false;
    const row = getExportLink(f.seq);
    if (row && row.pendingMarker) {
      // D10: a first export's row holds its own connection; a pending marker on a ticket's row (made before a feature kept its first
      // ticket) was made through the setup's. (Accepted gap: a create whose answer was lost, then a setup changed to another
      // connection, is looked for through the new one; no match there means the marker goes and a ticket is made.)
      const where = row.key && plan.setup ? { conn: connOf(plan.setup), project: plan.setup.trackerProject } : { conn: connOf(row), project: row.trackerProject };
      const hit = await trackerCall(d, plan.name, where.conn, 'findTicket', { project: where.project, label, marker: row.pendingMarker });
      // a tracker with no fixed label (D9) is found by its marker and footer alone
      const labelled = !(sameConn(where.conn, plan.conn) ? plan.rules : await rulesFor(where.conn, d)).worcaLabel || (Array.isArray(hit && hit.labels) && hit.labels.includes(label));
      if (hit && typeof hit.key === 'string' && hit.key && hit.marker === row.pendingMarker && labelled
        && String(hit.lastLine || '').startsWith(`From Worca ${f.id} ·`)) {
        const madeAt = row.pendingAt || at;
        // The found ticket is linked, but nothing is sent to it unless the preview named it: a first export's lost ticket
        // made through another connection or tracker project than this create's (the target changed since), or a lost
        // ticket found while the preview was an update of, or a comment on, another ticket, is a stale preview.
        const elsewhere = !row.key && !(plan.made && sameConn(plan.made.conn, row) && plan.made.project === row.trackerProject);
        const notPreviewed = elsewhere || ((mode === 'update' || mode === 'comment') && hit.key !== plan.link.key);
        tx(() => {
          saveExportLink(f.seq, { ...where.conn, trackerProject: where.project, key: hit.key, url: webUrl(hit.url), createdAt: madeAt, exportedAt: madeAt,
            spec: row.key ? row.spec : null, fields: row.key ? row.fields : (elsewhere ? null : plan.sent), fingerprint: hit.fingerprint || null }, { by });
          turn('linked', hit.key, webUrl(hit.url));
        });
        if (notPreviewed) throw new RequirementsError('CONFLICT', STALE, { stale: true, linked: hit.key });
        link = getExportLink(f.seq);
        found = true;
        if (mode === 'create') mode = 'update';
      } else {
        // Nothing found yet while the marker is young: the tracker's search may lag the create, so the marker stays and
        // nothing is made; past the grace, a ticket that fails the checks, or a create this process saw the tracker refuse
        // (a CERTAIN_NO_TICKET kind for this very marker) is a definite no
        const age = now.getTime() - Date.parse(row.pendingAt || '');
        const failure = createFailures.get(f.seq);
        const certain = !!failure && failure.marker === row.pendingMarker && CERTAIN_NO_TICKET.has(failure.kind);
        if (!(hit && hit.key) && !certain && age >= 0 && age < PENDING_SEARCH_GRACE_MS) {
          throw new RequirementsError('BUSY', `Worca is still checking whether ${plan.name} made the ticket. Try again in a moment.`);
        }
        clearPendingExport(f.seq);
      }
    }
    if (mode === 'create') {
      const { conn, project } = plan.made;
      const marker = mintMarker();
      setPendingExport(f.seq, { ...conn, trackerProject: project, marker }, { by });
      createFailures.delete(f.seq);
      let r;
      try {
        r = await trackerCall(d, plan.name, conn, 'createTicket', { ticket: { ...plan.ticket, marker } });   // a throw keeps the marker
      } catch (err) {
        createFailures.set(f.seq, { marker, kind: (err && err.data && err.data.kind) || 'plugin' });
        throw err;
      }
      if (r && r.refused) { clearPendingExport(f.seq); throw refusedError(f.seq, r.refused, r.refusals, plan.read); }
      if (r && r.denied) { clearPendingExport(f.seq); throw deniedError(plan.name, plan.rules, r.denied); }
      if (r && r.tooLong) { clearPendingExport(f.seq); throw tooLongError(plan.name, plan.rules, tooLongAnswer(plan, 'description')); }
      if (!r || typeof r.key !== 'string' || !r.key) {
        createFailures.set(f.seq, { marker, kind: 'protocol' });
        throw new RequirementsError('TRACKER', reachSentence(plan.name, { message: 'it did not name the ticket it made' }), { kind: 'protocol' });
      }
      const notApplied = unapplied(r);
      tx(() => {
        saveExportLink(f.seq, { ...conn, trackerProject: project, key: r.key, url: webUrl(r.url), createdAt: at, exportedAt: at,
          spec: f.spec, fields: plan.sent, fingerprint: r.fingerprint || null }, { by });
        turn('created', r.key, webUrl(r.url), notApplied.length ? { notApplied } : {});
      });
      refusedIds.delete(f.seq);
      rememberMapping(f, plan, body, by, d);
      return { action: 'created', key: r.key, url: webUrl(r.url), ...(notApplied.length ? { notApplied } : {}) };
    }
    const conn = connOf(link);
    if (mode === 'update') {
      if (!found && body.force !== true) {
        const s = await trackerCall(d, plan.name, conn, 'ticketState', stateArgs(link));
        if (s && s.exists === false) throw goneError(link.key, plan.name);
        if (s && s.fingerprint && link.fingerprint && s.fingerprint !== link.fingerprint) throw editedError(link.key, plan.name);
      }
      const r = await trackerCall(d, plan.name, conn, 'updateTicket', { key: link.key, ticket: plan.ticket });
      if (r && r.gone) throw goneError(link.key, plan.name);
      if (r && r.refused) throw refusedError(f.seq, r.refused, r.refusals, plan.read);
      if (r && r.denied) throw deniedError(plan.name, plan.rules, r.denied);
      if (r && r.tooLong) throw tooLongError(plan.name, plan.rules, tooLongAnswer(plan, 'description'));
      const url = webUrl(r && r.url) || webUrl(link.url);
      // D22: a pasted link is stored under the key the tracker writes when it is the same ticket, else as pasted
      const key = plan.pasted && r && typeof r.key === 'string' && sameKey(r.key, link.key) ? r.key : link.key;
      // D7, I3: the issue is changed, so the link follows; the one comment after it cannot undo that, and no turn is written twice
      let commentFailed = null;
      if (plan.updateComment) {
        try {
          const c = await trackerCall(d, plan.name, conn, 'commentTicket', { key: link.key, body: plan.updateComment });
          if (c && c.gone) throw goneError(link.key, plan.name);
          if (c && c.refused) throw commentRefused(plan.name);
          if (c && c.denied) throw deniedError(plan.name, plan.rules, c.denied);
          if (c && c.tooLong) throw tooLongError(plan.name, plan.rules, tooLongAnswer(plan, '@comment'));
        } catch (err) { commentFailed = { message: String((err && err.message) || err) }; }
      }
      const notApplied = unapplied(r);
      tx(() => {
        if (plan.pasted) {
          // the claim above keeps a second export out; a link saved some other way meanwhile still wins over this one
          const other = linkByTicket({ ...conn, key: link.key });
          if (other && other.seq !== f.seq) {
            throw new RequirementsError('CONFLICT', `${link.key} was updated in ${plan.name}, but ${other.id} follows it already, so this feature does not.`,
              { linkedTo: { id: other.id, title: other.title } });
          }
        }
        // the description changed: a missing read-back (null) skips the edited check once, never compares with the old text.
        // A pasted link (D12) is saved now, as a link an export made; a stored one keeps its origin and dates.
        saveExportLink(f.seq, plan.pasted
          ? { ...conn, trackerProject: key === link.key ? link.trackerProject : projectOfKey(key), key, url, createdAt: at, exportedAt: at, spec: f.spec, fields: plan.sent,
            fingerprint: (r && r.fingerprint) || null }
          : { ...link, url, exportedAt: at, spec: f.spec, fields: plan.sent, fingerprint: (r && r.fingerprint) || null }, { by });
        turn('updated', key, url, { ...(plan.updateComment ? { comment: commentFailed ? 'failed' : 'posted' } : {}), ...(notApplied.length ? { notApplied } : {}) });
      });
      refusedIds.delete(f.seq);
      rememberMapping(f, plan, body, by, d);
      return { action: 'updated', key, url, ...(commentFailed ? { commentFailed } : {}), ...(notApplied.length ? { notApplied } : {}) };
    }
    // A comment has no duplicate guard (design accepted): a comment whose answer was lost (a timeout), then Try again, can
    // post the same comment twice. Comments carry no marker and cannot be found again the way a created ticket is.
    const r = await trackerCall(d, plan.name, conn, 'commentTicket', { key: link.key, body: plan.comment });
    if (r && r.gone) throw goneError(link.key, plan.name);
    if (r && r.refused) throw commentRefused(plan.name);
    if (r && r.denied) throw deniedError(plan.name, plan.rules, r.denied);
    if (r && r.tooLong) throw tooLongError(plan.name, plan.rules, tooLongAnswer(plan, '@comment'));
    tx(() => {
      saveExportLink(f.seq, { ...link, exportedAt: at, spec: f.spec }, { by });   // a comment leaves the fingerprint as it was (D9)
      turn('commented', link.key, link.url);
    });
    return { action: 'commented', key: link.key, url: link.url };
  } finally {
    if (held) releaseTicket(held.conn, held.key, f.seq);
    unmarkExporting(f.seq);
  }
}

/** POST …/export/link: a pasted ticket link as the connection that owns it and its key (the same answers as the import's link route),
 *  or the connections that all do. A feature keeps its first link (A-6): another link is 409 linkFixed; a ticket another feature
 *  follows is 409 linkedTo. Nothing is stored or sent. */
export async function linkExport(seq, body = {}, d = {}) {
  const f = requireFeature(seq);
  if (f.status === 'archived') throw new RequirementsError('CONFLICT', ARCHIVED);
  const url = text(body.url, 2000);
  if (!url) throw badRequest('url is required');
  const row = getExportLink(f.seq);
  const stored = row && row.key ? row : null;
  let connection;
  if (body.connection !== undefined && body.connection !== null) {
    if (typeof body.connection !== 'object' || Array.isArray(body.connection)) throw badRequest('connection must be an object');
    ({ conn: connection } = await trackerFor(body.connection, d));
  }
  let r;
  try { r = await resolveLink({ url, purpose: 'export', connection: stored ? connOf(stored) : connection, scope: scopeOf(f) }, d); } catch (err) {
    if (stored && err instanceof RequirementsError && err.data && err.data.notConnected) throw linkFixedError();
    throw err;
  }
  if (stored) {
    if (r.ambiguous || !sameKey(r.key, stored.key)) throw linkFixedError();
  } else if (!r.ambiguous) {
    checkNotFollowed(f, r.connection, r.key);
  }
  if (r.ambiguous) return { ambiguous: true, choices: r.choices };
  return { connection: { plugin: r.connection.plugin, sourceId: r.connection.sourceId, profile: r.connection.profile || null, label: connectionLabel(r.connection) }, key: r.key };
}

/** POST …/export/fields: what the dialog needs to map the spec's sections: the text fields (of an issue, or of a new one's project
 *  and type), the required ones, the fields a person can set (settable), the sections the spec has, and the choice remembered for this
 *  connection and project (its mapping and the values it gave), pruned against the fields just read. A failed read is `readFailed` with
 *  empty lists, never an error (I4), and prunes nothing, in memory or in the store. */
export async function exportFieldsView(seq, body = {}, d = {}) {
  const f = requireFeature(seq);
  const { conn, t } = await trackerFor(body, d);
  const rules = t.rules;
  const mode = body.mode;
  if (mode !== 'existing' && mode !== 'new') throw badRequest('mode must be existing or new');
  let target;
  let trackerProject;
  let issueType = '';
  if (mode === 'existing') {
    const key = checkKey(body.key, formatOfSource(t));
    target = { key };
    trackerProject = projectOfKey(key);
  } else {
    trackerProject = text(body.project, PROJECT_MAX);
    issueType = text(body.issueType, 100);
    if (!trackerProject) throw badRequest('project is required');
    if (!issueType && !rules.issueTypeOptional) throw badRequest('issueType is required');
    target = { project: trackerProject, issueType };
  }
  await assertCovered(f, rules, trackerProject, d);
  const read = await readFields(d, conn, target);
  if (mode === 'existing' && read.projectKey) trackerProject = read.projectKey;
  const scope = { scopeType: f.scopeType, scopeKey: f.scopeKey };
  // a section can go to the description, to a field, or where the tracker's own targets say; a new issue has no comment to post to
  const sectionTargets = rules.sectionTargets.filter((x) => mode === 'existing' || x !== 'comment');
  // `description` is always a place to put a section, whatever the issue's screens list
  const live = read.readFailed ? null : ['description', ...read.targets.map((x) => x.id), ...sectionTargets.map((x) => `@${x}`)];
  let remembered = null;
  try {
    const key = choiceKeyFor(mode, { scope, conn, project: trackerProject, issueType }, rules);
    const own = readChoice(mode, key, live);
    const kept = own && (own.map || own.values) ? own : latestMappingFor(scope, conn, choiceProject(rules, trackerProject));
    if (kept) {
      // the values are the choice's own kind's: the fallback supplies a mapping only (D15). A failed read knows no list to prune against.
      let values = {};
      if (kept === own && own.values && !read.readFailed) {
        const pruned = pruneValues(own.values, read.settable);
        values = pruned.values;
        if (pruned.dropped) {
          const stored = getJiraChoice({ ...key, kind: mode }) || {};
          const { values: _old, ...rest } = stored;
          rememberChoice(mode, key, { ...rest, ...(Object.keys(values).length ? { values } : {}) }, null, typeof d.putJiraChoice === 'function' ? d.putJiraChoice : undefined);
        }
      }
      const map = live && kept !== own ? pruneChoice(mode, kept, live).map : { ...(kept.map || {}) };
      // Jira has no settable field: its remembered choice stays { map } (I8)
      remembered = { map, ...(rules.repoScoped || Object.keys(values).length ? { values } : {}) };
    }
  } catch (err) { console.error('requirements: the remembered mapping could not be read:', firstLine(err)); }
  const sections = specSections(f.spec, { mentionedFiles: mentionedFiles(f).map(oneLine) }).map(({ key, heading }) => ({ key, heading }));
  return { targets: read.targets, required: read.required, settable: read.settable, sections, sectionTargets, rules, remembered,
    ...(rules.editableTitle && mode === 'new' ? { title: f.title } : {}), ...(read.projectUrl ? { projectUrl: read.projectUrl } : {}), readFailed: read.readFailed };
}

/** Forget the link (D12): the link row goes (key, URL, spec copy, fingerprint, pending marker), an `export` turn `forgot`;
 *  nothing is sent. A run already started keeps reporting to the ticket its pipeline row names. */
export function forgetLink(seq, { by = null } = {}) {
  const f = requireFeature(seq);
  if (isExporting(f.seq)) throw new RequirementsError('BUSY', ALREADY_EXPORTING);
  const row = getExportLink(f.seq);
  if (!row || !row.key) throw new RequirementsError('CONFLICT', 'This feature has no ticket yet.');
  tx(() => {
    deleteExportLink(f.seq);
    appendTurn(f.seq, { kind: 'export', payload: { action: 'forgot', tracker: sourceName(connOf(row)), key: row.key, url: row.url || null,
      at: new Date().toISOString() } }, { by });
  });
}

/** D1: what the menu names: the setup's tracker, else the scope's bound tracker, else the only one; several and none
 *  bound: a tracker without a name; none: null ("Connect a tracker…"). */
function viewTracker(f, setup, trackers) {
  if (!trackers.length) return null;
  const of = (c) => trackers.find((t) => t.plugin === c.plugin && t.sourceId === c.sourceId);
  if (setup && of(setup)) return { name: of(setup).name };
  const bound = bindingsOf(f).map(of).find(Boolean);
  if (bound) return { name: bound.name };
  return { name: trackers.length === 1 ? trackers[0].name : null };
}

/** The feature view's `export` (§6). Never throws: a failure is "no tracker". */
export async function exportView(f, turns = [], d = {}) {
  try {
    const trackers = await exportTrackers(d);
    const setup = getExportSetup(f.scopeType, f.scopeKey);
    const row = getExportLink(f.seq);
    const link = row && row.key ? row : null;
    const tracker = viewTracker(f, setup, trackers);
    return {
      tracker, canExport: !!tracker && f.status !== 'archived',
      hasSetup: !!setup && trackers.some((t) => t.plugin === setup.plugin && t.sourceId === setup.sourceId),
      link: link ? { key: link.key, url: webUrl(link.url), createdAt: link.createdAt, exportedAt: link.exportedAt, ...linkDates(link), tracker: sourceName(connOf(link)) } : null,
      exporting: isExporting(f.seq),
      // Report back moves the ticket only to the status its own connection names (D15)
      doneStatus: link && setup && sameConn(setup, link) ? setup.doneStatus || null : null,
      // Ticket updates (D14): what Report back will do, by the rule of the link's connection and tracker project (write-back's
      // own moveFor), when its connector can hear a move; null with the flag off or nothing saved, and the hint keeps its two lines
      move: link && heardMove(link) ? describeMove(moveFor({ plugin: link.plugin, sourceId: link.sourceId, profile: link.profile || DEFAULT_PROFILE,
        project: link.trackerProject || '', status: 'completed' }), { project: link.trackerProject || '' }) : null,
      history: (turns || []).filter((t) => t && (t.kind === 'export' || t.kind === 'import') && t.payload).map(historyEntry).reverse(),
    };
  } catch (err) {
    console.error(`requirements: the export view of feature ${f && f.seq} failed:`, err && err.message ? err.message : err);
    return { tracker: null, canExport: false, hasSetup: false, link: null, exporting: false, doneStatus: null, move: null, history: [] };
  }
}
