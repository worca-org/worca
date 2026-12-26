export const ORB_DOTS = 46;
export const ORB_TILT = 0.38;
export const ORB_SPEED = 0.17;

export function orbPoints(n = ORB_DOTS) {
  const pts = [];
  for (let i = 0; i < n; i++) {
    const y = 1 - ((i + 0.5) / n) * 2;
    const r = Math.sqrt(Math.max(1 - y * y, 0));
    const th = i * Math.PI * (3 - Math.sqrt(5));
    pts.push([Math.cos(th) * r, y, Math.sin(th) * r]);
  }
  return pts;
}

export function orbFrame(pts, t, { speed = ORB_SPEED, tilt = ORB_TILT } = {}) {
  const a = t * speed * Math.PI * 2;
  const ca = Math.cos(a), sa = Math.sin(a);
  const cT = Math.cos(tilt), sT = Math.sin(tilt);
  const out = [];
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    const x = p[0] * ca + p[2] * sa;
    const z0 = p[2] * ca - p[0] * sa;
    out.push([x, p[1] * cT - z0 * sT, z0 * cT + p[1] * sT]);
  }
  out.sort((m, n) => m[2] - n[2]);
  return out;
}

export function createThinkingOrb({ doc, win, size = 28.5, ink = '25,25,27' }) {
  const el = doc.createElement('span');
  el.className = 'ask-orb';
  el.setAttribute('aria-hidden', 'true');
  el.style.cssText = `display:inline-block;line-height:0;width:${size}px;height:${size}px`;

  const raf = typeof win.requestAnimationFrame === 'function' ? win.requestAnimationFrame.bind(win) : null;
  const caf = typeof win.cancelAnimationFrame === 'function' ? win.cancelAnimationFrame.bind(win) : null;
  const clock = win.performance && typeof win.performance.now === 'function'
    ? () => win.performance.now()
    : () => Date.now();

  let ctx = null;
  if (raf) {
    const dpr = Math.min(win.devicePixelRatio || 1, 2);
    const cv = doc.createElement('canvas');
    cv.width = Math.round(size * dpr);
    cv.height = Math.round(size * dpr);
    cv.style.cssText = `width:${size}px;height:${size}px;display:block;pointer-events:none`;
    el.appendChild(cv);
    try { ctx = cv.getContext('2d'); } catch { ctx = null; }
    if (ctx) ctx.scale(dpr, dpr);
    else cv.remove();
  }

  let inkRgb = ink;
  function refreshInk() {
    try {
      const c = win.getComputedStyle ? win.getComputedStyle(doc.body).color : '';
      const m = /^rgba?\((\d+),\s*(\d+),\s*(\d+)/.exec(c || '');
      if (m) inkRgb = `${m[1]},${m[2]},${m[3]}`;
    } catch {}
  }
  if (typeof doc.addEventListener === 'function') doc.addEventListener('worca:theme', refreshInk);

  const pts = orbPoints();
  const R = size * 0.40;
  const c = size / 2;
  let reduced = false;
  try { reduced = !!(win.matchMedia && win.matchMedia('(prefers-reduced-motion: reduce)').matches); } catch { reduced = false; }
  const speed = ORB_SPEED * (reduced ? 0.3 : 1);
  const t0 = clock();
  let handle = null;

  let morph = { from: 1, to: 1, t0: 0, dur: 0 };
  function morphFactor(t) {
    if (morph.dur <= 0) return morph.to;
    const p = Math.min(1, Math.max(0, (t - morph.t0) / morph.dur));
    return morph.from + (morph.to - morph.from) * (1 - (1 - p) ** 3);
  }
  function morphTo(target, durationMs = 0) {
    const t = clock();
    const to = Math.min(1, Math.max(0, Number(target) || 0));
    morph = { from: morphFactor(t), to, t0: t, dur: reduced ? 0 : Math.max(0, Number(durationMs) || 0) };
  }

  function draw() {
    handle = raf(draw);
    if (doc.hidden) return;
    ctx.clearRect(0, 0, size, size);
    const t = clock();
    const f = morphFactor(t);
    const r = R * f;
    const frame = orbFrame(pts, (t - t0) / 1000, { speed, tilt: ORB_TILT });
    for (let k = 0; k < frame.length; k++) {
      const [x, y, z] = frame[k];
      const d = (z + 1) / 2;
      ctx.beginPath();
      ctx.arc(c + x * r, c - y * r, 0.5 + d * 1.05, 0, 6.2832);
      ctx.fillStyle = `rgba(${inkRgb},${((0.08 + d * 0.82) * f).toFixed(3)})`;
      ctx.fill();
    }
  }

  function start() {
    refreshInk();
    if (handle != null || !ctx || !raf) return;
    handle = raf(draw);
  }
  function stop() {
    if (handle != null && caf) caf(handle);
    handle = null;
  }
  function destroy() {
    stop();
    if (typeof doc.removeEventListener === 'function') doc.removeEventListener('worca:theme', refreshInk);
  }

  start();
  return { el, start, stop, destroy, ink: () => inkRgb, morphTo, morph: () => morphFactor(clock()) };
}
