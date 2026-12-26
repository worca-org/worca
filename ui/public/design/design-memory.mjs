export const DESIGN_KEY = 'worca-cc.design';
export const MAX_SEEN = 200;
export const MAX_VIEWS = 30;

const THREAD_RE = /^ask_[0-9a-f]{8}$/;
const DESIGN_RE = /^[A-Za-z0-9_-]{1,80}$/;
const VIEWPORTS = ['desktop', 'tablet', 'phone'];
const num = (v) => typeof v === 'number' && Number.isFinite(v);
const optNum = (v) => v === null || num(v);

function cleanView(v) {
  if (!v || typeof v !== 'object') return null;
  const s = v.sig;
  if (!s || typeof s !== 'object' || typeof s.kind !== 'string' || !s.kind || !num(s.version) || !optNum(s.canvasW) || !num(s.sections)) return null;
  if (v.viewport !== null && !VIEWPORTS.includes(v.viewport)) return null;
  if (!(v.scale === null || (num(v.scale) && v.scale > 0 && v.scale <= 9))) return null;
  if (!num(v.y) || v.y < 0 || typeof v.hud !== 'boolean') return null;
  if (!optNum(v.slide) || !optNum(v.filmT) || !num(v.at)) return null;
  return { sig: { kind: s.kind, version: s.version, canvasW: s.canvasW, sections: s.sections }, viewport: v.viewport, scale: v.scale,
    y: v.y, hud: v.hud, slide: v.slide, filmT: v.filmT, at: v.at };
}

const newest = (views) => Object.entries(views).sort((a, b) => b[1].at - a[1].at).slice(0, MAX_VIEWS);

function load(storage) {
  let raw = null;
  try { raw = JSON.parse((storage && storage.getItem(DESIGN_KEY)) || 'null'); } catch { raw = null; }
  const seen = [];
  for (const k of Array.isArray(raw?.seen) ? raw.seen : []) {
    if (typeof k !== 'string') continue;
    const [t, d, extra] = k.split('|');
    if (extra === undefined && THREAD_RE.test(t || '') && DESIGN_RE.test(d || '') && !seen.includes(k)) seen.push(k);
  }
  const views = {};
  if (raw?.views && typeof raw.views === 'object') {
    for (const [id, v] of Object.entries(raw.views)) {
      const c = DESIGN_RE.test(id) ? cleanView(v) : null;
      if (c) views[id] = c;
    }
  }
  return { seen: seen.slice(-MAX_SEEN), views: Object.fromEntries(newest(views)) };
}

export function createDesignMemory({ storage }) {
  const st = load(storage);
  let last = JSON.stringify({ v: 1, ...st });
  const persist = () => {
    st.seen = st.seen.slice(-MAX_SEEN);
    st.views = Object.fromEntries(newest(st.views));
    const text = JSON.stringify({ v: 1, ...st });
    if (text === last) return;
    last = text;
    try { storage?.setItem(DESIGN_KEY, text); } catch {}
  };
  const key = (t, d) => `${t}|${d}`;
  const okIds = (t, d) => typeof t === 'string' && THREAD_RE.test(t) && typeof d === 'string' && DESIGN_RE.test(d);
  const dropMarkers = (pred) => { st.seen = st.seen.filter((k) => !pred(k)); };
  return {
    seen: (t, d) => okIds(t, d) && st.seen.includes(key(t, d)),
    markSeen(t, d) {
      if (!okIds(t, d)) return;
      const k = key(t, d);
      st.seen = [...st.seen.filter((x) => x !== k), k];
      persist();
    },
    viewOf: (d) => (typeof d === 'string' && st.views[d] ? { ...st.views[d], sig: { ...st.views[d].sig } } : null),
    saveView(d, view) {
      if (typeof d !== 'string' || !DESIGN_RE.test(d)) return;
      const c = view && typeof view === 'object' ? cleanView({ at: Date.now(), ...view }) : null;
      if (!c) return;
      st.views[d] = c;
      persist();
    },
    dropView(d) { delete st.views[d]; persist(); },
    forget(d) {
      delete st.views[d];
      dropMarkers((k) => k.endsWith(`|${d}`));
      persist();
    },
    keepInChat(t, ids) {
      if (typeof t !== 'string') return;
      const keep = new Set(Array.isArray(ids) ? ids : []);
      for (const k of st.seen) {
        const [kt, kd] = k.split('|');
        if (kt === t && !keep.has(kd)) delete st.views[kd];
      }
      dropMarkers((k) => { const [kt, kd] = k.split('|'); return kt === t && !keep.has(kd); });
      persist();
    },
  };
}
