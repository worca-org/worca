import { createHash } from 'node:crypto';
import { closeSync, constants as fsc, fstatSync, lstatSync, openSync, readSync } from 'node:fs';
import { join } from 'node:path';
import { round3 } from '../elevenlabs.mjs';
import {
  MUSIC_GAIN, MUSIC_KEEP_SLACK, SOUND_LIMITS, SOUND_SERVICE, VOICE_LEAD, VOICE_TAIL, musicPrompt,
} from '../../shared/sound-services.mjs';
import { isSectionId } from './ids.mjs';
import { inWorkFolder, placeWorkBytes, readFolder, removeWorkEntry } from './paths.mjs';
import { createSemaphore } from './semaphore.mjs';
import { abortError, isAbort } from '../async-util.mjs';
import { isObj } from '../../shared/is.mjs';

export const SOUND_DIR = 'assets/sound';
export const SOUND_MANIFEST = 'sound.json';

const SOUND_PARTS = SOUND_DIR.split('/');
const MAX_SCENE = 600;
// Why: An agent can swap this file after the lstat: never follow a link, never wait on a pipe.
const OPEN_MANIFEST = fsc.O_RDONLY | (fsc.O_NOFOLLOW ?? 0) | (fsc.O_NONBLOCK ?? 0);
const SOUND_EXTS = Object.freeze(['mp3', 'wav']);
const CLIP_FILE_RE = /^voice-[a-z][a-z0-9-]{0,31}\.(mp3|wav)$/;
const MUSIC_FILE_RE = /^music\.(mp3|wav)$/;
const KEY_RE = /^[0-9a-f]{64}$/;
const SENTENCE_END_RE = /[.!?…]$/;

const REASONS = Object.freeze({
  unreachable: 'ElevenLabs could not be reached',
  notSound: 'ElevenLabs answered with something that is not sound',
  notSaved: 'the sound could not be saved',
  tooLong: (id) => `the voice for ${id} is longer than a scene can be`,
});

const finite = Number.isFinite;
const durationOf = (section) => (finite(section?.duration) ? section.duration : 0);
const hasSay = (section) => typeof section?.say === 'string' && section.say.trim() !== '';
const stopError = () => abortError('This operation was aborted');
const otherExt = (ext) => (ext === 'mp3' ? 'wav' : 'mp3');
const warn = (what, err) => console.warn(`[worca-design] sound: ${what} (${err?.code ?? err?.message ?? err})`);

const sha256 = (parts) => createHash('sha256').update(JSON.stringify(parts)).digest('hex');

export function clipKey({ voiceId, model, text }) {
  return sha256(['voice', voiceId, model, text]);
}

export function musicKey({ prompt, model }) {
  return sha256(['music', prompt, model]);
}

function readManifestFile(path) {
  const max = SOUND_LIMITS.manifestBytes;
  let fd;
  try {
    const seen = lstatSync(path);
    if (!seen.isFile() || seen.size > max) return null;
    // Why: An agent can swap in a link or a pipe after the lstat: a plain open would follow it or hang.
    fd = openSync(path, OPEN_MANIFEST);
  } catch {
    return null;
  }
  try {
    const st = fstatSync(fd);
    if (!st.isFile() || st.size > max) return null;
    const buf = Buffer.alloc(max + 1);
    let got = 0;
    for (let n; got < buf.length && (n = readSync(fd, buf, got, buf.length - got, got)) > 0;) got += n;
    if (got > max) return null;
    return JSON.parse(buf.toString('utf8', 0, got));
  } catch {
    return null;
  } finally {
    closeSync(fd);
  }
}

function cleanClip(c) {
  if (!isObj(c) || !isSectionId(c.id)) return null;
  if (typeof c.file !== 'string' || !CLIP_FILE_RE.test(c.file) || !c.file.startsWith(`voice-${c.id}.`)) return null;
  if (!finite(c.at) || c.at < 0 || !finite(c.seconds) || c.seconds <= 0) return null;
  if (typeof c.key !== 'string' || !KEY_RE.test(c.key) || typeof c.text !== 'string' || !Array.isArray(c.cues)) return null;
  const cues = [];
  for (const q of c.cues) {
    if (!isObj(q) || !finite(q.t) || typeof q.text !== 'string') return null;
    cues.push({ t: q.t, text: q.text });
  }
  return { id: c.id, file: c.file, key: c.key, at: c.at, seconds: c.seconds, text: c.text, cues };
}

function cleanMusic(m) {
  if (!isObj(m) || typeof m.file !== 'string' || !MUSIC_FILE_RE.test(m.file)) return null;
  if (!finite(m.seconds) || m.seconds <= 0 || !finite(m.gain) || m.gain <= 0) return null;
  if (typeof m.key !== 'string' || !KEY_RE.test(m.key)) return null;
  return { file: m.file, key: m.key, seconds: m.seconds, gain: m.gain, prompt: typeof m.prompt === 'string' ? m.prompt : '' };
}

function cleanManifest(raw) {
  if (!isObj(raw) || raw.v !== 1) return null;
  const v = raw.voice;
  const voice = isObj(v) && typeof v.id === 'string' && typeof v.name === 'string' && typeof v.model === 'string'
    ? { id: v.id, name: v.name, model: v.model }
    : null;
  const clips = [];
  const ids = new Set();
  for (const c of Array.isArray(raw.clips) ? raw.clips : []) {
    const clip = cleanClip(c);
    if (!clip || ids.has(clip.id)) continue;
    ids.add(clip.id);
    clips.push(clip);
  }
  return { v: 1, voice, clips, music: cleanMusic(raw.music) };
}

function isThere(base, file) {
  try {
    return lstatSync(join(base, file)).isFile();
  } catch {
    return false;
  }
}

function look(workDir) {
  try {
    // Why: An agent can make assets/ or sound/ a link, so each folder is held open, never joined by path.
    // Why: An agent can make assets/ or sound/ a link: read by path, another design's sound would play.
    return readFolder(workDir, SOUND_PARTS, (base) => {
      const manifest = cleanManifest(readManifestFile(join(base, SOUND_MANIFEST)));
      if (!manifest) return null;
      const files = [...manifest.clips.map((c) => c.file), ...(manifest.music ? [manifest.music.file] : [])];
      return { manifest, there: new Set(files.filter((f) => isThere(base, f))) };
    });
  } catch {
    return null;
  }
}

export function readSoundManifest(workDir) {
  return look(workDir)?.manifest ?? null;
}

export function soundTracks(workDir, plan) {
  if (plan?.kind !== 'video') return null;
  const seen = look(workDir);
  if (!seen) return null;
  const { manifest, there } = seen;
  const byId = new Map(manifest.clips.map((c) => [c.id, c]));
  const clips = [];
  let before = 0;
  for (const section of Array.isArray(plan.sections) ? plan.sections : []) {
    const c = byId.get(section?.id);
    if (c && typeof section.say === 'string' && section.say === c.text && there.has(c.file)) {
      clips.push({ id: c.id, file: c.file, start: round3(before + c.at), seconds: c.seconds });
    }
    before += durationOf(section);
  }
  const m = manifest.music;
  const music = m && there.has(m.file) ? { file: m.file, seconds: m.seconds, gain: m.gain } : null;
  return clips.length || music ? { clips, music } : null;
}

export function sentenceCues(text, words, at) {
  const list = Array.isArray(words) ? words.filter((w) => typeof w?.w === 'string' && finite(w.t0)) : [];
  if (!list.length) return [{ t: at, text }];
  const cues = [];
  let sentence = [];
  const close = () => {
    cues.push({ t: round3(sentence[0].t0 + at), text: sentence.map((w) => w.w).join(' ') });
    sentence = [];
  };
  for (const w of list) {
    sentence.push(w);
    if (SENTENCE_END_RE.test(w.w)) close();
  }
  if (sentence.length) close();
  return cues;
}

export function fitDurations(plan, clips) {
  const grown = [];
  const dropped = [];
  const sections = (Array.isArray(plan?.sections) ? plan.sections : []).map((section) => {
    const clip = clips?.get(section.id);
    if (!clip) return { ...section };
    const need = round3(VOICE_LEAD + clip.seconds + VOICE_TAIL);
    if (need > MAX_SCENE) {
      dropped.push(section.id);
      return { ...section };
    }
    const to = Math.ceil(need * 10 - 1e-9) / 10;
    if (!(to > section.duration)) return { ...section };
    grown.push({ id: section.id, from: section.duration, to });
    return { ...section, duration: to };
  });
  return { plan: { ...plan, sections }, grown, dropped };
}

// Why: A throw here would skip the manifest write that follows and lose a clip already paid for.
function removeQuietly(designId, base, file) {
  try {
    removeWorkEntry(designId, base, file, { aside: true });
  } catch (err) {
    warn(`${file} could not be removed: left in place`, err);
  }
}

function writeSound(designId, text, { put = null, drop = [] } = {}) {
  inWorkFolder(designId, SOUND_PARTS, { create: true }, (base) => {
    for (const file of drop) removeQuietly(designId, base, file);
    if (put) {
      placeWorkBytes(designId, base, put.file, put.bytes);
      removeQuietly(designId, base, put.other);
    }
    // Why: The manifest goes last: a crash in between must not list new words over an old voice file.
    placeWorkBytes(designId, base, SOUND_MANIFEST, Buffer.from(text));
  });
}

const isSound = (got) => SOUND_EXTS.includes(got?.ext) && got.bytes instanceof Uint8Array && finite(got.seconds) && got.seconds > 0;

export async function makeSound({ designId, workDir, plan, sound, speak, compose, signal, book, atOnce = SOUND_LIMITS.atOnce }) {
  const voiceId = sound?.voice?.id;
  const voice = { id: voiceId, name: sound?.voice?.name, model: SOUND_SERVICE.voiceModel };
  const sections = Array.isArray(plan?.sections) ? plan.sections : [];
  const wanted = typeof voiceId === 'string' ? sections.filter((s) => isSectionId(s?.id) && hasSay(s)) : [];
  const jobs = wanted.map((s, i) => ({
    id: s.id,
    text: s.say,
    key: clipKey({ voiceId, model: SOUND_SERVICE.voiceModel, text: s.say }),
    previousText: wanted[i - 1]?.say,
    nextText: wanted[i + 1]?.say,
  }));
  const jobOf = new Map(jobs.map((j) => [j.id, j]));
  const prompt = musicPrompt(sound?.music);
  const musicWanted = prompt === null ? null : musicKey({ prompt, model: SOUND_SERVICE.musicModel });
  const failed = [];
  const made = { voice: 0, reused: 0, music: false };
  const madeNow = new Set();
  const voiceFail = (id, reason) => {
    if (failed.some((f) => f.what === 'voice' && f.reason === reason)) return;
    failed.push(id == null ? { what: 'voice', reason } : { what: 'voice', id, reason });
  };
  const bookQuietly = (got, what) => {
    try {
      book(got?.costUsd, got?.model);
    } catch (err) {
      warn(`${what} was not booked`, err);
    }
  };

  const seen = look(workDir);
  const there = seen?.there ?? new Set();
  let clips = new Map();
  let music = seen?.manifest.music && there.has(seen.manifest.music.file) ? seen.manifest.music : null;
  let last = seen ? JSON.stringify(seen.manifest) : null;
  const textOf = (c, m) => JSON.stringify({ v: 1, voice, clips: jobs.filter((j) => c.has(j.id)).map((j) => c.get(j.id)), music: m });
  const save = (c, m, what) => {
    const text = textOf(c, m);
    if (Buffer.byteLength(text) > SOUND_LIMITS.manifestBytes) throw new Error(`the manifest would pass ${SOUND_LIMITS.manifestBytes} bytes`);
    writeSound(designId, text, what);
    last = text;
  };

  const pruned = [];
  let gone = false;
  for (const c of seen?.manifest.clips ?? []) {
    const job = jobOf.get(c.id);
    if (!job || c.key !== job.key || c.text !== job.text) pruned.push(c.file);
    else if (there.has(c.file)) clips.set(c.id, c);
    else gone = true;
  }
  const listed = seen?.manifest.music ?? null;
  if (listed && listed.key !== musicWanted) {
    pruned.push(...SOUND_EXTS.map((ext) => `music.${ext}`));
    music = null;
  } else if (listed && !music) {
    gone = true;
  }
  if (pruned.length || gone) {
    try {
      save(clips, music, { drop: pruned });
    } catch (err) {
      warn('the old sound could not be removed', err);
      voiceFail(null, REASONS.notSaved);
    }
  }

  const sem = createSemaphore(atOnce);
  let stop = null;
  let aborted = null;
  const todo = jobs.filter((j) => !clips.has(j.id));
  const makeClip = async (job) => {
    let held = false;
    try {
      await sem.acquire({ signal });
      held = true;
      if (stop) return;
      let got;
      try {
        got = await speak({ text: job.text, voiceId, previousText: job.previousText, nextText: job.nextText, signal });
      } catch (err) {
        if (isAbort(err)) {
          aborted ??= err;
        } else if (err?.name === 'SoundError') {
          voiceFail(job.id, err.message);
          if (err.status === 401) stop = 'all';
          else if ((err.status === 402 || err.status === 403) && stop !== 'all') stop = 'voice';
        } else {
          warn(`the voice for ${job.id} was not made`, err);
          voiceFail(job.id, REASONS.unreachable);
        }
        return;
      }
      // Why: Paid for: book and save it even when the signal has aborted meanwhile.
      bookQuietly(got, `the voice for ${job.id}`);
      if (!isSound(got)) {
        voiceFail(job.id, REASONS.notSound);
        return;
      }
      const clip = {
        id: job.id, file: `voice-${job.id}.${got.ext}`, key: job.key, at: VOICE_LEAD, seconds: got.seconds, text: job.text,
        cues: sentenceCues(job.text, got.words, VOICE_LEAD),
      };
      const next = new Map(clips).set(job.id, clip);
      try {
        save(next, music, { put: { file: clip.file, bytes: got.bytes, other: `voice-${job.id}.${otherExt(got.ext)}` } });
      } catch (err) {
        warn(`the voice for ${job.id} was not saved`, err);
        voiceFail(job.id, REASONS.notSaved);
        return;
      }
      clips = next;
      madeNow.add(job.id);
    } catch (err) {
      if (isAbort(err)) aborted ??= err;
      else {
        warn(`the voice for ${job.id} was not made`, err);
        voiceFail(job.id, REASONS.unreachable);
      }
    } finally {
      if (held) sem.release();
    }
  };
  // Why: A stop is thrown only after every call settled: a late clip would be written after the round.
  await Promise.all(todo.map(makeClip));
  if (aborted) throw aborted;
  if (signal?.aborted) throw stopError();

  const fit = fitDurations(plan, clips);
  if (fit.dropped.length) {
    const next = new Map(clips);
    for (const id of fit.dropped) next.delete(id);
    try {
      save(next, music, { drop: fit.dropped.map((id) => clips.get(id).file) });
    } catch (err) {
      warn('a voice longer than a scene could not be removed', err);
      voiceFail(null, REASONS.notSaved);
    }
    clips = next;
    for (const id of fit.dropped) failed.push({ what: 'voice', id, reason: REASONS.tooLong(id) });
  }

  const length = round3(fit.plan.sections.reduce((t, s) => t + durationOf(s), 0));
  if (prompt !== null && stop !== 'all') {
    const max = SOUND_LIMITS.musicMaxSec;
    const keep = music && (length <= music.seconds + MUSIC_KEEP_SLACK || music.seconds >= max - MUSIC_KEEP_SLACK);
    if (!keep) {
      let got = null;
      try {
        got = await compose({ prompt, seconds: Math.min(max, Math.max(SOUND_LIMITS.musicMinSec, length)), signal });
      } catch (err) {
        if (isAbort(err)) throw err;
        if (err?.name === 'SoundError') {
          failed.push({ what: 'music', reason: err.message });
        } else {
          warn('the music was not made', err);
          failed.push({ what: 'music', reason: REASONS.unreachable });
        }
      }
      if (got) {
        bookQuietly(got, 'the music');
        if (!isSound(got)) {
          failed.push({ what: 'music', reason: REASONS.notSound });
        } else {
          const track = { file: `music.${got.ext}`, key: musicWanted, seconds: got.seconds, gain: MUSIC_GAIN, prompt };
          try {
            save(clips, track, { put: { file: track.file, bytes: got.bytes, other: `music.${otherExt(got.ext)}` } });
            music = track;
            made.music = true;
          } catch (err) {
            warn('the music was not saved', err);
            failed.push({ what: 'music', reason: REASONS.notSaved });
          }
        }
      }
    }
  }

  if (textOf(clips, music) !== last && (last !== null || clips.size || music)) {
    try {
      save(clips, music);
    } catch (err) {
      warn('the manifest was not saved', err);
      voiceFail(null, REASONS.notSaved);
    }
  }
  if (signal?.aborted) throw stopError();
  made.voice = [...madeNow].filter((id) => clips.has(id)).length;
  made.reused = clips.size - made.voice;
  return {
    plan: fit.plan,
    grown: fit.grown,
    clips: new Map(jobs.filter((j) => clips.has(j.id)).map((j) => [j.id, clips.get(j.id)])),
    music,
    made,
    failed,
  };
}

export function removeSound(designId) {
  // Why: An agent can make assets/ a link: removed by path, the files of another folder would be gone.
  inWorkFolder(designId, ['assets'], {}, (assets) => removeWorkEntry(designId, assets, 'sound', { aside: true }));
}
