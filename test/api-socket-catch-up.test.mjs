import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { useTempHome } from './helpers/temp-home.mjs';
import { startLiveApp } from './helpers/live-app.mjs';
import { waitFor } from './helpers/wait.mjs';
import { alreadyApplied, noteBoot } from '../ui/public/ws-seq.mjs';

useTempHome(after);
const { ask, openSocket, _testing } = await startLiveApp(after);

function wiredRun(id) {
  const orch = Object.assign(new EventEmitter(), {
    state: { id: null, status: 'running', steps: [], subAgents: [] }, getState() { return { ...this.state }; }, answer: () => true,
  });
  const entry = { id, kind: 'run', orch, projectDir: '/tmp/x', title: id, status: 'running', startedAt: new Date().toISOString(), events: [], pendingQuestion: null };
  _testing.ctx.runs.set(id, entry);
  after(() => _testing.ctx.runs.delete(id));
  _testing.wireRun(entry);
  return orch;
}

test('a dropped socket catches up: every event once and in order, only the open question again', async () => {
  const id = 'run-followed';
  const orch = wiredRun(id);
  const log = (text) => orch.emit('log', { level: 'info', text });
  const question = (qid) => orch.emit('question', { id: qid, kind: 'clarify', questions: [{ id: 'q', question: '?', options: ['a'] }] });

  const page = { boot: {}, runs: new Map([[id, {}]]), applied: [] };
  const apply = (frame) => {
    if (frame.type === 'hello') noteBoot(page.boot, frame.bootId, page.runs);
    if (frame.runId !== id || !['log', 'question', 'question-resolved'].includes(frame.type)) return;
    if (!alreadyApplied(page.runs.get(id), frame)) page.applied.push(`${frame.type} ${frame.text || frame.id}`);
  };
  const follow = async () => {
    const { ws, frames } = await openSocket(`?runId=${id}`);
    ws.on('message', (raw) => apply(JSON.parse(String(raw))));
    frames.forEach(apply);
    return ws;
  };

  log('one');
  const first = await follow();
  log('two');
  await waitFor(() => page.applied.includes('log two'));
  first.terminate();

  log('three');
  question('answered-while-away');
  assert.equal((await ask('POST', '/api/answer', { json: { runId: id, id: 'answered-while-away', payload: { answers: [{ id: 'q', choice: 'a' }] } } })).status, 200);
  log('four');
  question('still-open');
  await follow();
  log('five');
  await waitFor(() => page.applied.includes('log five'));
  const caughtUp = ['log one', 'log two', 'log three', 'question-resolved answered-while-away', 'log four', 'question still-open', 'log five'];
  assert.deepEqual(page.applied, caughtUp);

  apply({ type: 'hello', bootId: 'the server started again' });
  apply({ type: 'log', runId: id, seq: 1, text: 'after the restart' });
  assert.deepEqual(page.applied, [...caughtUp, 'log after the restart']);
});
