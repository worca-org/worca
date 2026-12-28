import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { migrate, SCHEMA_VERSION } from '../src/core/db.mjs';
import { SHIPPED_SEEDS } from '../src/core/graph/shipped-seeds.mjs';
import { PAST_TESTS_WORKFLOW_ID } from '../src/core/graph/past-tests-workflow.mjs';
import { checkRows } from './helpers/rows.mjs';

const plain = (value) => JSON.parse(JSON.stringify(value));
const rowOf = (id) => { const row = db.prepare('SELECT * FROM workflows WHERE id = ?').get(id); return row ? { ...row } : null; };
const update = () => { db.exec(`PRAGMA user_version = ${SCHEMA_VERSION - 1}`); migrate(db); };

const db = new DatabaseSync(':memory:');
migrate(db);
after(() => db.close());

function asInstalled(graph) {
  for (const from of ['workflows WHERE id', 'config_workflow_wires WHERE workflow_id']) db.prepare(`DELETE FROM ${from} = ?`).run(graph.id);
  db.prepare(`INSERT INTO workflows (id, name, version, domain, origin, steps, feedbacks, graph, created_at, updated_at, archived_at)
    VALUES (?, ?, 2, ?, NULL, '[]', '[]', ?, ?, ?, NULL)`).run(graph.id, graph.name, graph.domain, JSON.stringify({ nodes: graph.nodes, wires: graph.wires }), graph.createdAt, graph.updatedAt);
}

function olderShape(graph, fingerprint) {
  const [nodes, wires] = fingerprint.split('|').map((ids) => ids.split(','));
  return plain({
    nodes: nodes.map((id) => ({ ...(graph.nodes.find((n) => n.id === id) ?? { id, kind: 'agent', key: 'reviewer', config: {} }), x: 1, y: 1 })),
    wires: wires.map((id) => graph.wires.find((w) => w.id === id) ?? { id, from: { node: nodes[0], port: 'a' }, to: { node: nodes[1], port: 'b' } }),
  });
}

function rewired(graph) {
  const copy = plain({ nodes: graph.nodes, wires: graph.wires });
  copy.wires[0].id = 'w_mine';
  return copy;
}

const DELETED = 'deleted: stays deleted';
const WAYS = {
  'rewired by the person: left as it is': (graph) => db.prepare('UPDATE workflows SET graph = ? WHERE id = ?').run(JSON.stringify(rewired(graph)), graph.id),
  [DELETED]: (graph) => db.prepare('DELETE FROM workflows WHERE id = ?').run(graph.id),
  'archived: stays archived': (graph, older) => db.prepare('UPDATE workflows SET archived_at = ?, graph = ? WHERE id = ?')
    .run('2026-12-01T00:00:00Z', JSON.stringify(older ?? rewired(graph)), graph.id),
};
// Why: The last schema step brings this workflow, so no home from before that step can have deleted it.
const waysFor = ({ id }) => Object.entries(WAYS).filter(([name]) => name !== DELETED || id !== PAST_TESTS_WORKFLOW_ID);

test("an update brings every shipped workflow up to date and leaves the person's own changes alone", async () => {
  assert.deepEqual(SHIPPED_SEEDS.filter(({ graph }) => !rowOf(graph.id)), [], 'a new home has them all');
  await checkRows(SHIPPED_SEEDS.flatMap(({ graph, fingerprints }) => [
    ...fingerprints.map((fingerprint, i) => ({ name: `${graph.id}, older shape ${i + 1}, never touched: replaced`, run: () => {
      asInstalled(graph);
      const older = olderShape(graph, fingerprint);
      const agent = older.nodes.find((n) => n.kind === 'agent' && graph.nodes.some((m) => m.id === n.id));
      agent.config = { ...agent.config, model: 'my-model' };
      db.prepare('UPDATE workflows SET graph = ? WHERE id = ?').run(JSON.stringify(older), graph.id);
      db.prepare('INSERT INTO config_workflow_wires (project_key, workflow_id, wire_id, max_cycles) VALUES (?, ?, ?, ?)').run('shop-12345678', graph.id, 'w4', 5);
      update();
      const wanted = plain({ nodes: graph.nodes, wires: graph.wires });
      const picked = wanted.nodes.find((n) => n.id === agent.id);
      picked.config = { ...picked.config, model: 'my-model' };
      assert.deepEqual(JSON.parse(rowOf(graph.id).graph), wanted);
      assert.equal(db.prepare('SELECT max_cycles FROM config_workflow_wires WHERE workflow_id = ?').get(graph.id).max_cycles, 5);
      const updated = rowOf(graph.id);
      update();
      assert.deepEqual(rowOf(graph.id), updated, 'a second time changes nothing');
    } })),
    ...waysFor(graph).map(([name, change]) => ({ name: `${graph.id}, ${name}`, run: () => {
      asInstalled(graph);
      change(graph, fingerprints[0] && olderShape(graph, fingerprints[0]));
      const before = rowOf(graph.id);
      for (let time = 1; time <= 2; time += 1) {
        update();
        assert.deepEqual(rowOf(graph.id), before, `time ${time}`);
      }
    } })),
  ]));
});
