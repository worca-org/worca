// test/bridge-shared-rules.test.mjs — two rules the bridge states once for several callers: what a provider patch does
// with a key (a masked echo keeps the stored one; under the credential broker a real one is refused), for all five
// patch functions, and the message_start event both stream translators open with, byte for byte.
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { patchProvider, patchSpeech, patchImages, patchSound, patchOpenRouter } from '../src/core/bridge/provider-ops.mjs';
import { ChatStreamTranslator, serializeSse } from '../src/core/bridge/translate/stream.mjs';
import { ResponsesStreamTranslator } from '../src/core/bridge/translate/responses-stream.mjs';
import { readSettings } from '../src/core/settings.mjs';
import { resetBrokerClient } from '../src/core/broker-client.mjs';
import { tmpDir } from './helpers/tmp.mjs';

const KEYS = ['HOME', 'USERPROFILE', 'WORCA_HOME', 'WORCA_TEST_ALLOW_HOME_FALLBACK', 'WORCA_BROKER_URL', 'WORCA_BROKER_SECRET'];
const prev = {};
let home;
beforeEach(() => {
  home = tmpDir('worca-bridge-rules-');
  for (const k of KEYS) prev[k] = process.env[k];
  process.env.HOME = home; process.env.USERPROFILE = home; process.env.WORCA_HOME = home;
  process.env.WORCA_TEST_ALLOW_HOME_FALLBACK = '1';
  delete process.env.WORCA_BROKER_URL; delete process.env.WORCA_BROKER_SECRET;
  resetBrokerClient();
});
afterEach(() => {
  for (const k of KEYS) { if (prev[k] === undefined) delete process.env[k]; else process.env[k] = prev[k]; }
  resetBrokerClient();
  rmSync(home, { recursive: true, force: true });
});
const brokerOn = () => { process.env.WORCA_BROKER_URL = 'http://127.0.0.1:9'; resetBrokerClient(); };

const KEY = 'sk-stored-0123456789';
const ECHO = '••••••6789';
const block = (name) => readSettings().providers?.[name];

// `seed` stores the key beside another field; `other` is a second save of that field alone.
const KEYED = [
  { name: 'images', patch: patchImages, seed: { price: 0.04 }, other: { price: 0.05 }, what: 'store an image service key' },
  { name: 'sound', patch: patchSound, seed: {}, other: {}, what: 'store a sound key' },
  { name: 'openrouter', patch: patchOpenRouter, seed: { maxConcurrent: 2 }, other: { maxConcurrent: 3 }, what: 'store a provider key' },
];

for (const { name, patch, seed, other, what } of KEYED) {
  test(`${name}: a masked key echo keeps the stored key and saves the rest; an empty one clears it`, async () => {
    await patch({ ...seed, apiKey: KEY });
    await patch({ ...other, apiKey: ECHO });
    assert.deepEqual(block(name), { ...other, apiKey: KEY });
    const sent = { ...other, apiKey: ECHO };
    await patch(sent);
    assert.equal(sent.apiKey, ECHO, 'the caller\'s own object is left as it was');
    await patch({ ...other, apiKey: '' });
    assert.equal(block(name)?.apiKey, undefined);
  });

  test(`${name}: with nothing stored a masked echo stores nothing; undefined is an empty patch; anything but an object is refused`, async () => {
    await patch({ apiKey: ECHO });
    await patch(undefined);
    assert.equal(readSettings().providers, undefined);
    for (const bad of [null, [], ['x'], 'x', 7]) {
      await assert.rejects(patch(bad), { message: `${name} patch must be an object` }, JSON.stringify(bad));
    }
  });

  test(`${name}: with the credential broker on, a real key is refused before the patch is checked; an echo, a clear and the rest save`, async () => {
    brokerOn();
    for (const apiKey of [KEY, '${SOME_KEY}']) {
      await assert.rejects(patch({ apiKey, noSuchField: 1 }),
        { code: 'BROKER', message: `worca can't ${what}: with the credential broker, each person does that on the key page` });
    }
    await assert.rejects(patch({ apiKey: '   ' }), { message: 'apiKey must be a non-empty string' }, 'blanks are no key: the setter answers');
    await patch({ ...seed, apiKey: ECHO });
    await patch({ ...seed, apiKey: '' });
    assert.equal(block(name)?.apiKey, undefined);
  });
}

test('provider: a masked apiKey or githubToken keeps the stored one; null and an empty list change nothing', async () => {
  await patchProvider('openai', { apiKey: KEY });
  await patchProvider('openai', { apiKey: ECHO, maxConcurrent: 3 });
  assert.deepEqual([block('openai').apiKey, block('openai').maxConcurrent], [KEY, 3]);
  await patchProvider('copilot', { githubToken: 'gho_stored0000000000' });
  await patchProvider('copilot', { githubToken: ECHO, maxConcurrent: 2 });
  assert.deepEqual([block('copilot').githubToken, block('copilot').maxConcurrent], ['gho_stored0000000000', 2]);
  const before = readSettings();
  for (const empty of [undefined, null, []]) await patchProvider('openai', empty);
  assert.deepEqual(readSettings(), before);
  await assert.rejects(patchProvider('openai', 'x'), { message: 'unknown provider field "0" for openai' });
});

test('provider: with the credential broker on, both kinds of key are refused, a blank one is left to the setter', async () => {
  brokerOn();
  const refusal = { code: 'BROKER', message: "worca can't store a provider key: with the credential broker, each person does that on the key page" };
  await assert.rejects(patchProvider('openai', { apiKey: KEY }), refusal);
  await assert.rejects(patchProvider('copilot', { githubToken: 'gho_new000000000000' }), refusal);
  await assert.rejects(patchProvider('nope', { apiKey: KEY }), { message: 'unknown provider "nope"' }, 'the name is checked first');
  await patchProvider('openai', { apiKey: ECHO, maxConcurrent: 3 });
  assert.deepEqual(block('openai'), { maxConcurrent: 3 });
});

test('speech: each side drops its own masked key; a side or a patch that is no object is refused by name', async () => {
  await patchSpeech({ stt: { apiKey: KEY }, tts: { apiKey: `${KEY}-tts` } });
  await patchSpeech({ stt: { apiKey: ECHO, language: 'bg' }, tts: { apiKey: ECHO, voice: 'nova' } });
  assert.deepEqual(block('speech'), { stt: { apiKey: KEY, language: 'bg' }, tts: { apiKey: `${KEY}-tts`, voice: 'nova' } });
  for (const bad of [null, [], 'x', 7]) await assert.rejects(patchSpeech(bad), { message: 'speech patch must be an object' }, JSON.stringify(bad));
  for (const bad of [null, [], 'x', ECHO]) await assert.rejects(patchSpeech({ stt: bad }), { message: 'speech.stt must be an object' }, JSON.stringify(bad));
});

test('speech: with the credential broker on, a key on either side is refused', async () => {
  brokerOn();
  for (const kind of ['stt', 'tts']) {
    await assert.rejects(patchSpeech({ [kind]: { apiKey: KEY } }),
      { code: 'BROKER', message: "worca can't store a speech key: with the credential broker, each person does that on the key page" });
  }
  await patchSpeech({ stt: { apiKey: ECHO, language: 'bg' } });
  assert.deepEqual(block('speech'), { stt: { language: 'bg' } });
});

test('both stream translators open with the same message_start, once: an empty assistant message with zero usage', () => {
  const START = (id, model) => 'event: message_start\n'
    + `data: {"type":"message_start","message":{"id":"${id}","type":"message","role":"assistant","model":"${model}","content":[],`
    + '"stop_reason":null,"stop_sequence":null,'
    + '"usage":{"input_tokens":0,"output_tokens":0,"cache_read_input_tokens":0,"cache_creation_input_tokens":0}}}\n\n';
  const chat = new ChatStreamTranslator({ model: 'cat' });
  const responses = new ResponsesStreamTranslator({ model: 'cat', upstreamModel: 'gpt-r' });
  const cases = [
    [chat, { choices: [{ delta: { content: 'a' } }] }, { choices: [{ delta: { content: 'b' } }] }],
    [responses, { type: 'response.output_text.delta', output_index: 0, delta: 'a' }, { type: 'response.output_text.delta', output_index: 0, delta: 'b' }],
  ];
  for (const [t, first, next] of cases) {
    const events = [...t.push(first), ...t.push(next), ...t.finish()];
    assert.equal(serializeSse(events.slice(0, 1)), START(t.id, 'cat'));
    assert.match(t.id, /^msg_bridge_[0-9a-f]{24}$/);
    assert.equal(events.filter((e) => e.event === 'message_start').length, 1);
  }
  // A caller that writes into one start event must not change the next one.
  const [a] = new ChatStreamTranslator({ model: 'x' }).push({ choices: [{ delta: { content: 'a' } }] });
  a.data.message.usage.input_tokens = 9;
  const [b] = new ChatStreamTranslator({ model: 'x' }).push({ choices: [{ delta: { content: 'a' } }] });
  assert.equal(b.data.message.usage.input_tokens, 0);
});
