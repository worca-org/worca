// The Build a plan seed (wf_build_plan, plan 03 C8, README S15): an ordinary seeded row. INSERT OR IGNORE once, at
// v113; the refresh on every later bump touches only a shape worca itself shipped. A person's edit, a deletion and a
// person's own row holding the id all stand.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { migrate, SCHEMA_VERSION } from '../src/core/db.mjs';
import { checkRows } from './helpers/rows.mjs';
import {
  GRAPH_BUILD_PLAN_WORKFLOW as CUR, BUILD_PLAN_WORKFLOW_ID as ID, buildPlanGraphFingerprint,
} from '../src/core/graph/build-plan-workflow.mjs';

const rowFor = (db) => db.prepare('SELECT * FROM workflows WHERE id = ?').get(ID);
const graphOf = (db) => JSON.parse(rowFor(db).graph);
const freshMigrated = () => { const db = new DatabaseSync(':memory:'); migrate(db); return db; };
// Every stamp a later bump can find an install at: the seed's own rung's predecessor (the bump that seeds) and every
// version from the seed's own rung up to the one before the current (the bumps that only refresh).
const LATER_STAMPS = Array.from({ length: SCHEMA_VERSION - 112 }, (_, i) => 112 + i);

test('a fresh DB has wf_build_plan named Build a plan', () => {
  const db = freshMigrated();
  try {
    const row = rowFor(db);
    assert.ok(row, 'seeded on a fresh DB');
    assert.equal(row.name, 'Build a plan');
    assert.equal(row.domain, 'coding');
    assert.equal(row.version, 2);
    assert.equal(row.origin, null, 'a worca seed, not a plugin row');
    assert.equal(row.archived_at, null);
    assert.equal(buildPlanGraphFingerprint(graphOf(db)), buildPlanGraphFingerprint(CUR));
    assert.deepEqual(graphOf(db).nodes.find((n) => n.kind === 'task').config, { planStoreSeed: true });
  } finally { db.close(); }
});

test('a person\'s edit is kept on the next bump', async () => {
  await checkRows(LATER_STAMPS.flatMap((stamped) => [
    { name: `stamped ${stamped}: a re-wired seed (a shape worca never shipped) is left as it is`, run: () => {
      const db = freshMigrated();
      try {
        const edited = { nodes: CUR.nodes, wires: CUR.wires.filter((w) => w.id !== 'w2') };
        db.prepare('UPDATE workflows SET graph = ? WHERE id = ?').run(JSON.stringify(edited), ID);
        db.exec(`PRAGMA user_version = ${stamped}`);
        migrate(db);
        assert.deepEqual(graphOf(db), edited);
      } finally { db.close(); }
    } },
    { name: `stamped ${stamped}: a model pin and a viewport on the current shape are kept`, run: () => {
      const db = freshMigrated();
      try {
        const nodes = CUR.nodes.map((n) => (n.id === 'n_impl' ? { ...n, config: { ...n.config, model: 'opus-pinned' } } : n));
        const stored = { nodes, wires: CUR.wires, canvas: { x: 10, y: 20, scale: 0.7 } };
        db.prepare('UPDATE workflows SET graph = ?, name = ? WHERE id = ?').run(JSON.stringify(stored), 'My build', ID);
        db.exec(`PRAGMA user_version = ${stamped}`);
        migrate(db);
        assert.deepEqual(graphOf(db), stored);
        assert.equal(rowFor(db).name, 'My build');
      } finally { db.close(); }
    } },
  ]));
});

test('a deleted row is not seeded again', async () => {
  // Stamped at the seed's own rung or later, a bump must not re-run the INSERT (deleteWorkflow really DELETEs).
  await checkRows(Array.from({ length: SCHEMA_VERSION - 112 }, (_, i) => 113 + i).map((stamped) => ({
    name: `stamped ${stamped}: the deletion stands`, run: () => {
      const db = freshMigrated();
      try {
        db.prepare('DELETE FROM workflows WHERE id = ?').run(ID);
        db.exec(`PRAGMA user_version = ${stamped}`);
        migrate(db);
        assert.equal(rowFor(db), undefined);
      } finally { db.close(); }
    },
  })));
});

test('a person\'s own row with that id wins', async () => {
  const holding = (archivedAt) => {
    const db = freshMigrated();
    db.prepare('DELETE FROM workflows WHERE id = ?').run(ID);
    db.prepare(`INSERT INTO workflows (id, name, version, domain, origin, steps, feedbacks, graph, created_at, updated_at, archived_at)
      VALUES (?, 'Mine', 2, 'coding', NULL, '[]', '[]', '{"nodes":[],"wires":[]}', 't', 't', ?)`).run(ID, archivedAt);
    db.exec('PRAGMA user_version = 112');
    migrate(db);
    return db;
  };
  await checkRows([
    { name: 'a live row of the person\'s own is left byte-identical', run: () => {
      const db = holding(null);
      try {
        const row = rowFor(db);
        assert.equal(row.name, 'Mine');
        assert.equal(row.graph, '{"nodes":[],"wires":[]}');
        assert.equal(row.archived_at, null);
      } finally { db.close(); }
    } },
    { name: 'an archived row keeps the id and is not resurrected', run: () => {
      const db = holding('t');
      try {
        const row = rowFor(db);
        assert.equal(row.name, 'Mine');
        assert.equal(row.archived_at, 't');
        assert.equal(row.graph, '{"nodes":[],"wires":[]}');
      } finally { db.close(); }
    } },
  ]);
});
