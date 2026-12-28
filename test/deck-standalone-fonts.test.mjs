import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { writeFile, readFile, rm, cp } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkRows } from './helpers/rows.mjs';
import { tmpDir } from './helpers/tmp.mjs';

const run = promisify(execFile);
const KIT = fileURLToPath(new URL('../assets/deck-kit/', import.meta.url));

async function deckDir() {
  const dir = tmpDir('worca-standalone-');
  for (const f of ['deck-stage.js', 'deck-enhance.js', 'deck-export.js', 'build-standalone.mjs']) {
    await cp(join(KIT, f), join(dir, f));
  }
  await writeFile(join(dir, 'brand.woff2'), Buffer.from('woff2-bytes-here'));
  await writeFile(join(dir, 'grain.png'), Buffer.from('89504e470d0a1a0a', 'hex'));
  await writeFile(join(dir, 'deck.html'), `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="generator" content="OpenDeck 1.1.0"><title>D</title>
<style>
  @font-face { font-family:Brand; src:url('brand.woff2') format('woff2'); }
  section { font-family:Brand, system-ui; background-image:url("grain.png"); }
</style></head><body>
<deck-stage width="1920" height="1080">
  <section data-label="01"><h1>One</h1></section>
</deck-stage>
<script src="deck-stage.js"></script>
<script src="deck-enhance.js"></script>
<script src="deck-export.js"></script>
</body></html>
`, 'utf8');
  return dir;
}

test('build-standalone: CSS url() embedding (inline/uppercase/two-format/linked/quoted) never touches inlined JS', async () => {
  await checkRows([
    { name: 'the bundler embeds url() assets from the deck\'s own inline <style>', run: async () => {
      const dir = await deckDir();
      try {
        await run('node', [join(dir, 'build-standalone.mjs'), join(dir, 'deck.html'), '--out', join(dir, 'out.html')]);
        const out = await readFile(join(dir, 'out.html'), 'utf8');

        assert.doesNotMatch(out, /url\(\s*['"]?brand\.woff2/, 'the webfont is still a relative path');
        assert.doesNotMatch(out, /url\(\s*['"]?grain\.png/, 'the background image is still a relative path');
        assert.match(out, /data:font\/woff2;base64,/, 'the font is embedded');
        assert.match(out, /data:image\/png;base64,/, 'the image is embedded');
        assert.doesNotMatch(out, /<script src="[^"]+\.js"><\/script>/, 'and the kit is still inlined');
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    } },
    { name: 'an uppercase STYLE block survives url() embedding intact', run: async () => {
      const dir = await deckDir();
      try {
        let html = await readFile(join(dir, 'deck.html'), 'utf8');
        html = html.replace('</head>', '<STYLE>body { background-image:url("grain.png"); }</STYLE>\n</head>');
        await writeFile(join(dir, 'deck.html'), html, 'utf8');

        await run('node', [join(dir, 'build-standalone.mjs'), join(dir, 'deck.html'), '--out', join(dir, 'out.html')]);
        const out = await readFile(join(dir, 'out.html'), 'utf8');

        assert.doesNotMatch(out, /<\/STYLE\s*<\/style>/i, 'no duplicated close tag');
        assert.doesNotMatch(out, /url\(\s*["']?grain\.png/, 'and the url was still embedded');
        assert.match(out, /<STYLE>[\s\S]*?<\/STYLE>/, 'the block still opens and closes as it was written');
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    } },
    { name: 'a two-format @font-face embeds both faces, without one URL eating the other', run: async () => {
      const dir = await deckDir();
      try {
        await writeFile(join(dir, 'Inter.woff'), Buffer.from('woff-1-bytes'));
        await writeFile(join(dir, 'Inter.woff2'), Buffer.from('woff2-2-bytes'));
        let html = await readFile(join(dir, 'deck.html'), 'utf8');
        html = html.replace(
          "@font-face { font-family:Brand; src:url('brand.woff2') format('woff2'); }",
          "@font-face { font-family:Inter; src:url('Inter.woff') format('woff'), url('Inter.woff2') format('woff2'); }",
        );
        await writeFile(join(dir, 'deck.html'), html, 'utf8');

        await run('node', [join(dir, 'build-standalone.mjs'), join(dir, 'deck.html'), '--out', join(dir, 'out.html')]);
        const out = await readFile(join(dir, 'out.html'), 'utf8');

        const style = (out.match(/<style>[\s\S]*?<\/style>/i) || [''])[0];
        assert.doesNotMatch(style, /url\(\s*['"]?Inter\.woff/, 'a relative font path survived');
        assert.doesNotMatch(style, /base64,[A-Za-z0-9+/=]*2['"]/, 'one URL was substituted inside the other');
        assert.match(style, /data:font\/woff;base64,d29mZi0xLWJ5dGVz["']\)/, 'the woff face embeds its own bytes, and nothing more');
        assert.match(style, /data:font\/woff2;base64,d29mZjItMi1ieXRlcw/, 'the woff2 face embeds its own bytes');
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    } },
    { name: 'a linked stylesheet resolves its url() refs against its own folder', run: async () => {
      const dir = await deckDir();
      try {
        const { mkdir } = await import('node:fs/promises');
        await mkdir(join(dir, 'css', 'fonts'), { recursive: true });
        await writeFile(join(dir, 'css', 'fonts', 'I.woff2'), Buffer.from('nested-font'));
        await writeFile(join(dir, 'css', 'deck.css'),
          "@font-face { font-family:N; src:url('fonts/I.woff2') format('woff2'); }\n", 'utf8');
        let html = await readFile(join(dir, 'deck.html'), 'utf8');
        html = html.replace('<style>', '<link rel="stylesheet" href="css/deck.css">\n<style>');
        await writeFile(join(dir, 'deck.html'), html, 'utf8');

        await run('node', [join(dir, 'build-standalone.mjs'), join(dir, 'deck.html'), '--out', join(dir, 'out.html')]);
        const out = await readFile(join(dir, 'out.html'), 'utf8');
        const styles = (out.match(/<style>[\s\S]*?<\/style>/gi) || []).join('\n');
        assert.doesNotMatch(styles, /url\(\s*['"]?fonts\/I\.woff2/, 'the nested font is still a relative path');
        assert.match(styles, /data:font\/woff2;base64,bmVzdGVkLWZvbnQ/, 'it embeds the nested font bytes');
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    } },
    { name: 'a stylesheet link is inlined however its href is quoted', run: async () => {
      const dir = await deckDir();
      try {
        await writeFile(join(dir, 'extra.css'), '.from-linked-sheet { color: rebeccapurple; }', 'utf8');
        let html = await readFile(join(dir, 'deck.html'), 'utf8');
        html = html.replace('<title>D</title>', "<title>D</title><link rel='stylesheet' href='extra.css'>");
        await writeFile(join(dir, 'deck.html'), html, 'utf8');

        await run('node', [join(dir, 'build-standalone.mjs'), join(dir, 'deck.html'), '--out', join(dir, 'out.html')]);
        const out = await readFile(join(dir, 'out.html'), 'utf8');

        assert.match(out, /\.from-linked-sheet/, 'the single-quoted stylesheet was not inlined');
        assert.doesNotMatch(out, /<link\b[^>]*rel=["']?stylesheet[^>]*extra\.css/i,
          'the dead <link> survived into the standalone');
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    } },
    { name: 'style embedding never reaches into inlined JavaScript', run: async () => {
      const dir = await deckDir();
      try {
        await writeFile(join(dir, 'tricky.js'),
          'const doc = `<style id="deck-stage-print-page">`;\n'
          + 'const bg = "url(grain.png)";\nwindow.__t = doc + bg;\n', 'utf8');
        let html = await readFile(join(dir, 'deck.html'), 'utf8');
        html = html.replace('</body>',
          '<script src="tricky.js"></script>\n<style>footer{background-image:url("grain.png")}</style>\n</body>');
        await writeFile(join(dir, 'deck.html'), html, 'utf8');

        await run('node', [join(dir, 'build-standalone.mjs'), join(dir, 'deck.html'), '--out', join(dir, 'out.html')]);
        const out = await readFile(join(dir, 'out.html'), 'utf8');

        assert.match(out, /const bg = "url\(grain\.png\)"/, "the script's own source is left byte-for-byte alone");
        assert.match(out, /footer\{background-image:url\("data:image\/png;base64,/, 'while the real block is embedded');
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    } },
    { name: 'a document-wide rewrite never reaches code that inlining pasted in', run: async () => {
      const dir = await deckDir();
      try {
        await writeFile(join(dir, 'mentions.js'),
          'window.__EXAMPLE = \'<img src="grain.png">\';\n', 'utf8');
        let html = await readFile(join(dir, 'deck.html'), 'utf8');
        html = html
          .replace('<script src="deck-enhance.js"></script>', '<script src="mentions.js"></script>')
          .replace('</deck-stage>', '</deck-stage>\n<img src="grain.png" alt="">');
        await writeFile(join(dir, 'deck.html'), html, 'utf8');

        await run('node', [join(dir, 'build-standalone.mjs'), join(dir, 'deck.html'), '--out', join(dir, 'out.html')]);
        const out = await readFile(join(dir, 'out.html'), 'utf8');

        assert.match(out, /window\.__EXAMPLE = '<img src="grain\.png">'/,
          'the inlined source is left exactly as written');
        assert.match(out, /<img src="data:image\/png;base64,[^"]+" alt=""/,
          'while the real <img> is embedded');
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    } },
  ]);
});

test('build-standalone: local scripts inline however spelled, keep type, drop defer/async', async () => {
  await checkRows([
    { name: 'the bundler inlines local scripts however the tag is spelled', run: async () => {
      const dir = await deckDir();
      try {
        let html = await readFile(join(dir, 'deck.html'), 'utf8');
        html = html
          .replace('<script src="deck-stage.js"></script>', '<script src="deck-stage.js" defer></script>')
          .replace('<script src="deck-enhance.js"></script>', "<script src='deck-enhance.js'></script>")
          .replace('<script src="deck-export.js"></script>', '<script\n  src="deck-export.js"\n></script>');
        await writeFile(join(dir, 'deck.html'), html, 'utf8');

        const { stdout } = await run('node', [join(dir, 'build-standalone.mjs'), join(dir, 'deck.html'), '--out', join(dir, 'out.html')]);
        const out = await readFile(join(dir, 'out.html'), 'utf8');

        assert.doesNotMatch(out, /<script\b[^>]*\bsrc\s*=\s*["'][^"']+\.js["'][^>]*>\s*<\/script\s*>/i,
          `a live external script survived the bundle\n${stdout}`);
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    } },
    { name: 'the bundler preserves a script tag\'s type when it inlines it', run: async () => {
      const dir = await deckDir();
      try {
        await writeFile(join(dir, 'mod.js'), 'const scoped = 1; window.__mod = scoped;\n', 'utf8');
        let html = await readFile(join(dir, 'deck.html'), 'utf8');
        html = html.replace('</body>', '<script type="module" src="mod.js"></script>\n</body>');
        await writeFile(join(dir, 'deck.html'), html, 'utf8');

        await run('node', [join(dir, 'build-standalone.mjs'), join(dir, 'deck.html'), '--out', join(dir, 'out.html')]);
        const out = await readFile(join(dir, 'out.html'), 'utf8');

        assert.match(out, /<script type="module">/, 'the module stays a module');
        assert.match(out, /window\.__mod = scoped/, 'and its code was inlined');
        assert.doesNotMatch(out, /<script[^>]*\bsrc\s*=\s*["']mod\.js["']/, 'no live reference left');
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    } },
    { name: 'an uppercase script tag inlines cleanly, attributes intact', run: async () => {
      const dir = await deckDir();
      try {
        await writeFile(join(dir, 'up.js'), 'window.__up = 1;\n', 'utf8');
        let html = await readFile(join(dir, 'deck.html'), 'utf8');
        html = html.replace('</body>', '<SCRIPT TYPE="module" SRC="up.js"></SCRIPT>\n</body>');
        await writeFile(join(dir, 'deck.html'), html, 'utf8');

        await run('node', [join(dir, 'build-standalone.mjs'), join(dir, 'deck.html'), '--out', join(dir, 'out.html')]);
        const out = await readFile(join(dir, 'out.html'), 'utf8');

        assert.match(out, /window\.__up = 1/, 'the uppercase tag was inlined');
        assert.doesNotMatch(out, /<script T TYPE/, 'no tag-name fragment became an attribute');
        assert.match(out, /<script TYPE="module">/, 'and its real attribute survived');
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    } },
    { name: 'a decoy data-src attribute does not capture the script tag', run: async () => {
      const dir = await deckDir();
      try {
        await writeFile(join(dir, 'real.js'), 'window.__REAL = 1;', 'utf8');
        let html = await readFile(join(dir, 'deck.html'), 'utf8');
        html = html.replace('<script src="deck-enhance.js"></script>',
          '<script data-src="ignore.js" src="real.js"></script>');
        await writeFile(join(dir, 'deck.html'), html, 'utf8');

        const { stdout } = await run('node', [join(dir, 'build-standalone.mjs'), join(dir, 'deck.html'), '--out', join(dir, 'out.html')]);
        const out = await readFile(join(dir, 'out.html'), 'utf8');
        assert.match(out, /window\.__REAL/, `the real script was inlined:\n${stdout}`);
        assert.doesNotMatch(out, /<script[^>]*\ssrc\s*=\s*["']real\.js["']/i, 'and its tag no longer carries src');
        assert.doesNotMatch(out, /data-\s+src/i, 'the surviving attributes are not mangled');
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    } },
    { name: 'an unquoted src is inlined too, not left dead', run: async () => {
      const dir = await deckDir();
      try {
        await writeFile(join(dir, 'bare.js'), 'window.__BARE = 1;', 'utf8');
        let html = await readFile(join(dir, 'deck.html'), 'utf8');
        html = html.replace('<script src="deck-enhance.js"></script>', '<script src=bare.js></script>');
        await writeFile(join(dir, 'deck.html'), html, 'utf8');

        const { stdout } = await run('node', [join(dir, 'build-standalone.mjs'), join(dir, 'deck.html'), '--out', join(dir, 'out.html')]);
        const out = await readFile(join(dir, 'out.html'), 'utf8');
        assert.match(out, /window\.__BARE/, `inlined:\n${stdout}`);
        assert.doesNotMatch(out, /<script[^>]*\ssrc\s*=\s*bare\.js/i, 'no dead external reference survives');
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    } },
    { name: 'defer/async are dropped when a script is inlined, not carried through', run: async () => {
      const dir = await deckDir();
      try {
        let html = await readFile(join(dir, 'deck.html'), 'utf8');
        html = html
          .replace('<script src="deck-stage.js"></script>', '')
          .replace('<head>', '<head>\n<script src="deck-stage.js" defer></script>')
          .replace('<script src="deck-enhance.js"></script>', '<script src="deck-enhance.js" async></script>');
        await writeFile(join(dir, 'deck.html'), html, 'utf8');

        await run('node', [join(dir, 'build-standalone.mjs'), join(dir, 'deck.html'), '--out', join(dir, 'out.html')]);
        const out = await readFile(join(dir, 'out.html'), 'utf8');
        const opens = out.match(/<script\b[^>]*>/gi) || [];
        const inlineOpens = opens.filter((t) => !/\ssrc\s*=/i.test(t));
        assert.ok(inlineOpens.length >= 2, `inline blocks were produced: ${inlineOpens.length}`);
        assert.deepEqual(inlineOpens.filter((t) => /\b(defer|async)\b/i.test(t)), [],
          'no inline block claims to be deferred');
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    } },
  ]);
});

test('build-standalone: an unresolvable script is reported and an escaping reference is never embedded', async () => {
  await checkRows([
    { name: 'a local script the bundler cannot resolve is reported, never dropped silently', run: async () => {
      const dir = await deckDir();
      try {
        let html = await readFile(join(dir, 'deck.html'), 'utf8');
        html = html.replace('</body>', '<script src="missing-kit.js"></script>\n</body>');
        await writeFile(join(dir, 'deck.html'), html, 'utf8');

        const { stdout, stderr } = await run('node', [join(dir, 'build-standalone.mjs'), join(dir, 'deck.html'), '--out', join(dir, 'out.html')]);
        const log = stdout + stderr;
        assert.match(log, /missing-kit\.js/, 'the unresolved script must appear in the log');
        assert.match(log, /skip/i, log);
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    } },
    { name: 'a reference that escapes the deck folder is never embedded', run: async () => {
      const dir = await deckDir();
      try {
        await writeFile(join(dir, '..', 'worca-standalone-secret.txt'), 'TOP-SECRET-BYTES', 'utf8');
        let html = await readFile(join(dir, 'deck.html'), 'utf8');
        html = html
          .replace('<h1>One</h1>', '<h1>One</h1><img src="/etc/passwd">')
          .replace('</body>', '<script src="../worca-standalone-secret.txt"></script></body>');
        await writeFile(join(dir, 'deck.html'), html, 'utf8');

        const { stderr } = await run('node', [join(dir, 'build-standalone.mjs'), join(dir, 'deck.html'), '--out', join(dir, 'out.html')]);
        const out = await readFile(join(dir, 'out.html'), 'utf8');

        assert.ok(!out.includes('TOP-SECRET-BYTES'), 'the escaping file was inlined verbatim');
        for (const b64 of out.match(/base64,([A-Za-z0-9+/=]+)/g) || []) {
          const decoded = Buffer.from(b64.slice(7), 'base64').toString('latin1');
          assert.ok(!decoded.includes('TOP-SECRET-BYTES'), 'the escaping file was inlined as a data URI');
          assert.ok(!decoded.includes('root:'), '/etc/passwd was inlined as a data URI');
        }
        assert.match(stderr, /resolves outside the deck folder/, 'the escape was not reported');
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    } },
  ]);
});

test('build-standalone: commented-out tags are left alone', async () => {
  await checkRows([
    { name: 'a commented-out script tag is not treated as a live one', run: async () => {
      const dir = await deckDir();
      try {
        await writeFile(join(dir, 'ghost.js'), 'window.__GHOST = 1;', 'utf8');
        let html = await readFile(join(dir, 'deck.html'), 'utf8');
        html = html.replace('</body>', '<!-- <script src="ghost.js"></script> -->\n</body>');
        await writeFile(join(dir, 'deck.html'), html, 'utf8');

        const { stdout } = await run('node', [join(dir, 'build-standalone.mjs'), join(dir, 'deck.html'), '--out', join(dir, 'out.html')]);
        const out = await readFile(join(dir, 'out.html'), 'utf8');
        assert.doesNotMatch(stdout, /inlined ghost\.js/, `a commented tag was inlined:\n${stdout}`);
        assert.doesNotMatch(out, /window\.__GHOST/, 'and its payload is not pasted into the comment');
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    } },
    { name: 'a commented-out tag is left alone, payload `-->` and all', run: async () => {
      const dir = await deckDir();
      try {
        await writeFile(join(dir, 'lib.js'), '/* a --> b */\nwindow.__lib = 1;\n', 'utf8');
        await writeFile(join(dir, 'sheet.css'), '.live-sheet{color:red} /* --> */\n', 'utf8');
        let html = await readFile(join(dir, 'deck.html'), 'utf8');
        html = html
          .replace('<title>D</title>', '<title>D</title><link rel="stylesheet" href="sheet.css">')
          .replace('</body>',
            '<!-- it used to load: <script src="lib.js"></script> -->\n'
            + '<!-- and style: <link rel="stylesheet" href="sheet.css"> -->\n'
            + '<script src="lib.js"></script>\n</body>');
        await writeFile(join(dir, 'deck.html'), html, 'utf8');

        await run('node', [join(dir, 'build-standalone.mjs'), join(dir, 'deck.html'), '--out', join(dir, 'out.html')]);
        const out = await readFile(join(dir, 'out.html'), 'utf8');

        assert.match(out, /<!-- it used to load: <script src="lib\.js"><\/script> -->/,
          'the commented-out script tag was substituted');
        assert.match(out, /<!-- and style: <link rel="stylesheet" href="sheet\.css"> -->/,
          'the commented-out link tag was substituted');
        assert.match(out, /window\.__lib = 1;/, 'the live script was not inlined');
        assert.match(out, /\.live-sheet\{color:red\}/, 'the live stylesheet was not inlined');
        const { JSDOM } = await import('jsdom');
        const doc = new JSDOM(out).window.document;
        const walker = doc.createTreeWalker(doc.body, 4);
        const loose = [];
        for (let n = walker.nextNode(); n; n = walker.nextNode()) {
          const tag = n.parentElement && n.parentElement.tagName;
          if (tag === 'SCRIPT' || tag === 'STYLE') continue;
          const t = n.textContent.replace(/\s+/g, ' ').trim();
          if (t) loose.push(t);
        }
        assert.deepEqual(loose, ['One'], `code or CSS spilled into the page: ${JSON.stringify(loose)}`);
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    } },
  ]);
});

test('build-standalone: img/audio/video sources are embedded however quoted', async () => {
  await checkRows([
    { name: 'an image src is embedded however it is quoted', run: async () => {
      const dir = await deckDir();
      try {
        let html = await readFile(join(dir, 'deck.html'), 'utf8');
        html = html.replace('</deck-stage>',
          `</deck-stage>\n<img src='grain.png' alt="a"><img src=grain.png alt="b"><img src="grain.png" alt="c">`);
        await writeFile(join(dir, 'deck.html'), html, 'utf8');

        const { stdout } = await run('node', [join(dir, 'build-standalone.mjs'), join(dir, 'deck.html'), '--out', join(dir, 'out.html')]);
        const out = await readFile(join(dir, 'out.html'), 'utf8');
        const body = out.slice(out.indexOf('<deck-stage'));
        assert.doesNotMatch(body, /<img[^>]*\ssrc\s*=\s*['"]?grain\.png/i,
          `every spelling is embedded, none left relative:\n${stdout}`);
        assert.equal((body.match(/<img[^>]*src="data:image\/png;base64,/g) || []).length, 3, 'all three rewritten');
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    } },
    { name: 'audio and video sources are embedded too, not just <img>', run: async () => {
      const dir = await deckDir();
      try {
        await writeFile(join(dir, 'narration.mp3'), Buffer.from('ID3-audio-bytes'));
        await writeFile(join(dir, 'clip.webm'), Buffer.from('webm-bytes'));
        let html = await readFile(join(dir, 'deck.html'), 'utf8');
        html = html.replace('<h1>One</h1>',
          '<h1>One</h1><audio src="narration.mp3"></audio><video><source src="clip.webm"></video>');
        await writeFile(join(dir, 'deck.html'), html, 'utf8');

        await run('node', [join(dir, 'build-standalone.mjs'), join(dir, 'deck.html'), '--out', join(dir, 'out.html')]);
        const out = await readFile(join(dir, 'out.html'), 'utf8');

        assert.match(out, /data:audio\/mpeg;base64,/, 'the voiceover is not embedded, or not as audio');
        assert.match(out, /data:video\/webm;base64,/, 'the <source> clip is not embedded, or not as video');
        assert.doesNotMatch(out, /src=["']?narration\.mp3/, 'a dead audio reference survived');
        assert.doesNotMatch(out, /src=["']?clip\.webm/, 'a dead video reference survived');
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    } },
  ]);
});
