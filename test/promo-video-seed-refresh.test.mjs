// test/promo-video-seed-refresh.test.mjs
// An install that seeded the v1 Promo video shape gets the current one on the next schema bump, keeping its model pins;
// a user-edited, archived or plugin row is never touched.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { migrate, SCHEMA_VERSION } from '../src/core/db.mjs';
import { validateGraph } from '../src/shared/graph/validate.mjs';
import { realPortsFn } from './helpers/graph-ports.mjs';
import { GRAPH_PROMO_VIDEO_WORKFLOW as CUR, PROMO_VIDEO_SHIPPED_FINGERPRINTS as SHIPPED } from '../src/core/graph/promo-video-workflow.mjs';
import { presentationGraphFingerprint as fp } from '../src/core/graph/presentation-workflow.mjs';

const graphOf = (db) => JSON.parse(db.prepare("SELECT graph FROM workflows WHERE id='wf_promo_video'").get().graph);
function shapeOf(print) {
  const [n, w] = print.split('|');
  const nodes = new Set(n.split(',')); const wires = new Set(w.split(','));
  const shape = { nodes: CUR.nodes.filter((x) => nodes.has(x.id)), wires: CUR.wires.filter((x) => wires.has(x.id)) };
  assert.equal(fp(shape), print, 'the reconstruction matches its own fingerprint');
  return shape;
}

test('the current shape is not listed as a prior one', () => {
  assert.ok(!SHIPPED.includes(fp(CUR)));
});

test('every shipped shape is refreshed to the current, valid shape; a model pin survives', () => {
  for (const print of SHIPPED) {
    const db = new DatabaseSync(':memory:');
    migrate(db);
    const old = shapeOf(print);
    old.nodes = old.nodes.map((x) => (x.id === 'n_write' ? { ...x, config: { ...x.config, model: 'claude-sonnet-5-5' } } : x));
    db.prepare("UPDATE workflows SET graph=? WHERE id='wf_promo_video'").run(JSON.stringify(old));
    db.exec(`PRAGMA user_version = ${SCHEMA_VERSION - 1}`);
    migrate(db);
    const g = graphOf(db);
    assert.equal(fp(g), fp(CUR));
    assert.equal(g.nodes.find((x) => x.id === 'n_write').config.model, 'claude-sonnet-5-5');
    assert.equal(validateGraph({ ...CUR, nodes: g.nodes, wires: g.wires }, realPortsFn()).errors.length, 0);
    db.close();
  }
});

test('a user-edited row is left exactly as it is', () => {
  const db = new DatabaseSync(':memory:');
  migrate(db);
  const old = shapeOf(SHIPPED[0]);
  const edited = { ...old, wires: old.wires.filter((w) => w.id !== 'w13') };
  db.prepare("UPDATE workflows SET graph=? WHERE id='wf_promo_video'").run(JSON.stringify(edited));
  db.exec(`PRAGMA user_version = ${SCHEMA_VERSION - 1}`);
  migrate(db);
  assert.equal(fp(graphOf(db)), fp(edited));
  db.close();
});

test('an archived row and a plugin row keep their v1 shape', () => {
  for (const [col, val] of [['archived_at', '2026-12-01T00:00:00.000Z'], ['origin', 'plugin:acme']]) {
    const db = new DatabaseSync(':memory:');
    migrate(db);
    const old = shapeOf(SHIPPED[0]);
    db.prepare(`UPDATE workflows SET graph=?, ${col}=? WHERE id='wf_promo_video'`).run(JSON.stringify(old), val);
    db.exec(`PRAGMA user_version = ${SCHEMA_VERSION - 1}`);
    migrate(db);
    assert.equal(fp(graphOf(db)), SHIPPED[0], col);
    db.close();
  }
});

test('the schema moved past the version that shipped v1 (119), so the refresh runs', () => {
  assert.ok(SCHEMA_VERSION >= 120, String(SCHEMA_VERSION));
});
