import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { availableParallelism, totalmem } from 'node:os';
import { join } from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { fileURLToPath } from 'node:url';
import { findFfmpeg, toolHints } from '../../../assets/promo-kit/tools/find-tools.mjs';
import { exportStem } from '../../shared/design-names.mjs';
import { lastWords } from '../../shared/error-text.mjs';
import { MUSIC_FADE_IN, MUSIC_FADE_OUT } from '../../shared/sound-services.mjs';
import { openArtifactUnder } from '../runs/artifact-index.mjs';
import { abortError } from '../async-util.mjs';
import { signalTree } from '../engines/spawn.mjs';
import { scrubbedEnv } from '../plugin-shim.mjs';
import { assembleDesign } from './assemble.mjs';
import { ExportRefusal, readExportPlan } from './export.mjs';
import { designDir, designWorkDir } from './paths.mjs';
import { captureDoc, designChrome } from './render.mjs';
import { SOUND_DIR, soundTracks } from './sound.mjs';

export const FILM_MP4 = Object.freeze({ scale: 1, crf: 18, preset: 'veryfast', quality: 90 });
const WORKER_BYTES = 1.5 * 1024 ** 3;
const MAX_WORKERS = 8;
const CHILD_ENV = Object.freeze(['TMPDIR', 'CHROME_NO_SANDBOX']);
const MIX_RATE = 48000;
const FILM_MP4_CLI = fileURLToPath(new URL('./film-mp4-cli.mjs', import.meta.url));
const NO_CHROME = 'Video needs Chrome or Edge on this machine. Install one, or set WORCA_CHROME.';
const noFfmpeg = () => `Video needs ffmpeg on this machine. ${toolHints().ffmpeg}.`;
const FAILED = 'Could not make the video.';
const PROBLEMS_SHOWN = 20;
const PROBLEM_REF_MAX = 200;
const STDERR_KEEP = 4096;
const RM = Object.freeze({ recursive: true, force: true, maxRetries: 5, retryDelay: 100 });

const stopError = () => abortError('the video was stopped');

export function filmExportDir(id) {
  return join(designDir(id), 'export');
}

export function filmWorkers({ cpus = availableParallelism(), mem = totalmem(), env = process.env } = {}) {
  const set = String(env.WORCA_DESIGN_VIDEO_WORKERS ?? '');
  if (/^[1-9]\d*$/.test(set)) return Number(set);
  return Math.max(1, Math.min(cpus - 2, Math.floor(mem / WORKER_BYTES), MAX_WORKERS));
}

export const FILM_CAPTURE_SCRIPT = `(function () {
  var F = window.F;
  if (!F || !(F.DUR > 0)) { window.__film = { ready: false }; return; }
  var waits = [];
  try { document.fonts.forEach(function (face) { waits.push(face.load().catch(function () {})); }); } catch (e) { /* no font set */ }
  try { waits.push(document.fonts.ready); } catch (e) { /* no font set */ }
  [].forEach.call(document.images, function (img) { if (img.decode) waits.push(img.decode().catch(function () {})); });
  Promise.all(waits).then(function () {
    F.seek(0);
    window.__film = { ready: true, dur: F.DUR, fps: F.FPS, violations: F.violations, seek: function (t) { F.seek(t); return Promise.resolve(); } };
  });
})();`;

export function filmCaptureDoc({ workDir, plan }) {
  const page = assembleDesign({ workDir, plan, mode: 'standalone', kind: 'video', sound: false, embedded: true });
  return { html: captureDoc(page.html, { script: FILM_CAPTURE_SCRIPT }), problems: page.problems };
}

function filmSeconds(plan) {
  let sum = 0;
  for (const s of plan?.sections ?? []) if (Number.isFinite(s?.duration) && s.duration > 0) sum += s.duration;
  return sum;
}

const num = (x) => String(Number(Number(x).toFixed(3)));

export function filmMixArgs({ tracks, dur, dir, out }) {
  const clips = (tracks?.clips ?? []).filter((c) => c.start < dur && c.seconds > 0);
  const music = tracks?.music ?? null;
  if (!clips.length && !music) return null;
  const inputs = [];
  const chains = [];
  const mixed = [];
  const head = (i) => `[${i}:a]aresample=${MIX_RATE},aformat=sample_fmts=fltp:channel_layouts=stereo`;
  clips.forEach((c, i) => {
    inputs.push('-i', join(dir, c.file));
    chains.push(`${head(i)},atrim=0:${num(c.seconds)},asetpts=PTS-STARTPTS,adelay=${Math.round(c.start * 1000)}:all=1[c${i}]`);
    mixed.push(`[c${i}]`);
  });
  if (music) {
    inputs.push('-i', join(dir, music.file));
    chains.push(`${head(clips.length)},atrim=0:${num(music.seconds)},asetpts=PTS-STARTPTS,aloop=loop=-1:size=${Math.round(music.seconds * MIX_RATE)},`
      + `atrim=0:${num(dur)},volume=${num(music.gain)},afade=t=in:st=0:d=${num(MUSIC_FADE_IN)},`
      + `afade=t=out:st=${num(Math.max(0, dur - MUSIC_FADE_OUT))}:d=${num(MUSIC_FADE_OUT)}[m]`);
    mixed.push('[m]');
  }
  chains.push(`${mixed.join('')}amix=inputs=${mixed.length}:normalize=0:duration=longest,apad=whole_dur=${num(dur)},atrim=0:${num(dur)}[out]`);
  return [...inputs, '-filter_complex', chains.join(';'), '-map', '[out]', '-c:a', 'pcm_s16le', '-ar', String(MIX_RATE), '-ac', '2', out];
}

export async function prepareFilmJob({ design, dir }) {
  const workDir = designWorkDir(design.id);
  const plan = readExportPlan(design);
  const { html, problems } = filmCaptureDoc({ workDir, plan });
  const seconds = filmSeconds(plan);
  const fps = plan.canvas.fps;
  const hash = createHash('sha256').update(JSON.stringify([1, FILM_MP4, seconds, fps])).update('\0').update(html);
  writeFileSync(join(dir, 'capture.html'), html);

  const tracks = soundTracks(workDir, plan);
  const files = tracks ? [...tracks.clips.map((c) => c.file), ...(tracks.music ? [tracks.music.file] : [])] : [];
  const mix = files.length ? filmMixArgs({ tracks, dur: seconds, dir: join(dir, 'sound'), out: join(dir, 'mix.wav') }) : null;
  if (mix) {
    mkdirSync(join(dir, 'sound'));
    hash.update('\0').update(JSON.stringify(tracks));
    for (const file of files) {
      // Why: Agents write work/: a plain read would follow a planted link, or hang on a FIFO.
      const fh = await openArtifactUnder(workDir, `${SOUND_DIR}/${file}`);
      if (!fh) throw new Error(`the sound file ${file} is no longer there`);
      let bytes;
      try { bytes = await fh.readFile(); } finally { await fh.close(); }
      hash.update('\0').update(bytes);
      writeFileSync(join(dir, 'sound', file), bytes);
    }
  }
  const job = {
    v: 1, html: join(dir, 'capture.html'), out: join(dir, 'film.mp4'), audio: mix ? join(dir, 'mix.wav') : null, mix,
    workers: filmWorkers(), ...FILM_MP4,
  };
  writeFileSync(join(dir, 'job.json'), JSON.stringify(job));
  return { key: hash.digest('hex'), total: Math.round(seconds * fps), seconds, problems };
}

export function renderFilmMp4({
  dir, chrome, ffmpeg, signal = null, onProgress = null, spawnImpl = spawn, stallMs = 120000, graceMs = 5000, kill = signalTree,
  env = process.env,
} = {}) {
  const childEnv = scrubbedEnv(process.platform, env);
  for (const name of CHILD_ENV) if (env[name]) childEnv[name] = env[name];
  return new Promise((resolve, reject) => {
    let child = null;
    let settled = false;
    let made = null;
    let said = '';
    let tail = '';
    let rest = '';
    let stalled = false;
    let stall = null;
    let grace = null;
    const settle = (err, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(stall);
      clearTimeout(grace);
      signal?.removeEventListener('abort', onAbort);
      if (err) reject(err);
      else resolve(value);
    };
    const watch = () => {
      clearTimeout(stall);
      stall = setTimeout(() => { stalled = true; kill(child, 'SIGKILL'); }, stallMs);
      stall.unref?.();
    };
    function onAbort() {
      clearTimeout(stall);
      try { child.stdin.end(); } catch {}
      grace = setTimeout(() => kill(child, 'SIGKILL'), graceMs);
      grace.unref?.();
    }
    const onLine = (line) => {
      let msg = null;
      try { msg = JSON.parse(line); } catch { return; }
      if (msg?.type === 'progress') {
        watch();
        onProgress?.({ done: Number(msg.done) || 0, total: Number(msg.total) || 0 });
      } else if (msg?.type === 'done') {
        made = {
          frames: Number(msg.frames) || 0, seconds: Number(msg.seconds) || 0, bytes: Number(msg.bytes) || 0,
          violations: Array.isArray(msg.violations) ? msg.violations.map(String) : [],
        };
      } else if (msg?.type === 'error') {
        said = String(msg.message ?? '');
      }
    };
    try {
      child = spawnImpl(process.execPath, [FILM_MP4_CLI, join(dir, 'job.json'), chrome, ffmpeg], {
        cwd: dir,
        env: childEnv,
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
        // Why: Its own process group: without it, a kill leaves the browsers and encoders running.
        detached: process.platform !== 'win32',
      });
    } catch (e) {
      settle(e);
      return;
    }
    // Why: Without a listener, a broken pipe to a child that died first ends the whole server.
    child.stdin?.on('error', () => {});
    const decoder = new StringDecoder('utf8');
    child.stdout?.on('data', (chunk) => {
      rest += decoder.write(chunk);
      const lines = rest.split('\n');
      rest = lines.pop();
      for (const line of lines) if (line.trim()) onLine(line);
    });
    child.stderr?.on('data', (chunk) => { tail = (tail + chunk.toString('utf8')).slice(-STDERR_KEEP); });
    child.on('error', (e) => settle(signal?.aborted ? stopError() : e));
    child.on('close', (code) => {
      if (signal?.aborted) settle(stopError());
      else if (stalled) settle(new Error('the render stopped making progress'));
      else if (code === 0) settle(made ? null : new Error('the render ended without a video'), made);
      else settle(new Error(said || lastWords(tail) || `exit ${code}`));
    });
    watch();
    if (signal?.aborted) onAbort();
    else signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function shownProblems(problems) {
  const list = Array.isArray(problems) ? problems : [];
  return {
    total: list.length,
    shown: list.slice(0, PROBLEMS_SHOWN).map((p) => ({ ref: String(p?.ref ?? '').slice(0, PROBLEM_REF_MAX), why: String(p?.why ?? '') })),
  };
}

function readKept(id) {
  try {
    const root = filmExportDir(id);
    const rec = JSON.parse(readFileSync(join(root, 'film.json'), 'utf8'));
    if (rec?.v !== 1 || typeof rec.key !== 'string' || statSync(join(root, 'film.mp4')).size !== rec.bytes) return null;
    return { key: rec.key, bytes: rec.bytes, frames: rec.frames, seconds: rec.seconds, problems: rec.problems };
  } catch {
    return null;
  }
}

export function createFilmExports({ render = renderFilmMp4, prepare = prepareFilmJob, chrome = designChrome, ffmpeg = findFfmpeg, limit = 1 } = {}) {
  const jobs = new Map();
  const waiting = [];
  const runs = new Set();
  const preparing = new Set();
  const stops = new Map();
  let active = 0;

  const view = (job) => {
    if (!job) return { state: 'none' };
    if (job.state === 'ready') return { state: 'ready', key: job.key, bytes: job.bytes, frames: job.frames, seconds: job.seconds, problems: job.problems };
    if (job.state === 'failed') return { state: 'failed', error: job.error };
    return { state: job.state, done: job.done, total: job.total, key: job.key };
  };
  const open = (job) => job?.state === 'queued' || job?.state === 'rendering';

  function keep(job, made) {
    const root = filmExportDir(job.id);
    rmSync(join(root, 'film.json'), { force: true });
    renameSync(join(job.dir, 'film.mp4'), join(root, 'film.mp4'));
    const rec = { v: 1, key: job.key, bytes: statSync(join(root, 'film.mp4')).size, frames: made.frames, seconds: made.seconds, problems: job.problems };
    const tmp = join(root, `film.json.tmp-${randomBytes(4).toString('hex')}`);
    writeFileSync(tmp, JSON.stringify(rec));
    renameSync(tmp, join(root, 'film.json'));
    return rec;
  }

  async function runJob(job) {
    try {
      const made = await render({
        dir: job.dir, chrome: job.chrome, ffmpeg: job.ffmpeg, signal: job.ac.signal,
        onProgress: ({ done, total }) => { job.done = done; if (total > 0) job.total = total; },
      });
      if (job.ac.signal.aborted) return;
      Object.assign(job, keep(job, made), { state: 'ready' });
    } catch (e) {
      if (job.ac.signal.aborted) return;
      // Why: The child's error can name server paths: log it, never show it.
      console.error(`[worca-design] video export of ${job.id} failed: ${e?.message ?? e}`);
      Object.assign(job, { state: 'failed', error: FAILED });
    } finally {
      try { rmSync(job.dir, RM); } catch (e) { console.error(`[worca-design] video export folder of ${job.id} not removed: ${e?.message ?? e}`); }
      active -= 1;
      pump();
    }
  }

  function pump() {
    while (active < limit && waiting.length) {
      const job = waiting.shift();
      active += 1;
      job.state = 'rendering';
      const run = runJob(job).finally(() => runs.delete(run));
      runs.add(run);
      job.run = run;
    }
  }

  function stop(designId) {
    stops.set(designId, (stops.get(designId) ?? 0) + 1);
    drop(designId);
  }

  function drop(designId) {
    const job = jobs.get(designId);
    if (!job) return;
    jobs.delete(designId);
    if (!open(job)) return;
    job.ac.abort();
    const at = waiting.indexOf(job);
    if (at < 0) return;
    waiting.splice(at, 1);
    try { rmSync(job.dir, RM); } catch {}
  }

  async function start(design) {
    const chromeBin = chrome();
    if (!chromeBin) throw new ExportRefusal(422, 'no-chrome', NO_CHROME);
    const ffmpegBin = ffmpeg();
    if (!ffmpegBin) throw new ExportRefusal(422, 'no-ffmpeg', noFfmpeg());
    const root = filmExportDir(design.id);
    mkdirSync(root, { recursive: true, mode: 0o700 });
    const live = new Set([...[...jobs.values()].map((j) => j.dir), ...preparing]);
    for (const name of readdirSync(root)) {
      if (name.startsWith('job-') && !live.has(join(root, name))) rmSync(join(root, name), RM);
    }
    const dir = join(root, `job-${randomBytes(4).toString('hex')}`);
    mkdirSync(dir);
    preparing.add(dir);
    const stopsBefore = stops.get(design.id) ?? 0;
    let prepared;
    try {
      prepared = await prepare({ design, dir });
    } catch (e) {
      rmSync(dir, RM);
      throw e;
    } finally {
      preparing.delete(dir);
    }
    if ((stops.get(design.id) ?? 0) !== stopsBefore) {
      rmSync(dir, RM);
      return view(jobs.get(design.id));
    }
    const now = jobs.get(design.id);
    if (open(now) && now.key === prepared.key) {
      rmSync(dir, RM);
      return view(now);
    }
    const kept = readKept(design.id);
    if (kept?.key === prepared.key) {
      rmSync(dir, RM);
      drop(design.id);
      const ready = { id: design.id, state: 'ready', ...kept };
      jobs.set(design.id, ready);
      return view(ready);
    }
    drop(design.id);
    const job = {
      id: design.id, state: 'queued', key: prepared.key, done: 0, total: prepared.total, dir, ac: new AbortController(),
      chrome: chromeBin, ffmpeg: ffmpegBin, problems: shownProblems(prepared.problems), run: null,
    };
    jobs.set(design.id, job);
    waiting.push(job);
    pump();
    return view(job);
  }

  function file(design, key) {
    if (typeof key !== 'string' || !key) return null;
    const kept = readKept(design.id);
    if (kept?.key !== key) return null;
    return { path: join(filmExportDir(design.id), 'film.mp4'), bytes: kept.bytes, name: `${exportStem(design.title)}.mp4` };
  }

  async function forget(designId) {
    const run = jobs.get(designId)?.run;
    stop(designId);
    await run;
  }

  return {
    start, stop, file, forget,
    status: (designId) => view(jobs.get(designId)),
    idle: async () => { while (runs.size) await Promise.allSettled([...runs]); },
  };
}

export const filmExports = createFilmExports();
