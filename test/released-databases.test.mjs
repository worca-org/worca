import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { useTempHome } from './helpers/temp-home.mjs';
import { checkRows } from './helpers/rows.mjs';
import { RELEASES, all, changes, columns, content, emptyHome, releasedDatabase, reopen, tables, twoRowsInEveryTable } from './helpers/released-database.mjs';
import { getDb, dbPath, SCHEMA_VERSION } from '../src/core/db.mjs';
import { listAllPipelines, readPipelineByKey } from '../src/core/artifacts.mjs';

useTempHome(after);

const version = (db) => db.prepare('PRAGMA user_version').get().user_version;
const shape = (db) => [...all(db, "SELECT name FROM sqlite_master WHERE type = 'index' AND sql IS NOT NULL").map((r) => r.name),
  ...tables(db).flatMap((t) => columns(db, t).map((c) => `${t}.${c.name}`))];
const changedOrLost = (before, db) => changes(before, db).filter((line) => !line.startsWith('new '));

async function readsItsRuns() {
  const ids = [...await listAllPipelines(), ...await listAllPipelines({ archived: true })].map((p) => p.id);
  assert.deepEqual(ids, ['pipelines-id-1', 'pipelines-id-2']);
  for (const i of [1, 2]) assert.equal((await readPipelineByKey(`pipelines-project_key-${i}`, ids[i - 1])).state.title, `pipelines-title-${i}`);
}

test('a database of every released version, and of one newer than this, opens with every row it had', async () => {
  releasedDatabase(RELEASES.at(-1), () => {});
  const newest = shape(getDb());
  emptyHome();
  const fresh = shape(getDb());
  assert.deepEqual(newest.filter((name) => !fresh.includes(name)), [], 'in the newest release, missing in a new database');
  const aheadOfThisBuild = (db) => {
    db.exec(`ALTER TABLE pipelines ADD COLUMN newer TEXT; CREATE TABLE newer (id TEXT PRIMARY KEY); PRAGMA user_version = ${SCHEMA_VERSION + 1}`);
    twoRowsInEveryTable(db);
  };
  await checkRows([...RELEASES.map((release) => ({ name: release, release, fill: twoRowsInEveryTable, opensAs: SCHEMA_VERSION })),
    { name: 'a newer version, after going back to this one', release: RELEASES.at(-1), fill: aheadOfThisBuild, opensAs: SCHEMA_VERSION + 1 },
  ].map(({ name, release, fill, opensAs }) => ({ name, run: async () => {
    const before = releasedDatabase(release, fill);
    const db = getDb();
    assert.equal(version(db), opensAs);
    const has = new Set(shape(db));
    assert.deepEqual(fresh.filter((n) => !has.has(n)), [], 'missing in the opened database');
    const onPurpose = release === '1.2.0' ? [1, 2].map((i) => `project_config project_config-project_key-${i} active_workflow_id: wf_auto`) : [];
    assert.deepEqual(changedOrLost(before, db), onPurpose);
    await readsItsRuns();
    const opened = content(getDb());
    assert.deepEqual(content(reopen()), opened, 'a second start changes something');
  } })));
});

test('an upgrade that fails half-way leaves the database as it was, and the next start finishes it', async (t) => {
  const exec = DatabaseSync.prototype.exec;
  const lastStep = (sql) => sql === `PRAGMA user_version = ${SCHEMA_VERSION}`;
  await checkRows([
    { name: 'a step throws', reason: /step failed/, fault(sql) { if (lastStep(sql)) throw new Error('step failed'); return exec.call(this, sql); } },
    { name: 'the disk is full', reason: /full/, fault(sql) {
      if (sql === 'BEGIN IMMEDIATE') exec.call(this, `PRAGMA max_page_count = ${this.prepare('PRAGMA page_count').get().page_count + 2}`);
      return exec.call(this, sql);
    } },
  ].map(({ name, fault, reason }) => ({ name, run: () => {
    const before = releasedDatabase('1.2.0', twoRowsInEveryTable);
    const mock = t.mock.method(DatabaseSync.prototype, 'exec', fault);
    try { assert.throws(getDb, reason); } finally { mock.mock.restore(); }
    const plain = new DatabaseSync(dbPath());
    try { assert.deepEqual([version(plain), content(plain)], [27, before]); } finally { plain.close(); }
    assert.equal(version(getDb()), SCHEMA_VERSION);
    assert.deepEqual(changedOrLost(before, getDb()).filter((line) => !line.startsWith('project_config')), []);
  } })));
});
