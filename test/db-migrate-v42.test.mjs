import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { migrate, SCHEMA_VERSION } from '../src/core/db.mjs';
import { checkRows } from './helpers/rows.mjs';

const KINDS = [
  ['deck', 'deck/deck.html'],
  ['deck', 'deck/deck-b.html'],
  ['deck', 'deck/deck.standalone.html'],
  ['deck', 'deck/deck.pdf'],
  ['deck', 'deck/deck-stage.js'],
  ['deck', 'deck/deck-enhance.js'],
  ['deck', 'deck/proof.html'],
  ['deck', 'deck/poppins-latin-400-normal.woff2'],
  ['deck-shot', 'shots/s01.png'],
  ['deck-manifest', 'deck-manifest.md'],
];

function seeded() {
  const db = new DatabaseSync(':memory:');
  migrate(db);
  db.prepare("INSERT INTO pipelines (id, project_key) VALUES ('p1', 'proj-0cea65fb')").run();
  const ins = db.prepare('INSERT INTO artifacts (pipeline_id, kind, rel_path) VALUES (?, ?, ?)');
  for (const [kind, rel] of KINDS) ins.run('p1', kind, rel);
  db.exec('PRAGMA user_version = 41');
  return db;
}
const kindOf = (db, rel) => db.prepare('SELECT kind FROM artifacts WHERE pipeline_id = ? AND rel_path = ?').get('p1', rel)?.kind;

test('the ladder re-kinds deck subresources, leaves deliverables alone, and re-runs idempotently', async () => {
  assert.ok(SCHEMA_VERSION >= 42);
  const db = seeded();
  try {
    await checkRows([
      { name: 'the ladder re-kinds deck subresources and leaves the deliverables alone', run: () => {
        migrate(db);

        for (const rel of ['deck/deck.html', 'deck/deck-b.html', 'deck/deck.standalone.html', 'deck/deck.pdf']) {
          assert.equal(kindOf(db, rel), 'deck', rel);
        }
        for (const rel of ['deck/deck-stage.js', 'deck/deck-enhance.js', 'deck/proof.html', 'deck/poppins-latin-400-normal.woff2']) {
          assert.equal(kindOf(db, rel), 'deck-asset', rel);
        }
        assert.equal(kindOf(db, 'shots/s01.png'), 'deck-shot');
        assert.equal(kindOf(db, 'deck-manifest.md'), 'deck-manifest');
        assert.equal(db.prepare('SELECT count(*) n FROM artifacts').get().n, KINDS.length, 'no row is dropped');
      } },
      { name: 're-running the step is idempotent, even against an existing deck-asset row', run: () => {
        db.prepare("INSERT INTO artifacts (pipeline_id, kind, rel_path) VALUES ('p1', 'deck', 'deck/deck-stage.js')").run();
        db.exec('PRAGMA user_version = 41');
        migrate(db);
        assert.equal(kindOf(db, 'deck/deck-stage.js'), 'deck-asset');
        db.exec('PRAGMA user_version = 41');
        migrate(db);
        assert.equal(kindOf(db, 'deck/deck-stage.js'), 'deck-asset');
        assert.equal(db.prepare("SELECT count(*) n FROM artifacts WHERE rel_path = 'deck/deck-stage.js'").get().n, 1);
      } },
    ]);
  } finally { db.close(); }
});

function v29Install() {
  const db = new DatabaseSync(':memory:');
  migrate(db);
  db.exec(`
    PRAGMA foreign_keys=OFF;
    DROP TABLE artifacts;
    CREATE TABLE artifacts (
      pipeline_id TEXT NOT NULL,
      kind        TEXT NOT NULL,
      rel_path    TEXT NOT NULL,
      PRIMARY KEY (pipeline_id, kind, rel_path),
      FOREIGN KEY (pipeline_id) REFERENCES pipelines (id) ON DELETE CASCADE
    );
    PRAGMA user_version = 29;
  `);
  return db;
}

test('a v29 install with the narrow artifacts table gains the attribution columns and the seven-column INSERT runs', async () => {
  const db = v29Install();
  try {
    await checkRows([
      { name: 'a v29 install gains the artifacts attribution columns on the way to 32', run: () => {
        assert.deepEqual(db.prepare('PRAGMA table_info(artifacts)').all().map((c) => c.name),
          ['pipeline_id', 'kind', 'rel_path'], 'the fixture really is the narrow pre-attribution shape');

        migrate(db);

        assert.equal(db.prepare('PRAGMA user_version').get().user_version, SCHEMA_VERSION);
        const cols = db.prepare('PRAGMA table_info(artifacts)').all().map((c) => c.name);
        for (const need of ['step_key', 'node_id', 'cycle', 'created_at']) {
          assert.ok(cols.includes(need), `artifacts.${need} is missing after 29 -> ${SCHEMA_VERSION}`);
        }
      } },
      { name: 'and the attributed INSERT recordArtifact uses actually runs after that upgrade', run: () => {
        db.prepare("INSERT INTO pipelines (id, project_key) VALUES ('p9', 'proj-0cea65fb')").run();
        db.prepare(`INSERT INTO artifacts (pipeline_id, kind, rel_path, step_key, node_id, cycle, created_at)
                    VALUES ('p9', 'deck-shot', 'shots/s01.png', 'x:n_audit:1', 'n_audit', 1, 't')`).run();
        const row = db.prepare("SELECT step_key, node_id, cycle FROM artifacts WHERE pipeline_id = 'p9'").get();
        assert.deepEqual({ ...row }, { step_key: 'x:n_audit:1', node_id: 'n_audit', cycle: 1 });
      } },
    ]);
  } finally { db.close(); }
});

test('a DB missing a workflows column still gets wf_presentation seeded', () => {
  const db = new DatabaseSync(':memory:');
  migrate(db);
  db.prepare('DELETE FROM workflows WHERE id = ?').run('wf_presentation');
  db.exec(`
    PRAGMA foreign_keys=OFF;
    CREATE TABLE workflows_narrow AS
      SELECT id, name, version, domain, origin, steps, feedbacks, graph, created_at, updated_at FROM workflows;
    DROP TABLE workflows;
    ALTER TABLE workflows_narrow RENAME TO workflows;
    PRAGMA user_version = 29;
  `);
  assert.ok(!db.prepare('PRAGMA table_info(workflows)').all().map((c) => c.name).includes('archived_at'),
    'the fixture really is missing the column');

  migrate(db);

  assert.ok(db.prepare('PRAGMA table_info(workflows)').all().map((c) => c.name).includes('archived_at'),
    'the gap was repaired');
  assert.ok(db.prepare("SELECT id FROM workflows WHERE id = 'wf_presentation'").get(),
    'and the seed ran, because the repair happened before the step that needs it');
  db.close();
});
