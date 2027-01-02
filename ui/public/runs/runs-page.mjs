import { actionError } from '../action-errors.mjs';
import { jsonFetch } from '../http.mjs';
import { mountRunsResize } from '../runs-resize.mjs';
import { VIEW_PR_LABEL, viewPrLabel } from '../../../src/shared/ship-words.mjs';
import {
  buildRunsModel, isFolded, isMemberOpen, isRowSelected, listLine, paintRings, RECENT_PAGE, renderRunsList, rowMenuPrs, rowTime, setFolded,
} from '../runs-list.mjs';
import { loadRunsView, saveRunsView, viewChip, viewMenuItems } from '../runs-view-menu.mjs';
import { barModel, createRunsSelection, inParts, labelTargets, pipelineTargets, rangeKeys, rowTarget } from '../runs-selection.mjs';
import { planBulk, skipText } from '../../../src/shared/run-bulk.mjs';
import { isMac, keyHint, LIST_FIELD, listKeyAction } from '../list-keys.mjs';
import { openKeysSheet } from '../keys-sheet.mjs';
import { bindPointerSelect, createListRove, LIST_NAV, navKey, paintLanded } from '../list-dom.mjs';
import { notify } from '../feedback.mjs';
import { dialogOpen } from '../modal-guard.mjs';
import { currentLevel, levelAtLeast } from '../ui-level.mjs';
import { flagOn } from '../flags.mjs';
import { keyCapChip } from '../tag-line.mjs';
import { openTagFilter } from '../tag-picker.mjs';
import { filterGroups } from '../../../src/shared/tag-groups.mjs';
import { openMenu, toggleMenu } from '../workflows/menu.mjs';
import { closeLabelPickerFor, fetchLabels, labelChip, openLabelPicker } from '../label-picker.mjs';
import { applyLabelChange, labelStates } from '../../../src/shared/run-labels.mjs';
import { RUNS_VIEWS } from '../router.mjs';
import { bulkBusyText, createRunsBulk, runsBulkGroupBtn } from './runs-bulk.mjs';
import { createRunItems } from './run-items.mjs';
import { cssEscape, holdAnim } from '../page-util.mjs';
import { jumpTo } from '../shell/jump-to.mjs';

const RUNS_COLLAPSED_KEY = 'worca-cc.runs.collapsed';
const groupLineSig = (r) => listLine(r, { time: Number.isFinite(r.activityMs) ? rowTime(r.activityMs, Date.now()) : '' });
function runsFocusTarget(host, { key, pid, section, chain, check, more, rounds = '', near = null }) {
  const q = (sel) => host.querySelector(sel);
  const item = (k) => `.runs-item[data-row-key="${cssEscape(k)}"]`;
  if (rounds) return q(`.runs-rounds-toggle[data-rounds-key="${cssEscape(rounds)}"]`);
  if (chain) return q(`${item(chain)} > .runs-row-tail .runs-expand`);
  if (check) return q(`${item(check)} > .runs-pick .runs-check`);
  if (more) return q(`${item(more)} > .runs-row-tail .runs-more`);
  if (section) return q(`.runs-sec-head[data-section-key="${cssEscape(section)}"]`);
  if (!key) return null;
  const p = pid ? cssEscape(pid) : '';
  return q(`a.runs-row[data-row-key="${cssEscape(key)}"]`) || (p && q(`a.runs-row[data-pipeline-id="${p}"]`)) || near || q('a.runs-row.selected');
}
function paintRunsProgress(host, model) {
  paintRings(host, model);
}

const RUNS_NAV = LIST_NAV;
const runsRowLink = (item) => item?.querySelector(':scope > a.runs-row') || null;
const topKeyOf = (item) => (item.dataset.level === 'top' ? item.dataset.rowKey
  : item.parentElement?.closest('.runs-item[data-level="top"]')?.dataset.rowKey);
const RUNS_ROW_ONLY_KEYS = new Set(['menu', 'archive', 'stop', 'add-to-group', 'leave-group', 'delete']);

const RUNS_SPLIT_MIN = 880;

export function createRunsView({ host: el, deps }) {
  const {
    state, localStorage, chatDeps, router, inRunsView, loadRunGroups, forgetRemovedRuns, reloadRunsHistory,
    dropParkedRuns, persistIdSet, confirmModal, runAction, goRunsList, activeNodes, runDecorFor, personShown,
    prStateOf, hasWsMembers, limitRowNote, isLingering, latestPipelineRun, rdModelRun, glancePrInput, rdHistoryRecord,
    rdFolderChanges, loadIdSet, loadHistoryArchived, pipelineTabRuns, scheduleGroupPagePaint, loadHistoryView,
    historyRowsEdited, scrollToQuestions, setRdMode, historyPeople, loadAllTagDims, pageEscapeYields, destroyGraphMounts,
  } = deps;
  const life = new window.AbortController();

  const runsBulk = createRunsBulk({
    host: el,
    deps: {
      state, localStorage,
      visibleTopKeys: (...a) => visibleTopKeys(...a), forgetRemovedRuns: (...a) => forgetRemovedRuns(...a),
      reloadRunsHistory: (...a) => reloadRunsHistory(...a), dropParkedRuns: (...a) => dropParkedRuns(...a), confirmModal: (...a) => confirmModal(...a),
      paintRunsList: (...a) => paintRunsList(...a), goRunsList: (...a) => goRunsList(...a), openRunsLabelPicker: (...a) => openRunsLabelPicker(...a),
      runAction: (...a) => runAction(...a), runsRowMenuItems: (...a) => runsRowMenuItems(...a), runsGroupItem: (...a) => runsGroupItem(...a),
      roveRunsList: (...a) => roveRunsList(...a), groupOfRun: (...a) => groupOfRun(...a), persistIdSet: (...a) => persistIdSet(...a),
      loadRunGroups: (...a) => loadRunGroups(...a), latestPipelineRun: (...a) => latestPipelineRun(...a),
      get runsUi() { return runsUi; }, get toolPanel() { return deps.toolPanel; }, get histDetailState() { return deps.histDetailState; },
      get historyCache() { return deps.historyCache; },
      get RUNS_COLLAPSED_KEY() { return RUNS_COLLAPSED_KEY; }, get runsRove() { return runsRove; },
    },
  });
  const { selectedTargets, paintRunsBar, runBulkAction, openAddToGroup, removeRunFromGroup } = runsBulk;

  const runItems = createRunItems({
    deps: {
      state, chatDeps,
      personShown: (...a) => personShown(...a), activeNodes: (...a) => activeNodes(...a), runDecorFor: (...a) => runDecorFor(...a),
      limitRowNote: (...a) => limitRowNote(...a), isLingering: (...a) => isLingering(...a), rdModelRun: (...a) => rdModelRun(...a),
      glancePrInput: (...a) => glancePrInput(...a), rdHistoryRecord: (...a) => rdHistoryRecord(...a), rdFolderChanges: (...a) => rdFolderChanges(...a),
      latestPipelineRun: (...a) => latestPipelineRun(...a), prStateOf: (...a) => prStateOf(...a), hasWsMembers: (...a) => hasWsMembers(...a),
      get runsUi() { return runsUi; }, get historyCache() { return deps.historyCache; }, get runs() { return deps.runs; },
      get schedulesView() { return deps.schedulesView; }, get BASE_PR_FINAL() { return deps.BASE_PR_FINAL; }, get viewer() { return deps.viewer; },
    },
  });
  const { memoFor, runsGroupFor, runsLiveItem, storedPrOf, histOf, runsGroupItem, runsGroupItems, histRun, runsHistItems, runsSchedItem } = runItems;
  const runsUi = { view: loadRunsView(localStorage), collapsed: loadIdSet(RUNS_COLLAPSED_KEY), reveal: '', skipRestore: false, restored: '',
    groupsToggled: new Map(), roundsAll: new Set(), recentShown: RECENT_PAGE, selecting: false, anchorKey: null,
    sel: createRunsSelection(), rowsByKey: new Map(), memos: new Map(), lastModel: null, listCounts: null,
    pendingSelect: null, focusKey: null,
    bulkBusy: null,   // the bulk request in flight, { action, n } (#2047): the bar reads "Archiving 3 runs…" until it answers
    archivedTotal: null };

  const roundsSig = (r) => (r.rounds && r.rounds.length ? [r.roundsLine || '', r.roundsOwnLine ? 1 : 0, r.rounds.length,
    runsUi.groupsToggled.get(`rounds:${r.roundsId}`) ? 1 : 0, runsUi.roundsAll.has(`rounds:${r.roundsId}`) ? 1 : 0,
    r.rounds.map((rd) => [rd.n, rd.status, rd.words || '', rd.time, rd.href])] : 0);
  const runsRowSig = (r) => [r.key, r.pipelineId, r.href, r.title, r.model.state, r.reviewStop || '', roundsSig(r), r.model.symbol || '', r.model.line, r.model.pulse ? 1 : 0, r.kind === 'chain' ? groupLineSig(r) : r.count || '',
    r.model.pr ? [r.model.pr.id, r.model.pr.word, r.model.pr.title, r.model.pr.icon, r.model.pr.pending ? 1 : 0] : 0, r.ring ? r.ring.form : '', r.stepAt ? [r.stepAt.label, r.stepAt.detail] : 0,
    r.activityMs || 0, r.groupName, r.cost ?? null, r.costUsd ?? null, r.needs ? 1 : 0,
    r.kind === 'chain' ? [r.open ? 1 : 0, r.members.map((m) => [m.key, m.model.state, m.model.line, m.title, m.href, m.cost ?? null, m.model.symbol || '', roundsSig(m), m.ring ? m.ring.form : '',
      m.model.pr ? [m.model.pr.id, m.model.pr.word, m.model.pr.title, m.model.pr.icon, m.model.pr.pending ? 1 : 0] : 0])] : 0, (r.labels || []).join('\n')];
  function paintRunsList() {
    const host = el.runsList;
    if (!host) return;
    const archivedView = runsUi.view.show === 'archived';
    const histSource = archivedView ? (deps.historyCache.historyArchived || []) : (deps.historyCache.historyAll || []);
    const model = buildRunsModel({
      live: pipelineTabRuns().map(runsLiveItem),
      history: runsHistItems(histSource),
      scheduled: deps.schedulesView.upcoming(deps.SCHEDULED_GROUP_WINDOW_MS).map(runsSchedItem),
      groups: runsGroupItems(),
      person: deps.viewer.shared ? runsUi.view.person : '',
      labels: flagOn('runLabels') ? runsUi.view.labels : [],
      tags: runsUi.view.tags || [],
      show: runsUi.view.show, groupBy: runsUi.view.groupBy, collapsed: runsUi.collapsed, toggled: runsUi.groupsToggled,
      recentShown: runsUi.recentShown, archivedCount: deps.historyCache.historyArchived ? deps.historyCache.historyArchived.length : null, now: Date.now(),
      archivedIds: new Set((deps.historyCache.historyArchived || []).map((p) => p && p.id).filter(Boolean)),
    });
    if (!archivedView && model.orphans && deps.historyCache.historyArchived === null && !deps.historyCache.historyArchivedError) void loadHistoryArchived();
    const note = archivedView
      ? (deps.historyCache.historyArchivedError && !histSource.length ? `Could not load archived runs: ${deps.historyCache.historyArchivedError}` : '')
      : (deps.historyCache.historyError && !(deps.historyCache.historyAll || []).length ? `Could not load finished runs: ${deps.historyCache.historyError}` : '');
    const answered = archivedView ? deps.historyCache.historyArchived !== null || !!deps.historyCache.historyArchivedError
      : deps.historyCache.historySeen || !!deps.historyCache.historyError;
    const offline = deps.conn.isDown();
    const loading = !answered && !offline;
    if (archivedView && deps.historyCache.historyArchived === null) loadHistoryArchived();
    runsUi.lastModel = model;
    runsUi.rowsByKey = new Map(model.sections.flatMap((s) => s.rows.flatMap((r) => [[r.key, r], ...(r.kind === 'chain' ? r.members.map((m) => [m.key, m]) : [])])));
    applyPendingSelect(answered);
    runsUi.sel.prune(new Set(runsUi.rowsByKey.keys()));
    if (!archivedView) runsUi.listCounts = model.counts;
    const checked = new Set(runsUi.sel.keys());
    const roundsOpen = new Set([...runsUi.groupsToggled].filter(([k, v]) => k.startsWith('rounds:') && v).map(([k]) => k));
    const sig = JSON.stringify([
      model.sections.map((s) => [s.id, s.title, s.kind || '', s.count, s.more || 0, s.collapsed ? 1 : 0, s.collapsed ? [] : s.rows.map(runsRowSig)]),
      model.shown, model.view, model.spansProjects, note, [...checked], runsUi.selecting, loading, offline,
    ]);
    let refocus = null;
    if (host.dataset.sig !== sig) {
      host.dataset.sig = sig;
      const a = document.activeElement;
      if (a && host.contains(a)) {
        const item = a.closest('.runs-item');
        const of = (cls) => (a.classList.contains(cls) && item ? item.dataset.rowKey : '');
        refocus = { key: a.matches('a.runs-row') ? (a.dataset.rowKey || '') : '', pid: a.dataset.pipelineId || '',
          section: a.dataset.sectionKey || '', chain: of('runs-expand'), check: of('runs-check'), more: of('runs-more'),
          rounds: a.dataset.roundsKey || '' };
        refocus.nearKeys = a.matches('a.runs-row') ? runsRove.around(a) : [];
      }
      host.replaceChildren(...renderRunsList(document, model, { checked, selecting: runsUi.selecting, emptyText: 'No runs yet. Start one from New run.', note,
        loading, offline, retry: !!note, roundsOpen, roundsAll: runsUi.roundsAll }));
    }
    paintRunsProgress(host, model);
    paintRunsChip(model);
    paintRunsBar();
    paintRunsSelection();
    if (refocus) {
      const near = runsRove.find(refocus.nearKeys);
      const back = runsFocusTarget(host, { ...refocus, near });
      if (back) back.focus({ preventScroll: true });
    }
    roveRunsList();
    if (runsUi.reveal && RUNS_VIEWS.has(router.currentShownView)) {
      const section = `.runs-sec[data-section="${cssEscape(runsUi.reveal)}"]`;
      runsUi.reveal = '';
      jumpTo(() => host.querySelector(section), { behavior: 'auto' });
    }
    paintLanded(host, runsUi);
  }
  let runsPaintQueued = false;
  function scheduleRunsPaint() {
    if (runsPaintQueued) return;
    runsPaintQueued = true;
    queueMicrotask(() => { runsPaintQueued = false; if (inRunsView()) paintRunsList(); deps.askPanel?.runsChanged?.(); });
    scheduleGroupPagePaint();
  }

  function runsSelection() {
    const groupOpen = !!(el.groupShell && el.groupShell.classList.contains('detail-open'));
    if (groupOpen) return { runId: '', pipelineId: '', histKey: '', groupId: deps.GROUP_PAGE.id || '' };
    const r = deps.runDetailState.screen ? deps.runs.get(deps.runDetailState.runId) : null;
    return {
      runId: deps.runDetailState.screen ? deps.runDetailState.runId : '',
      pipelineId: (r && r.pipelineId) || (deps.histDetailState ? deps.histDetailState.id : ''),
      histKey: deps.histDetailState ? `${deps.histDetailState.key}/${deps.histDetailState.id}` : '',
      groupId: '',
    };
  }
  function paintRunsSelection() {
    const host = el.runsList;
    if (!host) return;
    const sel = runsSelection();
    for (const a of host.querySelectorAll('.runs-row')) {
      const row = { kind: a.dataset.kind, runId: a.dataset.runId || '', pipelineId: a.dataset.pipelineId || '', projectKey: a.dataset.projectKey || '',
        groupId: a.dataset.groupId || '', memberKeys: new Set((a.dataset.memberKeys || '').split(' ').filter(Boolean)),
        ...(a.dataset.roundKeys ? { roundKeys: new Set(a.dataset.roundKeys.split(' ').filter(Boolean)) } : {}) };
      const on = isRowSelected(row, sel);
      const open = !on && isMemberOpen(row, sel);
      a.classList.toggle('selected', on);
      a.classList.toggle('member-open', open);
      if (on) a.setAttribute('aria-current', 'true');
      else if (open) a.setAttribute('aria-current', 'location');
      else a.removeAttribute('aria-current');
    }
  }
  function toggleRunsGroup(key) {
    setFolded(runsUi.collapsed, key, !isFolded(runsUi.collapsed, key));
    persistIdSet(RUNS_COLLAPSED_KEY, runsUi.collapsed);
    paintRunsList();
  }

  const runsPeople = () => historyPeople().map((pp) => ({ key: pp.key, name: pp.label }));
  const runsSheet = (opener) => openKeysSheet({ doc: document, opener, advanced: levelAtLeast('advanced'),
    fallback: () => roveRunsList() || runsViewBtn() });
  function setRunsView(patch) {
    if (patch.select) { runsUi.selecting = true; paintRunsList(); return; }
    if (patch.shortcuts) { runsSheet(runsViewBtn()); return; }
    runsUi.view = { ...runsUi.view, ...patch };
    saveRunsView(localStorage, runsUi.view);
    runsUi.recentShown = RECENT_PAGE;
    if (patch.show === 'archived' && deps.historyCache.historyArchived !== null) void loadHistoryArchived();
    paintRunsList();
  }
  function paintRunsChip(model) {
    const chip = document.getElementById('runs-view-chip');
    if (!chip) return;
    const person = deps.viewer.shared ? runsPeople().find((p) => p.key === runsUi.view.person) : null;
    const text = viewChip(flagOn('runLabels') ? runsUi.view : { ...runsUi.view, labels: [] }, { shown: model.shown, total: (runsUi.listCounts || model.counts).all, personName: person ? person.name : '' });
    chip.hidden = !text;
    chip.querySelector('.runs-view-chip-t').textContent = text;
    paintRunsTagFilter();
  }
  function applyLabelsLocally(list) {
    const by = new Map(list.map((x) => [x.id, x.labels]));
    for (const p of [...(deps.historyCache.historyAll || []), ...(deps.historyCache.historyArchived || [])]) if (p && by.has(p.id)) p.labels = by.get(p.id);
    historyRowsEdited();
    for (const r of deps.runs.values()) if (r.pipelineId && by.has(r.pipelineId)) r.labels = by.get(r.pipelineId);
    scheduleRunsPaint();
  }

  function paintRunsTagFilter() {
    const box = document.getElementById('runs-label-filter');
    if (!box) return;
    const tags = runsUi.view.tags || [];
    const labels = flagOn('runLabels') ? runsUi.view.labels : [];
    box.hidden = !tags.length && !labels.length;
    box.replaceChildren(
      ...tags.map((t) => {
        const [key, ...rest] = t.split(':');
        return keyCapChip(document, key, rest.join(':'), { onRemove: () => setRunsView({ tags: tags.filter((x) => x !== t) }) });
      }),
      ...labels.map((l) => labelChip(document, l, { onRemove: () => setRunsView({ labels: labels.filter((x) => x !== l) }) })),
    );
  }

  async function openRunsTagFilter() {
    const dims = await loadAllTagDims();
    const rows = [...pipelineTabRuns(), ...(deps.historyCache.historyAll || []), ...(deps.historyCache.historyArchived || [])];
    const labelsOn = flagOn('runLabels');
    const known = labelsOn ? (await fetchLabels()).map((x) => x.label) : [];
    openTagFilter({ doc: document, anchor: runsViewBtn,
      groups: filterGroups({ dims, rows, chosen: runsUi.view.tags || [] }),
      labels: labelsOn ? { known, chosen: runsUi.view.labels } : null, chosen: runsUi.view.tags || [],
      onChange: ({ tags, labels }) => setRunsView(labelsOn ? { tags, labels } : { tags }) });
  }

  async function openRunsLabelPicker(anchor) {
    if (closeLabelPickerFor(document, anchor)) return;
    const targets = labelTargets(selectedTargets());
    if (!targets.length) return;
    const used = await fetchLabels();
    openLabelPicker({ doc: document, anchor, used, mode: 'up', title: 'Tag selected runs',
      states: labelStates(targets.map((t) => t.labels)),
      onToggle: async (label, on) => {
        let tagged = 0;
        try {
          for (const part of inParts(targets)) {
            const out = await jsonFetch('POST', '/api/runs/bulk/labels', { pipelineIds: part.map((t) => t.pipelineId), [on ? 'add' : 'remove']: [label] });
            for (const t of part) t.labels = applyLabelChange(t.labels, on ? { add: [label] } : { remove: [label] });
            applyLabelsLocally(out.runs);
            tagged += part.length;
          }
        } catch (err) {
          const left = targets.length - tagged;
          const which = !tagged ? 'the selected runs' : left === 1 ? 'the other selected run' : `the other ${left} selected runs`;
          notify(actionError(`tag ${which}`, err, { lost: `T${which.slice(1)} may not have been tagged`, next: tagged ? 'Look at the list, then try again.' : '' }));
        }
      } });
  }

  const visibleTopKeys = () => [...el.runsList.querySelectorAll('.runs-item[data-level="top"]')].map((n) => n.dataset.rowKey);
  function toggleRunsKey(key) {
    runsUi.sel.toggle(key);
    if (!runsUi.sel.size) runsUi.selecting = false;
    paintRunsList();
  }
  const runsRove = createListRove({ host: el.runsList, state: runsUi });
  const runsNavItems = () => runsRove.items();
  const runsNavKey = navKey;
  function roveRunsList() { return runsRove.rove(); }
  function focusRunsNav(n) { runsRove.focus(n); }
  function moveRunsFocus(from, dir) { runsRove.move(from, dir); }
  function extendRunsSelection(item, dir) {
    const top = visibleTopKeys();
    const from = item ? topKeyOf(item) : null;
    const i = top.indexOf(from);
    const to = top[i < 0 ? 0 : Math.max(0, Math.min(top.length - 1, i + dir))];
    if (!to) return;
    if (!top.includes(runsUi.anchorKey)) runsUi.anchorKey = from || to;
    runsUi.selecting = true;
    runsUi.sel.selectAll(rangeKeys(top, runsUi.anchorKey, to));
    paintRunsList();
    runsUi.focusKey = `row:${to}`;
    focusRunsNav(roveRunsList());
  }
  function foldRunsKey(open, nav, item) {
    if (nav && nav.matches('button.runs-sec-head')) {
      if ((nav.getAttribute('aria-expanded') === 'true') !== open) nav.click();
      return;
    }
    const r = item && runsUi.rowsByKey.get(item.dataset.rowKey);
    if (r && r.kind === 'chain') {
      if (!!r.open !== open) item.querySelector(':scope > .runs-row-tail .runs-expand')?.click();
      else if (open) focusRunsNav(item.querySelector('.runs-members a.runs-row'));
      return;
    }
    if (!open && (item?.dataset.level === 'member' || item?.dataset.level === 'check')) focusRunsNav(runsRowLink(item.parentElement.closest('.runs-item[data-level="top"]')));
  }
  function runsLetterKey(action, item) {
    const keys = runsRove.around(runsNavItems().find((n) => runsNavKey(n) === runsUi.focusKey), { self: true });
    const frame = typeof requestAnimationFrame === 'function' ? requestAnimationFrame : (fn) => setTimeout(fn, 0);
    const refocus = () => frame(() => {
      if (el.runsListPane.contains(document.activeElement)) return;
      const n = runsRove.find(keys);
      if (n) runsUi.focusKey = runsNavKey(n);
      focusRunsNav(n || roveRunsList());
    });
    if (runsUi.sel.size && action === 'add-to-group') {
      const t = pipelineTargets(selectedTargets());
      if (t.length) openAddToGroup(runsBulkGroupBtn(), t, [...runsUi.sel.keys()][0]);
      return;
    }
    if (runsUi.sel.size && (action === 'stop' || action === 'archive' || action === 'delete')) {
      const act = action === 'archive' && runsUi.view.show === 'archived' ? 'restore' : action;
      const plan = planBulk(act, selectedTargets());
      if (plan.apply.length + plan.cancel.length) void runBulkAction(act, selectedTargets()).then(refocus);
      return;
    }
    const r = item && runsUi.rowsByKey.get(item.dataset.rowKey);
    if (!r || r.kind === 'sched') return;
    const more = item.querySelector(':scope > .runs-row-tail .runs-more');
    const it = runsRowMenuItems(r, more).find((x) => x.key === action);
    if (!it || it.disabled) return;
    const out = it.onSelect();
    if (out && typeof out.then === 'function') void out.then(refocus);
  }
  function runsListOwnsEscape() {
    if (document.querySelector('.wfv-menu, .group-picker, .label-picker')) return true;
    return runsUi.sel.size > 0 || runsUi.selecting;
  }

  const groupOfRun = (pid) => (state.runGroups || []).find((g) => g.members.some((m) => m.pipelineId === pid)) || null;
  function runsRowMenuItems(r, more) {
    const t = rowTarget(r);
    const m = barModel([t]);
    const adv = levelAtLeast('advanced');
    const mac = isMac(window);
    const k = (...tokens) => keyHint(tokens, mac);
    const g = r.kind === 'chain' || !r.pipelineId ? null : groupOfRun(r.pipelineId);
    const adhoc = !!(g && g.members.some((x) => x.adhoc && x.pipelineId === r.pipelineId));
    const prUrl = (r.model.pr && r.model.pr.url) || (r.kind === 'chain' && r.model.current && r.model.current.pr && r.model.current.pr.url) || '';
    const back = r.archived ? planBulk('restore', [t]) : null;
    const prs = rowMenuPrs(r);
    // #2047: while a bulk request is in flight these wait for it (runBulkAction takes one at a time); the title says why.
    const busy = runsUi.bulkBusy ? bulkBusyText(runsUi.bulkBusy) : '';
    return [
      { label: 'Select', key: 'toggle', hint: k('Space'), onSelect: () => { runsUi.selecting = true; runsUi.anchorKey = r.key; toggleRunsKey(r.key); } },
      { label: 'Stop', key: 'stop', hint: k('S'), disabled: !!busy || !m.stop.count, title: busy || m.stop.title, onSelect: () => runBulkAction('stop', [t]) },
      back
        ? { label: 'Restore', key: 'archive', hint: k('E'), disabled: !!busy || !back.apply.length, title: busy || skipText(back), onSelect: () => runBulkAction('restore', [t]) }
        : { label: 'Archive', key: 'archive', hint: k('E'), disabled: !!busy || !m.archive.count, title: busy || m.archive.title, onSelect: () => runBulkAction('archive', [t]) },
      ...(adv ? [{ label: 'Delete', key: 'delete', hint: k('Backspace'), disabled: !!busy || !m.delete.count, title: busy || m.delete.title, onSelect: () => runBulkAction('delete', [t]) }] : []),
      ...(adv && r.kind !== 'chain' && r.pipelineId && !(g && !adhoc) ? [{ sep: true }, { label: 'Add to group…', key: 'add-to-group', hint: k('G'),
        onSelect: () => openAddToGroup(more, runsUi.sel.has(r.key) ? pipelineTargets(selectedTargets()) : [{ pipelineId: r.pipelineId, title: r.title }], r.key) }] : []),
      ...(adv && adhoc ? [{ sep: true }, { label: 'Remove from group', key: 'leave-group', hint: k('shift', 'G'), onSelect: () => removeRunFromGroup(r) }] : []),
      ...(prs.length ? [{ sep: true },
        ...prs.map((p) => ({ label: p.repo ? `${viewPrLabel(p.number)} · ${p.repo}` : viewPrLabel(p.number), onSelect: () => window.open(p.url, '_blank', 'noopener') })),
      ] : prUrl ? [{ label: VIEW_PR_LABEL, onSelect: () => window.open(prUrl, '_blank', 'noopener') }] : []),
    ];
  }
  function openGroupMoreMenu(anchor, row) {
    const items = runsRowMenuItems(row, anchor).filter((it) => it.label !== 'Select')
      .map(({ hint, ...it }) => it);
    toggleMenu({ doc: document, anchor, align: 'end', label: `More for ${row.title}`, items });
  }

  function openRunsForProject(key) {
    if (runsUi.collapsed.delete(`project:${key}`)) persistIdSet(RUNS_COLLAPSED_KEY, runsUi.collapsed);
    runsUi.reveal = `project:${key}`;
    goRunsList();
  }
  function openRunsSelected(pipelineIds) {
    runsUi.pendingSelect = new Set((pipelineIds || []).filter(Boolean));
    goRunsList();
  }
  function applyPendingSelect(answered) {
    const want = runsUi.pendingSelect;
    if (!want || !answered) return;
    runsUi.pendingSelect = null;
    const keys = [];
    const found = new Set();
    for (const [k, r] of runsUi.rowsByKey) {
      if (k.startsWith('member:')) continue;
      const ids = r.kind === 'chain' ? (r.members || []).map((m) => m.pipelineId) : [r.pipelineId];
      const hit = ids.filter((id) => id && want.has(id));
      if (!hit.length) continue;
      keys.push(k);
      for (const id of hit) found.add(id);
    }
    runsUi.sel.clear();
    runsUi.sel.selectAll(keys);
    runsUi.selecting = keys.length > 0;
    const hitKeys = new Set(keys);
    const folded = (runsUi.lastModel?.sections || []).filter((s) => s.collapsed && s.rows.some((r) => hitKeys.has(r.key)));
    if (folded.length) {
      for (const s of folded) setFolded(runsUi.collapsed, s.id, false);
      persistIdSet(RUNS_COLLAPSED_KEY, runsUi.collapsed);
      queueMicrotask(paintRunsList);
    }
    if (found.size < want.size) notify({ tone: 'info', title: `Selected ${found.size} of ${want.size} runs`, detail: 'The others are archived, filtered out, or further down the list.' });
  }
  const runsViewBtn = () => document.getElementById(el.runsShell?.dataset.list === 'side' ? 'side-runs-view' : 'runs-view-btn');
  function runsLayout() {
    return el.runsShell && el.runsShell.dataset.layout === 'slide' ? 'slide' : 'split';
  }
  function holdRunsAnim() { holdAnim(el.runsShell); }
  function setRunsLayout(w) {
    const shell = el.runsShell;
    const inSidebar = shell?.dataset.list === 'side';
    if (!shell || (!w && !inSidebar)) return;
    const want = !inSidebar && w < RUNS_SPLIT_MIN ? 'slide' : 'split';
    if (shell.dataset.layout === want) return;
    const a = document.activeElement;
    const inList = !!a && !!el.runsListPane && el.runsListPane.contains(a);
    holdRunsAnim();
    shell.dataset.layout = want;
    syncRunsPane();
    const open = el.runsPane && el.runsPane.dataset.kind;
    if (want !== 'slide' || !inList || !open) return;
    const screen = open === 'live' ? el.runDetail : open === 'group' ? el.groupDetail : el.histDetail;
    const back = screen && [...screen.querySelectorAll('.rd-back, .hd-back, .gpage-back')].find((b) => !b.hidden);
    if (back) back.focus({ preventScroll: true });
  }
  function measureRunsLayout() {
    if (el.runsShell) setRunsLayout(el.runsShell.clientWidth);
  }
  function syncRunsPane() {
    const shell = el.runsShell;
    const pane = el.runsPane;
    const list = el.runsListPane;
    if (!shell || !pane || !list) return;
    const kind = el.runShell && el.runShell.classList.contains('detail-open') ? 'live'
      : el.histShell && el.histShell.classList.contains('detail-open') ? 'hist'
      : el.groupShell && el.groupShell.classList.contains('detail-open') ? 'group' : '';
    pane.dataset.kind = kind;
    if (el.runsEmpty) el.runsEmpty.hidden = !!kind;
    shell.classList.toggle('pane-open', !!kind);
    const slide = runsLayout() === 'slide';
    const listAway = slide && !!kind;
    const paneAway = slide && !kind;
    list.toggleAttribute('inert', listAway);
    if (listAway) list.setAttribute('aria-hidden', 'true'); else list.removeAttribute('aria-hidden');
    pane.toggleAttribute('inert', paneAway);
    if (paneAway) pane.setAttribute('aria-hidden', 'true'); else pane.removeAttribute('aria-hidden');
    paintRunsSelection();
  }
  function focusRunsRow({ runId = '', pipelineId = '', projectKey = '' } = {}) {
    const host = el.runsList;
    if (!host) return;
    const sels = [];
    if (runId) sels.push(`.runs-row[data-run-id="${cssEscape(runId)}"]`);
    if (pipelineId) {
      sels.push(projectKey
        ? `.runs-row[data-pipeline-id="${cssEscape(pipelineId)}"][data-project-key="${cssEscape(projectKey)}"]`
        : `.runs-row[data-pipeline-id="${cssEscape(pipelineId)}"]`);
    }
    for (const sel of sels) {
      const node = host.querySelector(sel);
      if (node) { node.focus({ preventScroll: true }); return; }
    }
  }
  function releaseRunsList() {
    const list = el.runsListPane;
    if (list) { list.removeAttribute('inert'); list.removeAttribute('aria-hidden'); }
  }
  function keepPaneFocus(screen) {
    if (runsLayout() !== 'split' || !screen) return;
    const a = document.activeElement;
    const lost = !a || a === document.body || !document.contains(a) || (el.runsPane && el.runsPane.contains(a));
    if (!lost) return;
    const title = screen.querySelector('.rd-glance .rd-page-title');
    if (title) title.focus({ preventScroll: true });
  }

  const runsSlide = {
    slider: () => el.runsPane, list: () => el.runsListPane, slides: () => runsLayout() === 'slide',
    hold: holdRunsAnim, keepFocus: keepPaneFocus, syncPane: syncRunsPane, beforeEmpty: destroyGraphMounts,
  };

  function wire() {
    runItems.wire();

    el.runsList?.addEventListener('click', (e) => {
      const rt = e.target.closest && e.target.closest('.runs-rounds-toggle, .runs-rounds-more');
      if (rt) {
        e.preventDefault();
        const k = rt.dataset.roundsKey;
        if (rt.classList.contains('runs-rounds-more')) runsUi.roundsAll.add(k);
        else { runsUi.groupsToggled.set(k, !runsUi.groupsToggled.get(k)); runsUi.roundsAll.delete(k); }
        paintRunsList();
        return;
      }
      const exp = e.target.closest && e.target.closest('.runs-expand');
      if (exp) {
        e.preventDefault();
        const k = exp.closest('.runs-item').dataset.rowKey;
        const row = runsUi.rowsByKey.get(k);
        runsUi.groupsToggled.set(k, !(row ? row.open : exp.getAttribute('aria-expanded') === 'true'));
        paintRunsList();
        return;
      }
      const head = e.target.closest && e.target.closest('.runs-sec-head[data-section-key]');
      if (head) { toggleRunsGroup(head.dataset.sectionKey); return; }
      if (e.target.closest && e.target.closest('.runs-older')) { runsUi.recentShown += RECENT_PAGE; paintRunsList(); return; }
      if (e.target.closest && e.target.closest('[data-runs-retry]')) {
        if (runsUi.view.show === 'archived') loadHistoryArchived(); else loadHistoryView({ force: true });
        return;
      }
      const a = e.target.closest && e.target.closest('a.runs-row');
      if (!a || e.defaultPrevented || (e.button || 0) !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      e.preventDefault();
      const ask = a.dataset.kind !== 'chain' && a.dataset.state === 'needs-you' && a.dataset.runId ? a.dataset.runId : '';
      const screen = deps.runDetailState.screen;
      const open = !!ask && !!screen && deps.runDetailState.runId === ask;
      if (ask && !open) deps.wantQuestionsFor = { runId: ask, at: Date.now() };
      const to = (a.getAttribute('href') || '').replace(/^#/, '');
      if (to && location.hash.slice(1) !== to) location.hash = to;
      if (open) {
        setRdMode(screen, 'glance', '', { focus: false });
        scrollToQuestions(screen);
      }
    });
    el.runsPane?.addEventListener('click', (e) => {
      const c = e.target.closest && e.target.closest('.rd-crumb[data-crumb="runs"]');
      if (!c || (e.button || 0) !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      e.preventDefault();
      goRunsList();
    });
    const openView = (e) => {
      const btn = e.currentTarget;
      const archived = runsUi.lastModel?.counts.archived ?? runsUi.archivedTotal;
      openMenu({ doc: document, anchor: btn, align: 'end', label: 'View', className: 'wfv-view-menu',
        items: viewMenuItems(runsUi.view, { ...(runsUi.listCounts || {}), archived },
          { people: deps.viewer.shared ? runsPeople() : [], onPick: setRunsView, mac: isMac(window), onTags: () => void openRunsTagFilter() }) });
    };
    for (const id of ['runs-view-btn', 'side-runs-view']) document.getElementById(id)?.addEventListener('click', openView);
    document.querySelector('#runs-view-chip .runs-view-reset')?.addEventListener('click', () => setRunsView({ show: 'all', person: '', labels: [], tags: [] }));
    el.runsList?.addEventListener('change', (e) => {
      const box = e.target.closest && e.target.closest('.runs-check');
      if (box) toggleRunsKey(box.closest('.runs-item').dataset.rowKey);
    });
    document.getElementById('runs-all')?.addEventListener('change', (e) => {
      if (e.target.checked) runsUi.sel.selectAll(visibleTopKeys()); else runsUi.sel.clear();
      runsUi.selecting = runsUi.sel.size > 0;
      paintRunsList();
    });
    document.getElementById('runs-list-pane')?.addEventListener('keydown', (e) => {
      const t = e.target;
      const action = listKeyAction({ key: e.key, metaKey: e.metaKey, ctrlKey: e.ctrlKey, altKey: e.altKey, shiftKey: e.shiftKey,
        targetIsRow: !!t.closest?.('a.runs-row'), inField: !!t.closest?.(LIST_FIELD) },
      { size: runsUi.sel.size, list: 'runs', level: currentLevel(document) });
      if (!action || action === 'clear' || action === 'help') return;
      if (action !== 'all' && !el.runsList.contains(t)) return;
      if (RUNS_ROW_ONLY_KEYS.has(action) && t.closest?.('.runs-rounds, .runs-rounds-line')) return;
      const item = t.closest?.('.runs-item') || null;
      const nav = t.closest?.(RUNS_NAV) || runsRowLink(item);
      e.preventDefault();
      e.stopPropagation();
      if (action === 'toggle') toggleRunsKey(item.dataset.rowKey);
      else if (action === 'all') { runsUi.sel.selectAll(visibleTopKeys()); runsUi.selecting = true; paintRunsList(); }
      else if (action === 'down' || action === 'up') moveRunsFocus(nav, action === 'down' ? 1 : -1);
      else if (action === 'extend-down' || action === 'extend-up') extendRunsSelection(item, action === 'extend-down' ? 1 : -1);
      else if (action === 'open') runsRowLink(item)?.click();
      else if (action === 'unfold' || action === 'fold') foldRunsKey(action === 'unfold', nav, item);
      else if (action === 'menu') item?.querySelector(':scope > .runs-row-tail .runs-more')?.click();
      else runsLetterKey(action, item);
    });
    document.addEventListener('keydown', (e) => {
      if (e.defaultPrevented || pageEscapeYields(e) || document.querySelector('.wfv-menu, .group-picker, .label-picker')) return;
      if (!runsUi.sel.size && !runsUi.selecting) return;
      e.preventDefault();
      runsUi.sel.clear();
      runsUi.selecting = false;
      runsUi.anchorKey = null;
      paintRunsList();
    }, { signal: life.signal });
    document.addEventListener('keydown', (e) => {
      if (e.defaultPrevented || (!e.target?.closest?.('#side-runs') && document.querySelector('section.view[data-view="runs"]')?.classList.contains('hidden') !== false)) return;
      if (e.target?.closest?.('#ask-side, #side-chats')) return;
      const t = e.target;
      if (listKeyAction({ key: e.key, metaKey: e.metaKey, ctrlKey: e.ctrlKey, altKey: e.altKey, shiftKey: e.shiftKey,
        targetIsRow: false, inField: !!t.closest?.(LIST_FIELD) }) !== 'help') return;
      if (dialogOpen(document) || document.querySelector('.wfv-menu, .group-picker, .label-picker')) return;
      e.preventDefault();
      runsSheet(document.activeElement);
    }, { signal: life.signal });
    bindPointerSelect({ list: el.runsList, win: window, visibleKeys: visibleTopKeys,
      getAnchor: () => runsUi.anchorKey, setAnchor: (k) => { runsUi.anchorKey = k; },
      toggle: (k) => { runsUi.selecting = true; toggleRunsKey(k); },
      selectRange: (keys) => { runsUi.selecting = true; runsUi.sel.selectAll(keys); paintRunsList(); } });

    runsBulk.wire();
    if (el.runsShell && typeof window.ResizeObserver === 'function') {
      const watch = new window.ResizeObserver((entries) => {
        setRunsLayout(entries[0] && entries[0].contentRect ? entries[0].contentRect.width : 0);
      });
      watch.observe(el.runsShell);
      life.signal.addEventListener('abort', () => watch.disconnect());
    }
    if (el.runsShell) mountRunsResize(el.runsShell, { storage: localStorage, win: window, pane: el.runsListPane });
  }

  return {
    runBulkAction, openAddToGroup, runItems, memoFor, runsGroupFor, runsLiveItem, storedPrOf, histOf, runsGroupItems,
    histRun, runsHistItems, runsUi, paintRunsList, scheduleRunsPaint, setRunsView, applyLabelsLocally,
    runsListOwnsEscape, openGroupMoreMenu, openRunsForProject, openRunsSelected, runsLayout, holdRunsAnim,
    measureRunsLayout, syncRunsPane, focusRunsRow, releaseRunsList, runsSlide, wire, load: loadHistoryView,
    paint: paintRunsList, show: syncRunsPane, destroy: () => life.abort(),
  };
}
