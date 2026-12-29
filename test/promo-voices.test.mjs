import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { rmSync, readFileSync, existsSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';

import { loadScriptRegistry, DEFAULT_SCRIPTS_DIR } from '../src/core/script-registry.mjs';
import { runScriptExecution } from '../src/core/graph/script-runner.mjs';
import { effectiveScriptParams } from '../src/shared/graph/script-meta.mjs';
import { KEY, assertNoKey, writeSetup } from './helpers/promo-fixtures.mjs';
import { tmpDir } from './helpers/tmp.mjs';

const scratch = [];
const tmp = (p) => { const d = tmpDir(p); scratch.push(d); return d; };
after(() => { for (const d of scratch) rmSync(d, { recursive: true, force: true, maxRetries: 3 }); });

const NARRATED = { audio: 'Narrated (ElevenLabs)', voiceGender: 'Female', apiKey: '[secret]', music: true };
const ACCOUNT = {
  voices: [
    { voice_id: 'VoiceFemaleNarr01', name: 'Ada', category: 'premade', labels: { gender: 'female', accent: 'british', use_case: 'narration', description: 'warm' }, preview_url: 'https://cdn.example/ada.mp3' },
    { voice_id: 'VoiceMaleNarr0002', name: 'Bob', category: 'premade', labels: { gender: 'male', accent: 'american', use_case: 'narration' }, preview_url: 'https://cdn.example/bob.mp3' },
    { voice_id: 'VoiceFemaleChat03', name: 'Cleo', category: 'premade', labels: { gender: 'female', accent: 'american', use_case: 'conversational' }, preview_url: 'https://cdn.example/cleo.mp3' },
  ],
  has_more: false,
};
const PREVIEW = Buffer.from('ID3-fake-mp3-bytes');

test('end to end through runScriptExecution: the typed key reaches the child via secretEnv and nothing on disk or in the log', async (t) => {
  const seen = [];
  const server = createServer((req, res) => {
    seen.push({ url: req.url, key: req.headers['xi-api-key'] || null });
    if (req.url.startsWith('/preview/')) { res.writeHead(200, { 'content-type': 'audio/mpeg' }); res.end(PREVIEW); return; }
    if (req.headers['xi-api-key'] !== KEY) { res.writeHead(401, { 'content-type': 'application/json' }); res.end('{"detail":{"status":"invalid_api_key"}}'); return; }
    const base = `http://127.0.0.1:${server.address().port}`;
    if (req.url.startsWith('/v2/voices')) {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ voices: ACCOUNT.voices.map((v) => ({ ...v, preview_url: `${base}/preview/${v.voice_id}.mp3` })) }));
      return;
    }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end('{"voices":[]}');
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const REG = loadScriptRegistry({ scriptsDir: DEFAULT_SCRIPTS_DIR, userScriptsDir: null, includePlugins: false, agentKeys: [] });
  const meta = REG.promoVoices;
  assert.ok(meta, 'promoVoices is a built-in card');
  const pipelineDir = tmp('worca-promo-voices-e2e-');
  const answers = writeSetup(pipelineDir, { ...NARRATED, voiceGender: 'Male' });
  const ports = { inputs: meta.inputs, outputs: meta.outputs, verdict: meta.verdict };
  const outputs = {};
  for (const p of ports.outputs) if (p.filename) outputs[p.id] = { path: join(pipelineDir, p.filename.replace('{cycle}', '1')), store: 'run' };
  const events = [];
  const r = await runScriptExecution({
    node: { id: 'n_voices', kind: 'script', key: 'promoVoices' }, executionId: 'x:n_voices:1', ordinal: 1, pipelineDir, pipelineId: 'p1',
    projectDir: pipelineDir, ports, outputs, verdict: null,
    runCtx: { pipelineDir, projectDir: pipelineDir, secretEnv: { ELEVENLABS_API_KEY: KEY, WORCA_PROMO_ELEVENLABS_BASE: `http://127.0.0.1:${server.address().port}` } },
    bindings: { answers: { seq: 1, type: 'json', path: answers } }, trigger: { wireIds: [], freshPorts: ['answers'] },
    script: { meta, runtime: meta.runtime, file: meta.scriptPath, params: effectiveScriptParams(meta, {}), timeoutMs: meta.timeoutMs, mock: null },
    claudeOpts: {}, onEvent: (e) => events.push(e),
  });
  const doc = JSON.parse(readFileSync(outputs.voices.path, 'utf8'));
  assert.deepEqual(doc.voices.map((v) => v.id), ['VoiceMaleNarr0002']);
  assert.ok(existsSync(join(pipelineDir, 'promo', 'voices', 'VoiceMaleNarr0002.mp3')));
  for (const s of seen.filter((x) => x.url.startsWith('/preview/'))) assert.equal(s.key, null);
  assert.ok(seen.some((s) => s.url.startsWith('/v2/voices') && s.key === KEY), 'the child got the key from the held secret env');
  assertNoKey(pipelineDir, JSON.stringify(r), JSON.stringify(events));
});
