import { SOUND_DRIFT, soundAt } from '../../../src/shared/sound-services.mjs';

const EARLY_S = 0.1;
const MUTE_KEY = 'worca.design.mute';

const clamp01 = (x) => Math.min(1, Math.max(0, x));

function playEl(el) {
  const p = el.play();
  if (p && typeof p.catch === 'function') p.catch(() => {});
}

function keep(el, on, local) {
  if (!on) {
    if (!el.paused) el.pause();
    return;
  }
  if (el.paused) {
    el.currentTime = local;
    playEl(el);
  } else if (Math.abs(el.currentTime - local) > SOUND_DRIFT) {
    el.currentTime = local;
  }
}

function each(els, fn) {
  for (const el of els) {
    try {
      fn(el);
    } catch {}
  }
}

export function createFilmSound({ doc, fileUrl }) {
  const win = doc.defaultView;
  let tracks = null;
  let clips = [];
  let music = null;
  let unlocked = new WeakSet();
  let destroyed = false;
  let muted = false;
  try {
    muted = win.localStorage.getItem(MUTE_KEY) === '1';
  } catch {}

  const elements = () => clips.map((c) => c.el).concat(music ? [music] : []);

  function make(file, loop) {
    const el = doc.createElement('audio');
    el.preload = 'auto';
    el.loop = loop;
    el.muted = muted;
    el.src = fileUrl(file);
    return el;
  }

  function drop() {
    each(elements(), (el) => {
      el.pause();
      el.removeAttribute('src');
      // Why: Dropping src alone does not stop the fetch: without load() an unattached <audio> keeps loading.
      el.load();
    });
    tracks = null;
    clips = [];
    music = null;
    unlocked = new WeakSet();
  }

  function silence() {
    each(elements(), (el) => {
      if (!el.paused) el.pause();
    });
  }

  return {
    load(next) {
      drop();
      if (destroyed) return;
      const list = Array.isArray(next?.clips) ? next.clips.filter((c) => typeof c?.file === 'string') : [];
      const m = typeof next?.music?.file === 'string' ? next.music : null;
      if (list.length === 0 && !m) return;
      tracks = { clips: list, music: m };
      clips = list.map((c) => ({ el: make(c.file, false), start: c.start, seconds: c.seconds }));
      music = m ? make(m.file, true) : null;
    },
    hasSound: () => tracks !== null,
    unlock() {
      each(elements(), (el) => {
        if (unlocked.has(el) || !el.paused) return;
        unlocked.add(el);
        playEl(el);
        el.pause();
      });
    },
    onTime({ t, playing, dur } = {}) {
      if (!tracks) return;
      if (playing !== true || !Number.isFinite(t)) {
        silence();
        return;
      }
      for (const c of clips) {
        each([c.el], (el) => keep(el, t >= c.start - EARLY_S && t < c.start + c.seconds, Math.max(0, t - c.start)));
      }
      if (!music) return;
      each([music], (el) => {
        const at = soundAt(tracks, t, dur).music;
        const volume = clamp01(at.volume);
        if (Number.isFinite(volume) && el.volume !== volume) el.volume = volume;
        keep(el, at.on, at.local);
      });
    },
    setMuted(on) {
      muted = on === true;
      each(elements(), (el) => {
        el.muted = muted;
      });
      try {
        win.localStorage.setItem(MUTE_KEY, muted ? '1' : '0');
      } catch {}
    },
    isMuted: () => muted,
    silence,
    destroy() {
      destroyed = true;
      drop();
    },
    _elements: elements,
  };
}
