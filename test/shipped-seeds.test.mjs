import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { closeDb, getDb, SCHEMA_VERSION } from '../src/core/db.mjs';
import { presentationGraphFingerprint } from '../src/core/graph/presentation-workflow.mjs';
import { deleteWorkflow, listWorkflows } from '../src/core/workflows.mjs';
import { checkRows } from './helpers/rows.mjs';
import { useTempHome } from './helpers/temp-home.mjs';

useTempHome(after);

const GRAPH_DIR = new URL('../src/core/graph/', import.meta.url);
const SEED_FILES = readdirSync(GRAPH_DIR).filter((f) => f.endsWith('-workflow.mjs')).sort();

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

const SHIPPED_SHAPES = {
  wf_presentation: 'n_audio,n_audit,n_build,n_bundle,n_clarify,n_end,n_export,n_narr,n_or,n_outputs,n_pdf,n_review,n_system,n_task'
    + '|w1,w12,w14,w15,w17,w18,w19,w2,w20,w21,w22,w23,w24,w25,w26,w27,w28,w3,w30,w31,w35,w36,w37,w4,w5,w6,w7,w8,w9',
  wf_architecture_c4: 'n_architect,n_check,n_discover,n_end,n_render,n_setup,n_task|w1,w10,w2,w3,w4,w5,w6,w7,w8,w9',
  wf_promo_video: 'n_brand,n_brandfetch,n_capture,n_end,n_explore,n_mascot,n_narrate,n_needs,n_or,n_prereq,n_render,n_review,n_scenes,n_setup,n_task,n_voice,n_voices,n_write'
    + '|w1,w10,w11,w12,w13,w14,w15,w16,w17,w18,w19,w2,w20,w21,w22,w25,w26,w27,w28,w3,w30,w31,w32,w33,w34,w35,w36,w37,w38,w39,w4,w40,w41,w42,w43,w44,w45,w46,w5,w6,w7,w8,w9',
  wf_build_plan: 'n_decompose,n_end,n_impl,n_review,n_task|w1,w2,w3,w4,w5,w6,w7',
  wf_plans: 'n_end,n_plan,n_split,n_sweep,n_task|w1,w2,w3,w4,w5,w6,w7',
};

test('each shipped workflow has the shape pinned here: a new one needs its old shape on the list and a higher schema version', async () => {
  for (const { graph } of await Promise.all(SEED_FILES.map(seedOf))) {
    assert.equal(presentationGraphFingerprint(graph), SHIPPED_SHAPES[graph.id], `${graph.id} has a new shape. Add the shape pinned here to `
      + 'its _SHIPPED_FINGERPRINTS and raise SCHEMA_VERSION in src/core/db.mjs, or every install keeps the old one; then pin the new shape here.');
  }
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
