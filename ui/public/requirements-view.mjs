import { failureText, lostAnswer } from './action-errors.mjs';
import { gitOn, onGitChange, GIT_MISSING_TEXT } from './git-gate.mjs';
import { icon as sharedIcon, runIcon } from './icons.mjs';
import { guardModal, trapTabKey } from './modal-guard.mjs';
import { openRunSetupOverlay, RUN_IN_PROGRESS_TEXT } from './run-setup-overlay.mjs';
import { READY_CHECKS, START_AGAIN_TEXT, liveStart } from './feature-pull/labels.mjs';
import { engineLabel } from '../../src/shared/engine-switch.mjs';
import { sizeLabel } from '../../src/shared/format.mjs';
import { andList, plural } from '../../src/shared/text.mjs';
import { AUTO_WORKFLOW_ID, AUTO_WORKFLOW_NAME, capabilitiesOf } from '../../src/shared/workflow-capabilities.mjs';
import {
  whoInterviews, recommendationNote, defaultLine, fallbackLine, harnessLine, modelButton, modelDialog, switchConfirm, stepMeta,
  stepNotices, costDialog, totalCostWord,
} from './requirements-model.mjs';
import { checkAttachment, carriesFiles, pastedFiles, createPasteNamer, reqLimits } from './attach-files.mjs';
import { createExportDialogs } from './requirements/export-dialogs.mjs';
import { createImportDialogs } from './requirements/import-dialogs.mjs';
import { createHelperPanel } from './requirements/helper-panel.mjs';
import { createFilesCard, uploadBatches } from './requirements/files-card.mjs';
import { createBriefPage } from './requirements/brief-page.mjs';
import {
  age, ageOld, api, areaLabel, briefApi, briefPath, cannotGo, createMenus, encodeFile, estimateFor, failingChecks, firstSentence, h,
  icoBtn, icon, ICONS, isLocked, isWorking, KIND_TITLE, kindOfName, linkOf, loadCatalog, MAX_ROUNDS, measureText, menuItem, nameTitle,
  privacyNote, readRange, REASON_MAX, refusalLine, rowMeta, runPill, scopeId, SECTIONS, sectionTitle, sentence, stateMark, unsendable, usd,
  webHref, when,
} from './requirements/parts.mjs';

const FILTERS = Object.freeze([
  { key: 'open', label: 'All open', has: (s) => s !== 'archived' },
  { key: 'needs', label: 'Needs you', has: (s) => s === 'your_turn' || s === 'decide' },
  { key: 'ready', label: 'Ready', has: (s) => s === 'ready' },
  { key: 'started', label: 'Started', has: (s) => s === 'started' },
  { key: 'archived', label: 'Archived', has: (s) => s === 'archived', noCount: true },
]);
const NOTE_CLAMP = 200;
const FOLDED = ['flow', 'edgeCases', 'rules', 'outOfScope'];
const KEYS = ['A', 'B', 'C', 'D'];
const forBuilds = (id) => { const { decidesTopology, takesMemoryScope } = capabilitiesOf(id); return !decidesTopology && !takesMemoryScope; };
const ITEM_MAX = 10000;

export { age, sizeLabel as sizeText, uploadBatches };
function briefScope(key) {
  const k = typeof key === 'string' ? key : '';
  const i = k.indexOf(':');
  return i > 0 && i < k.length - 1 ? { scopeType: k.slice(0, i), scopeKey: k.slice(i + 1) } : null;
}
const decodeKey = (k) => { try { return decodeURIComponent(k); } catch { return k; } };

export function createRequirementsView({ host, subEl, msgEl, deps = {} }) {
  const route = deps.route || ((p) => { location.hash = p ? `#requirements/${p}` : '#requirements'; });
  let param = '';
  let seqShown = null;
  // Why: Bump before drawing an answer, or a fetch already under way paints the older state over it.
  // Why: Raise it before painting a change's answer, or an older fetch still out paints the old state back.
  let paintNo = 0;
  let draft = null;
  let revising = null;
  let revDraft = null;
  let editing = null;
  let current = null;
  let focusNext = null;
  let targets = { projects: [], workspaces: [] };
  let filter = 'open';
  let paintedKey = null;
  const seqScope = new Map();
  let focusLater = null;
  let relook = null;
  let carry = null;
  let readingEl = null;
  let keptSel = null;
  const choices = new Map();
  let workflows = null;
  let workflowsP = null;
  const branchLists = new Map();
  let starting = false;
  let dialog = null;
  // Why: Check it after every await: a late answer that opens over another dialog leaves that one stuck.
  let dlgGen = 0;
  let workflowsFailed = false;
  const assumePosting = new Set();
  const pickPosting = new Set();
  let ui = freshUi();
  function freshUi() {
    return { editVals: null, crit: '', critOpen: false, orientOpen: false, moreOpen: false, menu: null, decideMore: false, specTab: 'draft', notesOpen: new Set() };
  }

  if (subEl) subEl.textContent = 'Define a feature with Worca before anything is built. Nothing runs until you start it.';
  const say = (text, kind = '') => { if (msgEl) { msgEl.textContent = text || ''; msgEl.className = `form-msg${kind ? ` ${kind}` : ''}`; } };
  const GONE = 'Requirements are turned off, or this feature no longer exists.';
  const fail = (err) => say(err && err.status === 404 ? GONE : (err && err.message) || String(err), 'err');
  const errText = (err, { asks = false } = {}) => (err && err.status === 404 ? GONE
    : err && err.data && typeof err.data.error === 'string' && err.data.error ? err.data.error
      : !asks && lostAnswer(err) ? failureText(err) : 'Worca could not finish that. Try again.');
  const startErrText = (err) => (lostAnswer(err) ? `The run may have started. ${errText(err)}` : errText(err));
  const act = async (fn) => { say(''); try { await fn(); } catch (err) { fail(err); } };
  const TARGETS_TTL_MS = 30_000;
  let targetsAt = 0;
  let targetsGen = 0;
  let targetsLoading = null;
  async function loadTargets() {
    const gen = targetsGen;
    let whole = true;
    const [p, w] = await Promise.all([api('GET', '/api/projects').catch(() => { whole = false; return {}; }), api('GET', '/api/workspaces').catch(() => { whole = false; return {}; })]);
    if (gen !== targetsGen) return;
    targets = { projects: p.projects || [], workspaces: w.workspaces || [] };
    if (whole) targetsAt = Date.now();
  }
  const targetsFresh = () => targetsAt > 0 && Date.now() - targetsAt < TARGETS_TTL_MS;
  function ensureTargets() {
    if (targetsFresh()) return Promise.resolve();
    if (!targetsLoading) {
      const p = loadTargets().finally(() => { if (targetsLoading === p) targetsLoading = null; });
      targetsLoading = p;
    }
    return targetsLoading;
  }
  const targetsChanged = () => { targetsGen += 1; targetsAt = 0; targetsLoading = null; };
  const targetName = (f) => (f.scopeType === 'workspace'
    ? targets.workspaces.find((w) => w.id === f.scopeKey)?.name
    : targets.projects.find((p) => p.key === f.scopeKey)?.name) || f.scopeKey;
  const { menu, setMenu } = createMenus({ host, openKey: () => ui.menu, setOpenKey: (key) => { ui.menu = key; } });
  const showAnswer = (data) => { paintNo += 1; if (data && data.feature) { paintFeature(data.feature, data.turns || []); paintedKey = `feature/${seqShown}`; } };
  const { exportItems, exportArchNote, reportRow, exportChip, exportDoneLine, historyCard, reportsBack, clearDone } = createExportDialogs({
    host, openModal, closeDialog, dialogGen: () => dlgGen, shownDialog: () => dialog, seqShown: () => seqShown,
    onScreen: (seq) => paintedKey === `feature/${seq}`, showAnswer, repaint: () => paint(), errText, targetName, importChanged: () => importChanged(),
  });
  const { importInfoFor, importChanged, firstTarget, importErr, openPick } = createImportDialogs({
    openModal, closeDialog, dialogGen: () => dlgGen, shownDialog: () => dialog, errText, targets: () => targets,
  });
  const chat = createHelperPanel({
    host, repaint: () => paint(), redraw, seqShown: () => seqShown, setFocusNext: (key) => { focusNext = key; }, errText, notReadyBlock, menu,
  });
  const paintOver = (key, draw) => { paintNo += 1; draw(); paintedKey = key; };
  const { briefLine, briefLink, paintBrief, redrawBrief, resetBrief, briefShown, setBriefShown, setBriefFocus } = createBriefPage({
    host, paintHost: (...kids) => paintHost(...kids), paintOver, route, say, fail, act, repaint: () => paint(), openModal, closeDialog, dialogGen: () => dlgGen, menu,
    scopeSeen: (seq, id) => { seqScope.set(seq, id); }, docsCard: (data, name) => docsCard(data, name),
  });
  const { srcTag, filesCard, docsCard, clearFiles } = createFilesCard({
    host, act, say, errText, repaint: () => paint(), redraw, setFocusNext: (key) => { focusNext = key; }, starting: () => starting, openModal, closeDialog, menu,
    briefShown, redrawBrief, setBriefFocus,
  });
  const targetLabel = (f) => `${f.scopeType === 'workspace' ? 'Workspace' : 'Project'} · ${targetName(f)}`;

  async function show(p = '') {
    param = String(p || '');
    syncExportInert();
    const m = /^feature\/(?:FEAT-)?(\d+)$/.exec(param);
    const next = m ? Number(m[1]) : null;
    if (next !== seqShown) {
      draft = null; revising = null; revDraft = null; editing = null; current = null; ui = freshUi(); focusLater = null; readingEl = null;
      clearFiles();
      chat.reset();
      closeDialog(false);
      clearDone();
    }
    seqShown = next;
    const b = /^brief\/(project|workspace)\/([^/]+)$/.exec(param);
    const nextBrief = b ? { scopeType: b[1], scopeKey: decodeKey(b[2]) } : null;
    const shown = briefShown();
    if (shown && (!nextBrief || scopeId(nextBrief) !== scopeId(shown))) closeDialog(false);
    if (nextBrief && (!shown || scopeId(nextBrief) !== scopeId(shown))) {
      clearFiles();
    }
    if (!nextBrief || !shown || scopeId(nextBrief) !== scopeId(shown)) {
      resetBrief();
      if (ui.menu && ui.menu.startsWith('brief-')) ui.menu = null;
    }
    setBriefShown(nextBrief);
    if (carry && carry.param === param) say(carry.text, 'req-msg-warn'); else say('');
    carry = null;
    await paint();
  }
  async function changed(seq, brief) {
    if (param === 'new') return;
    const scope = briefScope(brief);
    const shown = briefShown();
    if (shown) {
      const mine = scopeId(shown);
      if (scope) { if (scopeId(scope) === mine) await paint(); return; }
      if (seq == null) return;
      const of = seqScope.get(Number(seq));
      if (of === undefined || of === mine) await paint();
      return;
    }
    if (seqShown == null) { await paint(); return; }
    if (scope) {
      const f = current && current.f;
      if (f && f.seq === seqShown && scopeId(f) === scopeId(scope)) await paint();
      return;
    }
    if (Number(seq) === seqShown) await paint();
  }

  async function paint() {
    const mine = ++paintNo;
    const shown = briefShown();
    const key = param === 'new' ? 'new' : seqShown != null ? `feature/${seqShown}` : shown ? `brief/${scopeId(shown)}` : 'list';
    try {
      const targetsDone = ensureTargets();
      if (shown) {
        const [, data] = await Promise.all([targetsDone, api('GET', briefApi(shown))]);
        if (mine === paintNo) { paintBrief(data); paintedKey = key; }
        return;
      }
      if (key === 'new') {
        let settled = false;
        let listVal = null;
        const listP = api('GET', '/api/requirements').then((d) => d, () => null).then((d) => { listVal = d; settled = true; return d; });
        const early = targetsFresh() ? firstTarget() : null;
        if (early) importInfoFor(early).catch(() => {});
        await targetsDone;
        if (mine !== paintNo) return;
        const take = (list) => ({
          look: list && typeof list.lookCostUsd === 'number' ? list.lookCostUsd : null,
          interview: list && list.interview && typeof list.interview === 'object' ? list.interview : null,
          briefs: list && Array.isArray(list.briefs) ? list.briefs : [],
          estimates: list && list.readEstimates && typeof list.readEstimates === 'object' ? list.readEstimates : {},
        });
        const first = settled ? take(listVal) : take(null);
        const fill = paintNew(first.look, first.interview, first.briefs, first.estimates, settled);
        paintedKey = key;
        if (!settled) {
          const late = take(await listP);
          if (mine === paintNo) fill(late);
        }
        return;
      }
      if (seqShown != null) {
        const [, data] = await Promise.all([targetsDone, api('GET', `/api/requirements/${seqShown}`)]);
        const f0 = data.feature || {};
        const wantChat = chat.isOpen(seqShown) || (f0.helper && f0.helper.messages > 0);
        let chatFailed = false;
        const chatBody = wantChat ? await api('GET', `/api/requirements/${seqShown}/helper`).catch(() => { chatFailed = true; return null; }) : null;
        if (mine === paintNo) { if (!chatFailed) chat.takeChat(chatBody); paintFeature(data.feature, data.turns || []); paintedKey = key; }
        return;
      }
      const [, data] = await Promise.all([targetsDone, api('GET', `/api/requirements${filter === 'archived' ? '?archived=1' : ''}`)]);
      if (mine === paintNo) { paintList(data); paintedKey = key; }
    } catch (err) {
      if (mine !== paintNo) return;
      if ((err && err.status === 404) || paintedKey !== key) { host.replaceChildren(); paintedKey = null; }
      fail(err);
    }
  }

  function capture(f) {
    keptSel = null;
    if (!host.querySelector(`[data-req-feature="${f.seq}"]`)) return null;
    const q = (k) => host.querySelector(`[data-ui="${k}"]`);
    const active = document.activeElement;
    const focus = active && host.contains(active) ? active.getAttribute('data-ui') : null;
    if (focus && (active.tagName === 'TEXTAREA' || (active.tagName === 'INPUT' && active.type === 'text'))) {
      keptSel = [active.selectionStart, active.selectionEnd, active.selectionDirection];
    }
    const ea = q('edit-a');
    if (ea) {
      const eb = q('edit-b');
      ui.editVals = { key: ea.closest('[data-section]')?.getAttribute('data-section'), a: ea.value, b: eb ? eb.value : '' };
    }
    const crit = q('new-criterion');
    if (crit) ui.crit = crit.value;
    const orient = host.querySelector('.req-orient');
    if (orient) ui.orientOpen = orient.open;
    const hin = q('helper-in'); if (hin) chat.keepText(hin.value);
    return focus;
  }

  const sheetQuery = () => (typeof window !== 'undefined' && typeof window.matchMedia === 'function' ? window.matchMedia('(max-width:900px)') : null);
  let sheetInert = [];
  function syncSheetInert() {
    for (const el of sheetInert) { el.inert = false; el.removeAttribute('inert'); }
    sheetInert = [];
    const sheet = host.querySelector('.req-help');
    const mq = sheetQuery();
    if (!sheet || !mq || !mq.matches || host.closest('.hidden, [hidden]')) return;
    const live = (el) => el === msgEl || el === subEl;
    const holdsLive = (el) => (msgEl && el.contains(msgEl)) || (subEl && el.contains(subEl));
    const hold = (el) => {
      if (live(el) || el.inert || el.matches('.req-dlg-wrap, dialog[open]')) return;
      if (holdsLive(el)) { for (const kid of el.children) hold(kid); return; }
      el.inert = true; el.setAttribute('inert', '');
      sheetInert.push(el);
    };
    for (let node = sheet; node && node !== document.body && node.parentElement; node = node.parentElement) {
      for (const sib of node.parentElement.children) if (sib !== node) hold(sib);
    }
  }
  const sheetMq = sheetQuery();
  if (sheetMq && typeof sheetMq.addEventListener === 'function') sheetMq.addEventListener('change', syncSheetInert);
  const paintHost = (...kids) => { host.replaceChildren(...kids.flat().filter((k) => k != null && k !== false)); syncSheetInert(); };
  const setFilter = (key) => { if (key === filter) return; filter = key; void paint(); };

  function filterTabs(all) {
    const onKey = (e) => {
      const i = FILTERS.findIndex((F) => F.key === filter);
      const j = e.key === 'ArrowRight' ? i + 1 : e.key === 'ArrowLeft' ? i - 1 : e.key === 'Home' ? 0 : e.key === 'End' ? FILTERS.length - 1 : null;
      if (j == null) return;
      e.preventDefault();
      setFilter(FILTERS[(j + FILTERS.length) % FILTERS.length].key);
    };
    return h('div', { class: 'seg req-filter', role: 'tablist', 'aria-label': 'Filter features', onkeydown: onKey },
      ...FILTERS.map((F) => {
        const on = F.key === filter;
        return h('button', { type: 'button', role: 'tab', class: on ? 'on' : null, 'aria-selected': on ? 'true' : 'false',
          tabindex: on ? '0' : '-1', 'data-filter': F.key, onclick: () => setFilter(F.key) },
        F.noCount ? F.label : `${F.label} · ${all.filter((f) => F.has(f.state)).length}`);
      }));
  }

  function listRow(f) {
    const meta = rowMeta(f);
    return h('button', { type: 'button', class: 'req-row', 'data-feature': f.seq, onclick: () => route(`feature/${f.seq}`) },
      h('code', { class: 'req-id', text: f.id }),
      h('span', { class: 'req-row-main' },
        h('span', { class: 'req-title', text: f.title }),
        meta ? h('span', { class: `hint req-row-meta${meta.need ? ' need' : ''}`, text: meta.text }) : null),
      stateMark(f),
      h('span', { class: 'req-cost', text: totalCostWord(f.costUsd, f) }));
  }

  function groupBrief(g, b) {
    const to = briefPath(g.scopeType, g.scopeKey);
    const link = (label, aria = null) => h('a', { class: 'req-brief-link', href: `#requirements/${to}`, 'aria-label': aria,
      onclick: (e) => { e.preventDefault(); route(to); } }, label);
    if (b && b.madeAt) {
      return h('span', { class: 'hint req-group-brief' }, link(`Product brief · ${ageOld(b.madeAt)}`));
    }
    if (b && b.status === 'making') return h('span', { class: 'hint req-group-brief' }, link('Product brief: being made…'));
    return h('span', { class: 'hint req-group-brief' }, 'Product brief: none yet',
      h('span', { 'data-needs-git': true }, ' · ', link('Create', `Create the product brief for ${g.name}`)));
  }

  function paintList(data) {
    const all = data.features || [];
    const F = FILTERS.find((x) => x.key === filter) || FILTERS[0];
    const shown = all.filter((f) => F.has(f.state));
    for (const f of all) seqScope.set(Number(f.seq), scopeId(f));
    const briefs = new Map((data.briefs || []).filter((b) => b && b.scopeType && b.scopeKey).map((b) => [scopeId(b), b]));
    const groups = new Map();
    for (const f of shown) {
      const k = scopeId(f);
      if (!groups.has(k)) groups.set(k, { label: targetLabel(f), name: targetName(f), scopeType: f.scopeType, scopeKey: f.scopeKey, items: [] });
      groups.get(k).items.push(f);
    }
    const spend = data.spend;
    const tabFocused = host.contains(document.activeElement) && document.activeElement.getAttribute('role') === 'tab';
    paintHost(
      h('div', { class: 'req-bar' },
        filterTabs(all),
        h('button', { type: 'button', class: 'btn btn-primary', onclick: () => route('new') }, 'New feature')),
      shown.length ? null : h('p', { class: 'hint req-empty', text: all.length === 0 && filter !== 'archived'
        ? 'No features yet. Describe one in a few sentences and Worca interviews you about it.'
        : 'Nothing here.' }),
      [...groups.values()].map((g) => h('section', { class: 'req-group', 'aria-label': g.label },
        h('div', { class: 'req-group-head' }, h('h2', { text: g.label }), groupBrief(g, briefs.get(scopeId(g)))),
        h('div', { class: 'card req-rows' }, g.items.map(listRow)))),
      spend && typeof spend.windowUsd === 'number'
        ? h('p', { class: 'hint req-spend', text: `Spent on requirements this ${spend.resetPeriod === 'weekly' ? 'week' : 'month'}: ${usd(spend.windowUsd)}${
          typeof spend.totalLimitUsd === 'number' ? ` of your ${usd(spend.totalLimitUsd)} limit` : ''}${
          spend.unknownSteps > 0 ? ` plus ${plural(spend.unknownSteps, 'step')} with cost unknown` : ''}.` })
        : null,
    );
    if (tabFocused) host.querySelector('[role="tab"][aria-selected="true"]')?.focus();
  }

  function costHint(lookCost, estimates = {}) {
    let noLook = false;
    let noted = false;
    let kinds = [];
    const lookPart = () => (lookCost != null && !noLook && !noted ? `about ${usd(lookCost)} for the code look, ` : '');
    const words = () => (kinds.length
      ? `${lookPart()}reads each file once before round 1, about ${readRange(kinds, estimates)} a file, then cents per round`
      : lookPart() ? `${lookPart()}then cents per round` : 'cents per round');
    let el = lookCost != null ? h('span', { class: 'hint req-new-cost' }) : null;
    const sync = () => {
      if (!el && kinds.length) el = h('span', { class: 'hint req-new-cost' });
      if (!el) return;
      const w = words();
      el.textContent = `${w[0].toUpperCase()}${w.slice(1)}.`;
      el.hidden = !lookPart() && !kinds.length;
    };
    sync();
    return { get el() { return el; }, brief: (on) => { noLook = on; sync(); }, files: (k) => { kinds = k; sync(); }, note: (on) => { noted = on; sync(); } };
  }

  function paintNew(lookCost, interview = null, briefs = [], estimates = {}, listKnown = true) {
    const select = h('select', { id: 'req-new-target' },
      targets.projects.length ? h('optgroup', { label: 'Projects' }, targets.projects.map((p) => h('option', { value: `project:${p.key}`, text: p.name }))) : null,
      targets.workspaces.length ? h('optgroup', { label: 'Workspaces' }, targets.workspaces.map((w) => h('option', { value: `workspace:${w.id}`, text: w.name }))) : null);
    const title = h('input', { id: 'req-new-title', type: 'text', maxlength: '200', placeholder: 'Cancel an order before it ships' });
    const desc = h('textarea', { id: 'req-new-desc', rows: '5', placeholder: 'A few sentences, the way you would tell a colleague.' });
    const scopeNow = () => { const [scopeType, ...rest] = select.value.split(':'); return { scopeType, scopeKey: rest.join(':') }; };
    const fromBtn = h('button', { type: 'button', class: 'btn btn-sm req-import-open', 'data-ui': 'import-open', 'aria-haspopup': 'dialog', hidden: true,
      onclick: () => openPick(importCtx, null) }, 'From a ticket…');
    const importCtx = { scope: scopeNow, trigger: fromBtn, formFiles: () => ({ count: picked.length, bytes: picked.reduce((n, p) => n + p.size, 0) }),
      onUse: (t, pick) => useTicket(t, pick) };
    let imp = null;
    let filled = null;
    let lastPick = null;
    const strip = h('div', { class: 'req-import-strip', hidden: true });
    const askEl = h('div', { class: 'req-import-ask', role: 'group', 'aria-labelledby': 'req-import-ask-q', hidden: true });
    const descFrom = h('p', { class: 'hint req-import-deschint', id: 'req-import-descfrom', hidden: true });
    const descClip = h('p', { class: 'hint req-import-descclip', hidden: true });
    const critField = h('div', { class: 'req-import-critfield', hidden: true });
    let descOwn = false;
    const ticketChips = h('div', { class: 'req-new-chips req-import-chips' });
    const ticketNote = h('p', { class: 'hint req-import-filesnote', hidden: true });
    const createFail = h('div', { class: 'req-import-fail', role: 'alert' });
    const ticketFiles = () => (imp ? [
      ...(imp.commentsFile ? [{ key: 'comments', name: imp.commentsFile.name, kind: 'text', bytes: imp.commentsFile.bytes }] : []),
      ...(imp.descriptionFile ? [{ key: 'description', name: imp.descriptionFile.name, kind: 'text', bytes: imp.descriptionFile.bytes }] : []),
      ...imp.attachments.map((a) => ({ key: a.id, name: a.name, kind: a.kind, bytes: a.bytes })),
    ] : []);
    function renderImport() {
      const on = !!imp;
      strip.hidden = !on;
      descFrom.hidden = !on || descOwn;
      descClip.hidden = !on || !imp.clipped || descOwn;
      critField.hidden = !on || !imp.criteria.length;
      ticketNote.hidden = !on || !ticketFiles().length;
      if (!descFrom.hidden) desc.setAttribute('aria-describedby', 'req-import-descfrom'); else desc.removeAttribute('aria-describedby');
      if (!on) { strip.replaceChildren(); critField.replaceChildren(); ticketChips.replaceChildren(); return; }
      const meta = [imp.meta.type && imp.meta.type.name, imp.meta.status].filter(Boolean).join(' · ');
      strip.replaceChildren(
        h('div', { class: 'req-import-strip-top' },
          h('span', { class: 'hint', text: 'Starting from' }),
          // Why: The URL comes from the tracker and could be a javascript: link; webHref lets only http(s) through.
          webHref(imp.url) ? h('a', { class: 'chip req-export-chip', 'data-ui': 'import-chip', href: webHref(imp.url), target: '_blank', rel: 'noopener',
            'aria-label': `${imp.key}, opens the ticket in ${imp.tracker} in a new tab` }, h('span', { text: imp.key }), sharedIcon(document, 'external', 12))
            : h('span', { class: 'chip', 'data-ui': 'import-chip', text: imp.key }),
          meta ? h('span', { class: 'hint', text: `· ${meta}` }) : null,
          h('span', { class: 'req-file-gap' }),
          h('button', { type: 'button', class: 'link-btn', 'data-ui': 'import-change', 'aria-haspopup': 'dialog', onclick: () => openPick(importCtx, lastPick) }, 'Change ticket…'),
          icoBtn('remove', `Stop using ${imp.key}`, () => stopUsing(), { cls: 'req-import-x', 'data-ui': 'import-stop' })),
        h('p', { class: 'hint req-import-site', text: imp.linkedTo ? `${imp.connection} · ${imp.key} follows ${imp.linkedTo.id}, so the new feature stays unlinked.`
          : `${imp.connection} · The new feature stays linked to ${imp.key}: Export updates it, and a run can report back to it.` }),
        askEl);
      descFrom.textContent = imp.description ? `From ${imp.key}'s description. Change it as you like: the interview starts from what is here.`
        : `${imp.key} has no description. Describe it in a few sentences.`;
      descClip.textContent = imp.descriptionFile
        ? `${imp.key}'s description is longer than 20,000 characters. The form keeps the start; the whole text goes along as ${imp.key} description.md.`
        : `${imp.key}'s description is longer than 20,000 characters. The form keeps the start.`;
      critField.replaceChildren(h('span', { class: 'req-export-fl', id: 'req-import-critlabel' }, 'Acceptance criteria ', h('span', { class: 'opt', text: `from ${imp.key}` })),
        h('ul', { class: 'req-import-critlist', 'aria-labelledby': 'req-import-critlabel' }, ...imp.criteria.map((t, i) => h('li', {}, h('code', { text: `R-po-${i + 1}` }), ' ', h('span', { text: t })))),
        h('p', { class: 'hint', text: 'They start the spec as your criteria. Edit or remove them on the feature page.' }));
      ticketChips.replaceChildren(...ticketFiles().map((x) => h('span', { class: 'req-new-chip' },
        icon(x.kind === 'image' ? ICONS.image : ICONS.file, { size: 16 }), h('span', { class: 'req-new-chip-name', text: x.name }),
        h('span', { class: 'hint', text: `${KIND_TITLE[x.kind] || 'Text'} · ${sizeLabel(x.bytes)}` }), h('span', { class: 'req-import-tchip', text: imp.key }),
        icoBtn('remove', `Remove ${x.name}`, () => removeTicketFile(x.key), { cls: 'req-new-chip-x req-import-chip-x', 'data-ui': `import-x-${x.key}` }))));
      ticketNote.textContent = `Worca gets the ${imp.key} files from ${imp.tracker} when you start the interview.`;
    }
    function useTicket(t, pick = null) {
      lastPick = pick;
      createFail.replaceChildren();
      const edited = !!imp && !!filled && (title.value !== filled.title || desc.value !== filled.description);
      const fill = () => { title.value = t.title; desc.value = t.description; filled = { title: t.title, description: t.description }; };
      imp = t;
      descOwn = edited;
      if (!edited) fill();
      renderImport();
      sync();
      if (!edited) { askEl.hidden = true; fromBtn.focus(); return; }
      const done = (replace) => { if (replace) fill(); descOwn = !replace; renderImport(); askEl.hidden = true; askEl.replaceChildren(); fromBtn.focus(); };
      askEl.replaceChildren(h('p', { id: 'req-import-ask-q', text: `Replace the title and description with ${t.key}'s?` }),
        h('div', { class: 'req-import-askbtns' },
          h('button', { type: 'button', class: 'btn btn-sm', 'data-ui': 'import-keep', onclick: () => done(false) }, 'Keep mine'),
          h('button', { type: 'button', class: 'btn btn-sm btn-primary', 'data-ui': 'import-replace', onclick: () => done(true) }, 'Replace')));
      askEl.hidden = false;
      askEl.querySelector('[data-ui="import-replace"]').focus();
    }
    function stopUsing() {
      imp = null; filled = null; lastPick = null; descOwn = false;
      askEl.hidden = true;
      askEl.replaceChildren();
      createFail.replaceChildren();
      renderImport();
      sync();
      fromBtn.focus();
    }
    function removeTicketFile(k) {
      if (!imp) return;
      createFail.replaceChildren();
      const at = ticketFiles().findIndex((x) => x.key === k);
      imp = k === 'comments' ? { ...imp, comments: [], commentsFile: null } : k === 'description' ? { ...imp, descriptionFile: null }
        : { ...imp, attachments: imp.attachments.filter((a) => a.id !== k) };
      renderImport();
      sync();
      const xs = ticketChips.querySelectorAll('.req-import-chip-x');
      (xs[Math.min(at, xs.length - 1)] || choose).focus();
    }
    const notOnTicketLines = (gone, sent) => {
      if (!gone || !sent) return [];
      const out = [];
      for (const id of gone.comments || []) {
        const c = sent.comments.find((x) => x.id === id);
        if (c) out.push(`The comment by ${c.author} (${c.when}) was not added: it is no longer on ${gone.key}.`);
      }
      for (const a of gone.attachments || []) {
        const x = sent.attachments.find((y) => y.id === a.id);
        if (x) out.push(a.reason ? `${x.name} was not added: ${String(a.reason).replace(/^Not offered: /, '')}` : `${x.name} was not added: it is no longer on ${gone.key}.`);
      }
      return out;
    };
    if (select.value) {
      const mine = paintNo;
      importInfoFor(scopeNow()).then((r) => { if (mine === paintNo && r && Array.isArray(r.sources) && r.sources.length) fromBtn.hidden = false; }, () => {});
    }
    const usableOf = (list) => new Map(list.filter((b) => b && b.scopeType && b.scopeKey && b.madeAt).map((b) => [scopeId(b), b]));
    let usable = usableOf(briefs);
    let cost = costHint(lookCost, estimates);
    let noLookNow = false;
    let kindsNow = [];
    let lookHint = h('span', { class: 'hint req-new-look' });
    let refreshNote = () => {};
    const sayLook = () => {
      const [scopeType, ...rest] = select.value.split(':');
      const s = { scopeType, scopeKey: rest.join(':') };
      const b = select.value ? usable.get(scopeId(s)) : null;
      const git = gitOn();
      const next = b ? briefLine(s, select.options[select.selectedIndex]?.textContent || s.scopeKey, b)
        : h('span', { class: 'hint req-new-look', text: !git
          ? `Worca does not do a code look: ${GIT_MISSING_TEXT}. It starts asking right away.`
          : scopeType === 'workspace'
            ? "Worca does a code look of this workspace's projects once, read-only, to learn what already exists. Change that in Your notes for Worca."
            : "Worca does a code look of this project once, read-only, to learn what already exists. Change that in Your notes for Worca." });
      if (lookHint.parentNode) lookHint.replaceWith(next);
      lookHint = next;
      noLookNow = !!b || !git;
      cost.brief(noLookNow);
      refreshNote();
    };
    select.addEventListener('change', sayLook);
    sayLook();
    relook = sayLook;
    const whoBox = h('div', { class: 'req-who-box' });
    const whoMsg = h('span', { class: 'req-who-msg' });
    const whoStatus = h('p', { class: 'hint req-who-status', role: 'status' }, whoMsg);
    const whoRetry = h('button', { type: 'button', class: 'link-btn req-who-retry', onclick: () => { if (!whoLoading) loadWho(); } }, 'Try again');
    let whoLoading = false;
    const slots = { fallback: h('div'), def: h('div'), hint: h('div'), note: h('div', { 'aria-live': 'polite' }) };
    whoBox.append(whoStatus, slots.fallback, slots.def, slots.hint, slots.note);
    let catalog = null;
    let listInterview = interview;
    let listIn = listKnown;
    let who = null;
    let lastEst = null;
    let estNo = 0;
    const modelLabel = (id) => { const m = catalog && catalog.models.find((x) => x && x.id === id); return (m && (m.label || m.id)) || id; };
    const harnessOf = (e) => catalog.harnesses.find((x) => x.engine === e) || {};
    const knownDefault = () => { const d = listInterview && listInterview.default; return !!(d && d.model); };
    const defaultOf = () => {
      const d = listInterview.default;
      return { engine: d.engine || 'claude', model: d.model, effort: d.effort || null };
    };
    const drawFallback = () => {
      const line = fallbackLine(document, listInterview && listInterview.fallbackReason);
      slots.fallback.replaceChildren(...(line ? [line] : []));
    };
    function drawNote() {
      const c = who.value();
      const rec = (catalog.recommended && catalog.recommended[c.engine]) || null;
      const line = recommendationNote(document, { picked: c.model, recommended: rec, estimates: lastEst, repo: harnessOf(c.engine).repo !== false && !noLookNow,
        labels: { harness: engineLabel(c.engine), picked: modelLabel(c.model), recommended: rec ? modelLabel(rec) : '' },
        onUse: () => { who.set({ engine: c.engine, model: rec, effort: '' }); onPick(); } });
      slots.note.replaceChildren(line);
    }
    function onPick() {
      const c = who.value();
      const hint = harnessLine(c.engine, harnessOf(c.engine));
      slots.hint.replaceChildren(...(hint ? [h('p', { class: 'hint req-new-harness', text: hint })] : []));
      const d = defaultOf();
      const dl = defaultLine(document, { choice: c, defaultChoice: d, labels: { model: modelLabel(d.model), harness: engineLabel(d.engine) },
        onUse: () => { who.set(d); onPick(); } });
      slots.def.replaceChildren(...(dl ? [dl] : []));
      const privacy = host.querySelector('#req-new-files-privacy');
      if (privacy) privacy.replaceWith(privacyNote({ label: modelLabel(c.model), engine: c.engine }, 'req-new-files-privacy'));
      const mine = ++estNo;
      const qs = `engine=${encodeURIComponent(c.engine)}&model=${encodeURIComponent(c.model)}`;
      api('GET', `/api/requirements/estimates?${qs}`).then((e) => e, () => null).then((e) => {
        if (mine !== estNo || !host.contains(whoBox)) return;
        lastEst = e;
        drawNote();
      });
    }
    refreshNote = () => { if (who && lastEst) drawNote(); };
    const whoFailed = () => {
      whoMsg.textContent = 'The models could not be loaded. ';
      whoRetry.removeAttribute('aria-disabled');
      if (whoRetry.parentNode !== whoStatus) whoStatus.append(whoRetry);
    };
    function buildWho() {
      if (who || whoLoading || !host.contains(whoBox)) return;
      if (!catalog) { whoFailed(); return; }
      if (!listIn) return;
      if (!knownDefault()) { whoFailed(); return; }
      const focused = document.activeElement === whoRetry;
      who = whoInterviews(document, { models: catalog.models, harnesses: catalog.harnesses, choice: defaultOf(), defaults: catalog.defaults, onChange: onPick });
      whoStatus.remove();
      whoBox.prepend(who.el);
      cost.note(true);
      drawFallback();
      onPick();
      if (focused) { const first = who.el.querySelector('select'); if (first) first.focus(); }
    }
    function loadWho() {
      whoLoading = true;
      if (whoRetry.parentNode === whoStatus) {
        whoMsg.textContent = '';
        whoRetry.setAttribute('aria-disabled', 'true');
        whoRetry.textContent = 'Loading the models…';
      } else whoMsg.textContent = 'Loading the models…';
      const models = catalog ? Promise.resolve(catalog)
        : api('GET', '/api/requirements/models').then((c) => (c && Array.isArray(c.harnesses) && c.harnesses.length && Array.isArray(c.models) ? c : null), () => null);
      const askList = listIn && !knownDefault();
      const listed = askList
        ? api('GET', '/api/requirements').then((d) => (d && d.interview && typeof d.interview === 'object' ? d.interview : null), () => null)
        : Promise.resolve(null);
      Promise.all([models, listed]).then(([c, iv]) => {
        whoLoading = false;
        whoRetry.textContent = 'Try again';
        catalog = c;
        if (askList && iv && !knownDefault()) listInterview = iv;
        buildWho();
      });
    }
    loadWho();
    let picked = [];
    const chips = h('div', { class: 'req-new-chips' });
    const refused = h('p', { class: 'req-file-refused', role: 'alert', hidden: true });
    const note = h('p', { class: 'hint req-new-files-note', hidden: true, text: 'Files stay on the feature. Which files go with a run is chosen later, on the feature page.' });
    const actions = h('div', { class: 'actions req-new-actions' });
    const input = h('input', { type: 'file', id: 'req-new-files-input', multiple: true, hidden: true });
    const choose = h('button', { type: 'button', class: 'link-btn', onclick: () => input.click() }, 'Choose files');
    const sync = () => {
      chips.replaceChildren(...picked.map((file) => {
        const kind = kindOfName(file.name);
        return h('span', { class: 'req-new-chip' },
          icon(kind === 'image' ? ICONS.image : ICONS.file, { size: 16 }),
          h('span', { class: 'req-new-chip-name', text: file.name }),
          h('span', { class: 'hint', text: `${nameTitle(file.name)} · ${sizeLabel(file.size)}` }),
          icoBtn('remove', `Remove ${file.name}`, () => removePicked(file), { cls: 'req-new-chip-x' }));
      }));
      note.hidden = !picked.length && !ticketFiles().length;
      kindsNow = [...ticketFiles().map((x) => x.kind), ...picked.map((p) => kindOfName(p.name))];
      cost.files(kindsNow);
      if (cost.el && cost.el.parentNode !== actions) actions.prepend(cost.el);
    };
    const removePicked = (file) => {
      const at = picked.indexOf(file);
      picked = picked.filter((p) => p !== file);
      sync();
      const xs = chips.querySelectorAll('.req-new-chip-x');
      (xs[Math.min(at, xs.length - 1)] || choose).focus();
    };
    const addPicked = (files) => {
      const errors = [];
      for (const file of files) {
        const pending = [...ticketFiles().map((x) => ({ name: x.name, bytes: x.bytes })), ...picked.map((p) => ({ name: p.name, bytes: p.size }))];
        const c = checkAttachment(file, { pending, limits: reqLimits({ create: true }) });
        if (!c.ok) { errors.push(c.error); continue; }
        picked = [...picked.filter((p) => p.name !== file.name), file];
      }
      refused.replaceChildren(...errors.flatMap((e, i) => (i ? [' ', refusalLine(e)] : [refusalLine(e)])));
      refused.hidden = !errors.length;
      sync();
    };
    input.addEventListener('change', () => { const files = [...(input.files || [])]; input.value = ''; addPicked(files); });
    const namer = createPasteNamer((parts, n, o) => new File(parts, n, o));
    const zone = h('div', { class: 'req-drop', tabindex: '0', role: 'group', 'aria-label': 'Drop files here, paste them, or choose files',
      'aria-describedby': 'req-new-files-opt req-new-files-limits req-new-files-privacy' },
      'Drop files here, paste them, or ',
      choose,
      h('span', { class: 'hint', id: 'req-new-files-limits', text: 'Text, images and PDF · up to 10 files, 25 MB each' }),
      h('span', { class: 'req-drop-ico' }, icon(ICONS.clip, { size: 22, width: 1.8 })));
    zone.addEventListener('keydown', (e) => {
      if (e.target !== zone || (e.key !== 'Enter' && e.key !== ' ')) return;
      e.preventDefault();
      input.click();
    });
    zone.addEventListener('dragover', (e) => { if (!carriesFiles(e.dataTransfer)) return; e.preventDefault(); zone.classList.add('over'); });
    zone.addEventListener('dragleave', () => zone.classList.remove('over'));
    zone.addEventListener('drop', (e) => {
      if (!carriesFiles(e.dataTransfer)) return;
      e.preventDefault();
      zone.classList.remove('over');
      addPicked([...e.dataTransfer.files]);
    });
    zone.addEventListener('paste', (e) => { const files = pastedFiles(e.clipboardData); if (!files) return; e.preventDefault(); addPicked(namer(files)); });
    let sending = false;
    const create = () => {
      if (sending) return undefined;
      sending = true;
      say('');
      createFail.replaceChildren();
      return (async () => {
        try {
          const [scopeType, ...rest] = select.value.split(':');
          const attachments = picked.length ? await Promise.all(picked.map(encodeFile)) : undefined;
          const sent = imp;
          const fromTicket = imp ? { ...imp.conn, key: imp.key, criteria: imp.criteria, comments: imp.comments.map((c) => c.id),
            attachments: imp.attachments.map((a) => a.id), descriptionFile: !!imp.descriptionFile } : undefined;
          const data = await api('POST', '/api/requirements', { scopeType, scopeKey: rest.join(':'), title: title.value, description: desc.value,
            ...(attachments ? { attachments } : {}), ...(fromTicket ? { fromTicket } : {}), ...(who ? { model: who.value() } : {}) });
          const lines = (Array.isArray(data.filesNotStored) ? data.filesNotStored : []).map((n) => `${n} was not added: Worca could not store it. Add it on the feature page.`);
          lines.push(...notOnTicketLines(data.notOnTicket, sent));
          if (lines.length) carry = { param: `feature/${data.feature.seq}`, text: lines.join(' ') };
          route(`feature/${data.feature.seq}`);
        } catch (err) {
          if (imp && err && (err.status === 502 || (err.data && err.data.gone))) {
            createFail.replaceChildren(h('p', { class: 'form-msg err', text: importErr(err) }),
              h('p', { class: 'hint', text: `Nothing was created, and the form keeps what you entered. Try again, or stop using ${imp.key} to start without it.` }));
          } else if (imp && err && err.status === 400) {
            createFail.replaceChildren(h('p', { class: 'form-msg err', text: importErr(err) }));
          } else fail(err);
        } finally { sending = false; }
      })();
    };
    actions.append(...[cost.el, h('div', { class: 'req-new-btns' },
      h('button', { type: 'button', class: 'btn', onclick: () => route('') }, 'Cancel'),
      h('button', { type: 'button', class: 'btn btn-primary', onclick: create }, 'Start the interview'))].filter(Boolean));
    const field = (id, label, control, ...after) => h('div', { class: 'field' }, h('label', { for: id }, ...label), control, ...after);
    paintHost(h('div', { class: 'req-new-page' },
      h('a', { href: '#requirements', class: 'hint req-back', onclick: (e) => { e.preventDefault(); route(''); } }, '← All features'),
      h('div', { class: 'req-new-head' },
        h('h2', { text: 'New feature' }),
        h('p', { class: 'req-sub', text: 'Describe it the way you would to a colleague. Worca asks the rest, a few questions at a time.' })),
      h('div', { class: 'card req-new' },
        strip,
        field('req-new-title', ['Title'], title),
        h('div', { class: 'field' },
          h('div', { class: 'req-import-labrow' },
            h('label', { for: 'req-new-desc' }, 'Describe it ', h('span', { class: 'opt', text: 'who needs it, what they want to do, and why' })), fromBtn),
          desc, descFrom, descClip),
        critField,
        h('div', { class: 'field req-new-files' },
          h('label', { for: 'req-new-files-input' }, 'Files ', h('span', { class: 'opt', id: 'req-new-files-opt', text: 'optional: emails, a spec, screenshots, a mockup' })),
          input, zone, privacyNote(interview, 'req-new-files-privacy'), ticketChips, chips, ticketNote, refused),
        field('req-new-target', ['For'], h('div', { class: 'select-wrap' }, select), lookHint),
        whoBox,
        createFail,
        actions),
      note));
    return ({ look, interview: listed, briefs: bs, estimates: est }) => {
      const prev = cost;
      const next = costHint(look, est);
      next.brief(noLookNow);
      next.files(kindsNow);
      next.note(!!who);
      if (prev.el && prev.el.parentNode === actions) { if (next.el) prev.el.replaceWith(next.el); else prev.el.remove(); }
      else if (next.el) actions.prepend(next.el);
      cost = next;
      listInterview = listed;
      listIn = true;
      if (who) { drawFallback(); onPick(); } else {
        const privacy = host.querySelector('#req-new-files-privacy');
        if (privacy) privacy.replaceWith(privacyNote(listed, 'req-new-files-privacy'));
        buildWho();
      }
      usable = usableOf(bs);
      sayLook();
    };
  }

  function roundsOf(turns) {
    const latest = new Map();
    for (const t of turns) if (t.kind === 'answers') latest.set(t.payload.roundTurnId, t.payload.answers || []);
    let n = 0;
    return turns.filter((t) => t.kind === 'round').map((t) => ({
      turnId: t.id, n: ++n, turn: t, questions: t.payload.questions || [], note: t.payload.note || '',
      given: new Map((latest.get(t.id) || []).map((a) => [a.id, a])),
    }));
  }

  function questionCard(f, round, { revise = false } = {}) {
    let d = revise ? revDraft : draft;
    if (!d || d.roundTurnId !== round.turnId) {
      d = { roundTurnId: round.turnId, picks: {}, texts: {}, drafted: {} };
      for (const q of round.questions) {
        const a = revise && round.given ? round.given.get(q.id) : null;
        if (a && a.answer) { if (q.options.includes(a.answer)) d.picks[q.id] = a.answer; else d.texts[q.id] = a.answer; }
        else if (q.recommended) d.picks[q.id] = q.recommended;
      }
      if (revise) revDraft = d; else draft = d;
    }
    if (!d.drafted) d.drafted = {};
    if (!revise) chat.applyHelperDrafts(round, d);
    const count = h('span', { class: 'qanswered' });
    const recount = () => {
      const n = round.questions.filter((q) => d.picks[q.id] || d.texts[q.id]).length;
      count.textContent = `${n} of ${round.questions.length} answered`;
    };
    const answers = () => round.questions.map((q) => (d.texts[q.id] ? { id: q.id, text: d.texts[q.id] }
      : d.picks[q.id] ? { id: q.id, option: d.picks[q.id] } : null)).filter(Boolean);
    const post = (extra) => act(async () => {
      await api('POST', `/api/requirements/${f.seq}/answers`, { roundTurnId: round.turnId, ...extra, answers: answers() });
      if (revise) { revDraft = null; revising = null; focusLater = `change-${round.turnId}`; } else draft = null;
      await paint();
    });
    const foot = revise
      ? [h('button', { type: 'button', class: 'btn btn-sm req-revise-cancel',
        onclick: () => { revising = null; revDraft = null; focusNext = `change-${round.turnId}`; redraw(); } }, 'Cancel'),
        h('button', { type: 'button', class: 'btn btn-primary', onclick: () => post({}) }, 'Submit changes')]
      : [h('button', { type: 'button', class: 'btn btn-sm req-finish', onclick: () => act(async () => { await api('POST', `/api/requirements/${f.seq}/finish`, {}); await paint(); }) }, 'Finish now'),
        h('button', { type: 'button', class: 'btn btn-sm req-skip', onclick: () => post({ useRecommended: true }) }, 'Skip, use recommended'),
        h('button', { type: 'button', class: 'btn btn-primary', onclick: () => post({}) }, 'Submit')];
    const panel = h('div', { class: `qpanel req-q${revise ? ' req-revise' : ''}` },
      h('div', { class: 'qpanel-head' }, h('b', { text: revise ? `Change round ${round.n}` : 'Your turn' }),
        h('span', { class: 'qcount', text: plural(round.questions.length, 'question') }), stepMetaEl(round.turn, undefined, ' req-step-meta-head')),
      stepNotices(document, round.turn && round.turn.notices),
      round.note ? h('p', { class: 'hint req-q-note', text: round.note }) : null,
      ...round.questions.map((q, i) => {
        const buttons = q.options.map((o, k) => h('button', { type: 'button', class: 'qopt', 'data-key': KEYS[k], 'data-ui': `q-${round.turnId}-${i}-${k}`,
          'aria-pressed': d.picks[q.id] === o && !d.texts[q.id] ? 'true' : 'false' },
          h('span', { class: 'qopt-txt', text: o }), o === q.recommended ? h('span', { class: 'qrec', text: 'Recommended' }) : null));
        const free = h('input', { class: 'qfree', type: 'text', value: d.texts[q.id] || '', placeholder: 'Or type your own answer…', 'aria-label': `Your own answer to: ${q.question}` });
        const why = !revise && d.drafted[q.id] != null ? chat.draftWhy(d.drafted[q.id], q.id) : '';
        const chip = revise ? null : h('div', { class: 'req-help-drafted-row', hidden: d.drafted[q.id] == null },
          h('span', { class: 'req-help-drafted' }, 'drafted by Worca',
            h('button', { type: 'button', class: 'req-help-drafted-x', 'aria-label': `Clear Worca's draft for question ${i + 1}`, 'data-ui': `undraft-${round.turnId}-${i}`,
              onclick: () => {
                delete d.drafted[q.id];
                delete d.texts[q.id];
                if (q.recommended) d.picks[q.id] = q.recommended; else delete d.picks[q.id];
                free.value = '';
                sync();
                (buttons[Math.max(0, q.options.indexOf(q.recommended))] || buttons[0]).focus();
              } }, icon(ICONS.remove, { size: 12 }))),
          why ? h('p', { class: 'hint req-help-draft-why', text: `Worca's draft: ${why}` }) : null);
        const sync = () => {
          buttons.forEach((b, k) => { const on = !d.texts[q.id] && d.picks[q.id] === q.options[k]; b.setAttribute('aria-pressed', on ? 'true' : 'false'); b.classList.toggle('sel', on); });
          free.classList.toggle('has', !!d.texts[q.id]);
          if (chip) chip.hidden = d.drafted[q.id] == null;
          recount();
        };
        buttons.forEach((b, k) => b.addEventListener('click', () => { d.picks[q.id] = q.options[k]; delete d.texts[q.id]; delete d.drafted[q.id]; free.value = ''; sync(); }));
        free.addEventListener('input', () => { const v = free.value.trim(); if (v) { d.texts[q.id] = v; delete d.picks[q.id]; } else delete d.texts[q.id]; delete d.drafted[q.id]; sync(); });
        queueMicrotask(sync);
        const qtext = h('div', { class: 'qtext', id: `qtext-${round.turnId}-${i}` }, h('span', { class: 'qn', text: String(i + 1) }), q.question);
        return h('div', { class: 'qblock' },
          revise ? qtext : h('div', { class: 'req-qhead' }, qtext, h('button', { type: 'button', class: 'link-btn req-help-ask', 'data-ui': `help-${round.turnId}-${i}`, 'aria-describedby': `qtext-${round.turnId}-${i}`,
            onclick: () => chat.helpMeAnswer(f, round, q, i) }, 'Help me answer')),
          q.why || q.source ? h('div', { class: 'hint req-why' }, q.source ? h('span', { class: 'req-why-src', text: `From ${q.source}: ` }) : null, q.why || '') : null,
          h('div', { class: 'qopts' }, ...buttons), chip, free);
      }),
      h('div', { class: 'qpanel-foot' }, count, ...foot));
    recount();
    return panel;
  }

  function stepMetaEl(item, opts, extra = '') {
    const words = stepMeta(item, opts);
    return words ? h('span', { class: `hint req-step-meta${extra}`, text: words }) : null;
  }
  const looksAsRow = (t) => t.kind === 'orientation' && !['brief', 'off', 'no-git', 'no-repo'].includes(t.payload && t.payload.skipped);
  function showLook() {
    const folded = host.querySelector('.req-orient');
    if (folded) folded.open = true;
    ui.orientOpen = true;
    redraw();
    const card = host.querySelector('.req-orient, [data-ui="knows"]');
    if (card && typeof card.scrollIntoView === 'function') card.scrollIntoView({ block: 'nearest' });
  }
  function lookRow(t) {
    const p = t.payload || {};
    const nFiles = Array.isArray(p.files) ? p.files.length : 0;
    const first = p.skipped ? '' : firstSentence(p.summary);
    return h('div', { class: 'req-step req-step-look', 'data-look': t.id },
      h('div', { class: 'req-round-head' }, h('span', { class: 'req-round-n', text: nFiles ? `Code look · ${plural(nFiles, 'file')}` : 'Code look' }), stepMetaEl(t)),
      stepNotices(document, t.notices),
      first ? h('p', { class: 'req-step-first', text: first }) : null,
      first ? h('button', { type: 'button', class: 'link-btn', 'data-ui': 'look-show', onclick: showLook }, 'Show what it found') : null);
  }
  function switchRow(t) {
    const p = t.payload || {};
    const at = when(t.at);
    return h('p', { class: 'hint req-step req-step-switch', text:
      `You switched this feature to ${t.modelLabel || p.model} on ${engineLabel(p.engine || 'claude')}${at ? ` · ${at}` : ''}` });
  }
  function earlierRounds(f, rounds, turns = []) {
    const open = !isLocked(f);
    const shown = rounds.filter((r) => !(f.pending && r.turnId === f.pending.turnId));
    const steps = [
      ...shown.map((r) => ({ id: r.turnId, el: roundRow(f, r, open) })),
      ...turns.filter(looksAsRow).map((t) => ({ id: t.id, el: lookRow(t) })),
      ...turns.filter((t) => t.kind === 'model' && t.payload && t.payload.model).map((t) => ({ id: t.id, el: switchRow(t) })),
    ].sort((a, b) => a.id - b.id);
    if (!steps.length) return null;
    return h('section', { class: 'card req-rounds' }, h('h3', { text: shown.length ? 'Earlier rounds' : 'Steps' }), ...steps.map((s) => s.el));
  }
  function roundRow(f, r, open) {
    return h('div', { class: 'req-round', 'data-round': r.turnId },
        h('div', { class: 'req-round-head' }, h('span', { class: 'req-round-n', text: `Round ${r.n}` }),
          open && r.questions.length && revising !== r.turnId
            ? h('button', { type: 'button', class: 'hint req-link req-change', 'data-ui': `change-${r.turnId}`, 'aria-label': `Change round ${r.n}`,
              onclick: () => { revising = r.turnId; revDraft = null; focusNext = `q-${r.turnId}-0-0`; redraw(); } }, 'Change')
            : null, stepMetaEl(r.turn)),
        stepNotices(document, r.turn && r.turn.notices),
        r.note ? h('p', { class: 'hint req-round-note', text: r.note }) : null,
        ...r.questions.map((q) => {
          const a = r.given.get(q.id);
          return h('div', { class: 'req-round-q' },
            h('div', { class: 'req-round-qt', text: q.question }),
            h('div', { class: 'req-round-answer' }, a ? `→ ${a.answer}` : 'Not answered',
              a && a.recommended ? ' ' : null, a && a.recommended ? h('code', { text: 'recommended' }) : null));
        }));
  }

  function readingLine(f) {
    const list = (f.attachments || []).filter(Boolean);
    const getting = list.filter((a) => a.status === 'downloading');
    const reading = list.filter((a) => a.status === 'reading').length;
    if ((!getting.length && !reading) || (Number(f.rounds) || 0) > 0 || f.pending) { readingEl = null; return null; }
    if (!readingEl) readingEl = h('p', { class: 'req-reading', role: 'status' }, h('span', { class: 'badge blue' }), ' ', h('span', { class: 'hint' }));
    const from = (getting.find((a) => a.from) || {}).from || null;
    const words = getting.length ? `Getting ${plural(getting.length, 'file')} from ${from ? from.key : 'the tracker'}…` : `Reading ${plural(reading, 'file')}…`;
    const hint = getting.length ? `Worca gets the files from ${from && from.tracker ? from.tracker : 'the tracker'} and reads them first, then shows round 1.`
      : 'Worca reads the files first, then shows round 1.';
    const badgeEl = readingEl.querySelector('.badge');
    const hintEl = readingEl.querySelector('.hint');
    if (badgeEl.textContent !== words) badgeEl.textContent = words;
    if (hintEl.textContent !== hint) hintEl.textContent = hint;
    return readingEl;
  }

  function conversation(f, turns, rounds, moved = null) {
    const working = isWorking(f);
    const open = !isLocked(f);
    let rev = null;
    if (revising != null) {
      rev = rounds.find((r) => r.turnId === revising && r.questions.length) || null;
      if (!rev) { revising = null; revDraft = null; }
    }
    const hasStarts = (f.starts || []).length > 0;
    const card = !open ? null
      : rev ? questionCard(f, rev, { revise: true })
        : f.pending ? questionCard(f, { ...f.pending, n: rounds.find((r) => r.turnId === f.pending.turnId)?.n, turn: rounds.find((r) => r.turnId === f.pending.turnId)?.turn })
          : buildCardShown(f) ? buildCard(f)
            : f.state === 'decide' || decideNeeded(f) ? decideCard(f)
              : null;
    return h('div', { class: 'req-left' },
      hasStarts ? runsCard(f) : null,
      hasStarts && (f.changedSinceStart || []).length ? changedNotice(f) : null,
      f.status === 'archived' ? h('p', { class: 'hint req-note', text: 'This feature is archived. Restore it to continue.' }) : null,
      readingLine(f) || (working ? h('p', { class: 'hint req-working', text: f.status === 'looking' ? 'Worca is doing the code look…' : 'Worca is thinking…' }) : null),
      open && f.lastError ? errorBlock(f, turns, rounds) : null,
      card,
      moved,
      earlierRounds(f, rounds, turns),
      f.brief ? knowsCard(f, turns) : orientationBox(f, turns));
  }

  function errorBlock(f, turns, rounds) {
    const retry = h('button', { type: 'button', class: 'btn btn-sm req-retry', onclick: () => act(async () => { await api('POST', `/api/requirements/${f.seq}/retry`, {}); await paint(); }) }, 'Try again');
    const last = turns.filter((t) => !/^(file|export|import)$/.test(t.kind)).at(-1);
    if (!last || last.kind !== 'error' || !last.payload || last.payload.code !== 'NOT_READY') {
      return h('div', { class: 'req-error form-msg err' }, f.lastError, ' ', retry);
    }
    return notReadyBlock(f, { title: last.payload.job === 'look' ? 'Code look stopped' : `Round ${rounds.length + 1} stopped`, item: last,
      message: last.payload.message || f.lastError, docsUrl: last.payload.docsUrl, retry });
  }
  function notReadyBlock(f, { title, item, message, docsUrl, retry, cls = 'req-error', locked = false }) {
    const safe = typeof docsUrl === 'string' && /^https?:\/\//i.test(docsUrl) ? docsUrl : null;
    const harness = item && item.engine ? engineLabel(item.engine) : null;
    return h('div', { class: `${cls} form-msg err`, role: 'status' },
      h('div', { class: 'req-round-head' }, h('b', { class: 'req-error-title', text: title }), stepMetaEl(item, { error: true })),
      h('p', { class: 'req-error-text', text: message }),
      h('div', { class: 'req-error-btns' },
        h('button', { type: 'button', class: 'btn btn-sm', 'data-ui': 'error-change-model', disabled: !!locked, onclick: (e) => { void openModelDialog(current && current.f.seq === f.seq ? current.f : f, e.currentTarget); } }, 'Change the model'),
        retry,
        safe ? h('a', { class: 'req-error-docs', href: safe, target: '_blank', rel: 'noopener noreferrer', text: `How to sign in to ${harness || 'the harness'}` }) : null));
  }

  function assumeToggle(f, a, { prefix = '', disabled = false, extraCls = '' } = {}) {
    const groupButtons = () => host.querySelectorAll(`[data-assume-toggle="${a.id}"] button`);
    const set = (status) => {
      if (assumePosting.has(a.id)) return;
      assumePosting.add(a.id);
      for (const b of groupButtons()) b.disabled = true;
      void act(async () => {
        try { await api('POST', `/api/requirements/${f.seq}/assumptions/${a.id}`, { status }); } finally { assumePosting.delete(a.id); }
        await paint();
      }).then(() => { for (const b of groupButtons()) if (!assumePosting.has(a.id)) b.disabled = disabled; });
    };
    const btn = (label, status, cls, key) => {
      const on = a.status === status;
      return h('button', { type: 'button', class: `${cls}${extraCls ? ` ${extraCls}` : ''}${on ? ' on' : ''}`, 'aria-pressed': on ? 'true' : 'false',
        'aria-label': `${label} ${a.id}`, 'data-ui': `${prefix}${key}-${a.id}`, disabled: disabled || assumePosting.has(a.id),
        onclick: () => set(on ? 'open' : status) }, label);
    };
    return h('div', { class: 'seg seg-sm req-toggle', role: 'group', 'aria-label': `Decide ${a.id}`, 'data-assume-toggle': a.id },
      btn('Confirm', 'confirmed', 'req-yes req-confirm', 'confirm'), btn('Reject', 'rejected', 'req-no req-reject', 'reject'));
  }

  const askableFiles = (f) => {
    const files = (f.attachments || []).filter((a) => a && (f.unaskedFiles || []).includes(a.id));
    return files.some((a) => a.status === 'reading') ? [] : files.filter((a) => a.status === 'done');
  };

  function decideCard(f) {
    const all = (f.spec && f.spec.assumptions) || [];
    const waitingIds = f.unaskedRejections || [];
    const fileNames = askableFiles(f).map((a) => a.name);
    const post = (path, body) => act(async () => { await api('POST', `/api/requirements/${f.seq}/${path}`, body); await paint(); });
    const askItems = [...waitingIds, ...fileNames];
    const askLabel = fileNames.length
      ? `Ask about ${askItems.length <= 2 ? andList(askItems) : `${askItems[0]} and ${askItems.length - 1} more`}`
      : `Done, ask about ${waitingIds[0]}${waitingIds.length > 1 ? ` and ${waitingIds.length - 1} more` : ''}`;
    const askBtn = askItems.length ? h('button', { type: 'button', class: 'btn btn-primary', 'data-ui': 'follow-up', onclick: () => post('follow-up', {}) }, askLabel) : null;
    if (!all.length) {
      const done = h('p', { class: 'hint req-note', text: 'The interview is done. Edit the spec on the right; every change is kept.' });
      return askBtn ? h('section', { class: 'qpanel req-decide', 'aria-label': fileNames.length === 1 ? 'Ask about the new file' : 'Ask about the new files' },
        done, h('div', { class: 'qpanel-foot' }, askBtn)) : done;
    }
    const open = all.filter((a) => a.status === 'open');
    const waiting = all.filter((a) => a.status === 'rejected' && waitingIds.includes(a.id));
    const rest = all.filter((a) => !open.includes(a) && !waiting.includes(a));
    const rejected = all.filter((a) => a.status === 'rejected').length;
    const row = (a) => h('div', { class: `req-arow ${a.status}`, 'data-decide': a.id },
      h('code', { class: 'req-id', text: a.id }),
      h('span', { class: 'req-arow-text', text: a.text }),
      assumeToggle(f, a, { prefix: 'decide-' }));
    return h('section', { class: 'qpanel req-decide', 'aria-label': 'Decide the assumptions' },
      h('div', { class: 'qpanel-head' }, icon(ICONS.ask, { size: 17, width: 1.8 }), h('b', { text: 'Decide the assumptions' }),
        h('span', { class: 'qcount', text: `${open.length} of ${all.length} left` })),
      h('p', { class: 'hint req-decide-note', text: 'Worca filled these gaps itself. Confirm what is right, reject what is not: a rejected one is asked again in one short round.' }),
      h('div', { class: 'req-arows' }, ...open.map(row), ...waiting.map(row), ...(ui.decideMore ? rest.map(row) : [])),
      rest.length ? h('button', { type: 'button', class: 'hint req-link req-decide-more', 'aria-expanded': ui.decideMore ? 'true' : 'false', 'data-ui': 'decide-more',
        onclick: () => { ui.decideMore = !ui.decideMore; focusNext = 'decide-more'; redraw(); } }, ui.decideMore ? 'Show fewer' : `Show the other ${rest.length}`) : null,
      h('div', { class: 'qpanel-foot' },
        h('span', { class: 'qanswered', text: `${all.length - open.length} decided · ${rejected} rejected` }),
        open.length ? h('button', { type: 'button', class: 'btn btn-sm', 'data-ui': 'confirm-all', onclick: () => post('assumptions', { confirmOpen: true }) },
          `Confirm the ${open.length} left`) : null,
        askBtn));
  }

  const decideNeeded = (f) => !f.pending && f.status === 'done'
    && (((f.spec && f.spec.assumptions) || []).some((a) => a.status === 'open') || (f.unaskedRejections || []).length > 0
      || askableFiles(f).length > 0);

  const buildCardShown = (f) => f.state === 'ready' && !isLocked(f) && !f.pending && revising == null;

  function choiceOf(f) {
    let c = choices.get(f.seq);
    if (!c) {
      const last = (f.starts || [])[0];
      c = { workflowId: (last && last.workflowId) || AUTO_WORKFLOW_ID, sourceBranch: (last && last.sourceBranch) || '', open: false };
      choices.set(f.seq, c);
    }
    return c;
  }
  const nextVersion = (f) => ((((f.starts || [])[0]) || {}).version || 0) + 1;
  const projectPath = (f) => (f.scopeType === 'project' ? targets.projects.find((p) => p.key === f.scopeKey)?.path || null : null);
  const setupProjectDir = (f) => (f.scopeType === 'workspace'
    ? (targets.workspaces.find((w) => w.id === f.scopeKey)?.projectPaths || [])[0] || null : projectPath(f));
  const workflowName = (id) => (id === AUTO_WORKFLOW_ID ? AUTO_WORKFLOW_NAME : (Array.isArray(workflows) && workflows.find((w) => w.id === id)?.name) || id);
  const redrawBuild = () => { if (current && host.querySelector('.req-build')) redraw(); };
  function loadWorkflows() {
    if (workflows == null) {
      workflows = 'loading';
      workflowsP = api('GET', '/api/workflows').then((d) => { workflows = d.workflows.filter((w) => w && w.id && forBuilds(w.id)); workflowsFailed = false; })
        .catch(() => { workflows = []; workflowsFailed = true; }).finally(() => { workflowsP = null; redrawBuild(); });
    }
    return workflowsP || Promise.resolve();
  }
  function loadBuildOptions(f) {
    void loadWorkflows();
    const dir = projectPath(f);
    if (dir && !branchLists.has(dir)) {
      branchLists.set(dir, 'loading');
      api('GET', `/api/branches?projectDir=${encodeURIComponent(dir)}`)
        .then((d) => { branchLists.set(dir, { branches: d.branches || [], current: d.current || null }); },
          () => { branchLists.set(dir, { branches: [], current: null }); }).then(redrawBuild);
    }
  }
  const effectiveWorkflow = (c) => (workflowsFailed ? AUTO_WORKFLOW_ID : c.workflowId || AUTO_WORKFLOW_ID);
  function buildChoices(f, c, chipBranch) {
    const opt = (value, text) => h('option', { value, text });
    const wfs = Array.isArray(workflows) ? workflows : [];
    const wf = h('select', { id: 'req-build-wf', 'data-ui': 'build-workflow' }, opt(AUTO_WORKFLOW_ID, AUTO_WORKFLOW_NAME), ...wfs.map((w) => opt(w.id, w.name || w.id)),
      c.workflowId !== AUTO_WORKFLOW_ID && !wfs.some((w) => w.id === c.workflowId) ? opt(c.workflowId, c.workflowId) : null);
    wf.value = c.workflowId;
    wf.addEventListener('change', () => { c.workflowId = wf.value || AUTO_WORKFLOW_ID; redraw(); });
    let branch;
    if (f.scopeType === 'workspace') {
      branch = h('input', { type: 'text', id: 'req-build-branch', 'data-ui': 'build-branch', value: c.sourceBranch,
        placeholder: "Branch for every project (empty: each project's default)", 'aria-label': 'Branch for every project' });
      branch.addEventListener('input', () => { c.sourceBranch = branch.value.trim(); chipBranch.textContent = `Branch from · ${c.sourceBranch || 'default'}`; });
    } else {
      const list = branchLists.get(projectPath(f));
      const known = list && list !== 'loading' ? list : { branches: [], current: null };
      branch = h('select', { id: 'req-build-branch', 'data-ui': 'build-branch' },
        opt('', known.current ? `Project default (${known.current})` : 'Project default'), ...known.branches.map((b) => opt(b, b)),
        c.sourceBranch && !known.branches.includes(c.sourceBranch) ? opt(c.sourceBranch, c.sourceBranch) : null);
      branch.value = c.sourceBranch;
      branch.addEventListener('change', () => { c.sourceBranch = branch.value; redraw(); });
    }
    return h('div', { class: 'req-build-choices' },
      h('div', { class: 'req-build-field' }, h('label', { for: 'req-build-wf', text: 'Workflow' }), h('div', { class: 'select-wrap' }, wf),
        workflowsFailed ? h('span', { class: 'hint warn req-build-warn', role: 'status', text: 'Could not load workflows; Auto is used.' }) : null),
      h('div', { class: 'req-build-field' }, h('label', { for: 'req-build-branch', text: 'Branch from' }),
        f.scopeType === 'workspace' ? branch : h('div', { class: 'select-wrap' }, branch)));
  }
  const cannotGoDownload = (a) => `${a.name} cannot go with the run: ${a.error.reason ? `${String(a.error.reason)}.` : String(a.error.message || '')}`;

  function filesForRun(f) {
    const files = Array.isArray(f.attachments) ? f.attachments : [];
    const docs = Array.isArray(f.briefDocuments) ? f.briefDocuments : [];
    if (!files.length && !docs.length) return null;
    const on = files.filter((a) => a.sendWithRun).length + docs.filter((a) => a.sendWithEveryRun).length;
    const bad = [];
    const chip = (a, doc) => {
      const key = doc ? 'sendWithEveryRun' : 'sendWithRun';
      const sel = !!a[key];
      const reading = a.status === 'reading' || a.status === 'downloading';
      const stuck = !reading && unsendable(a);
      const why = stuck || reading ? `req-fpick-why-${a.id}` : null;
      const noBody = !!a.error && a.error.job === 'download';
      if (stuck) bad.push(h('p', { class: 'hint req-build-files-bad', id: why, text: noBody ? cannotGoDownload(a) : cannotGo(a.name) }));
      return h('button', { type: 'button', class: `req-fpick${sel ? ' on' : ''}${stuck ? ' bad' : ''}`, 'aria-pressed': sel ? 'true' : 'false',
        'aria-label': doc ? `Send ${a.name} with every run` : `Send ${a.name} with the run`, 'aria-describedby': why, 'data-ui': `fpick-${a.id}`,
        disabled: starting || reading || (stuck && !sel),
        onclick: () => {
          if (pickPosting.has(a.id)) return;
          pickPosting.add(a.id);
          void act(async () => {
            try { await api('PATCH', a.href, { [key]: !sel }); } finally { pickPosting.delete(a.id); }
            await paint();
          });
        } },
      icon(stuck ? ICONS.warn : sel ? ICONS.check : ICONS.plus, { size: 13, width: sel && !stuck ? 2.6 : 2.2 }),
      h('span', { class: 'req-fpick-name', text: a.name }),
      reading ? [' ', h('span', { class: 'req-fpick-state', id: why, text: a.status === 'downloading' ? 'Downloading…' : 'Reading…' })] : null);
    };
    const told = [...files, ...docs].filter((a) => (a.mentions || []).length).map((a) => `${a.name} (${a.mentions.join(', ')})`);
    return h('div', { class: 'req-build-files', role: 'group', 'aria-labelledby': 'req-build-files-h' },
      h('div', { class: 'req-build-files-head' }, h('h4', { id: 'req-build-files-h', text: 'Files for the run' }),
        h('span', { class: 'hint', text: `${on} of ${files.length + docs.length} go with it · click a file to add or leave it out` })),
      files.length ? h('div', { class: 'req-fpicks' }, ...files.map((a) => chip(a, false))) : null,
      docs.length ? h('div', { class: 'req-fpicks' }, h('span', { class: 'req-fpick-group', text: 'From the brief' }), ...docs.map((a) => chip(a, true))) : null,
      ...bad,
      h('p', { class: 'hint req-build-files-note' }, 'Left out, a file still shaped the spec through what Worca took from it.',
        told.length ? ` The spec mentions ${andList(told)}.` : null));
  }
  function buildCard(f) {
    const c = choiceOf(f);
    if (c.open) loadBuildOptions(f);
    else if (c.workflowId !== AUTO_WORKFLOW_ID) void loadWorkflows();
    const version = nextVersion(f);
    const total = (f.readiness && f.readiness.total) || READY_CHECKS;
    const chipBranch = h('span', { class: 'chip', text: `Branch from · ${c.sourceBranch || 'default'}` });
    return h('section', { class: 'card req-build', 'aria-label': 'Ready to build' },
      h('div', { class: 'req-build-main' },
        h('h3', { text: 'Ready to build' }),
        h('p', {}, `All ${total} checks pass. Starting saves this spec as version ${version} and starts a run on `, h('b', { text: targetName(f) }),
          ' with it as the task. The run plans, builds and reviews; its cost counts toward your limit like any run.'),
        h('div', { class: 'req-build-chips' },
          h('span', { class: 'chip', text: `Workflow · ${workflowName(effectiveWorkflow(c))}` }), chipBranch,
          h('button', { type: 'button', class: 'hint req-link', 'data-ui': 'build-change', 'aria-expanded': c.open ? 'true' : 'false',
            'aria-label': 'Change the workflow and branch',
            onclick: () => { c.open = !c.open; focusNext = c.open ? 'build-workflow' : 'build-change'; redraw(); } }, 'Change')),
        c.open ? buildChoices(f, c, chipBranch) : null,
        workflowsFailed && !c.open ? h('p', { class: 'hint warn req-build-warn', role: 'status', text: 'Could not load workflows; only Auto is offered.' }) : null,
        filesForRun(f), reportRow(f, 'card')),
      h('button', { type: 'button', class: 'btn btn-primary req-build-go', 'data-ui': 'start-go', 'data-start': '', disabled: starting,
        onclick: (e) => startFlow(f, { trigger: e.currentTarget }) }, runIcon(document), 'Start in Worca'));
  }

  function runsCard(f) {
    const starts = f.starts || [];
    const r = f.readiness || {};
    const changed = (f.changedSinceStart || []).length > 0;
    const build = starts.reduce((sum, s) => sum + (Number(s.run && s.run.costUsd) || 0), 0);
    const req = Number(f.costUsd) || 0;
    const reqWord = totalCostWord(req, f);
    const row = (s) => {
      const early = Array.isArray(s.failing) && s.failing.length > 0;
      const label = h('span', { class: 'req-run-label', title: early && s.reason ? s.reason : null,
        text: `Run · spec v${s.version}${early ? ' · started before Ready' : ''}` });
      const over = s.noteOverrides ? h('span', { class: 'hint req-run-override', text: 'Overrode the spec' }) : null;
      if (!s.run) {
        return h('div', { class: 'req-run-row gone' }, h('span', { class: 'req-run-main' }, label, over, h('span', { class: 'hint', text: 'Run not found' })));
      }
      return h('a', { class: 'req-run-row', href: s.run.href || `#running/${s.runId}` },
        runPill(s.run), h('span', { class: 'req-run-main' }, label, over),
        h('span', { class: 'req-run-cost', text: usd(s.run.costUsd) }), h('span', { class: 'req-run-go', 'aria-hidden': 'true', text: '→' }));
    };
    const noteBlock = (s) => {
      if (!s.note) return null;
      const long = s.note.length > NOTE_CLAMP, open = ui.notesOpen.has(s.runId);
      return h('div', { class: 'req-run-note' }, h('p', { class: `req-run-note-text${long && !open ? ' clamped' : ''}`, text: s.note }),
        long ? h('button', { type: 'button', class: 'link-btn', 'data-ui': 'run-note-more', 'aria-expanded': String(open),
          onclick: () => { ui.notesOpen[open ? 'delete' : 'add'](s.runId); redraw(); } }, open ? 'Show less' : 'Show more') : null);
    };
    return h('section', { class: 'card req-runs', 'aria-label': 'Runs from this feature' },
      h('div', { class: 'req-card-head' }, h('h3', { text: 'Runs from this feature' }),
        h('button', { type: 'button', class: 'btn btn-sm', 'data-ui': 'start-again', 'data-start': '',
          disabled: !changed || isLocked(f) || starting || !(r.ok || r.overridable),
          title: changed ? null : 'Nothing changed since the last start',
          onclick: (e) => startFlow(f, { trigger: e.currentTarget }) }, runIcon(document), `Start again with v${nextVersion(f)}`)),
      h('div', { class: 'req-run-rows' }, ...starts.flatMap((s) => [row(s), noteBlock(s)])),
      reportRow(f, 'runs'),
      h('p', { class: 'hint req-run-total' }, `Total for ${f.id} so far: `, h('code', { text: `${f.anyEstimated && req > 0 ? '≈' : ''}${usd(req + build)}` }),
        ` (requirements ${reqWord} + build ${usd(build)})`));
  }

  function changeLine(c) {
    const del = (t) => h('del', { class: 'req-del', text: t });
    const ins = (t) => h('ins', { class: 'req-ins', text: t });
    const both = (a, b) => [a ? del(a) : null, a && b ? ' ' : null, b ? ins(b) : null];
    let kids;
    if (c.kind === 'file') {
      kids = ['File: ', c.change === 'removed' ? del(c.name) : h('b', { text: c.name }),
        c.change === 'added' ? ' goes with the run now.' : c.change === 'removed' ? ' no longer goes with the run.' : ' was replaced with a newer version.'];
    } else if (c.kind === 'goal') kids = [`${c.field === 'measure' ? 'Success measure' : 'Goal'}: `, ...both(c.before, c.after)];
    else if (c.kind === 'section') {
      const items = [...(c.removed || []).map(del), ...(c.added || []).map(ins)];
      kids = [`${sectionTitle(c.section)}: `, ...items.flatMap((x, i) => (i ? [' ', x] : [x]))];
    } else {
      const id = h('code', { class: 'req-id', text: c.id });
      kids = c.change === 'added' ? [id, ' added: ', ins(c.after || '')]
        : c.change === 'removed' ? [id, ' removed: ', del(c.before || '')]
          : [id, ' ', ...both(c.before, c.after)];
    }
    return h('div', { class: 'req-change-line' }, ...kids);
  }
  function changedNotice(f) {
    const v = f.starts[0].version;
    const undo = () => act(async () => {
      if (!window.confirm(`Undo your changes since build v${v}? The spec goes back to the one that run started with.`)) return;
      await api('POST', `/api/requirements/${f.seq}/revert`, { version: v });
      await paint();
    });
    return h('section', { class: 'req-changed', 'aria-label': 'Changed since the run started' },
      icon(ICONS.warn, { size: 18 }),
      h('div', { class: 'req-changed-body' },
        h('b', { text: 'Changed since the run started' }),
        ...f.changedSinceStart.map(changeLine),
        h('p', { text: `The running build still works from v${v}; it does not see this change.` }),
        f.changedSinceStart.some((c) => c.kind === 'file') ? h('p', { class: 'req-changed-files',
          text: "Undo puts the spec and the files' Send switches back. A removed or replaced file stays as it is now, and so do the documents' switches." }) : null,
        h('div', { class: 'req-actions' },
          h('button', { type: 'button', class: 'btn btn-sm', 'data-ui': 'revert', disabled: isLocked(f), onclick: undo }, 'Undo my changes'))));
  }

  function sectionBlock(f, key, title, ro = false) {
    const s = f.spec;
    const edited = !ro && !!s.edited?.[key];
    const working = isLocked(f);
    let body;
    if (editing === key && !ro) {
      const isGoal = key === 'goal';
      const a = isGoal ? h('input', { type: 'text', value: s.goal.text, maxlength: String(ITEM_MAX), 'aria-label': 'Goal', 'data-ui': 'edit-a' }) : h('textarea', { rows: '5', 'aria-label': title, 'data-ui': 'edit-a' }, (s[key] || []).join('\n'));
      const b = isGoal ? h('input', { type: 'text', value: s.goal.measure, maxlength: String(ITEM_MAX), placeholder: 'Success measure', 'aria-label': 'Success measure', 'data-ui': 'edit-b' }) : null;
      if (ui.editVals && ui.editVals.key === key) { a.value = ui.editVals.a; if (b) b.value = ui.editVals.b; }
      body = h('div', { class: 'req-edit' }, a, b,
        h('div', { class: 'req-actions' },
          h('button', { type: 'button', class: 'btn btn-sm', onclick: () => { editing = null; ui.editVals = null; redraw(); } }, 'Cancel'),
          h('button', { type: 'button', class: 'btn btn-primary', onclick: () => act(async () => {
            await api('PUT', `/api/requirements/${f.seq}/spec/${key}`, { value: isGoal ? { text: a.value, measure: b.value } : a.value });
            editing = null; ui.editVals = null; await paint();
          }) }, 'Save')));
    } else if (key === 'goal') {
      body = s.goal.text ? h('div', {}, h('p', { text: s.goal.text }), s.goal.measure ? h('p', { class: 'hint', text: measureText(s.goal.measure) }) : null) : h('p', { class: 'hint', text: 'Not yet.' });
    } else {
      const list = s[key] || [];
      body = list.length ? h(key === 'flow' ? 'ol' : 'ul', {}, ...list.map((t) => h('li', { text: t }))) : h('p', { class: 'hint', text: 'Not yet.' });
    }
    return h('section', { class: 'req-sect', 'data-section': key },
      h('div', { class: 'req-sect-head' },
        h('h4', {}, title, edited ? h('span', { class: 'req-edited', text: ' · edited by you' }) : null),
        edited ? h('button', { type: 'button', class: 'btn btn-quiet btn-sm req-sect-edit req-rewrite', disabled: working, 'aria-label': `Let Worca rewrite ${title}`,
          onclick: () => act(async () => { await api('DELETE', `/api/requirements/${f.seq}/spec/${key}/edited`); await paint(); }) }, 'Let Worca rewrite this') : null,
        ro ? null : icoBtn('pencil', `Edit ${title}`, () => { editing = key; focusNext = 'edit-a'; redraw(); }, { disabled: working, 'data-ui': `edit-${key}` })),
      body);
  }

  function criteriaBlock(f, ro = false) {
    const working = isLocked(f);
    const adding = !ro && (ui.critOpen || !!ui.crit);
    const changedIds = new Map(ro ? [] : (f.changedSinceStart || []).filter((c) => c.kind === 'criterion' && c.change !== 'removed').map((c) => [c.id, c.change]));
    let input = null;
    let addBtn = null;
    if (adding) {
      input = h('input', { type: 'text', maxlength: String(ITEM_MAX), placeholder: 'Add a criterion: what a tester can check', 'aria-label': 'New acceptance criterion', 'data-ui': 'new-criterion' });
      input.value = ui.crit;
      input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') { e.preventDefault(); addBtn.click(); }
        else if (e.key === 'Escape') { e.preventDefault(); ui.critOpen = false; ui.crit = ''; input.value = ''; focusNext = 'add-criterion'; redraw(); }
      });
      addBtn = h('button', { type: 'button', class: 'btn btn-sm req-sect-edit', disabled: working,
        onclick: () => act(async () => {
          await api('POST', `/api/requirements/${f.seq}/criteria`, { text: input.value });
          input.value = ''; ui.crit = ''; ui.critOpen = false;
          await paint();
        }) }, 'Add');
    }
    const list = f.spec.criteria || [];
    return h('section', { class: 'req-sect', 'data-section': 'criteria' },
      h('div', { class: 'req-sect-head' }, h('h4', { text: 'Acceptance criteria' }),
        ro ? null : icoBtn('plus', 'Add a criterion', () => { ui.critOpen = true; focusNext = 'new-criterion'; redraw(); },
          { disabled: working, 'aria-expanded': adding ? 'true' : 'false', 'data-ui': 'add-criterion' })),
      list.length ? h('ul', { class: 'req-items' }, ...list.map((c) => h('li', { class: 'req-item', 'data-criterion': c.id },
        h('code', { text: c.id }), h('span', { class: 'req-item-text' }, c.text, srcTag(f, c.source)),
        changedIds.has(c.id) ? h('span', { class: 'hint req-changed-mark', text: changedIds.get(c.id) === 'added' ? 'new' : 'changed' }) : null,
        ro ? null : icoBtn('remove', `Remove ${c.id}`, () => act(async () => { await api('DELETE', `/api/requirements/${f.seq}/criteria/${c.id}`); await paint(); }),
          { disabled: working })))) : adding ? null : h('p', { class: 'hint', text: 'None yet.' }),
      adding ? h('div', { class: 'req-item req-add' }, input, addBtn) : null);
  }

  function assumptionsBlock(f, ro = false) {
    const working = isLocked(f);
    const list = f.spec.assumptions || [];
    return h('section', { class: 'req-sect', 'data-section': 'assumptions' },
      h('div', { class: 'req-sect-head' }, h('h4', { text: 'Assumptions' })),
      list.length ? null : h('p', { class: 'hint', text: 'None yet.' }),
      ...list.map((a) => h('div', { class: `req-item req-assume ${a.status}`, 'data-assumption': a.id },
        h('code', { text: a.id }), h('span', { class: 'req-item-text' }, a.text, srcTag(f, a.source)),
        ro ? h('span', { class: `badge ${a.status === 'confirmed' ? 'green' : a.status === 'rejected' ? 'red' : 'amber'}`, text: a.status })
          : assumeToggle(f, a, { disabled: working, extraCls: 'req-sect-edit' }))));
  }

  function specSwitch(f) {
    const n = nextVersion(f) - 1;
    const tab = (key, label) => {
      const on = ui.specTab === key;
      return h('button', { type: 'button', role: 'tab', class: on ? 'on' : null, 'aria-selected': on ? 'true' : 'false', tabindex: on ? '0' : '-1',
        'data-ui': `spec-tab-${key}`, onclick: () => { ui.specTab = key; focusNext = `spec-tab-${key}`; redraw(); } }, label);
    };
    const onKey = (e) => {
      if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return;
      e.preventDefault();
      ui.specTab = ui.specTab === 'draft' ? 'started' : 'draft';
      focusNext = `spec-tab-${ui.specTab}`;
      redraw();
    };
    return h('div', { class: 'seg seg-sm req-spec-switch', role: 'tablist', 'aria-label': 'Spec version', onkeydown: onKey },
      tab('draft', `v${nextVersion(f)} draft`), tab('started', `v${n} started`));
  }

  function specCard(f) {
    const latest = (f.starts || [])[0];
    const canSwitch = !!(latest && latest.spec && (f.changedSinceStart || []).length);
    if (!canSwitch) ui.specTab = 'draft';
    const ro = canSwitch && ui.specTab === 'started';
    const v = ro ? { ...f, spec: latest.spec } : f;
    const s = v.spec;
    const n = FOLDED.reduce((k, key) => k + (s[key] || []).length, 0);
    const titleOf = (key) => SECTIONS.find(([k]) => k === key)[1];
    const interviewing = f.status === 'your_turn' || f.status === 'thinking' || f.status === 'looking';
    return h('section', { class: 'card req-spec' },
      h('div', { class: 'req-card-head' }, h('h3', { text: 'Spec' }),
        canSwitch ? h('span', { class: 'hint req-spec-ver', text: ro ? `v${latest.version} is with the run, read-only` : `v${nextVersion(f)} draft · v${latest.version} is with the run` })
          : interviewing ? h('span', { class: 'hint', text: 'updates after every round' }) : null,
        canSwitch ? specSwitch(f) : null),
      sectionBlock(v, 'goal', 'Goal', ro), sectionBlock(v, 'actors', 'Actors', ro),
      criteriaBlock(v, ro), assumptionsBlock(v, ro),
      sectionBlock(v, 'openQuestions', 'Open questions', ro),
      ui.moreOpen ? FOLDED.map((k) => sectionBlock(v, k, titleOf(k), ro)) : null,
      h('button', { type: 'button', class: 'link-btn req-more', 'aria-expanded': ui.moreOpen ? 'true' : 'false', 'data-ui': 'spec-more',
        onclick: () => { ui.moreOpen = !ui.moreOpen; focusNext = 'spec-more'; redraw(); } },
      ui.moreOpen ? 'Hide flow, edge cases, rules and out of scope' : `Show flow, edge cases, rules and out of scope (${plural(n, 'item')})`));
  }

  async function startFlow(f, { override = false, trigger = null } = {}) {
    if (starting || dialog) return;
    if (choiceOf(f).workflowId !== AUTO_WORKFLOW_ID && (workflows == null || workflows === 'loading')) {
      await loadWorkflows();
      if (starting || dialog || seqShown !== f.seq) return;
      if (workflowsFailed) return;
    }
    if (override || (f.readiness && f.readiness.ok === false)) openStartDialog(f, failingChecks(f), trigger);
    else void openRunSetup(f, { trigger });
  }
  function postStart(f, extra = {}) {
    const c = choiceOf(f);
    const branch = String(c.sourceBranch || '').trim();
    return api('POST', `/api/requirements/${f.seq}/start`, { ...extra, workflowId: effectiveWorkflow(c), ...(branch ? { sourceBranch: branch } : {}),
      ...(linkOf(f) ? { reportBack: reportsBack(f.seq) } : {}) });
  }
  function started(f, data) {
    starting = false;
    const c = choices.get(f.seq);
    if (c) c.open = false;
    if (seqShown === f.seq) {
      paintNo += 1;
      if (data && data.feature && seqShown === data.feature.seq) { paintFeature(data.feature, data.turns || []); paintedKey = `feature/${seqShown}`; }
    // Why: Another feature is shown by now: its Start buttons were painted disabled and would stay so.
    } else redraw();
    openRun(data.runId);
  }
  const openRun = (runId) => {
    if (typeof deps.openRun === 'function') deps.openRun(runId);
    else location.hash = `#running/${runId}`;
  };

  async function putReason(f, reason) {
    const r = await api('PUT', `/api/requirements/${f.seq}/early-start-reason`, { reason });
    if (current && current.f.seq === f.seq) current = { ...current, f: { ...current.f, earlyStartReason: r.earlyStartReason ?? null } };
  }
  function openStartDialog(f, failing, trigger, { carry = null } = {}) {
    closeDialog(false);
    const kept = (current && current.f.seq === f.seq ? current.f : f).earlyStartReason || '';
    const openN = ((f.spec && f.spec.assumptions) || []).filter((a) => a.status === 'open').length;
    const assumptionsFail = failing.some((c) => c.key === 'assumptions');
    const who = (typeof deps.who === 'function' && deps.who()) || 'you';
    let busy = false;
    const area = h('textarea', { id: 'req-dlg-reason', rows: '3', maxlength: String(REASON_MAX), 'aria-required': 'true', 'aria-describedby': 'req-dlg-count' });
    const count = h('span', { class: 'hint req-dlg-count', id: 'req-dlg-count', text: `0 / ${REASON_MAX}` });
    const msg = h('p', { class: 'form-msg err req-dlg-msg', role: 'alert' });
    const go = h('button', { type: 'button', class: 'btn btn-primary', disabled: true },
      !carry ? 'Continue' : assumptionsFail && openN ? `Start with ${openN} open` : 'Start anyway');
    const sync = () => { count.textContent = `${area.value.length} / ${REASON_MAX}`; go.disabled = busy || !area.value.trim(); };
    area.value = kept;
    sync();
    area.addEventListener('input', sync);
    go.addEventListener('click', async () => {
      if (busy || !area.value.trim()) return;
      busy = true; starting = true; sync(); msg.textContent = '';
      let sent = false;
      try {
        const reason = area.value.trim();
        await putReason(f, reason);
        dlg.markClean();
        if (!carry) { starting = false; if (seqShown === f.seq) void openRunSetup(f, { trigger, reason }); return; }
        sent = true;
        const data = await postStart(f, { reason, ...carry });
        closeDialog(false);
        started(f, data);
      } catch (err) {
        starting = false;
        // Why: A live frame may have painted Start disabled meanwhile; a failed start sends no frame to undo it.
        redraw();
        msg.textContent = sent ? startErrText(err) : errText(err);
      } finally { busy = false; sync(); }
    });
    const card = h('section', { class: 'card req-dialog', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'req-dlg-title' },
      h('h2', { id: 'req-dlg-title', text: `Start ${f.id} before it's Ready?` }),
      h('p', { class: 'req-dlg-lead', text: failing.length === 1 ? 'One check does not pass yet:' : `${failing.length} checks do not pass yet:` }),
      h('div', { class: 'req-dlg-fail' },
        h('ul', {}, ...failing.map((c) => h('li', {}, icon(ICONS.circle, { label: 'Not passed' }),
          h('span', {}, h('b', { text: c.label || sentence(c.key) }), c.hint ? `: ${c.hint}` : '')))),
        assumptionsFail ? h('p', { text: 'The run treats open assumptions as confirmed: the build follows them as written.' }) : null),
      h('div', { class: 'field req-dlg-field' },
        h('label', { for: 'req-dlg-reason' }, 'Why start now? ', h('span', { class: 'opt', text: 'required, kept on the feature with your name' })),
        area, count),
      h('p', { class: 'hint req-dlg-who', text: `Recorded as: ${who} · started before Ready` }),
      reportRow(f, 'dialog'),
      msg,
      h('div', { class: 'req-dlg-btns' },
        h('button', { type: 'button', class: 'btn', onclick: () => { if (!busy) closeDialog(true); } }, 'Keep deciding'), go));
    const dlg = openModal(card, { trigger, first: area, canClose: () => !busy });
  }
  function askRunning(trigger) {
    return new Promise((resolve) => {
      const button = (name, text, yes, cls = '') => h('button', { type: 'button', class: `btn${cls}`, 'data-ui': name, text, onclick: () => { resolve(yes); closeDialog(!yes); } });
      const cancel = button('run-confirm-cancel', 'Cancel', false);
      openModal(h('section', { class: 'card req-dialog', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'req-run-title' },
        h('h2', { id: 'req-run-title', text: 'A run is already going' }), h('p', { text: RUN_IN_PROGRESS_TEXT }),
        h('div', { class: 'req-dlg-btns' }, cancel, button('run-confirm-go', 'Start another', true, ' btn-primary'))),
      { kind: 'decision', trigger, first: cancel, onClose: () => resolve(false) });
    });
  }
  async function openRunSetup(f, { trigger = null, reason = '' } = {}) {
    closeDialog(false);
    let confirmRunning = false;
    if (liveStart(f.starts)) {
      if (!await askRunning(trigger) || seqShown !== f.seq) return;
      confirmRunning = true;
    }
    const wfId = effectiveWorkflow(choiceOf(f));
    let handle = null;
    const confirm = async (overlay, { note = '', noteOverrides = false } = {}) => {
      const fields = { ...(overlay ? { overlay } : {}), ...(note ? { note, ...(noteOverrides ? { noteOverrides: true } : {}) } : {}),
        ...(confirmRunning ? { confirmRunning: true } : {}) };
      return send(fields, false);
    };
    const send = async (fields, consented) => {
      starting = true;
      for (const b of host.querySelectorAll('[data-start]')) b.disabled = true;
      try {
        const data = await postStart(f, { ...(reason ? { reason } : {}), ...fields, ...(consented ? { allowUnguardedEngine: true } : {}) });
        handle.close();
        started(f, data);
        return {};
      } catch (err) {
        starting = false;
        redraw();
        // Why: Without this, a late not-Ready answer opens this feature's dialog over another page.
        if (seqShown !== f.seq) return {};
        if (err && err.status === 409 && err.data && err.data.code === 'RUN_IN_PROGRESS') { confirmRunning = true; return { error: RUN_IN_PROGRESS_TEXT + START_AGAIN_TEXT }; }
        if (!consented && err && err.status === 409 && err.data && err.data.code === 'engine-refused' && err.data.overridable === true) {
          const yes = await asConfirm({ title: 'Start without some guardrails?', message: err.data.error || '', confirmLabel: 'Allow unguarded' });
          if (seqShown !== f.seq) return {};
          if (!yes) return { error: 'Start cancelled.' };
          return send(fields, true);
        }
        if (err && err.status === 409 && err.data && Array.isArray(err.data.failing)) {
          const now = current && current.f.seq === f.seq ? current.f : f;
          handle.close();
          openStartDialog(now, failingChecks(now, err.data.failing), host.querySelector(`[data-ui="${trigger && trigger.getAttribute ? trigger.getAttribute('data-ui') : ''}"]`) || trigger, { carry: fields });
          return {};
        }
        return { error: startErrText(err) };
      }
    };
    const checkNote = async (note, signal) => {
      const res = await api('POST', `/api/requirements/${f.seq}/note-check`, { note }, signal);
      return res && res.skipped ? { skipped: true } : { conflicts: res && Array.isArray(res.conflicts) ? res.conflicts : [] };
    };
    handle = openRunSetupOverlay({
      modal: { open: (card, o) => openModal(card, o), close: (restore) => closeDialog(restore) },
      workflowId: wfId, workflowName: workflowName(wfId), projectDir: setupProjectDir(f),
      scopeRef: { kind: f.scopeType === 'workspace' ? 'workspace' : 'project', ref: f.scopeKey, name: targetName(f) },
      fetchers: deps.setupFetchers || null, trigger, note: true, checkNote, onConfirm: confirm, onCancel: () => {},
      engines: deps.engineRows || (() => null),
    });
  }
  function openModal(card, { kind = 'form', trigger = null, first = null, canClose = () => true, page = false, onClose = null, state = () => '', isDirty = null, stops = () => false } = {}) {
    const wrap = h('div', { class: `viewer-modal req-dlg-wrap${page ? ' req-dlg-sheet' : ''}` }, card);
    const triggerUi = trigger && trigger.getAttribute ? trigger.getAttribute('data-ui') : null;
    let clean = state();
    const dirty = isDirty || (() => guard.changed() || state() !== clean);
    const guard = guardModal(wrap, { kind, close: () => closeDialog(true), busy: () => !canClose(), isDirty: dirty, stops });
    const markClean = () => { guard.markClean(); clean = state(); };
    const refill = (fn) => { const same = state() === clean; guard.fill(fn); if (same) clean = state(); };
    const onKey = (e) => {
      if (!guard.isTop()) return;
      trapTabKey(card, e, { radioGroups: true, wrapFrom: (n) => n.tagName === 'H2', yields: (n) => !!n.closest('.mdl-cols-pop') });
    };
    document.addEventListener('keydown', onKey);
    document.body.append(wrap);
    host.inert = true; host.setAttribute('inert', '');
    dlgGen += 1;
    dialog = { wrap, trigger, triggerUi, onKey, guard, canClose, page, onClose };
    guard.opened();
    syncExportInert();
    if (first) first.focus();
    return { markClean, refill };
  }
  let exportInert = [];
  function syncExportInert() {
    for (const el of exportInert) { el.inert = false; el.removeAttribute('inert'); }
    exportInert = [];
    if (!dialog || !dialog.page || host.closest('.hidden, [hidden]')) return;
    for (const el of document.body.children) {
      if (el === dialog.wrap || el.hasAttribute('inert') || el.matches('dialog[open]')) continue;
      el.inert = true; el.setAttribute('inert', '');
      exportInert.push(el);
    }
  }
  function releaseExport() { closeDialog(false); syncExportInert(); }
  function restoreFocus(trigger, triggerUi) {
    const el = trigger && trigger.isConnected ? trigger : triggerUi ? host.querySelector(`[data-ui="${triggerUi}"]`) : null;
    if (el && !el.disabled) el.focus();
  }
  function closeDialog(restore = true) {
    if (!dialog) return;
    const { wrap, trigger, triggerUi, onKey, guard, onClose } = dialog;
    dialog = null;
    dlgGen += 1;
    document.removeEventListener('keydown', onKey);
    guard.release();
    host.inert = false; host.removeAttribute('inert');
    syncExportInert();
    wrap.remove();
    syncSheetInert();
    if (restore) restoreFocus(trigger, triggerUi);
    if (onClose) onClose();
  }

  function readyPanel(f) {
    const r = f.readiness;
    if (!r || !Array.isArray(r.checks) || f.status === 'archived') return null;
    const hasStarts = (f.starts || []).length > 0;
    const same = hasStarts && !(f.changedSinceStart || []).length;
    const locked = isLocked(f) || starting || same;
    const cardStarts = buildCardShown(f) || hasStarts;
    return h('section', { class: 'card req-ready' },
      h('div', { class: 'req-card-head' }, h('h3', { text: 'Ready to start?' }), h('code', { text: `${r.passed} of ${r.total || READY_CHECKS}` })),
      h('ul', { class: 'req-checks' }, ...r.checks.map((c) => h('li', { class: `req-check${c.ok ? ' ok' : ''}`, 'data-check': c.key },
        icon(c.ok ? ICONS.check : ICONS.circle, { label: c.ok ? 'Passed' : 'Not yet', width: c.ok ? 2.4 : 2 }),
        h('span', { class: 'req-check-label', text: c.label }),
        !c.ok && c.hint ? h('span', { class: 'hint req-check-hint', text: c.hint }) : null))),
      h('div', { class: 'req-ready-foot' },
        h('span', { class: 'hint', text: 'Nothing is built until you start it.' }),
        h('div', { class: 'req-ready-btns' },
          r.overridable ? h('button', { type: 'button', class: 'link-btn req-start-anyway', 'data-ui': 'start-anyway', 'data-start': '', disabled: locked,
            onclick: (e) => startFlow(f, { override: true, trigger: e.currentTarget }) }, "Start before it's Ready…") : null,
          cardStarts ? null : h('button', { type: 'button', class: r.ok ? 'btn btn-primary btn-sm req-start' : 'btn btn-sm req-start', 'data-ui': 'start', 'data-start': '', disabled: !r.ok || locked,
            onclick: (e) => startFlow(f, { override: false, trigger: e.currentTarget }) }, runIcon(document), 'Start in Worca'))));
  }

  function looksOf(turns) {
    const looks = turns.filter((t) => t.kind === 'orientation' && !(t.payload && t.payload.skipped));
    const cost = looks.reduce((sum, t) => sum + (Number(t.costUsd) || 0), 0);
    const word = totalCostWord(cost, { unknownSteps: looks.filter((t) => t.costKind === 'unknown').length, anyEstimated: looks.some((t) => t.costKind === 'estimated') });
    return { looks, cost, word };
  }
  const postLook = (f) => act(async () => { await api('POST', `/api/requirements/${f.seq}/look`, {}); await paint(); });

  function orientationBox(f, turns) {
    const o = f.orientation;
    const lastLook = turns.filter((t) => t.kind === 'orientation').at(-1);
    const text = !o ? 'Not looked yet.'
      : o.skipped === 'brief' ? 'Worca has not done a code look for this feature.'
        : o.skipped === 'off' ? 'Code looks are turned off for this one (Your notes for Worca).'
          : o.skipped === 'no-git' ? `Worca did not do a code look: ${GIT_MISSING_TEXT}.`
            : o.skipped === 'no-repo' ? 'There is no repository to look at yet.'
              : o.skipped === 'engine' ? (lastLook && lastLook.notices && lastLook.notices[0]) || 'Worca did not do a code look: the harness cannot read the repo.'
                : o.skipped === 'failed' ? 'Worca could not do the code look this time; the interview runs without it.'
                  : o.summary || 'Nothing relevant found.';
    const { looks, cost, word } = looksOf(turns);
    const times = looks.length === 1 ? 'looked once' : looks.length === 2 ? 'looked twice' : `looked ${looks.length} times`;
    const nFiles = ((o && o.files) || []).length;
    const meta = looks.length ? [times, nFiles ? plural(nFiles, 'file') : null, cost > 0 || word === 'cost unknown' ? word : null].filter(Boolean).join(' · ') : null;
    return h('details', { class: 'card req-orient', open: ui.orientOpen },
      h('summary', {}, 'Code look: what Worca found', meta ? h('span', { class: 'hint req-orient-meta', text: meta }) : null),
      h('p', { text }),
      o && o.skipped === 'brief' ? h('div', { class: 'req-actions' },
        h('button', { type: 'button', class: 'btn btn-sm', 'data-ui': 'orient-look-again', 'data-needs-git': true, disabled: isLocked(f), onclick: () => postLook(f) }, 'Look again')) : null,
      o && o.files && o.files.length ? h('ul', { class: 'hint', 'data-min-level': 'advanced' }, ...o.files.map((p) => h('li', { text: p }))) : null);
  }

  function knowsCard(f, turns) {
    const b = f.brief;
    const o = f.orientation || null;
    const locked = isLocked(f);
    const lookOn = b.lookAtCode !== false;
    const looked = !!(o && !o.skipped);
    const to = briefPath(f.scopeType, f.scopeKey);
    let meta;
    let body;
    let foot = null;
    if (!looked) {
      const names = (Array.isArray(b.matches) ? b.matches : []).filter((m) => typeof m === 'string' && m);
      const more = names.length && Number.isInteger(b.matchesMore) && b.matchesMore > 0 ? b.matchesMore : 0;
      const subject = names.length ? (more ? `${names.join(', ')} and ${more} more` : andList(names)) : '';
      const isAre = names.length + more === 1 ? 'is' : 'are';
      const said = (f.attachments || []).length
        ? `Worca works from the ${targetName(f)} brief and the files below.${subject ? ` ${subject[0].toUpperCase()}${subject.slice(1)} ${isAre} described in the brief.` : ''} It has not done a code look for this feature.`
        : `Worca works from the ${targetName(f)} brief${names.length ? `: ${subject} ${isAre} described there.` : '.'} It has not done a code look for this feature.`;
      meta = ['from the ', briefLink(to), ` · ${ageOld(b.madeAt)}`];
      body = [h('p', { class: 'req-knows-text', text: said }),
        o && o.skipped === 'failed' ? h('p', { class: 'hint req-knows-failed', text: 'Worca could not do the code look this time.' }) : null];
      if (lookOn) {
        foot = [h('span', { class: 'hint', 'data-needs-git': true, text: 'Worth it when the feature touches something the brief only skims.' }),
          h('button', { type: 'button', class: 'btn btn-sm', 'data-ui': 'look-closer', 'data-needs-git': true, disabled: locked, onclick: () => postLook(f) },
            `Look closer${typeof f.lookCostUsd === 'number' ? ` · about ${usd(f.lookCostUsd)}` : ''}`)];
      }
    } else {
      const { word } = looksOf(turns);
      const nFiles = (Array.isArray(o.files) ? o.files : []).length;
      meta = [['brief + a code look', nFiles ? plural(nFiles, 'file') : null, word].filter(Boolean).join(' · ')];
      const add = () => act(async () => {
        await api('POST', `/api/requirements/${f.seq}/brief-addition`, {});
        focusNext = lookOn && gitOn() ? 'look-again' : 'knows';
        await paint();
        say(`Added to the product brief as “${areaLabel({ belongsTo: o.area || null, name: f.title })}”.`, 'ok');
      });
      const ofThisBrief = o.scopeType === f.scopeType && o.scopeKey === f.scopeKey && o.briefId != null && (b.id == null || o.briefId === b.id);
      body = [h('h4', { class: 'req-knows-look', text: 'Code look: what Worca found' }),
        h('p', { class: 'req-knows-text', text: o.summary || 'Nothing relevant found.' }),
        o.summary && !o.addedToBrief && ofThisBrief ? h('p', { class: 'hint req-knows-add' }, 'Not in the brief yet. ',
          h('button', { type: 'button', class: 'link-btn', 'data-ui': 'brief-add', disabled: locked, onclick: add }, 'Add this to the brief')) : null];
      if (lookOn) foot = [h('button', { type: 'button', class: 'btn btn-sm', 'data-ui': 'look-again', 'data-needs-git': true, disabled: locked, onclick: () => postLook(f) }, 'Look again')];
    }
    return h('section', { class: `card req-knows${looked ? ' req-knows-looked' : ''}`, 'aria-label': 'What Worca knows', 'data-ui': 'knows', tabindex: '-1' },
      h('div', { class: 'req-card-head' }, h('h3', { text: 'What Worca knows' }), h('span', { class: 'hint req-knows-meta' }, ...meta)),
      ...body,
      foot ? h('div', { class: 'req-knows-foot' }, ...foot) : null);
  }

  const asConfirm = async (plan) => {
    if (typeof deps.confirm === 'function') return !!(await deps.confirm(plan));
    return window.confirm(`${plan.title}\n\n${plan.message}`);
  };

  async function openModelDialog(f, trigger) {
    closeDialog(false);
    const gen = dlgGen;
    const [catalog, listed] = await Promise.all([loadCatalog(),
      api('GET', `/api/requirements?scopeType=${encodeURIComponent(f.scopeType)}&scopeKey=${encodeURIComponent(f.scopeKey)}`).catch(() => null)]);
    // Why: Else a late answer opens over another dialog, which then can no longer be closed.
    if (dlgGen !== gen || seqShown !== f.seq) return;
    if (!catalog) { say('The models could not be loaded. Try again.', 'err'); return; }
    const cur = (current && current.f.seq === f.seq ? current.f : f).model || null;
    const d = listed && listed.interview && listed.interview.default;
    let busy = false;
    const msg = h('p', { class: 'form-msg err req-dlg-msg', role: 'alert' });
    const dlg = modelDialog(document, {
      catalog, choice: cur, defaultChoice: d && d.model ? { engine: d.engine || 'claude', model: d.model, effort: d.effort || null } : null,
      fetchEstimate: estimateFor(null),
      onCancel: () => { if (!busy) closeDialog(true); },
      onSave: async (c, saveBtn) => {
        if (busy) return;
        const unchanged = cur && c.engine === cur.engine && c.model === cur.model && (c.effort || null) === (cur.effort || null);
        if (unchanged) { closeDialog(true); return; }
        busy = true; saveBtn.disabled = true; msg.textContent = '';
        try {
          const plan = cur ? switchConfirm({ from: cur, to: c, harnesses: catalog.harnesses, models: catalog.models, feature: current && current.f.seq === f.seq ? current.f : f }) : null;
          if (plan && !(await asConfirm(plan))) { busy = false; saveBtn.disabled = false; saveBtn.focus(); return; }
          await api('PUT', `/api/requirements/${f.seq}/model`, { engine: c.engine, model: c.model, effort: c.effort || null });
          busy = false;
          closeDialog(false);
          await paint();
          const chip = host.querySelector('[data-ui="model-btn"]');
          if (chip) chip.focus();
        } catch (err) {
          busy = false; saveBtn.disabled = false;
          msg.textContent = errText(err);
        }
      },
    });
    dlg.card.insertBefore(msg, dlg.card.querySelector('.req-dlg-btns'));
    openModal(dlg.card, { trigger, first: dlg.first, canClose: () => !busy });
  }

  const costButtonText = (f) => (!(Number(f.costUsd) > 0) && Number(f.unknownSteps) > 0 ? 'Cost unknown so far' : `${f.anyEstimated ? '≈' : ''}${usd(f.costUsd)} so far`);
  async function openCostDialog(f, trigger) {
    closeDialog(false);
    const gen = dlgGen;
    let data = null;
    try { data = await api('GET', `/api/requirements/${f.seq}/costs`); } catch { data = null; }
    if (dlgGen !== gen || seqShown !== f.seq) return;
    if (!data || !Array.isArray(data.rows)) { say('The costs could not be loaded. Try again.', 'err'); return; }
    const dlg = costDialog(document, { data, onClose: () => closeDialog(true) });
    openModal(dlg.card, { kind: 'viewer', trigger, first: dlg.first });
  }

  function header(f) {
    const save = () => act(async () => {
      try {
        const r = await api('POST', `/api/requirements/${f.seq}/save`, {});
        say(`Saved to ${r.path} (not committed).`, 'ok');
      } catch (err) {
        if (err.data?.error !== 'exists') throw err;
        if (!window.confirm(`${err.data.path} already exists. Replace it?`)) return;
        const r = await api('POST', `/api/requirements/${f.seq}/save`, { overwrite: true });
        say(`Saved to ${r.path} (not committed).`, 'ok');
      }
    });
    const copy = () => act(async () => {
      const res = await fetch(`/api/requirements/${f.seq}/markdown`);
      if (!res.ok) throw new Error(`Could not copy the Markdown (HTTP ${res.status}).`);
      await navigator.clipboard.writeText(await res.text());
      say('Copied as Markdown.', 'ok');
    });
    const archived = f.status === 'archived';
    const rounds = Number(f.rounds) || 0;
    const done = f.status === 'done' || !!f.readiness?.checks?.find((c) => c.key === 'interview')?.ok;
    return h('div', { class: 'req-head', 'data-req-feature': f.seq },
      h('div', { class: 'req-head-main' },
        h('div', { class: 'req-head-title' }, h('code', { class: 'req-id', text: f.id }), h('h2', { text: f.title }), stateMark(f)),
        h('div', { class: 'req-chips' },
          h('span', { class: 'chip', text: targetLabel(f) }),
          h('span', { class: 'chip', text: done ? `Interview done · ${plural(rounds, 'round')}` : `Round ${Math.min(rounds || 1, MAX_ROUNDS)} of ${MAX_ROUNDS}` }),
          h('button', { type: 'button', class: 'btn btn-sm req-cost-btn', 'data-ui': 'cost-btn', 'aria-haspopup': 'dialog',
            onclick: (e) => { void openCostDialog(f, e.currentTarget); } }, costButtonText(f)),
          f.modelLabel ? modelButton(document, f, (btn) => { void openModelDialog(f, btn); }) : null,
          (f.attachments || []).length ? h('span', { class: 'chip', text: plural(f.attachments.length, 'file') }) : null,
          f.savedPath ? h('span', { class: 'chip', text: `Saved as ${f.savedPath}` }) : null,
          exportChip(f)),
        exportDoneLine(f)),
      h('div', { class: 'req-head-tools' },
        h('button', { type: 'button', class: 'btn btn-sm req-help-toggle', 'aria-pressed': chat.isOpen(f.seq) ? 'true' : 'false', 'data-ui': 'helper-toggle',
          onclick: () => chat.toggleHelper(f) }, 'Feature chat'),
        menu('export', h('button', { type: 'button', class: 'btn btn-sm', 'data-ui': 'menu-export' }, 'Export', sharedIcon(document, 'chevron-down', 14)), [
          f.scopeType === 'project' ? menuItem('Save to specs/', save, { ui: 'mi-save' }) : null,
          menuItem('Copy Markdown', copy, { ui: 'mi-copy' }),
          h('a', { role: 'menuitem', class: 'menu-item req-menu-item', 'data-ui': 'mi-download', href: `/api/requirements/${f.seq}/markdown?download=1`, download: '' }, 'Download .md'),
          ...exportItems(f),
        ], exportArchNote(f)),
        menu('more', h('button', { type: 'button', class: 'req-ico', 'aria-label': 'More actions', title: 'More actions', 'data-ui': 'menu-more' },
          icon(ICONS.dots, { size: 18, fill: 'currentColor', stroke: 'none' })), [
          menuItem('Your notes for Worca', () => route(briefPath(f.scopeType, f.scopeKey)), { ui: 'mi-notes' }),
          f.brief && f.brief.lookAtCode === false ? null
            : menuItem(f.brief && !(f.orientation && !f.orientation.skipped) ? 'Look closer' : 'Look again', () => postLook(f),
              { disabled: isLocked(f), ui: 'mi-look', needsGit: true }),
          menuItem(archived ? 'Restore' : 'Archive', () => act(async () => {
            await api('POST', `/api/requirements/${f.seq}/archive`, archived ? { restore: true } : {});
            await paint();
          }), { disabled: !!f.busy, ui: 'mi-archive' }),
        ])));
  }

  function redraw() { if (current) paintFeature(current.f, current.turns); }

  function paintFeature(f, turns = []) {
    current = { f, turns };
    seqScope.set(Number(f.seq), scopeId(f));
    const focus = capture(f);
    const rounds = roundsOf(turns);
    const open = chat.isOpen(f.seq);
    const left = conversation(f, turns, rounds, open ? h('div', { class: 'req-moved' }) : null);
    const right = [readyPanel(f), filesCard(f), specCard(f)];
    if (open) left.querySelector('.req-moved').append(...right.filter(Boolean));
    paintHost(h('div', { class: 'req-page' },
      h('a', { href: '#requirements', class: 'hint req-back', onclick: (e) => { e.preventDefault(); route(''); } }, '← All features'),
      header(f),
      historyCard(f),
      h('div', { class: `req-cols${open ? ' with-helper' : ''}` }, left, open ? chat.helperPanel(f) : h('div', { class: 'req-right' }, ...right))));
    if (ui.editVals && ui.editVals.key !== editing) ui.editVals = null;
    const want = focusNext || focus;
    const sel = focusNext ? null : keptSel;
    focusNext = null;
    keptSel = null;
    if (want) {
      const el = host.querySelector(`[data-ui="${want}"]`);
      if (el && !el.disabled) {
        el.focus();
        if (sel && typeof el.setSelectionRange === 'function') { try { el.setSelectionRange(sel[0], sel[1], sel[2] || 'none'); } catch {} }
      }
    }
    if (focusLater) {
      const a = document.activeElement;
      const lost = !a || a === document.body || !a.isConnected;
      const el = host.querySelector(`[data-ui="${focusLater}"]`);
      if (!lost) focusLater = null;
      else if (el && !el.disabled) { el.focus(); focusLater = null; }
    }
    chat.showNewest(f);
  }

  const onDocClick = (e) => {
    if (!ui.menu) return;
    const t = e.target;
    if (t && typeof t.closest === 'function' && t.closest('[data-menu]') && host.contains(t)) return;
    setMenu(null);
  };
  document.addEventListener('click', onDocClick, true);
  const offGit = onGitChange(() => {
    if (paintedKey === 'new') { if (relook) relook(); } else if (paintedKey && paintedKey.startsWith('brief/')) void paint();
  });

  const leave = () => {
    releaseExport();
    syncSheetInert();
  };
  return { show, changed, leave, targetsChanged, importChanged, destroy: () => {
    paintNo += 1; closeDialog(false); offGit(); document.removeEventListener('click', onDocClick, true);
    if (sheetMq && typeof sheetMq.removeEventListener === 'function') sheetMq.removeEventListener('change', syncSheetInert);
    host.replaceChildren(); syncSheetInert();
  } };
}
