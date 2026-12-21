// test/project-added.test.mjs — what runs after a project is added (src/core/project-added.mjs), the work the app and
// `worca add` share: team metrics and team policy discovery for a Git project, then its readiness. Repositories with
// no origin, so discovery records "no origin" without the network. In process, no CLI child, no real claude.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { useTempHome } from './helpers/temp-home.mjs';
import { tmpDir } from './helpers/tmp.mjs';
import { gitDir } from './helpers/git-dir.mjs';
import { addProject } from '../src/core/projects.mjs';
import { readTeamMetricsPrefs, readTeamPolicyPrefs } from '../src/core/config.mjs';
import { readinessSummary } from '../src/core/repo-readiness/cache.mjs';
import { projectAddedWork } from '../src/core/project-added.mjs';

useTempHome(after);

const register = async (name, path) => (await addProject({ name, path })).find((p) => p.name === name);
const traces = (p) => ({
  metrics: readTeamMetricsPrefs(p.key)?.hasOrigin,
  policy: readTeamPolicyPrefs(p.key)?.hasOrigin,
  readiness: readinessSummary(p.key) !== null,
});

test('a Git project: team metrics and team policy discovery, then its readiness', async () => {
  const p = await register('added-git', gitDir('added-git'));
  assert.equal(p.vcs, 'git');
  assert.deepEqual(await projectAddedWork(p.path, { vcs: p.vcs }), { discovered: true });
  assert.deepEqual(traces(p), { metrics: false, policy: false, readiness: true });
});

test('readiness: false skips the readiness evaluation, as the app\'s own add flows ask', async () => {
  const p = await register('added-noready', gitDir('added-noready'));
  assert.deepEqual(await projectAddedWork(p.path, { vcs: p.vcs, readiness: false }), { discovered: true });
  assert.deepEqual(traces(p), { metrics: false, policy: false, readiness: false });
});

test('a Folder project has no origin to discover: readiness only', async () => {
  const p = await register('added-folder', tmpDir('worca-cc-added-folder-'));
  assert.equal(p.vcs, 'none');
  assert.deepEqual(await projectAddedWork(p.path, { vcs: p.vcs }), { discovered: false });
  assert.deepEqual(traces(p), { metrics: undefined, policy: undefined, readiness: true });
});

test('it never throws: a discovery that fails settles as not discovered; a folder that is gone settles too', async () => {
  assert.deepEqual(await projectAddedWork(undefined, { vcs: 'git' }), { discovered: false });
  const gone = join(tmpDir('worca-cc-added-gone-'), 'missing');
  assert.equal(typeof (await projectAddedWork(gone, { vcs: 'git' })).discovered, 'boolean');
});
