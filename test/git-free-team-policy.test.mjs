import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { useTempHome } from './helpers/temp-home.mjs';
import { addProject, getProjectByPath } from '../src/core/projects.mjs';
import { normalizePolicyDoc, serializePolicyDoc } from '../src/core/policy/registry.mjs';
import { _testing as ghTesting } from '../src/core/git-free/github.mjs';
import { fakeGithub } from './helpers/fake-github.mjs';
import { withNoGit } from './helpers/git-off.mjs';
import { gitAvailable } from '../src/core/git-available.mjs';
import { workModeForStart } from '../src/core/project-kind.mjs';
import { teamCapsForTarget } from '../src/core/policy/gate.mjs';
import { teamRunDiscover } from '../src/core/git-free/team-repo.mjs';
import { tmpDir } from './helpers/tmp.mjs';

useTempHome(after);
const gh = await fakeGithub();
ghTesting.setFetch(gh.fetch);
const root = tmpDir('worca-gf-tp-');
after(() => { ghTesting.reset(); gh.close(); rmSync(root, { recursive: true, force: true }); });
const PF = '.worca-policy/policy.json';
async function project(slug, origin = `https://github.com/${slug}.git`) {
  gh.repo(slug, { files: { a: '1' } });
  const d = mkdtempSync(join(root, 'p-'));
  mkdirSync(join(d, '.git'));
  writeFileSync(join(d, '.git', 'config'), `[remote "origin"]\n\turl = ${origin}\n`);
  await addProject({ name: slug.split('/')[1], path: d });
  return d;
}

const capDoc = (usd) => serializePolicyDoc(normalizePolicyDoc({ schema: 1, fields: { 'cost.pipelineLimitUsd': { kind: 'soft', value: usd } } }).doc);

test('a run start without git (a Folder run) discovers a GitHub team policy no discovery has read yet', async (t) => {
  const d = await project('acme/cli');
  gh.commit('acme/cli', { branch: 'worca-policy', orphan: true, files: { [PF]: capDoc(2) } });
  withNoGit(t);
  const workMode = workModeForStart({ projectDir: d }, { getProjectByPath, gitAvailable });
  const caps = await teamCapsForTarget({ projectDir: d }, { discover: teamRunDiscover(workMode, d) });
  assert.deepEqual([workMode, caps.policy?.home, caps.pipeline.cap], ['folder', 'acme/cli', 2]);
  const plain = mkdtempSync(join(root, 'plain-run-'));
  t.after(() => rmSync(plain, { recursive: true, force: true }));
  await addProject({ name: 'plain-run', path: plain });
  const n = gh.calls.length;
  assert.equal((await teamCapsForTarget({ projectDir: plain }, { discover: teamRunDiscover('folder', plain) })).policy, null);
  assert.equal(gh.calls.length, n);
});

