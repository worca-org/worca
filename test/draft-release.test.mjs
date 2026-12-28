import { test, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { useTempHome } from './helpers/temp-home.mjs';
import { seedPipelineRow } from './helpers/db-seed.mjs';
import { getDb } from '../src/core/db.mjs';
import { writeStoreMeta } from '../src/core/artifacts.mjs';
import { draftReleasesOnMerge, recordRunRelease } from '../src/core/draft-release.mjs';
import { _testing as gitInfo } from '../src/core/git-info.mjs';
import { tmpDir } from './helpers/tmp.mjs';

useTempHome(after, 'worca-draft-release-');
const tmp = [];
after(() => { for (const d of tmp) rmSync(d, { recursive: true, force: true }); });
afterEach(() => gitInfo.reset());
const mkTmp = () => { const d = tmpDir('worca-draft-release-repo-'); tmp.push(d); return d; };

let seq = 0;
function releasedRun({ version = 'v1.12.0', target = 'main' } = {}) {
  const n = ++seq;
  const dir = mkTmp();
  writeStoreMeta(`dr-${n}`, 'project', { key: `dr-${n}`, path: dir, name: `Run ${n}` });
  const id = `pipe_dr${n}`;
  seedPipelineRow({ id, projectKey: `dr-${n}`, status: 'done' });
  const prUrl = `https://github.com/me/repo${n}/pull/9`;
  getDb().prepare('UPDATE pipelines SET pr_url = ? WHERE id = ?').run(prUrl, id);
  if (version) assert.equal(recordRunRelease(id, { version, target }), true);
  return { id, n, prUrl, dir };
}
const releaseRow = (id) => ({ ...getDb().prepare('SELECT release_url, release_at, release_error FROM pipelines WHERE id = ?').get(id) });

test('MERGED → exactly one draft release with the stored version; not before the merge; not twice', async () => {
  const r = releasedRun();
  const calls = [];
  let state = 'OPEN';
  const deps = { prState: async ({ prUrl }) => (prUrl === r.prUrl ? state : 'OPEN'), createRelease: async (a) => { calls.push(a); return { ok: true, url: 'https://github.com/me/repo/releases/tag/v1.12.0' }; } };
  await draftReleasesOnMerge(deps);
  assert.equal(calls.length, 0, 'not before the merge');
  state = 'MERGED';
  await draftReleasesOnMerge(deps);
  await draftReleasesOnMerge(deps);
  assert.equal(calls.length, 1, 'exactly once');
  assert.deepEqual({ tag: calls[0].tag, prUrl: calls[0].prUrl, target: calls[0].target }, { tag: 'v1.12.0', prUrl: r.prUrl, target: 'main' });
  const row = releaseRow(r.id);
  assert.equal(row.release_url, 'https://github.com/me/repo/releases/tag/v1.12.0');
  assert.ok(row.release_at);
});

