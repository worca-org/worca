// test/github-source-export.test.mjs — github-source's export ops (plan v5 §3.3, Step 7): live lists, a pre-check against fresh
// lists (no write on a refusal), create / update / comment with GitHub's refusals mapped to field ids, permission denial and
// the hidden marker. The stateful fake (test/helpers/fake-github-issues.mjs) is the connector's `fetch`; no network.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import createTaskSource from '../plugins/github-source/connector/index.mjs';
import { refusalsOf422 } from '../plugins/github-source/connector/github-api.mjs';
import { withMarker } from '../plugins/github-source/connector/issue-body.mjs';
import { fakeGithubIssues } from './helpers/fake-github-issues.mjs';

const memState = () => { const m = new Map(); return { get: async (k) => (m.has(k) ? m.get(k) : null), set: async (k, v) => { m.set(k, v); } }; };
const SEED = { repo: 'Acme/API', number: 7, state: 'open', title: 'Cancel orders', body: 'old body', labels: ['bug'], assignees: ['alice'], milestone: 2, type: 'Bug' };
function world(o = {}) {
  const gh = fakeGithubIssues({ labels: ['bug', 'docs'], assignees: ['alice', 'bob'], issueTypes: { acme: ['Bug', 'Task'] },
    milestones: [{ number: 2, title: 'Old', state: 'closed' }, { number: 3, title: 'Q4' }], issues: [SEED], ...o });
  return { gh, src: createTaskSource({ apiVersion: 1, config: { token: 'tok' }, state: memState(), log: () => {} }, { fetch: gh.fetch }) };
}
const writes = (gh) => gh.requests.filter((r) => r.method !== 'GET');
const byId = (r, id) => r.settable.find((f) => f.id === id);
const values = (list) => list.map((a) => a.value);
const newTicket = (extra = {}, more = {}) => ({ ticket: { project: 'acme/api', issueType: '', title: 'Cancel an order', marker: 'F-1:abc',
  fields: [{ id: 'description', text: 'Spec\n\nFrom Worca F-1 · v2' }], extra, ...more } });

test('T7.1 exportFields({key}): each list has current; a closed current milestone is allowed; gh-type only when the org has types', async () => {
  const { src } = world();
  const r = await src.exportFields({ key: 'acme/api#7' });
  assert.deepEqual([r.key, r.projectKey, r.projectUrl, r.issueType, r.issueTypeName], ['Acme/API#7', 'Acme/API', 'https://github.com/Acme/API', 'Bug', 'Bug']);
  assert.deepEqual([r.targets, r.required, r.fields, r.names], [[], [], [], {}]);
  assert.deepEqual(r.settable.map((f) => f.id), ['gh-labels', 'gh-assignees', 'gh-milestone', 'gh-type']);
  assert.deepEqual(byId(r, 'gh-labels').current, ['bug']);
  assert.deepEqual(byId(r, 'gh-assignees').current, ['alice']);
  assert.equal(byId(r, 'gh-milestone').current, '2');
  assert.equal(byId(r, 'gh-type').current, 'Bug');
  assert.deepEqual(values(byId(r, 'gh-milestone').allowed), ['3', '2'], 'open milestones, then the closed current one');
  assert.deepEqual(byId(r, 'gh-milestone').allowed.at(-1), { value: '2', label: 'Old' });
  assert.deepEqual(byId(r, 'gh-assignees').allowed, [{ value: 'alice', label: '@alice' }, { value: 'bob', label: '@bob' }]);
  assert.equal(byId(r, 'gh-labels').multi, true);
  assert.ok(!('allowedCut' in byId(r, 'gh-labels')));
  const none = world({ issueTypes: {} });
  assert.deepEqual((await none.src.exportFields({ key: 'acme/api#7' })).settable.map((f) => f.id), ['gh-labels', 'gh-assignees', 'gh-milestone'], 'a 404 on /orgs/acme/issue-types: no types');
});

test('T7.1 an issue that is not there is { gone: true }; a missing current value is allowed too', async () => {
  const { src } = world({ issues: [{ ...SEED, labels: ['retired'] }] });
  assert.deepEqual(await src.exportFields({ key: 'acme/api#99' }), { gone: true });
  assert.deepEqual(values(byId(await src.exportFields({ key: 'acme/api#7' }), 'gh-labels').allowed), ['bug', 'docs', 'retired']);
});

test('exportFields({project}): no gh-type, no current, the issue type echoed', async () => {
  const { src, gh } = world();
  const r = await src.exportFields({ project: 'acme/api', issueType: 'Task' });
  assert.deepEqual(r.settable.map((f) => f.id), ['gh-labels', 'gh-assignees', 'gh-milestone']);
  assert.ok(r.settable.every((f) => !('current' in f)));
  assert.deepEqual([r.projectKey, r.issueType, r.issueTypeName, 'key' in r], ['acme/api', 'Task', 'Task', false], 'the project as the picker gave it');
  assert.deepEqual(values(byId(r, 'gh-milestone').allowed), ['3'], 'open milestones only');
  assert.ok(!gh.requests.some((q) => q.path.includes('issue-types')), 'the type is the create target: not read');
});

test('T7.2 a label added between two reads shows in the second read', async () => {
  const { src, gh } = world();
  assert.deepEqual(values(byId(await src.exportFields({ project: 'acme/api' }), 'gh-labels').allowed), ['bug', 'docs']);
  gh.labels('Acme/API').push('urgent');
  assert.deepEqual(values(byId(await src.exportFields({ project: 'acme/api' }), 'gh-labels').allowed), ['bug', 'docs', 'urgent']);
});

test('T7.3 a list that cannot be read throws', async () => {
  const { src, gh } = world();
  gh.script.push({ method: 'GET', path: '/repos/Acme/API/labels', status: 500, body: { message: 'boom' } });
  await assert.rejects(src.exportFields({ key: 'acme/api#7' }), (e) => e.kind === 'plugin' && e.status === 500);
});

test('exportFields: a list read at most 10 pages is allowedCut', async () => {
  const labels = Array.from({ length: 1001 }, (_, n) => `l${n}`);
  const { src, gh } = world({ labels });
  const r = await src.exportFields({ project: 'acme/api' });
  assert.equal(byId(r, 'gh-labels').allowedCut, true);
  assert.equal(byId(r, 'gh-labels').allowed.length, 1000);
  assert.equal(gh.requests.filter((q) => q.path.endsWith('/labels')).length, 10);
  assert.ok(!('allowedCut' in byId(r, 'gh-assignees')));
});

test('T7.4 exportOptions({only}) drops a repository that is not there and returns the canonical case', async () => {
  const { src } = world();
  const r = await src.exportOptions({ only: ['acme/api', 'acme/missing'] });
  assert.deepEqual(r, { projects: [{ value: 'Acme/API', label: 'Acme/API' }], issueTypes: [], priorities: [], doneStatus: null });
  assert.deepEqual((await src.exportOptions()).projects.map((p) => p.value), ['Acme/API', 'Acme/Web']);
  const typed = await src.exportOptions({ project: 'acme/api' });
  assert.deepEqual(typed.issueTypes, [{ value: 'Bug', label: 'Bug' }, { value: 'Task', label: 'Task' }]);
  assert.deepEqual((await world({ issueTypes: { acme: [{ name: 'Bug' }, { name: 'Old', is_enabled: false }] } }).src.exportOptions({ project: 'Acme/API' })).issueTypes, [{ value: 'Bug', label: 'Bug' }]);
});

test('T7.5 createTicket: the POST holds title, the description with its marker and the picked values; ticket.labels is ignored', async () => {
  const { src, gh } = world();
  const r = await src.createTicket(newTicket({ 'gh-labels': ['bug'], 'gh-assignees': ['bob'], 'gh-milestone': '3' }, { issueType: 'Task', labels: ['worca'], priority: 'High' }));
  assert.deepEqual(writes(gh).map((q) => [q.method, q.path]), [['POST', '/repos/acme/api/issues']]);
  assert.deepEqual(writes(gh)[0].body, { title: 'Cancel an order', body: withMarker('Spec\n\nFrom Worca F-1 · v2', 'F-1:abc'),
    labels: ['bug'], assignees: ['bob'], milestone: 3, type: 'Task' });
  assert.deepEqual([r.key, r.url, 'notApplied' in r], ['Acme/API#8', 'https://github.com/Acme/API/issues/8', false]);
  assert.match(r.fingerprint, /^[0-9a-f]{64}$/);
});

test('T7.5 createTicket sends nothing it was not given', async () => {
  const { src, gh } = world();
  await src.createTicket(newTicket({ 'gh-labels': [], 'gh-milestone': null }));
  assert.deepEqual(Object.keys(writes(gh)[0].body), ['title', 'body']);
});

test('T7.5 a label that is not in the fresh list is a refusal and no POST is made', async () => {
  const { src, gh } = world();
  const r = await src.createTicket(newTicket({ 'gh-labels': ['bug', 'nope'], 'gh-milestone': '9' }));
  assert.deepEqual(r.refusals.map((x) => [x.id, x.name]), [['gh-labels', 'Labels'], ['gh-milestone', 'Milestone']]);
  assert.match(r.refusals[0].message, /nope/);
  assert.deepEqual(r.refused, { field: 'gh-labels', message: r.refusals[0].message });
  assert.deepEqual(writes(gh), []);
  const late = await src.createTicket(newTicket({ 'gh-labels': ['BUG'] }));
  assert.equal(late.key, 'Acme/API#8', 'GitHub reads a label case-insensitively');
});

test('T7.5 an issue type the organisation does not have is a gh-type refusal with no POST', async () => {
  const { src, gh } = world();
  const r = await src.createTicket(newTicket({}, { issueType: 'Epic' }));
  assert.equal(r.refused.field, 'gh-type');
  assert.deepEqual(writes(gh), []);
});

test('T7.5 a 422 from GitHub is mapped to the field; a string entry has no id', async () => {
  const { src, gh } = world();
  gh.script.push({ method: 'POST', path: /\/issues$/, status: 422, once: true, body: { message: 'Validation Failed', errors: [{ resource: 'Issue', field: 'milestone', code: 'invalid' }] } });
  const r = await src.createTicket(newTicket({ 'gh-milestone': '3' }));
  assert.deepEqual(r.refusals, [{ id: 'gh-milestone', name: 'Milestone', message: 'GitHub does not accept this milestone.' }]);
  assert.deepEqual(r.refused, { field: 'gh-milestone', message: 'GitHub does not accept this milestone.' });
  gh.script.push({ method: 'POST', path: /\/issues$/, status: 422, once: true, body: { message: 'Validation Failed', errors: ['Something odd'] } });
  const s = await src.createTicket(newTicket());
  assert.deepEqual(s.refusals, [{ id: null, name: 'Issue', message: 'Something odd' }]);
  assert.deepEqual(s.refused, { field: null, message: 'Something odd' });
});

test('refusalsOf422: field ids, fallback messages, strings, detail and the body', () => {
  const m = (field, code, message) => refusalsOf422([{ resource: 'Issue', field, code, ...(message ? { message } : {}) }]).refusals[0];
  assert.deepEqual([m('labels', 'invalid').id, m('assignees', 'invalid').id, m('type', 'invalid').id, m('title', 'missing_field').id, m('other', 'invalid').id],
    ['gh-labels', 'gh-assignees', 'gh-type', 'title', null]);
  assert.equal(m('labels', 'missing').message, 'This label no longer exists in the repository.');
  assert.equal(m('title', 'missing_field').message, 'GitHub needs a value for title.');
  assert.equal(m('assignees', 'already_exists').message, 'GitHub already has this assignee.');
  assert.equal(m('milestone', 'custom').message, 'GitHub refused this milestone.');
  assert.equal(m('milestone', 'invalid', 'Milestone is closed').message, 'Milestone is closed');
  assert.deepEqual(refusalsOf422([], 'Validation Failed'), { refusals: [{ id: null, name: 'Issue', message: 'Validation Failed' }], bodyTooLong: false });
  assert.deepEqual(refusalsOf422([{ field: 'body', code: 'custom' }], 'x'), { refusals: [], bodyTooLong: true });
});

test('T7.6 a 403 is a denial with the permission the token needs; a secondary rate limit throws', async () => {
  const { src, gh } = world();
  const deny = (headers) => gh.script.push({ method: 'POST', path: /\/issues$/, status: 403, once: true, headers, body: { message: 'Resource not accessible by personal access token' } });
  deny({ 'x-accepted-github-permissions': 'issues=write' });
  assert.deepEqual(await src.createTicket(newTicket()), { denied: { permission: 'Issues: Read and write', message: 'Resource not accessible by personal access token' } });
  deny({ 'x-accepted-oauth-scopes': 'repo' });
  assert.equal((await src.createTicket(newTicket())).denied.permission, 'repo (or public_repo for a public repository)');
  deny({});
  assert.equal((await src.createTicket(newTicket())).denied.permission, 'Issues: Read and write');
  assert.equal(gh.requests.filter((q) => q.method === 'POST').length, 3);
  gh.script.push({ method: 'POST', path: /\/issues$/, status: 403, once: true, body: { message: 'You have exceeded a secondary rate limit.' } });
  await assert.rejects(src.createTicket(newTicket()), (e) => e.kind === 'rate-limit');
});

test('T7.6 a timeout is network', async () => {
  const src = createTaskSource({ apiVersion: 1, config: { token: 'tok' }, state: memState(), log: () => {} },
    { fetch: (url, init) => new Promise((_, rej) => init.signal.addEventListener('abort', () => rej(new Error('aborted')))), timeoutMs: 5 });
  await assert.rejects(src.createTicket(newTicket()), (e) => e.kind === 'network');
});

test('T7.7 updateTicket PATCHes the body and only the extra keys present; never title, state, labels or the type', async () => {
  const { src, gh } = world();
  const r = await src.updateTicket({ key: 'acme/api#7', ticket: { title: 'New title', issueType: 'Task', labels: ['x'], priority: 'High',
    fields: [{ id: 'description', text: 'new body' }], extra: { 'gh-assignees': ['bob'] } } });
  assert.deepEqual(writes(gh).map((q) => [q.method, q.path, q.body]), [['PATCH', '/repos/acme/api/issues/7', { body: 'new body', assignees: ['bob'] }]]);
  assert.deepEqual([r.key, 'notApplied' in r], ['Acme/API#7', false]);
  assert.equal(gh.issue('Acme/API', 7).body, 'new body', 'no marker is added');
  assert.equal(gh.issue('Acme/API', 7).title, 'Cancel orders');
  assert.match(r.fingerprint, /^[0-9a-f]{64}$/);
});

test('T7.7 clears: milestone null, labels []', async () => {
  const { src, gh } = world();
  const r = await src.updateTicket({ key: 'Acme/API#7', ticket: { fields: [{ id: 'description', text: 'b' }], extra: { 'gh-milestone': null, 'gh-labels': [], 'gh-type': null } } });
  assert.deepEqual(writes(gh)[0].body, { body: 'b', milestone: null, labels: [], type: null });
  assert.deepEqual(gh.requests.map((q) => q.method), ['PATCH'], 'a clear needs no read');
  assert.ok(!('notApplied' in r));
  assert.deepEqual([gh.issue('Acme/API', 7).milestone, gh.issue('Acme/API', 7).labels], [null, []]);
});

test('T7.7 a refusal before the PATCH: a value outside the fresh list; the current value is fine', async () => {
  const { src, gh } = world();
  const bad = await src.updateTicket({ key: 'acme/api#7', ticket: { fields: [{ id: 'description', text: 'b' }], extra: { 'gh-labels': ['nope'] } } });
  assert.equal(bad.refused.field, 'gh-labels');
  const ok = await src.updateTicket({ key: 'acme/api#7', ticket: { fields: [{ id: 'description', text: 'b' }], extra: { 'gh-milestone': '2', 'gh-labels': ['bug', 'docs'] } } });
  assert.equal(ok.key, 'Acme/API#7', 'the closed current milestone is not a refusal');
  assert.deepEqual(writes(gh).map((q) => q.method), ['PATCH']);
  const gone = await src.updateTicket({ key: 'acme/api#99', ticket: { fields: [{ id: 'description', text: 'b' }], extra: { 'gh-labels': ['bug'] } } });
  assert.deepEqual(gone, { gone: true });
});

test('T7.7 a 404 on the PATCH: readable is a denial, not readable is gone', async () => {
  const { src, gh } = world();
  gh.script.push({ method: 'PATCH', path: '/repos/acme/api/issues/7', status: 404, once: true, body: { message: 'Not Found' } });
  const readable = await src.updateTicket({ key: 'acme/api#7', ticket: { fields: [{ id: 'description', text: 'b' }] } });
  assert.deepEqual(readable, { denied: { permission: 'Issues: Read and write', message: 'Not Found' } });
  gh.script.push({ method: 'PATCH', path: '/repos/acme/api/issues/7', status: 404, once: true, body: { message: 'Not Found' } },
    { method: 'GET', path: '/repos/acme/api/issues/7', status: 404, once: true, body: { message: 'Not Found' } });
  assert.deepEqual(await src.updateTicket({ key: 'acme/api#7', ticket: { fields: [{ id: 'description', text: 'b' }] } }), { gone: true });
});

test('T7.8 a 422 on the body is tooLong', async () => {
  const { src } = world();
  const long = 'x'.repeat(65537);
  assert.deepEqual(await src.createTicket({ ticket: { ...newTicket().ticket, fields: [{ id: 'description', text: long }] } }), { tooLong: true });
  assert.deepEqual(await src.updateTicket({ key: 'acme/api#7', ticket: { fields: [{ id: 'description', text: long }] } }), { tooLong: true });
});

test('T7.9 findTicket finds a lost create by its marker; the fingerprint is the same everywhere', async () => {
  const { src, gh } = world({ issues: [SEED, { repo: 'Acme/API', number: 8, state: 'open', body: 'no marker', labels: ['bug'] }] });
  const made = await src.createTicket(newTicket({ 'gh-labels': ['docs'] }));
  const hit = await src.findTicket({ project: 'acme/api', label: 'ignored', marker: 'F-1:abc' });
  assert.deepEqual(hit, { key: made.key, url: made.url, fingerprint: made.fingerprint, lastLine: 'From Worca F-1 · v2', marker: 'F-1:abc', labels: ['docs'] });
  assert.match(hit.lastLine, /^From Worca F-1 ·/);
  assert.equal((await src.ticketState({ key: made.key })).fingerprint, made.fingerprint);
  assert.equal((await src.importTicket({ key: made.key })).fingerprint, made.fingerprint);
  assert.equal(await src.findTicket({ project: 'acme/api', label: '', marker: 'F-2:zzz' }), null);
  const list = gh.requests.find((q) => q.path === '/repos/acme/api/issues' && q.method === 'GET');
  assert.deepEqual(list.query, { state: 'all', sort: 'created', direction: 'desc', per_page: '30' });
});

test('ticketState: exists with the url and the fingerprint; { exists: false } when gone', async () => {
  const { src } = world();
  const s = await src.ticketState({ key: 'acme/api#7', fields: [{ id: 'description' }] });
  assert.deepEqual([s.exists, s.url], [true, 'https://github.com/Acme/API/issues/7']);
  assert.match(s.fingerprint, /^[0-9a-f]{64}$/);
  assert.deepEqual(await src.ticketState({ key: 'acme/api#99' }), { exists: false });
});

test('T7.10 commentTicket posts the body; 403 is denied; 422 on the body is tooLong; gone', async () => {
  const { src, gh } = world();
  assert.deepEqual(await src.commentTicket({ key: 'acme/api#7', body: 'hello' }), { ok: true });
  assert.deepEqual(gh.issue('Acme/API', 7).comments, ['hello']);
  gh.script.push({ method: 'POST', path: /comments$/, status: 403, once: true, headers: { 'x-accepted-github-permissions': 'issues=write' }, body: { message: 'nope' } });
  assert.deepEqual(await src.commentTicket({ key: 'acme/api#7', body: 'again' }), { denied: { permission: 'Issues: Read and write', message: 'nope' } });
  assert.deepEqual(await src.commentTicket({ key: 'acme/api#7', body: 'x'.repeat(65537) }), { tooLong: true });
  assert.deepEqual(await src.commentTicket({ key: 'acme/api#99', body: 'hello' }), { gone: true });
  // M2: a 422 that is not about the body is a failure, never an answer the host could take for a posted comment
  gh.script.push({ method: 'POST', path: /comments$/, status: 422, once: true, body: { message: 'Validation Failed', errors: [{ resource: 'IssueComment', field: 'data', code: 'invalid' }] } });
  await assert.rejects(src.commentTicket({ key: 'acme/api#7', body: 'odd' }), (e) => e.kind === 'plugin' && /refused the comment/.test(e.message));
});

test('T7.11 (s1) without push access the values are dropped and createTicket says which', async () => {
  const { src, gh } = world();
  gh.noPush = true;
  const r = await src.createTicket(newTicket({ 'gh-labels': ['bug'], 'gh-milestone': '3' }));
  assert.deepEqual(r.notApplied, ['gh-labels', 'gh-milestone']);
  const u = await src.updateTicket({ key: r.key, ticket: { fields: [{ id: 'description', text: 'b' }], extra: { 'gh-assignees': ['bob'], 'gh-labels': [] } } });
  assert.deepEqual(u.notApplied, ['gh-assignees'], 'an emptied list that is already empty took');
});

test('a bad key or project is kind plugin and makes no call', async () => {
  const { src, gh } = world();
  await assert.rejects(src.createTicket({ ticket: { project: '../etc', title: 't' } }), (e) => e.kind === 'plugin');
  await assert.rejects(src.updateTicket({ key: 'SHOP-1', ticket: {} }), (e) => e.kind === 'plugin');
  await assert.rejects(src.exportFields({}), (e) => e.kind === 'plugin');
  assert.equal(gh.requests.length, 0);
});
