import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdir, writeFile, readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { runScriptExecution } from '../src/core/graph/script-runner.mjs';
import { loadScriptRegistry } from '../src/core/script-registry.mjs';
import { probePython } from '../src/core/graph/python-probe.mjs';
import { tmpDir } from './helpers/tmp.mjs';

const REG = loadScriptRegistry({ userScriptsDir: null });
const GEN = 'Generate narration audio (ElevenLabs)';
const KEY = 'sk-test-SECRET-1234567890';

const DECK = `<!DOCTYPE html><html><head><meta charset="utf-8"></head><body>
<deck-stage width="1920" height="1080">
<section data-label="a"><h1>One</h1></section>
<section data-label="b"><h1>Two</h1></section>
<section data-label="c" data-deck-skip><h1>Skipped</h1></section>
</deck-stage>
<script type="application/json" id="speaker-notes">["Welcome to the deck.", "Here is the second point.", ""]</script>
<script src="deck-stage.js"></script>
</body></html>`;

async function fixture({ answers } = {}) {
  const pdir = tmpDir('worca-deckopt-');
  await mkdir(join(pdir, 'deck'), { recursive: true });
  await mkdir(join(pdir, 'deck-narration'), { recursive: true });
  await writeFile(join(pdir, 'deck', 'deck.html'), DECK, 'utf8');
  await writeFile(join(pdir, 'deck', 'deck-stage.js'), 'window.__stage = 1;\n', 'utf8');
  await writeFile(join(pdir, 'deck-narration', 'deck-narration.js'), 'window.__engine = 1;\n', 'utf8');
  await writeFile(join(pdir, 'deck-manifest.md'), '# Deck manifest\nMode: live   Slides: 2\n', 'utf8');
  if (answers !== undefined) await writeFile(join(pdir, 'deck-outputs.json'), JSON.stringify(answers), 'utf8');
  return pdir;
}

function ctxFor(key, pdir, { secretEnv } = {}) {
  const meta = REG[key];
  const bindings = { built: { path: join(pdir, 'deck-manifest.md') } };
  const report = join(pdir, `${key}-report.md`);
  return {
    node: { id: `n_${key}`, kind: 'script', key },
    ordinal: 1,
    ports: { inputs: meta.inputs, outputs: meta.outputs },
    bindings,
    outputs: { report: { path: report }, findings: { path: report } },
    verdict: { path: join(pdir, `${key}.json`) },
    pipelineDir: pdir,
    projectDir: pdir,
    runCtx: { pipelineDir: pdir, projectDir: pdir, secretEnv },
    script: { meta, runtime: meta.runtime, file: meta.scriptPath, params: {}, timeoutMs: 120000 },
    claudeOpts: {},
    onEvent: () => {},
  };
}

const values = (over) => ({ form: 'deck-outputs', version: 1, values: {
  deliverables: 'PDF + standalone HTML', audio: 'No audio', voiceId: '', apiKey: '', ...over } });

async function withPython(t) {
  const py = await probePython();
  if (!py.ok) { t.skip(`no python on this host: ${py.reason}`); return false; }
  return true;
}

async function fakeElevenLabs({ status = 200 } = {}) {
  const seen = [];
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      seen.push({ url: req.url, key: req.headers['xi-api-key'], body: JSON.parse(body || '{}') });
      res.writeHead(status, { 'Content-Type': 'audio/mpeg' });
      res.end(status === 200 ? Buffer.from('FAKE-MP3-BYTES') : 'nope');
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { seen, base: `http://127.0.0.1:${server.address().port}`, close: () => new Promise((r) => server.close(r)) };
}

async function everyFileUnder(dir) {
  const out = [];
  for (const e of await readdir(dir, { withFileTypes: true, recursive: true })) {
    if (e.isFile()) out.push(join(e.parentPath ?? e.path, e.name));
  }
  return out;
}

test('a voice key typed for a deck reaches only the voice service: the deck gets its clips, and no file and no result holds the key', async (t) => {
  if (!(await withPython(t))) return;
  const api = await fakeElevenLabs();
  const saved = { base: process.env.WORCA_DECK_ELEVENLABS_BASE };
  process.env.WORCA_DECK_ELEVENLABS_BASE = api.base;
  const pdir = await fixture({ answers: values({ audio: GEN, voiceId: 'voice-1', apiKey: '[typed]' }) });
  try {
    const res = await runScriptExecution(ctxFor('deckAudio', pdir, { secretEnv: { WORCA_DECK_ELEVENLABS_API_KEY: KEY } }));
    assert.deepEqual(res.verdict.issues, [], JSON.stringify(res.verdict));
    assert.equal(api.seen.length, 2);
    assert.equal(api.seen[0].key, KEY);
    assert.equal(api.seen[0].body.text, 'Welcome to the deck.');

    const audio = await readFile(join(pdir, 'deck', 'narration-audio.js'), 'utf8');
    const clips = JSON.parse(audio.slice(audio.indexOf('{'), audio.lastIndexOf('}') + 1));
    assert.deepEqual(Object.keys(clips).sort(), ['0:0', '1:0']);
    assert.ok(clips['0:0'].startsWith('data:audio/mpeg;base64,'));
    const script = await readFile(join(pdir, 'deck', 'narration-script.js'), 'utf8');
    assert.match(script, /Here is the second point\./);

    const deck = await readFile(join(pdir, 'deck', 'deck.html'), 'utf8');
    for (const src of ['narration-script.js', 'narration-audio.js', 'deck-narration.js']) {
      assert.ok(deck.includes(`<script src="${src}"></script>`), `${src} is wired into the deck`);
    }

    assert.ok(!JSON.stringify(res).includes(KEY));
    for (const f of await everyFileUnder(pdir)) {
      assert.ok(!(await readFile(f, 'utf8').catch(() => '')).includes(KEY), `${f} must not contain the API key`);
    }
  } finally {
    await api.close();
    if (saved.base === undefined) delete process.env.WORCA_DECK_ELEVENLABS_BASE; else process.env.WORCA_DECK_ELEVENLABS_BASE = saved.base;
  }
});

