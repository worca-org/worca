// test/github-source-import.test.mjs — github-source's Requirements import (plans/requirements-a61-design.md §4; the FEAT-2 plan
// D1, D8, D9, D15): searchTickets / importTicket / downloadAttachment against a fake GitHub (test/helpers/fake-github-issues.mjs),
// in process with an injected fetch. The fake also answers the file hosts and keeps their requests.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import createTaskSource, { parseIssueRef, REPO_CHUNK, fingerprintOf } from '../plugins/github-source/connector/index.mjs';
import { findAttachments, probeAttachments, attachmentUrl } from '../plugins/github-source/connector/github-attachments.mjs';
import { downloadTo, fetchChecked, allowedUrl } from '../plugins/github-source/connector/github-download.mjs';
import { fakeGithubIssues } from './helpers/fake-github-issues.mjs';
import { GITHUB_REF_ROWS } from './helpers/ticket-ref-fixtures.mjs';

const COVER = ['Octo/Hello', 'octo/world'];
const site = (o = {}) => {
  const gh = fakeGithubIssues({ token: 'tok', ...o });
  const src = createTaskSource({ apiVersion: 1, config: { token: 'tok' }, log: () => {}, state: { get: async () => null, set: async () => {} } }, { fetch: gh.fetch });
  return { gh, src };
};
const searches = (gh) => gh.requests.filter((r) => r.path === '/search/issues');
const tmp = () => mkdtempSync(join(tmpdir(), 'worca-gh-import-'));
const ASSET = 'https://github.com/user-attachments/assets/11111111-2222-3333-4444-555555555555';
const PDF = 'https://github.com/octo/hello/files/9001/spec.pdf';
const img = (url, type = 'image/png', size = 2048) => new Response(null, { status: 206, headers: { 'content-type': type, 'content-range': `bytes 0-0/${size}` } });

test('capabilities say import and the github-issue id; the manifest declares the covered-projects scope', () => {
  const { src } = site();
  assert.deepEqual(src.capabilities(), { writeBack: true, incrementalSync: false, ticketUpdates: true, import: true, ticketRef: 'github-issue' });
  const manifest = JSON.parse(readFileSync(new URL('../plugins/github-source/worca-cc-plugin.json', import.meta.url), 'utf8'));
  assert.equal(manifest.taskSources[0].importScope, 'projects');
});

test('the connector reads ids as the shared grammar does (one fixture table)', () => {
  for (const { text, key } of GITHUB_REF_ROWS) {
    const r = parseIssueRef(text, '');
    assert.equal(r ? `${r.repo}#${r.number}` : null, key, text);
  }
});

test('importOptions answers the covered list without a call', async () => {
  const { src, gh } = site();
  assert.deepEqual(await src.importOptions({ projects: COVER }), { projects: [{ value: 'Octo/Hello', label: 'Octo/Hello' }, { value: 'octo/world', label: 'octo/world' }] });
  assert.deepEqual(await src.importOptions({}), { projects: [] });
  assert.equal(gh.requests.length, 0);
});

const ISSUES = [
  { repo: 'Octo/Hello', number: 1, state: 'open', title: 'Login loop', body: 'redirect loop after logout', updated_at: '2026-10-03T00:00:00Z' },
  { repo: 'Octo/Hello', number: 2, state: 'closed', title: 'Login typo', body: '', updated_at: '2026-10-04T00:00:00Z' },
  { repo: 'Octo/Hello', number: 3, state: 'open', title: 'Login PR', body: '', pull_request: true, updated_at: '2026-10-05T00:00:00Z' },
  { repo: 'octo/world', number: 4, state: 'open', title: 'Login world', body: '', updated_at: '2026-10-02T00:00:00Z' },
  { repo: 'other/secret', number: 5, state: 'open', title: 'Login secret', body: '', updated_at: '2026-10-06T00:00:00Z' },
];

test('search lists open issues only, in the covered repositories, in one call for up to ten repositories', async () => {
  const { src, gh } = site({ issues: ISSUES });
  const r = await src.searchTickets({ projects: COVER, search: 'login' });
  assert.deepEqual(r.tickets.map((t) => t.key), ['Octo/Hello#1', 'octo/world#4'], 'most recently updated first; the closed issue and the pull request never appear');
  assert.equal(r.cursor, undefined);
  assert.equal(searches(gh).length, 1);
  const q = searches(gh)[0].query;
  assert.match(q.q, /login/); assert.match(q.q, /is:issue/); assert.match(q.q, /is:open/); assert.match(q.q, /repo:Octo\/Hello/); assert.match(q.q, /repo:octo\/world/);
  assert.match(q.q, /in:title,body/);
  assert.deepEqual([q.sort, q.order, q.per_page, q.page], ['updated', 'desc', '20', '1']);
  assert.deepEqual(r.tickets[0], { key: 'Octo/Hello#1', title: 'Login loop', url: 'https://github.com/Octo/Hello/issues/1', type: null, status: 'Open', updatedAt: '2026-10-03T00:00:00Z' });
});

test('search stays in the covered repositories: a qualifier typed in the words never widens them; none covered finds nothing', async () => {
  const { src, gh } = site({ issues: ISSUES });
  const r = await src.searchTickets({ projects: COVER, search: 'login repo:other/secret' });
  assert.equal(r.tickets.some((t) => /other\/secret/.test(t.key)), false);
  assert.deepEqual(await src.searchTickets({ projects: [], search: 'login' }), { tickets: [] });
  assert.deepEqual(await src.searchTickets({ search: 'login' }), { tickets: [] });
  assert.deepEqual(await src.searchTickets({ projects: COVER, project: 'other/secret' }), { tickets: [], refused: 'not_covered' });
  assert.equal(searches(gh).length, 1, 'only the first search called GitHub');
  const scoped = await src.searchTickets({ projects: COVER, project: 'octo/world' });
  assert.deepEqual(scoped.tickets.map((t) => t.key), ['octo/world#4']);
});

test('more than REPO_CHUNK repositories are searched in turn: a request walks on until it has a ticket, at most 3 calls; the cursor is chunk:page', async () => {
  assert.equal(REPO_CHUNK, 10);
  const repos = Array.from({ length: 25 }, (_, i) => `o/r${i}`);
  const { src, gh } = site({ issues: [{ repo: 'o/r24', number: 7, state: 'open', title: 'Last chunk', body: '' }, { repo: 'o/r3', number: 8, state: 'open', title: 'First chunk', body: '' }] });
  const first = await src.searchTickets({ projects: repos, search: 'chunk' });
  assert.deepEqual(first.tickets.map((t) => t.key), ['o/r3#8']);
  assert.equal(first.cursor, '1:1');
  assert.equal(searches(gh).length, 1);
  assert.equal((searches(gh)[0].query.q.match(/repo:/g) || []).length, 10);
  const more = await src.searchTickets({ projects: repos, search: 'chunk', cursor: first.cursor });
  assert.deepEqual(more.tickets.map((t) => t.key), ['o/r24#7'], 'walked over the empty middle chunk');
  assert.equal(more.cursor, undefined);
  assert.equal(searches(gh).length, 3);
});

test('a full page continues on the same chunk (cursor chunk:page+1)', async () => {
  const many = Array.from({ length: 25 }, (_, i) => ({ repo: 'o/r', number: i + 1, state: 'open', title: 'Same word', body: '' }));
  const { src } = site({ issues: many });
  const first = await src.searchTickets({ projects: ['o/r'], search: 'word' });
  assert.equal(first.tickets.length, 20);
  assert.equal(first.cursor, '0:2');
  const second = await src.searchTickets({ projects: ['o/r'], search: 'word', cursor: first.cursor });
  assert.equal(second.tickets.length, 5);
  assert.equal(second.cursor, undefined);
});

test('a rate-limited search is the rate-limit kind', async () => {
  const { src } = site({ issues: ISSUES, searchLimited: true });
  await assert.rejects(() => src.searchTickets({ projects: COVER, search: 'login' }), (e) => e.kind === 'rate-limit');
});

test('a pasted id or link is read directly: a closed issue is returned (Closed); a pull request and an uncovered repository are refused', async () => {
  const { src, gh } = site({ issues: ISSUES });
  const closed = await src.searchTickets({ projects: COVER, search: 'Octo/Hello#2' });
  assert.deepEqual(closed.tickets.map((t) => [t.key, t.status]), [['Octo/Hello#2', 'Closed']]);
  assert.equal((await src.searchTickets({ projects: COVER, search: 'https://github.com/Octo/Hello/issues/2' })).tickets[0].key, 'Octo/Hello#2');
  assert.deepEqual(await src.searchTickets({ projects: COVER, search: 'Octo/Hello#3' }), { tickets: [], refused: 'pull_request' });
  const before = gh.requests.length;
  assert.deepEqual(await src.searchTickets({ projects: COVER, search: 'other/secret#5' }), { tickets: [], refused: 'not_covered' });
  assert.equal(gh.requests.length, before, 'an uncovered repository makes no API call');
  assert.deepEqual(await src.searchTickets({ projects: COVER, search: 'Octo/Hello#99' }), { tickets: [] }, '404 is empty');
  assert.equal((await src.searchTickets({ projects: COVER, project: 'octo/world', search: '4' })).tickets[0].key, 'octo/world#4', 'a bare number against the chosen project');
});

const thread = (n, over = {}) => Array.from({ length: n }, (_, i) => ({ id: 1000 + i, login: 'ann', body: `comment ${i + 1}`, created_at: '2026-09-02T00:00:00Z', ...over }));

test('importTicket answers the Jira shape: description, newest 50 comments oldest first, bot as app, meta and fingerprint', async () => {
  const { src } = site({ issues: [{ repo: 'Octo/Hello', number: 12, state: 'closed', state_reason: 'not_planned', title: 'Fix it', body: 'Body text\n\n## Acceptance criteria\n- a',
    thread: [...thread(130), { id: 5000, login: 'ci-bot', type: 'Bot', body: 'built', created_at: '2026-09-03T00:00:00Z' }] }] });
  const r = await src.importTicket({ key: 'octo/hello#12', projects: COVER });
  assert.equal(r.key, 'Octo/Hello#12', "the repository as GitHub names it");
  assert.deepEqual([r.title, r.url, r.criteria, r.restrictedComments], ['Fix it', 'https://github.com/Octo/Hello/issues/12', null, 0]);
  assert.equal(r.description, 'Body text\n\n## Acceptance criteria\n- a');
  assert.equal(r.commentsTotal, 131);
  assert.equal(r.comments.length, 50);
  assert.equal(r.comments.at(-1).authorKind, 'app');
  assert.deepEqual(r.comments.at(-2), { id: '1129', author: 'ann', authorKind: 'person', created: '2026-09-02T00:00:00Z', body: 'comment 130' });
  assert.equal(r.comments[0].body, 'comment 82', 'the newest 50, oldest first');
  assert.deepEqual(r.meta, { project: 'Octo/Hello', projectName: 'Octo/Hello', type: null, status: 'Closed as not planned', priority: null });
  assert.equal(r.fingerprint, fingerprintOf('Body text\n\n## Acceptance criteria\n- a'));
  assert.equal(fingerprintOf('a \r\nb\n\n'), fingerprintOf('a\nb'));
  assert.deepEqual(r.attachments, []);
});

test('importTicket: a short last page takes the page before; no comments reads none; gone, pull request, uncovered and a bad key', async () => {
  const { src, gh } = site({ issues: [{ repo: 'Octo/Hello', number: 1, state: 'open', title: 'A', thread: thread(101) }, { repo: 'Octo/Hello', number: 2, state: 'open', title: 'B' },
    { repo: 'Octo/Hello', number: 3, state: 'open', title: 'PR', pull_request: true }, { repo: 'other/secret', number: 5, state: 'open', title: 'S' }] });
  const a = await src.importTicket({ key: 'Octo/Hello#1', projects: COVER });
  assert.equal(a.comments.length, 50);
  assert.equal(a.comments.at(-1).body, 'comment 101');
  assert.equal(a.comments[0].body, 'comment 52');
  assert.deepEqual(gh.requests.filter((r) => r.path.endsWith('/comments')).map((r) => r.query.page), ['2', '1']);
  gh.requests.length = 0;
  assert.deepEqual((await src.importTicket({ key: 'Octo/Hello#2', projects: COVER })).comments, []);
  assert.equal(gh.requests.filter((r) => r.path.endsWith('/comments')).length, 0);
  assert.deepEqual(await src.importTicket({ key: 'Octo/Hello#99', projects: COVER }), { gone: true });
  assert.deepEqual(await src.importTicket({ key: 'Octo/Hello#3', projects: COVER }), { refused: 'pull_request' });
  gh.requests.length = 0;
  assert.deepEqual(await src.importTicket({ key: 'other/secret#5', projects: COVER }), { refused: 'not_covered' });
  assert.deepEqual(await src.importTicket({ key: 'Octo/Hello#1' }), { refused: 'not_covered' }, 'no list: nothing covered');
  assert.equal(gh.requests.length, 0, 'coverage is checked before any read');
  await assert.rejects(() => src.importTicket({ key: 'nonsense', projects: COVER }), /bad GitHub task id/);
});

test('attachments: files in the body and comments are listed with their size; a private file stays listed as unreachable; no token reaches a file host', async () => {
  const issue = { repo: 'Octo/Hello', number: 20, state: 'open', title: 'Files', body: `Look: ![shot](${ASSET})\n\nand [spec](${PDF})\n\n![gone](https://github.com/user-attachments/assets/dead)`,
    thread: [{ id: 1, login: 'ann', body: 'again ![shot](' + ASSET + ') and <img alt="two" src="https://user-images.githubusercontent.com/1/pic.png">' }] };
  const { src, gh } = site({ issues: [issue], files: (u) => {
    if (u.pathname.endsWith('/dead')) return new Response('nope', { status: 404 });
    if (u.pathname.endsWith('spec.pdf')) return img(u, 'application/pdf', 5000);
    return img(u);
  } });
  const r = await src.importTicket({ key: 'Octo/Hello#20', projects: COVER });
  assert.deepEqual(r.attachments.map((a) => [a.name, a.mime, a.bytes, a.unreachable === true]),
    [['shot.png', 'image/png', 2048, false], ['spec.pdf', 'application/pdf', 5000, false], ['gone', '', 0, true], ['two.png', 'image/png', 2048, false]]);
  assert.match(r.attachments[0].id, /^a[0-9a-f]{16}$/);
  assert.ok(gh.fileRequests.length >= 4);
  for (const f of gh.fileRequests) { assert.equal(f.headers.authorization, undefined, f.url); assert.equal(f.headers.range, 'bytes=0-0'); }
  assert.ok(gh.requests.every((q) => !q.path.includes('user-attachments')), 'a file is never asked of the API host');
});

test('findAttachments: GitHub file addresses only, de-duplicated, at most ten, a stable id', () => {
  assert.equal(attachmentUrl('https://example.com/user-attachments/assets/x'), null);
  assert.equal(attachmentUrl('http://github.com/user-attachments/assets/x'), null);
  assert.equal(attachmentUrl('https://github.com/octo/hello/issues/3'), null);
  assert.equal(attachmentUrl(`${ASSET}#frag`), ASSET);
  const body = `![a](${ASSET}) [b](${ASSET}) ![x](https://example.com/p.png) <a href="${PDF}">the <b>spec</b></a>`;
  const found = findAttachments({ body });
  assert.deepEqual(found.map((f) => f.url), [ASSET, PDF]);
  assert.equal(found[1].name, 'spec.pdf');
  assert.deepEqual(found.map((f) => f.id), findAttachments({ body }).map((f) => f.id));
  const many = Array.from({ length: 15 }, (_, i) => `![i](https://github.com/user-attachments/assets/u${i})`).join(' ');
  assert.equal(findAttachments({ body: many }).length, 10);
});

test('probe: a slow or hanging file stays listed as unreachable and the answer returns within the budget; an off-list redirect is left out', async () => {
  const hang = (init) => new Promise((_, reject) => { init.signal.addEventListener('abort', () => reject(new Error('aborted'))); });
  const fetch = async (url, init) => {
    if (url.includes('/hang')) return hang(init);
    if (url.includes('/evil')) return new Response(null, { status: 302, headers: { location: 'https://evil.example/x' } });
    return img(url);
  };
  const items = ['ok', 'hang', 'evil'].map((n) => ({ id: `a${n}`, url: `https://github.com/user-attachments/assets/${n}`, name: `${n}.png`, created: null }));
  const t0 = Date.now();
  const got = await probeAttachments(items, { fetch, eachMs: 40, budgetMs: 80 });
  assert.ok(Date.now() - t0 < 1000);
  assert.deepEqual(got.map((a) => [a.id, a.unreachable === true, a.bytes]), [['aok', false, 2048], ['ahang', true, 0]]);
  const late = await probeAttachments(Array.from({ length: 6 }, (_, i) => ({ ...items[1], id: `h${i}` })), { fetch, eachMs: 40, budgetMs: 50 });
  assert.equal(late.length, 6, 'files the budget did not reach are still listed');
  assert.ok(late.every((a) => a.unreachable === true));
});

test('the allow-list: https on github.com or *.githubusercontent.com only; every hop is checked; the hop limit holds; no Authorization is ever sent', async () => {
  for (const [u, ok] of [['https://github.com/a', true], ['https://objects.githubusercontent.com/a', true], ['http://github.com/a', false], ['https://evilgithub.com/a', false],
    ['https://github.com.evil.example/a', false], ['https://githubusercontent.com.evil.example/a', false], ['https://api.github.com.evil.io/a', false]]) assert.equal(allowedUrl(u), ok, u);
  const seen = [];
  const hops = (n) => async (url, init) => { seen.push({ url, headers: init.headers }); return new Response(null, { status: 302, headers: { location: `https://github.com/h${seen.length + 1}` } }); };
  await assert.rejects(() => fetchChecked({ url: 'https://github.com/start', fetch: hops(), headers: { Authorization: 'Bearer tok', range: 'x' } }), /too many times/);
  assert.equal(seen.length, 4);
  assert.ok(seen.every((s) => !Object.keys(s.headers).some((k) => k.toLowerCase() === 'authorization')));
  await assert.rejects(() => fetchChecked({ url: 'https://github.com/x', fetch: async () => new Response(null, { status: 302, headers: { location: 'http://github.com/y' } }) }), (e) => e.offList === true);
  await assert.rejects(() => fetchChecked({ url: 'https://github.com/x', fetch: async () => { throw new Error('boom'); } }), (e) => e.kind === 'network');
});

const withDest = () => { const dir = tmp(); return { dir, dest: join(dir, 'body.part') }; };
const body = (text, status = 200, headers = {}) => new Response(text, { status, headers: { 'content-type': 'image/png', ...headers } });

test('downloadAttachment: needs projects (absent, empty, other repository → forbidden, no request); a covered one is written; the file is found by id', async () => {
  const issue = { repo: 'Octo/Hello', number: 20, state: 'open', title: 'Files', body: `![shot](${ASSET})` };
  const { src, gh } = site({ issues: [issue], files: (u) => (u.pathname.startsWith('/user-attachments') ? body('PNGDATA', 200, { 'content-length': '7' }) : new Response(null, { status: 302, headers: { location: ASSET } })) });
  const id = findAttachments({ body: issue.body })[0].id;
  const { dir, dest } = withDest();
  try {
    for (const projects of [undefined, [], ['octo/world']]) {
      assert.deepEqual(await src.downloadAttachment({ key: 'Octo/Hello#20', id, maxBytes: 1000, dest, projects }), { gone: true, forbidden: true });
    }
    assert.equal(gh.requests.length + gh.fileRequests.length, 0, 'refused before any request');
    const r = await src.downloadAttachment({ key: 'octo/hello#20', id, maxBytes: 1000, dest, projects: COVER });
    assert.deepEqual(r, { name: 'shot.png', mime: 'image/png', bytes: 7 });
    assert.equal(readFileSync(dest, 'utf8'), 'PNGDATA');
    assert.ok(gh.fileRequests.every((f) => f.headers.authorization === undefined), 'no Authorization on a file host');
    assert.deepEqual(await src.downloadAttachment({ key: 'octo/hello#20', id: 'anope', maxBytes: 1000, dest: join(dir, 'other.part'), projects: COVER }), { gone: true });
    await assert.rejects(() => src.downloadAttachment({ key: 'octo/hello#20', id, maxBytes: 1000, dest, projects: COVER }), /already where the download should go/);
    assert.equal(readFileSync(dest, 'utf8'), 'PNGDATA', 'an existing dest is never overwritten');
    await assert.rejects(() => src.downloadAttachment({ key: 'octo/hello#20', id, maxBytes: 1000, dest: 'rel/path', projects: COVER }), /absolute/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('downloadTo: too large (declared and streamed), 404 gone, 403 forbidden, 429 rate-limit, a failed stream removes dest', async () => {
  const { dir, dest } = withDest();
  const U = 'https://github.com/user-attachments/assets/z';
  try {
    assert.deepEqual(await downloadTo({ url: U, dest, maxBytes: 5, fetch: async () => body('abcdefgh', 200, { 'content-length': '8' }) }), { tooLarge: true, bytes: 8 });
    assert.equal(existsSync(dest), false);
    const streamed = await downloadTo({ url: U, dest, maxBytes: 5, fetch: async () => body('abcdefgh') });
    assert.deepEqual([streamed.tooLarge, existsSync(dest)], [true, false], 'the partial file is removed');
    assert.deepEqual(await downloadTo({ url: U, dest, maxBytes: 5, fetch: async () => body('x', 404) }), { gone: true });
    assert.deepEqual(await downloadTo({ url: U, dest, maxBytes: 5, fetch: async () => body('x', 403) }), { gone: true, forbidden: true });
    await assert.rejects(() => downloadTo({ url: U, dest, maxBytes: 5, fetch: async () => body('x', 429) }), (e) => e.kind === 'rate-limit');
    await assert.rejects(() => downloadTo({ url: U, dest, maxBytes: 5, fetch: async () => new Response(null, { status: 302, headers: { location: 'https://evil.example/f' } }) }), (e) => e.offList === true);
    writeFileSync(dest, 'keep');
    await assert.rejects(() => downloadTo({ url: U, dest, maxBytes: 50, fetch: async () => body('abc') }), /already where/);
    assert.equal(readFileSync(dest, 'utf8'), 'keep');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('listProjects({ all }) pages to the last short page and stops at 10 pages; the default stays one page of 100', async () => {
  const repos = Array.from({ length: 250 }, (_, i) => ({ full_name: `o/r${i}` }));
  const { src, gh } = site({ repos });
  assert.equal((await src.listProjects()).length, 100);
  assert.deepEqual(gh.requests.at(-1).query, { per_page: '100', sort: 'updated' });
  assert.equal((await src.listProjects({ all: true })).length, 250);
  assert.deepEqual(gh.requests.filter((r) => r.path === '/user/repos').slice(1).map((r) => r.query.page), ['1', '2', '3']);
  const big = site({ repos: Array.from({ length: 1500 }, (_, i) => ({ full_name: `o/r${i}` })) });
  assert.equal((await big.src.listProjects({ all: true })).length, 1000);
  assert.equal(big.gh.requests.length, 10);
});
