import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rm, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { createSpeechAssets, SPEECH_LIBS } from '../src/core/speech-assets.mjs';
import { tmpDir } from './helpers/tmp.mjs';

async function withDir(fn) {
  const dir = tmpDir('worca-speech-assets-');
  try { return await fn(dir); } finally { await rm(dir, { recursive: true, force: true }); }
}
const ok = (bytes) => new Response(bytes, { status: 200, headers: { 'content-length': String(bytes.length) } });

test('lib: only allow-listed names; a hash mismatch is refused and leaves nothing behind', async () => {
  await withDir(async (dir) => {
    const body = Buffer.from('export const x = 1;');
    const name = 'transformers.min.js';
    const calls = [];
    const f = async (url) => { calls.push(url); return ok(body); };
    const assets = createSpeechAssets({ dir, fetch: f });
    await assert.rejects(assets.lib('evil.js'), (e) => e.status === 404);
    await assert.rejects(assets.lib(name));
    assert.deepEqual(await readdir(join(dir, 'lib')), []);
    assert.deepEqual(calls, [SPEECH_LIBS[name].url]);
    for (const spec of Object.values(SPEECH_LIBS)) assert.match(spec.sha256, /^[0-9a-f]{64}$/);
  });
});

