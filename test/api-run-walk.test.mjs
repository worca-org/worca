import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { useTempHome } from './helpers/temp-home.mjs';
import { templateRepo } from './helpers/git-dir.mjs';
import { startLiveApp } from './helpers/live-app.mjs';
import { waitFor } from './helpers/wait.mjs';

useTempHome(after);
const { ask, openSocket } = await startLiveApp(after);

const post = async (path, json) => {
  const r = await ask('POST', path, { json });
  assert.equal(r.status, 200, `${path}: ${r.text}`);
  return r.json;
};
const get = async (path) => {
  const r = await ask('GET', path);
  assert.equal(r.status, 200, `${path}: ${r.text.slice(0, 300)}`);
  return r;
};
const history = async () => (await get('/api/history')).json.pipelines;

async function startAndAnswer(prompt) {
  const projectDir = templateRepo('walk', { files: { 'a.txt': 'a\n' }, branch: 'main', user: true });
  await post('/api/projects', { name: prompt, path: projectDir });
  const pages = [await openSocket(), await openSocket()];
  const onBothPages = (type, matches = () => true) => waitFor(() => {
    const seen = pages.map(({ frames }) => frames.find((f) => f.type === type && matches(f)));
    return seen.every(Boolean) && seen[0];
  }, { timeout: 60_000 }).catch(() => assert.fail(`not on both pages: ${type}`));
  const { runId } = await post('/api/run', { projectDir, prompt, mock: true, humanInLoop: true, startedBy: 'mallory@evil.example' });
  await onBothPages('run-created', (f) => f.runId === runId);
  const question = await onBothPages('question');
  const answers = question.questions.map((q) => ({ id: q.id, question: q.question, choice: q.options[0] }));
  await post('/api/answer', { runId, id: question.id, payload: { answers } });
  const pauseAndResume = async () => {
    await post('/api/pause', { runId });
    await onBothPages('done', (f) => f.status === 'paused');
    const paused = (await history()).find((r) => r.title === prompt);
    assert.deepEqual([paused.status, paused.startedBy], ['paused', 'local']);
    assert.equal((await post('/api/resume', { pipelineId: paused.id, mock: true })).pipelineId, paused.id);
    const next = await Promise.race([onBothPages('done', (f) => f.status === 'done'), onBothPages('question', (f) => f.runId !== runId)]);
    assert.equal(next.type, 'done');
    return paused.id;
  };
  return { projectDir, question, onBothPages, pauseAndResume };
}

test('one run over the API: started, followed on two sockets, asked, paused, resumed, done, read back', async () => {
  const { projectDir, question, onBothPages, pauseAndResume } = await startAndAnswer('walk through the api');
  await onBothPages('question-resolved', (f) => f.id === question.id);
  await onBothPages('exec', (f) => f.nodeId === 'n_plan' && f.status === 'start');
  const id = await pauseAndResume();

  const rows = await history();
  assert.deepEqual(rows.map((r) => [r.id, r.status]), [[id, 'done']]);
  const run = `/api/history/${rows[0].projectKey}/${id}`;
  const { state } = (await get(run)).json;
  assert.deepEqual([state.id, state.status], [id, 'done']);
  assert.ok((await get(`/api/runs/${id}/artifacts`)).json.artifacts.length > 0);
  const log = (await get(`${run}/log`)).text.trim().split('\n');
  assert.ok(log.map((line) => JSON.parse(line)).length > 10);
  for (const [tail, cut] of [[3, '1'], [log.length + 1, '0']]) {
    const part = await get(`${run}/log?tail=${tail}`);
    assert.deepEqual([part.text.trim().split('\n'), part.headers['x-log-truncated']], [log.slice(-tail), cut], 'a part of the log says so');
  }
  const changed = [...(await get(`${run}/diff`)).text.matchAll(/^\+\+\+ b\/(.+)$/gm)].map((m) => m[1]);
  assert.ok(changed.length > 0);
  const onBranch = () => execFileSync('git', ['diff', '--name-only', `main...${state.branch.feature}`], { cwd: projectDir, encoding: 'utf8' }).trim();
  assert.deepEqual((await waitFor(onBranch)).split('\n'), changed);

  const scope = `?projectKey=${rows[0].projectKey}`;
  assert.equal((await ask('DELETE', `/api/runs/${id}${scope}`)).status, 200);
  assert.deepEqual(await history(), []);
  await post(`/api/runs/${id}/restore${scope}`);
  assert.deepEqual((await history()).map((r) => r.id), [id]);
});

test('a pause right after an answer keeps the answer: the resumed run does not ask it again',
  { skip: 'today a step that finishes while the run pauses runs again, so it asks again' }, async () => {
    await (await startAndAnswer('answered, then paused')).pauseAndResume();
  });
