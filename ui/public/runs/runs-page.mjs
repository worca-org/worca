// ui/public/runs/runs-page.mjs — the Runs page: the list with its View menu, filters, ticked rows and keys, and the pane beside it.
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
import { createRunsBulk, runsBulkGroupBtn } from './runs-bulk.mjs';
import { createRunItems } from './run-items.mjs';
import { cssEscape, holdAnim } from '../page-util.mjs';
import { jumpTo } from '../shell/jump-to.mjs';

// ── Runs list (#runs-list): live, scheduled and finished runs in one list (runs-list.mjs) ──
const RUNS_COLLAPSED_KEY = 'worca-cc.runs.collapsed';   // project / date sections the user folded (project:KEY, date:BUCKET)
// A group row paints its words: a new word rebuilds the row. Every row's signature also holds its ring's form and the
// real step its line names; the ring's fill is not in it (paintRings moves it in place).
const groupLineSig = (r) => listLine(r, { time: Number.isFinite(r.activityMs) ? rowTime(r.activityMs, Date.now()) : '' });
// Where focus goes back to after the list is rebuilt under it. A row can change key in the
// rebuild: opening a finished run acknowledges it, and the same paint turns live:<runId> into
// hist:<projectKey>/<pipelineId>. Its pipeline id carries over, then the selected row stands in;
// a focused ⌄, checkbox, ⋯ or section head is found by its row or section. `near`: the row or head that took a gone
// row's place, ahead of the open run's row.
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
/** Move every ring to its fill IN PLACE: the fill is not in the row signature, so no rebuild would carry it, and a
 *  rebuild would restart the arc's glide. */
function paintRunsProgress(host, model) {
  paintRings(host, model);
}

// ── Run labels: the Label filter, the selection bar's Label action ──
// ── The list keys (list-keys.mjs): one Tab stop, a moving focus, letter keys on the row or the selection ──
const RUNS_NAV = LIST_NAV;
const runsRowLink = (item) => item?.querySelector(':scope > a.runs-row') || null;
const topKeyOf = (item) => (item.dataset.level === 'top' ? item.dataset.rowKey
  : item.parentElement?.closest('.runs-item[data-level="top"]')?.dataset.rowKey);
const RUNS_ROW_ONLY_KEYS = new Set(['menu', 'archive', 'stop', 'add-to-group', 'leave-group', 'delete']);

// ── The Runs page's two panes: layout, which detail shows, focus ────────────
// Two panes need the list (260-320px) beside the glance card (544px + 64px padding); below
// that the page falls back to the slide the old screens used.
const RUNS_SPLIT_MIN = 880;

export function createRunsView({ host: el, deps }) {
  const {
    state, localStorage, chatDeps, router, inRunsView, loadRunGroups, forgetRemovedRuns, reloadRunsHistory,
    dropParkedRuns, persistIdSet, confirmModal, runAction, goRunsList, activeNodes, runDecorFor, personShown,
    prStateOf, hasWsMembers, limitRowNote, isLingering, latestPipelineRun, rdModelRun, glancePrInput, rdHistoryRecord,
    rdFolderChanges, loadIdSet, loadHistoryArchived, pipelineTabRuns, scheduleGroupPagePaint, loadHistoryView,
    historyRowsEdited, scrollToQuestions, setRdMode, historyPeople, loadAllTagDims, pageEscapeYields, destroyGraphMounts,
  } = deps;
  const life = new window.AbortController();   // ends with destroy()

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
  // view: the View menu's {show, groupBy, person}, per browser (runs-view-menu.mjs).
  // reveal: a section to scroll to once the list is on screen ("Show in Runs").
  // skipRestore: bare #runs shows the list, not the remembered run, until another route (goRunsList).
  // restored: the route the restore opened ('' once another route or the list itself shows), so reconcileLastRun can
  // leave it.
  // groupsToggled: a person's ⌄ per group key for this session; sel / selecting: the ticked rows.
  // rowsByKey: every top-level and member row of the last paint; memos: runProgress / cost memos per run and group.
  // groupsToggled also holds a stack's open state, `rounds:<run id>` (closed by default); roundsAll: the stacks showing every round.
  const runsUi = { view: loadRunsView(localStorage), collapsed: loadIdSet(RUNS_COLLAPSED_KEY), reveal: '', skipRestore: false, restored: '',
    groupsToggled: new Map(), roundsAll: new Set(), recentShown: RECENT_PAGE, selecting: false, anchorKey: null,
    sel: createRunsSelection(), rowsByKey: new Map(), memos: new Map(), lastModel: null, listCounts: null,
    pendingSelect: null, focusKey: null,   // pendingSelect: the pipeline ids "Tag N runs" (Statistics › Cost) asked to tick
    archivedTotal: null };   // /api/counts' archived rows: the Show › Archived count before its feed loads

  // pipelineId: a live row painted before its id arrived must repaint once it does (selection
  // and the focus fallbacks below match on it).
  // A ring's fill is patched in place (paintRunsProgress); its form is structural (the model's state).
  // A stack (its line, rounds and open state) repaints when a round arrives, changes or finishes.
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
    // Show = Archived reads its own lazy-loaded feed: archived rows never enter
    // historyAll (that keeps meaning "active history").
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
      archivedIds: new Set((deps.historyCache.historyArchived || []).map((p) => p && p.id).filter(Boolean)),   // an archived run's rounds stay out
    });
    // A stack whose run is not listed may belong to an archived run; the archived feed (loaded once) tells.
    if (!archivedView && model.orphans && deps.historyCache.historyArchived === null && !deps.historyCache.historyArchivedError) void loadHistoryArchived();
    const note = archivedView
      ? (deps.historyCache.historyArchivedError && !histSource.length ? `Could not load archived runs: ${deps.historyCache.historyArchivedError}` : '')
      : (deps.historyCache.historyError && !(deps.historyCache.historyAll || []).length ? `Could not load finished runs: ${deps.historyCache.historyError}` : '');
    // History has answered once loadHistoryView succeeded (historySeen) or failed (its error exits set
    // historySeen too; renderHistoryError paints before that, so historyError is checked too). No helloSeeded:
    // an empty History with no hello yet is "No runs yet", and a later hello's live run replaces that note.
    const answered = archivedView ? deps.historyCache.historyArchived !== null || !!deps.historyCache.historyArchivedError
      : deps.historyCache.historySeen || !!deps.historyCache.historyError;
    const offline = deps.conn.isDown();
    const loading = !answered && !offline;
    // The view survives a reload: a first paint under Show = Archived fetches its feed without a click.
    if (archivedView && deps.historyCache.historyArchived === null) loadHistoryArchived();
    runsUi.lastModel = model;
    runsUi.rowsByKey = new Map(model.sections.flatMap((s) => s.rows.flatMap((r) => [[r.key, r], ...(r.kind === 'chain' ? r.members.map((m) => [m.key, m]) : [])])));
    applyPendingSelect(answered);
    runsUi.sel.prune(new Set(runsUi.rowsByKey.keys()));
    // Under Show = Archived the history source is the archived feed, so the model's other counts would read 0.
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
          rounds: a.dataset.roundsKey || '' };   // a stack's toggle or "+n earlier": focus goes back to its toggle
        // A focused row the repaint drops (E, ⌫, an archive from elsewhere) hands the focus to its next, else previous, neighbour.
        refocus.nearKeys = a.matches('a.runs-row') ? runsRove.around(a) : [];
      }
      host.replaceChildren(...renderRunsList(document, model, { checked, selecting: runsUi.selecting, emptyText: 'No runs yet. Start one from New run.', note,
        loading, offline, retry: !!note, roundsOpen, roundsAll: runsUi.roundsAll }));
    }
    paintRunsProgress(host, model);   // the rings' fill, in place
    paintRunsChip(model);
    paintRunsBar();
    paintRunsSelection();   // before the focus restore: its last fallback is the selected row
    if (refocus) {
      const near = runsRove.find(refocus.nearKeys);
      const back = runsFocusTarget(host, { ...refocus, near });
      if (back) back.focus({ preventScroll: true });
    }
    roveRunsList();   // every rebuild keeps the list one Tab stop
    // Only once the section is actually shown: `inRunsView()` reads the hash, which already says
    // #runs before its hashchange routes, and a WS frame painting in that gap must not use it up.
    if (runsUi.reveal && RUNS_VIEWS.has(router.currentShownView)) {
      const section = `.runs-sec[data-section="${cssEscape(runsUi.reveal)}"]`;
      runsUi.reveal = '';
      jumpTo(() => host.querySelector(section), { behavior: 'auto' });
    }
    paintLanded(host, runsUi);   // Add to group: the moved row keeps its brief fill across repaints (list-dom.mjs)
  }
  // Frames arrive in bursts (one message fans out to several repaint hooks): paint once.
  let runsPaintQueued = false;
  function scheduleRunsPaint() {
    if (runsPaintQueued) return;
    runsPaintQueued = true;
    queueMicrotask(() => { runsPaintQueued = false; if (inRunsView()) paintRunsList(); deps.askPanel?.runsChanged?.(); });
    scheduleGroupPagePaint();   // the group page's PR chips read the same rows
  }

  function runsSelection() {
    // While a group page is open the pane shows no run, so only its group row is selected.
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
      // A group whose run is open takes the lighter member-open highlight, and says so to assistive tech.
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

  // ── The View menu (runs-view-menu.mjs) ──
  /** The View menu's "Started by" choices (shared deployments): the people in the loaded History, the viewer first. */
  const runsPeople = () => historyPeople().map((pp) => ({ key: pp.key, name: pp.label }));
  const runsSheet = (opener) => openKeysSheet({ doc: document, opener, advanced: levelAtLeast('advanced'),
    fallback: () => roveRunsList() || document.getElementById('runs-view-btn') });
  function setRunsView(patch) {
    if (patch.select) { runsUi.selecting = true; paintRunsList(); return; }
    if (patch.shortcuts) { runsSheet(document.getElementById('runs-view-btn')); return; }
    runsUi.view = { ...runsUi.view, ...patch };
    saveRunsView(localStorage, runsUi.view);
    runsUi.recentShown = RECENT_PAGE;
    // Each Archived pick refetches its feed; a never-loaded one is fetched by the paint (historyArchived === null).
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
  /** A label change the server confirmed, patched into this tab at once (pipelines-changed reloads History too). */
  function applyLabelsLocally(list) {
    const by = new Map(list.map((x) => [x.id, x.labels]));
    for (const p of [...(deps.historyCache.historyAll || []), ...(deps.historyCache.historyArchived || [])]) if (p && by.has(p.id)) p.labels = by.get(p.id);
    historyRowsEdited();
    for (const r of deps.runs.values()) if (r.pipelineId && by.has(r.pipelineId)) r.labels = by.get(r.pipelineId);
    scheduleRunsPaint();
  }

  // Runs head: the tag filter chips (key-cap chips for a key or a key:value, label chips for free tags; a word is also chosen from the top search).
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

  // View › Tags: the grouped filter. The keys come from Settings plus those the listed runs carry; no per-run fetch.
  async function openRunsTagFilter() {
    const dims = await loadAllTagDims();
    const rows = [...pipelineTabRuns(), ...(deps.historyCache.historyAll || []), ...(deps.historyCache.historyArchived || [])];
    const labelsOn = flagOn('runLabels');
    const known = labelsOn ? (await fetchLabels()).map((x) => x.label) : [];
    openTagFilter({ doc: document, anchor: () => document.getElementById('runs-view-btn'),
      groups: filterGroups({ dims, rows, chosen: runsUi.view.tags || [] }),
      labels: labelsOn ? { known, chosen: runsUi.view.labels } : null, chosen: runsUi.view.tags || [],
      onChange: ({ tags, labels }) => setRunsView(labelsOn ? { tags, labels } : { tags }) });
  }

  // Selection bar: the Label action.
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

  // ── Selection, keys and the action bar (runs-selection.mjs) ──
  const visibleTopKeys = () => [...el.runsList.querySelectorAll('.runs-item[data-level="top"]')].map((n) => n.dataset.rowKey);
  function toggleRunsKey(key) {
    runsUi.sel.toggle(key);
    if (!runsUi.sel.size) runsUi.selecting = false;
    paintRunsList();
  }
  const runsRove = createListRove({ host: el.runsList, state: runsUi });   // one Tab stop, focusin bookkeeping (list-dom.mjs)
  const runsNavItems = () => runsRove.items();
  const runsNavKey = navKey;
  /** The one Tab stop (list-dom.mjs): the remembered row or head, else the open run's row, else the first row. */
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
    runsUi.sel.selectAll(rangeKeys(top, runsUi.anchorKey, to));   // adds, as Shift-click does
    paintRunsList();
    runsUi.focusKey = `row:${to}`;   // after the paint: its refocus of the old row records that row in focusin
    focusRunsNav(roveRunsList());
  }
  function foldRunsKey(open, nav, item) {
    if (nav && nav.matches('button.runs-sec-head')) {
      if ((nav.getAttribute('aria-expanded') === 'true') !== open) nav.click();   // toggleRunsGroup, via the head's click
      return;
    }
    const r = item && runsUi.rowsByKey.get(item.dataset.rowKey);
    if (r && r.kind === 'chain') {
      if (!!r.open !== open) item.querySelector(':scope > .runs-row-tail .runs-expand')?.click();   // repaint keeps the row focused
      else if (open) focusRunsNav(item.querySelector('.runs-members a.runs-row'));
      return;
    }
    if (!open && (item?.dataset.level === 'member' || item?.dataset.level === 'check')) focusRunsNav(runsRowLink(item.parentElement.closest('.runs-item[data-level="top"]')));
  }
  /** S / E / ⌫ / G / ⇧G: the selection through the bar's action, else the focused row's own ⋯ item (same rule, same level). */
  function runsLetterKey(action, item) {
    // Where the focus goes back to: the same row, else the row that took its place (next, then previous), never the top.
    const keys = runsRove.around(runsNavItems().find((n) => runsNavKey(n) === runsUi.focusKey), { self: true });
    // After a confirm, activeElement sits on the hidden modal for a frame (jsdom has no requestAnimationFrame).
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
    if (!r || r.kind === 'sched') return;   // a waiting ticket's ⋯ has only Start now / Cancel
    const more = item.querySelector(':scope > .runs-row-tail .runs-more');
    const it = runsRowMenuItems(r, more).find((x) => x.key === action);
    if (!it || it.disabled) return;   // what the ⋯ menu greys out (or leaves out) the key does not do
    const out = it.onSelect();
    if (out && typeof out.then === 'function') void out.then(refocus);
  }
  // Esc clears the selection wherever focus is (the list, the open run beside it, the page). A menu, the group picker or
  // a modal owns its own Escape first.
  function runsListOwnsEscape() {
    if (document.querySelector('.wfv-menu, .group-picker, .label-picker')) return true;
    return runsUi.sel.size > 0 || runsUi.selecting;
  }

  // ── The row ⋯ menu and Add to group ──
  const groupOfRun = (pid) => (state.runGroups || []).find((g) => g.members.some((m) => m.pipelineId === pid)) || null;
  /** The row ⋯ items: also the group page's ⋯, less Select. `key` is the
   *  list-keys action that runs the item from the keyboard; `hint` shows it. */
  function runsRowMenuItems(r, more) {
    const t = rowTarget(r);
    const m = barModel([t]);
    const adv = levelAtLeast('advanced');
    const mac = isMac(window);
    const k = (...tokens) => keyHint(tokens, mac);
    const g = r.kind === 'chain' || !r.pipelineId ? null : groupOfRun(r.pipelineId);
    const adhoc = !!(g && g.members.some((x) => x.adhoc && x.pipelineId === r.pipelineId));
    // A group offers its current member's PR (a group raised to Needs you by a PR offers View PR).
    const prUrl = (r.model.pr && r.model.pr.url) || (r.kind === 'chain' && r.model.current && r.model.current.pr && r.model.current.pr.url) || '';
    // An archived row's E brings it back: the run page's word, the bulk restore action.
    const back = r.archived ? planBulk('restore', [t]) : null;
    const prs = rowMenuPrs(r);
    return [
      { label: 'Select', key: 'toggle', hint: k('Space'), onSelect: () => { runsUi.selecting = true; runsUi.anchorKey = r.key; toggleRunsKey(r.key); } },
      { label: 'Stop', key: 'stop', hint: k('S'), disabled: !m.stop.count, title: m.stop.title, onSelect: () => runBulkAction('stop', [t]) },
      back
        ? { label: 'Restore', key: 'archive', hint: k('E'), disabled: !back.apply.length, title: skipText(back), onSelect: () => runBulkAction('restore', [t]) }
        : { label: 'Archive', key: 'archive', hint: k('E'), disabled: !m.archive.count, title: m.archive.title, onSelect: () => runBulkAction('archive', [t]) },
      ...(adv ? [{ label: 'Delete', key: 'delete', hint: k('Backspace'), disabled: !m.delete.count, title: m.delete.title, onSelect: () => runBulkAction('delete', [t]) }] : []),
      // A run in a user group can move (it leaves its group); a native feature slice never joins another. On a selected
      // row it adds the whole selection, as the bar's Group N and G do.
      ...(adv && r.kind !== 'chain' && r.pipelineId && !(g && !adhoc) ? [{ sep: true }, { label: 'Add to group…', key: 'add-to-group', hint: k('G'),
        onSelect: () => openAddToGroup(more, runsUi.sel.has(r.key) ? pipelineTargets(selectedTargets()) : [{ pipelineId: r.pipelineId, title: r.title }], r.key) }] : []),
      ...(adv && adhoc ? [{ sep: true }, { label: 'Remove from group', key: 'leave-group', hint: k('shift', 'G'), onSelect: () => removeRunFromGroup(r) }] : []),
      // A workspace run with PRs in several repositories opens each one, as the run page's View PRs ▾ does.
      ...(prs.length ? [{ sep: true },
        ...prs.map((p) => ({ label: p.repo ? `${viewPrLabel(p.number)} · ${p.repo}` : viewPrLabel(p.number), onSelect: () => window.open(p.url, '_blank', 'noopener') })),
      ] : prUrl ? [{ label: VIEW_PR_LABEL, onSelect: () => window.open(prUrl, '_blank', 'noopener') }] : []),
    ];
  }
  function openGroupMoreMenu(anchor, row) {
    const items = runsRowMenuItems(row, anchor).filter((it) => it.label !== 'Select')
      .map(({ hint, ...it }) => it);   // the list keys do not act on the group page: no key hints there
    toggleMenu({ doc: document, anchor, align: 'end', label: `More for ${row.title}`, items });
  }

  // Projects page: "Show in Runs" unfolds the project's group and scrolls to it.
  function openRunsForProject(key) {
    if (runsUi.collapsed.delete(`project:${key}`)) persistIdSet(RUNS_COLLAPSED_KEY, runsUi.collapsed);
    runsUi.reveal = `project:${key}`;
    goRunsList();          // the list itself: no restore over the group it reveals
  }
  // "Tag N runs" (Statistics › Cost): open the Runs list with those runs ticked. Applied on the first paint after
  // History has answered, so the rows exist; runs not in the list (archived, past the Recent page) are reported.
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
    // A ticked row in a folded project/date section would be selected but unseen: unfold those sections and repaint.
    const hitKeys = new Set(keys);
    const folded = (runsUi.lastModel?.sections || []).filter((s) => s.collapsed && s.rows.some((r) => hitKeys.has(r.key)));
    if (folded.length) {
      for (const s of folded) setFolded(runsUi.collapsed, s.id, false);
      persistIdSet(RUNS_COLLAPSED_KEY, runsUi.collapsed);   // as openRunsForProject does
      queueMicrotask(paintRunsList);
    }
    if (found.size < want.size) notify({ tone: 'info', title: `Selected ${found.size} of ${want.size} runs`, detail: 'The others are archived, filtered out, or further down the list.' });
  }
  function runsLayout() {
    return el.runsShell && el.runsShell.dataset.layout === 'slide' ? 'slide' : 'split';
  }
  function holdRunsAnim() { holdAnim(el.runsShell); }
  // The layout for a shell `w` px wide. 0 (a hidden section; jsdom has no layout) keeps the last.
  function setRunsLayout(w) {
    const shell = el.runsShell;
    if (!shell || !w) return;
    const want = w < RUNS_SPLIT_MIN ? 'slide' : 'split';
    if (shell.dataset.layout === want) return;
    const a = document.activeElement;
    const inList = !!a && !!el.runsListPane && el.runsListPane.contains(a);
    holdRunsAnim();
    shell.dataset.layout = want;
    syncRunsPane();
    // Narrowed with a run open: the list it covers just went inert under the focused row.
    // Hand focus to the open screen's way back (the glance's, or Details' "back to the run").
    const open = el.runsPane && el.runsPane.dataset.kind;
    if (want !== 'slide' || !inList || !open) return;
    const screen = open === 'live' ? el.runDetail : open === 'group' ? el.groupDetail : el.histDetail;
    const back = screen && [...screen.querySelectorAll('.rd-back, .hd-back, .gpage-back')].find((b) => !b.hidden);
    if (back) back.focus({ preventScroll: true });
  }
  // showView calls this as the section becomes visible, before routing opens anything, so the
  // first open on a narrow window already knows it is in the slide (focus, inert).
  function measureRunsLayout() {
    if (el.runsShell) setRunsLayout(el.runsShell.clientWidth);
  }
  // Which detail the pane shows, and who is inert: in the slide only the screen in view is
  // reachable; side by side, both are.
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
  // Focus back to the row a run was opened from (slide layout only: side by side it never left).
  // The group copy, not the Needs-you repeat: the group is where the run lives. A finished run
  // is acknowledged when it opens, so it has left the live rows by the time it closes: its
  // History row (by pipeline id) is the fallback.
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
      const node = host.querySelector(sel);   // each run is listed once
      if (node) { node.focus({ preventScroll: true }); return; }
    }
  }
  // Un-inert the list pane ahead of a focus hand-off into it: focus() is a no-op inside an inert
  // subtree. syncRunsPane() then settles both panes.
  function releaseRunsList() {
    const list = el.runsListPane;
    if (list) { list.removeAttribute('inert'); list.removeAttribute('aria-hidden'); }
  }
  // Side by side, a navigation from INSIDE the pane (a link on the old screen, "Open the saved
  // run") empties the screen that held focus, and focus drops to <body>. Land it on the new
  // glance's title. Focus that is elsewhere (the row clicked, a sidebar entry) stays put.
  function keepPaneFocus(screen) {
    if (runsLayout() !== 'split' || !screen) return;
    const a = document.activeElement;
    const lost = !a || a === document.body || !document.contains(a) || (el.runsPane && el.runsPane.contains(a));
    if (!lost) return;
    const title = screen.querySelector('.rd-glance .rd-page-title');   // the hd glance is .rd-glance too
    if (title) title.focus({ preventScroll: true });
  }

  // What a saved and a live run's page share: both sit in the Runs pane, which slides as a whole, and only in the narrow
  // layout. Side by side the pane swaps at once.
  const runsSlide = {
    slider: () => el.runsPane, list: () => el.runsListPane, slides: () => runsLayout() === 'slide',
    hold: holdRunsAnim, keepFocus: keepPaneFocus, syncPane: syncRunsPane, beforeEmpty: destroyGraphMounts,
  };

  /** The listeners of the page, put on once by app.js. */
  function wire() {
    runItems.wire();

    // Rows are links (#running/<id>, #history/<key>/<id>, #group/<id>, #schedules) so a modifier click can open a tab;
    // a plain click routes in place. ⌄ opens or closes a group, a project / date head folds, "Show older" pages
    // Recent. The checkbox and the ⋯ button have listeners of their own (below).
    el.runsList?.addEventListener('click', (e) => {
      // A stack's ▸ k rounds opens or closes it (closed by default); "+n earlier" shows every round.
      const rt = e.target.closest && e.target.closest('.runs-rounds-toggle, .runs-rounds-more');
      if (rt) {
        e.preventDefault();
        const k = rt.dataset.roundsKey;
        if (rt.classList.contains('runs-rounds-more')) runsUi.roundsAll.add(k);
        else { runsUi.groupsToggled.set(k, !runsUi.groupsToggled.get(k)); runsUi.roundsAll.delete(k); }
        paintRunsList();   // the refocus path puts focus back on the rebuilt toggle
        return;
      }
      const exp = e.target.closest && e.target.closest('.runs-expand');
      if (exp) {
        e.preventDefault();
        const k = exp.closest('.runs-item').dataset.rowKey;
        const row = runsUi.rowsByKey.get(k);
        runsUi.groupsToggled.set(k, !(row ? row.open : exp.getAttribute('aria-expanded') === 'true'));
        paintRunsList();   // the refocus path above puts focus back on the rebuilt toggle
        return;
      }
      const head = e.target.closest && e.target.closest('.runs-sec-head[data-section-key]');
      if (head) { toggleRunsGroup(head.dataset.sectionKey); return; }
      if (e.target.closest && e.target.closest('.runs-older')) { runsUi.recentShown += RECENT_PAGE; paintRunsList(); return; }
      // The load-failed note's Try again re-fetches the feed it is about.
      if (e.target.closest && e.target.closest('[data-runs-retry]')) {
        if (runsUi.view.show === 'archived') loadHistoryArchived(); else loadHistoryView({ force: true });
        return;
      }
      const a = e.target.closest && e.target.closest('a.runs-row');
      if (!a || e.defaultPrevented || (e.button || 0) !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      e.preventDefault();
      // A group row's question opens in its own page, so the run shortcut is for run rows only.
      const ask = a.dataset.kind !== 'chain' && a.dataset.state === 'needs-you' && a.dataset.runId ? a.dataset.runId : '';
      const screen = deps.runDetailState.screen;
      const open = !!ask && !!screen && deps.runDetailState.runId === ask;
      // A waiting question: the pane lands on it once its panel mounts (the removed card strip's
      // job; paintRdQuestions consumes wantQuestionsFor within 4s). That only happens on a
      // panel (re)build, so for the run ALREADY open, go to its glance and scroll now.
      if (ask && !open) deps.wantQuestionsFor = { runId: ask, at: Date.now() };
      const to = (a.getAttribute('href') || '').replace(/^#/, '');
      if (to && location.hash.slice(1) !== to) location.hash = to;
      if (open) {
        setRdMode(screen, 'glance', '', { focus: false });   // idempotent; the hashchange echo is too
        scrollToQuestions(screen);
      }
    });
    // The breadcrumb's "Runs" is the list itself (goRunsList: no restore of the page just left).
    el.runsPane?.addEventListener('click', (e) => {
      const c = e.target.closest && e.target.closest('.rd-crumb[data-crumb="runs"]');
      if (!c || (e.button || 0) !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      e.preventDefault();
      goRunsList();
    });
    document.getElementById('runs-view-btn')?.addEventListener('click', (e) => {
      const btn = e.currentTarget;
      // Show › Archived: the loaded feed's length, else the server's count (the feed loads only when Archived is picked).
      const archived = runsUi.lastModel?.counts.archived ?? runsUi.archivedTotal;
      openMenu({ doc: document, anchor: btn, align: 'end', label: 'View', className: 'wfv-view-menu',
        items: viewMenuItems(runsUi.view, { ...(runsUi.listCounts || {}), archived },
          { people: deps.viewer.shared ? runsPeople() : [], onPick: setRunsView, mac: isMac(window), onTags: () => void openRunsTagFilter() }) });
    });
    // The × clears what the chip names (the filter); the grouping is not on the chip, so it stays.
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
      if (!action || action === 'clear' || action === 'help') return;   // Escape and ? are the document listeners' (below)
      if (action !== 'all' && !el.runsList.contains(t)) return;   // the head's View button and the selection bar keep their keys
      // A stack's round link, toggle or "+n earlier" sits inside its head's item but names another run: the letter and menu
      // keys (archive, stop, delete, group, ⋯) would act on the head, so they do nothing there. Arrows still move.
      if (RUNS_ROW_ONLY_KEYS.has(action) && t.closest?.('.runs-rounds, .runs-rounds-line')) return;
      const item = t.closest?.('.runs-item') || null;
      const nav = t.closest?.(RUNS_NAV) || runsRowLink(item);
      e.preventDefault();
      e.stopPropagation();
      if (action === 'toggle') toggleRunsKey(item.dataset.rowKey);
      else if (action === 'all') { runsUi.sel.selectAll(visibleTopKeys()); runsUi.selecting = true; paintRunsList(); }
      else if (action === 'down' || action === 'up') moveRunsFocus(nav, action === 'down' ? 1 : -1);
      else if (action === 'extend-down' || action === 'extend-up') extendRunsSelection(item, action === 'extend-down' ? 1 : -1);
      else if (action === 'open') runsRowLink(item)?.click();   // the row's click handler routes it
      else if (action === 'unfold' || action === 'fold') foldRunsKey(action === 'unfold', nav, item);
      else if (action === 'menu') item?.querySelector(':scope > .runs-row-tail .runs-more')?.click();
      else runsLetterKey(action, item);
    });
    document.addEventListener('keydown', (e) => {
      // openMenu (workflows/menu.mjs) and the group picker stop their Escape at the menu, so it never gets here.
      if (e.defaultPrevented || pageEscapeYields(e) || document.querySelector('.wfv-menu, .group-picker, .label-picker')) return;
      if (!runsUi.sel.size && !runsUi.selecting) return;
      e.preventDefault();
      runsUi.sel.clear();
      runsUi.selecting = false;
      runsUi.anchorKey = null;
      paintRunsList();
    }, { signal: life.signal });
    // ? anywhere on the Runs page (not while typing, not over a menu or a modal): the one Keyboard shortcuts sheet.
    document.addEventListener('keydown', (e) => {
      if (e.defaultPrevented || document.querySelector('section.view[data-view="runs"]')?.classList.contains('hidden') !== false) return;
      if (e.target?.closest?.('#ask-side')) return;   // Ask worca beside the page: a ? typed in the side column opens the Chat keys
      const t = e.target;
      if (listKeyAction({ key: e.key, metaKey: e.metaKey, ctrlKey: e.ctrlKey, altKey: e.altKey, shiftKey: e.shiftKey,
        targetIsRow: false, inField: !!t.closest?.(LIST_FIELD) }) !== 'help') return;
      if (dialogOpen(document) || document.querySelector('.wfv-menu, .group-picker, .label-picker')) return;
      e.preventDefault();
      runsSheet(document.activeElement);
    }, { signal: life.signal });
    // ⌘/Ctrl-click toggles a row and enters selection; Shift-click adds the range from the anchor; a touch
    // long-press starts selecting and swallows its click. None opens the run (list-dom.mjs, shared with the Chats column).
    bindPointerSelect({ list: el.runsList, win: window, visibleKeys: visibleTopKeys,
      getAnchor: () => runsUi.anchorKey, setAnchor: (k) => { runsUi.anchorKey = k; },
      toggle: (k) => { runsUi.selecting = true; toggleRunsKey(k); },
      selectRange: (keys) => { runsUi.selecting = true; runsUi.sel.selectAll(keys); paintRunsList(); } });

    runsBulk.wire();
    // Through `window.` like the file's other ResizeObserver sites: a test stubs the window only.
    if (el.runsShell && typeof window.ResizeObserver === 'function') {
      const watch = new window.ResizeObserver((entries) => {
        setRunsLayout(entries[0] && entries[0].contentRect ? entries[0].contentRect.width : 0);
      });
      watch.observe(el.runsShell);
      life.signal.addEventListener('abort', () => watch.disconnect());
    }
    // The Runs list's resize handle.
    if (el.runsShell) mountRunsResize(el.runsShell, { storage: localStorage, win: window });
  }

  return {
    runBulkAction, openAddToGroup, runItems, memoFor, runsGroupFor, runsLiveItem, storedPrOf, histOf, runsGroupItems,
    histRun, runsHistItems, runsUi, paintRunsList, scheduleRunsPaint, setRunsView, applyLabelsLocally,
    runsListOwnsEscape, openGroupMoreMenu, openRunsForProject, openRunsSelected, runsLayout, holdRunsAnim,
    measureRunsLayout, syncRunsPane, focusRunsRow, releaseRunsList, runsSlide, wire, load: loadHistoryView,
    paint: paintRunsList, show: syncRunsPane, destroy: () => life.abort(),
  };
}
