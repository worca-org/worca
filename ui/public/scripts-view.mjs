import { h } from './script-forms.mjs';
import { copyFromButton } from './copy-button.mjs';
import {
  renderRuntimeStep, renderWorkspace, renderInterfacePanel, renderEditorPanel, renderTile, collectScriptDraft, EDITOR_LANGUAGE,
  originLabel, commandText, joinCommand, shellMode, advSummary,
} from './script-wizard.mjs';
import { renderBench, createBenchController } from './script-bench-view.mjs';
import {
  keyFromName, inferInterface, mergeInterface, savedRows, cycleValue, PORT_TYPES, WHEN_CYCLE, INPUT_MODES, CHIP_PARAM_TYPES,
} from '../../src/shared/graph/script-infer.mjs';
import { SCRIPT_COLORS, SCRIPT_KEY_RE, RESERVED_SCRIPT_KEYS } from '../../src/shared/graph/script-meta.mjs';
import { button } from './dom.mjs';
import { iconSvgOf } from '../../src/shared/graph/script-icons.mjs';
import { splitMessage } from './feedback.mjs';
import { bareReason } from './action-errors.mjs';
import { dialogOpen } from './modal-guard.mjs';
import { pendingSaves } from './pending-saves.mjs';
import {
  SCRIPT_TEMPLATES, SCRIPT_WIN32_TEMPLATE, SHELL_COMMAND_TEMPLATE, SCRIPT_EXAMPLES, RUNTIME_DEFAULTS, blankScriptMeta,
} from '../../src/shared/graph/script-templates.mjs';
import { plural } from '../../src/shared/text.mjs';

export { SCRIPT_TEMPLATES, SCRIPT_WIN32_TEMPLATE, SHELL_COMMAND_TEMPLATE, blankScriptMeta };
export { collectScriptDraft, EDITOR_LANGUAGE, originLabel, SCRIPT_COLORS };

export const SCRIPT_RUNTIME_IDS = ['node', 'shell', 'python'];
export const RESERVED_PARAM = 'new';

export function scriptRoute(key = '') {
  return key ? `scripts/${key}` : 'scripts';
}

export function newScriptRoute(runtime = '') {
  return runtime ? `scripts/new/${runtime}` : 'scripts/new';
}

export function parseScriptsParam(param = '') {
  const s = String(param || '');
  if (!s) return { mode: 'list' };
  const i = s.indexOf('/');
  const key = i === -1 ? s : s.slice(0, i);
  const rest = i === -1 ? '' : s.slice(i + 1);
  if (key === RESERVED_PARAM) {
    const rt = rest.split('/')[0];
    return SCRIPT_RUNTIME_IDS.includes(rt) ? { mode: 'new', step: 2, runtime: rt } : { mode: 'new', step: 1 };
  }
  return { mode: 'detail', key };
}

export function portLineOf(s) {
  return s && s.ports === 'config' ? 'ports per card' : String((s && s.portSummary) || '');
}

function caseDotState(caseCount, states) {
  if (!states || states.size === 0) return 'none';
  const seen = [...states.values()];
  if (seen.includes('fail')) return 'fail';
  if (seen.length >= caseCount && seen.every((v) => v === 'pass')) return 'pass';
  return 'ran';
}

// Why: A plugin writes the name and description: set as HTML, they could run script in this page.
export function buildScriptCard(s, { doc = globalThis.document, runtimes = {}, caseState = new Map() } = {}) {
  const card = h(doc, 'section', 'card script-card');
  card.dataset.scriptKey = s.key || '';
  const main = h(doc, 'div', 'script-card-main');
  const head = h(doc, 'div', 'script-card-head');
  head.appendChild(h(doc, 'b', 'script-name', s.displayName || s.key || ''));
  head.appendChild(h(doc, 'span', 'badge script-origin', originLabel(s.origin)));
  head.appendChild(h(doc, 'span', 'chip script-runtime mono', s.runtime || ''));
  const probe = runtimes && runtimes[s.runtime];
  if (s.runtime === 'python' && probe && probe.ok === false) head.appendChild(h(doc, 'span', 'chip script-warn', 'python not found'));
  main.appendChild(head);
  if (s.description) main.appendChild(h(doc, 'small', 'script-desc', s.description));
  const meta = h(doc, 'div', 'script-meta');
  meta.appendChild(h(doc, 'span', 'script-ports', portLineOf(s)));
  const cases = Number(s.caseCount) || 0;
  if (cases > 0) {
    meta.appendChild(h(doc, 'span', 'chip script-cases', plural(cases, 'case')));
    const dot = h(doc, 'i', 'script-dot');
    dot.dataset.state = caseDotState(cases, caseState.get(s.key));
    meta.appendChild(dot);
  }
  main.appendChild(meta);
  card.appendChild(main);
  const actions = h(doc, 'div', 'script-actions');
  actions.append(button(doc, 'Open', { size: 'sm', cls: 'script-open' }), button(doc, 'Duplicate', { size: 'sm', cls: 'script-duplicate' }));
  if (s.origin === 'user') actions.appendChild(button(doc, 'Delete', { size: 'sm', variant: 'danger', cls: 'script-delete' }));
  card.appendChild(actions);
  return card;
}

export function renderScriptsList(list, { doc = globalThis.document, query = '', runtimes = {}, caseState = new Map() } = {}) {
  const pane = h(doc, 'div', 'scripts-pane');
  const bar = h(doc, 'div', 'topbar');
  const tools = h(doc, 'div', 'scripts-tools');
  const filter = doc.createElement('input');
  filter.type = 'search'; filter.className = 'input script-filter'; filter.value = query;
  filter.placeholder = 'Filter scripts'; filter.setAttribute('aria-label', 'Filter scripts');
  const add = h(doc, 'button', 'btn btn-primary btn-sm script-new', 'New script');
  add.type = 'button';
  tools.append(filter, add);
  bar.append(tools);
  pane.appendChild(bar);
  const rows = h(doc, 'div', 'run-list scripts-list');
  const all = Array.isArray(list) ? list : [];
  const q = String(query || '').trim().toLowerCase();
  const hit = (s) => !q || [s.key, s.displayName, s.runtime, originLabel(s.origin)]
    .some((v) => String(v || '').toLowerCase().includes(q));
  const shown = all.filter(hit);
  if (!shown.length) rows.appendChild(h(doc, 'div', 'scripts-empty', q ? `No scripts match “${query}”.` : 'No scripts.'));
  else for (const s of shown) rows.appendChild(buildScriptCard(s, { doc, runtimes, caseState }));
  pane.appendChild(rows);
  return pane;
}

const PAYLOAD_KEYS = ['source', 'sourceWin32', 'sourcePath', 'sourceTruncated', 'cases', 'userCases', 'casesWritable'];
const lf = (s) => (typeof s === 'string' ? s.replace(/\r\n|\r/g, '\n') : '');

export function scriptPayload(data) {
  const d = data && typeof data === 'object' ? data : {};
  const nested = !!d.meta && typeof d.meta === 'object';
  const meta = nested ? d.meta : Object.fromEntries(Object.entries(d).filter(([k]) => !PAYLOAD_KEYS.includes(k)));
  return {
    meta,
    source: lf(d.source),
    sourceWin32: lf(d.sourceWin32),
    sourcePath: d.sourcePath || null,
    sourceTruncated: d.sourceTruncated === true,
    cases: Array.isArray(d.cases) ? d.cases : [],
    userCases: Array.isArray(d.userCases) ? d.userCases : [],
    casesWritable: d.casesWritable !== false,
  };
}

export function nextCopyKey(key, list) {
  // Why: The store refuses a key that differs only in case: an exact match here answers 409 every time.
  const taken = new Set((list || []).map((s) => String((s && s.key) || '').toLowerCase()));
  for (let i = 1; ; i += 1) {
    const candidate = i === 1 ? `${key}Copy` : `${key}Copy${i}`;
    if (!taken.has(candidate.toLowerCase())) return candidate;
  }
}

const saves = pendingSaves();

export function createScriptsController({
  host, msgEl = null, api: store, navigate, confirm, highlight, renderMarkdown = async () => {}, modal = null,
  ws = null, doc = globalThis.document, inferDelayMs = 150, notify = null,
} = {}) {
  const win = doc.defaultView || globalThis;
  const api = { ...store, writeCases: (key, cases) => saves.save(key, () => store.writeCases(key, cases)) };
  const st = {
    param: '', mode: 'list', step: 1, runtime: 'node', key: '', query: '',
    list: [], runtimes: null, caseState: new Map(), flash: null,
    data: null, savedMeta: null, root: null, isNew: false, baseline: '', stepDirty: false, srcMode: '', srcTab: 'default',
    rows: null, removed: new Set(), verdict: false, routing: false, advOpen: false, keyTouched: false, pickerInPlace: false,
    bench: null, benchMounting: false, projects: [], inferTimer: null, saving: null, created: '', deleted: '', pendingCases: [],
  };
  let seq = 0;
  let gone = false;
  const say = (textValue, kind) => {
    if (kind && textValue && notify) { notify({ tone: kind, ...splitMessage(textValue) }); textValue = ''; kind = ''; }
    if (!msgEl) return;
    msgEl.textContent = textValue || '';
    msgEl.className = 'form-msg' + (kind ? ` ${kind}` : '');
  };
  const flash = (textValue, kind) => { if (notify) notify({ tone: kind, ...splitMessage(textValue) }); else st.flash = [textValue, kind]; };
  const fail = (r) => say((r && r.data && r.data.error) || `HTTP ${r && r.status}`, 'err');
  const val = (name) => { const n = st.root && st.root.querySelector(`[data-field="${name}"]`); return n ? String(n.value) : ''; };
  const onWorkspace = () => Boolean(st.root && st.root.dataset.step === '2');

  function paintList() {
    const active = doc.activeElement;
    const typing = !!active && host.contains(active) && active.classList && active.classList.contains('script-filter');
    const caret = typing ? active.selectionStart : null;
    host.replaceChildren(renderScriptsList(st.list, { doc, query: st.query, runtimes: st.runtimes || {}, caseState: st.caseState }));
    if (!typing) return;
    const box = host.querySelector('.script-filter');
    if (!box || typeof box.focus !== 'function') return;
    box.focus({ preventScroll: true });
    try { box.setSelectionRange(caret, caret); } catch {}
  }

  function disposeDetail() {
    unmountBench();
    if (st.inferTimer) { win.clearTimeout(st.inferTimer); st.inferTimer = null; }
    if (st.root && Array.isArray(st.root._editors)) for (const e of st.root._editors) e.destroy();
    st.root = null;
  }

  const readOnlyNow = () => !st.isNew && Boolean(st.savedMeta) && st.savedMeta.origin !== 'user';
  const currentKey = () => (st.isNew ? val('meta:key').trim() : st.key);
  const keyOk = () => { const k = currentKey(); return SCRIPT_KEY_RE.test(k) && !RESERVED_SCRIPT_KEYS.includes(k.toLowerCase()); };
  const nameOk = () => val('meta:displayName').trim() !== '';

  function sourceForInference(fromDom) {
    const meta = st.data.meta;
    const box = fromDom && onWorkspace() ? st.root.querySelector('.script-source') : null;
    const mode = box ? box.dataset.srcMode : (st.srcMode || shellMode(meta));
    const command = meta.runtime === 'shell' && mode === 'command';
    if (box) return command ? val('meta:command') : val('script:source');
    return command ? commandText(meta.command) : st.data.source;
  }

  function computeRows(prevRows, fromDom) {
    const meta = st.data.meta;
    if (meta.ports === 'config') return { rows: savedRows(meta), verdict: Boolean(meta.verdict) };
    const inferred = inferInterface(sourceForInference(fromDom), meta.runtime);
    return { rows: mergeInterface({ inferred, saved: st.savedMeta, rows: prevRows, removed: st.removed }), verdict: inferred.verdict };
  }

  function initInterface() {
    const meta = st.data.meta;
    st.removed = new Set();
    st.routing = meta.runtime === 'shell' ? (st.isNew ? true : Boolean(meta.verdict)) : false;
    const { rows, verdict } = computeRows(null, false);
    st.rows = rows;
    st.verdict = verdict || (!st.isNew && meta.runtime !== 'shell' && Boolean(meta.verdict));
  }

  // Why: A repaint loses a default typed here, so it is read first; an unchanged one must keep following the code.
  function syncRowsFromDom() {
    if (!st.root || !st.rows) return;
    for (const r of st.rows.params) {
      const n = st.root.querySelector(`[data-field="iface:param:${r.id}:default"]`);
      if (n && n.value !== String(r.default ?? '')) r.default = n.value;
    }
  }

  function repaintInterface() {
    if (!onWorkspace()) return;
    const old = st.root.querySelector('.wz-iface');
    if (!old) return;
    const meta = st.data.meta;
    const configPorts = meta.ports === 'config';
    old.replaceWith(renderInterfacePanel({
      doc, runtime: meta.runtime, key: currentKey(), rows: st.rows, verdict: st.verdict, routing: st.routing, readOnly: readOnlyNow(),
      configPorts, defaultPorts: configPorts ? meta.defaultPorts : null,
      verdictFilename: (st.savedMeta && st.savedMeta.verdict && st.savedMeta.verdict.filename) || '',
    }));
    const vf = st.root.querySelector('.wz-verdict-file');
    if (vf) { const v = collectScriptDraft(st.root).meta.verdict; vf.textContent = v && v.filename ? v.filename : '—'; }
    syncDirty();
    syncBenchMeta();
  }

  function refreshInterface() {
    if (!onWorkspace() || readOnlyNow() || st.data.meta.ports === 'config') return;
    syncRowsFromDom();
    const { rows, verdict } = computeRows(st.rows, true);
    st.rows = rows;
    st.verdict = verdict;
    repaintInterface();
  }

  function onSourceInput() {
    syncDirty();
    if (st.inferTimer) win.clearTimeout(st.inferTimer);
    st.inferTimer = win.setTimeout(() => { st.inferTimer = null; refreshInterface(); }, inferDelayMs);
  }

  function onChipClick(el) {
    const [kind, id, what] = String(el.dataset.chip).split(':');
    const side = kind === 'in' ? 'inputs' : (kind === 'out' ? 'outputs' : 'params');
    const row = st.rows && (st.rows[side] || []).find((r) => r.id === id);
    if (!row) return;
    syncRowsFromDom();
    if (what === 'type') row.type = cycleValue(kind === 'param' ? CHIP_PARAM_TYPES : PORT_TYPES, row.type);
    else if (what === 'mode') row.mode = cycleValue(INPUT_MODES, row.mode || 'optional');
    else if (what === 'when') row.when = cycleValue(WHEN_CYCLE, row.when || 'always');
    repaintInterface();
  }

  function onRemoveClick(el) {
    const [side, id] = String(el.dataset.remove).split(':');
    if (!st.rows || !st.rows[side]) return;
    syncRowsFromDom();
    st.removed.add(`${side}:${id}`);
    st.rows[side] = st.rows[side].filter((r) => r.id !== id);
    repaintInterface();
  }

  function onRoutingClick() {
    syncRowsFromDom();
    st.routing = !st.routing;
    if (!st.routing && st.rows) {
      for (const id of ['pass', 'fail']) {
        if (!st.rows.outputs.some((r) => r.id === id && r.inCode === false)) continue;
        st.removed.add(`outputs:${id}`);
        st.rows.outputs = st.rows.outputs.filter((r) => r.id !== id);
      }
    }
    repaintInterface();
  }

  function paintRuntimeStep() {
    disposeDetail();
    const root = renderRuntimeStep({ doc, runtimes: st.runtimes || {}, picked: st.runtime });
    st.root = root;
    host.replaceChildren(root);
  }

  function paintDetail({ rebase = false } = {}) {
    disposeDetail();
    const root = renderWorkspace(st.data, {
      doc, runtimes: st.runtimes || {}, readOnly: readOnlyNow(), highlight, isNew: st.isNew,
      srcMode: st.srcMode, srcTab: st.srcTab, rows: st.rows, verdict: st.verdict, routing: st.routing, advOpen: st.advOpen,
      onSourceInput, verdictFilename: (st.savedMeta && st.savedMeta.verdict && st.savedMeta.verdict.filename) || '',
    });
    st.root = root;
    st.srcMode = root.querySelector('.script-source').dataset.srcMode;
    host.replaceChildren(root);
    if (rebase) st.baseline = JSON.stringify(collectScriptDraft(root));
    syncDirty();
    syncSave();
    void mountBench();
  }

  function syncDirty() {
    const mark = st.root && st.root.querySelector('.script-dirty');
    if (mark) mark.hidden = !isDirty();
  }

  function syncSave() {
    const b = st.root && st.root.querySelector('.script-save');
    if (b) b.disabled = !(nameOk() && keyOk());
  }

  function syncTile() {
    if (!onWorkspace()) return;
    const meta = st.data.meta;
    const key = currentKey();
    const tile = st.root.querySelector('.wz-tile');
    if (tile) tile.replaceWith(renderTile({ doc, name: val('meta:displayName'), key, runtime: meta.runtime, color: val('meta:color'), icon: val('meta:icon') }));
    const file = st.root.querySelector('.wz-file');
    const box = st.root.querySelector('.script-source');
    if (file && !(meta.runtime === 'shell' && box && box.dataset.srcMode === 'command')) {
      const ext = { node: '.mjs', python: '.py', shell: '.sh' }[meta.runtime] || '.mjs';
      file.textContent = `${key || 'script'}${box && box.dataset.srcTab === 'win32' ? '.cmd' : ext}`;
    }
  }

  function syncBenchMeta() {
    if (st.bench && onWorkspace() && !readOnlyNow()) st.bench.setMeta(snapshot().meta);
  }

  function isDirty() {
    if (!st.root || st.mode === 'list') return false;
    // Why: Without this the runtime picker counts as clean: leaving it drops the draft without asking.
    if (!onWorkspace()) return st.stepDirty;
    try { return JSON.stringify(collectScriptDraft(st.root)) !== st.baseline; } catch { return false; }
  }

  function unmountBench() {
    if (st.bench) { st.bench.destroy(); st.bench = null; }
    st.benchMounting = false;
    const slot = st.root && st.root.querySelector('.script-test-mount');
    if (slot) slot.replaceChildren();
  }

  async function mountBench() {
    if (st.bench || st.benchMounting || !onWorkspace()) return;
    if (st.isNew && !keyOk()) return;
    st.benchMounting = true;
    try { await mountBenchNow(); } finally { st.benchMounting = false; }
  }

  async function mountBenchNow() {
    if (!st.projects.length) {
      const r = await api.projects();
      st.projects = r.ok && Array.isArray(r.data.projects) ? r.data.projects : [];
    }
    if (st.isNew && !keyOk()) return;
    const slot = st.root && st.root.querySelector('.script-test-mount');
    if (!slot || st.bench) return;
    if (!readOnlyNow()) Object.assign(st.data, { meta: snapshot().meta });
    const tree = renderBench(st.data, { doc, projects: st.projects, caseState: st.caseState, highlight, unsaved: st.isNew });
    slot.replaceChildren(tree);
    st.bench = createBenchController({
      // Why: The bench writes saved test cases into this object: put another one into
      // st.data while it is mounted, and the next case save drops them.
      root: tree, data: st.data, api, doc, ws, confirm, renderMarkdown, highlight, modal,
      onCaseState: (key, caseId, state) => {
        if (!caseId) return;
        if (!st.caseState.has(key)) st.caseState.set(key, new Map());
        if (state === 'none') st.caseState.get(key).delete(caseId);
        else st.caseState.get(key).set(caseId, state);
      },
      getDraft: () => (st.isNew || isDirty() ? collectScriptDraft(st.root) : null),
    });
  }

  function applyRuntime(rt) {
    const prev = onWorkspace() ? snapshot() : st.data;
    const prevRt = prev ? prev.meta.runtime : '';
    const prevDefaults = RUNTIME_DEFAULTS[prevRt] || {};
    const untouched = !prev || prev.source === '' || Object.values(SCRIPT_TEMPLATES).includes(prev.source)
      || (prevRt === 'shell' && prev.meta.file == null && prev.source === '');
    const wasDefaultLook = !prev || (prev.meta.color === prevDefaults.color && prev.meta.icon === iconSvgOf(prevDefaults.icon));
    const base = prev ? { ...prev } : scriptPayload({ meta: blankScriptMeta(rt), source: SCRIPT_TEMPLATES[rt] });
    const d = RUNTIME_DEFAULTS[rt] || RUNTIME_DEFAULTS.node;
    base.meta = {
      ...base.meta, runtime: rt, file: null,
      command: rt === 'shell' ? (commandText(base.meta.command) || SHELL_COMMAND_TEMPLATE) : null,
      ...(wasDefaultLook ? { color: d.color, icon: iconSvgOf(d.icon) } : {}),
    };
    // Why: Only an untouched template may be replaced: a written program would be lost with the old runtime.
    if (untouched) base.source = SCRIPT_TEMPLATES[rt] || '';
    base.sourceWin32 = '';
    st.data = base;
    st.runtime = rt;
    st.srcMode = rt === 'shell' ? 'command' : 'file';
    st.srcTab = 'default';
    initInterface();
    return !prev;
  }

  async function route(param = '') {
    if (gone) return;
    const my = ++seq;
    const before = parseScriptsParam(st.param);
    st.param = String(param || '');
    const parsed = parseScriptsParam(st.param);
    if (!st.flash) say('');
    if (!st.runtimes) {
      const r = await api.runtimes();
      if (my !== seq) return;
      st.runtimes = r.ok ? r.data : {};
    }
    if (parsed.mode === 'detail' && st.mode === 'detail' && st.key === parsed.key && st.root && st.deleted !== st.key) return;
    if (parsed.mode === 'new') {
      const fresh = st.mode !== 'new' || (Boolean(st.created) && before.mode === 'detail');
      st.mode = 'new'; st.isNew = true; st.key = ''; st.pickerInPlace = false;
      if (fresh) {
        disposeDetail();
        st.data = null; st.savedMeta = null; st.keyTouched = false; st.stepDirty = false; st.runtime = 'node'; st.baseline = ''; st.created = ''; st.pendingCases = [];
      }
      if (parsed.step === 1) {
        // Why: The draft lives in the page's fields: without this copy, the runtime picker throws it away.
        if (onWorkspace()) { st.stepDirty = isDirty(); st.data = snapshot(); }
        st.step = 1;
        paintRuntimeStep();
        showFlash();
        return;
      }
      if (onWorkspace() && st.data && st.data.meta.runtime === parsed.runtime) { showFlash(); return; }
      st.step = 2;
      const rebase = !st.data || st.data.meta.runtime !== parsed.runtime ? applyRuntime(parsed.runtime) || !st.stepDirty : false;
      if (st.data && st.data.meta.runtime === parsed.runtime && !st.rows) initInterface();
      paintDetail({ rebase: rebase || !st.baseline });
      showFlash();
      return;
    }
    if (parsed.mode === 'detail') {
      const r = await saves.read(parsed.key, () => (my === seq ? api.read(parsed.key) : null));
      if (my !== seq) return;
      const typed = r.ok && st.isNew && st.created === parsed.key && isDirty() ? unsaved() : null;
      st.mode = 'detail'; st.isNew = false; st.created = ''; st.deleted = ''; st.step = 2; st.pickerInPlace = false;
      st.key = parsed.key; st.srcMode = ''; st.srcTab = 'default'; st.keyTouched = true; st.stepDirty = false;
      if (!r.ok) {
        disposeDetail();
        host.replaceChildren();
        say(r.status === 404 ? `script "${st.key}" not found` : ((r.data && r.data.error) || `HTTP ${r.status}`), 'err');
        return;
      }
      st.data = scriptPayload(r.data);
      st.savedMeta = st.data.meta;
      st.runtime = st.data.meta.runtime || 'node';
      initInterface();
      paintDetail({ rebase: true });
      if (typed) {
        const { meta, source, sourceWin32 } = typed.data;
        Object.assign(st, typed, { data: { ...st.data, source, sourceWin32, meta: { ...st.data.meta, ...meta, key: st.key, origin: st.data.meta.origin } } });
        paintDetail();
      }
      showFlash();
      return;
    }
    const l = await api.list();
    if (my !== seq) return;
    st.mode = 'list';
    disposeDetail();
    if (!l.ok) { st.list = []; fail(l); paintList(); return; }
    st.list = Array.isArray(l.data.scripts) ? l.data.scripts : [];
    paintList();
    showFlash();
  }

  async function openDraft({ meta = {}, source = '', sourceWin32 = null, cases = [] } = {}) {
    const runtime = SCRIPT_RUNTIME_IDS.includes(meta.runtime) ? meta.runtime : 'node';
    await route(`new/${runtime}`);
    if (!st.data || !onWorkspace()) await route(`new/${runtime}`);
    if (!st.data || !onWorkspace()) return;
    st.pendingCases = Array.isArray(cases) ? cases : [];
    st.keyTouched = Boolean(meta.key);
    const command = runtime === 'shell' && meta.command ? meta.command : null;
    st.data = { ...st.data, meta: { ...st.data.meta, ...meta, runtime, file: null, command },
      source: String(source || ''), sourceWin32: sourceWin32 ?? '' };
    st.srcMode = command ? 'command' : 'file';
    st.srcTab = 'default';
    initInterface();
    if (runtime === 'shell') st.routing = Boolean(meta.verdict) || (Array.isArray(meta.outputs) && meta.outputs.some((o) => o && (o.when === 'blocking' || o.when === 'clean')));
    if (st.data.meta.ports !== 'config') {
      const inferred = inferInterface(sourceForInference(false), runtime);
      st.rows = mergeInterface({ inferred, saved: st.data.meta, rows: null, removed: st.removed });
      st.verdict = inferred.verdict || Boolean(st.data.meta.verdict);
    }
    paintDetail();
  }

  function showFlash() { if (st.flash) { say(...st.flash); st.flash = null; } }
  const byKey = (key) => st.list.find((s) => s && s.key === key) || null;

  const showing = (key) => !gone && st.mode === 'detail' && st.key === key && parseScriptsParam(st.param).key === key;

  async function duplicate(key) {
    const asked = showing(key);
    let list = st.list;
    if (st.mode !== 'list') { const l = await api.list(); list = l.ok && Array.isArray(l.data.scripts) ? l.data.scripts : []; }
    const r = await api.duplicate(key, nextCopyKey(key, list));
    if (!r.ok) { fail(r); return; }
    flash(`Duplicated as "${r.data.meta.key}".`, 'ok');
    if (st.mode === 'list') { await route(st.param); return; }
    if (asked && showing(key)) await leaveDetail(scriptRoute(r.data.meta.key));
  }

  async function remove(key) {
    const s = byKey(key) || (st.mode !== 'list' && st.data ? st.data.meta : null);
    const okToGo = await confirm({ title: 'Delete script', message: `Delete “${(s && s.displayName) || key}”?`, confirmLabel: 'Delete', danger: true });
    if (!okToGo) return;
    const r = await api.remove(key);
    if (!r.ok) {
      if (r.status === 409) {
        const why = (r.data && r.data.error) || 'This script is in use.';
        if (notify) notify({ tone: 'err', title: 'Cannot delete script', detail: why, key: `script-del-${key}` });
        else await confirm({ title: 'Cannot delete script', message: why, confirmLabel: 'Close', cancelLabel: 'Close' });
        return;
      }
      fail(r);
      return;
    }
    flash(`Deleted "${key}".`, 'ok');
    st.deleted = key;
    if (st.mode === 'list') { await route(st.param); return; }
    if (showing(key)) navigate(scriptRoute());
  }

  async function save() {
    if (st.saving === st.root || !onWorkspace() || readOnlyNow()) return;
    if (!(nameOk() && keyOk())) { syncSave(); return; }
    const root = st.root;
    const draft = collectScriptDraft(root);
    const target = !st.isNew ? st.key : st.created === draft.meta.key ? st.created : '';
    const cases = st.isNew ? st.pendingCases || [] : null;
    const here = () => st.root === root;
    st.saving = root;
    let r;
    try { r = await saves.save(target || draft.meta.key, () => (target ? api.update(target, draft) : api.create(draft))); } finally { if (st.saving === root) st.saving = null; }
    const key = target || (r.ok && r.data.meta && r.data.meta.key) || draft.meta.key;
    const notSaved = (a, was) => `${a.status === 0 ? 'may not be' : `${was} not`} saved: ${bareReason((a.data && a.data.error) || `HTTP ${a.status}`)}.`;
    if (!r.ok) {
      if (here()) fail(r); else flash(`"${key}" ${notSaved(r, 'was')}`, 'err');
      return;
    }
    if (cases) {
      if (here()) {
        st.baseline = JSON.stringify(draft);
        st.created = key;
      }
      flash(`Saved "${key}".`, 'ok');
      if (cases.length) {
        const c = await api.writeCases(key, cases);
        if (!c.ok) flash(`Saved "${key}". Its test cases ${notSaved(c, 'were')}`, 'warn');
        if (here()) st.pendingCases = [];
      }
      if (!here()) return;
      if (parseScriptsParam(st.param).mode === 'new') navigate(scriptRoute(key));
      // Why: Its page was read before this Save: without a new read it shows the old text and saves it back.
      else if (target) await route(st.param);
      return;
    }
    if (!here()) { flash(`Saved "${key}".`, 'ok'); return; }
    const warnings = Array.isArray(r.data.warnings) ? r.data.warnings : [];
    st.baseline = JSON.stringify(draft);
    // Why: With the old saved file kept here, the next edit brings back ports that this Save removed.
    st.savedMeta = { ...st.savedMeta, ...draft.meta };
    st.removed = new Set();
    syncDirty();
    Object.assign(st.data, { meta: snapshot().meta });
    syncBenchMeta();
    say(warnings.length ? `Saved "${key}". ${warnings.join(' ')}` : `Saved "${key}".`, warnings.length ? 'warn' : 'ok');
  }

  async function leaveDetail(hash) {
    if (isDirty()) {
      await new Promise((r) => setTimeout(r, 0));
      const okToGo = await confirm({ title: 'Discard changes', message: 'This script has unsaved changes. Leave the page and discard them?', confirmLabel: 'Discard', danger: true });
      if (!okToGo) return;
    }
    navigate(hash);
  }

  function snapshot() {
    const draft = collectScriptDraft(st.root);
    const meta = { ...st.data.meta, ...draft.meta, command: joinCommand(val('meta:command'), val('meta:commandExtra')) };
    return { ...st.data, meta, source: val('script:source'), sourceWin32: val('script:sourceWin32') };
  }

  function unsaved() {
    syncRowsFromDom();
    const { rows, removed, verdict, routing, srcMode, srcTab } = st;
    return { data: onWorkspace() ? snapshot() : st.data, rows, removed, verdict, routing, srcMode, srcTab };
  }

  function switchSource(next) {
    if (!onWorkspace()) return;
    const snap = snapshot();
    if (next.mode === 'file' && !snap.source) snap.source = SCRIPT_TEMPLATES[snap.meta.runtime] || '';
    if (next.tab === 'win32' && !snap.sourceWin32) snap.sourceWin32 = SCRIPT_WIN32_TEMPLATE;
    // Why: The test bench stores its cases in this object: with a new one here, a later save drops cases.
    Object.assign(st.data, snap);
    if (next.mode) st.srcMode = next.mode;
    if (next.tab) st.srcTab = next.tab;
    syncRowsFromDom();
    repaintEditor();
    // Why: The program on screen changed: without a new read, Save stores the ports of the other one.
    refreshInterface();
  }

  function repaintEditor() {
    const old = st.root.querySelector('.script-source');
    if (!old) return;
    const editors = st.root._editors;
    for (const e of editors) e.destroy();
    editors.length = 0;
    old.replaceWith(renderEditorPanel(doc, st.data, {
      readOnly: readOnlyNow(), highlight, srcMode: st.srcMode || shellMode(st.data.meta), srcTab: st.srcTab, editors, onSourceInput, key: currentKey(),
    }));
    st.srcMode = st.root.querySelector('.script-source').dataset.srcMode;
    syncDirty();
  }

  async function loadExample() {
    if (!onWorkspace() || readOnlyNow()) return;
    const ex = SCRIPT_EXAMPLES[st.data.meta.runtime];
    if (!ex) return;
    const root = st.root;
    if (isDirty()) {
      await new Promise((r) => setTimeout(r, 0));
      const okToGo = await confirm({ title: 'Load example', message: `Replace the program and the identity with “${ex.name}”?`, confirmLabel: 'Load', danger: false });
      if (!okToGo || st.root !== root) return;
    }
    const snap = snapshot();
    snap.meta = {
      ...snap.meta, displayName: ex.name, description: ex.description, color: ex.color, icon: iconSvgOf(ex.icon),
      key: st.isNew && !st.keyTouched ? keyFromName(ex.name) : snap.meta.key,
      command: snap.meta.runtime === 'shell' ? null : snap.meta.command,
    };
    snap.source = ex.source;
    snap.sourceWin32 = '';
    st.data = snap;
    if (snap.meta.runtime === 'shell') st.srcMode = 'file';
    initInterface();
    paintDetail();
  }

  function openPickerInPlace() {
    st.data = snapshot();
    st.stepDirty = isDirty();
    st.pickerInPlace = true;
    paintRuntimeStep();
  }

  function closePickerInPlace(apply) {
    st.pickerInPlace = false;
    if (apply) applyRuntime(st.runtime);
    else if (!st.rows) initInterface();
    paintDetail();
  }

  async function copyPath(btn) {
    const path = st.root.querySelector('.script-path');
    if (!path || !path.textContent) return;
    if (!(await copyFromButton(btn, path.textContent))) say('Copy failed. Select the path and copy it.', 'err');
  }

  function onClick(e) {
    const t = e.target;
    const hit = (cls) => (t.closest ? t.closest(`.${cls}`) : null);
    const attr = (name) => (t.closest ? t.closest(`[${name}]`) : null);
    if (hit('script-new')) { navigate(newScriptRoute()); return; }
    if (st.mode === 'list') {
      const card = hit('script-card');
      const key = card ? card.dataset.scriptKey : '';
      if (!key) return;
      if (hit('script-open')) { navigate(scriptRoute(key)); return; }
      if (hit('script-duplicate')) { void duplicate(key); return; }
      if (hit('script-delete')) { void remove(key); }
      return;
    }
    if (t.closest && t.closest('.script-test-mount')) return;
    const rt = attr('data-runtime');
    if (rt && rt.classList.contains('rt') && !rt.disabled) { st.runtime = rt.dataset.runtime; paintRuntimeStep(); return; }
    if (hit('wz-continue')) {
      if (st.pickerInPlace) { closePickerInPlace(true); return; }
      navigate(newScriptRoute(st.runtime));
      return;
    }
    if (hit('wz-cancel')) {
      if (st.pickerInPlace) { closePickerInPlace(false); return; }
      void leaveDetail(scriptRoute());
      return;
    }
    if (hit('script-back')) { void leaveDetail(scriptRoute()); return; }
    if (hit('script-save')) { void save(); return; }
    if (hit('script-copy')) { void copyPath(hit('script-copy')); return; }
    if (hit('script-duplicate')) { void duplicate(st.key); return; }
    if (hit('script-delete')) { void remove(st.key); return; }
    const pill = attr('data-step');
    if (pill && pill.classList.contains('wz-step-pill') && pill.dataset.step === '1' && !pill.disabled) {
      if (st.isNew) { st.stepDirty = isDirty(); navigate(newScriptRoute()); } else openPickerInPlace();
      return;
    }
    if (hit('wz-example')) { void loadExample(); return; }
    if (hit('wz-adv-toggle')) {
      st.advOpen = !st.advOpen;
      const body = st.root.querySelector('.wz-adv-body');
      if (body) body.hidden = !st.advOpen;
      hit('wz-adv-toggle').setAttribute('aria-expanded', st.advOpen ? 'true' : 'false');
      const chev = st.root.querySelector('.wz-adv-toggle .chev');
      if (chev) chev.classList.toggle('open', st.advOpen);
      return;
    }
    if (readOnlyNow()) return;
    const sw = attr('data-swatch');
    if (sw) {
      st.root.querySelector('[data-field="meta:color"]').value = sw.dataset.swatch;
      for (const b of st.root.querySelectorAll('.sw')) { const on = b === sw; b.classList.toggle('sel', on); b.setAttribute('aria-pressed', on ? 'true' : 'false'); }
      syncTile(); syncDirty();
      return;
    }
    const ico = attr('data-icon');
    if (ico && ico.classList.contains('ico')) {
      st.root.querySelector('[data-field="meta:icon"]').value = iconSvgOf(ico.dataset.icon);
      for (const b of st.root.querySelectorAll('.ico')) { const on = b === ico; b.classList.toggle('sel', on); b.setAttribute('aria-pressed', on ? 'true' : 'false'); }
      syncTile(); syncDirty();
      return;
    }
    const chipEl = attr('data-chip');
    if (chipEl && !chipEl.disabled) { onChipClick(chipEl); return; }
    const rm = attr('data-remove');
    if (rm) { onRemoveClick(rm); return; }
    if (attr('data-routing')) { onRoutingClick(); return; }
    const mode = attr('data-src-mode');
    if (mode && mode.tagName === 'BUTTON') { switchSource({ mode: mode.dataset.srcMode }); return; }
    const plat = attr('data-src-tab');
    if (plat && plat.tagName === 'BUTTON') switchSource({ tab: plat.dataset.srcTab });
  }

  function onInput(e) {
    if (st.mode === 'list') {
      if (!e.target.classList || !e.target.classList.contains('script-filter')) return;
      st.query = e.target.value;
      paintList();
      return;
    }
    if (!onWorkspace() || (e.target.closest && e.target.closest('.script-test-mount'))) return;
    const name = e.target.dataset && e.target.dataset.field;
    if (name === 'meta:displayName') {
      if (st.isNew && !st.keyTouched) { const k = st.root.querySelector('[data-field="meta:key"]'); if (k) k.value = keyFromName(e.target.value); }
      identityChanged();
      return;
    }
    if (name === 'meta:key') { st.keyTouched = true; identityChanged(); return; }
    if (name === 'meta:timeoutSec' || name === 'meta:domain' || name === 'meta:order') syncAdvSummary();
    syncDirty();
  }

  function syncAdvSummary() {
    const sum = st.root && st.root.querySelector('.wz-adv-sum');
    if (sum) sum.textContent = advSummary(collectScriptDraft(st.root).meta);
  }

  function identityChanged() {
    syncTile(); syncSave(); syncDirty();
    if (st.isNew && !keyOk()) { unmountBench(); return; }
    if (st.bench) syncBenchMeta(); else void mountBench();
  }

  function onChange(e) {
    if (st.mode === 'list' || !onWorkspace()) return;
    if (e.target.closest && e.target.closest('.script-test-mount')) return;
    syncDirty();
  }

  function onKeyDown(e) {
    if (e.key !== 'Escape' || st.mode === 'list') return;
    if (dialogOpen(doc)) return;
    const t = e.target;
    if (t && t.closest && t.closest('textarea, input, select, [contenteditable="true"]')) return;
    e.preventDefault();
    if (st.pickerInPlace) { closePickerInPlace(false); return; }
    void leaveDetail(scriptRoute());
  }

  host.addEventListener('click', onClick);
  host.addEventListener('input', onInput);
  host.addEventListener('change', onChange);
  host.addEventListener('keydown', onKeyDown);

  return {
    route,
    openDraft,
    pendingCases: () => [...(st.pendingCases || [])],
    onChanged() {
      if (st.mode !== 'list' && isDirty()) return;
      if (st.mode === 'new') return;
      void route(st.param);
    },
    onFrame(msg) { if (st.bench) st.bench.onFrame(msg); },
    isDirty,
    destroy() {
      gone = true;
      seq += 1;
      disposeDetail();
      host.removeEventListener('click', onClick);
      host.removeEventListener('input', onInput);
      host.removeEventListener('change', onChange);
      host.removeEventListener('keydown', onKeyDown);
      host.replaceChildren();
    },
  };
}
