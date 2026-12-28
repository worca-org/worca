import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, rm, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { loadAgentRegistry, DEFAULT_AGENTS_DIR } from '../src/core/agent-registry.mjs';
import { registryPortsFn } from '../src/core/graph/registry-ports.mjs';
import { runClarifierExecution } from '../src/core/graph/executor.mjs';
import { prepareFormAsk, splitSecretAnswers } from '../src/core/ask-forms.mjs';
import { validateFormDef } from '../src/shared/forms/form-def.mjs';
import { autoAnswer, collectAnswer, checkAskData } from '../src/shared/forms/answer.mjs';
import { resolveAnswerSchema } from '../src/shared/forms/schema.mjs';
import { visibleFields } from '../src/shared/forms/layout.mjs';
import { checkRows } from './helpers/rows.mjs';
import { tmpDir } from './helpers/tmp.mjs';

const REGISTRY = loadAgentRegistry(DEFAULT_AGENTS_DIR, { userAgentsDir: null, includePlugins: false });
const portsFn = registryPortsFn(REGISTRY);
const SETUP = REGISTRY.promoSetup?.ask?.forms?.['promo-setup'];
const VOICE = REGISTRY.promoVoice?.ask?.forms?.['promo-voice'];
const NARRATED = 'Narrated (ElevenLabs)';
const SILENT = 'Silent video';
const ENVKEY = 'env-SECRET-promo-123456';

const SETUP_DEFAULTS = { tone: 'Playful', length: '60 s', pace: 'Lively', brand: 'Creative freedom', audio: SILENT };
const MASCOT = REGISTRY.promoBrand?.ask?.forms?.['promo-mascot'];

const dirs = [];
after(async () => Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true, maxRetries: 3 }))));
const prevHome = {};
before(async () => {
  const home = tmpDir('worca-promo-forms-home-');
  dirs.push(home);
  for (const k of ['HOME', 'USERPROFILE']) { prevHome[k] = process.env[k]; process.env[k] = home; }
});
after(() => { for (const [k, v] of Object.entries(prevHome)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } });

const scratch = async (p = 'worca-promo-forms-') => { const d = tmpDir(p); dirs.push(d); return d; };

const withEnv = async (vars, fn) => {
  const saved = {};
  for (const [k, v] of Object.entries(vars)) { saved[k] = process.env[k]; if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  try { return await fn(); } finally {
    for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  }
};

const collect = (def, data, values) => collectAnswer(def, resolveAnswerSchema(def.answer, data), values);
const item = (def, field) => {
  const out = [];
  (function walk(items) { for (const i of items || []) { if (i.field === field) out.push(i); walk(i.children); for (const t of i.tabs || []) walk(t.children); } })(def.layout);
  return out[0];
};

async function agentBody(key) {
  const text = await readFile(join(DEFAULT_AGENTS_DIR, REGISTRY[key].agentFile), 'utf8');
  return text.replace(/^---\s*\n[\s\S]*?\n---\s*\n/, '');
}

async function clarifierCtx(key, { askImpl, pipelineDir }) {
  const dir = pipelineDir || await scratch('worca-promo-clarify-');
  const meta = REGISTRY[key];
  const node = { id: `n_${key}`, kind: 'agent', key, x: 0, y: 0, config: {}, agentPrompt: await agentBody(key) };
  const ports = portsFn(node);
  const answers = meta.outputs.find((p) => p.id === 'answers');
  return {
    projectDir: dir, pipelineDir: dir, pipelineId: null, taskPrompt: 'Make a promo video of this app.',
    node, meta, ports, bindings: {},
    outputs: { answers: { path: join(dir, answers.filename), type: 'json' } },
    verdict: null, ordinal: 1, executionId: `x:${node.id}:1`,
    runCtx: { pipelineDir: dir, baseName: 'promo', secretEnv: {} },
    claudeOpts: { mock: true }, onEvent: () => {}, ask: askImpl,
  };
}

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
const MP3 = Buffer.concat([Buffer.from('ID3', 'latin1'), Buffer.from([4, 0, 0, 0, 0, 0, 0]), Buffer.alloc(256)]);

test('promo-setup: gate 1, the unattended answer is the defaults, and silent hides the audio fields', async () => {
  await checkRows([
    { name: 'promoSetup ships promo-setup through the registry normalizer, gate 1 clean', run: () => {
      assert.ok(SETUP, 'promoSetup must declare the promo-setup form');
      assert.deepEqual(validateFormDef(SETUP, { id: 'promo-setup' }).errors, []);
      assert.equal(REGISTRY.promoSetup.outputs[0].filename, 'promo-setup.json');
      assert.equal(REGISTRY.promoSetup.outputs[0].artifactKind, 'promo-setup');
    } },
    { name: 'the unattended answer is Playful · 60 s · Lively · silent, no key', run: () => {
      for (const data of [SETUP.example, {}]) {
        assert.equal(checkAskData(SETUP, data).ok, true, JSON.stringify(checkAskData(SETUP, data).errors));
        const auto = autoAnswer(SETUP, data);
        assert.deepEqual(auto, SETUP_DEFAULTS);
        assert.equal('apiKey' in auto, false, 'no key in an unattended answer');
        assert.deepEqual(collect(SETUP, data, auto).errors, [], 'D10: auto passes gate 3');
      }
    } },
    { name: 'the value sets are the contract strings', run: () => {
      const p = SETUP.answer.properties;
      assert.deepEqual(p.tone.enum, ['Playful', 'Professional', 'Bold', 'Calm']);
      assert.deepEqual(p.length.enum, ['30 s', '60 s', '90 s', '2.5 min']);
      assert.deepEqual(p.pace.enum, ['Relaxed', 'Lively', 'Fast']);
      assert.deepEqual(p.audio.enum, [NARRATED, SILENT]);
      assert.deepEqual(p.voiceGender.enum, ['Female', 'Male', 'Either']);
      assert.equal(p.voiceGender.default, 'Either');
      assert.equal(p.music.default, true);
    } },
  ]);
});

test('promo-setup: `when` hides the audio fields when silent', async () => {
  const everything = {
    tone: 'Bold', length: '30 s', pace: 'Fast', audio: NARRATED, apiKey: 'typed-key',
    voiceGender: 'Male', music: false,
  };
  const data = SETUP.example;
  await checkRows([
    { name: 'narrated keeps every field', run: () => {
      const { values, errors } = collect(SETUP, data, everything);
      assert.deepEqual(errors, []);
      assert.deepEqual(values, everything);
    } },
    { name: 'silent drops the key, the voice and the music (a stale key never survives)', run: () => {
      const { values, errors } = collect(SETUP, data, { ...everything, audio: SILENT });
      assert.deepEqual(errors, []);
      for (const k of ['apiKey', 'voiceGender', 'music']) assert.equal(k in values, false, k);
    } },
    { name: 'the visible fields follow the answers', run: () => {
      assert.deepEqual(visibleFields(SETUP.layout, SETUP_DEFAULTS).sort(),
        ['audio', 'brand', 'length', 'pace', 'tone']);
      assert.deepEqual(visibleFields(SETUP.layout, { ...SETUP_DEFAULTS, audio: NARRATED }).sort(),
        ['apiKey', 'audio', 'brand', 'length', 'music', 'pace', 'tone', 'voiceGender']);
    } },
  ]);
});

test('promo-setup: the key is a masked secret from ELEVENLABS_API_KEY; the choice widgets are the spec’s', async () => {
  await checkRows([
    { name: 'the apiKey item is secret, mono, envDefault ELEVENLABS_API_KEY, only when narrated', run: () => {
      const key = item(SETUP, 'apiKey');
      assert.equal(key.widget, 'text');
      assert.equal(key.secret, true);
      assert.equal(key.envDefault, 'ELEVENLABS_API_KEY');
      assert.equal(key.mono, true);
      assert.deepEqual(key.when, { audio: NARRATED });
      const s = SETUP.answer.properties.apiKey;
      for (const k of ['default', 'defaultFrom', 'enum', 'enumFrom']) assert.equal(s[k], undefined, k);
      assert.equal((SETUP.answer.required || []).includes('apiKey'), false);
    } },
    { name: 'the choice widgets are the spec’s: tone cards, length/pace/audio/voice segmented, a music toggle', run: () => {
      assert.equal(item(SETUP, 'tone').style, 'cards');
      for (const f of ['length', 'pace', 'audio', 'voiceGender']) assert.equal(item(SETUP, f).style, 'segmented', f);
      assert.equal(item(SETUP, 'music').widget, 'toggle');
    } },
  ]);
});

test('promo-setup through the real clarifier (mock): the form is raised, an env key is reported set and stored as a marker', async () => {
  await withEnv({ ELEVENLABS_API_KEY: ENVKEY }, async () => {
    const seen = [];
    const ctx = await clarifierCtx('promoSetup', { askImpl: async (q) => {
      seen.push(q);
      return { form: q.form, version: q.version, values: { ...SETUP_DEFAULTS, audio: NARRATED, apiKey: '', voiceGender: 'Female', music: true } };
    } });
    const out = await runClarifierExecution(ctx);
    assert.equal(seen.length, 1);
    assert.equal(seen[0].form, 'promo-setup', 'the MOCK_ASK_FORM line raises the real form');
    assert.equal(seen[0].layout.find((i) => i.field === 'apiKey').envSet, true);
    assert.ok(!JSON.stringify(seen[0]).includes(ENVKEY), 'the broadcast ask never carries the key');
    const text = await readFile(ctx.outputs.answers.path, 'utf8');
    assert.ok(!text.includes(ENVKEY), 'promo-setup.json carries no key');
    const file = JSON.parse(text);
    assert.equal(file.form, 'promo-setup');
    assert.equal(file.values.apiKey, '[env:ELEVENLABS_API_KEY]');
    assert.equal(file.values.voiceGender, 'Female');
    assert.equal(ctx.runCtx.secretEnv.ELEVENLABS_API_KEY, ENVKEY, 'held in memory for the script children');
    assert.ok(!JSON.stringify(out.values).includes(ENVKEY));
    const typed = splitSecretAnswers({ audio: NARRATED, apiKey: 'typed-key-999' }, { apiKey: { env: 'ELEVENLABS_API_KEY', value: ENVKEY } });
    assert.equal(typed.values.apiKey, '[typed]');
  });
});

test('promo-setup unattended through the real clarifier: the defaults land in promo-setup.json', async () => {
  await withEnv({ ELEVENLABS_API_KEY: undefined }, async () => {
    const ctx = await clarifierCtx('promoSetup', { askImpl: undefined });
    await runClarifierExecution(ctx);
    const file = JSON.parse(await readFile(ctx.outputs.answers.path, 'utf8'));
    assert.deepEqual({ form: file.form, version: file.version }, { form: 'promo-setup', version: 2 });
    const { apiKey, ...rest } = file.values;
    assert.equal(apiKey ?? '', '', 'no key: an empty marker (or none), never a value');
    assert.deepEqual(rest, SETUP_DEFAULTS);
    assert.deepEqual(ctx.runCtx.secretEnv, {});
  });
});

test('promo-mascot: the found images are a gallery; the film has no mascot unless the person picks one', async () => {
  const dir = await scratch();
  const repo = await scratch('worca-promo-mascot-repo-');
  await mkdir(join(repo, 'assets', 'brand'), { recursive: true });
  await writeFile(join(repo, 'assets', 'brand', 'mascot.png'), PNG);
  await mkdir(join(dir, 'extras'), { recursive: true });
  await writeFile(join(dir, 'extras', 'sketch.png'), PNG);
  const choices = [{ id: 'image', label: 'Use this image' }, { id: 'design', label: 'Design one for me' }, { id: 'none', label: 'No mascot' }];
  const data = {
    found: 'Two candidates.',
    candidates: [
      { id: 'm1', file: 'assets/brand/mascot.png', name: 'The mascot' },
      { id: 'm2', file: 'extras/sketch.png', name: 'the attached sketch' },
    ],
    choices,
    defaultImage: 'm1',
  };
  await checkRows([
    { name: 'promoBrand ships promo-mascot, gate 1 clean', run: () => {
      assert.ok(MASCOT, 'promoBrand must declare the promo-mascot form');
      assert.deepEqual(validateFormDef(MASCOT, { id: 'promo-mascot' }).errors, []);
      assert.equal(checkAskData(MASCOT, MASCOT.example).ok, true, JSON.stringify(checkAskData(MASCOT, MASCOT.example).errors));
    } },
    { name: 'a repository file and an attachment are both shown, the first preselected', run: async () => {
      const r = await prepareFormAsk({ agentMeta: REGISTRY.promoBrand, payload: { form: 'promo-mascot', data },
        cwd: repo, pipelineDir: dir, askId: 'questions-n_brand-1', env: {} });
      assert.equal(r.ok, true, JSON.stringify(r.errors));
      assert.deepEqual(r.ask.fileRefs.map((f) => f.path), ['data.candidates[0].file', 'data.candidates[1].file']);
      assert.deepEqual(r.ask.files.map((f) => f.mime), ['image/png', 'image/png']);
      assert.equal(r.ask.answerSchema.properties.image.default, 'm1');
    } },
    { name: 'no answer is no mascot', run: () => {
      assert.deepEqual(autoAnswer(MASCOT, data), { use: 'none' });
      assert.deepEqual(collect(MASCOT, data, autoAnswer(MASCOT, data)).errors, []);
    } },
    { name: 'a picked image keeps the pick and the amount; only an offered image can be picked', run: () => {
      const picked = collect(MASCOT, data, { use: 'image', image: 'm2', amount: 70 });
      assert.deepEqual(picked.errors, []);
      assert.deepEqual(picked.values, { use: 'image', image: 'm2', amount: 70 });
      const bad = collect(MASCOT, data, { use: 'image', image: 'm9', amount: 70 });
      assert.ok(bad.errors.some((e) => e.path === 'image'), JSON.stringify(bad.errors));
    } },
    { name: 'a designed mascot drops the image; none drops the image and the amount', run: () => {
      assert.deepEqual(collect(MASCOT, data, { use: 'design', image: 'm1', amount: 30 }).values, { use: 'design', amount: 30 });
      assert.deepEqual(collect(MASCOT, data, { use: 'none', image: 'm1', amount: 30 }).values, { use: 'none' });
    } },
    { name: 'with nothing found the person can only design one or have none', run: () => {
      const empty = { found: 'Nothing found.', candidates: [], choices: choices.slice(1) };
      assert.equal(checkAskData(MASCOT, empty).ok, true, JSON.stringify(checkAskData(MASCOT, empty).errors));
      assert.ok(collect(MASCOT, empty, { use: 'image' }).errors.some((e) => e.path === 'use'));
      assert.equal(checkAskData(MASCOT, { ...empty, choices: [{ id: 'other', label: 'x' }, ...empty.choices] }).ok, false);
    } },
    { name: 'the gallery shows only for a picked image, the amount for any mascot', run: () => {
      assert.deepEqual(item(MASCOT, 'image').when, { use: 'image' });
      assert.equal(item(MASCOT, 'image').widget, 'gallery');
      assert.deepEqual(item(MASCOT, 'amount').when, { use: ['image', 'design'] });
      assert.deepEqual([item(MASCOT, 'amount').minLabel, item(MASCOT, 'amount').maxLabel], ['Cameo', 'Star of the show']);
    } },
  ]);
});

const VOICES = [
  { id: 'voice-a1', name: 'Ava', gender: 'female', accent: 'american', description: 'warm narrator', preview: 'promo/voices/voice-a1.mp3',
    label: '1 · Ava', about: 'female · american — warm narrator' },
  { id: 'voice-b2', name: 'Bea', gender: 'female', accent: 'british', description: 'bright, quick', preview: 'promo/voices/voice-b2.mp3',
    label: '2 · Bea', about: 'female · british — bright, quick' },
];

test('promo-voice: the unattended pick is the first voice; no voices cannot be asked', async () => {
  await checkRows([
    { name: 'promoVoice ships promo-voice, gate 1 clean, answers port promo-voice.json', run: () => {
      assert.ok(VOICE, 'promoVoice must declare the promo-voice form');
      assert.deepEqual(validateFormDef(VOICE, { id: 'promo-voice' }).errors, []);
      assert.equal(REGISTRY.promoVoice.outputs[0].filename, 'promo-voice.json');
      assert.equal(REGISTRY.promoVoice.outputs[0].artifactKind, 'promo-voice');
      assert.deepEqual(REGISTRY.promoVoice.inputs.map((p) => [p.id, p.type, p.as, p.required]), [['voices', 'json', 'file', true]]);
    } },
    { name: 'two voices: auto picks the first id, with or without defaultVoice', run: () => {
      for (const data of [{ voices: VOICES, defaultVoice: 'voice-a1' }, { voices: VOICES }, { voices: VOICES.map(({ preview, ...v }) => v) }]) {
        assert.equal(checkAskData(VOICE, data).ok, true, JSON.stringify(checkAskData(VOICE, data).errors));
        assert.deepEqual(autoAnswer(VOICE, data), { voiceId: 'voice-a1' });
      }
      assert.deepEqual(collect(VOICE, { voices: VOICES }, { voiceId: 'voice-b2' }).errors, []);
      assert.ok(collect(VOICE, { voices: VOICES }, { voiceId: 'someone-else' }).errors.length, 'only a listed voice');
    } },
    { name: 'no voices: gate 2 refuses the form — the agent writes no questions instead', run: () => {
      assert.equal(checkAskData(VOICE, { voices: [] }).ok, false);
      assert.equal(checkAskData(VOICE, {}).ok, false);
    } },
    { name: 'one media player per slot and a card per voice', run: () => {
      const media = [];
      (function walk(items) { for (const i of items || []) { if (i.widget === 'media') media.push(i.bind); walk(i.children); } })(VOICE.layout);
      assert.deepEqual(media, ['data.preview1', 'data.preview2', 'data.preview3', 'data.preview4', 'data.preview5', 'data.preview6']);
      const pick = item(VOICE, 'voiceId');
      assert.equal(pick.widget, 'select');
      assert.deepEqual(pick.options, { from: 'data.voices', value: 'id', label: 'label', description: 'about' });
      assert.equal(VOICE.data.properties.voices.maxItems, 6);
    } },
  ]);
});

test('promo-voice: previews are snapshotted as audio, one per slot', async () => {
  const dir = await scratch();
  await mkdir(join(dir, 'promo', 'voices'), { recursive: true });
  for (const v of VOICES) await writeFile(join(dir, v.preview), MP3);
  const data = { headline: '2 female voices for narration. Play each one, then pick.', voices: VOICES, defaultVoice: 'voice-a1',
    preview1: VOICES[0].preview, preview2: VOICES[1].preview };
  const r = await prepareFormAsk({ agentMeta: REGISTRY.promoVoice, payload: { form: 'promo-voice', data },
    cwd: dir, pipelineDir: dir, askId: 'clarify-n_voice-1', env: {} });
  assert.equal(r.ok, true, JSON.stringify(r.errors));
  assert.ok(r.ask.fileRefs.some((f) => f.path === 'data.preview1' && f.rel === VOICES[0].preview));
  assert.ok(r.ask.fileRefs.some((f) => f.path === 'data.preview2' && f.rel === VOICES[1].preview));
  assert.ok(r.ask.files.every((f) => f.mime === 'audio/mpeg'));
  assert.deepEqual(r.autoValues, { voiceId: 'voice-a1' });
});

test('promo-voice through the real clarifier (mock) raises the real form; unattended takes the first voice', async () => {
  const seen = [];
  const asked = await clarifierCtx('promoVoice', { askImpl: async (q) => { seen.push(q); return { form: q.form, version: q.version, values: { voiceId: q.autoValues.voiceId } }; } });
  await runClarifierExecution(asked);
  assert.equal(seen.length, 1);
  assert.equal(seen[0].form, 'promo-voice', 'the MOCK_ASK_FORM line raises the real form');
  const unattended = await clarifierCtx('promoVoice', { askImpl: undefined });
  await runClarifierExecution(unattended);
  const file = JSON.parse(await readFile(unattended.outputs.answers.path, 'utf8'));
  assert.equal(file.form, 'promo-voice');
  assert.equal(typeof file.values.voiceId, 'string');
  assert.equal(file.values.voiceId, seen[0].autoValues.voiceId);
});

test('the brand guide fields show only for "My brand guide or reference"; nothing is approved by default', () => {
  const vis = (values) => visibleFields(SETUP.layout, values);
  assert.ok(!vis({ ...SETUP_DEFAULTS }).includes('brandReference'));
  assert.ok(vis({ ...SETUP_DEFAULTS, brand: 'My brand guide or reference' }).includes('brandReference'));
  assert.ok(vis({ ...SETUP_DEFAULTS, brand: 'My brand guide or reference' }).includes('brandNotes'));
  assert.equal('mascots' in autoAnswer(SETUP, {}), false);
});

test('promo-setup: a guide attached on New run or named in the request is the default reference, unattended and Away too', async () => {
  const dir = await scratch();
  const data = { defaultBrand: 'My brand guide or reference', defaultReference: 'extras/brand-guide.pdf\nhttps://acme.example/brand' };
  const r = await prepareFormAsk({ agentMeta: REGISTRY.promoSetup, payload: { form: 'promo-setup', data }, cwd: dir, pipelineDir: dir, askId: 'clarify-n_setup-1', env: {} });
  assert.equal(r.ok, true, JSON.stringify(r.errors));
  assert.equal(r.ask.answerSchema.properties.brand.default, 'My brand guide or reference', 'the form opens on the guide');
  const auto = autoAnswer(SETUP, data);
  assert.equal(auto.brand, 'My brand guide or reference');
  assert.equal(auto.brandReference, 'extras/brand-guide.pdf\nhttps://acme.example/brand');
  const none = autoAnswer(SETUP, {});
  assert.deepEqual([none.brand, none.brandReference], ['Creative freedom', undefined]);
  assert.equal(checkAskData(SETUP, { defaultBrand: 'Creative freedom' }).ok, false, 'defaultBrand only ever names the guide');
});

test('promo-setup asks nothing about the mascot: the brand step asks once Worca has looked', () => {
  const fields = [...Object.keys(SETUP.answer.properties), ...visibleFields(SETUP.layout, { ...SETUP_DEFAULTS, audio: NARRATED })];
  assert.deepEqual(fields.filter((f) => /mascot/i.test(f)), []);
  assert.doesNotMatch(JSON.stringify(SETUP.data), /image/i);
  for (const f of ['brand', 'brandReference', 'brandNotes', 'music']) assert.doesNotMatch(JSON.stringify(item(SETUP, f)), /\u2014/, f);
});

test('normalizeSetup: the brand answer maps, and the setup carries no mascot fields', async () => {
  const { normalizeSetup, DEFAULT_SETUP } = await import('../scripts/promo-common.mjs');
  assert.deepEqual([DEFAULT_SETUP.brand, DEFAULT_SETUP.brandReference, DEFAULT_SETUP.brandNotes], ['freedom', '', '']);
  assert.deepEqual(Object.keys(normalizeSetup({ mascots: true, mascotSource: 'Design one for me' })).filter((k) => /mascot/i.test(k)), []);
  assert.equal(normalizeSetup({ brand: 'My brand guide or reference' }).brand, 'guide');
  assert.equal(normalizeSetup({ brand: 'Creative freedom' }).brand, 'freedom');
});
