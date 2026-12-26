import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { migrate } from '../src/core/db.mjs';
import { useTempHome } from './helpers/temp-home.mjs';
import { assertRunnableWorkflow } from '../src/core/workflows.mjs';
import * as presentationModule from '../src/core/graph/presentation-workflow.mjs';
import { checkRows } from './helpers/rows.mjs';

const rowFor = (db, id) => db.prepare('SELECT * FROM workflows WHERE id = ?').get(id);
const freshMigrated = () => { const db = new DatabaseSync(':memory:'); migrate(db); return db; };

useTempHome(after);

test('INSERT OR IGNORE: an archived row or a user\'s own live row holding the id is never resurrected or rewritten', async () => {
  await checkRows([
    { name: 'INSERT OR IGNORE: an archived row keeps the id and is not resurrected', run: () => {
      const db = freshMigrated();
      try {
        db.prepare('DELETE FROM workflows WHERE id = ?').run('wf_presentation');
        db.prepare(`INSERT INTO workflows (id, name, version, domain, origin, steps, feedbacks, graph, created_at, updated_at, archived_at)
          VALUES ('wf_presentation', 'Mine', 2, 'coding', NULL, '[]', '[]', '{"nodes":[],"wires":[]}', 't', 't', 't')`).run();
        db.exec('PRAGMA user_version = 29');
        migrate(db);
        const row = rowFor(db, 'wf_presentation');
        assert.equal(row.archived_at, 't', 'archived row not resurrected');
        assert.equal(row.name, 'Mine');
      } finally { db.close(); }
    } },
    { name: 'INSERT OR IGNORE: a user\'s own live row with the id is left byte-identical', run: () => {
      const db = freshMigrated();
      try {
        db.prepare('DELETE FROM workflows WHERE id = ?').run('wf_presentation');
        db.prepare(`INSERT INTO workflows (id, name, version, domain, origin, steps, feedbacks, graph, created_at, updated_at, archived_at)
          VALUES ('wf_presentation', 'My Deck', 2, 'presentation', NULL, '[]', '[]', '{"nodes":[],"wires":[]}', 't', 't', NULL)`).run();
        db.exec('PRAGMA user_version = 29');
        migrate(db);
        const row = rowFor(db, 'wf_presentation');
        assert.equal(row.name, 'My Deck');
        assert.equal(row.graph, '{"nodes":[],"wires":[]}');
      } finally { db.close(); }
    } },
  ]);
});

const RETIRED_WIRES = [
  { id: 'w16', from: { node: 'n_review', port: 'pass' }, to: { node: 'n_export', port: 'await' } },
];

test('refresh rewires an older shipped seed WITHOUT discarding node defaults or canvas', () => {
  const { GRAPH_PRESENTATION_WORKFLOW, PRESENTATION_SHIPPED_FINGERPRINTS } = presentationModule;
  const [v1fp] = PRESENTATION_SHIPPED_FINGERPRINTS;
  const [nodeIds, wireIds] = v1fp.split('|').map((s) => new Set(s.split(',')));
  const t = GRAPH_PRESENTATION_WORKFLOW;
  const allWires = [...t.wires, ...RETIRED_WIRES.filter((w) => !t.wires.some((c) => c.id === w.id))];

  const db = freshMigrated();
  const nodes = t.nodes.filter((n) => nodeIds.has(n.id)).map((n) => (n.id === 'n_build'
    ? { ...n, config: { ...(n.config || {}), model: 'opus-pinned', askQuestions: false } } : n));
  const wires = allWires.filter((w) => wireIds.has(w.id));
  db.prepare('UPDATE workflows SET graph = ? WHERE id = ?')
    .run(JSON.stringify({ nodes, wires, canvas: { x: 40, y: 12, scale: 0.8 } }), t.id);
  db.exec('PRAGMA user_version = 41');

  migrate(db);

  const graph = JSON.parse(rowFor(db, t.id).graph);
  assert.equal(graph.nodes.length, t.nodes.length, 'rewired to the current shipped shape');
  assert.ok(graph.nodes.some((n) => n.id === 'n_export'), 'the new node arrived');
  const build = graph.nodes.find((n) => n.id === 'n_build');
  assert.equal(build.config.model, 'opus-pinned', "the user's model pin survived the refresh");
  assert.equal(build.config.askQuestions, false, 'and so did their askQuestions default');
  assert.deepEqual(graph.canvas, { x: 40, y: 12, scale: 0.8 }, 'and the saved viewport');
  assertRunnableWorkflow({ id: t.id, version: 2, nodes: graph.nodes, wires: graph.wires });
  db.close();
});
