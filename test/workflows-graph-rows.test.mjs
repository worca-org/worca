import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { useTempHome } from './helpers/temp-home.mjs';
import { prepare } from '../src/core/db.mjs';
import { writeWorkflow, writeGraphWorkflow, readWorkflow, listWorkflows, assertRunnableWorkflow } from '../src/core/workflows.mjs';
import { createAgent, updateAgent } from '../src/core/agent-store.mjs';
import { loadAgentRegistry } from '../src/core/agent-registry.mjs';
import { writePluginsLock } from '../src/core/plugins-lock.mjs';

useTempHome(after);

const GRAPH = {
  name: 'Graph One', domain: 'coding',
  nodes: [{ id: 'n_task', kind: 'task', x: 0, y: 0, config: {} },
    { id: 'n_end', kind: 'end', x: 300, y: 0, config: {} }],
  wires: [{ id: 'w1', from: { node: 'n_task', port: 'task' }, to: { node: 'n_end', port: 'result' } }],
};

test('one row with broken JSON does not take the other workflows out of the list', async (t) => {
  const good = await writeGraphWorkflow({ ...GRAPH, id: 'wf_good' });
  const bad = await writeGraphWorkflow({ ...GRAPH, id: 'wf_bad' });
  const old = await writeWorkflow({ name: 'Old Broken', steps: [], feedbacks: [] });
  prepare('UPDATE workflows SET graph = ? WHERE id = ?').run('{"nodes": [', bad.id);
  prepare('UPDATE workflows SET steps = ? WHERE id = ?').run('[[', old.id);
  t.after(() => prepare('DELETE FROM workflows WHERE id IN (?, ?)').run(bad.id, old.id));
  assert.ok((await listWorkflows()).some((w) => w.id === good.id));
});

test('rejectCollision refuses a MINTED id that already exists; an in-place save is unaffected', async () => {
  const first = await writeGraphWorkflow({ ...GRAPH, name: 'Full copy' }, { rejectCollision: true });
  assert.equal(first.id, 'wf_full-copy');
  const bigger = { ...GRAPH, name: 'Full copy', nodes: [...GRAPH.nodes, { id: 'n_extra', kind: 'end', x: 600, y: 0, config: {} }] };
  await assert.rejects(
    () => writeGraphWorkflow(bigger, { rejectCollision: true }),
    (err) => {
      assert.equal(err.code, 'ID_TAKEN');
      assert.equal(err.id, 'wf_full-copy');
      return true;
    });
  const victim = await readWorkflow('wf_full-copy');
  assert.equal(victim.nodes.length, 2, 'the victim graph is untouched');
  assert.equal(victim.createdAt, first.createdAt);
  assert.equal(victim.updatedAt, first.updatedAt, 'not even updated_at moved');

  const inPlace = await writeGraphWorkflow({ ...bigger, id: 'wf_full-copy' }, { rejectCollision: true });
  assert.equal(inPlace.id, 'wf_full-copy');
  assert.equal(inPlace.nodes.length, 3);
  assert.equal((await writeGraphWorkflow({ ...GRAPH, name: 'Full copy' })).id, 'wf_full-copy');
  assert.equal((await readWorkflow('wf_full-copy')).nodes.length, 2);
});

const PORTED_META = {
  metaVersion: 2, displayName: 'Rev X', description: 'reviews', color: 'green',
  runnerType: 'producer', order: 42,
  inputs: [{ id: 'plan', type: 'md' }],
  outputs: [{ id: 'review', type: 'md', filename: 'review.md' }],
};
const PORTED_GRAPH = {
  id: 'wf_ports', name: 'Ported', domain: 'general',
  nodes: [
    { id: 'n_task', kind: 'task', x: 0, y: 0, config: {} },
    { id: 'n_a', kind: 'agent', key: 'revX', x: 200, y: 0, config: {} },
    { id: 'n_end', kind: 'end', x: 400, y: 0, config: {} },
  ],
  wires: [
    { id: 'w1', from: { node: 'n_task', port: 'task' }, to: { node: 'n_a', port: 'plan' } },
    { id: 'w2', from: { node: 'n_a', port: 'review' }, to: { node: 'n_end', port: 'result' } },
  ],
};

test('a workflow of a plugin that is switched off does not start, and does again once it is on', async () => {
  const { id } = await writeGraphWorkflow({ ...GRAPH, id: 'wfp_acme_one', name: 'Of a plugin', origin: 'plugin:acme' });
  const lock = (enabled) => writePluginsLock({ acme: { repo: 'https://example.com/plugins.git', subdir: 'acme', pinnedSha: 'a'.repeat(40), version: '0.1.0', enabled } });
  lock(false);
  await assert.rejects(() => assertRunnableWorkflow(id), { code: 'PLUGIN_DISABLED' });
  assert.equal((await listWorkflows()).some((w) => w.id === id), false);
  lock(true);
  assert.equal((await assertRunnableWorkflow(id)).id, id);
});

test('assertRunnableWorkflow refuses a template wired to a port its agent no longer declares', async () => {
  await createAgent({ meta: { ...PORTED_META, key: 'revX' }, markdown: '# body\n\nbody text\n' });
  await writeGraphWorkflow(PORTED_GRAPH);
  assert.equal((await assertRunnableWorkflow('wf_ports')).id, 'wf_ports', 'clean before the edit');
  await updateAgent('revX', {
    meta: { ...PORTED_META, key: 'revX', outputs: [{ id: 'verdictOut', type: 'md', filename: 'review.md' }] },
  });
  await assert.rejects(() => assertRunnableWorkflow('wf_ports'), (e) => {
    assert.equal(e.code, 'INVALID_GRAPH');
    assert.deepEqual(e.issues.map((i) => i.code), ['V5', 'V21']);
    return true;
  });
  assert.equal((await assertRunnableWorkflow('wf_ports', { checkGraph: false })).id, 'wf_ports');
  const reg = loadAgentRegistry();
  await assert.rejects(() => assertRunnableWorkflow('wf_ports', { registry: reg }), (e) => e.code === 'INVALID_GRAPH');
});
