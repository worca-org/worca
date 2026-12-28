import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { realpath } from 'node:fs/promises';
import { useTempHome } from './helpers/temp-home.mjs';
import { seedPipeline } from './helpers/db-seed.mjs';
import { graphResumePoint } from './helpers/graph-templates.mjs';
import { gitDir } from './helpers/git-dir.mjs';
import { addProject } from '../src/core/projects.mjs';
import { resumeRun } from '../src/cli/resume.mjs';

useTempHome(after);

test('resume starts the terminal warning once and does not wait for it', async () => {
  const kept = process.env.WORCA_MOCK;
  const projDir = await realpath(gitDir('resume-warn'));
  await addProject({ name: 'resume-warn', path: projDir });
  const seen = [];
  let err = '';
  const write = process.stderr.write.bind(process.stderr);
  process.stderr.write = (m) => { err += m; return true; };
  const never = new Promise(() => {});
  try {
    const { id } = await seedPipeline(projDir, { title: 'paused', status: 'paused', resumePoint: graphResumePoint({ pipelineDir: projDir }) });
    const code = await resumeRun([id, '--mock', '--yes'], { out: () => {}, c: (_k, s) => s, fail: (m) => { throw new Error(m); }, warnCli: (o) => { seen.push(o); return never; } });
    assert.equal(code, 0, err);
    assert.deepEqual(seen, [{ mock: true }]);
  } finally {
    process.stderr.write = write;
    if (kept === undefined) delete process.env.WORCA_MOCK; else process.env.WORCA_MOCK = kept;
  }
});
