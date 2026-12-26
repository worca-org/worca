import { isObj } from '../../src/shared/is.mjs';

export function workflowPickerLabel(wf, enabledPluginNames = []) {
  const origin = String(wf?.origin || '');
  if (!origin.startsWith('plugin:')) return wf?.name || '';
  const plugin = origin.slice('plugin:'.length);
  const disabled = Array.isArray(enabledPluginNames) && !enabledPluginNames.includes(plugin);
  return `${wf.name} [plugin: ${plugin}${disabled ? ', disabled' : ''}]`;
}

export function memoryChangesRows(memory) {
  const changes = Array.isArray(memory?.changes) ? memory.changes : [];
  const file = (r) => `${r.scope ? `${r.scope}/` : ''}${r.name}.md`;
  const rows = [];
  for (const c of changes) {
    const chips = [
      ...(c.added || []).map((r) => ({ kind: 'add', text: `+ ${file(r)}`, scope: r.scope, name: r.name })),
      ...(c.modified || []).map((r) => ({ kind: 'mod', text: `~ ${file(r)}`, scope: r.scope, name: r.name })),
      ...(c.deleted || []).map((r) => ({ kind: 'del', text: `− ${file(r)}`, scope: r.scope, name: r.name })),
      ...(c.rejected || []).map((r) => ({ kind: 'rej', text: file(r), title: String(r.reason || ''), scope: r.scope, name: r.name })),
      ...(c.failed || []).map((r) => ({ kind: 'fail', text: `⊘ ${file(r)}`, title: String(r.reason || ''), scope: r.scope, name: r.name })),
      ...(c.proposed || []).map((r) => ({ kind: 'prop', text: `? ${file(r)}`, title: r.kind === 'delete' ? 'proposed removal, waiting for approval' : 'proposed, waiting for approval', scope: r.scope, name: r.name })),
    ];
    if (chips.length) rows.push({ node: c.agentKey || c.nodeId || 'run', chips });
  }
  return rows;
}

const MEMORY_KINDS = ['added', 'modified', 'deleted', 'rejected', 'failed', 'proposed'];
const textOf = (v) => (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : '');
const cleanRef = (r) => ({ scope: textOf(r.scope), name: textOf(r.name), reason: textOf(r.reason), kind: textOf(r.kind) });
const linkOf = (route, scopeKey, name) => {
  try { return `#${route(scopeKey, name)}`; } catch { return ''; }
};
const NOTE_KIND = {
  add: { state: '', bad: false, counts: true, opens: 'note' },
  mod: { state: 'updated', bad: false, counts: true, opens: 'note' },
  del: { state: 'removed', bad: false, counts: true, opens: '' },
  rej: { state: 'refused', bad: true, counts: false, opens: 'note' },
  fail: { state: 'failed', bad: true, counts: false, opens: '' },
  prop: { state: 'waiting for approval', bad: false, counts: true, opens: 'scope' },
};

export function memoryNoteRows(memory, { storeKey = '', route } = {}) {
  const changes = isObj(memory) && Array.isArray(memory.changes) ? memory.changes : [];
  const rows = [];
  changes.forEach((c, i) => {
    if (!isObj(c)) return;
    const clean = { agentKey: textOf(c.agentKey), nodeId: textOf(c.nodeId) };
    for (const k of MEMORY_KINDS) if (Array.isArray(c[k])) clean[k] = c[k].filter(isObj).map(cleanRef);
    const [row] = memoryChangesRows({ changes: [clean] });
    if (!row) return;
    for (const chip of row.chips) {
      const meta = NOTE_KIND[chip.kind];
      const path = `${chip.scope ? `${chip.scope}/` : ''}${chip.name}.md`;
      const scopeKey = chip.scope === 'global' ? 'global'
        : chip.scope === 'project' ? (storeKey ? `projects/${storeKey}` : '') : chip.scope;
      const href = typeof route === 'function' && scopeKey && meta.opens ? linkOf(route, scopeKey, meta.opens === 'note' ? chip.name : '') : '';
      rows.push({ kind: chip.kind, key: `${i} ${chip.kind} ${path}`, path, agent: row.node, state: meta.state, bad: meta.bad,
        title: chip.title || '', href });
    }
  });
  return rows;
}

export function memoryChanged(rows) {
  return rows.filter((r) => NOTE_KIND[r.kind]?.counts).length;
}

export function memoryHeadText(rows) {
  const n = (...kinds) => rows.filter((r) => kinds.includes(r.kind)).length;
  const notes = n('add', 'mod');
  return [
    notes ? `${notes} ${notes === 1 ? 'note' : 'notes'} written by this run` : '',
    n('del') ? `${n('del')} removed` : '',
    n('rej') ? `${n('rej')} refused` : '',
    n('fail') ? `${n('fail')} failed` : '',
    n('prop') ? `${n('prop')} waiting for approval` : '',
  ].filter(Boolean).join(' · ');
}
