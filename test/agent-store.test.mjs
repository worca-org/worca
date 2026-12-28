import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { useTempHome } from './helpers/temp-home.mjs';
import { createAgent, deleteAgent, userAgentsDir } from '../src/core/agent-store.mjs';
import { writeGraphWorkflow } from '../src/core/workflows.mjs';

useTempHome(after);

const MD = '# Agent: Docs Writer\n\nYou write docs.\n';
const META = {
  metaVersion: 2, displayName: 'Docs Writer', description: 'writes docs', color: 'green',
  runnerType: 'producer', order: 42,
  inputs: [{ id: 'plan', type: 'md' }],
  outputs: [{ id: 'review', type: 'md', filename: 'docs-review.md' }],
};
let docsWriter;
const withDocsWriter = () => (docsWriter ??= createAgent({ meta: META, markdown: MD }));

test('createAgent never takes the name of an agent whose sidecar is damaged: its prompt would be written over', async () => {
  await withDocsWriter();
  const at = (name) => join(userAgentsDir(), name);
  const good = readFileSync(at('docsWriter.meta.json'), 'utf8');
  try {
    for (const damaged of [good.slice(0, -4), JSON.stringify({ ...JSON.parse(good), runnerType: 'producr' })]) {
      writeFileSync(at('docsWriter.meta.json'), damaged);
      await assert.rejects(() => createAgent({ meta: META, markdown: '# another\n' }), { code: 'JSON_UNREADABLE' });
      assert.equal(readFileSync(at('docsWriter.md'), 'utf8'), MD);
      assert.equal(readFileSync(at('docsWriter.meta.json'), 'utf8'), damaged);
    }
  } finally { writeFileSync(at('docsWriter.meta.json'), good); }
});

test('an agent that a workflow or a workspace variant uses cannot be deleted; one that nothing uses can', async () => {
  await withDocsWriter();
  await createAgent({ meta: { ...META, displayName: 'Used Agent' }, markdown: MD });
  await writeGraphWorkflow({
    id: 'wf_uses', name: 'Uses It', domain: 'general',
    nodes: [
      { id: 'n_task', kind: 'task', x: 0, y: 0, config: {} },
      { id: 'n_a', kind: 'agent', key: 'usedAgent', x: 200, y: 0, config: {} },
      { id: 'n_end', kind: 'end', x: 400, y: 0, config: {} },
    ],
    wires: [
      { id: 'w1', from: { node: 'n_task', port: 'task' }, to: { node: 'n_a', port: 'plan' } },
      { id: 'w2', from: { node: 'n_a', port: 'review' }, to: { node: 'n_end', port: 'result' } },
    ],
  });
  await assert.rejects(() => deleteAgent('usedAgent'), { code: 'REFERENCED' });

  await createAgent({ meta: { ...META, displayName: 'Free Agent' }, markdown: MD });
  await writeGraphWorkflow({
    id: 'wf_flowonly', name: 'Flow Only', domain: 'general',
    nodes: [
      { id: 'n_task', kind: 'task', x: 0, y: 0, config: {}, key: 'freeAgent' },
      { id: 'n_end', kind: 'end', x: 400, y: 0, config: {}, key: 'freeAgent' },
    ],
    wires: [],
  });
  assert.deepEqual(await deleteAgent('freeAgent'), { ok: true }, 'a flow-card key is not a reference');

  await createAgent({
    meta: { ...META, displayName: 'Variant Agent', scope: 'workspace-only', workspaceVariantOf: 'docsWriter' },
    markdown: MD,
  });
  await assert.rejects(() => deleteAgent('docsWriter'), { code: 'REFERENCED' });
});
