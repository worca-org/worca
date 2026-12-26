import { PORT_TYPES } from '../../../src/shared/graph/constants.mjs';
import { fmCheck, fmField, fmHint, fmIconMini, fmInput, fmMini, fmNote, fmSelect, readExtra } from './agent-form-fields.mjs';

const PORT_TYPE_OPTIONS = PORT_TYPES.filter((t) => t !== 'any');
const OUTPUT_WHENS = ['always', 'blocking', 'clean'];
const PORT_STORES = ['run', 'project'];
const PORT_OWN_KEYS = ['id', 'type', 'required', 'loop', 'expands', 'as', 'directive', 'when', 'filename', 'store'];
const PORT_AS = ['file', 'answers', 'fix-review', 'worktree'];

export function buildPortRow(side, port) {
  const p = port || {};
  const row = document.createElement('div');
  row.className = `port-row port-row-${side}`;
  const extra = {};
  for (const [k, v] of Object.entries(p)) if (!PORT_OWN_KEYS.includes(k)) extra[k] = v;
  if (Object.keys(extra).length) row.dataset.extra = JSON.stringify(extra);

  const top = document.createElement('div');
  top.className = 'port-row-top';
  top.append(
    fmField('Id', fmInput('pf-id', p.id, { placeholder: 'portId' }), 'pf-f-id'),
    fmField('Type', fmSelect('pf-type', PORT_TYPE_OPTIONS, p.type || 'md'), 'pf-f-type'),
  );
  if (side === 'in') {
    top.append(fmField('As', fmSelect('pf-as', [{ value: '', text: '(default)' }, ...PORT_AS], p.as || ''), 'pf-f-as'));
  } else {
    top.append(
      fmField('When', fmSelect('pf-when', OUTPUT_WHENS, p.when || 'always'), 'pf-f-when'),
      fmField('Filename', fmInput('pf-filename', p.filename, { placeholder: '{base}.md' }), 'pf-f-filename'),
      fmField('Store', fmSelect('pf-store', PORT_STORES, p.store || 'run'), 'pf-f-store'),
    );
  }
  top.append(
    fmIconMini('pf-up', 'arrow-up', 'Move this port up'),
    fmIconMini('pf-down', 'arrow-down', 'Move this port down'),
    fmIconMini('pf-remove', 'x', 'Remove this port'),
  );
  row.appendChild(top);

  if (side === 'in') {
    const flags = document.createElement('div');
    flags.className = 'port-row-flags';
    flags.append(
      fmCheck('pf-required', 'required', p.required !== false && !p.loop),
      fmCheck('pf-loop', 'loop', p.loop === true),
      fmCheck('pf-expands', 'expands', p.expands === true),
      fmMini('pf-directive-toggle', p.directive ? 'directive on' : 'directive', 'Prompt text injected when this port fires'),
    );
    row.appendChild(flags);
    const dirWrap = document.createElement('div');
    dirWrap.className = 'pf-directive-wrap';
    dirWrap.hidden = true;
    const dir = document.createElement('textarea');
    dir.className = 'pf-directive textarea';
    dir.rows = 4;
    dir.spellcheck = false;
    dir.placeholder = 'Markdown appended to the task prompt when this port fires ({path} substituted)';
    dir.value = p.directive || '';
    dirWrap.appendChild(dir);
    row.appendChild(dirWrap);
  }
  row.append(fmHint('pf-hint-row'), fmNote('pf-note-row'));
  syncPortRow(row);
  return row;
}

export function syncPortRow(row) {
  const loop = row.querySelector('.pf-loop');
  const required = row.querySelector('.pf-required');
  if (loop && required) {
    required.disabled = loop.checked;
    if (loop.checked) required.checked = false;
  }
  const type = row.querySelector('.pf-type').value;
  for (const cls of ['.pf-f-filename', '.pf-f-store']) {
    const f = row.querySelector(cls);
    if (f) f.hidden = type === 'void';
  }
}

export function readPortRow(row, side) {
  const extra = readExtra(row);
  const type = row.querySelector('.pf-type').value;
  const port = { ...extra, id: row.querySelector('.pf-id').value.trim(), type };
  if (side === 'in') {
    const loop = row.querySelector('.pf-loop').checked;
    port.required = loop ? false : row.querySelector('.pf-required').checked;
    if (loop) port.loop = true;
    if (row.querySelector('.pf-expands').checked) port.expands = true;
    const as = row.querySelector('.pf-as').value;
    if (as) port.as = as;
    const directive = row.querySelector('.pf-directive').value;
    if (directive.trim()) port.directive = directive;
  } else {
    port.when = row.querySelector('.pf-when').value;
    if (type !== 'void') {
      const filename = row.querySelector('.pf-filename').value.trim();
      if (filename) port.filename = filename;
      port.store = row.querySelector('.pf-store').value;
    }
  }
  return port;
}

export function buildPortsSection(side, ports) {
  const sec = document.createElement('div');
  sec.className = `agent-ports agent-ports-${side}`;
  const head = document.createElement('div');
  head.className = 'agent-ports-head';
  const title = document.createElement('b');
  title.textContent = side === 'in' ? 'Inputs' : 'Outputs';
  const count = document.createElement('span');
  count.className = 'pf-count hint';
  const add = fmMini(`pf-add-${side}`, side === 'in' ? '+ input' : '+ output');
  head.append(title, add, count);
  sec.appendChild(head);
  const list = document.createElement('div');
  list.className = 'agent-ports-list';
  for (const p of Array.isArray(ports) ? ports : []) {
    if (p && (p.synthetic || p.id === 'await')) continue;
    list.appendChild(buildPortRow(side, p));
  }
  sec.append(list, fmHint('pf-hint-side'));
  return sec;
}
