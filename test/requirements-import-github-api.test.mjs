// test/requirements-import-github-api.test.mjs — creating a feature from a GitHub issue through the routes (FEAT-2 plan §4.5, D7, D15,
// invariants 2, 3, 12): a bare express app with the requirements routes, jira-source and github-source linked, `deps.callSource`
// running the real GitHub connector against the fake GitHub (so a download is refused unless the host sends `projects`). A new
// file: it needs its own two-plugin world. The Jira create stays pinned by requirements-import-api.test.mjs.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { useTempHome } from './helpers/temp-home.mjs';
import { linkPlugin } from '../src/core/plugin-store.mjs';
import { createProfile, writeImportScope } from '../src/core/plugin-config.mjs';
import { setMockSourceResponses } from '../src/core/plugin-shim.mjs';
import { getExportLink, listAttachments, listFeatures, listTurns } from '../src/core/requirements/store.mjs';
import { settled } from '../src/core/requirements/interview.mjs';
import { attachmentFile } from '../src/core/requirements/attachment-job.mjs';
import { registerRequirementsRoutes } from '../src/core/requirements/routes.mjs';
import { _resetExportCaches } from '../src/core/requirements/export.mjs';
import { fakeGithubIssues } from './helpers/fake-github-issues.mjs';
import { githubHost, pngHost } from './helpers/github-host.mjs';

useTempHome(after, 'worca-req-import-gh-api-');
const prev = { flags: process.env.WORCA_FLAGS, mock: process.env.WORCA_MOCK };
process.env.WORCA_FLAGS = 'requirements';
process.env.WORCA_MOCK = '1';
const ASSET = 'https://github.com/user-attachments/assets/11111111-2222-3333-4444-555555555555';
const GONE = 'https://github.com/user-attachments/assets/22222222-aaaa-bbbb-cccc-dddddddddddd';
const ISSUES = [
  { repo: 'Octo/Hello', number: 12, state: 'open', title: 'Login loop', body: `redirect loop after logout\n\n![shot](${ASSET})\n![private](${GONE})`,
    thread: [{ id: 1, login: 'ann', body: 'seen it too' }, { id: 2, login: 'bo', body: 'same here' }] },
  { repo: 'Octo/Hello', number: 14, state: 'open', title: 'Login PR', body: 'x', pull_request: true },
  { repo: 'other/secret', number: 5, state: 'open', title: 'Secret', body: 'x' },
];
let srv; let base; let projKey; let projDir; let gh; let host;
const world = () => { gh = fakeGithubIssues({ token: 'tok', issues: ISSUES, files: pngHost(['22222222']) }); host = githubHost({ gh }); };

before(async () => {
  const { addProject } = await import('../src/core/projects.mjs');
  projDir = mkdtempSync(join(tmpdir(), 'req-import-gh-api-'));
  projKey = (await addProject({ name: 'shop', path: projDir })).find((p) => p.name === 'shop').key;
  await linkPlugin('jira-source', fileURLToPath(new URL('../plugins/jira-source', import.meta.url)));
  await linkPlugin('github-source', fileURLToPath(new URL('../plugins/github-source', import.meta.url)));
  createProfile('jira-source', 'acme', 'acme.atlassian.net (Cloud)');
  writeImportScope('github-source', null, 'github', { projects: [{ value: 'octo/hello', label: 'octo/hello' }] });
  _resetExportCaches();
  world();
  const app = express();
  app.use(express.json({ limit: '20mb' }));
  registerRequirementsRoutes(app, { broadcast: () => {}, deps: { startRun: async () => ({ status: 200, body: {} }), round1WaitMs: 1500, callSource: (o) => host.callSource(o) } });
  srv = app.listen(0, '127.0.0.1');
  await new Promise((r) => srv.once('listening', r));
  base = `http://127.0.0.1:${srv.address().port}`;
});
after(async () => {
  srv?.closeAllConnections?.();
  if (srv) await Promise.race([new Promise((r) => srv.close(r)), new Promise((r) => setTimeout(r, 500))]);
  for (const [k, v] of [['WORCA_FLAGS', prev.flags], ['WORCA_MOCK', prev.mock]]) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  setMockSourceResponses(null);
  rmSync(projDir, { recursive: true, force: true });
});

const call = async (method, path, body) => {
  const r = await fetch(`${base}${path}`, { method, headers: { 'content-type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  return { status: r.status, json: await r.json().catch(() => null) };
};
const P = '/api/requirements';
const imp = (path = '') => `${P}/import/project/${projKey}${path}`;
const GHC = { plugin: 'github-source', sourceId: 'github', profile: '' };
const waitFor = async (pred, ms = 8000) => { const end = Date.now() + ms; while (!(await pred())) { if (Date.now() > end) throw new Error('timed out'); await new Promise((r) => setTimeout(r, 20)); } };
const create = (ft, over = {}) => call('POST', P, { scopeType: 'project', scopeKey: projKey, title: 'Fix the login loop', description: 'Customers loop on login.', fromTicket: ft, ...over });
const features = () => listFeatures({ archived: true }).length;

test('GET import offers GitHub beside Jira; the preview of an id, with the shot as a pickable file and the private file as Not offered', async () => {
  const view = await call('GET', imp());
  assert.deepEqual(view.json.sources.map((s) => [s.name, s.ref, s.exports]), [['GitHub Issues', 'github-issue', false], ['Jira', 'jira-key', true]]);
  const p = await call('POST', imp('/preview'), { ...GHC, key: 'octo/hello#12' });
  assert.equal(p.status, 200);
  assert.deepEqual([p.json.key, p.json.title, p.json.connection], ['Octo/Hello#12', 'Login loop', 'GitHub Issues']);
  assert.deepEqual(p.json.attachments.map((a) => [a.name, a.picked, a.refused]), [['shot.png', true, null], ['private', false, 'Not offered: Worca could not reach this file.']]);
});

test('create from a GitHub issue: 201, the link with the exact key and owner/repo, the comments file under its stem, the files downloaded through the covered list', async () => {
  const p = (await call('POST', imp('/preview'), { ...GHC, key: 'octo/hello#12' })).json;
  const r = await create({ ...GHC, key: 'octo/hello#12', criteria: ['Nobody loops on login.'], comments: p.comments.map((c) => c.id), attachments: p.attachments.map((a) => a.id), descriptionFile: false });
  assert.equal(r.status, 201);
  const f = r.json.feature;
  assert.deepEqual(f.spec.criteria.map((c) => [c.id, c.text, c.source]), [['R-po-1', 'Nobody loops on login.', 'Octo/Hello#12']]);
  assert.deepEqual(f.attachments.map((a) => a.name), ['Octo-Hello-12 comments.md', 'shot.png']);
  assert.deepEqual(r.json.notOnTicket.attachments.map((a) => a.reason), ['Not offered: Worca could not reach this file.'], 'the private file is named, no row');
  const link = getExportLink(f.seq);
  assert.deepEqual([link.key, link.trackerProject, link.origin, link.plugin, link.profile], ['Octo/Hello#12', 'Octo/Hello', 'import', 'github-source', null]);
  assert.equal(link.url, 'https://github.com/Octo/Hello/issues/12');
  const turn = listTurns(f.seq).find((t) => t.kind === 'import');
  assert.deepEqual([turn.payload.key, turn.payload.commentsFile, turn.payload.comments], ['Octo/Hello#12', 'Octo-Hello-12 comments.md', 2]);
  const md = readFileSync(attachmentFile(listAttachments('feature', f.seq)[0]), 'utf8');
  assert.match(md, /^# Comments on Octo\/Hello#12\n\n\*\*ann\*\*/);
  await waitFor(() => listAttachments('feature', f.seq).every((a) => a.status === 'done'));
  const dl = host.ofOp('downloadAttachment');
  assert.ok(dl.length >= 1 && dl.every((c) => Array.isArray(c.args.projects) && c.args.projects[0] === 'octo/hello'), 'every download carries the covered list');
  await settled(f.seq);
});

test('importing the same issue twice leaves the second unlinked with linkedTo the first', async () => {
  const first = listFeatures({ archived: true }).find((x) => getExportLink(x.seq));
  const r = await create({ ...GHC, key: 'https://github.com/OCTO/hello/issues/12', criteria: [], comments: [], attachments: [] });
  assert.equal(r.status, 201);
  assert.equal(getExportLink(r.json.feature.seq), null);
  const turn = listTurns(r.json.feature.seq).find((t) => t.kind === 'import');
  assert.deepEqual([turn.payload.linked, turn.payload.linkedTo, turn.payload.key], [false, first.id, 'Octo/Hello#12'], 'matched without case, GitHub\'s own case kept');
  await settled(r.json.feature.seq);
});

test('a pull request, an uncovered repository and a key of the wrong kind are refused at create: 400, nothing created, no issue read for the uncovered one', async () => {
  world();
  const before = features();
  const pr = await create({ ...GHC, key: 'octo/hello#14', criteria: [], comments: [], attachments: [] });
  assert.deepEqual([pr.status, pr.json.error], [400, 'octo/hello#14 is a pull request. Only issues can be brought in.']);
  const out = await create({ ...GHC, key: 'other/secret#5', criteria: [], comments: [], attachments: [] });
  assert.equal(out.status, 400);
  assert.match(out.json.error, /^other\/secret is not covered by the GitHub Issues connection\. Ask your workspace admin to add that repository/);
  assert.equal(host.ofOp('importTicket').filter((c) => /other\/secret/.test(c.args.key)).length, 0, 'the connector was never asked for it');
  assert.equal(gh.requests.some((q) => q.path.includes('/other/secret/')), false);
  const wrong = await create({ ...GHC, key: 'SHOP-124', criteria: [], comments: [], attachments: [] });
  assert.deepEqual([wrong.status, wrong.json.error], [400, 'key must be a GitHub issue such as owner/repo#12']);
  assert.equal(features(), before, 'nothing was created');
});

test('coverage removed between the preview and the create is caught at the create (the second read)', async () => {
  world();
  const before = features();
  const p = (await call('POST', imp('/preview'), { ...GHC, key: 'octo/hello#12' }));
  assert.equal(p.status, 200);
  writeImportScope('github-source', null, 'github', { projects: [{ value: 'octo/world', label: 'octo/world' }] });
  try {
    const r = await create({ ...GHC, key: 'octo/hello#12', criteria: [], comments: [], attachments: [] });
    assert.equal(r.status, 400);
    assert.match(r.json.error, /octo\/hello is not covered/);
    assert.equal(features(), before);
  } finally { writeImportScope('github-source', null, 'github', { projects: [{ value: 'octo/hello', label: 'octo/hello' }] }); }
});
