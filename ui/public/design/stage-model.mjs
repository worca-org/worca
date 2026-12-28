import { BOARD_CANVAS, boardLayout, stageRegions, kindChromeView, cursorLabel, tagSize } from './kind-view.mjs';
import {
  CONTINUABLE_BUILD_STATUSES, END_BUILD_STATUSES, LIVE_BUILD_STATUSES as LIVE_BUILD, OPEN_BUILD_STATUSES,
} from '../../../src/shared/design-names.mjs';
import { fmtUsd, fmtDuration } from '../../../src/shared/format.mjs';
import { clip, plural } from '../../../src/shared/text.mjs';

export { LIVE_BUILD };

export const ON_STAGE = Object.freeze(['starting', 'thinking', 'writing', 'reading', 'waiting', 'retrying']);
const HALTED_BUILD = Object.freeze([...END_BUILD_STATUSES, 'paused']);

export const CREW_TOKENS = Object.freeze([
  '--blue-ink', '--teal-ink', '--lime-ink', '--pink-ink', '--indigo-ink', '--stage-lemon',
  '--stage-coral', '--cocoa-ink', '--green-ink', '--stage-sky', '--peach-ink', '--slate-ink',
]);
export const LEAD_TOKEN = '--ink';

export const KIND_NOUN = Object.freeze({ web: 'section', presentation: 'slide', pitch: 'slide', video: 'scene', document: 'section' });
export const KIND_STAGE = Object.freeze({
  web: Object.freeze({ viewport: true, camera: true, board: false }),
  document: Object.freeze({ viewport: true, camera: true, board: false }),
  presentation: Object.freeze({ viewport: false, camera: false, board: true }),
  pitch: Object.freeze({ viewport: false, camera: false, board: true }),
  video: Object.freeze({ viewport: false, camera: false, board: true }),
});

export const CAMERA_MIN = 0.45;
export const CAMERA_EASE_MS = 400;
export const CAMERA_HUD_BAND = 96;
export const CAMERA_PAD = 14;
export const CAMERA_ZOOM_BACK = 1.06;
export const CAMERA_MIN_SHIFT = 20;
export const ZOOM_RATE = 0.01;
export const VIEWPORTS = Object.freeze({ desktop: null, tablet: 820, phone: 390 });

const WIDE_PAGE = 1100;
const FIT_MAX = 9;
const NARROW_SIDES = 80;
const NARROW_TOP = 24;
const FIT_SLOP = 0.001;
const SCALE_SLOP = 0.002;
const LEAD_ROOM = 0.35;
const LEAD_ROOM_MAX = 150;
export const CAMERA_SETTLE_MS = 200;
const RESIZE_SETTLE_MS = 600;
const SCROLL_SLOP = 2;
const PARK_SPREAD_MIN = 4;
const PARK_SCROLLED = 4;
const PARK_SPREAD_X = 30;
const PARK_SPREAD_PAD = 120;
const PARK_TOP = 8;
const PARK_ROW = 24;
const PARK_LEFT = 2;
const PARK_RIGHT = 60;

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

const PAGE_W_FALLBACK = 1280;
const LEAD_HOME_Y = 360;

const READ_TOOLS = Object.freeze(['Read', 'Grep', 'Glob']);
const READ_SECTION = /^sections[\\/]([a-z][a-z0-9-]{0,31})(?:[\\/]|$)/;
const GUIDE_MIN_W = 60;
const GUIDE_GAP_MS = 500;
const GUIDE_FADE_MS = 500;
const GUIDE_LIVE_MAX = 4;
const DRAFT_SECTION = /^sections\/([a-z][a-z0-9-]{0,31})\/(index\.html|style\.css|script\.js)$/;
const DRAFT_PARTS = Object.freeze({ 'index.html': 'html', 'style.css': 'css', 'script.js': 'js' });
const DRAFT_GLOBALS = Object.freeze({ 'tokens.css': 'tokens', 'global.css': 'global' });

const isObject = (v) => typeof v === 'object' && v !== null;
const unchanged = (state) => ({ state, effects: [] });
const own = (map, key) => (typeof key === 'string' && Object.hasOwn(map, key) ? map[key] : null);
const isRect = (r) => Array.isArray(r) && r.length === 4 && r.every(Number.isFinite);
const moveRect = ([x, y, w, h], dx, dy) => [x + dx, y + dy, w, h];
const sizeTag = (tag, [, , w, h]) => `${tag} ${Math.round(w)}×${Math.round(h)}`;
const tagOf = (tag) => (typeof tag === 'string' && tag ? tag : 'el');

export function draftTarget(path) {
  if (typeof path !== 'string') return null;
  const p = path.replace(/\\/g, '/');
  if (Object.hasOwn(DRAFT_GLOBALS, p)) return { sectionId: null, part: 'css', file: DRAFT_GLOBALS[p] };
  const m = DRAFT_SECTION.exec(p);
  return m ? { sectionId: m[1], part: DRAFT_PARTS[m[2]] } : null;
}

function freshRound() {
  return {
    buildId: null, round: 0, buildKind: null, status: null, reason: null, waiting: 0, stats: null, minSeq: null,
    planRev: 0, sectionOrder: [], sections: {}, agents: {}, agentOrder: [], nextColor: 0,
    drafts: {}, docMode: null, nextMode: null, frameIds: [], wantPick: false, resyncing: false, stopping: false,
    scroll: { x: 0, y: 0, vw: 0, vh: 0, docH: 0 }, layers: 0, guides: [], lastGuideAt: -Infinity, pins: [],
    rects: {}, overflow: {}, wires: {}, leadHomeY: null,
  };
}

export function initialStage({ designId, kind, canvas, reduced = false }) {
  return {
    designId, kind, canvas: canvas ?? null, reduced: Boolean(reduced),
    frameMode: null,
    ...freshRound(),
    view: { stageW: 0, stageH: 0, viewport: 'desktop' },
    camera: { on: true, scale: null, y: null, key: '', pendingUntil: 0, doneFramed: false, force: false },
  };
}

const reopenCamera = (camera) => ({ ...camera, on: true, key: '', y: null, doneFramed: false });

const isOnStage = (a) => ON_STAGE.includes(a.status);
const onStage = (state) => state.agentOrder.map((id) => state.agents[id]).filter(isOnStage);
export const crewOf = (a) => (a.role === 'lead' ? LEAD_TOKEN : CREW_TOKENS[(a.colorIndex ?? 0) % CREW_TOKENS.length]);

function pageWidth(state) {
  const w = state.canvas?.w;
  return Number.isFinite(w) && w > 0 ? w : PAGE_W_FALLBACK;
}

function homeOf(state) {
  return { x: pageWidth(state) * 0.5, y: state.leadHomeY ?? LEAD_HOME_Y };
}

const slotStart = ([x, y, w]) => ({ x: x + Math.min(10, w * 0.1), y: y + 3 });

function positionOf(state, a) {
  if (a.role === 'lead') {
    const read = own(state.rects, a.reading);
    return read ? slotStart(read) : homeOf(state);
  }
  if (a.pos) return { x: a.pos.x, y: a.pos.y };
  const r = own(state.rects, a.sectionId);
  return r ? slotStart(r) : homeOf(state);
}

function withLeadHome(s) {
  const integrating = s.status === 'integrating' && onStage(s).some((a) => a.role === 'lead');
  if (!integrating) return s.leadHomeY == null ? s : { ...s, leadHomeY: null };
  if (s.leadHomeY != null) return s;
  const { y, vh } = s.scroll;
  return { ...s, leadHomeY: vh > 0 ? y + vh * 0.3 : LEAD_HOME_Y };
}

function readingOf(state, f) {
  const tool = isObject(f.tool) ? f.tool : null;
  if (f.status !== 'reading' || !tool || !READ_TOOLS.includes(tool.name) || typeof tool.path !== 'string') return null;
  const m = READ_SECTION.exec(tool.path);
  return m && state.sectionOrder.includes(m[1]) ? m[1] : null;
}

function leaveOf(state, a, quick) {
  const { x, y } = positionOf(state, a);
  return { type: 'leave', agentId: a.id, crew: crewOf(a), colorIndex: a.colorIndex, x, y, quick };
}

export function effectiveStatus(state) {
  if (state.status === 'planning' && onStage(state).some((a) => a.role === 'builder')) return 'building';
  return state.status;
}

export function reduceFrame(state, frame, now = 0) {
  if (!isObject(frame) || frame.designId !== state.designId) return unchanged(state);
  if (frame.type !== 'design-build' && frame.buildId != null && frame.buildId !== state.buildId) return unchanged(state);
  if (state.minSeq != null && frame.type !== 'design-snapshot' && frame.buildId === state.buildId
    && typeof frame.seq === 'number' && frame.seq <= state.minSeq) return unchanged(state);
  switch (frame.type) {
    case 'design-build': return onBuild(state, frame);
    case 'design-plan': return onPlan(state, frame);
    case 'design-section': return onSection(state, frame);
    case 'design-agent': return onAgent(state, frame);
    case 'design-delta': return onDelta(state, frame);
    case 'design-file': return onFile(state, frame);
    case 'design-snapshot': return onSnapshot(state, frame);
    case 'design-restored': return { state, effects: [{ type: 'load', mode: 'run' }, { type: 'refresh' }] };
    default: return unchanged(state);
  }
}

const bridge = (t, fields) => ({ type: 'bridge', t, fields });

function textDraft(target, rev, text, final) {
  const d = { rev, text, sectionId: target.sectionId, part: target.part };
  if (target.file) d.file = target.file;
  return { ...d, bytes: text.length, final };
}

const jsDraft = (target, rev, bytes, final) => ({ rev, sectionId: target.sectionId, part: 'js', bytes, final });

const cssEffect = (d) => bridge('css', { file: d.file ?? d.sectionId, rev: d.rev, text: d.text, final: d.final });

function textEffect(key, d) {
  if (d.part === 'css') return cssEffect(d);
  return { type: 'feed', key, sectionId: d.sectionId, text: d.text, final: d.final };
}

function htmlKeys(state, sectionId) {
  if (typeof sectionId !== 'string') return [];
  return Object.keys(state.drafts).filter((k) => state.drafts[k]?.part === 'html' && state.drafts[k].sectionId === sectionId);
}

function gap(state) {
  return { state: { ...state, resyncing: true }, effects: [{ type: 'subscribe', buildId: state.buildId }] };
}

function onDelta(state, f) {
  const target = draftTarget(f.path);
  const sp = isObject(f.splice) ? f.splice : null;
  if (!target || !sp || typeof sp.text !== 'string' || !Number.isSafeInteger(f.rev)
    || !Number.isSafeInteger(sp.at) || sp.at < 0) return unchanged(state);
  if (state.resyncing) return unchanged(state);
  const prev = own(state.drafts, f.path);
  const del = Number.isSafeInteger(sp.del) && sp.del > 0 ? sp.del : 0;
  const js = target.part === 'js';
  const text = typeof prev?.text === 'string' ? prev.text : '';
  const len = js ? prev?.bytes ?? 0 : text.length;
  if (f.rev !== (prev?.rev ?? 0) + 1 || sp.at > len || sp.at + del > len) return gap(state);
  const draft = js
    ? jsDraft(target, f.rev, len - del + sp.text.length, false)
    : textDraft(target, f.rev, text.slice(0, sp.at) + sp.text + text.slice(sp.at + del), false);
  return { state: { ...state, drafts: { ...state.drafts, [f.path]: draft } }, effects: js ? [] : [textEffect(f.path, draft)] };
}

function onFile(state, f) {
  const target = draftTarget(f.path);
  if (!target || !Number.isSafeInteger(f.rev)) return unchanged(state);
  const prev = own(state.drafts, f.path);
  if (prev && f.rev <= prev.rev) return unchanged(state);
  if (typeof f.text !== 'string') {
    const fetch = {
      type: 'fetchFile', path: f.path, sectionId: target.sectionId, part: target.part, rev: f.rev,
      bytes: f.bytes ?? null, seq: f.seq ?? null, buildId: f.buildId ?? state.buildId,
    };
    return { state, effects: [fetch] };
  }
  const js = target.part === 'js';
  const draft = js ? jsDraft(target, f.rev, f.text.length, true) : textDraft(target, f.rev, f.text, true);
  return { state: { ...state, drafts: { ...state.drafts, [f.path]: draft } }, effects: js ? [] : [textEffect(f.path, draft)] };
}

const helloEffect = (state, mode) => bridge('hello', { mode, kind: state.kind, canvas: state.canvas ? { ...state.canvas } : null });

function planEffect(state) {
  const est = Boolean(own(KIND_STAGE, state.kind)?.camera);
  return bridge('plan', {
    sections: state.sectionOrder.map((id) => {
      const h = own(state.sections, id)?.estHeight;
      return est && Number.isFinite(h) ? { id, estHeight: h } : { id };
    }),
  });
}

function cssEffects(state) {
  const css = Object.values(state.drafts).filter((d) => d?.part === 'css' && typeof d.text === 'string');
  return [
    ...['tokens', 'global'].flatMap((file) => css.filter((d) => d.file === file)),
    ...state.sectionOrder.flatMap((id) => css.filter((d) => !d.file && d.sectionId === id)),
  ].map(cssEffect);
}

function flushEffects(state, settle = null) {
  const out = [];
  for (const id of state.sectionOrder) {
    if (own(state.sections, id)?.status === 'done' && !settle?.has(id)) continue;
    for (const key of htmlKeys(state, id)) {
      const d = state.drafts[key];
      if (typeof d.text === 'string') out.push({ type: 'flush', key, sectionId: id, text: d.text, final: d.final });
    }
  }
  return out;
}

function agentRecord(state, f, prev, colorIndex) {
  const role = f.role === 'lead' ? 'lead' : 'builder';
  return {
    id: f.agentId, role, job: f.job ?? '', sectionId: f.sectionId ?? null, status: f.status,
    colorIndex: role === 'lead' ? null : colorIndex,
    tool: f.tool ?? null, costUsd: f.costUsd ?? null, estimatedUsd: f.estimatedUsd ?? null,
    costKnown: f.costKnown !== false, error: f.error ?? null,
    pos: prev?.pos ?? null, box: prev?.box ?? null, reading: readingOf(state, f),
  };
}

function onSnapshot(state, f) {
  if (typeof f.buildId !== 'string' || f.buildId !== state.buildId) return unchanged(state);
  const p = isObject(f.plan) ? f.plan : {};
  const planRev = Number.isSafeInteger(p.planRev) && p.planRev > 0 ? p.planRev : 0;
  const top = new Map();
  for (const rec of Array.isArray(f.sections) ? f.sections : []) {
    if (isObject(rec) && typeof rec.id === 'string' && rec.id && !top.has(rec.id)) top.set(rec.id, rec);
  }
  const sections = {};
  const sectionOrder = [];
  for (const rec of planRev > 0 && Array.isArray(p.sections) ? p.sections : []) {
    if (!isObject(rec) || typeof rec.id !== 'string' || !rec.id || Object.hasOwn(sections, rec.id)) continue;
    sections[rec.id] = { ...own(state.sections, rec.id), ...rec, ...top.get(rec.id) };
    sectionOrder.push(rec.id);
  }
  const canvas = isObject(p.canvas) ? { ...p.canvas } : state.canvas;
  const planned = { ...state, planRev, sectionOrder, sections, canvas };

  const recs = [];
  for (const rec of Array.isArray(f.agents) ? f.agents : []) {
    if (!isObject(rec) || typeof rec.agentId !== 'string' || !rec.agentId || typeof rec.status !== 'string') continue;
    if (!recs.some((r) => r.agentId === rec.agentId)) recs.push(rec);
  }
  const agents = {};
  for (const rec of recs) {
    const prev = own(state.agents, rec.agentId);
    agents[rec.agentId] = agentRecord(planned, rec, prev, prev?.colorIndex ?? null);
  }
  const wasOn = new Set(onStage(state).map((a) => a.id));
  const builders = recs.map((r) => agents[r.agentId]).filter((a) => a.role === 'builder' && isOnStage(a));
  let { nextColor } = state;
  const held = new Set();
  for (const a of [...builders.filter((b) => wasOn.has(b.id)), ...builders.filter((b) => !wasOn.has(b.id))]) {
    let c = a.colorIndex;
    if (c === null || held.has(c)) ({ colorIndex: c, nextColor } = pickColor(nextColor, held));
    held.add(c);
    agents[a.id] = { ...a, colorIndex: c };
  }
  const effects = [];
  const settled = new Set();
  for (const a of onStage(state)) {
    const next = Object.hasOwn(agents, a.id) ? agents[a.id] : null;
    if (next && isOnStage(next)) continue;
    effects.push(leaveOf(state, a, next?.status === 'stopped' && state.stopping));
    if (a.sectionId != null) settled.add(a.sectionId);
  }
  const agentOrder = [
    ...state.agentOrder.filter((id) => Object.hasOwn(agents, id)),
    ...recs.map((r) => r.agentId).filter((id) => !state.agentOrder.includes(id)),
  ];

  const holding = new Set(Object.values(agents).filter(isOnStage).map((a) => a.sectionId));
  const drafts = {};
  for (const d of Array.isArray(f.drafts) ? f.drafts : []) {
    const target = isObject(d) ? draftTarget(d.path) : null;
    if (!target || typeof d.text !== 'string' || !Number.isSafeInteger(d.rev) || Object.hasOwn(drafts, d.path)) continue;
    const final = !holding.has(target.sectionId);
    drafts[d.path] = target.part === 'js' ? jsDraft(target, d.rev, d.text.length, final) : textDraft(target, d.rev, d.text, final);
  }

  let s = {
    ...planned, minSeq: typeof f.seq === 'number' ? f.seq : state.minSeq,
    agents, agentOrder, nextColor, drafts, resyncing: false,
  };
  if (isObject(f.build)) {
    const b = onBuild(s, { ...f.build, buildId: f.buildId });
    s = b.state;
    effects.push(...b.effects);
  } else {
    s = withLeadHome(s);
  }
  if (s.docMode === 'build' && s.planRev > 0) {
    effects.push(s.sectionOrder.some((id) => !s.frameIds.includes(id)) ? { type: 'load', mode: 'build' } : planEffect(s));
  }
  for (const id of settled) {
    for (const key of htmlKeys(state, id)) {
      if (!Object.hasOwn(s.drafts, key) || !s.sectionOrder.includes(id)) effects.push({ type: 'finalize', key });
    }
  }
  effects.push(...cssEffects(s), ...flushEffects(s, settled));
  return { state: s, effects };
}

function onBuild(state, f) {
  const { buildId, status } = f;
  if (typeof buildId !== 'string' || !buildId || typeof status !== 'string') return unchanged(state);
  const effects = [];
  let s;
  let wasLive;
  if (buildId !== state.buildId) {
    for (const a of onStage(state)) effects.push(leaveOf(state, a, false));
    const mode = status === 'done' ? 'run' : 'build';
    s = {
      ...state, ...freshRound(), buildId, nextMode: mode, camera: reopenCamera(state.camera),
    };
    effects.push({ type: 'load', mode });
    if (OPEN_BUILD_STATUSES.includes(status)) effects.push({ type: 'subscribe', buildId });
    wasLive = false;
  } else {
    s = state;
    wasLive = LIVE_BUILD.includes(state.status);
    if (status === 'done' && state.status !== 'done') effects.push({ type: 'load', mode: 'run' });
    if (LIVE_BUILD.includes(status) && HALTED_BUILD.includes(state.status)) {
      s = { ...s, camera: reopenCamera(s.camera) };
      if (s.docMode === 'run' || s.nextMode === 'run') {
        effects.push({ type: 'load', mode: 'build' });
        s.nextMode = 'build';
      }
    }
  }
  s = {
    ...s,
    status,
    round: f.round ?? s.round,
    buildKind: f.kind ?? s.buildKind,
    reason: f.reason ?? null,
    waiting: f.waiting ?? 0,
    stats: f.stats ?? s.stats,
  };
  if (END_BUILD_STATUSES.includes(status) || status === 'paused') {
    const word = status === 'error' || status === 'paused' ? 'stopped' : status;
    let agents = null;
    const left = [];
    for (const a of onStage(s)) {
      if (status === 'paused' && a.status === 'waiting') continue;
      effects.push(leaveOf(s, a, status === 'stopped'));
      agents ??= { ...s.agents };
      agents[a.id] = { ...a, status: word };
      left.push(a);
    }
    if (agents) s.agents = agents;
    for (const a of left) s = settleDrafts(s, a.sectionId, effects);
    s.stopping = false;
  } else if (LIVE_BUILD.includes(status) && !wasLive) {
    s.stopping = false;
  }
  return { state: withLeadHome(s), effects };
}

function onPlan(state, f) {
  if (!Array.isArray(f.sections)) return unchanged(state);
  const sections = {};
  const sectionOrder = [];
  for (const rec of f.sections) {
    if (!isObject(rec) || typeof rec.id !== 'string' || !rec.id || Object.hasOwn(sections, rec.id)) continue;
    sections[rec.id] = { ...state.sections[rec.id], ...rec };
    sectionOrder.push(rec.id);
  }
  const s = { ...state, planRev: f.planRev ?? state.planRev, sectionOrder, sections };
  if (isObject(f.canvas)) s.canvas = { ...f.canvas };
  const effects = [];
  if (s.docMode === 'build' && sectionOrder.some((id) => !s.frameIds.includes(id))) effects.push({ type: 'load', mode: 'build' });
  else if (s.docMode !== null) effects.push(planEffect(s));
  return { state: s, effects };
}

function onSection(state, f) {
  const id = f.sectionId;
  if (typeof id !== 'string' || !id || typeof f.status !== 'string' || !state.sectionOrder.includes(id)) return unchanged(state);
  const next = { ...state.sections[id], id, status: f.status, agentId: f.agentId ?? null, summary: f.summary ?? '' };
  const effects = f.status === 'removed' ? htmlKeys(state, id).map((key) => ({ type: 'drop', key })) : [];
  return { state: { ...state, sections: { ...state.sections, [id]: next } }, effects };
}

function settleDrafts(s, sectionId, effects) {
  const keys = htmlKeys(s, sectionId);
  if (!keys.length) return s;
  const drafts = { ...s.drafts };
  for (const key of keys) {
    drafts[key] = { ...drafts[key], final: true };
    effects.push({ type: 'finalize', key });
  }
  return { ...s, drafts };
}

function heldColors(state, exceptId) {
  const held = new Set();
  for (const a of onStage(state)) if (a.role === 'builder' && a.id !== exceptId) held.add(a.colorIndex);
  return held;
}

function pickColor(from, held) {
  const n = CREW_TOKENS.length;
  for (let i = 0; i < n; i += 1) {
    const c = (from + i) % n;
    if (!held.has(c)) return { colorIndex: c, nextColor: (c + 1) % n };
  }
  return { colorIndex: from % n, nextColor: (from + 1) % n };
}

function onAgent(state, f) {
  const id = f.agentId;
  if (typeof id !== 'string' || !id || typeof f.status !== 'string') return unchanged(state);
  const prev = Object.hasOwn(state.agents, id) ? state.agents[id] : null;
  const wasOn = prev !== null && isOnStage(prev);
  const isOn = ON_STAGE.includes(f.status);
  const role = f.role === 'lead' ? 'lead' : 'builder';
  let colorIndex = role === 'lead' ? null : prev?.colorIndex ?? null;
  let { nextColor } = state;
  if (role === 'builder' && isOn && (!wasOn || colorIndex === null)) {
    const held = heldColors(state, id);
    if (colorIndex === null || held.has(colorIndex)) ({ colorIndex, nextColor } = pickColor(nextColor, held));
  }
  const agent = agentRecord(state, f, prev, colorIndex);
  const effects = [];
  if (wasOn && !isOn) effects.push(leaveOf(state, prev, f.status === 'stopped' && state.stopping));
  let s = {
    ...state,
    agents: { ...state.agents, [id]: agent },
    agentOrder: prev ? state.agentOrder : [...state.agentOrder, id],
    nextColor,
  };
  if (wasOn && !isOn) s = settleDrafts(s, prev.sectionId, effects);
  return { state: withLeadHome(s), effects };
}

export function reduceBridge(state, msg, now = 0) {
  if (!isObject(msg)) return unchanged(state);
  switch (msg.t) {
    case 'ready': return onReady(state, msg, now);
    case 'rects': return onRects(state, msg, now);
    case 'applied': return onApplied(state, msg, now);
    case 'picked': return onPicked(state, msg);
    default: return unchanged(state);
  }
}

function onReady(state, m, now) {
  const { mode } = m;
  if (mode !== 'build' && mode !== 'run') return unchanged(state);
  const s = { ...state, docMode: mode, frameMode: mode, nextMode: state.nextMode === mode ? null : state.nextMode };
  const effects = [helloEffect(s, mode)];
  if (mode === 'build') {
    s.camera = { ...state.camera, pendingUntil: now + RESIZE_SETTLE_MS, key: '', y: null };
    s.scroll = { ...state.scroll, x: 0, y: 0 };
    s.frameIds = s.planRev > 0 ? [...s.sectionOrder] : [];
    if (s.planRev > 0) effects.push(planEffect(s));
    effects.push(...cssEffects(s), ...flushEffects(s));
  } else {
    if (s.buildKind === 'change' && s.camera.y != null) effects.push(bridge('scroll', { y: s.camera.y, behavior: 'auto' }));
    if (s.wantPick) effects.push(bridge('pick', { on: true }));
  }
  return { state: s, effects };
}

function personScrolled(state, scroll, now) {
  const { camera } = state;
  return (camera.on || camera.y != null) && state.docMode !== 'run' && now > camera.pendingUntil
    && Math.abs(scroll.y - state.scroll.y) > SCROLL_SLOP && scroll.docH === state.scroll.docH;
}

const SCROLL_KEYS = Object.freeze([['x', 'scrollX'], ['y', 'scrollY'], ['vw', 'vw'], ['vh', 'vh'], ['docH', 'docH']]);
const sameRect = (a, b) => a.every((v, i) => v === b[i]);

function onRects(state, m, now) {
  const scroll = {};
  for (const [key, from] of SCROLL_KEYS) scroll[key] = Number.isFinite(m[from]) ? m[from] : state.scroll[key];
  const rects = {};
  for (const r of Array.isArray(m.sections) ? m.sections : []) {
    if (isObject(r) && typeof r.id === 'string' && r.id && isRect(r.rect) && !Object.hasOwn(rects, r.id)) rects[r.id] = [...r.rect];
  }
  const ids = Object.keys(rects);
  const known = Object.keys(state.rects);
  const same = SCROLL_KEYS.every(([key]) => scroll[key] === state.scroll[key]) && ids.length === known.length
    && ids.every((id, i) => id === known[i] && sameRect(rects[id], state.rects[id]));
  if (same) return unchanged(state);
  const moved = new Map();
  for (const id of ids) {
    const old = own(state.rects, id);
    if (old && (old[0] !== rects[id][0] || old[1] !== rects[id][1])) moved.set(id, [rects[id][0] - old[0], rects[id][1] - old[1]]);
  }
  const s = { ...state, scroll, rects };
  if (personScrolled(state, scroll, now)) s.camera = { ...state.camera, on: false, y: null };
  if (!moved.size) return { state: s, effects: [] };
  s.agents = { ...state.agents };
  for (const a of Object.values(state.agents)) {
    const d = moved.get(a.sectionId);
    if (!d || (!a.pos && !a.box)) continue;
    s.agents[a.id] = {
      ...a,
      pos: a.pos && { x: a.pos.x + d[0], y: a.pos.y + d[1] },
      box: a.box && { ...a.box, rect: moveRect(a.box.rect, ...d) },
    };
  }
  s.wires = { ...state.wires };
  for (const [id, d] of moved) {
    const list = own(state.wires, id);
    if (list) s.wires[id] = list.map((w) => ({ ...w, rect: moveRect(w.rect, ...d) }));
  }
  s.pins = state.pins.map((p) => {
    const d = moved.get(p.id);
    return d ? { ...p, rect: moveRect(p.rect, ...d) } : p;
  });
  return { state: s, effects: [] };
}

function onApplied(state, m, now) {
  const id = m.id;
  if (typeof id !== 'string' || !id) return unchanged(state);
  const s = { ...state };
  if (Number.isSafeInteger(m.layers) && m.layers >= 0) s.layers = m.layers;
  if (isRect(m.rect)) s.rects = { ...state.rects, [id]: [...m.rect] };
  if (typeof m.overflow === 'boolean' && m.overflow !== Boolean(own(state.overflow, id))) {
    s.overflow = { ...state.overflow };
    if (m.overflow) s.overflow[id] = true;
    else delete s.overflow[id];
  }
  const a = onStage(state).find((x) => x.sectionId === id);
  if (!a) return { state: s, effects: [] };
  const marks = Array.isArray(m.marks) ? m.marks.filter((k) => isObject(k) && isRect(k.rect)) : [];
  const tail = isObject(m.tail) && isRect(m.tail.rect) ? m.tail : null;
  const lastEl = marks.findLast((k) => k.kind === 'el');
  let { box } = a;
  if (tail && isRect(tail.box)) box = { rect: [...tail.box], tag: tagOf(tail.tag) };
  else if (lastEl) box = { rect: [...lastEl.rect], tag: tagOf(lastEl.tag) };
  else if (tail) box = { rect: [...tail.rect], tag: tagOf(tail.tag) };
  const pos = tail ? { x: tail.rect[0] + tail.rect[2] + 2, y: tail.rect[1] + tail.rect[3] / 2 } : a.pos;
  s.agents = { ...state.agents, [a.id]: { ...a, pos, box } };
  const media = marks.filter((k) => k.kind === 'media').map((k) => ({ rect: [...k.rect], tag: tagOf(k.tag) }));
  s.wires = { ...state.wires };
  if (media.length) s.wires[id] = media;
  else delete s.wires[id];
  return { state: addGuides(s, a, marks, now), effects: [] };
}

const liveGuides = (guides, now) => guides.filter((g) => now - g.at < g.ms + GUIDE_FADE_MS);

function addGuides(s, a, marks, now) {
  if (s.reduced || now - s.lastGuideAt < GUIDE_GAP_MS) return s;
  const el = marks.find((k) => k.kind === 'el' && k.rect[2] >= GUIDE_MIN_W);
  if (!el) return s;
  const live = liveGuides(s.guides, now);
  if (live.length > GUIDE_LIVE_MAX) return live.length === s.guides.length ? s : { ...s, guides: live };
  const [x, y, , h] = el.rect;
  const tile = own(KIND_STAGE, s.kind)?.board ? own(s.rects, a.sectionId) : null;
  const clip = () => (tile ? { clip: [...tile] } : {});
  return {
    ...s,
    lastGuideAt: now,
    guides: [
      ...live,
      { key: `v:${a.id}:${now}`, kind: 'v', color: 'red', x, y0: y - 240, y1: y + h + 460, ms: 1100, at: now, ...clip() },
      { key: `h:${a.id}:${now}`, kind: 'h', color: 'blue', y, ms: 900, tag: a.job, at: now, ...clip() },
    ],
  };
}

function onPicked(state, m) {
  if (typeof m.id !== 'string' || !m.id || typeof m.path !== 'string' || !isRect(m.rect)) return unchanged(state);
  const pin = { id: m.id, path: m.path, tag: tagOf(m.tag), text: m.text ?? '', html: m.html ?? '', rect: [...m.rect] };
  const i = state.pins.findIndex((p) => p.id === pin.id && p.path === pin.path);
  const pins = i === -1 ? [...state.pins, pin] : state.pins.map((p, j) => (j === i ? pin : p));
  return { state: { ...state, pins }, effects: [{ type: 'picked', pin: { ...pin, rect: [...pin.rect] } }] };
}

export function pruneGuides(state, now) {
  const guides = liveGuides(state.guides, now);
  return guides.length === state.guides.length ? state : { ...state, guides };
}

export function reduceUser(state, action, now = 0) {
  if (!isObject(action)) return unchanged(state);
  switch (action.type) {
    case 'stopping': {
      const on = Boolean(action.on);
      return on === state.stopping ? unchanged(state) : { state: { ...state, stopping: on }, effects: [] };
    }
    case 'resize': return onResize(state, action, now);
    case 'viewport': return onViewport(state, action);
    case 'follow':
      if (state.camera.on) return unchanged(state);
      return { state: { ...state, camera: { ...state.camera, on: true, key: '', y: null } }, effects: [] };
    case 'zoom': return onZoom(state, action);
    case 'restore': return onRestore(state, action);
    case 'pick': {
      const on = Boolean(action.on);
      if (on === state.wantPick) return unchanged(state);
      return { state: { ...state, wantPick: on }, effects: state.docMode === 'run' ? [bridge('pick', { on })] : [] };
    }
    case 'unpin': {
      const pins = state.pins.filter((p) => p.id !== action.id || p.path !== action.path);
      return pins.length === state.pins.length ? unchanged(state) : { state: { ...state, pins }, effects: [] };
    }
    case 'rejoin':
      if (!state.buildId || !OPEN_BUILD_STATUSES.includes(state.status)) return unchanged(state);
      return { state: { ...state, resyncing: true }, effects: [{ type: 'subscribe', buildId: state.buildId }] };
    default: return unchanged(state);
  }
}

function onResize(state, a, now) {
  const { stageW, stageH } = a;
  if (!Number.isFinite(stageW) || !Number.isFinite(stageH) || stageW < 0 || stageH < 0) return unchanged(state);
  if (stageW === state.view.stageW && stageH === state.view.stageH) return unchanged(state);
  const { camera } = state;
  const atFit = camera.scale != null && camera.scale >= selectLayout(state).fit - FIT_SLOP;
  return {
    state: {
      ...state,
      view: { ...state.view, stageW, stageH },
      camera: { ...camera, pendingUntil: now + RESIZE_SETTLE_MS, key: '', force: true, scale: atFit ? null : camera.scale },
    },
    effects: [],
  };
}

function onViewport(state, a) {
  const { name } = a;
  if (!own(KIND_STAGE, state.kind)?.viewport || typeof name !== 'string' || !Object.hasOwn(VIEWPORTS, name)
    || name === state.view.viewport) return unchanged(state);
  return {
    state: { ...state, view: { ...state.view, viewport: name }, camera: { ...state.camera, scale: null, key: '' } },
    effects: [],
  };
}

function onZoom(state, a) {
  const { dy, stageY } = a;
  if (!own(KIND_STAGE, state.kind)?.camera || !Number.isFinite(dy) || !Number.isFinite(stageY)) return unchanged(state);
  const { s, fit, pageW, stageH } = selectLayout(state);
  if (pageW < WIDE_PAGE || !(s > 0)) return unchanged(state);
  const scale = Math.min(fit, Math.max(CAMERA_MIN, s * Math.exp(-dy * ZOOM_RATE)));
  const py = stageY / s + state.scroll.y;
  const y = clamp(py - stageY / scale, 0, Math.max(0, state.scroll.docH - stageH / scale));
  return {
    state: { ...state, camera: { ...state.camera, on: false, scale, y } },
    effects: [{ type: 'camera', scale, y, ms: 0 }],
  };
}

function onRestore(state, a) {
  if (!own(KIND_STAGE, state.kind)?.camera || LIVE_BUILD.includes(state.status) || state.status === 'paused') return unchanged(state);
  if (a.scale != null && !Number.isFinite(a.scale)) return unchanged(state);
  if (!Number.isFinite(a.y)) return unchanged(state);
  const { s, fit, stageH } = selectLayout(state);
  const scale = a.scale == null ? null : (fit > 0 ? Math.min(fit, Math.max(CAMERA_MIN, a.scale)) : a.scale);
  const at = scale ?? (s > 0 ? s : 1);
  const y = state.scroll.docH > 0 ? clamp(a.y, 0, Math.max(0, state.scroll.docH - stageH / at)) : Math.max(0, a.y);
  return {
    state: { ...state, camera: { ...state.camera, on: false, scale, y, doneFramed: true, force: false } },
    effects: [{ type: 'camera', scale, y, ms: 0 }],
  };
}

export function viewSig(state) {
  const w = state.canvas?.w;
  return { kind: state.kind, canvasW: Number.isFinite(w) ? w : null, sections: planSections(state).length };
}

export function fitWidth(stageW, pageW) {
  return pageW >= WIDE_PAGE ? Math.min(FIT_MAX, stageW / pageW) : Math.min(1, (stageW - NARROW_SIDES) / pageW);
}

export function frameCrew({ sections, stageW, stageH, pageW, docH, curS = null, force = false }) {
  const rs = (Array.isArray(sections) ? sections : []).map((sec) => sec?.rect).filter(isRect);
  if (!rs.length) return null;
  const top = Math.min(...rs.map((r) => r[1]));
  const spanH = Math.max(...rs.map((r) => r[1] + r[3])) - top;
  const fit = fitWidth(stageW, pageW);
  let scale = Math.min(fit, Math.max(CAMERA_MIN, (stageH - CAMERA_HUD_BAND - 2 * CAMERA_PAD) / spanH));
  if (!force && curS != null && scale > curS && scale < curS * CAMERA_ZOOM_BACK) scale = curS;
  const free = Math.max(0, (stageH - CAMERA_HUD_BAND) / scale - spanH);
  const lead = Math.max(CAMERA_PAD / scale, Math.min(free * LEAD_ROOM, LEAD_ROOM_MAX));
  const y = clamp(top - lead, 0, Math.max(0, docH - stageH / scale));
  return { scale, y, fit, spanH };
}

const shownDoc = (state) => state.docMode ?? state.frameMode ?? null;

export function selectLayout(state) {
  const { stageW, stageH, viewport } = state.view;
  if (own(KIND_STAGE, state.kind)?.board && stageW > 0 && stageH > 0) {
    const shown = shownDoc(state);
    const { frame: f, timeline } = stageRegions({ kind: state.kind, docMode: shown, cw: stageW, ch: stageH });
    return {
      s: 1, fit: 1, ox: f.x, oy: f.y, viewH: f.h, frameW: f.w, frameH: f.h, pageW: f.w,
      stageW, stageH: timeline ? timeline.y : stageH,
      narrow: false, zoomed: false, framed: shown === 'run',
    };
  }
  const pageW = own(VIEWPORTS, viewport) ?? pageWidth(state);
  const fit = fitWidth(stageW, pageW);
  const s = Math.min(state.camera.scale ?? fit, fit);
  const narrow = pageW < WIDE_PAGE;
  const oy = narrow ? NARROW_TOP : 0;
  const viewH = (stageH - 2 * oy) / s;
  const zoomed = s < fit - FIT_SLOP;
  return {
    s, fit, ox: Math.max(0, (stageW - pageW * s) / 2), oy, viewH, frameW: pageW * s, frameH: viewH * s,
    pageW, stageW, stageH, narrow, zoomed, framed: narrow || zoomed,
  };
}

function crewOnCamera(state, status) {
  const laidOut = (id) => own(state.rects, id)?.[3] > 0;
  const crew = new Set();
  for (const a of onStage(state)) {
    if (a.role !== 'builder' || (status === 'paused' && a.status !== 'waiting')) continue;
    if (laidOut(a.sectionId)) crew.add(a.sectionId);
  }
  const failed = Object.keys(state.sections)
    .filter((id) => state.sections[id]?.status === 'failed' && laidOut(id));
  return { crew: [...crew].sort(), failed: failed.sort() };
}

export function cameraStep(state, now = 0) {
  if (!own(KIND_STAGE, state.kind)?.camera || state.docMode === 'run') return unchanged(state);
  const { camera } = state;
  const { force } = camera;
  const next = (fields, effects = []) => ({ state: { ...state, camera: { ...camera, force: false, ...fields } }, effects });
  const idle = () => (force ? next({}) : unchanged(state));
  const move = (scale, y) => ({ type: 'camera', scale, y, ms: state.reduced ? 0 : CAMERA_EASE_MS });
  if (state.status === 'done') {
    if (camera.doneFramed) return idle();
    if (state.buildKind !== 'first') return next({ doneFramed: true });
    const { fit } = selectLayout(state);
    return next({ doneFramed: true, on: true, scale: null, y: 0, pendingUntil: now + CAMERA_EASE_MS + CAMERA_SETTLE_MS }, [move(fit, 0)]);
  }
  const status = effectiveStatus(state);
  if ((status !== 'building' && status !== 'paused') || !camera.on || state.stopping) return idle();
  const layout = selectLayout(state);
  if (!(layout.s > 0) || !(state.scroll.docH > 0)) return idle();
  const { crew, failed } = crewOnCamera(state, status);
  const key = `${crew.join(',')}|${failed.join(',')}|${status}`;
  if (key === camera.key) return idle();
  const curS = camera.scale ?? layout.fit;
  const f = frameCrew({
    sections: [...crew, ...failed].map((id) => ({ id, rect: state.rects[id] })),
    stageW: layout.stageW, stageH: layout.stageH, pageW: layout.pageW, docH: state.scroll.docH, curS, force,
  });
  if (!f) return next({ key });
  const curY = camera.y ?? state.scroll.y;
  if (!force && Math.abs(f.scale - curS) < SCALE_SLOP && Math.abs(f.y - curY) * f.scale < CAMERA_MIN_SHIFT) return next({ key });
  return next({ key, scale: f.scale, y: f.y, pendingUntil: now + CAMERA_EASE_MS + CAMERA_SETTLE_MS }, [move(f.scale, f.y)]);
}

export function placeCursors(cursors, view) {
  const { scrollY, s, ox, oy, stageW, stageH, frameW } = view;
  const band = stageH - CAMERA_HUD_BAND;
  const screenY = (y) => oy + (y - scrollY) * s;
  const below = cursors.filter((c) => screenY(c.y) > band);
  const spread = below.length > PARK_SPREAD_MIN;
  const minX = (PARK_LEFT - ox) / s;
  const maxX = (stageW - PARK_RIGHT - ox) / s;
  return cursors.map((c) => {
    let { x, y } = c;
    let parked = 0;
    const i = below.indexOf(c);
    if (i !== -1) {
      parked = 1;
      y = scrollY + (band - oy) / s;
      if (spread) x = (PARK_SPREAD_X + ((i + 0.5) * Math.max(0, frameW - PARK_SPREAD_PAD)) / below.length) / s;
    } else if (screenY(c.y) < oy + PARK_TOP && scrollY > PARK_SCROLLED) {
      parked = -1;
      y = scrollY + (PARK_TOP + ((c.colorIndex ?? 0) % 3) * PARK_ROW) / s;
    }
    return { ...c, x: clamp(x, minX, maxX), y, parked };
  });
}

export function selectCursors(state) {
  return onStage(state).map((a) => ({
    agentId: a.id, role: a.role, job: cursorLabel({ kind: state.kind, job: a.job, part: draftTarget(a.tool?.path)?.part }),
    sectionId: a.sectionId, crew: crewOf(a), colorIndex: a.colorIndex,
    waiting: a.status === 'waiting', ...positionOf(state, a),
  }));
}

function jobOf(state, id) {
  const sec = own(state.sections, id);
  return typeof sec?.job === 'string' && sec.job ? sec.job : String(id ?? '');
}

export function pinLabel(state, pin) {
  const job = jobOf(state, pin?.id);
  const line = typeof pin?.text === 'string' ? pin.text.split('\n')[0].trim() : '';
  if (!line) return `${job} › ${tagOf(pin?.tag)}`;
  return `${job} › "${line.length > 22 ? `${line.slice(0, 22)}…` : line}"`;
}

const area = ([, , w, h]) => w * h;
const meterText = (n) => (n < 1024 ? `js ${n} B` : `js ${(n / 1024).toFixed(1)} KB`);
const guideMark = (g) => ({
  ...(g.kind === 'v'
    ? { key: g.key, kind: g.kind, color: g.color, x: g.x, y0: g.y0, y1: g.y1, ms: g.ms }
    : { key: g.key, kind: g.kind, color: g.color, y: g.y, ms: g.ms, tag: g.tag }),
  ...(g.clip ? { clip: [...g.clip] } : {}),
});
const tileTag = (tag, rect, s) => {
  const [w, h] = tagSize(rect, s);
  return `${tag} ${w}×${h}`;
};

function jsLengths(state) {
  const by = new Map();
  for (const d of Object.values(state.drafts)) {
    if (d?.part === 'js' && d.sectionId) by.set(d.sectionId, (by.get(d.sectionId) ?? 0) + (d.bytes ?? 0));
  }
  return by;
}

export function selectMarks(state, now = 0) {
  const marks = {
    boxes: [], oranges: [], reds: [], wires: [], guides: [], plus: [], slotLines: [], failed: [], meters: [],
    pins: state.pins.map((p) => ({ key: `${p.id}|${p.path}`, rect: [...p.rect], tag: pinLabel(state, p) })),
  };
  if (own(KIND_STAGE, state.kind)?.board) marks.tiles = [];
  const board = selectBoard(state);
  if (board) {
    planSections(state).forEach(([id, sec], i) => {
      const r = own(state.rects, id);
      if (r) {
        marks.tiles.push({
          key: id, rect: [...r], label: `${i + 1}\u00a0\u00a0${jobOf(state, id)}`, planned: sec.status === 'planned', done: sec.status === 'done',
        });
      }
    });
  }
  if (state.status === 'done') return marks;
  const sized = (tag, rect) => (board ? tileTag(tag, rect, board.s) : sizeTag(tag, rect));
  const clipTo = (id) => {
    const r = board ? own(state.rects, id) : null;
    return r ? { clip: [...r] } : {};
  };
  const placed = [];
  for (const id of state.sectionOrder) {
    const sec = own(state.sections, id);
    const r = own(state.rects, id);
    if (sec && r) placed.push([id, sec, r]);
  }
  for (const [id, sec, r] of placed) {
    if (sec.status === 'planned') marks.plus.push({ key: id, x: r[0] + Math.min(16, r[2] * 0.2), y: r[1] + Math.min(14, r[3] * 0.5) });
    else if (sec.status === 'failed') marks.failed.push({ key: id, rect: [...r], tag: `${jobOf(state, id)} failed` });
  }
  if (HALTED_BUILD.includes(state.status)) return marks;
  for (const a of onStage(state)) {
    if (a.status === 'writing' && a.box) marks.boxes.push({ key: a.id, rect: [...a.box.rect], tag: sized(a.box.tag, a.box.rect), ...clipTo(a.sectionId) });
    const read = own(state.rects, a.reading);
    if (read) marks.oranges.push({ key: a.id, rect: [...read], tag: jobOf(state, a.reading) });
  }
  for (const id of Object.keys(state.overflow)) {
    const r = own(state.rects, id);
    if (r) marks.reds.push({ key: id, rect: [...r], tag: 'Overflow' });
  }
  for (const [id, list] of Object.entries(state.wires)) {
    if (own(state.sections, id)?.status === 'done') continue;
    const main = list.reduce((best, w, i) => (area(w.rect) > area(list[best].rect) ? i : best), 0);
    list.forEach((w, i) => marks.wires.push({ key: `${id}:${i}`, rect: [...w.rect], tag: i === main ? sized(w.tag, w.rect) : null, main: i === main, ...clipTo(id) }));
  }
  marks.guides = liveGuides(state.guides, now).map(guideMark);
  if (effectiveStatus(state) === 'planning' && !board) {
    for (const [id, sec, r] of placed) if (sec.status !== 'removed') marks.slotLines.push({ key: id, y: r[1], tag: jobOf(state, id) });
  }
  const js = jsLengths(state);
  for (const [id, , r] of placed) if (js.get(id) > 0) marks.meters.push({ key: id, rect: [...r], text: meterText(js.get(id)) });
  return marks;
}

export function selectBoard(state) {
  const { stageW, stageH } = state.view;
  const shown = shownDoc(state);
  if (!own(KIND_STAGE, state.kind)?.board || shown === 'run' || !(stageW > 0) || !(stageH > 0)) return null;
  const regions = stageRegions({ kind: state.kind, docMode: shown, cw: stageW, ch: stageH });
  return boardLayout({ n: planSections(state).length, cw: regions.frame.w, availH: regions.availH, canvas: BOARD_CANVAS });
}

export function selectKindChrome(state) {
  const sections = planSections(state).map(([id, sec]) => ({
    id, job: jobOf(state, id), status: sec.status,
    agentId: typeof sec.agentId === 'string' && sec.agentId ? sec.agentId : null,
    duration: Number.isFinite(sec.duration) ? sec.duration : null,
  }));
  return kindChromeView({
    kind: state.kind, live: OPEN_BUILD_STATUSES.includes(state.status), docMode: state.docMode, sections,
    stageW: state.view.stageW, stageH: state.view.stageH,
  });
}

const STATUS_WORDS = Object.freeze({
  starting: 'Starting', thinking: 'Thinking', writing: 'Writing', reading: 'Reading', waiting: 'Waiting',
  retrying: 'Retrying', done: 'Done', stopped: 'Stopped', error: 'Failed', interrupted: 'Interrupted',
});
const HALT_WORDS = Object.freeze({ paused: 'Paused', stopped: 'Stopped', error: 'Failed', interrupted: 'Interrupted' });
const HUD_PHASES = Object.freeze({
  planning: 'plan', building: 'build', integrating: 'build', done: 'end',
  paused: 'halt', stopped: 'halt', error: 'halt', interrupted: 'halt',
});
const TOOL_VERBS = Object.freeze({ Write: 'Writing', Edit: 'Editing', Read: 'Reading' });
const SEARCH_TOOLS = Object.freeze(['Grep', 'Glob']);
const ERROR_MAX = 80;
const FAILED_TOKEN = '--ink-3';
const SEP = ' · ';

const usd = (v) => fmtUsd(v, { round: 'fixed' });
const baseName = (path) => (typeof path === 'string' ? path.split(/[\\/]/).filter(Boolean).at(-1) ?? '' : '');

export function statusWord(status) {
  return own(STATUS_WORDS, status) ?? '';
}

export function agentAction(agent, section) {
  const status = agent?.status;
  switch (status) {
    case 'waiting': return 'Waiting for your answer';
    case 'done': {
      const summary = typeof section?.summary === 'string' ? section.summary.trim() : '';
      return summary || 'Finished';
    }
    case 'stopped': return 'Stopped';
    case 'interrupted': return 'Interrupted by a restart';
    case 'error': {
      const error = typeof agent.error === 'string' ? agent.error.replace(/\s+/g, ' ').trim() : '';
      return error ? clip(error, ERROR_MAX) : 'Failed';
    }
    default: break;
  }
  const tool = isObject(agent?.tool) ? agent.tool : null;
  if (tool && (status === 'writing' || status === 'reading')) {
    if (SEARCH_TOOLS.includes(tool.name)) return 'Searching';
    const verb = own(TOOL_VERBS, tool.name);
    const file = baseName(tool.path);
    if (verb && file) return `${verb} ${file}`;
  }
  return statusWord(status);
}

export const fmtElapsed = (ms) => fmtDuration(ms, { empty: '0s', round: 'floor' });

export function fmtAgentCost(a) {
  if (!a?.costKnown) return { text: '', title: 'cost unknown' };
  if (Number.isFinite(a.costUsd)) return { text: usd(a.costUsd), title: '' };
  if (Number.isFinite(a.estimatedUsd)) return { text: `≥${a.estimatedUsd < 0.01 ? '$0.00' : usd(a.estimatedUsd)}`, title: '' };
  return { text: '', title: '' };
}

export function stopWords(n) {
  return n === 1 ? 'Stop 1 agent?' : `Stop ${n} agents?`;
}

function planSections(state) {
  const out = [];
  for (const id of state.sectionOrder) {
    const sec = own(state.sections, id);
    if (sec && sec.status !== 'removed') out.push([id, sec]);
  }
  return out;
}

function roundCost(stats) {
  if (!isObject(stats) || !stats.costKnown) return 'cost unknown';
  const n = (v) => (Number.isFinite(v) ? v : 0);
  return usd(n(stats.costUsd) + n(stats.estimatedUsd));
}

function canRetry(state) {
  return CONTINUABLE_BUILD_STATUSES.includes(state.status) || (state.status === 'done' && state.reason === 'partial');
}

function hudWord(state, phase, status, failed, waiting) {
  if (phase === 'end') return [state.buildKind === 'change' ? 'Changed' : 'Built', 'is-ok'];
  if (phase === 'halt') return [HALT_WORDS[status], failed > 0 || status === 'error' ? 'is-fail' : 'is-stop'];
  if (failed > 0) return [`${failed} failed`, 'is-fail'];
  if (waiting > 0) return ['Needs you', 'is-need'];
  if (status === 'planning') return ['Planning', 'is-work'];
  if (status === 'integrating') return ['Integrating', 'is-work'];
  return [state.buildKind === 'change' ? 'Changing' : 'Building', 'is-work'];
}

export function selectHud(state) {
  const status = effectiveStatus(state);
  const phase = state.buildId ? own(HUD_PHASES, status) ?? 'none' : 'none';
  const crew = onStage(state);
  const agents = crew.length;
  const waiting = crew.filter((a) => a.status === 'waiting').length;
  const secs = planSections(state);
  const planned = secs.length;
  const done = secs.filter(([, s]) => s.status === 'done').length;
  const failed = secs.filter(([, s]) => s.status === 'failed').length;
  const stopped = secs.filter(([, s]) => s.status === 'stopped').length;
  const dots = crew.map((a) => ({
    agentId: a.id, crew: crewOf(a), waiting: a.status === 'waiting',
    label: `${a.job}: ${agentAction(a, own(state.sections, a.sectionId))}`,
  }));
  const hud = {
    phase, word: '', wordClass: '', text: '', cost: '', pct: `${planned > 0 ? Math.round((100 * done) / planned) : 0}%`,
    agents, waiting, failed, stopped, dots, stopWord: stopWords(agents),
    followOff: status === 'building' && !state.camera.on, canResume: canRetry(state), buildId: state.buildId,
  };
  if (phase === 'none') return hud;
  [hud.word, hud.wordClass] = hudWord(state, phase, status, failed, waiting);
  const cost = roundCost(state.stats);
  const sections = `${done} / ${planned} ${own(KIND_NOUN, state.kind) ?? 'section'}${planned === 1 ? '' : 's'}`;
  const layers = plural(state.layers, 'layer');
  const failedPart = failed > 0 ? [`${failed} failed`] : [];
  if (phase === 'plan') return { ...hud, text: 'Planning…', cost };
  if (phase === 'build') {
    const text = status === 'integrating' ? 'Integrating…'
      : [plural(agents, 'agent'), ...(waiting > 0 ? [`${waiting} waiting`] : []), ...failedPart, sections, layers].join(SEP);
    return { ...hud, text, cost };
  }
  if (phase === 'halt') return { ...hud, text: [hud.word, ...failedPart, sections, layers, cost].join(SEP) };
  const total = Number.isSafeInteger(state.stats?.agentsTotal) && state.stats.agentsTotal > 0 ? state.stats.agentsTotal : 0;
  const by = `${hud.word} by ${plural(total, 'agent')} in ${fmtElapsed(state.stats?.elapsedMs)}`;
  return { ...hud, text: [by, cost, ...(stopped > 0 ? [`${stopped} stopped`] : [])].join(SEP) };
}

const KIND_THING = Object.freeze({ web: 'page', presentation: 'deck', pitch: 'deck', video: 'video', document: 'document' });
const STANDBY_HALT = Object.freeze({ paused: 'Paused before the plan', stopped: 'Stopped before the plan', error: 'The build failed before the plan', interrupted: 'Interrupted before the plan' });

export function selectStandby(state, { built = false, chatBusy = false } = {}) {
  if (built || state.status === 'done') return null;
  if (planSections(state).length > 0 || Object.keys(state.drafts).length > 0) return null;
  const thing = own(KIND_THING, state.kind) ?? 'page';
  const noun = own(KIND_NOUN, state.kind) ?? 'section';
  const status = state.buildId ? effectiveStatus(state) : null;
  if (LIVE_BUILD.includes(status)) {
    const lead = onStage(state).find((a) => a.role === 'lead');
    const doing = lead ? agentAction(lead, null) : '';
    return {
      busy: true, title: `Planning the ${thing}`,
      text: `The lead is working out the ${noun}s. They show up here as soon as the plan is ready.`,
      doing: doing && doing !== 'Thinking' && doing !== 'Starting' ? doing : '',
    };
  }
  if (status && own(STANDBY_HALT, status)) return { busy: false, title: STANDBY_HALT[status], text: 'Nothing was built yet.', doing: '' };
  if (chatBusy) return { busy: true, title: 'Reading your request', text: `The ${thing} shows up here once the crew starts.`, doing: '' };
  return { busy: false, title: 'Nothing built yet', text: '', doing: '' };
}

export function selectAgentRows(state) {
  const all = state.agentOrder.map((id) => own(state.agents, id)).filter(Boolean);
  const live = LIVE_BUILD.includes(state.status);
  const row = (a) => {
    const gone = !isOnStage(a);
    const cost = fmtAgentCost(a);
    return {
      agentId: a.id, name: a.job, crew: gone && a.status === 'error' ? FAILED_TOKEN : crewOf(a),
      status: statusWord(a.status), statusClass: a.status === 'waiting' ? 'is-need' : a.status === 'error' ? 'is-fail' : '',
      action: agentAction(a, own(state.sections, a.sectionId)), cost: cost.text, costTitle: cost.title,
      gone, canStop: !gone && a.role === 'builder' && live,
    };
  };
  const on = all.filter(isOnStage);
  return { running: on.length, rows: [...on, ...all.filter((a) => !isOnStage(a))].map(row) };
}

function planRowState(statuses, who) {
  if (statuses.includes('failed')) return 'failed';
  if (statuses.every((st) => st === 'done')) return 'done';
  if (who.some((a) => a.status === 'waiting')) return 'waiting';
  if (!who.length && statuses.includes('stopped')) return 'stopped';
  if (who.length || statuses.includes('writing')) return 'active';
  return 'planned';
}

export function selectPlanRows(state) {
  const secs = planSections(state);
  const groups = [];
  for (const [id, sec] of secs) {
    const band = typeof sec.band === 'string' && sec.band ? sec.band : null;
    const last = groups.at(-1);
    if (band && last?.band === band) last.secs.push([id, sec]);
    else groups.push({ key: id, band, secs: [[id, sec]] });
  }
  const builders = onStage(state).filter((a) => a.role === 'builder');
  const rows = groups.map(({ key, band, secs: group }) => {
    const ids = group.map(([id]) => id);
    const who = builders.filter((a) => ids.includes(a.sectionId));
    return {
      key, name: band ?? jobOf(state, key), n: band ? group.length : null,
      state: planRowState(group.map(([, s]) => s.status), who),
      who: who.map((a) => ({ agentId: a.id, crew: crewOf(a) })),
    };
  });
  const count = secs.length;
  return {
    count,
    noun: `${own(KIND_NOUN, state.kind) ?? 'section'}${count === 1 ? '' : 's'}`,
    one: own(KIND_NOUN, state.kind) ?? 'section',
    rows,
    stopped: secs.filter(([, s]) => s.status === 'stopped').map(([id]) => ({ id, name: jobOf(state, id) })),
    failed: secs.filter(([, s]) => s.status === 'failed').map(([id, s]) => ({
      id, name: jobOf(state, id), agentId: typeof s.agentId === 'string' && s.agentId ? s.agentId : null,
    })),
    canRetry: canRetry(state),
  };
}
