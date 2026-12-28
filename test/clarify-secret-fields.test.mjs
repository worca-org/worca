import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { rm, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { runClarifierExecution } from '../src/core/graph/executor.mjs';
import { getDb } from '../src/core/db.mjs';
import { seedPipelineRow } from './helpers/db-seed.mjs';
import { useTempHome } from './helpers/temp-home.mjs';
import { tmpDir } from './helpers/tmp.mjs';

const META = JSON.parse(await readFile(new URL('../agents/deckOutputs.meta.json', import.meta.url), 'utf8'));
const GEN = 'Generate narration audio (ElevenLabs)';
const TYPED = 'typed-SECRET-abcdef';
const ENVKEY = 'env-SECRET-123456';

const dirs = [];
after(async () => Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true, maxRetries: 3 }))));
useTempHome(after);

async function ctxFor({ askImpl }) {
  const pipelineDir = tmpDir('worca-cc-secret-');
  dirs.push(pipelineDir);
  const secretEnv = {};
  return {
    projectDir: pipelineDir, pipelineDir, pipelineId: 'secret01', taskPrompt: 'demo',
    node: { id: 'n_outputs', kind: 'agent', key: 'deckOutputs',
      agentPrompt: `Raise the form.\n\nMOCK_ROLE: clarify\nMOCK_ASK_FORM: ${JSON.stringify({ form: 'deck-outputs', data: {} })}\n` },
    meta: { key: 'deckOutputs', displayName: 'Deck Outputs', runnerType: 'clarifier', ask: META.ask },
    ports: { inputs: [{ id: 'task', type: 'md', required: true, as: 'file' }],
      outputs: [{ id: 'answers', type: 'json', when: 'always', filename: 'deck-outputs.json', store: 'run', artifactKind: 'deck-outputs' }] },
    bindings: {},
    outputs: { answers: { path: join(pipelineDir, 'deck-outputs.json'), type: 'json' } },
    verdict: null, ordinal: 1, executionId: 'x:n_outputs:1',
    runCtx: { pipelineDir, baseName: 'demo', secretEnv },
    claudeOpts: { mock: true },
    onEvent: () => {},
    ask: askImpl,
  };
}

const withEnv = async (vars, fn) => {
  const saved = {};
  for (const [k, v] of Object.entries(vars)) { saved[k] = process.env[k]; if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  try { return await fn(); } finally {
    for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  }
};

const noSecret = (label, ...blobs) => {
  for (const b of blobs) {
    const text = typeof b === 'string' ? b : JSON.stringify(b);
    assert.ok(!text.includes(TYPED) && !text.includes(ENVKEY), `${label}: carries a secret`);
  }
};

test('a typed key: the port file and returned values carry a marker; the key lives only in secretEnv', async () => {
  await withEnv({ ELEVENLABS_API_KEY: ENVKEY, ELEVENLABS_VOICE_ID: 'voice-9' }, async () => {
    const seen = [];
    seedPipelineRow({ id: 'secret01' });
    const ctx = await ctxFor({ askImpl: async (q) => {
      seen.push(q);
      return { form: q.form, version: q.version, values: { deliverables: 'PDF only', audio: GEN, voiceId: 'voice-9', apiKey: TYPED } };
    } });
    const out = await runClarifierExecution(ctx);

    noSecret('the broadcast ask', seen[0].layout, seen[0].answerSchema, seen[0].autoValues);
    assert.equal(seen[0].layout.find((i) => i.field === 'apiKey').envSet, true);

    const file = await readFile(ctx.outputs.answers.path, 'utf8');
    noSecret('deck-outputs.json', file);
    assert.equal(JSON.parse(file).values.apiKey, '[typed]');
    assert.equal(JSON.parse(file).values.voiceId, 'voice-9', 'the voice id is not sensitive and is kept');
    noSecret('the returned values', out.values);
    const stored = getDb().prepare('SELECT answers FROM clarify UNION ALL SELECT answers FROM step_questions').all();
    assert.deepEqual(stored.map((r) => JSON.parse(r.answers).values?.apiKey), ['[typed]', '[typed]'], 'the answer on the record');
    assert.equal(ctx.runCtx.secretEnv.ELEVENLABS_API_KEY, TYPED, 'typed wins over the environment');
  });
});

