import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rmSync, mkdirSync, writeFileSync, readFileSync, existsSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { thinCues } from '../assets/promo-kit/tools/thin-cues.mjs';
import { buildSrt } from '../assets/promo-kit/tools/srt.mjs';
import { mixAudio } from '../assets/promo-kit/tools/mix.mjs';
import { exportFilm } from '../assets/promo-kit/tools/export.mjs';
import { dumpCues } from '../assets/promo-kit/tools/snap.mjs';
import { checkFluency } from '../assets/promo-kit/tools/fluency.mjs';
import { contactSheet } from '../assets/promo-kit/tools/sheet.mjs';
import { SFX_NAMES, LOOPED_SFX } from '../assets/promo-kit/tools/sfx.mjs';
import { readMP4, encodePNG } from '../assets/promo-kit/tools/analyze.mjs';
import { findChrome, findFfmpeg } from '../assets/promo-kit/tools/find-tools.mjs';
import { initFilm } from '../assets/promo-kit/tools/init-film.mjs';
import { buildData } from '../assets/promo-kit/tools/build-data.mjs';
import { openingStats, openingVerdict, openingCheck } from '../assets/promo-kit/tools/opening.mjs';
import { tmpDir } from './helpers/tmp.mjs';

const CHROME = findChrome();
const FFMPEG = findFfmpeg();
const KIT_TOOLS = fileURLToPath(new URL('../assets/promo-kit/tools/', import.meta.url));
const noChrome = CHROME ? false : 'no Chrome-family browser on this host (set WORCA_CHROME)';
const noFfmpeg = FFMPEG ? false : 'no ffmpeg on this host (ffmpeg-static not installed; set WORCA_FFMPEG)';
const noBoth = noChrome || noFfmpeg;
const tmp = (p) => tmpDir(p);
const ff = (args) => { const r = spawnSync(FFMPEG, ['-hide_banner', '-loglevel', 'error', '-y', ...args], { encoding: 'utf8' }); if (r.status) throw new Error(r.stderr); };

test('every kit Chrome launch keeps off the macOS keychain: mock keychain flags + the real HOME for Chrome', async () => {
  const { chromeArgs, chromeEnv, CHROME_SAFE_ARGS } = await import('../assets/promo-kit/tools/cdp.mjs');
  const { userInfo } = await import('node:os');
  assert.deepEqual(CHROME_SAFE_ARGS, ['--use-mock-keychain', '--password-store=basic']);
  for (const platform of ['darwin', 'linux', 'win32']) {
    const args = chromeArgs({ dir: '/tmp/x', platform });
    for (const a of CHROME_SAFE_ARGS) assert.ok(args.includes(a), `${platform}: ${a}`);
  }
  const fake = { HOME: join(tmpdir(), 'promo-temp-home'), PATH: '/usr/bin' };
  const env = chromeEnv(fake);
  if (process.platform !== 'win32') assert.equal(env.HOME, userInfo().homedir, 'Chrome gets the real home, not the sandboxed one');
  assert.equal(env.PATH, '/usr/bin');
  assert.equal(fake.HOME, join(tmpdir(), 'promo-temp-home'), 'the caller env is not mutated');
  const kit = fileURLToPath(new URL('../assets/promo-kit/', import.meta.url));
  const files = ['capture/lib.mjs', ...readdirSync(join(kit, 'tools')).filter((f) => f.endsWith('.mjs')).map((f) => `tools/${f}`)];
  for (const f of files) {
    const src = readFileSync(join(kit, f), 'utf8');
    if (/chromium\.launch\(/.test(src)) {
      assert.match(src, /chromium\.launch\(launchOptions\(exe\)\)/, f);
      assert.match(src, /export function launchOptions\([^)]*\)\s*\{[\s\S]*?env: chromeEnv\(env\)[\s\S]*?CHROME_SAFE_ARGS/, f);
    }
    if (f !== 'tools/cdp.mjs' && f !== 'tools/find-tools.mjs' && f !== 'capture/lib.mjs') assert.doesNotMatch(src, /\bspawn\([^)]*(chrome|exe)\b/i, `${f} starts Chrome itself`);
  }
  assert.match(readFileSync(join(kit, 'tools', 'cdp.mjs'), 'utf8'), /spawn\(exe, \[[^\]]*\][^)]*env: chromeEnv\(\)/);
});

test('browser proxy: flag on -> proxy.server is the local proxy URL; flag off -> no proxy option', async (t) => {
  const { chromeProxy, chromeArgs } = await import('../assets/promo-kit/tools/cdp.mjs');
  const { launchOptions } = await import('../assets/promo-kit/capture/lib.mjs');
  const { startEgressPolicy } = await import('../src/core/egress-policy.mjs');
  const { startFakeUpstream } = await import('./helpers/fake-upstream-proxy.mjs');
  const fake = await startFakeUpstream({ scheme: 'none', originPort: 9 });
  t.after(() => fake.close());

  const on = { HTTPS_PROXY: fake.url(), NO_PROXY: 'intranet.acme.example' };
  const r = await startEgressPolicy({ env: on, proxyOn: () => true, settings: () => ({}), login: () => null });
  t.after(() => r.close());
  assert.equal(launchOptions('/x/chrome', on).proxy.server, r.url);
  assert.equal(chromeProxy(on).server, r.url);
  assert.equal(chromeProxy(on).bypass, 'intranet.acme.example');
  const argv = chromeArgs({ dir: '/tmp/x', platform: 'linux', env: on });
  assert.ok(argv.includes(`--proxy-server=${r.url}`));
  assert.ok(argv.includes('--proxy-bypass-list=intranet.acme.example'));

  const off = { HTTPS_PROXY: 'http://127.0.0.1:3128' };
  await startEgressPolicy({ env: off, proxyOn: () => false });
  assert.equal('proxy' in launchOptions('/x/chrome', off), false);
  assert.equal(chromeProxy(off), null);
  assert.ok(!chromeArgs({ dir: '/tmp/x', platform: 'linux', env: off }).some((a) => a.startsWith('--proxy-')));
  assert.equal(chromeProxy({ WORCA_CORPORATE_PROXY_URL: 'http://u:p@127.0.0.1:1' }), null, 'never a URL with credentials');
  assert.equal(chromeProxy({ WORCA_CORPORATE_PROXY_URL: 'http://corp.example:8080' }), null, 'only a loopback URL');
  assert.equal(chromeProxy({ WORCA_CORPORATE_PROXY_URL: 'http://127.0.0.1:5', NO_PROXY: '*' }), null, 'NO_PROXY=* means everything goes direct');
});

test('chromeArgs: a caller can drop file access and add its own flags (the Design MP4 capture)', async () => {
  const { chromeArgs } = await import('../assets/promo-kit/tools/cdp.mjs');
  const FILES = '--allow-file-access-from-files';
  assert.ok(chromeArgs({ dir: '/tmp/x', platform: 'linux' }).includes(FILES), 'the promo film still reads its own files');
  const held = chromeArgs({ dir: '/tmp/x', platform: 'linux', fileAccess: false, extra: ['--host-resolver-rules=MAP * ~NOTFOUND'] });
  assert.equal(held.includes(FILES), false);
  assert.ok(held.includes('--host-resolver-rules=MAP * ~NOTFOUND'));
});

test('a CDP call on a closed browser fails at once with "closed", never waits for ever', { skip: noChrome }, async () => {
  const { launch } = await import('../assets/promo-kit/tools/cdp.mjs');
  const b = await launch({ chrome: CHROME });
  assert.equal(await b.evaluate('1 + 1'), 2);
  await b.close();
  const late = (p) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error('no answer in 5 s')), 5000))]);
  await assert.rejects(late(b.evaluate('1')), /CDP socket closed/);
  await assert.rejects(late(b.page('Page.getFrameTree')), /CDP socket closed/);
});

test('kit.js F.SFX and tools/sfx.mjs list the same sound names', () => {
  const kit = readFileSync(fileURLToPath(new URL('../assets/promo-kit/film/kit.js', import.meta.url)), 'utf8');
  const m = /F\.SFX = \[([\s\S]*?)\];/.exec(kit);
  const names = [...m[1].matchAll(/'([a-z-]+)'/g)].map((x) => x[1]);
  assert.deepEqual(names, SFX_NAMES);
  for (const l of LOOPED_SFX) assert.ok(SFX_NAMES.includes(l), l);
});

test('thinCues merges 5 step cues inside 120 ms into one quiet cue, keeps others, adds accents', () => {
  const steps = [0, 0.02, 0.04, 0.06, 0.08].map((d) => ({ t: 1 + d, name: 'step', gain: 1, pan: 0, dur: null, rate: 1 }));
  const out = thinCues([...steps, { t: 1.03, name: 'ding', gain: 1, pan: 0, dur: null, rate: 1 }], { accents: [{ t: 2, name: 'chime', gain: 0.7 }] });
  const st = out.filter((c) => c.name === 'step');
  assert.equal(st.length, 1);
  assert.ok(st[0].gain <= 0.32, `gain ${st[0].gain}`);
  assert.equal(out.filter((c) => c.name === 'ding').length, 1);
  assert.deepEqual(out.find((c) => c.name === 'chime'), { t: 2, name: 'chime', gain: 0.7, pan: 0, dur: null, rate: 1 });
  assert.deepEqual(out.map((c) => c.t), [...out.map((c) => c.t)].sort((a, b) => a - b));
  assert.ok(out.every((c) => !('n' in c) && !('ducked' in c)));
  assert.equal(thinCues([...steps, { t: 1.2, name: 'step', gain: 1 }]).filter((c) => c.name === 'step').length, 2);
  assert.equal(steps[0].gain, 1);
});

const words = (text, start = 0, per = 0.32) => text.split(' ').map((w, i) => ({ w, key: w.toLowerCase().replace(/[^a-z0-9-]/g, ''), t0: start + i * per, t1: start + i * per + per * 0.8 }));
const TL2 = {
  version: 1, duration: 20, fps: 60, narrated: true,
  vo: {
    v01: { text: '', scene: 'a', start: 0.5, dur: 6, speechStart: 0, speechEnd: 5.9,
      words: words('Here is a fairly long opening sentence that keeps going, so the captions must split it into readable pieces. Then a second one.') },
    v02: { text: '', scene: 'b', start: 9, dur: 3, speechStart: 0, speechEnd: 2.9, words: words('Short and sweet.') },
  },
  scenes: [{ id: 'a', start: 0, end: 8.5 }, { id: 'b', start: 8.5, end: 20 }],
};

test('buildSrt: numbered cues, ≤ 42 chars a line, ≤ 2 lines, increasing non-overlapping times', () => {
  const srt = buildSrt(TL2);
  const blocks = srt.trim().split(/\n\n+/);
  assert.ok(blocks.length >= 2, srt);
  const toS = (ts) => { const [h, m, rest] = ts.split(':'); const [s, ms] = rest.split(','); return +h * 3600 + +m * 60 + +s + +ms / 1000; };
  let prevEnd = -1;
  blocks.forEach((b, i) => {
    const [num, time, ...text] = b.split('\n');
    assert.equal(+num, i + 1);
    const [a, z] = time.split(' --> ').map(toS);
    assert.ok(a < z, time);
    assert.ok(a >= prevEnd, `cue ${i + 1} starts before the previous one ends`);
    prevEnd = z;
    assert.ok(text.length >= 1 && text.length <= 2, b);
    for (const line of text) assert.ok(line.length <= 42, `"${line}" is ${line.length} chars`);
  });
  assert.match(srt, /Short and sweet\./);
  assert.equal(buildSrt({ ...TL2, vo: {} }), '');
});

test('mixAudio on a silent timeline passes the voice check and writes nothing', async () => {
  const promo = tmp('promo-mix-silent-');
  try {
    writeFileSync(join(promo, 'timeline.json'), JSON.stringify({ ...TL2, narrated: false }));
    const r = await mixAudio({ promoDir: promo, cues: [{ t: 1, name: 'pop', gain: 1 }], ffmpeg: FFMPEG || '/nonexistent/ffmpeg' });
    assert.deepEqual(r.voiceCheck, { ok: true, lines: [] });
    assert.equal(r.files, null);
    assert.equal(r.duration, 20);
    assert.equal(existsSync(join(promo, 'audio')), false);
  } finally { rmSync(promo, { recursive: true, force: true }); }
});

test('mixAudio levels the voice and gates on it: a loud SFX over the line fails, a quiet one passes', { skip: noFfmpeg }, async () => {
  const promo = tmp('promo-mix-');
  try {
    mkdirSync(join(promo, 'audio', 'vo'), { recursive: true });
    mkdirSync(join(promo, 'audio', 'sfx'), { recursive: true });
    ff(['-f', 'lavfi', '-i', 'sine=frequency=330:duration=2:sample_rate=44100', '-af', 'volume=-20dB', '-c:a', 'libmp3lame', '-b:a', '128k', join(promo, 'audio', 'vo', 'v01.mp3')]);
    ff(['-f', 'lavfi', '-i', 'anoisesrc=color=white:amplitude=1:duration=2:sample_rate=44100', '-c:a', 'libmp3lame', '-b:a', '128k', join(promo, 'audio', 'sfx', 'pop.mp3')]);
    writeFileSync(join(promo, 'timeline.json'), JSON.stringify({ version: 1, duration: 4, fps: 60, narrated: true, music: false,
      vo: { v01: { text: 'tone', scene: 'a', start: 0.5, dur: 2, speechStart: 0, speechEnd: 2, words: [{ w: 'tone', key: 'tone', t0: 0, t1: 2 }] } },
      scenes: [{ id: 'a', start: 0, end: 4 }] }));
    const loud = await mixAudio({ promoDir: promo, cues: [{ t: 0.5, name: 'pop', gain: 8 }], ffmpeg: FFMPEG });
    assert.equal(loud.voiceCheck.ok, false, JSON.stringify(loud.voiceCheck));
    assert.equal(loud.voiceCheck.lines[0].id, 'v01');
    assert.equal(loud.voiceCheck.lines[0].ok, false);

    const quiet = await mixAudio({ promoDir: promo, cues: [{ t: 0.5, name: 'pop', gain: 0.05 }], ffmpeg: FFMPEG });
    assert.equal(quiet.voiceCheck.ok, true, JSON.stringify(quiet.voiceCheck));
    assert.ok(quiet.voiceCheck.lines[0].median >= 12);
    assert.ok(quiet.voiceCheck.lines[0].lowShare <= 0.05);
    for (const k of ['wav', 'mp3', 'm4a']) assert.ok(existsSync(quiet.files[k]), k);
    assert.equal(quiet.files.wav, join(promo, 'audio', 'mix.wav'));
    assert.ok(Math.abs(quiet.duration - 4) < 1e-6);
    assert.ok(Math.abs(quiet.lufs - -14) <= 0.6, `integrated ${quiet.lufs} LUFS`);
    assert.ok(quiet.tp <= -0.9, `true peak ${quiet.tp}`);
    rmSync(join(promo, 'audio', 'vo', 'v01.mp3'));
    writeFileSync(join(promo, 'timeline.json'), JSON.stringify({ version: 1, duration: 4, fps: 60, narrated: true,
      vo: { v01: { text: 'a', start: 0.5, dur: 1, words: [] }, v02: { text: 'b', start: 2, dur: 1, words: [] } }, scenes: [{ id: 'a', start: 0, end: 4 }] }));
    writeFileSync(join(promo, 'audio', 'vo', 'v02.mp3'), readFileSync(join(promo, 'audio', 'sfx', 'pop.mp3')));
    await assert.rejects(mixAudio({ promoDir: promo, cues: [], ffmpeg: FFMPEG }), /v01/);
  } finally { rmSync(promo, { recursive: true, force: true }); }
});

test('mixAudio skips an undecodable SFX file (warns, counts it missing) instead of failing the whole mix', { skip: noFfmpeg }, async () => {
  const promo = tmp('promo-mix-bad-');
  try {
    mkdirSync(join(promo, 'audio', 'vo'), { recursive: true });
    mkdirSync(join(promo, 'audio', 'sfx'), { recursive: true });
    ff(['-f', 'lavfi', '-i', 'sine=frequency=330:duration=2:sample_rate=44100', '-af', 'volume=-20dB', '-c:a', 'libmp3lame', '-b:a', '128k', join(promo, 'audio', 'vo', 'v01.mp3')]);
    writeFileSync(join(promo, 'audio', 'sfx', 'pop-high.mp3'), Buffer.concat([Buffer.from('ID3\x04\x00\x00\x00\x00\x00\x22', 'latin1'), Buffer.alloc(30), Buffer.from([0xff, 0xfb, 0x90, 0xc0]), Buffer.alloc(420)]));
    ff(['-f', 'lavfi', '-i', 'sine=frequency=900:duration=0.2:sample_rate=44100', '-c:a', 'libmp3lame', '-b:a', '128k', join(promo, 'audio', 'sfx', 'pop.mp3')]);
    writeFileSync(join(promo, 'timeline.json'), JSON.stringify({ version: 1, duration: 4, fps: 60, narrated: true, music: false,
      vo: { v01: { text: 'tone', scene: 'a', start: 0.5, dur: 2, speechStart: 0, speechEnd: 2, words: [{ w: 'tone', key: 'tone', t0: 0, t1: 2 }] } },
      scenes: [{ id: 'a', start: 0, end: 4 }] }));
    const r = await mixAudio({ promoDir: promo, cues: [{ t: 3, name: 'pop-high', gain: 0.3 }, { t: 3.2, name: 'pop', gain: 0.3 }], ffmpeg: FFMPEG });
    assert.ok(r.files && existsSync(r.files.m4a), 'the mix is written');
    assert.ok(r.missingSfx.includes('pop-high'), JSON.stringify(r.missingSfx));
    assert.equal(r.placed, 1);
  } finally { rmSync(promo, { recursive: true, force: true }); }
});

/** A tiny real film: kit + one scene (a box that slides, a pop cue), `dur` seconds. */
function fixtureFilm(dur, sceneJs, { mascots = false } = {}) {
  // <P>/promo with <P>/promo-setup.json beside it: build-data reads the setup (no file would mean mascots on)
  const P = tmp('promo-film-');
  const promo = join(P, 'promo');
  mkdirSync(promo, { recursive: true });
  writeFileSync(join(P, 'promo-setup.json'), JSON.stringify({ values: { mascots } }));
  initFilm({ filmDir: join(promo, 'film') });
  writeFileSync(join(promo, 'timeline.json'), JSON.stringify({ version: 1, duration: dur, fps: 60, narrated: false, music: false,
    vo: {}, scenes: [{ id: 'hook', start: 0, end: dur }] }));
  writeFileSync(join(promo, 'film', 'scenes', 'hook.js'), sceneJs);
  writeFileSync(join(promo, 'film', 'scenes', 'hook.css'), '[data-scene="hook"] .box { width: 200px; height: 200px; background: #5B56C9; border-radius: 24px; }\n');
  buildData({ promoDir: promo });
  return promo;
}
const SLIDE = `F.scene({ id: 'hook', build(S) {
  const b = S.el('div', { cls: 'box' });
  S.tl.set(b, { x: 200, y: 440 }, 0).to(b, { x: 1500, duration: 0.9, ease: 'none' }, 0.05);
  S.sfx(0.05, 'whoosh'); S.sfx(0.5, 'pop', { gain: 0.6 });
}});`;

test('dumpCues loads the scene files listed in data.js and returns its cues, no violations', { skip: noChrome }, async () => {
  const promo = fixtureFilm(1, SLIDE);
  try {
    const r = await dumpCues({ html: join(promo, 'film', 'index.html'), chrome: CHROME });
    assert.equal(r.dur, 1);
    assert.deepEqual(r.violations, []);
    assert.deepEqual(r.cues.map((c) => [c.t, c.name]), [[0.05, 'whoosh'], [0.5, 'pop']]);
    assert.equal(r.cues[1].gain, 0.6);
  } finally { rmSync(promo, { recursive: true, force: true }); }
});

// The same slide with one mascot: the character check fires only when a scene created a mascot.
const SLIDE_MASCOT = SLIDE.replace("S.sfx(0.05, 'whoosh');", "S.mascot('plain', { x: 300, y: 800 }); S.sfx(0.05, 'whoosh');");

test('dumpCues with mascots on and a scene mascot: the kit placeholder is a mascot-character violation; snap exits 2 on it', { skip: noChrome }, async () => {
  assert.notEqual(SLIDE_MASCOT, SLIDE);
  const promo = fixtureFilm(1, SLIDE_MASCOT, { mascots: true });
  try {
    const r = await dumpCues({ html: join(promo, 'film', 'index.html'), chrome: CHROME });
    {
      assert.equal(r.violations.length, 1, r.violations.join('|'));
      assert.match(r.violations[0], /^mascot-character: .*kit placeholder/);
      const cli = spawnSync(process.execPath, [join(KIT_TOOLS, 'snap.mjs'), '--promo', promo, '--cues', join(promo, 'c.json')],
        { encoding: 'utf8', env: { ...process.env, WORCA_CHROME: CHROME } });
      assert.equal(cli.status, 2, cli.stderr);
      assert.match(cli.stdout, /mascot-character:/);
    }
  } finally { rmSync(promo, { recursive: true, force: true }); }
});

test('dumpCues with mascots on and no mascot created (none found): no violation; snap exits 0', { skip: noChrome }, async () => {
  const promo = fixtureFilm(1, SLIDE, { mascots: true });
  try {
    const r = await dumpCues({ html: join(promo, 'film', 'index.html'), chrome: CHROME });
    assert.deepEqual(r.violations, []);
    const cli = spawnSync(process.execPath, [join(KIT_TOOLS, 'snap.mjs'), '--promo', promo, '--cues', join(promo, 'c.json')],
      { encoding: 'utf8', env: { ...process.env, WORCA_CHROME: CHROME } });
    assert.equal(cli.status, 0, cli.stderr);
  } finally { rmSync(promo, { recursive: true, force: true }); }
});

test('exportFilm renders every frame to an H.264 MP4 at 60 fps and muxes the audio', { skip: noBoth }, async () => {
  const promo = fixtureFilm(1, SLIDE);
  try {
    const audio = join(promo, 'tone.m4a');
    ff(['-f', 'lavfi', '-i', 'sine=frequency=440:duration=1:sample_rate=48000', '-c:a', 'aac', '-b:a', '128k', audio]);
    const out = join(promo, 'video', 'promo-1080p60.mp4');
    const progress = [];
    const r = await exportFilm({ html: join(promo, 'film', 'index.html'), out, audio, scale: 1, workers: 2, crf: 30, preset: 'ultrafast',
      chrome: CHROME, ffmpeg: FFMPEG, onProgress: (p) => progress.push(p) });
    assert.equal(r.frames, 60);
    assert.ok(Math.abs(r.duration - 1) < 0.02, `duration ${r.duration}`);
    assert.ok(r.bytes > 1000);
    const m = readMP4(out);
    assert.equal(m.samples, 60);
    assert.equal(m.width, 1920); assert.equal(m.height, 1080);
    assert.equal(Math.round(m.fps), 60);
    const probe = spawnSync(FFMPEG, ['-hide_banner', '-i', out], { encoding: 'utf8' }).stderr;
    assert.match(probe, /Audio: aac/);
    assert.ok(progress.length >= 1 && progress.at(-1).done === 60);
  } finally { rmSync(promo, { recursive: true, force: true }); }
});

test('exportFilm keeps every frame when the audio ends early', { skip: noBoth }, async () => {
  const promo = fixtureFilm(1, SLIDE);
  try {
    const audio = join(promo, 'short-tone.m4a');
    ff(['-f', 'lavfi', '-i', 'sine=frequency=440:duration=0.9:sample_rate=48000', '-c:a', 'aac', '-b:a', '128k', audio]);
    const out = join(promo, 'video', 'short-audio.mp4');
    const r = await exportFilm({ html: join(promo, 'film', 'index.html'), out, audio, scale: 1, workers: 2, crf: 30, preset: 'ultrafast',
      chrome: CHROME, ffmpeg: FFMPEG });
    assert.equal(r.frames, 60, `the export kept ${r.frames} of its 60 frames`);
    assert.equal(readMP4(out).samples, 60);
    assert.ok(Math.abs(r.duration - 1) < 0.02, `duration ${r.duration}`);
    const probe = spawnSync(FFMPEG, ['-hide_banner', '-i', out], { encoding: 'utf8' }).stderr;
    assert.match(probe, /Audio: aac/);
  } finally { rmSync(promo, { recursive: true, force: true }); }
});

test('exportFilm stops at its signal with an AbortError and no file; every browser goes through the caller\'s hook', { skip: noBoth }, async () => {
  const promo = fixtureFilm(3, SLIDE);
  try {
    const out = join(promo, 'video', 'stopped.mp4');
    const ac = new AbortController();
    const hooked = [];
    await assert.rejects(exportFilm({ html: join(promo, 'film', 'index.html'), out, scale: 1, workers: 2, crf: 30, preset: 'ultrafast',
      chrome: CHROME, ffmpeg: FFMPEG, signal: ac.signal, onBrowser: (b) => { hooked.push(typeof b.on); }, onProgress: () => ac.abort() }), { name: 'AbortError' });
    assert.equal(existsSync(out), false);
    assert.ok(hooked.length >= 2 && hooked.every((t) => t === 'function'), `the probe and each worker: ${hooked}`);
  } finally { rmSync(promo, { recursive: true, force: true }); }
});

test('openingCheck renders the first 3 s of a film to one sheet and rules on it', { skip: noChrome }, async () => {
  const good = fixtureFilm(3, SLIDE);
  const LATE = `F.scene({ id: 'hook', build(S) {
    const b = S.el('div', { cls: 'box' });
    S.tl.set(b, { x: 200, y: 440, autoAlpha: 0 }, 0).set(b, { autoAlpha: 1 }, 2.0);
  }});`;
  const late = fixtureFilm(3, LATE);
  try {
    const sheet = join(good, 'review', 'opening.jpg');
    const r = await openingCheck({ html: join(good, 'film', 'index.html'), sheet, chrome: CHROME });
    assert.deepEqual(r.frames.map((f) => f.t), [0, 0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2, 2.25, 2.5, 2.75]);
    assert.ok(existsSync(sheet) && readFileSync(sheet)[0] === 0xff, 'a JPEG sheet');
    assert.deepEqual(r.weak, [], JSON.stringify(r.frames));
    assert.equal(r.firstChangeAt, 0.25);
    const w = await openingCheck({ html: join(late, 'film', 'index.html'), sheet: null, chrome: CHROME });
    assert.match(w.weak.join(' '), /nothing moves by 1\.5 s/);
    assert.match(w.weak.join(' '), /first frame is blank/, 'an empty stage at 0.0 s is blank on the real film too');
  } finally { rmSync(good, { recursive: true, force: true }); rmSync(late, { recursive: true, force: true }); }
});

test('checkFluency flags a one-frame pop, paper-only frames and a frozen hold', { skip: noChrome }, async () => {
  const POP = `F.scene({ id: 'hook', build(S) {
    const b = S.el('div', { cls: 'box', style: { width: '640px', height: '400px' } });   // big enough to read as a pop
    S.tl.set(b, { x: 640, y: 340, autoAlpha: 0 }, 0).set(b, { autoAlpha: 1 }, 1.0);
  }});`;
  const promo = fixtureFilm(3, POP);
  try {
    const r = await checkFluency({ html: join(promo, 'film', 'index.html'), chrome: CHROME, workers: 2 });
    assert.equal(r.frames, 180);
    assert.ok(r.pops.some((p) => Math.abs(p.t - 1.0) < 0.05), JSON.stringify(r.pops));
    assert.ok(r.blanks.some((b) => b.t < 0.05 && b.frames >= 50), JSON.stringify(r.blanks));
    assert.ok(r.holds.some((h) => h.t > 0.95 && h.t < 1.1 && h.dur > 1.2), JSON.stringify(r.holds));
    assert.equal(r.pops[0].scene, 'hook');
  } finally { rmSync(promo, { recursive: true, force: true }); }
});

test('contactSheet renders labelled thumbnails into one JPEG with headless Chrome', { skip: noChrome }, async () => {
  const dir = tmp('promo-sheet-');
  try {
    const images = [];
    for (let i = 0; i < 5; i++) {
      const rgb = new Uint8Array(64 * 36 * 3).fill(40 * i);
      const f = join(dir, `f${String(i).padStart(3, '0')}_${(i * 0.5).toFixed(2).padStart(7, '0')}.png`);
      writeFileSync(f, encodePNG(64, 36, rgb)); images.push(f);
    }
    const out = join(dir, 'sheet.jpg');
    assert.equal(await contactSheet({ images, out, cols: 3, thumb: 160, chrome: CHROME }), out);
    const buf = readFileSync(out);
    assert.equal(buf[0], 0xff); assert.equal(buf[1], 0xd8);
    let o = 2, size = null;
    while (o < buf.length) {
      if (buf[o] !== 0xff) { o++; continue; }
      const mk = buf[o + 1];
      if (mk >= 0xc0 && mk <= 0xc3) { size = { h: buf.readUInt16BE(o + 5), w: buf.readUInt16BE(o + 7) }; break; }
      o += 2 + buf.readUInt16BE(o + 2);
    }
    assert.deepEqual(size, { w: 480, h: 180 });
    assert.ok(!readdirSync(dir).some((f) => f.endsWith('.html')), 'no temp page left next to the sheet');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('opening: a blank first frame, no motion by 1.5 s and a fade in are each weak; product-on-screen with early motion is strong', () => {
  const W = 64 * 36;
  const flat = (v) => new Uint8Array(W).fill(v);
  const card = () => { const a = flat(240); for (let i = 0; i < W; i += 7) a[i] = 30; return a; };   // a screen with content
  const moved = (base, n) => { const a = Uint8Array.from(base); for (let i = 0; i < n; i++) a[i] = 255 - a[i]; return a; };
  const strong = [card(), moved(card(), 40), moved(card(), 80), ...Array(9).fill(0).map(() => moved(card(), 120))];
  assert.deepEqual(openingVerdict(openingStats(strong, 0.25)), []);
  const blankStart = [flat(241), ...strong.slice(1)];
  assert.match(openingVerdict(openingStats(blankStart, 0.25)).join(' '), /first frame is blank/);
  const still = Array(12).fill(0).map(() => card());
  assert.match(openingVerdict(openingStats(still, 0.25)).join(' '), /nothing moves by 1\.5 s/);
  const fade = Array(12).fill(0).map((_, i) => { const a = flat(240); const k = Math.min(1, i / 6); for (let j = 0; j < W; j += 7) a[j] = 240 - Math.round(210 * k); return a; });
  assert.match(openingVerdict(openingStats(fade, 0.25)).join(' '), /fades in/);
  const at = (k) => Array(12).fill(0).map((_, i) => (i >= k ? moved(card(), 120) : card()));   // first change at k × 0.25 s
  assert.deepEqual(openingVerdict(openingStats(at(6), 0.25)), [], 'a first change at 1.5 s is in time');
  assert.deepEqual(openingVerdict(openingStats(at(7), 0.25)), ['nothing moves by 1.5 s (first change: 1.75)']);
});

test('opening: a light plate pushed in from 0.0 s, then a bold card at 2 s, is no fade in (the later card sets the peak)', () => {
  const w = 480; const h = 270;
  const frame = (t) => {
    const d = new Uint8Array(w * h).fill(240);
    const pw = Math.round(w * (0.30 + 0.25 * Math.min(t, 1.5))); const ph = Math.round(pw * 0.6);
    const x0 = (w - pw) >> 1; const y0 = (h - ph) >> 1;
    for (let y = y0; y < y0 + ph; y++) for (let x = x0; x < x0 + pw; x++) d[y * w + x] = ((x * 7 + y * 13) % 33 === 0) ? 40 : 255;
    if (t >= 2) for (let y = 160; y < 230; y++) for (let x = 60; x < 420; x++) d[y * w + x] = 30;
    return d;
  };
  const stats = openingStats(Array.from({ length: 12 }, (_, i) => frame(i * 0.25)), 0.25);
  assert.ok(stats.frames[0].contrast > 10 && stats.frames.at(-1).contrast > 80, JSON.stringify(stats.frames));
  assert.equal(stats.fadeIn, false);
  assert.deepEqual(openingVerdict(stats), []);
});
