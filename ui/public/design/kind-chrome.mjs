import { createDeckRail } from './deck-rail.mjs';
import { createFilmBar } from './film-transport.mjs';
import { createFilmSound } from './film-sound.mjs';

export function createKindChrome({ doc, wrap, kind, post, openRailFrame, colorOf, loadTracks, fileUrl }) {
  let lastBoard = null;
  let lastJson = '';
  let destroyed = false;
  let view = null;
  let rail = null;
  let fresh = false;
  let runIds = null;
  let visibleId = null;
  let film = null;
  let filmMode = 'build';
  let lastT = null;
  let queued = null;
  const player = kind === 'video' && typeof loadTracks === 'function' && typeof fileUrl === 'function'
    ? createFilmSound({ doc, fileUrl })
    : null;
  let sound = { on: false, muted: player ? player.isMuted() : false };
  let loadSeq = 0;

  function setSound(next) {
    sound = next;
    film?.setSound(sound);
  }

  async function loadSound(seq) {
    let tracks = null;
    try {
      tracks = await loadTracks();
    } catch {
      tracks = null;
    }
    if (seq !== loadSeq) return;
    player.load(tracks);
    setSound({ on: player.hasSound(), muted: player.isMuted() });
  }

  function onVisibility() {
    if (doc.visibilityState === 'hidden') player.silence();
  }
  if (player) doc.addEventListener('visibilitychange', onVisibility);

  function postBoard() {
    post('board', { ...lastBoard });
  }

  const railFits = (v) => Boolean(v && v.regions?.rail && v.docMode === 'run' && !v.live);

  function closeRail() {
    if (!rail) return;
    rail.destroy();
    rail = null;
  }

  function feedRail() {
    rail.setSections(view.sections);
    rail.layout({ ch: view.regions.rail.h });
  }

  function openRail() {
    fresh = false;
    rail = createDeckRail({
      doc, host: wrap, openRailFrame,
      onGoto: (index) => { if (rail && railFits(view)) post('goto', { index }); },
    });
    feedRail();
    rail.setRunIds(runIds);
    if (visibleId !== null) rail.setVisible(visibleId);
  }

  function syncRail() {
    if (railFits(view)) {
      if (rail) feedRail();
      else if (fresh) openRail();
      return;
    }
    if (!rail) return;
    if (view && !view.live && view.docMode === 'run') fresh = true;
    closeRail();
  }

  function makeFilm() {
    const bar = createFilmBar({
      doc, host: wrap, colorOf,
      onSeek: (t) => post('seek', { at: t }),
      onPlay: () => {
        player?.unlock();
        post('play', {});
      },
      onPause: () => post('pause', {}),
      onMute: (muted) => {
        if (!player) return;
        player.setMuted(muted);
        setSound({ on: sound.on, muted: player.isMuted() });
      },
    });
    bar.setSound(sound);
    return bar;
  }

  function syncFilm() {
    if (kind !== 'video' || !view?.regions?.timeline) return;
    film ??= makeFilm();
    film.setSections(view.sections);
    const next = view.docMode === 'run' && !view.live ? 'run' : 'build';
    if (next === filmMode) return;
    if (filmMode === 'run' && view.live) post('pause', {});
    if (filmMode === 'run') player?.silence();
    filmMode = next;
    film.setMode(next);
  }

  function onFilmMessage(msg) {
    if (!film || filmMode !== 'run') return;
    if (msg.t === 'time') {
      if (Number.isFinite(msg.at)) lastT = msg.at;
      film.setTime({ t: msg.at, playing: msg.playing, dur: msg.dur });
      if (sound.on) player.onTime({ t: msg.at, playing: msg.playing, dur: msg.dur });
    } else if (msg.t === 'visible' && typeof msg.id === 'string') film.setVisible(msg.id);
  }

  function onRunDocMessage(msg) {
    onFilmMessage(msg);
    if (view?.docMode !== 'run') return;
    if (msg.t === 'rects') {
      runIds = Array.isArray(msg.sections) ? msg.sections.map((s) => s?.id).filter((id) => typeof id === 'string') : [];
      rail?.setRunIds(runIds);
    } else if (msg.t === 'visible' && typeof msg.id === 'string') {
      visibleId = msg.id;
      rail?.setVisible(msg.id);
    }
  }

  return {
    update(next) {
      if (destroyed) return;
      view = next ?? null;
      syncRail();
      syncFilm();
      const board = view?.board ?? null;
      if (!board) {
        lastBoard = null;
        lastJson = '';
        return;
      }
      const json = JSON.stringify(board);
      if (json === lastJson) return;
      lastBoard = { ...board };
      lastJson = json;
      postBoard();
    },
    onFrameMessage(msg) {
      if (destroyed || typeof msg?.t !== 'string') return;
      if (msg.t !== 'ready') {
        onRunDocMessage(msg);
        return;
      }
      closeRail();
      runIds = null;
      visibleId = null;
      film?.setTime({ t: 0, playing: false });
      lastT = 0;
      film?.setVisible(null);
      if (player) {
        loadSeq += 1;
        player.silence();
        setSound({ on: false, muted: player.isMuted() });
        if (msg.mode === 'run') void loadSound(loadSeq);
      }
      fresh = msg.mode === 'run';
      const q = msg.mode === 'run' ? queued : null;
      queued = null;
      if (q) {
        if (kind === 'video' && Number.isFinite(q.filmT)) post('seek', { at: q.filmT });
        else if (kind !== 'video' && Number.isInteger(q.slide) && q.slide >= 0) post('goto', { index: q.slide });
      }
      if (fresh) syncRail();
      else if (msg.mode === 'build' && lastBoard) postBoard();
    },
    viewState() {
      const i = view?.docMode === 'run' && runIds && visibleId !== null ? runIds.indexOf(visibleId) : -1;
      return { slide: i >= 0 && kind !== 'video' ? i : null, filmT: kind === 'video' && filmMode === 'run' && lastT !== null ? lastT : null };
    },
    restore({ slide = null, filmT = null } = {}) {
      queued = destroyed ? null : { slide, filmT };
    },
    pause() {
      if (destroyed) return;
      player?.silence();
      if (film && filmMode === 'run') post('pause', {});
    },
    silence() {
      if (!destroyed) player?.silence();
    },
    destroy() {
      destroyed = true;
      if (player) {
        doc.removeEventListener('visibilitychange', onVisibility);
        player.destroy();
      }
      closeRail();
      film?.destroy();
      film = null;
      lastBoard = null;
      lastJson = '';
    },
  };
}
