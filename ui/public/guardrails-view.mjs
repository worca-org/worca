import { icon } from './icons.mjs';
import { h } from './dom.mjs';

export function guardrailSummary(s) {
  const n = (v) => (Array.isArray(v) ? v.length : 0);
  return `${n(s && s.deny)} deny · ${n(s && s.protectedPaths)} paths · scrub ${s && s.envScrub ? 'on' : 'off'}${s && s.confineReads ? ' · reads confined' : ''}`;
}

function originBadge(doc, origin) {
  if (origin === 'builtin') return h(doc, 'span', 'badge waiting grv-origin', 'built-in');
  if (typeof origin === 'string' && origin.startsWith('plugin:')) return h(doc, 'span', 'badge slate grv-origin', origin);
  if (typeof origin === 'string' && origin.startsWith('policy:')) {
    const b = h(doc, 'span', 'badge slate grv-origin', 'policy');
    b.title = `Shipped by the team policy on ${origin.slice(7)}. Edit it on the Team policy page`;
    return b;
  }
  return h(doc, 'span', 'badge green grv-origin', 'user');
}

export function isReadOnlyGuardrailSet(s) {
  return !!s && (s.origin === 'builtin' || (typeof s.origin === 'string' && s.origin.startsWith('policy:')));
}

export function renderGuardrailList(sets, { doc = globalThis.document } = {}) {
  const root = h(doc, 'div', 'card grv-list drows');
  for (const s of sets || []) {
    const card = h(doc, 'div', 'drow drow-stack grv-card');
    card.dataset.id = s.id;
    const body = h(doc, 'div', 'grv-body');
    const head = h(doc, 'div', 'grv-head');
    head.appendChild(h(doc, 'b', 'grv-name', s.name));
    head.appendChild(originBadge(doc, s.origin));
    body.appendChild(head);
    body.appendChild(h(doc, 'small', 'grv-summary hint', guardrailSummary(s.settings)));
    card.appendChild(body);
    if (!isReadOnlyGuardrailSet(s)) {
      const del = h(doc, 'button', 'btn grv-delete', 'Delete');
      del.dataset.minLevel = 'expert';
      del.type = 'button';
      del.dataset.id = s.id;
      card.appendChild(del);
    }
    const open = h(doc, 'button', 'btn grv-edit grv-details', 'Details');
    open.type = 'button';
    open.dataset.id = s.id;
    open.title = isReadOnlyGuardrailSet(s) ? 'View' : 'Edit';
    card.appendChild(open);
    root.appendChild(card);
  }
  if (!sets || !sets.length) {
    root.appendChild(h(doc, 'div', 'hist-empty', 'No guardrail sets.'));
  }
  return root;
}

export function renderStartStep(sources, { doc = globalThis.document, selectedId = '' } = {}) {
  const root = h(doc, 'div', 'grv-wizard grv-step1');
  root.appendChild(h(doc, 'p', 'hint', 'Choose a starting point'));
  const list = h(doc, 'div', 'grv-source-list');
  list.setAttribute('role', 'radiogroup');
  list.setAttribute('aria-label', 'Starting point');
  const addRow = (id, label, builtin) => {
    const row = h(doc, 'label', 'grv-source-row opt-row');
    const radio = h(doc, 'input', 'grv-source');
    radio.type = 'radio';
    radio.name = 'grv-source';
    radio.value = id;
    if (id === selectedId) radio.checked = true;
    row.appendChild(radio);
    row.appendChild(h(doc, 'span', 'grv-source-name opt-name', label));
    if (builtin) row.appendChild(h(doc, 'span', 'badge waiting', 'built-in'));
    list.appendChild(row);
  };
  addRow('', 'Blank (custom)', false);
  for (const s of sources || []) addRow(s.id, s.name, s.origin === 'builtin');
  root.appendChild(list);
  const actions = h(doc, 'div', 'actions grv-wizard-actions');
  const cancel = h(doc, 'button', 'btn btn-sm grv-cancel', 'Cancel');
  cancel.type = 'button';
  const next = h(doc, 'button', 'btn btn-primary btn-sm grv-next', 'Next →');
  next.type = 'button';
  actions.appendChild(cancel);
  actions.appendChild(next);
  root.appendChild(actions);
  return root;
}

export function collectStartStep(rootEl) {
  const sel = rootEl.querySelector('.grv-source:checked');
  return sel ? sel.value : '';
}

function listEditor(doc, cls, entries, placeholder, readOnly = false) {
  const wrap = h(doc, 'div');
  const list = h(doc, 'div', `gr-list ${cls}`);
  for (const v of entries || []) {
    const row = h(doc, 'div', 'gr-row');
    row.appendChild(h(doc, 'span', 'mono', v));
    if (!readOnly) {
      const rm = h(doc, 'button', 'btn btn-sm btn-quiet btn-icon gr-rm');
      rm.type = 'button';
      rm.dataset.value = v;
      rm.title = 'Remove';
      rm.setAttribute('aria-label', `Remove ${v}`);
      rm.append(icon(doc, 'x', 14));
      row.appendChild(rm);
    }
    list.appendChild(row);
  }
  if (!entries || !entries.length) list.appendChild(h(doc, 'div', 'gr-empty', 'none'));
  wrap.appendChild(list);
  if (readOnly) return wrap;
  const add = h(doc, 'div', 'path-row gr-add');
  add.dataset.list = cls;
  const input = h(doc, 'input', 'input');
  input.type = 'text';
  input.placeholder = placeholder;
  input.spellcheck = false;
  add.appendChild(input);
  const btn = h(doc, 'button', 'btn btn-sm gr-add-btn', '+ add');
  btn.type = 'button';
  add.appendChild(btn);
  wrap.appendChild(add);
  return wrap;
}

function switchRow(doc, cls, on, label, readOnly = false) {
  const row = h(doc, 'div', 'switch-row');
  const sw = h(doc, 'div', `switch ${cls}${on ? ' on' : ''}${readOnly ? ' disabled' : ''}`);
  sw.setAttribute('role', 'switch');
  sw.setAttribute('aria-label', label);
  sw.setAttribute('aria-checked', String(!!on));
  if (readOnly) sw.setAttribute('aria-disabled', 'true');
  else sw.tabIndex = 0;
  row.appendChild(sw);
  row.appendChild(h(doc, 'span', 'txt', label));
  return row;
}

function field(doc, label, child) {
  const f = h(doc, 'div', 'field drow');
  f.appendChild(h(doc, 'label', 'drow-label', label));
  const ctl = h(doc, 'div', 'drow-control');
  ctl.appendChild(child);
  f.appendChild(ctl);
  return f;
}

export function renderGuardrailEditor(set, { doc = globalThis.document, mode = 'edit', dirty = false, msg = '', msgErr = false } = {}) {
  const s = set.settings || {};
  const readOnly = mode === 'view';
  const root = h(doc, 'section', 'card grv-editor');
  root.dataset.id = set.id || '';
  root.dataset.mode = mode;
  const head = h(doc, 'div', 'grv-head');
  if (mode === 'create') {
    const back = h(doc, 'button', 'btn btn-sm grv-back', '← Back');
    back.type = 'button';
    head.appendChild(back);
  }
  if (readOnly) {
    head.appendChild(h(doc, 'b', 'grv-name', set.name));
    head.appendChild(originBadge(doc, set.origin || 'builtin'));
  } else {
    const name = h(doc, 'input', 'input grv-name-input');
    name.type = 'text';
    name.value = set.name || '';
    name.placeholder = 'Set name';
    name.spellcheck = false;
    head.appendChild(name);
  }
  root.appendChild(head);
  root.appendChild(switchRow(doc, 'gr-honor', s.honorProjectSettings, 'Honor project .claude/settings.json', readOnly));
  root.appendChild(switchRow(doc, 'gr-scrub', s.envScrub, 'Scrub environment on agent spawn', readOnly));
  root.appendChild(switchRow(doc, 'gr-confine', s.confineReads, "Confine file reading and search to the run's folders", readOnly));
  const fields = h(doc, 'div', 'drows');
  fields.appendChild(field(doc, 'Env allowlist (passed through when scrub is on)',
    listEditor(doc, 'gr-allow', s.envAllowlist, 'NPM_TOKEN', readOnly)));
  fields.appendChild(field(doc, 'Protected paths (denies Read/Edit)',
    listEditor(doc, 'gr-paths', s.protectedPaths, '.env*   |   **/secrets/**', readOnly)));
  fields.appendChild(field(doc, 'Deny rules (pairs: Bash(git push) + Bash(git push:*))',
    listEditor(doc, 'gr-deny', s.deny, 'Bash(curl:*)', readOnly)));
  root.appendChild(fields);
  const msgEl = h(doc, 'p', `hint grv-msg${msgErr ? ' err' : ''}`, msg || '');
  msgEl.setAttribute('role', 'status');
  msgEl.setAttribute('aria-live', 'polite');
  root.appendChild(msgEl);
  const actions = h(doc, 'div', 'actions grv-editor-actions');
  if (!readOnly) {
    const cancel = h(doc, 'button', 'btn btn-sm grv-cancel', 'Cancel');
    cancel.type = 'button';
    actions.appendChild(cancel);
    const discard = h(doc, 'button', 'btn btn-sm grv-discard', 'Discard');
    discard.type = 'button';
    discard.disabled = !dirty;
    actions.appendChild(discard);
  }
  const save = h(doc, 'button', 'btn btn-primary btn-sm grv-save',
    mode === 'create' ? 'Create set' : (mode === 'view' ? 'Save as new set' : 'Save'));
  save.type = 'button';
  save.disabled = readOnly ? false : !dirty;
  actions.appendChild(save);
  root.appendChild(actions);
  return root;
}

export function collectGuardrailEditor(rootEl) {
  const nameInput = rootEl.querySelector('.grv-name-input');
  const nameEl = rootEl.querySelector('.grv-name');
  const listVals = (cls) =>
    [...rootEl.querySelectorAll(`.gr-list.${cls} .gr-row .mono`)].map((n) => n.textContent);
  return {
    name: nameInput ? nameInput.value.trim() : ((nameEl && nameEl.textContent) || ''),
    settings: {
      honorProjectSettings: !!(rootEl.querySelector('.gr-honor') || {}).classList?.contains('on'),
      envScrub: !!(rootEl.querySelector('.gr-scrub') || {}).classList?.contains('on'),
      envAllowlist: listVals('gr-allow'),
      protectedPaths: listVals('gr-paths'),
      deny: listVals('gr-deny'),
      ...((rootEl.querySelector('.gr-confine') || {}).classList?.contains('on') ? { confineReads: true } : {}),
    },
  };
}

export function renderGuardrailReferences409(references, { doc = globalThis.document } = {}) {
  const root = h(doc, 'div', 'grv-refs409');
  root.appendChild(h(doc, 'p', 'hint err', 'Cannot delete: still referenced by'));
  const list = h(doc, 'div', 'gr-list');
  for (const r of references || []) {
    for (const by of (r && Array.isArray(r.referencedBy)) ? r.referencedBy : []) {
      const row = h(doc, 'div', 'gr-row');
      row.appendChild(h(doc, 'span', 'mono', by));
      list.appendChild(row);
    }
  }
  root.appendChild(list);
  return root;
}
