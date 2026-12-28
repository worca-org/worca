import {
  KIND_STAGE, LIVE_BUILD, initialStage, reduceFrame, reduceBridge, reduceUser, cameraStep, selectLayout, selectCursors,
  placeCursors, selectMarks, pruneGuides, selectHud, selectAgentRows, selectPlanRows, selectKindChrome, selectStandby, crewOf, viewSig,
  VIEWPORTS, CAMERA_SETTLE_MS,
} from './stage-model.mjs';
import { createFrameHost } from './frame-host.mjs';
import { createKindChrome } from './kind-chrome.mjs';
import { BOARD_CANVAS } from './kind-view.mjs';
import { createReveal } from './reveal.mjs';
import { createOverlay } from './overlay.mjs';
import { createHud } from './hud.mjs';
import { createAgentsPanel, createDotTip } from './agents-panel.mjs';
import { icon } from '../icons.mjs';
import { createDotOrbs } from '../dot-orb.mjs';
import { h } from '../dom.mjs';
import { jsonFetch } from '../http.mjs';

const CANVAS_FALLBACK = Object.freeze({ w: 1280 });
const FILM_FPS = 60;
const canvasFallback = (kind) => {
  if (!KIND_STAGE[kind]?.board) return CANVAS_FALLBACK;
  return kind === 'video' ? { ...BOARD_CANVAS, fps: FILM_FPS } : { ...BOARD_CANVAS };
};
const REDUCED_PAINT_MS = 500;
const REDUCED_QUERY = '(prefers-reduced-motion: reduce)';
const TOKEN_MARGIN_MS = 60000;
const VIEWPORT_BUTTONS = Object.freeze([['desktop', 'Desktop'], ['tablet', 'Tablet'], ['phone', 'Phone']]);

const isObject = (v) => typeof v === 'object' && v !== null;
const count = (v) => (Number.isSafeInteger(v) && v >= 0 ? v : 0);
const money = (v) => (Number.isFinite(v) ? v : 0);
const enc = encodeURIComponent;

export function detailToFrames(detail, now = Date.now()) {
  const d = isObject(detail) ? detail : {};
  const row = isObject(d.build) && typeof d.build.id === 'string' && d.build.id ? d.build : null;
  const designId = d.design?.id ?? row?.designId ?? null;
  const records = new Map();
  for (const r of Array.isArray(d.sections) ? d.sections : []) {
    if (isObject(r) && typeof r.id === 'string' && r.id && !records.has(r.id)) records.set(r.id, r);
  }
  const frames = [];
  if (row) {
    const list = [...records.values()];
    const started = Date.parse(row.startedAt);
    const ended = typeof row.endedAt === 'string' ? Date.parse(row.endedAt) : now;
    const elapsedMs = Number.isFinite(started) && Number.isFinite(ended) ? Math.max(0, ended - started) : 0;
    frames.push({
      type: 'design-build', designId, buildId: row.id, seq: 0,
      status: row.status, round: row.round, kind: row.kind, reason: row.reason ?? null, waiting: 0,
      stats: {
        agentsNow: 0,
        agentsTotal: count(row.agentsTotal),
        sectionsDone: list.filter((r) => r.status === 'done').length,
        sectionsPlanned: list.length,
        failed: list.filter((r) => r.status === 'failed').length,
        layers: count(row.layers),
        costUsd: money(row.costUsd),
        estimatedUsd: 0,
        costKnown: row.costKnown !== false,
        elapsedMs,
      },
    });
  }
  if (isObject(d.plan) && Array.isArray(d.plan.sections)) {
    frames.push({
      type: 'design-plan', designId, buildId: row?.id ?? null, seq: 0, planRev: 1, canvas: d.plan.canvas ?? null,
      sections: d.plan.sections.filter(isObject).map((s) => {
        const r = records.get(s.id);
        return { ...s, status: r?.status ?? 'planned', agentId: r?.agentId ?? null, summary: r?.summary ?? '' };
      }),
    });
  }
  return frames;
}

export function createStage({ doc, win, host, design, fetch: fetchFn, sendWs, onPicked, onExport, onPlan, onFrameLost, pictures = null }) {
  const designId = design.id;
  const kind = design.kind;
  const reducedMq = win.matchMedia?.(REDUCED_QUERY) || null;
  let reduced = reducedMq?.matches === true;
  const clock = () => win.performance.now();
  const wallNow = () => (win.performance.timeOrigin || 0) + win.performance.now();
  const base = `/api/design/${enc(designId)}`;

  const board = KIND_STAGE[kind]?.board === true;
  let state = initialStage({ designId, kind, canvas: canvasFallback(kind), reduced });
  let destroyed = false;
  let opened = false;
  let version = Number.isFinite(design.version) ? design.version : 0;
  let hidden = false;
  let opening = false;
  let paintId = null;
  let settleId = null;
  let easeH = null;
  let boxH = null;
  let preview = null;
  let lastLoad = null;
  let lostMode = null;
  let built = version > 0;
  let chatBusy = false;
  let standbySig = '';
  let pendingView = null;
  let reclamp = null;

  const make = (tag, cls, text) => h(doc, tag, cls, text);

  const head = make('div', 'dz-stage-head');
  const stateEl = make('span', 'dz-state');
  const stateWord = doc.createTextNode('');
  stateEl.append(make('i', 'dz-state-dot'), stateWord);
  head.append(stateEl, make('span', 'dz-spacer'));
  const segButtons = [];
  if (KIND_STAGE[kind]?.viewport) {
    const seg = make('div', 'seg dz-seg');
    seg.setAttribute('role', 'group');
    seg.setAttribute('aria-label', 'Viewport');
    for (const [name, label] of VIEWPORT_BUTTONS) {
      const b = make('button');
      b.type = 'button';
      b.setAttribute('aria-label', label);
      b.title = label;
      b.append(icon(doc, name));
      b.addEventListener('click', () => setViewport(name));
      segButtons.push([name, b]);
      seg.append(b);
    }
    head.append(seg);
  }
  const exportSlot = make('div', 'dz-menu-anchor');
  head.append(exportSlot);

  const wrap = make('div', 'dz-wrap');
  if (kind === 'video') wrap.classList.add('is-film');
  const frameBox = make('div', 'frame-box');
  const frameMount = make('div');
  frameBox.append(frameMount);
  const empty = make('div', 'dz-empty', 'Nothing built yet');
  empty.hidden = true;
  const orbs = createDotOrbs({ doc, win });
  const standby = make('div', 'dz-standby');
  standby.hidden = true;
  standby.setAttribute('role', 'status');
  const standbyOrb = orbs.create(44, 'dz-standby-orb');
  const standbyTitle = make('div', 'dz-standby-title');
  const standbyText = make('div', 'dz-standby-text');
  const standbyDoing = make('div', 'dz-standby-doing');
  standby.append(standbyOrb, standbyTitle, standbyText, standbyDoing);
  const lost = make('div', 'dz-lost');
  lost.hidden = true;
  const reload = make('button', 'btn btn-sm', 'Reload');
  reload.type = 'button';
  lost.append(make('span', null, 'The page left its preview'), reload);
  wrap.append(frameBox, empty, standby, lost);
  host.append(head, wrap);

  const post = (url, body) => jsonFetch('POST', url, body, { fetch: fetchFn });

  async function mint() {
    const token = await post(`${base}/preview-token`, {});
    if (isObject(token) && typeof token.base === 'string' && Number.isFinite(token.expiresAt)) {
      preview = { base: token.base, expiresAt: token.expiresAt };
    }
    return token;
  }
  async function previewBase() {
    if (preview && wallNow() < preview.expiresAt - TOKEN_MARGIN_MS) return preview.base;
    preview = null;
    await mint();
    if (!preview) throw new Error('preview token: bad answer');
    return preview.base;
  }

  const frame = createFrameHost({
    doc, win, mount: frameMount, mint, now: wallNow,
    onMessage: (msg) => onFrameMessage(msg),
    onSwap: () => { lost.hidden = true; lostMode = null; },
    onLost: ({ mode }) => {
      lostMode = mode;
      lost.hidden = false;
      chrome?.silence();
      onFrameLost?.({ mode });
    },
  });

  const reveal = createReveal({
    setTimer: (fn, ms) => win.setTimeout(fn, ms),
    clearTimer: (id) => win.clearTimeout(id),
    now: clock,
    reduced: () => reduced,
    onPrefix: ({ sectionId, rev, text, final }) => { frame.send('section', { id: sectionId, rev, html: text, final }); },
  });

  const overlay = createOverlay({ doc, win, host: frameBox, reduced: () => reduced, onCursor: (id) => showAgent(id) });

  function openRailFrame(mount, { onReady }) {
    const rail = createFrameHost({
      doc, win, mount, mint, now: wallNow,
      onMessage: (m) => {
        if (m.t !== 'ready') return;
        rail.send('hello', { mode: 'build', kind, canvas: { ...BOARD_CANVAS } });
        onReady();
      },
      onSwap() {},
      onLost() {},
    });
    rail.load('build').catch(() => {});
    return { post: rail.send, destroy: rail.destroy };
  }

  const chrome = board ? createKindChrome({
    doc, wrap, kind,
    post: (t, f) => frame.send(t, f),
    openRailFrame,
    colorOf: (agentId) => {
      const a = typeof agentId === 'string' && Object.hasOwn(state.agents, agentId) ? state.agents[agentId] : null;
      return a ? `var(${crewOf(a)})` : null;
    },
    loadTracks: () => fetchFn(`${base}/sound`).then((r) => (r.ok ? r.json() : null)).then((b) => b?.tracks ?? null).catch(() => null),
    fileUrl: (name) => `${base}/sound/files/${enc(name)}`,
  }) : null;
  const tip = createDotTip({ doc, host: wrap });
  const panel = createAgentsPanel({
    doc, host: wrap,
    onStopAgent: (agentId) => post(`${base}/builds/${enc(state.buildId)}/agents/${enc(agentId)}/stop`, {}),
  });
  const hud = createHud({
    doc, host: wrap,
    onStop: async () => {
      dispatch(reduceUser, { type: 'stopping', on: true });
      try {
        await post(`${base}/builds/${enc(state.buildId)}/stop`, {});
      } catch (err) {
        dispatch(reduceUser, { type: 'stopping', on: false });
        throw err;
      }
    },
    onResume: () => resume(),
    onExport,
    onFollow: () => follow(),
    onHide: () => {
      hidden = !hidden;
      schedulePaint();
    },
    onDot: (id) => showAgent(id),
    onDotHover: (id) => {
      const row = id === null ? null : selectAgentRows(state).rows.find((r) => r.agentId === id);
      if (row) tip.show(row);
      else tip.hide();
    },
  });

  reload.addEventListener('click', () => { loadDoc(lostMode ?? frame.mode() ?? 'build', { fresh: true }); });

  function dispatch(reducer, input) {
    if (destroyed) return;
    const now = clock();
    const before = state;
    const r = reducer(state, input, now);
    const c = cameraStep(r.state, now);
    const changed = c.state !== state;
    state = c.state;
    if (!opening && (LIVE_BUILD.includes(before.status) || before.status === 'paused') && state.status === 'done') version += 1;
    if (state.buildId !== before.buildId) for (const key of Object.keys(before.drafts)) reveal.drop(key);
    if ((pendingView || reclamp) && (state.buildId !== before.buildId || LIVE_BUILD.includes(state.status) || state.status === 'paused')) { pendingView = null; reclamp = null; }
    if (pendingView && !state.camera.on) pendingView = null;
    const effects = [...r.effects, ...c.effects];
    for (const e of effects) runEffect(e);
    if (LIVE_BUILD.includes(state.status) && lastLoad === 'run') loadDoc('build');
    if (changed || effects.length) schedulePaint();
    chrome?.update(selectKindChrome(state));
  }

  function runEffect(e) {
    switch (e.type) {
      case 'subscribe': sendWs({ type: 'subscribe', designBuildId: e.buildId }); break;
      case 'load': loadDoc(e.mode); break;
      case 'bridge': frame.send(e.t, e.fields); break;
      case 'feed': reveal.push({ key: e.key, sectionId: e.sectionId, text: e.text, final: e.final }); break;
      case 'flush': reveal.flush({ key: e.key, sectionId: e.sectionId, text: e.text, final: e.final }); break;
      case 'finalize': reveal.finalize(e.key); break;
      case 'drop': reveal.drop(e.key); break;
      case 'fetchFile': void fetchFile(e); break;
      case 'leave': overlay.leave(e, selectLayout(state)); break;
      case 'picked': onPicked?.(e.pin); break;
      case 'camera': applyCamera(e); break;
      case 'refresh': void refresh(); break;
      default: break;
    }
  }

  function loadDoc(mode, { fresh = false } = {}) {
    if (destroyed) return;
    if (!fresh && frame.pendingMode() === mode) return;
    lastLoad = mode;
    frame.load(mode, { fresh }).catch(() => {});
  }

  async function fetchFile(e) {
    let text = null;
    try {
      const at = await previewBase();
      const res = await fetchFn(`${at}/build/${String(e.path).split('/').map(enc).join('/')}`);
      if (res.ok) text = await res.text();
    } catch {
      text = null;
    }
    if (destroyed) return;
    if (typeof text === 'string' && new TextEncoder().encode(text).length === e.bytes) {
      dispatch(reduceFrame, {
        type: 'design-file', designId, buildId: e.buildId, seq: e.seq, path: e.path, rev: e.rev, text,
      });
    } else {
      dispatch(reduceUser, { type: 'rejoin' });
    }
  }

  async function refresh() {
    try {
      const res = await fetchFn(base);
      if (!res.ok) return;
      const detail = await res.json();
      if (destroyed) return;
      for (const f of detailToFrames(detail, wallNow())) dispatch(reduceFrame, f);
    } catch {}
  }

  function onFrameMessage(msg) {
    if (msg.t === 'zoom') {
      if (frame.mode() === 'build') dispatch(reduceUser, { type: 'zoom', dy: msg.dy, stageY: msg.y * selectLayout(state).s });
      return;
    }
    dispatch(reduceBridge, msg);
    if (!destroyed) chrome?.onFrameMessage(msg);
    if (!destroyed) applyPending(msg);
  }

  function applyPending(msg) {
    if (msg.t === 'ready') {
      if (msg.mode !== 'run') return;
      if (!pendingView) return;
      const v = pendingView;
      pendingView = null;
      dispatch(reduceUser, { type: 'restore', scale: v.scale, y: v.y });
      if (!state.camera.on) reclamp = v;
    } else if (msg.t === 'rects' && reclamp && state.scroll.docH > 0) {
      const v = reclamp;
      reclamp = null;
      dispatch(reduceUser, { type: 'restore', scale: v.scale, y: v.y });
    }
  }

  function writeHeight(h) {
    if (!Number.isFinite(h)) return;
    boxH = h;
    frameBox.style.height = `${h}px`;
  }

  function writeBox(layout) {
    if (!(layout.s > 0)) return;
    frameBox.style.width = `${layout.pageW}px`;
    frameBox.style.transform = `translate(${layout.ox}px, ${layout.oy}px) scale(${layout.s})`;
    frameBox.style.setProperty('--s', String(layout.s));
    frameBox.classList.toggle('is-narrow', layout.narrow);
    frameBox.classList.toggle('is-zoomed', layout.zoomed);
    if (board) frameBox.classList.toggle('is-fitted', layout.framed);
    writeHeight(easeH === null ? layout.viewH : Math.max(layout.viewH, easeH));
  }

  function cancelSettle() {
    if (settleId === null) return;
    win.clearTimeout(settleId);
    settleId = null;
  }

  function applyCamera(e) {
    const ms = Number.isFinite(e.ms) && e.ms > 0 ? e.ms : 0;
    const layout = selectLayout(state);
    cancelSettle();
    if (ms > 0) {
      easeH = Math.max(boxH ?? 0, layout.viewH);
      settleId = win.setTimeout(() => {
        settleId = null;
        easeH = null;
        if (!destroyed) writeHeight(selectLayout(state).viewH);
      }, ms + CAMERA_SETTLE_MS);
    } else {
      easeH = null;
    }
    frameBox.style.setProperty('--cam-ms', `${ms}ms`);
    writeBox(layout);
    frame.send('scroll', { y: e.y, behavior: ms ? 'smooth' : 'auto', ...(ms ? { ms } : {}) });
  }

  const panelModel = () => ({ ...selectAgentRows(state), pictures: pictures ? pictures.tally(state.round) : null });
  const unsubscribe = pictures ? pictures.subscribe(() => schedulePaint()) : () => {};

  function schedulePaint() {
    if (destroyed || paintId !== null) return;
    paintId = reduced ? win.setTimeout(paint, REDUCED_PAINT_MS) : win.requestAnimationFrame(paint);
  }
  function cancelPaint() {
    if (paintId === null) return;
    win.clearTimeout(paintId);
    win.cancelAnimationFrame(paintId);
    paintId = null;
  }
  const onReducedChange = () => {
    if (destroyed || reduced === (reducedMq.matches === true)) return;
    reduced = reducedMq.matches === true;
    state = { ...state, reduced };
    cancelPaint();
    schedulePaint();
  };
  reducedMq?.addEventListener?.('change', onReducedChange);

  function paint() {
    paintId = null;
    if (destroyed) return;
    const now = clock();
    state = pruneGuides(state, now);
    const layout = selectLayout(state);
    if (layout.s > 0) {
      writeBox(layout);
      const cursors = placeCursors(selectCursors(state), {
        scrollY: state.scroll.y, s: layout.s, ox: layout.ox, oy: layout.oy,
        stageW: layout.stageW, stageH: layout.stageH, frameW: layout.frameW,
      });
      overlay.paint({ cursors, marks: selectMarks(state, now), layout, scroll: state.scroll, hidden });
    }
    const model = selectHud(state);
    hud.paint(model, { hidden });
    if (panel.isOpen()) panel.paint(panelModel());
    onPlan?.(selectPlanRows(state));
    stateEl.className = model.wordClass ? `dz-state ${model.wordClass}` : 'dz-state';
    if (stateWord.data !== model.word) stateWord.data = model.word;
    stateEl.hidden = !model.word;
    for (const [name, b] of segButtons) {
      const on = name === state.view.viewport;
      b.classList.toggle('on', on);
      b.setAttribute('aria-pressed', String(on));
    }
    empty.hidden = !(opened && !state.buildId && !(version > 0)) || chatBusy;
    paintStandby();
  }

  function paintStandby() {
    if (state.status === 'done') built = true;
    const sb = opened ? selectStandby(state, { built, chatBusy }) : null;
    wrap.classList.toggle('is-blank', Boolean(sb));
    const show = Boolean(sb) && empty.hidden;
    const sig = show ? JSON.stringify(sb) : '';
    if (sig === standbySig) return;
    standbySig = sig;
    standby.hidden = !show;
    if (!show) { orbs.set(standbyOrb, 'rest'); return; }
    standbyTitle.textContent = sb.title;
    standbyText.textContent = sb.text;
    standbyText.hidden = !sb.text;
    standbyDoing.textContent = sb.doing ? `${sb.doing}…` : '';
    standbyDoing.hidden = !sb.doing;
    standbyOrb.hidden = !sb.busy;
    orbs.set(standbyOrb, sb.busy ? 'think' : 'rest');
  }

  function measure() {
    dispatch(reduceUser, { type: 'resize', stageW: wrap.clientWidth, stageH: wrap.clientHeight });
  }
  const Observer = typeof win.ResizeObserver === 'function' ? win.ResizeObserver : null;
  const ro = Observer ? new Observer(() => measure()) : null;
  if (ro) ro.observe(wrap);
  else win.addEventListener('resize', measure);

  function onWheel(e) {
    if (!e.ctrlKey && !e.metaKey) return;
    e.preventDefault();
    dispatch(reduceUser, { type: 'zoom', dy: e.deltaY, stageY: e.clientY - wrap.getBoundingClientRect().top });
  }
  wrap.addEventListener('wheel', onWheel, { passive: false });

  function onWellKey(e) {
    if (e.key !== 'Escape' || !panel.isOpen()) return;
    e.stopPropagation();
    panel.close();
  }
  wrap.addEventListener('keydown', onWellKey);

  function showAgent(agentId) {
    if (destroyed) return;
    hud.closeConfirm();
    panel.paint(panelModel());
    panel.open(agentId);
  }
  function setViewport(name) { dispatch(reduceUser, { type: 'viewport', name }); }
  function follow() { dispatch(reduceUser, { type: 'follow' }); }

  async function resume({ sections } = {}) {
    if (!state.buildId) throw new Error('There is no round to resume');
    await post(`${base}/builds/${enc(state.buildId)}/continue`, sections === undefined ? {} : { sections });
  }

  return {
    async open(detail) {
      if (destroyed) return;
      opened = true;
      const v = detail?.design?.version;
      if (Number.isFinite(v)) version = v;
      if (version > 0) built = true;
      measure();
      for (const f of detailToFrames(detail, wallNow())) dispatch(reduceFrame, f);
      if (!isObject(detail?.build) && version > 0) loadDoc('run');
      schedulePaint();
    },
    pushFrame(f) { dispatch(reduceFrame, f); },
    onHello({ rebooted = false } = {}) {
      if (destroyed) return;
      const mode = frame.pendingMode() ?? frame.mode();
      if (rebooted && mode) loadDoc(mode, { fresh: true });
      dispatch(reduceUser, { type: 'rejoin' });
    },
    setPick(on) {
      if (on) chrome?.pause();
      dispatch(reduceUser, { type: 'pick', on: Boolean(on) });
    },
    loadRunDoc() { built = true; loadDoc('run'); schedulePaint(); },
    setChatBusy(on) {
      if (destroyed || chatBusy === Boolean(on)) return;
      chatBusy = Boolean(on);
      schedulePaint();
    },
    unpin(id, path) { dispatch(reduceUser, { type: 'unpin', id, path }); },
    resume,
    setViewport,
    follow,
    showAgent,
    viewState() {
      if (destroyed || !opened || !(version > 0)) return null;
      const c = chrome?.viewState() ?? { slide: null, filmT: null };
      return {
        sig: { ...viewSig(state), version },
        viewport: KIND_STAGE[kind]?.viewport ? state.view.viewport : null,
        scale: state.camera.scale, y: Math.max(0, state.scroll.y), hud: hidden, slide: c.slide, filmT: c.filmT,
      };
    },
    restoreView(saved) {
      if (destroyed || !opened || !isObject(saved) || !isObject(saved.sig)) return 'dropped';
      const now = { ...viewSig(state), version };
      if (Object.keys(now).some((k) => saved.sig[k] !== now[k])) return 'dropped';
      hidden = saved.hud === true;
      if (typeof saved.viewport === 'string' && Object.hasOwn(VIEWPORTS, saved.viewport)) setViewport(saved.viewport);
      schedulePaint();
      if (LIVE_BUILD.includes(state.status) || state.status === 'paused') return 'partial';
      pendingView = { scale: saved.scale ?? null, y: Number.isFinite(saved.y) ? saved.y : 0 };
      chrome?.restore({ slide: saved.slide ?? null, filmT: saved.filmT ?? null });
      return 'applied';
    },
    exportSlot,
    model: () => state,
    destroy() {
      if (destroyed) return;
      destroyed = true;
      unsubscribe();
      cancelPaint();
      cancelSettle();
      reducedMq?.removeEventListener?.('change', onReducedChange);
      wrap.removeEventListener('wheel', onWheel, { passive: false });
      wrap.removeEventListener('keydown', onWellKey);
      if (ro) ro.disconnect();
      else win.removeEventListener('resize', measure);
      frame.destroy();
      orbs.destroy();
      chrome?.destroy();
      reveal.destroy();
      overlay.destroy();
      hud.destroy();
      panel.destroy();
      tip.destroy();
      head.remove();
      wrap.remove();
    },
  };
}
