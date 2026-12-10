// test/helpers/fake-jira.mjs — a fake Jira (REST v2) on 127.0.0.1 for jira-source's export ops (plans/requirements-a6-design.md
// §5, §9): Cloud or Data Center, in memory, every request recorded. Never a real Jira. Cloud answers create metadata as
// { issueTypes | fields }, Data Center as { values }; Cloud searches at /search/jql, Data Center at /search.
import { createServer } from 'node:http';

const PROJECTS = [{ key: 'SHOP', name: 'Shop web' }, { key: 'OPS', name: 'Operations' }];
const TYPES = [{ id: '10001', name: 'Story', subtask: false }, { id: '10002', name: 'Task', subtask: false }, { id: '10003', name: 'Bug', subtask: false },
  { id: '10004', name: 'Sub-task', subtask: true }];
const BASE_FIELDS = [
  { fieldId: 'summary', name: 'Summary', required: true, schema: { type: 'string', system: 'summary' } },
  { fieldId: 'issuetype', name: 'Issue Type', required: true, schema: { type: 'issuetype', system: 'issuetype' } },
  { fieldId: 'priority', name: 'Priority', required: false, schema: { type: 'priority', system: 'priority' },
    allowedValues: [{ id: '1', name: 'Highest' }, { id: '3', name: 'Medium' }] },
  { fieldId: 'customfield_10070', name: 'Acceptance Criteria', required: false,
    schema: { type: 'string', custom: 'com.atlassian.jira.plugin.system.customfieldtypes:textarea' } },
  { fieldId: 'customfield_10080', name: 'Sprint goal', required: false,
    schema: { type: 'string', custom: 'com.atlassian.jira.plugin.system.customfieldtypes:textfield' } },
];

// Import/export reads: field definitions with the schema types Jira has (option, array of option, number, date, user, component),
// switched on with `richFields: true` — they join /field and create metadata, and a seeded issue's `custom` entry of the same id
// (see RICH_CUSTOM) carries the value. `editable: false` on such an entry keeps it out of the issue's editmeta.
const CF = 'com.atlassian.jira.plugin.system.customfieldtypes';
const rich = (fieldId, name, schema, allowedValues) => ({ fieldId, name, required: false, hasDefaultValue: false, schema, ...(allowedValues ? { allowedValues } : {}) });
export const RICH_FIELD_DEFS = [
  rich('components', 'Components', { type: 'array', items: 'component', system: 'components' }, [{ id: '20001', name: 'Checkout' }, { id: '20002', name: 'Payments' }]),
  rich('customfield_10100', 'Customer tier', { type: 'option', custom: `${CF}:select` }, [{ id: '30001', value: 'Gold' }, { id: '30002', value: 'Silver' }]),
  rich('customfield_10101', 'Story points', { type: 'number', custom: `${CF}:float` }),
  rich('customfield_10102', 'Product owner', { type: 'user', custom: `${CF}:userpicker` }),
  rich('customfield_10103', 'Due on', { type: 'date', custom: `${CF}:datepicker` }),
  rich('customfield_10104', 'Regions', { type: 'array', items: 'option', custom: `${CF}:multicheckboxes` }, [{ id: '40001', value: 'EU' }, { id: '40002', value: 'US' }]),
  rich('customfield_10105', 'Internal notes', { type: 'string', custom: `${CF}:textarea` }),
];
/** The values a seeded issue's `custom` carries for RICH_FIELD_DEFS: a component array, an option, a number, a person, a date, an
 *  option array, and a field that is on the issue but that its editmeta leaves out (Internal notes). */
export const RICH_CUSTOM = {
  components: { name: 'Components', value: [{ id: '20001', name: 'Checkout' }, { id: '20002', name: 'Payments' }] },
  customfield_10100: { name: 'Customer tier', value: { id: '30001', value: 'Gold' } },
  customfield_10101: { name: 'Story points', value: 5 },
  customfield_10102: { name: 'Product owner', value: { accountId: '5b10ac8d82e05b22cc7d4ef5', displayName: 'Ann Lee', emailAddress: 'ann@acme.test' } },
  customfield_10103: { name: 'Due on', value: '2026-12-31' },
  customfield_10104: { name: 'Regions', value: [{ id: '40001', value: 'EU' }, { id: '40002', value: 'US' }] },
  customfield_10105: { name: 'Internal notes', value: 'Only the team sees this', editable: false },
};

const SYSTEM_NAMES = { summary: 'Summary', description: 'Description', issuetype: 'Issue Type', priority: 'Priority', status: 'Status', project: 'Project',
  attachment: 'Attachment', comment: 'Comment' };
const STATUS_CATEGORIES = { new: 'To Do', indeterminate: 'In Progress', done: 'Done' };
/** A seeded issue's status; `statusCategory` ('new' | 'indeterminate' | 'done') is on it only when the seed names one. */
const statusOf = (s) => ({ name: s.status, ...(s.statusCategory ? { statusCategory: { key: s.statusCategory, name: STATUS_CATEGORIES[s.statusCategory] } } : {}) });
/** A6.1: a seeded issue's GET /rest/api/2/issue/<key>, with only the fields asked for (every field for `*all`), renderedFields and
 *  names when expanded, and editmeta (the fields a person may set on this issue: summary, description, priority and each `custom`
 *  entry not `editable: false`; none at all when the seed says `editmeta: false`) when expanded.
 *  `contentOf(attachment)` names an attachment's content address (Task 5); `schemaOf(id)` a field's schema. */
function seededAnswer(s, url, contentOf = () => undefined, schemaOf = () => undefined) {
  const want = new Set((url.searchParams.get('fields') || '').split(','));
  const has = (k) => want.has('*all') || want.has(k);
  const expand = url.searchParams.get('expand') || '';
  const fields = {}; const rendered = {}; const names = {};
  if (has('summary')) fields.summary = s.summary;
  if (has('description')) { fields.description = s.description; rendered.description = s.rendered ?? null; }
  if (has('issuetype')) fields.issuetype = { id: s.type.id, name: s.type.name };
  if (has('priority')) fields.priority = s.priority || null;
  if (has('status')) fields.status = statusOf(s);
  if (has('project')) fields.project = { key: s.project, name: s.projectName };
  if (has('updated')) fields.updated = s.updated;
  if (has('attachment')) fields.attachment = (s.attachments || []).map((a) => ({ id: a.id, filename: a.filename, mimeType: a.mimeType, size: a.size,
    created: a.created, content: contentOf(a) }));
  if (has('comment')) {
    const list = s.comments.slice(0, s.embedded ?? s.comments.length);
    fields.comment = { total: s.comments.length, maxResults: list.length, startAt: 0, comments: list.map((c) => ({ id: c.id, author: c.author, created: c.created,
      body: c.body, ...(c.visibility ? { visibility: c.visibility } : {}) })) };
    rendered.comment = { comments: list.map((c) => ({ id: c.id, body: c.rendered })) };
  }
  for (const [id, c] of Object.entries(s.custom || {})) if (has(id)) { fields[id] = c.value; rendered[id] = c.rendered; names[id] = c.name; }
  for (const k of Object.keys(fields)) names[k] = names[k] || SYSTEM_NAMES[k] || k;
  return { key: s.key, fields, ...(/renderedFields/.test(expand) ? { renderedFields: rendered } : {}), ...(/names/.test(expand) ? { names } : {}),
    ...(/editmeta/.test(expand) ? { editmeta: editmetaOf(s, schemaOf) } : {}) };
}

function editmetaOf(s, schemaOf) {
  const out = { fields: {} };
  if (s.editmeta === false) return out;
  const put = (id, name, extra = {}) => { out.fields[id] = { required: false, schema: schemaOf(id), name, key: id, operations: ['set'], ...extra }; };
  put('summary', 'Summary'); put('description', 'Description'); put('priority', 'Priority', { allowedValues: BASE_FIELDS[2].allowedValues });
  for (const [id, c] of Object.entries(s.custom || {})) if (c.editable !== false) put(id, c.name, c.allowedValues ? { allowedValues: c.allowedValues } : {});
  return out;
}

export async function startFakeJira(o = {}) {
  // refusePropertyPut: a role that may create issues but not edit them (403 on the property PUT); failReadBack: a description
  // read fails (500); refuseIssuetypeEdit: an edit naming issuetype is refused; fail: one request answers that status and body.
  // version: what serverInfo says (Data Center 8.4 added create metadata per project); hangPropertyPut / hangReadBack: that
  // request never gets an answer; staleSearch: a search answers a description that differs from the issue's own;
  // brokenReadBack: a description read answers 200 with a body that is not JSON; noVersionNumbers: serverInfo names only `version`.
  // A6.1: seed — issues the import ops read (SeededIssue in the A6.1 plan); forbid — keys whose read answers 403;
  // extraFields — more entries for /rest/api/2/field (same shape as BASE_FIELDS). Cloud's /search/jql refuses a JQL with no clause
  // before ORDER BY, as Jira Cloud does ("Unbounded JQL queries are not allowed here").
  const opt = { deployment: 'cloud', token: 'tok', email: 'ann@acme.test', refuseToken: false, refuseProperties: false, refusePropertyPut: false,
    failReadBack: false, refuseIssuetypeEdit: false, fail: null, oldCreatemeta: false, requiredField: null, refuseOnUpdate: null, storeCrlf: false,
    version: o.deployment === 'datacenter' ? '9.12.0' : '1001.0.0-SNAPSHOT', hangPropertyPut: false, hangReadBack: false, staleSearch: false,
    brokenReadBack: false, noVersionNumbers: false, seed: [], forbid: [], extraFields: [],
    // Ticket updates: projectStatuses — a project's statuses per issue type; transitionSeed — issues with a status and the transitions
    // they offer (kept apart from A6.1's `seed`, whose issues have another shape); refuseTransition / refuseTransitionsRead — that
    // request answers { status, body }.
    projectStatuses: {}, transitionSeed: [], refuseTransition: null, refuseTransitionsRead: null,
    // A6.1 downloads: redirectTwice — the signed address redirects again; contentElsewhere — an attachment's content URL on another origin; contentStatus — the content route answers that status.
    // mediaStatus — Cloud's signed address answers that status.
    redirectTwice: false, contentElsewhere: false, contentStatus: null, mediaStatus: null,
    // Per attachment (a field of a seeded attachment): metaStatus — its metadata GET /rest/api/2/attachment/<id> answers that status;
    // contentStatus — its content GET (and range GET) answers that status, before the global contentStatus is looked at.
    // Import/export reads: richFields — RICH_FIELD_DEFS join /field and create metadata; createFields — more create-metadata fields
    // (same shape as BASE_FIELDS, plus defaultValue, hasDefaultValue, allowedValues; `required: true` makes a create refuse without
    // them); requiredFields — [{ id, name, schema?, allowedValues?, defaultValue? }], required fields (the singular requiredField
    // is one of them); refuseFields — { id: message }: a create or edit naming that field answers that message; lineLimit — a
    // single-line text field longer than that is refused.
    richFields: false, createFields: [], requiredFields: [], refuseFields: {}, lineLimit: null, ...o };
  const cloud = opt.deployment === 'cloud';
  const auth = cloud ? `Basic ${Buffer.from(`${opt.email}:${opt.token}`).toString('base64')}` : `Bearer ${opt.token}`;
  const requiredDefs = [...(opt.requiredField ? [opt.requiredField] : []), ...opt.requiredFields].map((r) => ({ fieldId: r.id, name: r.name, required: true,
    hasDefaultValue: r.defaultValue !== undefined, ...(r.defaultValue !== undefined ? { defaultValue: r.defaultValue } : {}),
    schema: r.schema || { type: 'option', custom: 'com.atlassian.jira.plugin.system.customfieldtypes:select' }, ...(r.allowedValues ? { allowedValues: r.allowedValues } : {}) }));
  const fields = [...BASE_FIELDS, ...(opt.richFields ? RICH_FIELD_DEFS : []), ...opt.createFields, ...requiredDefs];
  const schemaOf = (id) => [...fields, ...(opt.extraFields || [])].find((f) => f.fieldId === id)?.schema;
  // Every complaint Jira would make about the fields of a create or an edit, all at once: one 400 { errors: { id: message } }.
  // A field the fake has no definition for is stored without a question; BASE_FIELDS ask nothing (the old suites send what they like).
  const isEmpty = (v) => v == null || v === '' || (Array.isArray(v) && !v.length);
  const asked = [...(opt.richFields ? RICH_FIELD_DEFS : []), ...opt.createFields, ...requiredDefs];
  const complaints = (sent, creating) => {
    const errors = {};
    for (const f of asked) {
      const v = sent[f.fieldId];
      if (f.required && (creating ? isEmpty(v) : f.fieldId in sent && isEmpty(v))) { errors[f.fieldId] = `${f.name} is required.`; continue; }
      if (isEmpty(v)) continue;
      if (f.allowedValues) {
        const ok = (x) => f.allowedValues.some((a) => [a.id, a.value, a.name].some((k) => k !== undefined && (k === x || k === x?.id || k === x?.value || k === x?.name)));
        if (![v].flat().every(ok)) errors[f.fieldId] = `Specify a valid value for ${f.name}.`;
      }
    }
    for (const [id, v] of Object.entries(sent)) {
      if (opt.refuseFields[id]) errors[id] = opt.refuseFields[id];
      else if (opt.lineLimit && typeof v === 'string' && /:textfield$/.test(schemaOf(id)?.custom || '') && v.length > opt.lineLimit) {
        errors[id] = `The entered text is too long. It exceeds the allowed limit of ${opt.lineLimit} characters.`;
      }
    }
    return errors;
  };
  const refused = (res, errors) => send(res, 400, { errorMessages: [], errors });
  const issues = new Map();   // key → { key, project, fields, properties, comments }
  const seeded = new Map((opt.seed || []).map((s) => [s.key, s]));
  const requests = [];
  let next = 101;
  // Ticket updates: issues that exist from the start, each with a status and the transitions it offers
  for (const s of opt.transitionSeed) {
    issues.set(s.key, { key: s.key, project: s.project, fields: { summary: s.summary || s.key, description: '', labels: [], status: s.status },
      properties: {}, comments: [], transitions: s.transitions || [] });
  }
  // Cloud keeps descriptions as ADF and answers v2 reads in wiki markup it re-renders: storeCrlf mimics a re-render that is
  // not byte-equal (CRLF, trailing spaces), which the fingerprint must not count as an edit.
  const stored = (text) => (opt.storeCrlf ? `${String(text ?? '').split('\n').join('  \r\n')}\r\n` : String(text ?? ''));
  const send = (res, status, body) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(body === undefined ? '' : JSON.stringify(body)); };
  const gone = (res) => send(res, 404, { errorMessages: ['Issue does not exist or you do not have permission to see it.'], errors: {} });
  let base = '';
  // A6.1: Cloud answers an attachment's content with a 303 to a signed address on another origin, which wants no Authorization header.
  const mediaRequests = [];
  let mediaBase = '';
  const findAttachment = (id) => [...seeded.values()].flatMap((s) => s.attachments || []).find((x) => x.id === id);
  const stream = (res, a, range) => {   // no content-length: the stream cap is what stops a body larger than its metadata said
    const r = /^bytes=(\d*)-(\d*)$/.exec(range || '');
    if (r && (r[1] || r[2])) {   // a range GET: the slice asked for, as Jira's 206
      const from = r[1] === '' ? Math.max(a.body.length - Number(r[2]), 0) : Number(r[1]);
      const to = r[1] === '' || r[2] === '' ? a.body.length - 1 : Math.min(Number(r[2]), a.body.length - 1);
      res.writeHead(206, { 'content-type': a.mimeType, 'content-range': `bytes ${from}-${to}/${a.body.length}` });
      return res.end(a.body.subarray(from, to + 1));
    }
    res.writeHead(200, { 'content-type': a.mimeType });
    res.write(a.body.subarray(0, Math.ceil(a.body.length / 2)));
    return res.end(a.body.subarray(Math.ceil(a.body.length / 2)));
  };
  const media = createServer((req, res) => {
    mediaRequests.push({ path: req.url, auth: req.headers.authorization || null });
    if (req.headers.authorization) return send(res, 400, { error: 'An Authorization header is not allowed here.' });
    const id = (/^\/file\/(\d+)/.exec(req.url) || [])[1];
    if (opt.redirectTwice) { res.writeHead(302, { location: `${mediaBase}/file/${id}?again=1` }); return res.end(); }
    if (opt.mediaStatus) return send(res, opt.mediaStatus, { error: 'The signed address was refused.' });
    const a = findAttachment(id);
    return a ? stream(res, a, req.headers.range) : send(res, 404, {});
  });
  await new Promise((r) => media.listen(0, '127.0.0.1', r));
  mediaBase = `http://127.0.0.1:${media.address().port}`;
  const contentOf = (a) => (opt.contentElsewhere ? `${mediaBase}/file/${a.id}`
    : cloud ? `${base}/rest/api/2/attachment/content/${a.id}` : `${base}/secure/attachment/${a.id}/${encodeURIComponent(a.filename)}`);
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://fake');
    let raw = '';
    for await (const c of req) raw += c;
    const body = raw ? JSON.parse(raw) : undefined;
    const p = url.pathname;
    requests.push({ method: req.method, path: p, query: Object.fromEntries(url.searchParams), body, auth: req.headers.authorization || null });
    if (p === '/rest/api/2/serverInfo') {
      return send(res, 200, { deploymentType: cloud ? 'Cloud' : 'DataCenter', version: opt.version,
        ...(opt.noVersionNumbers ? {} : { versionNumbers: String(opt.version).split('-')[0].split('.').map(Number) }) });
    }
    if (opt.refuseToken || req.headers.authorization !== auth) return send(res, 401, { errorMessages: ['You are not authenticated.'] });
    let m;
    m = /^\/rest\/api\/2\/attachment\/content\/(\d+)$/.exec(p) || /^\/secure\/attachment\/(\d+)\/.+$/.exec(p);
    if (m) {
      const a = findAttachment(m[1]);
      const status = a?.contentStatus || opt.contentStatus;
      if (status) return send(res, status, { errorMessages: ['Not allowed.'], errors: {} });
      if (!a) return send(res, 404, {});
      if (cloud) { res.writeHead(303, { location: `${mediaBase}/file/${a.id}?token=signed` }); return res.end(); }
      return stream(res, a, req.headers.range);
    }
    m = /^\/rest\/api\/2\/attachment\/(\d+)$/.exec(p);
    if (m && req.method === 'GET') {   // an attachment's metadata
      const a = findAttachment(m[1]);
      if (a?.metaStatus) return send(res, a.metaStatus, { errorMessages: ['Not allowed.'], errors: {} });
      if (!a) return send(res, 404, { errorMessages: ['The attachment does not exist.'], errors: {} });
      return send(res, 200, { id: a.id, filename: a.filename, mimeType: a.mimeType, size: a.size, created: a.created, content: contentOf(a) });
    }
    if (opt.fail && req.method === opt.fail.method && p === opt.fail.path) return send(res, opt.fail.status, opt.fail.body);
    if (cloud && p === '/rest/api/2/project/search') return send(res, 200, { values: PROJECTS, isLast: true });
    if (!cloud && p === '/rest/api/2/project') return send(res, 200, PROJECTS);
    // Ticket updates: a project's statuses per issue type (GET /rest/api/2/project/{key}/statuses), the same on Cloud and Data Center
    const ps = /^\/rest\/api\/2\/project\/([^/]+)\/statuses$/.exec(p);
    if (ps) {
      const types = opt.projectStatuses[decodeURIComponent(ps[1])];
      if (!types) return send(res, 404, { errorMessages: [`No project could be found with key '${ps[1]}'.`], errors: {} });
      return send(res, 200, types.map((statuses, i) => ({ id: String(10001 + i), name: `Type ${i + 1}`, subtask: false, statuses })));
    }
    if (p === '/rest/api/2/field') {
      return send(res, 200, [...BASE_FIELDS, ...(opt.richFields ? RICH_FIELD_DEFS : []), ...(opt.extraFields || [])].map((f) => ({ id: f.fieldId, name: f.name, custom: /^customfield_/.test(f.fieldId), schema: f.schema })));
    }
    m = /^\/rest\/api\/2\/issue\/createmeta\/([^/]+)\/issuetypes(?:\/([^/]+))?$/.exec(p);
    if (m) {
      if (opt.oldCreatemeta) return send(res, 404, { errorMessages: ['null for uri'], errors: {} });
      const list = m[2] ? fields : TYPES;
      return send(res, 200, cloud ? { [m[2] ? 'fields' : 'issueTypes']: list, startAt: 0, maxResults: 100, total: list.length }
        : { values: list, startAt: 0, maxResults: 100, total: list.length, isLast: true });
    }
    if (p === '/rest/api/2/issue' && req.method === 'POST') {
      if (body.properties && opt.refuseProperties) {
        return send(res, 400, { errorMessages: [], errors: { properties: "Field 'properties' cannot be set. It is not on the appropriate screen, or unknown." } });
      }
      const errors = complaints(body.fields, true);
      if (Object.keys(errors).length) return refused(res, errors);
      const key = `${body.fields.project.key}-${next++}`;
      issues.set(key, { key, project: body.fields.project.key, fields: { ...body.fields, labels: [...(body.fields.labels || [])], description: stored(body.fields.description) },
        properties: Object.fromEntries((body.properties || []).map((x) => [x.key, x.value])), comments: [] });
      return send(res, 201, { id: String(next), key, self: `${base}/rest/api/2/issue/${key}` });
    }
    m = /^\/rest\/api\/2\/issue\/([^/]+)\/properties\/([^/]+)$/.exec(p);
    if (m) {
      const i = issues.get(m[1]);
      if (!i) return gone(res);
      if (req.method === 'PUT') {
        if (opt.hangPropertyPut) return undefined;   // never answered: close() drops the connection
        if (opt.refusePropertyPut) return send(res, 403, { errorMessages: ['You do not have permission to edit issues in this project.'], errors: {} });
        i.properties[m[2]] = body;
        return send(res, 200, {});
      }
      return m[2] in i.properties ? send(res, 200, { key: m[2], value: i.properties[m[2]] }) : send(res, 404, { errorMessages: ['The property was not found.'] });
    }
    m = /^\/rest\/api\/2\/issue\/([^/]+)\/transitions$/.exec(p);
    if (m) {
      const i = issues.get(m[1]);
      if (!i) return gone(res);
      if (req.method === 'GET') {
        if (opt.refuseTransitionsRead) return send(res, opt.refuseTransitionsRead.status, opt.refuseTransitionsRead.body);
        return send(res, 200, { transitions: i.transitions || [] });
      }
      if (opt.refuseTransition) return send(res, opt.refuseTransition.status, opt.refuseTransition.body);
      const t = (i.transitions || []).find((x) => x.id === body?.transition?.id);
      if (!t) return send(res, 400, { errorMessages: ['Transition id is not valid for this issue.'], errors: {} });
      i.fields.status = t.to;
      if (body.fields?.resolution) i.fields.resolution = body.fields.resolution;
      return send(res, 204);
    }
    m = /^\/rest\/api\/2\/issue\/([^/]+)\/comment$/.exec(p);
    if (m && req.method === 'GET' && seeded.has(m[1])) {
      const s = seeded.get(m[1]);
      const newest = [...s.comments].reverse().slice(0, Number(url.searchParams.get('maxResults')) || 50);
      return send(res, 200, { total: s.comments.length, startAt: 0, maxResults: newest.length, comments: newest.map((c) => ({ id: c.id, author: c.author,
        created: c.created, body: c.body, ...(c.visibility ? { visibility: c.visibility } : {}),
        ...(/renderedBody/.test(url.searchParams.get('expand') || '') ? { renderedBody: c.rendered } : {}) })) });
    }
    if (m) {
      const i = issues.get(m[1]);
      if (!i) return gone(res);
      i.comments.push(body.body);
      return send(res, 201, { id: String(i.comments.length) });
    }
    m = /^\/rest\/api\/2\/issue\/([^/]+)\/editmeta$/.exec(p);
    if (m && req.method === 'GET') {
      if ((opt.forbid || []).includes(m[1])) return send(res, 403, { errorMessages: ['You do not have the permission to see the specified issue.'], errors: {} });
      if (seeded.has(m[1])) return send(res, 200, editmetaOf(seeded.get(m[1]), schemaOf));
      if (!issues.has(m[1])) return gone(res);
      return send(res, 200, { fields: Object.fromEntries(fields.filter((f) => !['project', 'issuetype'].includes(f.fieldId))
        .map((f) => [f.fieldId, { required: f.required, schema: f.schema, name: f.name, key: f.fieldId, operations: ['set'], ...(f.allowedValues ? { allowedValues: f.allowedValues } : {}) }])) });
    }
    m = /^\/rest\/api\/2\/issue\/([^/]+)$/.exec(p);
    if (m) {
      if ((opt.forbid || []).includes(m[1])) return send(res, 403, { errorMessages: ['You do not have the permission to see the specified issue.'], errors: {} });
      if (seeded.has(m[1]) && req.method === 'GET') return send(res, 200, seededAnswer(seeded.get(m[1]), url, contentOf, schemaOf));
      const i = issues.get(m[1]);
      if (!i) return gone(res);
      if (req.method === 'PUT') {
        if (opt.refuseIssuetypeEdit && body.fields && 'issuetype' in body.fields) {
          return send(res, 400, { errorMessages: [], errors: { issuetype: "Field 'issuetype' cannot be set. It is not on the appropriate screen, or unknown." } });
        }
        const errors = complaints(body.fields || {}, false);
        if (opt.refuseOnUpdate && body.fields && opt.refuseOnUpdate.id in body.fields) errors[opt.refuseOnUpdate.id] = opt.refuseOnUpdate.message;
        if (Object.keys(errors).length) return refused(res, errors);
        for (const [k, v] of Object.entries(body.fields || {})) i.fields[k] = k === 'description' ? stored(v) : v;
        for (const op of (body.update && body.update.labels) || []) if (op.add && !i.fields.labels.includes(op.add)) i.fields.labels.push(op.add);
        return send(res, 204);
      }
      if (opt.hangReadBack && /description/.test(url.searchParams.get('fields') || '')) return undefined;
      if (opt.brokenReadBack && /description/.test(url.searchParams.get('fields') || '')) {
        res.writeHead(200, { 'content-type': 'application/json' });
        return res.end('{"key": "SHOP-1');   // cut off: not JSON
      }
      if (opt.failReadBack && /description/.test(url.searchParams.get('fields') || '')) return send(res, 500, { errorMessages: [], errors: {} });
      return send(res, 200, { key: i.key, fields: { ...i.fields, description: i.fields.description, labels: i.fields.labels, summary: i.fields.summary,
        issuetype: i.fields.issuetype, status: i.fields.status, project: { key: i.project } } });
    }
    if ((cloud && p === '/rest/api/2/search/jql') || (!cloud && p === '/rest/api/2/search')) {
      if (cloud && !/\S/.test((url.searchParams.get('jql') || '').replace(/\bORDER\s+BY\b[\s\S]*$/i, ''))) {
        return send(res, 400, { errorMessages: ['Unbounded JQL queries are not allowed here. Please add a search restriction to your query.'], errors: {} });
      }
      if (seeded.size) {
        const q = url.searchParams.get('jql') || '';
        const project = (/project = "([^"]+)"/.exec(q) || [])[1];
        const text = ((/text ~ "([^"]+)"/.exec(q) || [])[1] || '').toLowerCase();
        const open = /statusCategory\s*!=\s*"?Done"?/i.test(q);   // a seed names no statusCategory: it is open
        const all = [...seeded.values()].filter((s) => (!project || s.project === project) && (!text || s.summary.toLowerCase().includes(text))
          && !(open && s.statusCategory === 'done'))
          .sort((a, b) => b.updated.localeCompare(a.updated));
        const max = Number(url.searchParams.get('maxResults')) || 50;
        const start = cloud ? Number(url.searchParams.get('nextPageToken') || 0) : Number(url.searchParams.get('startAt') || 0);
        const page = all.slice(start, start + max).map((s) => ({ key: s.key, fields: { summary: s.summary, status: statusOf(s),
          issuetype: { id: s.type.id, name: s.type.name }, updated: s.updated } }));
        const more = start + page.length < all.length;
        return send(res, 200, cloud ? { issues: page, isLast: !more, ...(more ? { nextPageToken: String(start + page.length) } : {}) }
          : { issues: page, startAt: start, maxResults: max, total: all.length });
      }
      const jql = url.searchParams.get('jql') || '';
      const project = (/project = "([^"]+)"/.exec(jql) || [])[1];
      const label = (/labels = "([^"]+)"/.exec(jql) || [])[1];
      const hits = [...issues.values()].filter((i) => (!project || i.project === project) && (!label || i.fields.labels.includes(label))).reverse()
        .map((i) => ({ key: i.key, fields: { description: `${opt.staleSearch ? 'Excerpt: ' : ''}${i.fields.description}`, labels: i.fields.labels } }));
      return send(res, 200, cloud ? { issues: hits, isLast: true } : { issues: hits, startAt: 0, total: hits.length });
    }
    return send(res, 404, { errorMessages: [`fake Jira: no route ${req.method} ${p}`] });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
  return { base, issues, requests, media: { get base() { return mediaBase; }, requests: mediaRequests },
    close: () => new Promise((r) => { server.closeAllConnections?.(); media.closeAllConnections?.(); media.close(() => server.close(r)); }) };
}
