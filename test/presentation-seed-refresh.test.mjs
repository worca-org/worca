import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { migrate } from '../src/core/db.mjs';
import { validateGraph } from '../src/shared/graph/validate.mjs';
import { realPortsFn } from './helpers/graph-ports.mjs';
import { checkRows } from './helpers/rows.mjs';
import {
  GRAPH_PRESENTATION_WORKFLOW as CUR,
  presentationGraphFingerprint,
  PRESENTATION_SHIPPED_FINGERPRINTS,
} from '../src/core/graph/presentation-workflow.mjs';

const graphOf = (db) => JSON.parse(db.prepare("SELECT graph FROM workflows WHERE id='wf_presentation'").get().graph);

const RETIRED_WIRES = [
  { id: 'w16', from: { node: 'n_review', port: 'pass' }, to: { node: 'n_export', port: 'await' } },
];

const REPOINTED_WITHOUT_AUDIO = [
  { id: 'w22', from: { node: 'n_review', port: 'pass' }, to: { node: 'n_bundle', port: 'await' } },
];

function reconstructShape(fp) {
  const [nodesPart, wiresPart] = fp.split('|');
  const keptNodes = new Set(nodesPart.split(','));
  const keptWires = new Set(wiresPart.split(','));
  const repointed = keptNodes.has('n_audio') ? [] : REPOINTED_WITHOUT_AUDIO;
  const allWires = [
    ...CUR.wires.filter((w) => !repointed.some((r) => r.id === w.id)),
    ...repointed,
    ...RETIRED_WIRES.filter((w) => !CUR.wires.some((c) => c.id === w.id)),
  ];
  const shape = {
    nodes: CUR.nodes.filter((n) => keptNodes.has(n.id)),
    wires: allWires.filter((w) => keptWires.has(w.id)),
  };
  assert.equal(presentationGraphFingerprint(shape), fp, 'reconstructed the shipped shape named by the fingerprint');
  return shape;
}

function dbHoldingShape(fp) {
  const db = new DatabaseSync(':memory:');
  migrate(db);
  const old = reconstructShape(fp);
  db.prepare("UPDATE workflows SET graph=? WHERE id='wf_presentation'").run(JSON.stringify(old));
  return db;
}

test('the current shape is not listed as a prior one, or every open would rewrite', () => {
  assert.ok(!PRESENTATION_SHIPPED_FINGERPRINTS.includes(presentationGraphFingerprint(CUR)));
});

const SHIPPED = PRESENTATION_SHIPPED_FINGERPRINTS.map((fp, i) => ({ fp, label: `v${i + 1}` }));

test('every shipped shape but the last is invalid against the current sidecars (V9); the last is non-breaking', async () => {
  await checkRows(SHIPPED.map(({ fp, label }) => ({ name: `the ${label} shipped shape really is invalid against the current sidecars (V9)`, run: () => {
    const db = dbHoldingShape(fp);
    const stored = graphOf(db);
    const { errors } = validateGraph({ ...CUR, nodes: stored.nodes, wires: stored.wires }, realPortsFn());
    if (fp === PRESENTATION_SHIPPED_FINGERPRINTS[PRESENTATION_SHIPPED_FINGERPRINTS.length - 1]) {
      assert.ok(true);
      db.close();
      return;
    }
    assert.ok(errors.length > 0, `${label}: a stale seed must be detectably broken, or this test proves nothing`);
    assert.ok(errors.some((e) => String(e.code || e) === 'V9' || /unwired/i.test(JSON.stringify(e))),
      `${label}: expected a V9 unwired-input error, got ${JSON.stringify(errors)}`);
    db.close();
  } })));
});

test('every shipped shape is refreshed to the current, valid shape from every stamped version (29,30,31,35,36,37)', async () => {
  const rows = [];
  for (const { fp, label } of SHIPPED) {
    rows.push({ name: `re-running the ladder refreshes a stale ${label} seed to the current shape`, run: () => {
      const db = dbHoldingShape(fp);
      db.prepare('PRAGMA user_version = 30').run();
      migrate(db);

      const stored = graphOf(db);
      assert.equal(presentationGraphFingerprint(stored), presentationGraphFingerprint(CUR), `${label} @ ladder re-run (stamp 30): refreshed to current`);
      const { errors, warnings } = validateGraph({ ...CUR, nodes: stored.nodes, wires: stored.wires }, realPortsFn());
      assert.deepEqual(errors, [], `${label} @ ladder re-run (stamp 30): ${JSON.stringify(errors)}`);
      assert.deepEqual(warnings, [], `${label} @ ladder re-run (stamp 30): ${JSON.stringify(warnings)}`);
      db.close();
    } });
    for (const stamped of [29, 30, 31, 35, 36, 37]) {
      rows.push({ name: `a DB stamped ${stamped} holding the ${label} shape is refreshed to the current one`, run: () => {
        const db = dbHoldingShape(fp);
        db.exec(`PRAGMA user_version = ${stamped}`);
        migrate(db);
        const after = graphOf(db);
        assert.equal(presentationGraphFingerprint(after), presentationGraphFingerprint({ nodes: CUR.nodes, wires: CUR.wires }),
          `${label} @ stamp ${stamped}: stamped ${stamped} kept a stale ${label} graph`);
        assert.ok(after.nodes.some((n) => n.id === 'n_export'), `${label} @ stamp ${stamped}: the export node arrived`);
        const { errors, warnings } = validateGraph({ ...CUR, nodes: after.nodes, wires: after.wires }, realPortsFn());
        assert.deepEqual(errors, [], `${label} @ stamp ${stamped}: ${JSON.stringify(errors)}`);
        assert.deepEqual(warnings, [], `${label} @ stamp ${stamped}: ${JSON.stringify(warnings)}`);
        db.close();
      } });
    }
  }
  await checkRows(rows);
});

test('a user-edited workflow of any shipped shape is never clobbered by the refresh', async () => {
  await checkRows(SHIPPED.map(({ fp, label }) => ({ name: `a user-edited ${label} workflow is never clobbered by the refresh`, run: () => {
    const db = dbHoldingShape(fp);
    const edited = graphOf(db);
    edited.nodes.push({ id: 'n_mine', kind: 'agent', key: 'deckAudit', x: 1, y: 1, config: {} });
    db.prepare("UPDATE workflows SET graph=? WHERE id='wf_presentation'").run(JSON.stringify(edited));
    db.prepare('PRAGMA user_version = 30').run();
    migrate(db);

    const after = graphOf(db);
    assert.ok(after.nodes.some((n) => n.id === 'n_mine'), `${label}: the user edit survived`);
    assert.ok(!after.nodes.some((n) => n.id === 'n_pdf'), `${label}: and the shipped shape was NOT forced over it`);
    db.close();
  } })));
});

test('a workflow the user deleted is not resurrected by a later version bump', () => {
  const db = new DatabaseSync(':memory:');
  migrate(db);
  db.prepare("DELETE FROM workflows WHERE id = 'wf_presentation'").run();
  db.exec('PRAGMA user_version = 41');
  migrate(db);
  assert.equal(db.prepare("SELECT id FROM workflows WHERE id = 'wf_presentation'").get(), undefined,
    'the deletion stands');
  db.close();
});

test('but a DB that never reached the seed still gets it', () => {
  const db = new DatabaseSync(':memory:');
  migrate(db);
  db.prepare("DELETE FROM workflows WHERE id = 'wf_presentation'").run();
  db.exec('PRAGMA user_version = 29');
  migrate(db);
  assert.ok(db.prepare("SELECT id FROM workflows WHERE id = 'wf_presentation'").get(), 'seeded on the way past 36');
  db.close();
});
