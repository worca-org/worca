// ui/public/runs/runs-bulk.mjs — what a person does with the ticked rows of the Runs list: the bar, archiving, labels, and putting
// runs in a group.
import { icon } from '../icons.mjs';
import { actionError, failedTitle } from '../action-errors.mjs';
import { jsonFetch, jsonResult, refusalText } from '../http.mjs';
import { hasUnappliedCopy } from '../folder-changes.mjs';
import { isNoProjectRun } from '../run-kind.mjs';
import { setFolded } from '../runs-list.mjs';
import { barModel, bulkBody, labelTargets, planBody, pipelineTargets, rowTarget } from '../runs-selection.mjs';
import { bulkConfirm, planBulk } from '../../../src/shared/run-bulk.mjs';
import { collapsedSectionOf, landOn, paintBulkBar } from '../list-dom.mjs';
import { openGroupPicker } from '../group-picker.mjs';
import { openGroupDialog } from '../group-dialog.mjs';
import { addedNotice, noteRecentGroup, readRecentGroups } from '../group-add.mjs';
import { ACTION_LABEL, groupModel } from '../../../src/shared/run-model.mjs';
import { notify } from '../feedback.mjs';
import { flagOn } from '../flags.mjs';
import { openMenu } from '../workflows/menu.mjs';
import { cssEscape } from '../page-util.mjs';

function postBulk(body) { return jsonFetch('POST', '/api/runs/bulk', body); }
const runsWord = (n) => `${n} run${n === 1 ? '' : 's'}`;
const BULK_DONE = Object.freeze({ stop: 'Stopped', archive: 'Archived', delete: 'Deleted', restore: 'Restored' });
// Add to group (the shared picker, group-add.mjs, decisions 5 and 6): the picker, New group's dialog, the toast with Undo
// and the focus on the moved run.
const runsGroupApi = async (method, url, body, signal) => {
  const { ok, status, data, aborted } = await jsonResult(method, url, body, { signal, aborted: true });
  if (aborted) return { aborted };
  return ok ? data : { error: refusalText(status, data, method), status };
};
/** A refusal runsGroupApi answered, as the Error actionError words. */
const httpErrorOf = (out) => Object.assign(new Error(out?.error || 'That did not work.'), { status: out?.status });
export const runsBulkGroupBtn = () => document.querySelector('#runs-bulk [data-bulk="group"]');
/** An opener worth focusing: still in the page and not inside a hidden bar (after an add the bar hides with the selection). */
const shownEl = (n) => (n && n.isConnected && !n.closest('[hidden]') ? n : null);

export function createRunsBulk({ host: el, deps }) {
  const {
    state, localStorage, visibleTopKeys, forgetRemovedRuns, reloadRunsHistory, dropParkedRuns, confirmModal,
    paintRunsList, goRunsList, openRunsLabelPicker, runAction, runsRowMenuItems, runsGroupItem, roveRunsList,
    groupOfRun, persistIdSet, loadRunGroups, latestPipelineRun,
  } = deps;

  const selectedTargets = () => [...deps.runsUi.sel.keys()].map((k) => deps.runsUi.rowsByKey.get(k)).filter(Boolean).map(rowTarget);
  function paintRunsBar() {
    const bar = document.getElementById('runs-bulk');
    if (!bar) return;
    const on = deps.runsUi.selecting || deps.runsUi.sel.size > 0;
    bar.hidden = !on;
    el.runsList.classList.toggle('is-selecting', on);
    const all = document.getElementById('runs-all');
    const allWrap = document.querySelector('.runs-all-wrap');
    if (allWrap) allWrap.hidden = !deps.runsUi.selecting;
    const top = visibleTopKeys();
    const n = top.filter((k) => deps.runsUi.sel.has(k)).length;
    if (all) {
      all.checked = top.length > 0 && n === top.length;
      all.indeterminate = n > 0 && n < top.length;
    }
    if (!on) return;
    const m = barModel(selectedTargets());
    paintBulkBar(bar, { label: m.label, actions: { stop: m.stop, archive: m.archive, delete: m.delete, group: { count: pipelineTargets(selectedTargets()).length } } });
    const labelBtn = bar.querySelector('[data-bulk="label"]');
    if (labelBtn) {
      labelBtn.disabled = !labelTargets(selectedTargets()).length;
      if (labelBtn.disabled) labelBtn.title = 'None of the selected runs can be tagged yet'; else labelBtn.removeAttribute('title');
    }
  }
  /** The target (a group's members too) with `unapplied` where the run's own folder has the only copy of its work. */
  function withUnapplied(t) {
    if (t.members) return { ...t, members: t.members.map(withUnapplied) };
    if (!t.pipelineId) return t;
    const { historyAll, historyArchived } = deps.historyCache;
    const row = [...(historyAll || []), ...(historyArchived || [])].find((p) => p && p.id === t.pipelineId);
    const run = latestPipelineRun(t.pipelineId);
    return hasUnappliedCopy(row, run) ? { ...t, unapplied: true, ...(isNoProjectRun(row || run) ? { noProject: true } : {}) } : t;
  }
  async function runBulkAction(action, targets = selectedTargets()) {
    // Archive asks only when it takes something Undo does not bring back (bulkConfirm answers null otherwise).
    const plan = planBulk(action, targets.map(withUnapplied));
    const ask = bulkConfirm(action, plan);
    if (ask && !(await confirmModal(ask))) return;
    const removes = action === 'archive' || action === 'delete';
    try {
      const out = await postBulk(removes ? planBody(plan) : bulkBody(action, targets));
      deps.runsUi.sel.clear();
      deps.runsUi.selecting = false;
      const n = out.done.length + out.cancelled.length;
      const left = [...new Map([...(removes ? plan.skip : []), ...out.skipped].map((s) => [s.id, s])).values()];   // the server was not sent the plan's
      const skipped = left.length ? `Skipped ${left.length}: ${left.map((s) => `${s.title} (${s.reason})`).join(', ')}.` : '';
      const warned = out.done.flatMap((d) => (d.warnings || []).map((w) => `${d.title}: ${w}.`)).join(' ');
      const verb = BULK_DONE[action];
      // Its toast offers Undo (restore), for TOAST_AUTO_MS.
      const undo = action === 'archive' && out.done.length ? { label: 'Undo', run: () => postBulk({ action: 'restore', targets: out.done.map((d) => ({ pipelineId: d.id })), groups: [] })
        .then(() => reloadRunsHistory())
        // The archive did happen: the Undo names its own next step.
        .catch((e) => notify(actionError('undo the archive', e, { next: 'The runs stay archived; restore them from Show = Archived.',
          lost: 'The archive may not have been undone', lostNext: 'Once the connection is back, look for the runs in the list and under Show = Archived.' }))) } : null;
      notify({ tone: n && !warned ? 'ok' : 'warn', title: `${verb} ${runsWord(n)}`, detail: [skipped, warned].filter(Boolean).join(' '), action: undo });
      // The archived / deleted runs' parked live cards leave at once, ahead of the server's pipelines-changed frame.
      if (removes && out.done.length) {
        const gone = new Set(out.done.map((d) => d.id));
        dropParkedRuns((e) => gone.has(e.pipelineId));
        for (const id of gone) deps.toolPanel?.closeScope({ type: 'run', id });
        // A bare #runs must not reopen a removed run, and the Runs page leaves a removed run it shows.
        forgetRemovedRuns(gone);
        if (deps.histDetailState && gone.has(deps.histDetailState.id)) goRunsList();
      }
      reloadRunsHistory();
    } catch (e) {
      notify(actionError(`${action} the selected runs`, e, { lost: `The selected runs may not have been ${BULK_DONE[action].toLowerCase()}` }));
    }
    paintRunsList();
  }
  /** `items`: [{ pipelineId, title }]; `rowKey`: the first item's row (Undo's focus); `anchor` the opener (re-queried). */
  function openAddToGroup(anchor, items, rowKey) {
    if (!items.length) return;
    const pids = items.map((x) => x.pipelineId);
    const own = items.length === 1 ? groupOfRun(pids[0])?.id : '';
    // A run sequence takes no other runs: the picker never offers one.
    const groups = (state.runGroups || []).filter((g) => g.id !== own && g.kind !== 'sequence').map((g) => {
      const it = runsGroupItem({ id: g.id, groupKind: g.kind, title: g.title, members: g.members });
      return { id: g.id, title: g.title, model: groupModel({ kind: 'chain', title: g.title, members: it.members.map((x) => x.run) }) };
    });
    const key = anchor.dataset.rowKey;
    const opener = () => shownEl(key ? el.runsList.querySelector(`.runs-more[data-row-key="${cssEscape(key)}"]`) : null)
      || shownEl(anchor) || shownEl(runsBulkGroupBtn());
    const before = { keys: [...deps.runsUi.sel.keys()], selecting: deps.runsUi.selecting, anchorKey: deps.runsUi.anchorKey, rowKey };
    const done = (out) => afterRunsAdd(out, { items, before, opener });
    openGroupPicker({ doc: document, anchor: opener, groups, recent: readRecentGroups(localStorage, 'runs'),
      onPick: async (g) => done(await runsGroupApi('POST', `/api/run-groups/${encodeURIComponent(g.id)}/members`, { pipelineIds: pids })),
      onCreate: async (title) => done(await runsGroupApi('POST', '/api/run-groups', { title, nameSource: 'user', pipelineIds: pids })),
      onNew: () => openGroupDialog({ doc: document, mode: 'create', count: items.length, noun: 'run', icon, opener: opener(),
        fallback: () => roveRunsList(), suggestOn: flagOn('smartRunNaming'),
        adapter: { suggest: (signal) => runsGroupApi('POST', '/api/run-groups/suggest-name', { pipelineIds: pids }, signal),
          create: ({ name, nameSource }) => runsGroupApi('POST', '/api/run-groups', { title: name, nameSource, pipelineIds: pids }) },
        onDone: (_g, out) => done(out) }) });
  }
  async function afterRunsAdd(out, { items, before, opener }) {
    if (!out || out.error || out.aborted) { notify(actionError('add the runs to the group', httpErrorOf(out), { lost: 'The runs may not have been added to the group' })); return; }
    const gid = (out.group && out.group.id) || out.groupId;
    noteRecentGroup(localStorage, 'runs', gid);
    deps.runsUi.sel.clear();
    deps.runsUi.selecting = false;
    deps.runsUi.anchorKey = null;
    deps.runsUi.groupsToggled.set(`chain:${gid}`, true);   // a collapsed target group opens
    await loadRunGroups();
    paintRunsList();
    const sec = collapsedSectionOf(deps.runsUi.lastModel, `chain:${gid}`);
    if (sec) { setFolded(deps.runsUi.collapsed, sec, false); persistIdSet(deps.RUNS_COLLAPSED_KEY, deps.runsUi.collapsed); paintRunsList(); }
    const want = new Set(items.map((x) => x.pipelineId));
    const node = [...el.runsList.querySelectorAll('.runs-item[data-level="member"] > a.runs-row')].find((a) => want.has(a.dataset.pipelineId));
    landOn({ host: el.runsList, rove: deps.runsRove, state: deps.runsUi, node, fallback: () => opener() || roveRunsList() });
    const added = Array.isArray(out.added) ? items.filter((x) => out.added.includes(x.pipelineId)) : items;
    notify(addedNotice({ group: (out.group && out.group.title) || '', titles: added.map((x) => x.title), noun: 'run',
      undo: out.undo ? () => undoRunsAdd(out.undo, before) : null }));
  }
  async function undoRunsAdd(token, before) {
    const out = await runsGroupApi('POST', '/api/run-groups/undo', { token });
    if (out.error) { notify({ tone: 'err', title: failedTitle(out.status, 'Could not undo', 'It may not have been undone'), detail: out.error }); return; }
    await loadRunGroups();
    deps.runsUi.sel.clear();
    if (before.keys.length) deps.runsUi.sel.selectAll(before.keys);
    deps.runsUi.selecting = before.selecting;
    deps.runsUi.anchorKey = before.anchorKey;
    paintRunsList();
    landOn({ host: el.runsList, rove: deps.runsRove, state: deps.runsUi, node: before.rowKey ? deps.runsRove.find([`row:${before.rowKey}`]) : null, fallback: () => roveRunsList() });
  }
  const removeRunFromGroup = (r) => groupCall(`/api/run-groups/members/${encodeURIComponent(r.pipelineId)}`, 'DELETE', null, 'Removed from the group', 'remove the run from the group', 'The run may not have been removed from the group');
  async function groupCall(url, method, body, ok, what, lost) {
    try {
      await jsonFetch(method, url, body);
      notify({ tone: 'ok', title: ok });
      await loadRunGroups();
    } catch (e) {
      notify(actionError(what, e, { lost }));
    }
  }

  /** The listeners of the page, put on once by app.js. */
  function wire() {
    document.getElementById('runs-bulk')?.addEventListener('click', (e) => {
      const b = e.target.closest && e.target.closest('[data-bulk]');
      if (!b) return;
      if (b.dataset.bulk === 'cancel') { deps.runsUi.sel.clear(); deps.runsUi.selecting = false; deps.runsUi.anchorKey = null; paintRunsList(); return; }
      if (b.dataset.bulk === 'label') { void openRunsLabelPicker(b); return; }
      if (b.dataset.bulk === 'group') { openAddToGroup(b, pipelineTargets(selectedTargets()), [...deps.runsUi.sel.keys()][0]); return; }
      runBulkAction(b.dataset.bulk);
    });
    el.runsList?.addEventListener('click', (e) => {
      const more = e.target.closest && e.target.closest('.runs-more');
      if (!more) return;
      e.preventDefault();
      const r = deps.runsUi.rowsByKey.get(more.dataset.rowKey);
      if (!r) return;
      // A waiting run is a schedule ticket: it has nothing to stop, archive or delete, only the model's own actions.
      const ticketActs = r.kind === 'sched' ? r.model.actions.filter((id) => id === 'start-now' || id === 'cancel') : [];
      if (ticketActs.length) {
        const ref = { ticketId: rowTarget(r).ticketId, title: r.title };
        const acts = ticketActs.map((id) => ({ label: ACTION_LABEL[id], onSelect: () => runAction(ref, id, more, r.model) }));
        openMenu({ doc: document, anchor: more, align: 'end', label: `More for ${r.title}`, items: acts });
        return;
      }
      openMenu({ doc: document, anchor: more, align: 'end', label: `More for ${r.title}`, items: runsRowMenuItems(r, more) });
    });
  }

  return {
    selectedTargets, paintRunsBar, runBulkAction, openAddToGroup, removeRunFromGroup, wire,
  };
}
