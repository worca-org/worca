import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, statSync, mkdirSync, rmSync, realpathSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { useTempHome } from './helpers/temp-home.mjs';
import { buildCollisionDb } from './helpers/db-collision.mjs';
import { buildResidueDb } from './helpers/db-residue-v22.mjs';
import { getDb, migrate, SCHEMA_VERSION } from '../src/core/db.mjs';
import { usableBackup } from '../src/core/sqlite.mjs';
import { SEED_TEMPLATES } from '../src/core/graph/seed-templates.mjs';

useTempHome(after);

test('a seed id held by an ARCHIVED row is skipped and audited', () => {
  const warnings = [];
  const realWarn = console.warn;
  console.warn = (msg) => warnings.push(String(msg));
  try { buildCollisionDb(); getDb(); } finally { console.warn = realWarn; }
  const db = getDb();
  const row = db.prepare('SELECT version, archived_at FROM workflows WHERE id = ?').get('wf_quick-fix');
  assert.equal(row.version, 1, 'the archived squatter is untouched');
  assert.ok(row.archived_at);
  assert.ok(warnings.includes('[worca] V24: seed wf_quick-fix skipped: id held by an archived template'),
    `expected the skip audit line, got: ${JSON.stringify(warnings)}`);
  const report = JSON.parse(db.prepare("SELECT data FROM store_meta WHERE key = 'migration:v24'").get().data);
  assert.deepEqual(report.seedsSkipped, ['wf_quick-fix']);
  assert.equal(report.seeded.includes('wf_quick-fix'), false);
  assert.equal(report.seeded.length, 6, 'the other six seeds still land');
});

test('a truncated .pre-v24.bak is re-taken, not trusted', () => {
  const fx = buildResidueDb();
  writeFileSync(`${fx.dbFile}.pre-v24.bak`, '');
  assert.equal(statSync(`${fx.dbFile}.pre-v24.bak`).size, 0);
  getDb();
  const bak = new DatabaseSync(`${fx.dbFile}.pre-v24.bak`, { readOnly: true });
  try {
    assert.equal(bak.prepare('PRAGMA user_version').get().user_version, 23, 'a real pre-break snapshot');
    assert.ok(bak.prepare("SELECT 1 AS n FROM workflows WHERE id = 'wf_simple-plan'").get(), 'with the v1 rows in it');
  } finally { bak.close(); }
});

test('two starts at once: the upgrade goes on with the backup the other start has just written', () => {
  const fx = buildResidueDb();
  const bak = `${fx.dbFile}.pre-v24.bak`;
  rmSync(bak, { recursive: true, force: true });
  const db = new DatabaseSync(fx.dbFile);
  const exec = db.exec.bind(db);
  db.exec = (sql) => { if (sql.startsWith('VACUUM INTO')) exec(sql); exec(sql); };
  try {
    migrate(db);
    assert.equal(db.prepare('PRAGMA user_version').get().user_version, SCHEMA_VERSION);
    assert.ok(usableBackup(bak));
  } finally { db.close(); }
});

test('no usable backup, no break: V24 refuses to run and leaves the v23 DB untouched', () => {
  const fx = buildResidueDb();
  const bak = `${fx.dbFile}.pre-v24.bak`;
  rmSync(bak, { recursive: true, force: true });
  mkdirSync(bak, { recursive: true });
  const realDbFile = realpathSync(fx.dbFile);
  let thrown = null;
  try { getDb(); } catch (err) { thrown = err; }
  assert.ok(thrown, 'migrate must THROW when the pre-v24 snapshot cannot be taken');
  assert.ok(thrown.message.startsWith(`worca cannot take the pre-v24 database backup at ${realDbFile}.pre-v24.bak: `),
    `unexpected message: ${thrown.message}`);
  assert.ok(thrown.message.endsWith('. The v2 upgrade rewrites saved pipelines, so it refuses to run '
    + `without one. Free disk space or make ${dirname(realDbFile)} writable and start worca again.`),
  `unexpected message tail: ${thrown.message}`);
  assert.match(thrown.message, /unable to open database/, 'the sqlite cause is quoted for the user');
  assert.ok(thrown.cause instanceof Error, 'the original sqlite error rides as `cause`');
  const db = new DatabaseSync(fx.dbFile, { readOnly: true });
  try {
    assert.equal(db.prepare('PRAGMA user_version').get().user_version, 23, 'user_version stays 23');
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM workflows WHERE archived_at IS NOT NULL').get().n, 0,
      'no v1 row may be archived without a backup');
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM workflows').get().n, fx.v1Ids.length,
      'and no seed was inserted');
    for (const t of SEED_TEMPLATES) {
      assert.equal(db.prepare('SELECT 1 AS n FROM workflows WHERE id = ?').get(t.id), undefined,
        `${t.id} must not exist yet`);
    }
    assert.equal(db.prepare("SELECT 1 AS n FROM store_meta WHERE key = 'migration:v24'").get(), undefined,
      'the break was never recorded');
  } finally { db.close(); }
});
