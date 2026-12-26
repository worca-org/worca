import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, writeFile, readFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { runScriptExecution } from '../src/core/graph/script-runner.mjs';
import { loadScriptRegistry } from '../src/core/script-registry.mjs';
import { probePython } from '../src/core/graph/python-probe.mjs';
import { checkRows } from './helpers/rows.mjs';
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

test('live references the bundle cannot inline are blocking findings (sibling, remote img, src+body, spaced src=, CSS url(), unbalanced <!--)', async (t) => {
  const py = await probePython();
  if (!py.ok) return t.skip(`no python on this host: ${py.reason}`);

  await checkRows([
    { name: 'a deck that still reaches for a sibling it cannot inline is a blocking finding', run: async () => {
      const { pdir, deck } = await fixtureDeck();
      await writeFile(join(pdir, 'deck-manifest.md'), '# Deck manifest\nMode: live   Slides: 1\n', 'utf8');
      const html = await readFile(join(deck, 'deck.html'), 'utf8');
      await writeFile(join(deck, 'deck.html'),
        html.replace('</body>', '<script src="https://cdn.example.com/x.js"></script>\n</body>'), 'utf8');

      const res = await runScriptExecution(ctxFor(pdir));
      assert.ok(res.verdict.issues.length > 0, 'a remote script must block');
      assert.ok(res.verdict.issues.some((i) => /cdn\.example\.com/.test(i.detail || '')),
        JSON.stringify(res.verdict.issues));
    } },

    { name: 'a remote <img src> is a blocking finding, not a silent CDN reach', run: async () => {
      const { pdir, deck } = await fixtureDeck();
      await writeFile(join(pdir, 'deck-manifest.md'), '# Deck manifest\nMode: live   Slides: 1\n', 'utf8');
      const html = await readFile(join(deck, 'deck.html'), 'utf8');
      await writeFile(join(deck, 'deck.html'),
        html.replace('<p>after</p>', '<img src="https://cdn.example.com/a.png" alt="remote"><p>after</p>'), 'utf8');

      const res = await runScriptExecution(ctxFor(pdir));
      assert.ok(res.verdict.issues.some((i) => /cdn\.example\.com\/a\.png/.test(i.detail || '')),
        `a remote image must be reported: ${JSON.stringify(res.verdict.issues)}`);
      const out = await readFile(join(deck, 'deck.standalone.html'), 'utf8');
      assert.ok(out.includes('https://cdn.example.com/a.png'),
        'the remote URL is left as written — it is reported, not rewritten');
    } },

    { name: 'a <script src> that also carries a body is still reported as live', run: async () => {
      const { pdir, deck } = await fixtureDeck();
      await writeFile(join(pdir, 'deck-manifest.md'), '# Deck manifest\nMode: live   Slides: 1\n', 'utf8');
      await writeFile(join(deck, 'present.js'), 'window.__present = 1;\n', 'utf8');
      const html = await readFile(join(deck, 'deck.html'), 'utf8');
      await writeFile(join(deck, 'deck.html'), html.replace('</body>',
        '<script src="present.js">console.log("ignored by every browser");</script>\n</body>'), 'utf8');

      const res = await runScriptExecution(ctxFor(pdir));
      assert.ok(res.verdict.issues.some((i) => /still reaches for a sibling/i.test(i.title || '')),
        `a src-plus-body script is a live reference: ${JSON.stringify(res.verdict.issues)}`);
    } },
    { name: 'a live script with spaces around src= is caught, not erased', run: async () => {
      const { pdir, deck } = await fixtureDeck();
      let html = await readFile(join(deck, 'deck.html'), 'utf8');
      html = html.replace('</body>', '<script src = "gone.js">console.log(1)</script>\n</body>');
      await writeFile(join(deck, 'deck.html'), html, 'utf8');

      const res = await runScriptExecution(ctxFor(pdir));
      const blocking = res.verdict.issues.filter((i) => ['critical', 'major'].includes(i.severity));
      assert.ok(blocking.length > 0, 'a live external script was certified self-contained');
    } },
    { name: 'a CSS url() that is remote, or missing, blocks the bundle', run: async () => {
      const { pdir, deck } = await fixtureDeck();
      let html = await readFile(join(deck, 'deck.html'), 'utf8');
      html = html.replace('<style>', '<style>@font-face{font-family:Y;src:url("https://fonts.gstatic.com/p.woff2")}'
        + ' .hero{background:url("missing-hero.png")}');
      await writeFile(join(deck, 'deck.html'), html, 'utf8');

      const res = await runScriptExecution(ctxFor(pdir));
      const details = res.verdict.issues.map((i) => i.detail).join('\n');
      assert.match(details, /fonts\.gstatic\.com/, 'a CDN webfont was certified self-contained');
      assert.match(details, /missing-hero\.png/, 'a missing background image was certified self-contained');
    } },

    { name: 'an inlined payload containing an unbalanced <!-- cannot hide a live reference', run: async () => {
      const { pdir, deck } = await fixtureDeck();
      await writeFile(join(pdir, 'deck-manifest.md'), '# Deck manifest\nMode: live   Slides: 1\n', 'utf8');
      await writeFile(join(deck, 'odd.js'), 'var opener = "<!--";\n', 'utf8');
      await writeFile(join(deck, 'present.js'), 'window.__present = 1;\n', 'utf8');
      const html = await readFile(join(deck, 'deck.html'), 'utf8');
      await writeFile(join(deck, 'deck.html'), html.replace('</body>',
        '<script src="odd.js"></script>\n'
        + '<script src="present.js">console.log("live");</script>\n'
        + '<!-- a later, perfectly ordinary comment -->\n</body>'), 'utf8');

      const res = await runScriptExecution(ctxFor(pdir));
      const out = await readFile(join(deck, 'deck.standalone.html'), 'utf8');
      assert.ok(out.includes('var opener = "<!--"'), 'the fixture no longer carries the unbalanced token');
      assert.ok(res.verdict.issues.some((i) => /still reaches for a sibling/i.test(i.title || '')),
        `the live reference between the two tokens was swallowed: ${JSON.stringify(res.verdict.issues)}`);
    } },
  ]);
});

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

test('deckBundle: clean bundles (inlining, spellings, MIME, data: refs, manifest summary) verify clean', async (t) => {
  const py = await probePython();
  if (!py.ok) return t.skip(`no python on this host: ${py.reason}`);

  await checkRows([
    { name: 'deckBundle inlines a deck into one file and verifies clean despite a full script tag in inlined source', run: async () => {
      const { pdir, deck } = await fixtureDeck();
      await writeFile(join(pdir, 'deck-manifest.md'), '# Deck manifest\nMode: live   Slides: 1\n', 'utf8');
      const res = await runScriptExecution(ctxFor(pdir));
      const out = await readFile(join(deck, 'deck.standalone.html'), 'utf8');

      await checkRows([
        { name: 'deckBundle inlines a deck into one file and reports it clean', run: () => {
          assert.deepEqual(res.verdict.issues, [], JSON.stringify(res.verdict));
          assert.ok(out.includes('window.__kit = 1;'), 'deck-stage.js was not inlined');
          assert.ok(out.includes('window.__enhance = 1;'), 'deck-enhance.js was not inlined');
          assert.ok(out.includes('data:image/png;base64,'), 'the image was not embedded');
          assert.ok(!/<img[^>]+src=("|')logo\.png/.test(out), 'the img still points at a sibling');
          assert.match(out, /<img src="data:image\/png;base64,[^"]*" alt="logo" class="mark">/,
            'the img tag was truncated — attributes after src (or the closing ">") were dropped');
          assert.ok(out.includes('<p>after</p>'), 'the sibling element after <img> was swallowed');
        } },
        { name: 'a correct bundle verifies clean even though its inlined source contains a full script tag', run: () => {
          assert.ok(out.includes('<script src="narration-audio.js"></script>'),
            'the fixture no longer exercises the trap — the commented-out tag is gone');
          assert.deepEqual(res.verdict.issues, [], 'a correct bundle must not be reported as non-standalone');
        } },
      ]);
    } },
    { name: 'self-contained data: refs and quoted links inside CSS never block', run: async () => {
      await checkRows([
        { name: 'a data: script src and stylesheet href are already self-contained and never block', run: async () => {
          const { pdir, deck } = await fixtureDeck();
          await writeFile(join(pdir, 'deck-manifest.md'), '# Deck manifest\nMode: live   Slides: 1\n', 'utf8');
          const html = await readFile(join(deck, 'deck.html'), 'utf8');
          await writeFile(join(deck, 'deck.html'), html.replace('</body>',
            '<script src="data:text/javascript,window.__data=1;"></script>\n'
            + '<link rel="stylesheet" href="data:text/css,body{color:red}">\n</body>'), 'utf8');

          const res = await runScriptExecution(ctxFor(pdir));
          assert.deepEqual(res.verdict.issues, [], JSON.stringify(res.verdict));
        } },
        { name: 'a link quoted inside a stylesheet is not a live reference', run: async () => {
          const { pdir, deck } = await fixtureDeck();
          await writeFile(join(deck, 'theme.css'),
            '/* usage: <link rel="stylesheet" href="theme.css"> */\n.ok{color:red}\n', 'utf8');
          let html = await readFile(join(deck, 'deck.html'), 'utf8');
          html = html.replace('<style>', '<link rel="stylesheet" href="theme.css"><style>');
          await writeFile(join(deck, 'deck.html'), html, 'utf8');

          const res = await runScriptExecution(ctxFor(pdir));
          const out = await readFile(join(deck, 'deck.standalone.html'), 'utf8');
          assert.match(out, /\.ok\{color:red\}/, 'the sheet was not inlined');
          assert.deepEqual(res.verdict.issues, [], JSON.stringify(res.verdict));
        } },
      ]);
    } },
    { name: 'local references inline however spelled, with stylesheet-relative url() and real MIME types', run: async () => {
      await checkRows([
        { name: 'a relative reference that stays inside the deck folder still inlines', run: async () => {
          const { pdir, deck } = await fixtureDeck();
          await writeFile(join(pdir, 'deck-manifest.md'), '# Deck manifest\nMode: live   Slides: 1\n', 'utf8');
          await mkdir(join(deck, 'vendor'), { recursive: true });
          await writeFile(join(deck, 'vendor', 'in.js'), 'window.__inside = 1;\n', 'utf8');
          const html = await readFile(join(deck, 'deck.html'), 'utf8');
          await writeFile(join(deck, 'deck.html'), html.replace('</body>',
            '<script src="vendor/../vendor/in.js"></script>\n</body>'), 'utf8');

          const res = await runScriptExecution(ctxFor(pdir));
          assert.deepEqual(res.verdict.issues, [], JSON.stringify(res.verdict.issues));
          const out = await readFile(join(deck, 'deck.standalone.html'), 'utf8');
          assert.ok(out.includes('window.__inside = 1;'), 'an in-folder `..` hop was refused');
        } },

        { name: 'an unquoted <img src> and local audio/video sources are inlined', run: async () => {
          const { pdir, deck } = await fixtureDeck();
          await writeFile(join(pdir, 'deck-manifest.md'), '# Deck manifest\nMode: live   Slides: 1\n', 'utf8');
          await writeFile(join(deck, 'tone.mp3'), 'ID3-TONE-BYTES', 'utf8');
          await writeFile(join(deck, 'clip.mp4'), 'FTYP-CLIP-BYTES', 'utf8');
          const html = await readFile(join(deck, 'deck.html'), 'utf8');
          await writeFile(join(deck, 'deck.html'), html
            .replace('<img src="logo.png" alt="logo" class="mark">', '<img src=logo.png alt="logo" class="mark">')
            .replace('</body>', '<audio src="tone.mp3" controls></audio>\n'
              + '<video controls><source src=\'clip.mp4\' type="video/mp4"></video>\n</body>'), 'utf8');

          const res = await runScriptExecution(ctxFor(pdir));
          assert.deepEqual(res.verdict.issues, [], JSON.stringify(res.verdict.issues));
          const out = await readFile(join(deck, 'deck.standalone.html'), 'utf8');
          assert.match(out, /<img src="data:image\/png;base64,[^"]*" alt="logo" class="mark">/,
            'an unquoted <img src> was not inlined (or the tag was truncated)');
          assert.ok(out.includes(`data:audio/mpeg;base64,${Buffer.from('ID3-TONE-BYTES').toString('base64')}`),
            'a local <audio src> was not inlined');
          assert.ok(out.includes(`data:video/mp4;base64,${Buffer.from('FTYP-CLIP-BYTES').toString('base64')}`),
            'a <source src> inside <video> was not inlined');
          assert.ok(out.includes('controls></audio>'), 'the <audio> tag lost its later attributes');
        } },
        { name: 'a stylesheet link is inlined however its href is spelled', run: async () => {
          const { pdir, deck } = await fixtureDeck();
          await writeFile(join(deck, 'theme.css'), '.from-sheet{color:rebeccapurple}', 'utf8');
          let html = await readFile(join(deck, 'deck.html'), 'utf8');
          html = html.replace('<style>', '<link rel=stylesheet href=theme.css><style>');
          await writeFile(join(deck, 'deck.html'), html, 'utf8');

          const res = await runScriptExecution(ctxFor(pdir));
          const out = await readFile(join(deck, 'deck.standalone.html'), 'utf8');
          assert.match(out, /\.from-sheet/, 'the unquoted-href stylesheet was not inlined');
          assert.doesNotMatch(out, /<link[^>]*theme\.css/i, 'a dead <link> survived');
          assert.deepEqual(res.verdict.issues, [], JSON.stringify(res.verdict));
        } },
        { name: 'a linked stylesheet resolves its url() refs against its own folder', run: async () => {
          const { pdir, deck } = await fixtureDeck();
          await mkdir(join(deck, 'css', 'fonts'), { recursive: true });
          await mkdir(join(deck, 'img'), { recursive: true });
          await writeFile(join(deck, 'css', 'fonts', 'I.woff2'), 'woff2-bytes');
          await writeFile(join(deck, 'img', 'a.png'), 'png-bytes');
          await writeFile(join(deck, 'css', 'theme.css'),
            '@font-face{font-family:I;src:url("fonts/I.woff2")}\nbody{background:url("../img/a.png")}\n', 'utf8');
          let html = await readFile(join(deck, 'deck.html'), 'utf8');
          html = html.replace('<style>', '<link rel="stylesheet" href="css/theme.css"><style>');
          await writeFile(join(deck, 'deck.html'), html, 'utf8');

          const res = await runScriptExecution(ctxFor(pdir));
          const out = await readFile(join(deck, 'deck.standalone.html'), 'utf8');

          assert.ok(out.includes(Buffer.from('woff2-bytes').toString('base64')),
            'the sheet\'s own-folder webfont was not embedded');
          assert.ok(out.includes(Buffer.from('png-bytes').toString('base64')),
            'a ../ reference that stays inside deck/ was not embedded');
          assert.deepEqual(res.verdict.issues, [], JSON.stringify(res.verdict));
        } },
        { name: 'every media type the matcher reaches gets a real MIME type', run: async () => {
          const { pdir, deck } = await fixtureDeck();
          const media = { 'a.m4a': 'audio/mp4', 'a.wav': 'audio/wav', 'a.ogg': 'audio/ogg',
            'v.webm': 'video/webm', 'i.avif': 'image/avif' };
          for (const name of Object.keys(media)) await writeFile(join(deck, name), `bytes-of-${name}`);
          let html = await readFile(join(deck, 'deck.html'), 'utf8');
          html = html.replace('<h1>One</h1>', '<h1>One</h1>'
            + '<audio src="a.m4a"></audio><audio src="a.wav"></audio><audio src="a.ogg"></audio>'
            + '<video><source src="v.webm"></video><img src="i.avif">');
          await writeFile(join(deck, 'deck.html'), html, 'utf8');

          const res = await runScriptExecution(ctxFor(pdir));
          const out = await readFile(join(deck, 'deck.standalone.html'), 'utf8');
          for (const [name, mime] of Object.entries(media)) {
            assert.ok(out.includes(`data:${mime};base64,`), `${name} was not embedded as ${mime}`);
          }
          assert.ok(!out.includes('application/octet-stream'), 'a media file fell back to octet-stream');
          assert.deepEqual(res.verdict.issues, [], JSON.stringify(res.verdict));
        } },
      ]);
    } },
    { name: 'the manifest slide count reaches the summary; a useless manifest never fails the card', run: async () => {
      await checkRows([
        { name: 'the slide count from the bound manifest reaches the summary', run: async () => {
          const { pdir } = await fixtureDeck();
          await writeFile(join(pdir, 'deck-manifest.md'),
            '# Deck manifest\nMode: both   Slides: 14   Kit: 1.2.0\n', 'utf8');

          const res = await runScriptExecution(ctxFor(pdir));
          assert.deepEqual(res.verdict.issues, [], JSON.stringify(res.verdict.issues));
          assert.match(res.summary, /14 slide\(s\)/, `the manifest slide count is missing: ${res.summary}`);
        } },
        { name: 'an unbound, absent or unparseable manifest never fails the card', run: async () => {
          for (const variant of ['unbound', 'absent', 'unparseable']) {
            const { pdir } = await fixtureDeck();
            if (variant === 'unparseable') {
              await writeFile(join(pdir, 'deck-manifest.md'), 'nothing about slides here\n', 'utf8');
            }
            const res = await runScriptExecution(ctxFor(pdir, variant === 'unbound' ? { bindings: {} } : {}));
            assert.deepEqual(res.verdict.issues, [], `${variant}: ${JSON.stringify(res.verdict.issues)}`);
            assert.match(res.summary, /self-contained/, `${variant}: ${res.summary}`);
            assert.doesNotMatch(res.summary, /slide\(s\)/, `${variant}: invented a slide count`);
          }
        } },
      ]);
    } },
  ]);
});

test("the export agent's prose gate agrees with the card on the same file", async (t) => {
  const py = await probePython();
  if (!py.ok) return t.skip(`no python on this host: ${py.reason}`);

  const agent = await readFile(new URL('../agents/worca-cc-deck-export.md', import.meta.url), 'utf8');
  const m = /python3 - "\$PWD\/deck\/deck\.standalone\.html" <<'PY'\n([\s\S]*?)\nPY\n/.exec(agent);
  assert.ok(m, 'the export agent no longer carries a python verification heredoc to check');
  const gate = (file) => spawnSync(py.command[0], [...py.command.slice(1), '-c', m[1], file], { encoding: 'utf8' });

  const clean = await fixtureDeck();
  await writeFile(join(clean.pdir, 'deck-manifest.md'), '# Deck manifest\nMode: live   Slides: 1\n', 'utf8');
  const cleanRes = await runScriptExecution(ctxFor(clean.pdir));
  const cleanGate = gate(join(clean.deck, 'deck.standalone.html'));
  assert.deepEqual(cleanRes.verdict.issues, [], JSON.stringify(cleanRes.verdict.issues));
  assert.equal(cleanGate.status, 0, `the agent's gate fails a bundle the card passes: ${cleanGate.stdout}${cleanGate.stderr}`);
  assert.match(cleanGate.stdout, /live scripts: 0 live stylesheets: 0/);

  const dirty = await fixtureDeck();
  await writeFile(join(dirty.pdir, 'deck-manifest.md'), '# Deck manifest\nMode: live   Slides: 1\n', 'utf8');
  await writeFile(join(dirty.deck, 'present.js'), 'window.__present = 1;\n', 'utf8');
  const html = await readFile(join(dirty.deck, 'deck.html'), 'utf8');
  await writeFile(join(dirty.deck, 'deck.html'), html
    .replace('</head>', '<link rel="preload stylesheet" href="https://cdn.example.com/f.css"></head>')
    .replace('</body>', '<script src=present.js>console.log("live");</script>\n</body>'), 'utf8');

  const dirtyRes = await runScriptExecution(ctxFor(dirty.pdir));
  const dirtyGate = gate(join(dirty.deck, 'deck.standalone.html'));
  assert.ok(dirtyRes.verdict.issues.length > 0, 'the card must block this deck');
  assert.equal(dirtyGate.status, 1, `the agent's gate passed a deck the card blocks: ${dirtyGate.stdout}${dirtyGate.stderr}`);
  assert.match(dirtyGate.stdout, /live scripts: 1 live stylesheets: 1/,
    `the agent's gate must see both: ${dirtyGate.stdout}`);
});
