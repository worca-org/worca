import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { useTempHome } from './helpers/temp-home.mjs';
import { seedPipeline } from './helpers/db-seed.mjs';
import { getDb } from '../src/core/db.mjs';
import { archivePipeline } from '../src/core/pipeline-delete.mjs';
import { claimForResume } from '../src/core/artifacts.mjs';
import { tmpDir } from './helpers/tmp.mjs';

useTempHome(after);

test('a paused run resumed while its archive looks up the pull requests keeps everything: the archive is refused', async () => {
  const { id, dir } = await seedPipeline('/tmp/proj-a', { status: 'paused', resumePoint: { version: 2 } });
  const archived = archivePipeline({ projectDir: '/tmp/proj-a', id });
  assert.equal(claimForResume(id), true, 'the archive has read the row and removed nothing yet');
  await assert.rejects(archived, (e) => e.code === 'RUNNING');
  const row = getDb().prepare('SELECT status, archived_at FROM pipelines WHERE id = ?').get(id);
  assert.deepEqual({ ...row }, { status: 'running', archived_at: null });
  assert.ok(existsSync(dir), 'the run goes on in its own folder');
});

test('archive refuses a live worktree retained after a commit failure', async () => {
  const retainedDir = tmpDir('worca-retained-archive-');
  try {
    const { id } = await seedPipeline('/tmp/proj-a', {
      status: 'done',
      branch: {
        worktreeDir: retainedDir,
        commitFailed: { code: 'commit_failed', step: 'commit', message: 'hook failed' },
      },
    });
    await assert.rejects(() => archivePipeline({ projectDir: '/tmp/proj-a', id }),
      (e) => e.code === 'RETAINED_WORKTREE');
    assert.equal(getDb().prepare('SELECT archived_at FROM pipelines WHERE id = ?').get(id).archived_at, null);
  } finally {
    await rm(retainedDir, { recursive: true, force: true });
  }
});

