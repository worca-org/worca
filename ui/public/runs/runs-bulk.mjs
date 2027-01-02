import { icon } from '../icons.mjs';
import { actionError, failedTitle, UNREACHABLE_DETAIL } from '../action-errors.mjs';
import { jsonFetch, jsonResult, refusalText } from '../http.mjs';
import { hasUnappliedCopy } from '../folder-changes.mjs';
import { dialogOpen } from '../modal-guard.mjs';
import { isNoProjectRun } from '../run-kind.mjs';
import { setFolded } from '../runs-list.mjs';
import { barModel, bulkBody, bulkParts, heldBody, labelTargets, planBody, pipelineTargets, rowTarget } from '../runs-selection.mjs';
import { bulkConfirm, heldConfirm, leftAloneText, leftBehindText, planBulk } from '../../../src/shared/run-bulk.mjs';
import { collapsedSectionOf, landOn, paintBulkBar } from '../list-dom.mjs';
import { openGroupPicker } from '../group-picker.mjs';
import { openGroupDialog } from '../group-dialog.mjs';
import { addedNotice, noteRecentGroup, readRecentGroups } from '../group-add.mjs';
import { ACTION_LABEL, groupModel } from '../../../src/shared/run-model.mjs';
import { notify } from '../feedback.mjs';
import { flagOn } from '../flags.mjs';
import { openMenu } from '../workflows/menu.mjs';
import { cssEscape } from '../page-util.mjs';

const ANSWERS = ['done', 'cancelled', 'skipped'];
const byId = (list) => [...new Map(list.map((t) => [t.id, t])).values()];
async function postBulk(body) {
  const out = { done: [], cancelled: [], skipped: [], failed: null };
  for (const part of bulkParts(body)) {
    try {
      const got = await jsonFetch('POST', '/api/runs/bulk', part);
      if (!Array.isArray(got.done)) throw new Error(UNREACHABLE_DETAIL);
      for (const k of ANSWERS) out[k].push(...got[k]);
    } catch (err) { out.failed = err; break; }
  }
  const went = new Set([...out.done, ...out.cancelled].map((t) => t.id));
  return { ...out, done: byId(out.done), cancelled: byId(out.cancelled), skipped: byId(out.skipped.filter((t) => !went.has(t.id))) };
}
const runsWord = (n) => `${n} run${n === 1 ? '' : 's'}`;
const REMOVES = new Set(['archive', 'delete']);
const BULK_DONE = Object.freeze({ stop: 'Stopped', archive: 'Archived', delete: 'Deleted', restore: 'Restored' });
const BULK_BUSY_VERB = Object.freeze({ stop: 'Stopping', archive: 'Archiving', delete: 'Deleting', restore: 'Restoring' });
export const bulkBusyText = (b) => `${BULK_BUSY_VERB[b.action]} ${runsWord(b.n)}…`;   // #2047: "Archiving 3 runs…"
const runsGroupApi = async (method, url, body, signal) => {
  const { ok, status, data, aborted } = await jsonResult(method, url, body, { signal, aborted: true });
  if (aborted) return { aborted };
  return ok ? data : { error: refusalText(status, data, method), status };
};
const httpErrorOf = (out) => Object.assign(new Error(out?.error || 'That did not work.'), { status: out?.status });
export const runsBulkGroupBtn = () => document.querySelector('#runs-bulk [data-bulk="group"]');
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
    // #2047: a request in flight owns the bar until it answers: its words in place of the count, every button waiting.
    // Cancel is the one button nothing above repaints, so it comes back on here once the request has answered.
    const cancel = bar.querySelector('[data-bulk="cancel"]');
    if (cancel) cancel.disabled = false;
    if (deps.runsUi.bulkBusy) {
      const words = bar.querySelector('.runs-bulk-n');
      if (words) words.textContent = bulkBusyText(deps.runsUi.bulkBusy);
      for (const b of bar.querySelectorAll('[data-bulk]')) b.disabled = true;
    }
  }
  // #2047: the server archives (or deletes) a request's runs one after another, each removing a worktree and a branch, so
  // several runs take seconds. Meanwhile the bar names the action and every bulk action waits: a second click would send
  // the same runs again.
  async function busyPost(action, n, body) {
    deps.runsUi.bulkBusy = { action, n };
    paintRunsBar();
    try { return await postBulk(body); } finally { deps.runsUi.bulkBusy = null; paintRunsBar(); }
  }
  function withUnapplied(t) {
    if (t.members) return { ...t, members: t.members.map(withUnapplied) };
    if (!t.pipelineId) return t;
    const { historyAll, historyArchived } = deps.historyCache;
    const row = [...(historyAll || []), ...(historyArchived || [])].find((p) => p && p.id === t.pipelineId);
    const run = latestPipelineRun(t.pipelineId);
    return hasUnappliedCopy(row, run) ? { ...t, unapplied: true, ...(isNoProjectRun(row || run) ? { noProject: true } : {}) } : t;
  }
  async function runBulkAction(action, targets = selectedTargets()) {
    if (deps.runsUi.bulkBusy) {   // one bulk request at a time (#2047); Archive or Stop from a run's or group's page says why it waits
      notify({ tone: 'info', title: bulkBusyText(deps.runsUi.bulkBusy), detail: 'Try again when it finishes.', key: 'runs-bulk-busy' });
      return;
    }
    const plan = planBulk(action, targets.map(withUnapplied));
    const ask = bulkConfirm(action, plan);
    if (ask && !(await confirmModal(ask))) return;
    const removes = REMOVES.has(action);
    const body = removes ? planBody(plan) : bulkBody(action, targets);
    const out = await busyPost(action, plan.apply.length + plan.cancel.length, body);   // the count the bar's button showed
    afterBulk(removes, out);
    const held = removes && !out.failed ? out.skipped.filter((t) => t.lost?.length) : [];
    if (held.length && !dialogOpen() && await confirmModal(heldConfirm(action, held, out.done.length + out.cancelled.length))) {
      const more = await busyPost(action, held.length, heldBody(body, held));
      afterBulk(removes, more);
      out.skipped = out.skipped.filter((t) => !held.includes(t));
      for (const k of ANSWERS) out[k].push(...more[k]);
      out.failed = more.failed;
    }
    if (!out.failed) { deps.runsUi.sel.clear(); deps.runsUi.selecting = false; paintRunsList(); }
    sayBulk(action, plan, out);
  }
  function afterBulk(removes, { done, failed }) {
    if (removes && done.length) {
      const gone = new Set(done.map((d) => d.id));
      dropParkedRuns((e) => gone.has(e.pipelineId));
      for (const id of gone) deps.toolPanel?.closeScope({ type: 'run', id });
      forgetRemovedRuns(gone);
      if (deps.histDetailState && gone.has(deps.histDetailState.id)) goRunsList();
    }
    if (!failed || done.length) reloadRunsHistory();
    paintRunsList();
  }
  function sayBulk(action, plan, out) {
    const verb = BULK_DONE[action];
    const n = out.done.length + out.cancelled.length;
    const failure = (which, next = '') => actionError(`${action} ${which}`, out.failed, { next, lost: `${which[0].toUpperCase()}${which.slice(1)} may not have been ${verb.toLowerCase()}` });
    if (out.failed && !n && !out.skipped.length) { notify(failure('the selected runs')); return; }
    const answered = new Set([...out.done, ...out.cancelled, ...out.skipped].map((t) => t.id));
    const rest = [...plan.apply, ...plan.cancel].filter((t) => !answered.has(t.id)).length;
    const open = out.failed ? failure(`the other ${rest === 1 ? 'run' : runsWord(rest)}`, 'Look at the list, then try again.') : null;
    const left = byId([...(REMOVES.has(action) ? plan.skip : []), ...out.skipped]);
    const skipped = left.length ? leftAloneText(left) : '';
    const warned = leftBehindText(out.done);
    const undo = action === 'archive' && out.done.length ? { label: 'Undo', run: async () => {
      const back = await postBulk({ action: 'restore', targets: out.done.map((d) => ({ pipelineId: d.id })), groups: [] });
      if (!back.failed || back.done.length) reloadRunsHistory();
      if (back.failed) notify(actionError(back.done.length ? `restore ${runsWord(out.done.length - back.done.length)}` : 'undo the archive', back.failed, { next: 'The runs stay archived; restore them from Show = Archived.',
        lost: 'The archive may not have been undone', lostNext: 'Once the connection is back, look for the runs in the list and under Show = Archived.' }));
    } } : null;
    notify({ tone: n && !warned && !open ? 'ok' : 'warn', title: `${verb} ${runsWord(n)}`, detail: [open && `${open.title}. ${open.detail}`, skipped, warned].filter(Boolean).join(' '), action: undo });
  }
  function openAddToGroup(anchor, items, rowKey) {
    if (!items.length) return;
    const pids = items.map((x) => x.pipelineId);
    const own = items.length === 1 ? groupOfRun(pids[0])?.id : '';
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
    deps.runsUi.groupsToggled.set(`chain:${gid}`, true);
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
