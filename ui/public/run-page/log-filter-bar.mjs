import { nodeLabelLookup } from './agent-groups.mjs';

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

export function readLogFilterFrom(root, prevSearch = '') {
  const searchEl = root.querySelector('.log-search');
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

const LOG_SEARCH_DEBOUNCE_MS = 120;

export function scheduleLogSearch(holder, fn) {
  clearTimeout(holder._logSearchTimer);
  holder._logSearchTimer = setTimeout(fn, LOG_SEARCH_DEBOUNCE_MS);
}

export function executionChipText(r, executionId) {
  const row = (Array.isArray(r.steps) ? r.steps : []).find((s) => s && s.executionId === executionId);
  if (!row) return String(executionId || '');
  const head = `${nodeLabelLookup(r.stepper)(row.nodeId)} #${row.ordinal ?? row.cycle ?? 1}`;
  return row.kind === 'task' ? `${head} · ${row.title || 'task'}` : head;
}

export function paintExecChip(r, root) {
  const chip = root && root.querySelector('.log-f-exec');
  if (!chip) return;
  const id = r.logFilter.execution || '';
  chip.hidden = !id;
  chip.dataset.executionId = id;
  if (id) chip.querySelector('.lfe-text').textContent = executionChipText(r, id);
}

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

function sessionChipText(r, members) {
  const labelOf = nodeLabelLookup(r.stepper);
  return `Showing one session · ${members.map((id) => labelOf(id)).join(' + ')}`;
}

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

export function wireSessionChip(bar, { read, write }) {
  bar.addEventListener('click', (e) => {
    if (!(e.target.closest && e.target.closest('.log-f-session'))) return;
    e.stopPropagation();
    const had = bar.ownerDocument.activeElement === e.target.closest('.log-f-session');
    write({ session: '', sessionMembers: [] });
    if (had) bar.querySelector('.log-search')?.focus();
  });
  bar.addEventListener('change', (e) => {
    if (!(e.target.closest && e.target.closest('.log-f-step'))) return;
    if (!read().session) return;
    write({ ...readLogFilterFrom(bar, read().search), session: '', sessionMembers: [] });
  });
}
