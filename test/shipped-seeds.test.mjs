// The workflows Worca ships as rows of the workflows table (src/core/graph/*-workflow.mjs). A row is inserted once, at
// its own schema version; every later version bump only brings an unedited row up to the current shape. So a workflow a
// person deleted stays deleted, and a seed file that is not on the list is never brought up to date.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { closeDb, getDb, SCHEMA_VERSION } from '../src/core/db.mjs';
import { deleteWorkflow, listWorkflows } from '../src/core/workflows.mjs';
import { checkRows } from './helpers/rows.mjs';
import { useTempHome } from './helpers/temp-home.mjs';

useTempHome(after);

const GRAPH_DIR = new URL('../src/core/graph/', import.meta.url);
const SEED_FILES = readdirSync(GRAPH_DIR).filter((f) => f.endsWith('-workflow.mjs')).sort();

/** What one seed file exports: its graph and the shapes it was shipped as before. */
async function seedOf(file) {
  const exported = Object.entries(await import(new URL(file, GRAPH_DIR).href));
  const one = (re) => {
    const hits = exported.filter(([name]) => re.test(name));
    assert.equal(hits.length, 1, `${file}: ${re}`);
    return hits[0][1];
  };
  return { graph: one(/^GRAPH_\w+_WORKFLOW$/), fingerprints: one(/_SHIPPED_FINGERPRINTS$/) };
}

test('each seed file, the list of them and the built-in workflows load alone, whichever comes first', async () => {
  assert.ok(SEED_FILES.length >= 5, SEED_FILES.join(', '));
  await checkRows([...SEED_FILES, 'shipped-seeds.mjs', 'builtin-workflows.mjs'].map((file) => ({
    name: file, run: () => {
      const child = spawnSync(process.execPath, ['--input-type=module', '-e', `await import(${JSON.stringify(new URL(file, GRAPH_DIR).href)});`],
        { encoding: 'utf8' });
      assert.equal(child.status, 0, child.stderr);
    },
  })));
});

test('every seed file is on the list, with the shapes it was shipped as before', async () => {
  const { SHIPPED_SEEDS } = await import('../src/core/graph/shipped-seeds.mjs');
  const byId = (list) => [...list].sort((a, b) => a.graph.id.localeCompare(b.graph.id));
  assert.deepEqual(byId(SHIPPED_SEEDS), byId(await Promise.all(SEED_FILES.map(seedOf))));
});

test('a shipped workflow a person deleted stays deleted when the next version of Worca opens the database', async () => {
  const ids = (await Promise.all(SEED_FILES.map(seedOf))).map((s) => s.graph.id);
  const listed = async () => (await listWorkflows()).map((w) => w.id).filter((id) => ids.includes(id)).sort();
  assert.deepEqual(await listed(), [...ids].sort(), 'a new home has them all');
  for (const id of ids) assert.equal(await deleteWorkflow(id), true, id);
  getDb().exec(`PRAGMA user_version = ${SCHEMA_VERSION - 1}`);
  closeDb();
  assert.equal(getDb().prepare('PRAGMA user_version').get().user_version, SCHEMA_VERSION, 'the upgrade ran');
  assert.deepEqual(await listed(), []);
});
