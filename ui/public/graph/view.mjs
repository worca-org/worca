import {
  ZOOM_MIN, ZOOM_MAX, ZOOM_K, LABEL_H,
  injectGeometry, nodeSize, portAnchor, graphBounds, fitBounds,
} from '../../../src/shared/graph/geometry.mjs';
import { flowLayout, FLOW_DEFAULT_WIDTH } from '../../../src/shared/graph/flow-layout.mjs';
import { wireCurve, ghostCurve } from '../../../src/shared/graph/curves.mjs';
import { routeGraph } from '../../../src/shared/graph/lanes.mjs';
import { portsOf, resolveOrOutType, findPort } from '../../../src/shared/graph/ports.mjs';
import { CANVAS_WARNING_CODES } from '../../../src/shared/graph/validate.mjs';
import { classifyLoops } from '../../../src/shared/graph/loops.mjs';
import { autoLayout } from '../../../src/shared/graph/layout.mjs';
import { thumbnailSvg } from '../../../src/shared/graph/thumbnail.mjs';
import { sanitizeIcon } from '../../../src/shared/graph/manifest.mjs';
import { isIconImageUrl } from '../../../src/shared/graph/agent-icon.mjs';
import { KEYED_KINDS, DEFAULT_MAX_CYCLES } from '../../../src/shared/graph/constants.mjs';
import { sessionsOf, sessionHeads, sessionRects, sessionRowSegments } from '../../../src/shared/graph/sessions.mjs';
import { engineLabel, sessionSupport, SESSION_SUBAGENTS_VERIFIED } from '../../../src/shared/engine-switch.mjs';
import { AWAY_GLYPH } from '../away-glyph.mjs';
import { createSessionLayer, sessionWords } from './session-layer.mjs';
import { flagOn } from '../flags.mjs';

export const FANOUT_GLYPH = '⤫';
export const DRAG_PX = 4;

export const MOVING_SETTLE_MS = 160;

export const MODE_ZOOM = {
  edit: { min: ZOOM_MIN, max: ZOOM_MAX },
  monitor: { min: 0.3, max: ZOOM_MAX },
  static: { min: 0.3, max: 1 },
};

const CAPTIONS = { task: 'prompt + attached files', end: 'pipeline result', or: 'forwards freshest input' };

const FLOW_META = {
  task: { title: 'Task', icon: '<path d="M5.2 3.4h9.6v13.2H5.2z"/><path d="M7.6 7.2h4.8M7.6 10h4.8M7.6 12.8h3"/>' },
  end: { title: 'End', icon: '<path d="M5.6 3.4v13.2"/><path d="M5.6 4.2h8.6l-2.4 3.4 2.4 3.4H5.6z"/>' },
  and: { title: 'AND', icon: '<path d="M3.4 6h3.2M3.4 14h3.2"/><path d="M6.6 4.2h3.2a5.8 5.8 0 010 11.6H6.6z"/><path d="M15.6 10h1.8"/>' },
  or: { title: 'OR', icon: '<path d="M3.4 5.5h3.6l4.4 4.5h5.4M3.4 14.5h3.6l4.4-4.5"/><path d="M14.6 7.8l2.2 2.2-2.2 2.2"/>' },
  combine: { title: 'Combine', icon: '<path d="M3.4 5.5h4.2l4.4 4.5h4.6M3.4 14.5h4.2l4.4-4.5"/><path d="M14.4 7.8l2.2 2.2-2.2 2.2"/>' },
};
const FLOW_VIEWBOX = '0 0 20 20';
const AGENT_VIEWBOX = '0 0 24 24';

export const USER_AGENT_ICON = '<circle cx="12" cy="12" r="3.4"></circle><path d="M12 2v3M12 19v3M2 12h3M19 12h3M4.9 4.9l2.1 2.1M17 17l2.1 2.1M19.1 4.9L17 7M7 17l-2.1 2.1"></path>';
// Why: An icon from a plugin or a user lands in innerHTML: uncleaned, it can run script in Worca's page.
export function safeAgentIcon(meta) {
  const raw = String((meta && meta.icon) || '');
  if (!raw || (meta && meta.origin === 'builtin')) return raw;
  return sanitizeIcon(raw) || USER_AGENT_ICON;
}
export function agentIconOf(meta) {
  const src = meta && meta.iconImage;
  if (isIconImageUrl(src)) return { kind: 'image', src };
  return { kind: 'glyph', svg: safeAgentIcon(meta) || USER_AGENT_ICON };
}

import { h as make, svg } from '../dom.mjs';
import { SCRIPT_GLYPH } from '../../../src/shared/graph/script-icons.mjs';
export { SCRIPT_GLYPH };

const dotClass = (t) => `dot ${t === 'md' || t === 'json' || t === 'void' || t === 'any' ? t : 'md'}`;
const whenCaption = (w) => (w === 'blocking' ? 'on blocking' : w === 'clean' ? 'on clean' : '');

export function createGraphView(host, {
  doc = globalThis.document,
  mode = 'edit',
  portsFn,
  agents: agentsIn = {},
  raf = null,
  viewport = null,
  zoomMin = null,
  zoomMax = null,
  scale = 1,
  layout = 'auto',
  band = null,
  order = null,
  describe = mode === 'edit',
  modelLabel = null,
  modelOf = null,
  onTransform = null,
  engine = 'claude',
  sessionVerified = SESSION_SUBAGENTS_VERIFIED,
  sessionsOn = null,
} = {}) {
  const win = doc.defaultView || globalThis;
  const clamps = MODE_ZOOM[mode] || MODE_ZOOM.edit;
  const zMin = zoomMin == null ? clamps.min : zoomMin;
  const zMax = zoomMax == null ? clamps.max : zoomMax;
  const schedule = raf || ((fn) => (win.requestAnimationFrame ? win.requestAnimationFrame(fn) : setTimeout(fn, 16)));
  let agents = agentsIn || {};
  const S = Number(scale) > 0 ? Number(scale) : 1;
  const isFlow = layout === 'flow';
  const hasBand = typeof band === 'function';
  let bandOverride = null;
  let source = null;
  let flowLay = null;
  let flowWidth = 0;

  const stage = doc.createElement('div');
  stage.className = `gv-stage gv-${mode}${isFlow ? ' gv-flow' : ''}`;
  stage.setAttribute('tabindex', '0');
  stage.setAttribute('aria-label', 'pipeline canvas');
  const world = doc.createElement('div');
  world.className = 'gv-world';
  const ghost = svg(doc, 'path', { class: 'wire ghost', 'data-ghost': '1' });
  const wiresEl = svg(doc, 'svg', { class: 'gv-wires', width: 1, height: 1 }, ghost);
  world.appendChild(wiresEl);
  stage.appendChild(world);
  host.prepend(stage);
  injectGeometry(stage, S);
  const geo = { band: hasBand, scale: S, describe };

  const nodeEls = new Map();
  const wireEls = new Map();
  const badgeEls = new Map();
  const incident = new Map();
  const dCache = new Map();
  const footers = new Map();
  const navs = [];
  let T = { x: 0, y: 0, z: 1 };
  let current = null;
  let ctx = null;
  let curves = new Map();
  let portMap = null;
  let sessSpecs = [];
  let sessLayer = null;
  let sessLive = false;
  const stats = { wireDUpdates: 0, ghostUpdates: 0, rectReads: 0 };

  const h = (tag, cls, text) => make(doc, tag, cls, text);
  const portsAt = (node) => portsOf(portsFn, node) || { inputs: [], outputs: [] };
  const sizeOf = (node) => nodeSize(node, portsAt(node), { footerRows: footers.get(node.id) || 0, ...geo });

  const isNodeObj = (n) => Boolean(n) && typeof n === 'object' && !Array.isArray(n);
  const rectOf = (node) => ({ x: Number(node.x) || 0, y: Number(node.y) || 0, ...sizeOf(node) });

  function typeOf(w) {
    const node = ctx.byId.get(w.from.node);
    if (!node) return 'any';
    const t = node.kind === 'or'
      ? resolveOrOutType(current, portsFn, node.id, new Set())
      : (findPort(portsAt(node), w.from.port, 'out') || {}).type;
    return t === 'md' || t === 'json' || t === 'void' ? t : 'any';
  }

  function reroute(solve = false) {
    if (!ctx || !current) return;
    if (!isFlow) {
      const out = routeGraph(current, {
        sizeOf, anchorOf: (node, port, dir) => portAnchor(node, portsAt(node), port, dir, geo),
        loopWireIds: ctx.loopWireIds, pill: (w) => Number.isInteger(w.config && w.config.maxCycles),
        portMap: solve ? null : portMap, scale: S,
        obstacles: sessSpecs.length ? sessionHeads(sessSpecs, ctx.byId, sizeOf, { scale: S }) : [],
      });
      curves = out.routes;
      portMap = out.portMap;
      return;
    }
    const nodes = current.nodes.filter(isNodeObj);
    const rects = nodes.map((n) => { const r = rectOf(n); return { ...r, y: r.y - LABEL_H * S, h: r.h + LABEL_H * S }; });
    const next = new Map();
    for (const w of current.wires) {
      if (!w || !w.from || !w.to) continue;
      const fromN = ctx.byId.get(w.from.node);
      const toN = ctx.byId.get(w.to.node);
      const a = anchorOf(w.from, 'out');
      const b = anchorOf(w.to, 'in');
      if (!fromN || !toN || !a || !b) continue;
      next.set(w.id, wireCurve(a, b, { from: rectOf(fromN), to: rectOf(toN), rects, self: fromN === toN, scale: S, xMin: isFlow ? 1 : -Infinity }));
    }
    curves = next;
  }

  function rerouteAll() {
    reroute();
    for (const id of wireEls.keys()) paintWire(id);
    paintSessions(false);
  }

  const sessionsLive = () => (sessionsOn === null ? flagOn('sessionGroups', doc) : sessionsOn === true);

  function paintSessions(chips = true) {
    if (!ctx || (!sessSpecs.length && !sessLayer)) return;
    if (!sessLayer) { sessLayer = createSessionLayer(doc, { mode }); world.insertBefore(sessLayer.el, wiresEl); }
    if (chips) sessLive = sessionsLive();
    const live = sessLive;
    const sub = sessionSupport(engine, { verified: sessionVerified }).subagents;
    const engineText = engineLabel(engine);
    const fallsBack = (spec) => !live || spec.members.length < 2 || (spec.settings.mode !== 'shared' && !sub);
    const labelsOf = (spec) => spec.members.map((id) => labelOf(ctx.byId.get(id)).title);
    if (isFlow) {
      const bySid = new Map(sessSpecs.map((sp) => [sp.sid, sp]));
      sessLayer.paint((flowLay ? sessionRowSegments(sessSpecs, flowLay) : []).map((g) => {
        const sp = bySid.get(g.sid);
        const fallback = fallsBack(sp);
        return { sid: g.sid, key: `${g.sid}:${g.row}`, rect: { x: g.x, y: g.y, w: g.w, h: g.h, head: null },
          ...sessionWords(sp, { engineText, fallback, labels: labelsOf(sp) }), fallback, lone: sp.members.length < 2, open: g.open };
      }));
      if (chips) sessLayer.chips(nodeEls, []);
      return;
    }
    const rects = sessionRects(sessSpecs, ctx.byId, sizeOf, curves, { scale: S });
    const items = [];
    const chipList = [];
    for (const spec of sessSpecs) {
      const rect = rects.get(spec.sid);
      if (!rect) continue;
      const fallback = fallsBack(spec);
      items.push({ sid: spec.sid, rect, ...sessionWords(spec, { engineText, fallback, labels: labelsOf(spec) }), fallback, lone: spec.members.length < 2 });
      chipList.push({ sid: spec.sid, members: spec.members, chip: mode === 'static' ? null : spec.settings.mode === 'shared' ? 'shared' : 'sub-agent', fallback, label: spec.settings.label });
    }
    sessLayer.paint(items);
    if (chips) sessLayer.chips(nodeEls, chipList);
  }

  function labelOf(node) {
    if (KEYED_KINDS.includes(node.kind)) {
      const meta = agents[node.key] || null;
      const script = node.kind === 'script';
      const id = script || hasBand ? '' : (modelOf ? modelOf(node) : node.config && node.config.model) || '';
      const model = id ? String((modelLabel && modelLabel(id)) || id) : '';
      const pic = script ? null : agentIconOf(meta);
      return {
        fam: (meta && meta.color) || (script ? 'amber' : 'blue'),
        title: (meta && meta.displayName) || node.key || node.id,
        icon: script ? safeAgentIcon(meta) || SCRIPT_GLYPH : pic.kind === 'glyph' ? pic.svg : '',
        iconImage: pic && pic.kind === 'image' ? pic.src : '',
        viewBox: AGENT_VIEWBOX,
        meta: script ? ((meta && meta.runtime) || 'script') : model,
        mono: script,
        desc: meta ? String(meta.description || '') : String(node.key || ''),
        descMono: !meta,
      };
    }
    const flow = FLOW_META[node.kind] || { title: node.kind, icon: '' };
    return { fam: 'flow', title: flow.title, icon: flow.icon, iconImage: '', viewBox: FLOW_VIEWBOX, meta: '', mono: false, desc: '', descMono: false };
  }

  function portRow(port, dir, resolvedType) {
    const type = resolvedType || port.type;
    const row = h('div', `prow ${dir}`);
    row.dataset.port = port.id;
    row.dataset.dir = dir;
    row.dataset.type = type;
    const cond = dir === 'out' && (port.when === 'blocking' || port.when === 'clean');
    const glyph = cond ? h('i', 'dia') : h('i', dotClass(type));
    const name = h('span', 'pn', port.id);
    const cap = h('span', cond ? 'pt cond' : 'pt', cond ? whenCaption(port.when) : type);
    if (dir === 'in') {
      row.append(glyph, name, cap);
      if (port.loop) row.appendChild(h('span', 'chip am mla', 'loop'));
      else if (port.expands) row.appendChild(h('span', 'chip fan mla', `${FANOUT_GLYPH}N`));
    } else {
      row.append(cap, name, glyph);
    }
    return row;
  }

  function gateRow(wired) {
    const row = h('div', `prow in gate${wired ? ' wired' : ''}`);
    row.dataset.port = 'await';
    row.dataset.dir = 'in';
    row.dataset.type = 'any';
    row.append(h('i', 'gdot'), h('span', 'pn', 'await'), h('span', 'pt', 'any'));
    return row;
  }

  function bodySig(node, p, orType, awaitWired) {
    const io = [...p.inputs, ...p.outputs]
      .map((q) => `${q.id}:${q.type}:${q.when || ''}:${q.loop ? 'L' : ''}${q.expands ? 'X' : ''}`)
      .join(',');
    return [node.kind, node.key || '', io, node.config && node.config.arity != null ? node.config.arity : '',
      orType || '', awaitWired ? '1' : '0'].join('|');
  }

  function paintBody(el, node, p, orType, awaitWired) {
    const body = el.querySelector(':scope > .nbody');
    const sig = bodySig(node, p, orType, awaitWired);
    if (body.dataset.sig === sig) return;
    body.dataset.sig = sig;
    const metaIns = p.inputs.filter((x) => !x.synthetic);
    const gate = p.inputs.find((x) => x.synthetic) || null;
    const kids = [];
    const zone = (rows) => { if (kids.length) kids.push(h('div', 'psep')); kids.push(...rows); };
    if (metaIns.length || gate) zone([...metaIns.map((q) => portRow(q, 'in')), ...(gate ? [gateRow(awaitWired)] : [])]);
    if (p.outputs.length) zone(p.outputs.map((q) => portRow(q, 'out', node.kind === 'or' ? (orType || 'any') : null)));
    body.replaceChildren(...kids);
  }

  function placeCard(node) {
    const el = nodeEls.get(node.id);
    if (el) el.style.transform = `translate(${node.x}px, ${node.y}px)`;
  }

  const svgChevron = () => svg(doc, 'svg', { class: 'chev', viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor' },
    svg(doc, 'path', { d: 'M6 9l6 6 6-6', 'stroke-width': 2.2, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }));
  function bandEl(nodeId, band) {
    if (band.kind === 'fan') {
      const fan = h('div', `fan${(band.lines || 1) > 1 ? ' f2' : ''}`);
      const sq = h('span', 'fsq');
      for (const led of band.leds || []) sq.appendChild(h('i', `sq${led === 'run' ? ' on' : ''}`));
      fan.append(sq, h('span', 'fl', `×${band.count}`));
      return fan;
    }
    if (band.kind === 'strip') {
      const btn = doc.createElement('button');
      btn.type = 'button'; btn.className = 'xtoggle'; btn.dataset.nodeId = nodeId;
      btn.setAttribute('aria-expanded', band.expanded ? 'true' : 'false');
      const sq = h('span', 'xsq');
      for (const led of band.leds || []) sq.appendChild(h('i', `xq is-${led}`));
      btn.append(sq, h('span', 'xsum', band.summary || ''), svgChevron());
      return btn;
    }
    if (band.kind === 'exec') {
      const row = h('div', execRowClass(band));
      row.dataset.executionId = band.executionId || '';
      row.dataset.nodeId = nodeId;
      if (band.title) row.title = band.title;
      row.append(h('i', 'led'), h('span', 'xl', band.label || ''), h('span', 'xr', band.right || ''));
      return row;
    }
    if (band.kind === 'away') {
      const row = h('div', `xaway is-${band.variant === 'stopped' ? 'stopped' : 'booked'}`);
      row.dataset.executionId = band.executionId || '';
      row.title = band.title || '';
      const ico = h('span', 'xaway-ico');
      ico.innerHTML = AWAY_GLYPH;
      row.append(ico, h('span', 'xl', band.label || ''), h('span', 'xr', band.right || ''));
      return row;
    }
    if (band.kind === 'live') {
      const l = h('div', 'xlive mono');
      l.textContent = band.text || '';
      l.title = band.text || '';
      return l;
    }
    const res = h('div', 'xresult');
    if (!band.path) { res.textContent = band.text || ''; return res; }
    const a = h('a', null, band.text || '');
    a.href = '#'; a.draggable = false; a.dataset.path = band.path; a.title = band.path;
    res.appendChild(a);
    return res;
  }

  const bandKey = (band) => (band.kind === 'exec' ? `exec|${band.executionId || ''}`
    : band.kind === 'away' ? `away|${band.executionId || ''}|${band.variant === 'stopped' ? 'stopped' : 'booked'}` : band.kind);

  const execRowClass = (band) => `xrow is-${band.led || 'pending'}${band.stack ? ' stack' : ''}${band.l2 ? ' l2' : ''}`;

  const bandUnits = (band) => (band.kind === 'fan' ? (band.lines || 1) : band.kind === 'exec' ? (band.units || 1) : 1);

  function syncBand(el, band) {
    if (band.kind === 'fan') {
      const leds = band.leds || [];
      const cur = el.querySelectorAll(':scope > .fsq > .sq');
      if (cur.length !== leds.length) return false;
      leds.forEach((led, i) => { const c = `sq${led === 'run' ? ' on' : ''}`; if (cur[i].className !== c) cur[i].className = c; });
      const cls = `fan${(band.lines || 1) > 1 ? ' f2' : ''}`;
      if (el.className !== cls) el.className = cls;
      const fl = el.querySelector(':scope > .fl');
      const txt = `×${band.count}`;
      if (fl && fl.textContent !== txt) fl.textContent = txt;
      return true;
    }
    if (band.kind === 'strip') {
      const exp = band.expanded ? 'true' : 'false';
      if (el.getAttribute('aria-expanded') !== exp) el.setAttribute('aria-expanded', exp);
      const sq = el.querySelector(':scope > .xsq');
      const leds = band.leds || [];
      const cur = sq.querySelectorAll(':scope > .xq');
      if (cur.length !== leds.length) sq.replaceChildren(...leds.map((led) => h('i', `xq is-${led}`)));
      else leds.forEach((led, i) => { const c = `xq is-${led}`; if (cur[i].className !== c) cur[i].className = c; });
      const sum = el.querySelector(':scope > .xsum');
      const t = band.summary || '';
      if (sum && sum.textContent !== t) sum.textContent = t;
      return true;
    }
    if (band.kind === 'live') { if (el.textContent !== band.text) { el.textContent = band.text || ''; el.title = band.text || ''; } return true; }
    if (band.kind === 'away') {
      const l = el.querySelector(':scope > .xl');
      const r = el.querySelector(':scope > .xr');
      if (!l || !r) return false;
      const lt = band.label || '';
      const rt = band.right || '';
      if (l.textContent !== lt) l.textContent = lt;
      if (r.textContent !== rt) r.textContent = rt;
      if (el.title !== (band.title || '')) el.title = band.title || '';
      return true;
    }
    if (band.kind === 'exec') {
      const cls = execRowClass(band);
      if (el.className !== cls) el.className = cls;
      const l = el.querySelector(':scope > .xl');
      const r = el.querySelector(':scope > .xr');
      const lt = band.label || '';
      const rt = band.right || '';
      if (l && l.textContent !== lt) l.textContent = lt;
      if (r && r.textContent !== rt) r.textContent = rt;
      if (band.title) { if (el.title !== band.title) el.title = band.title; } else if (el.hasAttribute('title')) el.removeAttribute('title');
      return true;
    }
    const a = el.querySelector(':scope > a');
    if (Boolean(band.path) !== Boolean(a)) return false;
    const txt = band.text || '';
    if (!a) { if (el.textContent !== txt) el.textContent = txt; return true; }
    if (a.textContent !== txt) a.textContent = txt;
    if (a.dataset.path !== band.path) { a.dataset.path = band.path; a.title = band.path; }
    return true;
  }

  const bandDataOf = (node) => (bandOverride && bandOverride.has(node.id) ? bandOverride.get(node.id) : (hasBand ? band(node) : null));
  const bandSig = (b) => (b ? [b.model || '', b.effort || '', b.pick ? 'pick' : '', ...(b.flags || []).map((f) => `${f.text}|${f.cls || ''}`)].join('\u0001') : '');
  function paintBand(el, node) {
    let nb = el.querySelector(':scope > .nband');
    if (!hasBand || node.kind !== 'agent') { if (nb) nb.remove(); return; }
    const data = bandDataOf(node) || { model: '', effort: '', flags: [] };
    const sig = bandSig(data);
    if (nb && nb.dataset.sig === sig) return;
    if (!nb) { nb = h('div', 'nband'); el.insertBefore(nb, el.querySelector(':scope > .nbody')); }
    nb.dataset.sig = sig;
    const pick = !!data.pick;
    const chip = (cls, text, which, title) => {
      const c = h(pick ? 'button' : 'span', cls, text);
      c.title = title;
      if (pick) { c.type = 'button'; c.dataset.chip = which; c.setAttribute('aria-haspopup', 'menu'); c.setAttribute('aria-expanded', 'false'); }
      return c;
    };
    const kids = [chip(`bchip model${data.model ? '' : ' is-unset'}`, data.model || 'default', 'model', data.model ? `model: ${data.model}` : 'model: the CLI default')];
    if (data.effort || pick) kids.push(chip('bchip effort', data.effort || 'effort', 'effort', data.effort ? `effort: ${data.effort}` : 'effort: pick one'));
    for (const f of data.flags || []) { const c = h('span', `bchip flag${f.cls ? ` ${f.cls}` : ''}`, f.text); c.title = f.title || f.text; kids.push(c); }
    nb.replaceChildren(...kids);
  }

  function paintLabel(el, node) {
    const lab = el.querySelector(':scope > .nlabel');
    const l = labelOf(node);
    const sig = `${l.fam}|${l.title}|${l.icon}|${l.iconImage}|${l.meta}`;
    if (lab.dataset.sig === sig) return;
    lab.dataset.sig = sig;
    const tile = h('span', `ltile h-${l.fam}${l.iconImage ? ' is-img' : ''}`);
    if (l.iconImage) {
      const img = doc.createElement('img');
      img.src = l.iconImage;
      img.alt = '';
      tile.appendChild(img);
    } else {
      const icon = svg(doc, 'svg', { viewBox: l.viewBox, fill: 'none', stroke: 'currentColor' });
      icon.innerHTML = l.icon;
      tile.appendChild(icon);
    }
    const tt = h('span', 'tt', l.title);
    tt.title = l.title;
    const kids = [tile, tt];
    if (l.meta) {
      const lm = h('span', l.mono ? 'lm mono' : 'lm', l.meta);
      lm.title = l.meta;
      kids.push(lm);
    }
    const run = lab.querySelector(':scope > .nrun');
    lab.replaceChildren(...kids, ...(run ? [run] : []));
  }

  function paintFoot(el, node) {
    const l = labelOf(node);
    const desc = describe && KEYED_KINDS.includes(node.kind);
    const text = desc ? l.desc : (CAPTIONS[node.kind] || '');
    let f = el.querySelector(':scope > .ncap');
    if (!desc && !text) { if (f) f.remove(); return; }
    const cls = desc ? `ncap desc${l.descMono ? ' mono' : ''}` : 'ncap';
    if (!f) { f = h('div', cls); el.insertBefore(f, el.querySelector(':scope > .xfoot')); }
    if (f.className !== cls) { f.className = cls; f.replaceChildren(); }
    const t = desc ? (f.firstElementChild || f.appendChild(h('span'))) : f;
    if (t.textContent !== text) { t.textContent = text; f.title = text; }
  }

  function paintWired(el, node) {
    for (const row of el.querySelectorAll(':scope > .nbody > .prow[data-port]')) {
      const key = `${node.id}.${row.dataset.port}`;
      const on = row.dataset.dir === 'in' ? ctx.wiredInputs.has(key) : ctx.wiredOutputs.has(key);
      if (row.classList.contains('wired') !== on) row.classList.toggle('wired', on);
    }
  }

  function paintCard(el, node) {
    const p = portsAt(node);
    const orType = node.kind === 'or' ? resolveOrOutType(current, portsFn, node.id, new Set()) : null;
    const awaitWired = ctx.wiredInputs.has(`${node.id}.await`);
    if (el.dataset.kind !== node.kind) {
      for (const c of [...el.classList]) if (c.startsWith('node-')) el.classList.remove(c);
      el.classList.add('node', `node-${node.kind}`);
      el.dataset.kind = node.kind;
    }
    const box = sizeOf(node);
    el.style.width = `${box.w}px`;
    el.style.height = `${box.h}px`;
    paintLabel(el, node);
    paintBand(el, node);
    paintBody(el, node, p, orType, awaitWired);
    paintFoot(el, node);
    paintWired(el, node);
    placeCard(node);
  }

  function buildCard(node) {
    const el = h('div', `node node-${node.kind}`);
    el.dataset.nodeId = node.id;
    el.setAttribute('tabindex', '0');
    el.setAttribute('aria-label', `${node.kind} ${node.key || node.id}`);
    el.append(h('div', 'nlabel'), h('div', 'nbody'));
    return el;
  }

  const anchorOf = (end, dir) => {
    const node = ctx.byId.get(end.node);
    return node ? portAnchor(node, portsAt(node), end.port, dir, geo) : null;
  };

  function paintWire(wireId) {
    const path = wireEls.get(wireId);
    if (!path) return;
    const c = curves.get(wireId);
    if (!c) return;
    if (dCache.get(wireId) !== c.d) {
      dCache.set(wireId, c.d);
      path.setAttribute('d', c.d);
      stats.wireDUpdates += 1;
    }
    const badge = badgeEls.get(wireId);
    if (badge) {
      badge.style.left = `${c.mid.x}px`;
      badge.style.top = `${c.mid.y}px`;
    }
  }

  function renderNodes() {
    const seen = new Set();
    for (const node of current.nodes) {
      seen.add(node.id);
      let el = nodeEls.get(node.id);
      if (!el) { el = buildCard(node); nodeEls.set(node.id, el); world.appendChild(el); }
      paintCard(el, node);
    }
    for (const [id, el] of [...nodeEls]) {
      if (seen.has(id)) continue;
      el.remove(); nodeEls.delete(id); footers.delete(id);
    }
  }

  function renderWires() {
    const seenW = new Set();
    const seenB = new Set();
    reroute(true);
    incident.clear();
    for (const w of current.wires) {
      if (!w || !w.from || !w.to) continue;
      seenW.add(w.id);
      for (const id of [w.from.node, w.to.node]) {
        if (!incident.has(id)) incident.set(id, new Set());
        incident.get(id).add(w.id);
      }
      let path = wireEls.get(w.id);
      if (!path) {
        path = svg(doc, 'path', { class: 'wire', 'data-wire-id': w.id });
        wireEls.set(w.id, path);
        wiresEl.insertBefore(path, ghost);
      }
      const loop = ctx.loopWireIds.has(w.id);
      path.setAttribute('class', `wire w-${typeOf(w)}${loop ? ' loop' : ''}`);
      const explicit = Number.isInteger(w.config && w.config.maxCycles);
      if (loop || explicit) {
        seenB.add(w.id);
        const budget = explicit ? w.config.maxCycles : DEFAULT_MAX_CYCLES;
        let badge = badgeEls.get(w.id);
        if (!badge) {
          badge = h('div', 'wbadge');
          badge.dataset.wireId = w.id;
          badge.appendChild(h('span', 'wmax'));
          badgeEls.set(w.id, badge);
          world.appendChild(badge);
        }
        const max = badge.querySelector(':scope > .wmax');
        if (max.textContent !== `≤${budget}`) max.textContent = `≤${budget}`;
        badge.setAttribute('aria-label', `Loop wire, at most ${budget} cycles`);
      }
      dCache.delete(w.id);
      paintWire(w.id);
    }
    for (const [id, el] of [...wireEls]) if (!seenW.has(id)) { el.remove(); wireEls.delete(id); dCache.delete(id); }
    for (const [id, el] of [...badgeEls]) if (!seenB.has(id)) { el.remove(); badgeEls.delete(id); }
  }

  function setPip(el, id, cls, msg) {
    let pip = el.querySelector(`:scope > .${cls}`);
    if (!msg) { if (pip) pip.remove(); return; }
    if (!pip) { pip = h('div', cls); pip.dataset.nodeId = id; el.appendChild(pip); }
    pip.title = msg;
  }
  function applyReport(report) {
    const errBy = new Map();
    const warnBy = new Map();
    const badWires = new Set();
    const sessErr = new Map();
    const sessWarn = new Map();
    for (const e of (report && report.errors) || []) {
      if (e.sessionId) { if (!sessErr.has(e.sessionId)) sessErr.set(e.sessionId, e.message || e.code); continue; }
      if (e.nodeId && !errBy.has(e.nodeId)) errBy.set(e.nodeId, e.message || e.code);
      if (e.wireId) badWires.add(e.wireId);
    }
    for (const w of (report && report.warnings) || []) {
      if (w.sessionId) { if (!sessWarn.has(w.sessionId)) sessWarn.set(w.sessionId, w.message || w.code); continue; }
      if (!CANVAS_WARNING_CODES.includes(w.code)) continue;
      const wire = !w.nodeId && w.wireId ? current.wires.find((x) => x && x.id === w.wireId) : null;
      const id = w.nodeId || (wire && wire.to ? wire.to.node : null);
      if (!id) continue;
      const text = w.message || w.code;
      const seen = warnBy.get(id);
      if (seen === undefined) warnBy.set(id, text);
      else if (!seen.split('\n').includes(text)) warnBy.set(id, `${seen}\n${text}`);
    }
    for (const [id, el] of nodeEls) {
      setPip(el, id, 'npip', errBy.get(id));
      setPip(el, id, 'nwarn', errBy.has(id) ? null : warnBy.get(id));
    }
    for (const [id, el] of wireEls) el.classList.toggle('bad', badWires.has(id));
    if (sessLayer) sessLayer.setIssues(sessErr, sessWarn);
  }

  const positioned = (template, positions) => (
    { ...template, nodes: template.nodes.map((n) => (isNodeObj(n) && positions[n.id] ? { ...n, ...positions[n.id] } : n)) });

  function layoutFlow(template) {
    flowLay = flowLayout(template, portsFn, { width: flowWidth || FLOW_DEFAULT_WIDTH, scale: S, band: hasBand, agentOrder: order });
    stage.style.height = `${flowLay.height}px`;
    return positioned(template, flowLay.positions);
  }

  function cardsOverlap(nodes) {
    const rects = nodes.filter(isNodeObj).map((n) => {
      const x = Number(n.x) || 0;
      const y = Number(n.y) || 0;
      const { w, h: height } = nodeSize(n, portsAt(n), geo);
      return { left: x, right: x + w, top: y - LABEL_H * S, bottom: y + height };
    });
    return rects.some((a, i) => rects.slice(i + 1).some((b) => (
      a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom)));
  }

  function untangled(template) {
    if (mode === 'edit' || describe || !cardsOverlap(template.nodes)) return template;
    return positioned(template, autoLayout(template, portsAt, { band: hasBand }));
  }

  function render(template, state = {}) {
    source = template;
    current = isFlow ? layoutFlow(template) : untangled(template);
    const loops = classifyLoops(current, portsFn);
    ctx = {
      byId: new Map(current.nodes.map((n) => [n.id, n])),
      wireById: new Map(current.wires.map((w) => [w.id, w])),
      wiredInputs: new Set(current.wires.filter((w) => w && w.to).map((w) => `${w.to.node}.${w.to.port}`)),
      wiredOutputs: new Set(current.wires.filter((w) => w && w.from).map((w) => `${w.from.node}.${w.from.port}`)),
      loopWireIds: loops.loopWireIds,
    };
    sessSpecs = sessionsOf(current, portsFn, { loops });
    renderNodes();
    renderWires();
    paintSessions();
    view.setSelection(state.selection || null);
    applyReport(state.report || null);
    return view;
  }

  let movingTimer = null;
  function markMoving() {
    stage.classList.add('gv-moving');
    if (movingTimer) win.clearTimeout(movingTimer);
    movingTimer = win.setTimeout(() => { movingTimer = null; stage.classList.remove('gv-moving'); }, MOVING_SETTLE_MS);
  }

  function setTransform(next) {
    T = { x: Number(next && next.x) || 0, y: Number(next && next.y) || 0, z: Number(next && next.z) || T.z || 1 };
    markMoving();
    world.style.transform = `translate(${T.x}px, ${T.y}px) scale(${T.z})`;
    if (onTransform) { try { onTransform({ ...T }); } catch {} }
    return { ...T };
  }

  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

  function bounds(pad = 0, ids = null) {
    if (!current || !current.nodes.length) return null;
    if (Array.isArray(ids)) {
      const only = new Set(ids);
      const nodes = current.nodes.filter((n) => n && only.has(n.id));
      return graphBounds({ ...current, nodes }, portsAt, { pad, footerRowsOf: (n) => footers.get(n.id) || 0, ...geo });
    }
    const base = graphBounds(current, portsAt, { pad: 0, footerRowsOf: (n) => footers.get(n.id) || 0, ...geo });
    if (!base) return null;
    let x0 = base.x; let y0 = base.y; let x1 = base.x + base.w; let y1 = base.y + base.h;
    for (const c of curves.values()) {
      for (const p of c.pts) { x0 = Math.min(x0, p.x); y0 = Math.min(y0, p.y); x1 = Math.max(x1, p.x); y1 = Math.max(y1, p.y); }
      y1 = Math.max(y1, c.mid.y + 12);
    }
    if (sessLayer) for (const r of sessLayer.rects().values()) { x0 = Math.min(x0, r.x); y0 = Math.min(y0, r.y); x1 = Math.max(x1, r.x + r.w); y1 = Math.max(y1, r.y + r.h); }
    return { x: x0 - pad, y: y0 - pad, w: x1 - x0 + 2 * pad, h: y1 - y0 + 2 * pad };
  }
  const applyFit = (b, width, height, zoomMax, zoomMin = zMin) => {
    const f = fitBounds(b, { width, height }, { zoomMin, zoomMax });
    setTransform({ x: f.tx, y: f.ty, z: f.z });
    return f;
  };
  let zFloor = zMin;

  function zoomAbout(zNext, sx, sy) {
    const z2 = clamp(zNext, zFloor, zMax);
    const wx = (sx - T.x) / T.z;
    const wy = (sy - T.y) / T.z;
    setTransform({ x: sx - wx * z2, y: sy - wy * z2, z: z2 });
  }

  let R = { left: 0, top: 0, width: 0, height: 0 };
  function readRect() {
    if (viewport) { R = { ...viewport() }; return R; }
    const b = stage.getBoundingClientRect();
    R = { left: b.left, top: b.top, width: b.width, height: b.height };
    stats.rectReads += 1;
    return R;
  }
  const toWorld = (cx, cy) => ({ x: (cx - R.left - T.x) / T.z, y: (cy - R.top - T.y) / T.z });
  const toScreen = (wx, wy) => ({ x: wx * T.z + T.x, y: wy * T.z + T.y });

  const view = {
    stage, world, wiresEl, ghostEl: ghost, mode, stats, schedule,
    zoomMin: zMin, zoomMax: zMax,
    render,
    setTransform,
    getTransform: () => ({ ...T }),
    nodeEl: (id) => nodeEls.get(id) || null,
    wireEl: (id) => wireEls.get(id) || null,
    template: () => current,
    ports: (node) => portsAt(node),
    size: (node) => sizeOf(node),
    anchor: (node, portId, dir) => portAnchor(node, portsAt(node), portId, dir, geo),
    layout,
    relayout(width) {
      if (!isFlow || !source) return flowLay;
      flowWidth = Math.max(0, Number(width) || 0);
      render(source, {});
      setTransform({ x: 0, y: 0, z: 1 });
      return flowLay;
    },
    flowLayout: () => flowLay,
    setBands(map) {
      bandOverride = map ? new Map(Object.entries(map)) : null;
      for (const [id, el] of nodeEls) { const node = ctx && ctx.byId.get(id); if (node) paintBand(el, node); }
    },
    incidentOf: (nodeId) => incident.get(nodeId) || new Set(),
    isLoopWire: (wireId) => Boolean(ctx && ctx.loopWireIds.has(wireId)),
    setSelection(sel) {
      for (const [id, el] of nodeEls) el.classList.toggle('sel', Boolean(sel && sel.kind === 'node' && sel.id === id));
      for (const [id, el] of wireEls) el.classList.toggle('sel', Boolean(sel && sel.kind === 'wire' && sel.id === id));
      for (const [id, el] of badgeEls) el.classList.toggle('sel', Boolean(sel && sel.kind === 'wire' && sel.id === id));
      if (sessLayer) sessLayer.select(sel && sel.kind === 'session' ? sel.id : null);
    },
    sessionRects: () => new Map(sessLayer ? sessLayer.rects() : []),
    sessionSpecs: () => sessSpecs,
    setSessionChrome(sid, chrome) { if (sessLayer) sessLayer.setChrome(sid, chrome); },
    moveNodes(ids) {
      if (!ctx) return;
      markMoving();
      for (const id of ids || []) { const node = ctx.byId.get(id); if (node) placeCard(node); }
      rerouteAll();
    },
    setStatus(nodeId, status) {
      const el = nodeEls.get(nodeId);
      if (!el) return;
      for (const s of ['pending', 'active', 'done', 'paused', 'stopped', 'error', 'skipped']) {
        el.classList.toggle(`is-${s}`, s === status);
      }
      if (status) el.dataset.status = status; else delete el.dataset.status;
    },
    setFooter(nodeId, bands) {
      const node = ctx && ctx.byId.get(nodeId);
      const el = nodeEls.get(nodeId);
      if (!node || !el) return;
      const prevLines = footers.get(nodeId) || 0;
      const list = Array.isArray(bands) ? bands.filter(Boolean) : [];
      const feet = el.querySelectorAll(':scope > .xfoot');
      let foot = feet[0] || null;
      for (const stale of feet) if (stale !== foot) stale.remove();
      if (!list.length) {
        if (foot) foot.remove();
        footers.delete(nodeId);
        el.style.height = `${sizeOf(node).h}px`;
        if ((footers.get(nodeId) || 0) !== prevLines) rerouteAll();
        return;
      }
      if (!foot) {
        foot = h('div', 'xfoot');
        foot.dataset.nodeId = nodeId;
        el.appendChild(foot);
      }
      const have = new Map();
      for (const kid of [...foot.children]) {
        const k = kid.dataset.bandKey;
        if (k && !have.has(k)) have.set(k, kid); else kid.remove();
      }
      let i = 0;
      for (const band of list) {
        const key = bandKey(band);
        let kid = have.get(key) || null;
        if (kid) {
          have.delete(key);
          if (!syncBand(kid, band)) {
            const next = bandEl(nodeId, band);
            next.dataset.bandKey = key;
            kid.replaceWith(next);
            kid = next;
          }
        } else {
          kid = bandEl(nodeId, band);
          kid.dataset.bandKey = key;
        }
        if (foot.children[i] !== kid) foot.insertBefore(kid, foot.children[i] || null);
        i += 1;
      }
      for (const gone of have.values()) gone.remove();
      footers.set(nodeId, list.reduce((a, band) => a + bandUnits(band), 0));
      el.style.height = `${sizeOf(node).h}px`;
      if ((footers.get(nodeId) || 0) !== prevLines) rerouteAll();
    },
    setNodeChrome(nodeId, { color = '', gate = null, totals = null } = {}) {
      const el = nodeEls.get(nodeId);
      if (!el) return;
      el.style.setProperty('--c', color ? `var(--${color})` : '');
      el.classList.add('run-node');
      el.dataset.id = nodeId;
      for (const stale of el.querySelectorAll(':scope > .ngate')) stale.remove();
      if (gate) {
        const pip = h('div', 'ngate', '?');
        pip.dataset.wireId = gate.wireId || '';
        pip.title = gate.title || '';
        el.appendChild(pip);
      }
      const lab = el.querySelector(':scope > .nlabel');
      let run = lab.querySelector(':scope > .nrun');
      if (!totals) { if (run) run.remove(); return; }
      if (!run) { run = h('span', 'nrun'); run.append(h('span', 'dur'), h('span', 'cost')); lab.appendChild(run); }
      run.querySelector('.dur').textContent = totals.dur || '';
      const cost = run.querySelector('.cost');
      cost.textContent = totals.cost || '';
      if (totals.title) { if (cost.title !== totals.title) cost.title = totals.title; } else if (cost.hasAttribute('title')) cost.removeAttribute('title');
      const awayText = (totals.away && totals.away.text) || '';
      let away = run.querySelector(':scope > .away');
      if (!awayText) { if (away) away.remove(); return; }
      if (!away) { away = h('span', 'away'); run.appendChild(away); }
      if (away.textContent !== awayText) away.textContent = awayText;
      away.title = totals.away.title || 'Away mode';
    },
    setWireBadge(wireId, badge) {
      const badgeHost = badgeEls.get(wireId);
      if (!badgeHost) return;
      for (const stale of badgeHost.querySelectorAll('.wfired')) stale.remove();
      if (!badge) return;
      const b = h('span', 'wfired', badge.text || '');
      if (badge.title) b.title = badge.title;
      badgeHost.appendChild(b);
    },
    setWireLive(ids) {
      const live = new Set(ids || []);
      for (const [id, el] of wireEls) {
        const was = el.classList.contains('wire-live');
        const on = live.has(id);
        el.classList.toggle('wire-live', on);
        if (on && !was) {
          const t = Number(doc.timeline && doc.timeline.currentTime) || 0;
          el.style.animationDelay = `-${t % 600}ms`;
        } else if (!on && was) {
          el.style.removeProperty('animation-delay');
        }
      }
    },
    moveNode(nodeId) {
      const node = ctx && ctx.byId.get(nodeId);
      if (!node) return;
      markMoving();
      placeCard(node); rerouteAll();
    },
    rerouteAll,
    wireRoute(wireId) { const c = curves.get(wireId); return c ? c.pts : null; },
    curveOf: (wireId) => curves.get(wireId) || null,
    routeGhost(anchor, end, { mirror = false } = {}) { return ghostCurve(anchor, end, { mirror, scale: S }); },
    paintWire,
    setGhost(d, cls = '') {
      if (d == null) { ghost.setAttribute('class', 'wire ghost'); return; }
      if (ghost.getAttribute('d') !== d) { ghost.setAttribute('d', d); stats.ghostUpdates += 1; }
      ghost.setAttribute('class', `wire ghost on${cls ? ` ${cls}` : ''}`);
    },
    centerOn(nodeId) {
      const node = ctx && ctx.byId.get(nodeId);
      if (!node) return;
      const r = view.readRect();
      const s = sizeOf(node);
      setTransform({
        x: r.width / 2 - (node.x + s.w / 2) * T.z,
        y: r.height / 2 - (node.y + s.h / 2) * T.z,
        z: T.z,
      });
    },
    readRect, toWorld, toScreen, rect: () => ({ ...R }),
    bounds,
    zoomAbout,
    fit({ insetRight = 0, insetBottom = 0, pad = 60 } = {}) {
      const r = view.readRect();
      const b = bounds(pad);
      if (!b) return;
      const measured = r.width > 0 && r.height > 0;
      const f = applyFit(b, Math.max(1, (r.width || 0) - insetRight), Math.max(1, (r.height || 0) - insetBottom), 1, measured ? 0 : zMin);
      zFloor = Math.min(zMin, f.z);
    },
    zoomFloor: () => zFloor,
    fitToWidth(w) {
      if (isFlow) return view.relayout(w);
      const r = view.readRect();
      const b = bounds(60);
      if (!b) return;
      const vw = Math.max(1, w || r.width || 0);
      const f = fitBounds(b, { width: vw, height: Number.MAX_SAFE_INTEGER }, { zoomMin: zMin, zoomMax: 1 });
      setTransform({ x: f.tx, y: (Math.max(1, r.height || 0) - b.h * f.z) / 2 - b.y * f.z, z: f.z });
    },
    createNav({ onTransform = null } = {}) {
      if (mode === 'static') return { destroy() {} };
      const emit = () => { if (onTransform) onTransform({ ...T }); };
      const onWheel = (ev) => {
        if (!(ev.ctrlKey || ev.metaKey)) return;
        ev.preventDefault();
        readRect();
        const m = ev.deltaMode === 1 ? 16 : ev.deltaMode === 2 ? (R.height || 560) : 1;
        zoomAbout(T.z * Math.exp(-ev.deltaY * m * ZOOM_K), ev.clientX - R.left, ev.clientY - R.top);
        emit();
      };

      let drag = null;
      let swallowT = 0;
      function swallow(ev) { ev.stopPropagation(); ev.preventDefault(); disarm(); }
      function disarm() {
        doc.removeEventListener('click', swallow, true);
        if (swallowT) { win.clearTimeout(swallowT); swallowT = 0; }
      }
      function armSwallow() {
        disarm();
        doc.addEventListener('click', swallow, true);
        swallowT = win.setTimeout(disarm, 0);
      }
      function settle() {
        if (!drag) return;
        setTransform({ x: drag.ox + (drag.px - drag.sx), y: drag.oy + (drag.py - drag.sy), z: T.z });
        emit();
      }
      function pump() {
        if (!drag || drag.pending) return;
        drag.pending = true;
        schedule(() => { if (drag) { drag.pending = false; settle(); } });
      }
      function onCancel() { endDrag(); }
      function endDrag() {
        if (!drag) return;
        const id = drag.id;
        drag = null;
        stage.classList.remove('panning');
        doc.removeEventListener('pointermove', onMove);
        doc.removeEventListener('pointerup', onEnd);
        doc.removeEventListener('pointercancel', onCancel);
        stage.removeEventListener('lostpointercapture', onCancel);
        win.removeEventListener('blur', onCancel);
        try { if (stage.hasPointerCapture?.(id)) stage.releasePointerCapture(id); } catch {}
      }
      function onDown(ev) {
        if (drag || ev.button !== 0) return;
        if (ev.pointerType && ev.pointerType !== 'mouse') return;
        readRect();
        drag = { id: ev.pointerId, sx: ev.clientX, sy: ev.clientY, px: ev.clientX, py: ev.clientY,
          ox: T.x, oy: T.y, moved: false, pending: false };
        doc.addEventListener('pointermove', onMove);
        doc.addEventListener('pointerup', onEnd);
        doc.addEventListener('pointercancel', onCancel);
        stage.addEventListener('lostpointercapture', onCancel);
        win.addEventListener('blur', onCancel);
      }
      function onMove(ev) {
        if (!drag || ev.pointerId !== drag.id) return;
        if (!ev.buttons) { endDrag(); return; }
        drag.px = ev.clientX; drag.py = ev.clientY;
        if (!drag.moved) {
          if (Math.abs(drag.px - drag.sx) < DRAG_PX && Math.abs(drag.py - drag.sy) < DRAG_PX) return;
          drag.moved = true;
          drag.ox = T.x; drag.oy = T.y;
          stage.classList.add('panning');
          try { stage.setPointerCapture?.(drag.id); } catch {}
        }
        ev.preventDefault();
        pump();
      }
      function onEnd(ev) {
        if (!drag || (ev.pointerId != null && ev.pointerId !== drag.id)) return;
        const moved = drag.moved;
        if (moved) { drag.px = ev.clientX; drag.py = ev.clientY; settle(); }
        endDrag();
        if (moved) armSwallow();
      }
      readRect();
      stage.addEventListener('wheel', onWheel, { passive: false });
      stage.addEventListener('pointerdown', onDown);
      const nav = {
        destroy() {
          stage.removeEventListener('wheel', onWheel);
          stage.removeEventListener('pointerdown', onDown);
          endDrag();
          disarm();
        },
      };
      navs.push(nav);
      return nav;
    },
    setAgents(next) {
      agents = next || {};
      for (const el of nodeEls.values()) {
        const lab = el.querySelector(':scope > .nlabel'); if (lab) delete lab.dataset.sig;
      }
      if (current) render(source || current, {});
    },
    repaintMeta(next) {
      agents = next || {};
      if (!ctx) return;
      for (const [id, el] of nodeEls) {
        const node = ctx.byId.get(id);
        if (node) { paintLabel(el, node); paintFoot(el, node); }
      }
      paintSessions();
    },
    destroy() {
      for (const n of navs.splice(0)) n.destroy();
      if (movingTimer) { win.clearTimeout(movingTimer); movingTimer = null; }
      stage.remove();
      nodeEls.clear(); wireEls.clear(); badgeEls.clear(); incident.clear(); dCache.clear(); footers.clear(); curves.clear(); portMap = null;
      current = null; ctx = null;
      source = null; flowLay = null; bandOverride = null;
      sessSpecs = []; sessLayer = null;
    },
  };
  view._internals = { incident, dCache, footers };
  setTransform(T);
  return view;
}

export function thumbnailFor(template, portsFn, { width = 240, height = 96 } = {}) {
  if (!template || !Array.isArray(template.nodes) || !template.nodes.length) return '';
  return thumbnailSvg(template, portsFn, { width, height });
}

export function mountStaticGraph(host, template, {
  doc = globalThis.document, portsFn, agents = {}, width = 0, viewport = null,
  scale = 1, layout = 'auto', band = null, order = null, onLayout = null, modelOf = null,
} = {}) {
  const view = createGraphView(host, { doc, mode: 'static', portsFn, agents, viewport, scale, layout, band, order, modelOf });
  view.render(template, {});
  const isFlow = layout === 'flow';
  const widthOf = () => host.clientWidth || width || 0;
  const paint = () => {
    if (!isFlow) { view.fitToWidth(width || host.clientWidth || 0); return; }
    const lay = view.relayout(widthOf());
    host.style.height = `${lay.height}px`;
    if (onLayout) onLayout(lay);
  };
  paint();
  const win = doc.defaultView || globalThis;
  const inner = view.destroy;
  let ro = null;
  if (typeof win.ResizeObserver === 'function') {
    let lastW = host.clientWidth;
    ro = new win.ResizeObserver(() => { const w = host.clientWidth; if (isFlow && w === lastW) return; lastW = w; paint(); });
    ro.observe(host);
  }
  let dead = false;
  view.destroy = () => { if (dead) return; dead = true; if (ro) ro.disconnect(); inner(); if (isFlow) host.style.removeProperty('height'); };
  return view;
}
