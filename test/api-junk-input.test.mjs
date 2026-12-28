import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { useTempHome } from './helpers/temp-home.mjs';
import { gitDir } from './helpers/git-dir.mjs';
import { fillParams, startLiveApp } from './helpers/live-app.mjs';
import { getDb } from '../src/core/db.mjs';

useTempHome(after);
const live = await startLiveApp(after);

const REACHES_OUTSIDE = new Set([
  'POST /api/shutdown', 'POST /api/drain', 'POST /api/app/update', 'POST /api/fs/pick-folder', 'POST /api/pr',
  'POST /api/providers/openai/import-models', 'POST /api/providers/copilot/login',
  'POST /api/providers/opencode/import-models', 'POST /api/providers/gemini/import-models',
]);
const FIELDS = ['id', 'ids', 'name', 'title', 'text', 'prompt', 'path', 'projectDir', 'projectKey', 'key', 'value', 'values', 'env', 'runId',
  'branch', 'files', 'items', 'model', 'config', 'enabled', 'payload', 'nodes', 'message', 'url', 'sourceId', 'workflowId', 'members'];
const JUNK = [['x', []], ['__proto__', {}], ['x', Object.fromEntries(FIELDS.map((f, i) => [f, [7, {}, [null]][i % 3]]))]];

test('junk in: every writing route answers in JSON and never with a crash, nothing starts, and the server goes on', async () => {
  const { ask, routes } = live;
  const writing = routes.filter((r) => /^(POST|PUT|PATCH|DELETE)$/.test(r.method));
  for (const name of REACHES_OUTSIDE) assert.ok(writing.some((r) => `${r.method} ${r.path}` === name), `${name} is gone: take it off the list`);
  const bad = [];
  for (const { method, path } of writing) {
    if (REACHES_OUTSIDE.has(`${method} ${path}`)) continue;
    const address = (id) => fillParams(path, (name) => (name === 'verdict' || name === 'action' ? 'approve' : id));
    for (const r of await Promise.all(JUNK.map(([id, json]) => ask(method, address(id), { json })))) {
      if (r.status >= 500 || (r.text && !r.type.startsWith('application/json'))) bad.push(`${method} ${path}: ${r.status} ${r.type}`);
    }
  }
  assert.deepEqual(bad, []);

  const projectDir = gitDir('junk-input');
  const run = { projectDir, prompt: 'x', mock: true };
  for (const [what, path, options, status] of [
    ['broken JSON', '/api/run', { body: '{"a":' }, 400],
    ['a body over the limit', '/api/projects', { body: JSON.stringify({ text: 'x'.repeat(8.5 * 1024 * 1024) }) }, 413],
    ['a branch that reads as a git flag', '/api/run', { json: { ...run, sourceBranch: '--force' } }, 400],
    ['a branch that does not exist', '/api/run', { json: { ...run, sourceBranch: 'no-such-branch' } }, 400],
    ['a guardrail set that does not exist', '/api/run', { json: { ...run, guardrailsId: 'no-such-set' } }, 400],
    ['a guardrail set that is no text', '/api/run', { json: { ...run, guardrailsId: 7 } }, 400],
  ]) {
    const r = await ask('POST', path, options);
    assert.deepEqual([r.status, typeof r.json.error], [status, 'string'], what);
  }
  const rows = (table) => getDb().prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n;
  assert.deepEqual([rows('pipelines'), rows('scheduled_runs')], [0, 0]);
  assert.equal((await ask('GET', '/api/health')).status, 200);
});
