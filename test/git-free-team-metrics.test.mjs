import { test, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { useTempHome } from './helpers/temp-home.mjs';
import { addProject } from '../src/core/projects.mjs';
import { enableTeamMetrics, writeOutbox, flushSlug, _testing as syncTesting } from '../src/core/metrics/sync.mjs';
import { _testing as teamGit } from '../src/core/team-branch.mjs';
import { _testing as readTesting } from '../src/core/metrics/read.mjs';
import { _testing as ghTesting } from '../src/core/git-free/github.mjs';
import { fakeGithub } from './helpers/fake-github.mjs';
import { withNoGit } from './helpers/git-off.mjs';
import { tmpDir } from './helpers/tmp.mjs';

useTempHome(after);
const gh = await fakeGithub();
ghTesting.setFetch(gh.fetch);
after(() => { ghTesting.reset(); gh.close(); });
afterEach(() => { teamGit.reset(); syncTesting.reset(); readTesting.reset(); });
const root = tmpDir('worca-gf-tm-');
after(() => rmSync(root, { recursive: true, force: true }));
function folder(files = {}) {
  const d = mkdtempSync(join(root, 'f-'));
  for (const [rel, c] of Object.entries(files)) { mkdirSync(dirname(join(d, rel)), { recursive: true }); writeFileSync(join(d, rel), c); }
  return d;
}
const ORIGIN = (url) => ({ '.git/config': `[remote "origin"]\n\turl = ${url}\n` });
const rec = (id, startedAt = '2026-09-15T14:30:12Z') => ({
  v: 1, id, worca: '1.2.0', recordedAt: startedAt, startedAt, endedAt: startedAt, wallMs: 1, activeMs: 1,
  result: 'done', failure: null, workflow: null, target: { kind: 'project', project: 'acme/billing' }, title: id, source: null,
  cost: { usd: 1, byPhase: {} }, agents: { count: 0, keys: [], models: [] }, steps: 0, cycles: {},
  interventions: { questions: 0, pauses: 0, resumes: 0 }, pr: null,
  git: { branch: null, head: null, base: null, filesChanged: null, insertions: null, deletions: null }, actor: null,
});
const line = (id, at) => `${JSON.stringify(rec(id, at))}\n`;
const RUNS = '.worca-metrics/runs';

gh.repo('acme/billing', { files: { 'README.md': 'b\n' } });
const billing = folder(ORIGIN('https://github.com/acme/billing.git'));
await addProject({ name: 'billing', path: billing });

test('a teammate pushes between our read and our ref update: retried with backoff, both land', async (t) => {
  withNoGit(t);
  await enableTeamMetrics(billing, { mode: 'here' });
  await writeOutbox('acme/billing', rec('run-3', '2026-10-02T09:00:00Z'));
  gh.beforeRefUpdate(() => gh.commit('acme/billing', { branch: 'worca-metrics', files: { [`${RUNS}/2026/10/20261002T080000Z-mate.jsonl`]: line('mate', '2026-10-02T08:00:00Z') } }));
  const sleeps = [];
  const r = await flushSlug('acme/billing', { sleep: async (ms) => { sleeps.push(ms); }, random: () => 0.5 });
  assert.deepEqual([r.ok, r.pushed, r.attempts, sleeps], [true, 1, 2, [250]]);
  const files = gh.git('acme/billing', 'ls-tree', '-r', '--name-only', 'worca-metrics', `${RUNS}/2026/10`).split('\n');
  assert.deepEqual(files.filter((f) => f.includes('20261002')), [`${RUNS}/2026/10/20261002T080000Z-mate.jsonl`, `${RUNS}/2026/10/20261002T090000Z-run-3.jsonl`]);
});

