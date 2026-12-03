// test/github-source-import.test.mjs — github-source's import ops (plans/02-12-26-requirements-import-github-issues-markdo.md §4.1,
// D2, D4–D6): the key format, the repositories, the search of one repository, an issue as a ticket, the criteria rule. Pure unit
// tests with an injected fake fetch (no network, no shim child); every recorded call must be a GET (I5).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import createTaskSource, { IMPORT_FORMAT, criteriaOf } from '../plugins/github-source/connector/index.mjs';
import { ghFetch, ghFetchRaw } from '../plugins/github-source/connector/github-api.mjs';
import { splitCriteria } from '../src/core/requirements/ticket-import.mjs';
import { formatOf } from '../src/core/requirements/trackers.mjs';

// ── harness (as test/github-source-connector.test.mjs) ────────────────────────
function res(status, body, headers = {}) {
  const h = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), String(v)]));
  return { status, ok: status >= 200 && status < 300, headers: { get: (k) => h[k.toLowerCase()] ?? null }, json: async () => body };
}
const memState = () => { const m = new Map(); return { get: async (k) => (m.has(k) ? m.get(k) : null), set: async (k, v) => { m.set(k, v); } }; };
/** Route table fake fetch: [{ match: /re/, reply: res|fn(url) }]. Records calls. */
function fakeFetch(routes) {
  const calls = [];
  const fn = async (url, init = {}) => {
    calls.push({ url: String(url), method: init.method || 'GET', headers: init.headers || {} });
    for (const r of routes) if (r.match.test(String(url))) return typeof r.reply === 'function' ? r.reply(String(url)) : r.reply;
    throw new Error(`unrouted fetch: ${init.method || 'GET'} ${url}`);
  };
  fn.calls = calls;
  return fn;
}
const source = (routes) => {
  const fetch = fakeFetch(routes);
  return { fetch, src: createTaskSource({ apiVersion: 1, config: { token: 'tok' }, state: memState(), log: () => {} }, { fetch }) };
};
const onlyGets = (fetch) => assert.deepEqual([...new Set(fetch.calls.map((c) => c.method))], ['GET'], 'I5: the import ops never write');
const issue = (n, extra = {}) => ({ number: n, title: `Issue ${n}`, html_url: `https://github.com/Octo/Shop/issues/${n}`, state: 'open',
  repository_url: 'https://api.github.com/repos/Octo/Shop', updated_at: '2026-10-25T12:00:00Z', body: `body ${n}`, comments: 0, ...extra });
const comment = (id, extra = {}) => ({ id, user: { login: `user${id}`, type: 'User' }, created_at: '2026-10-20T12:00:00Z', body: `comment ${id}`, ...extra });

test('capabilities: import true with IMPORT_FORMAT; ticketUpdates still true; the format is valid for the host', () => {
  const { src } = source([]);
  assert.deepEqual(src.capabilities(), { writeBack: true, incrementalSync: false, ticketUpdates: true, import: true, export: true,
    importFormat: IMPORT_FORMAT, repoScoped: true, projectWord: 'repository', ticketWord: 'issue', shortName: 'GitHub',
    exportRules: { sectionTargets: ['comment', 'skip'], worcaLabel: false, priority: false, issueTypeOptional: true, editableTitle: true, maxText: 65536 } });
  assert.ok(Object.isFrozen(IMPORT_FORMAT));
  const f = formatOf(IMPORT_FORMAT);
  assert.equal(f.keyPattern, IMPORT_FORMAT.keyPattern, 'the host compiles it and keeps it');
  assert.deepEqual(['octo/shop#12', 'Octo-1/web.site_x#7', 'octo/..#1', 'octo/shop#0', 'SHOP-12', 'octo/shop', '-octo/shop#1'].map((k) => f.re.test(k)),
    [true, true, false, false, false, false, false]);
  assert.deepEqual([f.upperCase, f.oneProject, f.keyExample], [false, true, 'octo/shop#12']);
});

test('importOptions lists /user/repos full names', async () => {
  const { src, fetch } = source([{ match: /\/user\/repos\?per_page=100&sort=updated$/, reply: res(200, [{ full_name: 'Octo/Shop', name: 'Shop' }, { full_name: 'octo/web', name: 'web' }]) }]);
  assert.deepEqual(await src.importOptions(), { projects: [{ value: 'Octo/Shop', label: 'Octo/Shop' }, { value: 'octo/web', label: 'octo/web' }] });
  onlyGets(fetch);
});

test('searchTickets: no project and no reference is [] with no call; a bad project is kind plugin', async () => {
  const { src, fetch } = source([]);
  assert.deepEqual(await src.searchTickets({}), { tickets: [] });
  assert.deepEqual(await src.searchTickets({ search: '12' }), { tickets: [] }, '#N needs a repository');
  assert.equal(fetch.calls.length, 0);
  await assert.rejects(src.searchTickets({ project: '../etc' }), (e) => e.kind === 'plugin');
});

test('searchTickets: a project lists its issues, open and closed, newest first, PRs dropped; the cursor while the raw page is full', async () => {
  const page1 = [...Array.from({ length: 19 }, (_, i) => issue(i + 1)), issue(99, { pull_request: { url: 'x' } })];
  const { src, fetch } = source([
    { match: /\/repos\/octo\/shop\/issues\?.*page=1$/, reply: res(200, page1) },
    { match: /\/repos\/octo\/shop\/issues\?.*page=2$/, reply: res(200, [issue(30, { state: 'closed', state_reason: 'not_planned', type: { id: 5, name: 'Bug' } })]) },
  ]);
  const r1 = await src.searchTickets({ project: 'octo/shop' });
  assert.equal(new URL(fetch.calls[0].url).search, '?state=all&sort=updated&direction=desc&per_page=20&page=1');
  assert.equal(r1.tickets.length, 19, 'the pull request is dropped');
  assert.equal(r1.cursor, '2', 'the raw page was full');
  assert.deepEqual(r1.tickets[0], { key: 'Octo/Shop#1', title: 'Issue 1', url: 'https://github.com/Octo/Shop/issues/1', type: 'Issue', status: 'Open', updatedAt: '2026-10-25T12:00:00Z' });
  const r2 = await src.searchTickets({ project: 'octo/shop', cursor: '2' });
  assert.deepEqual([r2.tickets[0].key, r2.tickets[0].type, r2.tickets[0].status, 'cursor' in r2], ['Octo/Shop#30', 'Bug', 'Closed as not planned', false]);
  onlyGets(fetch);
});

test('searchTickets: words go to /search/issues with repo: and is:issue; the cursor stops at total_count and at 1000', async () => {
  const items = Array.from({ length: 20 }, (_, i) => issue(i + 1));
  let total = 45;
  const { src, fetch } = source([{ match: /\/search\/issues\?/, reply: () => res(200, { total_count: total, items }) }]);
  const r = await src.searchTickets({ project: 'Octo/Shop', search: 'partial cancel' });
  const u = new URL(fetch.calls[0].url);
  assert.equal(u.pathname, '/search/issues');
  assert.deepEqual(Object.fromEntries(u.searchParams), { q: 'repo:Octo/Shop is:issue partial cancel', sort: 'updated', order: 'desc', per_page: '20', page: '1' });
  assert.equal(r.cursor, '2', '20 of 45');
  assert.equal(r.tickets.length, 20);
  assert.equal('cursor' in await src.searchTickets({ project: 'Octo/Shop', search: 'x', cursor: '3' }), false, '60 ≥ 45: the last page');
  total = 5000;
  assert.equal((await src.searchTickets({ project: 'Octo/Shop', search: 'x', cursor: '49' })).cursor, '50');
  assert.equal('cursor' in await src.searchTickets({ project: 'Octo/Shop', search: 'x', cursor: '50' }), false, 'the search API stops at 1000');
  onlyGets(fetch);
});

test('searchTickets: a pasted URL, o/r#N or #N finds one issue in any repository; 404 and a pull request are []', async () => {
  const { src, fetch } = source([
    { match: /\/repos\/other\/repo\/issues\/7$/, reply: res(200, issue(7, { repository_url: 'https://api.github.com/repos/Other/Repo', html_url: 'https://github.com/Other/Repo/issues/7' })) },
    { match: /\/repos\/octo\/shop\/issues\/12$/, reply: res(200, issue(12)) },
    { match: /\/repos\/octo\/shop\/issues\/13$/, reply: res(200, issue(13, { pull_request: {} })) },
    { match: /\/repos\/octo\/shop\/issues\/404$/, reply: res(404, { message: 'Not Found' }) },
  ]);
  assert.deepEqual((await src.searchTickets({ project: 'octo/shop', search: 'https://github.com/other/repo/issues/7' })).tickets.map((t) => t.key), ['Other/Repo#7']);
  assert.deepEqual((await src.searchTickets({ search: 'other/repo#7' })).tickets.map((t) => t.key), ['Other/Repo#7'], 'no project needed');
  assert.deepEqual((await src.searchTickets({ project: 'octo/shop', search: '#12' })).tickets.map((t) => t.key), ['Octo/Shop#12'], '#N uses the selected repo');
  assert.deepEqual(await src.searchTickets({ project: 'octo/shop', search: '13' }), { tickets: [] });
  assert.deepEqual(await src.searchTickets({ project: 'octo/shop', search: '#404' }), { tickets: [] });
  onlyGets(fetch);
});

test('importTicket: the issue as a ticket: key from repository_url, body, newest 50 comments oldest first across pages, Bot and [bot] as app, meta, fingerprint', async () => {
  const all = Array.from({ length: 120 }, (_, i) => comment(i + 1));
  all[118] = comment(119, { user: { login: 'renovate[bot]', type: 'User' } });
  all[119] = comment(120, { user: { login: 'ci', type: 'Bot' } });
  const body = 'Customers want to cancel.\r\n\r\nSee https://github.com/user-attachments/assets/abc\r\n';
  const { src, fetch } = source([
    { match: /\/repos\/octo\/shop\/issues\/12$/, reply: res(200, issue(12, { body, comments: 120, type: { id: 9, name: 'Feature' }, state: 'closed', state_reason: 'completed' })) },
    { match: /\/comments\?per_page=50&page=3$/, reply: res(200, all.slice(100)) },
    { match: /\/comments\?per_page=50&page=2$/, reply: res(200, all.slice(50, 100)) },
  ]);
  const t = await src.importTicket({ key: 'octo/shop#12' });
  assert.deepEqual(fetch.calls.map((c) => new URL(c.url).pathname + new URL(c.url).search),
    ['/repos/octo/shop/issues/12', '/repos/octo/shop/issues/12/comments?per_page=50&page=3', '/repos/octo/shop/issues/12/comments?per_page=50&page=2']);
  assert.deepEqual([t.key, t.url, t.title, t.description, t.criteria, t.commentsTotal, t.restrictedComments, t.attachments],
    ['Octo/Shop#12', 'https://github.com/Octo/Shop/issues/12', 'Issue 12', body, null, 120, 0, []]);
  assert.deepEqual(t.comments.map((c) => c.id), all.slice(70).map((c) => String(c.id)), 'the newest 50, oldest first');
  assert.deepEqual(t.comments[0], { id: '71', author: 'user71', authorKind: 'person', created: '2026-10-20T12:00:00Z', body: 'comment 71' });
  assert.deepEqual(t.comments.slice(-2).map((c) => [c.author, c.authorKind]), [['renovate[bot]', 'app'], ['ci', 'app']]);
  assert.deepEqual(t.meta, { project: 'Octo/Shop', projectName: 'Octo/Shop', type: { id: '9', name: 'Feature' }, status: 'Closed', priority: null });
  assert.equal(t.fingerprint, createHash('sha256').update('Customers want to cancel.\n\nSee https://github.com/user-attachments/assets/abc').digest('hex'));
  onlyGets(fetch);
});

test('importTicket: a few comments are one call; a body with a task list gives task-list criteria; CRLF and LF fingerprint alike', async () => {
  const { src, fetch } = source([
    { match: /\/repos\/octo\/shop\/issues\/1$/, reply: res(200, issue(1, { body: 'Do it.\r\n\r\n- [ ] One\r\n- [x] Two\r\n', comments: 2, user: { login: 'x' } })) },
    { match: /\/repos\/octo\/shop\/issues\/2$/, reply: res(200, issue(2, { body: 'Do it.\n\n- [ ] One\n- [x] Two', comments: 0, title: '' })) },
    { match: /\/issues\/1\/comments\?per_page=50$/, reply: res(200, [comment(1), comment(2, { user: null, body: null })]) },
    { match: /\/issues\/2\/comments\?per_page=50$/, reply: res(200, []) },
  ]);
  const a = await src.importTicket({ key: 'octo/shop#1' });
  const b = await src.importTicket({ key: 'octo/shop#2' });
  assert.deepEqual(a.criteria, { field: { id: 'task-list', name: 'Task list' }, items: ['One', 'Two'] });
  assert.deepEqual(a.comments.map((c) => [c.author, c.authorKind, c.body]), [['user1', 'person', 'comment 1'], ['Someone', 'person', '']]);
  assert.equal(a.fingerprint, b.fingerprint);
  assert.equal(b.title, 'Octo/Shop#2', 'a missing title is the key');
  assert.deepEqual(b.meta.type, null);
  assert.equal(fetch.calls.filter((c) => /comments/.test(c.url)).length, 2);
});

test('importTicket: 404, 410 or a pull request is gone; a malformed key is kind plugin and calls nothing', async () => {
  const { src, fetch } = source([
    { match: /\/issues\/404$/, reply: res(404, { message: 'Not Found' }) },
    { match: /\/issues\/410$/, reply: res(410, { message: 'Gone' }) },
    { match: /\/issues\/5$/, reply: res(200, issue(5, { pull_request: {} })) },
  ]);
  for (const n of [404, 410, 5]) assert.deepEqual(await src.importTicket({ key: `octo/shop#${n}` }), { gone: true }, String(n));
  const before = fetch.calls.length;
  for (const key of ['SHOP-12', 'octo/shop', '../x#1', undefined]) {
    await assert.rejects(src.importTicket({ key }), (e) => e.kind === 'plugin' && /expected owner\/repo#12/.test(e.message), String(key));
  }
  assert.equal(fetch.calls.length, before);
});

// ── Requirements ⇄ GitHub (plan v5 §3.3): linkKey, openOnly, only, fields, attachments ─────────────────────────────────────────
test('linkKey (T3.2): an issue link is a key, www. and a trailing path are fine, a pull request is notIssue, anything else is null; no call', () => {
  const { src, fetch } = source([]);
  const k = (url) => src.linkKey({ url });
  assert.deepEqual(k('https://github.com/Octo/Shop/issues/12'), { key: 'Octo/Shop#12' });
  assert.deepEqual(k('https://www.github.com/octo/shop/issues/12/#issuecomment-5'), { key: 'octo/shop#12' });
  assert.deepEqual(k('https://github.com/octo/shop/issues/12?x=1'), { key: 'octo/shop#12' });
  assert.deepEqual(k('https://github.com/octo/shop/pull/3'), { notIssue: true });
  for (const url of ['https://gist.github.com/octo/abc', 'https://gitlab.com/octo/shop/issues/1', 'https://github.com/octo/shop', 'https://github.com/octo/shop/issues/0',
    'https://github.com/octo/shop/issues/abc', 'https://github.com/octo/../issues/1', 'ftp://github.com/octo/shop/issues/1', 'not a url', '', undefined, 7]) {
    assert.equal(k(url), null, String(url));
  }
  assert.equal(src.linkKey(), null);
  assert.equal(fetch.calls.length, 0);
});

test('importOptions({only}) (T3.2b): each slug is read, the unreadable are left out, the canonical full_name is returned; at most 100, five at a time', async () => {
  let live = 0; let peak = 0;
  const { src, fetch } = source([{ match: /\/repos\//, reply: async (url) => {
    live++; peak = Math.max(peak, live); await new Promise((r) => setTimeout(r, 2)); live--;
    const slug = /\/repos\/(.+)$/.exec(url)[1];
    if (slug === 'octo/hidden') return res(404, { message: 'Not Found' });
    if (slug === 'octo/forbidden') return res(403, { message: 'Resource not accessible' });
    return res(200, { full_name: slug.replace(/^octo/, 'Octo') });
  } }]);
  assert.deepEqual(await src.importOptions({ only: ['octo/shop', 'octo/hidden', 'octo/forbidden', '../x', 'octo/shop', 'octo/web'] }),
    { projects: [{ value: 'Octo/shop', label: 'Octo/shop' }, { value: 'Octo/web', label: 'Octo/web' }] });
  assert.deepEqual(fetch.calls.map((c) => new URL(c.url).pathname).sort(), ['/repos/octo/forbidden', '/repos/octo/hidden', '/repos/octo/shop', '/repos/octo/web']);
  const many = await src.importOptions({ only: Array.from({ length: 150 }, (_, i) => `octo/r${i}`) });
  assert.equal(many.projects.length, 100);
  assert.ok(peak <= 5 && peak > 1, `concurrency ${peak}`);
  onlyGets(fetch);
  const down = source([{ match: /\/repos\//, reply: res(500, {}) }]);
  await assert.rejects(down.src.importOptions({ only: ['octo/shop'] }), (e) => e.kind === 'plugin' && e.status === 500, 'a server error is not "unreadable"');
});

test('searchTickets (T3.3): openOnly lists state=open, never an assignee; #N finds a closed issue; words go to /search/issues', async () => {
  const { src, fetch } = source([
    { match: /\/repos\/octo\/shop\/issues\?/, reply: res(200, [issue(1)]) },
    { match: /\/repos\/octo\/shop\/issues\/12$/, reply: res(200, issue(12, { state: 'closed', state_reason: 'completed' })) },
    { match: /\/search\/issues\?/, reply: res(200, { total_count: 1, items: [issue(3)] }) },
  ]);
  await src.searchTickets({ project: 'octo/shop', openOnly: true });
  const u = new URL(fetch.calls[0].url);
  assert.equal(u.searchParams.get('state'), 'open');
  assert.equal(u.searchParams.has('assignee'), false);
  await src.searchTickets({ project: 'octo/shop', openOnly: false });
  assert.equal(new URL(fetch.calls[1].url).searchParams.get('state'), 'all');
  const r = await src.searchTickets({ project: 'octo/shop', search: '#12', openOnly: true });
  assert.deepEqual([r.tickets[0].key, r.tickets[0].status], ['Octo/Shop#12', 'Closed'], 'any state, whatever openOnly says');
  await src.searchTickets({ project: 'octo/shop', search: 'refund', openOnly: true });
  const q = new URL(fetch.calls.at(-1).url);
  assert.equal(q.pathname, '/search/issues');
  assert.match(q.searchParams.get('q'), /^repo:octo\/shop is:issue refund$/);
  onlyGets(fetch);
});

test('importTicket fields (T3.4): only those with a value, named for the host; knownFields always has the four', async () => {
  const { src } = source([
    { match: /\/issues\/1$/, reply: res(200, issue(1, { labels: [{ name: 'bug' }, 'ui'], assignees: [{ login: 'ann' }, { login: 'bo' }], milestone: { title: 'v2' }, type: { id: 3, name: 'Bug' } })) },
    { match: /\/issues\/2$/, reply: res(200, issue(2, { labels: [], assignees: [], milestone: null })) },
    { match: /\/comments/, reply: res(200, []) },
  ]);
  const a = await src.importTicket({ key: 'octo/shop#1' });
  assert.deepEqual(a.fields, [{ id: 'labels', name: 'Labels', text: 'bug, ui' }, { id: 'assignees', name: 'Assignees', text: '@ann, @bo' },
    { id: 'milestone', name: 'Milestone', text: 'v2' }, { id: 'type', name: 'Issue type', text: 'Bug' }]);
  const b = await src.importTicket({ key: 'octo/shop#2' });
  assert.deepEqual([b.fields, b.fieldsMore], [[], 0]);
  for (const t of [a, b]) assert.deepEqual(t.knownFields, ['labels', 'assignees', 'milestone', 'type']);
  assert.equal(a.fingerprint, createHash('sha256').update('body 1').digest('hex'));
});

// the issue's and its comments' body_html carry the signed links
const ASSET = (host, path, q = '') => `https://${host}${path}${q}`;
const PRIV = (name, sig) => ASSET('private-user-images.githubusercontent.com', `/1/${name}`, `?jwt=${sig}`);
const withHtml = (extra = {}) => issue(7, { created_at: '2026-10-25T12:00:00Z', body_html: `<p><img src="${PRIV('shot.png', 'a')}"> <a href="https://github.com/user-attachments/files/9/report.pdf">r</a>
  <img src="https://evil.example.com/x.png"> <a href="https://github.com/octo/shop/files/5/notes.txt">n</a> <img src="https://camo.githubusercontent.com/zzz"></p>`, comments: 1, ...extra });
const withCommentHtml = (id) => comment(id, { body_html: `<img src="${PRIV('shot.png', 'dup')}"><img src="${PRIV('other.png', 'c')}">` });
const idOf = (url) => 'gh-' + createHash('sha256').update(url).digest('hex').slice(0, 16);

test('importTicket attachments (T3.5): from body_html of the issue and its comments; stable ids, deduplicated names, other hosts never listed', async () => {
  let sig = 'a';
  const { src, fetch } = source([
    { match: /\/repos\/octo\/shop\/issues\/7$/, reply: () => res(200, withHtml({ body_html: withHtml().body_html.replaceAll('jwt=a', `jwt=${sig}`) })) },
    { match: /\/issues\/7\/comments/, reply: res(200, [withCommentHtml(1)]) },
  ]);
  const t = await src.importTicket({ key: 'octo/shop#7' });
  assert.ok(fetch.calls.every((c) => c.headers.accept === 'application/vnd.github.full+json'), 'body_html is asked for');
  assert.deepEqual(t.attachments.map((a) => [a.id, a.name, a.mime, a.bytes]), [
    [idOf('https://private-user-images.githubusercontent.com/1/shot.png'), 'shot.png', 'image/png', null],
    [idOf('https://github.com/user-attachments/files/9/report.pdf'), 'report.pdf', 'application/pdf', null],
    [idOf('https://github.com/octo/shop/files/5/notes.txt'), 'notes.txt', 'text/plain', null],
    [idOf('https://private-user-images.githubusercontent.com/1/other.png'), 'other.png', 'image/png', null]]);
  assert.equal(t.attachments[0].created, '2026-10-25T12:00:00Z', 'the issue date; the comment date for a comment link');
  assert.equal(t.attachments[3].created, '2026-10-20T12:00:00Z');
  assert.equal('attachmentsMore' in t, false);
  sig = 'b';
  const again = await src.importTicket({ key: 'octo/shop#7' });
  assert.deepEqual(again.attachments.map((a) => a.id), t.attachments.map((a) => a.id), 'a new signature is the same file');
  onlyGets(fetch);
});

test('importTicket attachments (T3.5b): the same name twice becomes "name (2).ext"; at most 50, the rest counted', async () => {
  const html = Array.from({ length: 53 }, (_, i) => `<img src="https://user-images.githubusercontent.com/${i}/${i < 2 ? 'a.png' : `f${i}.png`}">`).join('');
  const { src } = source([{ match: /\/issues\/7$/, reply: res(200, issue(7, { body_html: html })) }, { match: /\/comments/, reply: res(200, []) }]);
  const t = await src.importTicket({ key: 'octo/shop#7' });
  assert.deepEqual(t.attachments.slice(0, 3).map((a) => a.name), ['a.png', 'a (2).png', 'f2.png']);
  assert.equal(t.attachments.length, 50);
  assert.equal(t.attachmentsMore, 3);
});

/** A response whose body is a stream of the given chunks. */
const streamRes = (status, chunks, headers = {}) => {
  const h = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), String(v)]));
  return { status, ok: status >= 200 && status < 300, headers: { get: (k) => h[k.toLowerCase()] ?? null },
    body: new ReadableStream({ start(c) { for (const x of chunks) c.enqueue(typeof x === 'string' ? new TextEncoder().encode(x) : x); c.close(); } }) };
};
const redirect = (to) => ({ status: 302, ok: false, headers: { get: (k) => (k.toLowerCase() === 'location' ? to : null) }, body: null });
const SHOT = 'https://private-user-images.githubusercontent.com/1/shot.png';
const PDF = 'https://github.com/user-attachments/files/9/report.pdf';
const htmlRoutes = (extra = []) => [
  { match: /\/repos\/octo\/shop\/issues\/7$/, reply: res(200, withHtml()) },
  { match: /\/issues\/7\/comments/, reply: res(200, [withCommentHtml(1)]) },
  ...extra,
];

test('attachmentAccess (T3.6): a ranged GET on a fresh link; 403 is forbidden, 404 gone; bytes from content-range, else content-length', async () => {
  const { src, fetch } = source(htmlRoutes([
    { match: /shot\.png/, reply: streamRes(206, ['x'], { 'content-range': 'bytes 0-0/2048' }) },
    { match: /report\.pdf/, reply: res(403, {}) },
    { match: /notes\.txt/, reply: streamRes(200, ['hello'], { 'content-length': '5' }) },
    { match: /other\.png/, reply: res(404, {}) },
  ]));
  const t = await src.importTicket({ key: 'octo/shop#7' });
  const [shot, pdf, notes, other] = t.attachments.map((a) => a.id);
  const { access } = await src.attachmentAccess({ key: 'octo/shop#7', ids: [shot, pdf, notes, other, 'gh-0000000000000000'] });
  assert.deepEqual(access, { [shot]: { ok: true, bytes: 2048 }, [pdf]: { ok: false, reason: 'forbidden' }, [notes]: { ok: true, bytes: 5 },
    [other]: { ok: false, reason: 'gone' }, 'gh-0000000000000000': { ok: false, reason: 'gone' } });
  const probe = fetch.calls.find((c) => /shot\.png/.test(c.url));
  assert.equal(probe.headers.range, 'bytes=0-0');
  assert.equal(probe.headers.authorization, undefined, 'an asset request carries no token');
  onlyGets(fetch);
  const big = await src.attachmentAccess({ key: 'octo/shop#7', ids: [shot], maxBytes: 1000 });
  assert.deepEqual(big.access[shot], { ok: false, reason: 'tooLarge', bytes: 2048 });
});

test('downloadAttachment (T3.7): re-reads the link, follows allowed redirects, writes dest; a disallowed host is gone; over maxBytes is tooLarge and leaves no file', async () => {
  const dir = mkdtempSync(join(process.env.TMPDIR || tmpdir(), 'ghdl-'));
  const { src, fetch } = source(htmlRoutes([
    { match: /private-user-images\.githubusercontent\.com\/1\/shot\.png/, reply: () => redirect('https://objects.githubusercontent.com/o/abc?sig=1') },
    { match: /objects\.githubusercontent\.com\/o\/abc/, reply: () => streamRes(200, [new Uint8Array([0x89, 0x50, 0x4e, 0x47]), 'rest'], { 'content-type': 'image/png' }) },
    { match: /user-attachments\/files\/9\/report\.pdf/, reply: () => redirect('https://evil.example.com/steal') },
    { match: /github\.com\/octo\/shop\/files\/5\/notes\.txt/, reply: () => streamRes(200, ['0123456789', '0123456789'], { 'content-type': 'text/plain; charset=utf-8' }) },
    { match: /other\.png/, reply: () => redirect('http://objects.githubusercontent.com/plain') },
  ]));
  const t = await src.importTicket({ key: 'octo/shop#7' });
  const [shot, pdf, notes, other] = t.attachments.map((a) => a.id);
  const dest = join(dir, 'shot.png');
  assert.deepEqual(await src.downloadAttachment({ key: 'octo/shop#7', id: shot, maxBytes: 100, dest }), { name: 'shot.png', mime: 'image/png', bytes: 8 });
  assert.equal(readFileSync(dest).length, 8);
  assert.ok(fetch.calls.filter((c) => /issues\/7$/.test(c.url)).length >= 2, 'the issue is read again for a fresh link');
  assert.ok(fetch.calls.filter((c) => !/api\.github\.com/.test(c.url)).every((c) => c.headers.authorization === undefined), 'no token on an asset or a hop');
  assert.deepEqual(await src.downloadAttachment({ key: 'octo/shop#7', id: pdf, maxBytes: 100, dest: join(dir, 'r.pdf') }), { gone: true }, 'a redirect to another host');
  assert.deepEqual(await src.downloadAttachment({ key: 'octo/shop#7', id: other, maxBytes: 100, dest: join(dir, 'o.png') }), { gone: true }, 'http is refused');
  const big = await src.downloadAttachment({ key: 'octo/shop#7', id: notes, maxBytes: 12, dest: join(dir, 'n.txt') });
  assert.deepEqual([big.tooLarge, big.bytes > 12], [true, true]);
  assert.equal(existsSync(join(dir, 'n.txt')), false, 'the partial file is removed');
  assert.deepEqual(await src.downloadAttachment({ key: 'octo/shop#7', id: 'gh-0000000000000000', maxBytes: 100, dest: join(dir, 'z') }), { gone: true });
  onlyGets(fetch);
});

test('downloadAttachment: a 403 is gone and forbidden; more than three redirects is gone; a link with credentials or a port is never fetched', async () => {
  const dir = mkdtempSync(join(process.env.TMPDIR || tmpdir(), 'ghdl-'));
  const hops = ['https://objects.githubusercontent.com/1', 'https://objects.githubusercontent.com/2', 'https://objects.githubusercontent.com/3', 'https://objects.githubusercontent.com/4'];
  const html = `<img src="https://user-images.githubusercontent.com/1/a.png"><img src="https://user-images.githubusercontent.com/1/b.png"><img src="https://user:pw@user-images.githubusercontent.com/1/c.png"><img src="https://user-images.githubusercontent.com:8443/1/d.png">`;
  const { src, fetch } = source([
    { match: /\/issues\/7$/, reply: res(200, issue(7, { body_html: html })) },
    { match: /\/comments/, reply: res(200, []) },
    { match: /1\/a\.png/, reply: res(403, {}) },
    { match: /1\/b\.png/, reply: redirect(hops[0]) },
    { match: /objects\.githubusercontent\.com\/(\d)/, reply: (u) => redirect(hops[Number(/\/(\d)$/.exec(u)[1])]) },
  ]);
  const t = await src.importTicket({ key: 'octo/shop#7' });
  assert.deepEqual(t.attachments.map((a) => a.name), ['a.png', 'b.png'], 'a URL with credentials or a port is never listed');
  assert.deepEqual(await src.downloadAttachment({ key: 'octo/shop#7', id: t.attachments[0].id, maxBytes: 9, dest: join(dir, 'a') }), { gone: true, forbidden: true });
  assert.deepEqual(await src.downloadAttachment({ key: 'octo/shop#7', id: t.attachments[1].id, maxBytes: 9, dest: join(dir, 'b') }), { gone: true });
  assert.equal(fetch.calls.filter((c) => /objects\./.test(c.url)).length, 3, 'three hops followed, the fourth redirect is not');
  assert.equal(fetch.calls.some((c) => /c\.png|d\.png/.test(c.url)), false);
});

test('criteriaOf (D4): an Acceptance criteria heading is null (the host splits it); else task-list checkboxes outside code; else null', () => {
  assert.equal(criteriaOf('Intro\n\n## Acceptance criteria\n- [ ] One\n- [ ] Two'), null);
  assert.deepEqual(criteriaOf('Intro\n\n- [ ] One \n* [x] Two\n- [ ]   \n- plain item\n+ [ ] Three'),
    { field: { id: 'task-list', name: 'Task list' }, items: ['One', 'Two', 'Three'] });
  assert.equal(criteriaOf('Intro\n\n```md\n- [ ] Not this\n```\n'), null, 'checkboxes in a fenced block are ignored');
  assert.deepEqual(criteriaOf('~~~\n- [ ] no\n~~~\n- [ ] yes').items, ['yes']);
  assert.equal(criteriaOf('Just text.'), null);
  assert.equal(criteriaOf(null), null);
  assert.equal(criteriaOf(Array.from({ length: 40 }, (_, i) => `- [ ] item ${i}`).join('\n')).items.length, 30, 'at most 30');
});

test('criteriaOf heading rule matches ticket-import splitCriteria on the D7 fixtures (parity)', () => {
  const headings = ['## Acceptance criteria', '# Acceptance Criteria #', '**Acceptance criteria**', '**AC:**', '__Acceptance criterion__', 'AC:',
    'Acceptance criteria:', '###### ac', '## Notes', 'Note: these are acceptance criteria', '**Criteria**', 'Acceptance:', '#Acceptance criteria'];
  for (const h of headings) {
    const md = `Intro.\n\n${h}\n- [ ] One\n- [ ] Two\n\nTail.`;
    assert.equal(criteriaOf(md) === null, splitCriteria(md).heading !== null, h);
  }
});

// ── the HTTP layer (github-api.mjs): error kinds, timeout, token scope, ghFetchRaw ─────────────────────────────────────────────
const hangs = (_url, init) => new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(new Error('aborted'))));

test('ghFetch (T3.1): rate limits are rate-limit, other 403s carry the accepted permission, a 422 keeps errors, a hung fetch is network', async () => {
  const kind = async (reply) => {
    const { src } = source([{ match: /\/user\/repos/, reply }]);
    return src.importOptions().catch((e) => e);
  };
  assert.equal((await kind(res(429, { message: 'slow down' }))).kind, 'rate-limit');
  const retry = await kind(res(403, { message: 'Forbidden' }, { 'retry-after': '30' }));
  assert.deepEqual([retry.kind, /30/.test(retry.message)], ['rate-limit', true], 'the message includes the wait');
  assert.equal((await kind(res(403, { message: 'You have exceeded a secondary rate limit.' }))).kind, 'rate-limit');
  assert.equal((await kind(res(403, { message: 'x' }, { 'x-ratelimit-remaining': '0' }))).kind, 'rate-limit');
  const perm = await kind(res(403, { message: 'Resource not accessible' }, { 'x-accepted-github-permissions': 'issues=write', 'x-accepted-oauth-scopes': 'repo' }));
  assert.deepEqual([perm.kind, perm.status, perm.detail, perm.accepted, perm.scopes], ['plugin', 403, 'Resource not accessible', 'issues=write', 'repo']);
  const bad = await kind(res(422, { message: 'Validation Failed', errors: [{ field: 'labels', code: 'invalid' }] }));
  assert.deepEqual([bad.kind, bad.status, bad.errors], ['plugin', 422, [{ field: 'labels', code: 'invalid' }]]);
  assert.deepEqual((await kind(res(422, { message: 'Validation Failed' }))).errors, []);
  assert.equal((await kind(res(401, {}))).kind, 'auth');

  const src = createTaskSource({ apiVersion: 1, config: { token: 'tok' }, state: memState(), log: () => {} }, { fetch: hangs, timeoutMs: 20 });
  assert.equal((await src.importOptions().catch((e) => e)).kind, 'network', 'a hung fetch times out');
});

test('token scope (T3.11): authorization goes to api.github.com only, never to an asset URL or a redirect hop', async () => {
  const seen = [];
  const fetch = async (url, init) => {
    seen.push({ url, authorization: init.headers.authorization, redirect: init.redirect });
    if (url.startsWith('https://api.github.com/')) return new Response(null, { status: 302, headers: { location: 'https://objects.githubusercontent.com/x' } });
    return new Response('{}', { status: 200 });
  };
  const gh = { fetch, get token() { assert.fail('the token is read for a non-API URL'); } };
  await ghFetch({ fetch, token: 'tok' }, '/user/repos').catch(() => {});
  await ghFetch(gh, 'https://github.com/user-attachments/assets/abc');
  await ghFetchRaw(gh, 'https://objects.githubusercontent.com/x');
  const hop = await ghFetchRaw({ fetch, token: 'tok' }, 'https://api.github.com/repos/o/r/issues/assets/1');
  assert.equal(hop.status, 302, 'the redirect is not followed');
  await ghFetchRaw(gh, hop.headers.get('location'));
  assert.deepEqual(seen.map((s) => [new URL(s.url).host, s.authorization]), [
    ['api.github.com', 'Bearer tok'], ['github.com', undefined], ['objects.githubusercontent.com', undefined],
    ['api.github.com', 'Bearer tok'], ['objects.githubusercontent.com', undefined]]);
  assert.deepEqual(seen.slice(2).map((s) => s.redirect), ['manual', 'manual', 'manual']);
});

test('ghFetchRaw (T3.12): the timeout covers the headers only; a body arriving after it still completes', async () => {
  const fetch = async (_url, init) => {
    const body = new ReadableStream({ start(c) { setTimeout(() => { c.enqueue(new TextEncoder().encode('late body')); c.close(); }, 50); } });
    init.signal.addEventListener('abort', () => assert.fail('the timer outlived the headers'));
    return new Response(body, { status: 200 });
  };
  const r = await ghFetchRaw({ fetch, token: 'tok', timeoutMs: 20 }, 'https://github.com/user-attachments/assets/abc');
  assert.equal(await r.text(), 'late body');
  const err = await ghFetchRaw({ fetch: hangs, token: 'tok', timeoutMs: 20 }, 'https://github.com/x').catch((e) => e);
  assert.equal(err.kind, 'network', 'no headers in time');
});

test('searchTickets (M1): a reference whose repository or number is not well formed never reaches the API', async () => {
  const { src, fetch } = source([]);
  for (const search of ['../user?x=#1', 'https://github.com/../user/issues/1', 'octo/shop#12345678901', 'octo/shop#0']) {
    assert.deepEqual(await src.searchTickets({ project: 'octo/shop', search }), { tickets: [] }, search);
  }
  assert.equal(fetch.calls.length, 0);
});

test('importTicket (M3): a malformed percent escape in a file name keeps the raw name and does not stop the import', async () => {
  const html = '<img src="https://user-images.githubusercontent.com/1/%E0%A4%A.png"><img src="https://user-images.githubusercontent.com/2/ok%20name.png">';
  const { src } = source([{ match: /\/issues\/7$/, reply: res(200, issue(7, { body_html: html })) }, { match: /\/comments/, reply: res(200, []) }]);
  const t = await src.importTicket({ key: 'octo/shop#7' });
  assert.deepEqual(t.attachments.map((a) => a.name), ['%E0%A4%A.png', 'ok name.png']);
});
