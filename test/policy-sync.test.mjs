import { test, before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { useTempHome } from './helpers/temp-home.mjs';
import { git, makeOrigin, cloneAs, useGitSandbox } from './helpers/metrics-git.mjs';
import { addProject } from '../src/core/projects.mjs';
import { projectKey } from '../src/core/store.mjs';
import { readTeamPolicyPrefs } from '../src/core/config.mjs';
import { enableTeamPolicy, discoverPolicy, resolveProjectPolicy, publishPolicy, projectPolicyStatus, policyEvents, POLICY_BRANCH, POLICY_FILE } from '../src/core/policy/sync.mjs';
import { _testing as teamGit } from '../src/core/team-branch.mjs';
import { tmpDir } from './helpers/tmp.mjs';

const skip = process.platform === 'win32' ? 'pre-receive hooks / sh not portable to win32' : false;
const root = tmpDir('worca-policy-sync-');
useGitSandbox(before, after);
useTempHome(after);
after(() => rmSync(root, { recursive: true, force: true }));
afterEach(() => { teamGit.reset(); policyEvents.removeAllListeners('changed'); });

const policyOn = (bare) => JSON.parse(git(bare, 'show', `${POLICY_BRANCH}:${POLICY_FILE}`));

const CAPS = {
  schema: 1, title: 'Gateway team policy', notes: 'Q4',
  fields: { 'cost.pipelineLimitUsd': { kind: 'soft', value: 10, onBreach: 'pause' }, 'cost.totalLimitUsd': { kind: 'soft', value: 150 }, 'models.allowed': { kind: 'soft', value: ['claude-opus-5-5'] } },
  workspaceRuns: { 'cost.pipelineLimitUsd': { kind: 'soft', value: 25 } },
};

let gwBare, gw, billingBare, billing, edgeBare, edge;
before(async () => {
  gwBare = makeOrigin(root, 'gateway');       gw = cloneAs(root, 'm', gwBare, 'gateway');
  billingBare = makeOrigin(root, 'billing');  billing = cloneAs(root, 'm', billingBare, 'billing');
  edgeBare = makeOrigin(root, 'edge');        edge = cloneAs(root, 'm', edgeBare, 'edge');
  for (const [name, path] of [['gateway', gw], ['billing', billing], ['edge', edge]]) await addProject({ name, path });
  await enableTeamPolicy(gw, { mode: 'here' });
});

test('publish: validates strictly, commits one file, discovery sees the new head, unchanged is a no-op', { skip }, async () => {
  await assert.rejects(publishPolicy(gw, { schema: 1, fields: { 'cost.pipelineLimitUsd': { kind: 'soft', value: -1 } } }), (e) => e.code === 'BAD_REQUEST' && e.warnings.length === 1);
  await assert.rejects(publishPolicy(gw, 'x'), { code: 'BAD_REQUEST' });
  const out = await publishPolicy(gw, CAPS);
  assert.equal(out.ok, true); assert.equal(out.unchanged, false); assert.ok(out.sha);
  assert.equal(git(gwBare, 'rev-list', '--count', POLICY_BRANCH), '2');
  const doc = policyOn(gwBare);
  assert.equal(doc.fields['cost.pipelineLimitUsd'].value, 10); assert.equal(doc.workspaceRuns['cost.pipelineLimitUsd'].value, 25);
  assert.equal(doc.updatedBy, 'm dev'); assert.ok(doc.updatedAt);
  const prefs = readTeamPolicyPrefs(projectKey(gw));
  assert.equal(prefs.headSha, out.sha); assert.equal(prefs.doc.fields['cost.totalLimitUsd'].value, 150);
  const again = await publishPolicy(gw, prefs.doc);
  assert.equal(again.unchanged, true);
  assert.equal(git(gwBare, 'rev-list', '--count', POLICY_BRANCH), '2');
});

test('follow: a marker branch on billing; the resolver returns the home doc; billing cannot publish', { skip }, async () => {
  await publishPolicy(gw, CAPS);
  const r = await enableTeamPolicy(billing, { mode: 'follow', delegateTo: 'gateway' });
  assert.equal(r.action, 'created');
  const marker = policyOn(billingBare);
  assert.equal(marker.delegateTo, 'gateway'); assert.equal(marker.fields, undefined);
  const res = await resolveProjectPolicy(billing);
  assert.equal(res.ok, true); assert.equal(res.delegated, true); assert.equal(res.home, 'gateway'); assert.equal(res.from, 'billing'); assert.equal(res.homeDir, gw);
  assert.equal(res.doc.fields['cost.pipelineLimitUsd'].value, 10);
  await assert.rejects(publishPolicy(billing, res.doc), { code: 'NOT_HOME' });
  const s = await projectPolicyStatus({ key: projectKey(billing), name: 'billing', path: billing, exists: true });
  assert.equal(s.delegateState, 'ok'); assert.equal(s.home, 'gateway'); assert.equal(s.homeKey, projectKey(gw)); assert.equal(s.caps.pipeline.value, 10); assert.equal(s.fieldCount, 4);
  await assert.rejects(enableTeamPolicy(edge, { mode: 'follow', delegateTo: 'billing' }), { code: 'DELEGATE_INVALID' });
});

test('a hand-edited branch: bad JSON reads as a policy with warnings, a newer schema is unsupported', { skip }, async () => {
  const bare = makeOrigin(root, 'handy'); const dir = cloneAs(root, 'm', bare, 'handy');
  await addProject({ name: 'handy', path: dir });
  await enableTeamPolicy(dir, { mode: 'here' });
  const push = (content) => {
    git(dir, 'fetch', '-q', 'origin', POLICY_BRANCH); git(dir, 'checkout', '-q', '--detach', `origin/${POLICY_BRANCH}`);
    writeFileSync(join(dir, POLICY_FILE), content);
    git(dir, 'add', '-A'); git(dir, 'commit', '-qm', 'hand edit'); git(dir, 'push', '-q', 'origin', `HEAD:refs/heads/${POLICY_BRANCH}`); git(dir, 'checkout', '-q', 'main');
  };
  push('{"schema":1,"fields":{"cost.pipelineLimitUsd":{"kind":"soft","value":"ten"},"worca.minVersion":{"kind":"soft","value":"1.4.0"}}}');
  let r = await resolveProjectPolicy(dir, { discover: true });
  await discoverPolicy(dir, { force: true });
  r = await resolveProjectPolicy(dir, { discover: false });
  assert.equal(r.ok, true); assert.deepEqual(Object.keys(r.doc.fields), ['worca.minVersion']); assert.equal(r.warnings.length, 1);
  push('{"schema":9,"fields":{}}');
  await discoverPolicy(dir, { force: true });
  r = await resolveProjectPolicy(dir, { discover: false });
  assert.equal(r.ok, false); assert.equal(r.reason, 'unsupported'); assert.equal(r.code, 'SCHEMA_UNKNOWN');
  push('not json');
  await discoverPolicy(dir, { force: true });
  r = await resolveProjectPolicy(dir, { discover: false });
  assert.equal(r.ok, true, 'invalid JSON degrades to an empty policy, never a 500'); assert.equal(r.warnings.length, 1);
});

test('discovery: TTL-gated, offline keeps the verdict, a moved head refetches and emits updated', { skip }, async () => {
  await publishPolicy(gw, CAPS);
  const before = readTeamPolicyPrefs(projectKey(gw));
  const cached = await discoverPolicy(gw);
  assert.equal(cached.checkedAt, before.checkedAt);
  const events = []; policyEvents.on('changed', (e) => events.push(e.action));
  const other = cloneAs(root, 'other', gwBare, 'gateway');
  git(other, 'fetch', '-q', 'origin', POLICY_BRANCH); git(other, 'checkout', '-q', '--detach', `origin/${POLICY_BRANCH}`);
  const doc = policyOn(gwBare); doc.fields['cost.pipelineLimitUsd'].value = 12;
  writeFileSync(join(other, POLICY_FILE), JSON.stringify(doc, null, 2) + '\n');
  git(other, 'add', '-A'); git(other, 'commit', '-qm', 'teammate'); git(other, 'push', '-q', 'origin', `HEAD:refs/heads/${POLICY_BRANCH}`);
  const fresh = await discoverPolicy(gw, { force: true });
  assert.equal(fresh.doc.fields['cost.pipelineLimitUsd'].value, 12);
  assert.ok(events.includes('updated'));
  teamGit.setGit(async (cwd, args) => (args[0] === 'ls-remote' ? { ok: false, code: 128, stdout: '', stderr: 'fatal: unable to access' } : teamGit.defaultGit(cwd, args)));
  const off = await discoverPolicy(gw, { force: true });
  assert.equal(off.present, true); assert.equal(off.checkedAt, fresh.checkedAt); assert.match(off.lastDiscoveryError, /unable to access/);
});

