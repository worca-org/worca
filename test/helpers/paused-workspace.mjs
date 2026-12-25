// test/helpers/paused-workspace.mjs — a mock workspace run, paused: what the tests of a resume that misses a checkout start from.
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { ENGINES } from './engines.mjs';
import { templateRepo } from './git-dir.mjs';
import { tmpDir } from './tmp.mjs';
import { getDb } from '../../src/core/db.mjs';
import { projectKey } from '../../src/core/store.mjs';
import { readPipelineForResume } from '../../src/core/artifacts.mjs';

const engine = ENGINES[0];
const okVerifier = async () => ({ status: 'ok', issues: [], review: { issues: [] }, summary: '' });
export const repo = () => templateRepo('reattach', { branch: 'main', user: true, files: { 'seed.txt': 'seed\n' } });
export const folder = (prefix) => { const d = tmpDir(prefix); writeFileSync(join(d, 'notes.txt'), 'n\n'); return d; };
export const metaOf = (id) => JSON.parse(getDb().prepare('SELECT workspace_meta FROM pipelines WHERE id = ?').get(id).workspace_meta);

/** A paused workspace run over `members` ([[dir, 'git'|'folder'], …]), in the run-root mode asked for. Its members come
 *  back in the run's own order (the first is the primary). `broken`: a step wrote wip.txt in every checkout and then
 *  failed, so the pause saved the results so far. `work(dir)`: what the step did in each checkout before the pause. */
export async function pausedWorkspace(mode, members, { broken = false, work = () => {} } = {}) {
  process.env.WORCA_RUN_ROOT = mode;
  const projects = members
    .map(([dir, workMode]) => ({ projectDir: dir, projectKey: projectKey(dir), projectName: basename(dir), workMode, branch: { source: 'main' } }))
    .sort((a, b) => (a.projectKey < b.projectKey ? -1 : 1));
  const id = `wks-reattach-${projects[0].projectKey.slice(-8)}`;
  const workspace = { id, key: id, name: 'Reattach', description: 'three projects', projects };
  let orch;
  orch = engine.create({
    workspace, branch: { source: 'main' }, prompt: 'demo', auto: true, claude: { mock: true },
    runners: {
      producer: (ctx) => {
        if (broken) {
          for (const [key, dir] of orch.workDirs) writeFileSync(join(dir, 'wip.txt'), `# work of ${key}\n`);
          throw new Error('the step broke');
        }
        for (const dir of orch.workDirs.values()) work(dir);
        queueMicrotask(() => orch.pause());
        return new Promise((_res, rej) => ctx.signal.addEventListener('abort', () => rej(Object.assign(new Error('aborted'), { name: 'AbortError' })), { once: true }));
      },
      verifier: okVerifier,
    },
  });
  assert.equal((await orch.run()).status, 'paused');
  const runId = orch.state.id;
  const saved = readPipelineForResume(runId);
  const meta = metaOf(runId);
  const at = projects.map((p) => ({ dir: p.projectDir, key: p.projectKey, ...meta.branches[p.projectKey] }));
  const resume = () => engine.create({
    workspace: { ...workspace, projects: meta.projects }, auto: true, claude: { mock: true }, resume: saved,
  });
  return { id: runId, orch, at, meta, resume, runCwd: orch.runCwd };
}
