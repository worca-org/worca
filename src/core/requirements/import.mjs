import { createHash } from 'node:crypto';
import { tx } from '../db.mjs';
import { redactAskText } from '../ask/redact.mjs';
import { RequirementsError, LIMITS, clip } from './spec.mjs';
import { getExportSetup, linkByTicket, createFeature, saveExportLink, appendTurn, listAttachments } from './store.mjs';
import { trackersWith, keptList, defaultConnection, connectionLabel, sameConn, reachSentence, connectionFrom, options, text, trackerCall as callTracker } from './trackers.mjs';
import { exportDate } from './ticket.mjs';
import { IMPORT_LIMITS, processTicket, pickDefaults, commentsFileName, commentsMarkdown } from './ticket-import.mjs';
import { REQ_ATTACH_LIMITS, checkNewFiles, displayName } from './attachments.mjs';
import { addAttachments, queueDownloads } from './attachment-job.mjs';
import { insertDownloadRow } from './attachment-fetch.mjs';

export const IMPORT_TIMEOUT_MS = 60_000;

const CURSOR_MAX = 500;
const oneLine = (v) => String(v ?? '').replace(/\s+/g, ' ').trim();
const httpUrl = (u) => (/^https?:\/\//i.test(String(u || '')) ? String(u) : null);
const KEY_RE = /^[A-Z][A-Z0-9_]*-\d+$/i;

export const importSources = (d = {}) => trackersWith('import', d);

const trackerCall = (d, name, conn, op, args) => callTracker(d, name, conn, op, args, { floorMs: IMPORT_TIMEOUT_MS, verb: 'import' });

export const sourceFor = async (body, d) => connectionFrom(body, await importSources(d));

export function importDefaults(scope, sources, { memberKeys = [] } = {}) {
  if (!sources.length) return { defaultConnection: null, defaultProject: null };
  const setup = getExportSetup(scope.scopeType, scope.scopeKey);
  const usable = !!setup && sources.some((s) => s.plugin === setup.plugin && s.sourceId === setup.sourceId
    && s.profiles.some((p) => (p.id || null) === (setup.profile || null)));
  if (usable) return { defaultConnection: { plugin: setup.plugin, sourceId: setup.sourceId, profile: setup.profile || null }, defaultProject: setup.trackerProject || null };
  return { defaultConnection: defaultConnection(scope, sources, { memberKeys }), defaultProject: null };
}

export async function importView(scope, { memberKeys = [] } = {}, d = {}) {
  const sources = await importSources(d);
  return { sources: sources.map((s) => ({ plugin: s.plugin, sourceId: s.sourceId, name: s.name, profiles: s.profiles })),
    ...importDefaults(scope, sources, { memberKeys }) };
}

export async function importOptions(scope, body = {}, d = {}) {
  const { conn, t } = await sourceFor(body, d);
  const r = (await keptList(conn, 'importOptions', () => trackerCall(d, t.name, conn, 'importOptions', {}), d)) || {};
  return { projects: options(r.projects) };
}

export async function searchTickets(scope, body = {}, d = {}) {
  const { conn, t } = await sourceFor(body, d);
  const project = text(body.project, 100);
  const search = text(body.search, 200);
  const cursor = text(body.cursor, CURSOR_MAX);
  const r = (await trackerCall(d, t.name, conn, 'searchTickets', { ...(project ? { project } : {}), ...(search ? { search } : {}), ...(cursor ? { cursor } : {}) })) || {};
  const tickets = (Array.isArray(r.tickets) ? r.tickets : []).filter((x) => x && typeof x.key === 'string' && KEY_RE.test(x.key))
    .slice(0, IMPORT_LIMITS.page).map((x) => {
      const linked = linkByTicket({ ...conn, key: x.key });
      return { key: x.key.toUpperCase(), title: oneLine(x.title).slice(0, 200) || x.key.toUpperCase(), url: httpUrl(x.url), type: x.type ? oneLine(x.type) : null,
        status: x.status ? oneLine(x.status) : null, updatedOn: exportDate(x.updatedAt, { year: false }) || null,
        linkedTo: linked ? { id: linked.id, title: linked.title } : null };
    });
  return { tickets, ...(typeof r.cursor === 'string' && r.cursor && r.cursor.length <= CURSOR_MAX ? { cursor: r.cursor } : {}) };
}

export function keyOf(v) {
  const k = text(v, 64);
  if (!KEY_RE.test(k)) throw new RequirementsError('BAD_REQUEST', 'key must be a ticket key such as SHOP-124');
  return k.toUpperCase();
}
const formOf = (v) => ({ count: Math.max(0, Math.floor(Number(v && v.count) || 0)), bytes: Math.max(0, Number(v && v.bytes) || 0) });

export async function readTicket(d, t, conn, key, scope) {
  const setup = getExportSetup(scope.scopeType, scope.scopeKey);
  const field = setup && sameConn(setup, conn) && setup.criteria && setup.criteria.target === 'field' ? setup.criteria.field : null;
  const r = await trackerCall(d, t.name, conn, 'importTicket', { key, ...(field ? { criteriaField: field } : {}) });
  if (!r || r.gone === true) throw new RequirementsError('NOT_FOUND', `${key} was not found in ${t.name}, or this connection cannot see it.`, { gone: true });
  if (typeof r.key !== 'string' || !KEY_RE.test(r.key)) {
    console.error(`requirements: importTicket for ${key} answered without a ticket key`);
    throw new RequirementsError('TRACKER', reachSentence(t.name, { kind: 'protocol' }), { kind: 'protocol' });
  }
  return { ...r, key: r.key.toUpperCase(), url: httpUrl(r.url) };
}

export async function previewImport(scope, body = {}, d = {}) {
  const { conn, t } = await sourceFor(body, d);
  const key = keyOf(body.key);
  const p = pickDefaults(processTicket(await readTicket(d, t, conn, key, scope), { tracker: t.name }), formOf(body.formFiles));
  const linked = linkByTicket({ ...conn, key: p.key });
  const { fingerprint: _fp, ...shown } = p;
  return { ...shown, descriptionFile: p.descriptionFile ? { name: p.descriptionFile.name, bytes: p.descriptionFile.bytes } : null,
    connection: connectionLabel(conn), linkedTo: linked ? { id: linked.id, title: linked.title } : null };
}

// Why: A NUL from the tracker would reach the prompt, and no process starts with one in an argument.
const textFile = (name, body) => {
  const text = String(body).replace(/\u0000/g, '').toWellFormed();
  const data = Buffer.from(text, 'utf8');
  return { name, kind: 'text', mime: 'text/markdown', data, text, bytes: data.length, sha256: createHash('sha256').update(data).digest('hex') };
};
const ids = (v) => [...new Set((Array.isArray(v) ? v : []).map((x) => String(x)).slice(0, 200))];

export async function prepareImport(scope, ft, { diskFiles = [] } = {}, d = {}) {
  if (!ft || typeof ft !== 'object' || Array.isArray(ft)) throw new RequirementsError('BAD_REQUEST', 'fromTicket must be an object');
  const { conn, t } = await sourceFor(ft, d);
  const key = keyOf(ft.key);
  const raw = await readTicket(d, t, conn, key, scope);
  const p = processTicket(raw, { tracker: t.name });
  const wantComments = ids(ft.comments);
  const wantFiles = ids(ft.attachments);
  const comments = p.comments.filter((c) => wantComments.includes(c.id));
  const downloads = p.attachments.filter((a) => wantFiles.includes(a.id) && !a.refused);
  const notOnTicket = { key: p.key, comments: wantComments.filter((id) => !p.comments.some((c) => c.id === id)),
    attachments: wantFiles.filter((id) => !downloads.some((a) => a.id === id)).map((id) => ({ id, reason: (p.attachments.find((a) => a.id === id) || {}).refused || null })) };
  const generated = [
    ...(comments.length ? [textFile(commentsFileName(p.key), commentsMarkdown(p.key, comments))] : []),
    ...(ft.descriptionFile === true && p.descriptionFile ? [textFile(p.descriptionFile.name, p.descriptionFile.text)] : []),
  ];
  checkNewFiles('feature', [], [...generated, ...diskFiles]);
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
  const criteria = (Array.isArray(ft.criteria) ? ft.criteria : []).slice(0, LIMITS.items)
    .map((x) => ({ text: clip(typeof x === 'string' ? redactAskText(x) : x, LIMITS.item), source: p.key }));
  return { conn, tracker: t.name, key: p.key, url: p.url, meta: p.meta || {}, fingerprint: p.fingerprint, criteriaField: p.criteria.from === 'field' ? p.criteria.field : null,
    criteria, comments: comments.length, generated, diskFiles, downloads, notOnTicket };
}

const importFields = (plan) => ({
  projectName: plan.meta.projectName || plan.meta.project || null, issueType: plan.meta.type ? plan.meta.type.id : null,
  issueTypeName: plan.meta.type ? plan.meta.type.name : null, priority: plan.meta.priority ? plan.meta.priority.id : null,
  priorityName: plan.meta.priority ? plan.meta.priority.name : null, labels: ['worca'],
  criteria: plan.criteriaField ? { target: 'field', field: plan.criteriaField.id, name: plan.criteriaField.name } : { target: 'description' },
});

export function createImported(scope, { title, description, model = null } = {}, plan, { by = null } = {}, d = {}) {
  const linked = linkByTicket({ ...plan.conn, key: plan.key });
  const at = new Date().toISOString();
  const f = tx(() => {
    const made = createFeature({ ...scope, title, description, criteria: plan.criteria, model }, { by });
    if (!linked) {
      saveExportLink(made.seq, { ...plan.conn, trackerProject: plan.meta.project || plan.key.split('-')[0], key: plan.key, url: plan.url, createdAt: at,
        exportedAt: at, spec: made.spec, fields: importFields(plan), fingerprint: plan.fingerprint, origin: 'import' }, { by });
    }
    appendTurn(made.seq, { kind: 'import', payload: { tracker: plan.tracker, key: plan.key, url: plan.url, at, linked: !linked,
      ...(linked ? { linkedTo: linked.id } : {}), criteria: made.spec.criteria.map((c) => c.id), comments: plan.comments,
      commentsFile: plan.comments ? commentsFileName(plan.key) : null, files: plan.downloads.map((a) => a.name) } }, { by });
    return made;
  });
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
    // Why: The feature exists by now: a throw leaves it without an interview, and a retry makes another.
    try { addAttachments(owner, files, { by, ...opts }, d); } catch (err) { lost(files.map((x) => x.name), err); }
  };
  store(plan.generated, { from });
  let rows = [];
  try {
    rows = tx(() => plan.downloads.map((a) => insertDownloadRow(owner, { conn: plan.conn, tracker: plan.tracker, key: plan.key, id: a.id, name: a.name,
      bytes: a.bytes, from }, { by })));
  } catch (err) { lost(plan.downloads.map((a) => a.name), err); }
  queueDownloads(owner, rows.map((r) => r.id), { by }, d);
  store(plan.diskFiles, {});
  return { seq: f.seq, filesNotStored, notOnTicket: plan.notOnTicket };
}
