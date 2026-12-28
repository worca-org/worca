import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { addProject, api, finishRun, readEnv, results, settledRead, shapeDiff, shapeOf, writeThenClean } from './lib.mjs';

const env = readEnv();
const r = results(env.out);
const dir = mkdtempSync(join(tmpdir(), 'pr-review-api-runs-'));

const seed = async (base, label) => {
  const { path, added } = await addProject(base, dir, label);
  if (added.status !== 200) return { error: `the project was refused (status ${added.status})` };
  const run = await finishRun(base, path, 'say hi');
  if (run.error) return { error: run.error };
  return { path, runId: run.runId };
};

const readsOf = (s) => {
  const q = encodeURIComponent(s.path);
  return [
    ['list', 'Runs list', `/api/runs?projectDir=${q}`],
    ['run', 'One run', `/api/runs/${s.runId}?projectDir=${q}`],
    ['ask-run', 'One run in the ask API', `/api/ask/runs/${s.runId}`],
    ['unknown', 'Unknown run', `/api/runs/no-such-run?projectDir=${q}`],
    ['history', 'History list', '/api/history'],
  ];
};

try {
  const head = env.base;
  const other = env.compare && env.compare !== head ? env.compare : null;
  const mine = await seed(head, 'api-runs-check');
  const theirs = other ? await seed(other, 'api-runs-check') : null;
  if (mine.error) r.fail('seed', 'A run is made to read', mine.error);
  else if (theirs?.error) r.warn('seed', 'A run is made on the base to compare', theirs.error);
  else {
    if (!other) r.warn('compare', 'The routes are compared with the base', 'no base to compare with');
    const mineReads = readsOf(mine);
    const theirReads = theirs ? readsOf(theirs) : [];
    for (let i = 0; i < mineReads.length; i += 1) {
      const [id, name, path] = mineReads[i];
      const got = await settledRead(() => api(head, 'GET', path));
      if (got.status === 0) { r.fail(id, name, 'no answer'); continue; }
      if (!theirs) { r.pass(id, name); continue; }
      const base = await settledRead(() => api(other, 'GET', theirReads[i][2]));
      if (base.status !== got.status) { r.fail(id, name, `status ${got.status}, the base gives ${base.status}`); continue; }
      const diff = shapeDiff(shapeOf(base.json), shapeOf(got.json));
      if (diff.removed.length || diff.changed.length) r.fail(id, name, `removed: ${diff.removed.join(', ') || 'none'}; changed type: ${diff.changed.join(', ') || 'none'}`);
      else if (diff.added.length) r.warn(id, name, `new keys: ${diff.added.join(', ')}`);
      else r.pass(id, name);
    }
  }

  const refused = [
    ['bad-run-empty', 'Run with an empty body is refused', 'POST', '/api/run', {}],
    ['bad-run-types', 'Run with wrong types is refused', 'POST', '/api/run', { projectDir: 5, prompt: [] }],
    ['bad-answer-empty', 'Answer with an empty body is refused', 'POST', '/api/answer', {}],
    ['bad-answer-run', 'Answer to an unknown run is refused', 'POST', '/api/answer', { runId: 'no-such-run', id: 'x', payload: {} }],
  ];
  for (const [id, name, method, path, body] of refused) {
    const res = await api(head, method, path, body);
    if (res.status >= 400 && res.status < 500) r.pass(id, name);
    else r.fail(id, name, `status ${res.status}, expected a 4xx`);
  }

  const alive = await api(head, 'GET', '/api/health');
  if (alive.status === 200) r.pass('alive', 'The server is still up');
  else r.fail('alive', 'The server is still up', `status ${alive.status}`);
} catch (e) {
  r.fail('error', 'The API check ran', e.message);
} finally {
  writeThenClean(r, () => rmSync(dir, { recursive: true, force: true }));
}
