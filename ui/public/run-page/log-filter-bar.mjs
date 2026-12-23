// ui/public/run-page/log-filter-bar.mjs — the filter bar over a run's log, as both run pages use it: filling its
// selects, reading them back into a filter object, the search box's delay, and the execution and session chips. The bar's
// markup is #log-bar-tpl; each page's log keeps its own filter object and repaints its own pane.
import { nodeLabelLookup } from './agent-groups.mjs';

// Fill one filter <select> with an "all" option + the facet values, preserving
// the current selection (a value that vanished from the facets falls back to all).
export function fillFilterSelect(sel, allLabel, values, current, labelOf) {
  if (!sel) return;
  const doc = sel.ownerDocument;
  sel.innerHTML = '';
  const all = doc.createElement('option');
  all.value = '';
  all.textContent = allLabel;
  sel.appendChild(all);
  for (const v of values) {
    const opt = doc.createElement('option');
    opt.value = String(v);
    opt.textContent = labelOf ? labelOf(v) : String(v);
    sel.appendChild(opt);
  }
  sel.value = values.some((v) => String(v) === String(current)) ? String(current) : '';
}

// fillFilterSelect over a select already in use, when more lines arrived: the pick and every option the new values do
// not list (one a graph click injected) stay, so nothing changes under the person.
export function refillFilterSelect(sel, allLabel, values, labelOf) {
  if (!sel) return;
  const was = sel.value;
  const listed = new Set(values.map(String));
  const kept = [...sel.options].filter((o) => o.value && !listed.has(o.value)).map((o) => [o.value, o.textContent]);
  fillFilterSelect(sel, allLabel, values, '', labelOf);
  for (const [value, text] of kept) {
    const opt = sel.ownerDocument.createElement('option');
    opt.value = value;
    opt.textContent = text;
    sel.appendChild(opt);
  }
  sel.value = was;
}

// The ONE filter reader for both bars. The search box is read by PRESENCE, not
// truthiness: an empty box means the user cleared the term, which must win over
// the stored value; `prevSearch` only applies when the box is absent.
export function readLogFilterFrom(root, prevSearch = '') {
  const searchEl = root.querySelector('.log-search');
  // ONE select carries either the step axis (v1 records) or the node axis (v2
  // records); data-axis says which, so the other axis reads as "all".
  const stepSel = root.querySelector('.log-f-step');
  const nodeAxis = stepSel && stepSel.dataset.axis === 'node';
  const stepVal = stepSel ? stepSel.value : '';
  const chip = root.querySelector('.log-f-exec');
  const sChip = root.querySelector('.log-f-session');
  const sid = sChip ? (sChip.dataset.sessionId || '') : '';
  return {
    source: root.querySelector('.log-f-source')?.value || '',
    level: root.querySelector('.log-f-level')?.value || '',
    step: nodeAxis ? '' : stepVal,
    node: nodeAxis ? stepVal : '',
    execution: chip ? (chip.dataset.executionId || '') : '',
    cycle: root.querySelector('.log-f-cycle')?.value || '',
    session: sid,
    sessionMembers: sid ? (sChip.dataset.members || '').split(' ').filter(Boolean) : [],
    search: searchEl ? searchEl.value : prevSearch,
  };
}

// Keystroke-to-repaint delay for the log search box.
const LOG_SEARCH_DEBOUNCE_MS = 120;

// The ONE search debounce: its timer rides on `holder`, so each page's bar keeps its own.
export function scheduleLogSearch(holder, fn) {
  clearTimeout(holder._logSearchTimer);
  holder._logSearchTimer = setTimeout(fn, LOG_SEARCH_DEBOUNCE_MS);
}

/** `Planner #2` / `Implementer #2 · Add schema` for the execution chip. The row
 *  is matched by executionId ONLY (never `|| s.key`): today's bookend rows are
 *  key-only, and a v1 row's key is a phase name. Unknown -> the raw id. */
export function executionChipText(r, executionId) {
  const row = (Array.isArray(r.steps) ? r.steps : []).find((s) => s && s.executionId === executionId);
  if (!row) return String(executionId || '');
  const head = `${nodeLabelLookup(r.stepper)(row.nodeId)} #${row.ordinal ?? row.cycle ?? 1}`;
  return row.kind === 'task' ? `${head} · ${row.title || 'task'}` : head;
}

/** Mirror r.logFilter.execution into the chip on one bar (`r` is any holder of
 *  {logFilter, steps, stepper} — the History panel passes a saved state). */
export function paintExecChip(r, root) {
  const chip = root && root.querySelector('.log-f-exec');
  if (!chip) return;
  const id = r.logFilter.execution || '';
  chip.hidden = !id;
  chip.dataset.executionId = id;
  if (id) chip.querySelector('.lfe-text').textContent = executionChipText(r, id);
}

/** The execution chip's two rules, bound ONCE per bar (the live page's, the saved page's). `read()` returns the owner's filter object; `write(patch)`
 *  applies a patch to it and repaints every bar that shows it.
 *  - a click on the chip clears the execution axis;
 *  - a MANUAL node/step or cycle pick clears it too (adj-d §4): the chip narrows
 *    to one execution and a broader pick must not stay hidden behind it. The
 *    patch carries the bar's fresh DOM values because the owner's own change
 *    handler may run AFTER this one (the detail's is bound per section) and
 *    would otherwise find its select re-filled from the stale model. */
export function wireExecChip(bar, { read, write }) {
  bar.addEventListener('click', (e) => {
    if (!(e.target.closest && e.target.closest('.log-f-exec'))) return;
    e.stopPropagation();
    write({ execution: '' });
  });
  bar.addEventListener('change', (e) => {
    if (!(e.target.closest && e.target.closest('.log-f-step, .log-f-cycle'))) return;
    if (!read().execution) return;
    write({ ...readLogFilterFrom(bar, read().search), execution: '' });
  });
}

/** `Showing one session · Implementation + Review` (Task 60): the session's steps by their card labels. */
function sessionChipText(r, members) {
  const labelOf = nodeLabelLookup(r.stepper);
  return `Showing one session · ${members.map((id) => labelOf(id)).join(' + ')}`;
}

/** Mirror r.logFilter.session (a sid) and its members into the session chip on one bar: the chip's dataset is what
 *  readLogFilterFrom reads back, as the execution chip's is. */
export function paintSessionChip(r, root) {
  const chip = root && root.querySelector('.log-f-session');
  if (!chip) return;
  const sid = r.logFilter.session || '';
  const members = sid && Array.isArray(r.logFilter.sessionMembers) ? r.logFilter.sessionMembers.map(String) : [];
  chip.hidden = !sid;
  chip.dataset.sessionId = sid;
  chip.dataset.members = members.join(' ');
  if (sid) chip.querySelector('.lfe-text').textContent = sessionChipText(r, members);
}

/** The session chip's rules, bound ONCE per bar (as wireExecChip): a click on it clears the session axis, and so does a
 *  manual node/step pick (another scope than the session's). */
export function wireSessionChip(bar, { read, write }) {
  bar.addEventListener('click', (e) => {
    if (!(e.target.closest && e.target.closest('.log-f-session'))) return;
    e.stopPropagation();
    const had = bar.ownerDocument.activeElement === e.target.closest('.log-f-session');
    write({ session: '', sessionMembers: [] });
    if (had) bar.querySelector('.log-search')?.focus();   // the chip hides: the focus moves on, not to the page
  });
  bar.addEventListener('change', (e) => {
    if (!(e.target.closest && e.target.closest('.log-f-step'))) return;
    if (!read().session) return;
    write({ ...readLogFilterFrom(bar, read().search), session: '', sessionMembers: [] });
  });
}
