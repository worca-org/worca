import { icon } from '../icons.mjs';
import { h, setText, setAttr } from '../dom.mjs';

const MARGIN = 16;
const TICK_STEPS = Object.freeze([1, 2, 4, 8, 15, 30, 60, 120, 300, 600, 1800]);
const TICKS_MAX = 16;
const PCT_STEPS = 1e4;
const FRAME_S = 1 / 60;
const STEP_S = 1;
const ICON_PX = 14;

const pct = (part, whole) => (whole > 0 ? Math.round((part / whole) * 100 * PCT_STEPS) / PCT_STEPS : 0);
const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));
const lengthOf = (s) => (Number.isFinite(s?.duration) && s.duration > 0 ? s.duration : 0);

export function fmtClock(s) {
  const whole = Number.isFinite(s) && s > 0 ? Math.floor(s) : 0;
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, '0')}`;
}

export function filmTimeline(sections) {
  const list = Array.isArray(sections) ? sections : [];
  const dur = list.reduce((sum, s) => sum + lengthOf(s), 0);
  let start = 0;
  const blocks = list.map((s) => {
    const len = lengthOf(s);
    const block = {
      id: s.id, job: s.job, status: s.status, agentId: typeof s.agentId === 'string' ? s.agentId : null,
      start, end: start + len, left: pct(start, dur), width: pct(len, dur),
    };
    start += len;
    return block;
  });
  const ticks = [];
  if (dur > 0) {
    const step = TICK_STEPS.find((x) => dur / x < TICKS_MAX) ?? Math.ceil(dur / (TICKS_MAX - 1));
    for (let i = 0; i * step <= dur; i += 1) {
      const t = i * step;
      ticks.push({ t, left: pct(t, dur), label: i % 2 === 0 ? fmtClock(t) : null });
    }
  }
  return { dur, blocks, ticks };
}

export function seekFromX({ x, width, dur }) {
  const room = width - 2 * MARGIN;
  if (!(room > 0) || !(dur > 0) || !Number.isFinite(x)) return 0;
  return clamp((x - MARGIN) / room, 0, 1) * dur;
}

export function sceneAt(blocks, t) {
  if (!Array.isArray(blocks) || blocks.length === 0) return null;
  return blocks.find((b) => b.start <= t && t < b.end) ?? blocks[blocks.length - 1];
}

export function createFilmBar({ doc, host, onSeek, onPlay, onPause, onMute, colorOf }) {
  const make = (tag, cls) => h(doc, tag, cls);

  const bar = make('div', 'dz-film-timeline');
  const tickRow = make('div', 'dz-tl-ticks');
  const lane = make('div', 'dz-tl-lane');
  bar.append(tickRow, lane);
  host.append(bar);

  let mode = 'build';
  let destroyed = false;
  let sectionsKey = null;
  let model = filmTimeline([]);
  let blocks = [];
  let t = 0;
  let playing = false;
  let heardDur = null;
  let visibleId = null;
  let held = false;
  let wasPlaying = false;
  let pointerId = null;
  let head = null;
  let transport = null;
  let sound = { on: false, muted: false };

  const dur = () => heardDur ?? model.dur;
  const current = () => model.blocks.find((b) => b.id === visibleId) ?? sceneAt(model.blocks, t);

  function rebuild() {
    for (const { el } of blocks) el.remove();
    blocks = model.blocks.map((block) => {
      const el = make('div', 'dz-tl-block');
      el.dataset.id = block.id;
      el.style.left = `${block.left}%`;
      el.style.width = `calc(${block.width}% - 3px)`;
      const name = make('span', 'dz-tl-name');
      name.textContent = block.job;
      el.append(name);
      return { el, block };
    });
    const els = blocks.map((b) => b.el);
    if (head) head.before(...els);
    else lane.append(...els);
    tickRow.replaceChildren(...model.ticks.map((k) => {
      const el = make('div', k.label === null ? 'dz-tl-tick' : 'dz-tl-tick has-label');
      el.style.left = `${k.left}%`;
      if (k.label !== null) {
        const label = doc.createElement('span');
        label.textContent = k.label;
        el.append(label);
      }
      return el;
    }));
  }

  function paintStatus() {
    const building = mode === 'build';
    for (const { el, block } of blocks) {
      const planned = building && block.status === 'planned';
      el.classList.toggle('is-planned', planned);
      el.classList.toggle('is-writing', building && block.status === 'writing');
      el.classList.toggle('is-done', block.status === 'done');
      el.classList.toggle('is-failed', block.status === 'failed');
      const plus = el.querySelector('.dz-tl-plus');
      if (planned && !plus) el.append(make('i', 'dz-tl-plus'));
      else if (!planned && plus) plus.remove();
    }
  }

  function paintCrew() {
    for (const { el, block } of blocks) {
      const crew = mode === 'build' && block.agentId !== null && typeof colorOf === 'function' ? colorOf(block.agentId) : null;
      const want = typeof crew === 'string' ? crew : '';
      if (el.style.getPropertyValue('--dz-crew') === want) continue;
      if (want) el.style.setProperty('--dz-crew', want);
      else el.style.removeProperty('--dz-crew');
    }
  }

  function paintSelected() {
    const id = mode === 'run' ? current()?.id : undefined;
    for (const { el, block } of blocks) el.classList.toggle('is-selected', block.id === id);
  }

  function makeTransport() {
    const el = make('div', 'dz-transport');
    const button = make('button', 'btn btn-sm btn-quiet btn-icon');
    button.type = 'button';
    button.addEventListener('click', toggle);
    const job = doc.createElement('b');
    const meta = make('span', 'dz-meta');
    el.append(button, job, meta);
    host.append(el);
    return { el, button, job, meta, label: null, mute: null, muteLabel: null };
  }

  function pressMute() {
    onMute?.(!sound.muted);
  }

  function paintMute() {
    if (!transport) return;
    if (!sound.on) {
      if (transport.mute) {
        transport.mute.removeEventListener('click', pressMute);
        transport.mute.remove();
        transport.mute = null;
        transport.muteLabel = null;
      }
      return;
    }
    if (!transport.mute) {
      transport.mute = make('button', 'btn btn-sm btn-quiet btn-icon dz-mute');
      transport.mute.type = 'button';
      transport.mute.addEventListener('click', pressMute);
      transport.button.after(transport.mute);
    }
    const label = sound.muted ? 'Unmute' : 'Mute';
    if (transport.muteLabel === label) return;
    transport.muteLabel = label;
    transport.mute.setAttribute('aria-label', label);
    transport.mute.title = label;
    transport.mute.replaceChildren(icon(doc, sound.muted ? 'volume-off' : 'volume', ICON_PX));
  }

  function paintRun() {
    paintSelected();
    if (mode !== 'run') return;
    if (!head) {
      head = make('div', 'dz-tl-head');
      lane.append(head);
    }
    const d = dur();
    const left = `${pct(t, d)}%`;
    if (head.style.left !== left) head.style.left = left;
    transport ??= makeTransport();
    const label = playing ? 'Pause' : 'Play';
    if (transport.label !== label) {
      transport.label = label;
      transport.button.setAttribute('aria-label', label);
      transport.button.title = label;
      transport.button.replaceChildren(icon(doc, playing ? 'pause' : 'play', ICON_PX));
    }
    paintMute();
    setText(transport.job, current()?.job ?? '');
    const clock = `${fmtClock(t)} / ${fmtClock(d)}`;
    setText(transport.meta, clock);
    setAttr(bar, 'aria-valuemax', String(Math.round(d * 100) / 100));
    setAttr(bar, 'aria-valuenow', String(Math.round(t * 100) / 100));
    setAttr(bar, 'aria-valuetext', `${fmtClock(t)} of ${fmtClock(d)}`);
  }

  function toggle() {
    if (playing) onPause();
    else onPlay();
  }

  const timeAt = (e) => {
    const r = bar.getBoundingClientRect();
    return seekFromX({ x: e.clientX - r.left, width: r.width, dur: dur() });
  };

  function onDown(e) {
    held = true;
    wasPlaying = playing;
    pointerId = e.pointerId;
    if (playing) onPause();
    onSeek(timeAt(e));
    try {
      bar.setPointerCapture?.(e.pointerId);
    } catch {}
  }

  function onMove(e) {
    if (held) onSeek(timeAt(e));
  }

  function release() {
    try {
      if (pointerId !== null && pointerId !== undefined) bar.releasePointerCapture?.(pointerId);
    } catch {
      // Why: releasePointerCapture throws for a pointer that is gone: uncaught, the bar would stay held.
    }
    held = false;
    pointerId = null;
  }

  function onUp() {
    if (!held) return;
    const resume = wasPlaying;
    wasPlaying = false;
    release();
    if (resume) onPlay();
  }

  function onKey(e) {
    if (e.altKey || e.ctrlKey || e.metaKey) return;
    const d = dur();
    let to;
    if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') to = t + (e.key === 'ArrowRight' ? 1 : -1) * (e.shiftKey ? FRAME_S : STEP_S);
    else if (e.key === 'Home') to = 0;
    else if (e.key === 'End') to = d;
    else if (e.key === ' ') to = null;
    else return;
    e.preventDefault();
    if (to === null) toggle();
    else onSeek(clamp(to, 0, d));
  }

  const HANDLERS = [['pointerdown', onDown], ['pointermove', onMove], ['pointerup', onUp], ['pointercancel', onUp], ['keydown', onKey]];
  const SLIDER_ATTRS = ['role', 'tabindex', 'aria-label', 'aria-valuemin', 'aria-valuemax', 'aria-valuenow', 'aria-valuetext'];

  function enterRun() {
    for (const [type, fn] of HANDLERS) bar.addEventListener(type, fn);
    bar.setAttribute('role', 'slider');
    bar.setAttribute('tabindex', '0');
    bar.setAttribute('aria-label', 'Film position');
    bar.setAttribute('aria-valuemin', '0');
  }

  function leaveRun() {
    for (const [type, fn] of HANDLERS) bar.removeEventListener(type, fn);
    for (const name of SLIDER_ATTRS) bar.removeAttribute(name);
    if (held) release();
    wasPlaying = false;
    playing = false;
    head?.remove();
    head = null;
    if (transport) {
      transport.button.removeEventListener('click', toggle);
      transport.mute?.removeEventListener('click', pressMute);
      transport.el.remove();
      transport = null;
    }
  }

  return {
    setSections(list) {
      if (destroyed) return;
      const next = Array.isArray(list) ? list : [];
      const key = JSON.stringify(next.map((s) => [s?.id, s?.job, s?.status, s?.agentId ?? null, s?.duration ?? null]));
      if (key !== sectionsKey) {
        sectionsKey = key;
        model = filmTimeline(next);
        rebuild();
        paintStatus();
        t = clamp(t, 0, dur());
        paintRun();
      }
      paintCrew();
    },
    setMode(next) {
      if (destroyed) return;
      const m = next === 'run' ? 'run' : 'build';
      if (m === mode) return;
      mode = m;
      if (m === 'run') enterRun();
      else leaveRun();
      paintStatus();
      paintCrew();
      paintRun();
    },
    setTime({ t: at, playing: on, dur: d } = {}) {
      if (destroyed) return;
      heardDur = Number.isFinite(d) && d > 0 ? d : null;
      playing = on === true;
      t = clamp(Number.isFinite(at) ? at : 0, 0, dur());
      paintRun();
    },
    setVisible(id) {
      if (destroyed) return;
      visibleId = typeof id === 'string' ? id : null;
      paintRun();
    },
    setSound({ on, muted } = {}) {
      if (destroyed) return;
      sound = { on: on === true, muted: muted === true };
      paintMute();
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      leaveRun();
      bar.remove();
    },
  };
}
