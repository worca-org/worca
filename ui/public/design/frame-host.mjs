import { MAX_SECTIONS, SECTION_ID_RE } from '../../../src/shared/design-names.mjs';

export const FRAME_NS = 'worca-design';
export const READY_TIMEOUT_MS = 6000;
export const NAV_GRACE_MS = 1500;

const VERSION = 1;
const TOKEN_MARGIN_MS = 60000;
const MODES = new Set(['build', 'run']);
const TAG_RE = /^[a-z][a-z0-9-]{0,31}$/;
// Why: The same caps as bridge.js: raised only there, its messages are refused or cut here.
const RECT_MAX = 2e5;
const MARKS_MAX = 24;
const PATH_MAX = 512;
const TEXT_MAX = 200;
const HTML_MAX = 2048;
const ERR_MESSAGE_MAX = 300;
const ERR_CODE_MAX = 64;
const ZOOM_DY_MAX = 1000;
const HELD_MAX = 256;
const FILM_DUR_MAX = 24000;

const isObject = (v) => typeof v === 'object' && v !== null;
const finite = (v) => typeof v === 'number' && Number.isFinite(v);
const count = (v) => Number.isSafeInteger(v) && v >= 0;
const isSectionId = (v) => typeof v === 'string' && SECTION_ID_RE.test(v);
const tagOf = (v) => (typeof v === 'string' && TAG_RE.test(v) ? v : 'el');

function cut(s, max) {
  if (s.length <= max) return s;
  const c = s.charCodeAt(max - 1);
  return s.slice(0, c >= 0xd800 && c <= 0xdbff ? max - 1 : max);
}

function rectOf(v) {
  if (!Array.isArray(v) || v.length !== 4) return null;
  for (let i = 0; i < 4; i++) if (!finite(v[i]) || Math.abs(v[i]) > RECT_MAX) return null;
  return [v[0], v[1], v[2], v[3]];
}

function readReady(d) {
  if (!MODES.has(d.mode) || !finite(d.vw) || !finite(d.vh) || !finite(d.dpr)) return null;
  return { mode: d.mode, vw: d.vw, vh: d.vh, dpr: d.dpr };
}

function readRects(d) {
  if (![d.scrollX, d.scrollY, d.vw, d.vh, d.docH].every((v) => finite(v)) || !Array.isArray(d.sections)) return null;
  const sections = [];
  for (const s of d.sections.slice(0, MAX_SECTIONS)) {
    const rect = isObject(s) && isSectionId(s.id) ? rectOf(s.rect) : null;
    if (!rect) return null;
    sections.push({ id: s.id, rect });
  }
  return { scrollX: d.scrollX, scrollY: d.scrollY, vw: d.vw, vh: d.vh, docH: d.docH, sections };
}

function readTail(v) {
  if (v === undefined || v === null) return { tail: null };
  const rect = isObject(v) ? rectOf(v.rect) : null;
  if (!rect) return null;
  if (v.box === undefined) return { tail: { rect, tag: tagOf(v.tag) } };
  const box = rectOf(v.box);
  return box ? { tail: { rect, tag: tagOf(v.tag), box } } : null;
}

function readApplied(d) {
  if (!isSectionId(d.id) || !count(d.rev) || !count(d.added) || !count(d.layers) || !Array.isArray(d.marks)) return null;
  const rect = rectOf(d.rect);
  const tail = readTail(d.tail);
  if (!rect || !tail) return null;
  const marks = [];
  for (const m of d.marks.slice(0, MARKS_MAX)) {
    const r = isObject(m) ? rectOf(m.rect) : null;
    if (!r) return null;
    marks.push({ rect: r, tag: tagOf(m.tag), kind: m.kind === 'media' ? 'media' : 'el' });
  }
  return { id: d.id, rev: d.rev, added: d.added, layers: d.layers, rect, tail: tail.tail, marks, overflow: d.overflow === true };
}

function readPicked(d) {
  const rect = rectOf(d.rect);
  if (!isSectionId(d.id) || !rect || typeof d.path !== 'string' || typeof d.text !== 'string' || typeof d.html !== 'string') return null;
  return { id: d.id, path: cut(d.path, PATH_MAX), tag: tagOf(d.tag), text: cut(d.text, TEXT_MAX), html: cut(d.html, HTML_MAX), rect };
}

function readErr(d) {
  if (typeof d.code !== 'string' || typeof d.message !== 'string') return null;
  return { code: cut(d.code, ERR_CODE_MAX), message: cut(d.message, ERR_MESSAGE_MAX) };
}

function readZoom(d) {
  if (!finite(d.dy) || !finite(d.y)) return null;
  return { dy: Math.max(-ZOOM_DY_MAX, Math.min(ZOOM_DY_MAX, d.dy)), y: d.y };
}

function readTime(d) {
  if (!finite(d.at) || d.at < 0 || !finite(d.dur) || d.dur <= 0 || d.dur > FILM_DUR_MAX || typeof d.playing !== 'boolean') return null;
  return { at: Math.min(d.at, d.dur), playing: d.playing, dur: d.dur };
}

const READERS = new Map([
  ['ready', readReady],
  ['loaded', (d) => (MODES.has(d.mode) ? { mode: d.mode } : null)],
  ['rects', readRects],
  ['applied', readApplied],
  ['picked', readPicked],
  ['visible', (d) => (isSectionId(d.id) ? { id: d.id } : null)],
  ['err', readErr],
  ['zoom', readZoom],
  ['time', readTime],
]);

export function validFrameMessage(data, nonce) {
  if (!isObject(data) || data.ns !== FRAME_NS || data.v !== VERSION) return null;
  if (typeof nonce !== 'string' || nonce === '' || data.n !== nonce) return null;
  const read = typeof data.t === 'string' ? READERS.get(data.t) : undefined;
  const body = read ? read(data) : null;
  return body ? { t: data.t, ...body } : null;
}

export function createFrameHost({ doc, win, mount, mint, now, onMessage, onSwap, onLost }) {
  let current = null;
  let next = null;
  let token = null;
  let wanted = null;
  let gen = 0;
  let destroyed = false;

  const isLive = (slot) => slot !== null && (slot === current || slot === next);

  function stopTimer(slot) {
    if (slot.timer !== null) win.clearTimeout(slot.timer);
    slot.timer = null;
  }

  function removeSlot(slot) {
    if (!slot) return;
    stopTimer(slot);
    slot.frame.remove();
  }

  function newNonce() {
    const bytes = win.crypto.getRandomValues(new Uint8Array(16));
    return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  }

  async function baseFor(started) {
    if (token && now() < token.expiresAt - TOKEN_MARGIN_MS) return token.base;
    token = null;
    const minted = await mint();
    if (!isObject(minted) || typeof minted.base !== 'string' || !finite(minted.expiresAt)) throw new Error('preview token: bad answer');
    if (started === gen && !destroyed) token = { base: minted.base, expiresAt: minted.expiresAt };
    return minted.base;
  }

  async function start(mode, attempt) {
    const started = ++gen;
    let base = null;
    try { base = await baseFor(started); } catch { base = null; }
    if (destroyed || started !== gen) return;
    removeSlot(next);
    next = null;
    if (base === null) {
      token = null;
      if (attempt === 0) return start(mode, 1);
      onLost({ mode });
      return;
    }
    const nonce = newNonce();
    const frame = doc.createElement('iframe');
    frame.className = 'dz-frame';
    frame.setAttribute('sandbox', 'allow-scripts');
    frame.setAttribute('referrerpolicy', 'no-referrer');
    frame.setAttribute('title', 'Design preview');
    if (current) frame.classList.add('is-next');
    frame.setAttribute('src', `${base}/${mode}/#n=${nonce}`);
    const slot = { frame, nonce, mode, try: attempt, loads: 0, ready: false, dead: false, timer: null, held: null };
    frame.addEventListener('load', () => onLoad(slot));
    if (current) next = slot;
    else current = slot;
    slot.timer = win.setTimeout(() => fail(slot), READY_TIMEOUT_MS);
    mount.append(frame);
  }

  function fail(slot) {
    slot.timer = null;
    slot.held = null;
    if (!isLive(slot)) return;
    token = null;
    if (slot === next) {
      removeSlot(slot);
      next = null;
    } else {
      slot.dead = true;
      if (next) return;
    }
    const mode = wanted ?? slot.mode;
    if (slot.try === 0) void start(mode, 1);
    else onLost({ mode });
  }

  function onLoad(slot) {
    if (!isLive(slot)) return;
    slot.loads -= 1;
    if (!slot.dead && slot.ready && slot.loads < 0) owe(slot);
  }

  function owe(slot) {
    slot.dead = true;
    slot.held = { toFrame: [], fromFrame: [] };
    stopTimer(slot);
    slot.timer = win.setTimeout(() => fail(slot), NAV_GRACE_MS);
  }

  function post(slot, t, fields) {
    slot.frame.contentWindow.postMessage({ ...fields, ns: FRAME_NS, v: VERSION, n: slot.nonce, t }, '*');
  }

  function onLoaded(slot, msg) {
    if (msg.mode !== slot.mode || !slot.ready || (slot.dead && slot.timer === null)) return;
    slot.loads += 1;
    if (!slot.dead || slot.loads < 0) return;
    slot.dead = false;
    stopTimer(slot);
    // Why: Held stage messages go first: onMessage can send new ones, which must not overtake them.
    const held = slot.held;
    slot.held = null;
    if (!held) return;
    for (const [t, fields] of held.toFrame) post(slot, t, fields);
    for (const m of held.fromFrame) if (isLive(slot) && slot === current && !slot.dead && !destroyed) onMessage(m);
  }

  // Why: The stage answers a ready from inside onMessage: hold first, or its replies are lost or go astray.
  function onReady(slot, msg) {
    if (msg.mode !== slot.mode) return;
    if (slot.dead) {
      if (slot.timer === null) return;
      slot.held = { toFrame: [], fromFrame: [] };
      onMessage(msg);
      return;
    }
    if (!slot.ready) {
      slot.ready = true;
      stopTimer(slot);
      if (slot === next) {
        removeSlot(current);
        current = slot;
        next = null;
        slot.frame.classList.remove('is-next');
      }
      onSwap({ mode: msg.mode, vw: msg.vw, vh: msg.vh, dpr: msg.dpr });
      if (slot.loads < 0) owe(slot);
    }
    onMessage(msg);
  }

  function onWindowMessage(e) {
    if (e.origin !== 'null' || !e.source) return;
    const slot = [current, next].find((s) => s !== null && s.frame.contentWindow === e.source);
    if (!slot) return;
    const msg = validFrameMessage(e.data, slot.nonce);
    if (!msg) return;
    if (msg.t === 'ready') {
      onReady(slot, msg);
      return;
    }
    if (msg.t === 'loaded') {
      onLoaded(slot, msg);
      return;
    }
    if (slot !== current || !slot.ready) return;
    if (!slot.dead) onMessage(msg);
    else if (slot.held && slot.held.fromFrame.length < HELD_MAX) slot.held.fromFrame.push(msg);
  }

  win.addEventListener('message', onWindowMessage);

  return {
    async load(mode, { fresh = false } = {}) {
      if (!MODES.has(mode)) throw new TypeError(`frame host: no such mode ${String(mode)}`);
      if (destroyed) return;
      if (fresh) token = null;
      wanted = mode;
      await start(mode, 0);
    },
    send(t, fields = {}) {
      const slot = current;
      if (!slot || !slot.ready || destroyed) return false;
      if (!slot.dead) {
        post(slot, t, fields);
        return true;
      }
      if (!slot.held || slot.held.toFrame.length >= HELD_MAX) return false;
      slot.held.toFrame.push([t, { ...fields }]);
      return true;
    },
    mode: () => (current ? current.mode : null),
    pendingMode: () => (next ? next.mode : null),
    destroy() {
      destroyed = true;
      gen++;
      win.removeEventListener('message', onWindowMessage);
      removeSlot(next);
      removeSlot(current);
      next = null;
      current = null;
      token = null;
    },
  };
}
