import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { gitDir } from './helpers/git-dir.mjs';
import { useTempHome } from './helpers/temp-home.mjs';

useTempHome(after);

test('a chat card with several runs starts every one on Normal when the default is Permissive, unless the person picked Permissive on the card', async () => {
  const { server } = await import('../ui/server.mjs');
  const { addProject } = await import('../src/core/projects.mjs');
  const { projectKey } = await import('../src/core/store.mjs');
  const { getDb, prepare, GUARDRAILS_DEFAULT_META_KEY } = await import('../src/core/db.mjs');
  const { appendMessage, createThread, findCard, newAskId } = await import('../src/core/ask/store.mjs');
  const { createRunSequenceValidator } = await import('../src/core/ask/sequence-proposal.mjs');
  const { writeGraphWorkflow } = await import('../src/core/workflows.mjs');
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  after(() => new Promise((r) => { server.close(r); server.closeAllConnections(); }));

  const projectDir = (await addProject({ name: 'parts', path: gitDir('parts') })).find((p) => p.name === 'parts').path;
  const sourceBranch = execFileSync('git', ['branch', '--show-current'], { cwd: projectDir, encoding: 'utf8' }).trim();
  const { id: workflowId } = await writeGraphWorkflow({ name: 'Build it', domain: 'coding',
    nodes: [{ id: 'n_task', kind: 'task', x: 0, y: 0, config: {} }, { id: 'n_pl', kind: 'agent', key: 'planner', x: 200, y: 0, config: {} }, { id: 'n_end', kind: 'end', x: 400, y: 0, config: {} }],
    wires: [{ id: 'w1', from: { node: 'n_task', port: 'task' }, to: { node: 'n_pl', port: 'task' } }, { id: 'w2', from: { node: 'n_pl', port: 'plan' }, to: { node: 'n_end', port: 'result' } }] });
  const { ok, card, errors } = await createRunSequenceValidator().validateRunSequence({ title: 'Two parts', projectKey: projectKey(projectDir), workflowId, sourceBranch,
    plans: ['One', 'Two'].map((title) => ({ title, brief: title })) });
  assert.ok(ok, JSON.stringify(errors));

  const askThreadId = createThread({}).id;
  const start = async (picked) => {
    const askCardId = newAskId('card');
    appendMessage(askThreadId, { role: 'assistant', text: '', status: 'done', blocks: [{ kind: 'card', id: askCardId, state: 'proposed', card: { ...card, ...picked } }] });
    const res = await fetch(`http://127.0.0.1:${server.address().port}/api/run-sequences`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ askThreadId, askCardId }) });
    return { status: res.status, body: await res.json(), state: findCard(askThreadId, askCardId).block.state };
  };
  prepare("INSERT OR REPLACE INTO store_meta (key, kind, data) VALUES (?, 'setting', ?)").run(GUARDRAILS_DEFAULT_META_KEY, JSON.stringify('permissive'));
  for (const [picked, runsOn] of [[{}, 'normal'], [{ guardrailsId: 'permissive' }, 'permissive'], [{ guardrailsId: 'secure' }, 'secure']]) {
    const { body, state } = await start(picked);
    assert.equal(state, 'started', JSON.stringify(body));
    const members = getDb().prepare('SELECT request FROM run_sequence_members WHERE sequence_id = ?').all(body.id).map((r) => JSON.parse(r.request).guardrailsId);
    assert.deepEqual(members, [runsOn, runsOn], `picked ${JSON.stringify(picked)}`);
  }
  const { status, body } = await start({ engine: 'cursor' });
  assert.deepEqual([status, body.code], [409, 'GUARDRAILS_CARD_ENGINE'], 'a harness that cannot hold Normal is refused');
});
