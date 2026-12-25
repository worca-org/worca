// test/pr-gitlab.test.mjs
// src/core/pr/gitlab.mjs: GitLab merge requests over REST v4 through an injectable fetch (a fake host) — create
// (reuse, forks, draft, auth kinds), view, find-by-branch, ready, close, comments, the metrics listing, Watch PR and
// the rule that the token never leaves an allow-listed GitLab host or its API base.
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as gl from '../src/core/pr/gitlab.mjs';
import { _testing as limits } from '../src/core/host-rate-limit.mjs';
import { checkRows } from './helpers/rows.mjs';

const ENV = { WORCA_GITLAB_TOKEN: 'glpat-test' };
const SPLIT = { WORCA_GITLAB_READ_TOKEN: 'glpat-read-tok', WORCA_GITLAB_WRITE_TOKEN: 'glpat-write-tok' };
const REPO = { name: 'origin', host: 'gitlab.com', owner: 'group/sub', repo: 'project', forge: 'gitlab' };
const PATH = encodeURIComponent('group/sub/project');
const API = 'https://gitlab.com/api/v4';
const PROJ = `${API}/projects/${PATH}`;
const MR = 'https://gitlab.com/group/sub/project/-/merge_requests/12';
const MR_RE = /\/projects\/group%2Fsub%2Fproject\/merge_requests\/12$/;
const LIST_OPEN = /\/projects\/group%2Fsub%2Fproject\/merge_requests\?state=opened&source_branch=feat%2Fx&per_page=100$/;
const LIST_FIND = /\/projects\/group%2Fsub%2Fproject\/merge_requests\?state=all&source_branch=feat%2Fx&per_page=100$/;
const res = (status, body, { location = null, text = null, retryAfter = null } = {}) => ({ status, ok: status >= 200 && status < 300,
  headers: { get: (k) => ({ location, 'retry-after': retryAfter })[k.toLowerCase()] ?? null },
  json: async () => body, text: async () => (text ?? JSON.stringify(body)) });
function fakeFetch(routes) {
  const calls = [];
  const fn = async (url, init = {}) => {
    const u = String(url);
    calls.push({ url: u, method: init.method || 'GET', body: init.body ? JSON.parse(init.body) : undefined, headers: init.headers || {} });
    for (const r of routes) if (r.match.test(u) && (!r.method || r.method === (init.method || 'GET'))) return typeof r.reply === 'function' ? r.reply(u, init) : r.reply;
    throw new Error(`unrouted ${init.method || 'GET'} ${u}`);
  };
  fn.calls = calls;
  return fn;
}
const mrJson = (extra = {}) => ({ iid: 12, id: 999, state: 'opened', draft: false, title: 'T', source_branch: 'feat/x', target_branch: 'main',
  author: { username: 'alice' }, detailed_merge_status: 'mergeable', has_conflicts: false, diverged_commits_count: 0, ...extra });
const COORDS = { host: 'gitlab.com', owner: 'group/sub', repo: 'project' };
// The project read (the create gate, and the 403 disambiguation probe): the bare project URL, no tail.
const PROJ_RE = /\/projects\/group%2Fsub%2Fproject$/;
const PROJECT_WEB = 'https://gitlab.com/group/sub/project';
const projOk = (extra = {}) => res(200, { id: 5, merge_requests_enabled: true, can_create_merge_request_in: true,
  web_url: PROJECT_WEB, ...extra });
const disabledMsg = (webUrl = PROJECT_WEB) => `Merge requests are disabled on this project (${webUrl}): enable them under the project's Merge request settings.`;
const cannotMsg = (webUrl = PROJECT_WEB) => `This token's user cannot create merge requests in this project (${webUrl}): check the user's role and the project's Merge request settings.`;
afterEach(() => gl._testing.reset());

test('GitLab PR provider: available and create', async () => {
  await checkRows([
    { name: 'available: no credential → reason; a token → ok; constants and parser re-export', run: async () => {
      assert.deepEqual(await gl.available({ env: {} }), { ok: false, reason: 'GitLab is not configured: set WORCA_GITLAB_TOKEN (a personal access token with the api scope) where worca runs' });
      assert.deepEqual(await gl.available({ env: ENV }), { ok: true });
      assert.deepEqual(await gl.available({ env: SPLIT }), { ok: true });
      assert.equal(gl.GITLAB_TIMEOUT_MS, 20_000);
      assert.equal(gl.CHIP_TIMEOUT_MS, 10_000);
      assert.equal(gl.parseGitlabMrUrl(MR).owner, 'group/sub');
    } },
    { name: 'create: no open MR → one POST with branches and description; canonical URL; PRIVATE-TOKEN', run: async () => {
      const f = fakeFetch([
        { match: PROJ_RE, reply: projOk() },
        { match: LIST_OPEN, reply: res(200, []) },
        { match: /\/projects\/group%2Fsub%2Fproject\/merge_requests$/, method: 'POST', reply: res(201, { iid: 12 }) },
      ]);
      gl._testing.setFetch(f);
      const r = await gl.createPr({ base: 'main', head: 'feat/x', title: 'T', body: 'B', baseRepo: REPO, pushRepo: REPO, env: ENV });
      assert.deepEqual(r, { ok: true, url: MR, number: 12, existed: false });
      const [gate, look, post] = f.calls;
      assert.equal(gate.url, PROJ, 'the target project is read before any merge-request call');
      assert.equal(gate.headers['PRIVATE-TOKEN'], 'glpat-test');
      assert.equal(look.headers['PRIVATE-TOKEN'], 'glpat-test');
      assert.equal(post.url, `${PROJ}/merge_requests`);
      assert.deepEqual(post.body, { source_branch: 'feat/x', target_branch: 'main', title: 'T', description: 'B' });
      assert.equal('source_project_id' in post.body, false);
      assert.equal('target_project_id' in post.body, false);
    } },
    { name: 'create: draft prefixes Draft: and sends no draft parameter', run: async () => {
      const f = fakeFetch([
        { match: PROJ_RE, reply: projOk() },
        { match: LIST_OPEN, reply: res(200, []) },
        { match: /\/merge_requests$/, method: 'POST', reply: res(201, { iid: 12 }) },
      ]);
      gl._testing.setFetch(f);
      const r = await gl.createPr({ base: 'main', head: 'feat/x', title: 'T', body: 'B', baseRepo: REPO, draft: true, env: ENV });
      assert.equal(r.ok, true);
      const post = f.calls.find((c) => c.method === 'POST');
      assert.deepEqual(post.body, { source_branch: 'feat/x', target_branch: 'main', title: 'Draft: T', description: 'B' });
      assert.equal('draft' in post.body, false);
    } },
    { name: 'create: an open MR for the same source AND target is reused; another target or a fork\'s source is not', run: async () => {
      const f = fakeFetch([{ match: PROJ_RE, reply: projOk() }, { match: LIST_OPEN, reply: res(200, [
        { iid: 99, source_branch: 'feat/x', target_branch: 'dev', source_project_id: 5, target_project_id: 5 },
        { iid: 98, source_branch: 'feat/x', target_branch: 'main', source_project_id: 7, target_project_id: 5 },
        { iid: 12, source_branch: 'feat/x', target_branch: 'main', source_project_id: 5, target_project_id: 5 },
      ]) }]);
      gl._testing.setFetch(f);
      const r = await gl.createPr({ base: 'main', head: 'feat/x', title: 'T', baseRepo: REPO, env: ENV });
      assert.deepEqual(r, { ok: true, url: MR, number: 12, existed: true });
      assert.equal(f.calls.length, 2, 'the project gate read and the listing, no POST');
      // same source but a different target: not ours to reuse → creates
      const g = fakeFetch([
        { match: PROJ_RE, reply: projOk() },
        { match: LIST_OPEN, reply: res(200, [{ iid: 99, source_branch: 'feat/x', target_branch: 'dev', source_project_id: 5, target_project_id: 5 }]) },
        { match: /\/merge_requests$/, method: 'POST', reply: res(201, { iid: 13 }) },
      ]);
      gl._testing.setFetch(g);
      const made = await gl.createPr({ base: 'main', head: 'feat/x', title: 'T', baseRepo: REPO, env: ENV });
      assert.deepEqual(made, { ok: true, url: MR.replace(/\/12$/, '/13'), number: 13, existed: false });
      assert.equal(g.calls.filter((c) => c.method === 'POST').length, 1);
    } },
    { name: 'create: a same-host fork resolves both project ids and posts to the target id with both ids', run: async () => {
      const fork = { name: 'fork', host: 'gitlab.com', owner: 'me', repo: 'project', forge: 'gitlab' };
      const f = fakeFetch([
        { match: /\/projects\/group%2Fsub%2Fproject$/, reply: res(200, { id: 100 }) },
        { match: /\/projects\/me%2Fproject$/, reply: res(200, { id: 200 }) },
        { match: LIST_OPEN, reply: res(200, []) },
        { match: /\/projects\/100\/merge_requests$/, method: 'POST', reply: res(201, { iid: 12 }) },
      ]);
      gl._testing.setFetch(f);
      const r = await gl.createPr({ base: 'main', head: 'feat/x', title: 'T', body: 'B', baseRepo: REPO, pushRepo: fork, env: ENV });
      assert.deepEqual(r, { ok: true, url: MR, number: 12, existed: false });
      const post = f.calls.find((c) => c.method === 'POST');
      assert.equal(post.url, `${API}/projects/100/merge_requests`);
      assert.deepEqual(post.body, { source_branch: 'feat/x', target_branch: 'main', title: 'T', description: 'B',
        source_project_id: 200, target_project_id: 100 });
      assert.equal(f.calls.filter((c) => c.method === 'GET' && /\/projects\/[^/]+$/.test(c.url)).length, 2, 'the target and the source project, one read each');
      // reuse: only an MR whose source project is ours is reused
      const g = fakeFetch([
        { match: /\/projects\/group%2Fsub%2Fproject$/, reply: res(200, { id: 100 }) },
        { match: /\/projects\/me%2Fproject$/, reply: res(200, { id: 200 }) },
        { match: LIST_OPEN, reply: res(200, [
          { iid: 5, source_branch: 'feat/x', target_branch: 'main', source_project_id: 999, target_project_id: 100 },
          { iid: 12, source_branch: 'feat/x', target_branch: 'main', source_project_id: 200, target_project_id: 100 },
        ]) },
      ]);
      gl._testing.setFetch(g);
      const reused = await gl.createPr({ base: 'main', head: 'feat/x', title: 'T', baseRepo: REPO, pushRepo: fork, env: ENV });
      assert.deepEqual(reused, { ok: true, url: MR, number: 12, existed: true });
      assert.equal(g.calls.some((c) => c.method === 'POST'), false);
    } },
    { name: 'create: a fork on another GitLab instance is unsupported with no request; forkRefusal rules', run: async () => {
      const f = fakeFetch([]);
      gl._testing.setFetch(f);
      const message = 'GitLab merge requests cannot cross GitLab instances: the branch is on gitlab.example.com and the base repository is on gitlab.com. Push the branch to origin instead.';
      const r = await gl.createPr({ base: 'main', head: 'feat/x', title: 'T', baseRepo: REPO, pushRepo: { name: 'fork', host: 'gitlab.example.com', owner: 'me', repo: 'project' }, env: ENV });
      assert.deepEqual(r, { ok: false, kind: 'unsupported', error: message });
      assert.equal(f.calls.length, 0);
      assert.equal(gl.forkRefusal(REPO, null), null);
      assert.equal(gl.forkRefusal(REPO, REPO), null);
      assert.equal(gl.forkRefusal(REPO, { ...REPO, owner: 'me' }), null);
      assert.equal(gl.forkRefusal(REPO, { ...REPO, host: 'gitlab.example.com', owner: 'me' }), message);
    } },
    { name: 'create: a non-GitLab base remote (or an unlisted host) fails with no request', run: async () => {
      const f = fakeFetch([]);
      gl._testing.setFetch(f);
      assert.deepEqual(await gl.createPr({ base: 'm', head: 'h', title: 'T', baseRepo: { name: 'origin', host: 'github.com', owner: 'o', repo: 'r' }, env: ENV }),
        { ok: false, kind: 'failed', error: 'the base remote is not a GitLab repository' });
      assert.deepEqual(await gl.createPr({ base: 'm', head: 'h', title: 'T', baseRepo: { name: 'origin', host: 'gitlab.example.com', owner: 'o', repo: 'r' }, env: ENV }),
        { ok: false, kind: 'failed', error: 'the base remote is not a GitLab repository' });
      assert.equal(f.calls.length, 0);
    } },
    { name: 'create: 500 → failed with the GitLab message; non-integer iid → failed; 401 → auth', run: async () => {
      gl._testing.setFetch(fakeFetch([{ match: PROJ_RE, reply: projOk() }, { match: LIST_OPEN, reply: res(200, []) }, { match: /./, reply: res(500, { message: 'boom' }) }]));
      const r = await gl.createPr({ base: 'm', head: 'feat/x', title: 'T', baseRepo: REPO, env: ENV });
      assert.deepEqual(r, { ok: false, kind: 'failed', error: 'GitLab 500: boom' });
      assert.equal(JSON.stringify(r).includes('glpat-test'), false);
      gl._testing.setFetch(fakeFetch([{ match: PROJ_RE, reply: projOk() }, { match: LIST_OPEN, reply: res(200, []) }, { match: /./, method: 'POST', reply: res(201, {}) }]));
      assert.deepEqual(await gl.createPr({ base: 'm', head: 'feat/x', title: 'T', baseRepo: REPO, env: ENV }),
        { ok: false, kind: 'failed', error: 'GitLab answered without a merge request iid' });
      gl._testing.setFetch(fakeFetch([{ match: PROJ_RE, reply: res(401, {}) }]));
      assert.deepEqual(await gl.createPr({ base: 'm', head: 'feat/x', title: 'T', baseRepo: REPO, env: ENV }),
        { ok: false, kind: 'auth', error: 'GitLab refused the token (expired, revoked, or missing a scope)' });
    } },
    { name: 'create: a 400 after a racing create retries once as the reuse lookup', run: async () => {
      let lists = 0;
      const f = fakeFetch([
        { match: PROJ_RE, reply: projOk() },
        { match: LIST_OPEN, reply: () => res(200, lists++ ? [{ iid: 9, source_branch: 'feat/x', target_branch: 'main', source_project_id: 5, target_project_id: 5 }] : []) },
        { match: /\/merge_requests$/, method: 'POST', reply: res(400, { message: 'There is already an open merge request' }) },
      ]);
      gl._testing.setFetch(f);
      const r = await gl.createPr({ base: 'main', head: 'feat/x', title: 'T', baseRepo: REPO, env: ENV });
      assert.deepEqual(r, { ok: true, url: MR.replace(/\/12$/, '/9'), number: 9, existed: true });
      assert.equal(f.calls.filter((c) => LIST_OPEN.test(c.url)).length, 2);
    } },
    { name: 'create: a 409 after a racing create retries once as the reuse lookup', run: async () => {
      let lists = 0;
      const f = fakeFetch([
        { match: PROJ_RE, reply: projOk() },
        { match: LIST_OPEN, reply: () => res(200, lists++ ? [{ iid: 9, source_branch: 'feat/x', target_branch: 'main', source_project_id: 5, target_project_id: 5 }] : []) },
        { match: /\/merge_requests$/, method: 'POST', reply: res(409, { message: 'Another open merge request already exists' }) },
      ]);
      gl._testing.setFetch(f);
      const r = await gl.createPr({ base: 'main', head: 'feat/x', title: 'T', baseRepo: REPO, env: ENV });
      assert.deepEqual(r, { ok: true, url: MR.replace(/\/12$/, '/9'), number: 9, existed: true });
      assert.equal(f.calls.filter((c) => LIST_OPEN.test(c.url)).length, 2);
    } },
    { name: 'create: only WORCA_GITLAB_WRITE_TOKEN set — the reads inside the create use the write token too', run: async () => {
      const W = { WORCA_GITLAB_WRITE_TOKEN: 'glpat-write-tok' };
      const f = fakeFetch([
        { match: PROJ_RE, reply: projOk() },
        { match: LIST_OPEN, reply: res(200, []) },
        { match: /\/projects\/group%2Fsub%2Fproject\/merge_requests$/, method: 'POST', reply: res(201, { iid: 12 }) },
      ]);
      gl._testing.setFetch(f);
      assert.deepEqual(await gl.createPr({ base: 'main', head: 'feat/x', title: 'T', body: 'B', baseRepo: REPO, env: W }),
        { ok: true, url: MR, number: 12, existed: false });
      assert.deepEqual(f.calls.map((c) => c.headers['PRIVATE-TOKEN']), ['glpat-write-tok', 'glpat-write-tok', 'glpat-write-tok']);
      // A fork resolves both project ids and posts with the write token.
      const fork = { name: 'fork', host: 'gitlab.com', owner: 'me', repo: 'project', forge: 'gitlab' };
      const g = fakeFetch([
        { match: /\/projects\/group%2Fsub%2Fproject$/, reply: res(200, { id: 100 }) },
        { match: /\/projects\/me%2Fproject$/, reply: res(200, { id: 200 }) },
        { match: LIST_OPEN, reply: res(200, []) },
        { match: /\/projects\/100\/merge_requests$/, method: 'POST', reply: res(201, { iid: 12 }) },
      ]);
      gl._testing.setFetch(g);
      assert.deepEqual(await gl.createPr({ base: 'main', head: 'feat/x', title: 'T', body: 'B', baseRepo: REPO, pushRepo: fork, env: W }),
        { ok: true, url: MR, number: 12, existed: false });
      assert.equal(g.calls.every((c) => c.headers['PRIVATE-TOKEN'] === 'glpat-write-tok'), true);
      // Split with both tokens: the reads inside the write keep using the read token.
      const s = fakeFetch([
        { match: PROJ_RE, reply: projOk() },
        { match: LIST_OPEN, reply: res(200, []) },
        { match: /\/merge_requests$/, method: 'POST', reply: res(201, { iid: 12 }) },
      ]);
      gl._testing.setFetch(s);
      await gl.createPr({ base: 'main', head: 'feat/x', title: 'T', baseRepo: REPO, env: SPLIT });
      assert.deepEqual(s.calls.map((c) => c.headers['PRIVATE-TOKEN']), ['glpat-read-tok', 'glpat-read-tok', 'glpat-write-tok']);
    } },
    { name: 'create: a 400 from the reuse listing is not retried as a create retry (only the POST retries)', run: async () => {
      let lists = 0;
      const f = fakeFetch([
        { match: PROJ_RE, reply: projOk() },
        { match: LIST_OPEN, reply: () => { lists++; return res(400, { message: 'bad filter' }); } },
        { match: /\/merge_requests$/, method: 'POST', reply: res(201, { iid: 12 }) },
      ]);
      gl._testing.setFetch(f);
      const r = await gl.createPr({ base: 'main', head: 'feat/x', title: 'T', baseRepo: REPO, env: ENV });
      assert.deepEqual(r, { ok: false, kind: 'failed', error: 'GitLab 400: bad filter' });
      assert.equal(lists, 1);
      assert.equal(f.calls.some((c) => c.method === 'POST'), false);
    } },
  ]);
});

test('GitLab PR provider: view, find, list, mergedAt, lifecycle, comments', async () => {
  await checkRows([
    { name: 'view: states map (locked → CLOSED), number is the iid, draft and mergeable variants', run: async () => {
      for (const [state, expected] of [['opened', 'OPEN'], ['merged', 'MERGED'], ['closed', 'CLOSED'], ['locked', 'CLOSED']]) {
        gl._testing.setFetch(fakeFetch([{ match: MR_RE, reply: res(200, mrJson({ state })) }]));
        assert.deepEqual(await gl.viewPr({ prUrl: MR, env: ENV }), { state: expected, url: MR, number: 12, isDraft: false, mergeable: 'MERGEABLE', title: 'T' });
      }
      gl._testing.setFetch(fakeFetch([{ match: MR_RE, reply: res(200, mrJson({ title: 'Draft: T', draft: false })) }]));
      assert.equal((await gl.viewPr({ prUrl: MR, env: ENV })).isDraft, true);
      gl._testing.setFetch(fakeFetch([{ match: MR_RE, reply: res(200, mrJson({ title: 'T', draft: true })) }]));
      assert.equal((await gl.viewPr({ prUrl: MR, env: ENV })).isDraft, true);
      gl._testing.setFetch(fakeFetch([{ match: MR_RE, reply: res(200, mrJson({ detailed_merge_status: 'conflict', has_conflicts: false })) }]));
      assert.equal((await gl.viewPr({ prUrl: MR, withMergeable: true, env: ENV })).mergeable, 'CONFLICTING');
      gl._testing.setFetch(fakeFetch([{ match: MR_RE, reply: res(200, mrJson({ detailed_merge_status: 'checking', has_conflicts: true })) }]));
      assert.equal((await gl.viewPr({ prUrl: MR, env: ENV })).mergeable, 'CONFLICTING');
      gl._testing.setFetch(fakeFetch([{ match: MR_RE, reply: res(200, mrJson({ detailed_merge_status: 'checking', has_conflicts: false })) }]));
      assert.equal((await gl.viewPr({ prUrl: MR, withMergeable: true, env: ENV })).mergeable, 'UNKNOWN');
      gl._testing.setFetch(fakeFetch([{ match: MR_RE, reply: res(404, { message: '404 Not found' }) }]));
      assert.equal(await gl.viewPr({ prUrl: MR, env: ENV }), null);
      assert.equal(await gl.viewPr({ prUrl: MR, env: ENV, strict: true }), null);
      assert.equal(await gl.viewPr({ prUrl: 'https://github.com/o/r/pull/1', env: ENV }), null);
    } },
    { name: 'find: OPEN > MERGED; CLOSED only with includeClosed (newest); a fork merge request is found', run: async () => {
      gl._testing.setFetch(fakeFetch([{ match: LIST_FIND, reply: res(200, [
        { iid: 6, state: 'opened', source_branch: 'feat/x', source_project_id: 77, target_project_id: 55 },
        { iid: 3, state: 'closed', source_branch: 'feat/x', updated_at: '2025-01-03T00:00:00Z' },
        { iid: 2, state: 'merged', source_branch: 'feat/x' },
        { iid: 4, state: 'opened', source_branch: 'feat/x', title: 'T' },
      ]) }]));
      assert.deepEqual(await gl.findPrForBranch({ head: 'feat/x', baseRepo: REPO, env: ENV }),
        { state: 'OPEN', url: MR.replace(/\/12$/, '/6'), number: 6, isDraft: false, mergeable: 'UNKNOWN', title: null });
      // A cross-project (fork) MR targeting the base project is this branch's MR too.
      gl._testing.setFetch(fakeFetch([{ match: LIST_FIND, reply: res(200, [
        { iid: 7, state: 'opened', source_branch: 'feat/x', source_project_id: 200, target_project_id: 100, title: 'Fork' },
      ]) }]));
      assert.equal((await gl.findPrForBranch({ head: 'feat/x', baseRepo: REPO, env: ENV })).number, 7);
      gl._testing.setFetch(fakeFetch([{ match: LIST_FIND, reply: res(200, [{ iid: 3, state: 'closed', source_branch: 'feat/x', updated_at: '2025-01-03T00:00:00Z' }, { iid: 2, state: 'merged', source_branch: 'feat/x' }]) }]));
      assert.equal((await gl.findPrForBranch({ head: 'feat/x', baseRepo: REPO, env: ENV })).number, 2);
      gl._testing.setFetch(fakeFetch([{ match: LIST_FIND, reply: res(200, [
        { iid: 3, state: 'closed', source_branch: 'feat/x', updated_at: '2025-01-03T00:00:00Z' },
        { iid: 5, state: 'locked', source_branch: 'feat/x', updated_at: '2025-01-05T00:00:00Z' },
      ]) }]));
      assert.equal(await gl.findPrForBranch({ head: 'feat/x', baseRepo: REPO, env: ENV }), null);
      const closed = await gl.findPrForBranch({ head: 'feat/x', baseRepo: REPO, includeClosed: true, env: ENV });
      assert.deepEqual([closed.number, closed.state], [5, 'CLOSED']);
    } },
    { name: 'find withMergeable: reads the single MR, whose detailed_merge_status answers CONFLICTING when the list row has none', run: async () => {
      const listRow = { iid: 12, state: 'opened', source_branch: 'feat/x', target_branch: 'main', title: 'T', has_conflicts: false, merge_status: 'can_be_merged' };
      const f = fakeFetch([
        { match: LIST_FIND, reply: res(200, [listRow]) },
        { match: MR_RE, reply: res(200, { iid: 12, state: 'opened', title: 'T', detailed_merge_status: 'conflict', has_conflicts: false }) },
      ]);
      gl._testing.setFetch(f);
      const r = await gl.findPrForBranch({ head: 'feat/x', baseRepo: REPO, withMergeable: true, env: ENV });
      assert.deepEqual([r.number, r.mergeable], [12, 'CONFLICTING']);
      assert.equal(f.calls.filter((c) => MR_RE.test(c.url)).length, 1, 'one single-MR read');
      // Without withMergeable there is no second read; the list row carries no detailed_merge_status → UNKNOWN.
      const g = fakeFetch([{ match: LIST_FIND, reply: res(200, [listRow]) }]);
      gl._testing.setFetch(g);
      assert.equal((await gl.findPrForBranch({ head: 'feat/x', baseRepo: REPO, env: ENV })).mergeable, 'UNKNOWN');
      assert.equal(g.calls.length, 1);
      // A MERGED hit is never re-read.
      const h = fakeFetch([{ match: LIST_FIND, reply: res(200, [{ ...listRow, state: 'merged' }]) }]);
      gl._testing.setFetch(h);
      assert.equal((await gl.findPrForBranch({ head: 'feat/x', baseRepo: REPO, withMergeable: true, env: ENV })).mergeable, 'UNKNOWN');
      assert.equal(h.calls.length, 1);
      // A failed second read (other than a 429) keeps the PR as UNKNOWN; a 429 still propagates.
      const k = fakeFetch([
        { match: LIST_FIND, reply: res(200, [listRow]) },
        { match: MR_RE, reply: res(500, { message: 'boom' }) },
      ]);
      gl._testing.setFetch(k);
      const pr = await gl.findPrForBranch({ head: 'feat/x', baseRepo: REPO, withMergeable: true, env: ENV });
      assert.deepEqual([pr.number, pr.mergeable], [12, 'UNKNOWN']);
      const l = fakeFetch([
        { match: LIST_FIND, reply: res(200, [listRow]) },
        { match: MR_RE, reply: res(429, {}, { retryAfter: '30' }) },
      ]);
      gl._testing.setFetch(l);
      await assert.rejects(gl.findPrForBranch({ head: 'feat/x', baseRepo: REPO, withMergeable: true, env: ENV, strict: true }),
        (e) => e.kind === 'rate-limited');
    } },
    { name: 'list: branches matched locally, forks included, minTime sent; complete:false at the page cap', run: async () => {
      const f = fakeFetch([{ match: /\/merge_requests\?state=all&per_page=100&page=1$/, reply: res(200, [
        { iid: 1, source_branch: 'b0', source_project_id: 5, target_project_id: 5 },
        { iid: 2, source_branch: 'other' },
        { iid: 9, source_branch: 'b0', source_project_id: 7, target_project_id: 5 },
      ]) }]);
      gl._testing.setFetch(f);
      let r = await gl.listPullRequestsForBranches(COORDS, ['b0'], { env: ENV });
      assert.deepEqual(r.prs.map((p) => p.iid), [1, 9]);
      assert.equal(r.complete, true);
      assert.match(f.calls[0].url, /state=all&per_page=100&page=1/);
      const page = (n) => Array.from({ length: 100 }, (_, i) => (i === 0 ? { iid: n, source_branch: n === 1 ? 'b0' : 'b1' } : { iid: 1000 * n + i, source_branch: 'x' }));
      const g = fakeFetch([
        { match: /page=1$/, reply: res(200, page(1)) },
        { match: /page=2$/, reply: res(200, page(2)) },
      ]);
      gl._testing.setFetch(g);
      r = await gl.listPullRequestsForBranches(COORDS, ['b0', 'b1'], { maxPages: 2, env: ENV });
      assert.deepEqual(r.prs.map((p) => p.iid), [1, 2]);
      assert.equal(r.complete, false);
      assert.equal(g.calls.length, 2);
      const iso = '2025-01-01T00:00:00Z';
      const h = fakeFetch([{ match: new RegExp(`updated_after=${encodeURIComponent(iso).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`), reply: res(200, []) }]);
      gl._testing.setFetch(h);
      assert.deepEqual(await gl.listPullRequestsForBranches(COORDS, ['b0'], { minTime: iso, env: ENV }), { prs: [], complete: true });
    } },
    { name: 'mergedAt: the MR\'s own merged_at, no request, never throws', run: async () => {
      const f = fakeFetch([]);
      gl._testing.setFetch(f);
      assert.equal(await gl.mergedAt(COORDS, { merged_at: '2025-05-01T10:00:00Z' }, { env: ENV }), '2025-05-01T10:00:00Z');
      assert.equal(await gl.mergedAt(COORDS, { merged_at: null }, { env: ENV }), null);
      assert.equal(await gl.mergedAt(COORDS, { merged_at: 'not a date' }, { env: ENV }), null);
      assert.equal(await gl.mergedAt(COORDS, {}, { env: ENV }), null);
      assert.equal(f.calls.length, 0);
    } },
    { name: 'ready: strips the Draft: prefix with one PUT; a ready title makes no PUT', run: async () => {
      const f = fakeFetch([
        { match: MR_RE, method: 'GET', reply: res(200, { title: 'Draft: T', draft: true }) },
        { match: MR_RE, method: 'PUT', reply: res(200, {}) },
      ]);
      gl._testing.setFetch(f);
      assert.deepEqual(await gl.markReady({ prUrl: MR, env: ENV }), { ok: true });
      assert.deepEqual(f.calls.find((c) => c.method === 'PUT').body, { title: 'T' });
      const g = fakeFetch([{ match: MR_RE, method: 'GET', reply: res(200, { title: 'T', draft: false }) }]);
      gl._testing.setFetch(g);
      assert.deepEqual(await gl.markReady({ prUrl: MR, env: ENV }), { ok: true });
      assert.equal(g.calls.length, 1);
      gl._testing.setFetch(fakeFetch([{ match: MR_RE, method: 'GET', reply: res(500, { message: 'x' }) }]));
      assert.deepEqual(await gl.markReady({ prUrl: MR, env: ENV }), { ok: false, error: 'GitLab 500: x' });
    } },
    { name: 'ready: only WORCA_GITLAB_WRITE_TOKEN set — the title read and the PUT both use the write token', run: async () => {
      const W = { WORCA_GITLAB_WRITE_TOKEN: 'glpat-write-tok' };
      const f = fakeFetch([
        { match: MR_RE, method: 'GET', reply: res(200, { title: 'Draft: T', draft: true }) },
        { match: MR_RE, method: 'PUT', reply: res(200, {}) },
      ]);
      gl._testing.setFetch(f);
      assert.deepEqual(await gl.markReady({ prUrl: MR, env: W }), { ok: true });
      assert.deepEqual(f.calls.map((c) => [c.method, c.headers['PRIVATE-TOKEN']]),
        [['GET', 'glpat-write-tok'], ['PUT', 'glpat-write-tok']]);
    } },
    { name: 'close: comment posted first, then PUT state_event close; no comment → one PUT', run: async () => {
      const f = fakeFetch([
        { match: /\/merge_requests\/12\/notes$/, method: 'POST', reply: res(201, { id: 1 }) },
        { match: MR_RE, method: 'PUT', reply: res(200, {}) },
      ]);
      gl._testing.setFetch(f);
      assert.deepEqual(await gl.closePr({ prUrl: MR, comment: 'superseded', env: ENV }), { ok: true });
      assert.deepEqual(f.calls.map((c) => c.method), ['POST', 'PUT']);
      assert.deepEqual(f.calls[0].body, { body: 'superseded' });
      assert.deepEqual(f.calls[1].body, { state_event: 'close' });
      const g = fakeFetch([{ match: MR_RE, method: 'PUT', reply: res(200, {}) }]);
      gl._testing.setFetch(g);
      assert.deepEqual(await gl.closePr({ prUrl: MR, env: ENV }), { ok: true });
      assert.equal(g.calls.length, 1);
    } },
    { name: 'prComment and replyToThread: POST bodies, write role, split tokens, invalid input', run: async () => {
      const f = fakeFetch([{ match: /\/merge_requests\/12\/notes$/, method: 'POST', reply: res(201, { id: 1 }) }]);
      gl._testing.setFetch(f);
      assert.deepEqual(await gl.prComment({ prUrl: MR, body: 'hello', env: ENV }), { ok: true });
      assert.deepEqual(f.calls[0].body, { body: 'hello' });
      assert.equal(f.calls[0].headers['PRIVATE-TOKEN'], 'glpat-test');
      const s = fakeFetch([{ match: /\/merge_requests\/12\/notes$/, method: 'POST', reply: res(201, { id: 1 }) }]);
      gl._testing.setFetch(s);
      assert.deepEqual(await gl.prComment({ prUrl: MR, body: 'hi', env: SPLIT }), { ok: true });
      assert.equal(s.calls[0].headers['PRIVATE-TOKEN'], 'glpat-write-tok');
      const r = fakeFetch([{ match: /\/merge_requests\/12\/discussions\/disc-1\/notes$/, method: 'POST', reply: res(201, { id: 2 }) }]);
      gl._testing.setFetch(r);
      assert.deepEqual(await gl.replyToThread({ prUrl: MR, threadId: 'disc-1', body: 'reply', env: ENV }), { ok: true });
      assert.deepEqual(r.calls[0].body, { body: 'reply' });
      assert.equal(r.calls[0].url, `${PROJ}/merge_requests/12/discussions/disc-1/notes`);
      assert.deepEqual(await gl.replyToThread({ prUrl: MR, threadId: '', body: 'reply', env: ENV }), { ok: false, class: 'failed', error: 'invalid thread reply request' });
      assert.deepEqual(await gl.prComment({ prUrl: 'nope', body: 'x', env: ENV }), { ok: false, class: 'failed', error: 'invalid GitLab merge request URL' });
    } },
  ]);
});

test('strict lookups throw classified errors; a 404 is still null; non-strict stays null', async () => {
  const lookups = [
    ['viewPr', (strict) => gl.viewPr({ prUrl: MR, env: ENV, strict })],
    ['findPrForBranch', (strict) => gl.findPrForBranch({ head: 'feat/x', baseRepo: REPO, env: ENV, strict })],
  ];
  const answers = [
    ['429 with Retry-After', () => res(429, {}, { retryAfter: '30' }), 'rate-limited'],
    ['403 saying rate limit', () => res(403, { message: 'Rate limit exceeded' }), 'rate-limited'],
    ['403', () => res(403, { message: 'Forbidden' }), 'auth'],
    ['401', () => res(401, {}), 'auth'],
    ['500', () => res(500, { message: 'boom' }), 'failed'],
    ['an unreadable answer', () => res(200, { nope: true }), 'failed'],
    ['network', () => { throw new TypeError('fetch failed'); }, 'network'],
    ['timeout', () => { throw Object.assign(new Error('slow'), { name: 'TimeoutError' }); }, 'timeout'],
  ];
  await checkRows(lookups.flatMap(([name, lookup]) => [
    ...answers.map(([label, answer, kind]) => ({ name: `${name}: ${label}`, run: async () => {
      gl._testing.setFetch(async () => answer());
      await assert.rejects(lookup(true), (e) => e.kind === kind && (kind !== 'rate-limited' || Number.isFinite(e.retryAt)));
      assert.equal(await lookup(false), null);
    } })),
    { name: `${name}: 404 is null`, run: async () => {
      gl._testing.setFetch(async () => res(404, {}));
      assert.equal(await lookup(true), null);
    } },
  ]));
});

test('transport: a malformed body is null (never a throw) and 204 is never parsed', async () => {
  const badJson = (status) => ({ status, ok: status >= 200 && status < 300, headers: { get: () => null },
    json: async () => { throw new SyntaxError('Unexpected end of JSON input'); } });
  gl._testing.setFetch(async () => badJson(200));
  assert.equal(await gl.viewPr({ prUrl: MR, env: ENV }), null);
  await assert.rejects(gl.viewPr({ prUrl: MR, env: ENV, strict: true }),
    (e) => e.kind === 'failed' && e.message === 'malformed GitLab merge request');
  gl._testing.setFetch(async () => badJson(500));
  await assert.rejects(gl.viewPr({ prUrl: MR, env: ENV, strict: true }),
    (e) => e.kind === 'failed' && e.message === 'GitLab 500');
  const f = fakeFetch([{ match: MR_RE, method: 'PUT', reply: { status: 204, ok: true, headers: { get: () => null },
    json: async () => { throw new Error('204 must never be parsed'); }, text: async () => '' } }]);
  gl._testing.setFetch(f);
  assert.deepEqual(await gl.closePr({ prUrl: MR, env: ENV }), { ok: true });
  assert.equal(f.calls.length, 1);
});

const MR_WATCH = /\/projects\/group%2Fsub%2Fproject\/merge_requests\/12\?include_diverged_commits_count=true$/;
const BRANCH_HEAD = /\/repository\/branches\/feat%2Fx$/;
const BRANCH_BASE = /\/repository\/branches\/main$/;
const HEAD_STATUSES = /\/commits\/headsha1\/statuses\?per_page=100$/;
const BASE_STATUSES = /\/commits\/basesha1\/statuses\?per_page=100$/;
const DISCUSSIONS = /\/merge_requests\/12\/discussions\?per_page=100$/;
const NOTES = /\/merge_requests\/12\/notes\?per_page=100$/;
const PROJECT = /\/projects\/group%2Fsub%2Fproject$/;
const watchRoutes = ({ mr = mrJson(), statuses = [], discussions = [], notes = [], visibility = 'private', baseStatuses = null, reviewers } = {}) => {
  const routes = [
    { match: MR_WATCH, reply: res(200, reviewers ? mrJson({ ...mr, reviewers }) : mr) },
    { match: BRANCH_HEAD, reply: res(200, { commit: { id: 'headsha1' } }) },
    { match: BRANCH_BASE, reply: res(200, { commit: { id: 'basesha1' } }) },
    { match: HEAD_STATUSES, reply: res(200, statuses) },
    { match: DISCUSSIONS, reply: res(200, discussions) },
    { match: NOTES, reply: res(200, notes) },
    { match: PROJECT, reply: res(200, { id: 5, visibility }) },
  ];
  if (baseStatuses) routes.push({ match: BASE_STATUSES, reply: res(200, baseStatuses) });
  return routes;
};

test('GitLab PR provider: Watch PR snapshot', async () => {
  await checkRows([
    { name: 'watch: facts, check contexts (job id), status contexts, base skipped when no head check failed', run: async () => {
      const f = fakeFetch(watchRoutes({
        mr: mrJson({ title: 'Watch me', diverged_commits_count: 3 }),
        statuses: [
          { name: 'rspec', status: 'success', target_url: 'https://gitlab.com/group/sub/project/-/jobs/555' },
          { name: 'lint', status: 'running', target_url: 'https://gitlab.com/group/sub/project/-/jobs/556' },
        ],
      }));
      gl._testing.setFetch(f);
      const r = await gl.prWatchSnapshot({ prUrl: MR, env: ENV });
      assert.equal(r.ok, true);
      const pr = r.pr;
      assert.equal(pr.state, 'OPEN');
      assert.equal(pr.url, MR);
      assert.equal(pr.number, 12);
      assert.equal(pr.branch, 'feat/x');
      assert.equal(pr.base, 'main');
      assert.equal(pr.title, 'Watch me');
      assert.equal(pr.isDraft, false);
      assert.deepEqual(pr.author, { login: 'alice' });
      assert.equal(pr.headSha, 'headsha1');
      assert.equal(pr.baseSha, 'basesha1');
      assert.equal(pr.behindBy, 3);
      assert.equal(pr.mergeable, 'MERGEABLE');
      assert.deepEqual(pr.baseFailing, []);
      assert.deepEqual(pr.basePassing, []);
      assert.deepEqual(pr.basePending, []);
      assert.equal(pr.baseSettled, true);
      assert.equal(f.calls.some((c) => c.url.includes('include_diverged_commits_count=true')), true, 'behindBy is asked for');
      assert.deepEqual(pr.contexts, [
        { type: 'check', databaseId: 555, name: 'rspec', status: 'COMPLETED', conclusion: 'SUCCESS', detailsUrl: 'https://gitlab.com/group/sub/project/-/jobs/555' },
        { type: 'check', databaseId: 556, name: 'lint', status: 'IN_PROGRESS', conclusion: null, detailsUrl: 'https://gitlab.com/group/sub/project/-/jobs/556' },
      ]);
      assert.equal(f.calls.some((c) => c.url.includes('/commits/basesha1/statuses')), false);
    } },
    { name: 'watch: status states map; base read only after a failing head check', run: async () => {
      const f = fakeFetch(watchRoutes({
        statuses: [
          { name: 'external', status: 'failed', target_url: 'https://ci.example.com/1' },
          { name: 'cancel', status: 'canceled', target_url: null },
          { name: 'skip', status: 'skipped', target_url: null },
          { name: 'ext2', status: 'success', target_url: 'https://ci.example.com/2' },
        ],
        baseStatuses: [
          { name: 'external', status: 'failed' },
          { name: 'deploy', status: 'success' },
          { name: 'e2e', status: 'running' },
        ],
      }));
      gl._testing.setFetch(f);
      const r = await gl.prWatchSnapshot({ prUrl: MR, env: ENV });
      assert.equal(r.ok, true);
      assert.deepEqual(r.pr.contexts, [
        { type: 'status', context: 'external', state: 'FAILURE', targetUrl: 'https://ci.example.com/1', isRequired: false, headSha: 'headsha1' },
        { type: 'status', context: 'cancel', state: 'ERROR', targetUrl: null, isRequired: false, headSha: 'headsha1' },
        { type: 'status', context: 'skip', state: 'SUCCESS', targetUrl: null, isRequired: false, headSha: 'headsha1' },
        { type: 'status', context: 'ext2', state: 'SUCCESS', targetUrl: 'https://ci.example.com/2', isRequired: false, headSha: 'headsha1' },
      ]);
      assert.deepEqual(r.pr.baseFailing, ['external']);
      assert.deepEqual(r.pr.basePassing, ['deploy']);
      assert.deepEqual(r.pr.basePending, ['e2e']);
      assert.equal(r.pr.baseSettled, false);
      assert.equal(f.calls.some((c) => BASE_STATUSES.test(c.url)), true);
    } },
    { name: 'watch: a manual job is settled (ignored), so a failing check beside it stays visible and the base settles', run: async () => {
      const f = fakeFetch(watchRoutes({
        statuses: [
          { name: 'rspec', status: 'failed', target_url: 'https://gitlab.com/group/sub/project/-/jobs/11' },
          { name: 'deploy', status: 'manual', target_url: 'https://gitlab.com/group/sub/project/-/jobs/12' },
          { name: 'skip', status: 'skipped', target_url: null },
        ],
        baseStatuses: [
          { name: 'deploy', status: 'manual' },
          { name: 'unit', status: 'success' },
        ],
      }));
      gl._testing.setFetch(f);
      const r = await gl.prWatchSnapshot({ prUrl: MR, env: ENV });
      assert.equal(r.ok, true);
      assert.deepEqual(r.pr.contexts, [
        { type: 'check', databaseId: 11, name: 'rspec', status: 'COMPLETED', conclusion: 'FAILURE', detailsUrl: 'https://gitlab.com/group/sub/project/-/jobs/11' },
        { type: 'check', databaseId: 12, name: 'deploy', status: 'COMPLETED', conclusion: 'SUCCESS', detailsUrl: 'https://gitlab.com/group/sub/project/-/jobs/12' },
        { type: 'status', context: 'skip', state: 'SUCCESS', targetUrl: null, isRequired: false, headSha: 'headsha1' },
      ]);
      assert.deepEqual(r.pr.baseFailing, []);
      assert.deepEqual(r.pr.basePending, []);
      assert.deepEqual(r.pr.basePassing, ['deploy', 'unit']);
      assert.equal(r.pr.baseSettled, true);
    } },
    { name: 'watch: GitLab alive statuses (waiting_for_callback, canceling) stay pending, never passing; an unknown status is pending too', run: async () => {
      const f = fakeFetch(watchRoutes({
        statuses: [
          { name: 'rspec', status: 'failed', target_url: 'https://gitlab.com/group/sub/project/-/jobs/11' },
          { name: 'cb', status: 'waiting_for_callback', target_url: 'https://gitlab.com/group/sub/project/-/jobs/13' },
          { name: 'cancel', status: 'canceling', target_url: null },
          { name: 'future', status: 'some_future_status', target_url: null },
        ],
        baseStatuses: [
          { name: 'deploy', status: 'manual' },
          { name: 'unit', status: 'success' },
          { name: 'cb', status: 'waiting_for_callback' },
        ],
      }));
      gl._testing.setFetch(f);
      const r = await gl.prWatchSnapshot({ prUrl: MR, env: ENV });
      assert.equal(r.ok, true);
      assert.deepEqual(r.pr.contexts, [
        { type: 'check', databaseId: 11, name: 'rspec', status: 'COMPLETED', conclusion: 'FAILURE', detailsUrl: 'https://gitlab.com/group/sub/project/-/jobs/11' },
        { type: 'check', databaseId: 13, name: 'cb', status: 'IN_PROGRESS', conclusion: null, detailsUrl: 'https://gitlab.com/group/sub/project/-/jobs/13' },
        { type: 'status', context: 'cancel', state: 'PENDING', targetUrl: null, isRequired: false, headSha: 'headsha1' },
        { type: 'status', context: 'future', state: 'PENDING', targetUrl: null, isRequired: false, headSha: 'headsha1' },
      ]);
      assert.deepEqual(r.pr.baseFailing, []);
      assert.deepEqual(r.pr.basePending, ['cb']);
      assert.deepEqual(r.pr.basePassing, ['deploy', 'unit']);
      assert.equal(r.pr.baseSettled, false);
    } },
    { name: 'watch: threads and comments — private project trusts everyone, bot never; system/discussion notes excluded', run: async () => {
      gl._testing.setFetch(fakeFetch(watchRoutes({
        discussions: [
          { id: 'disc-1', notes: [
            { id: 101, body: 'first', author: { username: 'stranger' }, resolved: false },
            { id: 102, body: 'reply', author: { username: 'alice' }, resolved: true },
          ] },
          { id: 'disc-2', notes: [{ id: 201, body: 'bot note', author: { username: 'botty', bot: true }, resolved: true }] },
          { id: 'disc-3', notes: [{ id: 301, body: 'system', system: true, author: { username: 'alice' }, resolved: true }] },
          { id: 'disc-4', notes: [] },
        ],
        notes: [
          { id: 1, body: 'top comment', author: { username: 'stranger' }, created_at: '2025-01-01T00:00:00Z', updated_at: '2025-01-02T00:00:00Z' },
          { id: 2, body: 'inside discussion', author: { username: 'alice' }, discussion_id: 'disc-1', created_at: '2025-01-01T00:00:00Z', updated_at: '2025-01-01T00:00:00Z' },
          { id: 3, body: 'system note', system: true, author: { username: 'alice' } },
        ],
      })));
      const r = await gl.prWatchSnapshot({ prUrl: MR, env: ENV });
      assert.equal(r.ok, true);
      assert.deepEqual(r.pr.threads, [
        { nodeId: 'disc-1', isResolved: false, comments: [
          { databaseId: 101, body: 'first', author: { login: 'stranger' }, authorAssociation: 'MEMBER' },
          { databaseId: 102, body: 'reply', author: { login: 'alice' }, authorAssociation: 'MEMBER' },
        ] },
        { nodeId: 'disc-2', isResolved: true, comments: [
          { databaseId: 201, body: 'bot note', author: { login: 'botty' }, authorAssociation: 'NONE' },
        ] },
      ]);
      assert.deepEqual(r.pr.comments, [
        { databaseId: 1, body: 'top comment', author: { login: 'stranger' }, authorAssociation: 'MEMBER', isMinimized: false,
          createdAt: '2025-01-01T00:00:00Z', updatedAt: '2025-01-02T00:00:00Z' },
      ]);
      assert.deepEqual(r.pr.reviews, []);
    } },
    { name: 'watch: a public project trusts only the MR author and listed reviewers; a bot is never trusted', run: async () => {
      gl._testing.setFetch(fakeFetch(watchRoutes({
        visibility: 'public',
        reviewers: [{ username: 'rev' }],
        discussions: [
          { id: 'd1', notes: [
            { id: 1, body: 'author', author: { username: 'alice' }, resolved: true },
            { id: 2, body: 'reviewer', author: { username: 'rev' }, resolved: true },
            { id: 3, body: 'stranger', author: { username: 'mallory' }, resolved: true },
            { id: 4, body: 'bot reviewer', author: { username: 'rev', bot: true }, resolved: true },
          ] },
        ],
        notes: [
          { id: 10, body: 'by reviewer', author: { username: 'rev' }, created_at: '2025-01-01T00:00:00Z', updated_at: '2025-01-01T00:00:00Z' },
          { id: 11, body: 'by stranger', author: { username: 'mallory' }, created_at: '2025-01-01T00:00:00Z', updated_at: '2025-01-01T00:00:00Z' },
        ],
      })));
      const r = await gl.prWatchSnapshot({ prUrl: MR, env: ENV });
      assert.equal(r.ok, true);
      assert.deepEqual(r.pr.threads[0].comments.map((c) => c.authorAssociation), ['MEMBER', 'MEMBER', 'NONE', 'NONE']);
      assert.equal(r.pr.threads[0].isResolved, true);
      assert.deepEqual(r.pr.comments.map((c) => [c.databaseId, c.authorAssociation]), [[10, 'MEMBER'], [11, 'NONE']]);
    } },
    { name: 'watch: an internal project trusts every commenter as a member, like a private one', run: async () => {
      gl._testing.setFetch(fakeFetch(watchRoutes({
        visibility: 'internal',
        discussions: [{ id: 'd-int', notes: [{ id: 301, body: 'internal note', author: { username: 'stranger' }, resolved: false }] }],
      })));
      const r = await gl.prWatchSnapshot({ prUrl: MR, env: ENV });
      assert.equal(r.ok, true);
      assert.equal(r.pr.threads[0].comments[0].authorAssociation, 'MEMBER');
    } },
    { name: 'watch: a fork MR reads its source branch, statuses and job log from the source project; discussions stay on the base project', run: async () => {
      const f = fakeFetch([
        { match: MR_WATCH, reply: res(200, mrJson({ source_project_id: 200, target_project_id: 5, diverged_commits_count: 4 })) },
        { match: /\/projects\/200\/repository\/branches\/feat%2Fx$/, reply: res(200, { commit: { id: 'headsha1' } }) },
        { match: /\/projects\/group%2Fsub%2Fproject\/repository\/branches\/main$/, reply: res(200, { commit: { id: 'basesha1' } }) },
        { match: /\/projects\/200\/repository\/commits\/headsha1\/statuses\?per_page=100$/, reply: res(200, [
          { name: 'rspec', status: 'failed', target_url: 'https://gitlab.com/me/project/-/jobs/555' },
        ]) },
        { match: /\/projects\/group%2Fsub%2Fproject\/repository\/commits\/basesha1\/statuses\?per_page=100$/, reply: res(200, []) },
        { match: /\/projects\/group%2Fsub%2Fproject\/merge_requests\/12\/discussions\?per_page=100$/, reply: res(200, [
          { id: 'd1', notes: [{ id: 1, body: 'fork note', author: { username: 'alice' }, resolved: false }] },
        ]) },
        { match: /\/projects\/group%2Fsub%2Fproject\/merge_requests\/12\/notes\?per_page=100$/, reply: res(200, []) },
        { match: /\/projects\/group%2Fsub%2Fproject$/, reply: res(200, { id: 5, visibility: 'private' }) },
      ]);
      gl._testing.setFetch(f);
      const r = await gl.prWatchSnapshot({ prUrl: MR, env: ENV });
      assert.equal(r.ok, true, r.error);
      assert.equal(r.pr.headSha, 'headsha1');
      assert.equal(r.pr.baseSha, 'basesha1');
      assert.equal(r.pr.behindBy, 4);
      assert.deepEqual(r.pr.contexts.map((c) => [c.type, c.databaseId, c.conclusion]), [['check', 555, 'FAILURE']]);
      assert.equal(r.pr.threads[0].nodeId, 'd1');
      const urls = f.calls.map((c) => c.url);
      assert.equal(urls.some((u) => /\/projects\/group%2Fsub%2Fproject\/repository\/branches\/feat%2Fx$/.test(u)), false, 'source branch tip is not read from the base project');
      assert.equal(urls.some((u) => /\/projects\/group%2Fsub%2Fproject\/repository\/commits\/headsha1\/statuses/.test(u)), false, 'source statuses are not read from the base project');
      assert.equal(urls.some((u) => /\/projects\/200\/merge_requests/.test(u)), false, 'MR discussions/notes stay on the base project');
      // The job log of a fork MR's failing check is read from the source project too.
      const log = fakeFetch([
        { match: MR_RE, reply: res(200, mrJson({ source_project_id: 200, target_project_id: 5 })) },
        { match: /\/projects\/200\/jobs\/555\/trace$/, reply: res(200, null, { text: 'log line' }) },
      ]);
      gl._testing.setFetch(log);
      assert.deepEqual(await gl.failedBuildLog({ prUrl: MR, databaseId: 555, env: ENV }), { ok: true, text: 'log line' });
    } },
    { name: 'watch: a deleted source branch (404) degrades to the MR\'s own head sha instead of failing the snapshot', run: async () => {
      const statusesUrl = /\/commits\/mrsha1\/statuses\?per_page=100$/;
      const f = fakeFetch([
        { match: MR_WATCH, reply: res(200, mrJson({ sha: 'mrsha1' })) },
        { match: BRANCH_HEAD, reply: res(404, { message: '404 Branch Not Found' }) },
        { match: BRANCH_BASE, reply: res(200, { commit: { id: 'basesha1' } }) },
        { match: statusesUrl, reply: res(200, []) },
        { match: DISCUSSIONS, reply: res(200, []) },
        { match: NOTES, reply: res(200, []) },
        { match: PROJECT, reply: res(200, { id: 5, visibility: 'private' }) },
      ]);
      gl._testing.setFetch(f);
      const r = await gl.prWatchSnapshot({ prUrl: MR, env: ENV });
      assert.equal(r.ok, true);
      assert.equal(r.pr.headSha, 'mrsha1');
      assert.deepEqual(r.pr.contexts, []);
      assert.equal(f.calls.some((c) => statusesUrl.test(c.url)), true);
    } },
    { name: 'watch: a merged or closed MR short-circuits with empty contexts, threads, reviews and comments', run: async () => {
      for (const [state, expected] of [['merged', 'MERGED'], ['closed', 'CLOSED'], ['locked', 'CLOSED']]) {
        const f = fakeFetch([{ match: MR_WATCH, reply: res(200, mrJson({ state, title: 'Done', sha: 'hsha', diff_refs: { base_sha: 'bsha', head_sha: 'hsha' } })) }]);
        gl._testing.setFetch(f);
        const r = await gl.prWatchSnapshot({ prUrl: MR, env: ENV });
        assert.equal(r.ok, true);
        assert.equal(r.pr.state, expected);
        assert.equal(r.pr.title, 'Done');
        assert.equal(r.pr.number, 12);
        assert.equal(r.pr.branch, 'feat/x');
        assert.equal(r.pr.base, 'main');
        assert.deepEqual(r.pr.contexts, []);
        assert.deepEqual(r.pr.threads, []);
        assert.deepEqual(r.pr.reviews, []);
        assert.deepEqual(r.pr.comments, []);
        assert.equal(f.calls.length, 1, 'only the MR was read');
      }
    } },
    { name: 'watch: failures map to rate-limit / auth / failed', run: async () => {
      await checkRows([
        { name: 'invalid URL', run: async () => {
          gl._testing.setFetch(fakeFetch([]));
          assert.deepEqual(await gl.prWatchSnapshot({ prUrl: 'nope', env: ENV }), { ok: false, class: 'failed', error: 'invalid GitLab merge request URL' });
        } },
        { name: '403 → auth', run: async () => {
          gl._testing.setFetch(fakeFetch([{ match: /./, reply: res(403, { message: 'Forbidden' }) }]));
          const r = await gl.prWatchSnapshot({ prUrl: MR, env: ENV });
          assert.deepEqual([r.ok, r.class], [false, 'auth']);
        } },
        { name: '429 → rate-limit', run: async () => {
          gl._testing.setFetch(fakeFetch([{ match: /./, reply: res(429, {}, { retryAfter: '30' }) }]));
          const r = await gl.prWatchSnapshot({ prUrl: MR, env: ENV });
          assert.deepEqual([r.ok, r.class], [false, 'rate-limit']);
        } },
        { name: '500 → failed', run: async () => {
          gl._testing.setFetch(fakeFetch([{ match: /./, reply: res(500, { message: 'boom' }) }]));
          const r = await gl.prWatchSnapshot({ prUrl: MR, env: ENV });
          assert.deepEqual([r.ok, r.class], [false, 'failed']);
        } },
      ]);
    } },
    { name: 'prCheckFacts: GitHub-terms items, reviewDecision null, draft from the MR, threads skipped', run: async () => {
      const f = fakeFetch([
        { match: MR_WATCH, reply: res(200, mrJson({ draft: true, title: 'Draft: T' })) },
        { match: BRANCH_HEAD, reply: res(200, { commit: { id: 'headsha1' } }) },
        { match: BRANCH_BASE, reply: res(200, { commit: { id: 'basesha1' } }) },
        { match: HEAD_STATUSES, reply: res(200, [
          { name: 'rspec', status: 'success', target_url: 'https://gitlab.com/group/sub/project/-/jobs/555' },
          { name: 'deploy', status: 'success', target_url: 'https://deploy.example.com/1' },
        ]) },
      ]);
      gl._testing.setFetch(f);
      const r = await gl.prCheckFacts({ prUrl: MR, env: ENV });
      assert.deepEqual(r, {
        items: [
          { __typename: 'CheckRun', name: 'rspec', status: 'COMPLETED', conclusion: 'SUCCESS' },
          { __typename: 'StatusContext', context: 'deploy', state: 'SUCCESS' },
        ],
        mergeable: 'MERGEABLE', mergeState: null, reviewDecision: null, draft: true, base: 'main', baseFailing: [],
      });
      assert.equal(f.calls.some((c) => /\/discussions|\/notes/.test(c.url)), false);
      // The Draft: title alone makes the MR a draft, as viewPr and createPr already read it (reach).
      gl._testing.setFetch(fakeFetch([
        { match: MR_WATCH, reply: res(200, mrJson({ draft: false, title: 'Draft: T' })) },
        { match: BRANCH_HEAD, reply: res(200, { commit: { id: 'headsha1' } }) },
        { match: BRANCH_BASE, reply: res(200, { commit: { id: 'basesha1' } }) },
        { match: HEAD_STATUSES, reply: res(200, []) },
      ]));
      assert.equal((await gl.prCheckFacts({ prUrl: MR, env: ENV })).draft, true, 'the Draft: title alone is a draft');
      gl._testing.setFetch(fakeFetch([{ match: MR_WATCH, reply: res(200, mrJson({ state: 'merged' })) }]));
      assert.equal(await gl.prCheckFacts({ prUrl: MR, env: ENV }), null);
      gl._testing.setFetch(fakeFetch([{ match: /./, reply: res(500, {}) }]));
      assert.equal(await gl.prCheckFacts({ prUrl: MR, env: ENV }), null);
    } },
    { name: 'failedBuildLog: last 200 lines of the job trace; an unknown job → not found', run: async () => {
      const lines = Array.from({ length: 250 }, (_, i) => `line ${i + 1}`);
      const f = fakeFetch([
        { match: MR_RE, reply: res(200, mrJson({ source_project_id: 5, target_project_id: 5 })) },
        { match: /\/projects\/group%2Fsub%2Fproject\/jobs\/555\/trace$/, reply: res(200, null, { text: lines.join('\n') }) },
      ]);
      gl._testing.setFetch(f);
      const r = await gl.failedBuildLog({ prUrl: MR, databaseId: 555, env: ENV });
      assert.equal(r.ok, true);
      const kept = r.text.split('\n');
      assert.equal(kept.length, 200);
      assert.equal(kept[0], 'line 51');
      assert.equal(kept.at(-1), 'line 250');
      gl._testing.setFetch(fakeFetch([{ match: /\/jobs\/555\/trace$/, reply: res(404, { message: '404 Not found' }) }]));
      assert.deepEqual(await gl.failedBuildLog({ prUrl: MR, databaseId: 555, env: ENV }),
        { ok: false, class: 'failed', error: 'GitLab job #555 not found' });
      gl._testing.setFetch(fakeFetch([]));
      assert.equal((await gl.failedBuildLog({ prUrl: MR, databaseId: 0, env: ENV })).class, 'failed');
    } },
    { name: 'mrSummary: open/draft/merged/closed, null on failure or invalid URL', run: async () => {
      for (const [extra, state] of [[{}, 'open'], [{ title: 'Draft: T' }, 'draft'], [{ draft: true }, 'draft'], [{ state: 'merged' }, 'merged'], [{ state: 'closed' }, 'closed'], [{ state: 'locked' }, 'closed']]) {
        gl._testing.setFetch(fakeFetch([{ match: MR_RE, reply: res(200, mrJson(extra)) }]));
        assert.deepEqual(await gl.mrSummary({ prUrl: MR, env: ENV }), { kind: 'pr', title: extra.title || 'T', state });
      }
      gl._testing.setFetch(fakeFetch([{ match: MR_RE, reply: res(404, {}) }]));
      assert.equal(await gl.mrSummary({ prUrl: MR, env: ENV }), null);
      assert.equal(await gl.mrSummary({ prUrl: 'nope', env: ENV }), null);
      gl._testing.setFetch(async () => { throw new TypeError('fetch failed'); });
      assert.equal(await gl.mrSummary({ prUrl: MR, env: ENV }), null);
    } },
  ]);
});

test('GitLab PR provider: merge requests disabled on a project', async () => {
  await checkRows([
    { name: 'create: merge_requests_enabled false → the disabled message, and no merge-request request at all', run: async () => {
      const f = fakeFetch([
        { match: PROJ_RE, reply: projOk({ merge_requests_enabled: false }) },
        { match: LIST_OPEN, reply: res(200, []) },
        { match: /\/merge_requests$/, method: 'POST', reply: res(201, { iid: 12 }) },
      ]);
      gl._testing.setFetch(f);
      const r = await gl.createPr({ base: 'main', head: 'feat/x', title: 'T', baseRepo: REPO, env: ENV });
      assert.deepEqual(r, { ok: false, kind: 'failed', error: disabledMsg() });
      assert.deepEqual(f.calls.map((c) => c.url), [PROJ], 'only the project gate read');
      assert.equal(JSON.stringify(r).includes('glpat-test'), false);
    } },
    { name: 'create: no web_url → the message falls back to the derived project URL', run: async () => {
      // A blank web_url is the same fallback; a wrong-typed one is ignored rather than stringified.
      for (const web of [undefined, '', '   ', 42]) {
        gl._testing.setFetch(fakeFetch([{ match: PROJ_RE, reply: projOk({ merge_requests_enabled: false, web_url: web }) }]));
        const r = await gl.createPr({ base: 'main', head: 'feat/x', title: 'T', baseRepo: REPO, env: ENV });
        assert.deepEqual(r, { ok: false, kind: 'failed', error: disabledMsg(PROJECT_WEB) });
      }
      // The fallback is DERIVED, not a constant: a sub-path install keeps its prefix when the answer carries none.
      const ENV_SUB = { WORCA_GITLAB_TOKEN: 'glpat-test', WORCA_GITLAB_HOSTS: 'gitlab.iliyans.net', WORCA_GITLAB_API_BASE: 'https://gitlab.iliyans.net/gitlab/api/v4' };
      gl._testing.setFetch(fakeFetch([{ match: /\/projects\/group%2Fsub%2Fproject$/, reply: projOk({ merge_requests_enabled: false, web_url: '' }) }]));
      const sub = await gl.createPr({ base: 'main', head: 'feat/x', title: 'T',
        baseRepo: { name: 'origin', host: 'gitlab.iliyans.net', owner: 'group/sub', repo: 'project' }, env: ENV_SUB });
      assert.deepEqual(sub, { ok: false, kind: 'failed',
        error: disabledMsg('https://gitlab.iliyans.net/gitlab/group/sub/project') });
    } },
    { name: 'create: a sub-path install → the message uses the project web_url the instance answered with', run: async () => {
      const ENV_SUB = { WORCA_GITLAB_TOKEN: 'glpat-test', WORCA_GITLAB_HOSTS: 'gitlab.iliyans.net', WORCA_GITLAB_API_BASE: 'https://gitlab.iliyans.net/gitlab/api/v4' };
      const rx = (s) => new RegExp(`^${s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`);
      const f = fakeFetch([{ match: rx(`https://gitlab.iliyans.net/gitlab/api/v4/projects/${PATH}`),
        reply: projOk({ merge_requests_enabled: false, web_url: 'https://gitlab.iliyans.net/gitlab/group/sub/project' }) }]);
      gl._testing.setFetch(f);
      const r = await gl.createPr({ base: 'main', head: 'feat/x', title: 'T',
        baseRepo: { name: 'origin', host: 'gitlab.iliyans.net', owner: 'group/sub', repo: 'project' }, env: ENV_SUB });
      assert.deepEqual(r, { ok: false, kind: 'failed',
        error: disabledMsg('https://gitlab.iliyans.net/gitlab/group/sub/project') });
    } },
    { name: 'create: a fork whose target project has merge requests disabled → the disabled message, the source project never read', run: async () => {
      const fork = { name: 'fork', host: 'gitlab.com', owner: 'me', repo: 'project', forge: 'gitlab' };
      const f = fakeFetch([
        { match: PROJ_RE, reply: projOk({ merge_requests_enabled: false }) },
        { match: /\/projects\/me%2Fproject$/, reply: res(200, { id: 200 }) },
        { match: LIST_OPEN, reply: res(200, []) },
      ]);
      gl._testing.setFetch(f);
      const r = await gl.createPr({ base: 'main', head: 'feat/x', title: 'T', baseRepo: REPO, pushRepo: fork, env: ENV });
      assert.deepEqual(r, { ok: false, kind: 'failed', error: disabledMsg() });
      assert.deepEqual(f.calls.map((c) => c.url), [PROJ]);
    } },
    { name: 'create: can_create_merge_request_in false and no open MR → the cannot-create message, no POST', run: async () => {
      const f = fakeFetch([
        { match: PROJ_RE, reply: projOk({ can_create_merge_request_in: false }) },
        { match: LIST_OPEN, reply: res(200, []) },
        { match: /\/merge_requests$/, method: 'POST', reply: res(201, { iid: 12 }) },
      ]);
      gl._testing.setFetch(f);
      const r = await gl.createPr({ base: 'main', head: 'feat/x', title: 'T', baseRepo: REPO, env: ENV });
      assert.deepEqual(r, { ok: false, kind: 'failed', error: cannotMsg() });
      assert.deepEqual(f.calls.map((c) => c.url), [PROJ, `${PROJ}/merge_requests?state=opened&source_branch=feat%2Fx&per_page=100`]);
    } },
    { name: 'create: can_create_merge_request_in false but an open MR exists → the MR is still reused, no POST', run: async () => {
      const f = fakeFetch([
        { match: PROJ_RE, reply: projOk({ can_create_merge_request_in: false }) },
        { match: LIST_OPEN, reply: res(200, [{ iid: 12, source_branch: 'feat/x', target_branch: 'main',
          source_project_id: 5, target_project_id: 5 }]) },
        { match: /\/merge_requests$/, method: 'POST', reply: res(201, { iid: 13 }) },
      ]);
      gl._testing.setFetch(f);
      const r = await gl.createPr({ base: 'main', head: 'feat/x', title: 'T', baseRepo: REPO, env: ENV });
      assert.deepEqual(r, { ok: true, url: MR, number: 12, existed: true });
      assert.equal(f.calls.some((c) => c.method === 'POST'), false);
    } },
    { name: 'create: both flags false → the disabled message wins', run: async () => {
      gl._testing.setFetch(fakeFetch([{ match: PROJ_RE, reply: projOk({ merge_requests_enabled: false, can_create_merge_request_in: false }) }]));
      const r = await gl.createPr({ base: 'main', head: 'feat/x', title: 'T', baseRepo: REPO, env: ENV });
      assert.deepEqual(r, { ok: false, kind: 'failed', error: disabledMsg() });
    } },
    { name: 'create: a project answer without the flags proceeds (an older GitLab or a minimal fixture)', run: async () => {
      const f = fakeFetch([
        { match: PROJ_RE, reply: res(200, { id: 5 }) },
        { match: LIST_OPEN, reply: res(200, []) },
        { match: /\/merge_requests$/, method: 'POST', reply: res(201, { iid: 12 }) },
      ]);
      gl._testing.setFetch(f);
      assert.deepEqual(await gl.createPr({ base: 'main', head: 'feat/x', title: 'T', baseRepo: REPO, env: ENV }),
        { ok: true, url: MR, number: 12, existed: false });
      assert.equal(f.calls.length, 3);
    } },
    { name: 'read: viewPr strict 403 on a project with merge requests disabled → failed, not auth; non-strict is null', run: async () => {
      const f = fakeFetch([
        { match: MR_RE, reply: res(403, { message: '403 Forbidden' }) },
        { match: PROJ_RE, reply: projOk({ merge_requests_enabled: false }) },
      ]);
      gl._testing.setFetch(f);
      await assert.rejects(gl.viewPr({ prUrl: MR, env: ENV, strict: true }),
        (e) => e.kind === 'failed' && e.status === 403 && e.message === disabledMsg());
      assert.equal(await gl.viewPr({ prUrl: MR, env: ENV }), null);
      assert.equal(f.calls.filter((c) => PROJ_RE.test(c.url)).length, 2, 'one project read per lookup');
      assert.equal(f.calls.every((c) => c.headers['PRIVATE-TOKEN'] === 'glpat-test'), true);
    } },
    { name: 'read: findPrForBranch strict 403 on a disabled project → failed; non-strict is null', run: async () => {
      const f = fakeFetch([
        { match: LIST_FIND, reply: res(403, { message: '403 Forbidden' }) },
        { match: PROJ_RE, reply: projOk({ merge_requests_enabled: false }) },
      ]);
      gl._testing.setFetch(f);
      await assert.rejects(gl.findPrForBranch({ head: 'feat/x', baseRepo: REPO, env: ENV, strict: true }),
        (e) => e.kind === 'failed' && e.message === disabledMsg());
      assert.equal(await gl.findPrForBranch({ head: 'feat/x', baseRepo: REPO, env: ENV }), null);
    } },
    { name: 'read: prWatchSnapshot 403 on a disabled project → class failed with the honest message', run: async () => {
      gl._testing.setFetch(fakeFetch([
        { match: MR_WATCH, reply: res(403, { message: '403 Forbidden' }) },
        { match: PROJ_RE, reply: projOk({ merge_requests_enabled: false }) },
      ]));
      assert.deepEqual(await gl.prWatchSnapshot({ prUrl: MR, env: ENV }), { ok: false, class: 'failed', error: disabledMsg() });
    } },
    { name: 'read: 403 on a project whose merge requests are enabled stays the token-refused auth error', run: async () => {
      gl._testing.setFetch(fakeFetch([
        { match: MR_WATCH, reply: res(403, { message: '403 Forbidden' }) },
        { match: PROJ_RE, reply: projOk() },
      ]));
      assert.deepEqual(await gl.prWatchSnapshot({ prUrl: MR, env: ENV }),
        { ok: false, class: 'auth', error: 'GitLab refused the token (expired, revoked, or missing a scope)' });
    } },
    { name: 'read: 403 rate-limit text is still rate-limited — the project is never read', run: async () => {
      const f = fakeFetch([
        { match: MR_RE, reply: res(403, { message: 'Rate limit exceeded' }) },
        { match: PROJ_RE, reply: projOk({ merge_requests_enabled: false }) },
      ]);
      gl._testing.setFetch(f);
      await assert.rejects(gl.viewPr({ prUrl: MR, env: ENV, strict: true }),
        (e) => e.kind === 'rate-limited' && Number.isFinite(e.retryAt));
      assert.deepEqual(f.calls.map((c) => c.url), [`${PROJ}/merge_requests/12`]);
    } },
    { name: 'read: a 403 whose project read fails keeps the token-refused auth error, one extra attempt only', run: async () => {
      for (const probe of [res(403, { message: '403 Forbidden' }), res(404, { message: '404 Not found' }),
        res(429, {}, { retryAfter: '30' }), () => { throw new TypeError('fetch failed'); }, () => { throw new Error('unrouted'); }]) {
        const f = fakeFetch([
          { match: MR_RE, reply: res(403, { message: '403 Forbidden' }) },
          { match: PROJ_RE, reply: probe },
        ]);
        gl._testing.setFetch(f);
        await assert.rejects(gl.viewPr({ prUrl: MR, env: ENV, strict: true }),
          (e) => e.kind === 'auth' && e.status === 403 && e.message === 'GitLab refused the token (expired, revoked, or missing a scope)');
        assert.equal(f.calls.length, 2, 'the disambiguation read is attempted once and never recurses');
      }
    } },
    { name: 'list: listPullRequestsForBranches 403 on a disabled project throws the honest message', run: async () => {
      gl._testing.setFetch(fakeFetch([
        { match: /\/merge_requests\?state=all&per_page=100&page=1$/, reply: res(403, { message: '403 Forbidden' }) },
        { match: PROJ_RE, reply: projOk({ merge_requests_enabled: false }) },
      ]));
      await assert.rejects(gl.listPullRequestsForBranches(COORDS, ['feat/x'], { env: ENV }),
        (e) => e.kind === 'failed' && e.message === disabledMsg());
    } },
    { name: 'write: prComment, replyToThread, markReady and closePr 403 on a disabled project report it honestly', run: async () => {
      const disabled = fakeFetch([
        { match: PROJ_RE, reply: projOk({ merge_requests_enabled: false }) },
        { match: /./, reply: res(403, { message: '403 Forbidden' }) },
      ]);
      gl._testing.setFetch(disabled);
      assert.deepEqual(await gl.prComment({ prUrl: MR, body: 'x', env: ENV }), { ok: false, class: 'failed', error: disabledMsg() });
      assert.deepEqual(await gl.replyToThread({ prUrl: MR, threadId: 'd1', body: 'x', env: ENV }), { ok: false, class: 'failed', error: disabledMsg() });
      assert.deepEqual(await gl.markReady({ prUrl: MR, env: ENV }), { ok: false, error: disabledMsg() });
      assert.deepEqual(await gl.closePr({ prUrl: MR, env: ENV }), { ok: false, error: disabledMsg() });
      assert.equal(disabled.calls.every((c) => !PROJ_RE.test(c.url) || c.method === 'GET'), true);
    } },
    { name: 'split: the create gate and the disambiguation read use the read token when both are set', run: async () => {
      const g = fakeFetch([
        { match: PROJ_RE, reply: projOk({ merge_requests_enabled: false }) },
        { match: LIST_OPEN, reply: res(200, []) },
      ]);
      gl._testing.setFetch(g);
      assert.deepEqual(await gl.createPr({ base: 'main', head: 'feat/x', title: 'T', baseRepo: REPO, env: SPLIT }),
        { ok: false, kind: 'failed', error: disabledMsg() });
      assert.deepEqual(g.calls.map((c) => c.headers['PRIVATE-TOKEN']), ['glpat-read-tok']);
      // A write-only deployment reads the project with the write token it has.
      const w = fakeFetch([{ match: PROJ_RE, reply: projOk({ merge_requests_enabled: false }) }]);
      gl._testing.setFetch(w);
      assert.deepEqual(await gl.createPr({ base: 'main', head: 'feat/x', title: 'T', baseRepo: REPO,
        env: { WORCA_GITLAB_WRITE_TOKEN: 'glpat-write-tok' } }), { ok: false, kind: 'failed', error: disabledMsg() });
      assert.deepEqual(w.calls.map((c) => c.headers['PRIVATE-TOKEN']), ['glpat-write-tok']);
      // A disambiguation read inside a write keeps the write context (markReady's title read).
      const m = fakeFetch([
        { match: PROJ_RE, reply: projOk({ merge_requests_enabled: false }) },
        { match: MR_RE, method: 'GET', reply: res(403, { message: '403 Forbidden' }) },
      ]);
      gl._testing.setFetch(m);
      assert.deepEqual(await gl.markReady({ prUrl: MR, env: SPLIT }), { ok: false, error: disabledMsg() });
      assert.deepEqual(m.calls.map((c) => c.headers['PRIVATE-TOKEN']), ['glpat-read-tok', 'glpat-read-tok']);
    } },
  ]);
});

test('the token stays on its GitLab host and out of failure messages', async () => {
  const evil = 'https://evil.example.com/group/sub/project/-/merge_requests/1';
  const f = fakeFetch([]);
  gl._testing.setFetch(f);
  await assert.rejects(gl.viewPr({ prUrl: evil, env: ENV, strict: true }),
    (e) => e.kind === 'auth' && /GitLab: evil\.example\.com is not in WORCA_GITLAB_HOSTS/.test(e.message));
  assert.equal(f.calls.length, 0);
  assert.equal(await gl.viewPr({ prUrl: evil, env: ENV }), null);
  assert.equal(f.calls.length, 0);
  assert.deepEqual(await gl.prWatchSnapshot({ prUrl: evil, env: ENV }),
    { ok: false, class: 'auth', error: 'GitLab: evil.example.com is not in WORCA_GITLAB_HOSTS (every caller is allow-list gated)' });
  assert.equal(f.calls.length, 0);
  const r = fakeFetch([{ match: MR_RE, reply: res(302, null, { location: 'https://evil.example.com/steal' }) }]);
  gl._testing.setFetch(r);
  await assert.rejects(gl.viewPr({ prUrl: MR, env: ENV, strict: true }), (e) => e.kind === 'failed' && /redirected to evil\.example\.com/.test(e.message));
  assert.equal(r.calls.length, 1);
  assert.equal(r.calls.every((c) => c.url.startsWith('https://gitlab.com/')), true);
  const s = fakeFetch([{ match: MR_RE, reply: res(302, null, { location: 'https://gitlab.com/other/path' }) }]);
  gl._testing.setFetch(s);
  await assert.rejects(gl.viewPr({ prUrl: MR, env: ENV, strict: true }), (e) => e.kind === 'failed');
  assert.equal(s.calls.length, 1);
  const h = fakeFetch([{ match: MR_RE, reply: res(302, null, { location: 'http://gitlab.com/api/v4/x' }) }]);
  gl._testing.setFetch(h);
  await assert.rejects(gl.viewPr({ prUrl: MR, env: ENV, strict: true }), (e) => e.kind === 'failed' && /off https/.test(e.message));
  const loop = fakeFetch([{ match: /\/merge_requests\/12/, reply: res(302, null, { location: `${PROJ}/merge_requests/12?again=1` }) }]);
  gl._testing.setFetch(loop);
  await assert.rejects(gl.viewPr({ prUrl: MR, env: ENV, strict: true }), (e) => e.kind === 'failed' && /too many times/.test(e.message));
  assert.equal(loop.calls.length, 4);
  const oauth = fakeFetch([{ match: MR_RE, reply: res(200, mrJson()) }]);
  gl._testing.setFetch(oauth);
  assert.equal((await gl.viewPr({ prUrl: MR, env: { WORCA_GITLAB_TOKEN: 'oauth-tok' } })).state, 'OPEN');
  assert.equal(oauth.calls[0].headers.authorization, 'Bearer oauth-tok');
  assert.equal('PRIVATE-TOKEN' in oauth.calls[0].headers, false);
  const f500 = fakeFetch([{ match: PROJ_RE, reply: projOk() }, { match: /./, reply: res(500, { message: 'server error' }) }]);
  gl._testing.setFetch(f500);
  const out = await gl.createPr({ base: 'main', head: 'feat/x', title: 'T', baseRepo: REPO, env: ENV });
  assert.deepEqual(out, { ok: false, kind: 'failed', error: 'GitLab 500: server error' });
  assert.equal(JSON.stringify(out).includes('glpat-test'), false);
  // No credential at all: refused before any request, classified auth.
  const none = fakeFetch([]);
  gl._testing.setFetch(none);
  await assert.rejects(gl.viewPr({ prUrl: MR, env: {}, strict: true }),
    (e) => e.kind === 'auth' && e.message === 'no GitLab credential: set WORCA_GITLAB_TOKEN where worca runs');
  assert.equal(await gl.viewPr({ prUrl: MR, env: {} }), null);
  assert.deepEqual(await gl.prWatchSnapshot({ prUrl: MR, env: {} }),
    { ok: false, class: 'auth', error: 'no GitLab credential: set WORCA_GITLAB_TOKEN where worca runs' });
  assert.equal(none.calls.length, 0);
  // A tailed merge-request URL reads the same merge request as the canonical one.
  const tailed = fakeFetch([{ match: MR_RE, reply: res(200, mrJson()) }]);
  gl._testing.setFetch(tailed);
  assert.equal((await gl.viewPr({ prUrl: `${MR}/diffs`, env: ENV })).number, 12);
});

test('a host in both WORCA_GITLAB_HOSTS and WORCA_BB_SERVER_HOSTS is Bitbucket Server: no GitLab request, auth refusal', async () => {
  const BOTH = { WORCA_GITLAB_TOKEN: 'glpat-secret', WORCA_GITLAB_HOSTS: 'bb.example.com', WORCA_BB_SERVER_HOSTS: 'bb.example.com' };
  const URL_BB = 'https://bb.example.com/group/project/-/merge_requests/1';
  const BB_REPO = { name: 'origin', host: 'bb.example.com', owner: 'group', repo: 'project', forge: 'gitlab' };
  const f = fakeFetch([]);
  gl._testing.setFetch(f);
  assert.equal(await gl.mrSummary({ prUrl: URL_BB, env: BOTH }), null);
  assert.equal(await gl.viewPr({ prUrl: URL_BB, env: BOTH }), null);
  await assert.rejects(gl.viewPr({ prUrl: URL_BB, env: BOTH, strict: true }), (e) => e.kind === 'auth');
  assert.deepEqual(await gl.prWatchSnapshot({ prUrl: URL_BB, env: BOTH }), { ok: false, class: 'auth',
    error: 'GitLab: bb.example.com is not in WORCA_GITLAB_HOSTS (every caller is allow-list gated)' });
  assert.deepEqual(await gl.createPr({ base: 'main', head: 'feat/x', title: 'T', baseRepo: BB_REPO, pushRepo: BB_REPO, env: BOTH }),
    { ok: false, kind: 'failed', error: 'the base remote is not a GitLab repository' });
  assert.equal(await gl.findPrForBranch({ head: 'feat/x', baseRepo: BB_REPO, env: BOTH }), null);
  assert.equal(f.calls.length, 0, 'the GitLab token is never sent to a Bitbucket Server host');
  // Listed only in WORCA_GITLAB_HOSTS, the same host is GitLab and reaches its API.
  const ok = fakeFetch([{ match: /\/merge_requests\/1$/, reply: res(200, mrJson({ iid: 1 })) }]);
  gl._testing.setFetch(ok);
  assert.deepEqual(await gl.mrSummary({ prUrl: URL_BB, env: { WORCA_GITLAB_TOKEN: 'glpat-secret', WORCA_GITLAB_HOSTS: 'bb.example.com' } }),
    { kind: 'pr', title: 'T', state: 'open' });
  assert.equal(ok.calls.length, 1);
  assert.equal(ok.calls[0].url, 'https://bb.example.com/api/v4/projects/group%2Fproject/merge_requests/1');
});

test('a sub-path GitLab install reads the namespace with its install prefix and refuses URLs outside the API base', async () => {
  const ENV_SUB = { WORCA_GITLAB_TOKEN: 'glpat-test', WORCA_GITLAB_HOSTS: 'gitlab.iliyans.net', WORCA_GITLAB_API_BASE: 'https://gitlab.iliyans.net/gitlab/api/v4' };
  const SUB_URL = 'https://gitlab.iliyans.net/gitlab/group/sub/project/-/merge_requests/7';
  const SUB_API = `https://gitlab.iliyans.net/gitlab/api/v4/projects/${PATH}/merge_requests/7`;
  const rx = (s) => new RegExp(`^${s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`);
  const f = fakeFetch([{ match: rx(SUB_API), reply: res(200, { iid: 7, state: 'opened', draft: false, title: 'Sub', source_branch: 'x', target_branch: 'main', detailed_merge_status: 'mergeable' }) }]);
  gl._testing.setFetch(f);
  const r = await gl.viewPr({ prUrl: SUB_URL, env: ENV_SUB });
  assert.deepEqual(r, { state: 'OPEN', url: SUB_URL, number: 7, isDraft: false, mergeable: 'MERGEABLE', title: 'Sub' });
  assert.equal(f.calls.length, 1);
  assert.equal(f.calls[0].url, SUB_API);
  assert.equal(f.calls[0].url.includes('gitlab%2Fgroup'), false);
  assert.equal(f.calls[0].headers['PRIVATE-TOKEN'], 'glpat-test');
  const c = fakeFetch([
    { match: rx(`https://gitlab.iliyans.net/gitlab/api/v4/projects/${PATH}`), reply: projOk() },
    { match: rx(`https://gitlab.iliyans.net/gitlab/api/v4/projects/${PATH}/merge_requests?state=opened&source_branch=feat%2Fx&per_page=100`), reply: res(200, []) },
    { match: rx(`https://gitlab.iliyans.net/gitlab/api/v4/projects/${PATH}/merge_requests`), method: 'POST', reply: res(201, { iid: 7 }) },
  ]);
  gl._testing.setFetch(c);
  const made = await gl.createPr({ base: 'main', head: 'feat/x', title: 'T', body: 'B', baseRepo: { name: 'origin', host: 'gitlab.iliyans.net', owner: 'group/sub', repo: 'project' }, env: ENV_SUB });
  assert.deepEqual(made, { ok: true, url: SUB_URL, number: 7, existed: false });
  const out = fakeFetch([{ match: rx(SUB_API), reply: res(302, null, { location: 'https://gitlab.iliyans.net/other/x' }) }]);
  gl._testing.setFetch(out);
  await assert.rejects(gl.viewPr({ prUrl: SUB_URL, env: ENV_SUB, strict: true }), (e) => e.kind === 'failed' && /redirected/.test(e.message));
  assert.equal(out.calls.length, 1);
  const noHost = fakeFetch([]);
  gl._testing.setFetch(noHost);
  assert.equal(await gl.viewPr({ prUrl: SUB_URL, env: { WORCA_GITLAB_TOKEN: 'glpat-test', WORCA_GITLAB_API_BASE: ENV_SUB.WORCA_GITLAB_API_BASE } }), null);
  assert.equal(noHost.calls.length, 0);
});

test('the limit window holds a GET, and a read inside a create is not held', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'worca-gl-'));
  try {
    limits.useDir(dir);
    const f = fakeFetch([{ match: MR_RE, reply: res(429, {}, { retryAfter: '30' }) }]);
    gl._testing.setFetch(f);
    await assert.rejects(gl.viewPr({ prUrl: MR, env: ENV, strict: true }), (e) => e.kind === 'rate-limited');
    assert.equal(f.calls.length, 1);
    await assert.rejects(gl.viewPr({ prUrl: MR, env: ENV, strict: true }), (e) => e.kind === 'rate-limited' && Number.isFinite(e.retryAt));
    assert.equal(f.calls.length, 1, 'a GET makes no request while the window is open');
    const c = fakeFetch([
      { match: PROJ_RE, reply: projOk() },
      { match: LIST_OPEN, reply: res(200, []) },
      { match: /\/merge_requests$/, method: 'POST', reply: res(201, { iid: 12 }) },
    ]);
    gl._testing.setFetch(c);
    assert.deepEqual(await gl.createPr({ base: 'main', head: 'feat/x', title: 'T', baseRepo: REPO, env: ENV }),
      { ok: true, url: MR, number: 12, existed: false });
    assert.equal(c.calls.length, 3, 'the project gate read and the reuse read inside the create are not held');
  } finally {
    limits.reset();
    rmSync(dir, { recursive: true, force: true });
  }
});
