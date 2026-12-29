import { toggleMenu, closeMenus } from './menu.mjs';
import { createTopFit } from './top-fit.mjs';
import { modelGroups, pickEffortsOn } from '../../../src/shared/connections.mjs';
import { engineLabel, sessionSupport } from '../../../src/shared/engine-switch.mjs';
import { openModelColumns, columnsValue, columnsLabel, nodeModelPatch, pickEfforts } from '../models/model-columns.mjs';
import { markTile } from '../models/brand-marks.mjs';
import { DEFAULT_MAX_CYCLES, LIMITS, SESSION_ID_RE } from '../../../src/shared/graph/constants.mjs';
import { resolveOrOutType } from '../../../src/shared/graph/ports.mjs';
import { sessionCandidates, sessionIdOf, SESSION_SHARED_SELECTABLE } from '../../../src/shared/graph/sessions.mjs';
import { carriesFiles } from '../attach-files.mjs';
import { flagOn } from '../flags.mjs';
import { button, h as make } from '../dom.mjs';
import { strokeSvg } from '../icons.mjs';

export const DND_TYPE = 'application/x-worca';
export const FLOW_CARDS = Object.freeze([
  Object.freeze({ kind: 'task', label: 'Task' }), Object.freeze({ kind: 'end', label: 'End' }),
  Object.freeze({ kind: 'and', label: 'AND' }), Object.freeze({ kind: 'or', label: 'OR' }),
  Object.freeze({ kind: 'combine', label: 'Combine' }),
]);
const SINGLETONS = new Set(['task', 'end']);
const ZOOM_STEP = 1.2;

export function toSpawnEntry(p) {
  if (!p || typeof p !== 'object') return null;
  if (p.kind === 'agent') return p.key ? { key: String(p.key) } : null;
  if (p.kind === 'script') return p.key ? { kind: 'script', key: String(p.key) } : null;
  return FLOW_CARDS.some((f) => f.kind === p.kind) ? { kind: p.kind } : null;
}

const ICONS = {
  trash: '<path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/>',
  more: '<circle cx="5" cy="12" r="1.4"/><circle cx="12" cy="12" r="1.4"/><circle cx="19" cy="12" r="1.4"/>',
  minus: '<path d="M6 12h12"/>',
  plus: '<path d="M12 6v12M6 12h12"/>',
  chev: '<path d="M6 9l6 6 6-6"/>',
};

export function createWorkflowsShell({ doc, els, composer, actions }) {
  const h = (tag, cls, text) => make(doc, tag, cls, text);
  const icon = (name) => { const s = strokeSvg(doc, [], { stroke: 1.8 }); s.innerHTML = ICONS[name]; return s; };
  const act = (name, ...args) => { const fn = actions && actions[name]; return typeof fn === 'function' ? fn(...args) : undefined; };
  const offs = [];
  const on = (el, type, fn, opts) => { if (!el) return; el.addEventListener(type, fn, opts); offs.push(() => el.removeEventListener(type, fn, opts)); };

  on(els.back, 'click', () => act('back'));
  on(els.wfMenu, 'click', () => {
    const pin = act('pinState') || null;
    toggleMenu({ doc, anchor: els.wfMenu, label: 'Workflows', items: [
      { label: 'New canvas', onSelect: () => act('newCanvas') },
      { label: 'Open…', onSelect: () => act('openLibrary', 'workflows') },
      { sep: true },
      { label: 'Import…', onSelect: () => { if (els.importFile) { els.importFile.value = ''; els.importFile.click(); } } },
      { label: 'Export…', onSelect: () => act('exportCurrent') },
      { sep: true },
      { label: pin && pin.pinned ? 'Unpin from Chat home' : 'Pin to Chat home', disabled: !pin, onSelect: () => act('togglePin') },
    ] });
  });
  on(els.importFile, 'change', () => { const f = els.importFile.files && els.importFile.files[0]; if (f) act('importFile', f); });
  on(els.name, 'input', () => composer.setName(els.name.value));
  on(els.name, 'keydown', (ev) => { if (ev.key === 'Enter' || ev.key === 'Escape') { ev.preventDefault(); els.name.blur(); } });
  on(els.libToggle, 'click', () => act('toggleLibrary'));
  const topFit = createTopFit({ doc, els: { stage: els.stage, tl: els.stage && els.stage.querySelector('.wfv-tl'), tr: els.stage && els.stage.querySelector('.wfv-tr'),
    status: els.status, more: els.statusMore, badge: els.docState, chip: els.errors } });
  offs.push(() => topFit.destroy());
  topFit.fit();
  function paintLibToggle(open) { if (els.libToggle) els.libToggle.setAttribute('aria-pressed', open ? 'true' : 'false'); }

  on(els.autolayout, 'click', () => composer.fit());
  on(els.zoom, 'click', () => {
    toggleMenu({ doc, anchor: els.zoom, align: 'end', side: 'top', label: 'Zoom', items: [
      { label: 'Zoom in', onSelect: () => composer.zoomStep(ZOOM_STEP) },
      { label: 'Zoom out', onSelect: () => composer.zoomStep(1 / ZOOM_STEP) },
      { label: 'Fit graph to view', onSelect: () => composer.fit() },
    ] });
  });
  const paintZoom = (z) => { if (els.zoomLabel) els.zoomLabel.textContent = `${Math.round(z * 100)}%`; };

  function spawnFlow(kind) {
    const node = composer.spawn({ kind });
    if (node) composer.view.centerOn(node.id);
  }
  on(els.add, 'click', () => {
    const placed = new Set(composer.placedKinds());
    toggleMenu({ doc, anchor: els.add, side: 'top', label: 'Add', items: [
      { header: 'Flow' },
      ...FLOW_CARDS.map((f) => {
        const done = SINGLETONS.has(f.kind) && placed.has(f.kind);
        return { label: f.label, hint: done ? '1 placed' : '', disabled: done, onSelect: () => spawnFlow(f.kind) };
      }),
      { sep: true },
      { label: 'Agent…', onSelect: () => act('openLibrary', 'agents') },
      { label: 'Script…', onSelect: () => act('openLibrary', 'scripts') },
      { sep: true },
      { label: 'New agent…', onSelect: () => act('newAgent') },
      { label: 'New script…', onSelect: () => act('newScript') },
    ] });
  });

  const carries = (ev) => Boolean(ev.dataTransfer && [...(ev.dataTransfer.types || [])].includes(DND_TYPE));
  on(els.canvas, 'dragover', (ev) => {
    if (!carries(ev)) return;
    ev.preventDefault();
    try { ev.dataTransfer.dropEffect = 'copy'; } catch {}
    els.canvas.classList.add('is-drop');
  });
  on(els.canvas, 'dragleave', (ev) => { if (!ev.relatedTarget || !els.canvas.contains(ev.relatedTarget)) els.canvas.classList.remove('is-drop'); });
  on(els.canvas, 'drop', (ev) => {
    els.canvas.classList.remove('is-drop');
    if (!carries(ev)) return;
    ev.preventDefault();
    let payload = null;
    try { payload = JSON.parse(ev.dataTransfer.getData(DND_TYPE)); } catch { payload = null; }
    const entry = toSpawnEntry(payload);
    if (!entry) return;
    if (entry.key && !Object.hasOwn(entry.kind === 'script' ? composer.getScripts() : composer.getAgents(), entry.key)) return;
    if (entry.kind && SINGLETONS.has(entry.kind)) {
      const there = composer.template().nodes.find((n) => n.kind === entry.kind);
      if (there) { composer.select({ kind: 'node', id: there.id }); composer.view.centerOn(there.id); return; }
    }
    composer.spawnAtClient(entry, ev.clientX, ev.clientY);
  });
  for (const type of ['dragover', 'drop']) {
    on(els.root, type, (ev) => {
      if (ev.defaultPrevented || !carriesFiles(ev.dataTransfer)) return;
      ev.preventDefault();
      if (type === 'dragover') { try { ev.dataTransfer.dropEffect = 'none'; } catch {} }
    });
  }

  let tb = null;
  let tbSig = '';
  let pop = null;
  const nodeOf = (id) => composer.template().nodes.find((n) => n.id === id) || null;
  const wireOf = (id) => composer.template().wires.find((w) => w.id === id) || null;
  const setCfg = (id, label, patch) => composer.commit(label, () => {
    const n = nodeOf(id);
    if (!n) return;
    n.config = { ...(n.config || {}) };
    for (const [k, v] of Object.entries(patch)) { if (v == null) delete n.config[k]; else n.config[k] = v; }
  });
  const btn = (key, text, { pressed = null, disabled = false, title = '', iconName = '', menu = false } = {}) => {
    const b = button(doc, text || null, { size: 'sm', variant: 'quiet', cls: iconName && !text ? 'btn-icon wfv-tbb wfv-tbi' : 'wfv-tbb',
      icon: iconName && icon(iconName), title, label: title, data: { tb: key } });
    if (pressed != null) b.setAttribute('aria-pressed', pressed ? 'true' : 'false');
    if (disabled) b.setAttribute('aria-disabled', 'true');
    if (menu) { b.setAttribute('aria-haspopup', 'menu'); b.setAttribute('aria-expanded', 'false'); b.appendChild(icon('chev')); }
    return b;
  };
  const sep = () => h('span', 'wfv-tb-sep');
  const stepper = (key, label, value, { min, max = Infinity, onChange }) => {
    const wrap = h('span', 'wfv-step');
    wrap.appendChild(h('span', 'k', label));
    const minus = btn(`${key}-`, '', { iconName: 'minus', title: `Fewer ${label.toLowerCase()}` });
    const out = h('output', '', String(value));
    const plus = btn(`${key}+`, '', { iconName: 'plus', title: `More ${label.toLowerCase()}` });
    if (value <= min) minus.setAttribute('aria-disabled', 'true');
    if (value >= max) plus.setAttribute('aria-disabled', 'true');
    minus.addEventListener('click', () => { if (value > min) onChange(value - 1); });
    plus.addEventListener('click', () => { if (value < max) onChange(value + 1); });
    wrap.append(minus, out, plus);
    return wrap;
  };

  function openModelPickerFor(anchor, node, { onPick, refocus }) {
    const { models, defaultEngine } = composer.models();
    const meta = composer.metaOf(node);
    closeMenus();
    openModelColumns({ doc, win: doc.defaultView, anchor, catalog: models, value: columnsValue(node.config), defaultEngine,
      engines: (onLoad) => act('engines', onLoad) ?? null, inheritHint: 'follows the run',
      label: `Model for ${(meta && meta.displayName) || node.key || node.id}`,
      onAddModel: actions && typeof actions.addModel === 'function' ? (e) => act('addModel', e) : null, refocus, onPick });
  }
  const modelPatch = (node, next) => {
    const { models, defaultEngine } = composer.models();
    return nodeModelPatch(next, { catalog: models, effort: node.config.effort || '', defaultEngine, effortsOf: pickEffortsOn });
  };
  function modelMenu(anchor, node) {
    openModelPickerFor(anchor, node, {
      refocus: () => (tb ? tb.querySelector('[data-tb="model"]') : null),
      onPick: (next) => { const n = nodeOf(node.id); if (n) setCfg(n.id, 'model', modelPatch(n, next)); },
    });
  }
  on(els.inspector, 'click', (ev) => {
    const field = ev.target && ev.target.closest ? ev.target.closest('button[data-field="model"]') : null;
    if (!field || field.disabled) return;
    const panel = field.closest('[data-node-id]');
    const node = panel ? nodeOf(panel.dataset.nodeId) : null;
    if (!node || node.kind !== 'agent') return;
    openModelPickerFor(field, node, {
      refocus: () => els.inspector.querySelector('button[data-field="model"]'),
      onPick: (next) => {
        field.value = next ? next.model : '';
        field.dataset.engine = (next && next.engine) || '';
        field.dispatchEvent(new doc.defaultView.Event('change', { bubbles: true }));
      },
    });
  });
  function effortMenu(anchor, node) {
    const { models, defaultEngine } = composer.models();
    const list = pickEfforts(columnsValue(node.config), { catalog: models, defaultEngine, effortsOf: pickEffortsOn });
    toggleMenu({ doc, anchor, label: 'Effort', items: [
      { label: 'default', checked: !node.config.effort, onSelect: () => setCfg(node.id, 'effort', { effort: null }) },
      { sep: true },
      ...list.map((e) => ({ label: e, checked: node.config.effort === e, onSelect: () => setCfg(node.id, 'effort', { effort: e }) })),
    ] });
  }

  function agentTools(node, meta) {
    const { models } = composer.models();
    const lbl = columnsLabel(columnsValue(node.config), models, { modelRole: meta?.modelRole });
    const model = btn('model', '', { menu: true });
    model.setAttribute('aria-haspopup', 'dialog');
    const mark = lbl.engine ? [markTile(doc, { kind: 'harness', key: lbl.engine, size: 'sm', label: engineLabel(lbl.engine) })] : [];
    model.prepend(h('span', 'k', 'Model'), ...mark, doc.createTextNode(` ${lbl.text}`));
    model.addEventListener('click', () => modelMenu(model, node));
    const effort = btn('effort', '', { menu: true });
    effort.prepend(h('span', 'k', 'Effort'), doc.createTextNode(` ${node.config.effort || 'default'}`));
    effort.addEventListener('click', () => effortMenu(effort, node));
    const kids = [model, effort, sep()];
    if (meta && meta.fanOut) {
      const b = btn('fanOut', 'Research fan-out', { pressed: node.config.fanOut === true });
      b.addEventListener('click', () => setCfg(node.id, 'fanOut', { fanOut: node.config.fanOut === true ? null : true }));
      kids.push(b);
    }
    if (meta && meta.asksQuestions) {
      const locked = Boolean(meta.questionsLocked);
      const dflt = Boolean(meta.questionsDefault);
      const on = locked ? dflt : (typeof node.config.askQuestions === 'boolean' ? node.config.askQuestions : dflt);
      const b = btn('askQuestions', 'Ask questions', { pressed: on, disabled: locked,
        title: locked ? (dflt ? 'Always on for this agent' : 'Always off for this agent') : '' });
      if (!locked) b.addEventListener('click', () => setCfg(node.id, 'askQuestions', { askQuestions: !on === dflt ? null : !on }));
      kids.push(b);
    }
    const aw = btn('awaitAll', 'Await all inputs', { pressed: node.config.awaitAll === true });
    aw.addEventListener('click', () => setCfg(node.id, 'awaitAll', { awaitAll: node.config.awaitAll === true ? null : true }));
    kids.push(aw);
    if (flagOn('sessionGroups', doc)) kids.push(sessionButton(node));
    return kids;
  }

  const labelOfId = (id) => { const n = nodeOf(id); const m = n && composer.metaOf(n); return (m && m.displayName) || (n && (n.key || n.id)) || id; };
  const memberSid = (node) => { const sid = node && node.kind === 'agent' ? sessionIdOf(node) : null; return sid && SESSION_ID_RE.test(sid) ? sid : null; };
  const stepsText = (n) => `${n} step${n === 1 ? '' : 's'}`;
  function sessionButton(node) {
    const spec = memberSid(node) ? composer.sessions.byId(memberSid(node)) : null;
    const b = btn('session', spec ? `Session ${spec.members.indexOf(node.id) + 1} of ${spec.members.length}` : 'One session', { menu: true });
    b.dataset.flag = 'sessionGroups';
    b.addEventListener('click', () => sessionMenu(b, node.id));
    return b;
  }
  function sessionMenu(anchor, nodeId) {
    const node = nodeOf(nodeId);
    if (!node) return;
    const sid = memberSid(node);
    const spec = sid ? composer.sessions.byId(sid) : null;
    if (spec) {
      toggleMenu({ doc, anchor, label: 'One session', items: [
        { header: `${spec.settings.label} · ${spec.members.map(labelOfId).join(', ')}` },
        { label: 'Select session', onSelect: () => composer.select({ kind: 'session', id: sid }) },
        { label: 'Leave session', onSelect: () => composer.sessions.leave(nodeId) },
        { label: 'Ungroup', onSelect: () => composer.sessions.ungroup(sid) },
      ] });
      return;
    }
    const cands = sessionCandidates(composer.template(), (x) => composer.view.ports(x), { nodeId, labelOf: labelOfId });
    toggleMenu({ doc, anchor, label: 'One session', items: [
      { header: 'Run in one session with' },
      ...(cands.length
        ? cands.map((c) => ({ label: labelOfId(c.nodeId), hint: c.ok ? c.side : c.reason, disabled: !c.ok,
          onSelect: () => composer.sessions.join(nodeId, c.nodeId) }))
        : [{ label: 'No step is wired next to this one', disabled: true }]),
    ] });
  }
  composer.hooks.onSessionMenu = (nodeId) => {
    const b = tb && tb.querySelector('[data-tb="session"]');
    if (b) sessionMenu(b, nodeId);
  };
  const splitOn = (sid) => (composer.report().errors || []).some((e) => e.code === 'V27' && e.sessionId === sid);
  function sessionTools(spec) {
    const { sid, settings } = spec;
    const kids = [h('span', 'k', `${settings.label} · ${stepsText(spec.members.length)}`), sep()];
    const on = flagOn('sessionGroups', doc);
    const live = on && sessionSupport('claude', { verified: composer.sessionVerified() }).subagents;
    const isShared = settings.mode === 'shared';
    const how = btn('sessMode', '', { menu: true });
    how.prepend(h('span', 'k', 'How'), doc.createTextNode(` ${isShared ? 'One conversation' : live ? 'Sub-agents' : 'Separate sessions'}`));
    how.addEventListener('click', () => {
      const toSub = () => composer.sessions.setSetting(sid, 'mode', 'subagents');
      toggleMenu({ doc, anchor: how, label: 'How it runs', items: [
        live ? { label: 'Sub-agents', checked: !isShared, onSelect: toSub }
          : { label: 'Separate sessions', hint: on ? 'sub-agents not available yet' : 'off in Settings › Labs', checked: !isShared, onSelect: toSub },
        { label: 'One conversation', checked: isShared, disabled: !SESSION_SHARED_SELECTABLE,
          ...(SESSION_SHARED_SELECTABLE ? {} : { hint: 'not available yet' }), onSelect: () => composer.sessions.setSetting(sid, 'mode', 'shared') },
      ] });
    });
    const { models, efforts } = composer.models();
    const hm = settings.hostModel ? models.find((x) => x.id === settings.hostModel) : null;
    const host = btn('sessModel', '', { menu: true });
    host.prepend(h('span', 'k', 'Main agent'), doc.createTextNode(` ${settings.hostModel ? ((hm && hm.label) || settings.hostModel) : 'inherit'}`));
    host.addEventListener('click', () => {
      const offered = models.filter((m) => m && (!m.hidden || m.id === settings.hostModel));
      const items = [{ label: 'inherit', checked: !settings.hostModel, onSelect: () => composer.sessions.setSetting(sid, 'hostModel', '') }];
      for (const g of modelGroups(offered)) {
        items.push({ sep: true });
        if (g.label) items.push({ header: g.label });
        for (const m of g.models) items.push({ label: m.label || m.id, checked: settings.hostModel === m.id, onSelect: () => composer.sessions.setSetting(sid, 'hostModel', m.id) });
      }
      toggleMenu({ doc, anchor: host, label: 'Main agent model', items });
    });
    const eff = btn('sessEffort', '', { menu: true });
    eff.prepend(h('span', 'k', 'Effort'), doc.createTextNode(` ${settings.hostEffort || 'default'}`));
    eff.addEventListener('click', () => toggleMenu({ doc, anchor: eff, label: 'Main agent effort', items: [
      { label: 'default', checked: !settings.hostEffort, onSelect: () => composer.sessions.setSetting(sid, 'hostEffort', '') },
      { sep: true },
      ...(hm && Array.isArray(hm.efforts) && hm.efforts.length ? hm.efforts : efforts).map((e) => ({ label: e, checked: settings.hostEffort === e, onSelect: () => composer.sessions.setSetting(sid, 'hostEffort', e) })),
    ] }));
    kids.push(how, host, eff, sep());
    if (splitOn(sid)) {
      const split = btn('sessSplit', 'Split');
      split.title = 'Keep the longest run of consecutive steps';
      split.addEventListener('click', () => composer.sessions.split(sid));
      kids.push(split);
    }
    const ungroup = btn('sessUngroup', 'Ungroup');
    ungroup.addEventListener('click', () => composer.sessions.ungroup(sid));
    const more = btn('more', '', { iconName: 'more', title: 'More' });
    more.setAttribute('aria-expanded', 'false');
    more.addEventListener('click', () => openPopover(more));
    kids.push(ungroup, more);
    return kids;
  }

  function flowTools(node) {
    const kids = [];
    if (node.kind === 'and' || node.kind === 'or' || node.kind === 'combine') {
      const n = Number.isInteger(node.config.arity) ? node.config.arity : 2;
      kids.push(stepper('arity', 'Input count', n, { min: 2, max: 8, onChange: (v) => setCfg(node.id, 'arity', { arity: v }) }));
      if (node.kind === 'or') {
        const t = resolveOrOutType(composer.template(), (x) => composer.view.ports(x), node.id, new Set());
        kids.push(h('span', 'wfv-tb-mono', t ? `forwards: ${t}` : 'unresolved'));
      }
      kids.push(sep());
    } else if (node.kind === 'task') {
      const b = btn('planStoreSeed', 'Seed plans', { pressed: node.config.planStoreSeed === true, title: 'treat an attached plan as the run’s plan' });
      b.addEventListener('click', () => setCfg(node.id, 'planStoreSeed', { planStoreSeed: node.config.planStoreSeed === true ? null : true }));
      kids.push(b, sep());
    }
    return kids;
  }

  function wireTools(wire) {
    const loop = composer.view.isLoopWire(wire.id);
    const kids = [h('span', 'k', loop ? 'Loop wire' : 'Wire'), h('span', 'wfv-tb-mono', `${wire.from.port} → ${wire.to.port}`)];
    if (loop) {
      const n = Number.isInteger(wire.config && wire.config.maxCycles) ? wire.config.maxCycles : DEFAULT_MAX_CYCLES;
      kids.push(sep(), stepper('cycles', 'Max cycles', n, { min: 1, max: LIMITS.maxCycles, onChange: (v) => composer.commit('maxCycles', () => {
        const w = wireOf(wire.id);
        if (w) w.config = { ...(w.config || {}), maxCycles: v };
      }) }));
    }
    const del = btn('delete', 'Delete wire', { iconName: 'trash' });
    del.addEventListener('click', () => composer.deleteSelection());
    kids.push(sep(), del);
    return kids;
  }

  function closePopover() {
    if (!pop) return;
    pop.remove();
    pop = null;
    const trigger = tb && tb.querySelector('[data-tb="more"], [data-tb="params"]');
    if (trigger) trigger.setAttribute('aria-expanded', 'false');
  }
  function openPopover(anchorBtn) {
    if (pop) { closePopover(); return; }
    pop = h('div', 'wfv-pop');
    pop.setAttribute('role', 'dialog');
    pop.setAttribute('aria-label', 'Settings');
    pop.appendChild(els.inspector);
    els.overlay.appendChild(pop);
    anchorBtn.setAttribute('aria-expanded', 'true');
    placePopover();
    const first = pop.querySelector('input, select, textarea, button');
    if (first) first.focus();
  }
  function placePopover() {
    if (!pop || !tb) return;
    const W = els.stage ? els.stage.clientWidth : 0;
    const H = els.stage ? els.stage.clientHeight : 0;
    const left = Math.max(8, Math.min((parseFloat(tb.style.left) || 0) + (tb.offsetWidth || 0) - 300, Math.max(8, W - 308)));
    pop.style.left = `${left}px`;
    const tbTop = parseFloat(tb.style.top) || 0;
    let y = tbTop + (tb.offsetHeight || 28) + 6;
    if (H) {
      const top = 60;
      const bottom = H - 80;
      pop.style.maxHeight = `${Math.max(160, Math.min(520, bottom - top))}px`;
      const ph = pop.offsetHeight || 0;
      const below = bottom - y;
      const above = tbTop - 6 - top;
      if (ph > below) {
        if (ph <= above) y = tbTop - 6 - ph;
        else {
          const up = above > below;
          const fit = up ? above : below;
          pop.style.maxHeight = `${fit}px`;
          y = up ? Math.max(top, tbTop - 6 - fit) : Math.max(top, Math.min(y, bottom - fit));
        }
      }
    }
    pop.style.top = `${y}px`;
  }
  on(els.overlay, 'keydown', (ev) => {
    if (ev.key === 'Escape' && ev.target && ev.target.closest && ev.target.closest('.code-editor')) return;
    if (ev.key === 'Escape' && pop) { ev.preventDefault(); ev.stopPropagation(); const trigger = tb && tb.querySelector('[data-tb="more"], [data-tb="params"]'); closePopover(); if (trigger) trigger.focus(); }
  });

  function placeToolbar() {
    if (!tb) return;
    const a = composer.selectionAnchor();
    if (!a) return;
    const W = els.stage ? els.stage.clientWidth : 0;
    const w = tb.offsetWidth || 0;
    tb.style.left = `${Math.max(8, Math.min(a.x - w / 2, Math.max(8, W - w - 8)))}px`;
    tb.style.top = `${a.y + (a.kind === 'wire' ? 16 : 10)}px`;
    placePopover();
  }

  function paintToolbar() {
    const sel = composer.selection();
    const node = sel && sel.kind === 'node' ? nodeOf(sel.id) : null;
    const wire = sel && sel.kind === 'wire' ? wireOf(sel.id) : null;
    const spec = sel && sel.kind === 'session' ? composer.sessions.byId(sel.id) : null;
    if (!node && !wire && !spec) {
      if (tb) { tb.remove(); tb = null; tbSig = ''; }
      closePopover();
      return;
    }
    const own = node && memberSid(node) ? composer.sessions.byId(memberSid(node)) : null;
    const sig = spec ? JSON.stringify([sel, spec.members, spec.settings, splitOn(spec.sid), composer.models().models.length, flagOn('sessionGroups', doc)])
      : JSON.stringify([sel, node ? node.config : wire.config, node && node.key, composer.view.isLoopWire(wire ? wire.id : ''),
        own ? own.members : null, node && node.kind === 'agent' ? flagOn('sessionGroups', doc) : null]);
    if (tb && sig === tbSig) { placeToolbar(); return; }
    const keepPop = Boolean(pop) && tbSig && JSON.parse(tbSig)[0].id === sel.id;
    tbSig = sig;
    const next = h('div', 'wfv-tb');
    next.setAttribute('role', 'toolbar');
    next.setAttribute('aria-label', spec ? 'Session settings' : node ? 'Node settings' : 'Wire settings');
    let kids;
    if (spec) kids = sessionTools(spec);
    else if (wire) kids = wireTools(wire);
    else {
      const meta = composer.metaOf(node);
      kids = node.kind === 'agent' ? agentTools(node, meta)
        : node.kind === 'script' ? [h('span', 'wfv-tb-mono', (meta && meta.runtime) || 'script'), (() => {
          const p = btn('params', 'Params', { menu: false });
          p.addEventListener('click', () => openPopover(p));
          return p;
        })(), sep()]
          : flowTools(node);
      const del = btn('delete', 'Delete', { iconName: 'trash' });
      del.addEventListener('click', () => composer.deleteSelection());
      kids.push(del);
      if (node.kind === 'agent') {
        const more = btn('more', '', { iconName: 'more', title: 'More' });
        more.setAttribute('aria-expanded', 'false');
        more.addEventListener('click', () => openPopover(more));
        kids.push(more);
      }
    }
    next.append(...kids);
    const had = tb && tb.contains(doc.activeElement) ? (doc.activeElement.dataset.tb || '') : null;
    if (tb) tb.replaceWith(next); else els.overlay.appendChild(next);
    tb = next;
    if (had !== null) {
      const same = had ? [...next.querySelectorAll('[data-tb]')].find((b) => b.dataset.tb === had) : null;
      const to = same || (node ? composer.view.nodeEl(node.id) : next.querySelector('[data-tb]'));
      if (to) to.focus({ preventScroll: true });
    }
    if (!keepPop) closePopover();
    else { const m = tb.querySelector('[data-tb="more"], [data-tb="params"]'); if (m) m.setAttribute('aria-expanded', 'true'); }
    placeToolbar();
  }

  composer.hooks.onSelect = () => { closeMenus(); paintToolbar(); };
  composer.hooks.onRender = () => { paintToolbar(); act('afterRender'); };
  composer.hooks.onTransform = () => placeToolbar();
  composer.hooks.onValidate = () => paintToolbar();
  composer.hooks.onZoom = (z) => paintZoom(z);
  paintZoom(composer.view.getTransform().z);

  return {
    paintToolbar,
    paintLibToggle,
    closePopovers() { closeMenus(); closePopover(); },
    destroy() {
      closeMenus();
      closePopover();
      for (const off of offs.splice(0)) off();
      if (tb) tb.remove();
    },
  };
}
