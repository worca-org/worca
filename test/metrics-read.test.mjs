import { test, before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { rmSync, mkdirSync, writeFileSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { useTempHome } from './helpers/temp-home.mjs';
import { git, makeOrigin, cloneAs, useGitSandbox } from './helpers/metrics-git.mjs';
import { addProject, listProjects } from '../src/core/projects.mjs';
import { createWorkspace, updateWorkspace } from '../src/core/workspaces.mjs';
import {
  enableTeamMetrics, writeOutbox, flushSlug, worktreePath, metricsEvents, findLocalProjectBySlug, findLocalRepoBySlug, _testing as syncTesting,
} from '../src/core/metrics/sync.mjs';
import { _testing as teamGit } from '../src/core/team-branch.mjs';
import { listScopes, readScope, readRecordsFromDir, fetchDecision, noteFetch, parseScopeParam, viewerIdentityDir, _testing as readTesting } from '../src/core/metrics/read.mjs';
import { writeTeamMetricsPrefs } from '../src/core/config.mjs';
import { projectKey } from '../src/core/store.mjs';
import { makeRecord } from './fixtures/team-metrics/records.mjs';
import { RESPELLED, respelledTmpDir, tmpDir } from './helpers/tmp.mjs';

const skip = process.platform === 'win32';
const root = tmpDir('worca-metrics-read-');
useTempHome(after);

useGitSandbox(before, after);
after(() => rmSync(root, { recursive: true, force: true }));
afterEach(() => { readTesting.reset(); syncTesting.reset(); teamGit.reset(); });

test('malformed lines and unknown v are counted and skipped', async () => {
  const dir = join(root, 'wt');
  mkdirSync(join(dir, '.worca-metrics/runs/2026/09'), { recursive: true });
  writeFileSync(join(dir, '.worca-metrics/runs/2026/09/a.jsonl'), `${JSON.stringify(makeRecord({ id: 'ok' }))}\n{broken\n`);
  writeFileSync(join(dir, '.worca-metrics/runs/2026/09/b.jsonl'), '{"v":9,"id":"future","startedAt":"2026-09-01T00:00:00Z"}\n');
  const r = await readRecordsFromDir(dir);
  assert.deepEqual([r.records.length, r.malformed, r.unknownV, r.files], [1, 1, 1, 2]);
});

test('fetchDecision: implicit ≤ 1/60 s, refresh forces once per 60 s', () => {
  readTesting.reset();
  assert.equal(parseScopeParam('project:nope'), null);
  assert.deepEqual(parseScopeParam('workspace:wks-iot-0123abcd'), { kind: 'workspace', id: 'wks-iot-0123abcd' });
  assert.equal(fetchDecision('s', { now: 0 }).fetch, true);
  noteFetch('off', { forced: true, ok: false, now: 0 });
  const again = fetchDecision('off', { refresh: true, now: 1_000 });
  assert.deepEqual([again.limited, again.fetch], [true, false]);
  assert.equal(fetchDecision('off', { now: 16_000 }).fetch, true, 'implicit retry after the 15 s failure TTL');
});

function outsideRecords(name) {
  const outside = join(root, name);
  mkdirSync(join(outside, 'runs', '2026', '09'), { recursive: true });
  writeFileSync(join(outside, 'runs', '2026', '09', 'leak.jsonl'), `${JSON.stringify(makeRecord({ id: 'leak' }))}\n`);
  return outside;
}

test('a symlinked .worca-metrics or .worca-metrics/runs is never followed', { skip }, async () => {
  const outside = outsideRecords('outside');
  const wt = join(root, 'wt-link');
  mkdirSync(join(wt, '.worca-metrics'), { recursive: true });
  symlinkSync(join(outside, 'runs'), join(wt, '.worca-metrics', 'runs'));
  const whole = join(root, 'wt-link-whole');
  mkdirSync(whole);
  symlinkSync(outside, join(whole, '.worca-metrics'));
  const read = [await readRecordsFromDir(wt), await readRecordsFromDir(whole)];
  assert.deepEqual(read.map((r) => [r.records.length, r.files]), [[0, 0], [0, 0]]);
});

test('records behind a linked file or a linked folder inside runs/ are not read', { skip }, async () => {
  const outside = outsideRecords('outside-inner');
  const wt = join(root, 'wt-inner');
  const runs = join(wt, '.worca-metrics', 'runs');
  mkdirSync(runs, { recursive: true });
  writeFileSync(join(runs, 'own.jsonl'), `${JSON.stringify(makeRecord({ id: 'own' }))}\n`);
  symlinkSync(join(outside, 'runs', '2026', '09', 'leak.jsonl'), join(runs, 'file.jsonl'));
  symlinkSync(join(outside, 'runs', '2026'), join(runs, '2026'));
  assert.deepEqual((await readRecordsFromDir(wt)).records.map((r) => r.id), ['own']);
});

test('workspace scope groups by name across two homes (split choice tolerated)', { skip }, async () => {
  const gwBare = makeOrigin(root, 'gateway'); const gw = cloneAs(root, 'm', gwBare, 'gateway');
  const drBare = makeOrigin(root, 'device-registry'); const dr = cloneAs(root, 'm', drBare, 'device-registry');
  await addProject({ name: 'gateway', path: gw }); await addProject({ name: 'device-registry', path: dr });
  await enableTeamMetrics(gw, { mode: 'here' }); await enableTeamMetrics(dr, { mode: 'here' });
  const ws = await createWorkspace({ name: 'IoT Platform', projectPaths: [gw, dr] });
  await updateWorkspace(ws.id, { metricsProject: gw });
  await writeOutbox('gateway', makeRecord({ id: 'w1', kind: 'workspace', workspace: 'IoT Platform', touched: ['gateway'] }));
  await writeOutbox('device-registry', makeRecord({ id: 'w2', kind: 'workspace', workspace: 'iot platform', touched: ['device-registry'] }));
  await writeOutbox('device-registry', makeRecord({ id: 'w3', kind: 'workspace', workspace: 'Other WS' }));
  await writeOutbox('gateway', makeRecord({ id: 'p1', kind: 'project', project: 'gateway' }));
  await flushSlug('gateway'); await flushSlug('device-registry');
  const r = await readScope({ kind: 'workspace', id: ws.id });
  assert.deepEqual(r.records.map((x) => x.id).sort(), ['w1', 'w2']);
  assert.deepEqual(r.sinks.sort(), ['device-registry', 'gateway']);
  const first = projectKey(gw) < projectKey(dr) ? gw : dr;
  const other = first === gw ? dr : gw;
  assert.equal(r.identityProjectDir, first);
  await updateWorkspace(ws.id, { metricsProject: other });
  const moved = await readScope({ kind: 'workspace', id: ws.id });
  assert.equal(moved.rateProjectDir, other);
  assert.equal(moved.identityProjectDir, first, 'a different metrics home does not change whose identity is read');
  await updateWorkspace(ws.id, { metricsProject: null });
  const homeless = await readScope({ kind: 'workspace', id: ws.id });
  assert.equal(homeless.rateProjectDir, null);
  assert.equal(homeless.identityProjectDir, first, 'no metrics home: the viewer is still known');
  await updateWorkspace(ws.id, { metricsProject: gw });

  const p = (await listProjects()).find((x) => x.name === 'gateway');
  const pr = await readScope({ kind: 'project', id: p.key });
  assert.deepEqual(pr.records.map((x) => x.id), ['p1'], 'project scope filters by slug; hosted workspace runs excluded');
});

test('workspace scope matches by workspaceId first: a rename keeps its history, a same-named stranger stays out', { skip }, async () => {
  const gwBare = makeOrigin(root, 'gateway-id'); const gw = cloneAs(root, 'm', gwBare, 'gateway-id');
  const drBare = makeOrigin(root, 'dr-id'); const dr = cloneAs(root, 'm', drBare, 'dr-id');
  await addProject({ name: 'gateway-id', path: gw }); await addProject({ name: 'dr-id', path: dr });
  await enableTeamMetrics(gw, { mode: 'here' });
  const ws = await createWorkspace({ name: 'Platform', projectPaths: [gw, dr] });
  await updateWorkspace(ws.id, { metricsProject: gw });
  await writeOutbox('gateway-id', makeRecord({ id: 'byId', kind: 'workspace', workspaceId: ws.id, workspace: 'Old Name', touched: ['gateway-id'] }));
  await writeOutbox('gateway-id', makeRecord({ id: 'stranger', kind: 'workspace', workspaceId: 'wks-someone-0000ffff', workspace: 'Platform' }));
  await writeOutbox('gateway-id', makeRecord({ id: 'legacy', kind: 'workspace', workspace: 'platform' }));
  await flushSlug('gateway-id');
  const r = await readScope({ kind: 'workspace', id: ws.id });
  assert.deepEqual(r.records.map((x) => x.id).sort(), ['byId', 'legacy'],
    'the renamed record (id match) and the pre-id record (name match) are in; the same-named other workspace is out');
});

test('a member that cannot be read does not take the records of the others off the workspace page', { skip }, async () => {
  const dirs = ['readable', 'gone'].map((name) => join(root, 'half', name));
  for (const [i, slug] of ['readable', 'gone'].entries()) {
    mkdirSync(dirs[i], { recursive: true });
    git(dirs[i], 'init', '-q');
    await addProject({ name: slug, path: dirs[i] });
    writeTeamMetricsPrefs(projectKey(dirs[i]), { enabled: true, hasOrigin: true, configKnown: true, slug, checkedAt: new Date().toISOString() });
  }
  const ws = await createWorkspace({ name: 'Half', projectPaths: dirs });
  const runs = join(worktreePath('readable'), '.worca-metrics', 'runs');
  mkdirSync(runs, { recursive: true });
  git(worktreePath('readable'), 'init', '-q');
  writeFileSync(join(runs, 'a.jsonl'), `${JSON.stringify(makeRecord({ id: 'seen', kind: 'workspace', workspaceId: ws.id }))}\n`);
  const r = await readScope({ kind: 'workspace', id: ws.id });
  assert.deepEqual(r.records.map((x) => x.id), ['seen']);
  assert.deepEqual(r.sync.filter((s) => s.error).map((s) => s.slug), ['gone']);
});

test('refresh=1 is rate limited to one forced fetch per 60 s', { skip }, async () => {
  let t = 1_000_000;
  readTesting.setNow(() => t);
  let fetches = 0;
  teamGit.setGit(async (cwd, args, opts) => {
    if (args[0] === 'fetch') fetches++;
    return teamGit.defaultGit(cwd, args, opts);
  });
  const p = (await listProjects()).find((x) => x.name === 'gateway');
  await readScope({ kind: 'project', id: p.key });
  const before = fetches;
  const a = await readScope({ kind: 'project', id: p.key }, { refresh: true });
  const b = await readScope({ kind: 'project', id: p.key }, { refresh: true });
  assert.equal(a.refresh.limited, false); assert.equal(b.refresh.limited, true);
  assert.ok(b.refresh.retryInMs > 0);
  t += 60_001;
  const c = await readScope({ kind: 'project', id: p.key }, { refresh: true });
  assert.equal(c.refresh.limited, false);
  assert.ok(fetches - before >= 2);
});

test('defer: no worktree → "pending" now and the clone afterwards; a due fetch runs after the response; every settle emits one changed event; a failed one is reported by the next deferred read', { skip }, async () => {
  let t = 5_000_000;
  readTesting.setNow(() => t);
  const bare = makeOrigin(root, 'deferred'); const dir = cloneAs(root, 'm', bare, 'deferred');
  await addProject({ name: 'deferred', path: dir });
  await enableTeamMetrics(dir, { mode: 'here' });
  await writeOutbox('deferred', makeRecord({ id: 'd1', kind: 'project', project: 'deferred' }));
  await flushSlug('deferred');
  rmSync(worktreePath('deferred'), { recursive: true, force: true });
  const events = [];
  const onChanged = (e) => { if (e.slug === 'deferred') events.push(e); };
  metricsEvents.on('changed', onChanged);
  try {
    const p = (await listProjects()).find((x) => x.name === 'deferred');
    const scope = { kind: 'project', id: p.key };
    const first = await readScope(scope, { defer: true });
    assert.deepEqual([first.records.length, first.refresh.pending, first.fetchError], [0, true, null], 'nothing to serve yet: pending, no records, no error');
    await readTesting.settleDeferred();
    assert.deepEqual(events.map((e) => [e.action, e.updated]), [['fetched', true]], 'the clone settled: one event, updated');
    const second = await readScope(scope, { defer: true });
    assert.deepEqual([second.records.map((r) => r.id), second.refresh.pending], [['d1'], false], 'served from the worktree, no fetch due (< 60 s)');

    t += 60_001;
    const third = await readScope(scope, { defer: true });
    assert.deepEqual([third.records.map((r) => r.id), third.refresh.pending], [['d1'], true], 'a due fetch is deferred: the records come back at once');
    const again = await readScope(scope, { defer: true });
    assert.equal(again.refresh.pending, false, 'a read queued behind the deferred fetch (same slug lock) already sees its result');
    await readTesting.settleDeferred();
    assert.deepEqual(events.slice(1).map((e) => [e.action, e.updated]), [['fetched', false]], 'nothing new on origin: still one event, not updated');

    teamGit.setGit(async (cwd, args, opts) => (args[0] === 'fetch' ? { ok: false, stdout: '', stderr: 'fatal: unable to access origin: offline' } : teamGit.defaultGit(cwd, args, opts)));
    t += 60_001;
    const fourth = await readScope(scope, { defer: true });
    assert.deepEqual([fourth.records.map((r) => r.id), fourth.refresh.pending], [['d1'], true]);
    await readTesting.settleDeferred();
    assert.deepEqual(events.at(-1).action, 'fetch-failed');
    t += 1_000;
    const fifth = await readScope(scope, { defer: true });
    assert.equal(fifth.refresh.pending, false, 'the failed-fetch TTL skips the retry');
    assert.match(fifth.fetchError, /offline/, 'the last deferred failure is reported, as the inline path reports its own');
    const inline = await readScope(scope);
    assert.equal(inline.fetchError, null, 'an inline read (Ask tools, CLI) only reports its own fetch');
  } finally { metricsEvents.off('changed', onChanged); }
});

test('a project whose cached slug is the old Azure short form is found by the canonical slug (M3)', { skip }, async () => {
  const bare = makeOrigin(root, 'az-short');
  const dir = cloneAs(root, 'm3', bare, 'az-short');
  await addProject({ name: 'az-short', path: dir });
  writeTeamMetricsPrefs(projectKey(dir), { slug: 'dev.azure.com/acme/shop' });
  assert.equal((await findLocalProjectBySlug('dev.azure.com/acme/shop/shop'))?.name, 'az-short');
  assert.equal((await findLocalRepoBySlug('dev.azure.com/acme/shop/shop'))?.name, 'az-short');
  assert.equal((await findLocalProjectBySlug('dev.azure.com/acme/shop'))?.name, 'az-short', 'and by the old slug (leftover outbox)');
  assert.equal(await findLocalProjectBySlug('dev.azure.com/acme/other/shop'), null);
});

test('a project is named as the metrics home of the workspaces that have it, also by a path in another spelling', RESPELLED, async () => {
  const { disk, typed } = respelledTmpDir('worca-metrics-typed-');
  for (const name of ['Home', 'Other', ...typed.keys()].map(String)) assert.equal(spawnSync('git', ['init', '-q', join(disk, name)]).status, 0);
  await addProject({ name: 'typed-home', path: join(disk, 'Home') }); await addProject({ name: 'typed-other', path: join(disk, 'Other') });
  for (const [i, { how, path }] of typed.entries()) {
    const home = join(path, 'Home');
    await createWorkspace({ name: how, projectPaths: [home, join(path, 'Other'), join(disk, `${i}`)], metricsProject: home });
  }
  const { projects } = await listScopes();
  const homeFor = (name) => projects.find((s) => s.name === name).homeFor.sort();
  assert.deepEqual([homeFor('typed-home'), homeFor('typed-other')], [typed.map((t) => t.how).sort(), []]);
});

test('viewerIdentityDir: the first member that is a Git checkout, as run recording picks it; a Folder member is never it', () => {
  const mode = (p) => (p.includes('folder') ? 'folder' : 'git');
  const opts = { workModeOf: mode, keyOf: (p) => p };
  assert.equal(viewerIdentityDir(['/w/folder-a', '/w/repo-b', '/w/repo-c'], opts), '/w/repo-b');
  const given = ['/w/repo-c', '/w/repo-b', '/w/folder-a'];
  assert.equal(viewerIdentityDir(given, opts), '/w/repo-b', 'project-key order, as a run sorts its members');
  assert.deepEqual(given, ['/w/repo-c', '/w/repo-b', '/w/folder-a'], 'the given list is left as it was');
  assert.equal(viewerIdentityDir(['/w/repo-b'], opts), '/w/repo-b');
  assert.equal(viewerIdentityDir(['/w/folder-a'], opts), null);
  assert.equal(viewerIdentityDir([], opts), null);
  assert.equal(viewerIdentityDir(undefined, opts), null);
});
