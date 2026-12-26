import { icon } from './icons.mjs';
import { sanitizeIcon } from '../../src/shared/graph/manifest.mjs';
import { SCRIPT_GLYPH } from '../../src/shared/graph/script-icons.mjs';
import { USER_AGENT_ICON } from './graph/view.mjs';
import { runScreenNarrow } from './run-width.mjs';

const xOf = (i, n) => ((i + 0.5) / n) * 100;
const NM_MAX = 260;

export function layoutRunLine({ n, W, narrow, nameW, nmW, cur, parked, arrow, tasks }) {
  const px = (i) => (xOf(i, n) * W) / 100;
  const box = (i) => {
    const w = (Number(nameW[i]) || 0) + 17;
    return { l: px(i) - w / 2, r: px(i) + w / 2 };
  };
  let names = !narrow && W > 0 && n > 0;
  for (let i = 0; names && i < n; i += 1) {
    const b = box(i);
    if (b.l < 0 || b.r > W) names = false;
    else if (i > 0 && b.l - box(i - 1).r < 12) names = false;
  }

  const waits = (Array.isArray(parked) ? parked : []).map((p) => ({ j: p.j, t: p.t, compact: false }));
  const span = (f) => {
    const w = f.compact ? 32 : Math.min(Number(nmW[f.j]) || 0, NM_MAX) + 48;
    const l = Math.max(0, Math.min(px(f.j) - w / 2, W - w));
    return { l, r: l + w };
  };
  for (let pass = 0; pass < 8; pass += 1) {
    const spans = waits.map(span);
    const flip = new Set();
    waits.forEach((f, i) => { if (!f.compact && spans[i].l < px(f.t) + 14) flip.add(i); });
    for (let i = 0; i < waits.length; i += 1) {
      for (let k = i + 1; k < waits.length; k += 1) {
        if (waits[i].compact && waits[k].compact) continue;
        if (spans[i].l < spans[k].r + 6 && spans[k].l < spans[i].r + 6) { flip.add(i); flip.add(k); }
      }
    }
    const changed = [...flip].filter((i) => !waits[i].compact);
    if (!changed.length) break;
    for (const i of changed) waits[i].compact = true;
  }
  const spans = waits.map(span);

  const waiting = new Set(waits.map((f) => f.j));
  const gone = Array.from({ length: n }, (_, i) => {
    if (i === cur || waiting.has(i)) return true;
    if (arrow && i > arrow.t && i < arrow.j) return true;
    const b = box(i);
    return spans.some((s) => b.l < s.r + 6 && s.l < b.r + 6);
  });

  const per = n > 0 ? W / n : 0;
  const total = Number(tasks) || 0;
  const cellsW = narrow ? 54 : Math.min(Math.max(19 * total - 3, 0), 149);
  return {
    names,
    zoneH: names || waits.length ? 84 : 52,
    compact: waits.filter((f) => f.compact).map((f) => f.j),
    gone,
    dense: W > 0 && per < 4 ? 2 : W > 0 && per < 8 ? 1 : 0,
    cellsW,
    merged: total >= 2 && (cellsW - 3 * (total - 1)) / total < 3,
  };
}

const FAMILIES = new Set(['flow', 'violet', 'blue', 'green', 'red', 'peach', 'amber', 'teal', 'pink', 'indigo', 'lime', 'cocoa',
  'slate']);
const ARROWHEAD = '<svg width="10" height="7" viewBox="0 0 10 7" fill="none" stroke="currentColor" stroke-width="1.8" '
  + 'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M1 6l4-4.5 4 4.5"></path></svg>';
const CELLS_ORDER = ['done', 'fail', 'now', 'todo'];

const pct = (v) => `${Math.round(v * 1000) / 1000}%`;
const famClass = (s) => `h-${FAMILIES.has(s.fam) ? s.fam : s.kind === 'script' ? 'amber' : 'blue'}`;
const avaSvg = (s) => '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" '
  + 'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">'
  + `${sanitizeIcon(s.icon) || (s.kind === 'script' ? SCRIPT_GLYPH : USER_AGENT_ICON)}</svg>`;

export function lineClasses(before, now, layout) {
  const steps = now.steps;
  const n = steps.length;
  const c = now.full ? n : now.cur;
  const waits = new Set(now.parked.map((p) => p.j));
  const maxP = Math.max(-1, ...waits);
  const also = new Set(now.also);
  const compact = new Set(layout.compact);
  const glide = before && before.key === now.key && before.cur >= 0 && now.cur >= 0 && before.cur !== now.cur
    && !before.parked.includes(now.cur) && !waits.has(before.cur) && !now.arrow
    ? { from: before.cur, to: now.cur, k: Math.abs(now.cur - before.cur) } : null;
  const toneStep = !!before && now.cur >= 0 && before.cur === now.cur && before.tone !== now.tone;
  const right = !!glide && glide.to > glide.from;
  const dot = steps.map((s, i) => {
    if (also.has(i)) return 'rl-dot is-run';
    if (i <= c) return i === c || (s.state !== 'todo' && s.state !== 'skipped') ? 'rl-dot is-on' : 'rl-dot is-skip';
    if (i <= maxP) return 'rl-dot is-held';
    return s.state === 'done' ? 'rl-dot is-ahead' : 'rl-dot is-todo';
  });
  const name = steps.map((s, i) => `rl-name ${layout.gone[i] ? 'is-gone' : also.has(i) ? 'is-also'
    : s.state === 'done' ? 'is-done' : 'is-up'}`);
  const pill = steps.map((s, i) => {
    if (i === now.cur && !now.full) {
      return `rl-pill is-cur${now.chip ? ' has-rc' : ''}${toneStep ? ' tone-step' : ''}${glide ? (right ? ' in-l' : ' in-r') : ''}`;
    }
    if (waits.has(i)) return `rl-pill is-park${compact.has(i) ? ' is-compact' : ''}`;
    if (glide && i === glide.from) return `rl-pill is-off ${right ? 'out-r' : 'out-l'}`;
    return 'rl-pill is-off';
  });
  return { pill, dot, name, arrowOn: !!now.arrow, knobGone: now.full || now.cur < 0, glide };
}

const MOTION = new Set(['tone-step', 'in-l', 'in-r', 'out-l', 'out-r']);
const motionOf = (cls) => cls.split(' ').filter((c) => MOTION.has(c)).map((c) => ` ${c}`).join('');
const GLIDE_OF = new Map([['rl-in-l', 'in-l'], ['rl-in-r', 'in-r'], ['rl-out-l', 'out-l'], ['rl-out-r', 'out-r']]);
function glideEnded(st, sk, e) {
  const c = GLIDE_OF.get(e.animationName);
  const i = c && st.sk === sk ? sk.pills.indexOf(e.target) : -1;
  if (i < 0 || !st.motion[i] || !st.motion[i].split(' ').includes(c)) return;
  st.motion[i] = st.motion[i].split(' ').filter((x) => x && x !== c).map((x) => ` ${x}`).join('');
  setClass(sk.pills[i], st.pillCls[i] + st.motion[i]);
}
const snapOf = (line) => ({ key: line.key, cur: line.cur, parked: line.parked.map((p) => p.j),
  arrow: line.arrow ? { j: line.arrow.j, t: line.arrow.t } : null, tone: line.tone, full: line.full });
const sameSnap = (a, b) => !!a && JSON.stringify(a) === JSON.stringify(b);
function twoFrames(win, fn) {
  const next = win && typeof win.requestAnimationFrame === 'function' ? (f) => win.requestAnimationFrame(f)
    : (f) => setTimeout(f, 16);
  next(() => next(fn));
}

const STATE = new WeakMap();
const WRITTEN = new WeakMap();
function put(el, key, value, write) {
  let m = WRITTEN.get(el);
  if (!m) WRITTEN.set(el, (m = new Map()));
  if (m.has(key) && m.get(key) === value) return false;
  m.set(key, value);
  write();
  return true;
}
const setClass = (el, v) => put(el, 'class', v, () => { el.className = v; });
const setAttr = (el, name, v) => put(el, `@${name}`, v, () => (v == null ? el.removeAttribute(name) : el.setAttribute(name, v)));
const setStyle = (el, prop, v) => put(el, `s:${prop}`, v, () => el.style.setProperty(prop, v));
const setText = (el, v) => put(el, 'text', v, () => { el.textContent = v; });
const setHidden = (el, v) => put(el, 'hidden', v, () => { el.hidden = v; });
const setHtml = (el, v) => put(el, 'html', v, () => { el.innerHTML = v; });

function release(st) {
  if (st.ro) st.ro.disconnect();
  st.ro = null;
  st.watched = null;
}

function watch(host, st, win) {
  if (st.watched === st.sk.track || !win || typeof win.ResizeObserver !== 'function') return;
  release(st);
  st.ro = new win.ResizeObserver((entries) => {
    if (!host.isConnected) { release(st); return; }
    const e = entries && entries[entries.length - 1];
    const w = e && e.contentRect ? e.contentRect.width : 0;
    if (w === st.W) return;
    st.W = w;
    if (st.line) paintRunLine(host, st.line, st.opts);
  });
  st.ro.observe(st.sk.track);
  st.watched = st.sk.track;
}

function afterFonts(host, st, doc) {
  const fonts = doc.fonts;
  if (!fonts || typeof fonts.ready?.then !== 'function') return;
  const sk = st.sk;
  fonts.ready.then(() => {
    if (st.sk !== sk || !host.isConnected) return;
    st.measured = null;
    if (st.line) paintRunLine(host, st.line, st.opts);
  }, () => {});
}

export function lineCache(max = 8) {
  const map = new Map();
  return {
    get(id, seq, sig, make) {
      const hit = map.get(id);
      map.delete(id);
      if (hit && hit.seq === seq && hit.sig === sig) {
        map.set(id, hit);
        return hit.line;
      }
      const line = make();
      map.set(id, { seq, sig, line });
      while (map.size > max) map.delete(map.keys().next().value);
      return line;
    },
  };
}

function build(doc, host, line) {
  const n = line.steps.length;
  const make = (tag, cls, parent) => {
    const e = doc.createElement(tag);
    if (cls) e.className = cls;
    if (parent) parent.append(e);
    return e;
  };
  const rl = make('div', 'rl');
  rl.setAttribute('role', 'group');
  rl.setAttribute('aria-label', 'Run progress');
  rl.style.setProperty('--rl-n', String(n));
  const zone = make('div', 'rl-zone', rl);
  zone.setAttribute('aria-hidden', 'true');
  const arrow = make('span', 'rl-arrow', zone);
  arrow.innerHTML = ARROWHEAD;
  const sk = { rl, zone, arrow, names: [], lbs: [], hits: [], dots: [], boxes: [], pills: [], avas: [], nms: [], strips: [], rcs: [],
    rns: [], lis: [] };
  for (let i = 0; i < n; i += 1) {
    const name = make('span', 'rl-name', zone);
    name.style.left = pct(xOf(i, n));
    const ck = icon(doc, 'check', 12, 'rl-ck');
    ck.style.removeProperty('width');
    ck.style.removeProperty('height');
    name.append(ck);
    sk.names.push(name);
    sk.lbs.push(make('span', 'rl-lb', name));
  }
  for (let i = 0; i < n; i += 1) {
    const hit = make('span', 'rl-hit', zone);
    hit.style.left = pct((i / n) * 100);
    hit.style.width = pct(100 / n);
    sk.hits.push(hit);
  }
  const track = make('div', 'rl-track', zone);
  sk.track = track;
  sk.soft = make('span', 'rl-soft', track);
  sk.ink = make('span', 'rl-ink', track);
  for (let i = 0; i < n; i += 1) {
    const d = make('span', 'rl-dot', zone);
    d.style.left = pct(xOf(i, n));
    sk.dots.push(d);
  }
  sk.knob = make('span', 'rl-knob', zone);
  for (let i = 0; i < n; i += 1) {
    const x = xOf(i, n);
    const d = Math.min(x, 100 - x);
    const box = make('span', 'rl-box', zone);
    box.style.left = pct(x - d);
    box.style.width = pct(2 * d);
    box.style.flexDirection = x <= 50 ? 'row' : 'row-reverse';
    const pill = make('span', 'rl-pill', box);
    sk.avas.push(make('span', 'rl-ava', pill));
    sk.nms.push(make('span', 'rl-nm', pill));
    sk.strips.push(make('span', 'rl-cells', pill));
    const rc = make('span', 'rl-rc', pill);
    rc.append(icon(doc, 'rotate-ccw', 11));
    sk.rns.push(make('span', 'rl-rn', rc));
    sk.rcs.push(rc);
    sk.boxes.push(box);
    sk.pills.push(pill);
  }
  const foot = make('div', 'rl-foot', rl);
  sk.foot = foot;
  sk.prev = make('span', 'rl-prev', foot);
  sk.prev.append(icon(doc, 'check', 12));
  sk.prevLabel = make('span', 'rl-fl', sk.prev);
  sk.next = make('span', 'rl-next', foot);
  sk.nextWord = make('span', 'rl-fw', sk.next);
  sk.nextLabel = make('span', 'rl-fl', sk.next);
  const list = make('ol', 'rl-steps sr-only', rl);
  for (let i = 0; i < n; i += 1) sk.lis.push(make('li', '', list));
  sk.say = make('p', 'rl-say sr-only', rl);
  sk.say.setAttribute('role', 'status');
  host.replaceChildren(rl);
  return sk;
}

function paintStrip(doc, strip, tasks, layout) {
  setClass(strip, layout.merged ? 'rl-cells is-merged' : 'rl-cells');
  setStyle(strip, 'width', `${layout.cellsW}px`);
  let parts;
  if (layout.merged) {
    const count = Object.fromEntries(CELLS_ORDER.map((k) => [k, 0]));
    for (const c of tasks.cells) if (Object.hasOwn(count, c)) count[c] += 1;
    parts = CELLS_ORDER.filter((k) => count[k] > 0).map((k) => [k, count[k]]);
  } else parts = tasks.cells.map((c) => [c, 0]);
  put(strip, 'cells', parts.map(([k, g]) => `${k}:${g}`).join(','), () => {
    strip.replaceChildren(...parts.map(([k, grow]) => {
      const cell = doc.createElement('span');
      cell.className = `rl-cell is-${k}`;
      if (grow) cell.style.flexGrow = String(grow);
      return cell;
    }));
  });
}

function paintFoot(sk, line, names) {
  setHidden(sk.foot, names);
  const n = line.steps.length;
  const at = line.full ? n - 1 : line.cur - 1;
  const prevOn = !!line.foot.prev && at >= 0 && line.steps[at].state === 'done';
  setClass(sk.prev, prevOn ? 'rl-prev' : 'rl-prev is-gone');
  setText(sk.prevLabel, prevOn ? line.foot.prev : '');
  let word = line.foot.word;
  let label = line.foot.next;
  if (line.also.length) {
    word = 'Also running:';
    label = line.also.length === 1 ? line.steps[line.also[0]].label : `${line.also.length} steps`;
  }
  setText(sk.nextWord, word && label ? `${word} ` : word);
  setText(sk.nextLabel, label);
  setClass(sk.next, word || label ? 'rl-next' : 'rl-next is-gone');
}

function measure(sk, line, textWidth) {
  const read = (s, i, where) => (textWidth ? Number(textWidth(s.label, where)) || 0
    : (where === 'name' ? sk.lbs[i] : sk.nms[i]).scrollWidth);
  const nameW = line.steps.map((s, i) => read(s, i, 'name'));
  const nmW = line.steps.map((s, i) => read(s, i, 'nm'));
  const ok = line.steps.every((s, i) => !String(s.label || '').trim() || (nameW[i] > 0 && nmW[i] > 0));
  return ok ? { nameW, nmW } : null;
}

export function paintRunLine(host, line, opts = {}) {
  if (!host) return;
  const doc = host.ownerDocument;
  let st = STATE.get(host);
  if (!st) {
    STATE.set(host, (st = { key: null, sk: null, W: 0, narrow: false, measured: null, layout: null, line: null, snap: null,
      motion: [], pillCls: [], still: false, stillTok: 0, sawWidth: false, ro: null, watched: null, lastW: null, opts: null }));
  }
  if (!line || !Array.isArray(line.steps) || !line.steps.length) {
    setHidden(host, true);
    release(st);
    st.line = null;
    st.sawWidth = false;
    return;
  }
  setHidden(host, false);
  let still = false;
  if (!st.sk || st.key !== line.key) {
    release(st);
    const sk = build(doc, host, line);
    sk.zone.addEventListener('animationend', (e) => glideEnded(st, sk, e));
    st.sk = sk;
    st.key = line.key;
    st.measured = null;
    st.layout = null;
    st.snap = null;
    st.motion = [];
    st.sayKey = line.sayKey;
    still = true;
    afterFonts(host, st, doc);
  }
  const sk = st.sk;
  const steps = line.steps;
  const n = steps.length;
  const o = opts && typeof opts === 'object' ? opts : {};
  st.opts = o;
  if (typeof o.width !== 'number') watch(host, st, doc.defaultView);
  const W = typeof o.width === 'number' ? o.width : st.W;
  if (W !== st.lastW) {
    st.lastW = W;
    st.narrow = runScreenNarrow(host.closest('.rd, .hd'));
  }
  if (W <= 0) st.sawWidth = false;
  else if (!st.sawWidth) {
    st.sawWidth = true;
    still = true;
  }
  const narrow = typeof o.narrow === 'boolean' ? o.narrow : st.narrow;
  let renamed = false;
  steps.forEach((s, i) => {
    if (setText(sk.lbs[i], s.label)) renamed = true;
    setText(sk.nms[i], s.label);
  });
  if (renamed) st.measured = null;
  if (W > 0 && !st.measured) st.measured = measure(sk, line, typeof o.textWidth === 'function' ? o.textWidth : null);
  const cur = line.full ? -1 : line.cur;
  const bubble = cur >= 0 ? steps[cur] : null;
  if (W > 0 || !st.layout) {
    st.layout = layoutRunLine({ n, W, narrow, nameW: st.measured ? st.measured.nameW : steps.map(() => Infinity),
      nmW: st.measured ? st.measured.nmW : steps.map(() => 0), cur, parked: line.parked, arrow: line.arrow,
      tasks: bubble && bubble.tasks ? bubble.tasks.total : 0 });
  }
  const layout = st.layout;
  const snap = snapOf(line);
  if (still || !sameSnap(st.snap, snap)) {
    const change = lineClasses(still ? null : st.snap, line, layout);
    st.motion = change.pill.map(motionOf);
    if (change.glide) {
      const d = `calc(100cqi * ${change.glide.k} / ${n})`;
      setStyle(sk.pills[change.glide.from], '--rl-d', d);
      setStyle(sk.pills[change.glide.to], '--rl-d', d);
    }
  }
  st.snap = snap;
  const k = lineClasses(null, line, layout);
  st.pillCls = k.pill;
  if (still) {
    const tok = (st.stillTok += 1);
    st.still = true;
    twoFrames(doc.defaultView, () => {
      if (st.stillTok !== tok) return;
      st.still = false;
      setClass(st.sk.rl, 'rl');
    });
  }

  setClass(sk.rl, st.still ? 'rl is-still' : 'rl');
  setAttr(sk.rl, 'data-tone', line.tone);
  setAttr(sk.rl, 'data-names', layout.names ? '1' : '0');
  setAttr(sk.rl, 'data-dense', String(layout.dense));
  setStyle(sk.zone, 'height', `${layout.zoneH}px`);
  const ink = line.full ? 100 : cur >= 0 ? xOf(cur, n) : 0;
  const maxP = Math.max(-1, ...line.parked.map((p) => p.j));
  setStyle(sk.ink, 'width', pct(ink));
  setStyle(sk.soft, 'width', pct(Math.max(ink, maxP >= 0 ? xOf(maxP, n) : 0)));
  setStyle(sk.knob, 'left', pct(ink));
  setClass(sk.knob, k.knobGone ? 'rl-knob is-gone' : 'rl-knob');
  setClass(sk.arrow, k.arrowOn ? 'rl-arrow is-on' : 'rl-arrow');
  if (line.arrow) {
    setStyle(sk.arrow, 'left', `calc(${pct(xOf(line.arrow.t, n))} - 0.75px)`);
    setStyle(sk.arrow, 'width', pct(xOf(line.arrow.j, n) - xOf(line.arrow.t, n)));
  }
  steps.forEach((s, i) => {
    setClass(sk.dots[i], k.dot[i]);
    setClass(sk.names[i], k.name[i]);
    setClass(sk.pills[i], k.pill[i] + (st.motion[i] || ''));
    setAttr(sk.hits[i], 'title', s.text);
    setAttr(sk.pills[i], 'title', s.text);
    setClass(sk.avas[i], `rl-ava ${famClass(s)}`);
    setHtml(sk.avas[i], avaSvg(s));
    const strip = i === cur && s.tasks && s.tasks.total >= 2;
    setHidden(sk.strips[i], !strip);
    if (strip) paintStrip(doc, sk.strips[i], s.tasks, layout);
    const chip = i === cur && line.chip;
    setHidden(sk.rcs[i], !chip);
    if (chip) {
      setClass(sk.rcs[i], line.chip.last ? 'rl-rc is-last' : 'rl-rc');
      setText(sk.rns[i], line.chip.last ? `${line.chip.n} · last` : String(line.chip.n));
    }
    setText(sk.lis[i], s.text);
    setAttr(sk.lis[i], 'aria-current', i === cur ? 'step' : null);
  });
  paintFoot(sk, line, layout.names);
  if (line.sayKey !== st.sayKey) {
    st.sayKey = line.sayKey;
    setText(sk.say, String(line.say || ''));
  }
  st.line = line;
}
