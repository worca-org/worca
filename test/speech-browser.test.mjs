import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createBrowserSpeech } from '../ui/public/speech-browser.mjs';

test('transcribing leaves the recording usable: the engine gets a copy of it', async () => {
  const heard = [];
  class Worker {
    postMessage(msg, transfer) {
      const got = structuredClone(msg, { transfer });
      heard.push([...got.audio]);
      this.onmessage({ data: { id: got.id, ok: true, text: 'hello' } });
    }
  }
  const recording = new Float32Array([0.5, -0.25]);
  assert.equal(await createBrowserSpeech({ Worker }, 'stt').transcribe(recording, 'en'), 'hello');
  assert.deepEqual([heard, [...recording]], [[[0.5, -0.25]], [0.5, -0.25]]);
});

test('the speech worker asks Worca for every model file, never huggingface.co', async (t) => {
  const origin = 'http://localhost:4317';
  const file = 'onnx-community/whisper-base/resolve/main/config.json';
  const model = `https://huggingface.co/${file}`;
  const lib = `${origin}/vendor/speech/lib/us_gold.json`;
  const asked = [];
  const worker = { location: { origin, href: `${origin}/speech-worker.mjs?kind=stt` }, fetch: async (url) => { asked.push(url); } };
  const own = Object.getOwnPropertyDescriptor(globalThis, 'self');
  Object.defineProperty(globalThis, 'self', { value: worker, configurable: true });
  t.after(() => { if (own) Object.defineProperty(globalThis, 'self', own); else delete globalThis.self; });
  await import('../ui/public/speech-worker.mjs');
  for (const input of [model, new URL(model), new Request(model), lib]) await worker.fetch(input);
  const ours = `${origin}/vendor/speech/hf/${file}`;
  assert.deepEqual(asked, [ours, ours, ours, lib]);
});
