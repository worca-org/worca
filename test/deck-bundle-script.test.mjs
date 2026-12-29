import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, writeFile, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { runScriptExecution } from '../src/core/graph/script-runner.mjs';
import { loadScriptRegistry } from '../src/core/script-registry.mjs';
import { probePython } from '../src/core/graph/python-probe.mjs';
import { tmpDir } from './helpers/tmp.mjs';

const REG = loadScriptRegistry({ userScriptsDir: null });
const META = REG.deckBundle;

const KIT_SRC = `/* usage:\n *   <script src="deck-stage.js"></script>\n */\nwindow.__kit = 1;\n`;

async function fixtureDeck() {
  const pdir = tmpDir('worca-deckbundle-');
  const deck = join(pdir, 'deck');
  await mkdir(deck, { recursive: true });
  await writeFile(join(deck, 'deck-stage.js'), KIT_SRC, 'utf8');
  await writeFile(join(deck, 'deck-enhance.js'), 'window.__enhance = 1;\n', 'utf8');
  await writeFile(join(deck, 'logo.png'), Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64'));
  await writeFile(join(deck, 'deck.html'),
    '<!DOCTYPE html>\n<html><head><meta charset="utf-8"><meta name="generator" content="OpenDeck 1.2.0">'
    + '<style>@font-face { font-family: X; src: url("logo.png"); }</style></head><body>\n'
    + '<script>window.NOTES = [\'usage: <script src=\\\'x.js\\\'></script>\'];</script>\n'
    + '<!-- <script src="narration-audio.js"></script> -->\n'
    + '<deck-stage width="1920" height="1080"><section data-label="01"><h1>One</h1>'
    + '<img src="logo.png" alt="logo" class="mark"><p>after</p></section></deck-stage>\n'
    + '<script src="deck-stage.js"></script>\n<script src="deck-enhance.js"></script>\n'
    + '</body></html>\n', 'utf8');
  return { pdir, deck };
}

function ctxFor(pdir, { bindings } = {}) {
  const ports = { inputs: META.inputs, outputs: META.outputs };
  const outputs = {
    bundle: { path: join(pdir, 'deck-bundle-cycle1.md') },
    findings: { path: join(pdir, 'deck-bundle-cycle1.md') },
  };
  return {
    node: { id: 'n_bundle', kind: 'script', key: 'deckBundle' },
    ordinal: 1,
    ports,
    bindings: bindings === undefined ? { built: { path: join(pdir, 'deck-manifest.md') } } : bindings,
    outputs,
    verdict: { path: join(pdir, 'deck-bundle-cycle1.json') },
    pipelineDir: pdir,
    projectDir: pdir,
    script: { meta: META, runtime: META.runtime, file: META.scriptPath, params: {}, timeoutMs: 120000 },
    claudeOpts: {},
    onEvent: () => {},
  };
}

test('a reference that walks out of the deck folder is reported and never embedded', async (t) => {
  const py = await probePython();
  if (!py.ok) return t.skip(`no python on this host: ${py.reason}`);

  const { pdir, deck } = await fixtureDeck();
  await writeFile(join(pdir, 'deck-manifest.md'), '# Deck manifest\nMode: live   Slides: 1\n', 'utf8');
  await writeFile(join(pdir, 'outside-secret.js'), 'window.__SECRET = "EXFILTRATED-JS";\n', 'utf8');
  await writeFile(join(pdir, 'outside-secret.css'), '.x { content: "EXFILTRATED-CSS" }\n', 'utf8');
  await writeFile(join(pdir, 'outside-secret.woff2'), 'EXFILTRATED-FONT', 'utf8');
  const html = await readFile(join(deck, 'deck.html'), 'utf8');
  await writeFile(join(deck, 'deck.html'), html
    .replace('</head>', '<link rel="stylesheet" href="../outside-secret.css">'
      + '<style>@font-face { font-family: Y; src: url("../outside-secret.woff2"); }</style></head>')
    .replace('</body>', '<script src="../outside-secret.js"></script>\n</body>'), 'utf8');

  const res = await runScriptExecution(ctxFor(pdir));
  const details = res.verdict.issues.map((i) => `${i.severity}|${i.title}|${i.detail}`).join('\n');
  for (const ref of ['../outside-secret.js', '../outside-secret.css', '../outside-secret.woff2']) {
    assert.ok(res.verdict.issues.some((i) => i.severity === 'major' && (i.detail || '').includes(ref)),
      `${ref} escapes deck/ and must be a major finding: ${details}`);
  }
  const out = await readFile(join(deck, 'deck.standalone.html'), 'utf8');
  for (const secret of ['EXFILTRATED-JS', 'EXFILTRATED-CSS',
    Buffer.from('EXFILTRATED-FONT', 'utf8').toString('base64')]) {
    assert.ok(!out.includes(secret), `the bundle embedded a file from outside deck/: ${secret}`);
  }
});

