// src/core/requirements/import.mjs
// Start a feature from a tracker ticket (plans/requirements-a61-design.md): the sources that can import, where the picker starts,
// the projects and the search, the preview (D5–D9) and the create (D10–D12, below). The Requirements code knows only "a source that
// can import" (D2): every call runs here, server-side, through callSource with the connection's profile (D15). Nothing is written to
// the tracker. A failure is A6's reach sentence (design U1: Import and Export read alike); the log keeps its first line only.
import { createHash } from 'node:crypto';
import { callSource as shimCallSource } from '../plugin-shim.mjs';
import { tx } from '../db.mjs';
import { redactAskText } from '../ask/redact.mjs';
import { RequirementsError, LIMITS, clip } from './spec.mjs';
import { getExportSetup, getFeature, linkByTicket, createFeature, saveExportLink, appendTurn, listAttachments, latestMappingFor } from './store.mjs';
import { trackersWith, keptList, defaultConnection, connectionLabel, reachSentence, firstLine } from './trackers.mjs';
import { resolveLink } from './ticket-link.mjs';
import { ticketClaimedBy } from './starting.mjs';
import { readChoice, rememberChoice } from './ticket-choices.mjs';
import { exportDate } from './ticket.mjs';
import { IMPORT_LIMITS, processTicket, pickDefaults, commentsFileName, commentsMarkdown } from './ticket-import.mjs';
import { REQ_ATTACH_LIMITS, checkNewFiles, displayName } from './attachments.mjs';
import { addAttachments, queueDownloads } from './attachment-job.mjs';
import { insertDownloadRow } from './attachment-fetch.mjs';

/** D17: importOptions, searchTickets and importTicket (which may page through comments). */
export const IMPORT_TIMEOUT_MS = 60_000;
/** D14: the preview waits this long for attachmentAccess; a late or failed answer marks nothing. */
export const ACCESS_TIMEOUT_MS = 15_000;

const callOf = (d) => (d && typeof d.callSource === 'function' ? d.callSource : shimCallSource);
const text = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
/** The longest search cursor taken back from the page; a longer one from the tracker is not offered (final review M3). */
const CURSOR_MAX = 500;
const oneLine = (v) => String(v ?? '').replace(/\s+/g, ' ').trim();
const httpUrl = (u) => (/^https?:\/\//i.test(String(u || '')) ? String(u) : null);
const KEY_RE = /^[A-Z][A-Z0-9_]*-\d+$/i;

/** D2: the sources that can import (A6's probe, its `import` answer). */
export const importSources = (d = {}) => trackersWith('import', d);

/** One import op through the connection, in IMPORT_TIMEOUT_MS. Any failure is A6's sentence (D16, U1: reachSentence turns a
 *  message that is not product copy into a fixed phrase); the log keeps the first line only (M3: never a plugin's stderr). */
async function trackerCall(d, name, conn, op, args) {
  try {
    return await callOf(d)({ plugin: conn.plugin, sourceId: conn.sourceId, profile: conn.profile || undefined, op, args, timeoutMs: IMPORT_TIMEOUT_MS });
  } catch (err) {
    const kind = (err && err.kind) || 'plugin';
    console.error(`requirements: import op ${op} via ${conn.plugin}/${conn.sourceId} failed (${kind}):`, firstLine(err));
    if (kind === 'unimplemented') throw new RequirementsError('TRACKER', `${name || 'The tracker'} cannot import any more.`, { kind: 'unimplemented' });
    throw new RequirementsError('TRACKER', reachSentence(name, { kind, message: err && err.message }), { kind });
  }
}

/** The connection a request names when it is one of an importing source's (else BAD_REQUEST), and that source. */
export async function sourceFor(body, d) {
  const conn = { plugin: text(body.plugin, 64), sourceId: text(body.sourceId, 64), profile: text(body.profile, 64) || null };
  const t = (await importSources(d)).find((x) => x.plugin === conn.plugin && x.sourceId === conn.sourceId);
  if (!t || !t.profiles.some((p) => (p.id || null) === conn.profile)) throw new RequirementsError('BAD_REQUEST', 'Choose a connection from the list.');
  return { conn, t };
}

/** D3: where the picker starts: the export setup's connection and tracker project when that connection can import, else A6's
 *  default connection and All projects. */
export function importDefaults(scope, sources, { memberKeys = [] } = {}) {
  if (!sources.length) return { defaultConnection: null, defaultProject: null };
  const setup = getExportSetup(scope.scopeType, scope.scopeKey);
  const usable = !!setup && sources.some((s) => s.plugin === setup.plugin && s.sourceId === setup.sourceId
    && s.profiles.some((p) => (p.id || null) === (setup.profile || null)));
  if (usable) return { defaultConnection: { plugin: setup.plugin, sourceId: setup.sourceId, profile: setup.profile || null }, defaultProject: setup.trackerProject || null };
  return { defaultConnection: defaultConnection(scope, sources, { memberKeys }), defaultProject: null };
}

/** GET …/import/:scopeType/:scopeKey (§6): no tracker call but the cached probes. */
export async function importView(scope, { memberKeys = [] } = {}, d = {}) {
  const sources = await importSources(d);
  return { sources: sources.map((s) => ({ plugin: s.plugin, sourceId: s.sourceId, name: s.name, profiles: s.profiles })),
    ...importDefaults(scope, sources, { memberKeys }) };
}

const options = (v) => (Array.isArray(v) ? v.filter((x) => x && x.value != null).map((x) => ({ value: String(x.value), label: String(x.label ?? x.value) })) : []);

/** POST …/options (D3): the connection's projects. */
export async function importOptions(scope, body = {}, d = {}) {
  const { conn, t } = await sourceFor(body, d);
  // kept per connection for 10 minutes (keptList): the tracker pages through all its projects, and the dialog asks on every open
  const r = (await keptList(conn, 'importOptions', () => trackerCall(d, t.name, conn, 'importOptions', {}), d)) || {};
  return { projects: options(r.projects) };
}

/** POST …/search (D4, D12): a page of tickets through the connection, each with the feature of this install it is linked to. */
export async function searchTickets(scope, body = {}, d = {}) {
  const { conn, t } = await sourceFor(body, d);
  const project = text(body.project, 100);
  const search = text(body.search, 200);
  const cursor = text(body.cursor, CURSOR_MAX);
  // openOnly: with no search text the list is the open tickets (a pasted link or a typed search finds a Done one)
  const r = (await trackerCall(d, t.name, conn, 'searchTickets', { ...(project ? { project } : {}), ...(search ? { search } : {}), ...(cursor ? { cursor } : {}),
    openOnly: !search })) || {};
  const tickets = (Array.isArray(r.tickets) ? r.tickets : []).filter((x) => x && typeof x.key === 'string' && KEY_RE.test(x.key))
    .slice(0, IMPORT_LIMITS.page).map((x) => {
      const linked = linkByTicket({ ...conn, key: x.key });
      return { key: x.key.toUpperCase(), title: oneLine(x.title).slice(0, 200) || x.key.toUpperCase(), url: httpUrl(x.url), type: x.type ? oneLine(x.type) : null,
        status: x.status ? oneLine(x.status) : null, updatedOn: exportDate(x.updatedAt, { year: false }) || null,
        linkedTo: linked ? { id: linked.id, title: linked.title } : null };
    });
  // A cursor the next search would clip is dropped, so Show more hides instead of failing (M3)
  return { tickets, ...(typeof r.cursor === 'string' && r.cursor && r.cursor.length <= CURSOR_MAX ? { cursor: r.cursor } : {}) };
}

export function keyOf(v) {
  const k = text(v, 64);
  if (!KEY_RE.test(k)) throw new RequirementsError('BAD_REQUEST', 'key must be a ticket key such as SHOP-124');
  return k.toUpperCase();
}
const formOf = (v) => ({ count: Math.max(0, Math.floor(Number(v && v.count) || 0)), bytes: Math.max(0, Number(v && v.bytes) || 0) });

/** The Jira project of a ticket key ("SHOP-124" → "SHOP"). */
const projectOfKey = (key) => key.slice(0, key.lastIndexOf('-'));

/** A remembered choice's key (I6): the scope, the connection and the ticket's Jira project; a choice never crosses one of them. */
const choiceKeyOf = (scope, conn, key, meta) => ({ scopeType: scope.scopeType, scopeKey: scope.scopeKey, plugin: conn.plugin, sourceId: conn.sourceId,
  profile: conn.profile || null, trackerProject: (meta && meta.project) || projectOfKey(key) });

/** importTicket through the connection, with the criteria field of the mapping last used on this connection and Jira project (D6):
 *  a field is read as the criteria only when a mapping names it, never because of its name.
 *  A ticket the connection cannot see is NOT_FOUND with `gone` (D16). */
export async function readTicket(d, t, conn, key, scope) {
  const mapped = latestMappingFor(scope, conn, projectOfKey(key));
  const field = (mapped && mapped.map && mapped.map.acceptance_criteria) || null;
  const r = await trackerCall(d, t.name, conn, 'importTicket', { key, ...(field ? { criteriaField: field } : {}) });
  if (!r || r.gone === true) throw new RequirementsError('NOT_FOUND', `${key} was not found in ${t.name}, or this connection cannot see it.`, { gone: true });
  if (typeof r.key !== 'string' || !KEY_RE.test(r.key)) {
    console.error(`requirements: importTicket for ${key} answered without a ticket key`);
    throw new RequirementsError('TRACKER', reachSentence(t.name, { kind: 'protocol' }), { kind: 'protocol' });
  }
  return { ...r, key: r.key.toUpperCase(), url: httpUrl(r.url) };
}

/** D14: which attachments the signed-in person cannot read, as attachmentAccess says, within ACCESS_TIMEOUT_MS. A failure, a connector
 *  without the op or a late answer is null: nothing is marked and the preview still shows. Never throws. */
async function readAccess(d, conn, key, attachments) {
  const ids = (Array.isArray(attachments) ? attachments : []).map((a) => a && a.id).filter((id) => id !== undefined && id !== null && id !== '').map(String);
  if (!ids.length) return null;
  const limit = Number.isFinite(d.accessTimeoutMs) ? d.accessTimeoutMs : ACCESS_TIMEOUT_MS;
  let timer;
  const late = new Promise((resolve) => { timer = setTimeout(() => resolve(null), limit); });
  try {
    const call = Promise.resolve().then(() => callOf(d)({ plugin: conn.plugin, sourceId: conn.sourceId, profile: conn.profile || undefined,
      op: 'attachmentAccess', args: { key, ids }, timeoutMs: limit })).then((r) => (r && r.access && typeof r.access === 'object' ? r.access : null), () => null);
    return await Promise.race([call, late]);
  } finally { clearTimeout(timer); }
}

/** The fields this scope, connection and Jira project last took (D13), pruned against the fields the ticket's Jira still has. A read
 *  that fails starts the fields unticked: it never fails the preview. */
function rememberedFields(scope, conn, p) {
  try {
    const choice = readChoice('import', choiceKeyOf(scope, conn, p.key, p.meta), p.knownFields);
    return choice && Array.isArray(choice.fields) ? choice.fields : [];
  } catch (err) {
    console.error('requirements: the remembered Jira fields could not be read:', firstLine(err));
    return [];
  }
}

/** POST …/link: a pasted ticket link as the connection that owns it and its key, or the connections that all do (the person picks). */
export async function linkTicket(scope, body = {}, d = {}) {
  const url = text(body.url, 2000);
  if (!url) throw new RequirementsError('BAD_REQUEST', 'url is required');
  let connection;
  if (body.connection !== undefined && body.connection !== null) {
    if (typeof body.connection !== 'object' || Array.isArray(body.connection)) throw new RequirementsError('BAD_REQUEST', 'connection must be an object');
    ({ conn: connection } = await sourceFor(body.connection, d));
  }
  const r = await resolveLink({ url, purpose: 'import', connection }, d);
  if (r.ambiguous) return { ambiguous: true, choices: r.choices };
  return { connection: { plugin: r.connection.plugin, sourceId: r.connection.sourceId, profile: r.connection.profile || null, label: connectionLabel(r.connection) }, key: r.key };
}

/** POST …/preview (D5–D9, D12): what the new feature would take, with the default ticks; nothing is stored or sent. */
export async function previewImport(scope, body = {}, d = {}) {
  const { conn, t } = await sourceFor(body, d);
  const key = keyOf(body.key);
  const raw = await readTicket(d, t, conn, key, scope);
  const access = await readAccess(d, conn, raw.key, raw.attachments);
  const read = processTicket(raw, { tracker: t.name, access });
  const p = pickDefaults(read, { ...formOf(body.formFiles), fields: rememberedFields(scope, conn, read) });
  const linked = linkByTicket({ ...conn, key: p.key });
  const { fingerprint: _fp, knownFields: _known, ...shown } = p;
  return { ...shown, descriptionFile: p.descriptionFile ? { name: p.descriptionFile.name, bytes: p.descriptionFile.bytes } : null,
    connection: connectionLabel(conn), linkedTo: linked ? { id: linked.id, title: linked.title } : null };
}

// ---- the create (D10–D12): the ticket read again, then the feature at once; downloads run afterwards ----

/** A generated text file (the comments, the long description): A8's text rules hold for it as for an upload (plan review S9):
 *  no NUL (it would be inlined into a prompt) and well-formed UTF-8 (a lone surrogate from the tracker becomes U+FFFD). */
const textFile = (name, body) => {
  const text = String(body).replace(/\u0000/g, '').toWellFormed();
  const data = Buffer.from(text, 'utf8');
  return { name, kind: 'text', mime: 'text/markdown', data, text, bytes: data.length, sha256: createHash('sha256').update(data).digest('hex') };
};
const ids = (v) => [...new Set((Array.isArray(v) ? v : []).map((x) => String(x)).slice(0, 200))];

/** D10: the second read. The form's title, description and criteria are the product owner's; the comments and attachments are taken
 *  by id from this fresh read (one no longer there is named in notOnTicket). A8's caps for the New feature form count the form's own
 *  files, the generated ones and the downloads (D9, on the tracker's sizes). Writes nothing. The read keeps the newest 50 comments
 *  (D8), so a comment the product owner picked that newer comments pushed out between the preview and Start is reported as "no
 *  longer on SHOP-124" too (rare; accepted, plan review Minor 6). */
export async function prepareImport(scope, ft, { diskFiles = [] } = {}, d = {}) {
  if (!ft || typeof ft !== 'object' || Array.isArray(ft)) throw new RequirementsError('BAD_REQUEST', 'fromTicket must be an object');
  const { conn, t } = await sourceFor(ft, d);
  const key = keyOf(ft.key);
  const raw = await readTicket(d, t, conn, key, scope);
  const p = processTicket(raw, { tracker: t.name });
  const wantComments = ids(ft.comments);
  const wantFiles = ids(ft.attachments);
  const fields = ids(ft.fields).filter((id) => p.fields.some((f) => f.id === id));   // D7: an id the ticket no longer has is dropped
  const comments = p.comments.filter((c) => wantComments.includes(c.id));
  const downloads = p.attachments.filter((a) => wantFiles.includes(a.id) && !a.refused);
  const notOnTicket = { key: p.key, comments: wantComments.filter((id) => !p.comments.some((c) => c.id === id)),
    attachments: wantFiles.filter((id) => !downloads.some((a) => a.id === id)).map((id) => ({ id, reason: (p.attachments.find((a) => a.id === id) || {}).refused || null })) };
  const generated = [
    ...(comments.length ? [textFile(commentsFileName(p.key), commentsMarkdown(p.key, comments))] : []),
    ...(ft.descriptionFile === true && p.descriptionFile ? [textFile(p.descriptionFile.name, p.descriptionFile.text)] : []),
  ];
  checkNewFiles('feature', [], [...generated, ...diskFiles]);   // A8: names, duplicates, 10 files
  const all = [...generated, ...diskFiles, ...downloads];
  if (all.length > REQ_ATTACH_LIMITS.files) {
    throw new RequirementsError('BAD_REQUEST', `${displayName(all[REQ_ATTACH_LIMITS.files].name)} was not added: a feature takes up to ${REQ_ATTACH_LIMITS.files} files.`);
  }
  let total = 0;
  for (const x of all) {
    total += Number(x.bytes) || 0;
    if (total > REQ_ATTACH_LIMITS.requestBytes) {
      throw new RequirementsError('BAD_REQUEST', `${displayName(x.name)} was not added: a new feature's files can be up to 100 MB in all; add more on the feature page.`);
    }
  }
  // redacted before clipped (the constraint; final review M4): a secret cut at the limit would no longer match the redactor
  const criteria = (Array.isArray(ft.criteria) ? ft.criteria : []).slice(0, LIMITS.items)
    .map((x) => ({ text: clip(typeof x === 'string' ? redactAskText(x) : x, LIMITS.item), source: p.key }));
  return { conn, tracker: t.name, key: p.key, url: p.url, meta: p.meta || {}, fingerprint: p.fingerprint, criteriaField: p.criteria.from === 'field' ? p.criteria.field : null,
    criteria, comments: comments.length, generated, diskFiles, downloads, notOnTicket, fields, remember: ft.remember === true };
}

/** D11: the link's fields, from the ticket: its own issue type and priority (an Update keeps them), the label, where criteria are. */
const importFields = (plan) => ({
  projectName: plan.meta.projectName || plan.meta.project || null, issueType: plan.meta.type ? plan.meta.type.id : null,
  issueTypeName: plan.meta.type ? plan.meta.type.name : null, priority: plan.meta.priority ? plan.meta.priority.id : null,
  priorityName: plan.meta.priority ? plan.meta.priority.name : null, labels: ['worca'],
  criteria: plan.criteriaField ? { target: 'field', field: plan.criteriaField.id, name: plan.criteriaField.name } : { target: 'description' },
});

/** D10–D12: the feature, its criteria, A6's link (unless another feature follows the ticket) and the `import` turn in one transaction;
 *  then the generated files (read at once), the downloading rows and their queue, then the form's own files. Nothing awaits a download.
 *  A file that cannot be stored never undoes the feature (A8): its name goes to filesNotStored. Accepted (plan review Minor 5): the
 *  turn's `comments` count (D14's "its comments are in …") is written with the feature, before the comments file is stored, so in the
 *  rare case that file lands in filesNotStored the thread line still names it and the round's <attachments> simply lacks it. */
export function createImported(scope, { title, description, model = null } = {}, plan, { by = null } = {}, d = {}) {
  // D12: one ticket follows one feature; a feature whose export is about to follow this ticket holds it too
  const holder = ticketClaimedBy(plan.conn, plan.key);
  const linked = linkByTicket({ ...plan.conn, key: plan.key }) || (holder === null ? null : getFeature(holder));
  const at = new Date().toISOString();
  const f = tx(() => {
    const made = createFeature({ ...scope, title, description, criteria: plan.criteria, model }, { by });
    if (!linked) {
      saveExportLink(made.seq, { ...plan.conn, trackerProject: plan.meta.project || plan.key.split('-')[0], key: plan.key, url: plan.url, createdAt: at,
        exportedAt: at, spec: made.spec, fields: importFields(plan), fingerprint: plan.fingerprint, origin: 'import' }, { by });
    }
    appendTurn(made.seq, { kind: 'import', payload: { tracker: plan.tracker, key: plan.key, url: plan.url, at, linked: !linked,
      ...(linked ? { linkedTo: linked.id } : {}), criteria: made.spec.criteria.map((c) => c.id), fields: plan.fields, comments: plan.comments,
      commentsFile: plan.comments ? commentsFileName(plan.key) : null, files: plan.downloads.map((a) => a.name) } }, { by });
    return made;
  });
  // I7: written after the commit, best-effort: a failed write is logged and never fails the import
  if (plan.remember) rememberChoice('import', choiceKeyOf(scope, plan.conn, plan.key, plan.meta), { fields: plan.fields }, by, typeof d.putJiraChoice === 'function' ? d.putJiraChoice : undefined);
  const owner = { type: 'feature', id: f.seq };
  const from = { tracker: plan.tracker, key: plan.key };
  const filesNotStored = [];
  const lost = (names, err) => {
    console.error(`requirements: storing the files of new feature ${f.seq} failed:`, err && err.message ? err.message : err);
    const have = new Set(listAttachments('feature', f.seq).map((r) => r.name));
    filesNotStored.push(...names.filter((n) => !have.has(n)));
  };
  const store = (files, opts) => {
    if (!files.length) return;
    try { addAttachments(owner, files, { by, ...opts }, d); } catch (err) { lost(files.map((x) => x.name), err); }
  };
  store(plan.generated, { from });   // the comments (and description) file first, as board 35 lists them
  let rows = [];
  try {
    rows = tx(() => plan.downloads.map((a) => insertDownloadRow(owner, { conn: plan.conn, tracker: plan.tracker, key: plan.key, id: a.id, name: a.name,
      bytes: a.bytes, from }, { by })));
  } catch (err) { lost(plan.downloads.map((a) => a.name), err); }
  queueDownloads(owner, rows.map((r) => r.id), { by }, d);
  store(plan.diskFiles, {});
  return { seq: f.seq, filesNotStored, notOnTicket: plan.notOnTicket };
}
