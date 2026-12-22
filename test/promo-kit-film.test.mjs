import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rmSync, mkdirSync, writeFileSync, readFileSync, existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { initFilm } from '../assets/promo-kit/tools/init-film.mjs';
import { buildData, filmData, readMascots } from '../assets/promo-kit/tools/build-data.mjs';
import { tmpDir } from './helpers/tmp.mjs';
import { normalizeSetup } from '../scripts/promo-common.mjs';

const KIT = fileURLToPath(new URL('../assets/promo-kit/', import.meta.url));
const tmp = (p) => tmpDir(p);

function loadData(file) {
  const window = {};
  vm.runInNewContext(readFileSync(file, 'utf8'), { window });
  return JSON.parse(JSON.stringify(window.FILM_DATA));
}

const TIMELINE = {
  version: 1, duration: 8, fps: 60, narrated: false, music: false,
  vo: {
    v01: { text: 'Meet the app.', scene: 'hook', start: 0.6, dur: 1.4, speechStart: 0, speechEnd: 1.3,
      words: [{ w: 'Meet', key: 'meet', t0: 0.05, t1: 0.3 }, { w: 'the', key: 'the', t0: 0.35, t1: 0.5 }, { w: 'app.', key: 'app', t0: 0.55, t1: 1.3 }] },
    v02: { text: 'It just works.', scene: 'close', start: 4.2, dur: 1.5, speechStart: 0.02, speechEnd: 1.45,
      words: [{ w: 'It', key: 'it', t0: 0.02, t1: 0.2 }, { w: 'just', key: 'just', t0: 0.25, t1: 0.6 }, { w: 'works.', key: 'works', t0: 0.65, t1: 1.45 }] },
  },
  scenes: [{ id: 'hook', start: 0, end: 3.6 }, { id: 'close', start: 3.6, end: 8, chapter: { num: '01', title: 'It just works.' } }],
};

const MANIFEST = {
  version: 1,
  plates: {
    'hook-composer': { desc: 'Composer box', dsf: 3, pad: 28, states: { default: { file: 'plates/hook-composer/default.png', w: 640, h: 220 } }, anchors: {}, seqs: {} },
  },
};

function fixturePromo() {
  const promo = tmp('promo-kit-film-');
  mkdirSync(join(promo, 'film', 'scenes'), { recursive: true });
  mkdirSync(join(promo, 'plates'), { recursive: true });
  writeFileSync(join(promo, 'timeline.json'), JSON.stringify(TIMELINE));
  writeFileSync(join(promo, 'plates', 'manifest.json'), JSON.stringify(MANIFEST));
  writeFileSync(join(promo, 'film', 'scenes', 'hook.js'), "F.scene({ id: 'hook', build(S) {} });\n");
  return promo;
}

test('initFilm copies the kit, gsap and the fonts into an empty dir; a second call copies nothing and keeps edits', () => {
  const dir = tmp('promo-kit-init-');
  const filmDir = join(dir, 'film');
  try {
    const first = initFilm({ filmDir });
    for (const f of ['index.html', 'kit.js', 'film.css', 'main.js', 'mascot.js', 'character.js', 'mascot.css', 'vendor/gsap.min.js',
      'fonts/poppins-latin-400-normal.woff2', 'fonts/jetbrains-mono-latin-400-normal.woff2']) {
      assert.ok(first.copied.includes(f), `copied ${f}`);
      assert.ok(existsSync(join(filmDir, f)), `${f} exists`);
    }
    assert.ok(existsSync(join(filmDir, 'scenes')), 'scenes/ dir created');
    assert.match(readFileSync(join(filmDir, 'vendor', 'gsap.min.js'), 'utf8').slice(0, 200), /GSAP/);
    assert.deepEqual(readFileSync(join(filmDir, 'kit.js')), readFileSync(join(KIT, 'film', 'kit.js')));

    writeFileSync(join(filmDir, 'mascot.js'), '/* edited */\n');
    writeFileSync(join(filmDir, 'character.js'), '/* the film\'s own */\n');
    const second = initFilm({ filmDir });
    assert.deepEqual(second.copied, []);
    assert.equal(readFileSync(join(filmDir, 'mascot.js'), 'utf8'), '/* edited */\n');
    assert.equal(readFileSync(join(filmDir, 'character.js'), 'utf8'), '/* the film\'s own */\n');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('buildData writes film/data.js: absolute word times, plates, scene files, layout from the timeline', () => {
  const promo = fixturePromo();
  try {
    const r = buildData({ promoDir: promo });
    assert.equal(r.scenes, 2);
    assert.equal(r.plates, 1);
    assert.equal(r.voLines, 2);
    const D = loadData(join(promo, 'film', 'data.js'));
    assert.equal(D.vo.v01.words[0].t0, TIMELINE.vo.v01.start + TIMELINE.vo.v01.words[0].t0);
    assert.equal(D.vo.v02.words.at(-1).t1, TIMELINE.vo.v02.start + 1.45);
    assert.equal(D.vo.v01.end, 0.6 + 1.3);
    assert.deepEqual(D.sceneFiles, ['scenes/hook.js']);
    assert.deepEqual(D.sceneCss, []);
    assert.deepEqual(D.layout.vo, { v01: 0.6, v02: 4.2 });
    assert.equal(D.layout.duration, 8);
    assert.equal(D.layout.fps, 60);
    assert.deepEqual(D.layout.scenes.map((s) => s.id), ['hook', 'close']);
    assert.deepEqual(D.layout.scenes[1].chapter, { num: '01', title: 'It just works.' });
    assert.equal(D.plates['hook-composer'].states.default.file, 'plates/hook-composer/default.png');
    assert.deepEqual(readdirSync(join(promo, 'film')).filter((f) => f.startsWith('.data.')), []);
  } finally { rmSync(promo, { recursive: true, force: true }); }
});

test('buildData orders scene files, lists css siblings, tolerates a missing or flat manifest, and warns on overlapping lines', () => {
  const promo = fixturePromo();
  try {
    writeFileSync(join(promo, 'film', 'scenes', 'hook.css'), '[data-scene="hook"] .x { color: red; }\n');
    writeFileSync(join(promo, 'film', 'scenes', 'close.js'), "F.scene({ id: 'close', build(S) {} });\n");
    writeFileSync(join(promo, 'film', 'scenes', '_shared.js'), 'window.SHARED = 1;\n');
    writeFileSync(join(promo, 'plates', 'manifest.json'), JSON.stringify(MANIFEST.plates));
    let r = buildData({ promoDir: promo });
    let D = loadData(join(promo, 'film', 'data.js'));
    assert.deepEqual(D.sceneFiles, ['scenes/_shared.js', 'scenes/hook.js', 'scenes/close.js']);
    assert.deepEqual(D.sceneCss, ['scenes/hook.css']);
    assert.equal(r.plates, 1);

    rmSync(join(promo, 'plates'), { recursive: true, force: true });
    const tl = structuredClone(TIMELINE);
    tl.vo.v02.start = 1.0;
    writeFileSync(join(promo, 'timeline.json'), JSON.stringify(tl));
    r = buildData({ promoDir: promo });
    D = loadData(join(promo, 'film', 'data.js'));
    assert.deepEqual(D.plates, {});
    assert.ok(r.warnings.some((w) => /v01/.test(w) && /v02/.test(w)), r.warnings.join('\n'));
  } finally { rmSync(promo, { recursive: true, force: true }); }
});

test('buildData without a timeline throws a clear error', () => {
  const promo = tmp('promo-kit-film-');
  try {
    assert.throws(() => buildData({ promoDir: promo }), /timeline\.json/);
  } finally { rmSync(promo, { recursive: true, force: true }); }
});

test('film/index.html loads scene files from FILM_DATA, not a hard-coded list', () => {
  const html = readFileSync(join(KIT, 'film', 'index.html'), 'utf8');
  assert.doesNotMatch(html, /<script[^>]+src="scenes\//);
  assert.doesNotMatch(html, /<link[^>]+href="scenes\//);
  assert.match(html, /sceneFiles/);
  const order = ['vendor/gsap.min.js', 'data.js', 'kit.js', 'mascot.js', 'character.js', 'main.js'].map((f) => html.indexOf(`src="${f}"`));
  assert.ok(order.every((i) => i > 0), 'every runtime script is loaded');
  assert.deepEqual([...order].sort((a, b) => a - b), order, 'in dependency order');
  assert.match(readFileSync(join(KIT, 'film', 'main.js'), 'utf8'), /__filmScenes/);
});

test('the kit keeps the runtime fixes: display:none scenes, t+1µs seek, master priming, chapter pre-roll + drift', () => {
  const kit = readFileSync(join(KIT, 'film', 'kit.js'), 'utf8');
  assert.match(kit, /display: 'none'/);
  assert.doesNotMatch(kit, /visibility: 'hidden'/);
  assert.match(kit, /t \+ 1e-6/);
  assert.match(kit, /progress\(1, true\)\.progress\(0, true\)/);
  assert.match(kit, /yPercent: 62/);
  assert.match(kit, /scale: 1\.045/);
  for (const f of ['kit.js', 'main.js', 'film.css', 'mascot.js', 'character.js', 'mascot.css', 'index.html', 'mascot-demo.html']) {
    const src = readFileSync(join(KIT, 'film', f), 'utf8');
    assert.doesNotMatch(src, /worca|marketing\/promo-film|\/Users\//i, f);
  }
});

test('CONTRACT.md is product-neutral and carries the film rules agents rely on', () => {
  const c = readFileSync(join(KIT, 'CONTRACT.md'), 'utf8');
  for (const bad of [/\/Users\//, /marketing\//, /scratchpad/i, /\b44\d\d\b/, /\b4317\b/, /\bowner\b/i, /\bsips\b|\bafinfo\b|swift/i]) assert.doesNotMatch(c, bad);
  for (const rule of [/one concrete component at a time/i, /zoom to what is named/i, /every arrival has motion and a sound cue/i,
    /frozen hold longer than 1\.2 s/i, /no humans/i, /no arms and no hands/i, /prop attachment point/i, /original character/i, /character\.js/, /never cover the text/i,
    /no app chrome/i, /<sceneId>-<component>/, /<P>\/promo\/plates\/manifest\.json/, /<P>\/promo-kit\//]) assert.match(c, rule);
  for (const tool of ['build-data.mjs', 'snap.mjs', 'fluency.mjs', 'sheet.mjs', 'opening.mjs']) assert.ok(c.includes(`promo-kit/tools/${tool}`), tool);
  // The mascot rules: designed mascots have no arms, the product's own keeps its anatomy, mascots off means none,
  // human hands only (not every hand), the check runs only when a scene created a mascot, and the art is paths.
  const flat = c.replace(/\s+/g, ' ');
  for (const rule of [/A designed mascot has no arms and no hands/, /product's own mascot \(found in the product or attached by the person\) keeps its real anatomy/,
    /prop point is the hand that holds things/, /\*\*Only approved elements\.\*\*/, /With mascots off there is no mascot, whatever the request or the brand guide says/,
    /no people, faces, human hands, avatars/, /only when a scene created a mascot/, /source: 'designed'/, /Never reference the file with an `<image>`/,
    /<P>\/promo\/brand\.md/, /<P>\/promo\/brand\//, /brandReference, brandNotes, mascots, mascotSource/]) assert.match(flat, rule);
  assert.doesNotMatch(flat, /no people, faces, hands,/);
  assert.doesNotMatch(c, /S\.mascot\('plain'/, 'the example scene creates no mascot (rule 12)');
  assert.match(flat, /12\. \*\*Only approved elements[\s\S]*13\. \*\*The first five seconds/);
});

test('readMascots: the setup decides, a missing or unreadable setup means mascots on, and no mascots key means off', () => {
  const root = tmp('promo-kit-mascots-');
  const promo = join(root, 'P', 'promo');
  const setup = (obj) => { mkdirSync(promo, { recursive: true }); writeFileSync(join(root, 'P', 'promo-setup.json'), typeof obj === 'string' ? obj : JSON.stringify(obj)); };
  try {
    mkdirSync(promo, { recursive: true });
    assert.equal(readMascots(promo), true, 'no file: fail closed');
    for (const [doc, want] of [
      [{ values: { mascots: false } }, false],
      [{ values: { mascots: true, mascotAmount: 0 } }, false],
      [{ values: { mascots: 'false' } }, false],
      [{ values: { mascots: 'off' } }, false],
      [{ values: { mascots: true, mascotAmount: 40 } }, true],
      [{ mascots: false }, false],
      ['{ not json', true],
      [[1, 2], true],
      // D18: a readable setup without a mascots key is off; a value that is no plain object is unreadable (on).
      [{ values: {} }, false],
      [{}, false],
      [{ values: { mascotAmount: 40 } }, false],
      [{ values: { mascots: true } }, true],
      ['null', true],
      ['5', true],
      // `values` that is no plain object: the flat doc is read, as answerValues (promo-common.mjs) does.
      [{ values: [1], mascots: true }, true],
      [{ values: 'x', mascots: false }, false],
    ]) { setup(doc); assert.equal(readMascots(promo), want, JSON.stringify(doc)); }
    rmSync(join(root, 'P', 'promo-setup.json'));
    writeFileSync(join(promo, 'setup.json'), JSON.stringify({ mascots: false }));
    assert.equal(readMascots(promo), false, 'only promo/setup.json, flat');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('readMascots and the setup normalizer agree on on/off', () => {
  const root = tmp('promo-kit-mascots-agree-');
  const promo = join(root, 'P', 'promo');
  try {
    mkdirSync(promo, { recursive: true });
    for (const values of [{ mascots: false }, { mascotAmount: 0 }, { mascots: 'false' }, { mascots: true, mascotAmount: 40 }, {}, { mascotAmount: 0.4 }, { mascotAmount: '0' }]) {
      writeFileSync(join(root, 'P', 'promo-setup.json'), JSON.stringify({ values }));
      const n = normalizeSetup(values);
      assert.equal(readMascots(promo), n.mascots && n.mascotAmount !== 0, JSON.stringify(values));
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('buildData writes FILM_DATA.mascots from the setup; filmData leaves the key out unless given a boolean', () => {
  const promo = fixturePromo();
  try {
    assert.equal(buildData({ promoDir: promo }).mascots, true);
    assert.equal(loadData(join(promo, 'film', 'data.js')).mascots, true);
    writeFileSync(join(promo, 'setup.json'), JSON.stringify({ mascots: false }));
    assert.equal(buildData({ promoDir: promo }).mascots, false);
    assert.equal(loadData(join(promo, 'film', 'data.js')).mascots, false);
  } finally { rmSync(promo, { recursive: true, force: true }); }
  assert.equal('mascots' in filmData(TIMELINE, {}).data, false);
  assert.equal(filmData(TIMELINE, {}, { mascots: 'yes' }).data.mascots, undefined);
  assert.equal(filmData(TIMELINE, {}, { mascots: false }).data.mascots, false);
});

test('the kit ships no Worca character: no crew names, no clay palette, no reference to the old rig', () => {
  const dir = join(KIT, 'film');
  const files = [...readdirSync(dir).filter((f) => /\.(js|css|html)$/.test(f)).map((f) => join(dir, f)), join(KIT, 'CONTRACT.md')];
  for (const f of files) {
    const src = readFileSync(f, 'utf8');
    assert.doesNotMatch(src, /\b(clarifier|planner|refiner|builder|reviewer|boss)\b/i, f);
    assert.doesNotMatch(src, /#(D9805F|B8603F|F0A276|E9A23B|B4572F|D8474F|B25A3B|E0784C)\b/i, f);
    assert.doesNotMatch(src, /--clay|\bclay\b/i, f);
    assert.doesNotMatch(src, /like the reference/i, f);
  }
  assert.doesNotMatch(readFileSync(join(dir, 'mascot.js'), 'utf8'), /\b(NOSE|EYE|HIPS|antOf|noseOf)\b/);
});
